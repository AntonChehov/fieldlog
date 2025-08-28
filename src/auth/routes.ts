import { Router, RequestHandler } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { loginSchema, signupSchema } from '../schemas';
import { AuthStore } from './store';
import { hashPassword, verifyPassword } from './password';

const tokenLifetimeSeconds = 15 * 60;
const dummyHash = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

type AsyncHandler = (request: Parameters<RequestHandler>[0], response: Parameters<RequestHandler>[1]) => Promise<void>;

function asyncRoute(handler: AsyncHandler): RequestHandler {
  return (request, response, next) => { void handler(request, response).catch(next); };
}



function tokenFor(account: { id: string; email: string }, secret: string): string {
  return jwt.sign({ email: account.email }, secret, {
    algorithm: 'HS256', subject: account.id, expiresIn: tokenLifetimeSeconds,
  });
}

export function requireAuth(secret: string): RequestHandler {
  return (request, response, next) => {
    const authorization = request.header('authorization');
    if (!authorization?.startsWith('Bearer ')) {
      response.status(401).json({ error: 'Unauthorized' }); return;
    }
    try {
      const payload: string | JwtPayload = jwt.verify(authorization.slice(7), secret, { algorithms: ['HS256'] });
      if (typeof payload !== 'string' && typeof payload.sub === 'string'
        && /^[0-9a-f]{24}$/.test(payload.sub) && typeof payload.email === 'string') {
        response.locals.account = { id: payload.sub, email: payload.email };
        next(); return;
      }
    } catch { /* Invalid or expired tokens are unauthorized. */ }
    response.status(401).json({ error: 'Unauthorized' });
  };
}

export function createAuthRouter(store: AuthStore, secret: string): Router {
  const router = Router();
  router.post('/auth/signup', asyncRoute(async (request, response) => {
    const parsed = signupSchema.safeParse(request.body);
    const input = parsed.success ? parsed.data : null;
    if (!input) { response.status(400).json({ error: 'Invalid credentials' }); return; }
    const passwordHash = await hashPassword(input.password);
    try {
      const account = await store.createAccount(input.email, passwordHash);
      response.status(201).json({ account, token: tokenFor(account, secret), expiresIn: tokenLifetimeSeconds });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '23505') {
        response.status(409).json({ error: 'Email already registered' }); return;
      }
      throw error;
    }
  }));
  router.post('/auth/login', asyncRoute(async (request, response) => {
    const parsed = loginSchema.safeParse(request.body);
    const input = parsed.success ? parsed.data : null;
    if (!input) { response.status(400).json({ error: 'Invalid credentials' }); return; }
    const ip = request.ip ?? request.socket.remoteAddress ?? 'unknown';
    if (await store.recordFailedLogin(ip, input.email) > 5) {
      response.status(429).json({ error: 'Too many login attempts' }); return;
    }
    const account = await store.findAccount(input.email);
    const valid = await verifyPassword(input.password, account?.passwordHash ?? dummyHash);
    if (!account || !valid) {
      response.status(401).json({ error: 'Invalid credentials' }); return;
    }
    await store.clearFailedLogins(ip, input.email);
    const publicAccount = { id: account.id, email: account.email };
    response.status(200).json({ account: publicAccount, token: tokenFor(publicAccount, secret), expiresIn: tokenLifetimeSeconds });
  }));
  router.get('/me', requireAuth(secret), (_request, response) => {
    response.status(200).json({ account: response.locals.account });
  });
  return router;
}
