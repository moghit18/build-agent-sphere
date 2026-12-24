import { ThinkingLevel, Type } from '@google/genai';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import { Router, type Response } from 'express';
import { db } from '../db/index.ts';
import {
  agentRuns,
  agents,
  approvals,
  artifacts,
  conversations,
  datasets,
  documentChunks,
  documents,
  memoryItems,
  messages,
  taskEvents,
  taskPlans,
  tasks,
  toolExecutions,
  users,
  workspaces,
} from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { chunkText, ensureSystemSeed } from './agents-catalog.ts';
import {
  parseCsvText,
  profileDataset,
  runTimeSeriesForecast,
  type ForecastResult,
} from './analytics.ts';
import {
  cosineSimilarity,
  describeError,
  embedTexts,
  generateStructuredJSON,
  generateText,
} from './gemini.ts';
import { ACTIVE_TASK_STATUSES, runMultiAgentTask } from './orchestrator.ts';
import { UserFacingError } from './resilience.ts';

export const apiRouter = Router();

apiRouter.use(requireAuth);

async function getAuthorizedUserAndWorkspace(
  req: AuthRequest,
  workspaceId: number,
) {
  const uid = req.user!.uid;
  const userRows = await db.select().from(users).where(eq(users.uid, uid));
  const user = userRows[0];
  if (!user) return null;

  const wsRows = await db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.userId, user.id)));

  if (!wsRows[0]) return null;
  return { user, workspace: wsRows[0] };
}

/**
 * Logs the full error server-side and returns only a safe message to the client.
 * Internal errors (DB driver, SQL, stack details) are never echoed back.
 */
function sendJsonError(res: Response, status: number, err: unknown, fallback: string) {
  const ref = randomUUID().slice(0, 8);
  console.error(`[ref ${ref}] ${fallback}:`, err);
  if (res.headersSent) return;
  res.status(status).json({ error: describeError(err, ref) });
}

/** Parses a positive integer route/body id; returns null when invalid (prevents NaN reaching SQL). */
function parseId(value: unknown): number | null {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Tasks stuck in an active state longer than this are assumed dead (e.g. server restart or platform timeout). */
const STALE_TASK_MINUTES = Number(process.env['STALE_TASK_MINUTES'] || 15);
/** Window in which an identical prompt submitted while the first is still running is treated as a duplicate. */
const DUPLICATE_TASK_WINDOW_SECONDS = 120;
const MAX_DOCUMENT_CHARS = 1_000_000;

// Bootstrap authenticated user, seed 10 agents & default workspace
apiRouter.get('/bootstrap', async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? 'operator@agentsphere.ai';
    const displayName =
      typeof req.user!.name === 'string' ? req.user!.name : undefined;

    const data = await ensureSystemSeed({ uid, email, displayName });
    res.json(data);
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to bootstrap workspace');
  }
});

// List agents
apiRouter.get('/agents', async (_req: AuthRequest, res) => {
  try {
    const all = await db.select().from(agents);
    res.json({ agents: all });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to fetch agents');
  }
});

// Create new workspace
apiRouter.post('/workspaces', async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const userRows = await db.select().from(users).where(eq(users.uid, uid));
    const user = userRows[0];
    if (!user) {
      res.status(404).json({ error: 'User profile not initialized.' });
      return;
    }

    const name = String(req.body?.name ?? '').trim();
    const description = String(req.body?.description ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Workspace name is required.' });
      return;
    }

    const created = await db
      .insert(workspaces)
      .values({ userId: user.id, name, description })
      .returning();

    res.status(201).json({ workspace: created[0] });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to create workspace');
  }
});

