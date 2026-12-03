import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_HUES } from '../shared';

// The styling standard lives in docs/APP_STYLING.md, its tokens in theme.css, its hue
// assignments in APP_HUES and its checklist in the gc-app-styling skill: they must agree.
const ROOT = path.resolve(__dirname, '../../../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const doc = read('docs/APP_STYLING.md');
const theme = read('react_frontend/src/theme.css');

/** The App hues table: token, light, dark and who it is assigned to. */
const hueRows = [...doc.matchAll(/^\| \w+ \| `app-(\w+)` \| `(#[0-9A-F]{6})` \| `(#[0-9A-F]{6})` \| (.*) \|$/gm)]
  .map(([, hue, light, dark, assigned]) => ({ hue, light, dark, assigned }));

describe('the styling standard', () => {
  it('has both copies of the gc-app-styling skill alike', () => {
    expect(read('.claude/skills/gc-app-styling/SKILL.md')).toBe(read('.agents/skills/gc-app-styling/SKILL.md'));
  });

  it('is referenced from AGENTS.md', () => {
    expect(read('AGENTS.md')).toContain('gc-app-styling');
    expect(read('AGENTS.md')).toContain('docs/APP_STYLING.md');
  });

  it('lists the same hue values as theme.css, light and dark', () => {
    expect(hueRows.length).toBe(7);
    const [light, dark] = theme.split(":root[data-theme='dark']");
    for (const row of hueRows) {
      expect(light, row.hue).toContain(`--color-app-${row.hue}: ${row.light};`);
      expect(dark, row.hue).toContain(`--color-app-${row.hue}: ${row.dark};`);
    }
  });

  it('assigns each hue in APP_HUES to the app the table names', () => {
    for (const [appId, hue] of Object.entries(APP_HUES)) {
      const row = hueRows.find((r) => r.hue === hue);
      expect(row?.assigned, `${appId} → ${hue}`).toContain(`(\`${appId}\`)`);
    }
  });
});
