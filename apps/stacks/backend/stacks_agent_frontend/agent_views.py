"""Stacks' agent views (STACKS_TDD.md, Agent views and tools). Each renders
text an agent can quote back; a document's body is shown verbatim, since
`update_document` edits by quoting it."""
from graphcore.agent_frontend import agent_view, operation, strategy_tool
from graphcore.public.persistence import AllOf, Equal

from stacks.anchors import resolve

STACK, FOLDER, DOCUMENT, COMMENT = 'stacks.Stack', 'stacks.Folder', 'stacks.Document', 'stacks.Comment'
DIAGRAM = 'diagrams.Diagram'
CONTENTS = frozenset({FOLDER, DOCUMENT, DIAGRAM})
OUTLINE_MAX = 400


def _ref(entity) -> str:
    """An entity as a link inside a line, in the form a placement renders."""
    return f"{entity.display_name or entity.entity_id} · {entity.entity_type_id} · {entity.entity_id}"


async def _in(ctx, entity) -> str:
    parent = await ctx.get(entity.parent_id) if entity.parent_id else None
    return f"In: {_ref(parent) if parent else 'a place you cannot open'}"


def _by_name(entities) -> list:
    return sorted(entities, key=lambda e: ((getattr(e, 'name', '') or getattr(e, 'title', '')).lower(), e.entity_id))


ABOUT = (
    "Stacks is a wiki: each stack holds Markdown documents organized in folders, shared with people and "
    "discussed in comment threads anchored to quoted passages. Open a stack to see its folder tree, open a "
    "document to read it, and edit or comment there."
)
DIAGRAM_HINT = (
    "To draw a diagram, use `create_diagram` with Mermaid source (`upload_diagram` for a .mmd file on disk). To show "
    "it, or any other entity, in a document, put its id on a line of its own with `update_document`. Open a diagram "
    "and call `look` to see it before you call it done."
)
EDITING_HINT = (
    "To read or change a document, open it by its id. A document's place has `update_document`, which changes "
    "the body by exact-text edits (each `old` quoted from the body, occurring once), and `comment`, which "
    "starts a thread on a quoted passage. `move_document` and `move_folder` re-parent into a stack or folder id "
    "(this stack or another); `delete_document` and `delete_folder` delete for good."
)


async def _tree(ctx, parent, prefix: str = '', budget: list = None) -> list:
    """The folders and documents under `parent`, folders first, drawn as a tree: a folder ends in `/`."""
    budget = budget if budget is not None else [OUTLINE_MAX]
    lines = []
    children = await ctx.query(CONTENTS, parent_id=parent.entity_id)
    folders = _by_name(c for c in children if c.entity_type_id == FOLDER)
    documents = _by_name(c for c in children if c.entity_type_id == DOCUMENT)
    diagrams = _by_name(c for c in children if c.entity_type_id == DIAGRAM)
    entries = [*folders, *documents, *diagrams]
    for n, child in enumerate(entries):
        last = n == len(entries) - 1
        if budget[0] <= 0:
            lines.append(f"{prefix}└── … more; open a folder to see the rest")
            break
        budget[0] -= 1
        is_folder = child.entity_type_id == FOLDER
        name = (child.name + '/') if is_folder else child.title + (' (diagram)' if child.entity_type_id == DIAGRAM else '')
        lines.append(f"{prefix}{'└── ' if last else '├── '}{name}  {child.entity_id}")
        if is_folder:
            lines += await _tree(ctx, child, prefix + ('    ' if last else '│   '), budget)
    return lines


async def _outline_block(ctx, root) -> str:
    """The tree under `root`, in a text block so its structure survives any renderer."""
    lines = await _tree(ctx, root)
    if not lines:
        return "Empty."
    head = f"{root.name}/  {root.entity_id}"
    return "Folders end in `/`; each line ends with the id to open.\n```text\n" + '\n'.join([head, *lines]) + "\n```"


async def _author(ctx, comment) -> str:
    person = await ctx.get(comment.owner) if comment.owner else None
    return getattr(person, 'display_name', None) or 'someone'


# --- home ---------------------------------------------------------------

async def home_tools(ctx, entity=None) -> list:
    return [strategy_tool('CreateStack', takes_target=False, name='create_stack',
                          description='Creates a personal stack, owned by you')]


