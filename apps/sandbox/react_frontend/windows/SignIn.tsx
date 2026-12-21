// How a sandbox's coding agents sign in, in its Agents window: what an agent that is not signed in needs, a login on
// its way, and the settings of every agent. What the machine says of each is `CodingAgent.auth` (windows/agents.ts);
// which of them run on an API key is a setting of the sandbox (`Sandbox.api_key_agents`), never kept in the machine.
import { useRef, useState, type ReactNode } from 'react';
import { equal, useAuth, useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { SandboxStrategies } from '../generated/strategies';
import { SecretDialog } from '../dialogs';
import { errorText, useOptions, useStrategy } from '../hooks';
import { SECRET, SECRET_PRESETS, secretValueProblem, type SandboxEntity, type SecretEntity } from '../model';
import { Button, CheckIcon, CopyButton, ExternalIcon, Field, KeyIcon, Modal, Notice, Problem, Spin, Switch, TextInput } from '../ui';
import { signInName, type AgentAuth, type CodingAgent, type Refusal } from './agents';

/** What a person does about an agent's sign-in, told to the machine. */
export interface SignInActions {
  connect: (agent: string) => void;
  code: (agent: string, code: string) => void;
  cancel: (agent: string) => void;
  disconnect: (agent: string) => void;
}

/** A primary button, as a link: what it opens is another site's page. */
const LINK = 'inline-flex h-7.5 items-center justify-center gap-1.5 whitespace-nowrap rounded-control bg-fg px-3 text-sm font-medium text-on-fg shadow-xs '
  + 'transition-colors touch:min-h-tap hover:bg-fg/85 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

const presetOf = (name: string) => SECRET_PRESETS.find((each) => each.name === name);
/** `OPENAI_API_KEY` as a person knows it: `OpenAI API key`. */
const keyName = (name: string): string => presetOf(name)?.label ?? name;

// --- by the message box ------------------------------------------------------------

/**
 * What stands between a person and a turn of this agent: nothing when it is signed in. A login on its way, one that
 * is no longer accepted, or none; and to someone who is not the owner, who to ask.
 */
export function SignInPanel({ agent, owner, disabled, actions, onKey, onSecret }: {
  agent: CodingAgent; owner: boolean; disabled: boolean; actions: SignInActions;
  /** Opens the settings at this agent's API key. */
  onKey: (agent: string) => void;
  /** Opens the dialog that adds this secret. */
  onSecret: (name: string) => void;
}) {
  const { auth, title } = agent;
  if (!auth || (auth.using !== null && !auth.expired && !auth.connecting)) return null;
  if (!owner) {
    return (
      <Notice tone="warn">
        {auth.connecting ? `The sandbox’s owner is connecting ${title}.`
          : auth.login ? `Ask the sandbox’s owner to connect ${title}.` : `Ask the sandbox’s owner to sign ${title} in.`}
      </Notice>
    );
  }
  if (auth.connecting) return <Connecting agent={agent} auth={auth} disabled={disabled} actions={actions} onKey={onKey} />;
  const plan = planSecret(agent);
  return (
    <Notice tone="warn">
      <p>
        {auth.expired ? `${title}’s ${auth.provider} sign-in is no longer accepted.`
          : auth.login ? `${title} isn’t connected in this sandbox.` : `${title} isn’t signed in in this sandbox.`}
      </p>
      {plan && <p className="mt-1"><PlanHint name={plan} /></p>}
      <Choices>
        {auth.login
          ? <Button kind="primary" disabled={disabled} onClick={() => actions.connect(agent.name)}>{auth.expired ? 'Connect again' : `Connect ${auth.provider}`}</Button>
          : plan && <Button kind="primary" onClick={() => onSecret(plan)}><KeyIcon />Add the secret</Button>}
        <Button kind="ghost" onClick={() => onKey(agent.name)}>Use an API key instead</Button>
      </Choices>
    </Notice>
  );
}

/** The secret that is the agent's plan, for one that is signed in with a secret and not in the machine. */
function planSecret(agent: CodingAgent): string | null {
  return agent.auth && !agent.auth.login ? agent.secrets.find((name) => name !== agent.auth!.key) ?? null : null;
}

const PLAN_COMMAND: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'claude setup-token' };

