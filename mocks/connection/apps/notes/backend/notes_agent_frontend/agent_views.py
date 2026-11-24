"""Agent views of the notes app."""
from graphcore.agent_frontend import agent_view, strategy_tool

NOTE = 'notes.Note'


async def home_tools(ctx, entity=None) -> list:
    return [strategy_tool('CreateNote', takes_target=False, name='create_note')]


@agent_view('notes.home', tools=home_tools)
async def home(ctx) -> list:
    mine = await ctx.query(NOTE, where={'owner': ctx.principal.principal_entity_id})
    return ['## My notes', *([ctx.place(n.entity_id) for n in sorted(mine, key=lambda n: n.entity_id)] or ['None yet.'])]


async def note_tools(ctx, note) -> list:
    return [strategy_tool('UpdateNote', name='update', bind=note.entity_id)]


@agent_view('notes.note', default_for=[NOTE], tools=note_tools)
async def note(ctx, n) -> list:
    return [f"Note: {n.title}", n.body or '(empty)']
