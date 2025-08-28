import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { AuthStore } from '../src/auth/store';
import { ForbiddenNoteError, NoteStore } from '../src/notes/store';
import { ObservationNotFoundError, ObservationStore } from '../src/observations/store';

const secret = 'a-secure-test-signing-key-of-32-bytes';
const authorId = '507f1f77bcf86cd799439011';
const observationId = '507f1f77bcf86cd799439022';
const noteId = '507f1f77bcf86cd799439033';
const token = jwt.sign({ email: 'author@example.com' }, secret, { subject: authorId, expiresIn: 900 });

function testApp() {
  const note = { id: noteId, observationId, authorId, text: 'Loose railing', createdAt: new Date().toISOString() };
  const notes = {
    create: jest.fn().mockResolvedValue(note),
    list: jest.fn().mockResolvedValue({ items: [note], nextCursor: null }),
    count: jest.fn().mockResolvedValue(1),
    update: jest.fn().mockResolvedValue(note),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const observations = { find: jest.fn().mockResolvedValue({ id: observationId, ownerId: authorId }) };
  const db = { query: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }) } as unknown as Pool;
  const app = createApp({} as AuthStore, observations as unknown as ObservationStore, notes as unknown as NoteStore, secret, db);
  return { app, notes };
}

it('creates a note with the authenticated author and computes its count on observation read', async () => {
  const { app, notes } = testApp();
  const url = `/v1/observations/${observationId}/notes`;
  expect((await request(app).post(url).send({ text: 'Loose railing' })).status).toBe(401);
  const created = await request(app).post(url).set('Authorization', `Bearer ${token}`).send({ text: ' Loose railing ' });
  expect(created.status).toBe(201);
  expect(notes.create).toHaveBeenCalledWith(observationId, authorId, 'Loose railing');
  const read = await request(app).get(`/v1/observations/${observationId}`).set('Authorization', `Bearer ${token}`);
  expect(read.body.noteCount).toBe(1);
});

it('does not delete another author’s note and rejects missing parents', async () => {
  const { app, notes } = testApp();
  const url = `/v1/observations/${observationId}/notes/${noteId}`;
  notes.remove.mockRejectedValueOnce(new ForbiddenNoteError());
  expect((await request(app).delete(url).set('Authorization', `Bearer ${token}`)).status).toBe(403);
  notes.create.mockRejectedValueOnce(new ObservationNotFoundError());
  expect((await request(app).post(`/v1/observations/${observationId}/notes`).set('Authorization', `Bearer ${token}`).send({ text: 'Note' })).status).toBe(404);
});

it('updates only the author’s note and rejects malformed or unauthorized writes', async () => {
  const { app, notes } = testApp();
  const url = `/v1/observations/${observationId}/notes/${noteId}`;
  expect((await request(app).patch(url).send({ text: 'Fixed' })).status).toBe(401);
  expect((await request(app).patch(url).set('Authorization', `Bearer ${token}`).send({ text: '  Fixed  ' })).status).toBe(200);
  expect(notes.update).toHaveBeenCalledWith(observationId, noteId, authorId, 'Fixed');
  notes.update.mockRejectedValueOnce(new ForbiddenNoteError());
  expect((await request(app).patch(url).set('Authorization', `Bearer ${token}`).send({ text: 'Fixed' })).status).toBe(403);
  expect((await request(app).patch(url).set('Authorization', `Bearer ${token}`).send({ text: ' ', authorId })).status).toBe(400);
  expect((await request(app).patch(url.replace(noteId, 'bad-id')).set('Authorization', `Bearer ${token}`).send({ text: 'Fixed' })).status).toBe(400);
});

it('rejects invalid note fields and query cursors', async () => {
  const { app } = testApp();
  const url = `/v1/observations/${observationId}/notes`;
  const auth = (path: string) => request(app).get(path).set('Authorization', `Bearer ${token}`);
  expect((await request(app).post(url).set('Authorization', `Bearer ${token}`).send({ text: '   ' })).status).toBe(400);
  expect((await request(app).post(url).set('Authorization', `Bearer ${token}`).send({ text: 'Note', authorId })).status).toBe(400);
  expect((await request(app).post(url).set('Authorization', `Bearer ${token}`).send({ text: 'A\u0000B' })).status).toBe(400);
  expect((await auth(`${url}?limit=101`)).status).toBe(400);
  expect((await auth(`${url}?cursor=not-base64`)).status).toBe(400);
  expect((await auth('/v1/observations/bad-id/notes')).status).toBe(400);
});
