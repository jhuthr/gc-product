// The app's dialogs: making a sandbox, saving an environment, storing a secret, a sandbox's settings, sharing
// and deleting.
import { useState, type ReactNode } from 'react';
import { AccessPanel, StrategyError, useIsDeploymentAdmin, useWebSocketConsumer } from '@graphcore/react-kernel';

import { SandboxStrategies } from './generated/strategies';
import { errorText, kernel, useStrategy } from './hooks';
import {
  SECRET_PRESETS, boundsProblem, environmentName, parseHosts, parsePorts, secretNameProblem, secretValueProblem,
  setupSize, sizeLine,
  type Bounds, type EnvironmentEntity, type SandboxEntity, type Options, type SecretEntity, type Size,
} from './model';
import { Button, ChevronIcon, Field, Modal, Notice, Problem, Spin, TextArea, TextInput } from './ui';

const SELECT = 'h-7.5 touch:min-h-tap min-w-0 rounded-control border border-line bg-surface px-2 text-sm text-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20';

/** What `useOptions` gives: what can be made here, or why that could not be read. */
export interface Offer { options: Options | null; problem: string | null; refused?: boolean; reload: () => void }

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2 pt-1">{children}</div>;
}

/** A number of minutes or days as typed; empty means the default. */
function useAmount(initial: number | null, bounds: Bounds | undefined, unit: 'minutes' | 'days') {
  const [text, setText] = useState(initial === null ? '' : String(initial));
  const value = text.trim() === '' ? null : Number(text);
  const problem = value === null || !bounds ? null : boundsProblem(value, bounds, unit);
  return { text, setText, value, problem };
}

// --- a new sandbox -------------------------------------------------------------

const NO_ROLE = 'Creating a sandbox needs the “sandbox creator” role, because a sandbox costs money while it runs. '
  + 'Ask an administrator of this deployment to give it to you.';

/**
 * `environments` are the ones the viewer may create from, and `from` the one chosen when the dialog opens. What
 * the form leaves untouched is not sent, so the environment's own name, image, size and settings apply.
 */
