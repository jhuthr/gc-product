// A project's settings: its details, its own types and statuses beside the built-in ones, and who can open it.
import { useState } from 'react';
import { AccessPanel, useHost, useWebSocketConsumer, type Entity } from '@graphcore/react-kernel';

import { ArtifactTypeBadge, SWATCH, StatusBadge, TINT, TypeBadge, kernel, useAct, useVocabulary, type Vocabulary } from './data';
import { TracksStrategies } from './generated/strategies';
import { useBoards } from './items';
import {
  TYPE_COLORS, plural, slugify, type ArtifactTypeEntity, type CustomField, type ProjectEntity, type StatusEntity, type TypeColor,
  type WorkItemTypeEntity,
} from './model';
import { DeleteDialog } from './parts';
import {
  Button, CheckIcon, ChevronIcon, FOCUS, Field, IconButton, Modal, PencilIcon, Pill, PlusIcon, Problem, TYPE_ICONS, TextArea, TextInput,
  TrashIcon, TypeGlyph, XIcon, errorText, useToast,
} from './ui';

type Kind = 'type' | 'artifact' | 'status';
type Editing = { kind: Kind; entry: Entity | null } | null;

export function Settings({ project }: { project: ProjectEntity }) {
  const vocabulary = useVocabulary(project.entity_id);
  const [editing, setEditing] = useState<Editing>(null);
  const [created, setCreated] = useState<{ slug: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { sendStrategyRequest } = useWebSocketConsumer();
  const host = useHost();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-3 py-5 sm:px-4">
        <Section title="Details"><Details project={project} /></Section>

        <Section title="Work item types" hint="What a work item can be. A level says where a type usually sits: 1 at the top, larger numbers inside."
          action={<Button size="sm" onClick={() => setEditing({ kind: 'type', entry: null })}><PlusIcon />New type</Button>}>
          <Entries entries={vocabulary.types} vocabulary={vocabulary} onEdit={(entry) => setEditing({ kind: 'type', entry })} remove={TracksStrategies.deleteType}
            what="work item type" blocking="no work item has it and no board shows it"
            row={(type: WorkItemTypeEntity) => <>
              <TypeBadge slug={type.slug} vocabulary={vocabulary} />
              <span className="text-xs text-muted">Level {type.level}</span>
              {type.custom_fields?.length > 0 && <span className="truncate text-xs text-muted">{type.custom_fields.map((field) => field.label).join(', ')}</span>}
            </>} />
        </Section>

        <Section title="Artifact types" hint="What can be attached to a work item for review."
          action={<Button size="sm" onClick={() => setEditing({ kind: 'artifact', entry: null })}><PlusIcon />New artifact type</Button>}>
          <Entries entries={vocabulary.artifactTypes} vocabulary={vocabulary} onEdit={(entry) => setEditing({ kind: 'artifact', entry })} remove={TracksStrategies.deleteType}
            what="artifact type" blocking="no artifact has it"
            row={(type: ArtifactTypeEntity) => <ArtifactTypeBadge slug={type.slug} vocabulary={vocabulary} />} />
        </Section>

        <Section title="Statuses" hint="The states a work item moves through, in the order controls list them."
          action={<Button size="sm" onClick={() => setEditing({ kind: 'status', entry: null })}><PlusIcon />New status</Button>}>
          <Entries entries={vocabulary.statuses} vocabulary={vocabulary} onEdit={(entry) => setEditing({ kind: 'status', entry })} remove={TracksStrategies.deleteStatus}
            what="status" blocking="no work item has it and no board has it as a column"
            row={(status: StatusEntity) => <StatusBadge slug={status.slug} vocabulary={vocabulary} />} />
        </Section>

        <Section title="Sharing" hint="A role on the project reaches everything in it.">
          <div className="rounded-window border border-line bg-surface p-3"><AccessPanel entityId={project.entity_id} sendStrategyRequest={sendStrategyRequest} /></div>
        </Section>

        <Section title="Delete project">
          <div className="flex flex-wrap items-center gap-3 rounded-window border border-bad/30 bg-surface p-3">
            <p className="min-w-0 flex-1 basis-60 text-sm text-muted">Deletes the project with every work item, board, artifact and comment in it. This can’t be undone.</p>
            <Button kind="danger" onClick={() => setDeleting(true)}><TrashIcon />Delete project</Button>
          </div>
        </Section>
      </div>
      {editing && (
        <EntryDialog kind={editing.kind} entry={editing.entry} projectId={project.entity_id} onClose={() => setEditing(null)}
          onCreated={(slug, name) => { if (editing.kind === 'status') setCreated({ slug, name }); }} />
      )}
      {created && <AddToBoards projectId={project.entity_id} status={created} onClose={() => setCreated(null)} />}
      {deleting && (
        <DeleteDialog ids={[project.entity_id]} title={`Delete “${project.name}”?`} onClose={() => setDeleting(false)} onDeleted={() => void host.open('/tracks')}
          what="the project with every work item, board, artifact and comment in it" />
      )}
    </div>
  );
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="text-sm font-semibold">{title}</h2>
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Details({ project }: { project: ProjectEntity }) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const { act, busy } = useAct();
  const toast = useToast();
  const changed = name.trim() !== project.name || description.trim() !== (project.description ?? '');
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await act(TracksStrategies.updateProject(project.entity_id, { name: name.trim(), description: description.trim() }))) toast.say('Saved');
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-3 rounded-window border border-line bg-surface p-3">
      <Field label="Name" htmlFor="project-name">
        <TextInput id="project-name" required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Description" htmlFor="project-description">
        <TextArea id="project-description" minRows={2} maxRows={8} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        {changed && <Button onClick={() => { setName(project.name); setDescription(project.description ?? ''); }}>Discard</Button>}
        <Button kind="primary" type="submit" disabled={busy || !changed || !name.trim()}>Save</Button>
      </div>
    </form>
  );
}

