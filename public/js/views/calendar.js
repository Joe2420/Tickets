import { del, get, patch, post } from '../api.js';
import { openModal } from '../modal.js';
import { distBadge, distance, esc, icon, dateOnly, priorityTag, statusBadge, toast } from '../ui.js';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const KIND_LABEL = { reminder: 'Reminder', deadline: 'Deadline' };

export async function render(root, { user, query, navigate }) {
  let today = ymd(new Date()); // replaced by the server's "today" (company time zone) after the first load
  let selected = /^\d{4}-\d{2}-\d{2}$/.test(query.get('date') || '') ? query.get('date') : today;
  let cursor = parse(selected);
  cursor.setDate(1);
  let data = { events: [], tickets: [], today };
  let soon = { events: [], tickets: [], today };

  const gridStart = () => {
    const d = new Date(cursor);
    d.setDate(1 - ((d.getDay() + 6) % 7)); // back to Monday
    return d;
  };

  async function load() {
    const start = gridStart();
    const end = new Date(start);
    end.setDate(end.getDate() + 41);
    [data, soon] = await Promise.all([get(`/calendar?from=${ymd(start)}&to=${ymd(end)}`), get('/upcoming')]);
  }

  const itemsOn = (date) => [
    ...data.events.filter((e) => e.date === date).map((e) => ({ cls: e.kind, label: e.title, time: e.time })),
    ...data.tickets.filter((t) => t.date === date).map((t) => ({ cls: t.overdue ? 'ticket overdue' : 'ticket', label: `#${t.id} ${t.title}` })),
  ];

  function view() {
    const start = gridStart();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const key = ymd(d);
      const items = itemsOn(key);
      const shown = items.slice(0, 3);
      const near = items.length ? distance(key, data.today) : null;
      cells.push(`<button type="button" class="cal-day${near && near.days <= 3 ? ' lvl-' + near.level : ''}${d.getMonth() !== cursor.getMonth() ? ' other' : ''}${key === today ? ' today' : ''}${key === selected ? ' sel' : ''}" data-date="${key}"
          aria-label="${esc(dayFmt.format(d))}${items.length ? `, ${items.length} ${items.length === 1 ? 'entry' : 'entries'}` : ''}" aria-pressed="${key === selected}">
          <span class="cal-top"><span class="cal-n">${d.getDate()}</span>${items.length && near && near.days <= 3 ? `<span class="dist ${near.level}">${esc(near.label)}</span>` : ''}</span>
          ${shown.map((it) => `<span class="cal-chip ${it.cls}"><span>${esc(it.label)}</span></span>`).join('')}
          ${items.length > 3 ? `<span class="cal-more">+${items.length - 3} more</span>` : ''}
        </button>`);
    }

    const evs = data.events.filter((e) => e.date === selected);
    const tks = data.tickets.filter((t) => t.date === selected);
    const canEdit = (e) => user.role === 'manager' || e.created_by === user.id;

    root.innerHTML = `
      <div class="page-head">
        <div><h1>Calendar</h1><p>Reminders and deadlines everyone can see, plus the due dates of your tickets.</p></div>
        <button type="button" class="btn primary" id="add">${icon('plus')}Add entry</button>
      </div>
      <div class="cal-bar">
        <h2 class="cal-title" aria-live="polite">${esc(monthFmt.format(cursor))}</h2>
        <div class="cal-nav">
          <button type="button" class="btn" id="prev" aria-label="Previous month">${icon('chevron').replace('class="i"', 'class="i flip"')}</button>
          <button type="button" class="btn" id="today">Today</button>
          <button type="button" class="btn" id="next" aria-label="Next month">${icon('chevron')}</button>
        </div>
        <div class="cal-legend"><span class="cal-chip reminder"><span>Reminder</span></span><span class="cal-chip deadline"><span>Deadline</span></span><span class="cal-chip ticket"><span>Ticket due</span></span></div>
      </div>
      ${strip()}
      <div class="card cal">
        <div class="cal-head">${WEEKDAYS.map((w) => `<div>${w}</div>`).join('')}</div>
        <div class="cal-grid">${cells.join('')}</div>
      </div>
      <section class="card pad cal-panel">
        <div class="cal-panel-head"><h2 class="section-title" style="margin:0">${esc(dayFmt.format(parse(selected)))}</h2>
          <button type="button" class="btn" id="add-day">${icon('plus')}Add to this day</button></div>
        ${evs.length || tks.length
          ? `<ul class="cal-list">
              ${evs.map((e) => `<li>
                  <span class="cal-chip ${e.kind}"><span>${KIND_LABEL[e.kind]}</span></span>
                  <div class="grow"><div class="t">${e.time ? `<span class="mono faint">${esc(e.time)}</span> ` : ''}${esc(e.title)} ${distBadge(e.date, data.today, e.time)}</div>
                    ${e.notes ? `<div class="m">${esc(e.notes)}</div>` : ''}
                    <div class="m faint">Added by ${esc(e.created_by_name || 'a former employee')}</div></div>
                  ${canEdit(e) ? `<div class="cal-acts"><button type="button" class="btn ghost" data-edit="${e.id}">Edit</button><button type="button" class="btn ghost danger-text" data-del="${e.id}">Delete</button></div>` : ''}
                </li>`).join('')}
              ${tks.map((t) => `<li>
                  <span class="cal-chip ticket${t.overdue ? ' overdue' : ''}"><span>Ticket due</span></span>
                  <div class="grow"><div class="t"><a href="#/tickets/${t.id}"><span class="mono faint">#${t.id}</span> ${esc(t.title)}</a> ${t.status === 'completed' ? '' : distBadge(t.date, data.today)}</div>
                    <div class="m">${esc(t.assignee_name || 'Unassigned')}${t.overdue ? ' · <span class="chip-overdue">overdue</span>' : ''}</div></div>
                  ${priorityTag(t.priority)}${statusBadge(t.status)}
                </li>`).join('')}
            </ul>`
          : '<p class="faint" style="margin:12px 0 0">Nothing planned for this day.</p>'}
      </section>`;
    bind();
  }

  function strip() {
    const items = [
      ...soon.events.map((e) => ({ date: e.date, time: e.time, label: e.title, kind: e.kind })),
      ...soon.tickets.map((t) => ({ date: t.date, label: `#${t.id} ${t.title}`, kind: 'ticket' })),
    ]
      .filter((i) => distance(i.date, soon.today))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''))
      .slice(0, 6);
    if (!items.length) return '';
    return `<div class="cal-strip" role="region" aria-label="Coming up"><b>Coming up</b>${items
      .map((i) => `<button type="button" class="cal-soon" data-jump="${i.date}"><span class="cal-chip ${i.kind}"><span>${esc(i.label)}</span></span>${distBadge(i.date, soon.today, i.time)}</button>`)
      .join('')}</div>`;
  }

  const fields = (e = {}) => `<div class="form-grid">
      <label class="field full"><span>Title</span><input type="text" name="title" maxlength="200" value="${esc(e.title || '')}" required></label>
      <label class="field"><span>Type</span><select name="kind">
        ${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}"${(e.kind || 'reminder') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field"><span>Date</span><input type="date" name="date" value="${esc(e.date || selected)}" required></label>
      <label class="field"><span>Time <em class="faint" style="font-style:normal">(optional)</em></span><input type="time" name="time" value="${esc(e.time || '')}"></label>
      <label class="field full"><span>Notes <em class="faint" style="font-style:normal">(optional)</em></span><textarea name="notes" maxlength="2000">${esc(e.notes || '')}</textarea></label>
    </div>`;
  const read = (f) => ({ title: f.title.value, kind: f.kind.value, date: f.date.value, time: f.time.value || null, notes: f.notes.value });

  async function refresh(focusDate) {
    if (focusDate) {
      selected = focusDate;
      const d = parse(focusDate);
      if (d.getMonth() !== cursor.getMonth() || d.getFullYear() !== cursor.getFullYear()) cursor = new Date(d.getFullYear(), d.getMonth(), 1);
    }
    await load();
    view();
  }

  function bind() {
    const shift = async (n) => {
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + n, 1);
      selected = ymd(cursor);
      await refresh();
    };
    root.querySelector('#prev').addEventListener('click', () => shift(-1));
    root.querySelector('#next').addEventListener('click', () => shift(1));
    root.querySelector('#today').addEventListener('click', () => refresh(today));
    root.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => refresh(b.dataset.jump)));
    root.querySelectorAll('.cal-day').forEach((b) => b.addEventListener('click', () => ((selected = b.dataset.date), view())));
    const add = () =>
      openModal({
        title: 'Add to calendar',
        submitLabel: 'Add',
        fields: fields(),
        onSubmit: async (f) => {
          const body = read(f);
          await post('/events', body);
          toast('Added to the calendar');
          await refresh(body.date);
        },
      });
    root.querySelector('#add').addEventListener('click', add);
    root.querySelector('#add-day').addEventListener('click', add);
    root.querySelectorAll('[data-edit]').forEach((b) =>
      b.addEventListener('click', () => {
        const e = data.events.find((x) => String(x.id) === b.dataset.edit);
        openModal({
          title: 'Edit entry',
          fields: fields(e),
          onSubmit: async (f) => {
            const body = read(f);
            await patch(`/events/${e.id}`, body);
            toast('Saved');
            await refresh(body.date);
          },
        });
      })
    );
    root.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', () => {
        const e = data.events.find((x) => String(x.id) === b.dataset.del);
        openModal({
          title: 'Delete this entry?',
          intro: `“${esc(e.title)}” on ${esc(dateOnly(e.date))} will be removed for everyone.`,
          fields: '',
          submitLabel: 'Delete',
          danger: true,
          onSubmit: async () => {
            await del(`/events/${e.id}`);
            toast('Entry deleted');
            await refresh();
          },
        });
      })
    );
  }

  await load();
  today = data.today || today;
  view();
}
