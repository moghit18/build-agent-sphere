import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

/**
 * Used by `npm run db:push` to create/update tables. Admin credentials are separate from the
 * runtime app user. Provide either DATABASE_ADMIN_URL (or DATABASE_URL) or the SQL_* variables.
 */
const url = process.env['DATABASE_ADMIN_URL'] || process.env['DATABASE_URL'];
const ssl = process.env['SQL_SSL'] === 'true' ? 'require' : false;

let dbCredentials:
  | { url: string; ssl?: 'require' | false }
  | { host: string; user: string; password: string; database: string; ssl: 'require' | false };

if (url) {
  dbCredentials = { url, ssl };
} else {
  const sqlHost = process.env['SQL_HOST'];
  const sqlDbName = process.env['SQL_DB_NAME'];
  const user = process.env['SQL_ADMIN_USER'];
  const password = process.env['SQL_ADMIN_PASSWORD'];

  if (!sqlHost) throw new Error('Set DATABASE_URL, or SQL_HOST in environment variables.');
  if (!sqlDbName) throw new Error('SQL_DB_NAME must be set in environment variables.');
  if (!user) throw new Error('SQL_ADMIN_USER must be set in environment variables.');
  if (!password) throw new Error('SQL_ADMIN_PASSWORD must be set in environment variables.');

  dbCredentials = { host: sqlHost, user, password, database: sqlDbName, ssl };
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
