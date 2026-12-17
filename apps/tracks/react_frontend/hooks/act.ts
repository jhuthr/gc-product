// Running strategies from a view: one call at a time, with a toast when one fails.

import { useCallback, useState } from 'react';
import { useWebSocketConsumer, type StrategyRequest } from '@graphcore/react-kernel';

import { useToast } from '../ui/toasts';

/** The kernel's own strategies, which have no generated builders. */
export const kernel = {
  remove: (entityId: string): StrategyRequest => ({ strategy_name: 'DeleteEntity', target_entity_id: entityId, param_config: {} }),
};

/** Drops the params a form left undefined, so a request names only what it changes. */
function only<T extends StrategyRequest>(request: T): T {
  const params = Object.fromEntries(Object.entries(request.param_config ?? {}).filter(([, value]) => value !== undefined));
  return { ...request, param_config: params };
}

/**
 * Runs strategies for a control that saves as it changes. `act` resolves to the run's result, or to null
 * when it is refused, and says why in a toast: nothing fails silently. `busy` is true while any run is out.
 */
export function useAct() {
  const { sendStrategyRequest } = useWebSocketConsumer();
  const toast = useToast();
  const [pending, setPending] = useState(0);
  const act = useCallback(async <R = Record<string, unknown>>(request: StrategyRequest, options: { quiet?: boolean } = {}): Promise<R | null> => {
    setPending((n) => n + 1);
    try {
      return ((await sendStrategyRequest(only(request), { awaitResponse: true })) ?? {}) as R;
    } catch (error) {
      if (!options.quiet) toast.fail(error);
      return null;
    } finally {
      setPending((n) => n - 1);
    }
  }, [sendStrategyRequest, toast]);
  /** Like `act`, but throws the refusal, for a caller that handles a conflict itself. */
  const attempt = useCallback(async <R = Record<string, unknown>>(request: StrategyRequest): Promise<R> => {
    setPending((n) => n + 1);
    try {
      return ((await sendStrategyRequest(only(request), { awaitResponse: true })) ?? {}) as R;
    } finally {
      setPending((n) => n - 1);
    }
  }, [sendStrategyRequest]);
  return { act, attempt, busy: pending > 0 };
}
