"""Diagrams' agent views (DIAGRAMS_TDD.md, Agent views and tools). A diagram's
source is shown verbatim, since `update_diagram` edits by quoting it."""
from typing import Optional

from graphcore.agent_frontend import agent_view, strategy_tool
from graphcore.public.persistence import AllOf, Equal

DIAGRAM = 'diagrams.Diagram'

ABOUT = (
    "Diagrams holds Mermaid diagrams. Draw one by writing Mermaid source; a save that does not parse is refused "
    "with the parser's line, so a saved diagram always renders. Show a diagram in a document by putting its id on "
    "a line of its own, and look at it with `look` before calling it done."
)


def render_url(ctx) -> Optional[str]:
    """The public render page, under the web app's address."""
    base = ctx.web_url('/diagrams')
    return f"{base}/render" if base else None


def _ref(entity) -> str:
    return f"{entity.display_name or entity.entity_id} · {entity.entity_type_id} · {entity.entity_id}"


# --- home ---------------------------------------------------------------

async def home_tools(ctx, entity=None) -> list:
    return [strategy_tool('CreateDiagram', takes_target=False, name='create_diagram',
                          description='Draws a personal Mermaid diagram, owned by you')]


@agent_view('diagrams.home', tools=home_tools)
async def home(ctx) -> list:
    me = ctx.principal.principal_entity_id
    mine = await ctx.query(DIAGRAM, where=AllOf((Equal('parent_id', None), Equal('owner', me))))
    mine = sorted(mine, key=lambda d: (d.title.lower(), d.entity_id))
    return [
        ABOUT,
        "## My diagrams", *([ctx.place(d.entity_id) for d in mine] or ["None yet. Draw one with `create_diagram`."]),
        "Diagrams drawn inside a stack or folder are listed there, with its access.",
    ]


# --- diagram ------------------------------------------------------------

def look_tool(ctx, diagram) -> object:
    page = render_url(ctx) or "the web app's /diagrams/render page"
    return strategy_tool(
        'ReadDiagram', name='look', bind=diagram.entity_id, from_shell=True,
        description=(
            f"See the diagram as people will. Returns a read token; open {page}#id={diagram.entity_id}&token=<token> "
            "in your browser (no sign-in needed) and look at it. Do not POST it from your shell. The token lasts 15 minutes."
        ),
    )


async def diagram_tools(ctx, diagram) -> list:
    return [look_tool(ctx, diagram), strategy_tool('UpdateDiagram', name='update_diagram', bind=diagram.entity_id)]


@agent_view('diagrams.diagram', default_for=[DIAGRAM], tools=diagram_tools)
async def diagram(ctx, d) -> list:
    parent = await ctx.get(d.parent_id) if d.parent_id else None
    page = render_url(ctx)
    return [
        f"Diagram: {d.title}",
        f"Version {d.version}",
        f"In: {_ref(parent)}" if parent else "Personal: not inside a stack or folder.",
        "## Source",
        "Quote from inside the fence when editing; the fence lines are not part of the source.",
        f"```mermaid\n{d.source}\n```",
        "## Show it in a document",
        f"Put this id on a line of its own in the document's body, with `update_document`:\n{d.entity_id}",
        "## See it",
        "Call `look` for a read token, then open "
        + (f"{page}#id={d.entity_id}&token=<token>" if page else "/diagrams/render#id=<this id>&token=<token> on the web app")
        + " in your browser. After `update_diagram`, look again before calling it done.",
    ]
