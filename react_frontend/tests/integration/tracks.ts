import { expect, type Browser, type Page } from '@playwright/test';
import { api, principalId, runStrategy } from './workspace';

const PASSWORD = process.env.INTEGRATION_PASSWORD ?? 'testpass123';

export const OWNER = process.env.INTEGRATION_EMAIL ?? 'integration@example.com';
export const REVIEWER = 'tracks-reviewer@example.com';
export const VIEWER = 'tracks-viewer@example.com';

/** Signs in to Tracks as `email` of the local realm, registering the person on a first run, and opens `/tracks`. */
export async function openTracks(page: Page, email: string = OWNER): Promise<void> {
  await page.goto('/tracks');
  const home = page.getByRole('heading', { name: 'Tracks', exact: true });
  const signIn = page.getByRole('button', { name: 'Sign in' });
  await expect(home.or(signIn).first()).toBeVisible({ timeout: 30_000 });
  if (!(await home.isVisible())) {
    await signIn.click();
    await page.waitForURL((url) => url.port === '8180' || url.pathname === '/tracks');
    if (new URL(page.url()).port === '8180') {
      await page.getByRole('textbox', { name: 'Email' }).fill(email);
      await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
      await page.getByRole('textbox', { name: 'Password' }).press('Enter');
      await page.waitForLoadState();
      if (new URL(page.url()).port === '8180' && await page.getByRole('link', { name: 'Register' }).isVisible()) {
        await page.getByRole('link', { name: 'Register' }).click();
        await page.getByRole('textbox', { name: 'Email' }).fill(email);
        await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PASSWORD);
        await page.getByRole('textbox', { name: 'Confirm password' }).fill(PASSWORD);
        await page.getByRole('button', { name: 'Register' }).click();
      }
    }
    await page.waitForURL((url) => url.port !== '8180' && !url.pathname.startsWith('/auth/'));
    await page.goto('/tracks');
  }
  await expect(home).toBeVisible({ timeout: 30_000 });
}

/** A second person in a browser of their own, signed in to Tracks. */
export async function another(browser: Browser, email: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await openTracks(page, email);
  return page;
}

/** Runs a strategy that must succeed and answers what it returned. */
export async function does(page: Page, name: string, target: string | null, params: object = {}): Promise<any> {
  const result = await runStrategy(page, name, target, params);
  expect(result.status, `${name}: ${JSON.stringify(result).slice(0, 400)}`).toBe('succeeded');
  return result.ret_val ?? result;
}

/** The version of an entity as the backend holds it now. */
export async function versionOf(page: Page, entityId: string, type = 'tracks.WorkItem'): Promise<number> {
  const { entities } = await api(page, 'POST', 'list_entities/', { type_ids: [type], where: { equal: { field: 'entity_id', value: entityId } } });
  return entities[0].version;
}

export const pathOf = (entityId: string): string => entityId.replace('gc://', '/e/');

export interface Seeded { project: string; items: Record<string, string> }

/** A project of the signed-in person's, deleted when it is their turn again. */
export async function project(page: Page, name: string): Promise<string> {
  const me = await principalId(page);
  const { entities } = await api(page, 'POST', 'list_entities/', { type_ids: ['tracks.Project'], where: { equal: { field: 'owner', value: me } } });
  for (const old of entities.filter((e: any) => e.name === name)) await runStrategy(page, 'DeleteEntity', old.entity_id, {});
  return (await does(page, 'CreateProject', null, { name })).project_id;
}

/** A work item under `parent`: a project or another item. */
export async function workItem(page: Page, parent: string, title: string, type = 'task', more: object = {}): Promise<string> {
  return (await does(page, 'CreateWorkItem', parent, { title, type, ...more })).work_item_id;
}

/** Shares an entity with `other` in a role. */
export async function share(page: Page, entity: string, other: Page, role: 'viewer' | 'editor'): Promise<string> {
  const subject = await principalId(other);
  await does(page, 'CreateGrant', entity, { subject_id: subject, role_name: role });
  return subject;
}

export const row = (page: Page, title: string) => page.getByRole('treeitem', { name: title }).first();
export const dialog = (page: Page, title: string | RegExp) => page.getByRole('dialog', { name: title });
/** A choice in an open picker or menu. */
export const option = (page: Page, name: string) => page.getByRole('option', { name, exact: true });
export const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });

/** A project's settings, reached from its menu; they are a page of the project and not one of its tabs. */
export async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'More for this project' }).click();
  await menuItem(page, 'Settings').click();
  const settings = page.getByRole('region', { name: 'settings' });
  await expect(settings).toBeVisible();
  return settings;
}
