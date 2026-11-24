from notes.entities.note import Note
from notes.models import NoteModel


def configure(entities) -> None:
    entities.bind_storage(Note, NoteModel)