export function CreateDialog({ offer, environments = [], from = null, onClose, onCreated }: {
  offer: Offer; environments?: EnvironmentEntity[]; from?: string | null; onClose: () => void; onCreated: (sandboxId: string) => void;
}) {
  const { options, problem, reload } = offer;
  const { run, busy, error } = useStrategy();
  const isAdmin = useIsDeploymentAdmin();
  const [name, setName] = useState('');
  const [pickedImage, setPickedImage] = useState<string | null>(null);
  const [pickedSize, setPickedSize] = useState<string | null>(null);
  const [environmentId, setEnvironmentId] = useState(from ?? '');
  const environment = environments.find((each) => each.entity_id === environmentId) ?? null;
  const [portsText, setPortsText] = useState('');
  const [more, setMore] = useState(false);
  const stopAfter = useAmount(null, options?.stop_after, 'minutes');
  const keep = useAmount(null, options?.keep_saved_for, 'days');

  const images = options?.images ?? [];
  const sizes = options?.sizes ?? [];
  const image = pickedImage ?? environment?.image ?? options?.default_image ?? images[0]?.name ?? null;
  const size = pickedSize ?? environment?.size ?? options?.default_size ?? sizes[0]?.name ?? null;
  const ports = parsePorts(portsText, options?.max_ports);
  const ready = !!image && !!size && !ports.error && !stopAfter.problem && !keep.problem;
  const itsPorts = (environment?.ports ?? []).join(', ');

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    const created = await run<{ sandbox_id: string }>(SandboxStrategies.createSandbox(null, {
      name: name.trim() || undefined,
      // With an environment, only an image or size chosen here is sent: otherwise the environment's applies.
      image: (environment ? pickedImage ?? undefined : image) as never,
      size: (environment ? pickedSize ?? undefined : size) as never,
      environment: environment?.entity_id,
      ports: ports.ports.length ? ports.ports : undefined,
      stop_after: stopAfter.value ?? undefined,
      keep_saved_for: keep.value ?? undefined,
    }));
    if (created) onCreated(created.sandbox_id);
  };

  const refused = error instanceof StrategyError && error.code === 'forbidden' && !isAdmin;

  return (
    <Modal title="New sandbox" onClose={onClose}>
      {!options && offer.refused && !isAdmin ? (
        // Someone who may not even read the deployment hears what to ask for before typing anything.
        <div className="flex flex-col gap-4">
          <Notice tone="info">{NO_ROLE}</Notice>
          <Actions><Button onClick={onClose}>Close</Button></Actions>
        </div>
      ) : !options ? (
        <div className="flex flex-col gap-4">
          {problem ? <Problem>{problem}</Problem> : <p role="status" className="flex items-center gap-2 text-sm text-muted"><Spin />Reading what this deployment offers…</p>}
          <Actions>
            {problem && <Button onClick={reload}>Try again</Button>}
            <Button onClick={onClose}>Close</Button>
          </Actions>
        </div>
      ) : images.length === 0 || sizes.length === 0 ? (
        <div className="flex flex-col gap-4">
          <Notice tone="info">
            No sandbox image or size is set up on this deployment yet, so there is nothing to make a sandbox from.
            An administrator adds one in the deployment’s settings.
          </Notice>
          <Actions><Button onClick={onClose}>Close</Button></Actions>
        </div>
      ) : (
        <form onSubmit={create} className="flex flex-col gap-4">
          <p className="text-sm text-muted">
            A Linux machine of your own, with Docker. It runs until it has gone unused for a while, and starts again as it was left.
          </p>
          {environments.length > 0 && (
            <Field label="Environment"
              hint={environment
                ? `${setupSize(environment.setup)}${environment.setup.trim() ? ', run once when the sandbox is created, with your secrets' : ''}.`
                : 'Optional. A saved image, size, settings and setup script to create it from.'}>
              {(field) => (
                <select {...field} value={environmentId} onChange={(e) => setEnvironmentId(e.target.value)} className={SELECT}>
                  <option value="">None</option>
                  {environments.map((each) => <option key={each.entity_id} value={each.entity_id}>{environmentName(each)}</option>)}
                </select>
              )}
            </Field>
          )}
          <Field label="Name" hint="Optional. What you and the people you share it with call it.">
            {(field) => (
              <TextInput {...field} data-autofocus value={name} maxLength={255} onChange={(e) => setName(e.target.value)}
                placeholder={environment?.name?.trim() || 'Such as api-server'} />
            )}
          </Field>
          {images.length > 1 && (
            <Field label="Image" hint="What the machine has installed.">
              {(field) => (
                <select {...field} value={image ?? ''} onChange={(e) => setPickedImage(e.target.value)} className={SELECT}>
                  {images.map((each) => <option key={each.name} value={each.name}>{each.name}</option>)}
                </select>
              )}
            </Field>
          )}
          <SizePicker sizes={sizes} value={size} onChange={setPickedSize} />
          <Field label="Preview ports" error={ports.error}
            hint="Optional. Ports your apps listen on, such as 3000, each opened as a link. You can change them later.">
            {(field) => <TextInput {...field} value={portsText} onChange={(e) => setPortsText(e.target.value)} placeholder={itsPorts || '3000, 5173'} inputMode="numeric" className="font-mono" />}
          </Field>
          <div>
            <button type="button" aria-expanded={more} onClick={() => setMore(!more)}
              className="inline-flex items-center gap-1 rounded-control text-xs font-medium text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <ChevronIcon open={more} />Stopping and saved state
            </button>
            {more && <Timers stopAfter={stopAfter} keep={keep} options={options} />}
          </div>
          <Problem>{error && (refused ? NO_ROLE : errorText(error))}</Problem>
          <Actions>
            <Button onClick={onClose}>Cancel</Button>
            <Button kind="primary" type="submit" busy={busy} disabled={!ready}>{busy ? 'Creating' : 'Create sandbox'}</Button>
          </Actions>
        </form>
      )}
    </Modal>
  );
}

