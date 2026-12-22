# Tracks — Technical Design

## Introduction

Tracks is where a person manages work done by people and by agents. A
project holds work items and shows them on boards: one column per horizon,
filtered as each board says. A board answers two separate questions about
every item and keeps them on two separate axes. *When do we
mean to do this?* is the item's horizon: an intention, set by a person and
changed freely in either direction. *How far along is it?* is the item's
stage: a fact, moved by doing the work. A stage is either work or a review.
A work stage says who does it and which artifact it hands over (a pull
request, a document, something from another app, or nothing). A review stage
is the owner's: they look at what the work stage before it handed over, and
approve it or send the item back to that stage. The flow is the same whoever
does the work, so a plan written by an agent and a fix made by the owner both
wait at the review that follows them.

Tracks is code: entity types, strategies, a policy, routes, web views and
agent views, installed under the app id `tracks`. It has no entity of its
own. Every project, work item, type, stage run, board and comment is an
ordinary entity, found by containment or by query, and every client (web,
agent, CLI) reaches it through the same strategies and the same queries.

Tracks does not provide a status field, status-column boards, sprints,
estimates, capacity or burndown, custom fields, moving a work item between
projects, or any integration with a code host: a
pull request is text Tracks stores and never reads. Tracks does not depend
on the agents app: an agent is an entity identifier to it.

## Definitions

| Term | Meaning |
| --- | --- |
| Project | A `tracks.Project`: a named container of work items, their types and its shared boards. A grant on a project reaches everything inside it. |
| Shared project | A project created inside another entity. It has that container's access in addition to its own grants. |
| Personal project | A project with no parent, owned by its creator, visible to others only through grants on it. |
| Work item (item) | A `tracks.WorkItem`: one tracked thing in a project. |
| Label | An item's number written after its project's prefix: `BILL-12`. Numbers are unique in a project and never reused. Not to be confused with an item's `labels`, its free-text tags. |
| Horizon | One entry of a project's ordered list `horizons`, soonest first: `{id, name}`. It says when the project means to do the items in it. It carries no behaviour. |
| Intake | The horizon a project's `intake` names: where a new item lands when its request names no horizon, and where it waits until someone places it. Null means the project has none, and new items land in its last horizon. It is a horizon like any other: being the intake is only that default. |
| Board order | The order of a project's work items among its children, kept by the kernel (`sibling_position`), the same on every board. Within a horizon it means priority: higher is sooner. |
| Work item type (type) | A `tracks.WorkItemType`: a kind of item in one project, named by its `slug`, with a look and an ordered list of stages. |
| Stage | One entry of a type's ordered list `stages`: `{id, name, kind, doer, hands_over}`. |
| Work stage | A stage with `kind: work`: its doer does it and hands over its artifact, and the item moves to the next stage. |
| Review stage | A stage with `kind: review`: the owner decides on what the nearest work stage before it handed over. It always falls to the owner and never comes before every work stage. |
| Doer | Who a stage falls to. A work stage with `doer: agent` falls to the item's agent, or to its owner when the item has no agent; one with `doer: owner`, and every review stage, falls to the owner. |
| Artifact | One entry of a project's list `artifacts`: `{id, name, form, entity_type}`, something a work stage can hand over. A project starts with Pull request (`text`) and Document (`document`) and names its own. |
| Form | How an artifact is given: `text` (one line of anything: a link, a number, a sentence; never checked), `document` (Markdown written on the item) or `entity` (the identifier of something in another app, of `entity_type` when it names one). |
| Owner | The person in a work item's `owned_by`: who answers for the item and does its reviews. Distinct from the kernel's `owner`, which is whoever created the entity. |
| Agent | The entity identifier in a work item's `agent`: the agent doing the work. Tracks requires only that the caller can read it. An agent acts over MCP as the person who runs it. |
| Stage run (run) | A `tracks.StageRun`: one time its work item was in one stage, recording who it fell to and what was handed over (a work stage) or decided (a review stage), with the note that sent it back when one did. |
| Attempt | A run's ordinal within its stage on its item: 1, then one more each time the item comes back to that stage. |
| `Decision` | Enum of the owner's answer in a review stage: `approved`, `changes_requested`. |
| Not started | An item that is not done and whose `stage` is null. |
| Started | An item whose `stage` is set: it is in that stage of its type. |
| Done | An item whose `done_at` is set. Open is the opposite. |
| Start rule | The item's own three fields that say when it starts by itself: `start_in` (a horizon id, or null for "started by hand"), `waits_for` (items that must be done first) and `not_before` (a moment). |
| Ready | An item its start rule allows to start now (see Starting). |
| State | What a client derives for one item, for display and filtering, the first that applies: `done`; `in_review` (in a review stage); `in_progress` (in a work stage); `blocked` (not started, and an item it waits for is open); `not_started`. |
| Parent item | The work item named by an item's `parent_item`: the item it is under. Hierarchy is this reference, not containment. |
| Board | A `tracks.BoardView` (the type id keeps the name it was given as a "board view"): a named filter over its project's work, shown as a tab. A project has boards. Distinct from a kernel `View`, which holds one person's interface state. |
| Shared board | A board inside its project: everyone who reads the project sees it. |
| Personal board | A board with no parent, owned by its creator, who alone sees it. It names its project in `project` and is deleted with it. |
| `TypeColor` | Enum of a type's badge tint: `none`, `ember`, `saffron`, `moss`, `lagoon`, `harbor`, `cobalt`. |
| Comment | A `tracks.Comment`: a Markdown remark by one author. A thread is a comment whose parent is a work item; a reply is a comment whose parent is a thread. |
| Base version | The entity `version` a client's edit was made against. |
| `contained_by` | A type's policy argument naming the types its parent may have; a type that declares it is never top-level. |
| `dependent_on` | Type metadata naming reference fields: the entity is deleted when an entity one of them names is deleted. |
| `granted_to_me` | A query flag restricting results to entities the viewer holds a grant on, directly or through a group, excluding grants to `PUBLIC`. |
| Kernel permissions | `Read`, `Write`, `Create`, `Delete` and `ManageAccess`: the permissions every app's roles share. |

## Requirements

**R1 — Projects and sharing.** A person creates a project for themselves,
or inside a container they may create in. They rename it, describe it and
set the prefix of its item numbers. An administrator of a project grants a
person or group `viewer`, `editor` or `admin` on it, and the grant reaches
everything in the project; nothing inside a project is shared on its own.
Only an administrator deletes a project.

**R2 — Horizons are the project's own and carry no behaviour.** A project
starts with the horizons Intake, Now, Next and Later. An editor renames,
reorders, adds and removes them. No horizon is special: renaming or removing
one breaks nothing, and removing one that holds items asks where they go. A
project names at most one of its horizons as its intake, where new items
land; an editor names another or none, and removing that horizon leaves the
project without one. Being the intake gives a horizon nothing else.

**R3 — Placing work in a horizon and an order.** An editor puts an item in
any horizon, in either direction, at any time, and orders items by hand.
Order within a horizon means priority. A new item lands last in the horizon
it names; one that names none lands in the intake and waits there until
someone places it, or in the last horizon when the project has no intake.

**R4 — Types with stages, configurable and never forced.** Every item has
a type. A project starts with a copy of each built-in type in the type
catalog (Epic, Feature, Task, Coding task, Bug, Research, Design doc), and an
editor adds, changes and deletes types: from scratch, or as a copy of a
catalog type, so a type added to the catalog later reaches projects made
before it. A type has zero or more stages, each
work or a review; a work stage says who does it and what it hands over, and
a review follows the work it reviews. A type with no stages is open, then
done. An editor moves an item by hand to any stage of its type, back or
forward, and marks any item done from any point, skipping the stages left.

**R5 — An item starts by its own rule.** An item starts by itself when it
sits in the horizon its own `start_in` names, nothing it waits for is open,
and its `not_before` has passed. The rule is the item's, defaulted from its
type and changed per item. An item whose `start_in` is empty starts only by
hand, and an editor starts any unstarted item by hand whatever its rule
says.

**R6 — Work stages hand over artifacts; review stages are the owner's.**
Finishing a work stage hands over its artifact, in whatever words the
doer gives, and moves the item to the next stage, or to done after the last.
That is the same whoever did the work: an owner who does it themself still
meets the review that follows. In a review stage only the owner decides. A
project names its own artifacts, each given as text, a document or
something from another app.

**R7 — Sent back and attempts.** In a review the owner approves, and the
item moves on, or requests changes with a note saying what should change,
and the item goes back to the work stage before the review as a new attempt,
carrying the note. Every attempt stays on the item with what was handed
over, who decided, and the note.

**R8 — Done, reopen and what was waiting.** When an item becomes done,
every item that waited only for it starts if its own rule allows. An editor
reopens a done item: one marked done part-way is back in the stage it was
in; one that finished its last stage is not started.

**R9 — Hierarchy and waits-for links.** An item sits under another item of
its project, to any depth, and waits for other items of its project.
Neither relation contains a cycle. Deleting an item deletes the items under
it.

**R10 — Boards, shared or personal.** A project has boards: named filters
over its work (by type, subtree, owner, agent, label and state). An editor
adds a board for everyone on the project, or a personal one that only they
see; changes and deletes them; and reorders the shared ones. A personal
board is deleted with its project. A project starts with the shared boards
All work, My reviews and Roadmap.

**R11 — Comments.** Anyone who can read a work item comments on it, replies
to any comment, and resolves or reopens its threads. Only a comment's
author edits its text.

**R12 — Clients.** Every requirement above is available to the web client
and to an agent connected over MCP, through the same strategies, with
identical authorization.

**R13 — Agents on work items.** A work item keeps its conversations with
agents, and what it was given when it started (a sandbox), inside itself:
whoever reads the item reads them, without reaching the agent. Each person
names their own default agent. When an item's owner starts it, or moves it
into one of the agent's stages, Tracks asks the agent to do the stage, in the
item's latest conversation or a new one with the item's agent or the
owner's default; an item can switch this off. Someone else's action never
starts an agent or makes anything on an item, and only the owner starts or
nudges an agent on it by hand. Nothing recovers a stalled agent by itself.

**R14 — Links and layouts.** A work item links to things that live
elsewhere (a design doc in a stack, a diagram, another item) by a key, such
as `design_doc`, without moving them: each keeps its own place and access,
and someone who cannot read it sees only that it is linked. A type lays out
how its items look when open: its tabs in order, the overview always among
them and opened on when first, the built-in tabs once each, and one linked
tab per key. Anyone who can change the type changes its layout; anyone who
can change an item changes its links.

## Architecture

### Code layout

Files are split by concern, the same way in each layer:

