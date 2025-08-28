# Fieldlog

Fieldlog is a REST API for team field observations and notes.

## Requirements

Requires Node.js 22.18.0, npm, and PostgreSQL 17.6. Docker Compose persists database data. Set a private `POSTGRES_PASSWORD` and a random `JWT_SECRET` of at least 32 characters.

```sh
npm ci
npm run build
npm run typecheck
npm run lint
npm test
```

CI runs integration tests against PostgreSQL 17.6. Locally, run `DATABASE_TEST_URL='postgres://fieldlog:your-password@127.0.0.1:5432/fieldlog' npm run test:integration`; tests create and drop isolated schemas, so the database user needs `CREATE` privilege.

To run with Docker Compose, create persistent secrets:

```sh
if [ ! -f .env ]; then
  (umask 077; node -e 'const { randomBytes } = require("node:crypto"); process.stdout.write(`JWT_SECRET=${randomBytes(32).toString("hex")}\nPOSTGRES_PASSWORD=${randomBytes(32).toString("hex")}\n`)' > .env)
fi
env -u JWT_SECRET -u POSTGRES_PASSWORD docker compose up --build
```

`.env` is ignored by Git. `env -u` prevents shell variables from overriding its secrets; changing `JWT_SECRET` invalidates tokens. Compose exposes the API only on `127.0.0.1:5050`. If you change the database password, update both PostgreSQL and `.env`.

For native startup, set `DATABASE_URL` and `JWT_SECRET`, then run `npm run dev` or `npm start` after building. The API binds to `127.0.0.1` by default; `/health` returns 200 when PostgreSQL is available and 503 otherwise.

The public `GET /openapi.json` documents endpoints and bearer authentication.

The startup bootstrap creates tables for fresh databases but cannot upgrade existing schemas. For future changes, use versioned `node-pg-migrate` migrations: verify and baseline the current schema, run migrations before API startup, and test upgrades in CI.

## Authentication

`POST /v1/auth/signup` accepts `{ "email": "name@example.com", "password": "12+ characters" }`; login takes the same fields with any nonempty password. Both return `{ account: { id, email }, token, expiresIn }` (201 and 200 respectively). Emails are normalized and unique; passwords use salted scrypt hashes. HS256 tokens expire after 15 minutes; send `Authorization: Bearer <token>` to `GET /v1/me`. The sixth login attempt in 15 minutes per IP/email pair returns 429; a successful login resets the counter. Invalid input returns 400, oversized bodies 413, bad credentials 401, duplicate email 409. JSON bodies are limited to 16 KiB.

## Observations

Authenticated accounts can create, read, list and filter observations. `POST /v1/observations` accepts `{ "title": "1-120 characters", "description": "1-4000 characters" }` and creates an open observation. `GET /v1/observations/:id` includes `noteCount`; listings return `{ items, nextCursor }`, newest first. `limit` defaults to 20 (maximum 100); `status=open|closed` filters and `cursor` resumes a page. Only the owner can `PATCH` nonempty title/description/status changes or `DELETE` an observation with its notes (204). Invalid input returns 400, foreign writes 403, missing records 404.

## Notes

`POST /v1/observations/:id/notes` accepts `{ "text": "1-2000 characters" }`. Listings use the same pagination. Only the author can `PATCH` a note's text (200) or `DELETE` it (204). Foreign writes return 403; deleted notes or observations return 404. Deleting an observation removes its notes atomically.

