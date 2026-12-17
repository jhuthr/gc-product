"""Loads a sample project into a LOCAL Tracks, for looking at the board with real data.

    python apps/tracks/demo/seed.py            # from the project root, with the backend running

Local development only: it creates three more people in the dev Keycloak realm (`graphcore infra up`), signs
in as them and as the realm's test user, and builds a "Billing" project through the same strategies every
client uses. Nothing here is imported by the app. Run it again to get a second copy of the project.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

BACKEND = os.environ.get('GRAPHCORE_BASE_URL', 'http://localhost:8042')
KEYCLOAK = os.environ.get('KEYCLOAK_URL', 'http://localhost:8180')
REALM = os.environ.get('GRAPHCORE_IDENTITY_DOMAIN', 'gc')
PASSWORD = 'testpass123'
PEOPLE = {            # username: (first, last)
    'maya@example.com': ('Maya', 'Chen'), 'sam@example.com': ('Sam', 'Okafor'), 'priya@example.com': ('Priya', 'Nair'),
}


def call(method, url, token=None, data=None, form=None):
    body = urllib.parse.urlencode(form).encode() if form else json.dumps(data).encode() if data is not None else None
    request = urllib.request.Request(url, data=body, method=method)
    if token:
        request.add_header('Authorization', f'Bearer {token}')
    if data is not None:
        request.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            text = response.read().decode()
            return response.status, (json.loads(text) if text else None)
    except urllib.error.HTTPError as error:
        text = error.read().decode()
        try:
            return error.code, json.loads(text)
        except ValueError:
            return error.code, text


def resource_scopes():
    """The scopes the backend asks a token to carry, from its protected-resource metadata."""
    status, metadata = call('GET', f'{BACKEND}/.well-known/oauth-protected-resource')
    return [scope for scope in (metadata or {}).get('scopes_supported', []) if isinstance(scope, str)] if status < 400 else []


def sign_in(username):
    status, tokens = call('POST', f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/token', form={
        'grant_type': 'password', 'client_id': 'graphcore-dev-test', 'username': username, 'password': PASSWORD, 'scope': ' '.join(['openid', *resource_scopes()])})
    if status >= 400:
        sys.exit(f'Could not sign in as {username}: {tokens}')
    return tokens['access_token']


def ensure_people():
    """The realm's users for the sample's people, made with the dev Keycloak's admin account."""
    status, admin = call('POST', f'{KEYCLOAK}/realms/master/protocol/openid-connect/token', form={
        'grant_type': 'password', 'client_id': 'admin-cli',
        'username': os.environ.get('GRAPHCORE_KEYCLOAK_ADMIN', 'admin'), 'password': os.environ.get('GRAPHCORE_KEYCLOAK_ADMIN_PASSWORD', 'admin')})
    if status >= 400:
        sys.exit(f'Could not reach the dev Keycloak as its admin: {admin}')
    for username, (first, last) in PEOPLE.items():
        status, reply = call('POST', f'{KEYCLOAK}/admin/realms/{REALM}/users', token=admin['access_token'], data={
            'username': username, 'email': username, 'firstName': first, 'lastName': last, 'enabled': True, 'emailVerified': True,
            'credentials': [{'type': 'password', 'value': PASSWORD, 'temporary': False}]})
        if status not in (201, 409):
            sys.exit(f'Could not create {username}: {reply}')


class Person:
    def __init__(self, username):
        self.token = sign_in(username)
        status, me = call('GET', f'{BACKEND}/graphcore/api/auth/me/', token=self.token)
        if status >= 400:
            sys.exit(f'{username} could not reach the backend: {me}')
        self.id = me['principal_entity_id']

    def run(self, strategy, target=None, **params):
        status, reply = call('POST', f'{BACKEND}/graphcore/api/execute_strategy_req/', token=self.token, data={
            'strategy': [{'strategy_name': strategy, 'target_entity_id': target, 'param_config': params}], 'await_response': True})
        result = (reply or {}).get('results', [{}])[0] if isinstance(reply, dict) else {}
        if status >= 400 or result.get('status') != 'succeeded':
            sys.exit(f'{strategy} failed: {json.dumps(reply, indent=2) if not isinstance(reply, str) else reply}')
        return result.get('ret_val') or {}


