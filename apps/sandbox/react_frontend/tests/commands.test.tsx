import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import { CommandsView } from '../windows/CommandsView';
import { SANDBOX_ID, reset, router, sandbox, kernel, show } from './kernel';

afterEach(reset);

describe('the commands address', () => {
  it('leads a person to the sandbox’s page, where its runs are', async () => {
    kernel.put(sandbox());

    await show(<CommandsView entityId={SANDBOX_ID} />);

    expect(router.navigate).toHaveBeenCalledWith('/e/0123456789/sbx000000001', { replace: true });
  });
});
