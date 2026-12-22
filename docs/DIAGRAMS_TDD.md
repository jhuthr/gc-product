# Diagrams — Technical Design

Status: built. Extends Stacks (`docs/STACKS_TDD.md`) with diagrams in stacks and embedding by id.

## Introduction

Diagrams lets agents and people keep diagrams as entities, written in Mermaid, and show them anywhere: on their own page, embedded in a Stacks document, or placed by any other app's view. A diagram is text, so an agent draws one by writing source and changes it with the same exact-text edits it uses on documents. The server refuses source that does not parse, so a saved diagram always renders. An agent with a browser can look at what it drew, through a public render page and a short-lived token, and fix the layout before moving on.

Diagrams is an app (`diagrams`) of one entity type and its strategies, views and agent views. It has no knowledge of Stacks; Stacks admits diagrams in its stacks and folders and embeds any entity a document names on a line of its own.

Diagrams does not provide a visual editor, freehand drawing, or a side-by-side source editor for people. Those are separate decisions.

## Definitions

| Term | Meaning |
| --- | --- |
| Diagram | A `diagrams.Diagram`: a title and Mermaid source. |
| Source | The Mermaid text of a diagram. Every saved source parses. |
| Syntax check | Parsing source with Mermaid's own parser on the server, without drawing it. |
| Render page | The public page `/diagrams/render`, which draws one diagram given a read token. It is the single renderer: embeds, the diagram's own page and the agent's look all draw with the same component. |
| Read token | A kernel strategy token for `ReadDiagram` on one diagram, as the user, for 15 minutes. |
| Look | An agent opening the render page for a diagram, in its own browser, to see it. |
| Embed | A paragraph of a Stacks document that is only an entity id or its `/e/…` address, rendered as that entity's default view. Any entity type embeds. |

## Requirements

**R1 — Diagrams.** A person or agent creates a diagram with a title and Mermaid source, inside a container that admits diagrams (a stack or folder), or as a personal diagram. They rename it and delete it.

**R2 — Always renders.** Source that Mermaid cannot parse is refused when it is saved, with the parser's message and line, so a saved diagram always renders.

**R3 — Targeted edits.** A client changes part of the source by sending only the passages it replaces, with the edit protocol of Stacks documents.

**R4 — Looking.** An agent with a browser sees the diagram as people will see it, without the source passing through the conversation and without the browser being signed in.

**R5 — Embedding.** A Stacks document embeds any entity by naming it on a line of its own. A reader sees the entity's default view in place, or a placeholder when they cannot read it.

**R6 — Looks like the app it is in.** Diagrams draw with the shared tokens (`docs/APP_STYLING.md`) in light and dark, and use the accent of the app showing them.

**R7 — Clients.** Every requirement is available to the web client and to an agent over MCP, through the same strategies, with identical authorization.

## Architecture

### Entity model

| Type id | Access | Parent | `can_contain` | Typed fields |
| --- | --- | --- | --- | --- |
| `diagrams.Diagram` | Its container's; shareable | Any container that admits it, or none | — (grants only) | `title`, `source` |

```python
class DiagramModel(EntityModel):
    title = models.CharField(max_length=255, db_index=True)
    source = models.TextField()
```

Both fields are typed, so the generic `SetAttributes` cannot write them: only Diagrams' strategies change source, which is what lets them enforce R2.

### Containment and placement

- `CreateDiagram` with a target creates the diagram inside it; without one, a personal diagram owned by the caller. Placement is the caller's choice, as for `CreateStack`.
- Diagrams declares no `contained_by`: any container that admits it may hold one. Stacks adds `Diagram` to `can_contain` on `Stack` and `Folder`, so a diagram drawn for a document sits beside it and has the stack's access. That is the only place Stacks names Diagrams.
- A diagram is shareable, like a document, so one diagram can be shared on its own.

### Policy

```python
def configure(policy):
    policy.define(Diagram, shareable=True, can_contain=[],
                  strategies={ReadDiagram: Read()})
    policy.extend(Deployment, strategies={CreateDiagram: Create()})
```

