# Stacks — Technical Design

> gc-product's copy, the one Stacks is built from. Taken from the graphcore framework's worked example (`graphcore docs distro/app-design/example`, graphcore `a2ff9015`), which stays in graphcore unchanged. Changes to Stacks' design go here.

## Introduction

Stacks is a document app. A stack is a collection of Markdown documents,
organized in folders, that a person keeps for themselves or shares with a
team. Readers discuss documents in comment threads anchored to passages of
the text. A stack works as a wiki.

Stacks is code: entity types, strategies, a policy, routes, web views and
agent views, installed under the app id `stacks`. It has no entity of its
own. Every stack, folder, document and comment is an ordinary entity, found
by containment or by query, and every client (web, agent, CLI) reaches it
through the same strategies and the same queries.

Stacks does not provide real-time co-editing, document version history,
rich-text blocks, or publishing outside the deployment.

## Definitions

| Term | Meaning |
| --- | --- |
| Stack | A `stacks.Stack`: a named collection of folders and documents. A grant on a stack reaches everything inside it. |
| Shared stack | A stack created inside another entity (a team workspace, a project). It has that container's access in addition to its own grants. |
| Personal stack | A stack with no parent, owned by its creator, visible to others only through grants on it. |
| Folder | A `stacks.Folder`: a named grouping inside a stack or another folder. Confers no access of its own. |
| Document | A `stacks.Document`: a title and a Markdown body. |
| Directly shared document | A document with grants of its own, readable by its grantees whether or not they can read its stack. |
| Base version | The document `version` a client's edit was made against. |
| Stale edit | An edit whose base version is not the document's current version. |
| Edit | One exact-text replacement in a body: `old` text that occurs exactly once (or every occurrence, with `replace_all`) and the `new` text that replaces it. |
| Comment | A `stacks.Comment`: a Markdown remark by one author. |
| Thread | A comment whose parent is a document. It carries the anchor and the resolved flag. |
| Reply | A comment whose parent is a thread. |
| Anchor | The passage of the body a thread refers to, stored as a text-quote selector: the quoted text, up to 32 characters before and after it, and the quote's offset in the body when the thread was created. |
| Detached thread | A thread whose anchor cannot be found in the current body. It is shown with its stored quote. |
| `contained_by` | A type's policy argument naming the types its parent may have; a type that declares it is never top-level. The child-side counterpart of `can_contain`. |
| `granted_to_me` | A query flag restricting results to entities the viewer holds a grant on, directly or through a group, excluding grants to `PUBLIC`. |

## Requirements

**R1 — Stacks.** A person creates a stack for themselves, or inside a
container they may create in. They rename it, describe it, and delete it
with everything in it.

**R2 — Organization.** Within a stack, an editor creates folders to any
depth, and creates, edits, moves and deletes documents and folders.

**R3 — Sharing.** An administrator of a stack or of a document grants a
person or group `viewer`, `editor` or `admin` on it. A document's access is
its stack's plus its own grants; folders and comments are not shared
individually. A grant on a container that holds a stack reaches the stack
in the same terms. Sharing only adds access: no grant makes a document
less visible than its stack.

**R4 — Comments.** Anyone who can read a document comments on a passage of
it, replies to any comment, and resolves or reopens its threads. Comments
stay attached to their passage while the text around it is edited. Authors
edit and delete their own comments; editors delete any comment; nobody
edits another person's comment.

**R5 — Edits are never lost silently.** An edit made against an outdated
body is refused, and the client shows the newer body so the editor can
merge their change into it.

**R6 — Targeted edits.** A client changes part of a body by sending only
the passages it replaces. This is how agents edit: the cost of a change is
proportional to the change, not to the document.

**R7 — Finding.** A person sees their stacks and what has been shared with
them without knowing where any of it is contained.

**R8 — Clients.** Every requirement above is available to the web client
and to an agent connected over MCP, through the same strategies, with
identical authorization.

**R9 — Listening.** Anyone reading a document has it read aloud, the
whole of it, a selected passage, or from a selected passage to the end,
with the sentence being read highlighted in the text.

