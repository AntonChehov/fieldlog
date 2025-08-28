import type { Pool } from 'pg';
import { newId } from '../db';

export type ObservationStatus = 'open' | 'closed';
export interface ObservationInput { title: string; description: string; status?: ObservationStatus }
export interface Observation {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  status: ObservationStatus;
  createdAt: string;
  updatedAt: string;
}
interface ObservationRow {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  status: ObservationStatus;
  created_at: Date;
  updated_at: Date;
}

export class ForbiddenObservationError extends Error {}
export class ObservationNotFoundError extends Error {}

function present(row: ObservationRow): Observation {
  return {
    id: row.id, ownerId: row.owner_id,
    title: row.title, description: row.description, status: row.status,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class ObservationStore {
  constructor(private readonly pool: Pool) {}

  async create(ownerId: string, input: Required<ObservationInput>): Promise<Observation> {
    const id = newId();
    const now = new Date();
    const result = await this.pool.query<ObservationRow>(
      `INSERT INTO observations (id, owner_id, title, description, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       RETURNING id, owner_id, title, description, status, created_at, updated_at`,
      [id, ownerId, input.title, input.description, input.status, now],
    );
    return present(result.rows[0]);
  }

  async find(id: string): Promise<Observation | null> {
    const result = await this.pool.query<ObservationRow>(
      `SELECT id, owner_id, title, description, status, created_at, updated_at
       FROM observations WHERE id = $1`,
      [id],
    );
    return result.rows[0] ? present(result.rows[0]) : null;
  }

  async list(limit: number, status?: ObservationStatus, after?: { createdAt: Date; id: string }): Promise<{ items: Observation[]; nextCursor: string | null }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (status) {
      values.push(status);
      conditions.push(`status = $${values.length}`);
    }
    if (after) {
      values.push(after.createdAt, after.id);
      conditions.push(`(created_at, id) < ($${values.length - 1}, $${values.length})`);
    }
    values.push(limit + 1);
    const result = await this.pool.query<ObservationRow>(
      `SELECT id, owner_id, title, description, status, created_at, updated_at
       FROM observations ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values,
    );
    const hasMore = result.rows.length > limit;
    const items = result.rows.slice(0, limit).map(present);
    const last = items.at(-1);
    const nextCursor = hasMore && last
      ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null;
    return { items, nextCursor };
  }

  private async assertPresentOrForbidden(id: string): Promise<never> {
    const result = await this.pool.query('SELECT 1 FROM observations WHERE id = $1', [id]);
    if (result.rows.length) throw new ForbiddenObservationError('Not the observation owner');
    throw new ObservationNotFoundError('Observation not found');
  }

  async update(id: string, ownerId: string, changes: Partial<ObservationInput>): Promise<Observation> {
    const assignments: string[] = [];
    const values: unknown[] = [];
    for (const field of ['title', 'description', 'status'] as const) {
      if (changes[field] !== undefined) {
        values.push(changes[field]);
        assignments.push(`${field} = $${values.length}`);
      }
    }
    values.push(new Date(), id, ownerId);
    assignments.push(`updated_at = $${values.length - 2}`);
    const result = await this.pool.query<ObservationRow>(
      `UPDATE observations SET ${assignments.join(', ')}
       WHERE id = $${values.length - 1} AND owner_id = $${values.length}
       RETURNING id, owner_id, title, description, status, created_at, updated_at`,
      values,
    );
    if (result.rows[0]) return present(result.rows[0]);
    return this.assertPresentOrForbidden(id);
  }

  async remove(id: string, ownerId: string): Promise<void> {
    const result = await this.pool.query(
      'DELETE FROM observations WHERE id = $1 AND owner_id = $2',
      [id, ownerId],
    );
    if (!result.rowCount) await this.assertPresentOrForbidden(id);
  }
}
