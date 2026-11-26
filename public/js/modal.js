import { esc } from './ui.js';

// Small accessible dialog built on <dialog>. `fields` is trusted HTML built by the caller (escape user data with esc()).
// onSubmit(form) may throw; the message is shown inside the dialog and it stays open.
export function openModal({ title, intro = '', fields, submitLabel = 'Save', danger = false, onSubmit }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.innerHTML = `
    <form novalidate>
      <h2>${esc(title)}</h2>
      ${intro ? `<p class="muted" style="margin:6px 0 0">${intro}</p>` : ''}
      <div class="modal-body">${fields}</div>
      <div class="error-msg" role="alert"></div>
      <div class="modal-actions">
        <button type="button" class="btn ghost" data-close>Cancel</button>
        <button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(submitLabel)}</button>
      </div>
    </form>`;
  document.body.append(dlg);
  const form = dlg.querySelector('form');
  const err = dlg.querySelector('.error-msg');
  const submit = dlg.querySelector('[type=submit]');
  dlg.addEventListener('close', () => dlg.remove());
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    submit.disabled = true;
    try {
      await onSubmit(form);
      dlg.close();
    } catch (ex) {
      err.textContent = ex.message;
      submit.disabled = false;
    }
  });
  dlg.showModal();
  form.querySelector('input:not([disabled]), select:not([disabled])')?.focus();
  return dlg;
}