| Where | Holds |
| --- | --- |
| `backend/tracks/entities/` | One module per concern: `projects.py` (Project, Horizon, Artifact), `item_types.py` (WorkItemType, Stage, Tab, Layout), `work_items.py` (WorkItem, StageRun), `boards.py`, `comments.py`, `settings.py`, `catalog.py` |
| `backend/tracks/strategies/` | `projects.py`, `item_types.py`, `work_items.py` (fields, links, place), `stages.py` (start, hand over, decide, move, done, reopen), `agents.py`, `boards.py`, `comments.py`; shared: `_common.py` (base class, lookups, checks), `_items.py` (entering stages, finishing, board order), `_schema.py` |
| `backend/tracks/` | `models.py`, `persistence.py`, `authorization.py`, `routes.py`, `catalog.py` (the built-in types), `manifests.py` (declares the catalog), `defaults.py` (what a new project starts with), `numbers.py` (item counter), `upkeep.py` (the periodic start) |
| `backend/tracks_agent_frontend/` | One module per place (`home`, `projects`, `work_items` with stage runs, `item_types`, `catalog`, `boards`, `comments`), with what they share in `words.py` |
| `react_frontend/model/` | Pure TypeScript, no React: `entities` (the wire types), `board`, `state`, `filters`, `layout`, `format` |
| `react_frontend/ui/`, `ui.tsx` | Controls, `icons`, `marks`, `floating` (menus, pickers, modals), `toasts` |
| `react_frontend/hooks/`, `shell/` | Data and device hooks; the page header, dialogs, shortcuts and pane |
| `react_frontend/board/`, `item/`, `settings/`, `home/` | The views: a project's board or list; an open item and its tabs (`item/stages/` for the Stages and Artifacts tabs); settings (`TypeCatalog` adds a type) and the layout builder; home |

### Entity model

| Type id | Access shape | Parent | `can_contain` | Typed fields (column-bound) |
| --- | --- | --- | --- | --- |
| `tracks.Project` | Shared or personal; shareable | Any container, or none | `WorkItem`, `WorkItemType`, `BoardView` | `name`, `description`, `prefix`, `horizons`, `intake`, `artifacts` |
| `tracks.WorkItemType` | Its project's, or the catalog's | `Project` or `Catalog` | — | `slug` (write-once), `name`, `description`, `icon`, `color`, `stages`, `start_in`, `attaches`, `layout` |
| `tracks.WorkItem` | Its project's | `Project` | `StageRun`, `Comment`, `agents.Conversation`, `sandbox.Sandbox` | `number`, `title`, `description`, `type`, `parent_item`, `horizon`, `owned_by`, `agent`, `labels`, `waits_for`, `start_in`, `not_before`, `stage`, `run`, `continue_automatically`, `links`, `opened_at`, `done_at` |
| `tracks.StageRun` | Its work item's | `WorkItem` | — | `stage`, `stage_name`, `kind`, `attempt`, `doer`, `hands_over`, `hands_over_name`, `form`, `entity_type`, `started_at`, `submitted_at`, `submitted_by`, `content`, `decision`, `decided_by`, `decided_at`, `note` |
| `tracks.BoardView` | Its project's when shared; its creator's alone when personal | `Project`, or none | — | `project`, `name`, `filter`, `show_count`, `shown_as` |
| `tracks.Comment` | Its work item's | `WorkItem` (thread) or `Comment` (reply) | `Comment` | `body`, `resolved`, `resolved_by`, `edited`, `posted_at` |
| `tracks.TracksSettings` | Its person's alone; not shareable | none | — | `person`, `default_agent` |
| `tracks.Catalog` | Readable by everyone (a `PUBLIC` viewer grant); changed only by the manifest | none | `WorkItemType` | `name`, `artifacts` |

Every field is a typed field bound to a column of the app's model. Generic
kernel strategies write only the attribute bag, so typed fields change only
through Tracks' strategies. Tracks relies on nothing in the bag.

```python
@register_entity()
class WorkItem(Entity):
    dependent_on: ClassVar[tuple] = ('parent_item',)
    number: int = 0                        # unique in its project, never reused
    title: str = ''
    description: str = ''                  # Markdown
    type: str = ''                         # a work item type's slug
    parent_item: Optional[str] = None      # the work item above it
    horizon: str = ''                      # one of its project's horizon ids
    owned_by: str = ''                     # answers for it and does its reviews
    agent: Optional[str] = None            # the agent doing the work
    labels: list[str] = []
    waits_for: list[str] = []              # work items it depends on; shown, never enforced on a start by hand
    start_in: Optional[str] = None         # the horizon it starts in by itself
    not_before: Optional[datetime] = None  # it does not start by itself before this
    stage: Optional[str] = None            # a stage id of its type; null before the first
    run: Optional[str] = None              # the StageRun of the stage it is in; null exactly when `stage` is
    continue_automatically: bool = True
    links: dict[str, str] = {}             # entities it links to, by key
    opened_at: Optional[datetime] = None
    done_at: Optional[datetime] = None     # set exactly while it is done
```

```python
@register_entity()
class BoardView(Entity):
    dependent_on: ClassVar[tuple] = ('project',)
    project: Optional[str] = None          # the project it shows; set on every board
    name: str = ''
    filter: dict = {}
    show_count: bool = False               # its tab shows how many open items match
    shown_as: ShownAs = ShownAs.BOARD      # a lane per horizon, or one list with the item open beside it
```

```python
class WorkItemModel(EntityModel):
    horizon = models.CharField(max_length=32, default='', db_index=True)
    stage = models.CharField(max_length=32, null=True, db_index=True)
    ...  # one column per typed field

def configure(entities):
    entities.bind_storage(WorkItem, WorkItemModel)   # and one per type
```

- A field with a fixed set of values is a `StrEnum`: `TypeColor`,
  `StageRun.kind` (`StageKind`), `StageRun.form` (`ArtifactForm`),
  `StageRun.decision` (`Decision`) and `BoardView.shown_as` (`ShownAs`).
  The JSON lists are typed by their entries' shapes (`Horizon`, `Artifact`,
  `Stage`, `Tab`, `Layout`, all `TypedDict`s), whose `kind`, `doer` and
  `form` take the same enums' values.
- Entities answer questions about their own fields and nothing else:
  `Project.horizon_ids()`, `artifact(id)` and `label_of(item)`;
  `WorkItemType.stage(id)`, `stage_after(id)` and `work_stage_before(id)`;
  `WorkItem.doer_of(stage)`. Reading or saving anything else is a
  strategy's job.
- A horizon and a stage are entries in a list on their project and type,
  not entities: nothing is shared, queried or ordered at their level. Items
  name them by `id`, which never changes; `name` changes freely.
- A project's `intake` is one of its horizons' ids, or null. It is a field
  of the project, not a property of the horizon, so a project has at most
  one.
- An item names its type by `slug`, which is write-once and unique in its
  project.
- Every board names its project in `project`. A shared board is also a
  child of that project; a personal board has no parent, and `dependent_on`
  deletes it when its project is deleted.
- A run copies `stage_name`, `kind`, `doer` and its artifact (`hands_over`,
  `hands_over_name`, `form`, `entity_type`) when it begins, so the record of
  an attempt reads the same after the type's stages or the project's
  artifacts are edited. What was handed over is one field, `content`,
  read by `form`.
- An item has no phase: whether it waits on its doer or on its owner is read
  from the kind of the stage it is in.
- `number` comes from the project's counter, a row of Tracks' own
  (`ItemCounter`) rather than a field of the project (see Item numbers).
  The prefix is on the project only, so changing it relabels every item.
- There is no status field. "To do / in progress / done" is derived: the
  state defined above.

### Containment and placement

```
<any container> or none
└── Project
    ├── WorkItemType
    ├── BoardView                (a shared board)
    └── WorkItem                 (every item, at every depth of the hierarchy)
        ├── StageRun
        ├── Comment (thread)
        │   └── Comment (reply)
        ├── agents.Conversation  (the agents app's; its messages inside it)
        └── sandbox.Sandbox      (the sandbox app's; made when the item starts)

BoardView                        (a personal board: no parent; `project` names its project)
TracksSettings                   (one person's own: no parent)
```

- `CreateProject` with a target creates the project inside it (a shared
  project); without one, it creates a top-level project owned by the caller
  (a personal project).
- Every other type but `BoardView` is created with a target, which is its
  parent, and declares `contained_by`, so the kernel refuses to place one at
  the top level or under any other parent, by create or by move.
- `CreateBoardView` targets the project. It makes the board a child of the
  project (a shared board) or, with `personal: true`, leaves it top-level
  and owned by the caller (a personal board). `BoardView` therefore declares
  no `contained_by`; only `CreateBoardView` and `CreateProject` create one,
  and no strategy on its allowlist moves it, so a board never changes from
  one kind to the other.
- **Containment is flat.** Every work item is a direct child of its
  project, whatever it is under in the hierarchy. The kernel's sibling
  order is therefore the board's one order, and no work item carries a rank
  of its own. The hierarchy is `parent_item`; `dependent_on` makes deleting
  an item delete the items under it, at every depth.
- A work item never leaves its project: no strategy on its allowlist moves
  it. A project moves between containers with the kernel's `ReparentChild`.
- Whether a comment is a thread or a reply follows from its parent. Threads
  are one level deep.
- Per-principal interface state (the selected tab, the open item, unsaved
  filters) is view state held in `View`s, never on Tracks entities.

### Policy

Tracks uses the kernel's default roles and requires only kernel
permissions, so any container whose roles carry `Read` and `Write` gives
its grantees the same reach into the projects it holds.