Kernel roles and permissions only. `ReadDiagram` is a read-only strategy at `Read`, so a viewer can be given a read token. Every other strategy on a diagram needs `Write`, the kernel default.

### Strategies

| Strategy | Target | Params | Requires | Effect | Returns |
| --- | --- | --- | --- | --- | --- |
| `CreateDiagram` | Container, or none | `title`, `source` | `Create` on target, or on deployment | New diagram, after a syntax check | `diagram_id`, `version` |
| `UpdateDiagram` | Diagram | `title?`, `source?` or `edits?`, `base_version?` | `Write` | Sets the title; replaces or patches the source, after a syntax check | `version` |
| `UploadDiagram` | Container | `filename`, `source`, `title?` | `Create` | New diagram from a `.mmd` file; title from the file name unless given | `diagram_id`, `title` |
| `ReadDiagram` (read-only) | Diagram | — | `Read` | Nothing | `title`, `source`, `version` |
| `DeleteEntity`, `CreateGrant`, `ReparentChild` (kernel) | Diagram | as usual | as usual | as usual | as usual |

`UpdateDiagram` uses Stacks' edit protocol unchanged: `source` with a required `base_version` (stale replacements refused with `Conflict` and the current version), or `edits` of `{old, new, replace_all}` applied in order, all or none. The edit rules live in `packages/textedit` (`gc_textedit.apply_edits`), a small package both apps depend on; their behaviour did not change.

### Syntax check

- Every write of `source` (create, update, upload) runs Mermaid's parser on the result before saving. Source that does not parse is refused with `InvalidRequest` naming the parser's message and line; nothing is saved.
- The parser runs in Node, as `mermaid.parse` with a minimal DOM from `jsdom`. Measured: a cold check takes about 250 ms; flowchart, sequence, ER, state and Gantt sources parse, broken syntax and unknown diagram types are refused with the line. No browser is involved: parsing does not lay anything out.
- The strategy runs the check as a subprocess (`node check.mjs`, source on stdin, JSON out) with `asyncio`, so it never blocks the worker's loop. A long-running checker is an optimisation for later.
- The checker is its own Node package, `apps/diagrams/checker` (`mermaid` and `jsdom` pinned, with a lockfile). `mermaid` is pinned to the version the frontend renders with, so what passes the check also renders.
- Deployment: the backend image installs `nodejs` and `npm` from Debian (Node 20) and runs `npm ci --omit=dev` in the checker. CI sets up Node and does the same before the backend tests.
- A Django system check (`diagrams.E001`) fails startup, `migrate` and the test runner when Node or the checker's packages are missing, rather than letting the first save fail.

### Rendering

One React component, `MermaidDiagram`, draws every diagram: on its own page, embedded, and on the render page.

- It loads Mermaid in the browser on first use (a separate chunk, so apps that show no diagram do not load it) and renders with `securityLevel: 'strict'`: no HTML labels, no click handlers, no scripts from source.
- A diagram keeps its natural size where it fits. Wider than its place, it shrinks to fit down to 60% of its size, so its text stays readable, and scrolls sideways past that (a phone, a very wide flowchart).
- Colors come from the shared tokens read from CSS at render time: surfaces and lines from the neutrals, text from `fg`, emphasis from `--color-accent`. An embedded diagram therefore takes the accent of the app showing it (Ember inside Stacks). It re-renders when the theme changes.
- The Diagrams app's own hue is Lagoon (`docs/APP_STYLING.md`), used on its own page and in gc's chrome.

### Looking (R4)

An agent sees a diagram by opening the render page in its own browser:

1. The agent calls `look` on the diagram's place.
2. The tool issues a read token for `ReadDiagram` on that diagram, as the user, and returns the render page's URL: `<GRAPHCORE_WEB_URL>/diagrams/render#id=<entity id>&token=<token>`.
3. The agent's browser opens it. The page reads the fragment (never sent to the server), POSTs `ReadDiagram` to the API with the token, and draws the result with `MermaidDiagram`, at a fixed width, on a plain background.
4. The agent looks, edits with `update_diagram` if the layout needs it, and calls `look` again for a fresh token.

