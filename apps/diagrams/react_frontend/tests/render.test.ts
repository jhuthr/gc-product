import { describe, expect, it, vi } from 'vitest';

import { ReadRefused, readDiagram, targetOf } from '../render';
import { mix, themeVariables } from '../theme';

describe('the render page address', () => {
  it('names the diagram and the token in the fragment', () => {
    expect(targetOf('#id=gc://b1/d1&token=gcst.abc')).toEqual({ id: 'gc://b1/d1', token: 'gcst.abc' });
    expect(targetOf('#id=gc://b1/d1')).toBeNull();
    expect(targetOf('')).toBeNull();
  });
});

describe('reading with a token', () => {
  it('runs ReadDiagram on that diagram with the token as its only credential', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      results: [{ status: 'succeeded', ret_val: { title: 'Flow', source: 'flowchart LR\n A --> B', version: 2 } }],
    }), { status: 200 }));

    const read = await readDiagram('http://api.test/', { id: 'gc://b1/d1', token: 'gcst.abc' }, fetcher);

    expect(read.title).toBe('Flow');
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('http://api.test/graphcore/api/execute_strategy_req/');
    expect(init.headers.Authorization).toBe('Bearer gcst.abc');
    expect(JSON.parse(init.body)).toEqual({
      await_response: true, strategy: [{ strategy_name: 'ReadDiagram', target_entity_id: 'gc://b1/d1', param_config: {} }],
    });
  });

  it('says to look again when the token is refused', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{}', { status: 403 }));
    await expect(readDiagram('http://api.test', { id: 'x', token: 'y' }, fetcher)).rejects.toBeInstanceOf(ReadRefused);
  });
});

describe('colors from the tokens', () => {
  it('mixes the accent into the surface for nodes, and leaves non-hex values alone', () => {
    expect(mix('#000000', '#ffffff', 0.1)).toBe('#e6e6e6');
    expect(mix('var(--x)', '#ffffff', 0.5)).toBe('#ffffff');
    const vars = themeVariables({ surface: '#ffffff', 'surface-2': '#f5f5f3', line: '#e2e2df', fg: '#171717', muted: '#6e6e6a', accent: '#436c67', 'on-accent': '#ffffff', canvas: '#ececea' }, 'Geist');
    expect(vars.primaryColor).toBe(mix('#436c67', '#ffffff', 0.1));
    expect(vars.primaryTextColor).toBe('#171717');
    expect(vars.fontFamily).toBe('Geist');
  });
});
