import express, { type ErrorRequestHandler, type Express } from 'express';
import { apiRouter } from './routes.ts';

/**
 * Builds the Express application (API only). Shared by the long-running server
 * (server.ts: local dev, Cloud Run / AI Studio) and the Vercel serverless entry (api/index.ts).
 */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.get('/api/health', (_req, res) => {
    // Liveness only: deliberately exposes no configuration or secrets.
    res.json({ ok: true });
  });

  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);

  // Unknown API routes return JSON (never the SPA HTML), so clients can parse the error.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status === 413) {
      res.status(413).json({ error: 'Request body is too large.' });
    } else if (status >= 400 && status < 500) {
      res.status(status).json({ error: 'Invalid request.' });
    } else {
      console.error('Unhandled server error:', err);
      res.status(500).json({ error: 'Internal server error.' });
    }
  };
  app.use(errorHandler);

  return app;
}
