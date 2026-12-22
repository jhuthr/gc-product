import { useState } from 'react';
import {
  OpenLink,
  UserMenu,
  defineView,
  entityPath,
  equal,
  useAuth,
  useEntities,
  useEntity,
  useEntityQuery,
  useHost,
  useWebSocketConsumer,
  type Entity,
} from '@graphcore/react-kernel';
import { NotesStrategies } from './generated/strategies';

type Note = Entity & { title: string; body: string };

function NotesHome() {
  const { principalEntityId: me } = useAuth();
  const { sendStrategyRequest } = useWebSocketConsumer();
  const { hosted } = useHost();
  const [title, setTitle] = useState('');
  const { ids } = useEntityQuery({ typeIds: ['notes.Note'], where: equal('owner', me), all: true, enabled: !!me });
  const notes = useEntities(ids) as Note[];

  return (
    <div className="mx-auto max-w-xl space-y-4 p-6">
      <header className="flex items-center gap-3">
        <h1 className="flex-1 text-2xl font-semibold">Notes</h1>
        <UserMenu />
      </header>
      <p className="text-sm text-gray-500" data-testid="hosted">{hosted ? 'In a workspace' : 'On its own'}</p>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim()) return;
          void sendStrategyRequest(NotesStrategies.createNote(null, { title: title.trim() }), { awaitResponse: true });
          setTitle('');
        }}
      >
        <input aria-label="New note title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className="flex-1 rounded border px-2 py-1" />
        <button type="submit" className="rounded bg-gray-900 px-3 py-1 text-white">Add</button>
      </form>
      <ul className="divide-y">
        {notes.map((note) => (
          <li key={note.entity_id} className="flex items-center gap-2 py-2" data-testid="note">
            <OpenLink to={entityPath(note.entity_id)} className="flex-1 text-blue-600 hover:underline">{note.title}</OpenLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NoteAlone({ entityId }: { entityId?: string | null }) {
  const note = useEntity(entityId) as Note | null;
  if (!note) return null;
  return (
    <div className="mx-auto max-w-xl space-y-2 p-6">
      <h1 className="text-2xl font-semibold" data-testid="note-title">{note.title}</h1>
      <p className="whitespace-pre-wrap text-gray-700">{note.body}</p>
    </div>
  );
}

export const NotesHomeView = defineView('notes.home', NotesHome, { entry: true, label: 'Notes' });
export const NoteView = defineView('notes.note', NoteAlone, { for: { default: ['notes.Note'] } });
