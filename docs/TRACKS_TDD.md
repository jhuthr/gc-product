# Tracks — Technical Design

Draft. Designs the [Tracks product scope v0](TRACKS_PRODUCT_SCOPE.md), with
its decisions of 2026-11-21 and 2026-11-24.

Sections 1 to 7 are the design in brief. The appendices hold every specific
agreed for it: entity classes, policy, strategies, detailed rules, queries,
views, invariants, worked examples and the full list of trade-offs.

## 1. What Tracks is

Tracks is task tracking with decisions on top. A project holds work items:
epics, features, stories, tasks, bugs and any types the project adds. They
nest in a hierarchy, and boards show them as columns by status. A work
item can carry artifacts, which link to the real work somewhere else:
a product scope or a technical design in Stacks, or a pull request. A
person requests review of an artifact, and the reviewer approves it or
asks for changes. The review inbox shows each person what is waiting on
them across all their projects. Tracks is where a person decides; the work
itself is written elsewhere.

Tracks is a GraphCore app with the id `tracks`, in `gc-product` at
`apps/tracks/`. Every project, work item, board, custom type, custom status,
artifact, review and comment is an ordinary entity. The web client, an agent
over MCP and the CLI all reach them through the same strategies and queries.

**Not in v0:** gates or required approvals, sprints, story points, capacity,
burndown, importing boards, project templates, and renaming or hiding
built-in types or statuses. Tracks stores no document content, no pull
request content and no comments on a linked thing. Those stay in the app
that owns the thing.

## 2. Key terms

The full glossary is Appendix A.

| Term | Meaning |
| ---- | ------- |
| Project | The top-level container. A grant on it reaches everything inside it. |
| Work item | One tracked thing in a project, with a type, a status, custom field values and references. |
| Type / status | What kind of work an item is, and where it stands. Each is named by a **slug** such as `story` or `started`. |
| Built-in | A type or status the app's manifest declares once for the deployment, the same in every project. |
| Custom | A type or status a project adds. It works everywhere a built-in one does. |
| Board | A saved view of a project's work items: chosen types, with one column for each chosen status. |
| Reference | An entity id on a work item: a plain pointer to anything, in any app or deployment. |
| Artifact | One or more links (entity ids or `https` URLs) from a work item to the real thing, with a type. |
| Review | One request for a decision on an artifact, plus the decision once made. A child of the artifact. |
| Review status | `draft`, `in_review` or `approved`, read from the artifact's latest review and never stored. |
| Comment | A Markdown remark on a work item or an artifact. A thread sits on the subject; a reply sits on a thread. |
| Review inbox | Reviews waiting on me, reviews I am waiting on, and decisions from the last seven days, across every project I can read. |

## 3. Requirements

- **R1 Projects.** Create a personal project or one inside a container.
  Rename it, describe it, and delete it with everything in it.
- **R2 Work items.** Create, nest to any depth, edit, reorder and delete
  work items of any of the project's types. Epic, then feature, then
  story, task or bug is the default nesting, and no nesting is refused. A
  work item holds references to any entities, and a person can see which
  work items refer to a thing.
- **R3 Types are data.** Every project has the built-in types, and a release
  that changes or adds one does so for every project. Editors add custom
  work item types (name, look, level, custom fields) and custom artifact
  types.
- **R4 Boards and statuses.** Every project has the built-in statuses, and
  editors add custom ones. A project has any number of boards. Each board
  shows chosen types in chosen status columns, and people drag cards
  between columns.
- **R5 Artifacts.** Attach one or more links with an artifact type to any
  work item. Tracks stores the links, reviews and comments. The linked
  content stays where it lives.
- **R6 Review.** Request review naming a reviewer. The reviewer approves, or
  requests changes with a note, which returns the artifact to draft. One
  review is open at a time, and earlier reviews are kept. Review is
  optional and gates nothing.
