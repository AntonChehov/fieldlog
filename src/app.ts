import express from 'express';
import { Pool } from 'pg';
import { createAuthRouter } from './auth/routes';
import { AuthStore } from './auth/store';
import { createNoteRouter } from './notes/routes';
import { ForbiddenNoteError, NoteNotFoundError, NoteStore } from './notes/store';
import { createObservationRouter } from './observations/routes';
import { ForbiddenObservationError, ObservationNotFoundError, ObservationStore } from './observations/store';
import { openApiDocument } from './openapi';

export function createApp(store: AuthStore, observations: ObservationStore, notes: NoteStore, secret: string, pool: Pool): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.get('/health', async (_request, response) => {
    try {
      await pool.query('SELECT 1');
      response.status(200).json({ status: 'ok' });
    } catch {
      response.status(503).json({ status: 'unavailable' });
    }
  });
  app.get('/openapi.json', (_request, response) => { response.json(openApiDocument); });
  app.use('/v1', createAuthRouter(store, secret));
  app.use('/v1/observations', createObservationRouter(observations, notes, secret));
  app.use('/v1/observations', createNoteRouter(notes, secret));
  app.use((error: Error, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next;
    if ('status' in error && error.status === 413) {
      response.status(413).json({ error: 'Request body too large' }); return;
    }
    if (error instanceof ForbiddenObservationError) {
      response.status(403).json({ error: 'Not the observation owner' }); return;
    }
    if (error instanceof ObservationNotFoundError) {
      response.status(404).json({ error: 'Observation not found' }); return;
    }
    if (error instanceof ForbiddenNoteError) {
      response.status(403).json({ error: 'Not the note author' }); return;
    }
    if (error instanceof NoteNotFoundError) {
      response.status(404).json({ error: 'Note not found' }); return;
    }
    if ('status' in error && error.status === 400) {
      response.status(400).json({ error: 'Invalid JSON' }); return;
    }
    console.error(error);
    response.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
