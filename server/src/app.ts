import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { authRouter } from './routes/auth';
import { campaignsRouter } from './routes/campaigns';
import { sheetsRouter } from './routes/sheets';
import { env } from './env';
import { errorHandler } from './lib/error-handler';
import type { RealtimeNotifier } from './realtime/notifier';

export interface AppDeps {
  realtime: RealtimeNotifier;
}

export interface AppOptions {
  /** Proxy hops to trust for the client IP. Defaults to TRUST_PROXY. */
  trustProxy?: number;
  /** Rate limits are off in tests (they sign up many accounts quickly) unless asked for. */
  rateLimits?: boolean;
}

export const createApp = (
  { realtime }: AppDeps,
  { trustProxy = env.TRUST_PROXY, rateLimits = env.NODE_ENV !== 'test' }: AppOptions = {},
) => {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', authRouter(realtime, { rateLimits }));
  app.use('/api/campaigns', campaignsRouter(realtime));
  app.use('/api/sheets', sheetsRouter(realtime));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);
  return app;
};
