import { relations } from 'drizzle-orm';
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export interface PlanStep {
  stepNumber: number;
  title: string;
  agentSlug: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  dependsOn: number[];
  rationale: string;
}

export interface DatasetColumnProfile {
  name: string;
  type: 'numeric' | 'categorical' | 'date';
  missingCount: number;
  uniqueCount: number;
  min?: number;
  max?: number;
  mean?: number;
  stdDev?: number;
  topValues?: { value: string; count: number }[];
}

export interface DatasetProfile {
  rowCount: number;
  colCount: number;
  missingCells: number;
  completenessPct: number;
  columns: DatasetColumnProfile[];
  correlations: { colA: string; colB: string; r: number }[];
  anomalies: { rowIndex: number; column: string; value: number; zScore: number }[];
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Enterprise Operator'),
  role: text('role').notNull().default('admin'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const workspaces = pgTable('workspaces', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const agents = pgTable('agents', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  description: text('description').notNull(),
  capabilities: jsonb('capabilities').$type<string[]>().notNull(),
  requiresApproval: boolean('requires_approval').notNull().default(false),
});

export const tasks = pgTable('tasks', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  prompt: text('prompt').notNull(),
  priority: text('priority').notNull().default('medium'),
  status: text('status').notNull().default('queued'),
  finalReport: text('final_report').notNull().default(''),
  qaVerdict: text('qa_verdict').notNull().default('pending'),
  qaNotes: text('qa_notes').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

export const taskPlans = pgTable('task_plans', {
  id: serial('id').primaryKey(),
  taskId: integer('task_id')
    .references(() => tasks.id, { onDelete: 'cascade' })
    .notNull(),
  strategy: text('strategy').notNull(),
  steps: jsonb('steps').$type<PlanStep[]>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const agentRuns = pgTable('agent_runs', {
  id: serial('id').primaryKey(),
  taskId: integer('task_id')
    .references(() => tasks.id, { onDelete: 'cascade' })
    .notNull(),
  agentSlug: text('agent_slug').notNull(),
  agentName: text('agent_name').notNull(),
  stepOrder: integer('step_order').notNull().default(1),
  status: text('status').notNull().default('pending'),
  inputSummary: text('input_summary').notNull().default(''),
  outputContent: text('output_content').notNull().default(''),
  structuredData: jsonb('structured_data').$type<Record<string, unknown>>(),
  durationMs: integer('duration_ms').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const artifacts = pgTable('artifacts', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  taskId: integer('task_id').references(() => tasks.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  type: text('type').notNull(),
  mimeType: text('mime_type').notNull().default('text/markdown'),
  content: text('content').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const documents = pgTable('documents', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull().default('text/plain'),
  rawText: text('raw_text').notNull(),
  chunkCount: integer('chunk_count').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const documentChunks = pgTable('document_chunks', {
  id: serial('id').primaryKey(),
  documentId: integer('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  content: text('content').notNull(),
  embedding: jsonb('embedding').$type<number[]>().notNull(),
  tokenEstimate: integer('token_estimate').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const datasets = pgTable('datasets', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  rowCount: integer('row_count').notNull().default(0),
  colCount: integer('col_count').notNull().default(0),
  columns: jsonb('columns').$type<string[]>().notNull(),
  rows: jsonb('rows').$type<Record<string, string | number | null>[]>().notNull(),
  profile: jsonb('profile').$type<DatasetProfile>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const conversations = pgTable('conversations', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const messages = pgTable('messages', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id')
    .references(() => conversations.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').notNull(),
  content: text('content').notNull(),
  agentSlug: text('agent_slug').notNull().default('supervisor'),
  citations: jsonb('citations').$type<{ source: string; snippet: string; score?: number }[]>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const approvals = pgTable('approvals', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  taskId: integer('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
  agentSlug: text('agent_slug').notNull(),
  actionType: text('action_type').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  status: text('status').notNull().default('pending'),
  decidedBy: text('decided_by'),
  decisionNote: text('decision_note'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  decidedAt: timestamp('decided_at'),
});

export const memoryItems = pgTable('memory_items', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  taskId: integer('task_id').references(() => tasks.id, { onDelete: 'set null' }),
  category: text('category').notNull().default('insight'),
  title: text('title').notNull(),
  content: text('content').notNull(),
  embedding: jsonb('embedding').$type<number[]>().notNull(),
  approved: boolean('approved').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const toolExecutions = pgTable('tool_executions', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  taskId: integer('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
  agentSlug: text('agent_slug').notNull(),
  toolName: text('tool_name').notNull(),
  status: text('status').notNull().default('executed'),
  inputSummary: text('input_summary').notNull().default(''),
  outputSummary: text('output_summary').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const taskEvents = pgTable('task_events', {
  id: serial('id').primaryKey(),
  taskId: integer('task_id')
    .references(() => tasks.id, { onDelete: 'cascade' })
    .notNull(),
  eventType: text('event_type').notNull(),
  agentSlug: text('agent_slug').notNull().default('supervisor'),
  message: text('message').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  workspaces: many(workspaces),
  tasks: many(tasks),
}));

export const workspacesRelations = relations(workspaces, ({ one, many }) => ({
  owner: one(users, { fields: [workspaces.userId], references: [users.id] }),
  tasks: many(tasks),
  documents: many(documents),
  datasets: many(datasets),
  approvals: many(approvals),
  memoryItems: many(memoryItems),
}));
