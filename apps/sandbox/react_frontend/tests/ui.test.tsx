import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { Modal } from '../ui';

afterEach(cleanup);

// jsdom has no modal dialogs: this opens one as a browser does, putting the focus on its first control.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    this.querySelector<HTMLElement>('button, input')?.focus();
  };
});

function Opener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Share</button>
      {open && <Modal title="Share it" onClose={() => setOpen(false)}><input data-autofocus aria-label="Who" /></Modal>}
    </>
  );
}

/** A dialog that reads something before it draws its field, as the new sandbox dialog reads the images and sizes. */
function Later({ ready }: { ready: boolean }) {
  return (
    <Modal title="New thing" onClose={() => {}}>
      {ready ? <input data-autofocus aria-label="Name" /> : <p>Loading</p>}
      <button type="button">Elsewhere</button>
    </Modal>
  );
}

describe('a dialog', () => {
  it('gives the focus back to what opened it when it closes, also under React’s development checks', async () => {
    render(<StrictMode><Opener /></StrictMode>);
    const share = screen.getByRole('button', { name: 'Share' });
    share.focus();

    await act(async () => { fireEvent.click(share); });
    expect(document.activeElement).toBe(screen.getByLabelText('Who'));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
    expect(document.activeElement).toBe(share);
  });

  it('gives its field the focus when the field is drawn after it opened', async () => {
    const { rerender } = render(<StrictMode><Later ready={false} /></StrictMode>);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));

    await act(async () => { rerender(<StrictMode><Later ready /></StrictMode>); });
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
  });

  it('leaves the focus where the person put it while its field was not there yet', async () => {
    const { rerender } = render(<StrictMode><Later ready={false} /></StrictMode>);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();

    await act(async () => { rerender(<StrictMode><Later ready /></StrictMode>); });
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe('a dialog’s backdrop', () => {
  const open = () => {
    let closed = 0;
    render(<Modal title="T" onClose={() => { closed += 1; }}><input aria-label="Note" /></Modal>);
    return { dialog: document.querySelector('dialog')!, field: screen.getByLabelText('Note'), closed: () => closed };
  };

  it('closes on a plain click of the backdrop', () => {
    const { dialog, closed } = open();
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(closed()).toBe(1);
  });

  it('stays open when a press inside ends on the backdrop', () => {
    const { dialog, field, closed } = open();
    fireEvent.mouseDown(field);
    fireEvent.click(dialog);
    expect(closed()).toBe(0);
  });
});