- **R7 Review inbox.** What waits on me, what I wait on, and the last seven
  days of decisions (agents' included), across projects. Read the linked
  thing and decide without leaving the inbox.
- **R8 Pipeline.** A project's artifacts, by work item, with their review
  status. An agent reads it at the project's place; the web app has no
  page for it for now.
- **R9 Moving.** A work item moves with everything under it, within its
  project or to another one, and then has the new project's access.
- **R10 Sharing.** Grant `viewer`, `editor` or `admin` on a project. The grant
  reaches everything in it, and nothing inside a project is shared on its
  own.
- **R11 Nothing lost silently.** A description edit made against an old
  version is refused, and of two decisions on one review only one applies.
- **R12 Comments.** Anyone who can read a work item or an artifact comments,
  replies, and resolves or reopens threads. A work item shows them as an
  activity feed. Authors edit and delete their own comments, and editors
  delete any comment.
- **R13 Clients.** Everything above works the same from the web client and
  from an agent over MCP, through the same strategies and authorization.

## 4. Design

### 4.1 Entities and containment

```
BuiltinSet  (key tracks.builtins, declared by the manifest, readable by everyone)
├── WorkItemType, ArtifactType, Status      built-in
<any container> or none
└── Project
    ├── WorkItemType, ArtifactType, Status  custom
    ├── Board
    └── WorkItem
        ├── WorkItem …
        ├── Comment (thread) └── Comment (reply)
        └── Artifact
            ├── Review …
            └── Comment (thread) └── Comment (reply)
```

| Entity | Main fields |
| ------ | ----------- |
| `Project` | `name`, `description` |
| `WorkItemType` | `slug`, `name`, `icon`, `color`, `level`, `custom_fields` |
| `ArtifactType` | `slug`, `name`, `icon` |
| `Status` | `slug`, `name` |
| `WorkItem` | `title`, `description`, `type`, `status`, `fields`, `refs` |
| `Board` | `name`, `types`, `statuses` |
| `Artifact` | `title`, `type`, `links`, `latest_review` |
| `Review` | `reviewer`, `requested_by`, `requested_at`, `decision`, `decided_by`, `decided_at`, `note` |
| `Comment` | `body`, `resolved` |

- **The hierarchy is containment.** A work item's parent is its project or
  the item above it. Moving uses the kernel's move, and deleting an item
  deletes everything under it. No field stores a parent or a project.
- **Every type except the project and the built-in set declares
  `contained_by`.** So every work item, board, custom type, custom status
  and artifact has exactly one project among its ancestors.
- **A board contains nothing.** It is a query over the project.
- **Nothing an artifact links to is contained in it**, and nothing a
  reference points at is either. Deleting the target leaves the artifact
  or work item, which shows that link or reference as unavailable.

Classes, storage models and the placement rules are in Appendices B and C.

### 4.2 Types and statuses

- **Built-ins live in the app manifest, not in each project.** The manifest
  declares one `BuiltinSet` holding the built-in types and statuses, each
  with a key:
  - work item types `epic` (level 1), `feature` (2), and `story`, `task`
    and `bug` (3);
  - artifact types `document` and `pr`;
  - statuses `not_started`, `started`, `blocked` and `completed`.

  `migrate` creates whatever is missing and updates whatever differs, and
  it never deletes. At runtime the kernel refuses to change, move or
  delete a declared entity. `CreateProject` creates only the project.
- **Custom ones live in the project.** They work everywhere a built-in one
  does. Nothing marks a type or status as built-in: that follows from
  whether its parent is the built-in set or a project.
- **Items name types and statuses by slug.** Within a project, a slug
  resolves to the project's own type or status first, then to the built-in
  one. Slugs are write-once and unique within a project, built-ins
  included, which a project lock enforces. Writes are refused when a
  slug resolves to nothing.
- **A custom type or status in use cannot be deleted.**
- **A status means nothing beyond its name.** There are no status
  categories, and nothing reads a status to decide whether work is done.
- **Level and custom fields are advice.** Clients offer the next level's
  types first and show a type's custom fields as inputs. Nothing is
  refused at any depth, and field values are not checked.
- **After a move**, an item whose custom type or status the new project
  lacks shows the slug in a neutral badge. Adding the slug to the new
  project resolves it. Built-ins always resolve.

Details are in Appendices F.1 and F.2.

### 4.3 Work items and boards

- **Each update sets only the fields it names.** `fields` merges, and
  `refs` is replaced whole.
- **`description` is protected.** Setting it requires `base_version`, and a
  stale edit is refused with `Conflict`, never silently overwritten.
- **References** are an ordered list of entity ids, from any app or
  deployment, with no repeats and no URLs. The kernel indexes them, so
  `ContainsValue('refs', <id>)` finds the work items that refer to a
  thing. They have no type, no review and no comments, and anything that
  needs review is an artifact.
- **A board is a query** over its project's work items: `type` in the
  board's `types` (empty means all types) and `status` in its `statuses`.
  `statuses` is the stored, ordered list of columns. Dragging a card runs
  `UpdateWorkItem` with a new `status`, and the card moves on every board
  that shows it.
- **A new status is not a column on existing boards.** The UI makes this
  explicit in three places:
  - creating a status offers to add it to each board;
  - a board lists the statuses it leaves out that have items;
  - setting a status that no board shows says so.

Details are in Appendices F.3 and F.4.

### 4.4 Artifacts and review

```
            RequestReview                 DecideReview(approved)
  draft ───────────────────▶ in_review ───────────────────────▶ approved
    ▲                          │   ▲                               │
    │ DecideReview             │   │        RequestReview          │
    └──(changes_requested)─────┘   └───────────────────────────────┘
```

- **An artifact has an ordered list of `links`.** Each is an entity id or
  an `https` URL. Several links make a composite, reviewed as one. Links
  are checked in form only, and stay editable: changing them leaves the
  reviews and review status as they are.
- **Each review is a child entity.** `RequestReview` creates one and points
  `latest_review` at it. `DecideReview` records the decision, who made it
  and when, once. A decided review never changes, and the artifact's
  reviews are its full history in order.
- **At most one review is open.** Requesting again while one is open
  changes its reviewer instead of opening a second, under a lock.
- **Review status is read from the latest review** and stored nowhere, so
  it cannot drift.
- **Review gates nothing.** No strategy reads reviews to allow anything else.
- **Two decisions on one review cannot both apply.** The second is refused
  with `Conflict`, and `base_version` catches a reviewer change made while
  someone was deciding.
- **A decision records the principal.** An agent acting for a person
  decides as that person.

Details are in Appendices F.5 and F.6.

### 4.5 Comments

Comments follow the Stacks model:

- A thread is a child of a work item or an artifact, and carries
  `resolved`.
- A reply is a child of a thread, so threads are one level deep.
- Comments are about the subject as a whole and are anchored to nothing.
  They survive edits, link changes, reviews and moves.
- A work item shows its own threads as an activity feed under its details,
  as task trackers do. Changes to the item's fields are not interleaved
  yet.
- Commenting needs only `Read`. The author holds implicit admin on their
  comment and alone can edit its body.

Details are in Appendix F.7.

### 4.6 Access

| Role | Can |
| ---- | --- |
| `viewer` | Read everything in the project; comment, reply and resolve; decide a review that asks them |
| `editor` | Also create, edit, move and delete items, boards, artifacts, custom types and statuses; request review; decide reviews; delete any comment |
| `admin` | Also manage access |

- Tracks uses only kernel permissions and roles, so a container's roles
  reach into the projects it holds.
- Every allowlist is closed, so each Tracks entity is created by the Tracks
  strategy that enforces its rules.
- The built-in set holds a single grant: `viewer` to `PUBLIC`.
- Deciding a review requires `Write`, except for its reviewer: the person
  a review asks decides it with `DecideAsReviewer`, which needs only
  `Read`. The reviewer is not the only one allowed to decide.

The full policy and the strategy table are in Appendices D and E.

## 5. Clients

| View | Web | Agent |
| ---- | --- | ----- |
| Home | My projects, Shared with me, create a project | Projects as places, my review count |
| Inbox | Three lists on the left. The selected artifact is on the right, with its linked document placed inline, so a reviewer decides in place | The three lists, each row its artifact's place |
| Project | One bar: the project's name, Outline and Boards, then share, a menu with Settings (types, statuses, sharing), and the inbox. A work item opens over the page in a dialog, with a button that opens it on its own | Types, statuses, boards, outline two levels deep, pipeline counts; create tools |
| Board | Status columns with draggable cards, and the statuses it leaves out | Columns with cards as places |
| Work item | Issue layout: header and path, then description, children and artifacts. Side panel: status, type, fields, references. Activity below | Fields, children, artifacts, references, open threads; update, attach, comment and move tools |
| Artifact | Review state and history, links as tabs placed inline, comment threads, Request review, Approve, Request changes | Reviews, each linked entity placed in full, threads; `request_review`, `decide_review` while open |

Each web view is a `defineView`. It reads through `useEntityQuery` and
`useChildren` and writes only through the generated strategy builders.
Every agent tool is a strategy bound to the place's entity, so an agent
decides with the same strategies as the web client. The kernel is the
only judge of permission. Queries, routes and view behavior are in
Appendices G and H.

## 6. Main trade-offs

All the trade-offs are in Appendix K.

- **Deleting a work item deletes what is under it.** This is the price of
  using containment for the hierarchy, which gives nesting, order, moves
  and "everything under this item" for free.
- **Anyone who can edit can approve**, including their own request. The
  Recently decided list is the check on this.
- **An approval does not pin what was approved.** The linked document or
  the links themselves can change afterwards.
- **Built-ins are the same everywhere.** A project cannot rename, hide or
  reorder them. In exchange a release changes them with no data migration.
- **A new status is on no board until a board adds it.** In exchange,
  column order is a person's choice and never shifts.
- **Types and statuses are named by slug.** A custom one is unresolved after
  a move. In exchange a move rewrites nothing.
- **References are untyped and ids only.** There is no "blocks" or
  "duplicates", and URLs go on artifacts. A typed relationship can be
  added beside the list later.
- **Custom fields are free-form.** They are not validated and cannot be
  filtered on.
- **No status means finished.** There are no progress counts across
  projects yet.

## 7. Open items

The full notes are in Appendix L.

- **Board membership.** Placing items on a board by hand, or scoping a board
  to one epic.
- **Outside reviewers.** Reviewers who cannot read the project.
- **Approved version.** Recording which version of a linked entity was
  approved.
- **Remote links.** Placing a linked entity from another deployment inline.
- **Cyclic moves.** `MoveWorkItem` refuses a move under an item's own
  descendant; the kernel's `ReparentChild` does not.
- **Notifications.** Telling a reviewer, and mentions in comments.
- **Field history.** Showing changes to an item's fields in Activity.
- **Archiving.** What happens to completed work items.
- **PR state.** Reading merged or closed from the code host.

---

## 8. As built

Where the app as built differs from, or adds to, the design above. The
code and its tests are the authority; this section is the map between the
two.

**Decided since the design**

- **Assignee.** A work item has an `assignee`: one principal, or none.
  `CreateWorkItem` and `UpdateWorkItem` take it, and it must be a person
  or a service account. There is no "assigned to me" list yet.
- **Type colors.** The built-in types are colored with the app hues, as an
  exception for type badges recorded in `APP_STYLING.md`: Epic cobalt,
  Feature lagoon, Story moss, Task harbor, Bug ember. A custom type picks
  one of the same hues or none.
- **Names.** Comments are made with `AddComment` and changed with
  `EditComment`. A work item's references are the field `refs`.

**Fields the design does not list**

- `WorkItem.opened_at`, `Artifact.attached_at`, `Review.requested_at` and
  `decided_at`, `Comment.posted_at`: set once by the strategy that creates
  or decides, and shown as "Opened 2h ago".
- `Comment.edited` and `Comment.resolved_by`.

**Rules the design does not state**

- A blank name or title is refused everywhere one is given.
- `MoveWorkItem` refuses a move under the item itself or anything inside it.
- Deleting a project needs `ManageAccess` on it, so an editor cannot.
- `UpdateWorkItem` with a `description` needs `base_version`. The web
  client shows the newer text beside the unsaved one only when the
  description itself changed while it was being written; a change to
  another field is not a conflict.
- A custom type or status is not deleted while a board still lists it,
  just as while a work item has it. The refusal names the boards and says
  what to change, so no board keeps a slug that resolves to nothing.
- The person a review asks decides it with `DecideAsReviewer`, which needs
  only `Read`, so a viewer asked to review can answer.
- A custom field value is text of at most 10,000 characters, a number or
  true/false.
- An assignee or reviewer of another deployment is refused. An artifact
  whose first link is on a deployment out of reach needs a `title`, and
  is refused, not retried, without one.

**Web client**

- The Boards tab shows the selected board in place, with the project's
  boards as tabs above it; a board is also a page of its own at its
  address.
- The review inbox keeps its selection and its collapsed lists in view
  state, as the other pages do.
- An artifact's review status reads Draft, In review, Changes requested or
  Approved. "Changes requested" is a draft whose latest review asked for
  changes; the stored status is still draft.
- Pasting a pull request URL when attaching suggests the PR type. The
  attach dialog asks for a title when the first link has no name to take.
- Deleting a thread, a reply, or a custom type or status asks first, as
  every other delete does.
- On a touch screen a board card is dragged after a short press, so a
  swipe that starts on a card scrolls.
- An artifact is not moved between work items in the web client; the
  strategy path exists.
- A list is fetched again when its page is returned to, so something made
  a moment ago on another page is there.
- The catalog entry has no icon of its own; gc draws the app's tile.
- Account menu and sign out are Tracks' own, on the shared tokens. The
  sharing panel is the framework's `AccessPanel`.

**Checks**

| Tier | Where | Run |
|---|---|---|
| Unit | `apps/tracks/backend/tracks/tests/` | `graphcore test -- tracks` |
| Spec, against a live stack | `apps/tracks/backend/tracks/specs/` | `python -m graphcore.testing.live tracks` from `apps/tracks/backend/` |
| Web client units | `apps/tracks/react_frontend/tests/` | `npm test` |
| Browser | `react_frontend/tests/integration/tracks*.spec.ts` | `npm run test:integration` |

The browser tier includes an accessibility scan (WCAG 2.1 A and AA) of
every view in light and dark. `TRACKS_SCREENSHOTS=1` also retakes the
pictures in `docs/screenshots/tracks/`.

---

# Appendices

## Appendix A — Definitions

| Term | Meaning |
| ---- | ------- |
| Project | A `tracks.Project`: the top-level container. It holds its work items, boards, custom types and custom statuses. A grant on a project reaches everything inside it. |
| Shared project | A project created inside another entity. It has that container's access in addition to its own grants. |
| Personal project | A project with no parent, owned by its creator, visible to others only through grants on it. |
| Work item | A `tracks.WorkItem`: one tracked thing in a project. It has a type and a status. |
| Status | A `tracks.Status`: where a work item stands. It has a slug and a name. It is built-in or custom. |
| Work item type | A `tracks.WorkItemType`: what kind of work an item is. It has a slug, a name, a look, a level and custom field definitions. It is built-in or custom. |
| Artifact type | A `tracks.ArtifactType`: what kind of thing an artifact links to. It has a slug, a name and an icon. It is built-in or custom. |
| Slug | A type's or a status's identifier: lowercase letters, digits and `_`, starting with a letter, at most 32 characters. Work items name their type and their status by slug, and artifacts their type. In a project, a slug names the project's own type or status with that slug, else the built-in one. |
| Built-in type | A type Tracks' manifest declares: one entity for the whole deployment, the same in every project. Work item types `epic`, `feature`, `story`, `task`, `bug`; artifact types `document`, `pr`. A release of Tracks changes a built-in type; nothing at runtime changes or deletes one. |
| Built-in set | The `tracks.BuiltinSet` with the key `tracks.builtins`: the top-level entity that contains the built-in types and statuses. Everyone can read it. |
| Built-in status | A status Tracks' manifest declares, on the terms of a built-in type: `not_started`, `started`, `blocked`, `completed`. |
| Custom status | A status a project adds. It belongs to that project and works everywhere a built-in status does. |
| Custom type | A type a project adds. It belongs to that project and works everywhere a built-in type does. |
| Unresolved type | A slug on a work item or artifact that neither its project nor the built-in set has a type for. It arises only when an item of a custom type moves to a project without that type. |
| Unresolved status | A slug on a work item that neither its project nor the built-in set has a status for. It arises only when an item with a custom status moves to a project without that status. |
| Manifest | Entities an app declares in code, each named by a key. `migrate` creates the ones that are missing and writes the declared fields of the ones that exist. At runtime the kernel refuses to change a declared field or delete a declared entity. |
| Key | An entity's `key`: a name unique in the deployment, set once, beginning with the app id. Code finds a declared entity by its key, never by its identifier. |
| Look | A work item type's `icon` and `color`. |
| `TypeColor` | Enum of a type's color: `none`, `ember`, `saffron`, `moss`, `lagoon`, `harbor`, `cobalt`, the hue tokens of `APP_STYLING.md`. |
| Level | A work item type's usual depth in the hierarchy, an integer from 1. Epic is 1, feature 2, story, task and bug 3. |
| Hierarchy | The nesting of work items by containment. An item usually sits under an item one level above its own, and a level 1 item directly in the project. This is a default, never enforced. |
| Top item | The ancestor of a work item that sits directly in the project, or the item itself when it sits there. |
| Outline | A project's work items as a tree, in sibling order. |
| Custom field | A named value on a work item, free-form. A work item type lists the custom fields its items usually carry. |
| Board | A `tracks.Board`: a view of a project's work items as columns, one for each status the board chooses, narrowed to chosen types. A work item shows on every board whose filter it matches. |
| Card | A work item as a board shows it. |
| Artifact | A `tracks.Artifact`: one or more links from a work item to the real thing, with a type. Its reviews are inside it. |
| Link | One thing an artifact points at: an entity identifier (`gc://<backend>/<local>`), of this deployment or another, or an `https` URL. An artifact's links are an ordered list. |
| Work item reference | An entity identifier in a work item's `refs`: a plain pointer from the item to anything, with no type, review or comments of its own. |
| Review | A `tracks.Review`: one request for a decision on an artifact, with the decision once it is made. It names a reviewer and a requester. |
| Open review | A review with no decision. An artifact has at most one. |
| Latest review | The review an artifact's `latest_review` names: the one requested most recently. It is the artifact's current state. |
| Review status | Where an artifact stands, read from its latest review: `draft` when it has none or its latest review asked for changes, `in_review` when its latest review is open, `approved` when its latest review approved. It is not stored. |
| Reviewer | The principal a review asks to decide. |
| Requester | The principal who requested a review. |
| `Decision` | Enum of a review decision: `approved`, `changes_requested`. |
| Comment | A `tracks.Comment`: a Markdown remark by one author on a work item or an artifact. |
| Thread | A comment whose parent is a work item or an artifact. It carries the resolved flag. |
| Subject | The work item or artifact a comment is on: its thread's parent. |
| Activity | A work item's comments as its view shows them: one conversation, oldest first, below the item's details. |
| Reply | A comment whose parent is a thread. |
| Review inbox | The Tracks view of reviews that need a decision, across every project the viewer can read. |
| Pipeline | A project's artifacts with their review statuses, by work item. |
| Principal | Who is acting: a `User` or a `ServiceAccount`. An agent in a conversation acts as the person who sent the message; an agent that signs in on its own is a service account. |
| Base version | The entity `version` a client's edit was made against. |
| Kernel permissions | `Read`, `Write`, `Create`, `Delete` and `ManageAccess`: the permissions every app's roles share. |
| `contained_by` | A type's policy argument naming the types its parent may have; a type that declares it is never top-level. |
| `granted_to_me` | A query flag restricting results to entities the viewer holds a grant on, directly or through a group, excluding grants to `PUBLIC`. |

## Appendix B — Entity classes and storage

| Type id | Access shape | Parent | `can_contain` | Typed fields (column-bound) |
| ------- | ------------ | ------ | ------------- | --------------------------- |
| `tracks.Project` | Shared or personal; shareable | Any container, or none | WorkItem, Board, WorkItemType, ArtifactType, Status | `name`, `description` |
| `tracks.BuiltinSet` | Everyone reads; nobody writes | None | WorkItemType, ArtifactType, Status | `name` |
| `tracks.WorkItemType` | Its parent's | Project or BuiltinSet | none | `slug`, `name`, `icon`, `color`, `level`, `custom_fields` |
| `tracks.ArtifactType` | Its parent's | Project or BuiltinSet | none | `slug`, `name`, `icon` |
| `tracks.Status` | Its parent's | Project or BuiltinSet | none | `slug`, `name` |
| `tracks.WorkItem` | Its project's | Project or WorkItem | WorkItem, Artifact, Comment | `title`, `description`, `type`, `status`, `fields`, `refs` |
| `tracks.Board` | Its project's | Project | none | `name`, `types`, `statuses` |
| `tracks.Artifact` | Its work item's | WorkItem | Review, Comment | `title`, `type`, `links`, `latest_review` |
| `tracks.Review` | Its artifact's | Artifact | none | `reviewer`, `requested_by`, `requested_at`, `decision`, `decided_by`, `decided_at`, `note` |
| `tracks.Comment` | Its subject's | WorkItem or Artifact (thread), or Comment (reply) | Comment | `body`, `resolved` |

Every field a query filters on, and every field a strategy enforces a rule
on, is a typed field bound to a column of the app's model. Generic kernel
strategies write only the attribute bag, so typed fields change only
through Tracks' strategies. Tracks relies on nothing in the bag.

- `WorkItem.type` and `Artifact.type` hold a type's slug, and
  `WorkItem.status` a status's slug, not an identifier (F.1, F.2).
  A work item is created at `not_started` unless `CreateWorkItem` is
  given a status.
- `WorkItem.description` and `Comment.body` are Markdown.
- `WorkItem.refs` is an ordered list of entity identifiers, in one
  column. The kernel indexes every identifier in it as a reference, so
  one predicate, or the kernel's reverse lookup, finds the work items
  that refer to a thing.
- No field marks a type or a status as built-in. It is built-in when its
  parent is the built-in set, and custom when its parent is a project.
- `WorkItem.fields` is a JSON object of custom field values, keyed by
  field name. `WorkItemType.custom_fields` is an ordered list of
  `{name, label}`.
- `Board.types` is a list of work item type slugs; empty means every
  type. `Board.statuses` is the board's columns: an ordered list of
  status slugs.
- `Artifact.links` is an ordered list of strings, each an entity
  identifier or an `https` URL, in one column, so one predicate finds the
  artifacts that link to a thing. The kernel indexes every identifier in
  it as a reference.
- An artifact's reviews are its children, every one of them, in the
  order they were requested; no field lists them. `Artifact.latest_review`
  holds the identifier of the newest of them, or null. It is a pointer
  into the children, not a second copy of them: it lets a view that
  shows many artifacts load each one's current state in one
  `useEntities`, without reading every artifact's children (F.6).
- `Comment.resolved` is set on a thread and null on a reply.
- `reviewer`, `requested_by` and `decided_by` hold principal identifiers.
  `Review.decision` is null while the review is open.

The entity classes, in `apps/tracks/backend/tracks/entities/tracks.py`:

```python
from datetime import datetime
from enum import StrEnum
from typing import Optional

from graphcore.public.entities import Entity, register_entity


class TypeColor(StrEnum):
    NONE = 'none'
    EMBER = 'ember'
    SAFFRON = 'saffron'
    MOSS = 'moss'
    LAGOON = 'lagoon'
    HARBOR = 'harbor'
    COBALT = 'cobalt'


class Decision(StrEnum):
    APPROVED = 'approved'
    CHANGES_REQUESTED = 'changes_requested'


@register_entity()
class Project(Entity):
    """Holds work items, boards, custom types and custom statuses. A grant on
    it reaches everything inside."""
    name: str = ''
    description: str = ''


@register_entity()
class BuiltinSet(Entity):
    """The one top-level holder of the built-in types and statuses, declared
    by the manifest."""
    name: str = ''


@register_entity()
class WorkItemType(Entity):
    """Built-in inside the built-in set, custom inside a project."""
    slug: str = ''
    name: str = ''
    icon: str = ''
    color: TypeColor = TypeColor.NONE
    level: int = 3
    custom_fields: list[dict] = []        # [{'name': ..., 'label': ...}], in order


@register_entity()
class ArtifactType(Entity):
    """Built-in inside the built-in set, custom inside a project."""
    slug: str = ''
    name: str = ''
    icon: str = ''


@register_entity()
class Status(Entity):
    """Built-in inside the built-in set, custom inside a project."""
    slug: str = ''
    name: str = ''


@register_entity()
class WorkItem(Entity):
    """One tracked thing. Its parent is its project or the item above it."""
    title: str = ''
    description: str = ''                 # Markdown
    type: str = ''                        # a work item type's slug
    status: str = 'not_started'           # a status's slug
    fields: dict = {}                     # custom field values, by name
    refs: list[str] = []                  # references: entity identifiers, in order


@register_entity()
class Board(Entity):
    """A query over its project's work items, shown as columns."""
    name: str = ''
    types: list[str] = []                 # work item type slugs; empty is every type
    statuses: list[str] = []              # status slugs: the columns, in order


@register_entity()
class Artifact(Entity):
    """Links from a work item to the real thing. Its reviews and comments are
    inside it."""
    title: str = ''
    type: str = ''                        # an artifact type's slug
    links: list[str] = []                 # entity identifiers or https URLs, in order
    latest_review: Optional[str] = None   # the newest Review inside it


@register_entity()
class Review(Entity):
    """One request for a decision on its artifact, with the decision once made."""
    reviewer: str = ''
    requested_by: str = ''
    requested_at: Optional[datetime] = None
    decision: Optional[Decision] = None   # null while open
    decided_by: Optional[str] = None
    decided_at: Optional[datetime] = None
    note: str = ''


@register_entity()
class Comment(Entity):
    """A thread when its parent is a work item or an artifact, a reply when
    its parent is a thread. Only threads carry `resolved`."""
    body: str = ''                        # Markdown
    resolved: Optional[bool] = None
```

Their storage, in `models.py`, bound in `persistence.py`:

```python
from django.db import models

from graphcore.public.persistence.django import EntityModel

from tracks.entities import Decision, TypeColor


def choices(enum):
    return [(member.value, member.value) for member in enum]


class ProjectModel(EntityModel):
    name = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)


class BuiltinSetModel(EntityModel):
    name = models.CharField(max_length=255)


class WorkItemTypeModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)
    icon = models.CharField(max_length=64, default='', blank=True)
    color = models.CharField(max_length=16, default='none', choices=choices(TypeColor))
    level = models.PositiveSmallIntegerField(default=3)
    custom_fields = models.JSONField(default=list)


class ArtifactTypeModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)
    icon = models.CharField(max_length=64, default='', blank=True)


class StatusModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)


class WorkItemModel(EntityModel):
    title = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)
    type = models.CharField(max_length=32, db_index=True)
    status = models.CharField(max_length=32, db_index=True)
    fields = models.JSONField(default=dict)
    refs = models.JSONField(default=list)


class BoardModel(EntityModel):
    name = models.CharField(max_length=255)
    types = models.JSONField(default=list)
    statuses = models.JSONField(default=list)


class ArtifactModel(EntityModel):
    title = models.CharField(max_length=255)
    type = models.CharField(max_length=32, db_index=True)
    links = models.JSONField(default=list)
    latest_review = models.CharField(max_length=64, null=True)


class ReviewModel(EntityModel):
    reviewer = models.CharField(max_length=64, db_index=True)
    requested_by = models.CharField(max_length=64, db_index=True)
    requested_at = models.DateTimeField()
    decision = models.CharField(max_length=24, null=True, db_index=True,
                                choices=choices(Decision))
    decided_by = models.CharField(max_length=64, null=True, db_index=True)
    decided_at = models.DateTimeField(null=True, db_index=True)
    note = models.TextField(default='', blank=True)


class CommentModel(EntityModel):
    body = models.TextField()
    resolved = models.BooleanField(null=True, db_index=True)
```

```python
def configure(entities):
    entities.bind_storage(Project, ProjectModel)
    entities.bind_storage(BuiltinSet, BuiltinSetModel)
    entities.bind_storage(WorkItemType, WorkItemTypeModel)
    entities.bind_storage(ArtifactType, ArtifactTypeModel)
    entities.bind_storage(Status, StatusModel)
    entities.bind_storage(WorkItem, WorkItemModel)
    entities.bind_storage(Board, BoardModel)
    entities.bind_storage(Artifact, ArtifactModel)
    entities.bind_storage(Review, ReviewModel)
    entities.bind_storage(Comment, CommentModel)
```

## Appendix C — Containment and placement

- `CreateProject` with a target creates the project inside it (a shared
  project); without one, it creates a top-level project owned by the
  caller (a personal project).
- The built-in set is top-level and has no owner: `migrate` creates it,
  with the built-in types and statuses inside it. It contains nothing
  else.
- Work items, boards, custom types, custom statuses and artifacts are
  always created with a target, and the target is the parent.
- The hierarchy is containment. A work item's parent is the project or
  another work item, and deleting a work item deletes the items and
  artifacts under it. No field names a parent item.
- Every type but the project and the built-in set declares
  `contained_by`, so the kernel refuses to place one at the top level or
  under any other parent, whether by create or by move. Every work item
  therefore has exactly one project among its ancestors, and no field
  names it: a work item's project is the `tracks.Project` in its
  `ancestor_ids`.
- A board contains nothing. A work item shows on a board because the
  board's query matches it (F.4).
- An artifact's reviews are its children, in the order they were
  requested. A review never moves and is never reordered, and it is
  deleted only with its artifact.
- A work item's and an artifact's comments are their children: threads
  directly inside the subject, beside its child items, artifacts or
  reviews, and replies inside their thread, in the order they were
  written. Whether a comment is a thread or a reply follows from its
  parent. A comment is never moved or reordered on its own; it moves with
  its work item, and is deleted with its subject.
- Nothing an artifact links to is contained in it. Deleting an artifact
  deletes its links, its reviews and its comments and nothing else, and
  deleting the linked thing leaves the artifact in place.
- Sibling order is the kernel's (`sibling_position`, `ReorderChild`).
  Tracks stores no position of its own: the built-in types and statuses
  are in the order the manifest declares them, a project's custom ones in
  the order the project puts them, and work items under one parent in
  their order in the outline.
- Per-principal interface state (the selected tab, expanded items, the
  selected artifact in the inbox) is view state held in `View`s, never on
  Tracks entities.

## Appendix D — Policy

Tracks uses the kernel's default roles and requires only kernel
permissions, so containment works across apps: any container whose roles
carry `Read` and `Write` gives its grantees the same reach into the
projects it holds.

```python
def configure(policy):
    policy.define(Project, shareable=True,
                  can_contain=[WorkItem, Board, WorkItemType, ArtifactType,
                               Status],
                  other_strategies=False,
                  strategies={CreateProject: Create(), UpdateProject: Write(),
                              CreateWorkItem: Create(), CreateBoard: Create(),
                              CreateWorkItemType: Create(),
                              CreateArtifactType: Create(),
                              CreateStatus: Create(),
                              ReparentChild: Write(), DeleteEntity: Delete(),
                              CreateGrant: ManageAccess(),
                              CreateInvite: ManageAccess()})
    policy.define(BuiltinSet, shareable=True,
                  can_contain=[WorkItemType, ArtifactType, Status],
                  other_strategies=False, strategies={})
    policy.define(WorkItemType, contained_by=[Project, BuiltinSet],
                  can_contain=[], other_strategies=False,
                  strategies={CreateWorkItemType: Create(),
                              UpdateWorkItemType: Write(),
                              ReorderChild: Write(), DeleteType: Delete()})
    policy.define(ArtifactType, contained_by=[Project, BuiltinSet],
                  can_contain=[], other_strategies=False,
                  strategies={CreateArtifactType: Create(),
                              UpdateArtifactType: Write(),
                              ReorderChild: Write(), DeleteType: Delete()})
    policy.define(Status, contained_by=[Project, BuiltinSet],
                  can_contain=[], other_strategies=False,
                  strategies={CreateStatus: Create(), UpdateStatus: Write(),
                              ReorderChild: Write(), DeleteStatus: Delete()})
    policy.define(WorkItem, contained_by=[Project, WorkItem],
                  can_contain=[WorkItem, Artifact, Comment],
                  other_strategies=False,
                  strategies={CreateWorkItem: Create(), UpdateWorkItem: Write(),
                              AttachArtifact: Create(), AddComment: Read(),
                              ReparentChild: Write(), ReorderChild: Write(),
                              DeleteEntity: Delete()})
    policy.define(Board, contained_by=[Project], can_contain=[],
                  other_strategies=False,
                  strategies={CreateBoard: Create(), UpdateBoard: Write(),
                              ReorderChild: Write(), DeleteEntity: Delete()})
    policy.define(Artifact, contained_by=[WorkItem],
                  can_contain=[Review, Comment],
                  other_strategies=False,
                  strategies={AttachArtifact: Create(), UpdateArtifact: Write(),
                              RequestReview: Write(), AddComment: Read(),
                              ReparentChild: Write(), ReorderChild: Write(),
                              DeleteEntity: Delete()})
    policy.define(Review, contained_by=[Artifact], can_contain=[],
                  other_strategies=False,
                  strategies={RequestReview: Create(), DecideReview: Write(),
                              DecideAsReviewer: Read()})
    policy.define(Comment, create=Read(),
                  contained_by=[WorkItem, Artifact, Comment],
                  can_contain=[Comment],
                  other_strategies=False,
                  strategies={AddComment: Read(), EditComment: Read(),
                              DeleteEntity: Delete()})
    policy.extend(Deployment, strategies={CreateProject: Create()})
```

| Role | Holds | Can, in Tracks |
| ---- | ----- | -------------- |
| `viewer` | `Read` | Read projects, boards, work items and artifacts; see the pipeline and the inbox; comment on work items and artifacts, reply, and resolve threads; decide a review that asks them |
| `editor` | `Read`, `Write`, `Delete`, `Create` | Also create, edit, move and delete work items, boards and artifacts; add and change custom types and statuses; request review; approve and request changes; delete any comment |
| `admin` | `Read`, `Write`, `Delete`, `ManageAccess` | Also manage access to the project |

- Only the project is shared by people. A grant on a project reaches
  every work item, board, custom type, custom status and artifact in it,
  including those created after the grant.
- The built-in set is `shareable` only so that it holds the one grant the
  manifest declares: `viewer` to `PUBLIC`, which makes the built-in types
  and statuses readable by everyone. Its allowlist is empty, so no
  strategy targets it: nobody grants on it, adds to it or deletes it at
  runtime.
- Commenting requires only `Read`, so everyone on a project discusses a
  work item or an artifact, viewers included. A comment's author holds
  implicit `Admin` on it as its owner, which is how a viewer deletes
  their own comment; `EditComment` checks that only the author changes
  a `body`.
- Deciding a review requires `Write` on the review, or being its
  reviewer. Anyone who can edit a project can approve in it with
  `DecideReview`: the reviewer, the requester, or an agent acting as
  either. The person a review asks also decides it with
  `DecideAsReviewer`, which needs only `Read` and refuses anyone else, so
  a viewer asked to review can answer.
- Every allowlist is closed, so every Tracks entity is created by the
  Tracks strategy that sets the fields its rules depend on: a work item
  with a type and a status its project has, an artifact with valid
  links. The generic `CreateEntity` creates none of them. The built-in set
  and what it holds are the exception: `migrate` writes them from the
  manifest, and no strategy does.
- The kernel strategies each type keeps are listed with it:
  `ReparentChild` on projects, work items and artifacts, which is what
  makes a move an ordinary kernel move; `ReorderChild` on everything with
  an order; `DeleteEntity` on everything but types, statuses and
  reviews; `CreateGrant` and `CreateInvite` on the project. A review
  lists no kernel strategy at all: it is written only by `RequestReview`,
  `DecideReview` and `DecideAsReviewer`, and goes only when its artifact is deleted.
- Types are deleted only by `DeleteType` and statuses only by
  `DeleteStatus`, which refuse a built-in one and one a work item, an
  artifact or a board still names. Boards,
  types and statuses list no `ReparentChild`, so a board, a custom type
  or a custom status never leaves its project, and none enters the
  built-in set.
- `CreateProject` is on the deployment's allowlist because it runs
  without a target. Every member holds `Create` on the deployment.

## Appendix E — Strategies

| Strategy | Target | Params | Requires | Effect | Returns |
| -------- | ------ | ------ | -------- | ------ | ------- |
| `CreateProject` | Container, or none | `name`, `description?` | `Create` on target, or on deployment | New project inside the target, or top-level | `project_id` |
| `UpdateProject` | Project | `name?`, `description?` | `Write` | Sets the given fields | — |
| `CreateWorkItemType` | Project | `slug`, `name`, `level`, `icon?`, `color?`, `custom_fields?` | `Create` | New custom work item type | `type_id` |
| `UpdateWorkItemType` | WorkItemType | `name?`, `level?`, `icon?`, `color?`, `custom_fields?` | `Write` | Sets the given fields of a custom type | — |
| `CreateArtifactType` | Project | `slug`, `name`, `icon?` | `Create` | New custom artifact type | `type_id` |
| `UpdateArtifactType` | ArtifactType | `name?`, `icon?` | `Write` | Sets the given fields of a custom type | — |
| `DeleteType` | WorkItemType or ArtifactType | — | `Delete` | Deletes a custom type no work item or artifact in the project has and no board shows | — |
| `CreateStatus` | Project | `slug`, `name` | `Create` | New custom status | `status_id` |
| `UpdateStatus` | Status | `name?` | `Write` | Sets the given fields of a custom status | — |
| `DeleteStatus` | Status | — | `Delete` | Deletes a custom status no work item in the project has and no board has as a column | — |
| `CreateWorkItem` | Project or WorkItem | `title`, `type`, `description?`, `status?`, `fields?`, `refs?` | `Create` | New work item inside the target, last among its siblings, at `not_started` unless `status` is given | `work_item_id` |
| `UpdateWorkItem` | WorkItem | `title?`, `type?`, `status?`, `fields?`, `refs?`, `description?`, `base_version?` | `Write` | Sets the given fields (see Work items) | `version` |
| `CreateBoard` | Project | `name`, `types?`, `statuses?` | `Create` | New board; every type, and every status the project has, unless given | `board_id` |
| `UpdateBoard` | Board | `name?`, `types?`, `statuses?` | `Write` | Sets the given fields | — |
| `AttachArtifact` | WorkItem | `type`, `links`, `title?` | `Create` | New artifact inside the work item, at `draft` | `artifact_id` |
| `UpdateArtifact` | Artifact | `title?`, `type?`, `links?` | `Write` | Sets the given fields | — |
| `RequestReview` | Artifact | `reviewer?` | `Write` | Opens a review of the artifact with a reviewer, or changes the reviewer of its open review | `review_id` |
| `DecideReview` | Review | `decision`, `note?`, `base_version?` | `Write` | Records the decision on an open review | `decision` |
| `DecideAsReviewer` | Review | `decision`, `note?`, `base_version?` | `Read`; only the review's reviewer | As `DecideReview`, for the person the review asks | `decision` |
| `AddComment` | WorkItem, Artifact or Comment | `body` | `Read` | On a work item or an artifact: a thread. On a comment: a reply in that comment's thread | `comment_id` |
| `EditComment` | Comment | `body?`, `resolved?` | `Read`; `body` only by the author; `resolved` only on a thread | Sets the given fields | — |
| `MoveWorkItem` | WorkItem | `parent_id` | `Write`; `Create` on the new parent | Moves it, with everything it contains, into a work item or a project; never under itself | `parent_id` |
| `ReparentChild` (kernel) | Artifact or Project | `parent_id` | `Write` on it and on its old parent; `Create` on the new parent | Moves it, with everything it contains | `parent_id` |
| `ReorderChild` (kernel) | WorkItem, Board, a custom type, a custom status or Artifact | `before_child_id`, `after_child_id`, `to_start` or `to_end` | `Write` | Moves it among its siblings | — |
| `CreateGrant` (kernel) | Project | `subject_id`, `role_name` | `ManageAccess` | Grants the role to a person or group | `grant_entity_id` |
| `DeleteEntity` (kernel) | Project, WorkItem, Board, Artifact or Comment | — | `Delete` | Deletes it and everything it contains | — |

Every enum param lists its values in the strategy's request schema, so the
generated web builders and the agent tool signatures offer exactly those
values. `type` and `status` params are strings: the valid slugs are data.

## Appendix F — Rules in detail

### F.1 Types

- **Built-in types are declared, not created.** Tracks' manifest
  declares the built-in set and, inside it, one `WorkItemType` for each of
  `epic` (level 1), `feature` (level 2), `story`, `task` and `bug`
  (level 3), and one `ArtifactType` for each of `document` and `pr`. A
  team's own kinds, such as a design document, are custom types. Each record names every field of its type. `migrate` creates what
  is missing and saves what differs, so a deployment holds one entity per
  built-in type and every project uses those. `CreateProject` creates the
  project and nothing else.

  ```python
  # apps/tracks/backend/tracks/manifests.py
  BUILTINS_KEY = 'tracks.builtins'

  WORK_ITEM_TYPES = [('epic', 'Epic', 1), ('feature', 'Feature', 2),
                     ('story', 'Story', 3), ('task', 'Task', 3),
                     ('bug', 'Bug', 3)]
  ARTIFACT_TYPES = [('document', 'Document'), ('pr', 'PR')]
  STATUSES = [('not_started', 'Not started'), ('started', 'Started'),
              ('blocked', 'Blocked'), ('completed', 'Completed')]


  def configure(manifests):
      builtin = Record(BuiltinSet, key=BUILTINS_KEY, name='Built-ins')
      manifests.declare(
          builtin,
          *[Record(WorkItemType, key=f'tracks.work_item_type.{slug}',
                   parent=builtin, slug=slug, name=name, icon=slug,
                   color=TypeColor.NONE, level=level, custom_fields=[])
            for slug, name, level in WORK_ITEM_TYPES],
          *[Record(ArtifactType, key=f'tracks.artifact_type.{slug}',
                   parent=builtin, slug=slug, name=name, icon=slug)
            for slug, name in ARTIFACT_TYPES],
          *[Record(Status, key=f'tracks.status.{slug}', parent=builtin,
                   slug=slug, name=name)
            for slug, name in STATUSES],
          Record(Grant, parent=builtin, subject_id=PUBLIC, role_name='viewer'),
      )
  ```

- **Built-in types change by release, and only by release.** A release
  that changes a record changes that type in every project on its
  `migrate`; a release that adds a record adds the type to every project.
  At runtime every field of a built-in type is a declared field, so the
  kernel refuses a save that changes one, a move, a reorder and a delete,
  with `Forbidden` naming the manifest. `UpdateWorkItemType`,
  `UpdateArtifactType` and `DeleteType` refuse a type whose parent is not
  a project before that, with `InvalidRequest`.
- **`migrate` never deletes.** A type whose record a release drops stays
  in the built-in set, and work items and artifacts of that type keep
  resolving.
- **A project's types are the built-in types and its own.** In a project,
  a slug resolves to the project's own type of that kind with that slug,
  else to the built-in one. Clients list the built-in types first, in
  declared order, then the project's own in sibling order.
- **A slug is unique among a project's types of one kind, built-in types
  included**, and write-once. `CreateWorkItemType` and
  `CreateArtifactType` refuse a slug that a built-in type or one of the
  project's own types has, with `Conflict`. Each takes the project's
  `types` lock (`try_acquire_lock`) for the check and the create, so two
  requests never both take one slug; the one that finds the lock held is
  refused with `Conflict`.
- **A project's own type wins over a built-in type a release adds with
  the same slug.** The project's items keep the type they had, and that
  project does not list the built-in one.
- **Items name their type by slug.** `CreateWorkItem`, `UpdateWorkItem`
  (when it sets `type`), `AttachArtifact`, `UpdateArtifact` (when it sets
  `type`), `CreateBoard` and `UpdateBoard` (for each of `types`) refuse a
  slug that resolves to no type in the project, with `InvalidRequest`
  naming the slugs that do.
- **A custom type in use is not deleted.** `DeleteType` refuses, with
  `Conflict` and the number found, a work item type that any work item in
  the project has, and an artifact type that any artifact in the project
  has. It also refuses a work item type that a board in the project shows
  (lists in its `types`), naming those boards in `boards`, so no board is
  left naming a type that resolves to nothing. The refusal says what to
  change first.
- **Level is advice.** A client creating a work item inside an item of
  level *n* offers the types of level *n* + 1 first, and at the project's
  top the types of level 1 first. Every type is offered and none is
  refused, at any depth.
- **Custom fields are prompts.** A type's `custom_fields` are the inputs a
  client shows for an item of that type. `UpdateWorkItem` checks no value
  against them: `fields` holds any names of 1 to 64 characters, each with
  text of at most 10,000 characters, a number or true/false, and a value
  outlives a change of the item's type or of the type's definition.
- **An unresolved type renders, and is left alone.** A work item or
  artifact whose slug resolves to no type shows a neutral badge with the
  slug. Every strategy still runs on it; only setting `type` requires a
  slug that resolves. A project gains the missing type by
  `CreateWorkItemType` or `CreateArtifactType` with that slug.
- **A type's look.** `icon` names an icon in the set Tracks' web client
  ships; a name the client does not know renders as the type's first
  letter. `color` is a `TypeColor`.

### F.2 Statuses

- **A status is built-in or custom, on the terms of a type.** The
  manifest declares `not_started`, `started`, `blocked` and `completed`
  in the built-in set. Everything Types says of a built-in and a custom type
  holds for a status: built-in ones change by release and only by release,
  a slug resolves to the project's own status before the built-in one, a
  slug is unique among a project's statuses with the built-in ones
  included and is write-once, and a project's own status wins over a
  built-in one a release adds with its slug. `CreateStatus` takes the
  project's `statuses` lock for its check and its create. `UpdateStatus`
  and `DeleteStatus` refuse a status whose parent is not a project, with
  `InvalidRequest`.
- **A status is a slug and a name.** Tracks gives no status a meaning
  beyond its name: nothing reads a status to decide whether work is
  finished.
- **Order.** Clients list the built-in statuses first, in declared order,
  then the project's own in sibling order.
- **A custom status in use is not deleted.** `DeleteStatus` refuses, with
  `Conflict` and the number found, a status that any work item in the
  project has, and a status that any board in the project has as a column,
  naming those boards in `boards`. The refusal says what to change first,
  so no board is left with a column that resolves to nothing.
- **An unresolved status renders, and is left alone.** A work item whose
  status slug resolves to no status shows a neutral badge with the slug,
  in the outline and on its own view, and is on no board. Every strategy
  still runs on it; only setting `status` requires a slug that resolves.
  A project gains the missing status by `CreateStatus` with that slug.

### F.3 Work items

- **Status.** A work item has one status, held as a slug. It is the
  column the item shows in on every board that lists it. `CreateWorkItem`
  and `UpdateWorkItem` (when it sets `status`) refuse a slug that resolves
  to no status in the project, with `InvalidRequest` naming the slugs
  that do. Any status follows any other.
- **Each call sets only the fields it names.** Two clients that change
  different fields of one item both succeed.
- **`fields` merges.** Each name given is set to its value; a name given
  as `null` is removed. Names not given are untouched.
- **`refs` is replaced whole.** `CreateWorkItem` and
  `UpdateWorkItem` accept a list of entity identifiers, of this
  deployment or another, with none repeated, and refuse anything else,
  a URL included, with `InvalidRequest`. A client that adds or removes
  one sends the full new list. A reference to an entity the caller cannot
  read is stored as written; it grants no access.
- **A reference is a pointer, not an artifact.** It has no type, no
  review and no comments, and Tracks reads nothing through it. Something
  that is to be reviewed, or is a URL, is an artifact.
- **A work item outlives what it refers to.** `WorkItem` declares no
  `dependent_on`: deleting a referenced entity leaves the identifier in
  `refs`, shown as unavailable. A reference to another work item
  is an ordinary one; moving or deleting either item changes nothing on
  the other.
- **`description` is replaced whole and carries a precondition.** A call
  that sets `description` gives `base_version`, and is refused with
  `Conflict`, carrying the current version, when `base_version` is not the
  item's `version`. `base_version` is optional otherwise and, when given,
  is enforced the same way.
- **A stale edit raises `Conflict`**, never `ConcurrentModificationError`,
  which the executor retries. When the executor does retry, it reruns the
  strategy against the reloaded item, where a stale `base_version` fails
  its check.
- **Moving.** `MoveWorkItem` moves a work item, with the items and
  artifacts under it, to another item or to a project. It requires `Write`
  on the item and `Create` on the new parent, and refuses a move under the
  item itself or anything inside it. A move
  to another project changes nothing on the item: its slugs travel with
  it, and it has the new project's access because it is contained there.
  A built-in type or status resolves to the same entity in every
  project, so only a custom type or a custom status is unresolved after a
  move.

### F.4 Boards

- **A board is a query.** Its cards are the work items of its project
  whose `type` is one of the board's `types` (any type, when `types` is
  empty) and whose `status` is one of the board's `statuses`. Nothing
  records that an item is on a board.
