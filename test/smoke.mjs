// API + database workflow tests. Needs a PostgreSQL database that is NOT your production one:
//   TEST_DATABASE_URL="postgresql://…" npm test
// Every run creates throw-away schemas inside that database and drops them again, so existing data is never touched.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createPool, initSchema } from '../server/db.js';
import { createApp } from '../server/app.js';
import { ensureAdmin, hashPassword } from '../server/auth.js';

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.error('Set TEST_DATABASE_URL to a separate test database (local PostgreSQL or a Neon branch).');
  process.exit(1);
}
if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) {
  console.error('TEST_DATABASE_URL must not be the same as DATABASE_URL.');
  process.exit(1);
}

const boot = createDb(createPool(url));
const schemas = [];
const opened = [];
const servers = [];
const opt = (s) => `-c search_path=${s}`;

async function newSchema() {
  const name = `hq_test_${randomBytes(4).toString('hex')}`;
  await boot.run(`CREATE SCHEMA ${name}`);
  schemas.push(name);
  return name;
}
async function open(schema, { init = true } = {}) {
  const db = createDb(createPool(url, { options: opt(schema) }));
  opened.push(db);
  if (init) await initSchema(db);
  return db;
}
async function serve(db, timezone) {
  const server = createServer(createApp(db, timezone ? { timezone } : {}));
  await new Promise((r) => server.listen(0, r));
  servers.push(server);
  const base = `http://localhost:${server.address().port}`;
  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { server, base, call };
}

let passed = 0;
let failed = 0;
async function ok(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓', name);
  } catch (e) {
    failed++;
    console.log('  ✗', name, '\n     ', e.message.split('\n').join('\n      '));
  }
}

