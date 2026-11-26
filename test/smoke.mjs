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

  await ok('schema init is idempotent and records one migration', async () => {
    await initSchema(db);
    await initSchema(db);
    assert.equal((await db.all('SELECT id FROM schema_migrations')).length, 1);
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
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Laptop', category: 'Nope' } })).status, 400);
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Bad\u0000title', category: 'IT' } })).status, 400, 'NUL byte');
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'x', category: 'IT', due_date: '2026-02-31' } })).status, 400, 'impossible date');
    assert.equal((await call('POST', '/api/tickets', { token: anna.token, body: { title: 'x', category: 'IT', assignee_id: '99999999999' } })).status, 400, 'huge assignee id');
    const r = await call('POST', '/api/tickets', { token: anna.token, body: { title: 'Laptop broken', description: 'Screen flickers', category: 'IT', priority: 'high', due_date: '2020-01-01' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'open');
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
    assert.equal((await t('category=IT')).length, 1);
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
    assert.equal((await dbs[0].all('SELECT id FROM schema_migrations')).length, 1);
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