- **Columns are statuses.** A board shows one column per entry of
  `statuses`, in that order, headed by the status's name. A work item
  with a status the board leaves out is not on the board, and an entry
  that resolves to no status shows no column.
- **A board's columns are chosen, not derived.** `CreateBoard` without
  `statuses` stores every status the project has, in listing order.
  `CreateBoard` and `UpdateBoard` refuse a slug that resolves to no status
  in the project, with `InvalidRequest`. A status added to the project
  later is a column on a board once `UpdateBoard` adds it.
- **Moving a card between columns is `UpdateWorkItem` with `status`.**
  The card moves on every board that shows it.
- **Order within a column** is ascending `sibling_position`. For cards
  under one parent that is their order in the outline, and dropping a card
  between two of its siblings runs `ReorderChild`. Cards under different
  parents keep the order they were created or last reordered in.
- **A work item created from a board** is created in the project, or
  inside an item the person picks, with the column's status.

### F.5 Artifacts and links

- **An artifact has one or more links, in order.** One link is the
  usual case. Several make the artifact a composite: a design with its
  diagrams, a scope with the research behind it. The order is the order a
  person reads them in, and Tracks gives it no other meaning.
- **Links are validated in form only.** `AttachArtifact` and
  `UpdateArtifact` accept a list of one or more entries, each an entity
  identifier or an absolute `https` URL, with none repeated, and refuse
  anything else with `InvalidRequest`. A link to an entity the caller
  cannot read, or on another deployment, is stored as written: a
  reference grants no access and an unavailable target is an expected
  state.
