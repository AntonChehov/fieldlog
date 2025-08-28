import type { Pool } from 'pg';
import { newId } from '../db';
import { ObservationNotFoundError } from '../observations/store';

interface NoteRow {
  id: string;
  observation_id: string;
  author_id: string;
  text: string;
  created_at: Date;
  updated_at: Date | null;
}
export interface Note {
  id: string;
  observationId: string;
  authorId: string;
  text: string;
  createdAt: string;
  updatedAt?: string;
}

function present(row: NoteRow): Note {
  return {
    id: row.id, observationId: row.observation_id,
    authorId: row.author_id, text: row.text,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at?.toISOString(),
  };
}

export class ForbiddenNoteError extends Error {}
export class NoteNotFoundError extends Error {}

export class NoteStore {
  constructor(private readonly pool: Pool) {}

  async create(observationId: string, authorId: string, text: string): Promise<Note> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const parent = await client.query('SELECT id FROM observations WHERE id = $1 FOR KEY SHARE', [observationId]);
      if (parent.rowCount === 0) throw new ObservationNotFoundError('Observation not found');
      const { rows } = await client.query<NoteRow>(
        `INSERT INTO notes (id, observation_id, author_id, text, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, observation_id, author_id, text, created_at, updated_at`,
        [newId(), observationId, authorId, text, new Date()],
      );
      await client.query('COMMIT');
      return present(rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async list(observationId: string, limit: number, after?: { createdAt: Date; id: string }): Promise<{ items: Note[]; nextCursor: string | null }> {
    const parent = await this.pool.query('SELECT id FROM observations WHERE id = $1', [observationId]);
    if (parent.rowCount === 0) throw new ObservationNotFoundError('Observation not found');
    const { rows } = after
      ? await this.pool.query<NoteRow>(
        `SELECT id, observation_id, author_id, text, created_at, updated_at
         FROM notes WHERE observation_id = $1 AND (created_at, id) < ($2, $3)
         ORDER BY created_at DESC, id DESC LIMIT $4`,
        [observationId, after.createdAt, after.id, limit + 1],
      )
      : await this.pool.query<NoteRow>(
        `SELECT id, observation_id, author_id, text, created_at, updated_at
         FROM notes WHERE observation_id = $1
         ORDER BY created_at DESC, id DESC LIMIT $2`,
        [observationId, limit + 1],
      );
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(present);
    const last = items.at(-1);
    return { items, nextCursor: hasMore && last
      ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null };
  }

  async count(observationId: string): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      'SELECT count(*) AS count FROM notes WHERE observation_id = $1',
      [observationId],
    );
    return Number(rows[0].count);
  }

  async update(observationId: string, noteId: string, authorId: string, text: string): Promise<Note> {
    const { rows } = await this.pool.query<NoteRow>(
      `UPDATE notes SET text = $4, updated_at = $5
       WHERE id = $1 AND observation_id = $2 AND author_id = $3
       RETURNING id, observation_id, author_id, text, created_at, updated_at`,
      [noteId, observationId, authorId, text, new Date()],
    );
    if (rows[0]) return present(rows[0]);
    const existing = await this.pool.query('SELECT id FROM notes WHERE id = $1 AND observation_id = $2', [noteId, observationId]);
    if (existing.rowCount !== 0) throw new ForbiddenNoteError('Not the note author');
    throw new NoteNotFoundError('Note not found');
  }

  async remove(observationId: string, noteId: string, authorId: string): Promise<void> {
    const result = await this.pool.query(
      'DELETE FROM notes WHERE id = $1 AND observation_id = $2 AND author_id = $3',
      [noteId, observationId, authorId],
    );
    if (result.rowCount === 1) return;
    const existing = await this.pool.query('SELECT id FROM notes WHERE id = $1 AND observation_id = $2', [noteId, observationId]);
    if (existing.rowCount !== 0) throw new ForbiddenNoteError('Not the note author');
    throw new NoteNotFoundError('Note not found');
  }
}
