import { get, post } from '../api.js';
import { esc, icon, toast, PRIORITY_LABEL } from '../ui.js';

export async function render(root, { navigate }) {
  const [meta, users] = await Promise.all([get('/meta'), get('/users')]);

  root.innerHTML = `
    <div class="crumbs"><a href="#/tickets">Tickets</a>${icon('chevron')}<span>New</span></div>
    <div class="page-head"><div><h1>Create ticket</h1><p>Describe what is needed. You can add comments and update status later.</p></div></div>
    <form class="card pad" id="form" style="max-width:760px" novalidate>
      <div class="form-grid">
        <label class="field full"><span>Title</span>
          <input type="text" id="title" maxlength="200" placeholder="e.g. Replace the broken projector in room 3" required></label>
        <label class="field full"><span>Description</span>
          <textarea id="description" maxlength="10000" placeholder="What happened, what is needed, and any context that helps."></textarea></label>
        <label class="field"><span>Category</span>
          <select id="category">${meta.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
        <label class="field"><span>Priority</span>
          <select id="priority">${meta.priorities.map((p) => `<option value="${p}"${p === 'medium' ? ' selected' : ''}>${PRIORITY_LABEL[p]}</option>`).join('')}</select></label>
        <label class="field"><span>Assign to <em class="faint" style="font-style:normal">(optional)</em></span>
          <select id="assignee"><option value="">Leave unassigned</option>${users.filter((u) => u.active).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Due date <em class="faint" style="font-style:normal">(optional)</em></span>
          <input type="date" id="due"></label>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:10px;margin-top:22px">
        <span class="error-msg" id="err" role="alert"></span>
        <a class="btn ghost" href="#/tickets">Cancel</a>
        <button class="btn primary" type="submit">Create ticket</button>
      </div>
    </form>`;

  const form = root.querySelector('#form');
  const err = root.querySelector('#err');
  root.querySelector('#title').focus();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const title = form.querySelector('#title').value.trim();
    if (!title) {
      err.textContent = 'A title is required.';
      form.querySelector('#title').focus();
      return;
    }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const t = await post('/tickets', {
        title,
        description: form.querySelector('#description').value,
        category: form.querySelector('#category').value,
        priority: form.querySelector('#priority').value,
        assignee_id: form.querySelector('#assignee').value || null,
        due_date: form.querySelector('#due').value || null,
      });
      toast(`Ticket #${t.id} created`);
      navigate(`/tickets/${t.id}`);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}
