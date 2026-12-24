import { randomUUID } from 'node:crypto';
import { ThinkingLevel, Type } from '@google/genai';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  agentRuns,
  approvals,
  artifacts,
  datasets,
  documentChunks,
  documents,
  memoryItems,
  taskEvents,
  taskPlans,
  tasks,
  toolExecutions,
  type PlanStep,
} from '../db/schema.ts';
import { runTimeSeriesForecast, type ForecastResult } from './analytics.ts';
import {
  cosineSimilarity,
  describeError,
  embedTexts,
  formatGeminiError,
  generateStructuredJSON,
  generateText,
  researchWithSearch,
} from './gemini.ts';
import {
  CancelledError,
  UserFacingError,
  getExecutionConfig,
  withRetry,
  withTimeout,
  type ExecutionConfig,
} from './resilience.ts';

export type OrchestrationEventCallback = (event: {
  type: string;
  agentSlug: string;
  message: string;
  data?: Record<string, unknown>;
}) => void;

/** Task lifecycle states stored in tasks.status. */
export type TaskStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'qa_review'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const ACTIVE_TASK_STATUSES: TaskStatus[] = ['queued', 'planning', 'running', 'qa_review'];

export interface RunResult {
  status: 'completed' | 'awaiting_approval' | 'cancelled';
  finalReport?: string;
  qaVerdict?: string;
  failedAgents: string[];
  traceId: string;
}

interface PlannerResponse {
  strategy: string;
  requiresHumanApproval: boolean;
  approvalReason: string;
  approvalActionType: string;
  steps: {
    stepNumber: number;
    title: string;
    agentSlug: string;
    priority: 'low' | 'medium' | 'high' | 'critical';
    dependsOn: number[];
    rationale: string;
  }[];
}

interface QaResponse {
  verdict: 'passed' | 'needs_revision';
  notes: string;
  missingItems: string[];
  memoryCandidateTitle: string;
  memoryCandidateContent: string;
}

const VALID_SPECIALISTS = new Set([
  'research',
  'data_analyst',
  'document_intelligence',
  'coding',
  'machine_learning',
]);

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  research: 'Research Agent',
  data_analyst: 'Data Analyst Agent',
  document_intelligence: 'Document Intelligence Agent',
  coding: 'Coding Agent',
  machine_learning: 'Machine Learning Agent',
};

const PRIOR_CONTEXT_CHARS_PER_AGENT = 3000;

function isCancelled(err: unknown): boolean {
  return err instanceof CancelledError || (err instanceof Error && err.name === 'CancelledError');
}

/**
 * Maps the planner's (possibly sparse or invalid) step numbers onto the sanitized,
 * contiguous numbering and drops invalid or forward dependencies.
 */
export function sanitizePlanSteps(rawSteps: unknown): PlanStep[] {
  const input = Array.isArray(rawSteps) ? (rawSteps as PlannerResponse['steps']) : [];
  const valid = input.filter((s) => s && VALID_SPECIALISTS.has(s.agentSlug)).slice(0, 5);

  const renumber = new Map<number, number>();
  valid.forEach((s, idx) => renumber.set(Number(s.stepNumber), idx + 1));

  return valid.map((s, idx) => {
    const stepNumber = idx + 1;
    const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
    const mapped = deps
      .map((d) => renumber.get(Number(d)))
      .filter((d): d is number => typeof d === 'number' && d < stepNumber);
    return {
      stepNumber,
      title: String(s.title ?? `Step ${stepNumber}`),
      agentSlug: s.agentSlug,
      priority: (['low', 'medium', 'high', 'critical'].includes(s.priority)
        ? s.priority
        : 'medium') as PlanStep['priority'],
      dependsOn: [...new Set(mapped)],
      rationale: String(s.rationale ?? ''),
    };
  });
}

/** Builds the structured hand-off context a step receives from the agents it depends on. */
export function buildPriorContext(
  step: PlanStep,
  completed: Map<number, { agentName: string; content: string }>,
): string {
  const sources = step.dependsOn.length
    ? step.dependsOn
    : [...completed.keys()].filter((n) => n < step.stepNumber);
  const parts: string[] = [];
  for (const n of sources) {
    const item = completed.get(n);
    if (!item || !item.content) continue;
    const text =
      item.content.length > PRIOR_CONTEXT_CHARS_PER_AGENT
        ? item.content.slice(0, PRIOR_CONTEXT_CHARS_PER_AGENT) + '\n[...truncated]'
        : item.content;
    parts.push(`### Step ${n} output (${item.agentName})\n${text}`);
  }
  return parts.length
    ? `\n\nFindings from earlier agents in this workflow:\n${parts.join('\n\n')}`
    : '';
}