@agent_view('stacks.home', tools=home_tools)
async def home(ctx) -> list:
    """My stacks, and the stacks and documents shared with me."""
    me = ctx.principal.principal_entity_id
    mine = _by_name(await ctx.query(STACK, where=AllOf((Equal('parent_id', None), Equal('owner', me)))))
    shared = _by_name(await ctx.find({STACK, DOCUMENT}, granted_to_me=True, limit=200))
    return [
        ABOUT,
        "## My stacks", *([ctx.place(s.entity_id) for s in mine] or ["None yet. Create one with `create_stack`."]),
        "## Shared with me", *([ctx.place(e.entity_id) for e in shared] or ["Nothing has been shared with you."]),
        *(["More are shared with you than are listed."] if ctx.more else []),
    ]


# --- stack and folder ---------------------------------------------------

UPLOAD_HINT = (
    "To add a Markdown file from disk, use `upload_document`: your shell sends the file, so its text never passes "
    "through this conversation. Use `create_document` only for text you are writing now."
)


def upload_tool(target_id: str):
    return strategy_tool(
        'UploadDocument', name='upload_document', bind=target_id, from_shell=True,
        description=(
            "Upload a Markdown file from disk as a new document here (recommended for any existing file). "
            "Returns a token; your shell POSTs the file with it, e.g. "
            "jq -n --arg filename F.md --rawfile body F.md '{await_response:true,strategy:{strategy_name:\"UploadDocument\","
            "target_entity_id:\"<target>\",param_config:{filename:$filename,body:$body}}}' | "
            "curl -sS -H 'Authorization: Bearer <token>' -H 'Content-Type: application/json' --data-binary @- <url>"
        ),
    )


@operation('create_document', 'Creates a document from text you write now, here or in `folder`. For a file on disk use upload_document', {
    'type': 'object',
    'properties': {
        'title': {'type': 'string', 'minLength': 1, 'maxLength': 255},
        'body': {'type': 'string'},
        'folder': {'type': 'string', 'description': 'A folder id from the outline; omit to create it here'},
    },
    'required': ['title'],
    'additionalProperties': False,
})
async def create_document(ctx, title, body='', folder=None):
    return await ctx.execute('CreateDocument', folder or ctx.entity.entity_id, {'title': title, 'body': body})


@operation('create_folder', 'Creates a folder here, or inside `parent`, a folder id from the outline', {
    'type': 'object',
    'properties': {
        'name': {'type': 'string', 'minLength': 1, 'maxLength': 255},
        'parent': {'type': 'string', 'description': 'A folder id from the outline; omit to create it here'},
    },
    'required': ['name'],
    'additionalProperties': False,
})
async def create_folder(ctx, name, parent=None):
    return await ctx.execute('CreateFolder', parent or ctx.entity.entity_id, {'name': name})


def diagram_tools(target_id: str) -> list:
    return [
        strategy_tool('CreateDiagram', name='create_diagram', bind=target_id,
                      description='Draws a Mermaid diagram here; source that does not parse is refused with the line'),
        strategy_tool('UploadDiagram', name='upload_diagram', bind=target_id, from_shell=True,
                      description='Upload a Mermaid file (.mmd) from disk as a diagram here: returns a token your shell POSTs the file with, as for upload_document'),
    ]


async def stack_tools(ctx, stack) -> list:
    return [upload_tool(stack.entity_id), create_document, create_folder, *diagram_tools(stack.entity_id),
            strategy_tool('UpdateStack', name='update_stack', bind=stack.entity_id)]


@agent_view('stacks.stack', default_for=[STACK], tools=stack_tools)
async def stack(ctx, s) -> list:
    return [
        f"Stack: {s.name}",
        f"Description: {s.description}" if s.description else "No description yet; set one with `update_stack`.",
        ABOUT,
        "## Contents", await _outline_block(ctx, s),
        "## Working with documents", EDITING_HINT, DIAGRAM_HINT,
        UPLOAD_HINT + " To upload into a folder, open it and use its `upload_document`.",
    ]


