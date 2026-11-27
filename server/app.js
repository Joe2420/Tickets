import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSession, hashPassword, purgeExpiredSessions, userFromToken, verifyPassword } from './auth.js';

export const STATUSES = ['open', 'in_progress', 'waiting', 'completed'];
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const EVENT_KINDS = ['reminder', 'deadline'];

const PUBLIC_DIR = resolve(fileURLToPath(new URL('../public', import.meta.url)));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);

const now = () => new Date().toISOString();

// Calendar date as 'YYYY-MM-DD' (year range limited to what PostgreSQL DATE and the UI handle sensibly).
const isDate = (v) => {
  if (typeof v !== 'string' || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

// Database ids are 32-bit integers; anything else cannot exist, so it is simply "not found".
const idParam = (v, what = 'Ticket') => {
  if (!/^\d{1,9}$/.test(String(v))) throw new HttpError(404, `${what} not found`);
  return Number(v);
};

function text(v, field, { max, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} is required`);
    return '';
  }
  if (typeof v !== 'string') throw bad(`${field} must be text`);
  if (v.includes('\u0000')) throw bad(`${field} contains invalid characters`); // PostgreSQL cannot store NUL bytes
  const t = v.trim();
  if (required && !t) throw bad(`${field} is required`);
  if (t.length > max) throw bad(`${field} is too long (max ${max} characters)`);
  return t;
}
const oneOf = (v, list, field) => {
  if (!list.includes(v)) throw bad(`${field} must be one of: ${list.join(', ')}`);
  return v;
};

// `category` (the removed department field) stays in the database but is no longer part of the API.
const shapeTicket = ({ category, ...r }) => ({ ...r, overdue: !!r.overdue, archived: !!r.archived });

export function createApp(db, { timezone = 'UTC' } = {}) {
  // "Today" for overdue checks is the calendar date in the company's time zone (Render itself runs on UTC).
  // The zone name is validated here and checked against pg_timezone_names at startup.
  if (!/^[A-Za-z0-9_+\-/]+$/.test(timezone)) throw new Error('Invalid time zone name');
  const TODAY_SQL = `(now() AT TIME ZONE '${timezone}')::date`;
  const OVERDUE_SQL = `(t.status != 'completed' AND t.due_date IS NOT NULL AND t.due_date < ${TODAY_SQL})`;
  // Archived tickets (hidden by a manager's button, only possible for finished tickets) stay out of lists, boards and the calendar. Never deleted.
  const ARCHIVED_SQL = `(t.archived_at IS NOT NULL)`;
  const TICKET_SELECT = `
    SELECT t.*, a.name AS assignee_name, cr.name AS creator_name, ${OVERDUE_SQL} AS overdue, ${ARCHIVED_SQL} AS archived
    FROM tickets t
    LEFT JOIN users a ON a.id = t.assignee_id
    LEFT JOIN users cr ON cr.id = t.creator_id`;

  const routes = [];
  const route = (method, path, handler, { auth = true, manager = false } = {}) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, handler, auth, manager });
  };

  const scope = (user) =>
    user.role === 'manager'
      ? { sql: '1=1', params: [] }
      : { sql: '(t.creator_id = ? OR t.assignee_id = ?)', params: [user.id, user.id] };

  // `x` is either `db` or a transaction handle, so activity rows commit together with the change they describe.
  const log = (x, ticketId, userId, type, detail = {}) =>
    x.run('INSERT INTO activity (ticket_id, user_id, type, detail, created_at) VALUES (?, ?, ?, ?::jsonb, ?)', [
      ticketId,
      userId,
      type,
      JSON.stringify(detail),
      now(),
    ]);

  const getTicket = async (x, id, user, lock = false) => {
    const t = await x.get(`${TICKET_SELECT} WHERE t.id = ?${lock ? ' FOR UPDATE OF t' : ''}`, [id]);
    if (!t) throw new HttpError(404, 'Ticket not found');
    if (user.role !== 'manager' && t.creator_id !== user.id && t.assignee_id !== user.id) {
      throw new HttpError(404, 'Ticket not found');
    }
    return t;
  };

  const activityRows = (whereSql, params, limit) =>
    db.all(
      `SELECT a.id, a.ticket_id, a.type, a.detail, a.created_at, u.name AS user_name, t.title AS ticket_title
         FROM activity a
         JOIN tickets t ON t.id = a.ticket_id
         LEFT JOIN users u ON u.id = a.user_id
        WHERE ${whereSql}
        ORDER BY a.id DESC LIMIT ?`,
      [...params, limit]
    );

  const userName = async (x, id) => (id ? ((await x.get('SELECT name FROM users WHERE id = ?', [id]))?.name ?? null) : null);

  const parseAssignee = async (x, v) => {
    const s = String(v);
    if (!/^\d{1,9}$/.test(s) || !(await x.get('SELECT 1 AS ok FROM users WHERE id = ? AND active', [Number(s)]))) {
      throw bad('Assignee not found');
    }
    return Number(s);
  };

  // ---------- auth ----------
  const attempts = new Map();
  route(
    'POST',
    '/api/login',
    async ({ body, ip }) => {
      const email = text(body.email, 'Email', { max: 200, required: true }).toLowerCase();
      const key = `${ip}|${email}`;
      const rec = attempts.get(key) ?? { n: 0, since: Date.now() };
      if (Date.now() - rec.since > 15 * 60e3) Object.assign(rec, { n: 0, since: Date.now() });
      if (rec.n >= 10) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
      const u = await db.get('SELECT * FROM users WHERE lower(email) = ?', [email]);
      const ok = u && u.active && typeof body.password === 'string' && verifyPassword(body.password, u.password_hash, u.salt);
      if (!ok) {
        rec.n++;
        attempts.set(key, rec);
        throw new HttpError(401, 'Incorrect email or password');
      }
      attempts.delete(key);
      const token = await createSession(db, u.id);
      await purgeExpiredSessions(db).catch(() => {});
      return { token, user: { id: u.id, name: u.name, email: u.email, role: u.role } };
    },
    { auth: false }
  );
  route('POST', '/api/logout', async ({ token }) => {
    await db.run('DELETE FROM sessions WHERE token = ?', [token]);
    return { ok: true };
  });
  route('GET', '/api/me', ({ user }) => ({ user }));
  route('POST', '/api/me/password', async ({ user, body, token }) => {
    const u = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
    if (typeof body.current !== 'string' || !verifyPassword(body.current, u.password_hash, u.salt)) {
      throw bad('Your current password is incorrect');
    }
    if (typeof body.password !== 'string' || body.password.length < 8) throw bad('Password must be at least 8 characters');
    const { hash, salt } = hashPassword(body.password);
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?', [hash, salt, user.id]);
      await tx.run('DELETE FROM sessions WHERE user_id = ? AND token != ?', [user.id, token]);
    });
    return { ok: true };
  });
  route('GET', '/api/meta', () => ({ statuses: STATUSES, priorities: PRIORITIES, eventKinds: EVENT_KINDS }));

  // ---------- users ----------
  route('GET', '/api/users', ({ user }) =>
    db.all(
      `SELECT id, name, email, role, active FROM users ${user.role === 'manager' ? '' : 'WHERE active'} ORDER BY lower(name), id`
    )
  );
  route(
    'POST',
    '/api/users',
    async ({ body }) => {
      const name = text(body.name, 'Name', { max: 100, required: true });
      const email = text(body.email, 'Email', { max: 200, required: true }).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Email is not valid');
      const role = oneOf(body.role ?? 'employee', ['manager', 'employee'], 'Role');
      const pw = typeof body.password === 'string' ? body.password : '';
      if (pw.length < 8) throw bad('Password must be at least 8 characters');
      if (await db.get('SELECT 1 AS ok FROM users WHERE lower(email) = ?', [email])) throw new HttpError(409, 'That email is already in use');
      const { hash, salt } = hashPassword(pw);
      let row;
      try {
        row = await db.get(
          `INSERT INTO users (name, email, role, password_hash, salt, active, created_at)
           VALUES (?, ?, ?, ?, ?, TRUE, ?) RETURNING id`,
          [name, email, role, hash, salt, now()]
        );
      } catch (e) {
        if (e.code === '23505') throw new HttpError(409, 'That email is already in use'); // lost a race with another request
        throw e;
      }
      return { id: row.id, name, email, role, active: true };
    },
    { manager: true }
  );
  route(
    'PATCH',
    '/api/users/:id',
    async ({ params, body, user }) => {
      const id = idParam(params.id, 'User');
      if (!(await db.get('SELECT 1 AS ok FROM users WHERE id = ?', [id]))) throw new HttpError(404, 'User not found');
      const sets = [];
      const vals = [];
      if (body.name !== undefined) (sets.push('name = ?'), vals.push(text(body.name, 'Name', { max: 100, required: true })));
      if (body.role !== undefined) {
        if (id === user.id) throw bad('You cannot change your own role');
        sets.push('role = ?');
        vals.push(oneOf(body.role, ['manager', 'employee'], 'Role'));
      }
      if (body.active !== undefined) {
        if (id === user.id) throw bad('You cannot deactivate your own account');
        sets.push('active = ?');
        vals.push(!!body.active);
      }
      if (body.password !== undefined) {
        if (typeof body.password !== 'string' || body.password.length < 8) throw bad('Password must be at least 8 characters');
        const { hash, salt } = hashPassword(body.password);
        sets.push('password_hash = ?', 'salt = ?');
        vals.push(hash, salt);
      }
      if (!sets.length) throw bad('Nothing to update');
      return db.tx(async (tx) => {
        await tx.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
        if (body.active === false) await tx.run('DELETE FROM sessions WHERE user_id = ?', [id]);
        return tx.get('SELECT id, name, email, role, active FROM users WHERE id = ?', [id]);
      });
    },
    { manager: true }
  );

  // ---------- tickets ----------
  const SORTS = {
    id: 't.id',
    title: 'lower(t.title)',
    priority: `CASE t.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END`,
    status: `CASE t.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'waiting' THEN 3 ELSE 4 END`,
    assignee: 'lower(a.name)',
    created: 't.created_at',
    due: `(t.due_date IS NULL), t.due_date`,
  };

  route('GET', '/api/tickets', ({ user, query }) => {
    const sc = scope(user);
    const where = [sc.sql];
    const params = [...sc.params];
    const q = (query.q || '').replace(/\u0000/g, '').trim();
    if (q) {
      where.push('(t.title ILIKE ? OR t.description ILIKE ? OR CAST(t.id AS TEXT) = ?)');
      params.push(`%${q}%`, `%${q}%`, q.replace(/^#/, ''));
    }
    if (query.status === 'active') where.push(`t.status != 'completed'`);
    else if (STATUSES.includes(query.status)) (where.push('t.status = ?'), params.push(query.status));
    if (PRIORITIES.includes(query.priority)) (where.push('t.priority = ?'), params.push(query.priority));
    if (query.assignee === 'me') (where.push('t.assignee_id = ?'), params.push(user.id));
    else if (query.assignee === 'none') where.push('t.assignee_id IS NULL');
    else if (/^\d{1,9}$/.test(query.assignee || '')) (where.push('t.assignee_id = ?'), params.push(Number(query.assignee)));
    if (query.overdue === '1') where.push(OVERDUE_SQL);
    // Old finished tickets are hidden unless asked for, or when the user is searching (so nothing is ever unfindable).
    if (query.archived !== '1' && !q) where.push(`NOT ${ARCHIVED_SQL}`);
    const sort = SORTS[query.sort] || SORTS.created;
    const asc = query.dir === 'asc';
    // NULLS FIRST/LAST reproduces the previous (SQLite) ordering, where NULL counts as the smallest value.
    return db
      .all(
        `${TICKET_SELECT} WHERE ${where.join(' AND ')}
         ORDER BY ${sort} ${asc ? 'ASC NULLS FIRST' : 'DESC NULLS LAST'}, t.id DESC LIMIT 500`,
        params
      )
      .then((rows) => rows.map(shapeTicket));
  });

  route('POST', '/api/tickets', async ({ user, body }) => {
    const title = text(body.title, 'Title', { max: 200, required: true });
    const description = text(body.description, 'Description', { max: 10000 });
    const priority = oneOf(body.priority ?? 'medium', PRIORITIES, 'Priority');
    const assignee = body.assignee_id ? await parseAssignee(db, body.assignee_id) : null;
    let due = null;
    if (body.due_date) {
      if (!isDate(body.due_date)) throw bad('Due date must be a valid date');
      due = body.due_date;
    }
    const ts = now();
    const id = await db.tx(async (tx) => {
      const r = await tx.get(
        `INSERT INTO tickets (title, description, priority, status, creator_id, assignee_id, due_date, created_at, updated_at)
         VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?) RETURNING id`,
        [title, description, priority, user.id, assignee, due, ts, ts]
      );
      await log(tx, r.id, user.id, 'ticket_created', {});
      if (assignee) await log(tx, r.id, user.id, 'ticket_assigned', { to: await userName(tx, assignee) });
      return r.id;
    });
    return shapeTicket(await db.get(`${TICKET_SELECT} WHERE t.id = ?`, [id]));
  });

  route('GET', '/api/tickets/:id', async ({ user, params }) => {
    const t = await getTicket(db, idParam(params.id), user);
    const comments = await db.all(
      `SELECT c.id, c.body, c.created_at, c.user_id, u.name AS user_name
         FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.ticket_id = ? ORDER BY c.id`,
      [t.id]
    );
    const activity = await activityRows('a.ticket_id = ?', [t.id], 200);
    return { ticket: shapeTicket(t), comments, activity };
  });

  route('PATCH', '/api/tickets/:id', async ({ user, params, body }) => {
    const id = idParam(params.id);
    return db.tx(async (tx) => {
      const t = await getTicket(tx, id, user, true); // row lock: concurrent edits queue up instead of overwriting each other
      const isManager = user.role === 'manager';
      const isAssignee = t.assignee_id === user.id;
      const keys = Object.keys(body);
      if (!keys.length) throw bad('Nothing to update');
      if (!isManager) {
        if (!isAssignee) throw new HttpError(403, 'Only the assignee or a manager can update this ticket');
        if (keys.some((k) => k !== 'status')) throw new HttpError(403, 'You can only change the status of tickets assigned to you');
      }
      const sets = [];
      const vals = [];
      const events = [];

      if (body.title !== undefined) {
        sets.push('title = ?');
        vals.push(text(body.title, 'Title', { max: 200, required: true }));
      }
      if (body.description !== undefined) {
        sets.push('description = ?');
        vals.push(text(body.description, 'Description', { max: 10000 }));
      }
      if (body.priority !== undefined && body.priority !== t.priority) {
        sets.push('priority = ?');
        vals.push(oneOf(body.priority, PRIORITIES, 'Priority'));
        events.push(['ticket_updated', { field: 'priority', from: t.priority, to: body.priority }]);
      }
      if (body.due_date !== undefined && (body.due_date || null) !== t.due_date) {
        if (body.due_date && !isDate(body.due_date)) throw bad('Due date must be a valid date');
        sets.push('due_date = ?');
        vals.push(body.due_date || null);
        events.push(['ticket_updated', { field: 'due date', from: t.due_date, to: body.due_date || null }]);
      }
      if (body.assignee_id !== undefined) {
        const a = body.assignee_id ? await parseAssignee(tx, body.assignee_id) : null;
        if (a !== t.assignee_id) {
          sets.push('assignee_id = ?');
          vals.push(a);
          events.push(['ticket_assigned', { to: await userName(tx, a), from: await userName(tx, t.assignee_id) }]);
        }
      }
      if (body.status !== undefined && body.status !== t.status) {
        const status = oneOf(body.status, STATUSES, 'Status');
        sets.push('status = ?', 'completed_at = ?');
        vals.push(status, status === 'completed' ? now() : null);
        if (status !== 'completed' && t.archived_at) {
          sets.push('archived_at = NULL'); // reopening a ticket brings it back
          events.push(['ticket_unarchived', {}]);
        }
        events.push(['status_changed', { from: t.status, to: status }]);
        if (status === 'completed') events.push(['ticket_completed', {}]);
      }
      if (sets.length) {
        sets.push('updated_at = ?');
        await tx.run(`UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`, [...vals, now(), t.id]);
        for (const [type, detail] of events) await log(tx, t.id, user.id, type, detail);
      }
      return shapeTicket(await tx.get(`${TICKET_SELECT} WHERE t.id = ?`, [t.id]));
    });
  });

  // Archive = hide a finished ticket from lists, boards and the calendar. Managers only; reversible; nothing is deleted.
  route(
    'POST',
    '/api/tickets/archive-finished',
    async ({ user, body }) => {
      // Strict on purpose: a missing value must never count as 0 (which would archive everything finished).
      const days = typeof body.days === 'string' && body.days.trim() !== '' ? Number(body.days) : body.days;
      if (!Number.isInteger(days) || days < 0 || days > 3650) throw bad('Days must be a whole number between 0 and 3650');
      return db.tx(async (tx) => {
        const rows = await tx.all(
          `UPDATE tickets SET archived_at = now()
            WHERE status = 'completed' AND archived_at IS NULL AND completed_at < now() - (? * interval '1 day')
            RETURNING id`,
          [days]
        );
        for (const r of rows) await log(tx, r.id, user.id, 'ticket_archived', { bulk: true });
        return { archived: rows.length };
      });
    },
    { manager: true }
  );
  route(
    'POST',
    '/api/tickets/:id/archive',
    async ({ user, params, body }) => {
      const archive = body.archived !== false;
      return db.tx(async (tx) => {
        const t = await getTicket(tx, idParam(params.id), user, true);
        if (archive && t.status !== 'completed') throw bad('Only finished tickets can be archived');
        if (!!t.archived_at !== archive) {
          await tx.run('UPDATE tickets SET archived_at = ? WHERE id = ?', [archive ? now() : null, t.id]);
          await log(tx, t.id, user.id, archive ? 'ticket_archived' : 'ticket_unarchived', {});
        }
        return shapeTicket(await tx.get(`${TICKET_SELECT} WHERE t.id = ?`, [t.id]));
      });
    },
    { manager: true }
  );

  // Permanent delete. Comments and activity history of the ticket go with it (ON DELETE CASCADE).
  route(
    'DELETE',
    '/api/tickets/:id',
    async ({ params }) => {
      const row = await db.get('DELETE FROM tickets WHERE id = ? RETURNING id', [idParam(params.id)]);
      if (!row) throw new HttpError(404, 'Ticket not found');
      return { ok: true, id: row.id };
    },
    { manager: true }
  );

  route('POST', '/api/tickets/:id/comments', async ({ user, params, body }) => {
    const t = await getTicket(db, idParam(params.id), user);
    const text_ = text(body.body, 'Comment', { max: 5000, required: true });
    const ts = now();
    const id = await db.tx(async (tx) => {
      const r = await tx.get('INSERT INTO comments (ticket_id, user_id, body, created_at) VALUES (?, ?, ?, ?) RETURNING id', [
        t.id,
        user.id,
        text_,
        ts,
      ]);
      await tx.run('UPDATE tickets SET updated_at = ? WHERE id = ?', [ts, t.id]);
      await log(tx, t.id, user.id, 'comment_added', {});
      return r.id;
    });
    return { id, body: text_, created_at: ts, user_id: user.id, user_name: user.name };
  });

  // ---------- calendar ----------
  // Reminders and deadlines are visible to everybody. Anyone may add one; the author or a manager may change or delete it.
  const shapeEvent = (r) => r;
  const parseEvent = (body, partial = false) => {
    const out = {};
    if (!partial || body.title !== undefined) out.title = text(body.title, 'Title', { max: 200, required: true });
    if (!partial || body.notes !== undefined) out.notes = text(body.notes, 'Notes', { max: 2000 });
    if (!partial || body.kind !== undefined) out.kind = oneOf(body.kind, EVENT_KINDS, 'Type');
    if (!partial || body.date !== undefined) {
      if (!isDate(body.date)) throw bad('Date must be a valid date');
      out.event_date = body.date;
    }
    if (!partial || body.time !== undefined) {
      if (body.time) {
        if (typeof body.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time)) throw bad('Time must look like 14:30');
        out.event_time = body.time;
      } else out.event_time = null;
    }
    return out;
  };
  const EVENT_SELECT = `SELECT e.id, e.title, e.notes, e.kind, e.event_date AS date, e.event_time AS time, e.created_by,
      u.name AS created_by_name, e.created_at FROM events e LEFT JOIN users u ON u.id = e.created_by`;

  route('GET', '/api/calendar', async ({ user, query }) => {
    const from = query.from;
    const to = query.to;
    if (!isDate(from) || !isDate(to) || to < from) throw bad('from and to must be valid dates');
    if ((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5 > 100) throw bad('Range too large (max 100 days)');
    const sc = scope(user);
    const [events, tickets] = await Promise.all([
      db.all(`${EVENT_SELECT} WHERE e.event_date BETWEEN ? AND ? ORDER BY e.event_date, e.event_time NULLS FIRST, e.id`, [from, to]),
      db.all(
        `${TICKET_SELECT} WHERE ${sc.sql} AND NOT ${ARCHIVED_SQL} AND t.due_date BETWEEN ? AND ? ORDER BY t.due_date, t.id`,
        [...sc.params, from, to]
      ),
    ]);
    return {
      today: (await db.get(`SELECT ${TODAY_SQL} AS d`)).d,
      events: events.map(shapeEvent),
      tickets: tickets.map((t) => ({
        id: t.id, title: t.title, date: t.due_date, status: t.status, priority: t.priority,
        assignee_name: t.assignee_name, overdue: !!t.overdue,
      })),
    };
  });

  route('POST', '/api/events', async ({ user, body }) => {
    const e = parseEvent(body);
    const ts = now();
    const r = await db.get(
      `INSERT INTO events (title, notes, kind, event_date, event_time, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [e.title, e.notes, e.kind, e.event_date, e.event_time, user.id, ts, ts]
    );
    return db.get(`${EVENT_SELECT} WHERE e.id = ?`, [r.id]);
  });

  const ownEvent = async (x, params, user, lock = false) => {
    const e = await x.get(`SELECT * FROM events WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [idParam(params.id, 'Event')]);
    if (!e) throw new HttpError(404, 'Event not found');
    if (user.role !== 'manager' && e.created_by !== user.id) throw new HttpError(403, 'Only the author or a manager can change this entry');
    return e;
  };

  route('PATCH', '/api/events/:id', async ({ user, params, body }) => {
    const changes = parseEvent(body, true);
    const keys = Object.keys(changes);
    if (!keys.length) throw bad('Nothing to update');
    return db.tx(async (tx) => {
      const e = await ownEvent(tx, params, user, true);
      await tx.run(`UPDATE events SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [
        ...keys.map((k) => changes[k]), now(), e.id,
      ]);
      return tx.get(`${EVENT_SELECT} WHERE e.id = ?`, [e.id]);
    });
  });

  route('DELETE', '/api/events/:id', async ({ user, params }) => {
    const e = await ownEvent(db, params, user);
    await db.run('DELETE FROM events WHERE id = ?', [e.id]);
    return { ok: true, id: e.id };
  });

  // Next 14 days: shown on the dashboard, at the top of the calendar and as a badge in the menu.
  route('GET', '/api/upcoming', async ({ user }) => {
    const sc = scope(user);
    const [today, events, tickets] = await Promise.all([
      db.get(`SELECT ${TODAY_SQL} AS d`),
      db.all(`${EVENT_SELECT} WHERE e.event_date BETWEEN ${TODAY_SQL} AND ${TODAY_SQL} + 14 ORDER BY e.event_date, e.event_time NULLS FIRST, e.id`),
      db.all(
        `${TICKET_SELECT} WHERE ${sc.sql} AND t.status != 'completed' AND t.due_date BETWEEN ${TODAY_SQL} AND ${TODAY_SQL} + 14 ORDER BY t.due_date, t.id`,
        sc.params
      ),
    ]);
    return {
      today: today.d,
      events,
      tickets: tickets.map((t) => ({
        id: t.id, title: t.title, date: t.due_date, status: t.status, priority: t.priority, assignee_name: t.assignee_name, overdue: false,
      })),
    };
  });

  // ---------- settings and boards ----------
  const TEAM_BOARD_VALUES = ['managers', 'everyone'];
  const getSettings = async () => {
    const rows = await db.all('SELECT key, value FROM settings');
    const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return { team_board_visible_to: m.team_board_visible_to === 'everyone' ? 'everyone' : 'managers' };
  };
  route('GET', '/api/settings', () => getSettings());
  route(
    'PATCH',
    '/api/settings',
    async ({ body }) => {
      const v = oneOf(body.team_board_visible_to, TEAM_BOARD_VALUES, 'Team board visibility');
      await db.run(
        `INSERT INTO settings (key, value) VALUES ('team_board_visible_to', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [v]
      );
      return getSettings();
    },
    { manager: true }
  );

  // view=personal: tickets I created or am assigned to. view=team: every ticket, if the manager shares it with employees.
  // Cards carry only what a card needs; can_open says whether the viewer may open the ticket page.
  route('GET', '/api/board', async ({ user, query }) => {
    const team = query.view === 'team';
    let where = '(t.creator_id = ? OR t.assignee_id = ?)';
    let params = [user.id, user.id];
    if (team) {
      if (user.role !== 'manager' && (await getSettings()).team_board_visible_to !== 'everyone') {
        throw new HttpError(403, 'The team board is not shared with employees');
      }
      where = '1=1';
      params = [];
    }
    const rows = await db.all(
      `${TICKET_SELECT} WHERE ${where} AND NOT ${ARCHIVED_SQL} ORDER BY ${SORTS.priority} DESC, t.id DESC LIMIT 500`,
      params
    );
    return rows.map((t) => ({
      id: t.id, title: t.title, status: t.status, priority: t.priority, assignee_id: t.assignee_id, assignee_name: t.assignee_name,
      due_date: t.due_date, overdue: !!t.overdue, completed_at: t.completed_at,
      can_open: user.role === 'manager' || t.creator_id === user.id || t.assignee_id === user.id,
    }));
  });

  // ---------- dashboard / overview ----------
  route('GET', '/api/dashboard', async ({ user }) => {
    const sc = scope(user);
    const counts = await db.get(
      `SELECT
         COUNT(*) FILTER (WHERE t.status = 'open') AS open,
         COUNT(*) FILTER (WHERE t.status = 'in_progress') AS in_progress,
         COUNT(*) FILTER (WHERE t.status = 'waiting') AS waiting,
         COUNT(*) FILTER (WHERE t.status = 'completed') AS completed,
         COUNT(*) FILTER (WHERE ${OVERDUE_SQL}) AS overdue,
         COUNT(*) AS total
       FROM tickets t WHERE ${sc.sql}`,
      sc.params
    );
    const [recentCreated, recentCompleted, attention, activity, workload] = await Promise.all([
      db.all(`${TICKET_SELECT} WHERE ${sc.sql} ORDER BY t.created_at DESC, t.id DESC LIMIT 6`, sc.params),
      db.all(`${TICKET_SELECT} WHERE ${sc.sql} AND t.status = 'completed' ORDER BY t.completed_at DESC LIMIT 6`, sc.params),
      db.all(`${TICKET_SELECT} WHERE ${sc.sql} AND ${OVERDUE_SQL} ORDER BY t.due_date ASC LIMIT 5`, sc.params),
      activityRows(sc.sql, sc.params, 12),
      user.role === 'manager' ? employeeStats() : null,
    ]);
    return {
      role: user.role,
      counts,
      recentCreated: recentCreated.map(shapeTicket),
      recentCompleted: recentCompleted.map(shapeTicket),
      attention: attention.map(shapeTicket),
      activity,
      workload,
    };
  });

  function employeeStats() {
    return db.all(
      `SELECT u.id, u.name, u.email, u.role, u.active,
         COUNT(t.id) AS assigned,
         COUNT(t.id) FILTER (WHERE t.status != 'completed') AS open,
         COUNT(t.id) FILTER (WHERE t.status = 'in_progress') AS in_progress,
         COUNT(t.id) FILTER (WHERE t.status = 'completed') AS completed,
         COUNT(t.id) FILTER (WHERE ${OVERDUE_SQL}) AS overdue
       FROM users u LEFT JOIN tickets t ON t.assignee_id = u.id
       WHERE u.active
       GROUP BY u.id ORDER BY open DESC, lower(u.name), u.id`
    );
  }

  route('GET', '/api/employees', () => employeeStats(), { manager: true });

  route('GET', '/api/activity', ({ user, query }) => {
    const sc = scope(user);
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
    return activityRows(sc.sql, sc.params, limit);
  });

  // ---------- http plumbing ----------
  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const ch of req) {
      size += ch.length;
      if (size > 1e6) throw new HttpError(413, 'Request too large');
      chunks.push(ch);
    }
    if (!size) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw 0;
      return v;
    } catch {
      throw bad('Invalid JSON body');
    }
  }

  const send = (res, status, data, headers = {}) => {
    const body = data === null ? '' : JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  };

  async function handleApi(req, res, url) {
    try {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7) : null;
        let user = null;
        if (r.auth) {
          user = await userFromToken(db, token);
          if (!user) throw new HttpError(401, 'Please sign in');
          if (r.manager && user.role !== 'manager') throw new HttpError(403, 'Managers only');
        }
        const body = req.method === 'GET' ? {} : await readBody(req);
        const query = Object.fromEntries(url.searchParams);
        const out = await r.handler({ req, params, query, body, user, token, ip: req.socket.remoteAddress });
        return send(res, 200, out);
      }
      if (routes.some((r) => r.re.test(url.pathname))) throw new HttpError(405, 'Method not allowed');
      throw new HttpError(404, 'Not found');
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof URIError) return send(res, 400, { error: 'Bad request' });
      console.error(e);
      return send(res, 500, { error: 'Something went wrong on the server' });
    }
  }

  async function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || !extname(rel)) rel = '/index.html';
    const file = normalize(join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    }
  }

  // Health check for Render. By default it does NOT touch the database: Render polls it often, and every
  // query would keep a free Neon database awake around the clock and use up its monthly compute hours.
  // Use /healthz?db=1 for a manual check that includes the database.
  async function handleHealth(res, url) {
    if (url.searchParams.get('db') === '1') {
      try {
        await db.get('SELECT 1 AS ok');
      } catch {
        return send(res, 503, { ok: false, database: 'unreachable' });
      }
    }
    return send(res, 200, { ok: true });
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/healthz') return await handleHealth(res, url);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return await handleStatic(req, res, url);
    } catch (e) {
      // Malformed URLs and similar: answer instead of letting a rejected promise take the process down.
      if (!res.headersSent) res.writeHead(e instanceof URIError || e instanceof TypeError ? 400 : 500, { 'Content-Type': 'text/plain' });
      res.end(e instanceof URIError || e instanceof TypeError ? 'Bad request' : 'Server error');
      if (!(e instanceof URIError || e instanceof TypeError)) console.error(e);
    }
  };
}
