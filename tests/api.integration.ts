import { randomUUID } from 'node:crypto';
import { Express } from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { initializeDatabase, pruneExpiredLogins } from '../src/db';
import { createApp } from '../src/app';
import { AuthStore } from '../src/auth/store';
import { NoteStore } from '../src/notes/store';
import { ObservationStore } from '../src/observations/store';

jest.setTimeout(20000);

const secret = 'integration-secret-at-least-32-characters';
const password = 'correct horse battery staple';
let admin: Pool;
let pool: Pool;
let schema: string;
let app: Express;

beforeAll(async () => {
  if (!process.env.DATABASE_TEST_URL) throw new Error('DATABASE_TEST_URL is required');
  schema = `fieldlog_test_${randomUUID().replace(/-/g, '')}`;
  admin = new Pool({ connectionString: process.env.DATABASE_TEST_URL });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: process.env.DATABASE_TEST_URL,
    options: `-c search_path=${schema}`,
  });
  await initializeDatabase(pool);
  const accounts = new AuthStore(pool);
  const observations = new ObservationStore(pool);
  const notes = new NoteStore(pool);
  app = createApp(accounts, observations, notes, secret, pool);
});

afterAll(async () => {
  if (pool) await pool.end();
  if (admin) {
    try {
      if (schema) await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.end();
    }
  }
});

async function signup(email: string): Promise<{ token: string; id: string }> {
  const response = await request(app).post('/v1/auth/signup').send({ email, password });
  expect(response.status).toBe(201);
  return { token: response.body.token as string, id: response.body.account.id as string };
}