```python
def configure(policy):
    policy.define(Project, shareable=True, delete=ManageAccess(), can_contain=[WorkItem, WorkItemType, BoardView], other_strategies=False,
                  strategies={CreateProject: Create(), UpdateProject: Write(), SetHorizons: Write(),
                              CreateWorkItem: Create(), CreateWorkItemType: Create(), CreateBoardView: Create(),
                              ReparentChild: Write(), DeleteEntity: ManageAccess(),
                              CreateGrant: ManageAccess(), CreateInvite: ManageAccess()})
    policy.define(Catalog, shareable=True, can_contain=[WorkItemType], other_strategies=False, strategies={})
    policy.define(WorkItemType, contained_by=[Project, Catalog], can_contain=[], other_strategies=False,
                  strategies={CreateProject: Create(), CreateWorkItemType: Create(), UpdateWorkItemType: Write(),
                              SetHorizons: Write(), ReorderChild: Write(), DeleteWorkItemType: Delete()})
    policy.define(WorkItem, contained_by=[Project], can_contain=[StageRun, Comment, Conversation, Sandbox],
                  other_strategies=False,
                  strategies={CreateWorkItem: Create(), UpdateWorkItem: Write(), PlaceWorkItem: Write(),
                              StartWorkItem: Write(), SubmitStage: Write(), DecideStage: Write(),
                              MoveToStage: Write(), StartAgent: Write(), CreateSandbox: Create(),
                              CompleteWorkItem: Write(), ReopenWorkItem: Write(),
                              SetHorizons: Write(),
                              AddComment: Read(), ReorderChild: Write(), DeleteEntity: Delete()})
    policy.define(StageRun, contained_by=[WorkItem], can_contain=[], other_strategies=False,
                  strategies={s: Write() for s in (CreateWorkItem, UpdateWorkItem, PlaceWorkItem, StartWorkItem,
                                                   SubmitStage, DecideStage, MoveToStage, CompleteWorkItem)})
    policy.define(BoardView, can_contain=[], other_strategies=False,
                  strategies={CreateProject: Create(), CreateBoardView: Create(), UpdateBoardView: Write(),
                              DeleteWorkItemType: Write(), ReorderChild: Write(), DeleteEntity: Delete()})
    policy.define(Comment, create=Read(), contained_by=[WorkItem, Comment], can_contain=[Comment], other_strategies=False,
                  strategies={AddComment: Read(), EditComment: Read(), DeleteEntity: Delete()})
    policy.define(TracksSettings, shareable=False, can_contain=[], other_strategies=False,
                  strategies={SetDefaultAgent: Create(), DeleteEntity: Delete()})
    policy.extend(Deployment, strategies={CreateProject: Create(), CreateBoardView: Create(),
                                          SetDefaultAgent: Create()})
```

| Role | Holds | Can, in Tracks |
| --- | --- | --- |
| `viewer` | `Read` | Read; comment, reply, and resolve threads |
| `editor` | `Read`, `Write`, `Delete`, `Create` | Also create, change, place, start, submit, complete, reopen and delete work items; change horizons, the intake, types and shared boards; create personal boards; decide the reviews of items they own |
| `admin` | `Read`, `Write`, `Delete`, `ManageAccess` | Also manage access to the project, and delete it |

- Only `Project` is shareable. A grant on a project reaches every type,
  shared board, work item, run and comment in it, including those created
  later.
- A personal board is outside its project's grants. Its creator holds the
  kernel's implicit `Admin` on it and nobody else reads it, the project's
  administrators included.
- `CreateBoardView` requires `Create` on the project it targets, for either
  kind of board. A personal board has no parent, so creating one is checked
  against the deployment as well, which is why the strategy is on the
  deployment's allowlist. A viewer of a project creates no board.
- Every allowlist is closed (`other_strategies=False`): each Tracks entity
  is created and changed only by the Tracks strategy that enforces its
  rules. The generic `CreateEntity` and `SetAttributes` run on none of
  them.
- A project is deleted only with `ManageAccess`, so an editor cannot delete
  a whole project. Everything inside it is deleted with `Delete`.
- `DecideStage` requires `Write` and then refuses anyone but the item's
  owner with `Forbidden`. An owner who cannot write the item cannot decide.
  `StartAgent` is the same: `Write`, then the owner only.
- A work item admits the agents app's conversations and the sandbox app's
  sandboxes. A conversation is created by the agents app's
  `CreateConversation` (which targets the agent and names the item in
  `parent_id`), so it needs `Create` on the item and `Read` on the agent;
  sending in it needs `Write` on it and `Read` on the agent (agents R11).
  A sandbox is created by `CreateSandbox`, on the item's allowlist, which
  also needs the deployment's `sandbox.creator` role. `AttachToItem`
  needs `Write` on the item.
- Only what belongs to an item lives inside it (its runs, comments,
  conversations and sandbox). Anything else is linked: `SetLink` needs
  `Write` on the item and `Read` on the entity it links to, which keeps its
  own access. A link is not a grant: whoever reads the item reads the key
  and the identifier, never the entity unless it is shared with them.
- `TracksSettings` is never shared and has no parent: its creator alone
  reads it. `SetDefaultAgent` runs without a target, so it is on the
  deployment's allowlist.
- A strategy that saves entities other than its target is on those types'
  allowlists too: `SetHorizons` on work items and types, `DeleteWorkItemType`
  on boards, the item strategies on `StageRun`.
- Runs have no `DeleteEntity`: a run is deleted only with its work item.
- A work item's allowlist has no `ReparentChild`. `ReorderChild` is there
  because `PlaceWorkItem` runs it; a client that calls it directly changes
  the order and nothing else.
- Whoever created an entity holds implicit `Admin` on it. That is how an
  author who is only a `viewer` deletes their own comment. It is the
  kernel's `owner`, not `owned_by`: being named an item's owner confers no
  permission.
- `CreateProject` is on the deployment's allowlist because it runs without
  a target, `CreateBoardView` because a personal board has no parent. Every
  member holds `Create` on the deployment.

### Strategies

| Strategy | Target | Params | Requires | Effect | Returns |
| --- | --- | --- | --- | --- | --- |
| `CreateProject` | Container, or none | `name`, `description?`, `prefix?` | `Create` on target, or on deployment | New project with the default horizons, intake, types and boards (see Defaults) | `project_id` |
| `UpdateProject` | Project | `name?`, `description?`, `prefix?` | `Write` | Sets the given fields | — |
| `SetArtifacts` | Project | `artifacts` (up to 30 of `{id?, name, form, entity_type?}`) | `Write` | Replaces the list (see Artifacts) | `artifacts` (ids) |
| `SetHorizons` | Project | `horizons` (1–12 of `{id?, name}`), `move_items_to?`, `intake?` (a horizon id that stays, or null) | `Write` | Replaces the list and, when `intake` is given, sets the intake (see Horizons and board order) | `horizons` (ids), `intake` |
| `CreateWorkItemType` | Project | `slug` and `name`, or `copy_of`; `description?`, `icon?`, `color?`, `stages?`, `start_in?`, `attaches?`, `layout?` | `Create` | New type, last in the project's types. With `copy_of`, a copy of a readable type (see Type catalog); a field given replaces the copied one | `type_id`, `slug` |
| `UpdateWorkItemType` | Type | `name?`, `description?`, `icon?`, `color?`, `stages?`, `start_in?`, `attaches?`, `layout?` | `Write` | Sets the given fields; `stages` replaces the list (see Types and stages); `layout` replaces the layout (see Item layout) | — |
| `DeleteWorkItemType` | Type | — | `Delete` | Deletes a type no item has; drops its slug from the `types` of every board of the project the caller can read | `entity_id` |
| `CreateBoardView` | Project | `name`, `filter?`, `show_count?`, `shown_as?`, `personal?` | `Create` on the project; with `personal`, on the deployment too | New board: shared, last among the project's boards; with `personal: true`, the caller's alone | `view_id` |
| `UpdateBoardView` | Board | `name?`, `filter?`, `show_count?`, `shown_as?` | `Write` | Sets the given fields; `filter` replaces the whole filter | — |
| `CreateWorkItem` | Project | `title`, `type`, `horizon?`, `description?`, `owned_by?`, `agent?`, `labels?`, `waits_for?`, `parent_item?`, `start_in?`, `not_before?`, `continue_automatically?` | `Create` | New item in the horizon named, else the intake, else the last horizon; last in board order; evaluates its start rule | `work_item_id`, `number`, `label`, `started` |
| `UpdateWorkItem` | Work item | any of the create fields but `horizon`; `base_version?` | `Write` | Sets the given fields; evaluates the start rule | `version`, `started` |
| `PlaceWorkItem` | Work item | `horizon?`, `before?` or `after?` | `Write` | Sets the horizon and the place in board order; evaluates the start rule | `horizon`, `started` |
| `StartWorkItem` | Work item | `when_ready?` | `Write` | Puts the item in its type's first stage (see Starting) | `stage`, `run_id`, `started` |
| `SubmitStage` | Work item | `content?` | `Write` | Hands over the work stage the item is in and moves it on (see Stages, reviews and attempts) | `stage`, `run_id`, `done` |
| `DecideStage` | Work item | `decision`, `note?` | `Write`, and the caller is the owner | The owner's decision in a review stage | `stage`, `run_id`, `done` |
| `MoveToStage` | Work item | `stage` | `Write` | Moves an open item by hand to any stage of its type, with a new run | `stage`, `run_id`, `done` |
| `AttachToItem` | Work item | `kind` (`sandbox`) | `Write` | Makes the item's sandbox when it has none; does nothing when it has (see Item layout) | `kind`, `attached_id` |
| `SetLink` | Work item | `key`, `entity_id` (null removes it) | `Write`, and `Read` on the entity | Links the item to an entity elsewhere under `key`, or unlinks it; at most 30 links (see Links) | `key`, `entity_id`, `version` |
| `StartAgent` | Work item | `agent?`, `fresh?`, `why?`, `note?`, `stage?` | `Write`, and the caller is the owner | Asks an agent to do the stage the item is in: in its latest conversation, or a new one (see Agents on work items) | `conversation_id`, `agent` |
| `SetDefaultAgent` | none | `agent` (or null) | `Create` on the deployment | Sets the caller's own default agent, creating their settings | `settings_id`, `default_agent` |
| `CompleteWorkItem` | Work item | — | `Write` | Marks the item done from wherever it is | `stage`, `run_id`, `done` |
| `ReopenWorkItem` | Work item | — | `Write` | Clears `done_at` | `stage`, `run_id`, `done` |
| `AddComment` | Work item or Comment | `body` | `Read` | On a work item: a thread. On a comment: a reply in that comment's thread | `comment_id` |
| `EditComment` | Comment | `body?`, `resolved?` | `Read`; `body` only by the author; `resolved` only on a thread | Sets the given fields; a changed body sets `edited`; resolving records `resolved_by` | — |
| `ReorderChild` (kernel) | Type or shared board | `before_child_id`, `after_child_id` or `to_end` | `Write` | Moves it among its project's children | — |
| `ReparentChild` (kernel) | Project | `parent_id` | `Write` | Moves the project into another container | — |
| `CreateGrant`, `CreateInvite` (kernel) | Project | `subject_id`, `role_name` | `ManageAccess` | Shares the project | `grant_entity_id` |
| `DeleteEntity` (kernel) | Project (`ManageAccess`); Work item, Board, Comment (`Delete`) | — | as listed | Deletes it and everything it contains; a work item also takes the items under it, a project its personal boards | — |

Rules that hold for every strategy:

- An update sets only the fields its request names. A list field (`labels`,
  `waits_for`, `stages`, `horizons`) is replaced whole.
- A refusal is `InvalidRequest` when the request is wrong whatever the
  data's state (an unknown horizon, type or item; a cycle; a missing
  output), `Conflict` when the data's state refuses it (a stale base
  version; a stage that items are in; an artifact a stage hands over; an
  item that is not in a review), and
  `Forbidden` for a decision by someone other than the owner. An unknown
  horizon or type names the ones the project has.