- **`UpdateArtifact` replaces the list whole.** A client that adds or
  removes one link sends the full new list.
- **A review is of the artifact, not of its links.** `UpdateArtifact`
  sets new `links` as it sets a title, and the artifact's reviews and
  its review status stay as they are. What the artifact links to is the
  artifact's to say.
- **Title.** When `title` is omitted and the first link is an entity the
  caller can read, the title is that entity's `display_name`. Otherwise
  `title` is required. A first link on another deployment that cannot be
  reached now counts as unreadable: the request is refused for want of a
  title, not retried as an outage.
- **An artifact attaches to a work item of any type** and to nothing else.
- **Reading an artifact does not read its links.** Each linked entity's
  own deployment and policy decide who reads it. A viewer who cannot read
  one sees the artifact's stored title, type and review status, and the
  links they can read.
- **Tracks writes nothing on a linked thing.** The app that owns it
  finds the artifacts that link to it with `ContainsValue('links', <id>)`
  or the kernel's reverse lookup.
- **An artifact outlives its links.** `Artifact` declares no
  `dependent_on`: deleting a linked entity leaves the artifact, with its
  reviews, showing that link as unavailable.

### F.6 Review

The diagram in section 4.4 is an artifact's review status. Each
`RequestReview` arrow out of `draft` or `approved` creates a review, and each `DecideReview`
arrow decides one.

