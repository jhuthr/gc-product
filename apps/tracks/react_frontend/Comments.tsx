// Comment threads on a work item or an artifact: threads, replies, resolve, edit and delete.
import { useEffect, useRef, useState } from 'react';
import { useAuth, useEntities, useEntityQuery, useViewState } from '@graphcore/react-kernel';

import { Avatar, When, useAct, usePersonName } from './data';
import { TracksStrategies } from './generated/strategies';
import { COMMENT, inOrder, plural, usable, type CommentEntity } from './model';
import { DeleteDialog } from './parts';
import { Button, CheckIcon, ChevronIcon, DotsIcon, Markdown, Menu, PencilIcon, TextArea, TrashIcon, UndoIcon } from './ui';

function useComments(parentId: string, suspend = false): CommentEntity[] {
  const { ids } = useEntityQuery({ typeIds: [COMMENT], parentId, all: true, suspend });
  return inOrder(useEntities(ids).filter(usable) as CommentEntity[]).filter((comment) => comment.parent_id === parentId);
}

/** What is being typed, kept as view state so it is still there when the person comes back. */
function useDraft(): [string, (text: string) => void] {
  const [state, update] = useViewState<{ draft: string }>({ draft: '' });
  const [text, setText] = useState(state.draft);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const set = (next: string) => {
    setText(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void update({ draft: next || null }), 600);
  };
  return [text, set];
}

/** A box that posts on its button or Cmd/Ctrl+Enter. */
function Composer({ value, onChange, onSubmit, onCancel, busy, label, submit, autoFocus = false }: {
  value: string; onChange: (text: string) => void; onSubmit: () => void; onCancel?: () => void; busy: boolean;
  label: string; submit: string; autoFocus?: boolean;
}) {
  const send = () => { if (value.trim() && !busy) onSubmit(); };
  return (
    <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex min-w-0 flex-1 flex-col gap-2">
      <TextArea aria-label={label} placeholder={label} value={value} autoFocus={autoFocus} minRows={2} maxRows={12}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
          if (e.key === 'Escape' && onCancel) { e.preventDefault(); onCancel(); }
        }} />
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-muted">Markdown works. Ctrl+Enter to send.</span>
        {onCancel && <Button size="sm" kind="ghost" onClick={onCancel}>Cancel</Button>}
        <Button size="sm" kind="primary" type="submit" disabled={busy || !value.trim()}>{submit}</Button>
      </div>
    </form>
  );
}

function CommentBody({ comment, me, isThread, replies = 0, onResolve }: {
  comment: CommentEntity; me: string | null; isThread: boolean; replies?: number; onResolve?: () => void;
}) {
  const { act, busy } = useAct();
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const author = usePersonName(comment.owner, me);
  const mine = !!me && comment.owner === me;
  const save = async () => {
    if (editing === null) return;
    if (editing.trim() === comment.body) { setEditing(null); return; }
    if (await act(TracksStrategies.editComment(comment.entity_id, { body: editing.trim() }))) setEditing(null);
  };
  return (
    <div className="group/comment flex min-w-0 gap-2.5">
      <Avatar id={comment.owner} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-h-7 items-center gap-2 text-xs text-muted">
          <span className="truncate text-sm font-semibold text-fg">{author}</span>
          <When at={comment.posted_at} />
          {comment.edited && <span>edited</span>}
          <span className="flex-1" />
          <Menu label={`More for ${author}’s comment`} icon={<DotsIcon />} items={[
            ...(isThread && onResolve ? [{ label: 'Resolve thread', icon: <CheckIcon />, onSelect: onResolve }] : []),
            ...(mine ? [{ label: 'Edit', icon: <PencilIcon />, onSelect: () => setEditing(comment.body) }] : []),
            { label: isThread ? 'Delete thread' : 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDeleting(true) },
          ]} />
        </div>
        {editing === null ? <Markdown>{comment.body}</Markdown> : (
          <Composer value={editing} onChange={setEditing} onSubmit={save} onCancel={() => setEditing(null)} busy={busy}
            label="Edit comment" submit="Save" autoFocus />
        )}
      </div>
      {deleting && (
        <DeleteDialog ids={[comment.entity_id]} onClose={() => setDeleting(false)}
          title={isThread ? 'Delete this thread?' : `Delete ${mine ? 'your' : `${author}’s`} reply?`}
          what={isThread
            ? (replies ? `${mine ? 'your' : `${author}’s`} comment and the ${plural(replies, 'reply', 'replies')} to it` : `${mine ? 'your' : `${author}’s`} comment`)
            : 'the reply'} />
      )}
    </div>
  );
}