### Defaults

`CreateProject` creates the following, all of which are the project's own
afterwards. No strategy treats any of them differently from what a person
adds later.

| What | Created |
| --- | --- |
| Horizons | `intake` Intake, `now` Now, `next` Next, `later` Later |
| Intake | `intake` |
| Artifacts | `pull_request` Pull request (`text`), `document` Document (`document`) |
| Types | A copy of each type in the type catalog, in its order (see Type catalog) |
| Boards, all shared | All work `{types: [task, code, bug, research, design_doc]}`; My reviews `{owners: [me], states: [in_review]}` with a count; Roadmap `{types: [epic, feature]}` |

`prefix` defaults to up to four capitals from the name: its words' initials
when it has several, else its first letters ("Billing" gives `BILL`,
"Customer Portal" gives `CP`). Prefixes are not unique across projects.

### Type catalog

The built-in types live in one entity tree every deployment holds: a
`tracks.Catalog` and its `WorkItemType` children. `catalog.py` defines them
and `manifests.py` declares them as manifest records (keys `tracks.catalog`
and `tracks.catalog.<slug>`), with a `PUBLIC` viewer grant on the catalog.
Every `migrate` applies the manifest: it creates what is missing and brings
the declared fields back in line, and never deletes. So a type added to
`catalog.py` reaches every deployment on its next migrate, and declared
fields cannot be changed at runtime; the policy gives the catalog no
strategies, so no one adds to it either.

| Slug | Name | Stages | Starts | Attaches |
| --- | --- | --- | --- | --- |
| `epic` | Epic | none | — | — |
| `feature` | Feature | none | — | — |
| `task` | Task | none | — | — |
| `code` | Coding task | Plan (work, agent, Document) → Plan review → Build (work, agent, Pull request) → Code review | `now` | sandbox |
| `bug` | Bug | Fix (work, agent, Pull request) → Review | by hand | sandbox |
| `research` | Research | Investigate (work, agent, Document) → Review | by hand | sandbox |
| `design_doc` | Design doc | Draft (work, agent, Document) → Review | by hand | — |

The catalog's own `artifacts` are `pull_request` and `document`, which its
stages hand over.

`CreateProject` creates a copy of each. `CreateWorkItemType` with `copy_of`
creates a copy of any type the caller can read, the catalog's or another
project's:

- The copy takes the source's slug and name, or the first free `<slug>_2`
  and "<name> 2" when the project has either.
- Each stage's `hands_over` becomes the project's artifact with the same id,
  else the one with the same name; when it has neither, a copy of the
  source's artifact is added to the project.
- `start_in` is copied only when the project has that horizon; otherwise
  items of the copy start by hand.
- Any field given in the request replaces the copied one.
- A copy is the project's own: changing it never changes the catalog, and a
  later change to the catalog never changes it.

In the web client, Settings → Add type lists the catalog, the types the
project lacks first, with a blank type last. Over MCP, the project's place
names the catalog, and the catalog's place lists each type's id.

### Horizons and board order

- `SetHorizons` takes the whole list, soonest first. An entry with an `id`
  the project has keeps or renames that horizon; an entry without one is
  new and takes an id made from its name. An unknown or repeated `id`, or
  two names equal ignoring case, is `InvalidRequest`.
- A horizon left out is removed. When items, open or done, sit in it, the
  request names `move_items_to`, a horizon that stays; without it the
  request fails with `Conflict` carrying the horizon and the count. Moved
  items keep their board order, and their start rules are not evaluated.
- A type whose `start_in` names a removed horizon has it set to null.
- **The intake.** `SetHorizons` with `intake` names the horizon new items
  land in: the id of a horizon that stays, which may be one the same
  request adds, or null for none. An id that does not stay is
  `InvalidRequest`. Left out, the intake is unchanged, except that removing
  its horizon sets it to null. The result returns the intake as it now is.
- **A horizon carries no behaviour.** No strategy reads a horizon's id,
  name or position except to check that an item's `horizon`, a `start_in`
  or the `intake` names one the project has, and to compare an item's
  `horizon` with that item's own `start_in`. The intake is no exception: it
  is read once, by `CreateWorkItem`, as the default below. An item in the
  intake is placed, started, completed and moved back like an item in any
  horizon, and nothing records that an item was once there.
- `PlaceWorkItem` takes a `horizon`, an anchor (`before` or `after` another
  item of the project), or both. With a new horizon and no anchor the item
  goes last in board order; with an anchor it sits directly above or below
  it. Board order is one order across the project, and a horizon's column
  is that order restricted to its items, so an anchor in another horizon is
  accepted.
- Placing is free in both directions, for open and done items alike, and
  never changes `stage`. Its one effect on progress is through the item's
  own start rule, evaluated after the item is placed.
- `CreateWorkItem` without `horizon` puts the item in the project's intake,
  or in its last horizon when the intake is null; in either, last in board
  order. Its start rule is evaluated there like anywhere: a type whose
  `start_in` is not the intake leaves its new items waiting, not started.

### Types and stages

- A stage is `{id, name, kind: work | review, doer: agent | owner,
  hands_over: an artifact id | null}`. A new stage defaults to a work
  stage done by the agent that hands over nothing, and takes an id made from
  its name. A type has at most 20 stages.
- A review stage is stored with `doer: owner` and `hands_over: null`,
  whatever the request said. A review before every work stage is
  `InvalidRequest`: it has nothing to review. Two reviews in a row both
  review the same work stage.
- A work stage's `hands_over` names one of the project's artifacts, else
  `InvalidRequest` naming the ones it has.
- `UpdateWorkItemType` with `stages` replaces the list. An entry with an
  `id` the type has keeps that stage with whatever the entry changes; an
  entry without one is new. Stages are renamed, reordered and re-specified
  while items are in them.
- Removing a stage that open items are in fails with `Conflict` carrying
  the stage and the count. A stage only done items are in is removable.
- A stage's definition is read live: an item in a stage is submitted,
  decided and advanced by what its type says at that moment. Only a run's
  copies (`stage_name`, `kind`, `doer` and the artifact) are fixed when
  the run begins, and a submit checks what the run asked for.

### Artifacts

- `SetArtifacts` takes the project's whole list. An entry with an `id`
  the project has keeps or changes that artifact; one without is new and
  takes an id made from its name. An unknown or repeated `id`, or two names
  equal ignoring case, is `InvalidRequest`.
- Leaving out an artifact that any type's stage hands over is `Conflict`
  naming the type and the stage. Runs already begun keep their copy.
- `entity_type` is kept only with form `entity`; null there means any
  entity the doer can read.
- Tracks never interprets `text`: a link, a pull request number or a
  sentence are all accepted. A client shows text that is a web address as a
  link.
- `CreateWorkItemType` holds a per-project lock for its slug check; a
  taken slug, or a create that finds the lock held, fails with `Conflict`.
- `DeleteWorkItemType` fails with `Conflict` while any item, open or done,
  has the type.
- An item's type changes with `UpdateWorkItem` only while its `stage` is
  null, else `Conflict`. The item keeps its own `start_in`.

### Starting

An item is **ready** when all of these hold:

1. it is not done, its `stage` is null, and its type has at least one stage;
2. its `start_in` is not null and equals its `horizon`;
3. its `not_before` is null or has passed;
4. no work item in its `waits_for` is open. A waited-for item that has been
   deleted does not block.

Starting puts the item in its type's first stage with a new run. The rule is evaluated, and a ready item started, at
exactly these moments:

| When | By |
| --- | --- |
| The item is created | `CreateWorkItem` |
| Any field of the item is set | `UpdateWorkItem` |
| The item is placed | `PlaceWorkItem` |
| An item it waits for becomes done | `SubmitStage`, `DecideStage` or `CompleteWorkItem` on that item, for every not-started item of the project that lists it in `waits_for` |
| Its `not_before` passes | The periodic task `start_due`, every 60 seconds, running `StartWorkItem` with `when_ready` as the item's owner |
| A client asks | `StartWorkItem` with `when_ready: true`: starts a ready item, leaves any other as it is, and does not fail |

- `CreateWorkItem` sets `start_in` to the type's unless the request names
  it; an explicit null means "started by hand". From then on the rule is
  the item's: changing the type's `start_in` affects only items created
  later.
- `StartWorkItem` without `when_ready` starts by hand, ignoring the
  horizon, `waits_for` and `not_before`. What an item waits for is there
  for clarity, never a lock: the web view offers **Start anyway** on an item
  that waits for open items. It fails with `Conflict` on a done
  or started item and with `InvalidRequest` on a type with no stages.
- Starting is one-way. Moving a started item to another horizon, adding an
  open item to its `waits_for`, or reopening an item it waited for, does
  not take it out of its stage.

### Stages, reviews and attempts

```
              start                 submit                     approved
 not started ───────▶ work stage ──────────▶ review stage ──────────────▶ next stage, or done
                          ▲                       │
                          └───────────────────────┘
                     changes_requested (new run of the work stage, attempt + 1, with the note)

 MoveToStage: from any stage to any stage of the type, by hand.
```

- **Begin.** Every time an item enters a stage it gets a new run: its
  attempt is one more than the number of runs that stage already has on the
  item. The run copies the stage's name, kind and doer, and the
  artifact's id, name, form and `entity_type`.
- **Submit.** `SubmitStage` requires the item to be open and in a work
  stage, else `Conflict` (a review stage is decided, not submitted). When
  the run asks for an artifact, `content` must not be blank, else
  `InvalidRequest`; for form `entity` it must be the identifier of
  something the caller can read, of the run's `entity_type` when it names
  one. Nothing else is checked. The content, the moment and the caller
  (`submitted_by`) are written to the run, and the item advances. Anyone
  with `Write` submits.
- **Same flow for everyone.** Submitting always advances. Whether the owner
  or an agent did the work, a review stage that follows still comes, and
  the owner does it. Nothing reads who the caller was to skip a stage.
- **Advance.** The item enters its type's next stage. After the last stage
  it is done, and `stage` and `run` are null.
- **Decide.** `DecideStage` requires the item to be open and in a review
  stage, else `Conflict`; then the caller to be the owner, else
  `Forbidden`. `approved` advances the item. `changes_requested` requires a
  non-blank `note`, else `InvalidRequest`, and moves the item back to the
  nearest work stage before the review, beginning a new run there that
  carries the note. The decision, note, caller and moment are written to
  the review's run.
- **Move.** `MoveToStage` puts an open item in any stage of its type, back
  or forward, with a new run; the run it leaves is kept as it was, with
  nothing handed over or decided. A done item is `Conflict` (reopen it
  first), so is the stage it is already in; an unknown stage is
  `InvalidRequest` naming the stages.
