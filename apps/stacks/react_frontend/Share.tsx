import { AccessPanel, useWebSocketConsumer } from '@graphcore/react-kernel';

import { Modal } from './shared';

/** Who can open a stack or document, and in what role: the kernel's own access panel, in a dialog. */
export function ShareDialog({ entityId, name, onClose }: { entityId: string; name: string; onClose: () => void }) {
  const { sendStrategyRequest } = useWebSocketConsumer();
  return (
    <Modal title={`Share “${name}”`} onClose={onClose}>
      <AccessPanel entityId={entityId} sendStrategyRequest={sendStrategyRequest} />
    </Modal>
  );
}