// Full workspace overview
apiRouter.get('/workspaces/:workspaceId/overview', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    // Recover tasks whose worker died mid-run (server restart / platform timeout) so the UI
    // never shows a perpetual "running" state.
    await db
      .update(tasks)
      .set({
        status: 'failed',
        qaNotes: 'Execution was interrupted before completion (server restart or timeout). Please run the task again.',
        completedAt: new Date(),
      })
      .where(
        and(
          eq(tasks.workspaceId, workspaceId),
          inArray(tasks.status, ACTIVE_TASK_STATUSES),
          lt(tasks.createdAt, new Date(Date.now() - STALE_TASK_MINUTES * 60_000)),
        ),
      );

    const [
      wsTasks,
      wsDocs,
      wsDatasets,
      wsApprovals,
      wsMemory,
      wsArtifacts,
      wsTools,
      wsConversations,
    ] = await Promise.all([
      db
        .select()
        .from(tasks)
        .where(eq(tasks.workspaceId, workspaceId))
        .orderBy(desc(tasks.createdAt)),
      db
        .select({
          id: documents.id,
          name: documents.name,
          mimeType: documents.mimeType,
          chunkCount: documents.chunkCount,
          createdAt: documents.createdAt,
          rawText: documents.rawText,
        })
        .from(documents)
        .where(eq(documents.workspaceId, workspaceId))
        .orderBy(desc(documents.createdAt)),
      db
        .select()
        .from(datasets)
        .where(eq(datasets.workspaceId, workspaceId))
        .orderBy(desc(datasets.createdAt)),
      db
        .select()
        .from(approvals)
        .where(eq(approvals.workspaceId, workspaceId))
        .orderBy(desc(approvals.createdAt)),
      db
        .select({
          id: memoryItems.id,
          workspaceId: memoryItems.workspaceId,
          taskId: memoryItems.taskId,
          category: memoryItems.category,
          title: memoryItems.title,
          content: memoryItems.content,
          approved: memoryItems.approved,
          createdAt: memoryItems.createdAt,
        })
        .from(memoryItems)
        .where(eq(memoryItems.workspaceId, workspaceId))
        .orderBy(desc(memoryItems.createdAt)),
      db
        .select()
        .from(artifacts)
        .where(eq(artifacts.workspaceId, workspaceId))
        .orderBy(desc(artifacts.createdAt)),
      db
        .select()
        .from(toolExecutions)
        .where(eq(toolExecutions.workspaceId, workspaceId))
        .orderBy(desc(toolExecutions.createdAt))
        .limit(40),
      db
        .select()
        .from(conversations)
        .where(eq(conversations.workspaceId, workspaceId))
        .orderBy(desc(conversations.createdAt)),
    ]);

    res.json({
      workspace: access.workspace,
      tasks: wsTasks,
      documents: wsDocs,
      datasets: wsDatasets,
      approvals: wsApprovals,
      memoryItems: wsMemory,
      artifacts: wsArtifacts,
      toolExecutions: wsTools,
      conversations: wsConversations,
    });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to fetch workspace overview');
  }
});

// Streamed multi-agent task execution (SSE over POST)
apiRouter.post('/workspaces/:workspaceId/tasks/stream', async (req: AuthRequest, res) => {
  const traceId = randomUUID();
  let workspaceId: number | null;
  let access: Awaited<ReturnType<typeof getAuthorizedUserAndWorkspace>>;
  let prompt: string;
  let priority: string;
  let datasetId: number | null;
  let enableSearch: boolean;

  // Pre-flight checks run before the SSE headers are sent so failures are plain JSON errors.
  // (Express 4 does not catch async rejections, so every await here must be inside this try.)
  try {
    workspaceId = parseId(req.params.workspaceId);
    access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    prompt = String(req.body?.prompt ?? '').trim();
    priority = String(req.body?.priority ?? 'high');
    datasetId = parseId(req.body?.datasetId);
    enableSearch = req.body?.enableSearch !== false;

    if (!prompt) {
      res.status(400).json({ error: 'Task prompt is required.' });
      return;
    }
    if (prompt.length > 20_000) {
      res.status(413).json({ error: 'Task prompt is too long (max 20,000 characters).' });
      return;
    }

    // Duplicate-execution guard: the same prompt already running in this workspace.
    const activeDuplicate = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.workspaceId, workspaceId),
          eq(tasks.prompt, prompt),
          inArray(tasks.status, ACTIVE_TASK_STATUSES),
          gt(tasks.createdAt, new Date(Date.now() - DUPLICATE_TASK_WINDOW_SECONDS * 1000)),
        ),
      )
      .limit(1);
    if (activeDuplicate[0]) {
      res.status(409).json({
        error: `An identical task (#${activeDuplicate[0].id}) is already running in this workspace.`,
      });
      return;
    }
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to start workflow');
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // Client disconnect (tab closed, cancel button) cancels the in-flight workflow.
  const abort = new AbortController();
  let finished = false;
  res.on('close', () => {
    if (!finished) abort.abort();
  });

  const writeSse = (event: string, payload: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    // Insert immediately after the duplicate check (keeps the race window minimal);
    // the cosmetic AI-generated title is applied afterwards.
    const titlePrompt = prompt.length > 72 ? prompt.slice(0, 69) + '...' : prompt;
    const inserted = await db
      .insert(tasks)
      .values({
        workspaceId,
        userId: access.user.id,
        title: titlePrompt,
        prompt,
        priority: ['low', 'medium', 'high', 'critical'].includes(priority)
          ? priority
          : 'high',
        status: 'queued',
      })
      .returning();

    let task = inserted[0];
    writeSse('task_created', { task, traceId });

    try {
      const titleMeta = await generateStructuredJSON<{ title: string }>({
        prompt: `Summarize this task into a concise 4-8 word title:\n${prompt}`,
        systemInstruction: 'Return a crisp enterprise task title.',
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        schema: {
          type: Type.OBJECT,
          properties: { title: { type: Type.STRING } },
          required: ['title'],
        },
      });
      const aiTitle = String(titleMeta.title ?? '').trim().slice(0, 120);
      if (aiTitle) {
        const updatedRows = await db
          .update(tasks)
          .set({ title: aiTitle })
          .where(eq(tasks.id, task.id))
          .returning();
        task = updatedRows[0] ?? task;
      }
    } catch {
      // The title is cosmetic: keep the truncated prompt.
    }

    const result = await runMultiAgentTask({
      taskId: task.id,
      workspaceId,
      prompt,
      datasetId,
      enableSearch,
      traceId,
      signal: abort.signal,
      onEvent: (ev) => {
        writeSse('workflow_event', { taskId: task.id, ...ev });
      },
    });

    finished = true;
    writeSse('done', { taskId: task.id, status: result.status, traceId });
    res.end();
  } catch (err) {
    finished = true;
    console.error(`[trace ${traceId}] workflow stream failed:`, err);
    writeSse('error', { error: describeError(err, traceId), traceId });
    res.end();
  }
});

