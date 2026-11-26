// One-off copy of an existing SQLite database file (the old data/hq.sqlite) into PostgreSQL.
//
//   DATABASE_URL="postgresql://…" node --disable-warning=ExperimentalWarning scripts/migrate-sqlite-to-pg.mjs path/to/hq.sqlite [--dry-run]
//
// - Reads the SQLite file read-only; it is never modified.
// - Copies users, tickets, comments and activity with their original ids, password hashes and timestamps.
// - Sessions are not copied (everyone simply signs in again).
// - Refuses to run if the target database already contains users or tickets, so nothing can be overwritten or duplicated.
// - Everything happens in ONE transaction and the row counts are compared before it commits.
// - --dry-run does the full copy and verification, then rolls back.
// Needs Node 22.13+ only for this script (it reads the SQLite file with the built-in node:sqlite module).

import { existsSync } from 'node:fs';
import { createDb, createPool, initSchema, INIT_LOCK_SQL } from '../server/db.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const file = args.find((a) => !a.startsWith('--'));

function fail(msg) {
  console.error(`\nERROR: ${msg}\n`);
  process.exit(1);
}

if (!file) fail('Usage: node scripts/migrate-sqlite-to-pg.mjs <path-to-hq.sqlite> [--dry-run]');
if (!existsSync(file)) fail(`SQLite file not found: ${file}`);
if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set (the PostgreSQL / Neon connection string).');

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  fail(`This script needs Node 22.13 or newer to read the SQLite file (you have ${process.version}).`);
}

const src = new DatabaseSync(file, { readOnly: true });
const TABLES = ['users', 'tickets', 'comments', 'activity'];

// Column lists per table: [column, converter]. Converters turn SQLite values into PostgreSQL-friendly ones.
const str = (v) => (v === undefined || v === null ? null : String(v));
const int = (v) => (v === undefined || v === null ? null : Number(v));
const bool = (v) => !!Number(v);
const json = (v) => {
  try {
    const parsed = typeof v === 'string' ? JSON.parse(v) : v;
    return JSON.stringify(parsed ?? {});
  } catch {
    warnings.push('an activity row had unreadable detail and was stored as {}');
    return '{}';
  }
};
const warnings = [];

const COLUMNS = {
  users: [['id', int], ['name', str], ['email', str], ['role', str], ['password_hash', str], ['salt', str], ['active', bool], ['created_at', str]],
  tickets: [['id', int], ['title', str], ['description', str], ['category', str], ['priority', str], ['status', str], ['creator_id', int], ['assignee_id', int], ['due_date', str], ['created_at', str], ['updated_at', str], ['completed_at', str]],
  comments: [['id', int], ['ticket_id', int], ['user_id', int], ['body', str], ['created_at', str]],
  activity: [['id', int], ['ticket_id', int], ['user_id', int], ['type', str], ['detail', json], ['created_at', str]],
};
const CASTS = { detail: '::jsonb' };

// Check the file looks like our old database before touching anything.
for (const t of TABLES) {
  const have = new Set(src.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  if (!have.size) fail(`The SQLite file has no "${t}" table. Is this the right file?`);
  const missing = COLUMNS[t].map(([c]) => c).filter((c) => !have.has(c));
  if (missing.length) fail(`Table "${t}" is missing columns: ${missing.join(', ')}`);
}
const sourceCount = Object.fromEntries(TABLES.map((t) => [t, src.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
console.log('Source (SQLite):', sourceCount);

const db = createDb(createPool(process.env.DATABASE_URL));
await initSchema(db);

class Abort extends Error {}
try {
  await db.tx(async (tx) => {
    await tx.run(INIT_LOCK_SQL);
    for (const t of TABLES) {
      const { n } = await tx.get(`SELECT COUNT(*) AS n FROM ${t}`);
      if (n > 0) throw new Abort(`The target database already has data in "${t}" (${n} rows). This script only imports into an empty database, so nothing was changed.`);
    }

    for (const t of TABLES) {
      const cols = COLUMNS[t];
      const rows = src.prepare(`SELECT ${cols.map(([c]) => c).join(', ')} FROM ${t} ORDER BY id`).all();
      const CHUNK = 200;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const part = rows.slice(i, i + CHUNK);
        const params = [];
        const tuples = part.map((r) => {
          const ph = cols.map(([c, conv]) => {
            params.push(conv(r[c]));
            return `?${CASTS[c] ?? ''}`;
          });
          return `(${ph.join(', ')})`;
        });
        await tx.run(`INSERT INTO ${t} (${cols.map(([c]) => c).join(', ')}) VALUES ${tuples.join(', ')}`, params);
      }
      console.log(`  copied ${rows.length} ${t}`);
    }

    // Ids were inserted explicitly, so move each sequence past the highest id; otherwise the next new ticket would collide.
    for (const t of TABLES) {
      await tx.run(
        `SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 1), (SELECT MAX(id) IS NOT NULL FROM ${t}))`
      );
    }

    for (const t of TABLES) {
      const { n } = await tx.get(`SELECT COUNT(*) AS n FROM ${t}`);
      if (n !== sourceCount[t]) throw new Abort(`Row count mismatch in "${t}": source ${sourceCount[t]}, target ${n}. Nothing was committed.`);
    }
    if (dryRun) throw new Abort('__dry_run__');
  });
  console.log('\nDone. All rows copied and verified.');
  if (warnings.length) console.log('Notes:', [...new Set(warnings)].join('; '));
  console.log('Sessions were not copied: everyone signs in again with their existing password.');
} catch (e) {
  if (e instanceof Abort && e.message === '__dry_run__') {
    console.log('\nDry run OK: every row copied and the counts matched. Rolled back, nothing was changed.');
  } else if (e instanceof Abort) {
    await db.close();
    fail(e.message);
  } else {
    await db.close();
    fail(`Import failed and was rolled back (${e.message}).`);
  }
}
await db.close();