- **Runs.** A run is created when its stage begins and written once
  afterwards: by its submit or by its decision. Its `doer` is fixed when it
  begins, so changing the item's agent or owner affects the next run. An
  item's runs in order are its history; `WorkItem.run` names the current
  one.

### Done and reopen

- An item becomes done by advancing past its last stage, or by
  `CompleteWorkItem` from any point: not started, in any stage,
  or of a type with no stages. On a done item it changes nothing.
- `CompleteWorkItem` keeps `stage` and `run`, so the item
  remembers where it stopped.
- Becoming done sets `done_at`, then evaluates the start rule of every
  not-started item of the project that waits for it, counting this item as
  done. Each that is ready starts in the same request.
- `ReopenWorkItem` clears `done_at`. An item with a kept `stage` is back in
  that stage and run; when its type has lost that stage, or when it
  finished its last stage, it is not started. Reopening does not evaluate
  the start rule and does not stop items that started because this one was
  done.
- A done item keeps its horizon. Clients show done items apart from the
  horizons' open items.

### Agents on work items

A work item keeps two kinds of things from other apps inside it: its
conversations with agents (`agents.Conversation`) and what its type gives
it when it starts (`sandbox.Sandbox`). Inside the item, they take its
access: whoever reads the item reads them. Reading a conversation does not
reach its agent; sending in it also needs `Read` on the agent, because a
turn runs as whoever sends (agents R11).

**The one rule.** Tracks starts an agent, or makes anything, only for the
item's owner, by their own doing. An agent's turn runs with the access of
whoever asked, so this keeps one person's action from running an agent with
another person's access, and needs no rule about who may hand work to whom.
Someone else moving the owner's item into a stage moves it; the item then
shows that it waits on the owner to start an agent.

**Default agent.** Each person names their own in `TracksSettings`
(`SetDefaultAgent`), for every project. No project-level agent exists.

**Handing a stage to the agent.** Each item strategy that puts an item in a
stage (`CreateWorkItem`, `UpdateWorkItem`, `PlaceWorkItem`, `StartWorkItem`,
`SubmitStage`, `DecideStage`, `MoveToStage`, and finishing that starts a
waiting item) then calls `after_entering`, which does this when the caller is
the item's owner and the item is not done:

1. When the item has just started, for each kind in its type's `attaches`
   that the item does not have yet, it submits `AttachToItem` for that
   kind in the background (a sandbox named `<label> sandbox`).
   A refusal (no `sandbox.creator` role, a provider outage) leaves the item
   without one; the item page offers to add it by hand.
2. When the stage is a work stage whose doer is the agent and
   `continue_automatically` is on (the default): if the item's latest
   conversation is running, nothing (the agent reads where the item is from
   its own tools); if the item has a conversation, `StartAgent` writes in
   the latest one; otherwise `StartAgent` starts a new one with the item's
   agent, else the owner's default agent; with neither, nothing.

`after_entering` saves the item before it submits anything, so what runs
next reads the stage it is in; both requests run in the background so a
slow provider or model never holds up the move. `StartAgent` carries the
stage it was asked for and does nothing if the item has moved on.

**`StartAgent`** is also the Start and Nudge buttons. Owner only; the item
must be in a stage. With no conversation in the item, or with `fresh`, it
creates one in the item with the agents app's `CreateConversation`
(`parent_id` the item, `context_ids` the item and the item's earlier
conversations, title `<label> · <stage>`) and sets the item's `agent` when
it had none. It then sends one message with `SendMessage`, as the caller.
The message is generic, the same for every type: what the item is, which
stage it is in and why it is asked (started, moved on, sent back with the
reviewer's note, moved by hand, or nudged), and to hand the stage over with
`submit_stage`. The item's place tells the agent what the stage hands over.
A running latest conversation is `Conflict`.

**Not recorded.** A run does not record which conversation did it: an agent
working from outside (Claude Code over MCP) has no conversation to name, and
the flow is the same for it. Who handed over is on the run, as for anyone.

**Is it working?** Derived, never stored, from facts that hold for any
agent: "working" while any conversation in the item is running, else "idle
since" its latest conversation's last activity, else when the item itself
last changed (which an agent working from outside does too). Nothing marks
an item stuck and nothing recovers it: the owner nudges.

**Switched off.** With `continue_automatically` off, nothing starts by
itself on the item; Start and Nudge still work. Someone working from Claude
Code turns it off, or has no default agent, and Tracks never starts another
agent behind them.

### Item layout

A type says how its items look when open, in `layout`:
`{tabs: [{kind, name, key?, accepts?}], sections}`. A tab's `kind` is
`stages`, `overview`, `agent` (its conversations), `artifacts` (what its
stages handed over), `sandbox`, or `linked`; `name` renames it, '' for the
kind's own.
A `linked` tab shows the item's link under `key` and says what it links to
in `accepts` (an entity type such as `stacks.Document`, or null for
anything). An item opens on the first tab. `sections` is what the overview
shows, in order (`description`, `items`, `comments`). The stages are not a
section: they have their own tab, and a layout without one shows them first
on the overview.
`UpdateWorkItemType` refuses a layout without the overview, with a built-in
tab twice, a linked tab without a key, two tabs on one key, or `key` and
`accepts` on a tab that is not linked.

An empty layout means the default, derived where it is read (`layoutOf` in
`model/layout.ts`): the stages when the type has any; the overview; the agent when
a stage is an agent's; the artifacts when a stage hands something over; and
the sandbox when the type makes one. Migration 0009 moved saved layouts to
this shape (`handed` became `artifacts`; a type with stages got a `stages`
tab first).
So a type gets a sensible layout from its stages, and saving one is a
deliberate change.

There is no setting for a tab beside another. Splitting the item is the
reader's choice on the item itself, kept in their browser per type.

`attaches` says whether the sandbox is made when the item starts; the
sandbox tab of an item without one offers to make it. `AttachToItem(kind)`
makes it and is idempotent.

### Links

An item's `links` maps a key to an entity identifier:
`{design_doc: 'gc://…'}`. The entity stays where it lives: a document in
its stack, a diagram in its folder, another work item in its project.
`SetLink(key, entity_id)` sets one key, replacing what it named; null
removes it. It refuses a key that is not a slug, the item itself, an entity
the caller cannot read, and a 31st key. The kernel indexes every identifier
the item holds in `reference_ids`, so what links to an entity can be found
from the entity.

Links are keyed rather than listed because a type's linked tab names the
key it shows: a Coding task's Design doc tab reads `design_doc`, and an
agent reads and sets the same key. A key no tab names is still a link; the
overview lists every link under Linked, and the item's agent place lists
them with the tab that shows each.

A link to an entity the reader cannot read, or one deleted since, shows
that something is linked and offers to change or unlink it. It never shows
what the entity is.

### Hierarchy and waits-for

- `parent_item` and `waits_for` name work items of the same project, never
  the item itself, and neither relation contains a cycle: setting one that
  reaches back to the item is `InvalidRequest`. The check follows the
  relation through at most 500 items.
- The hierarchy is independent of both axes: a parent's horizon and
  progress are set by hand, like any item's.
- Deleting an item deletes the items under it at every depth
  (`dependent_on`), with their runs and comments. It does not start the
  items that waited for it; its identifier stays in their `waits_for` and
  does not block.
- What an item blocks is the inverse of `waits_for`.

### Boards

- A project has boards. A board is a name, a `filter` and `show_count`; it
  holds no items and no order of its own, so every board of a project shows
  the same horizons and the same board order.
- A `filter` holds any of: `types` (type slugs), `scope` (a work item: only
  what is under it, at any depth), `owners` (people, or `me` for whoever is
  looking), `agents` (identifiers, or `none` for items without one),
  `labels`, and `states` (`not_started`, `in_progress`, `in_review`,
  `blocked`). Only parts that narrow are stored. Parts combine with AND,
  values within a part with OR.
- The server stores a filter and never evaluates it. Each client applies it
  to the project's items, which it has loaded, so `me`, `scope` (a walk up
  `parent_item`) and `blocked` need no server support.
- `show_count` makes the board's tab show how many open items match.
- `shown_as` is how the board shows its items: `board`, a lane per horizon,
  or `list`, one list down the side (what waits on the reader first, then
  the rest still open, then done) with the item picked open beside it, to
  work through a queue one item after another; ↑ and ↓ move to the next.
  On a phone the list fills the screen and the item opens over it. "My
  reviews" starts as a list. A toggle beside the board's menu switches it,
  for everyone who sees the board.
- **Shared.** `CreateBoardView` puts the board inside the project. It is
  the same for everyone who reads the project, takes the project's access,
  and has a place in the project's sibling order.
- **Personal.** `CreateBoardView` with `personal: true` gives the board no
  parent. The caller owns it, and the kernel's read rule shows it to them
  alone; they change and delete it as its creator. It has no place in the
  sibling order: clients list personal boards after the shared ones.
- Both kinds set `project`, and a client lists a project's boards by it
  (see Queries): the read rule returns the shared boards and the caller's
  own. Deleting the project deletes every board that names it
  (`dependent_on`), whoever owns it.
- `DeleteWorkItemType` drops the type's slug from the boards of the project
  it can read as its caller: the shared ones and the caller's own. Other
  people's personal boards keep the slug, which then matches no item.
- Filters a person has not saved are view state, kept on their device.

### Concurrent changes

- **Item numbers.** A project's next number is a row of Tracks' own
  (`ItemCounter`, keyed by the project), not a field of the project, so
  creating an item never writes the project: two people adding items at
  once do not conflict on it, and the project is not sent again to
  everyone watching it. `CreateWorkItem` takes the number in one
  transaction (`SELECT … FOR UPDATE` on the counter) and records it by the
  new item's identifier (`ItemNumber`), which every attempt of the request
  shares, so a retried create keeps its number. A number is never reused;
  a create refused before it takes one leaves no gap.
- **Descriptions.** `UpdateWorkItem` with `description` requires
  `base_version` and fails with `Conflict`, carrying the current version,
  when the item has changed since. Other fields need no base version; one
  that is given is enforced.
- **Progress.** A strategy that moves an item along saves the runs and the
  other items it touches first and leaves its target for the runner to
  save last, so the target's version check covers the whole change. Of two
  submits on one item, the second runs again and is refused by the stage
  it then finds (a review, or a run that is no longer current).
- A stale base version and a failed precondition raise `Conflict`, never
  `ConcurrentModificationError`, which the executor retries.

### Queries

The kernel adds the viewer's read predicate; no query carries an access
clause. Children list in the kernel's sibling order.

