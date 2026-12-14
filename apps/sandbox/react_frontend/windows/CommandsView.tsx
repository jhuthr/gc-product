// `/sandbox/<id>/commands` is where an agent runs a single command and reads a run's log (docs/SANDBOX_TDD.md,
// Agent views). A person does the same in the Runs section of the sandbox's own page, so the address leads there.
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { defineView, entityPath, type ViewProps } from '@graphcore/react-kernel';

function Commands({ entityId }: ViewProps) {
  const navigate = useNavigate();
  useEffect(() => {
    if (entityId) navigate(entityPath(entityId), { replace: true });
  }, [entityId, navigate]);
  return null;
}

export const CommandsView = defineView('sandbox.commands', Commands, { label: 'Commands' });