- **A review is one request and its decision.** `RequestReview` creates
  it open, with its `reviewer`, `requested_by` and `requested_at`.
  `DecideReview` writes its `decision`, `decided_by`, `decided_at` and
  `note`, once. A decided review never changes.
- **An artifact's state is its latest review.** Its review status is
  read from the review `latest_review` names and is stored nowhere else.
  An artifact with no review is `draft`. Nothing requires review: no
  strategy in Tracks reads an artifact's reviews to allow or refuse
  anything else.
- **At most one review is open.** `RequestReview` on an artifact whose
  latest review is open creates nothing: it sets that review's
  `reviewer`, `requested_by` (the caller) and `requested_at` (now). On
  any other artifact it creates a review inside it, after its earlier
  reviews, and sets the artifact's `latest_review` to it. `reviewer` is
  the principal given, or the caller when omitted; a `reviewer` that is
  not a `User` or a `ServiceAccount` of this deployment is refused with
  `InvalidRequest`.
- **`RequestReview` runs one at a time on an artifact.** It takes the
  artifact's `review` lock (`try_acquire_lock`) for its check and its
  create; a request that finds the lock held is refused with `Conflict`.
- **`DecideReview`** runs on an open review; on a decided one it raises
  `Conflict` carrying the decision already made. With
  `decision: changes_requested` it requires a non-blank `note`. It sets
  `decision`, `decided_by` (the caller), `decided_at` (now) and `note`,
  in one save of the review. It writes nothing on the artifact.
- **The reviewer decides it.** `DecideAsReviewer` is `DecideReview` for
  the person a review asks. It needs only `Read`, so a viewer asked to
  review approves or requests changes, and it refuses, with `Forbidden`,
  anyone the review does not ask. Everyone else who can edit the project
  decides with `DecideReview`.
- **History is the artifact's reviews, in order.** Requesting review
  after a decision opens a new review and leaves the earlier ones as they
  are, so an artifact shows every round: who was asked, who decided, what
  they decided, and the note.