| Surface | `type_ids` | `parent_id` | `granted_to_me` | `where` |
| --- | --- | --- | --- | --- |
| My projects | `Project` | — | — | `AllOf(Equal('parent_id', None), Equal('owner', me))` |
| Shared with me | `Project` | — | `true` | — |
| A project's work items | `WorkItem` | project | — | — |
| A project's types | `WorkItemType` | project | — | — |
| A project's boards | `BoardView` | — | — | `Equal('project', project)`: the shared ones and the viewer's own |
| Waiting to be placed | `WorkItem` | project | — | `AllOf(Equal('horizon', intake), Equal('done_at', None))` |
| An item's lifecycle | `StageRun` | work item | — | — |
| An item's threads, a thread's replies | `Comment` | work item, thread | — | — |
| Waiting for my decision, and yours to do | `WorkItem` | — | — | `AllOf(Range('stage', gte='0'), Equal('done_at', None), AnyOf(Equal('owned_by', me), Equal('agent', me)))`, then split by the current run: a review run on an item I own is mine to decide; a work run whose `doer` is me is mine to do |
| What an item blocks | `WorkItem` | project | — | `ContainsValue('waits_for', item)` |
| Due to start (`start_due`) | `WorkItem` | — | — | `AllOf(Equal('stage', None), Equal('done_at', None), Range('not_before', lte=now))` |

- Finishing an item finds what waited for it with
  `AllOf(ContainsValue('waits_for', item), Equal('stage', None), Equal('done_at', None))`,
  so it reads only the items it may start. Ordering a card reads only the
  project's open items (`Equal('done_at', None)`): done items show by when
  they were done, so their places do not count.
- A client loads all of a project's work items in one query and derives
  every board's columns, the done rail, subtrees, blocks and tab counts from
  them.
  Horizon, type, owner, agent, stage, `done_at`, `parent_item` and
  `not_before` are indexed columns, so each is also a server-side filter.
- "Waiting for my decision" and "Yours to do" carry `Equal('done_at', None)`
  because an item marked done part-way keeps its `stage`. Whether an item
  waits on a decision is not a column: it is the kind of the stage it is
  in, read from its current run.
- A project's boards are listed by `project`, not by parent, because a
  personal board has no parent. No access clause is needed: the read
  predicate leaves out other people's personal boards.
- Who a stage falls to is on its run, not on the item, so "Yours to do"
  reads each candidate's current run and keeps those whose `doer` is the
  viewer.

### Routes and addresses

| Address | View name | Subject |
| --- | --- | --- |
| `/tracks` | `tracks.home` | — |
| `/e/<backend>/<project>` | `tracks.project` (default for `Project`) | the project |
| `/e/<backend>/<work item>` | `tracks.work_item` (default for `WorkItem`) | the work item |

```python
def configure(routes):
    routes.add('/tracks', 'tracks.home', catalog=Catalog(label='Tracks', description='Plan work for people and agents: …'))
```

`/tracks` is the app's only route. Every other surface has a subject and is
that entity's address.

### Web views

| View | Default for | Renders | View state | While loading |
| --- | --- | --- | --- | --- |
| `tracks.home` | — | My projects and the projects shared with me; create a project | — | A list skeleton |
| `tracks.project` | `Project` | The project's boards and its settings | The selected board, unsaved filters, the open item, whether the done rail is expanded | Column skeletons |
| `tracks.work_item` | `WorkItem` | Its project's board with the item open as a full page over it | As `tracks.project` | As `tracks.project` |

- **A board** is one column per horizon, in the project's order, each
  holding its open items in board order. Done items are a collapsed rail
  after the last column. Dragging a card runs `PlaceWorkItem` with the
  horizon and the neighbour it was dropped beside.
- **The intake column** holds what is waiting to be placed. Its cards
  offer one-click moves to each other horizon, each a `PlaceWorkItem` with
  that horizon.
- **Tabs and the filter bar.** Boards are tabs: the shared ones in their
  order, then the viewer's own. The filter bar narrows by scope (a
  parent's subtree), types, owner, agent, state, label and a text search;
  saving it runs `CreateBoardView`, for everyone or with `personal` for the
  viewer alone, or `UpdateBoardView`.
- **A card** shows the type badge, the label, the owner and the agent, the
  title, one state line and the parent item's name. The state line is the
  type's stages as bars (finished, current, to come) and whose move it is:
  the doer's in a work stage, the owner's in a review stage. A
  not-started item says what holds it: an item it waits for, its
  `not_before`, or nothing. On a stage waiting for the reader's decision,
  the card's button says **Review** and opens the item, rather than
  approving blind.