/**
 * The built-in entries, which are shown and not edited, then the project's own, which are. Deleting one asks
 * first; the server refuses while anything still names it and says what to change.
 */
function Entries<T extends Entity & { slug: string; name: string }>({ entries, vocabulary, row, onEdit, remove, what, blocking }: {
  entries: T[]; vocabulary: Vocabulary; row: (entry: T) => React.ReactNode; onEdit: (entry: T) => void;
  remove: (id: string) => { strategy_name: string; target_entity_id: string | null; param_config: Record<string, unknown> };
  what: string; blocking: string;
}) {
  const { act, busy } = useAct();
  const [deleting, setDeleting] = useState<T | null>(null);
  const own = entries.filter((entry) => !vocabulary.isBuiltIn(entry));
  const swap = (entry: T, by: number) => {
    const other = own[own.indexOf(entry) + by];
    if (other) void act(by < 0 ? kernel.before(entry.entity_id, other.entity_id) : kernel.after(entry.entity_id, other.entity_id));
  };
  return (
    <>
    <ul className="rounded-window border border-line bg-surface">
      {entries.map((entry) => {
        const builtIn = vocabulary.isBuiltIn(entry);
        const at = own.indexOf(entry);
        return (
          <li key={entry.entity_id} className="flex min-h-10 items-center gap-2 border-b border-line-soft px-3 py-1 last:border-b-0">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">{row(entry)}</div>
            <code className="shrink-0 font-mono text-xs text-muted max-sm:hidden">{entry.slug}</code>
            {builtIn ? <Pill title="Built in: every project has it, and it isn’t edited here">Built-in</Pill> : (
              <span className="flex shrink-0">
                <IconButton label={`Move ${entry.name} up`} disabled={busy || at === 0} onClick={() => swap(entry, -1)} className="-rotate-90"><ChevronIcon /></IconButton>
                <IconButton label={`Move ${entry.name} down`} disabled={busy || at === own.length - 1} onClick={() => swap(entry, 1)} className="rotate-90"><ChevronIcon /></IconButton>
                <IconButton label={`Edit ${entry.name}`} onClick={() => onEdit(entry)}><PencilIcon /></IconButton>
                <IconButton label={`Delete ${entry.name}`} disabled={busy} onClick={() => setDeleting(entry)}><TrashIcon /></IconButton>
              </span>
            )}
          </li>
        );
      })}
    </ul>
    {deleting && (
      <DeleteDialog ids={[deleting.entity_id]} request={remove} title={`Delete “${deleting.name}”?`} onClose={() => setDeleting(null)}
        what={`the ${what} “${deleting.name}” (${deleting.slug}) from this project. It can only go once ${blocking}`} />
    )}
    </>
  );
}