PRORATION_PLAN = """**Goal.** Charge or credit the difference when a workspace changes plan mid-cycle, on the next invoice.

**Approach**

1. Add `ProrationLine` to the invoice model: plan from, plan to, days remaining, amount (may be negative).
2. On `subscription.plan_changed`, compute the unused share of the old plan and the remaining share of the new one, by day, in the workspace's billing timezone.
3. Upgrades take effect at once and add a charge line. Downgrades take effect at the end of the cycle, so they never produce a credit.
4. Round each line half-even to the currency's minor unit; the invoice total is the sum of rounded lines.

**Tests.** Upgrade on day 1, day 15 and the last day; downgrade; two changes in one cycle; a 3-decimal currency (KWD).

**Out of scope.** Refunds to the card. Seat-count changes (seats come later)."""

CARDS_PLAN = """**Goal.** Save a card without charging it, so the first invoice can be paid automatically.

**Approach**

1. Create a SetupIntent when the payment form opens; confirm it client-side with Stripe Elements.
2. On `setup_intent.succeeded`, store the payment method id and card summary (brand, last4, expiry) on the workspace.
3. Make the newest card the default."""

READOUT = """**Result.** “2 months free” converted 31% better than “15% off” on the annual toggle (n = 4,212 pricing-page sessions, 14 days, p = 0.03).

**Recommendation.** Ship “2 months free” as the annual offer. Revenue per annual signup is 1.7% lower, which the extra conversions more than cover."""


def short_plan(title):
    return f"**Goal.** {title}.\n\n**Approach.** The smallest change behind the existing interfaces, with a failing test first.\n\n**Out of scope.** Unrelated refactors."