- **A decision is for the review as the decider saw it.** With
  `base_version`, `DecideReview` raises `Conflict` when the review's
  `version` differs, which is the case when its reviewer has been
  changed. The web client always sends it.
- **Two decisions on one review do not both apply.** The first save
  wins; the second run, retried against the reloaded review, finds a
  decision and raises `Conflict`.
- **A decision records the principal, not the client.** A decision an
  agent makes in a conversation is recorded under the person the agent
  acts as, exactly as that person's own click is. A decision by an agent
  that signs in on its own is recorded under its service account.
- **Only the review an artifact names is a request.** `RequestReview`
  saves the new review first and the artifact, with `latest_review`,
  last. An open review that its artifact does not name is what a request
  that failed between the two saves leaves behind: no client lists it,
  and the next `RequestReview` creates a review of its own.

### F.7 Comments

- **`AddComment` infers what it creates from its target.** On a work
  item or an artifact it creates a thread, unresolved, last among the
  subject's threads. On a thread it creates a reply inside it. On a reply it
  creates a reply inside that reply's thread: threads are one level deep.
  A blank `body` is refused with `InvalidRequest`.
- **Comments are about their subject.** A thread is anchored to
  nothing: not to a field, a link, a passage or a review. Editing a work
  item, changing its status or type, moving it, changing an artifact's
  links, requesting review and deciding change no comment.
- **A work item's comments are its own.** They are not its artifacts'
  comments, and not its child items'. A work item's activity shows its
  own threads only; an artifact's comments show on the artifact. A
  remark on a passage of a linked document is a comment in the app that
  owns the document (a Stacks thread), and Tracks shows it there.
- **`EditComment`** sets `body` only for the comment's author, and
  `resolved` only on a thread; anything else is refused with
  `InvalidRequest`. Anyone who can read the artifact resolves or reopens
  a thread.
- **Deleting a comment deletes its replies.** A thread's author, or any
  editor, deletes the thread with everything in it.
- **A comment records the principal.** An agent in a conversation
  comments as the person it acts as, exactly as for a decision.
- **A change request's note is not a comment.** It is part of the review
  and never changes. Discussion of it is a thread.

## Appendix G — Queries

Every list a client shows is a typed, access-scoped query. The kernel adds
the viewer's read predicate; a query never needs its own access clause.
`me` is the viewer's principal identifier.

| Surface | `type_ids` | `parent_id` | `granted_to_me` | `where` |
| ------- | ---------- | ----------- | --------------- | ------- |
| My projects | `Project` | — | — | `AllOf(Equal('parent_id', None), Equal('owner', me))` |
| Shared with me | `Project` | — | `true` | — |
| Projects in a container | `Project` | container | — | — |
| The built-in set | `BuiltinSet` | — | — | `Equal('key', 'tracks.builtins')` |
| The built-in types and statuses | `WorkItemType`, `ArtifactType`, `Status` | the built-in set | — | — |
| A project's custom types and statuses | `WorkItemType`, `ArtifactType`, `Status` | project | — | — |
| A project's boards | `Board` | project | — | — |
| A board's cards | `WorkItem` | — | — | `AllOf(ContainsValue('ancestor_ids', project), InValues('type', board.types), InValues('status', board.statuses))` |
| What a board leaves out | `WorkItem` | — | — | `AllOf(ContainsValue('ancestor_ids', project), InValues('type', board.types), InValues('status', <the project's statuses not in board.statuses>))` |
| Everything under a work item | `WorkItem` | — | — | `ContainsValue('ancestor_ids', item)` |
| A project's pipeline | `Artifact` | — | — | `ContainsValue('ancestor_ids', project)` |
| Needs my review | `Review` | — | — | `AllOf(Equal('reviewer', me), Equal('decision', None))` |
| Waiting on others | `Review` | — | — | `AnyOf(AllOf(Equal('requested_by', me), Equal('decision', None)), AllOf(Equal('decision', 'changes_requested'), Equal('decided_by', me)))` |
| Recently decided | `Review` | — | — | `Range('decided_at', gte=<seven days ago>)` |
| Artifacts that link to a thing | `Artifact` | — | — | `ContainsValue('links', <id or URL>)` |
| Work items that refer to a thing | `WorkItem` | — | — | `ContainsValue('refs', <id>)` |
| A subject's threads | `Comment` | work item or artifact | — | — |
| A subject's open threads | `Comment` | work item or artifact | — | `Equal('resolved', False)` |
| A thread's replies | `Comment` | thread | — | — |

- A board with empty `types` leaves the `type` clause out.
- The built-in set is found by its key, since its identifier differs
  between deployments. A client reads it and what it holds once and uses
  them for every project; a strategy that checks a slug reads them in its
  run.
- A subject's threads are its children of type `Comment`, read in
  sibling order with `useChildren` and `ctx.children` like its other
  children.
- A work item's direct children and artifacts, and a project's outline,
  are read through the parent in sibling order (`useChildren`,
  `ctx.children`), not by query.
- The three inbox queries have no project clause: they span every project
  the viewer can read, which is what makes the inbox work across
  projects.
- A work item's artifacts and an artifact's reviews are read as children.
  The review status of each artifact a view shows comes from its latest
  review, and a view loads those for all its artifacts in one
  `useEntities` over their `latest_review`.
- "Needs my review" and "Waiting on others" keep, in the client, only
  the reviews their artifact's `latest_review` names. A change request
  the requester has answered with a new review is no longer waiting.
- "Waiting on others" leaves out, in the client, the reviews already
  under "Needs my review" (a request the viewer made of themselves).
- "Recently decided" lists the decisions the viewer can read, whoever
  made them, that their artifact's `latest_review` still names, less
  those already under "Waiting on others". So an artifact is in one list
  at most: a decision a later review replaced is the artifact's history,
  which its page lists under Earlier reviews.
- The inbox keeps its selection as a review and shows that review's
  artifact. When a newer review takes the artifact's row, or for the
  moment it has no row, the artifact stays open beside the list. Closing
  it then would drop its reviews from the page just as the new one
  arrives, and it would open again without it.
- Queries return in identifier order. The inbox reads each section whole
  and sorts it in the client: "Needs my review" and "Waiting on others"
  by `requested_at`, oldest first; "Recently decided" by `decided_at`,
  newest first.

## Appendix H — Routes and views

### H.1 Routes and addresses

| Address | View name | Subject |
| ------- | --------- | ------- |
| `/tracks` | `tracks.home` | — |
| `/tracks/inbox` | `tracks.inbox` | — |
| `/e/<backend>/<project>` | `tracks.project` (default for `Project`) | the project |
| `/e/<backend>/<board>` | `tracks.board` (default for `Board`) | the board |
| `/e/<backend>/<work item>` | `tracks.work_item` (default for `WorkItem`) | the work item |
| `/e/<backend>/<artifact>` | `tracks.artifact` (default for `Artifact`) | the artifact |

```python
def configure(routes):
    routes.add('/tracks', 'tracks.home', catalog=Catalog(
        label='Tracks', icon='/static/tracks/icon.svg',
        description='Track work in projects and decide on artifacts',
    ))
    routes.add('/tracks/inbox', 'tracks.inbox')
```

`/tracks` is the app's catalog entry, so a workspace shows Tracks in its
dock. The inbox is a route of its own, so a person adds it to a workspace
as a shortcut and an agent opens it directly.

### H.2 Web views

| View | Default for | Renders | View state | While loading |
| ---- | ----------- | ------- | ---------- | ------------- |
| `tracks.home` | — | My projects and Shared with me; a link to the inbox; create a project | selected section | a list skeleton |
| `tracks.inbox` | — | On the left, three lists: Needs my review, Waiting on others, Recently decided. On the right, the selected review's artifact, placed as `<EntityView entityId={…} />` | selected review, collapsed lists | a list skeleton beside a card skeleton |
| `tracks.project` | `Project` | Tabs: Outline (the tree of work items; create, nest, reorder, move), Boards (the project's boards, the selected one placed inline); Settings (types, statuses, sharing) from the project's menu. A click on a work item shows it in a dialog over the page | selected tab, expanded items, selected board | a skeleton of the selected tab |
| `tracks.board` | `Board` | Columns by status with cards; drag between columns; the board's types and columns | — | column skeletons |
| `tracks.work_item` | `WorkItem` | Type badge, title, status, the path of its ancestors, description, custom fields, child items, artifacts with their review status, references; Activity: its comment threads with replies and a comment box | — | a card skeleton |
| `tracks.artifact` | `Artifact` | Artifact type, title and review status; its work item with type badge and top item; its latest review: requester, reviewer and how long it has waited, or the decision and its note; its earlier reviews, newest first; its links, the selected one shown inline; its comment threads, open ones first, with replies; Request review, Approve, and Request changes with a note; comment, reply, resolve | — | a card skeleton over a document skeleton |

Each view is a `defineView` export from the app's `react_frontend`
module. It lists through `useEntityQuery` with the predicates above and
`useChildren` for ordered children, suspending on what it needs, and
writes only through the generated strategy builders. The kernel is the
only judge of permission: a view offers each action and shows a refused
strategy's failed result.

- **An inbox row** is a review. It shows its artifact's type and title,
  the work item with type badge, the work item's top item, who requested
  the review or who decided it, and how long ago. The artifact, work item
  and top item come from the review's `ancestor_ids`, loaded with the
  list in one `useEntities`.
- **The three inbox queries are preloaded together**, so the lists
  appear at once. The detail pane sits in its own `Loading` boundary, so
  selecting another artifact never brings back the lists' fallback.
- **The inbox handles `select` and `open` for the lists below it** with a
  `Host`: selecting a row shows that review's artifact in the pane.
  Every link that leaves a view (to a work item, a project, a linked
  entity) is an `OpenLink`, so a workspace opens a window and a page on
  its own goes there.
- **Links inline.** `tracks.artifact` lists its links in order, as tabs
  when there are several, and shows the selected one, the first by
  default. Which link is selected is view state. A link shows in one of
  three ways:
  - an entity of this deployment that the viewer can read is placed with
    `<EntityView entityId={link} />` inside its own `Loading` boundary. It
    renders with the default view of its type, so a Stacks document shows
    its body and its comment threads, drawn and written by Stacks. Tracks
    imports nothing from the app that owns it;
  - an entity that is missing, unreadable or on another deployment shows a
    card with the artifact's stored title, the cause, and an `OpenLink` to
    the entity's address;
  - a URL shows a card with the title and the URL, which opens in a new
    tab.
- **Review actions.** Request review offers a reviewer, the viewer by
  default; on an artifact in review it reads Change reviewer. Approve and
  Request changes run `DecideReview` on the open review with its
  `version` as `base_version`, and show only while a review is open. On
  `Conflict` the pane shows the review as it now is, with the decision
  someone else made.
- **A work item's Activity.** `tracks.work_item` is laid out as task
  trackers lay out an issue: a header with type badge, title and path;
  the description, child items and artifacts in the main column; status,
  type, custom fields and references in a side panel that stacks above the main
  column on a narrow frame; and below the main column, Activity.
  - Activity lists the item's threads oldest first, each comment with the
    author's avatar and name, how long ago, and the body rendered as
    Markdown; an edited comment says so. Replies sit indented under their
    thread, and each thread has a Reply control that opens a box under
    it.
  - A resolved thread collapses to one line naming who resolved it, and
    expands on click.
  - The comment box is fixed at the end of Activity, so a person reads
    the conversation and answers below it. It submits with a button or
    Cmd/Ctrl+Enter, and keeps its draft as view state in the browser
    (`keep: 'device'`, since every keystroke changes it) while the person
    is away.
  - A comment's own controls (edit and delete for its author, delete for
    an editor, resolve on a thread) sit in a menu on the comment.
  - References list in order, each as the entity's type and
    `display_name`, loaded together in one `useEntities` and opened with
    an `OpenLink`. One that is missing, unreadable or on another
    deployment shows its identifier and the cause. An editor adds a
    reference by picking an entity or pasting its identifier, and removes
    one from its menu.
  - Activity shows comments only. It does not interleave changes to the
    item's fields (Appendix L).