// Get full task inspection detail
apiRouter.get('/tasks/:taskId', async (req: AuthRequest, res) => {
  try {
    const taskId = parseId(req.params.taskId);
    if (!taskId) {
      res.status(400).json({ error: 'Invalid task id.' });
      return;
    }
    const taskRows = await db.select().from(tasks).where(eq(tasks.id, taskId));
    const task = taskRows[0];
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    const access = await getAuthorizedUserAndWorkspace(req, task.workspaceId);
    if (!access) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const [plans, runs, events, taskArtifacts, taskApprovals, taskTools] =
      await Promise.all([
        db.select().from(taskPlans).where(eq(taskPlans.taskId, taskId)),
        db
          .select()
          .from(agentRuns)
          .where(eq(agentRuns.taskId, taskId))
          .orderBy(agentRuns.stepOrder),
        db
          .select()
          .from(taskEvents)
          .where(eq(taskEvents.taskId, taskId))
          .orderBy(taskEvents.createdAt),
        db.select().from(artifacts).where(eq(artifacts.taskId, taskId)),
        db.select().from(approvals).where(eq(approvals.taskId, taskId)),
        db.select().from(toolExecutions).where(eq(toolExecutions.taskId, taskId)),
      ]);

    res.json({
      task,
      plan: plans[0] ?? null,
      agentRuns: runs,
      events,
      artifacts: taskArtifacts,
      approvals: taskApprovals,
      toolExecutions: taskTools,
    });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to fetch task detail');
  }
});

// Upload document & compute vector embeddings (RAG)
apiRouter.post('/workspaces/:workspaceId/documents', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    const name = String(req.body?.name ?? '').trim();
    const rawText = String(req.body?.content ?? '').trim();
    const mimeType = String(req.body?.mimeType ?? 'text/plain');

    if (!name || !rawText) {
      res.status(400).json({ error: 'Document name and text content are required.' });
      return;
    }
    if (rawText.length > MAX_DOCUMENT_CHARS) {
      res.status(413).json({
        error: `Document is too large (max ${MAX_DOCUMENT_CHARS.toLocaleString()} characters).`,
      });
      return;
    }

    const chunks = chunkText(rawText);
    const embeddings = await embedTexts(chunks);
    if (embeddings.length !== chunks.length) {
      throw new UserFacingError('Embedding service returned an incomplete result; document was not indexed.');
    }

    // Document and chunks are written atomically so a failure never leaves a half-indexed document.
    const doc = await db.transaction(async (tx) => {
      const docRows = await tx
        .insert(documents)
        .values({
          workspaceId,
          userId: access.user.id,
          name,
          mimeType,
          rawText,
          chunkCount: chunks.length,
        })
        .returning();
      const created = docRows[0];
      await tx.insert(documentChunks).values(
        chunks.map((content, i) => ({
          documentId: created.id,
          workspaceId,
          chunkIndex: i,
          content,
          embedding: embeddings[i] ?? [],
          tokenEstimate: Math.ceil(content.length / 4),
        })),
      );
      return created;
    });

    res.status(201).json({ document: doc });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to index document');
  }
});

