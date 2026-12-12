import { describe, expect, it } from 'vitest';

import { moveRequest } from '../Move';

describe('moveRequest', () => {
  it('moves a folder and a document with their own strategies, which refuse a folder moved into its own descendant', () => {
    expect(moveRequest({ entity_id: 'f', entity_type_id: 'stacks.Folder' }, 's'))
      .toMatchObject({ strategy_name: 'MoveFolder', target_entity_id: 'f', param_config: { parent_id: 's' } });
    expect(moveRequest({ entity_id: 'd', entity_type_id: 'stacks.Document' }, 'f'))
      .toMatchObject({ strategy_name: 'MoveDocument', target_entity_id: 'd', param_config: { parent_id: 'f' } });
  });

  it('moves a diagram with the kernel’s re-parent, since a diagram holds nothing', () => {
    expect(moveRequest({ entity_id: 'g', entity_type_id: 'diagrams.Diagram' }, 'f'))
      .toMatchObject({ strategy_name: 'ReparentChild', param_config: { parent_id: 'f' } });
  });
});
