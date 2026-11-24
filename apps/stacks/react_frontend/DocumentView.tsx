import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AccessPanel, OpenLink, SkeletonLines, StrategyError, defineView, entityPath, useAuth, useChildren, useEditable,
  useEntities, useEntity, useEntityQuery, useViewState, useWebSocketConsumer,
} from '@graphcore/react-kernel';

import { codePointOffset, resolve, utf16Index } from './anchors';
import { StacksStrategies } from './generated/strategies';
import { rehypeThreadMarks, withMarks } from './marks';
import {
  AppHeader, Button, COMMENT, DOCUMENT, Problem, STACK, errorText, kernel, nameOf, useStrategy,
  type CommentEntity, type DocumentEntity,
} from './shared';

type Mode = 'preview' | 'edit';
interface Quote { quote: string; start: number }

/** A document as a page of its own, with the app's header. */
function DocumentPage({ entityId }: { entityId?: string | null }) {
  const doc = useEntity(entityId, { suspend: true }) as DocumentEntity | null;
  if (!doc || doc.deleted || doc.forbidden) {
    return (
      <div className="flex h-full flex-col bg-canvas text-fg">
        <AppHeader />
        <p className="p-6 text-sm text-muted">This document was deleted, or it isn’t shared with you.</p>
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col bg-canvas text-fg">
      <AppHeader trail={[{ label: doc.title || 'Untitled' }]} />
      <div className="min-h-0 flex-1 overflow-y-auto"><DocumentPane entityId={doc.entity_id} /></div>
    </div>
  );
}

/** A document's title, path, body and threads: on its own page or in a stack's reading pane. */
export function DocumentPane({ entityId }: { entityId: string }) {
  const doc = useEntity(entityId, { suspend: true }) as DocumentEntity | null;
  const [state, update] = useViewState<{ mode: Mode; showResolved: boolean }>({ mode: 'preview', showResolved: false });
  const [sharing, setSharing] = useState(false);
  const [composing, setComposing] = useState<Quote | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const { sendStrategyRequest } = useWebSocketConsumer();
  const threadIds = useEntityQuery({ typeIds: [COMMENT], parentId: entityId, all: true, suspend: true }).ids;
  const threads = useEntities(threadIds) as CommentEntity[];
  if (!doc || doc.deleted || doc.forbidden) return <p className="p-6 text-sm text-muted">This document was deleted, or it isn’t shared with you.</p>;

  const shown = threads.filter((t) => t.anchor && (state.showResolved || !t.resolved));
  const resolvedCount = threads.filter((t) => t.resolved).length;

  return (
    <article className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-5 md:px-6">
      <Path entityId={doc.parent_id ?? null} />
      <div className="flex flex-wrap items-start gap-2">
        <Title doc={doc} />
        <div className="flex flex-wrap items-center gap-1.5">
          <div role="tablist" aria-label="Mode" className="flex rounded-control border border-line bg-surface p-0.5">
            {(['preview', 'edit'] as Mode[]).map((mode) => (
              <button key={mode} type="button" role="tab" aria-selected={state.mode === mode} onClick={() => void update({ mode })}
                className={`h-6.5 rounded-[4px] px-2.5 text-sm ${state.mode === mode ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:text-fg'}`}>
                {mode === 'preview' ? 'Read' : 'Edit'}
              </button>
            ))}
          </div>
          <Button onClick={() => setSharing(!sharing)} aria-expanded={sharing}>Share</Button>
        </div>
      </div>
      {sharing && (
        <div className="rounded-window border border-line bg-surface p-3">
          <AccessPanel entityId={doc.entity_id} sendStrategyRequest={sendStrategyRequest} />
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        {state.mode === 'edit'
          ? <Editor doc={doc} onQuote={setComposing} />
          : <Reading doc={doc} threads={shown} active={active} setActive={setActive} onQuote={setComposing} />}
        <Margin doc={doc} threads={shown} active={active} setActive={setActive} composing={composing}
          closeComposer={() => setComposing(null)} positioned={state.mode === 'preview'} />
      </div>
      <Detached doc={doc} threads={shown} />
      {resolvedCount > 0 && (
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={state.showResolved} onChange={(e) => void update({ showResolved: e.target.checked })} />
          Show resolved threads ({resolvedCount})
        </label>
      )}
    </article>
  );
}

/** The folders above a document; one the reader can't open shows as a gap, not a name. */
function Path({ entityId }: { entityId: string | null }) {
  const entity = useEntity(entityId);
  if (!entityId) return null;
  if (!entity || entity.forbidden || entity.deleted) {
    return <span className="text-xs text-muted" title="Not shared with you">…</span>;
  }
  return (
    <nav aria-label="Path" className="flex flex-wrap items-center gap-1 text-xs text-muted">
      {entity.entity_type_id !== STACK && <><Path entityId={entity.parent_id ?? null} /><span aria-hidden>/</span></>}
      <OpenLink to={entityPath(entity.entity_id)} className="hover:text-fg hover:underline">{nameOf(entity)}</OpenLink>
    </nav>
  );
}

function Title({ doc }: { doc: DocumentEntity }) {
  const [draft, setDraft] = useState<string | null>(null);
  const { run, error } = useStrategy();
  const save = async () => {
    const title = draft?.trim();
    setDraft(null);
    if (title && title !== doc.title) await run(StacksStrategies.updateDocument(doc.entity_id, { title }));
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <h1 className="text-lg font-semibold tracking-tight">
        {draft === null ? (
          <button type="button" onClick={() => setDraft(doc.title)} title="Rename" className="text-left hover:underline">{doc.title || 'Untitled'}</button>
        ) : (
          <input autoFocus aria-label="Title" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setDraft(null); }}
            className="w-full rounded-control border border-line bg-surface px-2 py-0.5 focus:border-fg focus:outline-none" />
        )}
      </h1>
      <span className="text-xs text-muted tabular-nums">Version {doc.version}</span>
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

// --- reading -------------------------------------------------------------

function Reading({ doc, threads, active, setActive, onQuote }: {
  doc: DocumentEntity; threads: CommentEntity[]; active: string | null; setActive: (id: string | null) => void;
  onQuote: (quote: Quote) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  const ranges = useMemo(() => threads.flatMap((t) => {
    const placed = t.anchor ? resolve(t.anchor, doc.body) : null;
    return placed ? [{ id: t.entity_id, start: placed.start, end: placed.end }] : [];
  }), [threads, doc.body]);
  const { source, ids } = useMemo(() => withMarks(doc.body, ranges), [doc.body, ranges]);
  const plugins = useMemo(() => [rehypeThreadMarks(ids)], [ids]);

  const quoteSelection = () => {
    const selection = window.getSelection();
    const text = selection?.toString() ?? '';
    if (!selection || !text.trim() || !ref.current?.contains(selection.anchorNode)) {
      setProblem('Select the passage you want to comment on first.');
      return;
    }
    const found: number[] = [];
    for (let at = doc.body.indexOf(text); at !== -1; at = doc.body.indexOf(text, at + 1)) found.push(at);
    if (found.length === 0) {
      setProblem('That selection crosses formatting, so it isn’t in the text exactly. Select within one paragraph, or comment from Edit.');
      return;
    }
    const near = Number((selection.anchorNode?.parentElement?.closest('[data-pos]') as HTMLElement | null)?.dataset.pos ?? 0);
    const at = found.reduce((best, f) => (Math.abs(f - near) < Math.abs(best - near) ? f : best), found[0]);
    setProblem('');
    onQuote({ quote: text, start: codePointOffset(doc.body, at) });
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        ref={ref}
        className="stacks-prose min-h-40 rounded-window border border-line bg-surface px-5 py-4"
        onClick={(e) => {
          const mark = (e.target as HTMLElement).closest('mark[data-threads]') as HTMLElement | null;
          setActive(mark ? mark.dataset.threads!.split(' ')[0] : null);
        }}
      >
        {doc.body.trim() ? (
          <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={plugins}
            components={{
              mark: ({ node: _node, ...props }) => {
                const threadsHere = String((props as Record<string, unknown>)['data-threads'] ?? '').split(' ');
                return <mark {...props} className={active && threadsHere.includes(active) ? 'stacks-mark-active' : undefined} />;
              },
            }}>
            {source}
          </Markdown>
        ) : (
          <p className="text-sm text-muted">This document is empty. Switch to Edit to write it.</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onMouseDown={(e) => e.preventDefault()} onClick={quoteSelection}>Comment on selection</Button>
        <Problem>{problem}</Problem>
      </div>
    </div>
  );
}

// --- editing -------------------------------------------------------------

export function Editor({ doc, onQuote }: { doc: DocumentEntity; onQuote: (quote: Quote) => void }) {
  const { value, edit, reset, base, stale, editing } = useEditable(doc, (d) => ({ body: (d as DocumentEntity).body ?? '' }));
  const { sendStrategyRequest } = useWebSocketConsumer();
  const [merging, setMerging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);

  const save = useCallback(async (against: number) => {
    setBusy(true); setProblem('');
    try {
      await sendStrategyRequest(StacksStrategies.updateDocument(doc.entity_id, { body: value.body, base_version: against }), { awaitResponse: true });
      reset();
      setMerging(false);
    } catch (error) {
      if (error instanceof StrategyError && error.code === 'conflict') setMerging(true);
      else setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }, [doc.entity_id, value.body, reset, sendStrategyRequest]);

  const quoteSelection = () => {
    const el = area.current;
    if (!el || el.selectionStart === el.selectionEnd) { setProblem('Select the passage you want to comment on first.'); return; }
    if (editing) { setProblem('Save your changes first: a comment quotes the saved text.'); return; }
    setProblem('');
    onQuote({ quote: doc.body.slice(el.selectionStart, el.selectionEnd), start: codePointOffset(doc.body, el.selectionStart) });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (editing) void save(base); }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {stale && !merging && (
        <p className="rounded-control bg-warn/13 px-2.5 py-1.5 text-sm text-warn">
          Someone saved a newer version while you were editing. When you save, you’ll see both to merge them.
        </p>
      )}
      <div className={merging ? 'grid gap-3 md:grid-cols-2' : ''}>
        <div className="flex flex-col gap-1">
          {merging && <span className="text-xs font-medium text-muted">Your text (version {base})</span>}
          <label htmlFor={`body-${doc.entity_id}`} className="sr-only">Body</label>
          <textarea
            id={`body-${doc.entity_id}`} ref={area} value={value.body} onKeyDown={onKeyDown}
            onChange={(e) => edit({ body: e.target.value })} spellCheck
            className="min-h-[60vh] w-full resize-y rounded-window border border-line bg-surface px-4 py-3 font-mono text-sm leading-6 text-fg focus:border-fg focus:outline-none"
          />
        </div>
        {merging && (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Saved by someone else (version {doc.version})</span>
            <pre className="min-h-[60vh] overflow-auto whitespace-pre-wrap rounded-window border border-line bg-surface-2 px-4 py-3 font-mono text-sm leading-6">{doc.body}</pre>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {merging ? (
          <>
            <span className="text-sm text-muted">Bring their changes into your text, then save it as the new version.</span>
            <Button kind="primary" disabled={busy} onClick={() => void save(doc.version)}>Save merged text</Button>
            <Button onClick={() => { reset(); setMerging(false); }}>Keep their version</Button>
          </>
        ) : (
          <>
            <Button kind="primary" disabled={busy || !editing} onClick={() => void save(base)}>{busy ? 'Saving…' : 'Save'}</Button>
            {editing && <Button onClick={reset}>Discard changes</Button>}
            <Button onMouseDown={(e) => e.preventDefault()} onClick={quoteSelection}>Comment on selection</Button>
          </>
        )}
        <Problem>{problem}</Problem>
      </div>
    </div>
  );
}

// --- threads -------------------------------------------------------------

function Margin({ doc, threads, active, setActive, composing, closeComposer, positioned }: {
  doc: DocumentEntity; threads: CommentEntity[]; active: string | null; setActive: (id: string | null) => void;
  composing: Quote | null; closeComposer: () => void; positioned: boolean;
}) {
  const column = useRef<HTMLDivElement>(null);
  const [tops, setTops] = useState<Record<string, number>>({});
  const placed = useMemo(() => threads
    .map((t) => ({ thread: t, at: t.anchor ? resolve(t.anchor, doc.body) : null }))
    .filter((p) => p.at)
    .sort((a, b) => a.at!.start - b.at!.start), [threads, doc.body]);

  useLayoutEffect(() => {
    const el = column.current;
    if (!el || !positioned) { setTops({}); return; }
    const layout = () => {
      const origin = el.getBoundingClientRect().top;
      const next: Record<string, number> = {};
      let floor = composing ? ((el.querySelector('[data-composer]') as HTMLElement | null)?.offsetHeight ?? 0) + 12 : 0;
      for (const { thread } of placed) {
        const mark = document.querySelector(`mark[data-threads~="${thread.entity_id}"]`);
        const card = el.querySelector(`[data-card="${thread.entity_id}"]`) as HTMLElement | null;
        const wanted = mark ? mark.getBoundingClientRect().top - origin : floor;
        const top = Math.max(wanted, floor);
        next[thread.entity_id] = top;
        floor = top + (card?.offsetHeight ?? 80) + 8;
      }
      setTops((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(el);
    el.querySelectorAll('[data-card]').forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [placed, positioned, composing, doc.body]);

  const height = Math.max(0, ...Object.entries(tops).map(([id, top]) =>
    top + ((column.current?.querySelector(`[data-card="${id}"]`) as HTMLElement | null)?.offsetHeight ?? 0)));

  return (
    <aside aria-label="Comments" ref={column} className="relative flex flex-col gap-2" style={positioned ? { minHeight: height } : undefined}>
      {composing && <Composer doc={doc} quote={composing} close={closeComposer} />}
      {placed.length === 0 && !composing && (
        <p className="text-sm text-muted">No comments. Select a passage and choose Comment on selection to start a thread.</p>
      )}
      {placed.map(({ thread }) => (
        <div key={thread.entity_id} data-card={thread.entity_id}
          className={positioned && tops[thread.entity_id] !== undefined ? 'lg:absolute lg:inset-x-0' : ''}
          style={positioned && tops[thread.entity_id] !== undefined ? { top: tops[thread.entity_id] } : undefined}>
          <ThreadCard thread={thread} active={active === thread.entity_id} onFocus={() => {
            setActive(thread.entity_id);
            document.querySelector(`mark[data-threads~="${thread.entity_id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }} />
        </div>
      ))}
    </aside>
  );
}

function Detached({ doc, threads }: { doc: DocumentEntity; threads: CommentEntity[] }) {
  const detached = threads.filter((t) => t.anchor && !resolve(t.anchor, doc.body));
  if (!detached.length) return null;
  return (
    <section aria-labelledby="detached-heading" className="flex flex-col gap-2 border-t border-line pt-4">
      <h2 id="detached-heading" className="text-sm font-semibold">Comments on text that has since changed ({detached.length})</h2>
      <p className="text-xs text-muted">The passages these threads quote are no longer in the document.</p>
      <div className="grid gap-2 md:grid-cols-2">
        {detached.map((t) => <ThreadCard key={t.entity_id} thread={t} active={false} onFocus={() => undefined} />)}
      </div>
    </section>
  );
}

function Composer({ doc, quote, close }: { doc: DocumentEntity; quote: Quote; close: () => void }) {
  const [body, setBody] = useState('');
  const { run, busy, error } = useStrategy();
  const post = async (e: React.FormEvent) => {
    e.preventDefault();
    const done = await run(StacksStrategies.createComment(doc.entity_id, {
      body: body.trim(), quote: quote.quote, start: quote.start, base_version: doc.version,
    }));
    if (done) close();
  };
  return (
    <form data-composer onSubmit={post} className="flex flex-col gap-2 rounded-window border border-fg bg-surface p-3 shadow-sm">
      <Quoted text={quote.quote} />
      <label htmlFor="new-comment" className="sr-only">Comment</label>
      <textarea id="new-comment" autoFocus rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Ask or suggest something"
        className="rounded-control border border-line bg-surface p-2 text-sm focus:border-fg focus:outline-none" />
      <div className="flex gap-1.5">
        <Button kind="primary" type="submit" disabled={busy || !body.trim()}>Comment</Button>
        <Button onClick={close}>Cancel</Button>
      </div>
      <Problem>{error && errorText(error)}</Problem>
    </form>
  );
}

function Quoted({ text }: { text: string }) {
  const short = text.length > 120 ? `${text.slice(0, 117)}…` : text;
  return <p className="line-clamp-2 text-xs italic text-muted">“{short}”</p>;
}

function Author({ id }: { id?: string | null }) {
  const person = useEntity(id ?? null);
  return <span className="text-xs font-semibold">{person?.display_name || 'Someone'}</span>;
}

function ThreadCard({ thread, active, onFocus }: { thread: CommentEntity; active: boolean; onFocus: () => void }) {
  const replies = useChildren(thread.entity_id, { types: [COMMENT] }) as CommentEntity[];
  const [reply, setReply] = useState('');
  const { run, busy, error } = useStrategy();
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(StacksStrategies.createComment(thread.entity_id, { body: reply.trim() }))) setReply('');
  };
  return (
    <div onClick={onFocus}
      className={`flex flex-col gap-2 rounded-window border bg-surface p-3 text-sm ${active ? 'border-fg shadow-sm' : 'border-line'} ${thread.resolved ? 'opacity-70' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        {thread.anchor && <Quoted text={thread.anchor.quote} />}
        <Button kind="ghost" className="h-6.5 shrink-0 px-2 text-xs" onClick={(e) => {
          e.stopPropagation();
          void run(StacksStrategies.updateComment(thread.entity_id, { resolved: !thread.resolved }));
        }}>{thread.resolved ? 'Reopen' : 'Resolve'}</Button>
      </div>
      <CommentBody comment={thread} />
      {replies.map((r) => <CommentBody key={r.entity_id} comment={r} reply />)}
      <form onSubmit={send} onClick={(e) => e.stopPropagation()} className="flex gap-1.5">
        <label htmlFor={`reply-${thread.entity_id}`} className="sr-only">Reply</label>
        <input id={`reply-${thread.entity_id}`} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply"
          className="h-7.5 min-w-0 flex-1 rounded-control border border-line bg-surface px-2 text-sm focus:border-fg focus:outline-none" />
        <Button kind="primary" type="submit" disabled={busy || !reply.trim()}>Reply</Button>
      </form>
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

function CommentBody({ comment, reply = false }: { comment: CommentEntity; reply?: boolean }) {
  const { principalEntityId: me } = useAuth();
  const [draft, setDraft] = useState<string | null>(null);
  const { run, error } = useStrategy();
  const mine = !!me && comment.owner === me;
  return (
    <div className={`group/comment flex flex-col gap-0.5 ${reply ? 'border-t border-line-soft pt-2' : ''}`} onClick={(e) => draft !== null && e.stopPropagation()}>
      <div className="flex items-center gap-2">
        <Author id={comment.owner} />
        <span className="flex-1" />
        {mine && draft === null && (
          <button type="button" className="hidden text-xs text-muted hover:text-fg group-hover/comment:inline focus:inline" onClick={(e) => { e.stopPropagation(); setDraft(comment.body); }}>Edit</button>
        )}
        <button type="button" className="hidden text-xs text-muted hover:text-bad group-hover/comment:inline focus:inline"
          onClick={(e) => { e.stopPropagation(); void run(kernel.remove(comment.entity_id)); }}>Delete</button>
      </div>
      {draft === null ? (
        <p className="whitespace-pre-wrap">{comment.body}</p>
      ) : (
        <form className="flex flex-col gap-1.5" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(StacksStrategies.updateComment(comment.entity_id, { body: draft.trim() }))) setDraft(null);
        }}>
          <textarea autoFocus rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Edit comment"
            className="rounded-control border border-line bg-surface p-2 text-sm focus:border-fg focus:outline-none" />
          <span className="flex gap-1.5">
            <Button kind="primary" type="submit" disabled={!draft.trim()}>Save</Button>
            <Button onClick={() => setDraft(null)}>Cancel</Button>
          </span>
        </form>
      )}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

export const DocumentView = defineView('stacks.document', DocumentPage, {
  defaultFor: [DOCUMENT],
  label: 'Document',
  fallback: <div className="mx-auto max-w-3xl p-6"><SkeletonLines count={12} /></div>,
});