// RAG query across workspace documents
apiRouter.post('/workspaces/:workspaceId/documents/query', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    const question = String(req.body?.question ?? '').trim();
    if (!question) {
      res.status(400).json({ error: 'Question is required.' });
      return;
    }

    const wsDocs = await db
      .select()
      .from(documents)
      .where(eq(documents.workspaceId, workspaceId));
    const chunks = await db
      .select()
      .from(documentChunks)
      .where(eq(documentChunks.workspaceId, workspaceId));

    if (chunks.length === 0) {
      res.status(400).json({ error: 'Upload at least one document before querying RAG.' });
      return;
    }

    const qEmbeddings = await embedTexts([question]);
    const qVec = qEmbeddings[0] ?? [];
    const docMap = new Map(wsDocs.map((d) => [d.id, d.name]));

    const ranked = chunks
      .map((chunk) => ({
        chunk,
        documentName: docMap.get(chunk.documentId) ?? 'Document',
        similarity:
          qVec.length && chunk.embedding.length
            ? cosineSimilarity(qVec, chunk.embedding)
            : 0,
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 5);

    const context = ranked
      .map(
        (r, i) =>
          `[Citation ${i + 1}: ${r.documentName} · Chunk #${r.chunk.chunkIndex + 1} · Match ${(r.similarity * 100).toFixed(1)}%]\n${r.chunk.content}`,
      )
      .join('\n\n');

    const answer = await generateText({
      prompt: `Question: ${question}\n\nRetrieved Context:\n${context}`,
      systemInstruction:
        'You are the Document Intelligence Agent. Answer strictly from the retrieved context and reference citations inline like [Citation 1].',
    });

    res.json({
      answer,
      citations: ranked.map((r) => ({
        documentName: r.documentName,
        chunkIndex: r.chunk.chunkIndex + 1,
        similarity: Number((r.similarity * 100).toFixed(1)),
        content: r.chunk.content,
      })),
    });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to run document RAG query');
  }
});

// Upload CSV dataset & run EDA profiler
apiRouter.post('/workspaces/:workspaceId/datasets', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    const name = String(req.body?.name ?? '').trim();
    const csvText = String(req.body?.csvText ?? '').trim();
    if (!name || !csvText) {
      res.status(400).json({ error: 'Dataset name and CSV content are required.' });
      return;
    }

    const parsed = parseCsvText(csvText);
    const profile = profileDataset(parsed.columns, parsed.rows);

    const inserted = await db
      .insert(datasets)
      .values({
        workspaceId,
        userId: access.user.id,
        name,
        rowCount: parsed.rows.length,
        colCount: parsed.columns.length,
        columns: parsed.columns,
        rows: parsed.rows,
        profile,
      })
      .returning();

    res.status(201).json({ dataset: inserted[0] });
  } catch (err) {
    sendJsonError(res, 400, err, 'Failed to parse CSV dataset');
  }
});

// Run ML Forecasting on a dataset
apiRouter.post('/datasets/:datasetId/forecast', async (req: AuthRequest, res) => {
  try {
    const datasetId = parseId(req.params.datasetId);
    if (!datasetId) {
      res.status(400).json({ error: 'Invalid dataset id.' });
      return;
    }
    const rows = await db.select().from(datasets).where(eq(datasets.id, datasetId));
    const dataset = rows[0];
    if (!dataset) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }

    const access = await getAuthorizedUserAndWorkspace(req, dataset.workspaceId);
    if (!access) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const targetColumn = String(req.body?.targetColumn ?? '').trim();
    const labelColumn = req.body?.labelColumn ? String(req.body.labelColumn) : undefined;
    const horizon = Math.min(12, Math.max(1, Number(req.body?.horizon ?? 4)));

    if (!targetColumn) {
      res.status(400).json({ error: 'Target numeric column is required.' });
      return;
    }

    const forecast: ForecastResult = runTimeSeriesForecast({
      rows: dataset.rows,
      targetColumn,
      labelColumn,
      horizon,
    });

    const narrative = await generateText({
      prompt: `Dataset: ${dataset.name}\nTarget Metric: ${targetColumn}\nForecast Result:\n${JSON.stringify(forecast, null, 2)}`,
      systemInstruction:
        'You are the Machine Learning Agent. Provide a crisp 3-sentence quantitative interpretation of the trend slope, R-squared fit quality, error bounds, and projected values.',
      thinkingLevel: ThinkingLevel.LOW,
    });

    res.json({ forecast, narrative });
  } catch (err) {
    sendJsonError(res, 400, err, 'Failed to run ML forecast');
  }
});

