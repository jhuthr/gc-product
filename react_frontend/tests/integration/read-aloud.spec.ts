import { expect, test, type Page } from '@playwright/test';
import { openWorkspace, runStrategy } from './workspace';

// Speech comes from the deployment's AUDIO_SPEECH_MODEL, so this needs that
// provider's key (OPENAI_API_KEY) in the backend's environment.
test.describe.configure({ timeout: 120_000 });

const BODY = [
  '# Wedding plan',
  '',
  'The venue is booked. The florist comes at noon.',
  '',
  '```',
  'npm run build',
  '```',
  '',
  'Invitations went out today.',
].join('\n');

const highlighted = (page: Page) =>
  page.evaluate(() => String((CSS as any).highlights.get('stacks-read-aloud')?.values().next().value ?? ''));

async function openDocument(page: Page): Promise<void> {
  await openWorkspace(page);
  const stack = await runStrategy(page, 'CreateStack', null, { name: `Read aloud ${Date.now()}` });
  expect(stack.status).toBe('succeeded');
  const doc = await runStrategy(page, 'CreateDocument', stack.ret_val.stack_id, { title: 'Plan', body: BODY });
  expect(doc.status).toBe('succeeded');
  await page.goto(`/e/${doc.ret_val.document_id.replace('gc://', '')}`);
  await expect(page.getByRole('heading', { name: 'Wedding plan' })).toBeVisible();
}

test('a document is read aloud a sentence at a time, its sentence highlighted, without its code', async ({ page }) => {
  await openDocument(page);

  await page.getByRole('button', { name: 'Read aloud' }).click();

  const player = page.getByTestId('read-aloud');
  await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
  await expect(player.getByRole('slider', { name: 'Sentence' })).toHaveAttribute('aria-valuetext', 'Sentence 1 of 4');
  await expect.poll(() => highlighted(page)).toBe('Wedding plan');
  await expect(player).toHaveAttribute('data-part', '1', { timeout: 30_000 });
  await expect.poll(() => highlighted(page)).toBe('The venue is booked.');

  await player.getByRole('button', { name: 'Stop reading' }).click();
  await expect(player).toHaveCount(0);
  await expect.poll(() => highlighted(page)).toBe('');
});

test('selected text is read on its own, or from there to the end', async ({ page }) => {
  await openDocument(page);

  const select = () => page.getByText('The venue is booked.', { exact: false }).evaluate((element) => {
    const text = element.firstChild as Text;
    const start = text.data.indexOf('The florist');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 'The florist comes at noon.'.length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const read = page.getByRole('group', { name: 'Read aloud' });
  const player = page.getByTestId('read-aloud');

  await select();
  await read.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(player.getByRole('slider', { name: 'Sentence' })).toHaveAttribute('aria-valuetext', 'Sentence 1 of 1', { timeout: 30_000 });
  await expect.poll(() => highlighted(page), { timeout: 30_000 }).toBe('The florist comes at noon.');

  await select();
  await read.getByRole('button', { name: 'From here' }).click();
  await expect(player.getByRole('slider', { name: 'Sentence' })).toHaveAttribute('aria-valuetext', 'Sentence 1 of 2', { timeout: 30_000 });
  await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
});
