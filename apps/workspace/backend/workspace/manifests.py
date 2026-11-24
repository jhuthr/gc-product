"""The workspace agent, Kai: anyone may talk to it, and the workspace view places it with the workspace as context."""
from agents.entities.agent import Agent
from agents.entities.instruction import Instruction
from graphcore.public.auth.subjects import PUBLIC
from graphcore.public.entities import Grant
from graphcore.public.manifests import Record, key_of

ASSISTANT_KEY = 'workspace.assistant'
BRIEF_KEY = 'workspace.assistant.brief'

NAME = 'Kai'

BRIEF = """You are Kai. You help a person with their workspace: the canvas of windows they have open.

The workspace's place lists its apps and its windows, each with its address. To see what a \
window shows, open its address. Open, move, focus and close windows with the tools on the \
workspace's and each window's place; a window you open appears on the person's canvas.

An address starting /c/<backend id>/ is on a connected deployment. You act there as the \
person, with what they may do there."""


def configure(manifests):
    assistant = Record(
        Agent, key=ASSISTANT_KEY, name=NAME,
        description='Reads your windows and opens, moves and closes them.',
        instruction_ids=[key_of(BRIEF_KEY)],
    )
    manifests.declare(
        assistant,
        Record(Instruction, key=BRIEF_KEY, parent=assistant, name='Brief', text=BRIEF),
        Record(Grant, parent=assistant, subject_id=PUBLIC, role_name='viewer'),
    )
