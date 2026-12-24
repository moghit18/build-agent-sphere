import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

/**
 * Connection settings, in priority order:
 *   1. DATABASE_URL (recommended on Vercel / hosted Postgres such as Neon, Supabase, Cloud SQL)
 *   2. SQL_HOST / SQL_USER / SQL_PASSWORD / SQL_DB_NAME (original AI Studio / Cloud SQL variables)
 * SQL_SSL=true enables TLS (required by most hosted providers); SQL_SSL_REJECT_UNAUTHORIZED=false
 * accepts self-signed certificates and should only be used knowingly.
 */
export function buildPoolConfig(env: NodeJS.ProcessEnv = process.env): PoolConfig {
  const sslEnabled = env['SQL_SSL'] === 'true';
  const ssl = sslEnabled
    ? { rejectUnauthorized: env['SQL_SSL_REJECT_UNAUTHORIZED'] !== 'false' }
    : undefined;

  // Serverless instances multiply pools, so keep each one small there.
  const max = Number(env['SQL_POOL_MAX'] || (env['VERCEL'] ? 3 : 10));

  const common: PoolConfig = {
    max,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
    ssl,
  };

  if (env['DATABASE_URL']) {
    return { ...common, connectionString: env['DATABASE_URL'] };
  }
  return {
    ...common,
    host: env['SQL_HOST'],
    user: env['SQL_USER'],
    password: env['SQL_PASSWORD'],
    database: env['SQL_DB_NAME'],
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig());

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
