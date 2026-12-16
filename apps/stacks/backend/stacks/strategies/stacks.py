"""Stacks' strategies (STACKS_TDD.md, Strategies)."""
from typing import Optional

from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from stacks.anchors import MAX_QUOTE, make_anchor
from gc_textedit import apply_edits
from stacks.entities import Comment, Document, Folder, Stack
from stacks.uploads import title_of
from stacks.strategies._schema import EDIT, NAME, TEXT, VERSION, params


def _stale(given: Optional[int], document: Document) -> None:
    if given is not None and given != document.version:
        raise Conflict(
            f"The document changed: you edited version {given}, it is now version {document.version}. "
            "Load it again and apply your change to the current text.",
            version=document.version,
        )


class _Targeted(Strategy):
    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Entity)
class CreateStack(Strategy):
    strategy_description = "Creates a stack: inside the target to share it with whoever can reach the target, or with no target as a personal stack"
    param_schema = params({"name": NAME, "description": TEXT}, required=('name',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        stack = self.session.create(Stack)
        stack.name = given['name'].strip()
        stack.description = given.get('description') or ''
        if self.entity is not None:
            stack.set_parent(self.entity.entity_id)
        stack = await self.save_entity(stack)
        self.strategy_request.ret_val['stack_id'] = stack.entity_id
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: Optional[str] = None, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Stack)
class UpdateStack(_Targeted):
    strategy_description = "Renames a stack or changes its description"
    param_schema = {**params({"name": NAME, "description": TEXT}), "minProperties": 1}

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        if 'name' in given:
            self.entity.name = given['name'].strip()
        if 'description' in given:
            self.entity.description = given['description']
        return self.strategy_request, self.entity


class _CreateInside(_Targeted):
    """Creates a child of a stack or folder. `contained_by` is what refuses any other target."""

    async def _create(self, entity_type: type, **fields) -> Entity:
        child = self.session.create(entity_type)
        for name, value in fields.items():
            setattr(child, name, value)
        child.set_parent(self.entity.entity_id)
        return await self.save_entity(child)


@register_strategy(Entity)
class CreateFolder(_CreateInside):
    strategy_description = "Creates a folder inside a stack or folder"
    param_schema = params({"name": NAME}, required=('name',))

    async def apply(self) -> tuple:
        folder = await self._create(Folder, name=self.strategy_request.param_config['name'].strip())
        self.strategy_request.ret_val['folder_id'] = folder.entity_id
        return self.strategy_request, self.entity


@register_strategy(Folder)
class RenameFolder(_Targeted):
    strategy_description = "Renames a folder"
    param_schema = params({"name": NAME}, required=('name',))

    async def apply(self) -> tuple:
        self.entity.name = self.strategy_request.param_config['name'].strip()
        return self.strategy_request, self.entity


@register_strategy(Entity)
class CreateDocument(_CreateInside):
    strategy_description = "Creates a Markdown document inside a stack or folder"
    param_schema = params({"title": NAME, "body": TEXT}, required=('title',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        document = await self._create(Document, title=given['title'].strip(), body=given.get('body') or '')
        self.strategy_request.ret_val.update({'document_id': document.entity_id, 'version': document.version})
        return self.strategy_request, self.entity


@register_strategy(Entity)
class UploadDocument(_CreateInside):
    strategy_description = (
        "Creates a document from a Markdown file, inside a stack or folder. Send the file's name and its text; "
        "the title is the file's first `# Heading`, else its name, unless you pass `title`."
    )
    param_schema = params({
        "filename": {"type": "string", "minLength": 1, "maxLength": 255, "description": "The file's name, such as expenses.md"},
        "body": {**TEXT, "description": "The file's text, exactly as it is on disk"},
        "title": NAME,
    }, required=('filename', 'body'))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        title = (given.get('title') or '').strip() or title_of(given['filename'], given['body'])
        document = await self._create(Document, title=title, body=given['body'])
        self.strategy_request.ret_val.update({'document_id': document.entity_id, 'title': title, 'version': document.version})
        return self.strategy_request, self.entity


@register_strategy(Document)
class UpdateDocument(_Targeted):
    strategy_description = (
        "Changes a document's title or body. To change part of the body, pass `edits`: each replaces `old`, "
        "quoted exactly from the body, with `new`; all apply or none do. To replace the whole body, pass `body` "
        "with `base_version`, the version you read. Returns the new version."
    )
    param_schema = {**params({
        "title": NAME,
        "body": {**TEXT, "description": "The whole new body; needs base_version"},
        "edits": {"type": "array", "items": EDIT, "minItems": 1, "maxItems": 500},
        "base_version": {**VERSION, "description": "The version this change was made against; refused if the document has changed since"},
    }), "minProperties": 1}

    def verify_executable(self):
        given = self.strategy_request.param_config
        if 'body' in given and 'edits' in given:
            raise InvalidRequest("Pass `body` or `edits`, not both")
        if 'body' in given and 'base_version' not in given:
            raise InvalidRequest("Replacing the whole body needs `base_version`, the version you read")
        if not given.keys() & {'title', 'body', 'edits'}:
            raise InvalidRequest("Pass `title`, `body` or `edits`")

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        document: Document = self.entity
        _stale(given.get('base_version'), document)
        if 'body' in given:
            document.body = given['body']
        if 'edits' in given:
            document.body = apply_edits(document.body, given['edits'])
        if 'title' in given:
            document.title = given['title'].strip()
        self.entity = await self.save_entity(document)
        self.strategy_request.ret_val['version'] = self.entity.version
        return self.strategy_request, self.entity


async def _thread_of(session, comment: Comment) -> Optional[Comment]:
    """The thread `comment` belongs to: itself when its parent is a document."""
    parent = await session.get(comment.parent_id)
    if isinstance(parent, Document):
        return comment
    return parent if isinstance(parent, Comment) else None


@register_strategy(Entity)
class CreateComment(_Targeted):
    strategy_description = (
        "Comments on a document or replies to a comment. On a document it starts a thread on `quote`, "
        "a passage copied exactly from the body; `start` picks the occurrence when the passage appears more "
        "than once. On a comment it adds a reply to that comment's thread."
    )
    param_schema = params({
        "body": {**TEXT, "minLength": 1},
        "quote": {"type": "string", "minLength": 1, "maxLength": MAX_QUOTE},
        "start": {"type": "integer", "minimum": 0, "description": "Offset of the quoted passage in the body"},
        "base_version": VERSION,
    }, required=('body',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        target = self.entity
        comment = self.session.create(Comment)
        comment.body = given['body']
        if isinstance(target, Document):
            if 'quote' not in given:
                raise InvalidRequest("A comment on a document needs `quote`, the passage it is about")
            _stale(given.get('base_version'), target)
            comment.anchor = make_anchor(target.body, given['quote'], target.version, given.get('start'))
            comment.resolved = False
            comment.set_parent(target.entity_id)
        elif isinstance(target, Comment):
            if given.keys() & {'quote', 'start', 'base_version'}:
                raise InvalidRequest("A reply has no quote of its own; it belongs to its thread's passage")
            thread = await _thread_of(self.session, target)
            if thread is None:
                raise InvalidRequest(f"{target.entity_id} is not in a thread")
            comment.set_parent(thread.entity_id)
        else:
            raise InvalidRequest("Comments go on a document or on another comment")
        comment = await self.save_entity(comment)
        self.strategy_request.ret_val['comment_id'] = comment.entity_id
        return self.strategy_request, self.entity


@register_strategy(Comment)
class UpdateComment(_Targeted):
    strategy_description = "Edits your own comment's text, or resolves or reopens a thread"
    param_schema = {**params({"body": {**TEXT, "minLength": 1}, "resolved": {"type": "boolean"}}), "minProperties": 1}

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        comment: Comment = self.entity
        if 'body' in given:
            if comment.owner != self.principal_entity_id:
                raise Forbidden("Only a comment's author edits it")
            comment.body = given['body']
        if 'resolved' in given:
            if await _thread_of(self.session, comment) is not comment:
                raise InvalidRequest("Only a thread is resolved; resolve the comment that starts it")
            comment.resolved = given['resolved']
        return self.strategy_request, self.entity


class _Move(_Targeted):
    """Moves a document or folder, with everything under it, into a stack or folder: the same stack or another."""
    param_schema = params(
        {"parent_id": {"type": "string", "minLength": 1, "description": "The stack or folder to move it into"}},
        required=('parent_id',))

    async def apply(self) -> tuple:
        item, parent_id = self.entity, self.strategy_request.param_config['parent_id']
        if parent_id != item.parent_id:
            parent = await self.get_entity(parent_id)
            if not isinstance(parent, (Stack, Folder)):
                raise InvalidRequest("A document or folder moves into a stack or a folder")
            if parent_id == item.entity_id or item.entity_id in (parent.ancestor_ids or ()):
                raise InvalidRequest("A folder does not move into itself or into a folder inside it")
            item.set_parent(parent_id)
        self.strategy_request.ret_val['parent_id'] = item.parent_id
        return self.strategy_request, self.entity


@register_strategy(Document)
class MoveDocument(_Move):
    strategy_description = (
        "Moves a document, with its comments, into another folder or the top of a stack: in this stack or another. "
        "Whoever reaches the new stack reaches it; whoever reached it only through the old stack no longer does."
    )


@register_strategy(Folder)
class MoveFolder(_Move):
    strategy_description = (
        "Moves a folder, with everything in it, into another folder or the top of a stack: in this stack or another. "
        "A folder does not move into itself or into a folder inside it."
    )