it('uniquely indexes normalized emails and blocks a sixth login attempt', async () => {
  const email = `member-${randomUUID()}@example.test`;
  const [a, b] = await Promise.all([
    request(app).post('/v1/auth/signup').send({ email, password }),
    request(app).post('/v1/auth/signup').send({ email: email.toUpperCase(), password }),
  ]);
  expect([a.status, b.status].sort()).toEqual([201, 409]);
  const authenticated = await request(app).post('/v1/auth/login').send({ email, password });
  expect(authenticated.status).toBe(200);
  expect((await request(app).get('/v1/me').set('Authorization', `Bearer ${authenticated.body.token}`)).status).toBe(200);
  const attempts = await Promise.all(Array.from({ length: 8 }, () => request(app).post('/v1/auth/login')
    .send({ email, password: 'wrong' })));
  expect(attempts.map(({ status }) => status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
});

it('reopens the login window after expiry before cleanup', async () => {
  const email = `window-${randomUUID()}@example.test`;
  expect((await request(app).post('/v1/auth/signup').send({ email, password })).status).toBe(201);
  const login = (candidate: string) => request(app).post('/v1/auth/login')
    .send({ email, password: candidate });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    expect((await login('wrong')).status).toBe(401);
  }
  expect((await login(password)).status).toBe(429);
  const expired = await pool.query(
    "UPDATE failed_logins SET expires_at = to_timestamp(0) WHERE (key::jsonb ->> 1) = $1 AND count = 6",
    [email],
  );
  expect(expired.rowCount).toBe(1);
  const pending = await pool.query(
    "SELECT count(*)::integer AS count FROM failed_logins WHERE (key::jsonb ->> 1) = $1 AND expires_at < now()",
    [email],
  );
  expect(pending.rows[0].count).toBe(1);
  expect((await login(password)).status).toBe(200);
  expect((await login('wrong')).status).toBe(401);
});

it('removes expired login reservations without dropping active windows', async () => {
  await pool.query(
    `INSERT INTO failed_logins (key, count, expires_at)
     VALUES ($1, 1, to_timestamp(0)), ($2, 1, now() + interval '15 minutes')`,
    [JSON.stringify(['expired', 'expired@example.test']), JSON.stringify(['active', 'active@example.test'])],
  );
  await pruneExpiredLogins(pool);
  const result = await pool.query('SELECT key FROM failed_logins WHERE key = ANY($1::text[])', [
    [JSON.stringify(['expired', 'expired@example.test']), JSON.stringify(['active', 'active@example.test'])],
  ]);
  expect(result.rows.map(({ key }: { key: string }) => key)).toEqual([JSON.stringify(['active', 'active@example.test'])]);
});

it('keeps author permissions and parent-note integrity under concurrent deletion', async () => {
  const owner = await signup(`owner-${randomUUID()}@example.test`);
  const author = await signup(`author-${randomUUID()}@example.test`);
  const created = await request(app).post('/v1/observations').set('Authorization', `Bearer ${owner.token}`)
    .send({ title: 'Damaged bridge', description: 'Loose railing' });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  expect(id).toMatch(/^[0-9a-f]{24}$/);
  expect(created.body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect((await request(app).get(`/v1/observations/${id.toUpperCase()}`)
    .set('Authorization', `Bearer ${owner.token}`)).status).toBe(200);
  const path = `/v1/observations/${id}/notes`;
  expect((await request(app).patch(`/v1/observations/${id}`).set('Authorization', `Bearer ${author.token}`)
    .send({ status: 'closed' })).status).toBe(403);
  const added = await request(app).post(path).set('Authorization', `Bearer ${author.token}`).send({ text: 'Missing bolt' });
  expect(added.status).toBe(201);
  expect(added.body.id).toMatch(/^[0-9a-f]{24}$/);
  expect(added.body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect((await request(app).get(`${path.replace(id, id.toUpperCase())}`)
    .set('Authorization', `Bearer ${owner.token}`)).status).toBe(200);
  expect((await request(app).get(`/v1/observations/${id}`).set('Authorization', `Bearer ${owner.token}`)).body.noteCount).toBe(1);
  expect((await request(app).delete(`${path}/${added.body.id}`).set('Authorization', `Bearer ${owner.token}`)).status).toBe(403);
  const second = await request(app).post(path).set('Authorization', `Bearer ${author.token}`).send({ text: 'Second note' });
  expect(second.status).toBe(201);
  await pool.query(
    'UPDATE notes SET created_at = $1 WHERE id = ANY($2::text[])',
    [new Date('2025-08-21T00:00:00Z'), [added.body.id as string, second.body.id as string]],
  );
  const firstPage = await request(app).get(`${path}?limit=1`).set('Authorization', `Bearer ${owner.token}`);
  const cursor = JSON.parse(Buffer.from(firstPage.body.nextCursor as string, 'base64url').toString('utf8')) as {
    createdAt: string; id: string;
  };
  expect(cursor).toEqual({
    createdAt: '2025-08-21T00:00:00.000Z',
    id: firstPage.body.items[0].id,
  });
  const nextPage = await request(app).get(`${path}?limit=1&cursor=${encodeURIComponent(firstPage.body.nextCursor as string)}`)
    .set('Authorization', `Bearer ${owner.token}`);
  expect([firstPage.body.items[0].id, nextPage.body.items[0].id])
    .toEqual([added.body.id, second.body.id].sort().reverse());
  expect(nextPage.body.nextCursor).toBeNull();
  const uppercaseCursor = Buffer.from(JSON.stringify({ ...cursor, id: cursor.id.toUpperCase() })).toString('base64url');
  const repeated = await request(app).get(`${path}?limit=1&cursor=${uppercaseCursor}`)
    .set('Authorization', `Bearer ${owner.token}`);
  expect(repeated.body.items[0].id).toBe(nextPage.body.items[0].id);
  const race = await Promise.all([
    request(app).delete(`/v1/observations/${id}`).set('Authorization', `Bearer ${owner.token}`),
    ...Array.from({ length: 6 }, () => request(app).post(path).set('Authorization', `Bearer ${author.token}`)
      .send({ text: 'Concurrent note' })),
  ]);
  expect(race[0].status).toBe(204);
  for (const response of race.slice(1)) expect([201, 404]).toContain(response.status);
  expect((await request(app).post(path).set('Authorization', `Bearer ${author.token}`).send({ text: 'Too late' })).status).toBe(404);
  expect((await pool.query('SELECT count(*)::integer AS count FROM notes WHERE observation_id = $1', [id])).rows[0].count).toBe(0);
  expect((await pool.query('SELECT count(*)::integer AS count FROM observations WHERE id = $1', [id])).rows[0].count).toBe(0);
});

it('adds a note while another transaction holds a parent key-share lock', async () => {
  const owner = await signup(`parallel-${randomUUID()}@example.test`);
  const observation = await new ObservationStore(pool).create(owner.id, {
    title: 'Shared parent', description: 'Parallel notes', status: 'open',
  });
  const holder = await pool.connect();
  const concurrentPool = new Pool({
    connectionString: process.env.DATABASE_TEST_URL,
    options: `-c search_path=${schema} -c lock_timeout=1000`,
  });
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM observations WHERE id = $1 FOR KEY SHARE', [observation.id]);
    const note = await new NoteStore(concurrentPool).create(observation.id, owner.id, 'Concurrent insertion');
    expect(note.observationId).toBe(observation.id);
    expect(await new NoteStore(pool).count(observation.id)).toBe(1);
  } finally {
    await holder.query('ROLLBACK');
    holder.release();
    await concurrentPool.end();
    await new ObservationStore(pool).remove(observation.id, owner.id);
  }
});

it('allows only a note author to edit text without resurrecting a deleted observation', async () => {
  const owner = await signup(`owner-${randomUUID()}@example.test`);
  const author = await signup(`author-${randomUUID()}@example.test`);
  const created = await request(app).post('/v1/observations').set('Authorization', `Bearer ${owner.token}`)
    .send({ title: 'Trail', description: 'Closed path' });
  expect(created.status).toBe(201);
  const path = `/v1/observations/${created.body.id as string}/notes`;
  const note = await request(app).post(path).set('Authorization', `Bearer ${author.token}`).send({ text: 'Old wording' });
  expect(note.status).toBe(201);
  expect(note.body).not.toHaveProperty('updatedAt');
  const url = `${path}/${note.body.id as string}`;
  expect((await request(app).patch(url).set('Authorization', `Bearer ${owner.token}`).send({ text: 'Foreign edit' })).status).toBe(403);
  const edited = await request(app).patch(url).set('Authorization', `Bearer ${author.token}`).send({ text: '  New wording  ' });
  expect(edited.status).toBe(200);
  expect(edited.body.text).toBe('New wording');
  expect(Date.parse(edited.body.updatedAt as string)).toBeGreaterThanOrEqual(Date.parse(note.body.createdAt as string));
  expect(edited.body.createdAt).toBe(note.body.createdAt);
  const listing = await request(app).get(path).set('Authorization', `Bearer ${owner.token}`);
  expect(listing.body.items[0].text).toBe('New wording');
  expect(listing.body.items[0].updatedAt).toBe(edited.body.updatedAt);
  const detail = await request(app).get(`/v1/observations/${created.body.id as string}`)
    .set('Authorization', `Bearer ${owner.token}`);
  expect(detail.body.noteCount).toBe(1);
  expect((await request(app).delete(`/v1/observations/${created.body.id as string}`)
    .set('Authorization', `Bearer ${owner.token}`)).status).toBe(204);
  expect((await request(app).patch(url).set('Authorization', `Bearer ${author.token}`)
    .send({ text: 'Too late' })).status).toBe(404);
  expect((await pool.query('SELECT count(*)::integer AS count FROM notes WHERE id = $1', [note.body.id as string])).rows[0].count).toBe(0);
});

it('keeps observation pages stable with equal timestamps, a status filter, and a newer insert', async () => {
  const owner = await signup(`pages-${randomUUID()}@example.test`);
  const create = (title: string) => request(app).post('/v1/observations')
    .set('Authorization', `Bearer ${owner.token}`).send({ title, description: 'Field check' });
  const [first, second, closed] = await Promise.all([create('First'), create('Second'), create('Closed')]);
  expect([first.status, second.status, closed.status]).toEqual([201, 201, 201]);
  expect((await request(app).patch(`/v1/observations/${closed.body.id as string}`)
    .set('Authorization', `Bearer ${owner.token}`).send({ status: 'closed' })).status).toBe(200);
  const openIds = [first.body.id as string, second.body.id as string].sort().reverse();
  await pool.query(
    'UPDATE observations SET created_at = $1 WHERE id = ANY($2::text[])',
    [new Date('2025-08-21T00:00:00Z'), [first, second, closed].map(({ body }) => body.id as string)],
  );
  const path = '/v1/observations?status=open&limit=1';
  const page = await request(app).get(path).set('Authorization', `Bearer ${owner.token}`);
  expect(page.status).toBe(200);
  expect(page.body.items.map((item: { id: string }) => item.id)).toEqual(openIds.slice(0, 1));
  expect(typeof page.body.nextCursor).toBe('string');
  expect((await create('Newer')).status).toBe(201);
  const next = await request(app).get(`${path}&cursor=${encodeURIComponent(page.body.nextCursor as string)}`)
    .set('Authorization', `Bearer ${owner.token}`);
  expect(next.body.items.map((item: { id: string }) => item.id)).toEqual(openIds.slice(1));
  expect(next.body.nextCursor).toBeNull();
  const filtered = await request(app).get('/v1/observations?status=closed')
    .set('Authorization', `Bearer ${owner.token}`);
  expect(filtered.body.items.map((item: { id: string }) => item.id)).toContain(closed.body.id);
  expect(filtered.body.items).toHaveLength(1);
});

it('never resurrects an observation or note during concurrent edits and deletion', async () => {
  const owner = await signup(`race-owner-${randomUUID()}@example.test`);
  const author = await signup(`race-author-${randomUUID()}@example.test`);
  const created = await request(app).post('/v1/observations').set('Authorization', `Bearer ${owner.token}`)
    .send({ title: 'Fallen tree', description: 'East path' });
  expect(created.status).toBe(201);
  const observationId = created.body.id as string;
  const note = await request(app).post(`/v1/observations/${observationId}/notes`)
    .set('Authorization', `Bearer ${author.token}`).send({ text: 'Clear the path' });
  expect(note.status).toBe(201);
  const [changed, edited, deleted] = await Promise.all([
    request(app).patch(`/v1/observations/${observationId}`).set('Authorization', `Bearer ${owner.token}`)
      .send({ status: 'closed' }),
    request(app).patch(`/v1/observations/${observationId}/notes/${note.body.id as string}`)
      .set('Authorization', `Bearer ${author.token}`).send({ text: 'Needs equipment' }),
    request(app).delete(`/v1/observations/${observationId}`).set('Authorization', `Bearer ${owner.token}`),
  ]);
  expect([200, 404]).toContain(changed.status);
  expect([200, 404]).toContain(edited.status);
  expect(deleted.status).toBe(204);
  expect((await pool.query('SELECT count(*)::integer AS count FROM observations WHERE id = $1', [observationId])).rows[0].count).toBe(0);
  expect((await pool.query('SELECT count(*)::integer AS count FROM notes WHERE observation_id = $1', [observationId])).rows[0].count).toBe(0);
});

it('does not persist a note when its insert fails and accepts the next write', async () => {
  const owner = await signup(`failure-${randomUUID()}@example.test`);
  const observations = new ObservationStore(pool);
  const notes = new NoteStore(pool);
  const parent = await observations.create(owner.id, { title: 'Failed write', description: 'Rollback required', status: 'open' });
  await pool.query("ALTER TABLE notes ADD CONSTRAINT reject_test_note CHECK (text <> 'Rejected by validator')");
  try {
    await expect(notes.create(parent.id, owner.id, 'Rejected by validator')).rejects.toThrow();
    expect((await observations.find(parent.id))?.updatedAt).toBe(parent.updatedAt);
    expect(await notes.count(parent.id)).toBe(0);
  } finally {
    await pool.query('ALTER TABLE notes DROP CONSTRAINT reject_test_note');
  }
  expect((await notes.create(parent.id, owner.id, 'Accepted after rollback')).text).toBe('Accepted after rollback');
  expect(await notes.count(parent.id)).toBe(1);
});
