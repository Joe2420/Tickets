import { createServer } from 'node:http';
import { createDb, createPool, initSchema } from './server/db.js';
import { ensureAdmin, purgeExpiredSessions } from './server/auth.js';
import { createApp } from './server/app.js';

const PORT = Number(process.env.PORT) || 3000;
const TIMEZONE = process.env.APP_TIMEZONE || 'Europe/Luxembourg';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set.');
  console.error('Set it to your Neon connection string (Render: Environment tab; local: copy .env.example to .env).');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A suspended Neon database can take a few seconds to wake up, so the first connection is retried.
async function connect(db) {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.get('SELECT 1');
      return;
    } catch (e) {
      if (attempt >= 5) throw e;
      console.log(`Waiting for the database (${e.message}), retry ${attempt}/4…`);
      await sleep(2000 * attempt);
    }
  }
}

async function start() {
  const db = createDb(createPool(process.env.DATABASE_URL));
  await connect(db);
  await initSchema(db);

  if (!(await db.get('SELECT 1 AS ok FROM pg_timezone_names WHERE name = ?', [TIMEZONE]))) {
    throw new Error(`APP_TIMEZONE "${TIMEZONE}" is not a valid time zone name (example: Europe/Luxembourg)`);
  }

  const admin = await ensureAdmin(db, {
    email: process.env.ADMIN_EMAIL || 'admin@company.local',
    password: process.env.ADMIN_PASSWORD,
  });
  if (admin) {
    console.log('\nFirst start: created the initial manager account.');
    console.log(`  Email:    ${admin.email}`);
    // Only a generated password is shown (there is no other way to learn it). One you chose is never written to the logs.
    console.log(admin.generated
      ? `  Password: ${admin.password}   (generated – change it after signing in)\n`
      : '  Password: the ADMIN_PASSWORD you set (not logged)\n');
  }
  await purgeExpiredSessions(db);

  const server = createServer(createApp(db, { timezone: TIMEZONE }));
  server.listen(PORT, () => console.log(`Company HQ running on port ${PORT} (time zone ${TIMEZONE})`));

  // Render sends SIGTERM on every deploy/restart: finish open requests, then close the pool.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    console.log('Shutting down…');
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(async () => {
      await db.close().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));
start().catch((e) => {
  console.error('Startup failed:', e.message);
  process.exit(1);
});
