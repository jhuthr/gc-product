// Reads Mermaid source on stdin and prints {"ok":true,"type":…} or
// {"ok":false,"error":…}. Parsing needs a DOM for Mermaid's sanitiser, not a
// browser: nothing is laid out. Keep `mermaid` pinned to the version the
// diagrams frontend renders with, so what passes here also renders.
import { JSDOM } from 'jsdom';

const { window } = new JSDOM('');
globalThis.window = window;
globalThis.document = window.document;
globalThis.DOMParser = window.DOMParser;
const mermaid = (await import('mermaid')).default;

let source = '';
for await (const chunk of process.stdin) source += chunk;
try {
  const parsed = await mermaid.parse(source);
  process.stdout.write(JSON.stringify({ ok: true, type: parsed.diagramType }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
}
