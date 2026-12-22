import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { Link, useNavigate } from 'react-router-dom';
import {
  SkeletonLines, StrategyError, UserMenu, defineView, entityPath, useAuth, useChildren, useEditable, useEntities,
  useEntity, useEntityQuery, usePlacementContext, useViewState, useWebSocketConsumer,
} from '@graphcore/react-kernel';

import { MAX_QUOTE, codePointOffset, resolve } from './anchors';
import { StacksStrategies } from './generated/strategies';
import { REMARK_PLUGINS, link, paragraph, urlTransform } from './embed';
import { DocumentEmbed } from './handles';
import { rehypeThreadMarks, withMarks, type Range } from './marks';
import { spotInTextarea, spotOfRange, topOfRange } from './selection';
import { bodySpan } from './source';
import { LIMITS, PanelIcon, ResizeHandle, panelKeyLabel, shownWidth, useLayout, usePanelKey, useWidth } from './layout';
import { ReadAloudPlayer, SpeakerIcon, useReadAloud } from './readAloud';
import { ShareDialog } from './Share';
import { CopyIdButton } from './copy';
import {
  BackIcon, Button, COMMENT, CheckIcon, CommentIcon, DOCUMENT, DocIcon, IconButton, Problem, STACK, ShareIcon, errorText,
  kernel, nameOf, useStrategy, type CommentEntity, type DocumentEntity,
  LABEL, Sheet, TOUCH,
} from './shared';

type Mode = 'preview' | 'edit';
/** A passage someone selected to comment on: its text, its offset in code points, and where it sits on screen. */
export interface Quote { quote: string; start: number; top: number }
/** A selection: where its toolbar sits and, in the reading view, its DOM range to read aloud. */
interface Pending extends Quote { x: number; y: number; blocked?: string; range?: globalThis.Range }

const COMPOSING = 'composing';

/**
 * A document as a page of its own. Placed inside something else, such as an artifact that links to it, it has
 * no page bar: it is the document as a stack shows it, to read, edit and comment on. Another document embeds
 * it as `DocumentEmbed` instead.
 */
function DocumentPage({ entityId }: { entityId?: string | null }) {
  const doc = useEntity(entityId, { suspend: true }) as DocumentEntity | null;
  const navigate = useNavigate();
  const [placedIn] = usePlacementContext();
  const gone = !doc || doc.deleted || doc.forbidden;
  if (placedIn) return gone ? <EmbeddedDocument doc={null} /> : <div className="stacks-app text-fg"><DocumentPane entityId={doc.entity_id} /></div>;
  return (
    <div className="stacks-app flex h-full flex-col overflow-y-auto bg-canvas text-fg">
      <div className="flex items-center gap-2 px-2 pt-safe-or-2 sm:px-6 sm:pt-4">
        <IconButton label="Back" onClick={() => navigate(doc?.parent_id ? entityPath(doc.parent_id) : '/stacks')}><BackIcon /></IconButton>
        {!gone && <Path entityId={doc.parent_id ?? null} />}
        <span className="flex-1" />
        {/* The account is on the stacks' list; on a phone the path keeps the room. */}
        <span className="hidden sm:contents"><UserMenu /></span>
      </div>
      {gone
        ? <p className="p-6 text-sm text-muted">This document was deleted, or it isn’t shared with you.</p>
        : <DocumentPane entityId={doc.entity_id} />}
    </div>
  );
}

/** A document embedded in another: its title and body, with ids in it shown as links so embeds never nest. */
function EmbeddedDocument({ doc }: { doc: DocumentEntity | null }) {
  const links = useMemo(() => ({ p: paragraph(null), a: link(null) }), []);
  if (!doc) return <p className="rounded-control border border-dashed border-line px-3 py-2 text-sm text-muted">This document was deleted, or it isn’t shared with you.</p>;
  return (
    <section className="rounded-window border border-line bg-surface-2/60 px-5 py-4">
      <Link to={entityPath(doc.entity_id)} className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted hover:text-fg">
        <DocIcon />{doc.title || 'Untitled'}
      </Link>
      <div className="stacks-prose"><Markdown remarkPlugins={REMARK_PLUGINS} urlTransform={urlTransform} components={links}>{doc.body}</Markdown></div>
    </section>
  );
}