try {
  // ======================= main workflow =======================
  const A = await newSchema();
  const db = await open(A);
  await ensureAdmin(db, { email: 'boss@test.local', password: 'bosspassword1' });
  const { call, base, server } = await serve(db);

  await ok('schema init is idempotent and records every migration', async () => {
    await initSchema(db);
    await initSchema(db);
    assert.equal((await db.all('SELECT id FROM schema_migrations')).length, 5);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM users')).n, 1);
  });

  await ok('rejects bad login and unauthenticated access', async () => {
    assert.equal((await call('POST', '/api/login', { body: { email: 'boss@test.local', password: 'nope' } })).status, 401);
    assert.equal((await call('GET', '/api/tickets')).status, 401);
  });

  const boss = (await call('POST', '/api/login', { body: { email: 'BOSS@test.local', password: 'bosspassword1' } })).data;
  assert.ok(boss.token, 'login is case-insensitive on email');

  await ok('manager creates employees; employees cannot; duplicate email (any case) is rejected', async () => {
    for (const n of ['Anna', 'Ben']) {
      const r = await call('POST', '/api/users', { token: boss.token, body: { name: n, email: `${n.toLowerCase()}@test.local`, password: 'password123' } });
      assert.equal(r.status, 200);
      assert.equal(typeof r.data.id, 'number');
    }
    assert.equal((await call('POST', '/api/users', { token: boss.token, body: { name: 'Dup', email: 'ANNA@test.local', password: 'password123' } })).status, 409);
    const anna = (await call('POST', '/api/login', { body: { email: 'anna@test.local', password: 'password123' } })).data;
    assert.equal((await call('POST', '/api/users', { token: anna.token, body: { name: 'X', email: 'x@test.local', password: 'password123' } })).status, 403);
  });

  const anna = (await call('POST', '/api/login', { body: { email: 'anna@test.local', password: 'password123' } })).data;
  const ben = (await call('POST', '/api/login', { body: { email: 'ben@test.local', password: 'password123' } })).data;

  let ticket;
  await ok('employee creates ticket; validation works', async () => {
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: '', category: 'IT' } })).status, 400);
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Bad\u0000title', category: 'IT' } })).status, 400, 'NUL byte');
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'x', category: 'IT', due_date: '2026-02-31' } })).status, 400, 'impossible date');
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'x', category: 'IT', assignee_id: '99999999999' } })).status, 400, 'huge assignee id');
    const r = await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Laptop broken', description: 'Screen flickers', category: 'IT', priority: 'high', due_date: '2020-01-01' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'open');
    assert.equal('category' in r.data, false, 'department is gone from the API');
    assert.equal(r.data.overdue, true);
    assert.equal(typeof r.data.id, 'number', 'ids are numbers, not strings');
    assert.equal(r.data.due_date, '2020-01-01', 'dates stay YYYY-MM-DD strings');
    assert.match(r.data.created_at, /^\d{4}-\d{2}-\d{2}T/);
    ticket = r.data;
  });

  await ok('visibility is scoped for employees', async () => {
    assert.equal((await call('GET', `/api/tickets/${ticket.id}`, { token: ben.token })).status, 404);
    assert.equal((await call('GET', '/api/tickets', { token: ben.token })).data.length, 0);
    assert.equal((await call('GET', '/api/tickets', { token: boss.token })).data.length, 1);
    assert.equal((await call('GET', '/api/tickets/abc', { token: boss.token })).status, 404);
    assert.equal((await call('GET', '/api/tickets/99999999999', { token: boss.token })).status, 404);
  });

  await ok('manager assigns; assignee may only change status', async () => {
    const bens = (await call('GET', '/api/users', { token: boss.token })).data.find((u) => u.name === 'Ben');
    assert.equal((await call('PATCH', `/api/tickets/${ticket.id}`, { token: anna.token, body: { assignee_id: bens.id } })).status, 403);
    assert.equal((await call('PATCH', `/api/tickets/${ticket.id}`, { token: boss.token, body: { assignee_id: bens.id } })).data.assignee_name, 'Ben');
    assert.equal((await call('PATCH', `/api/tickets/${ticket.id}`, { token: ben.token, body: { priority: 'low' } })).status, 403);
    assert.equal((await call('PATCH', `/api/tickets/${ticket.id}`, { token: ben.token, body: { status: 'in_progress' } })).data.status, 'in_progress');
    assert.equal((await call('PATCH', `/api/tickets/${ticket.id}`, { token: boss.token, body: { due_date: '2026-02-31' } })).status, 400);
    assert.equal((await call('PATCH', `/api/tickets/${ticket.id}`, { token: boss.token, body: {} })).status, 400);
  });

  await ok('comments and activity history are recorded', async () => {
    assert.equal((await call('POST', `/api/tickets/${ticket.id}/comments`, { token: ben.token, body: { body: 'On it' } })).status, 200);
    assert.equal((await call('POST', `/api/tickets/${ticket.id}/comments`, { token: ben.token, body: { body: '  ' } })).status, 400);
    const d = (await call('GET', `/api/tickets/${ticket.id}`, { token: anna.token })).data;
    assert.equal(d.comments.length, 1);
    assert.equal(d.comments[0].user_name, 'Ben');
    const types = d.activity.map((a) => a.type);
    for (const t of ['ticket_created', 'ticket_assigned', 'status_changed', 'comment_added']) assert.ok(types.includes(t), t);
    assert.equal(typeof d.activity[0].detail, 'object', 'activity detail is a JSON object');
    assert.equal(d.activity.find((a) => a.type === 'status_changed').detail.to, 'in_progress');
  });

  await ok('dashboard counts, overdue and workload', async () => {
    let d = (await call('GET', '/api/dashboard', { token: boss.token })).data;
    assert.equal(d.counts.in_progress, 1);
    assert.equal(d.counts.overdue, 1);
    assert.equal(d.counts.total, 1);
    assert.equal(typeof d.counts.open, 'number');
    assert.equal(d.workload.find((w) => w.name === 'Ben').open, 1);
    assert.equal(d.workload.find((w) => w.name === 'Anna').open, 0);
    await call('PATCH', `/api/tickets/${ticket.id}`, { token: ben.token, body: { status: 'completed' } });
    d = (await call('GET', '/api/dashboard', { token: boss.token })).data;
    assert.equal(d.counts.completed, 1);
    assert.equal(d.counts.overdue, 0);
    assert.equal(d.recentCompleted.length, 1);
    assert.equal((await call('GET', '/api/dashboard', { token: ben.token })).data.workload, null);
  });

  await ok('search (case-insensitive), filter and sort', async () => {
    await call('POST', '/api/tickets', { token: boss.token, body: { title: 'Office chairs', category: 'Facilities', priority: 'low' } });
    const t = (q) => call('GET', `/api/tickets?${q}`, { token: boss.token }).then((r) => r.data);
    assert.equal((await t('q=CHAIRS')).length, 1);
    assert.equal((await t(`q=%23${ticket.id}`)).length, 1, 'search by #id');
    assert.equal((await t('q=%00x')).length, 0, 'NUL in search does not crash');
    assert.equal((await t('status=completed')).length, 1);
    assert.equal((await t('assignee=none')).length, 1);
    assert.equal((await t('category=IT')).length, 2, 'the removed department filter is ignored');
    assert.equal((await t('sort=priority&dir=desc'))[0].priority, 'high');
    const asc = await t('sort=assignee&dir=asc');
    assert.equal(asc[0].assignee_name, null, 'unassigned sorts first ascending (same as before the migration)');
    const desc = await t('sort=assignee&dir=desc');
    assert.equal(desc[desc.length - 1].assignee_name, null);
  });

  await ok('manager can delete a ticket; comments and history go with it; employees cannot', async () => {
    const r = await call('POST', '/api/tickets', { token: anna.token, body: { title: 'To be deleted', category: 'HR' } });
    const id = r.data.id;
    await call('POST', `/api/tickets/${id}/comments`, { token: anna.token, body: { body: 'bye' } });
    assert.ok((await db.get('SELECT COUNT(*) AS n FROM activity WHERE ticket_id = ?', [id])).n >= 2);
    assert.equal((await call('DELETE', `/api/tickets/${id}`, { token: anna.token })).status, 403, 'creator cannot delete');
    assert.equal((await call('GET', `/api/tickets/${id}`, { token: anna.token })).status, 200);
    const del = await call('DELETE', `/api/tickets/${id}`, { token: boss.token });
    assert.equal(del.status, 200);
    assert.equal(del.data.id, id);
    assert.equal((await call('GET', `/api/tickets/${id}`, { token: boss.token })).status, 404);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM comments WHERE ticket_id = ?', [id])).n, 0);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM activity WHERE ticket_id = ?', [id])).n, 0);
    assert.equal((await call('DELETE', `/api/tickets/${id}`, { token: boss.token })).status, 404, 'already gone');
    assert.equal((await call('DELETE', '/api/tickets/abc', { token: boss.token })).status, 404);
    assert.equal((await call('GET', '/api/tickets', { token: boss.token })).data.some((t) => t.id === id), false);
  });

  await ok('activity feed is scoped per role', async () => {
    const mine = (await call('GET', '/api/activity?limit=100', { token: anna.token })).data;
    const all = (await call('GET', '/api/activity?limit=100', { token: boss.token })).data;
    assert.ok(all.length > mine.length);
    assert.ok(mine.every((a) => a.ticket_title !== 'Office chairs'));
  });

  await ok('employee stats are manager-only and correct', async () => {
    assert.equal((await call('GET', '/api/employees', { token: anna.token })).status, 403);
    const e = (await call('GET', '/api/employees', { token: boss.token })).data;
    const b = e.find((x) => x.name === 'Ben');
    assert.equal(b.completed, 1);
    assert.equal(b.open, 0);
    assert.equal(b.assigned, 1);
  });

  await ok('users can change their own password; other sessions are signed out', async () => {
    assert.equal((await call('POST', '/api/me/password', { token: anna.token, body: { current: 'wrong', password: 'newpassword1' } })).status, 400);
    assert.equal((await call('POST', '/api/me/password', { token: anna.token, body: { current: 'password123', password: 'short' } })).status, 400);
    const other = (await call('POST', '/api/login', { body: { email: 'anna@test.local', password: 'password123' } })).data;
    assert.equal((await call('POST', '/api/me/password', { token: anna.token, body: { current: 'password123', password: 'newpassword1' } })).status, 200);
    assert.equal((await call('GET', '/api/me', { token: anna.token })).status, 200);
    assert.equal((await call('GET', '/api/me', { token: other.token })).status, 401);
    assert.equal((await call('POST', '/api/login', { body: { email: 'anna@test.local', password: 'password123' } })).status, 401);
    assert.equal((await call('POST', '/api/login', { body: { email: 'anna@test.local', password: 'newpassword1' } })).status, 200);
  });

  await ok('calendar: everyone sees events; tickets follow ticket visibility; edit/delete rules', async () => {
    const mk = (tok, body) => call('POST', '/api/events', { token: tok, body });
    assert.equal((await mk(anna.token, { title: '', kind: 'reminder', date: '2026-12-05' })).status, 400);
    assert.equal((await mk(anna.token, { title: 'x', kind: 'party', date: '2026-12-05' })).status, 400);
    assert.equal((await mk(anna.token, { title: 'x', kind: 'reminder', date: '2026-02-31' })).status, 400);
    assert.equal((await mk(anna.token, { title: 'x', kind: 'reminder', date: '2026-12-05', time: '25:00' })).status, 400);
    assert.equal((await mk(anna.token, { title: 'x\u0000', kind: 'reminder', date: '2026-12-05' })).status, 400);
    const e1 = await mk(anna.token, { title: 'Team lunch', kind: 'reminder', date: '2026-12-05', time: '12:30', notes: 'Bring cards' });
    assert.equal(e1.status, 200);
    assert.equal(typeof e1.data.id, 'number');
    assert.equal(e1.data.date, '2026-12-05');
    assert.equal(e1.data.time, '12:30');
    assert.equal(e1.data.created_by_name, 'Anna');
    const e2 = await mk(boss.token, { title: 'Tax filing', kind: 'deadline', date: '2026-12-10' });
    const dueTicket = (await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Due in December', due_date: '2026-12-07' } })).data;
    const range = '/api/calendar?from=2026-12-01&to=2026-12-31';
    assert.equal((await call('GET', range)).status, 401, 'login required');
    const mgr = (await call('GET', range, { token: boss.token })).data;
    assert.deepEqual(mgr.events.map((e) => e.title), ['Team lunch', 'Tax filing'], 'ordered by date');
    assert.ok(mgr.tickets.some((t) => t.id === dueTicket.id && t.date === '2026-12-07'));
    const asAnna = (await call('GET', range, { token: anna.token })).data;
    assert.equal(asAnna.events.length, 2, 'employees see events of others');
    assert.ok(asAnna.tickets.some((t) => t.id === dueTicket.id));
    const narrow = (await call('GET', '/api/calendar?from=2026-12-06&to=2026-12-09', { token: boss.token })).data;
    assert.equal(narrow.events.length, 0);
    assert.equal(narrow.tickets.length, 1);
    assert.equal((await call('GET', '/api/calendar?from=2026-12-31&to=2026-12-01', { token: boss.token })).status, 400);
    assert.equal((await call('GET', '/api/calendar?from=2020-01-01&to=2026-12-01', { token: boss.token })).status, 400, 'range cap');
    assert.equal((await call('GET', '/api/calendar', { token: boss.token })).status, 400);
    assert.equal((await call('PATCH', `/api/events/${e2.data.id}`, { token: anna.token, body: { title: 'hijack' } })).status, 403);
    assert.equal((await call('DELETE', `/api/events/${e2.data.id}`, { token: anna.token })).status, 403);
    const up = await call('PATCH', `/api/events/${e1.data.id}`, { token: anna.token, body: { title: 'Team lunch (moved)', date: '2026-12-06', time: null } });
    assert.equal(up.status, 200);
    assert.equal(up.data.title, 'Team lunch (moved)');
    assert.equal(up.data.time, null);
    assert.equal((await call('PATCH', `/api/events/${e1.data.id}`, { token: anna.token, body: {} })).status, 400);
    assert.equal((await call('PATCH', `/api/events/${e1.data.id}`, { token: boss.token, body: { notes: 'manager edit' } })).data.notes, 'manager edit');
    assert.equal((await call('DELETE', `/api/events/${e1.data.id}`, { token: anna.token })).status, 200);
    assert.equal((await call('DELETE', `/api/events/${e1.data.id}`, { token: anna.token })).status, 404);
    assert.equal((await call('DELETE', '/api/events/abc', { token: boss.token })).status, 404);
    assert.equal((await call('DELETE', `/api/events/${e2.data.id}`, { token: boss.token })).status, 200);
    assert.equal((await call('GET', range, { token: boss.token })).data.events.length, 0);
  });

  await ok('calendar: ticket due dates respect scoping and deleted tickets disappear', async () => {
    const r = await call('POST', '/api/tickets', { token: boss.token, body: { title: 'Managers only', due_date: '2026-12-15' } });
    const range = '/api/calendar?from=2026-12-01&to=2026-12-31';
    assert.equal((await call('GET', range, { token: anna.token })).data.tickets.some((t) => t.id === r.data.id), false);
    assert.equal((await call('GET', range, { token: boss.token })).data.tickets.some((t) => t.id === r.data.id), true);
    await call('DELETE', `/api/tickets/${r.data.id}`, { token: boss.token });
    assert.equal((await call('GET', range, { token: boss.token })).data.tickets.some((t) => t.id === r.data.id), false);
  });

  await ok('old department values are kept in the database but hidden from the API', async () => {
    const r = await db.get(
      `INSERT INTO tickets (title, category, priority, status, creator_id, created_at, updated_at) VALUES ('legacy dept', 'HR', 'low', 'open', ?, now(), now()) RETURNING id`,
      [boss.user.id]
    );
    assert.equal((await db.get('SELECT category FROM tickets WHERE id = ?', [r.id])).category, 'HR');
    const api = (await call('GET', `/api/tickets/${r.id}`, { token: boss.token })).data.ticket;
    assert.equal('category' in api, false);
    await db.run('DELETE FROM tickets WHERE id = ?', [r.id]);
  });

  await ok('manager archives finished tickets with a button; hidden everywhere, never deleted, reversible', async () => {
    const mk = (title) => call('POST', '/api/tickets', { token: boss.token, body: { title, due_date: '2026-12-20' } }).then((r) => r.data);
    const a = await mk('Archive me');
    const keep = await mk('Keep visible');
    const ids = async (q = '', tok = boss.token) => (await call('GET', `/api/tickets?${q}`, { token: tok })).data.map((x) => x.id);
    assert.equal((await call('POST', `/api/tickets/${a.id}/archive`, { token: boss.token, body: {} })).status, 400, 'only finished tickets');
    for (const x of [a, keep]) await call('PATCH', `/api/tickets/${x.id}`, { token: boss.token, body: { status: 'completed' } });
    assert.equal((await call('POST', `/api/tickets/${a.id}/archive`, { token: anna.token, body: {} })).status, 403, 'managers only');
    assert.equal((await call('POST', '/api/tickets/abc/archive', { token: boss.token, body: {} })).status, 404);
    const r = await call('POST', `/api/tickets/${a.id}/archive`, { token: boss.token, body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.data.archived, true);
    assert.equal((await ids()).includes(a.id), false, 'hidden in the list');
    assert.equal((await ids()).includes(keep.id), true, 'others stay');
    assert.equal((await ids('status=completed')).includes(a.id), false);
    assert.equal((await ids('archived=1')).includes(a.id), true, '"Show archived" brings it back');
    assert.equal((await call('GET', '/api/tickets?archived=1', { token: boss.token })).data.find((x) => x.id === a.id).archived, true);
    assert.equal((await ids('q=Archive%20me')).includes(a.id), true, 'search still finds it');
    assert.equal((await call('GET', `/api/tickets/${a.id}`, { token: boss.token })).data.ticket.archived, true, 'direct link works');
    const cal = (await call('GET', '/api/calendar?from=2026-12-01&to=2026-12-31', { token: boss.token })).data;
    assert.equal(cal.tickets.some((x) => x.id === a.id), false, 'not on the calendar');
    assert.equal(cal.tickets.some((x) => x.id === keep.id), true);
    const board = (await call('GET', '/api/board?view=team', { token: boss.token })).data.map((x) => x.id);
    assert.equal(board.includes(a.id), false);
    assert.equal(board.includes(keep.id), true);
    assert.ok((await call('GET', '/api/dashboard', { token: boss.token })).data.counts.completed >= 2, 'totals still count archived tickets');
    const types = (await call('GET', `/api/tickets/${a.id}`, { token: boss.token })).data.activity.map((x) => x.type);
    assert.ok(types.includes('ticket_archived'), 'recorded in the history');
    assert.equal((await call('POST', `/api/tickets/${a.id}/archive`, { token: boss.token, body: { archived: false } })).data.archived, false, 'restore');
    assert.equal((await ids()).includes(a.id), true);
    await call('POST', `/api/tickets/${a.id}/archive`, { token: boss.token, body: {} });
    await call('PATCH', `/api/tickets/${a.id}`, { token: boss.token, body: { status: 'open' } });
    assert.equal((await ids()).includes(a.id), true, 'reopening a ticket un-archives it');
  });

  await ok('bulk "archive old finished" only touches finished tickets older than the chosen days', async () => {
    const mk = (title) => call('POST', '/api/tickets', { token: boss.token, body: { title } }).then((r) => r.data);
    const old = await mk('Bulk old');
    const recent = await mk('Bulk recent');
    const open = await mk('Bulk still open');
    for (const x of [old, recent]) await call('PATCH', `/api/tickets/${x.id}`, { token: boss.token, body: { status: 'completed' } });
    await db.run(`UPDATE tickets SET completed_at = now() - interval '45 days' WHERE id = ?`, [old.id]);
    const ids = async () => (await call('GET', '/api/tickets', { token: boss.token })).data.map((x) => x.id);
    assert.equal((await call('POST', '/api/tickets/archive-finished', { token: anna.token, body: { days: 30 } })).status, 403);
    for (const bad of [-1, 'x', 1.5, 99999, null]) {
      assert.equal((await call('POST', '/api/tickets/archive-finished', { token: boss.token, body: { days: bad } })).status, 400, `days=${bad}`);
    }
    const res = await call('POST', '/api/tickets/archive-finished', { token: boss.token, body: { days: 30 } });
    assert.equal(res.status, 200);
    assert.equal(res.data.archived, 1, 'only the 45-day-old ticket');
    const after = await ids();
    assert.equal(after.includes(old.id), false);
    assert.equal(after.includes(recent.id), true, 'recent finished ticket stays');
    assert.equal(after.includes(open.id), true, 'open ticket stays');
    assert.equal((await call('POST', '/api/tickets/archive-finished', { token: boss.token, body: { days: 30 } })).data.archived, 0, 'idempotent');
    assert.equal((await call('POST', '/api/tickets/archive-finished', { token: boss.token, body: { days: 0 } })).data.archived >= 1, true, '0 days = all finished');
    assert.equal((await ids()).includes(recent.id), false);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM tickets WHERE id = ?', [old.id])).n, 1, 'still in the database');
  });

  await ok('personal and team board; manager decides who may see the team board', async () => {
    assert.deepEqual((await call('GET', '/api/settings', { token: anna.token })).data, { team_board_visible_to: 'managers' }, 'private by default');
    assert.equal((await call('GET', '/api/board?view=team', { token: anna.token })).status, 403);
    assert.equal((await call('PATCH', '/api/settings', { token: anna.token, body: { team_board_visible_to: 'everyone' } })).status, 403);
    assert.equal((await call('PATCH', '/api/settings', { token: boss.token, body: { team_board_visible_to: 'nobody' } })).status, 400);
    const personal = (await call('GET', '/api/board?view=personal', { token: anna.token })).data;
    assert.ok(personal.length > 0);
    assert.ok(personal.every((c) => c.can_open), 'personal board only has my own tickets');
    const own = (await call('GET', '/api/board', { token: boss.token })).data;
    assert.ok(own.every((c) => !('description' in c)), 'cards carry no descriptions');
    assert.equal((await call('PATCH', '/api/settings', { token: boss.token, body: { team_board_visible_to: 'everyone' } })).data.team_board_visible_to, 'everyone');
    const team = await call('GET', '/api/board?view=team', { token: anna.token });
    assert.equal(team.status, 200);
    assert.ok(team.data.length > personal.length, 'team board shows everybody\'s tickets');
    const foreign = team.data.find((c) => !c.can_open);
    assert.ok(foreign, 'tickets of colleagues are flagged as not openable');
    assert.equal((await call('GET', `/api/tickets/${foreign.id}`, { token: anna.token })).status, 404, 'detail page stays private');
    assert.equal((await call('PATCH', `/api/tickets/${foreign.id}`, { token: anna.token, body: { status: 'completed' } })).status, 404, 'cannot move colleagues tickets');
    assert.equal((await call('PATCH', '/api/settings', { token: boss.token, body: { team_board_visible_to: 'managers' } })).data.team_board_visible_to, 'managers');
    assert.equal((await call('GET', '/api/board?view=team', { token: anna.token })).status, 403, 'switching back hides it again');
    assert.equal((await call('GET', '/api/board?view=team', { token: boss.token })).status, 200, 'managers always see it');
  });

  await ok('upcoming: next 14 days, in the company time zone, scoped like the rest', async () => {
    const up0 = (await call('GET', '/api/upcoming', { token: boss.token })).data;
    assert.match(up0.today, /^\d{4}-\d{2}-\d{2}$/);
    const plus = (n) => new Date(Date.parse(up0.today) + n * 864e5).toISOString().slice(0, 10);
    const ev = (title, n) => call('POST', '/api/events', { token: anna.token, body: { title, kind: 'reminder', date: plus(n) } });
    await ev('today thing', 0);
    await ev('tomorrow thing', 1);
    await ev('far thing', 30);
    await ev('past thing', -2);
    const own = (await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Mine due soon', due_date: plus(3) } })).data;
    const other = (await call('POST', '/api/tickets', { token: boss.token, body: { title: 'Boss due soon', due_date: plus(3) } })).data;
    const done = (await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Done already', due_date: plus(2) } })).data;
    await call('PATCH', `/api/tickets/${done.id}`, { token: boss.token, body: { status: 'completed' } });
    const a = (await call('GET', '/api/upcoming', { token: anna.token })).data;
    assert.deepEqual(a.events.map((e) => e.title), ['today thing', 'tomorrow thing']);
    assert.ok(a.tickets.some((x) => x.id === own.id), 'my open ticket is listed');
    assert.equal(a.tickets.some((x) => x.id === other.id), false, 'not other people\'s tickets');
    assert.equal(a.tickets.some((x) => x.id === done.id), false, 'not finished tickets');
    const m = (await call('GET', '/api/upcoming', { token: boss.token })).data;
    assert.ok(m.tickets.some((x) => x.id === other.id) && m.tickets.some((x) => x.id === own.id));
    assert.equal(m.tickets.some((x) => x.id === done.id), false, 'finished tickets are not upcoming');
    assert.equal((await call('GET', '/api/upcoming')).status, 401);
  });

  await ok('data and sessions survive an application restart', async () => {
    const db2 = await open(A); // brand-new connection pool = what a Render restart does
    const s2 = await serve(db2);
    const list = (await s2.call('GET', '/api/tickets', { token: boss.token })).data; // old token still valid: sessions are stored in the database
    assert.ok(list.length >= 2);
    const t = (await s2.call('GET', `/api/tickets/${ticket.id}`, { token: boss.token })).data;
    assert.equal(t.comments.length, 1);
    assert.equal(t.ticket.status, 'completed');
    assert.ok(t.activity.length >= 5);
  });

  await ok('expired sessions are rejected and purged', async () => {
    await db.run(`INSERT INTO sessions (token, user_id, expires_at) VALUES ('expired-token', ?, now() - interval '1 hour')`, [boss.user.id]);
    assert.equal((await call('GET', '/api/me', { token: 'expired-token' })).status, 401);
    await call('POST', '/api/login', { body: { email: 'boss@test.local', password: 'bosspassword1' } }); // login purges
    assert.equal((await db.get(`SELECT COUNT(*) AS n FROM sessions WHERE token = 'expired-token'`)).n, 0);
  });

  await ok('deactivated users lose access', async () => {
    const bens = (await call('GET', '/api/users', { token: boss.token })).data.find((u) => u.name === 'Ben');
    await call('PATCH', `/api/users/${bens.id}`, { token: boss.token, body: { active: false } });
    assert.equal((await call('GET', '/api/me', { token: ben.token })).status, 401);
    assert.equal((await call('PATCH', `/api/users/${boss.user.id}`, { token: boss.token, body: { active: false } })).status, 400);
    assert.equal((await call('PATCH', '/api/users/abc', { token: boss.token, body: { active: false } })).status, 404);
  });

  await ok('time zone name is validated before it is used in SQL', async () => {
    assert.throws(() => createApp(db, { timezone: "UTC'); DROP TABLE users;--" }), /Invalid time zone/);
    const tz = await serve(db, 'Europe/Luxembourg');
    assert.equal((await tz.call('GET', '/api/dashboard', { token: boss.token })).status, 200);
  });

  await ok('static UI, health check and malformed URLs', async () => {
    const res = await fetch(base + '/');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Company HQ/);
    assert.equal((await fetch(base + '/js/app.js')).status, 200);
    assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true });
    assert.deepEqual(await (await fetch(base + '/healthz?db=1')).json(), { ok: true });
    const { request } = await import('node:http');
    const raw = (path) =>
      new Promise((resolve) => {
        const r = request({ host: 'localhost', port: server.address().port, path, method: 'GET' }, (x) => (x.resume(), resolve(x.statusCode)));
        r.end();
      });
    const traversal = await raw('/../server/db.js');
    assert.ok(traversal === 403 || traversal === 404, `traversal returned ${traversal}`);
    assert.equal(await raw('/%E0%A4%A'), 400, 'malformed percent-encoding answers 400 instead of crashing');
    assert.equal(await raw('/api/tickets/%E0%A4%A'), 400);
    assert.equal((await fetch(base + '/healthz')).status, 200, 'server is still alive');
  });

  // ======================= first start racing =======================
  await ok('two instances starting at once create exactly one admin and one schema', async () => {
    const B = await newSchema();
    const dbs = await Promise.all([open(B, { init: false }), open(B, { init: false })]);
    await Promise.all(dbs.map((d) => initSchema(d)));
    const results = await Promise.all([
      ...dbs.map((d) => ensureAdmin(d, { email: 'one@test.local', password: 'password123' })),
      ...dbs.map((d) => ensureAdmin(d, { email: 'two@test.local', password: 'password123' })),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await dbs[0].get('SELECT COUNT(*) AS n FROM users')).n, 1);
    assert.equal((await dbs[0].all('SELECT id FROM schema_migrations')).length, 5);
  });

  // ======================= SQLite -> PostgreSQL import =======================
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {}
  if (!DatabaseSync) {
    console.log('  - skipped SQLite import tests (needs Node 22.13+)');
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'hq-import-'));
    const file = join(dir, 'old.sqlite');
    const lite = new DatabaseSync(file);
    // The schema of the previous, SQLite-based version of the app.
    lite.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        role TEXT NOT NULL, password_hash TEXT NOT NULL, salt TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL);
      CREATE TABLE tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, creator_id INTEGER NOT NULL, assignee_id INTEGER,
        due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT);
      CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, user_id INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE activity (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, user_id INTEGER, type TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    `);
    const { hash, salt } = hashPassword('oldpassword1');
    const ts = '2025-03-04T10:00:00.000Z';
    lite.prepare('INSERT INTO users VALUES (?,?,?,?,?,?,?,?)').run(1, 'Old Boss', 'Old.Boss@Test.local', 'manager', hash, salt, 1, ts);
    lite.prepare('INSERT INTO users VALUES (?,?,?,?,?,?,?,?)').run(7, 'Old Staff', 'staff@test.local', 'employee', hash, salt, 0, ts);
    lite.prepare('INSERT INTO sessions VALUES (?,?,?)').run('old-token', 1, '2099-01-01T00:00:00.000Z');
    lite.prepare('INSERT INTO tickets VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(3, 'Old ticket ä ö ü € "quoted"', 'multi\nline', 'IT', 'high', 'completed', 1, 7, '2025-04-01', ts, ts, ts);
    lite.prepare('INSERT INTO tickets VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(12, 'Second', '', 'HR', 'low', 'open', 7, null, null, ts, ts, null);
    lite.prepare('INSERT INTO comments VALUES (?,?,?,?,?)').run(5, 3, 1, 'old comment', ts);
    lite.prepare('INSERT INTO activity VALUES (?,?,?,?,?,?)').run(9, 3, 1, 'status_changed', '{"from":"open","to":"completed"}', ts);
    lite.prepare('INSERT INTO activity VALUES (?,?,?,?,?,?)').run(10, 12, null, 'ticket_created', 'not json', ts);
    lite.close();

    const script = fileURLToPath(new URL('../scripts/migrate-sqlite-to-pg.mjs', import.meta.url));
    const run = (schema, ...extra) =>
      spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, file, ...extra], {
        env: { ...process.env, DATABASE_URL: url, PGOPTIONS: opt(schema) },
        encoding: 'utf8',
      });

    const C = await newSchema();
    const dbC = await open(C);

    await ok('import: dry run copies and verifies, then changes nothing', async () => {
      const r = run(C, '--dry-run');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /Dry run OK/);
      assert.equal((await dbC.get('SELECT COUNT(*) AS n FROM users')).n, 0);
    });

    await ok('import: copies users, tickets, comments and history with original ids', async () => {
      const r = run(C);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /All rows copied and verified/);
      assert.deepEqual((await dbC.all('SELECT id FROM users ORDER BY id')).map((x) => x.id), [1, 7]);
      assert.deepEqual((await dbC.all('SELECT id FROM tickets ORDER BY id')).map((x) => x.id), [3, 12]);
      const t = await dbC.get('SELECT * FROM tickets WHERE id = 3');
      assert.equal(t.title, 'Old ticket ä ö ü € "quoted"');
      assert.equal(t.description, 'multi\nline');
      assert.equal(t.due_date, '2025-04-01');
      assert.equal(new Date(t.created_at).toISOString(), ts);
      assert.equal((await dbC.get('SELECT active FROM users WHERE id = 7')).active, false);
      assert.equal((await dbC.get('SELECT category FROM tickets WHERE id = 3')).category, 'IT', 'old department value imported');
      const a = await dbC.all('SELECT id, detail FROM activity ORDER BY id');
      assert.deepEqual(a[0].detail, { from: 'open', to: 'completed' });
      assert.deepEqual(a[1].detail, {}, 'unreadable detail is stored as {} and reported, not fatal');
      assert.equal((await dbC.get('SELECT COUNT(*) AS n FROM sessions')).n, 0, 'sessions are not copied');
    });

    await ok('import: migrated users can log in; new rows get ids after the old ones', async () => {
      const s = await serve(dbC);
      const login = await s.call('POST', '/api/login', { body: { email: 'old.boss@test.local', password: 'oldpassword1' } });
      assert.equal(login.status, 200, 'password hash was carried over');
      const made = await s.call('POST', '/api/tickets', { token: login.data.token, body: { title: 'New after import', category: 'IT' } });
      assert.equal(made.status, 200);
      assert.equal(made.data.id, 13, 'sequence continues after the highest imported id');
      const u = await s.call('POST', '/api/users', { token: login.data.token, body: { name: 'N', email: 'n@test.local', password: 'password123' } });
      assert.equal(u.data.id, 8);
      const d = (await s.call('GET', `/api/tickets/3`, { token: login.data.token })).data;
      assert.equal(d.comments.length, 1);
      assert.equal(d.ticket.assignee_name, 'Old Staff');
    });

    await ok('import: refuses a non-empty database and changes nothing', async () => {
      const before = (await dbC.get('SELECT COUNT(*) AS n FROM tickets')).n;
      const r = run(C);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /already has data/);
      assert.equal((await dbC.get('SELECT COUNT(*) AS n FROM tickets')).n, before);
    });
    rmSync(dir, { recursive: true, force: true });
  }
} finally {
  for (const s of servers) s.close();
  for (const d of opened) await d.close().catch(() => {});
  for (const s of schemas) await boot.run(`DROP SCHEMA IF EXISTS ${s} CASCADE`).catch(() => {});
  await boot.close().catch(() => {});
}

console.log(`\n${passed} checks passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