## Architecture

### Entity model

| Type id | Access | Parent | `can_contain` | Typed fields |
| --- | --- | --- | --- | --- |
| `stacks.Stack` | Shared or personal; shareable | Any container, or none | Folder, Document | `name`, `description` |
| `stacks.Folder` | Its stack's | Stack or Folder | Folder, Document | `name` |
| `stacks.Document` | Its stack's plus its own; shareable | Stack or Folder | Comment | `title`, `body` |
| `stacks.Comment` | Its document's | Document (thread) or Comment (reply) | Comment | `body`, `anchor`, `resolved` |

Every field a query filters on, and every field a strategy enforces a rule
on, is a typed field bound to a column of the app's model. Generic kernel
strategies write only the attribute bag, so typed fields change only
through Stacks' strategies. Stacks relies on nothing in the bag.

```python
class DocumentModel(EntityModel):
    title = models.CharField(max_length=255, db_index=True)
    body = models.TextField(default='', blank=True)

class CommentModel(EntityModel):
    body = models.TextField()
    anchor = models.JSONField(null=True)
    resolved = models.BooleanField(null=True, db_index=True)

def configure(entities):
    entities.bind_storage(Document, DocumentModel)
    entities.bind_storage(Comment, CommentModel)
    ...  # one bind_storage per type
```

### Containment and placement

```
<any container> or none
└── Stack
    ├── Folder
    │   ├── Folder …
    │   └── Document
    └── Document
        └── Comment (thread)
            └── Comment (reply)
```

- `CreateStack` with a target creates the stack inside it (a shared
  stack); without one, it creates a top-level stack owned by the caller (a
  personal stack).
- Folders, documents and comments are always created with a target, and
  the target is the parent.
- Whether a comment is a thread or a reply follows from its parent.
  Deleting a thread deletes its replies.
- Every type but the stack declares `contained_by`, so the kernel refuses
  to place one at the top level or under any other parent, whether by
  create or by move.
- A document's grants are contained in the document, so they move with
  it: its direct grantees keep their access in its new stack.
- Per-principal interface state (expanded folders, the open document, the
  selected tab) is view state held in `View`s, never on Stacks entities.

### Policy

Stacks uses the kernel's default roles and requires only kernel
permissions, so containment works across apps: any container whose roles
carry `Read` and `Write` gives its grantees the same reach into the stacks
it holds. A container whose roles carry only its own permissions (a
`WorkspaceRead` instead of `Read`) confers nothing inside a stack, except
through `ManageAccess`, which satisfies every `admin_implied` permission.

```python
def configure(policy):
    policy.define(Stack, shareable=True,
                  can_contain=[Folder, Document])
    policy.define(Folder,
                  contained_by=[Stack, Folder],
                  can_contain=[Folder, Document])
    policy.define(Document, shareable=True,
                  contained_by=[Stack, Folder],
                  can_contain=[Comment],
                  strategies={CreateComment: Read()})
    policy.define(Comment, create=Read(),
                  contained_by=[Document, Comment],
                  can_contain=[Comment],
                  other_strategies=False,
                  strategies={CreateComment: Read(),
                              UpdateComment: Read(),
                              DeleteEntity: Delete()})
    policy.extend(Deployment, strategies={CreateStack: Create()})
```

| Role | Holds | Can, in Stacks |
| --- | --- | --- |
| `viewer` | `Read` | Read; comment, reply, and resolve threads |
| `editor` | `Read`, `Write`, `Delete`, `Create` | Also create, edit, move and delete folders and documents; delete any comment |
| `admin` | `Read`, `Write`, `Delete`, `ManageAccess` | Also manage access to the stack or document |

- A grant on a stack reaches every folder, document and comment in it,
  including those created after the grant. A grant on a document reaches
  its comments and nothing above it.
- A stack's owner, a document's owner and a comment's author hold implicit
  `Admin` on what they own. That is how an author who is only a `viewer`
  deletes their own comment.