- **Comments** sit below the artifact's reviews: open threads in the
  order they were written, then resolved ones collapsed. A box at the
  end starts a thread; each thread has its own reply box. The viewer's
  own comments offer edit and delete; an editor sees delete on every
  comment. A comment has no view of its own.
- **A review has no view of its own.** It shows inside its artifact, and
  a link to a review opens its artifact.
- **Editing a work item.** Title, status and custom fields save as the
  control changes. The description is a draft (`useEditable`) saved with
  its base version; on `Conflict` the view keeps the unsaved text and
  shows the newer description beside it.
- **Types and statuses.** The project's Settings tab lists the built-in
  types, which it shows and does not edit, then the project's custom work
  item types and artifact types in sibling order, which it edits. It
  lists statuses the same way, in listing order. A type or a status has
  no web view of its own.
- **Status controls** offer the project's statuses in listing order. A
  board's settings choose its columns from the same list and order them.
- **A status a board leaves out is never hidden silently.**
  - Creating a status in Settings lists the project's boards, each with a
    control that adds the status as a column, at the end.
  - A board names, beside its columns, each status of the project it
    leaves out that has work items of the board's types, with the number
    of items and a control that adds the column.
  - Setting a work item, from its own view, to a status that none of the
    project's boards shows says so beside the status control.
- **Type badges** are drawn from the built-in types, read once, and the
  project's custom types, read once per project view: the type's icon and
  name, tinted with its `color`. In the inbox, which spans projects, a
  built-in type resolves without reading any project, and a custom type
  is read from the row's project. A status shows its name in a neutral
  badge.
  Everything else inside the frame uses the neutral and status tokens of
  `APP_STYLING.md`.

### H.3 Agent views and tools

| Agent view | Default for | Render | Tools |
| ---------- | ----------- | ------ | ----- |
| `tracks.home` | — | My projects and the projects shared with me, as places; the number of artifacts needing my review, with the inbox's address | `create_project(name, description?)` |
| `tracks.inbox` | — | Needs my review, Waiting on others and Recently decided, each row its artifact's place: artifact type, title, review status, work item, requester or decider, and when | — |
| `tracks.project` | `Project` | Description; work item types, built-in and custom, with slug, level and custom fields; artifact types with slug; statuses with slug; boards as places; the outline two levels deep, each item a place with its type and status; the pipeline as counts by review status | `update_project(…)`, `create_work_item(title, type, …)`, `create_board(name, …)`, `create_work_item_type(slug, name, level, …)`, `create_artifact_type(slug, name, …)`, `create_status(slug, name)` |
| `tracks.board` | `Board` | One heading per column with its cards as places; the statuses the board leaves out, with the number of work items in each | `update_board(…)`, the type's `delete` |
| `tracks.work_item` | `WorkItem` | Type, status, the path of its ancestors, description with its version, custom fields, child items and artifacts as places; references in order, each as a place, or one line with the reason when unreadable; open threads with their replies, oldest first, each thread a place; the number of resolved threads | `update_work_item(…)`, `create_work_item(title, type, …)` (a child), `attach_artifact(type, links, title?)`, `comment(body)`, `move(parent_id)`, the type's `delete` |
| `tracks.artifact` | `Artifact` | Type, title, review status; its reviews, newest first, each with reviewer, requester, decision and note; each link in order, a linked entity as a full placement, a URL as written; open threads with their replies, each thread a place; the number of resolved threads | `request_review(reviewer?)`, `decide_review(decision, note?)` while a review is open, `comment(body)`, `update_artifact(…)`, the type's `delete` |
| `tracks.type` | `WorkItemType`, `ArtifactType` | Slug, name, look, level, custom fields, whether built-in | `update_work_item_type(…)` or `update_artifact_type(…)`, `delete_type()` |
| `tracks.status` | `Status` | Slug, name, whether built-in | `update_status(…)`, `delete_status()` |
| `tracks.thread` | `Comment` | The thread and its replies, with authors and times | `reply(body)`, `update_comment(body?, resolved?)`, `delete` |

```python
async def artifact_tools(ctx, artifact):
    tools = [
        strategy_tool('RequestReview', name='request_review', bind=artifact.entity_id),
        strategy_tool('UpdateArtifact', name='update_artifact', bind=artifact.entity_id),
        strategy_tool('AddComment', name='comment', bind=artifact.entity_id),
        strategy_tool('DeleteEntity', name='delete', bind=artifact.entity_id),
    ]
    review = await open_review(ctx, artifact)  # its latest review, if open
    if review is not None:
        tools.append(strategy_tool('DecideReview', name='decide_review',
                                   bind=review.entity_id))
    return tools
```

- An agent runs a view tool through the generic `call(at, tool, params)`,
  naming the place's address in `at`; the server binds the tool's target
  to that place's entity, so `params` never carry it.
- Every tool is a strategy bound to an entity: an agent decides with the
  same strategies the web client runs. `decide_review` is bound to the
  artifact's open review, and is listed only while there is one: it runs
  `DecideAsReviewer` for the person the review asks and `DecideReview` for
  anyone else. `move` is `MoveWorkItem` on a work item and the kernel's
  `ReparentChild` on an artifact.
- A tool appears whether or not the caller may run it; the strategy's
  authorization is the answer, returned as a failed result.
- The artifact view places each linked entity of this deployment in
  full, in order (`ctx.place(link, full=True)`), so an agent reads what
  it is asked to decide on in the same `open`. A linked entity that is
  unreadable, on another deployment, or too large to place beside the
  others renders as one line with the reason, and the agent opens that
  link's address itself.
- The inbox and a board render every row; when a list passes its limit
  (`ctx.more`), the render says so and names the `find` that narrows it.
- An agent reads a project's types and statuses from the project's place
  before it creates or moves a work item, since `type` and `status` take
  slugs that resolve in that project. The place lists the built-in ones
  with the project's own.

## Appendix I — Invariants

- Only projects hold grants that people make. A work item, board, custom
  type, custom status or artifact has exactly the access of its project,
  plus its owner's. The built-in set holds one grant, `viewer` to `PUBLIC`,
  declared by the manifest.
- Every work item, board, custom type, custom status and artifact has
  exactly one project among its ancestors. Every artifact's parent is a
  work item.
- Tracks requires only kernel permissions.
- Every Tracks entity is created by a Tracks strategy, except the
  built-in set and the built-in types and statuses, which only `migrate`
  writes.
- A deployment has one built-in set, holding one entity for each built-in
  type and status. No strategy creates, changes, moves or deletes one.
- Two deployments on the same release of Tracks agree on every field of
  every built-in type and status.
- A slug never changes. A custom type is created only with a slug that no
  built-in type of its kind, and no other type of its kind in its
  project, has. A custom status is created only with a slug that no
  built-in status, and no other status in its project, has.
- A work item's or artifact's `type` is, when written, the slug of a
  built-in type or of a type in its project. It is unresolved only after
  a move, and only when its type is custom.
- A custom type that a work item or artifact in its project uses is not
  deleted, nor a custom status that a work item in its project has.
- A work item's `status` is, when written, the slug of a built-in status
  or of a status in its project. It is unresolved only after a move, and
  only when its status is custom.
- A review is created only by `RequestReview`, written only by
  `RequestReview` and `DecideReview`, and deleted only with its artifact.
- Every review has a reviewer, a requester and a request time.
- An artifact has at most one open review. Its `latest_review` is null or
  names a review inside it, and no review inside it that a request
  completed was requested later.
- A decision is written only by `DecideReview`, once, with who decided
  and when. A decided review never changes.
- A change request has a non-blank note.
- A decision applies only to an open review. Of two decisions on one
  review, exactly one applies.
- An artifact's review status is read from its latest review and stored
  nowhere.
- An artifact has at least one link. Each is an entity identifier or an
  `https` URL, and none is repeated. Changing an artifact's links changes
  no review.
- A description is never overwritten by a replacement made against an
  older version.
- No strategy reads an artifact's reviews to allow or refuse a change to
  anything else.
- A work item's `refs` hold only entity identifiers, none
  repeated.
- Tracks writes nothing on an entity an artifact links to or a work item
  refers to, and reads one only to default a title or to show it.
- A thread's parent is a work item or an artifact; a reply's parent is
  a thread. Every comment has one subject, and moves and is deleted only
  with it.
- A comment's body is non-blank and changed only by its author.
  `resolved` is set on every thread and on no reply.
- Comments are written only by `AddComment` and `EditComment`, and
  no other strategy reads or writes them.
- No Tracks entity holds per-principal interface state.

## Appendix J — Worked examples

**Tracking work (R1, R2, R4).** Andrew runs `CreateProject` with
`name: "Tracks"`. The project is top-level and Andrew's. It holds no types of
its own and offers the eight built-in ones.
Andrew creates the epic "Review inbox" in the project, the feature "Inbox
view" inside the epic, and the story "Needs my review list" inside the
feature. `CreateBoard` with `name: "Delivery"` and
`types: ["story", "task", "bug"]` makes a board whose Not started column
shows the story and not the epic. Andrew drags the card to Started; the view
runs `UpdateWorkItem` with `status: "started"`, and a second board
with every type shows the same card in the same column.

**A shared project (R10).** Andrew runs `CreateGrant` on the project with
Carl as `editor`. Carl sees it under Shared with me, creates a bug inside
the feature, and reads every artifact in the project. Dana, a `viewer`,
opens the board and the pipeline; Dana's `UpdateWorkItem` is refused and the
view shows the failed result.

**A custom type (R3).** An agent working for Carl opens the project and
calls `create_work_item_type` with `slug: "spike"`, `name: "Spike"`,
`level: 3` and `custom_fields: [{"name": "timebox", "label": "Timebox"}]`.
It then calls `create_work_item` at the feature with `type: "spike"` and
`fields: {"timebox": "2 days"}`. The spike shows on the Delivery board
once Carl adds `spike` to its `types`, and on the board with every type at
once. A later `DeleteType` on `spike` is refused with `Conflict`: one work
item uses it.

**A custom status (R4).** Carl runs `CreateStatus` on the project with
`slug: "in_qa"` and `name: "In QA"`. Status controls list it after the
four built-in statuses. The Delivery board does not change until Carl
runs `UpdateBoard` with
`statuses: ["not_started", "started", "in_qa", "blocked", "completed"]`;
it then shows an In QA column, and Andrew drags the story into it. A
`CreateStatus` with `slug: "blocked"` is refused with `Conflict`: a
built-in status has it. A later `DeleteStatus` on `in_qa` is refused with
`Conflict`: one work item has it.

**Attach and review (R5, R6, R7).** Carl's agent writes a technical design
in Stacks, opens the story, and calls `attach_artifact` with
`type: "tdd"` and `links` holding the document's identifier; the title
defaults to the document's. It calls `request_review` with Andrew as `reviewer`,
which creates the artifact's first review. The review appears under Needs
my review in Andrew's inbox, with the artifact, the story, its top item
"Review inbox", Carl as requester and the time waiting. Andrew selects
it; the pane places the Stacks document with its comment threads. Andrew
comments in Stacks, then clicks Request changes with the note "Cover the
conflict case". The review holds Andrew's decision, so the artifact is
`draft`. The review leaves Needs my review, and shows under Waiting on
others for Andrew and under Recently decided for everyone else on the project.
The agent revises the document and calls `request_review` again. A
second review opens, the first leaves Andrew's Waiting on others, and
Andrew approves the second. The artifact is `approved` and lists both
reviews: changes requested with the note, then approved.

