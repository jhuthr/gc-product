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
    render(<Editor doc={doc(3, 'Reimbursed within 30 days.')} onQuote={() => undefined} />);

    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Reimbursed within 45 days.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toMatchObject({
      strategy_name: 'UpdateDocument', param_config: { body: 'Reimbursed within 45 days.', base_version: 3 },
    });
  });

  it('keeps the text after a stale save, shows the newer body, and saves the merge against it', async () => {
    send.mockRejectedValueOnce(new StrategyError('The document changed', { code: 'conflict', details: { version: 4 } }));
    const { rerender } = render(<Editor doc={doc(3, 'Original.')} onQuote={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Alice’s text.' } });
    rerender(<Editor doc={doc(4, 'Bob’s text.')} onQuote={() => undefined} />);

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

  it('does not quote unsaved text for a comment', () => {
    const onQuote = vi.fn();
    render(<Editor doc={doc(3, 'Saved text.')} onQuote={onQuote} />);
    const area = screen.getByLabelText('Body') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'Changed text.' } });
    area.setSelectionRange(0, 7);

    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }));

    expect(onQuote).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/Save your changes first/);
  });
});
