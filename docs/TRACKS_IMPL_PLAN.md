# Tracks — implementation plan

Implements `docs/TRACKS_TDD.md` and `docs/TRACKS_PRODUCT_SCOPE.md` (gc-product PR #6) as
`apps/tracks/`, built the way Stacks was (PR #3): backend, agent views, web views, unit
tests, spec tests, then browser tests and screenshots.

## Context

- **What exists.** PR #6 is docs only: a product scope and a 1,737-line technical design
  with requirements R1–R13, entity classes, policy, 20 strategies, queries, six web views,
  nine agent views and about 30 invariants. No Tracks code exists.
- **What to mirror.** Stacks (`apps/stacks/`) is the pattern: entities + `EntityModel`
  storage, closed-allowlist policy, strategies with `param_schema`, an agent frontend
  package, `defineView` web views, 65 unit tests, 14 live spec scenarios, vitest tests.
- **What Stacks does not give us.** Three things this plan has to add:
  - **Browser tests of an app.** Stacks has none; the Playwright specs cover only gc's
    shell. Tracks' browser suite is new.
  - **Screenshots.** The repo holds no images and no screenshot mechanism, and PR #3 has
    none attached. This plan adds a screenshot spec.
  - **Shared UI kit, drag library, toasts, optimistic updates.** None exist. Stacks'
    `shared.tsx` controls are private to Stacks.
- **Base.** `main` has moved past PR #6's base (workspace styling and dock changes merged).
  `main` is merged into `tracks-tdd`, and the build is committed there.

## Decisions needed before or during Stage 0

Defaults are what I will do unless told otherwise.

| # | Decision | Default |
|---|---|---|
| 1 | **Scope beyond the TDD.** The TDD leaves out assignee, priority, due dates, field history and notifications (its open items). A production task tracker is expected to have at least assignee. | Build the TDD as written. Add **assignee** (one principal per work item, "Assigned to me" on Home, avatar on cards, filter) as a TDD amendment in the same PR. Leave the rest out. |
| 2 | **Type colours** (TDD open item). `APP_STYLING.md` allows only neutral and status colours inside an app. | Amend `APP_STYLING.md`: type badges may tint with a hue token at low alpha. Built-ins get colours (epic, feature, story, task, bug each distinct). |
| 3 | **Tracks' hue.** Free: Saffron, Moss, Harbor, Cobalt. | **Cobalt.** In the dock it sits after Ember (Stacks), not beside Lagoon. |
| 4 | **Drag and drop.** Stacks uses native HTML5 drag, which has no keyboard or touch support and no drop animation. | Add `@dnd-kit/core` + `@dnd-kit/sortable` to `apps/tracks/react_frontend` for the board and outline. |
| 5 | **PR shape.** | Decided: everything is committed to `tracks-tdd`, PR #6, one commit per stage. |

## Stage 0 — Environment and framework facts (first, half a day)

The sandbox has Python 3.13, Node 22, Docker, Chromium and Playwright.
`graphcore-distro` 0.6.2 installs from the package index.

1. `pip install -r backend/requirements.txt`; start Postgres and Redis from their binaries;
   `graphcore db create`, `graphcore migrate`.
2. Prove each test tier runs before writing code:
   - `python manage.py test` (existing 96 tests pass);
   - `python -m graphcore.testing.live stacks` (14 scenarios pass);
   - `npm ci && npm test` (vitest), and the frontend build;
   - the web app in Chromium, signed in.
3. **Sign-in for the browser tier works here** (checked 2026-11-25). `dockerd` starts
   by hand; `quay.io` is blocked, so pull `keycloak/keycloak:26.6` from Docker Hub and
   tag it `quay.io/keycloak/keycloak:26.6` before `graphcore infra up`. Playwright needs
   the pre-installed Chromium (`launchOptions.executablePath`) in a local, uncommitted
   config. The shell specs pass through a real Keycloak sign-in.
4. Read `graphcore docs distro/app-design`, `entities`, `writing-strategies`,
   `custom-authorization`, `agent-views`, `frontend`, `spec-tests`. Confirm the pieces the
   TDD uses that Stacks does not: manifest `Record` with `parent` and `Grant`,
   `try_acquire_lock`, `ContainsValue` / `InValues` / `Range` predicates (backend and
   React), `Host`, `OpenLink`, static files for the catalog icon, `dependent_on`.
   Anything that differs from the TDD is recorded as a TDD correction.
5. `graphcore startapp tracks`; commit the scaffold.

## Stage 1 — Backend, test-first

Files under `apps/tracks/backend/tracks/`, mirroring Stacks: `apps.py`,
`entities/tracks.py`, `models.py`, `persistence.py`, `migrations/0001_initial.py`,
`manifests.py`, `authorization.py`, `routes.py`, `strategies/`, `tests/`, `specs/`.

Each slice is: write the unit tests for its invariants (Appendix I), then the code.

| Slice | Code | Tests (class in `tests/`) |
|---|---|---|
| 1a Entities and built-ins | 10 entities and models (Appendix B), manifest (F.1), policy (Appendix D) | `BuiltinTests`: one set per deployment, readable by anyone, no strategy changes it, `migrate` twice is a no-op |
| 1b Projects | `CreateProject`, `UpdateProject` | `ProjectTests`: personal vs in a container, delete takes everything, `CreateEntity` refused for every type |
| 1c Types and statuses | `Create/Update` for work item types, artifact types, statuses; `DeleteType`, `DeleteStatus`; shared `slugs.py` (form check, resolve project-then-built-in, lock) | `TypeTests`, `StatusTests`: slug form, write-once, uniqueness with built-ins, lock contention gives `Conflict`, in-use delete refused with count, built-in update refused |
| 1d Work items | `CreateWorkItem`, `UpdateWorkItem` | `WorkItemTests`: slug resolution on write, `fields` merge and null removal, `references` form and no repeats, `description` needs `base_version`, stale edit is `Conflict` with current version, independent field edits both apply |
| 1e Moving | kernel `ReparentChild`, `ReorderChild` on the allowlists | `MoveTests`: subtree moves, access follows the new project, unresolved custom slug after a move still accepts every other strategy, boards/types/statuses cannot leave |
| 1f Boards | `CreateBoard`, `UpdateBoard` | `BoardTests`: defaults to every status in listing order, unknown slug refused, board query matches Appendix G |
| 1g Artifacts and review | `AttachArtifact`, `UpdateArtifact`, `RequestReview`, `DecideReview`; pure `review_status()` | `ArtifactTests`, `ReviewTests`: link form, title default, one open review, re-request changes reviewer, note required for changes, second decision is `Conflict`, `base_version`, decided review immutable, link change touches no review, orphan open review ignored |
| 1h Comments | `CreateComment`, `UpdateComment` | `CommentTests`: thread vs reply inferred, reply-to-reply lands in the thread, blank refused, author-only body, `resolved` only on threads, viewer comments, editor deletes any |
| 1i Access | — | `AccessTests`: viewer/editor/admin matrix over every strategy; only projects accept grants |

Shared pieces: `strategies/_schema.py` (slug, id, URL and link fragments), `tests/support.py`
with `TracksTestCase` builders (`project()`, `item()`, `artifact()`, `in_review()`).
Target: about 110 unit tests, one or more per invariant, tracked in a checklist against
Appendix I.

If decision 1 is accepted, `assignee` is a typed, indexed column on `WorkItem`, set by
`CreateWorkItem` / `UpdateWorkItem`, validated as a principal like `reviewer`.

## Stage 2 — Agent views

`apps/tracks/backend/tracks_agent_frontend/agent_views.py`: the nine views of H.3 with
their tool lists, `decide_review` listed only while a review is open, linked entities
placed in full on the artifact view, `ctx.more` notices on long lists.

`tests/test_agent_views.py`: about 20 tests. Each place's text sections and exact tool
tuple; an agent run of the Attach-and-review example through `call_tool` only.

## Stage 3 — Live spec tests

`specs/dsl.py` (`Person` verbs in Tracks' vocabulary: `creates_a_project`, `adds`,
`moves_card`, `attaches`, `requests_review`, `approves`, `requests_changes`,
`comments_on`, `inbox`, agent verbs) and `specs/test_tracks.py`.

About 28 scenarios: at least one per requirement R1–R13, and every worked example in
Appendix J as its own scenario (shared project, custom type, custom status, attach and
review over two rounds, agent decides, two decisions, stale description, move to another
project, composite artifact, references, pipeline). Live updates are asserted over the
WebSocket (`connects().sees(...)`) for a card move and a decision. R13 scenarios run the
same flow once over HTTP and once over `/mcp`.

Add the `python -m graphcore.testing.live tracks` step to `.github/workflows/tests.yml`.

## Stage 4 — Web client foundation

`apps/tracks/react_frontend/` (`tracks-frontend`): `package.json`, `index.ts`,
`style.css` (accent, prose), generated strategy builders, a `tracks` project in
`vitest.config.mts`, the dock hue in `apps/workspace/react_frontend/shared.tsx`
(`HUE_TILES`) and the hue table in `docs/APP_STYLING.md`.

- **`ui/`**: Button, IconButton, inputs, Select/Combobox, Menu, Popover, Dialog, Tabs,
  Tooltip, Badge, Avatar, Toast, EmptyState, skeletons, icons. Start from Stacks'
  `shared.tsx` patterns; tokens only, no raw colours, both themes.
- **`model/`** (pure, unit-tested): `resolveSlug`, type and status listing order,
  `reviewStatus`, inbox filtering and sorting (Appendix G's client rules), board
  partitioning and left-out statuses, link classification (entity / remote / URL),
  relative time.
- **`data/`**: `useBuiltins` (read once), `useProjectVocabulary(projectId)`,
  `useLatestReviews(artifacts)`, `useAction` (runs a strategy, toasts a refusal, returns
  typed errors).
- **Optimistic moves**: a small pending-overlay store so a dragged card or changed status
  shows at once, settles on the broadcast, and reverts with a toast on refusal.

## Stage 5 — Views

Built in this order so each is usable when it lands. Every view has a real `fallback`
skeleton, empty state, error state, deleted/forbidden state, and a narrow layout.

1. **Home** (`tracks.home`): My projects, Shared with me, inbox link with count, create
   project dialog.
2. **Project** (`tracks.project`): header with share and menu; tabs.
   - **Outline**: virtualised tree, expand state in view state, inline create with
     level-aware type suggestions, drag to reorder and nest, move dialog (across
     projects), multi-select with bulk status change and delete, text and type/status
     filter.
   - **Settings**: built-ins shown read-only; custom types, artifact types and statuses
     with create, edit, reorder, delete (in-use refusal shown with the count); the
     "add this status to boards" step on status create; sharing via `AccessPanel`.
3. **Work item** (`tracks.work_item`): issue layout of H.2. Inline title edit, Markdown
   description with `useEditable` and side-by-side merge on conflict, children,
   artifacts with status pills, side panel (status, type, custom fields, references with
   picker), Activity with threads, replies, resolve, edit, delete, draft kept in view
   state, Cmd/Ctrl+Enter.
4. **Board** (`tracks.board`, and inline in the project's Boards tab): columns, cards
   (type badge, title, parent path, artifact/review indicators), drag between columns
   and within a parent, keyboard drag, quick-add per column, left-out statuses with
   counts and "add column", board settings (types, columns, order), filter.
5. **Artifact** (`tracks.artifact`): review state and history, links as tabs with
   `EntityView` inline or the unavailable/URL cards, Request review / Change reviewer
   with a people picker, Approve, Request changes with required note, conflict handling
   that keeps the note, comment threads.
6. **Inbox** (`tracks.inbox`): three preloaded lists, detail pane in its own `Loading`
   boundary, j/k and Enter navigation, decide in place, list collapses to a single
   column on a narrow frame.
7. **Pipeline** tab: artifacts by work item with status, filter by type and status.

Vitest per view (about 80 tests with the model tests): strategy payloads sent for each
control, conflict flows, inbox filtering, board partitioning, unresolved-slug badges,
optimistic revert.

## Stage 6 — Product-grade pass

A written checklist, each line verified in the browser and ticked in the PR:

- **Keyboard**: every action reachable; focus rings; focus returns after dialogs and
  menus; `c` create, `/` filter, `?` shortcut sheet, Esc closes; keyboard drag.
- **Accessibility**: roles and labels on tree, tabs, menus, dialogs, drag handles; live
  region for toasts and moves; contrast in both themes.
- **States**: loading, empty, error, forbidden, deleted, unresolved type/status,
  unavailable link, long titles, 500-item board and 2,000-item outline.
- **Feedback**: nothing silent. Toast with undo for delete-free actions (status, move);
  confirm dialog naming what a delete takes with it (child count).
- **Layout**: 280px to full screen; inside a workspace window, focus mode, and standalone
  tab; light and dark.
- **Live**: two sessions side by side; edits, moves, decisions and comments appear
  without reload and never clobber a draft.
- **Links**: every cross-view link is an `OpenLink`; refresh and back/forward keep place.
- **Copy**: one voice, sentence case, plain error text for every refusal code.

## Stage 7 — Browser tests and screenshots

Playwright, in `react_frontend/tests/integration/`, on the existing helpers
(`openWorkspace`, `resetWorkspaces`, `frameOf`, `focusWindow`, `runStrategy`), plus a
second signed-in user for sharing and review.

- `tracks.spec.ts` (standalone page) and `tracks-window.spec.ts` (inside a workspace
  window): about 25 specs covering the Appendix J flows through the real UI. Create a
  project and nest items; drag a card and see it on a second board and in a second
  session; custom type and status end to end; attach a Stacks document, request review,
  decide from the inbox with the document inline; two-decision conflict; stale
  description merge; viewer sees refusals; move across projects; comments and resolve;
  keyboard-only pass of the main flow; dock tile hue.
- `tracks.screens.spec.ts`: seeds a realistic project, then captures every view in light
  and dark at window size and narrow width into `docs/screenshots/tracks/`. These go in
  the PR description and double as the visual review set.
- An axe accessibility scan on each view.

## Stage 8 — Ship

- Docs: `TRACKS_TDD.md` corrections and resolved open items, `APP_STYLING.md` (hue, type
  colour rule), a short "Tracks" section in `README.md`.
- Backend image: no new system dependency expected.
- PR with the checks table Stacks used (unit, spec, vitest, build, browser), the Stage 6
  checklist, and screenshots.

## Verification

| Tier | Command | Passes when |
|---|---|---|
| Unit | `cd backend && python manage.py test` | every Appendix I invariant has a test; all pass |
| Spec | `cd apps/tracks/backend && python -m graphcore.testing.live tracks` | R1–R13 and every worked example pass over HTTP, WebSocket and MCP |
| Web unit | `npm test` | model, data and view tests pass |
| Build | `npm -w gc_product-frontend run build` | type check and build clean |
| Browser | `npm run test:integration` | Tracks specs pass standalone and in a window |
| By eye | screenshot set + Stage 6 checklist | every line ticked, both themes |
| As an agent | connect to `/mcp`, run the Attach-and-review example with `open` / `call` | same result as the web flow |

## Not in this plan

Sprints, story points, burndown, gates, templates, importing boards, notifications and
mentions, field history in Activity, archiving, PR state from the code host, reviewers
outside the project, inline links from another deployment. All are out of scope in the
product scope or open in the TDD.
