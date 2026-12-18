import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COPIED_MS, CopyIdButton, CopyStatus, copyIdItem, copyIdLabel, copyText, useCopy } from '../copy';

const ID = 'gc://0g8jrw0ey7/46ykhbgah6y5';
const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const execCommand = vi.fn<(command: string) => boolean>();

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

beforeEach(() => {
  // jsdom has no execCommand; the fallback records what was selected when it ran.
  execCommand.mockReset();
  (document as unknown as { execCommand: typeof execCommand }).execCommand = execCommand;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
});

describe('copying text', () => {
  it('uses the clipboard API where the browser has it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    expect(await copyText(ID)).toBe(true);
    expect(writeText).toHaveBeenCalledWith(ID);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('falls back to a hidden textarea where there is no clipboard API (a non-secure page)', async () => {
    setClipboard(undefined);
    let copied: string | undefined;
    execCommand.mockImplementation(() => {
      const area = document.querySelector('textarea')!;
      copied = area.value.slice(area.selectionStart, area.selectionEnd);
      return true;
    });
    expect(await copyText(ID)).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copied).toBe(ID);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('falls back when the clipboard API refuses, and says when nothing worked', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('NotAllowedError')) });
    execCommand.mockReturnValue(false);
    expect(await copyText(ID)).toBe(false);
    expect(execCommand).toHaveBeenCalledWith('copy');
  });
});

describe('the copy entity id button', () => {
  it('copies the full entity id and shows Copied for a moment', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<CopyIdButton entityId={ID} typeId="stacks.Document" />);
    const button = screen.getByRole('button', { name: 'Copy document id' });
    expect(button.getAttribute('title')).toBe('Copy document id');

    await act(async () => { fireEvent.click(button); });
    expect(writeText).toHaveBeenCalledWith(ID);
    expect(button.dataset.state).toBe('copied');
    expect(screen.getByRole('status').textContent).toBe('Copied');

    act(() => { vi.advanceTimersByTime(COPIED_MS - 1); });
    expect(button.dataset.state).toBe('copied');
    act(() => { vi.advanceTimersByTime(1); });
    expect(button.dataset.state).toBe('idle');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('says so when the browser will not copy', async () => {
    setClipboard(undefined);
    execCommand.mockReturnValue(false);
    render(<CopyIdButton entityId={ID} />);
    const button = screen.getByRole('button', { name: 'Copy entity id' });
    await act(async () => { fireEvent.click(button); });
    expect(button.dataset.state).toBe('failed');
    expect(screen.getByRole('status').textContent).toBe('Couldn’t copy');
  });
});

describe('copying from a menu', () => {
  function Probe() {
    const { state, copy } = useCopy();
    const item = copyIdItem(copy, ID, 'stacks.Folder');
    return (
      <span>
        <button type="button" onClick={item.onSelect}>{item.label}</button>
        <CopyStatus state={state} />
      </span>
    );
  }

  it('names what it copies, with the copy icon, and copies the id it was made for', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const item = copyIdItem(() => undefined, ID, 'stacks.Stack');
    expect(item.label).toBe('Copy stack id');
    expect(item.icon).toBeTruthy();

    vi.useFakeTimers();
    render(<Probe />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy folder id' })); });
    expect(writeText).toHaveBeenCalledWith(ID);
    expect(screen.getByRole('status').textContent).toBe('Copied');
    act(() => { vi.advanceTimersByTime(COPIED_MS); });
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('says Couldn’t copy when nothing worked', async () => {
    setClipboard(undefined);
    execCommand.mockReturnValue(false);
    render(<Probe />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy folder id' })); });
    expect(screen.getByRole('status').textContent).toBe('Couldn’t copy');
  });
});

describe('naming what is copied', () => {
  it.each([
    ['stacks.Stack', 'Copy stack id'],
    ['stacks.Folder', 'Copy folder id'],
    ['stacks.Document', 'Copy document id'],
    ['diagrams.Diagram', 'Copy diagram id'],
    ['other.Thing', 'Copy entity id'],
    [undefined, 'Copy entity id'],
  ])('%s → %s', (typeId, label) => expect(copyIdLabel(typeId)).toBe(label));
});
