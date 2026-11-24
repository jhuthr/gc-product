/** The public render page's own logic (DIAGRAMS_TDD.md, Looking): what the URL names, and reading the diagram with its token. */

export interface RenderTarget { id: string; token: string }

/** `#id=gc://…&token=…`: the fragment never reaches the server. */
export function targetOf(hash: string): RenderTarget | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const id = params.get('id'), token = params.get('token');
  return id && token ? { id, token } : null;
}

export interface Read { title: string; source: string; version: number }

export class ReadRefused extends Error {}

/** Runs `ReadDiagram` with the read token, as the agent's shell would. */
export async function readDiagram(apiUrl: string, target: RenderTarget, fetcher: typeof fetch = fetch): Promise<Read> {
  const response = await fetcher(`${apiUrl.replace(/\/$/, '')}/graphcore/api/execute_strategy_req/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      await_response: true,
      strategy: [{ strategy_name: 'ReadDiagram', target_entity_id: target.id, param_config: {} }],
    }),
  });
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new ReadRefused('This link has expired or does not cover this diagram. Call `look` again for a new one.');
  }
  const body = await response.json().catch(() => ({}));
  const outcome = body?.results?.[0];
  if (!response.ok || outcome?.status !== 'succeeded') {
    throw new Error(outcome?.error || body?.error || `The diagram could not be read (${response.status})`);
  }
  return outcome.ret_val as Read;
}
