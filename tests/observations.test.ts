import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { AuthStore } from '../src/auth/store';
import { NoteStore } from '../src/notes/store';
import { ForbiddenObservationError, ObservationNotFoundError, ObservationStore } from '../src/observations/store';

const secret = 'a-secure-test-signing-key-of-32-bytes';
const ownerId = '507f1f77bcf86cd799439011';
const observationId = '507f1f77bcf86cd799439022';
const token = jwt.sign({ email: 'owner@example.com' }, secret, { subject: ownerId, expiresIn: 900 });

function testApp() {
  const observation = { id: observationId, ownerId, title: 'Trail hazard', description: 'Loose bridge', status: 'open' };
  const store = {
    create: jest.fn().mockResolvedValue(observation),
    find: jest.fn().mockResolvedValue(observation),
    list: jest.fn().mockResolvedValue({ items: [observation], nextCursor: null }),
    update: jest.fn().mockResolvedValue(observation),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const db = { query: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }) } as unknown as Pool;
  return { app: createApp({} as AuthStore, store as unknown as ObservationStore, { count: async () => 0 } as unknown as NoteStore, secret, db), store };
}

it('requires authorization and creates open observations owned by the token subject', async () => {
  const { app, store } = testApp();
  expect((await request(app).post('/v1/observations').send({ title: 'Trail hazard', description: 'Loose bridge' })).status).toBe(401);
  const created = await request(app).post('/v1/observations').set('Authorization', `Bearer ${token}`)
    .send({ title: ' Trail hazard ', description: ' Loose bridge ' });
  expect(created.status).toBe(201);
  expect(store.create).toHaveBeenCalledWith(ownerId, { title: 'Trail hazard', description: 'Loose bridge', status: 'open' });
});

it('changes only supplied fields and reports foreign and deleted writes', async () => {
  const { app, store } = testApp();
  const patch = () => request(app).patch(`/v1/observations/${observationId}`)
    .set('Authorization', `Bearer ${token}`).send({ status: 'closed' });
  expect((await patch()).status).toBe(200);
  expect(store.update).toHaveBeenCalledWith(observationId, ownerId, { status: 'closed' });
  store.update.mockRejectedValueOnce(new ForbiddenObservationError());
  expect((await patch()).status).toBe(403);
  store.update.mockRejectedValueOnce(new ObservationNotFoundError());
  expect((await patch()).status).toBe(404);
  store.remove.mockRejectedValueOnce(new ForbiddenObservationError());
  expect((await request(app).delete(`/v1/observations/${observationId}`).set('Authorization', `Bearer ${token}`)).status).toBe(403);
});

it('validates ids, fields, filters, limits and cursors at the HTTP boundary', async () => {
  const { app } = testApp();
  const auth = (path: string) => request(app).get(path).set('Authorization', `Bearer ${token}`);
  expect((await auth('/v1/observations/nope')).status).toBe(400);
  expect((await auth('/v1/observations?limit=0')).status).toBe(400);
  expect((await auth('/v1/observations?cursor=garbage')).status).toBe(400);
  expect((await auth('/v1/observations?status=unknown')).status).toBe(400);
  const invalid = await request(app).post('/v1/observations').set('Authorization', `Bearer ${token}`)
    .send({ title: 'Safe', description: 'Description', ownerId: 'other' });
  expect(invalid.status).toBe(400);
  expect((await request(app).post('/v1/observations').set('Authorization', `Bearer ${token}`)
    .send({ title: 'A\u0000B', description: 'ok' })).status).toBe(400);
  expect((await request(app).post('/v1/observations').set('Authorization', `Bearer ${token}`)
    .send({ title: 'Safe', description: 'A\u0000B' })).status).toBe(400);
});