- Strategies not listed for a type require `Write` on it, the kernel
  default. `CreateComment` is listed because it requires only `Read`.
- `Comment` closes its allowlist, so comments are created only by
  `CreateComment`, which sets the anchor; the generic `CreateEntity` cannot
  create one.
- Stacks and documents keep open allowlists. Their typed fields cannot be
  written by generic strategies, so the kernel's `ReparentChild`,
  `DeleteEntity`, `CreateGrant` and `SetAttributes` apply at their default
  permissions, and other apps' strategies may act on them.
- `Folder` closes its allowlist (creates, `RenameFolder`, `MoveFolder`,
  `DeleteEntity`). A folder moves only with `MoveFolder`: the kernel's
  `ReparentChild` would let it move into its own descendant.
- `CreateStack` is on the deployment's allowlist because it runs without a
  target. Every member holds `Create` on the deployment.

### Strategies

| Strategy | Target | Params | Requires | Effect | Returns |
| --- | --- | --- | --- | --- | --- |
| `CreateStack` | Container, or none | `name`, `description?` | `Create` on target, or on deployment | New stack inside the target, or top-level | `stack_id` |
| `UpdateStack` | Stack | `name?`, `description?` | `Write` | Sets the given fields | — |
| `CreateFolder` | Stack or Folder | `name` | `Create` | New folder inside the target | `folder_id` |
| `RenameFolder` | Folder | `name` | `Write` | Sets `name` | — |
| `CreateDocument` | Stack or Folder | `title`, `body?` | `Create` | New document inside the target | `document_id` |
| `UploadDocument` | Stack or Folder | `filename`, `body`, `title?` | `Create` | New document from a Markdown file; title from its first `# Heading`, else its name (see Uploading a file) | `document_id`, `title` |
| `UpdateDocument` | Document | `title?`, `body?` or `edits?`, `base_version?` | `Write` | Sets the title; replaces or patches the body (see Editing a body) | `version` |
| `CreateComment` | Document or Comment | `body`, `quote` (on a document), `start?`, `base_version?` | `Read` | On a document: a thread anchored to `quote`. On a comment: a reply in that comment's thread | `comment_id` |
| `UpdateComment` | Comment | `body?`, `resolved?` | `Read`; `body` only by the author; `resolved` only on a thread | Sets the given fields | — |
| `MoveDocument` | Document | `parent_id` | `Write` on target, `Create` on new parent | Moves it, with its comments, into a stack or folder, in this stack or another. Whoever reached it only through the old stack no longer does; direct grants stay | `parent_id` |
| `MoveFolder` | Folder | `parent_id` | `Write` on target, `Create` on new parent | As `MoveDocument`, with everything in it; refused into itself or a folder inside it | `parent_id` |
| `CreateGrant` (kernel) | Stack or Document | `subject_id`, `role_name` | `ManageAccess` | Grants the role to a person or group | `grant_entity_id` |
| `DeleteEntity` (kernel) | Stack, Folder, Document or Comment | — | `Delete` | Deletes it and everything it contains (agents: `delete_document`, `delete_folder`; the web asks first) | — |

### Editing a body

`UpdateDocument` changes a body in one of two ways, never both in one call:

- **`body`: replace.** The client sends the whole new body with
  `base_version`, which is required. The strategy fails with the current
  version when `base_version` is not the document's `version`. The web
  editor saves this way.
- **`edits`: patch.** The client sends an ordered list of edits, each
  `{"old": …, "new": …, "replace_all": false}`. Agents edit this way.

```json
{
  "edits": [
    {"old": "reimbursed within 30 days", "new": "reimbursed within 30 calendar days"},
    {"old": "## Travel\n", "new": "## Travel\n\nBook through the portal.\n"}
  ]
}
```

- Edits apply in order, each to the result of the one before.
- `old` is non-empty and must occur exactly once in the body, or at least
  once with `replace_all`. Inserting is replacing a passage with itself
  plus the new text; deleting is replacing it with `""`.
- A call applies all its edits or none. A failure names the first edit
  that failed and how many times its `old` occurred, so the caller can
  widen the passage and retry.