- **An item opens as a full page over the board.** It shows the item's
  fields, edited in place with
  `UpdateWorkItem`; whose move it is, first and plainly ("Waiting on you:
  Fix has nobody on it", "Waiting on you: Review"); what it waits for and
  what it blocks; its start rule; the lifecycle as a timeline of the type's
  stages, the current one boxed; Start, Mark done and Reopen; and its
  threads.
- **In a work stage** the item shows what the stage hands over and a field
  for it by form (a line of text, a Markdown editor, a picker of entities of
  the asked-for type), with a button that says where it goes next ("Hand
  over for review"). When the work is an agent's, the same form is behind
  one more click. After a send-back, the reviewer's note and what was
  handed over last time sit above the field.
- **In a review stage** the item shows what it is reviewing (the
  artifact, which work stage handed it over, attempt, by whom) and, to
  the owner, **Approve** and **Request changes**, each saying where the
  item goes.
- **Moving by hand.** Every other stage in the timeline offers "Back to …"
  or "Skip to …" (`MoveToStage`).
- **A new card** is scrolled into view and marked for a moment after it is
  added. A card's menu has Delete, and Delete or Backspace deletes the
  focused card or the open item, each after a confirmation.
- **Who is doing what.** Every stage line names its doer in a sentence
  ("Atlas is doing Fix · hands over a Pull request", "Fix: waiting for an
  agent (no agent assigned)", "You review the Pull request from Fix"),
  never a blank.
- **The item is a set of tabs** (see Item layout). Its head holds the
  title, a pill that says whose move it is with the move beside it, and the
  stages in a row; under it are the tabs (keys 1–9), each with an icon of
  what it shows. From 1080px **Split view** opens a second pane with its own
  row of the same tabs (the agent's first, if the type has one); opening,
  in one pane, the tab the other shows swaps them; the divider resizes them
  and **×** closes the second pane. Which tabs a reader has open is kept in
  their browser, per type. On a phone one tab shows at a time. While the
  overview is in sight, the head only says where the item is: the move
  itself is on the overview's stage card.
- **Each pane's row of tabs ends with what any tab can do**: **Open in new
  window** opens the entity the tab shows (the linked entity, the sandbox,
  the conversation) through the host's `open` (`useHost`): a window of its
  own in a workspace, a browser tab on a page of its own. A tab shows no
  such button while it shows no entity (the overview). **Present** puts the
  pane on the whole screen with the browser's Fullscreen API, as a slide
  deck is presented: a slim bar names the item, the tabs still switch, and
  Esc or the button leaves. It is left out where the browser cannot (an
  iPhone). A workspace window frames apps with `allow="fullscreen"` so this
  works there too.
- **Stages**, the first tab when the type has stages: every stage left to
  right, then Done. Each step says where it stands: the one in progress
  marked (**Your turn**, **Your review**, **Now**), a finished work stage
  with its artifact's name, a review with its decision, a stage to come
  with who will do it. Under the row is the stage picked; at first the one
  the item is in, as the stage card below. Picking a finished stage opens
  what it produced at full size under the row (earlier attempts folded
  under it), a review shows its decision and what it looked at, a stage to
  come says what it will do; each offers to move the item there. ← and →
  walk the row.
- **Overview**: the sections the type's layout lists and the details. When
  the layout has no stages tab, the stages come first here, as below.
  - **The stage card**: a band saying whose move it is ("Your turn", "Your
    review", "Atlas is working", "Atlas is not working", "With Priya", "Not
    started", "Done"), the stage, and the move: in a work stage, what it
    produces and the form to hand it over (open for the doer, one click away
    for anyone else); in a review, the artifact under review at full size
    and **Approve** and **Request changes**; in the agent's stage, **Open the
    conversation**, and **Nudge** or **Start** for the owner when nothing is
    running; before the first stage, when it will start and **Start now**. A
    send-back's note sits above the form, with what the earlier attempt
    produced.
  - **The journey**: every stage in order, each finished work stage with its
    artifact, each review with its decision, the stage in progress marked
    Now, and the rest saying who will do them; a menu on each row moves the
    item there.
  - **Artifacts** are shown by kind: a written document as a page clipped to
    a few lines with **Read all**; a link as a link; other text as written;
    something from another app as its preview (the kernel's `preview` view:
    a work item shows its number, title and stage), **Preview** (its own
    default view, inline) and **Open** (in a window of its own). Under review, everything
    is open from the start.
  - Then the sections the type's layout lists (description, the items under
    it, comments). The details (horizon, owner, agent, labels, waits for,
    links) sit in a column beside them; with no room for one they fold into
    a line under the stages.
- **Agent**: the chosen conversation fills the tab, drawn by the agents
  app's own view (`EntityView`) with its composer, under one bar: the
  conversation (a picker when the item has several), whether the agent is
  working (derived, see Agents on work items), **Nudge on <stage>** to the
  owner in an agent's stage, **New conversation** (the agents app's
  `CreateConversation` in the item) and a link to the conversation on its
  own. Tracks hides that view's own header and sets its text at the
  item's size with CSS scoped to the tab (`.tracks-conversation`),
  because the agents app does not yet offer an embedded mode. With no
  conversation the tab offers **Start <agent> on <stage>** to the owner
  (choosing an agent when the item has none and the owner has no default)
  and tells anyone else it waits on the owner. When the stage is the
  agent's and no conversation is running, the head says the agent is not
  working and offers the owner **Nudge**.
- **Artifacts**: what each work stage last handed over (each artifact, as
  on the stages tab, opened out), newest first, with **Approve** and **Request changes** when it is the
  reader's review.
- **Sandbox**: the item's sandbox, drawn by the sandbox app across the
  whole tab. With none yet, the tab says when one is made and **Add a
  sandbox now** runs `AttachToItem`.
- **A linked tab** ("Design doc"): the linked entity drawn by its own app
  (`EntityView`, with the item as context, so a document opens as a page to
  read, edit and comment on), under a bar with its name, **Change**, a link
  to it in its own app, and **Unlink** (with Undo). With nothing linked it
  offers a finder: the readable entities of the type the tab accepts, the
  most recently changed first, filtered as you type, or one pasted as an
  address. It runs `SetLink`.
- **Project settings** has a section for horizons (rename, reorder, add,
  remove, asking where a removed horizon's items go; which one is the
  intake, or none), one for artifacts (name, form, entity type; one in
  use cannot be removed) and one per type. A type's stages are edited as a
  pipeline that wraps onto more rows: one block per stage, a review drawn
  in amber with a tick, a `+` between blocks, and below it the selected
  stage's kind, doer and artifact, with "Add a review after it". A new
  type starts with no stages, offering templates on a secondary line ("Or
  start from a template"). Under **Item layout** the type's tabs are listed
  in order with **Customize layout**, which opens the layout builder.
  Deleting a type asks first; a
  artifact in use says which stages use it. **Your agent** sets the
  reader's own default agent (`SetDefaultAgent`), for every project.
- **The layout builder** (from Customize layout, or "Customize the … layout"
  in an item's menu) covers the board. On the left, the tabs that can be
  added: the built-in ones (each once) and a linked tab for a document, a
  stack, a diagram, a work item, a project or anything. In the middle, a
  picture of an item of the type, with its real stages, whose tab row is the
  layout: drag a tab to reorder it (the first, marked "opens first", is the
  one an item opens on), select one to see what it shows. On the right, the
  selected tab: its name; for a linked tab what it links to and its key
  (following the name until edited, and warning that items linked under the
  old key show the tab empty); for the sandbox, whether it is made when the
  item starts; for the overview, its sections; its position; and Remove.
  Nothing is saved until **Save**; **Cancel** asks before discarding
  changes; **Reset to default** goes back to the layout the stages suggest.
  On a phone the picture is cut short above the selected tab's settings,
  and tabs are added from **+ Tab** on the picture.
- **The top bar** holds only the board tabs; the board's own menu (rename,
  copy, count, delete) sits in the filter bar beneath.

Views list with `useEntityQuery` and the predicates above, write only
through the generated strategy builders, and take live changes from the
entity subscription. A `Conflict` on a description keeps the person's text
beside the current one. Any other refusal is shown where the action was
taken, in the strategy's words, and the board returns to the server's
state. Styling follows Block (`docs/APP_STYLING.md`): a type badge takes
its `TypeColor` tint, and no hue carries state.

### Agent views and tools

| Agent view | Default for | Render | Tools |
| --- | --- | --- | --- |
| `tracks.home` | — | What Tracks is; "Waiting for your decision" (items I own in a review stage) and "Yours to do" (items whose current run's doer is me), each with its label, stage, project and identifier; projects as places | `create_project` |
| `tracks.project` | `Project` | Name, prefix, counts, and which items wait for my decision or are mine to do; the project's artifacts with their ids and forms; which horizon is the intake, and that new items land there; types, each with its slug, its stages as a one-line pipeline and where new items start; the project's boards, listed by `project`, each marked "everyone's" or "yours only", with their filters in words; one section per horizon with its id and its open items in board order (label, title, type, state, owner, agent, parent), the intake's headed as the intake with its items waiting to be placed; done items, most recent first | `create_work_item`, `update_project`, `set_horizons`, `set_artifacts`, `create_work_item_type`, `create_board_view` |
| `tracks.work_item` | `WorkItem` | Label, title, type, horizon, owner, agent, labels; whose move it is; the start rule; parent and items under it; waits for and blocks; the type's stages, marked done, current or to come; in a work stage what it hands over and how to give it in `content`; in a review stage what is being reviewed; a send-back's note; whether stages go to the agent by themselves; the conversations kept in it (latest last, with status) and what is attached; every run; the description with the version to pass as `base_version`; open threads | By state: `start_work_item` (not started), `submit_stage` (in a work stage), `decide_stage` (in a review stage, to the owner), `move_to_stage` (open, with stages), `start_agent` (in a stage, to the owner), `reopen_work_item` (done), `complete_work_item` (open). Always: `update_work_item`, `place_work_item`, `comment`, `delete` |
| `tracks.stage_run` | `StageRun` | Stage, kind and attempt, its item, doer, the artifact it asked for, when it was handed over or decided and by whom, the decision, the note and the content as a part | — |
| `tracks.type` | `WorkItemType` | Slug, name, description, stages with their ids, where new items start; a catalog type says how to copy it | `update_work_item_type`, `delete_work_item_type`; none on a catalog type |
| `tracks.catalog` | `Catalog` | The built-in types, each with its slug, name, description, pipeline and identifier, and how to add a copy with `copy_of` | — |
| `tracks.board_view` | `BoardView` | Name, project, whether it is for everyone or the reader only, filter in words, whether its tab counts | `update_board_view`, `delete` |
| `tracks.thread` | `Comment` | The thread and its replies | `reply`, `update_comment`, `delete` |

```python
async def project_tools(ctx, project):
    bound = lambda strategy: strategy_tool(strategy, bind=project.entity_id)
    return [bound('CreateWorkItem'), bound('UpdateProject'), bound('SetHorizons'), bound('SetArtifacts'),
            bound('CreateWorkItemType'), bound('CreateBoardView')]

@agent_view('tracks.project', default_for=['tracks.Project'], tools=project_tools)
async def project(ctx, p): ...
```

- Every tool is a strategy bound to the place's entity. An agent runs it
  through the generic `call(at, tool, params)`, naming the place's address
  in `at`; `params` never carry the target.
- A work item's place lists the tools that fit its state. The strategy's
  own checks and authorization remain the answer: a tool that is listed and
  not permitted returns a failed result.
- A tool's parameters are its strategy's, so `set_horizons` takes `intake`
  and `create_board_view` takes `personal`.
- Every identifier a tool takes is in a render: horizon ids and type slugs
  on the project's place, stage ids on the type's, item identifiers on
  every item line.
- A pipeline renders on one line:
  `Plan (work, agent, hands over Document) → Plan review (review, owner decides) → Build (work, agent, hands over Pull request) → Code review (review, owner decides)`.
- Calls run as the person who runs the agent, with that person's grants.

### Invariants

- Only projects hold grants. Everything else has exactly the access of its
  project, plus its creator's, except a personal board, which has its
  creator's alone.
- Tracks requires only kernel permissions, and every allowlist is closed.
- Every work item, type and shared board is a direct child of a project;
  every run is a child of a work item. A personal board has no parent.
- Every board's `project` names its project, which for a shared board is
  its parent. A board does not outlive its project.
- A board is read by everyone who reads its project, or by its creator
  alone.
- A project has 1 to 12 horizons, with ids unique in the project and names
  unique ignoring case. A horizon's id never changes.
- Every work item's `horizon` is one of its project's horizon ids.
- A project's `intake` is null or one of its horizon ids.
- `intake` is read only to place an item created without a horizon.
- No strategy branches on which horizon an item is in, except to compare it
  with that item's own `start_in`.
- A type's `slug` is unique in its project and never changes. Every work
  item's `type` is the slug of a type of its project.
- `number` is unique in its project and never reused.
- `run` is null exactly when `stage` is. An open item's
  `stage` is null or a stage id of its type.
- `done_at` is set exactly while the item is done.
- An item enters a stage only by starting, advancing, being sent back or
  being moved, and each creates exactly one run.
- A type's review stages each have a work stage before them, and fall to
  the owner. An open item leaves a review stage only by `DecideStage`,
  `MoveToStage` or `CompleteWorkItem`.
- `SubmitStage` always advances: nothing about who did the work skips a
  stage.
- A run's `decision`, `decided_by`, `decided_at` and `note` are written
  only by `DecideStage`, and `decided_by` is the item's owner at that
  moment.
- A submitted run that asked for an artifact has non-blank `content`; one
  of form `entity` names an entity the submitter could read, of the run's
  `entity_type` when it named one.
- Every work stage's `hands_over` is null or one of its project's
  artifact ids.
- An item never starts by itself while an item in its `waits_for` is open,
  before its `not_before`, with a null `start_in`, or outside the horizon
  its `start_in` names.
- `waits_for` and `parent_item` name work items of the same project, and
  neither relation contains a cycle.
- A thread is a comment whose parent is a work item; a reply is a comment
  whose parent is a thread. Only threads carry `resolved`.
- A comment's body is changed only by its author. A description is never
  replaced by text written against an older version.
- No Tracks entity holds per-principal interface state.

### Worked examples

**A personal project, shared (R1).** Andrew runs `CreateProject` with
`name: "Billing"` and no target. The project is top-level and his, with
prefix `BILL`. He grants Carl `editor` on it. Carl finds it under "Shared
with me" and creates items in it; Carl's `DeleteEntity` on the project is
refused.

**Renaming and removing horizons (R2).** Andrew runs `SetHorizons` with
`[{id: intake, name: "Triage"}, {id: now, name: "This week"}, {id: next, name: "Next"}, {name: "Someday"}]`.
Coding tasks still start in the renamed horizon, because their `start_in` is
the id `now`, and new items still land in Triage, because the project's
intake is the id `intake`. Later is left out and holds two items, so the
request fails with `Conflict` naming the count; he repeats it with
`move_items_to: someday`.

**The intake (R2, R3).** Carl creates BILL-1, a bug, and BILL-2, a code
task, without naming a horizon. Both land in Intake, in that order, and
BILL-2 has not started: its `start_in` is `now`. Andrew places BILL-2 in
Now, where it starts, and BILL-1 in Later. Later the team stops triaging:
`SetHorizons` with the same horizons and `intake: null` returns
`intake: null`, and the next item created without a horizon lands last in
Later. Had they instead left Intake out of the list, the intake would have
been cleared the same way.

**Placing (R3).** BILL-1, BILL-2 and BILL-3 sit in Intake in that order.
`PlaceWorkItem` on BILL-3 with `before: BILL-1` makes the order 3, 1, 2;
on BILL-1 with `horizon: now` it puts BILL-1 last in Now.

**A type with one stage (R4).** A team that wants "someone picked it up"
on plain tasks runs `UpdateWorkItemType` on Task with
`stages: [{name: "Doing", doer: "owner"}]`. Any task is then started by
hand, or marked done without starting.

**A code task, by an agent (R5, R6, R7, R12).** Andrew creates BILL-4
"Prorate upgrades", type `code`, with his coding agent in `agent`. It lands
in Intake, not started. He drags it to Now: `PlaceWorkItem` returns
`started: true`, and the item is in Plan with run 1 falling to the agent.
The agent, connected over MCP as Andrew, opens the item's place and calls
`submit_stage` with the plan in `content`. The item moves to Plan review,
and its card shows **Review** to Andrew, which opens the item on the plan.
He requests changes with the note "Credit downgrades too": the item is back
in Plan, attempt 2, with the note on its run. The agent submits again,
Andrew approves, and the item is in Build. The agent submits
"PR #42 on acme/billing", the item is in Code review, Andrew approves, and
BILL-4 is done with six runs: Plan 1, Plan review 1, Plan 2, Plan review 2,
Build 1, Code review 1.

**The same flow, done by the owner (R6).** BILL-5 is a bug with no agent,
so Fix falls to Andrew. He fixes it himself and hands over
"fixed on fix/rounding; PR to follow". The item still moves to Review,
which is Andrew's too: he approves, and it is done. Carl, an editor, could
have handed Fix over for him, but `DecideStage` from Carl is `Forbidden`.

**Going back by hand (R4).** Andrew approved BILL-9's plan too soon. In
Build he picks "Back to Plan" (`MoveToStage`); Plan begins again as attempt
2, and Build's open run stays in the history with nothing handed over.

**An artifact of the project's own (R6).** The team adds "Write-up", form
`entity`, type `stacks.Document`, with `SetArtifacts`, and an Experiment
type whose Write-up stage hands it over. The agent hands over a Stacks
document's identifier; the review shows the document's title as a link.

**Waiting and held back (R5, R8).** BILL-7 is a code task in Now that
waits for BILL-6. Andrew marks BILL-6 done with `CompleteWorkItem`; in the
same request BILL-7 enters Plan. BILL-8 is created in Now with `not_before`
set to Monday 09:00; within a minute after that moment `start_due` starts
it, as Andrew.

**Done part-way, then reopened (R8).** BILL-9 is in Build when Andrew
marks it done. He reopens it a day later and it is in Build again, in the
same run.

**Hierarchy (R9).** BILL-10 "Invoices" is an epic; BILL-11 and BILL-12
have it as `parent_item`. Setting BILL-10's `parent_item` to BILL-12 is
refused. Deleting BILL-10 deletes all three.

**A shared board (R10).** Andrew saves the filter "bugs I own" as "My
bugs": `CreateBoardView` with `filter: {types: [bug], owners: [me]}`. The
board is inside Billing; Carl opens the same tab and sees the bugs Carl
owns.

**A personal board (R10).** Carl, an editor, saves "Urgent" for himself:
`CreateBoardView` on Billing with `personal: true` and
`filter: {labels: [urgent]}`. The board has no parent, names Billing in
`project` and is Carl's. Listing `tracks.BoardView` where
`project == Billing` returns four boards to Carl and three to Andrew, who
administers the project and still cannot read, change or delete Carl's.
Dana, a viewer, is refused a board of either kind. When Andrew deletes
Billing, Carl's board is deleted with it.

**Comments and a stale description (R11).** Dana, a viewer of Billing,
comments on BILL-4 and later resolves her thread. Andrew and Carl open
BILL-4 at version 7 and Carl saves a description first; Andrew's
`UpdateWorkItem` with `base_version: 7` fails with `Conflict` carrying
version 8, and his editor keeps his text beside Carl's.

**CLI (R12).**

```bash
graphcore api execute-strategy --await-response \
  --strategy-name CreateProject --param-json '{"name":"Billing"}'
graphcore api execute-strategy --await-response --target-entity-id <project id> \
  --strategy-name CreateWorkItem --param-json '{"title":"Prorate upgrades","type":"code","horizon":"now"}'
graphcore api list-entities --type-ids tracks.WorkItem \
  --where-json '{"equal":{"field":"stage","value":"code_review"}}'
```

### Trade-offs

- **Flat containment.** Every item is a child of its project, so the
  kernel's order is the board's and placing is one kernel operation. In
  exchange there is no containment-based subtree query: a scope filter
  walks `parent_item` on the client.
- **Clients load the whole board.** Filters, counts, blocks and subtrees
  are computed by each client from all of a project's items; the server
  never evaluates a board's filter. A project with many thousands of items
  pays for it on every open.
- **Stage runs instead of a current-stage field.** Every attempt is an
  entity, which costs a write per stage entered. In exchange the history
  is data, and a stage done by a named agent, an approver other than the
  owner, or a rejection that returns to an earlier stage each add a field,
  not a model.
- **No status.** A plain task is open, then done; "someone picked it up"
  needs a type with one stage. In exchange no field overlaps with horizon,
  and each axis of the board has one meaning.
- **Types belong to the project.** A deployment has no shared set of
  types. In exchange a project renames, restages or deletes any type
  without affecting another.
- **Stages are read live.** Editing a type's stages changes the path of
  items already in them. Runs keep what was true when they began.
- **Reviews are stages, not a phase.** The flow reads the same whoever did
  the work, and sending back is moving to an earlier stage. In exchange a
  type that wants no review after its owner's own work has to leave the
  review out for everyone, or skip it by hand.
- **The owner's agent decides as the owner.** An agent acts as the person
  who runs it, so the server cannot tell the owner's agent from the owner: a
  decision made through the owner's own agent session counts as the
  owner's.
- **Artifacts are trusted text.** A pull request is whatever the doer
  writes. In exchange any team's convention fits, and Tracks needs no code
  host.
- **Anyone who can write an item moves it along.** Submitting, starting,
  completing, reopening and moving between stages need `Write`, not a role
  on the item. Only the decision in a review belongs to one person.
- **The start rule is evaluated at fixed moments.** It is not a standing
  condition the server watches. In exchange every start happens inside the
  request that caused it, and only `not_before` needs a clock.
- **The intake is a default, not a state.** Nothing records that an item
  was triaged: an item moved back into the intake reads like a new one, and
  an item created straight into another horizon never passed through it. In
  exchange the intake is one field, removable without touching any item,
  and no horizon carries behaviour.
- **A personal board needs `Create` on the project.** `CreateBoardView`
  targets the project for both kinds, so a viewer cannot save a board even
  for themselves; filters a person has not saved stay in their browser. In
  exchange one strategy and one rule cover both kinds, and a board always
  names a project its creator could reach.
- **Nobody else reads a personal board.** Not the project's administrators,
  and not a strategy running as someone else: deleting a type leaves its
  slug in other people's personal boards, where it matches nothing. A
  personal board is removed only by its creator or with its project.
- **Kernel permissions only.** There is no viewer who cannot comment, and
  no editor who cannot change the project's horizons and types. In
  exchange every container's ordinary roles reach into its projects.

- **Only the owner's own actions start agents.** Moving someone else's item
  into a stage never starts an agent or makes a sandbox, even when the mover
  could; the item waits on its owner's Start. In exchange no agent ever
  runs with the access of someone who did not ask for it, and there is one
  rule instead of a table of who may hand work to whom.
- **Horizons, stages and artifacts are lists, not entities.** Each is a
  handful of short entries, ordered, edited together, with rules that span
  the list (a review follows a work stage). In exchange the kernel checks no
  reference to an entry: Tracks' strategies check that items name a horizon
  the project has and that an artifact no stage uses is the only kind
  removed. A work item type is an entity because it is edited on its own,
  has a lifecycle (items must be moved off it) and is addressed by agents.

### Open items

- **Coding agent credentials in a sandbox.** A sandbox made when an item
  starts is its owner's, made with the secrets the owner stored at the
  provider; a coding session in it runs with them. Whether someone else
  working the item (after the owner changes, or a collaborator) uses the
  owner's credentials, their own, or a project's is undecided.
- **Loading only open items.** The board still loads every item of a
  project, done ones included: progress bars, the done count and subtrees
  count done items. Loading done items on demand needs those counts from
  the server first.
- **Start instructions.** The message that asks an agent to do a stage is
  generic and the same for every type; making it a type's or a stage's
  setting is the next step.
- **Making what a linked tab links.** A linked tab links something that
  exists. Making a new one from the tab (a design doc in a chosen stack)
  needs the tab to name where it goes, and is the next step.
- **Which entity types to offer.** The kernel offers no list of types worth
  linking, so the builder names six; an app declaring its own would replace
  the list.
- **Existing types and `attaches`.** Migration `0007` gives every existing
  type `attaches: []`; only new projects' Coding task, Bug and Research attach a sandbox; an older project gets them by adding the type from the catalog.
- **Who reviews.** The owner does every review. A review naming another
  reviewer (a person, an agent, "anyone on the project") is the next
  extension the model is shaped for, and is undecided.
- **Who sees a new board by default.** A new board from the web defaults to
  "Only me" (personal); whether it should default to everyone on the
  project is undecided.
- **Screens outside the app.** The README's Tracks screenshots still show
  the earlier model; `mobile.spec.ts` checks the new board, item and
  settings, and there is no other browser spec for Tracks yet.
- **What "something from another app" can be.** The settings offer Stacks
  documents, stacks and diagrams by name, because the kernel has no list of
  entity types to offer; an agent may name any type.
- **Old runs after the review change.** Migration `0006_convert_stages`
  rewrites each stage that needed approval as a work stage followed by a
  review. Items already in such a stage stay in the work stage; runs from
  before keep no `content` (`document` and `url` were dropped).
- **Discussion before a plan.** Whether it is a stage or the item's
  comments.
- **Personal boards of someone who can no longer read the project.**
  Nothing removes them when a grant is withdrawn. Whether they should go,
  and whether a type's deletion should reach every personal board, is
  undecided.
- **Boards made before `project` existed.** Migration
  `0004_intake_and_personal_boards` adds the column and fills nothing in: a
  board created under `0003` has a null `project` and is not found by the
  boards query until it is set. Projects made before it have a null
  `intake`, so their new items keep landing in the last horizon.
- **A parent's horizon.** It is set by hand. Whether it derives from the
  items under it is undecided.
- **Approving a pull request.** Whether approving a pull-request stage
  merges it, and whether a merge is detected from the code host.
- **Stage extensions.** The model is shaped for, and does not define: a
  stage assigned to a named agent, automated stages, and versioned
  pipelines, where an item keeps the stages its type had when it started.
- **Start rules as automations.** Whether the start rule stays its own
  mechanism or becomes one case of general "when X happens, do Y" rules.
- **Data from the earlier model.** Migration `0002_drop_old_model`
  deletes the earlier built-in types, artifacts, reviews, statuses and
  boards. Projects and work items made before it are not carried over to
  horizons and stages; whether they are converted or removed is undecided.
- **A cross-project inbox on the web.** "Waiting for my decision" across
  projects is on the agent's home place only.
- **Start rules after a change that is not the item's.** `SetHorizons`
  moving items, `ReopenWorkItem`, deleting a waited-for item, and giving a
  type stages or a `start_in` do not evaluate start rules. Whether each
  does is undecided.
- **An item's `start_in` when its horizon is removed or its type changes.**
  `SetHorizons` clears a type's `start_in` and leaves each item's, which
  then names no horizon until a new horizon takes the same id. An item
  that changes type keeps its `start_in`. Whether either follows is
  undecided.
- **A done item's kept stage.** An item marked done part-way keeps its
  `stage` so that reopening resumes. Its type cannot change while it is
  done, and every query for work in progress carries `done_at`.
- **An owner without access.** `owned_by` is any person of the deployment
  the caller can see. Whether it is limited to people who can write the
  item, the only ones able to decide, is undecided.