function Thread({ thread, me }: { thread: CommentEntity; me: string | null }) {
  const replies = useComments(thread.entity_id);
  const { act, busy } = useAct();
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const resolver = usePersonName(thread.resolved_by, me);
  const author = usePersonName(thread.owner, me);
  const setResolved = (resolved: boolean) => void act(TracksStrategies.editComment(thread.entity_id, { resolved }));
  const send = async () => {
    if (await act(TracksStrategies.addComment(thread.entity_id, { body: (reply ?? '').trim() }))) setReply(null);
  };

  if (thread.resolved && !open) {
    return (
      <li className="flex items-center gap-2 rounded-window border border-line-soft bg-surface-2/50 px-3 py-1.5 text-sm text-muted">
        <span className="text-good"><CheckIcon /></span>
        <button type="button" onClick={() => setOpen(true)} aria-expanded={false}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-control text-left outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
          <span className="truncate">{resolver === 'You' ? 'You' : resolver} resolved {author === 'You' ? 'your' : `${author}’s`} thread</span>
          <span className="shrink-0 text-xs">· {plural(replies.length, 'reply', 'replies')}</span>
          <ChevronIcon />
        </button>
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-3 rounded-window border border-line bg-surface p-3">
      {thread.resolved && (
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="text-good"><CheckIcon /></span><span className="flex-1">Resolved by {resolver}</span>
          <Button size="sm" kind="ghost" onClick={() => setResolved(false)}><UndoIcon />Reopen</Button>
          <Button size="sm" kind="ghost" onClick={() => setOpen(false)}>Collapse</Button>
        </div>
      )}
      <CommentBody comment={thread} me={me} isThread replies={replies.length} onResolve={thread.resolved ? undefined : () => setResolved(true)} />
      {replies.length > 0 && (
        <ul className="ml-3.5 flex flex-col gap-3 border-l border-line pl-5" aria-label="Replies">
          {replies.map((comment) => <li key={comment.entity_id}><CommentBody comment={comment} me={me} isThread={false} /></li>)}
        </ul>
      )}
      {reply === null ? (
        <div className="ml-9.5 flex gap-2">
          <Button size="sm" onClick={() => setReply('')}>Reply</Button>
          {!thread.resolved && <Button size="sm" kind="ghost" onClick={() => setResolved(true)}><CheckIcon />Resolve</Button>}
        </div>
      ) : (
        <div className="ml-9.5 flex">
          <Composer value={reply} onChange={setReply} onSubmit={send} onCancel={() => setReply(null)} busy={busy} label="Reply" submit="Reply" autoFocus />
        </div>
      )}
    </li>
  );
}

/**
 * The threads on a work item or an artifact. `order` is "written" for a work item's Activity (oldest first,
 * resolved threads collapsed in place) and "open-first" for an artifact (open threads, then resolved ones).
 */
export function Threads({ subjectId, order = 'written', empty }: { subjectId: string; order?: 'written' | 'open-first'; empty: string }) {
  const { principalEntityId: me } = useAuth();
  const all = useComments(subjectId, true);
  const threads = order === 'open-first' ? [...all.filter((t) => !t.resolved), ...all.filter((t) => t.resolved)] : all;
  const [draft, setDraft] = useDraft();
  const { act, busy } = useAct();
  const post = async () => {
    if (await act(TracksStrategies.addComment(subjectId, { body: draft.trim() }))) setDraft('');
  };
  return (
    <div className="flex flex-col gap-3">
      {threads.length === 0
        ? <p className="rounded-window border border-dashed border-line px-3 py-4 text-center text-sm text-muted">{empty}</p>
        : <ul className="flex flex-col gap-3" aria-label="Comment threads">{threads.map((thread) => <Thread key={thread.entity_id} thread={thread} me={me ?? null} />)}</ul>}
      <div className="flex gap-2.5">
        <Avatar id={me} />
        <Composer value={draft} onChange={setDraft} onSubmit={post} busy={busy} label="Add a comment" submit="Comment" />
      </div>
    </div>
  );
}

export const openThreads = (threads: CommentEntity[]): number => threads.filter((thread) => !thread.resolved).length;
