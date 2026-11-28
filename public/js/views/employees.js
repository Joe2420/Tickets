import { get, post, patch } from '../api.js';
import { esc, icon, avatar, toast } from '../ui.js';
import { openModal } from '../modal.js';

export async function render(root, { user, navigate }) {
  const [stats, users] = await Promise.all([get('/employees'), get('/users')]);
  const byId = new Map(stats.map((s) => [s.id, s]));
  const rows = users
    .map((u) => ({ ...u, ...(byId.get(u.id) || { assigned: 0, open: 0, completed: 0, overdue: 0 }) }))
    .sort((a, b) => b.active - a.active || b.open - a.open || a.name.localeCompare(b.name));

  const num = (n, cls = '') => `<td class="num ${n ? cls : 'faint'}">${n}</td>`;

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Employees</h1><p class="keep">Workload per person. Select a row to see their tickets.</p></div>
      <button class="btn primary" id="add">${icon('plus')}Add employee</button>
    </div>
    <div class="card table-wrap"><table>
      <thead><tr><th scope="col">Employee</th><th scope="col">Role</th><th scope="col" class="num">Assigned</th>
        <th scope="col" class="num">Open</th><th scope="col" class="num">Completed</th><th scope="col" class="num">Overdue</th>
        <th scope="col"><span class="sr">Actions</span></th></tr></thead>
      <tbody>
      ${rows.map((u) => `
        <tr data-id="${u.id}" class="${u.active ? '' : 'inactive'}" tabindex="0">
          <td><span class="person">${avatar(u.name, '')}<span><b style="font-weight:600">${esc(u.name)}</b><br><span class="faint" style="font-size:12.5px">${esc(u.email)}</span></span></span></td>
          <td><span class="badge">${esc(u.role)}</span>${u.active ? '' : ' <span class="badge">Inactive</span>'}${u.id === user.id ? ' <span class="faint">(you)</span>' : ''}</td>
          ${num(u.assigned)}${num(u.open)}${num(u.completed)}${num(u.overdue, 'chip-overdue')}
          <td class="actions">
            <button class="btn ghost" data-act="edit" data-id="${u.id}">Edit</button>
            <button class="btn ghost" data-act="pw" data-id="${u.id}">Reset password</button>
            ${u.id === user.id ? '' : `<button class="btn ghost" data-act="toggle" data-id="${u.id}">${u.active ? 'Deactivate' : 'Reactivate'}</button>`}
          </td>
        </tr>`).join('')}
      </tbody>
    </table></div>`;

  const reload = () => render(root, { user, navigate });
  const find = (id) => rows.find((r) => r.id === Number(id));

  root.querySelector('#add').addEventListener('click', () =>
    openModal({
      title: 'Add employee',
      submitLabel: 'Add employee',
      fields: `<div class="form-grid">
        <label class="field full"><span>Full name</span><input type="text" name="name" maxlength="100" required></label>
        <label class="field full"><span>Email</span><input type="email" name="email" autocomplete="off" required></label>
        <label class="field"><span>Role</span><select name="role"><option value="employee">Employee</option><option value="manager">Manager</option></select></label>
        <label class="field"><span>Temporary password</span><input type="text" name="password" minlength="8" autocomplete="off" required>
          <div class="hint">At least 8 characters. Share it securely.</div></label></div>`,
      onSubmit: async (f) => {
        await post('/users', { name: f.name.value, email: f.email.value, role: f.role.value, password: f.password.value });
        toast(`${f.name.value.trim()} was added`);
        reload();
      },
    })
  );

  root.querySelector('tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) {
      const tr = e.target.closest('tr[data-id]');
      if (tr) navigate(`/tickets?assignee=${tr.dataset.id}`);
      return;
    }
    const u = find(btn.dataset.id);
    if (btn.dataset.act === 'edit') {
      openModal({
        title: `Edit ${u.name}`,
        fields: `<div class="form-grid">
          <label class="field full"><span>Full name</span><input type="text" name="name" maxlength="100" value="${esc(u.name)}" required></label>
          <label class="field full"><span>Role</span><select name="role"${u.id === user.id ? ' disabled' : ''}>
            <option value="employee"${u.role === 'employee' ? ' selected' : ''}>Employee</option>
            <option value="manager"${u.role === 'manager' ? ' selected' : ''}>Manager</option></select>
            ${u.id === user.id ? '<div class="hint">You cannot change your own role.</div>' : ''}</label></div>`,
        onSubmit: async (f) => {
          const body = { name: f.name.value };
          if (u.id !== user.id) body.role = f.role.value;
          await patch(`/users/${u.id}`, body);
          toast('Saved');
          reload();
        },
      });
    } else if (btn.dataset.act === 'pw') {
      openModal({
        title: `Reset password for ${u.name}`,
        submitLabel: 'Set password',
        fields: `<label class="field"><span>New password</span><input type="text" name="password" minlength="8" autocomplete="off" required>
          <div class="hint">At least 8 characters. Existing sessions are kept; tell the person their new password.</div></label>`,
        onSubmit: async (f) => {
          await patch(`/users/${u.id}`, { password: f.password.value });
          toast('Password updated');
        },
      });
    } else if (btn.dataset.act === 'toggle') {
      const deactivating = u.active;
      openModal({
        title: deactivating ? `Deactivate ${u.name}?` : `Reactivate ${u.name}?`,
        intro: deactivating
          ? `${esc(u.name)} will be signed out and can no longer sign in. Their tickets stay as they are${u.open ? ` (${u.open} still open — consider reassigning them)` : ''}.`
          : `${esc(u.name)} will be able to sign in again.`,
        submitLabel: deactivating ? 'Deactivate' : 'Reactivate',
        fields: '',
        onSubmit: async () => {
          await patch(`/users/${u.id}`, { active: !deactivating });
          toast(deactivating ? 'Employee deactivated' : 'Employee reactivated');
          reload();
        },
      });
    }
  });
  root.querySelector('tbody').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('tr[data-id]')) e.target.click();
  });
}