/** One visit to a document: whether it had no threads when it opened, and the reader's own choice since. */
export interface CommentsVisit { doc: string; startedEmpty: boolean; open: boolean | null }

/** Whether the comments column shows on a wide screen: the reader's choice, else hidden for a document that opened without threads, else the stored layout. */
export function commentsColumnOpen(visit: Pick<CommentsVisit, 'startedEmpty' | 'open'>, stored: boolean): boolean {
  return visit.open ?? (visit.startedEmpty ? false : stored);
}

/** A document's title, body and threads: on its own page or filling a stack's reading pane. */
export function DocumentPane({ entityId }: { entityId: string }) {
  const doc = useEntity(entityId, { suspend: true }) as DocumentEntity | null;
  const [state, update] = useViewState<{ mode: Mode; showResolved: boolean }>({ mode: 'preview', showResolved: false });
  const [sharing, setSharing] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [composing, setComposing] = useState<Quote | null>(null);
  const [active, setActive] = useState<string | null>(null);
  // Narrower than 640px (the pane's own width: a phone, or a small workspace window) the threads are in a sheet
  // over the document, opened from the bar or by tapping a passage. Wider, they are a column the reader can
  // resize and hide; the layout is the person's own (`layout.tsx`).
  const pane = useRef<HTMLElement>(null);
  const paneWidth = useWidth(pane);
  const narrow = paneWidth > 0 ? paneWidth < 640 : typeof window !== 'undefined' && window.innerWidth < 768;
  const [layout, setLayout] = useLayout();
  // The query suspends until it has loaded, so the count is right on the first render; the entities may come later.
  const threadIds = useEntityQuery({ typeIds: [COMMENT], parentId: entityId, all: true, suspend: true }).ids;
  const threads = useEntities(threadIds) as CommentEntity[];
  const [threadsOpen, setThreadsOpen] = useState(false);
  // A document with no threads opens with the column hidden, without changing the stored layout. Decided once per
  // visit, so threads arriving later don't move it; showing or hiding it by hand wins for the rest of the visit.
  // The pane is reused when a stack selects another document, so a new document starts a new visit.
  const [visit, setVisit] = useState<CommentsVisit>(() => ({ doc: entityId, startedEmpty: threadIds.length === 0, open: null }));
  if (visit.doc !== entityId) {
    setVisit({ doc: entityId, startedEmpty: threadIds.length === 0, open: null });
    setThreadsOpen(false);
    setComposing(null);
    setActive(null);
  }
  const columnOpen = !narrow && commentsColumnOpen(visit, layout.comments.open);
  const setColumn = (open: boolean) => {
    setVisit((now) => ({ ...now, open }));
    setLayout({ comments: { open } });
  };
  // The grid's room: the pane less its padding and the gap.
  const room = Math.max(0, (paneWidth || 1024) - 64 - 24);
  const commentsWidth = shownWidth('comments', layout.comments.width, room);
  useEffect(() => { if (narrow && active) setThreadsOpen(true); }, [narrow, active]);
  const toggleComments = () => (narrow ? setThreadsOpen((open) => !open) : setColumn(!columnOpen));
  usePanelKey('comments', toggleComments);
  // A passage clicked while the column is hidden brings it back, with its thread in focus.
  const focusThread = (id: string | null) => {
    setActive(id);
    if (id && !narrow && !columnOpen) setColumn(true);
  };
  const prose = useRef<HTMLDivElement>(null);
  const aloud = useReadAloud(prose);
  const { stop } = aloud;

  // The reading follows the rendered text, which only the Read mode shows.
  useEffect(() => { if (state.mode !== 'preview') stop(); }, [state.mode, stop]);

  useEffect(() => {
    if (!pending) return;
    const clear = () => setPending(null);
    const collapsed = () => { if (document.getSelection()?.isCollapsed && document.activeElement?.tagName !== 'TEXTAREA') clear(); };
    document.addEventListener('selectionchange', collapsed);
    window.addEventListener('scroll', clear, true);
    return () => { document.removeEventListener('selectionchange', collapsed); window.removeEventListener('scroll', clear, true); };
  }, [pending]);

  if (!doc || doc.deleted || doc.forbidden) return <p className="p-6 text-sm text-muted">This document was deleted, or it isn’t shared with you.</p>;
  const shown = threads.filter((t) => t.anchor && (state.showResolved || !t.resolved));
  const resolvedCount = threads.filter((t) => t.resolved).length;
  const startComment = () => {
    if (!pending || pending.blocked) return;
    if (!narrow && !columnOpen) setColumn(true);
    setComposing({ quote: pending.quote, start: pending.start, top: pending.top });
    setPending(null);
    document.getSelection()?.removeAllRanges();
  };

  const readSelection = (whole: boolean) => {
    if (!pending?.range) return;
    aloud.read({ range: pending.range, toEnd: whole });
    setPending(null);
    document.getSelection()?.removeAllRanges();
  };

  return (
    <article ref={pane} className={`@container flex w-full flex-col gap-5 px-3 pt-4 sm:px-6 sm:pt-6 @3xl:px-8 ${aloud.reading || aloud.error ? 'pb-[calc(6rem+env(safe-area-inset-bottom))]' : 'pb-safe-or-6 sm:pb-6'}`}>
      <div className="flex flex-wrap items-center gap-3">
        <Title doc={doc} />
        {/* The title's own actions, kept together when the bar wraps. */}
        <span className="flex shrink-0 items-center gap-3">
          <IconButton label="Share this document" onClick={() => setSharing(true)}><ShareIcon /></IconButton>
          <CopyIdButton entityId={doc.entity_id} typeId={DOCUMENT} />
          {state.mode === 'preview' && doc.body.trim() && (
            <IconButton label="Read aloud" aria-pressed={!!aloud.reading} disabled={aloud.opening}
              onClick={() => (aloud.reading ? stop() : aloud.read())} className={aloud.reading ? 'bg-surface-2 text-fg' : ''}>
              <SpeakerIcon />
            </IconButton>
          )}
        </span>
        <span className="flex-1" />
        <span className="font-mono text-[11px] text-muted tabular-nums">Version {doc.version}</span>
        {/* Shows that threads exist even while the column is hidden; it opens and closes it. */}
        <Button onClick={toggleComments} aria-label={`Comments, ${shown.length}`} aria-expanded={narrow ? threadsOpen : columnOpen}
          title={`${columnOpen ? 'Hide' : 'Show'} comments (${panelKeyLabel('comments')})`}
          className={columnOpen ? 'bg-surface-2' : ''}>
          {narrow ? <CommentIcon /> : <PanelIcon side="right" />}
          <span data-testid="comment-count" className={`rounded-full px-1.5 text-xs tabular-nums ${!columnOpen && shown.length ? 'bg-accent text-on-accent' : 'bg-surface-2'}`}>{shown.length}</span>
        </Button>
        {resolvedCount > 0 && (
          <button type="button" aria-pressed={state.showResolved} onClick={() => void update({ showResolved: !state.showResolved })}
            title={state.showResolved ? 'Hide resolved threads' : 'Show resolved threads'}
            className={`flex h-7.5 items-center gap-1.5 rounded-control border px-2.5 text-sm transition-colors touch:min-h-tap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${state.showResolved ? 'border-accent/40 bg-accent/10 text-fg' : 'border-line bg-surface text-muted hover:text-fg'}`}>
            <CheckIcon />Resolved
            <span className={`rounded-full px-1.5 text-xs tabular-nums ${state.showResolved ? 'bg-accent text-on-accent' : 'bg-surface-2'}`}>{resolvedCount}</span>
          </button>
        )}
        <div role="tablist" aria-label="Mode" className="flex rounded-control border border-line bg-surface p-0.5 shadow-xs">
          {(['preview', 'edit'] as Mode[]).map((mode) => (
            <button key={mode} type="button" role="tab" aria-selected={state.mode === mode}
              onClick={() => { setPending(null); void update({ mode }); }}
              className={`h-6.5 rounded-[4px] px-3 text-sm transition-colors touch:h-9.5 ${state.mode === mode ? 'bg-accent text-on-accent font-medium' : 'text-muted hover:text-fg'}`}>
              {mode === 'preview' ? 'Read' : 'Edit'}
            </button>
          ))}
        </div>
      </div>
      {sharing && <ShareDialog entityId={doc.entity_id} name={doc.title || 'Untitled'} onClose={() => setSharing(false)} />}
      <div className="grid items-start gap-6" style={{ gridTemplateColumns: columnOpen ? `minmax(0,1fr) ${commentsWidth}px` : 'minmax(0,1fr)' }}>
        <div className="flex min-w-0 flex-col">
          {state.mode === 'edit'
            ? <Editor doc={doc} onSelect={setPending} />
            : <Reading proseRef={prose} doc={doc} threads={shown} active={active} setActive={focusThread} composing={composing} onSelect={setPending} />}
          {/* Under the reading column, held at the bottom of the screen as the document scrolls. */}
          <ReadAloudPlayer reading={aloud.reading} error={aloud.error} prose={prose} onClose={stop} />
        </div>
        {columnOpen && (
          <div className="relative min-w-0 self-stretch">
            <ResizeHandle side="right" label="Resize comments" width={commentsWidth} min={LIMITS.comments.min}
              max={shownWidth('comments', LIMITS.comments.max, room)}
              onResize={(width, done) => setLayout({ comments: { width } }, { persist: done })} />
            <Margin doc={doc} threads={shown} active={active} setActive={setActive} composing={composing}
              closeComposer={() => setComposing(null)} positioned={state.mode === 'preview'} />
          </div>
        )}
      </div>
      {narrow && (threadsOpen || composing) && (
        <Sheet label="Comments" onClose={() => { setThreadsOpen(false); setComposing(null); setActive(null); }}>
          <Margin doc={doc} threads={shown} active={active} setActive={setActive} composing={composing}
            closeComposer={() => setComposing(null)} positioned={false} />
        </Sheet>
      )}
      {pending && (
        // With a mouse the toolbar sits over the selection; on a touch screen the system's own menu is there,
        // so it docks at the bottom of the screen instead.
        <div role="toolbar" aria-label="Selection" style={TOUCH.matches ? undefined : { left: pending.x, top: pending.y }}
          className={`stacks-app fixed z-40 flex items-center ${TOUCH.matches ? 'inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] justify-center [&_button]:min-h-tap [&>div]:h-tap' : '-translate-y-full pb-1.5'}`}>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={startComment} disabled={!!pending.blocked}
            className="flex h-7.5 items-center gap-1.5 rounded-control bg-accent px-2.5 text-sm font-medium text-on-accent shadow-lg disabled:cursor-default disabled:bg-fg disabled:text-on-fg disabled:opacity-90">
            <CommentIcon />{pending.blocked ?? 'Comment'}
          </button>
          {pending.range && (
            <div className="ml-1 flex h-7.5 items-center rounded-control bg-fg text-sm text-on-fg shadow-lg" aria-label="Read aloud" role="group">
              <span className="pl-2 opacity-70"><SpeakerIcon /></span>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => readSelection(false)}
                className="h-full rounded-control px-2.5 font-medium hover:bg-on-fg/15">Read</button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => readSelection(true)}
                className="h-full rounded-control px-2.5 font-medium hover:bg-on-fg/15">From here</button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

/** The folders above a document; one the reader can't open shows as a gap. */
function Path({ entityId }: { entityId: string | null }) {
  const entity = useEntity(entityId);
  if (!entityId) return null;
  if (!entity || entity.forbidden || entity.deleted) return <span className="text-sm text-muted" title="Not shared with you">…</span>;
  return (
    <nav aria-label="Path" className="flex min-w-0 flex-wrap items-center gap-1 text-sm text-muted">
      {entity.entity_type_id !== STACK && <><Path entityId={entity.parent_id ?? null} /><span aria-hidden>/</span></>}
      <Link to={entityPath(entity.entity_id)} className="truncate hover:text-fg hover:underline">{nameOf(entity)}</Link>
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
    <div className="flex min-w-0 flex-col gap-1">
      <h1 className="text-xl font-bold tracking-tight [overflow-wrap:anywhere]">
        {draft === null ? (
          <button type="button" onClick={() => setDraft(doc.title)} title="Rename" className="rounded-control px-1 -ml-1 text-left hover:bg-surface-2">
            {doc.title || 'Untitled'}
          </button>
        ) : (
          <input autoFocus aria-label="Title" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setDraft(null); }}
            className="w-full rounded-control border border-accent bg-surface px-2 py-0.5 focus:outline-none focus:ring-2 focus:ring-accent/20" />
        )}
      </h1>
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

// --- reading -------------------------------------------------------------

function Reading({ proseRef, doc, threads, active, setActive, composing, onSelect }: {
  proseRef: React.RefObject<HTMLDivElement | null>; doc: DocumentEntity; threads: CommentEntity[]; active: string | null; setActive: (id: string | null) => void;
  composing: Quote | null; onSelect: (pending: Pending | null) => void;
}) {
  const ref = proseRef;
  const ranges = useMemo(() => {
    const placed: Range[] = threads.flatMap((t) => {
      const at = t.anchor ? resolve(t.anchor, doc.body) : null;
      return at ? [{ id: t.entity_id, start: at.start, end: at.end }] : [];
    });
    if (composing) placed.push({ id: COMPOSING, start: composing.start, end: composing.start + Array.from(composing.quote).length });
    return placed;
  }, [threads, doc.body, composing]);
  const { source, ids } = useMemo(() => withMarks(doc.body, ranges), [doc.body, ranges]);
  const plugins = useMemo(() => [rehypeThreadMarks(ids, source)], [ids, source]);
  const embeds = useMemo(() => ({ p: paragraph(doc.entity_id), a: link(doc.entity_id) }), [doc.entity_id]);

  // A touch screen selects with a long press and handles, with no mouseup: follow the selection as it settles.
  const settle = useRef(() => {});
  useEffect(() => {
    if (!TOUCH.matches) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => { clearTimeout(timer); timer = setTimeout(() => settle.current(), 350); };
    document.addEventListener('selectionchange', changed);
    return () => { clearTimeout(timer); document.removeEventListener('selectionchange', changed); };
  }, []);

  const selected = () => {
    const selection = window.getSelection();
    const text = selection?.toString() ?? '';
    if (!selection || selection.isCollapsed || !text.trim() || !ref.current?.contains(selection.anchorNode)) return;
    const range = selection.getRangeAt(0).cloneRange();
    const spot = spotOfRange(range, ref.current);
    const place = { x: spot.left, y: spot.top, top: topOfRange(range), range };
    // The quote is the body between the selection's ends, Markdown and all (`source.ts`): any selection,
    // across formatting, paragraphs, list items and headings, is a passage the server finds exactly.
    const span = bodySpan(range, ref.current, doc.body);
    if (!span) {
      onSelect({ quote: text, start: 0, ...place, blocked: 'Select text in the document to comment' });
      return;
    }
    const quote = doc.body.slice(span[0], span[1]);
    const start = codePointOffset(doc.body, span[0]);
    if (Array.from(quote).length > MAX_QUOTE) {
      onSelect({ quote, start, ...place, blocked: 'Select less to comment' });
      return;
    }
    onSelect({ quote, start, ...place });
  };

  settle.current = selected;
  return (
    <div
      ref={ref}
      onMouseUp={() => setTimeout(selected)}
      onKeyUp={(e) => e.shiftKey && selected()}
      onClick={(e) => {
        const mark = (e.target as HTMLElement).closest('mark[data-threads]') as HTMLElement | null;
        setActive(mark ? mark.dataset.threads!.split(' ').find((id) => id !== COMPOSING) ?? null : null);
      }}
      className="stacks-prose min-h-48 min-w-0 rounded-window border border-line bg-surface px-4 py-5 shadow-xs sm:px-8 sm:py-7"
    >
      {doc.body.trim() ? (
        <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={plugins} urlTransform={urlTransform}
          components={{
            ...embeds,
            mark: ({ node: _node, ...props }) => {
              const here = String((props as Record<string, unknown>)['data-threads'] ?? '').split(' ');
              const lit = here.includes(COMPOSING) || (!!active && here.includes(active));
              return <mark {...props} className={lit ? 'stacks-mark-active' : undefined} />;
            },
          }}>
          {source}
        </Markdown>
      ) : (
        <p className="text-sm text-muted">This document is empty. Switch to Edit to write it.</p>
      )}
    </div>
  );
}

// --- editing -------------------------------------------------------------

export function Editor({ doc, onSelect }: { doc: DocumentEntity; onSelect: (pending: Pending | null) => void }) {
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

  const selected = () => {
    const el = area.current;
    if (!el || el.selectionStart === el.selectionEnd) { onSelect(null); return; }
    const quote = value.body.slice(el.selectionStart, el.selectionEnd);
    if (!quote.trim()) { onSelect(null); return; }
    const spot = spotInTextarea(el, el.selectionStart);
    onSelect({
      quote, start: codePointOffset(value.body, el.selectionStart), x: spot.left, y: spot.top, top: spot.top,
      blocked: editing ? 'Save your changes to comment' : undefined,
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (editing) void save(base); }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {stale && !merging && (
        <p className="rounded-control bg-warn/10 px-3 py-2 text-sm text-warn">
          Someone saved a newer version while you were editing. When you save, you’ll see both to merge them.
        </p>
      )}
      <div className={merging ? 'grid gap-3 md:grid-cols-2' : ''}>
        <div className="flex flex-col gap-1">
          {merging && <span className={`${LABEL} text-muted`}>Your text (version {base})</span>}
          <label htmlFor={`body-${doc.entity_id}`} className="sr-only">Body</label>
          <textarea
            id={`body-${doc.entity_id}`} ref={area} value={value.body} onKeyDown={onKeyDown} spellCheck
            onChange={(e) => { edit({ body: e.target.value }); onSelect(null); }}
            onMouseUp={() => selected()}
            onKeyUp={(e) => e.shiftKey && selected()}
            className="min-h-[65dvh] w-full resize-y rounded-window border border-line bg-surface px-4 py-5 font-mono sm:px-8 sm:py-7 text-sm leading-6 text-fg shadow-xs focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
          />
        </div>
        {merging && (
          <div className="flex flex-col gap-1">
            <span className={`${LABEL} text-muted`}>Saved by someone else (version {doc.version})</span>
            <pre className="min-h-[65dvh] overflow-auto whitespace-pre-wrap rounded-window border border-line bg-surface-2 px-4 py-5 sm:px-8 sm:py-7 font-mono text-sm leading-6">{doc.body}</pre>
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
            {!editing && <span className="text-xs text-muted">Select text to comment on it.</span>}
          </>
        )}
        <Problem>{problem}</Problem>
      </div>
    </div>
  );
}

// --- threads -------------------------------------------------------------

export function Margin({ doc, threads, active, setActive, composing, closeComposer, positioned }: {
  doc: DocumentEntity; threads: CommentEntity[]; active: string | null; setActive: (id: string | null) => void;
  composing: Quote | null; closeComposer: () => void; positioned: boolean;
}) {
  const column = useRef<HTMLDivElement>(null);
  const composerAt = useRef<{ quote: Quote; offset: number } | null>(null);
  const [tops, setTops] = useState<Record<string, number>>({});
  const placed = useMemo(() => threads
    .map((t) => ({ thread: t, at: t.anchor ? resolve(t.anchor, doc.body) : null }))
    .filter((p) => p.at)
    .sort((a, b) => a.at!.start - b.at!.start), [threads, doc.body]);
  const detached = useMemo(() => threads.filter((t) => t.anchor && !resolve(t.anchor, doc.body)), [threads, doc.body]);

  useLayoutEffect(() => {
    const el = column.current;
    if (!el || !positioned) { setTops({}); return; }
    if (composing && composerAt.current?.quote !== composing) {
      composerAt.current = { quote: composing, offset: composing.top - el.getBoundingClientRect().top };
    }
    const layout = () => {
      const origin = el.getBoundingClientRect().top;
      const markAt = (id: string) => {
        const mark = document.querySelector(`mark[data-threads~="${id}"]`);
        return mark ? mark.getBoundingClientRect().top - origin : null;
      };
      const items = placed.map(({ thread }) => ({ id: thread.entity_id, wanted: markAt(thread.entity_id) ?? 0 }));
      // The composer lines up with its passage's mark, as threads do, so it stays beside the selection however the
      // page scrolled or reflowed since (opening the column narrows the text); where the selection was on screen
      // is only a fallback.
      if (composing && composerAt.current) items.push({ id: COMPOSING, wanted: markAt(COMPOSING) ?? composerAt.current.offset });
      items.sort((a, b) => a.wanted - b.wanted);
      const next: Record<string, number> = {};
      let floor = 0;
      // Threads whose passage is gone stack below the rest.
      for (const thread of detached) items.push({ id: thread.entity_id, wanted: -Infinity });
      for (const item of items) {
        const card = el.querySelector(`[data-card="${item.id}"]`) as HTMLElement | null;
        const top = Math.max(item.wanted, floor);
        next[item.id] = top;
        floor = top + (card?.offsetHeight ?? 80) + 10;
      }
      setTops((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(el);
    el.querySelectorAll('[data-card]').forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [placed, detached, positioned, composing, doc.body]);

  const height = Math.max(0, ...Object.entries(tops).map(([id, top]) =>
    top + ((column.current?.querySelector(`[data-card="${id}"]`) as HTMLElement | null)?.offsetHeight ?? 0)));
  const place = (id: string) => (positioned && tops[id] !== undefined
    ? { className: 'absolute inset-x-0', style: { top: tops[id] } } : { className: '', style: undefined });

  return (
    <aside aria-label="Comments" ref={column} className="relative flex min-w-0 flex-col gap-2.5 min-h-(--margin-height)" style={positioned ? ({ '--margin-height': `${height}px` } as React.CSSProperties) : undefined}>
      {composing && (
        <div data-card={COMPOSING} {...place(COMPOSING)}><Composer doc={doc} quote={composing} close={closeComposer} /></div>
      )}
      {placed.length === 0 && detached.length === 0 && !composing && (
        <div className="flex flex-col items-center gap-2 rounded-window border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
          <span className="text-accent"><CommentIcon /></span>
          Select any passage to start a discussion about it.
        </div>
      )}
      {placed.map(({ thread }) => (
        <div key={thread.entity_id} data-card={thread.entity_id} {...place(thread.entity_id)}>
          <ThreadCard thread={thread} active={active === thread.entity_id} onFocus={() => {
            setActive(thread.entity_id);
            document.querySelector(`mark[data-threads~="${thread.entity_id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }} />
        </div>
      ))}
      {detached.map((thread) => (
        <div key={thread.entity_id} data-card={thread.entity_id} {...place(thread.entity_id)}>
          <ThreadCard thread={thread} detached active={active === thread.entity_id} onFocus={() => setActive(thread.entity_id)} />
        </div>
      ))}
    </aside>
  );
}

function Composer({ doc, quote, close }: { doc: DocumentEntity; quote: Quote; close: () => void }) {
  const [body, setBody] = useState('');
  const { run, busy, error } = useStrategy();
  // Focused without scrolling: the card mounts at the top of the column before the margin moves it beside its
  // passage, and `autoFocus` would scroll the page up to it there.
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { area.current?.focus({ preventScroll: true }); }, []);
  const post = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!body.trim()) return;
    const done = await run(StacksStrategies.createComment(doc.entity_id, {
      body: body.trim(), quote: quote.quote, start: quote.start, base_version: doc.version,
    }));
    if (done) close();
  };
  return (
    <form onSubmit={post} className="flex flex-col gap-2 rounded-window border border-accent bg-surface p-3 shadow-md ring-2 ring-accent/15">
      <Quoted text={quote.quote} />
      <label htmlFor="new-comment" className="sr-only">Comment</label>
      <textarea id="new-comment" ref={area} rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a comment"
        onKeyDown={(e) => { if (e.key === 'Escape') close(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void post(); }}
        className="resize-none rounded-control border border-line bg-surface p-2 text-sm focus:border-accent focus:outline-none" />
      <div className="flex items-center gap-1.5">
        <Button kind="primary" type="submit" disabled={busy || !body.trim()}>Comment</Button>
        <Button kind="ghost" onClick={close}>Cancel</Button>
      </div>
      <Problem>{error && errorText(error)}</Problem>
    </form>
  );
}

/** A quote as a reader sees it: without the Markdown that styles it. */
export const plain = (text: string): string =>
  text.replace(/(\*\*|__|~~|`|\*)/g, '').replace(/^[ \t]*(?:>[ \t]?)+/gm, '').replace(/^[ \t]*(?:#{1,6}|[-+]|\d{1,9}[.)])[ \t]+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

function Quoted({ text, gone = false }: { text: string; gone?: boolean }) {
  const clean = plain(text);
  const short = clean.length > 120 ? `${clean.slice(0, 117)}…` : clean;
  return <p className={`line-clamp-2 border-l-2 pl-2 text-xs text-muted ${gone ? 'border-line line-through decoration-muted/60' : 'border-accent/50'}`}>{short}</p>;
}

function Author({ id }: { id?: string | null }) {
  const person = useEntity(id ?? null);
  const name = person?.display_name || 'Someone';
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[10px] font-semibold uppercase text-accent">{name[0]}</span>
      <span className="truncate text-xs font-semibold">{name}</span>
    </span>
  );
}

function ThreadCard({ thread, active, onFocus, detached = false }: { thread: CommentEntity; active: boolean; onFocus: () => void; detached?: boolean }) {
  const replies = useChildren(thread.entity_id, { types: [COMMENT] }) as CommentEntity[];
  const [reply, setReply] = useState('');
  const { run, busy, error } = useStrategy();
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(StacksStrategies.createComment(thread.entity_id, { body: reply.trim() }))) setReply('');
  };
  return (
    <div onClick={onFocus}
      className={`flex cursor-default flex-col gap-2.5 rounded-window border bg-surface p-3 text-sm shadow-xs transition-shadow ${active ? 'border-accent shadow-md ring-2 ring-accent/15' : 'border-line hover:shadow-sm'} ${thread.resolved ? 'opacity-70' : ''}`}>
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {detached && <span className={`${LABEL} text-warn`}>Text changed</span>}
          {thread.anchor && <Quoted text={thread.anchor.quote} gone={detached} />}
        </div>
        <IconButton label={thread.resolved ? 'Reopen thread' : 'Resolve thread'} className={`-mr-1 -mt-1 ${thread.resolved ? 'text-good' : 'hover:text-good'}`}
          onClick={(e) => { e.stopPropagation(); void run(StacksStrategies.updateComment(thread.entity_id, { resolved: !thread.resolved })); }}>
          <CheckIcon />
        </IconButton>
      </div>
      <CommentBody comment={thread} />
      {replies.map((r) => <CommentBody key={r.entity_id} comment={r} reply />)}
      <form onSubmit={send} onClick={(e) => e.stopPropagation()} className="flex gap-1.5">
        <label htmlFor={`reply-${thread.entity_id}`} className="sr-only">Reply</label>
        <input id={`reply-${thread.entity_id}`} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply"
          className="h-7.5 min-w-0 flex-1 rounded-control border border-line bg-surface px-2 text-sm focus:border-accent focus:outline-none touch:min-h-tap" />
        {reply.trim() && <Button kind="primary" type="submit" disabled={busy}>Reply</Button>}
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
    <div className={`group/comment flex flex-col gap-1 ${reply ? 'border-t border-line-soft pt-2.5' : ''}`} onClick={(e) => draft !== null && e.stopPropagation()}>
      <div className="flex items-center gap-2">
        <Author id={comment.owner} />
        <span className="flex-1" />
        <span className="flex gap-2 opacity-0 transition-opacity group-hover/comment:opacity-100 group-focus-within/comment:opacity-100 touch:opacity-100 [&>button]:touch:min-h-tap [&>button]:touch:px-2">
          {mine && draft === null && (
            <button type="button" className="text-xs text-muted hover:text-fg" onClick={(e) => { e.stopPropagation(); setDraft(comment.body); }}>Edit</button>
          )}
          <button type="button" className="text-xs text-muted hover:text-bad"
            onClick={(e) => { e.stopPropagation(); void run(kernel.remove(comment.entity_id)); }}>Delete</button>
        </span>
      </div>
      {draft === null ? (
        <p className="whitespace-pre-wrap pl-6.5 leading-relaxed">{comment.body}</p>
      ) : (
        <form className="flex flex-col gap-1.5" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(StacksStrategies.updateComment(comment.entity_id, { body: draft.trim() }))) setDraft(null);
        }}>
          <textarea autoFocus rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Edit comment"
            className="rounded-control border border-line bg-surface p-2 text-sm focus:border-accent focus:outline-none" />
          <span className="flex gap-1.5">
            <Button kind="primary" type="submit" disabled={!draft.trim()}>Save</Button>
            <Button kind="ghost" onClick={() => setDraft(null)}>Cancel</Button>
          </span>
        </form>
      )}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

function DocumentInDocument({ entityId }: { entityId?: string | null }) {
  const doc = useEntity(entityId, { suspend: true }) as DocumentEntity | null;
  return <EmbeddedDocument doc={!doc || doc.deleted || doc.forbidden ? null : doc} />;
}

export const DocumentView = defineView('stacks.document', DocumentPage, {
  for: { default: [DOCUMENT] },
  label: 'Document',
  fallback: <div className="p-8"><SkeletonLines count={12} /></div>,
});

export const DocumentEmbedView = defineView(DocumentEmbed, DocumentInDocument, {
  label: 'Embedded document',
  fallback: <SkeletonLines count={4} />,
});