const WORDS: Record<Kind, { one: string; example: string }> = {
  type: { one: 'work item type', example: 'Such as Spike' },
  artifact: { one: 'artifact type', example: 'Such as Design' },
  status: { one: 'status', example: 'Such as In QA' },
};

function EntryDialog({ kind, entry, projectId, onClose, onCreated }: {
  kind: Kind; entry: Entity | null; projectId: string; onClose: () => void; onCreated: (slug: string, name: string) => void;
}) {
  const type = entry as WorkItemTypeEntity | null;
  const [name, setName] = useState((entry?.name as string) ?? '');
  const [slug, setSlug] = useState<string | null>(null);
  const [level, setLevel] = useState(type?.level ?? 3);
  const [icon, setIcon] = useState((entry?.icon as string) || (kind === 'type' ? 'square' : 'doc'));
  const [color, setColor] = useState<TypeColor>(type?.color ?? 'none');
  const [fields, setFields] = useState<CustomField[]>(type?.custom_fields ?? []);
  const [field, setField] = useState('');
  const [problem, setProblem] = useState<unknown>(null);
  const { attempt, busy } = useAct();
  const finalSlug = entry ? (entry.slug as string) : (slug ?? slugify(name));
  const addField = () => {
    const label = field.trim();
    const fieldName = slugify(label);
    if (!label || !fieldName || fields.some((f) => f.name === fieldName)) return;
    setFields([...fields, { name: fieldName, label }]); setField('');
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const id = entry?.entity_id ?? projectId;
    const common = { name: name.trim() };
    try {
      if (kind === 'type') {
        const params = { ...common, level, icon, color, custom_fields: fields };
        await attempt(entry ? TracksStrategies.updateWorkItemType(id, params) : TracksStrategies.createWorkItemType(id, { slug: finalSlug, ...params }));
      } else if (kind === 'artifact') {
        await attempt(entry ? TracksStrategies.updateArtifactType(id, { ...common, icon }) : TracksStrategies.createArtifactType(id, { slug: finalSlug, ...common, icon }));
      } else {
        await attempt(entry ? TracksStrategies.updateStatus(id, common) : TracksStrategies.createStatus(id, { slug: finalSlug, ...common }));
      }
      onClose();
      if (!entry) onCreated(finalSlug, name.trim());
    } catch (error) {
      setProblem(error);
    }
  };
  return (
    <Modal title={entry ? `Edit ${WORDS[kind].one}` : `New ${WORDS[kind].one}`} onClose={onClose} width="max-w-md">
      <form onSubmit={save} className="flex flex-col gap-3">
        <Field label="Name" htmlFor="entry-name">
          <TextInput id="entry-name" autoFocus required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} placeholder={WORDS[kind].example} />
        </Field>
        <Field label="Identifier" htmlFor="entry-slug"
          hint={entry ? 'Items name it by this, so it never changes.' : 'Lowercase letters, digits and _. Items name it by this, and it can’t change later.'}>
          <TextInput id="entry-slug" disabled={!!entry} required pattern="[a-z][a-z0-9_]*" maxLength={32} value={finalSlug}
            onChange={(e) => setSlug(e.target.value)} className="font-mono" />
        </Field>
        {kind === 'type' && (
          <>
            <Field label="Level" htmlFor="entry-level" hint="1 is the top of the outline, such as an epic. New items inside suggest the next level down.">
              <TextInput id="entry-level" type="number" min={1} max={9} required value={level} onChange={(e) => setLevel(Number(e.target.value) || 1)} className="w-20" />
            </Field>
            <Field label="Colour">
              <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5">
                {TYPE_COLORS.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={color === value} aria-label={value === 'none' ? 'No colour' : value} title={value === 'none' ? 'No colour' : value}
                    onClick={() => setColor(value)}
                    className={`flex size-7 items-center justify-center rounded-full border ${color === value ? 'border-fg' : 'border-transparent'} ${FOCUS}`}>
                    <span className={`flex size-5 items-center justify-center rounded-full text-on-app ${value === 'none' ? 'border border-line bg-surface-2' : SWATCH[value]}`}>
                      {color === value && value !== 'none' && <CheckIcon />}
                    </span>
                  </button>
                ))}
              </div>
            </Field>
          </>
        )}
        {kind !== 'status' && (
          <Field label="Icon">
            <div role="radiogroup" aria-label="Icon" className="flex flex-wrap gap-1.5">
              {TYPE_ICONS.map((value) => (
                <button key={value} type="button" role="radio" aria-checked={icon === value} aria-label={value} title={value} onClick={() => setIcon(value)}
                  className={`flex size-7 items-center justify-center rounded-control border ${icon === value ? 'border-accent' : 'border-line'} ${TINT[kind === 'type' ? color : 'none']} ${FOCUS}`}>
                  <TypeGlyph name={value} />
                </button>
              ))}
            </div>
          </Field>
        )}
        {kind === 'type' && (
          <Field label="Custom fields" hint="Extra text fields that items of this type carry, such as Timebox.">
            {fields.length > 0 && (
              <ul className="flex flex-col gap-1">
                {fields.map((f) => (
                  <li key={f.name} className="flex h-8 items-center gap-2 rounded-control border border-line pl-2.5 pr-1 text-sm">
                    <span className="min-w-0 flex-1 truncate">{f.label}</span><code className="font-mono text-xs text-muted">{f.name}</code>
                    <IconButton label={`Remove the ${f.label} field`} onClick={() => setFields(fields.filter((x) => x.name !== f.name))} className="size-6.5"><XIcon /></IconButton>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-1.5">
              <TextInput aria-label="New field name" placeholder="Field name" value={field} maxLength={64} onChange={(e) => setField(e.target.value)} className="flex-1"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addField(); } }} />
              <Button onClick={addField} disabled={!slugify(field)}>Add field</Button>
            </div>
          </Field>
        )}
        <Problem>{problem ? errorText(problem) : null}</Problem>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy || !name.trim() || !finalSlug}>{entry ? 'Save' : 'Create'}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** After a status is created: the project's boards, each with a control that adds it as a column. */
function AddToBoards({ projectId, status, onClose }: { projectId: string; status: { slug: string; name: string }; onClose: () => void }) {
  const boards = useBoards(projectId);
  const { act, busy } = useAct();
  if (boards.length === 0) return null;
  const missing = boards.filter((board) => !board.statuses.includes(status.slug));
  return (
    <Modal title={`Show “${status.name}” on boards?`} onClose={onClose} width="max-w-md" footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          A board shows only the statuses it has columns for. {missing.length ? `${plural(missing.length, 'board')} would leave items in this status out.` : 'Every board shows it now.'}
        </p>
        <ul className="flex flex-col gap-1">
          {boards.map((board) => {
            const has = board.statuses.includes(status.slug);
            return (
              <li key={board.entity_id} className="flex h-9 items-center gap-2 rounded-control border border-line pl-2.5 pr-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate">{board.name}</span>
                {has ? <span className="flex items-center gap-1 text-xs text-good"><CheckIcon />Column added</span> : (
                  <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.updateBoard(board.entity_id, { statuses: [...board.statuses, status.slug] }))}>
                    <PlusIcon />Add column
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
