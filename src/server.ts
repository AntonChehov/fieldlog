import { Pool } from 'pg';
import { createApp } from './app';
import { AuthStore } from './auth/store';
import { loadConfig } from './config';
import { initializeDatabase, pruneExpiredLogins } from './db';
import { NoteStore } from './notes/store';
import { ObservationStore } from './observations/store';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = new Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 });
  pool.on('error', (error: Error) => {
    console.error('PostgreSQL idle connection error', error);
  });
  const store = new AuthStore(pool);
  const observations = new ObservationStore(pool);
  const notes = new NoteStore(pool);
  try {
    await pool.query('SELECT 1');
    await initializeDatabase(pool);
    await pruneExpiredLogins(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const cleanup = setInterval(() => {
    void pruneExpiredLogins(pool).catch(console.error);
  }, 60_000);
  cleanup.unref();
  const server = createApp(store, observations, notes, config.jwtSecret, pool).listen(config.port, config.host, () => {
    console.log(`Fieldlog listening on ${config.host}:${config.port}`);
  });
  const shutdown = (): void => {
    clearInterval(cleanup);
    server.close(() => {
      void pool.end().then(() => { process.exitCode = 0; });
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
