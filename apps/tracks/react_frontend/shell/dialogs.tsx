// Dialogs several views open: share an entity, and delete one.

import { useState } from 'react';
import { AccessPanel, useWebSocketConsumer, type StrategyRequest } from '@graphcore/react-kernel';

import { kernel, useAct } from '../hooks/act';
import { plural } from '../model';
import { Button, Problem, errorText } from '../ui';
import { Modal } from '../ui/floating';

/** Who can open a project, and in what role: the kernel's own access panel, in a dialog. */
export function ShareDialog({ entityId, name, onClose }: { entityId: string; name: string; onClose: () => void }) {
  const { sendStrategyRequest } = useWebSocketConsumer();
  return (
    <Modal title={`Share “${name}”`} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">A role on the project reaches everything in it: work items, their stages and comments.</p>
      <AccessPanel entityId={entityId} sendStrategyRequest={sendStrategyRequest} />
    </Modal>
  );
}

/**
 * Asks before deleting, and says what goes with it. `request` is the strategy that deletes one of `ids`: the
 * kernel's delete unless the type has its own, such as a work item type. A refusal shows in the dialog.
 */
export function DeleteDialog({ ids, title, what, onClose, onDeleted, request = kernel.remove }: {
  ids: string[]; title: string; what: string; onClose: () => void; onDeleted?: () => void;
  request?: (id: string) => StrategyRequest;
}) {
  const { attempt, busy } = useAct();
  const [error, setError] = useState<unknown>(null);
  const remove = async () => {
    try {
      for (const id of ids) await attempt(request(id));
      onClose();
      onDeleted?.();
    } catch (failure) {
      setError(failure);
    }
  };
  return (
    <Modal title={title} onClose={onClose} width="max-w-md"
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="danger" disabled={busy} autoFocus onClick={remove}>Delete</Button></>}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">This deletes {what}. It can’t be undone.</p>
        <Problem>{error ? errorText(error) : null}</Problem>
      </div>
    </Modal>
  );
}

/** What deleting a work item takes with it, in words. */
export const takesWithIt = (descendants: number): string =>
  descendants ? `the item, the ${plural(descendants, 'item')} under it, and what their stages produced` : 'the item with what its stages produced and its comments';
