import request from 'supertest';
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { AuthStore } from '../src/auth/store';
import { NoteStore } from '../src/notes/store';
import { loadConfig } from '../src/config';
import { ObservationStore } from '../src/observations/store';

it('reports readiness through HTTP only while the database responds', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] });
  const db = { query } as unknown as Pool;
  const app = createApp({} as AuthStore, {} as ObservationStore, {} as NoteStore, 'x'.repeat(32), db);
  const ready = await request(app).get('/health');
  expect(ready.status).toBe(200);
  expect(ready.body).toEqual({ status: 'ok' });
  expect(db.query).toHaveBeenCalledWith('SELECT 1');
  query.mockRejectedValueOnce(new Error('database unavailable'));
  const unavailable = await request(app).get('/health');
  expect(unavailable.status).toBe(503);
  expect(unavailable.body).toEqual({ status: 'unavailable' });
});

it('publishes the HTTP contract and bearer authentication in OpenAPI', async () => {
  const db = { query: jest.fn() } as unknown as Pool;
  const app = createApp({} as AuthStore, {} as ObservationStore, {} as NoteStore, 'x'.repeat(32), db);
  const response = await request(app).get('/openapi.json');
  expect(response.status).toBe(200);
  expect(response.body.openapi).toMatch(/^3\./);
  expect(response.body.paths['/v1/auth/signup'].post.requestBody.content['application/json'].schema)
    .toEqual(expect.objectContaining({ type: 'object', required: expect.arrayContaining(['email', 'password']) }));
  expect(response.body.paths['/v1/observations'].get.security).toEqual([{ bearerAuth: [] }]);
  expect(response.body.paths['/v1/observations/{observationId}/notes'].get.security)
    .toEqual([{ bearerAuth: [] }]);
  expect(response.body.components.securitySchemes.bearerAuth)
    .toEqual(expect.objectContaining({ type: 'http', scheme: 'bearer' }));
});

it('documents accepted IDs, bounds and nonempty updates', async () => {
  const db = { query: jest.fn() } as unknown as Pool;
  const { body } = await request(createApp({} as AuthStore, {} as ObservationStore, {} as NoteStore, 'x'.repeat(32), db))
    .get('/openapi.json');
  const id = body.paths['/v1/observations/{id}'].get.parameters[0].schema;
  expect(new RegExp(id.pattern as string).test('507f1f77bcf86cd799439011')).toBe(true);
  expect(new RegExp(id.pattern as string).test('507F1F77BCF86CD799439011')).toBe(true);
  const list = body.paths['/v1/observations'].get.parameters as Array<{ name: string; schema: { pattern: string } }>;
  const limit = list.find((parameter) => parameter.name === 'limit')!;
  expect(new RegExp(limit.schema.pattern).test('100')).toBe(true);
  expect(new RegExp(limit.schema.pattern).test('101')).toBe(false);
  expect(body.paths['/v1/observations/{id}'].patch.requestBody.content['application/json'].schema.minProperties).toBe(1);
  const signup = body.paths['/v1/auth/signup'].post.requestBody.content['application/json'].schema;
  const observation = body.paths['/v1/observations'].post.requestBody.content['application/json'].schema;
  const note = body.paths['/v1/observations/{observationId}/notes'].post.requestBody.content['application/json'].schema;
  expect(new RegExp(signup.properties.email.pattern as string).test('a\u0000b@example.com')).toBe(false);
  expect(new RegExp(observation.properties.title.pattern as string).test('A\u0000B')).toBe(false);
  expect(new RegExp(note.properties.text.pattern as string).test('A\u0000B')).toBe(false);
});

it('does not start without a signing secret', () => {
  expect(() => loadConfig({ DATABASE_URL: 'postgres://localhost:5432/fieldlog' })).toThrow('JWT_SECRET');
});

it('rejects an unsafe signing secret', () => {
  expect(() => loadConfig({ DATABASE_URL: 'postgres://localhost:5432/fieldlog', JWT_SECRET: 'short' })).toThrow('JWT_SECRET');
});

it('requires a PostgreSQL connection URL', () => {
  expect(() => loadConfig({ JWT_SECRET: 'x'.repeat(32) })).toThrow('DATABASE_URL');
});
