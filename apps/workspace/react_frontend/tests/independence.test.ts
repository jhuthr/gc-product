import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Apps are hosted by the workspace, never written for it: an app learns whether it is hosted, and
// where home is, from the kernel's host context (useHostContext), so no app names the workspace.
const APPS = path.resolve(__dirname, '../../..');

const RULES: { rule: string; pattern: RegExp }[] = [
  { rule: 'imports the Workspace app', pattern: /\bfrom\s+['"](?:workspace-frontend|[./]*(?:apps\/)?workspace(?:\/react_frontend)?)(?:[/'"])|\bimport\(\s*['"](?:workspace-frontend|[./]*workspace\/)/ },
  { rule: 'routes to /workspaces', pattern: /['"`]\/workspaces(?![\w-])/ },
  { rule: 'names a workspace view', pattern: /['"`]workspace\.[a-z]/ },
];

function violations(source: string): string[] {
  return RULES.filter(({ pattern }) => pattern.test(source)).map(({ rule }) => rule);
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' ? [] : sources(full);
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [full] : [];
  });
}

const otherApps = fs.readdirSync(APPS)
  .filter((app) => app !== 'workspace' && fs.existsSync(path.join(APPS, app, 'react_frontend')));

describe('no app depends on the workspace', () => {
  it('finds the apps to check', () => {
    expect(otherApps).toEqual(expect.arrayContaining(['diagrams', 'sandbox', 'stacks', 'tracks']));
  });

  it.each(otherApps)('%s neither imports it, routes to it nor names its views', (app) => {
    const found = sources(path.join(APPS, app, 'react_frontend')).flatMap((file) =>
      violations(fs.readFileSync(file, 'utf8')).map((rule) => `${path.relative(APPS, file)}: ${rule}`));
    expect(found).toEqual([]);
  });

  it('catches each kind of dependency', () => {
    expect(violations(`import { Canvas } from 'workspace-frontend';`)).toEqual(['imports the Workspace app']);
    expect(violations(`import { x } from '../../workspace/react_frontend/views';`)).toEqual(['imports the Workspace app']);
    expect(violations(`open('/workspaces');`)).toEqual(['routes to /workspaces']);
    expect(violations('navigate(`/workspaces/${id}`);')).toEqual(['routes to /workspaces']);
    expect(violations(`registry.get('workspace.home');`)).toEqual(['names a workspace view']);
  });

  it('leaves a sandbox’s Linux paths and plain words alone', () => {
    expect(violations(`cwd: '/workspace/app'`)).toEqual([]);
    expect(violations(`aria-label="/workspace/api"`)).toEqual([]);
    expect(violations('// Opens in a new window in a workspace, a new tab on its own.')).toEqual([]);
  });
});
