import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { authenticate, playGate } from './middleware/auth.js';
import { accountPageRouter } from './routes/accountPage.js';
import { adminRouter } from './routes/admin.js';
import { betsRouter } from './routes/bets.js';
import { convertRouter } from './routes/convert.js';
import { matchesRouter } from './routes/matches.js';
import { meRouter } from './routes/me.js';
import { notificationsRouter } from './routes/notifications.js';
import { playRouter } from './routes/play.js';
import { picksRouter } from './routes/picks.js';
import { roomsRouter } from './routes/rooms.js';
import { socialRouter } from './routes/social.js';
import { walletRouter } from './routes/wallet.js';
import type { ResolverRegistry } from './core/bookies/registry.js';
import { ResolverUnavailableError } from './core/bookies/types.js';
import { checkDbHealth, getSupabase, hasSupabaseConfig } from './supabase.js';

declare module 'express-serve-static-core' {
  interface Request {
    rawBody?: Buffer;
  }
}

export function createApp(deps: { registry: ResolverRegistry }) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      // The mobile app and our own pages don't need CORS, so in production no list means no other sites.
      origin: config.CORS_ORIGINS.length ? config.CORS_ORIGINS : config.NODE_ENV !== 'production',
      credentials: true,
    }),
  );
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as Request).rawBody = buf;
      },
    }),
  );
  app.use((req, res, next) => {
    const id = (req.headers['x-request-id'] as string) || randomUUID();
    req.headers['x-request-id'] = id;
    res.setHeader('x-request-id', id);
    next();
  });
  app.use(authenticate);

  const strict = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false });
  const authLimit = rateLimit({ windowMs: 60_000, max: 15, standardHeaders: true, legacyHeaders: false });
  app.use('/convert', strict);
  app.use('/picks/preview', strict);
  app.use('/picks', strict);
  app.use('/me/onboarding', strict);
  app.use('/me/wallet', strict);
  app.use('/dev/login', authLimit);
  app.use('/rooms', strict);

  app.use(['/feed', '/picks', '/spotted', '/convert', '/rooms', '/matches', '/challenges'], playGate);
  app.post(['/me/bets', '/me/subscriptions', '/me/points/daily', '/me/wagers', '/me/wallet/deposit'], playGate);

  app.get('/health', async (_req, res) => {
    const dbOk = await checkDbHealth();
    let lastSettlement: string | null = null;
    let telegramHeartbeat: string | null = null;
    if (dbOk && hasSupabaseConfig()) {
      try {
        const sb = getSupabase();
        const [lastSettle, heartbeat] = await Promise.all([
          sb.from('job_runs').select('finished_at').eq('job', 'settle').eq('ok', true).order('finished_at', { ascending: false }).limit(1).maybeSingle(),
          sb.from('job_runs').select('finished_at').eq('job', 'telegram_heartbeat').order('finished_at', { ascending: false }).limit(1).maybeSingle(),
        ]);
        lastSettlement = (lastSettle.data?.finished_at as string | undefined) ?? null;
        telegramHeartbeat = (heartbeat.data?.finished_at as string | undefined) ?? null;
      } catch {
        /* health still answers */
      }
    }
    res.json({
      ok: true,
      bookies: deps.registry.supported(),
      db: dbOk ? 'up' : 'down',
      backend: 'supabase',
      lastSettlement,
      telegramHeartbeat,
    });
  });

  app.use(accountPageRouter());
  app.use(meRouter());
  app.use(notificationsRouter());
  app.use(playRouter());
  app.use(betsRouter(deps.registry));
  app.use(convertRouter(deps.registry));
  app.use(roomsRouter());
  app.use(matchesRouter());
  app.use(walletRouter());
  app.use(adminRouter());
  app.use('/picks', picksRouter(deps.registry));
  app.use('/', socialRouter());

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid request', issues: err.issues });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    if (err instanceof ResolverUnavailableError) {
      return res.status(503).json({ error: "We couldn't reach the bookie just now. Try again shortly." });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });
  return app;
}