- An edit carries its own precondition: the text it replaces must still be
  there. `base_version` is therefore optional with `edits`; when given, it
  is enforced as for `body`. Edits to different passages both succeed;
  edits to the same passage conflict, and the second fails.
- The whole call is one save: one version, one broadcast.
- A stale replacement and a failed edit raise `Conflict`, never
  `ConcurrentModificationError`, which the executor retries. When the
  executor does retry, it reruns the strategy against the reloaded
  document: a `body` replacement then fails its version check, and `edits`
  are reapplied to the newer body.

### Uploading a file

An agent with an existing Markdown file uploads it with `upload_document`, on
a stack's or folder's place. It is the recommended way for an agent to add
any file it has on disk; `create_document` is for text the agent writes in
the conversation.

- `upload_document` runs nothing. It returns a strategy token for
  `UploadDocument` on that stack or folder, the request to send, and the URL.
  The agent's shell reads the file into the request and POSTs it with the
  token, so the file's text never passes through the conversation: the agent
  neither reads it into context nor writes it back out as tool arguments.
- The token runs only `UploadDocument`, only on that stack or folder, as the
  user, for 15 minutes. Authorization is the same as any create there.
- The title is the file's first level-one heading outside a code block, else
  the file name without folders or extension, `-` and `_` read as spaces.
  `title` overrides both. The body is stored exactly as sent.

```bash
jq -n --arg filename expenses.md --rawfile body expenses.md \
  '{await_response: true, strategy: {strategy_name: "UploadDocument",
    target_entity_id: "<target>", param_config: {filename: $filename, body: $body}}}' \
| curl -sS -H 'Authorization: Bearer <token>' -H 'Content-Type: application/json' \
    --data-binary @- '<url>'
```

An MCP client without a shell cannot use the token; it falls back to
`create_document` with the text in the call.

### Comments and anchors

`CreateComment` infers what it creates from its target:

- **A document:** a thread. `quote` is required: the strategy finds it in
  the current body and fails with `Conflict` when it does not occur there.
  When it occurs more than once, `start` picks the nearest occurrence;
  without `start`, an ambiguous quote fails with `Conflict` naming the
  count, as an ambiguous edit does. Documents keep no version history, so a
  `base_version` other than the current version fails with `Conflict`
  rather than being looked up.
- Offsets (`start` here and in anchors) count code points, not bytes or
  UTF-16 units, so the server and the web client agree on text with emoji.
- **A thread:** a reply inside it.
- **A reply:** a reply inside the reply's thread. Threads are one level
  deep.

A thread's `anchor`:

```json
{
  "quote": "reimbursed within 30 days",
  "prefix": "Travel expenses are ",
  "suffix": " of submission.",
  "start": 1184,
  "version": 12
}
```

- An anchor is written once, when the thread is created. Editing the body
  never writes comments.
- A client places an anchor in the current body by resolution, in order:
  1. `prefix + quote + suffix` occurs exactly: that occurrence.
  2. `prefix` and `suffix` still occur with text between them within the
     bound of `quote`: that text, the whole edited passage. This comes
     before step 3 so an edit inside the passage does not move the thread to
     the same words elsewhere in the document.
  3. `quote` occurs: the occurrence nearest `start`.
  4. A fuzzy match of `quote` near `start`, widened to whole words.
  5. Otherwise the thread is detached.
- The edit-distance bound is two fifths of the quote's length, at least 1:
  "30 days" becoming "30 calendar days" stays attached.
- Resolution is a pure function of the anchor and the body. Stacks ships it
  for the web client and for agent views, both tested against the same
  fixtures.
- `quote` is always text of the Markdown source, matched exactly: no
  whitespace or formatting normalisation. A quote longer than 2,000 code
  points (the limit before quotes could span blocks; the limit is now 10,000)
  that is not found in its context resolves by its ends instead of steps 2
  and 4: the quote nearest `start`, else its first and last 200 code points,
  each resolved as an anchor of its own, kept when the passage between them
  is within the bound of the quote's length. Every anchor stored before then
  is at most 2,000 code points long, so it resolves exactly as it always has.

