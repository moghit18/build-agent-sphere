import { createApp } from '../src/server/app.ts';

/**
 * Vercel serverless entry. vercel.json rewrites /api/* to this function, and Express
 * routes by the original request path. The static frontend is served from dist/.
 */
export default createApp();