/** The sizes a sandbox can have, each with what it gives; one alone is shown, not offered. */
function SizePicker({ sizes, value, onChange }: { sizes: Size[]; value: string | null; onChange: (name: string) => void }) {
  if (sizes.length === 1) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium">Size</span>
        <p className="rounded-control border border-line bg-surface-2 px-3 py-2 text-sm">
          <span className="font-medium">{sizes[0].name}</span> <span className="text-muted">· {sizeLine(sizes[0])}</span>
        </p>
      </div>
    );
  }
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-xs font-medium">Size</legend>
      {sizes.map((each) => (
        <label key={each.name}
          className={`flex cursor-pointer items-center gap-3 rounded-control border px-3 py-2 text-sm ${value === each.name ? 'border-accent bg-accent/8' : 'border-line hover:bg-surface-2'}`}>
          <input type="radio" name="size" className="accent-accent" checked={value === each.name} onChange={() => onChange(each.name)} />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{each.name}</span>
            <span className="text-xs text-muted">{sizeLine(each)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Timers({ stopAfter, keep, options }: {
  stopAfter: ReturnType<typeof useAmount>; keep: ReturnType<typeof useAmount>; options: Options;
}) {
  return (
    <div className="mt-3 grid gap-4 sm:grid-cols-2">
      <Field label="Stop after, in minutes" error={stopAfter.problem}
        hint={`How long it stays on with nothing using it. From ${options.stop_after.minimum} to ${options.stop_after.maximum}.`}>
        {(field) => (
          <TextInput {...field} type="number" inputMode="numeric" min={options.stop_after.minimum} max={options.stop_after.maximum}
            value={stopAfter.text} onChange={(e) => stopAfter.setText(e.target.value)} placeholder={String(options.stop_after.default)} />
        )}
      </Field>
      <Field label="Keep saved for, in days" error={keep.problem}
        hint={`How long a stopped sandbox’s disk is kept before it is deleted. Up to ${options.keep_saved_for.maximum}.`}>
        {(field) => (
          <TextInput {...field} type="number" inputMode="numeric" min={options.keep_saved_for.minimum} max={options.keep_saved_for.maximum}
            value={keep.text} onChange={(e) => keep.setText(e.target.value)} placeholder={String(options.keep_saved_for.default)} />
        )}
      </Field>
    </div>
  );
}

// --- a sandbox's settings --------------------------------------------------------

export function SettingsDialog({ sandbox, offer, onClose }: { sandbox: SandboxEntity; offer: Offer; onClose: () => void }) {
  const { options } = offer;
  const { run, busy, error } = useStrategy();
  const [name, setName] = useState(sandbox.name ?? '');
  const [portsText, setPortsText] = useState((sandbox.ports ?? []).join(', '));
  const stopAfter = useAmount(sandbox.stop_after, options?.stop_after, 'minutes');
  const keep = useAmount(sandbox.keep_saved_for, options?.keep_saved_for, 'days');
  const ports = parsePorts(portsText, options?.max_ports);
  const ready = !ports.error && !stopAfter.problem && !keep.problem && stopAfter.value !== null && keep.value !== null;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    // Only what changed is sent, so a setting someone else changed meanwhile is left as they set it.
    const changed: Parameters<typeof SandboxStrategies.updateSandbox>[1] = {};
    if (name.trim() !== (sandbox.name ?? '')) changed.name = name.trim();
    if (ports.ports.join() !== (sandbox.ports ?? []).join()) changed.ports = ports.ports;
    if (stopAfter.value !== sandbox.stop_after) changed.stop_after = stopAfter.value!;
    if (keep.value !== sandbox.keep_saved_for) changed.keep_saved_for = keep.value!;
    if (Object.keys(changed).length === 0 || await run(SandboxStrategies.updateSandbox(sandbox.entity_id, changed))) onClose();
  };

  return (
    <Modal title="Sandbox settings" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-4">
        <Field label="Name">
          {(field) => <TextInput {...field} value={name} maxLength={255} onChange={(e) => setName(e.target.value)} placeholder="Untitled sandbox" />}
        </Field>
        <Field label="Preview ports" error={ports.error} hint="Ports your apps listen on, each opened as a link. Leave empty for none.">
          {(field) => <TextInput {...field} value={portsText} onChange={(e) => setPortsText(e.target.value)} placeholder="3000, 5173" inputMode="numeric" className="font-mono" />}
        </Field>
        {options && <Timers stopAfter={stopAfter} keep={keep} options={options} />}
        <Problem>{error && errorText(error)}</Problem>
        <Actions>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" busy={busy} disabled={!ready}>Save</Button>
        </Actions>
      </form>
    </Modal>
  );
}

// --- an environment ----------------------------------------------------------------

const SCRIPT_EXAMPLE = 'set -e\ngit clone https://github.com/you/your-app.git\ncd your-app\nnpm install';

/** Saves a new environment, or changes `editing`. An empty setting is left to the deployment's default. */
export function EnvironmentDialog({ offer, editing, onClose, onSaved }: {
  offer: Offer; editing?: EnvironmentEntity; onClose: () => void; onSaved?: (environmentId: string) => void;
}) {
  const { options } = offer;
  const { run, busy, error } = useStrategy();
  const [name, setName] = useState(editing?.name ?? '');
  const [setup, setSetup] = useState(editing?.setup ?? '');
  const [image, setImage] = useState(editing?.image ?? '');
  const [size, setSize] = useState(editing?.size ?? '');
  const [portsText, setPortsText] = useState((editing?.ports ?? []).join(', '));
  const [more, setMore] = useState(!!editing && (editing.stop_after !== null || editing.keep_saved_for !== null));
  const stopAfter = useAmount(editing?.stop_after ?? null, options?.stop_after, 'minutes');
  const keep = useAmount(editing?.keep_saved_for ?? null, options?.keep_saved_for, 'days');
  const ports = parsePorts(portsText, options?.max_ports);
  // A name the deployment no longer has stays in its list, so opening the dialog does not change it unasked.
  const imageNames = [...new Set([...(options?.images ?? []).map((each) => each.name), ...(image ? [image] : [])])];
  const sizes = options?.sizes ?? [];
  const sizeNames = [...new Set([...sizes.map((each) => each.name), ...(size ? [size] : [])])];
  const sizeLabel = (each: string) => {
    const found = sizes.find((one) => one.name === each);
    return found ? `${each} (${sizeLine(found)})` : each;
  };
  const ready = !ports.error && !stopAfter.problem && !keep.problem;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    if (!editing) {
      const saved = await run<{ environment_id: string }>(SandboxStrategies.createEnvironment(null, {
        name: name.trim() || undefined,
        setup: setup.trim() ? setup : undefined,
        image: (image || undefined) as never,
        size: (size || undefined) as never,
        ports: ports.ports.length ? ports.ports : undefined,
        stop_after: stopAfter.value ?? undefined,
        keep_saved_for: keep.value ?? undefined,
      }));
      if (saved) { onSaved?.(saved.environment_id); onClose(); }
      return;
    }
    // Only what changed is sent, so a setting someone else changed meanwhile is left as they set it.
    const changed: Parameters<typeof SandboxStrategies.updateEnvironment>[1] = {};
    if (name.trim() !== (editing.name ?? '')) changed.name = name.trim();
    if (setup !== (editing.setup ?? '')) changed.setup = setup;
    if ((image || null) !== editing.image) changed.image = (image || null) as never;
    if ((size || null) !== editing.size) changed.size = (size || null) as never;
    if (ports.ports.join() !== (editing.ports ?? []).join()) changed.ports = ports.ports;
    if (stopAfter.value !== editing.stop_after) changed.stop_after = stopAfter.value;
    if (keep.value !== editing.keep_saved_for) changed.keep_saved_for = keep.value;
    if (Object.keys(changed).length === 0 || await run(SandboxStrategies.updateEnvironment(editing.entity_id, changed))) onClose();
  };

  return (
    <Modal title={editing ? 'Environment' : 'New environment'} onClose={onClose} width="max-w-2xl">
      <form onSubmit={save} className="flex flex-col gap-4">
        {!editing && (
          <p className="text-sm text-muted">
            What your sandboxes are created from: a script that sets each one up, such as cloning a repository and
            installing what it needs. Nothing runs until a sandbox is created from it.
          </p>
        )}
        <Field label="Name" hint="What you and the people you share it with call it. New sandboxes take it unless you name them.">
          {(field) => <TextInput {...field} data-autofocus value={name} maxLength={255} onChange={(e) => setName(e.target.value)} placeholder="Such as your-app" />}
        </Field>
        <Field label="Setup script"
          hint="Runs once in each new sandbox, in /workspace, with the secrets of whoever creates it. Begin with “set -e” to stop at the first command that fails. Never paste a token here: store it as a secret.">
          {(field) => (
            <TextArea {...field} value={setup} rows={8} maxLength={32768} spellCheck={false} autoCapitalize="off" autoCorrect="off"
              onChange={(e) => setSetup(e.target.value)} placeholder={SCRIPT_EXAMPLE} className="resize-y font-mono text-[13px]" />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {imageNames.length > 1 && (
            <Field label="Image" hint="What its sandboxes have installed.">
              {(field) => (
                <select {...field} value={image} onChange={(e) => setImage(e.target.value)} className={SELECT}>
                  <option value="">The default{options?.default_image ? ` (${options.default_image})` : ''}</option>
                  {imageNames.map((each) => <option key={each} value={each}>{each}</option>)}
                </select>
              )}
            </Field>
          )}
          {sizeNames.length > 0 && (
            <Field label="Size" hint="The machine its sandboxes get.">
              {(field) => (
                <select {...field} value={size} onChange={(e) => setSize(e.target.value)} className={SELECT}>
                  <option value="">The default{options?.default_size ? ` (${options.default_size})` : ''}</option>
                  {sizeNames.map((each) => <option key={each} value={each}>{sizeLabel(each)}</option>)}
                </select>
              )}
            </Field>
          )}
          <Field label="Preview ports" error={ports.error} hint="Ports its apps listen on, each opened as a link.">
            {(field) => <TextInput {...field} value={portsText} onChange={(e) => setPortsText(e.target.value)} placeholder="3000, 5173" inputMode="numeric" className="font-mono" />}
          </Field>
        </div>
        {options && (
          <div>
            <button type="button" aria-expanded={more} onClick={() => setMore(!more)}
              className="inline-flex items-center gap-1 rounded-control text-xs font-medium text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <ChevronIcon open={more} />Stopping and saved state
            </button>
            {more && <Timers stopAfter={stopAfter} keep={keep} options={options} />}
          </div>
        )}
        <Problem>{error && errorText(error)}</Problem>
        <Actions>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" busy={busy} disabled={!ready}>{editing ? 'Save' : 'Save environment'}</Button>
        </Actions>
      </form>
    </Modal>
  );
}

// --- a secret --------------------------------------------------------------------

export function SecretDialog({ offer, replacing, name: wanted, provider: at, onClose }: {
  offer: Offer; replacing?: SecretEntity; onClose: () => void;
  /** The secret it was opened to add, and the provider of the sandboxes that are to have it. */
  name?: string; provider?: string | null;
}) {
  const { run, busy, error } = useStrategy();
  const providers = offer.options?.providers ?? [];
  const first = SECRET_PRESETS.find((each) => each.name === wanted) ?? SECRET_PRESETS[0];
  const [preset, setPreset] = useState<string>(replacing ? 'custom' : first.id);
  const chosen = SECRET_PRESETS.find((each) => each.id === preset);
  const [name, setName] = useState(replacing?.name ?? first.name);
  const [hostsText, setHostsText] = useState((replacing?.hosts ?? first.hosts).join(', '));
  const [value, setValue] = useState('');
  const [provider, setProvider] = useState<string>(replacing?.provider ?? at ?? '');
  const [touched, setTouched] = useState(false);

  const pick = (id: string) => {
    setPreset(id);
    const next = SECRET_PRESETS.find((each) => each.id === id);
    setName(next?.name ?? '');
    setHostsText(next?.hosts.join(', ') ?? '');
  };

  const nameProblem = secretNameProblem(name.trim());
  const hosts = parseHosts(hostsText);
  const valueProblem = secretValueProblem(value);
  const ready = !nameProblem && !hosts.error && !valueProblem;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!ready || busy) return;
    const saved = await run(SandboxStrategies.setSecret(null, {
      name: name.trim(), value: value.trim(), hosts: hosts.hosts, provider: (provider || undefined) as never,
    }));
    if (saved) onClose();
  };

  return (
    <Modal title={replacing ? `Replace ${replacing.name}` : 'Add a secret'} onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-4" autoComplete="off">
        <p className="text-sm text-muted">
          A token your sandboxes use without holding it. A sandbox gets a placeholder under the secret’s name, and the
          real value is put in only on requests to the hosts you name.
        </p>
        {!replacing && (
          <div role="radiogroup" aria-label="Kind of secret" className="flex flex-wrap gap-1.5">
            {[...SECRET_PRESETS, { id: 'custom', label: 'Something else' }].map((each) => (
              <button key={each.id} type="button" role="radio" aria-checked={preset === each.id} onClick={() => pick(each.id)}
                className={`h-7 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${preset === each.id ? 'border-accent bg-accent/10 text-accent' : 'border-line text-muted hover:bg-surface-2 hover:text-fg'}`}>
                {each.label}
              </button>
            ))}
          </div>
        )}
        {chosen && !replacing && (
          <p className="rounded-control bg-surface-2 px-3 py-2 text-sm text-muted">
            {/* A command in the help, between backticks, is shown as one. */}
            {chosen.help.split('`').map((part, i) => (i % 2 ? <code key={i} className="font-mono text-[0.92em] text-fg">{part}</code> : part))}
          </p>
        )}
        <Field label="Value" error={touched || value ? valueProblem : null}
          hint={replacing ? 'The new value. The one stored now can’t be shown.' : 'Stored with the sandbox provider. It can’t be shown again, here or in a sandbox.'}>
          {(field) => (
            <TextInput {...field} data-autofocus type="password" autoComplete="new-password" spellCheck={false} value={value}
              onChange={(e) => setValue(e.target.value)} className="font-mono" />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={touched || name ? nameProblem : null} hint="The environment variable your tools read.">
            {(field) => (
              <TextInput {...field} value={name} disabled={!!replacing} spellCheck={false} onChange={(e) => setName(e.target.value)}
                placeholder="GH_TOKEN" className="font-mono" />
            )}
          </Field>
          <Field label="Sent to" error={touched || hostsText ? hosts.error : null} hint="Hosts, separated by commas.">
            {(field) => (
              <TextInput {...field} value={hostsText} spellCheck={false} onChange={(e) => setHostsText(e.target.value)}
                placeholder="api.github.com" className="font-mono" />
            )}
          </Field>
        </div>
        {providers.length > 1 && !replacing && (
          <Field label="Provider" hint="Where the sandboxes that use it run.">
            {(field) => (
              <select {...field} value={provider} onChange={(e) => setProvider(e.target.value)}
                className="h-7.5 rounded-control border border-line bg-surface px-2 text-sm text-fg focus:border-accent focus:outline-none touch:min-h-tap">
                <option value="">The default ({providers[0]})</option>
                {providers.map((each) => <option key={each} value={each}>{each}</option>)}
              </select>
            )}
          </Field>
        )}
        <Problem>{error && errorText(error)}</Problem>
        <Actions>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" busy={busy}>{replacing ? 'Replace' : 'Save secret'}</Button>
        </Actions>
      </form>
    </Modal>
  );
}

// --- sharing and deleting --------------------------------------------------------

/** Who can open a sandbox or an environment, and in what role: the kernel's own access panel, in a dialog. */
export function ShareDialog({ entityId, name, children, onClose }: { entityId: string; name: string; children: ReactNode; onClose: () => void }) {
  const { sendStrategyRequest } = useWebSocketConsumer();
  return (
    <Modal title={`Share “${name}”`} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">{children}</p>
      <AccessPanel entityId={entityId} sendStrategyRequest={sendStrategyRequest} />
    </Modal>
  );
}

/** What each role may do with a sandbox. */
export const SHARING_A_SANDBOX = 'A viewer can open its previews, and start it by opening one. An editor can also use its '
  + 'terminal, browser and editor, run commands, and stop it.';
/** What each role may do with an environment. */
export const SHARING_AN_ENVIRONMENT = 'A viewer can read it and create sandboxes of their own from it: its script then runs in '
  + 'their sandbox, with their secrets, never yours. An editor can also change it.';

/** Asks before deleting, and says what goes with it. */
export function DeleteDialog({ entityId, title, children, onClose, onDeleted }: {
  entityId: string; title: string; children: ReactNode; onClose: () => void; onDeleted?: () => void;
}) {
  const { run, busy, error } = useStrategy();
  return (
    <Modal title={title} onClose={onClose} width="max-w-md">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">{children}</p>
        <Problem>{error && errorText(error)}</Problem>
        <Actions>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="danger" busy={busy} onClick={async () => { if (await run(kernel.remove(entityId))) { onClose(); onDeleted?.(); } }}>
            Delete
          </Button>
        </Actions>
      </div>
    </Modal>
  );
}