**Discussing an artifact (R12).** Dana, a viewer, opens the TDD artifact
and starts a thread: "Does this cover the inbox on mobile?". Carl's agent
opens the artifact, sees the open thread, and calls `reply` on its place
with "Not in v0; listed under Open items." Carl resolves the thread. A
week later Carl adds the diagrams document to the artifact's `links`;
the thread stays where it was, resolved. Dana deletes a comment with a
typo that Dana wrote; Dana's attempt to edit Carl's reply is refused with
`InvalidRequest`.

**Talking on a work item (R12).** Andrew opens the story "Needs my
review list" and writes in its Activity "Should the list group by
project?". Carl's agent opens the story's place, sees the open thread,
and calls `reply` on the thread's place with "Not in v0; sorted by
waiting time." Andrew resolves the thread; it collapses to "Resolved by
Andrew". Carl later moves the story under another feature; its thread
moves with it, and Activity is unchanged.

**References on a work item (R2).** Carl opens the bug "Inbox shows
decided reviews", and from its side panel adds the Stacks document that
reports it and the story it breaks. The view runs `UpdateWorkItem` with
`refs` holding both identifiers. The story's own view is
unchanged, and "Work items that refer to a thing" on the document finds
the bug. When the document is deleted, the bug shows that reference as
unavailable.

**A composite artifact (R5).** The design gains a document of sequence
diagrams. Carl's agent calls `update_artifact` on the TDD artifact with
`links` holding the design and then the diagrams. The artifact view
shows two tabs, the design first. The artifact is still `approved`, with
both reviews: its links are its own to change.

**An agent decides (R6, R7).** A pull request artifact
(`type: "pr"`, `links: ["https://…/pull/42"]`) is in review with Carl as
reviewer. An agent working for Carl opens it and calls `decide_review`
with `decision: "approved"`. The review is decided, `decided_by` Carl,
and the artifact is `approved`: the agent acts as Carl, and nothing on
the review tells its decision from Carl's. Andrew sees it under Recently
decided, although the request never reached Andrew's own list.

**Two decisions (R11).** Andrew and Carl both have the artifact open,
its review at version 1. Carl approves. Andrew clicks Request changes;
`DecideReview` with `base_version: 1` raises `Conflict`, and Andrew's pane
shows the review approved by Carl, with the note still in the box.

**A stale description (R11).** Andrew and the agent both read the story
at version 4. The agent saves a new description; the story is version 5.
Andrew saves a version with `base_version: 4` and is refused with the current
version. Andrew's view keeps the unsaved text, shows the agent's beside it, and
Andrew saves the merged text against version 5.

**Moving to another project (R9).** Carl moves the spike to the project
"Research" with `MoveWorkItem`, naming an epic there as the parent. Carl
holds `Write` in Tracks and `Create` in Research. The spike, its children
and its artifacts are now readable by Research's people and no longer by
Tracks'. Research has no `spike` type, so the item shows a neutral badge
reading `spike` until someone runs `CreateWorkItemType` there with that
slug. Its artifacts keep their reviews. A child of the spike with
the status `in_qa` shows that slug in Research's outline and is on no
board there, until someone sets a status Research has or adds `in_qa` to
Research.

**A release changes the built-in types (R3).** A release of Tracks gives
`bug` a new icon and declares a sixth work item type, `spike`, at level 3.
`migrate` on that deploy saves the `bug` type once and creates
`tracks.work_item_type.spike` in the built-in set; it touches no project.
Every project shows the new icon. Research now resolves the moved item to
the built-in `spike`, and its neutral badge is gone. The Tracks project
keeps its own `spike`, with its timebox field, and does not list the
built-in one. An administrator who runs `UpdateWorkItemType` on the
built-in `epic` is refused with `InvalidRequest`.

**The pipeline (R8).** An agent opens the project's place. The story
shows its scope document approved, its design document in review, and two
PRs in draft.

**CLI.**

```bash
graphcore api execute-strategy --await-response \
  --strategy-name CreateProject --param-json '{"name":"Tracks"}'
graphcore api execute-strategy --await-response \
  --strategy-name RequestReview --target-entity-id <artifact id> \
  --param-json '{"reviewer":"<andrew's id>"}'
graphcore api execute-strategy --await-response \
  --strategy-name DecideReview --target-entity-id <review id> \
  --param-json '{"decision":"changes_requested","note":"Cover the conflict case"}'
graphcore api list-entities --type-ids tracks.Review \
  --where-json '{"all_of":[{"equal":{"field":"reviewer","value":"<my id>"}},{"equal":{"field":"decision","value":null}}]}'
```

## Appendix K — Trade-offs

- **Deleting a work item deletes what is under it.** The hierarchy is
  containment, so an epic's features, stories and artifacts go with it. In
  exchange the kernel provides nesting, order, moves, and "everything
  under this item" as one indexed query, and Tracks keeps no parent field
  to hold consistent. A person who wants to keep the children moves them
  first.
- **Anyone who can edit can approve.** Deciding requires `Write`, so a
  requester can approve their own request and an agent acting as an editor
  can approve anything in the project. In exchange every container's
  ordinary roles reach into its projects, and the scope's rule holds: no
  restriction on who approves. The inbox's Recently decided list is the
  check on it.
- **A decision does not say whether an agent made it.** An agent in a
  conversation acts as a person, and its decision is recorded as that
  person's. Only an agent that signs in as a service account shows as
  itself, in `decided_by`. In exchange the record holds nothing a caller
  reports about itself.
- **Review status is read, not stored.** An artifact's status comes from
  its latest review, so every view that shows a status loads the latest
  reviews beside the artifacts, and no query filters artifacts by status.
  In exchange a decision is one save of one review, and a status never
  disagrees with the review it comes from.
- **One reviewer at a time.** An artifact has one open review with one
  reviewer. Asking a second person is changing the reviewer, or waiting
  for the decision and requesting again.
- **Reviews are never deleted on their own.** An artifact reviewed many
  times carries every review for as long as it exists.
- **An approval does not pin what was approved.** A linked document can
  change after it is approved, and so can the links themselves, and the
  artifact stays `approved`. A review records who decided about the
  artifact, not which content or which links they saw.
- **Comments are not anchored.** A Tracks comment is about its work item
  or artifact, never a field or a passage of what an artifact links to;
  a remark on a passage is made in the app that owns the document. A
  PR's discussion stays on the code host. In exchange a comment survives
  any change to the links or the item, and an artifact made of URLs
  still has a place to discuss it.
- **Any reader comments.** As in Stacks, a viewer who cannot edit can
  still discuss.
- **References are untyped.** A work item's references say nothing about
  why they are there: blocks, duplicates, relates to. In exchange any app
  can be referred to without Tracks knowing it, and a typed relationship
  can be added as a field beside it when something needs one.
- **References are entity identifiers only.** A URL that needs to sit on
  a work item is an artifact.
- **A composite is reviewed as one.** An artifact with several links has
  one review status. Links that need separate decisions are separate
  artifacts.
- **A reviewer who cannot read the project never sees the request.**
  `RequestReview` checks that the reviewer is a principal, not that they
  can read the artifact. The request shows under the requester's Waiting
  on others either way.
- **A viewer asked to review decides that review, and nothing else.**
  `DecideAsReviewer` needs only `Read` and runs only for the review's
  reviewer, so naming someone reviewer is how an editor lets a viewer
  decide. There is no separate reviewing role to grant or manage.
- **Reading an artifact is not reading its links.** A person on the
  project sees that a design exists and whether it is approved without
  being able to open it, when the document is not shared with them.
- **Types are named by slug, not by reference.** A custom type's items
  are unresolved after a move to a project without it, and two projects'
  `spike` types are unrelated. In exchange built-in types mean the same in
  every project, and a move rewrites nothing.
- **Built-in types and statuses are declared once for the deployment.**
  A project cannot change, hide or reorder one, and a release that
  changes one changes it for every project at once. In exchange no
  project holds a copy for a release to find and rewrite, changing one is
  a deploy with no data migration, and an item of a built-in type or
  status means the same after a move.
- **A project's types and statuses are two reads.** The built-in ones
  come from the built-in set and the custom ones from the project. The
  first read is the same for every project and is made once.
- **Everyone can read the built-in types and statuses.** The built-in
  set's grant is to `PUBLIC`, so the names, icons and levels
  Tracks ships are readable without signing in. They hold nothing a
  project wrote.
- **A project's own type or status hides a built-in one added later with
  its slug.** That project keeps its own definition until it deletes it,
  which it can do only when no item uses it.
- **A status is checked on write, not by the schema.** No strategy's
  request schema lists the valid statuses, so a client or an agent reads
  them from the project before it sets one. In exchange a project names
  its own workflow.
- **A new status is on no board until a board adds it.** A board's
  columns are a stored, ordered list. An item set to a status that no
  board lists shows in the outline only. In exchange a board's column
  order is a person's choice and never shifts when a project adds a
  status; the web views say which statuses a board leaves out and offer
  to add them (H.2).
- **An item with an unresolved status is on no board.** After a move it
  shows in the new project's outline with its slug until someone sets a
  status that project has.
- **No status means "finished".** A status is a name, so nothing in
  Tracks tells completed work from open work across projects with
  different statuses: no progress counts and no hiding of finished work.
  A meaning per status is added when something needs it.
- **Custom fields are unchecked and unfilterable.** They are one JSON
  object: no query filters on a custom field, and nothing enforces a
  type's definitions.
- **No rank across parents.** Cards order within a column by sibling
  position, which is a person's chosen order only among items under one
  parent.
- **Boards and the inbox read whole lists and sort in the client.**
  Queries return in identifier order, so a board reads all its cards and
  the inbox all of each section. Completed items stay on a board until its
  `statuses` leave `completed` out.
- **Closed allowlists.** Another app's strategies do not run on Tracks
  entities, and nothing but work items and artifacts sits under a work
  item. Another app relates its own entities to a work item by reference.
- **A link on another deployment is not shown inline.** It opens in a
  window of its own.

## Appendix L — Open items

- **Explicit board membership.** A board is a filter by type and status.
  Whether a person also places single items on a board by hand, and
  scopes a board to one epic, is undecided.
- **Reviewers outside the project.** Asking someone to decide on one
  artifact without sharing the project needs artifacts, or work items, to
  be shareable. Deciding without `Write` exists (`DecideAsReviewer`);
  reading without the project does not. This is the collaborator and
  client case.
- **Which version was approved.** Recording the linked entity's version
  with a decision, and showing "changed since approval", needs the
  version of a linked entity on any deployment.
- **Inline links on another deployment.** Placing a remote entity inline
  needs the kernel's remote gateway to read entities, which it does not.
- **Moving an item under its own descendant.** `MoveWorkItem` refuses it.
  The kernel's own `ReparentChild` does not, and an editor can call it
  directly; whether it should refuse is the kernel's rule to state.
- **Telling a reviewer.** A request appears in the inbox and nowhere
  else. Whether a reviewer is notified, and how an agent named reviewer
  is woken, is undecided.
- **Field history in Activity.** Task trackers interleave "Carl moved
  this to Started" with comments. Showing that needs a record of a
  work item's changes, by whom and when, which Tracks does not keep; the
  kernel's strategy requests hold it but are not read for this.
- **Mentions and notifications.** Whether a comment can mention a person,
  and whether a comment on an item tells anyone, belongs with Telling a
  reviewer.
- **Archiving.** Whether completed work items leave boards and the outline
  after a time, and where they go.
- **A pull request's own state.** A PR artifact is a URL. Whether Tracks
  reads the code host for merged or closed, and through which connection,
  is undecided.