#### Comments on any selection

The reading view renders Markdown, so a selection is rendered text, not the
body. Each run of rendered text records the span of the body it came from
(`data-src="start:end"`, from the parsed tree's positions; `marks.ts`), and
`source.ts` maps a selection's first and last non-blank characters back into
it, skipping only what Markdown drops on the way to the screen (emphasis
delimiters, escapes, indents and `> ` on continuation lines, a fence's first
line) and taking an entity as the one character it shows. The quote is the
body between those offsets, Markdown included (`whole loop**, from`, or
`pace.\n\n## Section 1\n\n- Water`), and `start` is the selection's own
offset. So a selection across formatting, paragraphs, list items and
headings is a quote `CreateComment` finds exactly, by the same rules an
agent's quote meets. The highlight marks the whole range: marks continue
across elements, never wrap the new lines between blocks, and sit inside
emphasis delimiters so the emphasis still parses.
- Replies have no anchor and no `resolved` of their own.

### Queries

Every list a client shows is a typed, access-scoped query. The kernel adds
the viewer's read predicate; a query never needs its own access clause.

| Surface | `type_ids` | `parent_id` | `granted_to_me` | `where` |
| --- | --- | --- | --- | --- |
| My stacks | `Stack` | — | — | `AllOf(Equal('parent_id', None), Equal('owner', me))` |
| Shared with me | `Stack`, `Document` | — | `true` | — |
| Stacks in a container | `Stack` | container | — | — |
| A folder's or stack's contents | `Folder`, `Document` | folder or stack | — | — |
| Every document in a stack | `Document` | — | — | `ContainsValue('ancestor_ids', stack)` |
| A document's open threads | `Comment` | document | — | `Equal('resolved', False)` |
| A thread's replies | `Comment` | thread | — | — |

Grants to `PUBLIC` do not count toward `granted_to_me`: something shared
with the whole deployment is readable by the viewer but not shared with
them. A stack the viewer reaches only through its container appears under
that container, not in "Shared with me".

Query cost grows with the number of grants the viewer holds, not with what
they can reach: one grant on a stack covers every document in it through
`ancestor_ids`. Sharing at the stack keeps that number small.

### Routes

```python
def configure(routes):
    routes.add('/stacks', 'stacks.home')
```

Stacks, folders and documents have no app-specific address. A link to one
is its entity address (`/e/<backend>/<local>`), the same for every client,
and opens the view that is the default for its type.

### Web views

| View | Default for | Renders | View state |
| --- | --- | --- | --- |
| `stacks.home` | — | My stacks and Shared with me | selected section |
| `stacks.stack` | `Stack` | Folder tree and documents; create, move, share | expanded folders, selected document |
| `stacks.folder` | `Folder` | Its contents, as a stack does | expanded folders |
| `stacks.document` | `Document` | Title, body editor, threads in the margin beside their anchors, detached threads below | editor mode (edit / preview), show resolved |

Each view is a `defineView` export from the app's `react_frontend` module,
lists through `useEntityQuery` with the predicates above, and writes only
through the generated strategy builders. The kernel is the only judge of
permission: a view offers each action and shows a refused strategy's
failed result.

Views follow `docs/APP_STYLING.md`. Stacks' hue is Ember, which gc shows
on its dock icon and window title stripe; inside its frame, Stacks uses only
the shared neutrals and status colors.

**Reading layout.** A stack's contents (left) and a document's comments
(right) are panels the reader drags wider or narrower (contents 200–560px,
comments 240–560px; the document keeps at least 400px), hides, and brings
back: the contents from a rail on the left edge, the comments from the
toolbar's Comments button, which counts the open threads while the column is
hidden, or by clicking a highlighted passage. ⌘⌥[ and ⌘⌥] (Ctrl+Alt
elsewhere) toggle them. Widths and open state are the person's own, in this
browser's `localStorage` under `gc.stacks.layout.<principal id>`, and apply
to every stack and document; `useViewState` is per placement and would write
to the server on every drag. Layout follows the view's own width, so a small
workspace window counts: under 768px the contents are a drawer, with less
than 520px left for the document they hide on their own (the rail brings
them back for the visit), and in a pane under 640px the comments are a sheet.

The document editor sends `base_version` with every save. On a stale-edit
failure it keeps the unsaved text, loads the current body, and shows the
two side by side for the editor to merge and save against the new version.

**Reading aloud (R9)** uses the built-in audio app; Stacks adds no
entities or strategies for it. In Read mode, the document's Read aloud
button and the Read / From here buttons beside a selection's Comment button
take the rendered text (headings and paragraphs; code blocks and embedded
entities are skipped), run the audio app's `OpenSpeech` with it, and place
the returned speech with `EntityView` in a bar under the reading column,
sticky at the bottom of the screen (above the safe-area inset) while the
document scrolls; at the document's end it rests below the last line, and
the pane keeps room under the text while a reading is open. The bar's `gc-read-aloud` events give the sentence's offsets in that
text, which Stacks maps back to the DOM and highlights with the CSS Custom
Highlight API. Switching to Edit stops the reading. R9 is a web-client
requirement: an agent reads the text itself.

### Agent views and tools

| Agent view | Default for | Render | Tools |
| --- | --- | --- | --- |
| `stacks.home` | — | My stacks, and the stacks and documents shared with me, as places | `create_stack(name, description?)` |
| `stacks.stack` | `Stack` | Description, folder outline, documents as places | `upload_document()` (a token for the shell; see Uploading a file), `create_document(title, body?, folder?)`, `create_folder(name, parent?)`, `update_stack(name?, description?)` |
| `stacks.folder` | `Folder` | Where it is, its outline | `upload_document()`, `create_document(title, body?, folder?)`, `create_folder(name, parent?)`, `rename_folder(name)` |
| `stacks.document` | `Document` | Title, version, body, open threads with their quotes | `update_document(edits? or body?, base_version?, title?)`, `comment(body, quote)` |
| `stacks.thread` | `Comment` | The quote, the thread and its replies | `reply(body)`, `update_comment(body?, resolved?)` |

```python
async def document_tools(ctx, doc):
    return [
        strategy_tool('UpdateDocument', name='update_document', bind=doc.entity_id),
        strategy_tool('CreateComment', name='comment', bind=doc.entity_id),
    ]

@agent_view('stacks.document', default_for=['stacks.Document'], tools=document_tools)
async def document(ctx, doc):
    threads = [t for t in await ctx.children(doc, 'stacks.Comment') if not t.resolved]
    return [
        f"Version {doc.version}",
        doc.body or '_Empty._',
        f"## Open threads ({len(threads)})",
        *[ctx.place(t.entity_id) for t in threads],
    ]
```

- An agent runs a view tool through the generic `call(at, tool, params)`,
  naming the place's address in `at`; the server binds the tool's target
  to that place's entity, so `params` never carry it. The same tool name at
  two documents' addresses edits two different documents.
- A tool appears whether or not the caller may run it; the strategy's
  authorization is the answer, returned as a failed result.
- An agent edits with `edits`, quoting exactly from the render the
  passages it changes. To replace the whole body, it passes the rendered
  version as `base_version`.

### Invariants

- Only stacks and documents hold grants. Folders and comments have exactly
  the access of what contains them, plus their owner's.
- Every folder and document has a stack as an ancestor.
- Stacks requires only kernel permissions.
- A body is never overwritten by a replacement made against an older
  version, and an edit never applies where its `old` text is not found
  exactly as many times as it requires.
- An update applies all of its edits or none of them.
- A thread is a comment whose parent is a document; a reply is a comment
  whose parent is a thread. A reply contains nothing.
- Every thread has an anchor whose quote occurred in the body it was
  created against. Only threads carry `anchor` and `resolved`.
- A comment's body is changed only by its author.
- No Stacks entity holds per-principal interface state.

### Worked examples

**Team handbook.** Alice runs `CreateStack` targeting the team's workspace
W, with `name: "Handbook"`. The stack is a child of W, and W's `editor`
grantees are editors of everything in it, because W's `editor` role
carries `Read` and `Write`. Alice creates folder `Policies` and document
`Expenses` inside it. Bob, an editor of W, finds it in the stack and edits
it.

**Anchored discussion.** Carol, a viewer of W, selects "reimbursed within
30 days" in `Expenses` and comments "Calendar or business days?".
`CreateComment` targeting the document creates a thread and records the
quote with its surrounding text, offset and version. Alice replies with
`CreateComment` targeting the thread, then edits the body to "reimbursed
within 30 calendar days". The anchor no longer matches exactly; resolution
finds it by fuzzy match near its offset, and the thread stays beside the
edited sentence. Carol resolves it with `UpdateComment`.

**Stale edit.** Alice and Bob open `Expenses` at version 12. Bob saves
first; the document is version 13. Alice saves with `base_version: 12`;
`UpdateDocument` fails with the current version 13. Her editor keeps her
text, shows Bob's body beside it, and she saves the merged text against
version 13.

**Agent patch.** An agent asked to change the reimbursement window opens
`Expenses` and calls `update_document` with one edit:
`{"old": "within 30 days", "new": "within 45 days"}`. The phrase occurs
once, so the edit applies; the agent sent a few dozen characters, not the
document. Had the phrase occurred twice, the call would fail naming edit 0
and two matches, and the agent would retry with a longer `old`. The call
runs as the agent's user, with that user's grants.

**CLI.**

```bash
graphcore api execute-strategy --await-response \
  --strategy-name CreateStack --param-json '{"name":"Notes"}'
graphcore api list-entities --type-ids stacks.Document \
  --where-json '{"contains_value":{"field":"ancestor_ids","value":"<stack id>"}}'
```

### Trade-offs

- **Folders are not shared.** A folder takes its stack's access; an
  audience that needs a folder of its own gets a stack of its own.
- **A directly shared document is seen without its surroundings.** Its
  grantee may be unable to read its folder and stack, so the document view
  shows unreadable ancestors as tombstones in its path.
- **Grants travel with a moved document.** Moving a directly shared
  document to another stack keeps its direct grantees, who now reach it in
  a stack they may not otherwise see.
- **Kernel permissions only.** There is no viewer who cannot comment. In
  exchange, every container's ordinary roles reach into its stacks with no
  Stacks-specific configuration.
- **Edits are exact.** An edit matches literal text, so a caller must quote
  the body exactly. In exchange, edits need no version and no line
  numbers, and fail loudly rather than landing in the wrong place.
- **Every comment is anchored.** There is no comment on the document as a
  whole; a general remark quotes the title or a heading.
- **Stale replacements are refused, not merged.** Two people replacing one
  body at once take turns saving, and the second merges by hand. Patches
  to different passages do not conflict.
- **Anchors are approximate.** A passage rewritten beyond the fuzzy bound
  detaches its thread. Anchors are never rewritten on save, so an edit
  costs one write regardless of how many threads the document has.
- **Two resolvers.** Anchor resolution exists in TypeScript and Python,
  held equal by shared fixtures.

### Open items

- **Real-time co-editing.** Concurrent typing in one document, with
  presence, needs a kernel capability Stacks does not define: a
  per-document live channel that relays operation-based edits (a CRDT such
  as Yjs) between connected clients, with a strategy checkpointing the
  merged state. Anchors would then become positions relative to the CRDT's
  text.
- **Permission-aware controls.** Views offer every action and rely on the
  kernel's refusal, because a client cannot ask which strategies it may
  run on an entity. Whether the kernel answers that question is undecided.
- **No team container in gc yet.** A shared stack lives inside another
  app's container, and gc has no shareable type that can hold one: the
  workspace is personal. Until one exists, every stack in gc is personal
  and shared by grants on it, and the Team handbook example has no test.
  A team or project type in gc, with `can_contain` admitting `Stack`, is
  what turns it on.
