import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

export const idSchema = z.string().regex(/^[0-9a-fA-F]{24}$/);
export const emailSchema = z.string().trim().toLowerCase().max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)
  .refine((value) => !value.includes('\0'))
  .meta({ pattern: String.raw`^[^\s@\u0000]+@[^\s@\u0000]+\.[^\s@\u0000]+$` });
export const signupSchema = z.strictObject({ email: emailSchema, password: z.string().min(12).max(128) });
export const loginSchema = z.strictObject({ email: emailSchema, password: z.string().min(1) });
const text = (max: number) => z.string().trim().min(1).max(max)
  .refine((value) => !value.includes('\0')).meta({ pattern: String.raw`^[^\u0000]*$` });
export const observationCreateSchema = z.strictObject({
  title: text(120), description: text(4000),
});
export const observationUpdateSchema = z.strictObject({
  title: text(120).optional(),
  description: text(4000).optional(),
  status: z.enum(['open', 'closed']).optional(),
}).refine((value) => Object.keys(value).length > 0).meta({ minProperties: 1 });
export const noteSchema = z.strictObject({ text: text(2000) });
export const limitPattern = /^(?:[1-9]|[1-9][0-9]|100)$/;
export const limitSchema = z.string().regex(limitPattern).transform(Number).default(20);
export const observationQuerySchema = z.strictObject({
  limit: limitSchema, cursor: z.string().optional(), status: z.enum(['open', 'closed']).optional(),
});
export const noteQuerySchema = z.strictObject({ limit: limitSchema, cursor: z.string().optional() });