- The source goes from the API to the agent's browser; it never passes through the conversation, and the URL is short whatever the diagram's size.
- The browser needs no sign-in: a headless browser started by the agent works. The token runs only `ReadDiagram`, only on that diagram, for 15 minutes; anyone holding the URL can read that one diagram for that long and nothing else.
- The page is a `definePage` page and renders outside the signed-in app. It calls the API at the address the app is built with (`VITE_API_URL`, else its own origin); in production that is the same origin.
- A source that fails in the browser despite passing the syntax check (a renderer bug) shows Mermaid's error on the page, which the agent sees.

**Kernel dependency.** An agent view's operation has no public way to issue a strategy token today: tokens come only from `strategy_tool(..., from_shell=True)`, whose answer is shaped for a shell POST, not a page URL. Diagrams needs a small kernel addition, `ctx.strategy_token(strategy, target)`, returning the token and its expiry under the same rules (`issue_strategy_token`: the caller can read the target, and the strategy runs on its type). Until a release has it, `look` is `strategy_tool('ReadDiagram', from_shell=True)` and its description tells the agent to open `/diagrams/render#id=…&token=…` with the token it returns. Agents without a browser get the syntax check on every save but no picture.

### Embedding in Stacks (R5)

- In a Stacks document, a paragraph whose whole text is one entity id (`gc://<backend>/<local>`) or its address (`/e/<backend>/<local>`) renders as `<EntityView entityId={id} view={DocumentEmbed} fallback="default" context={[document]} inline />`: a document as Stacks' `stacks.document_embed` view (its handle is in `apps/stacks/react_frontend/handles.ts`), anything else as its default view, with no view switcher. A bare id inside a sentence is a preview chip (`PreviewCard display="chip"`), which opens the entity's default view on a tap; a named link to an id opens it where the host decides.
- The document's id as the placement's `context` is how any view knows it is embedded (`usePlacementContext()` is not empty): the diagram view draws a figure with its title as a caption. A Stacks document is asked for by its embed view instead, a compact panel of its title and body; its default view placed elsewhere (an artifact, a linked tab) is the full pane. Nested placements do not inherit context, so this holds one level at a time.
- An embedded entity takes the document's width: the kernel wraps an inline placement in a box sized to its content, and Stacks holds every wrapper inside an embed to the embed's width.
- Embedding is generic: a diagram, another document, a stack, or another app's entity embeds the same way. Nothing in Stacks names Diagrams except `can_contain`.
- A reader who cannot read the entity sees the kernel's placeholder in its place; the document still renders. An id of another connected deployment shows as a preview card (`PreviewCard`): its preview, opened out on a click, since a document places this deployment's entities only.
- An embedded document does not embed again: inside an embed, an id alone on its line shows as a link (an id in a sentence is still a chip, which only opens on a click). A document naming itself shows a link too.
- Anchored comments are unaffected: an embed line is ordinary text in the body, so a passage may quote it, and an agent's edits treat it as text.
- The document's agent view shows the body verbatim, so the agent sees the id line and can open it. Nothing is expanded in the agent's text.

### Queries

| Surface | `type_ids` | `parent_id` | `where` |
| --- | --- | --- | --- |
| My diagrams | `Diagram` | — | `AllOf(Equal('parent_id', None), Equal('owner', me))` |
| Diagrams in a stack or folder | `Diagram` | container | — |

Stacks lists a container's diagrams in its tree (after folders and documents, with their own icon) and in its agent outline, marked `(diagram)`. Selecting one in the tree shows it in the reading pane. People cannot create a diagram from the web client yet: agents draw them.

### Routes and addresses

```python
def configure(routes):
    routes.add('/diagrams', 'diagrams.home', catalog=Catalog(label='Diagrams', description='Diagrams in Mermaid, embeddable anywhere'))
```

A diagram's address is its entity address. The render page `/diagrams/render` is a public page, not a route: it renders outside the app and is not in the catalog.

