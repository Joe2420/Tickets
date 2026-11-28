import { del, get, patch, post } from '../api.js';
import { openModal } from '../modal.js';
import {
  bindFolds, foldOpen, esc, icon, avatar, person, priorityTag, statusBadge, dateOnly, dateTime, ago, toast,
  describeActivity, STATUS_LABEL, PRIORITY_LABEL,
} from '../ui.js';

const opts = (values, labels, cur) =>
  values.map((v) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(labels?.[v] ?? v)}</option>`).join('');

export async function render(root, { user, params, navigate }) {
  const id = Number(params.id);
  const [data, meta, users] = await Promise.all([get(`/tickets/${id}`), get('/meta'), get('/users')]);
  let { ticket: t, comments, activity } = data;

  const isMgr = user.role === 'manager';
  const canStatus = isMgr || t.assignee_id === user.id;

  function view() {
    const assignable = users.filter((u) => u.active);
    root.innerHTML = `
      <div class="crumbs"><a href="#/tickets">Tickets</a>${icon('chevron')}<span class="mono">#${t.id}</span></div>
      <div class="page-head">
        <div style="min-width:0"><h1>${esc(t.title)}${t.archived ? ' <span class="tag-archived">Archived</span>' : ''}</h1>
          <p>Created by ${esc(t.creator_name)} · ${esc(ago(t.created_at))}</p></div>
        <div style="display:flex;gap:10px;align-items:center">${statusBadge(t.status)}
          ${isMgr && t.status === 'completed' ? `<button type="button" class="btn" id="archive">${t.archived ? 'Restore from archive' : 'Archive'}</button>` : ''}
          ${isMgr ? '<button type="button" class="btn danger-text" id="delete">Delete</button>' : ''}</div>
      </div>
      <div class="detail">
        <div class="stack">
          <section class="card pad">
            <h2 class="section-title">Description</h2>
            ${t.description ? `<div class="desc">${esc(t.description)}</div>` : '<span class="faint">No description provided.</span>'}
          </section>
          <section class="card pad">
            <h2 class="section-title">Comments${comments.length ? ` · ${comments.length}` : ''}</h2>
            ${comments.length
              ? comments.map((c) => `<div class="comment">${avatar(c.user_name, 'lg')}
                  <div class="bubble"><span class="who">${esc(c.user_name)}</span><span class="when">${esc(ago(c.created_at))}</span>
                  <p>${esc(c.body)}</p></div></div>`).join('')
              : '<p class="faint" style="margin:0 0 4px">No comments yet.</p>'}
            <form id="comment-form" style="margin-top:18px">
              <label class="field"><span class="sr">Add a comment</span>
                <textarea id="comment-body" placeholder="Write a comment…" maxlength="5000"></textarea></label>
              <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:10px;align-items:center">
                <span class="error-msg" id="comment-err"></span>
                <button class="btn primary" type="submit">Comment</button>
              </div>
            </form>
          </section>
          <details class="card pad fold" data-fold="ticket-history"${foldOpen('ticket-history')}>
            <summary><h2 class="section-title">Activity history · ${activity.length}</h2>${icon('down')}</summary>
            <ul class="history">
              ${activity.map((a) => `<li><span>${describeActivity(a)}</span><time title="${esc(dateTime(a.created_at))}">${esc(ago(a.created_at))}</time></li>`).join('')}
            </ul>
          </details>
        </div>
        <aside class="card props">
          <div class="card-head"><h2>Details</h2></div>
          <div class="prop"><label for="p-status">Status</label>
            ${canStatus ? `<select id="p-status">${opts(meta.statuses, STATUS_LABEL, t.status)}</select>` : `<span class="ro">${statusBadge(t.status)}</span>`}</div>
          <div class="prop"><label for="p-priority">Priority</label>
            ${isMgr ? `<select id="p-priority">${opts(meta.priorities, PRIORITY_LABEL, t.priority)}</select>` : `<span class="ro">${priorityTag(t.priority)}</span>`}</div>
          <div class="prop"><label for="p-assignee">Assignee</label>
            ${isMgr
              ? `<select id="p-assignee"><option value="">Unassigned</option>${assignable.map((u) => `<option value="${u.id}"${u.id === t.assignee_id ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select>`
              : `<span class="ro">${person(t.assignee_name)}</span>`}</div>
          <div class="prop"><label for="p-due">Due date</label>
            ${isMgr ? `<input type="date" id="p-due" value="${esc(t.due_date || '')}">`
              : `<span class="ro ${t.overdue ? 'chip-overdue' : ''}">${t.due_date ? esc(dateOnly(t.due_date)) + (t.overdue ? ' · overdue' : '') : '—'}</span>`}</div>
          <div class="prop"><span class="k">Created</span><span class="ro">${esc(dateTime(t.created_at))}</span></div>
          ${t.completed_at ? `<div class="prop"><span class="k">Completed</span><span class="ro">${esc(dateTime(t.completed_at))}</span></div>` : ''}
        </aside>
      </div>`;
    bindFolds(root);
    bind();
  }

  async function reload() {
    const fresh = await get(`/tickets/${id}`);
    ({ ticket: t, comments, activity } = fresh);
    view();
  }

  async function update(changes, selectEl) {
    try {
      await patch(`/tickets/${id}`, changes);
      toast('Ticket updated');
      await reload();
    } catch (e) {
      toast(e.message, 'err');
      await reload(); // restore the real values in the controls
    }
  }

  function bind() {
    const map = { 'p-status': 'status', 'p-priority': 'priority', 'p-assignee': 'assignee_id', 'p-due': 'due_date' };
    for (const [elId, field] of Object.entries(map)) {
      root.querySelector('#' + elId)?.addEventListener('change', (e) => update({ [field]: e.target.value || null }));
    }
    root.querySelector('#archive')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try {
        await post(`/tickets/${id}/archive`, { archived: !t.archived });
        toast(t.archived ? 'Restored from the archive' : 'Archived: hidden from lists and boards');
      } catch (ex) {
        toast(ex.message, 'err');
      }
      await reload();
    });
    root.querySelector('#delete')?.addEventListener('click', () =>
      openModal({
        title: `Delete ticket #${t.id}?`,
        intro: `“${esc(t.title)}” will be permanently deleted together with its ${comments.length} ${comments.length === 1 ? 'comment' : 'comments'} and its activity history. This cannot be undone.`,
        fields: '',
        submitLabel: 'Delete permanently',
        danger: true,
        onSubmit: async () => {
          await del(`/tickets/${id}`);
          toast(`Ticket #${id} deleted`);
          navigate('/tickets');
        },
      })
    );
    const form = root.querySelector('#comment-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = form.querySelector('#comment-body').value.trim();
      const err = form.querySelector('#comment-err');
      if (!body) {
        err.textContent = 'Write something first.';
        return;
      }
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        await post(`/tickets/${id}/comments`, { body });
        await reload();
      } catch (ex) {
        err.textContent = ex.message;
        btn.disabled = false;
      }
    });
  }

  view();
  root.classList.add("rise");
  root.addEventListener("animationend", () => root.classList.remove("rise"), { once: true });
}