def main():
    ensure_people()
    me = Person('test@example.com')
    maya, sam, priya = (Person(username) for username in PEOPLE)

    project = me.run('CreateProject', name='Billing', prefix='BILL',
                     description='Self-serve billing: workspaces pay by card and get a correct invoice every month.')['project_id']
    for person in (maya, sam, priya):
        me.run('CreateGrant', project, subject_id=person.id, role_name='editor')
    atlas = me.run('CreateAgent', name='Atlas', description='Coding agent')['agent_id']
    forge = me.run('CreateAgent', name='Forge', description='Coding agent')['agent_id']

    # Bugs get two stages in this project, and an Experiment type shows a pipeline that is not about code.
    status, listed = call('POST', f'{BACKEND}/graphcore/api/list_entities/', token=me.token,
                          data={'type_ids': ['tracks.WorkItemType'], 'parent_id': project, 'limit': 50})
    types = {t['slug']: t['entity_id'] for t in (listed.get('entities') or listed.get('results') or [])}
    # Bugs keep the stages every project starts with (Fix, then Review) and start in Now. An Experiment
    # type shows stages that are not about code, with an artifact of the project's own: a write-up that
    # is a real document in Stacks.
    me.run('UpdateWorkItemType', types['bug'], start_in='now')
    me.run('SetArtifacts', project, artifacts=[
        {'id': 'pull_request', 'name': 'Pull request', 'form': 'text'},
        {'id': 'document', 'name': 'Document', 'form': 'document'},
        {'name': 'Write-up', 'form': 'entity', 'entity_type': 'stacks.Document'}])
    me.run('CreateWorkItemType', project, slug='experiment', name='Experiment', icon='flask', color='lagoon', start_in='now', stages=[
        {'name': 'Hypothesis', 'kind': 'work', 'doer': 'owner', 'hands_over': 'document'},
        {'name': 'Run', 'kind': 'work', 'doer': 'agent'},
        {'name': 'Write-up', 'kind': 'work', 'doer': 'agent', 'hands_over': 'write_up'},
        {'name': 'Review', 'kind': 'review'}])
    stack = me.run('CreateStack', None, name='Billing experiments')['stack_id']
    writeup = me.run('CreateDocument', stack, title='Annual plan offer: results', body=READOUT)['document_id']

    # The default "All work" view lists the types it was made with; add the new one to it.
    status, listed = call('POST', f'{BACKEND}/graphcore/api/list_entities/', token=me.token,
                          data={'type_ids': ['tracks.BoardView'], 'parent_id': project, 'limit': 50})
    for view in (listed.get('entities') or listed.get('results') or []):
        if view['name'] == 'All work':
            me.run('UpdateBoardView', view['entity_id'], filter={'types': ['task', 'code', 'bug', 'research', 'design_doc', 'experiment']})

    ids = {}

    def item(key, type, title, by=me, **fields):
        for name in ('parent_item',):
            if fields.get(name):
                fields[name] = ids[fields[name]]
        if fields.get('waits_for'):
            fields['waits_for'] = [ids[k] for k in fields['waits_for']]
        ids[key] = me.run('CreateWorkItem', project, title=title, type=type, owned_by=by.id, **fields)['work_item_id']
        return ids[key]

    def pr(key, n):
        return f'https://github.com/acme/billing/pull/{n}'

    def through(key, *steps):
        """Walks an item along: each step is ('submit', content), ('approve', owner) or ('changes', owner, note)."""
        for step in steps:
            if step[0] == 'submit':
                me.run('SubmitStage', ids[key], **({'content': step[1]} if len(step) > 1 else {}))
            elif step[0] == 'approve':
                step[1].run('DecideStage', ids[key], decision='approved')
            elif step[0] == 'changes':
                step[1].run('DecideStage', ids[key], decision='changes_requested', note=step[2])

    # Parents: usually not cards (the Roadmap view shows the features).
    item('billing', 'epic', 'Self-serve billing', horizon='now',
         description='Workspaces pay by card, see what they used and get a correct invoice every month, without anyone on the team touching it.')
    item('invoices', 'feature', 'Usage-based invoices', parent_item='billing', horizon='now', labels=['billing'])
    item('payments', 'feature', 'Payment methods', by=sam, parent_item='billing', horizon='now', labels=['payments'])
    item('tax', 'feature', 'Tax and compliance', by=priya, parent_item='billing', horizon='later', labels=['compliance'])
    item('reliability', 'epic', 'Billing reliability', by=priya, horizon='next')
    item('webhooks', 'feature', 'Webhook hardening', by=priya, parent_item='reliability', horizon='next', labels=['infra'])

    # Done already.
    item('meter', 'code', 'Meter API requests per workspace', parent_item='invoices', agent=forge, labels=['backend'], horizon='now')
    through('meter', ('submit', short_plan('Meter API requests per workspace')), ('approve', me),
            ('submit', pr('meter', 451)), ('approve', me))
    item('rollups', 'code', 'Store daily usage rollups', parent_item='invoices', agent=forge, labels=['backend'], horizon='now')
    through('rollups', ('submit', short_plan('Store daily usage rollups')), ('approve', me),
            ('submit', pr('rollups', 463)), ('approve', me))
    item('numbering', 'task', 'Agree invoice numbering with finance', by=maya, parent_item='invoices', horizon='now')
    maya.run('CompleteWorkItem', ids['numbering'])
    item('trial_tz', 'bug', 'Trial end date shown in UTC, not the workspace timezone', agent=atlas, labels=['frontend'], horizon='now')
    through('trial_tz', ('submit', pr('trial_tz', 470)), ('approve', me))

    # Now.
    item('monthly', 'code', 'Generate the monthly invoice from usage records', parent_item='invoices', agent=forge, labels=['backend', 'billing'], horizon='now',
         description='On the first of the month, turn each workspace’s usage rollups into a draft invoice: one line per meter, tiered pricing applied, totals in the workspace’s currency.')
    through('monthly', ('submit', short_plan('Generate the monthly invoice from usage records')), ('approve', me),
            ('submit', pr('monthly', 482)))
    item('prorate', 'code', 'Prorate charges when a plan changes mid-cycle', parent_item='invoices', agent=atlas, labels=['backend', 'billing'], horizon='now',
         description='A workspace that upgrades on the 20th should pay for ten days of the new plan, not a full month. Downgrades wait for the cycle to end.')
    through('prorate', ('submit', PRORATION_PLAN))
    item('pdf', 'code', 'Render invoices as PDF', parent_item='invoices', agent=forge, labels=['backend'], horizon='now')
    through('pdf', ('submit', short_plan('Render invoices as PDF')), ('approve', me))
    item('cent', 'bug', 'Invoice total is off by a cent in three-decimal currencies', by=priya, parent_item='invoices', agent=atlas, labels=['billing'], horizon='now',
         description='KWD and BHD invoices sum unrounded line amounts, then round once. The total can differ from the sum of the lines shown.')
    item('email_copy', 'task', 'Write the invoice email and get legal sign-off', by=maya, parent_item='invoices', labels=['design'], horizon='now')
    item('cards', 'code', 'Save cards with Stripe SetupIntents', by=sam, parent_item='payments', agent=atlas, labels=['payments', 'backend'], horizon='now')
    through('cards', ('submit', CARDS_PLAN),
            ('changes', sam, 'A workspace can have more than one card. Don’t silently make the newest one the default: keep the current default and let the admin choose.'))
    soon = (datetime.now(timezone.utc) + timedelta(days=2)).replace(hour=9, minute=0, second=0, microsecond=0)
    item('retry', 'code', 'Retry failed payments with backoff', parent_item='payments', agent=forge, labels=['payments', 'backend'], horizon='now', not_before=soon.isoformat(),
         description='Retry on days 1, 3 and 7, then mark the invoice uncollectible. Held until the payments freeze lifts.')
    item('annual', 'experiment', 'Annual plan offer: 15% off or 2 months free', parent_item='payments', agent=atlas, labels=['growth'], horizon='now')
    through('annual', ('submit', '“2 months free” reads as a bigger saving than “15% off” and will lift annual signups by at least 10%.'),
            ('submit',), ('submit', writeup))
    item('dedupe', 'bug', 'Webhook retries create duplicate subscription events', by=priya, parent_item='webhooks', agent=forge, labels=['infra'], horizon='now')
    through('dedupe', ('submit', 'PR #479 on acme/billing'))
    item('idempotency', 'code', 'Idempotency keys on payment endpoints', parent_item='webhooks', agent=forge, labels=['infra', 'backend'], horizon='now', start_in=None,
         description='Started by hand: it should not begin until the dedupe fix has been watched in production for a day.')

    # Next.
    item('email', 'code', 'Email the invoice when it is finalised', parent_item='invoices', agent=forge, labels=['backend'], horizon='next', waits_for=['pdf', 'email_copy'])
    item('dashboard', 'code', 'Usage dashboard for workspace admins', by=maya, parent_item='invoices', agent=atlas, labels=['frontend'], horizon='next')
    item('dry_run', 'task', 'Dry-run March invoices against the finance spreadsheet', parent_item='invoices', horizon='next', waits_for=['monthly', 'prorate'])
    item('dunning', 'task', 'Write the dunning emails', by=maya, parent_item='payments', labels=['design'], horizon='next')
    item('banner', 'bug', 'Expired-card banner stays after the card is replaced', by=sam, parent_item='payments', agent=atlas, labels=['frontend'], horizon='next')
    item('provider', 'task', 'Choose a tax provider', by=priya, parent_item='tax', labels=['compliance'], horizon='next')
    item('safari', 'bug', 'Plan picker dropdown is clipped in Safari', by=maya, labels=['frontend'], horizon='next')

    # Later.
    item('seats', 'code', 'Bill per seat as well as per request', parent_item='payments', labels=['billing'], horizon='later')
    item('sepa', 'code', 'SEPA direct debit', by=sam, parent_item='payments', labels=['payments'], horizon='later')
    item('vat_ids', 'code', 'Collect VAT IDs at checkout', by=priya, parent_item='tax', labels=['compliance', 'frontend'], horizon='later', waits_for=['provider'])
    item('vat', 'code', 'Apply EU VAT through the tax provider', by=priya, parent_item='tax', labels=['compliance', 'backend'], horizon='later', waits_for=['provider'])
    item('incident', 'task', 'Run the Q1 billing incident review', by=priya, parent_item='reliability', horizon='later')
    item('soc2', 'task', 'Renew SOC 2 evidence for the billing service', by=sam, labels=['compliance'], horizon='later')

    # Intake: not placed yet. Created without a horizon, as an agent or an integration would.
    item('refunds', 'bug', 'Refund webhook is ignored when the invoice is already void', labels=['payments'])
    item('csv', 'task', 'Customer asks for a CSV export of invoices', by=maya)
    item('currency', 'code', 'Show prices in the workspace currency on the upgrade page', agent=atlas, labels=['frontend'])

    # A bug of mine with no agent on it: its Fix stage falls to me.
    item('rounding', 'bug', 'Usage chart rounds partial hours down to zero', parent_item='invoices', labels=['frontend'], horizon='now')

    # One board of my own, beside the three everyone has.
    me.run('CreateBoardView', project, name='My work', personal=True, filter={'owners': ['me']})

    me.run('AddComment', ids['prorate'], body='Should a downgrade ever produce a credit, or always wait for the cycle to end?')
    maya.run('AddComment', ids['prorate'], body='Finance prefers no credits: downgrades at cycle end keeps the ledger simple.')

    print(f'Billing project: {BACKEND.replace("8042", "3042")}/e/{project.removeprefix("gc://")}')


if __name__ == '__main__':
    main()
