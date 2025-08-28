import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { AuthStore } from '../src/auth/store';
import { hashPassword } from '../src/auth/password';
import { NoteStore } from '../src/notes/store';
import { ObservationStore } from '../src/observations/store';

const secret = 'a-secure-test-signing-key-of-32-bytes';
const password = 'correct horse battery staple';

function testApp(passwordHash: string) {
  const account = { id: '507f1f77bcf86cd799439011', email: 'owner@example.com', passwordHash };
  let failures = 0;
  const store = {
    createAccount: jest.fn().mockResolvedValue({ id: account.id, email: account.email }),
    findAccount: jest.fn().mockResolvedValue(account),
    recordFailedLogin: jest.fn().mockImplementation(async () => { failures += 1; return failures; }),
    clearFailedLogins: jest.fn().mockImplementation(async () => { failures = 0; }),
  };
  const db = { query: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }) } as unknown as Pool;
  return { app: createApp(store as unknown as AuthStore, {} as ObservationStore, {} as NoteStore, secret, db), store };
}

let passwordHash: string;
beforeAll(async () => { passwordHash = await hashPassword(password); });

it('normalizes a registration email, never returns the hash, and rejects a duplicate', async () => {
  const { app, store } = testApp(passwordHash);
  const created = await request(app).post('/v1/auth/signup').send({ email: ' Owner@Example.COM ', password });
  expect(created.status).toBe(201);
  expect(store.createAccount).toHaveBeenCalledWith('owner@example.com', expect.stringMatching(/^[0-9a-f]+:[0-9a-f]+$/));
  expect(created.body.account).toEqual({ id: '507f1f77bcf86cd799439011', email: 'owner@example.com' });
  expect(created.body).not.toHaveProperty('passwordHash');
  expect(created.body.expiresIn).toBe(900);
  store.createAccount.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));
  const duplicate = await request(app).post('/v1/auth/signup').send({ email: 'owner@example.com', password });
  expect(duplicate.status).toBe(409);
});

it('accepts correct login, rejects a bad password and limits repeated failures', async () => {
  const { app } = testApp(passwordHash);
  const valid = await request(app).post('/v1/auth/login').send({ email: 'OWNER@example.com', password });
  expect(valid.status).toBe(200);
  expect(valid.body.account.email).toBe('owner@example.com');
  const me = await request(app).get('/v1/me').set('Authorization', `Bearer ${valid.body.token}`);
  expect(me.status).toBe(200);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await request(app).post('/v1/auth/login').send({ email: 'owner@example.com', password: 'wrong' });
    expect(failed.status).toBe(401);
  }
  const limited = await request(app).post('/v1/auth/login').send({ email: 'owner@example.com', password });
  expect(limited.status).toBe(429);
});

it('reserves no more than five concurrent password checks', async () => {
  const { app, store } = testApp(passwordHash);
  const attempts = await Promise.all(Array.from({ length: 8 }, () => request(app)
    .post('/v1/auth/login').send({ email: 'owner@example.com', password: 'wrong' })));
  expect(attempts.map(({ status }) => status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
  expect(store.findAccount).toHaveBeenCalledTimes(5);
});

it('rejects missing, invalid and expired bearer tokens', async () => {
  const { app } = testApp(passwordHash);
  expect((await request(app).get('/v1/me')).status).toBe(401);
  expect((await request(app).get('/v1/me').set('Authorization', 'Bearer garbage')).status).toBe(401);
  const expired = jwt.sign({ email: 'owner@example.com' }, secret, { subject: 'abc', expiresIn: -1 });
  expect((await request(app).get('/v1/me').set('Authorization', `Bearer ${expired}`)).status).toBe(401);
});

it('rejects unexpected and malformed credentials', async () => {
  const { app } = testApp(passwordHash);
  expect((await request(app).post('/v1/auth/signup').send({ email: 'x@example.com', password: 'short' })).status).toBe(400);
  expect((await request(app).post('/v1/auth/signup').send({ email: 'x@example.com', password, admin: true })).status).toBe(400);
  expect((await request(app).post('/v1/auth/signup').send({ email: 'a\u0000b@example.com', password })).status).toBe(400);
  expect((await request(app).post('/v1/auth/login').set('Content-Type', 'application/json').send('{')).status).toBe(400);
  const oversized = await request(app).post('/v1/auth/signup').send({ email: 'x@example.com', password: 'x'.repeat(17000) });
  expect(oversized.status).toBe(413);
});
