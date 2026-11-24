import { Button, Modal, Problem, errorText, kernel, useStrategy } from './shared';

/** Asks before deleting, and says what goes with it. */
export function DeleteDialog({ entityId, name, what, onClose, onDeleted }: {
  entityId: string; name: string; what: string; onClose: () => void; onDeleted?: () => void;
}) {
  const { run, busy, error } = useStrategy();
  return (
    <Modal title={`Delete “${name}”?`} onClose={onClose} width="max-w-md">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">This deletes {what}. It can’t be undone.</p>
        <Problem>{error && errorText(error)}</Problem>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="danger" disabled={busy} autoFocus
            onClick={async () => { if (await run(kernel.remove(entityId))) { onClose(); onDeleted?.(); } }}>
            Delete
          </Button>
        </div>
      </div>
    </Modal>
  );
}
