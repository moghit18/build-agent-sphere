import { sql } from 'drizzle-orm';

export const hasTestDb = Boolean(process.env['TEST_DATABASE_URL']);

/** Empties every table. Safe: setup.ts guarantees we are connected to a "*test*" database. */
export async function resetDatabase() {
  const { db } = await import('../../src/db/index.ts');
  await db.execute(
    sql`TRUNCATE users, workspaces, agents, tasks, task_plans, agent_runs, artifacts, documents, document_chunks, datasets, conversations, messages, approvals, memory_items, tool_executions, task_events RESTART IDENTITY CASCADE`,
  );
}

export async function closeDatabase() {
  const { createPool } = await import('../../src/db/index.ts');
  await createPool().end();
  globalThis._postgresPool = undefined;
}
