"""Diagrams' strategies (DIAGRAMS_TDD.md, Strategies). Every write of `source` runs the syntax check first."""
import re
from typing import Optional

from gc_textedit import apply_edits
from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from diagrams.entities import Diagram
from diagrams.strategies._schema import EDIT, SOURCE, TITLE, VERSION, params
from diagrams.syntax import check


def title_from_filename(filename: str) -> str:
    stem = re.sub(r'\.(mmd|mermaid|md|txt)$', '', re.split(r'[\\/]', filename)[-1], flags=re.IGNORECASE)
    return re.sub(r'\s+', ' ', re.sub(r'[-_]+', ' ', stem)).strip()[:255] or 'Untitled diagram'


class _Targeted(Strategy):
    @classmethod
    def request_constructor(cls, target_entity_id: Optional[str] = None, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


class _CreateDiagram(_Targeted):
    async def _create(self, title: str, source: str) -> Diagram:
        await check(source)
        diagram = self.session.create(Diagram)
        diagram.title, diagram.source = title, source
        if self.entity is not None:
            diagram.set_parent(self.entity.entity_id)
        diagram = await self.save_entity(diagram)
        self.strategy_request.ret_val.update({'diagram_id': diagram.entity_id, 'title': title, 'version': diagram.version})
        return diagram


@register_strategy(Entity)
class CreateDiagram(_CreateDiagram):
    strategy_description = (
        "Creates a Mermaid diagram inside the target (a stack or folder), or with no target as a personal one. "
        "Source that does not parse is refused with the parser's message and line."
    )
    param_schema = params({"title": TITLE, "source": SOURCE}, required=('title', 'source'))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        await self._create(given['title'].strip(), given['source'])
        return self.strategy_request, self.entity


@register_strategy(Entity)
class UploadDiagram(_CreateDiagram):
    strategy_description = (
        "Creates a diagram from a Mermaid file inside the target. Send the file's name and its text; the title is "
        "the file's name unless you pass `title`."
    )
    param_schema = params({
        "filename": {"type": "string", "minLength": 1, "maxLength": 255, "description": "The file's name, such as flow.mmd"},
        "source": {**SOURCE, "description": "The file's text, exactly as it is on disk"},
        "title": TITLE,
    }, required=('filename', 'source'))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        title = (given.get('title') or '').strip() or title_from_filename(given['filename'])
        await self._create(title, given['source'])
        return self.strategy_request, self.entity


@register_strategy(Diagram)
class UpdateDiagram(_Targeted):
    strategy_description = (
        "Changes a diagram's title or source. To change part of the source, pass `edits`: each replaces `old`, "
        "quoted exactly from the source, with `new`; all apply or none do. To replace it all, pass `source` with "
        "`base_version`. Source that does not parse is refused with the parser's message and line."
    )
    param_schema = {**params({
        "title": TITLE,
        "source": {**SOURCE, "description": "The whole new source; needs base_version"},
        "edits": {"type": "array", "items": EDIT, "minItems": 1, "maxItems": 500},
        "base_version": {**VERSION, "description": "The version this change was made against; refused if the diagram has changed since"},
    }), "minProperties": 1}

    def verify_executable(self):
        given = self.strategy_request.param_config
        if 'source' in given and 'edits' in given:
            raise InvalidRequest("Pass `source` or `edits`, not both")
        if 'source' in given and 'base_version' not in given:
            raise InvalidRequest("Replacing the whole source needs `base_version`, the version you read")
        if not given.keys() & {'title', 'source', 'edits'}:
            raise InvalidRequest("Pass `title`, `source` or `edits`")

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        diagram: Diagram = self.entity
        if given.get('base_version') is not None and given['base_version'] != diagram.version:
            raise Conflict(
                f"The diagram changed: you edited version {given['base_version']}, it is now version {diagram.version}. "
                "Read it again and apply your change to the current source.",
                version=diagram.version,
            )
        source = given['source'] if 'source' in given else apply_edits(diagram.source, given['edits']) if 'edits' in given else None
        if source is not None:
            await check(source)
            diagram.source = source
        if 'title' in given:
            diagram.title = given['title'].strip()
        self.entity = await self.save_entity(diagram)
        self.strategy_request.ret_val['version'] = self.entity.version
        return self.strategy_request, self.entity


@register_strategy(Diagram)
class ReadDiagram(_Targeted):
    strategy_description = "Reads a diagram's title and source. The render page runs it with a read token."
    read_only_strategy = True
    param_schema = params({})

    async def apply(self) -> tuple:
        diagram: Diagram = self.entity
        self.strategy_request.ret_val.update({'title': diagram.title, 'source': diagram.source, 'version': diagram.version})
        return self.strategy_request, self.entity
