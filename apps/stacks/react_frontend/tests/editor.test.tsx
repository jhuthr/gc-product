import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  useWebSocketConsumer: () => ({ sendStrategyRequest: send }),
}));

import { StrategyError } from '@graphcore/react-kernel';
import { Editor } from '../DocumentView';
import type { DocumentEntity } from '../shared';

afterEach(() => { cleanup(); send.mockReset(); });

const doc = (version: number, body: string): DocumentEntity =>
  ({ entity_id: 'gc://b/d1', entity_type_id: 'stacks.Document', title: 'Expenses', body, version });

describe('the editor', () => {
  it('saves the whole body against the version it loaded', async () => {
    send.mockResolvedValue({ version: 4 });
    render(<Editor doc={doc(3, 'Reimbursed within 30 days.')} onSelect={() => undefined} />);

    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Reimbursed within 45 days.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toMatchObject({
      strategy_name: 'UpdateDocument', param_config: { body: 'Reimbursed within 45 days.', base_version: 3 },
    });
  });

  it('keeps the text after a stale save, shows the newer body, and saves the merge against it', async () => {
    send.mockRejectedValueOnce(new StrategyError('The document changed', { code: 'conflict', details: { version: 4 } }));
    const { rerender } = render(<Editor doc={doc(3, 'Original.')} onSelect={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Alice’s text.' } });
    rerender(<Editor doc={doc(4, 'Bob’s text.')} onSelect={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Saved by someone else (version 4)')).toBeTruthy();
    expect((screen.getByLabelText('Body') as HTMLTextAreaElement).value).toBe('Alice’s text.');
    expect(screen.getByText('Bob’s text.')).toBeTruthy();

    send.mockResolvedValueOnce({ version: 5 });
    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Bob’s text. Alice’s text.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save merged text' }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1][0].param_config).toEqual({ body: 'Bob’s text. Alice’s text.', base_version: 4 });
  });

  it('offers a comment on selected saved text, quoting it with its offset in code points', () => {
    const onSelect = vi.fn();
    render(<Editor doc={doc(3, '🚀 Saved text.')} onSelect={onSelect} />);
    const area = screen.getByLabelText('Body') as HTMLTextAreaElement;
    area.setSelectionRange(3, 8);

    fireEvent.mouseUp(area, { clientX: 100, clientY: 50 });

    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'Saved', start: 2, blocked: undefined }));
  });

  it('does not let unsaved text be quoted for a comment', () => {
    const onSelect = vi.fn();
    render(<Editor doc={doc(3, 'Saved text.')} onSelect={onSelect} />);
    const area = screen.getByLabelText('Body') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'Changed text.' } });
    area.setSelectionRange(0, 7);

    fireEvent.mouseUp(area, { clientX: 100, clientY: 50 });

    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ blocked: 'Save your changes to comment' }));
  });
});