/** Picks the numeric column most related to the prompt, falling back to the first numeric column. */
export function pickTargetColumn(prompt: string, numericCols: string[]): string | undefined {
  const lower = prompt.toLowerCase();
  const match = numericCols.find((col) => {
    const token = col.toLowerCase().split('_').find((t) => t.length > 2);
    return token ? lower.includes(token) : false;
  });
  return match ?? numericCols[0];
}

async function logTaskEvent(
  taskId: number,
  traceId: string,
  eventType: string,
  agentSlug: string,
  message: string,
  metadata?: Record<string, unknown>,
  onEvent?: OrchestrationEventCallback,
) {
  const meta = { ...(metadata ?? {}), traceId };
  await db.insert(taskEvents).values({
    taskId,
    eventType,
    agentSlug,
    message,
    metadata: meta,
  });
  if (onEvent) {
    try {
      onEvent({ type: eventType, agentSlug, message, data: meta });
    } catch (err) {
      // A broken stream consumer must never break workflow execution.
      console.warn(`[trace ${traceId}] event listener failed:`, err);
    }
  }
}

export async function runMultiAgentTask(params: {
  taskId: number;
  workspaceId: number;
  prompt: string;
  datasetId?: number | null;
  enableSearch?: boolean;
  onEvent?: OrchestrationEventCallback;
  /** Correlates logs, events and DB rows for one execution. Generated if omitted. */
  traceId?: string;
  /** Aborting this signal cancels the in-flight agent call and stops the workflow. */
  signal?: AbortSignal;
  /** Overrides for timeout / retry limits (defaults come from environment variables). */
  config?: Partial<ExecutionConfig>;
}): Promise<RunResult> {
  const { taskId, workspaceId, prompt, datasetId, enableSearch, onEvent, signal } = params;
  const traceId = params.traceId ?? randomUUID();
  const cfg: ExecutionConfig = { ...getExecutionConfig(), ...params.config };

  const emit = (
    type: string,
    agentSlug: string,
    message: string,
    metadata?: Record<string, unknown>,
  ) => logTaskEvent(taskId, traceId, type, agentSlug, message, metadata, onEvent);

  const throwIfCancelled = () => {
    if (signal?.aborted) throw new CancelledError();
  };

  /** Runs one LLM/tool call with a per-attempt timeout, bounded retries and cancellation. */
  const guarded = <T>(
    label: string,
    agentSlug: string,
    fn: (callSignal: AbortSignal) => Promise<T>,
  ): Promise<T> =>
    withRetry(() => withTimeout(fn, cfg.timeoutMs, label, signal), {
      retries: cfg.maxRetries,
      baseDelayMs: cfg.retryBaseDelayMs,
      signal,
      onRetry: ({ attempt, maxAttempts, error }) =>
        emit(
          'agent_retry',
          agentSlug,
          `${label} failed on attempt ${attempt}/${maxAttempts} (${formatGeminiError(error)}). Retrying.`,
          { attempt, maxAttempts },
        ),
    });

  const recordFailedRun = async (
    agentSlug: string,
    agentName: string,
    stepOrder: number,
    inputSummary: string,
    err: unknown,
    startedAt: number,
  ) => {
    const message = describeError(err, traceId);
    console.error(`[trace ${traceId}] ${agentName} failed:`, err);
    await db.insert(agentRuns).values({
      taskId,
      agentSlug,
      agentName,
      stepOrder,
      status: 'failed',
      inputSummary,
      outputContent: `Agent failed: ${message}`,
      structuredData: { error: message, traceId },
      durationMs: Date.now() - startedAt,
    });
    await emit('agent_failed', agentSlug, `${agentName} failed: ${message}`, { error: message });
    return message;
  };

  try {
    await db.update(tasks).set({ status: 'planning' }).where(eq(tasks.id, taskId));

    await emit(
      'supervisor_started',
      'supervisor',
      'Supervisor Agent analyzing request and gathering workspace context.',
    );

    const wsDocs = await db
      .select()
      .from(documents)
      .where(eq(documents.workspaceId, workspaceId));

    const wsDatasets = await db
      .select()
      .from(datasets)
      .where(eq(datasets.workspaceId, workspaceId))
      .orderBy(desc(datasets.createdAt));

    const activeDataset = datasetId
      ? wsDatasets.find((d) => d.id === datasetId) ?? wsDatasets[0]
      : wsDatasets[0];

    const wsMemory = await db
      .select()
      .from(memoryItems)
      .where(eq(memoryItems.workspaceId, workspaceId));

    throwIfCancelled();

    // Step 1: Memory Agent semantic recall
    const memStart = Date.now();
    let promptEmbedding: number[] = [];
    let embeddingAvailable = true;
    try {
      const emb = await guarded('Prompt embedding', 'memory', (s) => embedTexts([prompt], s));
      promptEmbedding = emb[0] ?? [];
    } catch (err) {
      if (isCancelled(err)) throw err;
      // Retrieval degrades to unranked recall; this is recorded below, never hidden.
      embeddingAvailable = false;
      console.warn(`[trace ${traceId}] embedding unavailable, falling back to unranked recall:`, err);
    }

    const scoredMemory = wsMemory
      .filter((m) => m.approved)
      .map((m) => ({
        item: m,
        score:
          promptEmbedding.length && m.embedding.length
            ? cosineSimilarity(promptEmbedding, m.embedding)
            : 0.5,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    const memorySummary = scoredMemory.length
      ? scoredMemory
          .map((m) => `- ${m.item.title} (${m.item.category}): ${m.item.content}`)
          .join('\n')
      : 'No prior approved workspace memory items matched.';

    await db.insert(agentRuns).values({
      taskId,
      agentSlug: 'memory',
      agentName: 'Memory Agent',
      stepOrder: 1,
      status: 'completed',
      inputSummary: `Queried ${wsMemory.length} workspace memory items.`,
      outputContent: embeddingAvailable
        ? memorySummary
        : `${memorySummary}\n\n(Note: semantic ranking was unavailable; items are unranked.)`,
      structuredData: { matchedCount: scoredMemory.length, embeddingAvailable, traceId },
      durationMs: Date.now() - memStart,
    });

    await emit(
      'agent_completed',
      'memory',
      `Memory Agent retrieved ${scoredMemory.length} contextual memory items.`,
      { matchedCount: scoredMemory.length, embeddingAvailable },
    );

    // Step 2: Planner Agent creates structured execution plan (critical: failure fails the task)
    const planStart = Date.now();
    await emit(
      'agent_started',
      'planner',
      'Planner Agent decomposing objective into ordered specialist steps.',
    );

    const contextManifest = [
      `Available Datasets (${wsDatasets.length}): ${
        wsDatasets.map((d) => `${d.name} (${d.rowCount} rows, cols: ${d.columns.join(', ')})`).join('; ') || 'None'
      }`,
      `Available Documents (${wsDocs.length}): ${
        wsDocs.map((d) => `${d.name} (${d.chunkCount} chunks)`).join('; ') || 'None'
      }`,
      `Approved Memory Context:\n${memorySummary}`,
      `Web Search Grounding Enabled: ${enableSearch !== false ? 'Yes' : 'No'}`,
    ].join('\n');

    let planResult: PlannerResponse;
    try {
      planResult = await guarded('Planner Agent', 'planner', (s) =>
        generateStructuredJSON<PlannerResponse>({
          prompt: `User Task:\n${prompt}\n\nWorkspace Context:\n${contextManifest}`,
          systemInstruction: `You are the Planner Agent inside AgentSphere AI.
Select only the specialist agents genuinely needed from: "research", "data_analyst", "document_intelligence", "coding", "machine_learning".
Include 2 to 4 specialist steps ordered by dependencies.
Set requiresHumanApproval=true if the user asks to send external communications, execute/deploy generated code, modify production/business records, or publish irreversible external changes.`,
          thinkingLevel: ThinkingLevel.LOW,
          signal: s,
          schema: {
            type: Type.OBJECT,
            properties: {
              strategy: { type: Type.STRING },
              requiresHumanApproval: { type: Type.BOOLEAN },
              approvalReason: { type: Type.STRING },
              approvalActionType: { type: Type.STRING },
              steps: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    stepNumber: { type: Type.INTEGER },
                    title: { type: Type.STRING },
                    agentSlug: { type: Type.STRING },
                    priority: { type: Type.STRING },
                    dependsOn: {
                      type: Type.ARRAY,
                      items: { type: Type.INTEGER },
                    },
                    rationale: { type: Type.STRING },
                  },
                  required: [
                    'stepNumber',
                    'title',
                    'agentSlug',
                    'priority',
                    'dependsOn',
                    'rationale',
                  ],
                },
              },
            },
            required: [
              'strategy',
              'requiresHumanApproval',
              'approvalReason',
              'approvalActionType',
              'steps',
            ],
          },
        }),
      );
    } catch (err) {
      if (!isCancelled(err)) await recordFailedRun('planner', 'Planner Agent', 2, prompt, err, planStart);
      throw err;
    }

    const sanitizedSteps: PlanStep[] = sanitizePlanSteps(planResult.steps);

    if (sanitizedSteps.length === 0) {
      sanitizedSteps.push({
        stepNumber: 1,
        title: 'Synthesize domain research & strategic recommendations',
        agentSlug: 'research',
        priority: 'high',
        dependsOn: [],
        rationale: 'Default research synthesis when no specialized dataset or code task is specified.',
      });
    }

    await db.insert(taskPlans).values({
      taskId,
      strategy: planResult.strategy ?? '',
      steps: sanitizedSteps,
    });

    await db.insert(agentRuns).values({
      taskId,
      agentSlug: 'planner',
      agentName: 'Planner Agent',
      stepOrder: 2,
      status: 'completed',
      inputSummary: prompt,
      outputContent: `${planResult.strategy}\n\nPlanned Steps:\n${sanitizedSteps
        .map((s) => `${s.stepNumber}. [${s.agentSlug}] ${s.title} — ${s.rationale}`)
        .join('\n')}`,
      structuredData: {
        strategy: planResult.strategy,
        steps: sanitizedSteps,
        requiresHumanApproval: planResult.requiresHumanApproval,
        traceId,
      },
      durationMs: Date.now() - planStart,
    });

    await db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, taskId));

    await emit(
      'plan_created',
      'planner',
      `Planner Agent formulated a ${sanitizedSteps.length}-step execution plan.`,
      { strategy: planResult.strategy, steps: sanitizedSteps },
    );

    // Step 3: Execute selected specialist agents (errors are isolated per agent)
    const collectedOutputs: {
      agentSlug: string;
      agentName: string;
      content: string;
      status: 'completed' | 'skipped' | 'failed';
    }[] = [];
    const completedByStep = new Map<number, { agentName: string; content: string }>();
    const failedAgents: string[] = [];
    let forecastArtifactData: ForecastResult | null = null;
    let stepOrderCounter = 3;

    for (const step of sanitizedSteps) {
      throwIfCancelled();

      const start = Date.now();
      const slug = step.agentSlug;
      const agentDisplayName = AGENT_DISPLAY_NAMES[slug] ?? 'Specialist Agent';
      const stepOrder = stepOrderCounter++;
      const priorContext = buildPriorContext(step, completedByStep);

      await emit('agent_started', slug, `${agentDisplayName} executing: ${step.title}`, {
        stepNumber: step.stepNumber,
      });

      let outputText = '';
      let structuredData: Record<string, unknown> = {};
      let runStatus: 'completed' | 'skipped' = 'completed';

      try {
        if (slug === 'research') {
          if (enableSearch !== false) {
            const res = await guarded(agentDisplayName, slug, (s) =>
              researchWithSearch({
                prompt: `Task Objective: ${prompt}\nStep Focus: ${step.title}\nWorkspace Memory:\n${memorySummary}${priorContext}`,
                systemInstruction:
                  'You are the Research Agent for AgentSphere AI. Provide thorough, evidence-backed enterprise research with clear section headings and concise takeaways.',
                signal: s,
              }),
            );
            outputText = res.text;
            if (res.sources.length > 0) {
              outputText +=
                '\n\nSupporting Web Sources:\n' +
                res.sources.map((src) => `- [${src.title}](${src.uri})`).join('\n');
            }
            structuredData = { sources: res.sources };
            await db.insert(toolExecutions).values({
              workspaceId,
              taskId,
              agentSlug: 'research',
              toolName: 'google_search_grounding',
              status: 'executed',
              inputSummary: step.title,
              outputSummary: `Retrieved ${res.sources.length} grounded web sources.`,
            });
          } else {
            outputText = await guarded(agentDisplayName, slug, (s) =>
              generateText({
                prompt: `Task Objective: ${prompt}\nStep Focus: ${step.title}\nWorkspace Memory:\n${memorySummary}${priorContext}`,
                systemInstruction:
                  'You are the Research Agent for AgentSphere AI. Provide structured analytical research based on established industry knowledge.',
                signal: s,
              }),
            );
          }
        } else if (slug === 'document_intelligence') {
          const chunks = await db
            .select()
            .from(documentChunks)
            .where(eq(documentChunks.workspaceId, workspaceId));
          const docMap = new Map(wsDocs.map((d) => [d.id, d.name]));

          const ranked = chunks
            .map((c) => ({
              chunk: c,
              docName: docMap.get(c.documentId) ?? 'Document',
              score:
                promptEmbedding.length && c.embedding.length
                  ? cosineSimilarity(promptEmbedding, c.embedding)
                  : 0.4,
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 5);

          const ragContext = ranked.length
            ? ranked
                .map(
                  (r, idx) =>
                    `[Source ${idx + 1}: ${r.docName} · Chunk #${r.chunk.chunkIndex + 1} · Similarity ${(r.score * 100).toFixed(1)}%]\n${r.chunk.content}`,
                )
                .join('\n\n')
            : 'No uploaded documents exist in this workspace yet.';

          outputText = await guarded(agentDisplayName, slug, (s) =>
            generateText({
              prompt: `Task Objective: ${prompt}\nStep Focus: ${step.title}\n\nRetrieved Document Chunks:\n${ragContext}${priorContext}`,
              systemInstruction:
                'You are the Document Intelligence Agent. Answer strictly using the retrieved document chunks, citing [Source N] inline. State clearly if any required fact is missing from workspace documents.',
              signal: s,
            }),
          );

          structuredData = {
            citations: ranked.map((r) => ({
              documentName: r.docName,
              chunkIndex: r.chunk.chunkIndex + 1,
              similarity: Number((r.score * 100).toFixed(1)),
              excerpt: r.chunk.content.slice(0, 220),
            })),
          };

          await db.insert(toolExecutions).values({
            workspaceId,
            taskId,
            agentSlug: 'document_intelligence',
            toolName: 'vector_rag_retrieval',
            status: 'executed',
            inputSummary: `Searched ${chunks.length} embedded chunks`,
            outputSummary: `Retrieved top ${ranked.length} chunks for RAG synthesis.`,
          });
        } else if (slug === 'data_analyst') {
          if (activeDataset) {
            const profileJson = JSON.stringify(activeDataset.profile, null, 2);
            const sampleRows = JSON.stringify(activeDataset.rows.slice(0, 12), null, 2);

            outputText = await guarded(agentDisplayName, slug, (s) =>
              generateText({
                prompt: `Task Objective: ${prompt}\nStep Focus: ${step.title}\n\nDataset Name: ${activeDataset.name}\nStatistical Profile:\n${profileJson}\n\nSample Rows:\n${sampleRows}${priorContext}`,
                systemInstruction:
                  'You are the Data Analyst Agent. Provide precise exploratory data analysis referencing exact columns, means, min/max ranges, missing data percentages, correlations, and anomalies from the statistical profile.',
                signal: s,
              }),
            );

            structuredData = {
              datasetId: activeDataset.id,
              datasetName: activeDataset.name,
              profile: activeDataset.profile,
            };

            await db.insert(toolExecutions).values({
              workspaceId,
              taskId,
              agentSlug: 'data_analyst',
              toolName: 'exploratory_data_profiler',
              status: 'executed',
              inputSummary: activeDataset.name,
              outputSummary: `Profiled ${activeDataset.rowCount} rows x ${activeDataset.colCount} columns.`,
            });
          } else {
            runStatus = 'skipped';
            outputText =
              'Skipped: no CSV dataset is currently uploaded to this workspace. Upload a dataset in the Data & ML Studio to run statistical profiling.';
          }
        } else if (slug === 'machine_learning') {
          if (activeDataset) {
            const numericCols = activeDataset.profile.columns
              .filter((c) => c.type === 'numeric')
              .map((c) => c.name);
            const labelCol = activeDataset.profile.columns.find(
              (c) => c.type === 'date' || c.type === 'categorical',
            )?.name;

            const targetCol = pickTargetColumn(prompt, numericCols);

            if (targetCol && activeDataset.rows.length >= 3) {
              const forecast = runTimeSeriesForecast({
                rows: activeDataset.rows,
                targetColumn: targetCol,
                labelColumn: labelCol,
                horizon: 4,
              });

              outputText = await guarded(agentDisplayName, slug, (s) =>
                generateText({
                  prompt: `Task Objective: ${prompt}\nDataset: ${activeDataset.name}\nTarget Column: ${targetCol}\n\nTrained Model Results:\n${JSON.stringify(forecast, null, 2)}${priorContext}`,
                  systemInstruction:
                    'You are the Machine Learning Agent. Interpret the OLS linear trend + exponential smoothing model metrics (R-squared, RMSE, MAE, slope) and the 4-period forward forecast with 95% confidence intervals.',
                  signal: s,
                }),
              );
              forecastArtifactData = forecast;

              structuredData = {
                datasetId: activeDataset.id,
                forecast,
              };

              await db.insert(toolExecutions).values({
                workspaceId,
                taskId,
                agentSlug: 'machine_learning',
                toolName: 'time_series_forecaster',
                status: 'executed',
                inputSummary: `${activeDataset.name} (${targetCol})`,
                outputSummary: `Trained OLS + Smoothing model (R²=${forecast.metrics.rSquared}).`,
              });
            } else {
              runStatus = 'skipped';
              outputText =
                'Skipped: the active dataset lacks a numeric column with at least 3 rows for forecasting.';
            }
          } else {
            runStatus = 'skipped';
            outputText = 'Skipped: no dataset is available in this workspace for ML forecasting.';
          }
        } else if (slug === 'coding') {
          outputText = await guarded(agentDisplayName, slug, (s) =>
            generateText({
              prompt: `Task Objective: ${prompt}\nStep Focus: ${step.title}\nWorkspace Context:\n${contextManifest}${priorContext}`,
              systemInstruction:
                'You are the Coding Agent. Produce clean, well-typed production code with clear explanation, error handling, and security notes. Remind the user that generated code is staged for review and never auto-executed.',
              thinkingLevel: ThinkingLevel.HIGH,
              signal: s,
            }),
          );

          await db.insert(artifacts).values({
            workspaceId,
            taskId,
            name: `task_${taskId}_generated_module.md`,
            type: 'code',
            mimeType: 'text/markdown',
            content: outputText,
            metadata: { step: step.title },
          });

          await db.insert(toolExecutions).values({
            workspaceId,
            taskId,
            agentSlug: 'coding',
            toolName: 'sandboxed_code_generator',
            status: 'executed',
            inputSummary: step.title,
            outputSummary: 'Generated code artifact staged for human review.',
          });
        }
      } catch (err) {
        if (isCancelled(err)) throw err;
        // Error isolation: record this agent's failure, keep the rest of the workflow going.
        const message = await recordFailedRun(
          slug,
          agentDisplayName,
          stepOrder,
          step.title,
          err,
          start,
        );
        failedAgents.push(agentDisplayName);
        collectedOutputs.push({
          agentSlug: slug,
          agentName: agentDisplayName,
          content: `[AGENT FAILED — no output available] ${message}`,
          status: 'failed',
        });
        continue;
      }

      await db.insert(agentRuns).values({
        taskId,
        agentSlug: slug,
        agentName: agentDisplayName,
        stepOrder,
        status: runStatus,
        inputSummary: step.title,
        outputContent: outputText,
        structuredData: { ...structuredData, traceId },
        durationMs: Date.now() - start,
      });

      collectedOutputs.push({
        agentSlug: slug,
        agentName: agentDisplayName,
        content: outputText,
        status: runStatus,
      });
      if (runStatus === 'completed') {
        completedByStep.set(step.stepNumber, { agentName: agentDisplayName, content: outputText });
      }

      await emit(
        runStatus === 'skipped' ? 'agent_skipped' : 'agent_completed',
        slug,
        `${agentDisplayName} ${runStatus === 'skipped' ? 'skipped' : 'completed'} step: ${step.title}`,
        { stepNumber: step.stepNumber, durationMs: Date.now() - start },
      );
    }

    const hasSuccess = collectedOutputs.some((o) => o.status !== 'failed');
    if (!hasSuccess) {
      throw new UserFacingError(
        `All specialist agents failed (${failedAgents.join(', ')}). See the agent run details for each error.`,
      );
    }

    throwIfCancelled();

    // Step 4: Quality Assurance Agent review (degrades to "unverified" if QA itself fails)
    const qaStart = Date.now();
    await db.update(tasks).set({ status: 'qa_review' }).where(eq(tasks.id, taskId));

    await emit(
      'agent_started',
      'qa',
      'Quality Assurance Agent auditing specialist outputs for consistency and completeness.',
    );

    const combinedRaw = collectedOutputs
      .map((o) => `### ${o.agentName}\n${o.content}`)
      .join('\n\n');

    let qaResult: QaResponse;
    let qaFailed = false;
    try {
      qaResult = await guarded('Quality Assurance Agent', 'qa', (s) =>
        generateStructuredJSON<QaResponse>({
          prompt: `Original Task Prompt:\n${prompt}\n\nCollected Specialist Outputs:\n${combinedRaw}`,
          systemInstruction: `You are the Quality Assurance Agent inside AgentSphere AI.
Audit the specialist outputs for factual consistency, completeness against the user prompt, and clear structure.
Any output marked "[AGENT FAILED" is missing: list it in missingItems rather than inventing its content.
Also extract one concise, reusable workspace insight (memoryCandidateTitle & memoryCandidateContent) suitable for long-term workspace memory.`,
          thinkingLevel: ThinkingLevel.LOW,
          signal: s,
          schema: {
            type: Type.OBJECT,
            properties: {
              verdict: { type: Type.STRING },
              notes: { type: Type.STRING },
              missingItems: { type: Type.ARRAY, items: { type: Type.STRING } },
              memoryCandidateTitle: { type: Type.STRING },
              memoryCandidateContent: { type: Type.STRING },
            },
            required: [
              'verdict',
              'notes',
              'missingItems',
              'memoryCandidateTitle',
              'memoryCandidateContent',
            ],
          },
        }),
      );
    } catch (err) {
      if (isCancelled(err)) throw err;
      qaFailed = true;
      const message = describeError(err, traceId);
      console.error(`[trace ${traceId}] QA agent failed:`, err);
      qaResult = {
        verdict: 'needs_revision',
        notes: `Quality Assurance could not run: ${message}`,
        missingItems: [],
        memoryCandidateTitle: '',
        memoryCandidateContent: '',
      };
    }

    const missingItems = Array.isArray(qaResult.missingItems) ? qaResult.missingItems : [];
    const qaVerdict = qaFailed
      ? 'unverified'
      : qaResult.verdict === 'needs_revision'
        ? 'needs_revision'
        : 'passed';

    let finalReviewedOutputs = combinedRaw;
    if (qaVerdict === 'needs_revision' && missingItems.length > 0) {
      try {
        const correction = await guarded('Supervisor QA revision', 'supervisor', (s) =>
          generateText({
            prompt: `Original Prompt: ${prompt}\nCurrent Outputs:\n${combinedRaw}\n\nQA Identified Gaps:\n${missingItems.join('\n')}`,
            systemInstruction:
              'You are the Supervisor Agent addressing QA gaps before final report publication. Provide a concise supplemental resolution covering every missing item. Do not invent content for agents that failed.',
            signal: s,
          }),
        );
        finalReviewedOutputs += `\n\n### Supervisor QA Revision Supplement\n${correction}`;
      } catch (err) {
        if (isCancelled(err)) throw err;
        console.error(`[trace ${traceId}] QA revision failed:`, err);
        await emit(
          'agent_failed',
          'supervisor',
          `Supervisor QA revision failed: ${describeError(err, traceId)}`,
        );
      }
    }

    await db.insert(agentRuns).values({
      taskId,
      agentSlug: 'qa',
      agentName: 'Quality Assurance Agent',
      stepOrder: stepOrderCounter++,
      status: qaFailed ? 'failed' : 'completed',
      inputSummary: `Audited ${collectedOutputs.length} specialist runs.`,
      outputContent: `Verdict: ${qaVerdict.toUpperCase()}\n\n${qaResult.notes}${
        missingItems.length ? '\n\nFlagged Items:\n' + missingItems.map((m) => `- ${m}`).join('\n') : ''
      }`,
      structuredData: { verdict: qaVerdict, missingItems, traceId },
      durationMs: Date.now() - qaStart,
    });

    await emit(
      qaFailed ? 'agent_failed' : 'qa_completed',
      'qa',
      qaFailed
        ? 'Quality Assurance could not run; results are unverified.'
        : `Quality Assurance verification finished (${qaVerdict}).`,
      { verdict: qaVerdict },
    );

    throwIfCancelled();

    // Step 5: Report Generation Agent compiles final deliverable (critical)
    const reportStart = Date.now();
    await emit(
      'agent_started',
      'report',
      'Report Generation Agent compiling structured executive deliverable.',
    );

    const caveats = [
      failedAgents.length
        ? `The following agents FAILED and contributed no findings: ${failedAgents.join(', ')}. State this plainly in the report.`
        : '',
      qaFailed ? 'Quality Assurance did not run; state that findings are unverified.' : '',
    ]
      .filter(Boolean)
      .join('\n');

    let finalReport: string;
    try {
      finalReport = await guarded('Report Generation Agent', 'report', (s) =>
        generateText({
          prompt: `Original User Request:\n${prompt}\n\nExecution Strategy:\n${planResult.strategy}\n\nVerified Specialist Findings:\n${finalReviewedOutputs}\n\nQA Review Notes:\n${qaResult.notes}${caveats ? `\n\nExecution Caveats:\n${caveats}` : ''}`,
          systemInstruction: `You are the Report Generation Agent for AgentSphere AI.
Compile a polished, executive-ready Markdown report with:
1. Executive Summary
2. Key Findings & Quantitative Evidence
3. Technical / Analytical Breakdown
4. Recommended Next Actions
Keep all figures strictly faithful to the verified specialist outputs. Never fabricate findings for failed or skipped agents.`,
          thinkingLevel: ThinkingLevel.MEDIUM,
          signal: s,
        }),
      );
    } catch (err) {
      if (!isCancelled(err)) {
        await recordFailedRun(
          'report',
          'Report Generation Agent',
          stepOrderCounter++,
          'Synthesizing executive report artifact',
          err,
          reportStart,
        );
      }
      throw err;
    }

    await db.insert(agentRuns).values({
      taskId,
      agentSlug: 'report',
      agentName: 'Report Generation Agent',
      stepOrder: stepOrderCounter++,
      status: 'completed',
      inputSummary: 'Synthesizing executive report artifact',
      outputContent: finalReport,
      structuredData: { traceId },
      durationMs: Date.now() - reportStart,
    });

    const reportArtifactRows = await db
      .insert(artifacts)
      .values({
        workspaceId,
        taskId,
        name: `AgentSphere_Executive_Report_Task_${taskId}.md`,
        type: 'report_md',
        mimeType: 'text/markdown',
        content: finalReport,
        metadata: { qaVerdict, failedAgents },
      })
      .returning();

    if (forecastArtifactData) {
      const forecastData: ForecastResult = forecastArtifactData;
      const csvLines = [
        'Step,Period,Actual,Fitted,Forecast,Lower_95,Upper_95',
        ...forecastData.points.map((p) =>
          [
            p.step,
            p.label,
            p.actual ?? '',
            p.fitted ?? '',
            p.forecast ?? '',
            p.lowerBound ?? '',
            p.upperBound ?? '',
          ].join(','),
        ),
      ].join('\n');

      await db.insert(artifacts).values({
        workspaceId,
        taskId,
        name: `AgentSphere_Forecast_${forecastData.targetColumn}_Task_${taskId}.csv`,
        type: 'report_csv',
        mimeType: 'text/csv',
        content: csvLines,
        metadata: { targetColumn: forecastData.targetColumn },
      });
    }

    // Step 6: Controlled Human Approval Gate (for consequential action or memory commit)
    const approvalNeeded =
      planResult.requiresHumanApproval ||
      Boolean(qaResult.memoryCandidateTitle && qaResult.memoryCandidateContent);

    if (approvalNeeded) {
      const actionType = planResult.requiresHumanApproval
        ? planResult.approvalActionType || 'consequential_action'
        : 'commit_workspace_memory';
      const approvalTitle = planResult.requiresHumanApproval
        ? `Approve gated workflow action for Task #${taskId}`
        : `Commit insight to workspace memory: ${qaResult.memoryCandidateTitle}`;
      const approvalDesc = planResult.requiresHumanApproval
        ? planResult.approvalReason ||
          'Supervisor gated consequential execution pending explicit operator authorization.'
        : qaResult.memoryCandidateContent;

      await db.insert(approvals).values({
        workspaceId,
        taskId,
        agentSlug: planResult.requiresHumanApproval ? 'supervisor' : 'memory',
        actionType,
        title: approvalTitle,
        description: approvalDesc,
        payload: {
          memoryTitle: qaResult.memoryCandidateTitle,
          memoryContent: qaResult.memoryCandidateContent,
          reportArtifactId: reportArtifactRows[0]?.id,
        },
        status: 'pending',
      });

      await db.insert(toolExecutions).values({
        workspaceId,
        taskId,
        agentSlug: planResult.requiresHumanApproval ? 'supervisor' : 'memory',
        toolName: actionType,
        status: 'blocked_pending_approval',
        inputSummary: approvalTitle,
        outputSummary: 'Awaiting explicit human approval in Approvals queue.',
      });

      await emit('approval_required', 'supervisor', `Human approval requested: ${approvalTitle}`, {
        actionType,
      });
    }

    const finalStatus: 'awaiting_approval' | 'completed' = planResult.requiresHumanApproval
      ? 'awaiting_approval'
      : 'completed';

    const partialNote = failedAgents.length
      ? `\n\nPartial result: ${failedAgents.length} agent(s) failed (${failedAgents.join(', ')}).`
      : '';

    await db
      .update(tasks)
      .set({
        status: finalStatus,
        finalReport,
        qaVerdict,
        qaNotes: `${qaResult.notes}${partialNote}`,
        completedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));

    await emit(
      'task_completed',
      'supervisor',
      finalStatus === 'awaiting_approval'
        ? 'Workflow report compiled; consequential action awaits human approval.'
        : failedAgents.length
          ? `Workflow finished with ${failedAgents.length} failed agent(s); executive report generated from the remaining results.`
          : 'Multi-agent workflow completed and executive report generated.',
      { finalStatus, qaVerdict, failedAgents },
    );

    return { status: finalStatus, finalReport, qaVerdict, failedAgents, traceId };
  } catch (err) {
    if (isCancelled(err)) {
      await db
        .update(tasks)
        .set({ status: 'cancelled', qaNotes: 'Execution was cancelled.', completedAt: new Date() })
        .where(eq(tasks.id, taskId));
      await emit('task_cancelled', 'supervisor', 'Workflow execution was cancelled.');
      return { status: 'cancelled', failedAgents: [], traceId };
    }

    console.error(`[trace ${traceId}] task ${taskId} failed:`, err);
    const message = describeError(err, traceId);
    try {
      await db
        .update(tasks)
        .set({ status: 'failed', qaNotes: message, completedAt: new Date() })
        .where(eq(tasks.id, taskId));
      await emit('task_failed', 'supervisor', message);
    } catch (dbErr) {
      console.error(`[trace ${traceId}] could not record failure for task ${taskId}:`, dbErr);
    }
    throw err;
  }
}
