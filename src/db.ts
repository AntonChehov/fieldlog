import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';

export function newId(): string {
  return randomBytes(12).toString('hex');
}

export async function initializeDatabase(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS accounts (
      id varchar(24) PRIMARY KEY,
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS failed_logins (
      key text PRIMARY KEY,
      count integer NOT NULL,
      expires_at timestamptz(3) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS failed_logins_expiry ON failed_logins (expires_at);
    CREATE TABLE IF NOT EXISTS observations (
      id varchar(24) PRIMARY KEY,
      owner_id varchar(24) NOT NULL REFERENCES accounts(id),
      title text NOT NULL,
      description text NOT NULL,
      status text NOT NULL CHECK (status IN ('open', 'closed')),
      created_at timestamptz(3) NOT NULL,
      updated_at timestamptz(3) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS observations_page ON observations (created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS observations_status_page ON observations (status, created_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS notes (
      id varchar(24) PRIMARY KEY,
      observation_id varchar(24) NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
      author_id varchar(24) NOT NULL REFERENCES accounts(id),
      text text NOT NULL,
      created_at timestamptz(3) NOT NULL,
      updated_at timestamptz(3)
    );
    CREATE INDEX IF NOT EXISTS notes_page ON notes (observation_id, created_at DESC, id DESC);
  `);
}

export async function pruneExpiredLogins(pool: Pool): Promise<void> {
  await pool.query('DELETE FROM failed_logins WHERE expires_at <= CURRENT_TIMESTAMP');
}
