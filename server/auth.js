import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { INIT_LOCK_SQL } from './db.js';

const SESSION_DAYS = 14;

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const hash = scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, hash, salt) {
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export async function createSession(db, userId) {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', [token, userId, expires]);
  return token;
}

export async function userFromToken(db, token) {
  if (!token) return null;
  const row = await db.get(
    `SELECT u.id, u.name, u.email, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND u.active AND s.expires_at > now()`,
    [token]
  );
  return row ?? null;
}

// Sessions now survive restarts, so old ones are cleaned up explicitly (at startup and on each login).
export const purgeExpiredSessions = (db) => db.run('DELETE FROM sessions WHERE expires_at < now()');

// Creates the first manager only when the users table is completely empty.
export async function ensureAdmin(db, { email, password, name = 'Administrator' }) {
  return db.tx(async (tx) => {
    await tx.run(INIT_LOCK_SQL);
    const { n } = await tx.get('SELECT COUNT(*) AS n FROM users');
    if (n > 0) return null;
    const generated = password || randomBytes(9).toString('base64url');
    const { hash, salt } = hashPassword(generated);
    await tx.run(
      `INSERT INTO users (name, email, role, password_hash, salt, active, created_at)
       VALUES (?, ?, 'manager', ?, ?, TRUE, ?)`,
      [name, email.toLowerCase(), hash, salt, new Date().toISOString()]
    );
    return { email, password: generated, generated: !password };
  });
}