async def folder_tools(ctx, folder) -> list:
    return [upload_tool(folder.entity_id), create_document, create_folder, *diagram_tools(folder.entity_id),
            strategy_tool('RenameFolder', name='rename_folder', bind=folder.entity_id),
            strategy_tool('MoveFolder', name='move_folder', bind=folder.entity_id,
                          description='Moves this folder, with everything in it, into `parent_id`: a stack or a folder id, in this stack or another'),
            strategy_tool('DeleteEntity', name='delete_folder', bind=folder.entity_id,
                          description='Deletes this folder with every folder, document and comment in it. It cannot be undone')]


@agent_view('stacks.folder', default_for=[FOLDER], tools=folder_tools)
async def folder(ctx, f) -> list:
    return [
        f"Folder: {f.name}",
        await _in(ctx, f),
        "## Contents", await _outline_block(ctx, f),
        "## Working with documents", EDITING_HINT, DIAGRAM_HINT,
        UPLOAD_HINT,
    ]


# --- document -----------------------------------------------------------

async def document_tools(ctx, doc) -> list:
    return [
        strategy_tool('UpdateDocument', name='update_document', bind=doc.entity_id),
        strategy_tool('CreateComment', name='comment', bind=doc.entity_id),
        strategy_tool('MoveDocument', name='move_document', bind=doc.entity_id,
                      description='Moves this document, with its comments, into `parent_id`: a stack or a folder id, in this stack or another'),
        strategy_tool('DeleteEntity', name='delete_document', bind=doc.entity_id,
                      description='Deletes this document and its comments. It cannot be undone'),
    ]


LISTED = 300


def _listed(quote: str) -> str:
    """A thread's quote as one line of the threads list. A quote within one
    line shows as it is; one across paragraphs keeps the list a list by
    showing its white space as single spaces, and a long one shows its two
    ends. The thread's own place shows the whole quote."""
    if '\n' not in quote and len(quote) <= LISTED:
        return quote
    flat = ' '.join(quote.split())
    return flat if len(flat) <= LISTED else f"{flat[:200]} … {flat[-80:]}"


@agent_view('stacks.document', default_for=[DOCUMENT], tools=document_tools)
async def document(ctx, doc) -> list:
    threads = await ctx.query(COMMENT, parent_id=doc.entity_id, where=Equal('resolved', False))
    placed, detached = [], []
    for thread in threads:
        where = resolve(thread.anchor, doc.body) if thread.anchor else None
        quote = _listed(thread.anchor['quote']) if thread.anchor else ''
        line = f"- “{quote}”: {await _author(ctx, thread)}: {thread.body} · {thread.entity_id}"
        (placed if where else detached).append((where['start'] if where else 0, line))
    parts = [
        f"Document: {doc.title}",
        f"Version {doc.version}",
        await _in(ctx, doc),
        "## Body",
        doc.body or '_Empty._',
        f"## Open threads ({len(placed)})",
        '\n'.join(line for _, line in sorted(placed)) or "None.",
    ]
    if detached:
        parts += [
            f"## Detached threads ({len(detached)}): their passage is no longer in the body",
            '\n'.join(line for _, line in detached),
        ]
    return parts


# --- thread -------------------------------------------------------------

async def thread_tools(ctx, comment) -> list:
    return [
        strategy_tool('CreateComment', name='reply', bind=comment.entity_id,
                      description='Replies in this thread. Pass only `body`; a reply has no quote of its own'),
        strategy_tool('UpdateComment', name='update_comment', bind=comment.entity_id),
    ]


@agent_view('stacks.thread', default_for=[COMMENT], tools=thread_tools)
async def thread(ctx, comment) -> list:
    head = comment if comment.anchor is not None else await ctx.get(comment.parent_id)
    if head is None:
        return [f"A reply by {await _author(ctx, comment)}: {comment.body}"]
    replies = await ctx.children(head, COMMENT, limit=200)
    document = await ctx.get(head.parent_id)
    state = 'resolved' if head.resolved else 'open'
    return [
        f"Thread ({state}) on {_ref(document) if document else 'a document you cannot open'}",
        f"Quote: “{head.anchor['quote']}”",
        f"{await _author(ctx, head)}: {head.body} · {head.entity_id}",
        '\n'.join([f"- {await _author(ctx, r)}: {r.body} · {r.entity_id}" for r in replies]) or "No replies yet.",
    ]