// Human Approval decision endpoint
apiRouter.post('/approvals/:approvalId/decide', async (req: AuthRequest, res) => {
  try {
    const approvalId = parseId(req.params.approvalId);
    if (!approvalId) {
      res.status(400).json({ error: 'Invalid approval id.' });
      return;
    }
    const rows = await db
      .select()
      .from(approvals)
      .where(eq(approvals.id, approvalId));
    const approval = rows[0];
    if (!approval) {
      res.status(404).json({ error: 'Approval item not found.' });
      return;
    }

    const access = await getAuthorizedUserAndWorkspace(req, approval.workspaceId);
    if (!access) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const decision = req.body?.decision === 'approved' ? 'approved' : 'rejected';
    const decisionNote = String(req.body?.note ?? '').trim();

    // Atomic compare-and-set: only a still-pending approval can be decided, so a double
    // click or replayed request cannot re-run the side effects below (duplicate execution).
    const updated = await db
      .update(approvals)
      .set({
        status: decision,
        decidedBy: access.user.email,
        decisionNote,
        decidedAt: new Date(),
      })
      .where(and(eq(approvals.id, approvalId), eq(approvals.status, 'pending')))
      .returning();

    if (!updated[0]) {
      res.status(409).json({ error: 'This approval has already been decided.' });
      return;
    }

    if (decision === 'approved') {
      const payload = approval.payload ?? {};
      const memTitle =
        typeof payload.memoryTitle === 'string' ? payload.memoryTitle : '';
      const memContent =
        typeof payload.memoryContent === 'string' ? payload.memoryContent : '';

      if (memTitle && memContent) {
        let emb: number[] = [];
        try {
          const embs = await embedTexts([`${memTitle}: ${memContent}`]);
          emb = embs[0] ?? [];
        } catch {
          emb = [];
        }
        await db.insert(memoryItems).values({
          workspaceId: approval.workspaceId,
          taskId: approval.taskId,
          category: 'task_insight',
          title: memTitle,
          content: memContent,
          embedding: emb,
          approved: true,
        });
      }

      if (approval.taskId) {
        await db
          .update(tasks)
          .set({ status: 'completed' })
          .where(
            and(
              eq(tasks.id, approval.taskId),
              eq(tasks.status, 'awaiting_approval'),
            ),
          );

        await db.insert(toolExecutions).values({
          workspaceId: approval.workspaceId,
          taskId: approval.taskId,
          agentSlug: approval.agentSlug,
          toolName: approval.actionType,
          status: 'executed',
          inputSummary: approval.title,
          outputSummary: `Approved by ${access.user.email}${decisionNote ? ` (${decisionNote})` : ''}.`,
        });

        await db.insert(taskEvents).values({
          taskId: approval.taskId,
          eventType: 'approval_granted',
          agentSlug: 'supervisor',
          message: `Operator approved "${approval.title}".`,
        });
      }
    } else if (approval.taskId) {
      await db
        .update(tasks)
        .set({ status: 'completed' })
        .where(
          and(
            eq(tasks.id, approval.taskId),
            eq(tasks.status, 'awaiting_approval'),
          ),
        );

      await db.insert(toolExecutions).values({
        workspaceId: approval.workspaceId,
        taskId: approval.taskId,
        agentSlug: approval.agentSlug,
        toolName: approval.actionType,
        status: 'rejected',
        inputSummary: approval.title,
        outputSummary: `Rejected by ${access.user.email}${decisionNote ? ` (${decisionNote})` : ''}.`,
      });
    }

    res.json({ approval: updated[0] });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to process approval decision');
  }
});