/** Where a plan's token comes from and where it goes: into the person's secrets, as any other. */
function PlanHint({ name }: { name: string }) {
  const command = PLAN_COMMAND[name];
  return (
    <>
      {command ? <>Run <code className="font-mono text-fg">{command}</code> on your own computer and add what it prints to</> : 'Add its token to'}
      {' '}your secrets as <code className="break-all font-mono text-fg">{name}</code>.
    </>
  );
}

/** The dialog every secret is added with, open on one of them, for the sandboxes where this one runs. */
export function AddSecret({ name, sandbox, onClose }: { name: string; sandbox: SandboxEntity; onClose: () => void }) {
  return <SecretDialog offer={useOptions()} name={name} provider={sandbox.provider} onClose={onClose} />;
}

const Choices = ({ children }: { children: ReactNode }) => <div className="mt-2 flex flex-wrap items-center gap-2">{children}</div>;

/** A login on its way: a code to type at the provider, or a code to bring back from it. */
function Connecting({ agent, auth, disabled, actions, onKey }: {
  agent: CodingAgent; auth: AgentAuth; disabled: boolean; actions: SignInActions; onKey?: (agent: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const { state, link, code, error } = auth.connecting!;
  const cancel = <Button kind="ghost" disabled={disabled} onClick={() => actions.cancel(agent.name)}>Cancel</Button>;
  const heading = <p className="text-sm font-medium">Connect {auth.provider} to {agent.title}</p>;
  const card = 'flex flex-col gap-3 rounded-window border border-line bg-surface p-3.5 text-sm';

  if (state === 'failed') {
    return (
      <Notice tone="bad">
        <p role="alert">{error || `${agent.title} could not be connected.`}</p>
        <Choices>
          <Button kind="primary" disabled={disabled} onClick={() => actions.connect(agent.name)}>Try again</Button>
          {onKey && <Button kind="ghost" onClick={() => onKey(agent.name)}>Use an API key instead</Button>}
          <Button kind="ghost" disabled={disabled} onClick={() => actions.cancel(agent.name)}>Close</Button>
        </Choices>
      </Notice>
    );
  }
  if (state === 'starting' || state === 'checking' || !link) {
    return (
      <section aria-label={`Connect ${agent.title}`} className={card}>
        {heading}
        <p role="status" className="flex items-center gap-2 text-muted"><Spin />{state === 'checking' ? 'Checking the code…' : state === 'starting' ? 'Getting a sign-in page…' : 'This sign-in page can’t be opened from here.'}</p>
        <div>{cancel}</div>
      </section>
    );
  }
  const open = (
    <a href={link} target="_blank" rel="noopener noreferrer" className={LINK}>
      Open {auth.login === 'paste' ? `${auth.provider} sign-in` : 'sign-in page'}<ExternalIcon />
    </a>
  );
  if (state === 'code') {
    return (
      <form aria-label={`Connect ${agent.title}`} className={card} autoComplete="off"
        onSubmit={(event) => { event.preventDefault(); if (typed.trim() && !disabled) { actions.code(agent.name, typed.trim()); setTyped(''); } }}>
        {heading}
        <p className="text-muted">Sign in on {auth.provider}’s page, then paste the code it gives you here.</p>
        <div>{open}</div>
        <Field label="Code from the sign-in page">
          {(field) => (
            <TextInput {...field} value={typed} spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off"
              onChange={(event) => setTyped(event.target.value)} className="w-full font-mono" />
          )}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={disabled || !typed.trim()}>Connect</Button>
          {cancel}
        </div>
      </form>
    );
  }
  return (
    <section aria-label={`Connect ${agent.title}`} className={card}>
      {heading}
      <p className="text-muted">Open {auth.provider}’s sign-in page and enter this one-time code there.</p>
      {code && (
        <div className="flex items-center gap-1 self-start rounded-control bg-surface-2 py-1 pl-3 pr-1">
          <span aria-label="One-time code" className="font-mono text-base font-semibold tracking-[0.08em] text-fg">{code}</span>
          <CopyButton text={code} label="Copy the code" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">{open}{cancel}</div>
      <p role="status" className="flex items-center gap-2 text-muted"><Spin />Waiting for you to finish…</p>
      {auth.provider === 'ChatGPT' && (
        <p className="text-xs text-muted">Refused there? Turn on device code login in ChatGPT’s security settings, then try again.</p>
      )}
    </section>
  );
}

// --- the settings --------------------------------------------------------------------

/** How every coding agent of the sandbox signs in, for its owner: a dialog, and on a phone a sheet from below. */
export function SignInSettings({ sandbox, agents, at, disabled, error, actions, onSecret, onClose }: {
  sandbox: SandboxEntity; agents: CodingAgent[]; disabled: boolean; error: Refusal | null; actions: SignInActions;
  /** The agent whose API key the settings were opened for. */
  at: string | null; onSecret: (name: string) => void; onClose: () => void;
}) {
  const me = useAuth().principalEntityId;
  const query = useEntityQuery({ typeIds: [SECRET], where: equal('owner', me ?? ''), all: true });
  const secrets = (useEntities(query.ids) as SecretEntity[])
    .filter((secret) => !secret.deleted && (!sandbox.provider || secret.provider === sandbox.provider));
  return (
    <Modal title="Sign-in settings" sheet onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Problem>{error?.message}</Problem>
        <ul className="flex flex-col divide-y divide-line-soft">
          {agents.filter((agent) => agent.auth).map((agent) => (
            <AgentRow key={agent.name} agent={agent} auth={agent.auth!} sandbox={sandbox} secrets={secrets} known={!query.loading}
              wanted={at === agent.name} disabled={disabled} actions={actions} onSecret={onSecret} />
          ))}
        </ul>
        <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted">
          <li>A connected account lasts as long as this sandbox, and anyone you give edit access to can use it.</li>
          <li>An API key is billed by its provider. These switches are for this sandbox’s Agents window; its terminals can always use the secrets you stored.</li>
        </ul>
      </div>
    </Modal>
  );
}

function AgentRow({ agent, auth, sandbox, secrets, known, wanted, disabled, actions, onSecret }: {
  agent: CodingAgent; auth: AgentAuth; sandbox: SandboxEntity; secrets: SecretEntity[]; known: boolean; wanted: boolean;
  disabled: boolean; actions: SignInActions; onSecret: (name: string) => void;
}) {
  const { run, busy, error } = useStrategy();
  const key = secrets.find((secret) => secret.name === auth.key) ?? null;
  const plan = auth.using ? null : planSecret(agent);
  const picked = sandbox.api_key_agents ?? [];
  const allowed = picked.includes(agent.name);
  /**
   * Whether the provider's key is being typed in. Until the person chooses, whether the settings were opened for it:
   * only once the secrets are known, which may be after this row is first shown.
   */
  const [chosen, setAdding] = useState<boolean | null>(null);
  const adding = chosen ?? (wanted && known && !key);
  /** Whether the running sandbox could not be told of the last change: it takes it when it is next started. */
  const [missed, setMissed] = useState(false);

  /** Turns this agent's switch in the sandbox's settings, leaving the other agents' as they are. */
  const choose = async (on: boolean): Promise<boolean> => {
    const others = picked.filter((name) => name !== agent.name);
    const answer = await run<{ reached?: boolean }>(SandboxStrategies.updateSandbox(sandbox.entity_id, {
      api_key_agents: on ? [...others, agent.name] : others,
    }));
    if (answer) setMissed(answer.reached === false);
    return answer !== null;
  };
  const allow = async (on: boolean) => {
    if (on && !key) { setAdding(true); return; }
    setAdding(false);
    if (on !== allowed) await choose(on);
  };
  const store = async (value: string) => {
    const saved = await run(SandboxStrategies.setSecret(null, {
      name: auth.key, value, hosts: presetOf(auth.key)?.hosts ?? [], provider: (sandbox.provider ?? undefined) as never,
    }));
    if (saved && (allowed || await choose(true))) setAdding(false);
  };

  return (
    <li className="flex flex-col gap-2.5 py-3.5 first:pt-0 last:pb-0" aria-label={agent.title}>
      <div className="flex min-h-7.5 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="text-sm font-semibold">{agent.title}</h3>
          <span className="flex items-center gap-1 text-xs text-muted">
            {auth.using && !auth.expired && <span className="text-good"><CheckIcon /></span>}{statusLine(agent, auth)}
          </span>
        </div>
        {auth.login && !auth.connecting && auth.using !== 'api_key' && (auth.using === 'plan' && !auth.expired
          ? <Button disabled={disabled} onClick={() => actions.disconnect(agent.name)}>Disconnect</Button>
          : <Button disabled={disabled} onClick={() => actions.connect(agent.name)}>{auth.expired ? 'Connect again' : `Connect ${auth.provider}`}</Button>)}
        {plan && <Button onClick={() => onSecret(plan)}>Add the secret</Button>}
      </div>
      {plan && <p className="text-xs text-muted"><PlanHint name={plan} /></p>}
      {auth.connecting && <Connecting agent={agent} auth={auth} disabled={disabled} actions={actions} />}
      <div className="flex items-center touch:min-h-tap">
        <Switch checked={allowed || (adding && !key)} disabled={busy || !known} onChange={(on) => { void allow(on); }}
          label={`Let ${agent.title} use my ${keyName(auth.key)}`} />
      </div>
      {adding && !key && <StoreForm name={auth.key} busy={busy} onSave={store} onCancel={() => setAdding(false)} />}
      <Problem>{error && errorText(error)}</Problem>
      {missed && (
        <Notice tone="warn">
          The sandbox hasn’t taken this yet. Stop and start it, or create it again if it was made before this setting existed.
        </Notice>
      )}
    </li>
  );
}

function statusLine(agent: CodingAgent, auth: AgentAuth): string {
  if (auth.using === 'api_key') return `Using your ${keyName(auth.key)}`;
  if (auth.expired) return `${auth.provider} sign-in no longer accepted`;
  if (auth.using === 'plan') return auth.login ? `Connected to ${signInName(agent)}` : `Using your ${auth.provider} plan`;
  return signInName(agent);
}

/** An API key typed where it is needed. It goes to the sandbox provider's store and can't be read back. */
function StoreForm({ name, busy, onSave, onCancel }: {
  name: string; busy: boolean; onSave: (value: string) => void; onCancel: () => void;
}) {
  const [value, setValue] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const problem = secretValueProblem(value);
  const help = presetOf(name)?.help ?? `Stored as ${name}.`;
  return (
    <form ref={form} autoComplete="off" className="flex flex-col gap-2.5 rounded-window bg-surface-2 p-3"
      onSubmit={(event) => { event.preventDefault(); if (!problem && !busy) onSave(value.trim()); }}>
      <Field label={keyName(name)} error={value ? problem : null}
        hint={help.split('`').map((part, index) => (index % 2 ? <code key={index} className="font-mono text-fg">{part}</code> : part))}>
        {(field) => (
          <TextInput {...field} data-autofocus autoFocus type="password" autoComplete="new-password" spellCheck={false} value={value}
            onChange={(event) => setValue(event.target.value)} className="w-full font-mono" />
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button kind="primary" type="submit" busy={busy} disabled={!!problem}><KeyIcon />Save and use it</Button>
        <Button kind="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
