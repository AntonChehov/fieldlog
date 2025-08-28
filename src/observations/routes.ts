import { Router, RequestHandler } from 'express';
import { requireAuth } from '../auth/routes';
import { NoteStore } from '../notes/store';
import { parseCursor } from '../pagination';
import { ObservationStore } from './store';
import { idSchema, observationCreateSchema, observationQuerySchema, observationUpdateSchema } from '../schemas';

type AsyncHandler = (request: Parameters<RequestHandler>[0], response: Parameters<RequestHandler>[1]) => Promise<void>;
const asyncRoute = (handler: AsyncHandler): RequestHandler => (request, response, next) => {
  void handler(request, response).catch(next);
};



export function createObservationRouter(store: ObservationStore, notes: NoteStore, secret: string): Router {
  const router = Router();
  router.use(requireAuth(secret));
  router.param('id', (request, _response, next, value: string) => {
    request.params.id = value.toLowerCase();
    next();
  });
  router.post('/', asyncRoute(async (request, response) => {
    const parsed = observationCreateSchema.safeParse(request.body);
    if (!parsed.success) { response.status(400).json({ error: 'Invalid observation' }); return; }
    const account = response.locals.account as { id: string };
    const observation = await store.create(account.id, { ...parsed.data, status: 'open' });
    response.status(201).json(observation);
  }));
  router.get('/', asyncRoute(async (request, response) => {
    const parsed = observationQuerySchema.safeParse(request.query);
    if (!parsed.success) { response.status(400).json({ error: 'Invalid query' }); return; }
    const { limit, cursor, status } = parsed.data;
    const after = cursor === undefined ? undefined : parseCursor(cursor);
    if (cursor !== undefined && !after) { response.status(400).json({ error: 'Invalid query' }); return; }
    const result = await store.list(limit, status, after ?? undefined);
    response.status(200).json(result);
  }));
  router.get('/:id', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.id).success) { response.status(400).json({ error: 'Invalid id' }); return; }
    const observation = await store.find(request.params.id);
    if (!observation) { response.status(404).json({ error: 'Observation not found' }); return; }
    response.status(200).json({ ...observation, noteCount: await notes.count(request.params.id) });
  }));
  router.patch('/:id', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.id).success) { response.status(400).json({ error: 'Invalid id' }); return; }
    const parsed = observationUpdateSchema.safeParse(request.body);
    if (!parsed.success) { response.status(400).json({ error: 'Invalid observation' }); return; }
    const account = response.locals.account as { id: string };
    const observation = await store.update(request.params.id, account.id, parsed.data);
    response.status(200).json(observation);
  }));
  router.delete('/:id', asyncRoute(async (request, response) => {
    if (!idSchema.safeParse(request.params.id).success) { response.status(400).json({ error: 'Invalid id' }); return; }
    const account = response.locals.account as { id: string };
    await store.remove(request.params.id, account.id);
    response.status(204).end();
  }));
  return router;
}