// Add memory item
apiRouter.post('/workspaces/:workspaceId/memory', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    const title = String(req.body?.title ?? '').trim();
    const content = String(req.body?.content ?? '').trim();
    const category = String(req.body?.category ?? 'insight').trim();
    if (!title || !content) {
      res.status(400).json({ error: 'Title and content are required.' });
      return;
    }

    let emb: number[] = [];
    try {
      const embs = await embedTexts([`${title}: ${content}`]);
      emb = embs[0] ?? [];
    } catch {
      emb = [];
    }

    const inserted = await db
      .insert(memoryItems)
      .values({
        workspaceId,
        category,
        title,
        content,
        embedding: emb,
        approved: true,
      })
      .returning();

    res.status(201).json({ memoryItem: inserted[0] });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to store memory item');
  }
});

// Delete memory item
apiRouter.delete('/workspaces/:workspaceId/memory/:memoryId', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const memoryId = parseId(req.params.memoryId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !memoryId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    await db
      .delete(memoryItems)
      .where(
        and(
          eq(memoryItems.id, memoryId),
          eq(memoryItems.workspaceId, workspaceId),
        ),
      );
    res.json({ ok: true });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to delete memory item');
  }
});

// Download artifact
apiRouter.get('/artifacts/:artifactId/download', async (req: AuthRequest, res) => {
  try {
    const artifactId = parseId(req.params.artifactId);
    if (!artifactId) {
      res.status(400).json({ error: 'Invalid artifact id.' });
      return;
    }
    const rows = await db
      .select()
      .from(artifacts)
      .where(eq(artifacts.id, artifactId));
    const artifact = rows[0];
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }

    const access = await getAuthorizedUserAndWorkspace(req, artifact.workspaceId);
    if (!access) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    res.setHeader('Content-Type', artifact.mimeType || 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${artifact.name.replace(/[^a-zA-Z0-9._-]/g, '_')}"`,
    );
    res.send(artifact.content);
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to download artifact');
  }
});

// Workspace Conversational Supervisor Copilot
apiRouter.post('/workspaces/:workspaceId/chat', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    const messageText = String(req.body?.message ?? '').trim();
    if (!messageText) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    let convRows = await db
      .select()
      .from(conversations)
      .where(eq(conversations.workspaceId, workspaceId))
      .orderBy(desc(conversations.createdAt))
      .limit(1);

    if (convRows.length === 0) {
      convRows = await db
        .insert(conversations)
        .values({
          workspaceId,
          userId: access.user.id,
          title: 'Workspace Supervisor Channel',
        })
        .returning();
    }

    const conversation = convRows[0];
    await db.insert(messages).values({
      conversationId: conversation.id,
      role: 'user',
      content: messageText,
      agentSlug: 'supervisor',
    });

    const history = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversation.id))
      .orderBy(desc(messages.createdAt))
      .limit(8);

    const wsMem = await db
      .select()
      .from(memoryItems)
      .where(eq(memoryItems.workspaceId, workspaceId));

    const memSnippet = wsMem
      .slice(0, 6)
      .map((m) => `- ${m.title}: ${m.content}`)
      .join('\n');

    const reply = await generateText({
      prompt: `Workspace Memory:\n${memSnippet || 'None'}\n\nRecent Messages:\n${history
        .reverse()
        .map((m) => `${m.role}: ${m.content}`)
        .join('\n')}`,
      systemInstruction:
        'You are the Supervisor Agent of AgentSphere AI answering a direct workspace query concisely using workspace context. Suggest launching a full multi-agent workflow task when multi-step research, ML forecasting, or report generation is appropriate.',
    });

    const savedReply = await db
      .insert(messages)
      .values({
        conversationId: conversation.id,
        role: 'assistant',
        content: reply,
        agentSlug: 'supervisor',
      })
      .returning();

    res.json({ message: savedReply[0] });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to process workspace chat');
  }
});

apiRouter.get('/workspaces/:workspaceId/chat', async (req: AuthRequest, res) => {
  try {
    const workspaceId = parseId(req.params.workspaceId);
    const access = workspaceId ? await getAuthorizedUserAndWorkspace(req, workspaceId) : null;
    if (!workspaceId || !access) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    const convRows = await db
      .select()
      .from(conversations)
      .where(eq(conversations.workspaceId, workspaceId))
      .orderBy(desc(conversations.createdAt))
      .limit(1);

    if (convRows.length === 0) {
      res.json({ messages: [] });
      return;
    }

    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, convRows[0].id))
      .orderBy(messages.createdAt);

    res.json({ messages: msgs });
  } catch (err) {
    sendJsonError(res, 500, err, 'Failed to load chat history');
  }
});
