import { Router, RequestHandler } from 'express';
import { requireAuth } from '../auth/routes';
import { parseCursor } from '../pagination';
import { idSchema, noteQuerySchema, noteSchema } from '../schemas';
import { NoteStore } from './store';

type AsyncHandler = (request: Parameters<RequestHandler>[0], response: Parameters<RequestHandler>[1]) => Promise<void>;
const asyncRoute = (handler: AsyncHandler): RequestHandler => (request, response, next) => {
  void handler(request, response).catch(next);
};


export function createNoteRouter(store: NoteStore, secret: string): Router {
  const router = Router();
  router.use(requireAuth(secret));
  router.param('observationId', (request, _response, next, value: string) => {
    request.params.observationId = value.toLowerCase();
    next();
  });
  router.param('noteId', (request, _response, next, value: string) => {
    request.params.noteId = value.toLowerCase();
    next();
  });
  router.post('/:observationId/notes', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.observationId).success) { response.status(400).json({ error: 'Invalid id' }); return; }
    const parsed = noteSchema.safeParse(request.body);
    if (!parsed.success) { response.status(400).json({ error: 'Invalid note' }); return; }
    const account = response.locals.account as { id: string };
    const note = await store.create(request.params.observationId, account.id, parsed.data.text);
    response.status(201).json(note);
  }));
  router.get('/:observationId/notes', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.observationId).success) { response.status(400).json({ error: 'Invalid id' }); return; }
    const parsed = noteQuerySchema.safeParse(request.query);
    if (!parsed.success) { response.status(400).json({ error: 'Invalid query' }); return; }
    const { limit, cursor } = parsed.data;
    const after = cursor === undefined ? undefined : parseCursor(cursor);
    if (cursor !== undefined && !after) { response.status(400).json({ error: 'Invalid query' }); return; }
    const result = await store.list(request.params.observationId, limit, after ?? undefined);
    response.status(200).json(result);
  }));
  router.patch('/:observationId/notes/:noteId', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.observationId).success || !idSchema.safeParse(request.params.noteId).success) {
      response.status(400).json({ error: 'Invalid id' }); return;
    }
    const parsed = noteSchema.safeParse(request.body);
    if (!parsed.success) { response.status(400).json({ error: 'Invalid note' }); return; }
    const account = response.locals.account as { id: string };
    const note = await store.update(request.params.observationId, request.params.noteId, account.id, parsed.data.text);
    response.status(200).json(note);
  }));
  router.delete('/:observationId/notes/:noteId', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.observationId).success || !idSchema.safeParse(request.params.noteId).success) {
      response.status(400).json({ error: 'Invalid id' }); return;
    }
    const account = response.locals.account as { id: string };
    await store.remove(request.params.observationId, request.params.noteId, account.id);
    response.status(204).end();
  }));
  return router;
}
