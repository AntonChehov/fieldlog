import { Pool } from 'pg';
import { newId } from '../db';

export class AuthStore {
  constructor(private readonly pool: Pool) {}

  async createAccount(email: string, passwordHash: string): Promise<{ id: string; email: string }> {
    const id = newId();
    await this.pool.query(
      'INSERT INTO accounts (id, email, password_hash) VALUES ($1, $2, $3)',
      [id, email, passwordHash],
    );
    return { id, email };
  }

  async findAccount(email: string): Promise<{ id: string; email: string; passwordHash: string } | null> {
    const { rows } = await this.pool.query<{ id: string; email: string; passwordHash: string }>(
      'SELECT id, email, password_hash AS "passwordHash" FROM accounts WHERE email = $1',
      [email],
    );
    return rows[0] ?? null;
  }

  async recordFailedLogin(ip: string, email: string): Promise<number> {
    // A conflicting insert locks the row, so concurrent failures cannot lose an increment.
    const { rows } = await this.pool.query<{ count: number }>(
      `INSERT INTO failed_logins (key, count, expires_at)
       VALUES ($1, 1, CURRENT_TIMESTAMP + INTERVAL '15 minutes')
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN failed_logins.expires_at <= CURRENT_TIMESTAMP
                      THEN 1 ELSE failed_logins.count + 1 END,
         expires_at = CASE WHEN failed_logins.expires_at <= CURRENT_TIMESTAMP
                           THEN EXCLUDED.expires_at ELSE failed_logins.expires_at END
       RETURNING count`,
      [JSON.stringify([ip, email])],
    );
    return rows[0].count;
  }

  async clearFailedLogins(ip: string, email: string): Promise<void> {
    await this.pool.query('DELETE FROM failed_logins WHERE key = $1', [JSON.stringify([ip, email])]);
  }
}