### Web views

| View | Default for | Renders |
| --- | --- | --- |
| `diagrams.home` | — | My diagrams, each with a small preview |
| `diagrams.diagram` | `Diagram` | The diagram at full width, its title (renamable), share and delete. No source editor. |

Embedded in a document, `diagrams.diagram` shows the drawing only, at the document's width, with the title as a caption.

### Agent views and tools

| Agent view | Default for | Render | Tools |
| --- | --- | --- | --- |
| `diagrams.home` | — | What Diagrams is, my diagrams | `create_diagram(title, source)` (personal) |
| `diagrams.diagram` | `Diagram` | Title, version, the source verbatim in a fenced block, where it sits, how to embed it | `look()`, `update_diagram(edits? or source?, base_version?, title?)` |
| (Stacks) `stacks.stack`, `stacks.folder` | — | Diagrams in the tree | adds `create_diagram(title, source)` and `upload_diagram()` (shell) |

- The diagram's render tells the agent how to embed it: put its id on a line of its own in a document, with `update_document`.
- After `update_diagram`, the tool result says to `look` before reporting the diagram done.

### Invariants

- Every saved diagram's source parses with Mermaid's parser.
- `source` and `title` change only through Diagrams' strategies.
- A source replacement against an older version is refused; edits apply all or none, under Stacks' edit rules.
- A read token runs only `ReadDiagram`, on the one diagram it was issued for, as the user who asked, and expires.
- Rendering never executes script or HTML from source (`securityLevel: 'strict'`).
- A document whose embedded entity is unreadable or deleted still renders, with a placeholder in its place.

### Worked examples

**Agent draws and looks.** An agent asked to diagram the expense approval flow opens the `Policies` folder and calls `create_diagram` with a flowchart. It calls `look`, opens the returned URL in its browser and sees two edges crossing. It calls `update_diagram` with one edit, changing `flowchart TD` to `flowchart LR`, looks again, and adds `gc://…` on its own line under `## Approvals` in `Expenses` with `update_document`. Readers of the stack see the diagram in the document.

**Broken source.** The agent sends an edit that leaves `A[Submit --> B`. `UpdateDiagram` refuses it: "Parse error on line 3 … Expecting 'SQE'". Nothing is saved; the agent fixes the bracket and retries.

**Shared document, private diagram.** Dana can read `Expenses`, shared with her directly, but not the stack it is in. The diagram lives in the stack, so her copy of the document shows the placeholder where the diagram sits. Alice shares the diagram with Dana; it appears.

**Upload.** An agent has `flow.mmd` on disk. It calls `upload_diagram` on a folder and its shell POSTs the file with the token, as for `upload_document`. The file fails the syntax check; the shell's response carries the parser's message.

### Trade-offs

- **Mermaid only.** Models write Mermaid best; layouts are automatic and cannot be adjusted by hand. D2 would look better and needs a Go binary to render; not now.
- **Node beside Python.** The syntax check needs Node in the backend image. In exchange, broken diagrams never get saved, and every agent learns of a mistake at the moment it makes it.
- **Looking needs the agent's browser.** No server-side rendering: no Chromium in our images. Agents without a browser draw without seeing; they still get the syntax check.
- **A read URL is a capability.** Anyone with the URL reads that diagram for 15 minutes. It is scoped to one read of one diagram, never sent to the server in a referrer (it is in the fragment), and short-lived.
- **Generic embedding.** Any entity embeds, so a document can show a whole other document. Restricting embeddable types is possible later without changing the syntax.

### Open items

- **Kernel: `ctx.strategy_token`.** Above. Small, but a framework release.
- **Kernel: `getApiUrl` for pages.** A page reads `VITE_API_URL` itself today; exporting the kernel's own `getApiUrl` would keep pages and the app on one setting.
- **Agents without a browser.** If that matters, a small headless render service pointed at the same render page, kept out of the backend image.
- **Comments on diagrams.** Not in this design; Stacks' anchored threads quote text, and a diagram's picture has no passages.
