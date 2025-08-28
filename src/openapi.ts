import { OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  emailSchema, idSchema, limitPattern, loginSchema, noteSchema, observationCreateSchema,
  observationUpdateSchema, signupSchema,
} from './schemas';

const registry = new OpenAPIRegistry();
registry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' });
const account = z.object({ id: idSchema, email: emailSchema });
const observation = z.object({
  id: idSchema, ownerId: idSchema, title: z.string(), description: z.string(),
  status: z.enum(['open', 'closed']), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
});
const note = z.object({
  id: idSchema, observationId: idSchema, authorId: idSchema, text: z.string(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime().optional(),
});
const error = z.object({ error: z.string() });
const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const errors = (codes: number[]) => Object.fromEntries(codes.map((code) => [code, { description: 'Error', ...json(error) }]));
const auth = [{ bearerAuth: [] }];
const id = { name: 'id', in: 'path' as const, required: true, schema: idSchema };
const observationId = { name: 'observationId', in: 'path' as const, required: true, schema: idSchema };
const noteId = { name: 'noteId', in: 'path' as const, required: true, schema: idSchema };
const query = [
  { name: 'limit', in: 'query' as const, schema: z.string().regex(limitPattern).default('20') },
  { name: 'cursor', in: 'query' as const, schema: z.string().optional() },
];
const path = (method: 'get' | 'post' | 'patch' | 'delete', url: string, responses: Parameters<OpenAPIRegistry['registerPath']>[0]['responses'], options: {
  body?: z.ZodType; params?: typeof id[]; query?: Array<{ name: string; in: 'query'; schema: z.ZodType }>; public?: boolean;
} = {}) => registry.registerPath({
  method, path: url, security: options.public ? [] : auth,
  request: {
    ...(options.params ? { params: z.object(Object.fromEntries(options.params.map((param) => [param.name, param.schema]))) } : {}),
    ...(options.query ? { query: z.object(Object.fromEntries(options.query.map((param) => [param.name, param.schema]))) } : {}),
    ...(options.body ? { body: json(options.body) } : {}),
  },
  responses,
});
const tokenResponse = z.object({ account, token: z.string(), expiresIn: z.number() });
path('get', '/health', { 200: { description: 'Ready', ...json(z.object({ status: z.literal('ok') })) }, 503: { description: 'Unavailable', ...json(z.object({ status: z.literal('unavailable') })) } }, { public: true });
path('get', '/openapi.json', { 200: { description: 'OpenAPI 3 specification' } }, { public: true });
path('post', '/v1/auth/signup', { 201: { description: 'Registered', ...json(tokenResponse) }, ...errors([400, 409, 413]) }, { body: signupSchema, public: true });
path('post', '/v1/auth/login', { 200: { description: 'Authenticated', ...json(tokenResponse) }, ...errors([400, 401, 429]) }, { body: loginSchema, public: true });
path('get', '/v1/me', { 200: { description: 'Current account', ...json(z.object({ account })) }, ...errors([401]) });
const observationList = z.object({ items: z.array(observation), nextCursor: z.string().nullable() });
const noteList = z.object({ items: z.array(note), nextCursor: z.string().nullable() });
path('post', '/v1/observations', { 201: { description: 'Created', ...json(observation) }, ...errors([400, 401]) }, { body: observationCreateSchema });
path('get', '/v1/observations', { 200: { description: 'Page', ...json(observationList) }, ...errors([400, 401]) }, { query: [...query, { name: 'status', in: 'query', schema: z.enum(['open', 'closed']).optional() }] });
path('get', '/v1/observations/{id}', { 200: { description: 'Observation', ...json(observation.extend({ noteCount: z.number() })) }, ...errors([400, 401, 404]) }, { params: [id] });
path('patch', '/v1/observations/{id}', { 200: { description: 'Updated', ...json(observation) }, ...errors([400, 401, 403, 404]) }, { params: [id], body: observationUpdateSchema });
path('delete', '/v1/observations/{id}', { 204: { description: 'Deleted' }, ...errors([400, 401, 403, 404]) }, { params: [id] });
const notePath = '/v1/observations/{observationId}/notes';
path('post', notePath, { 201: { description: 'Created', ...json(note) }, ...errors([400, 401, 404]) }, { params: [observationId], body: noteSchema });
path('get', notePath, { 200: { description: 'Page', ...json(noteList) }, ...errors([400, 401, 404]) }, { params: [observationId], query });
path('patch', `${notePath}/{noteId}`, { 200: { description: 'Updated', ...json(note) }, ...errors([400, 401, 403, 404]) }, { params: [observationId, noteId], body: noteSchema });
path('delete', `${notePath}/{noteId}`, { 204: { description: 'Deleted' }, ...errors([400, 401, 403, 404]) }, { params: [observationId, noteId] });

export const openApiDocument = new OpenApiGeneratorV3(registry.definitions).generateDocument({
  openapi: '3.0.3', info: { title: 'Fieldlog API', version: '1.0.0' },
});
