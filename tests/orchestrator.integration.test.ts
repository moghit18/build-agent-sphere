import { and, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeDatabase,
  hasTestDb,
  resetDatabase,
} from './helpers/db.ts';
import { defaultPlan, defaultQa, hangUntilAborted, installLlm } from './helpers/llm.ts';

vi.mock('../src/server/gemini.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/gemini.ts')>();
  return {
    ...actual,
    generateText: vi.fn(),
    generateStructuredJSON: vi.fn(),
    researchWithSearch: vi.fn(),
    embedTexts: vi.fn(),
  };
});

const FAST = { timeoutMs: 5000, maxRetries: 2, retryBaseDelayMs: 1 };

async function setup(prompt = 'Analyze the market and write a module') {
  const { db } = await import('../src/db/index.ts');
  const { tasks } = await import('../src/db/schema.ts');
  const { ensureSystemSeed } = await import('../src/server/agents-catalog.ts');
  const seed = await ensureSystemSeed({ uid: 'u1', email: 'u1@example.com', displayName: 'U1' });
  const ws = seed.workspaces[0];
  const [task] = await db
    .insert(tasks)
    .values({ workspaceId: ws.id, userId: seed.user.id, title: 't', prompt, status: 'queued' })
    .returning();
  return { ws, task, prompt, db };
}

async function run(
  ctx: Awaited<ReturnType<typeof setup>>,
  extra: Partial<Parameters<typeof import('../src/server/orchestrator.ts').runMultiAgentTask>[0]> = {},
) {
  const { runMultiAgentTask } = await import('../src/server/orchestrator.ts');
  const events: { type: string; agentSlug: string; message: string; data?: Record<string, unknown> }[] = [];
  const promise = runMultiAgentTask({
    taskId: ctx.task.id,
    workspaceId: ctx.ws.id,
    prompt: ctx.prompt,
    config: FAST,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { promise, events };
}

async function snapshot(ctx: Awaited<ReturnType<typeof setup>>) {
  const s = await import('../src/db/schema.ts');
  const { db, task } = ctx;
  const [t] = await db.select().from(s.tasks).where(eq(s.tasks.id, task.id));
  return {
    task: t,
    runs: await db.select().from(s.agentRuns).where(eq(s.agentRuns.taskId, task.id)).orderBy(s.agentRuns.stepOrder),
    events: await db.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, task.id)).orderBy(s.taskEvents.id),
    artifacts: await db.select().from(s.artifacts).where(eq(s.artifacts.taskId, task.id)),
    approvals: await db.select().from(s.approvals).where(eq(s.approvals.taskId, task.id)),
    tools: await db.select().from(s.toolExecutions).where(eq(s.toolExecutions.taskId, task.id)),
    plans: await db.select().from(s.taskPlans).where(eq(s.taskPlans.taskId, task.id)),
  };
}

describe.skipIf(!hasTestDb)('agent orchestration (real DB, scripted LLM)', () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await closeDatabase();
  });

  it('multi-agent execution: plan -> specialists -> QA -> report, with correct final state', async () => {
    installLlm();
    const ctx = await setup();
    const { promise, events } = await run(ctx);
    const result = await promise;
    const snap = await snapshot(ctx);

    expect(result.status).toBe('completed');
    expect(result.failedAgents).toEqual([]);
    expect(snap.task.status).toBe('completed');
    expect(snap.task.finalReport).toContain('Executive Report');
    expect(snap.task.qaVerdict).toBe('passed');
    expect(snap.task.completedAt).not.toBeNull();

    // Every agent produced a persisted run, in order, with real outputs.
    expect(snap.runs.map((r) => r.agentSlug)).toEqual(['memory', 'planner', 'research', 'coding', 'qa', 'report']);
    expect(snap.runs.every((r) => r.status === 'completed')).toBe(true);
    expect(snap.runs.find((r) => r.agentSlug === 'research')!.outputContent).toContain('Research findings');
    expect(snap.plans).toHaveLength(1);

    // Artifacts: generated code + executive report.
    expect(snap.artifacts.map((a) => a.type).sort()).toEqual(['code', 'report_md']);

    // Tools were actually recorded.
    expect(snap.tools.map((t) => t.toolName)).toEqual(
      expect.arrayContaining(['google_search_grounding', 'sandboxed_code_generator']),
    );

    // Streamed events and persisted events agree, and share one trace id.
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['supervisor_started', 'plan_created', 'task_completed']));
    const traceIds = new Set(snap.events.map((e) => (e.metadata as { traceId?: string }).traceId));
    expect(traceIds.size).toBe(1);
    expect([...traceIds][0]).toBe(result.traceId);
  });

  it('agent communication: later agents receive earlier agents\' outputs as context', async () => {
    const { calls } = installLlm();
    const ctx = await setup();
    await (await run(ctx)).promise;
    const coding = calls.find((c) => c.kind === 'coding')!;
    expect(coding.prompt).toContain('Findings from earlier agents');
    expect(coding.prompt).toContain('Research findings: market grows 12% annually.');
  });

  it('single-agent execution works', async () => {
    installLlm({
      planner: () => ({
        ...defaultPlan,
        steps: [defaultPlan.steps[0]],
      }),
    });
    const ctx = await setup();
    const result = await (await run(ctx)).promise;
    const snap = await snapshot(ctx);
    expect(result.status).toBe('completed');
    expect(snap.runs.map((r) => r.agentSlug)).toEqual(['memory', 'planner', 'research', 'qa', 'report']);
  });

  it('falls back to a research step when the planner returns no valid agents', async () => {
    installLlm({
      planner: () => ({ ...defaultPlan, steps: [{ ...defaultPlan.steps[0], agentSlug: 'not_a_real_agent' }] }),
    });
    const ctx = await setup();
    await (await run(ctx)).promise;
    const snap = await snapshot(ctx);
    expect(snap.plans[0].steps.map((s) => s.agentSlug)).toEqual(['research']);
    expect(snap.task.status).toBe('completed');
  });

  it('retries transient failures and succeeds, recording each retry', async () => {
    let attempts = 0;
    installLlm({
      research: () => {
        attempts++;
        if (attempts <= 2) throw new Error('503 UNAVAILABLE: model overloaded');
        return 'Research after retries';
      },
    });
    const ctx = await setup();
    const { promise, events } = await run(ctx);
    const result = await promise;
    const snap = await snapshot(ctx);

    expect(attempts).toBe(3);
    expect(events.filter((e) => e.type === 'agent_retry')).toHaveLength(2);
    expect(result.failedAgents).toEqual([]);
    expect(snap.runs.find((r) => r.agentSlug === 'research')!.outputContent).toBe(
      'Research after retries\n\nSupporting Web Sources:\n- [Example Source](https://example.com/a)',
    );
  });

  it('retry limit is configurable and exhausting it isolates the failure to that agent', async () => {
    let attempts = 0;
    installLlm({
      research: () => {
        attempts++;
        throw new Error('503 UNAVAILABLE');
      },
    });
    const ctx = await setup();
    const result = await (await run(ctx, { config: { ...FAST, maxRetries: 1 } })).promise;
    const snap = await snapshot(ctx);

    expect(attempts).toBe(2); // 1 attempt + 1 retry
    expect(result.status).toBe('completed'); // coding agent still ran
    expect(result.failedAgents).toEqual(['Research Agent']);
    const research = snap.runs.find((r) => r.agentSlug === 'research')!;
    expect(research.status).toBe('failed');
    expect(research.outputContent).toMatch(/Agent failed/);
    expect(snap.runs.find((r) => r.agentSlug === 'coding')!.status).toBe('completed');
    expect(snap.task.qaNotes).toMatch(/Partial result: 1 agent\(s\) failed/);
  });

  it('non-retryable errors are not retried', async () => {
    let attempts = 0;
    installLlm({
      research: () => {
        attempts++;
        throw new Error('400 INVALID_ARGUMENT');
      },
    });
    const ctx = await setup();
    await (await run(ctx)).promise;
    expect(attempts).toBe(1);
  });

  it('a failed agent is reported honestly, never replaced by fabricated output', async () => {
    const { calls } = installLlm({
      research: () => {
        throw new Error('400 INVALID_ARGUMENT');
      },
    });
    const ctx = await setup();
    await (await run(ctx)).promise;
    const report = calls.find((c) => c.kind === 'report')!;
    expect(report.prompt).toContain('AGENT FAILED');
    expect(report.prompt).toContain('Research Agent');
    const snap = await snapshot(ctx);
    expect(snap.events.some((e) => e.eventType === 'agent_failed' && e.agentSlug === 'research')).toBe(true);
  });

  it('execution timeout: a hung agent is cut off even if it ignores the abort signal', async () => {
    installLlm({ research: () => new Promise(() => {}) });
    const ctx = await setup();
    const started = Date.now();
    const result = await (await run(ctx, { config: { timeoutMs: 60, maxRetries: 0, retryBaseDelayMs: 1 } })).promise;
    const snap = await snapshot(ctx);

    expect(Date.now() - started).toBeLessThan(4000);
    expect(result.failedAgents).toEqual(['Research Agent']);
    const research = snap.runs.find((r) => r.agentSlug === 'research')!;
    expect(research.status).toBe('failed');
    expect(research.outputContent).toMatch(/timed out/i);
  });

  it('all specialists failing marks the task failed with a meaningful error (no fake success)', async () => {
    installLlm({
      research: () => { throw new Error('400 INVALID_ARGUMENT'); },
      coding: () => { throw new Error('400 INVALID_ARGUMENT'); },
    });
    const ctx = await setup();
    const { promise, events } = await run(ctx);
    await expect(promise).rejects.toThrow(/All specialist agents failed/);
    const snap = await snapshot(ctx);

    expect(snap.task.status).toBe('failed');
    expect(snap.task.qaNotes).toMatch(/All specialist agents failed/);
    expect(snap.artifacts.filter((a) => a.type === 'report_md')).toHaveLength(0);
    expect(snap.runs.filter((r) => r.status === 'failed')).toHaveLength(2);
    expect(events.some((e) => e.type === 'task_failed')).toBe(true);
  });

  it('planner failure fails the task, records the failed run and does not leak raw errors', async () => {
    installLlm({ planner: () => { throw new Error('API_KEY_INVALID'); } });
    const ctx = await setup();
    await expect((await run(ctx)).promise).rejects.toThrow('API_KEY_INVALID');
    const snap = await snapshot(ctx);
    expect(snap.task.status).toBe('failed');
    expect(snap.task.qaNotes).toMatch(/authentication failed/i);
    expect(snap.runs.find((r) => r.agentSlug === 'planner')!.status).toBe('failed');
    expect(snap.runs.some((r) => r.agentSlug === 'research')).toBe(false); // nothing ran after a failed plan
  });

  it('internal (database-like) errors are stored without sensitive detail', async () => {
    installLlm({ research: () => 'ok', coding: () => 'ok', qa: () => defaultQa, report: () => {
      throw new Error('connect ECONNREFUSED 10.1.2.3:5432 user=admin password=s3cret');
    } });
    const ctx = await setup();
    await expect((await run(ctx)).promise).rejects.toBeDefined();
    const snap = await snapshot(ctx);
    expect(snap.task.status).toBe('failed');
    expect(snap.task.qaNotes).not.toContain('s3cret');
    expect(snap.task.qaNotes).not.toContain('10.1.2.3');
    expect(JSON.stringify(snap.runs)).not.toContain('s3cret');
    expect(JSON.stringify(snap.events)).not.toContain('s3cret');
  });

  it('QA failure degrades to "unverified" but still delivers a report', async () => {
    const { calls } = installLlm({ qa: () => { throw new Error('400 INVALID_ARGUMENT'); } });
    const ctx = await setup();
    const result = await (await run(ctx)).promise;
    const snap = await snapshot(ctx);
    expect(result.status).toBe('completed');
    expect(snap.task.qaVerdict).toBe('unverified');
    expect(snap.runs.find((r) => r.agentSlug === 'qa')!.status).toBe('failed');
    expect(calls.find((c) => c.kind === 'report')!.prompt).toMatch(/unverified/i);
    expect(snap.approvals).toHaveLength(0); // no memory candidate without a QA result
  });

  it('QA needs_revision triggers a supervisor revision that feeds the final report', async () => {
    const { calls } = installLlm({
      qa: () => ({ ...defaultQa, verdict: 'needs_revision', missingItems: ['pricing data'] }),
      revision: () => 'REVISION-SUPPLEMENT-TEXT',
    });
    const ctx = await setup();
    await (await run(ctx)).promise;
    expect(calls.some((c) => c.kind === 'revision')).toBe(true);
    expect(calls.find((c) => c.kind === 'report')!.prompt).toContain('REVISION-SUPPLEMENT-TEXT');
    expect((await snapshot(ctx)).task.qaVerdict).toBe('needs_revision');
  });

  it('human approval gate: consequential plans end awaiting_approval with a pending approval', async () => {
    installLlm({
      planner: () => ({
        ...defaultPlan,
        requiresHumanApproval: true,
        approvalReason: 'Sends external email',
        approvalActionType: 'send_email',
      }),
    });
    const ctx = await setup();
    const result = await (await run(ctx)).promise;
    const snap = await snapshot(ctx);
    expect(result.status).toBe('awaiting_approval');
    expect(snap.task.status).toBe('awaiting_approval');
    expect(snap.approvals).toHaveLength(1);
    expect(snap.approvals[0]).toMatchObject({ status: 'pending', actionType: 'send_email' });
    expect(snap.tools.find((t) => t.toolName === 'send_email')!.status).toBe('blocked_pending_approval');
  });

  it('cancellation: aborting mid-agent stops the workflow and marks the task cancelled', async () => {
    const controller = new AbortController();
    installLlm({
      research: (p) => {
        setTimeout(() => controller.abort(), 20);
        return hangUntilAborted(p.signal);
      },
    });
    const ctx = await setup();
    const { promise, events } = await run(ctx, { signal: controller.signal });
    const result = await promise;
    const snap = await snapshot(ctx);

    expect(result.status).toBe('cancelled');
    expect(snap.task.status).toBe('cancelled');
    expect(events.some((e) => e.type === 'task_cancelled')).toBe(true);
    expect(snap.runs.some((r) => r.agentSlug === 'coding')).toBe(false); // later agents never ran
    expect(snap.artifacts.filter((a) => a.type === 'report_md')).toHaveLength(0);
  });

  it('cancellation before start does no work', async () => {
    const controller = new AbortController();
    controller.abort();
    const { calls } = installLlm();
    const ctx = await setup();
    const result = await (await run(ctx, { signal: controller.signal })).promise;
    expect(result.status).toBe('cancelled');
    expect(calls).toHaveLength(0);
  });

  it('data + ML agents run real analytics on the workspace dataset and emit a forecast CSV', async () => {
    installLlm({
      planner: () => ({
        ...defaultPlan,
        steps: [
          { stepNumber: 1, title: 'Profile data', agentSlug: 'data_analyst', priority: 'high', dependsOn: [], rationale: '' },
          { stepNumber: 2, title: 'Forecast', agentSlug: 'machine_learning', priority: 'high', dependsOn: [1], rationale: '' },
        ],
      }),
    });
    const ctx = await setup('Forecast the trend');
    const result = await (await run(ctx)).promise;
    const snap = await snapshot(ctx);

    expect(result.status).toBe('completed');
    expect(snap.tools.map((t) => t.toolName)).toEqual(
      expect.arrayContaining(['exploratory_data_profiler', 'time_series_forecaster']),
    );
    const csv = snap.artifacts.find((a) => a.type === 'report_csv');
    expect(csv?.content.split('\n')[0]).toBe('Step,Period,Actual,Fitted,Forecast,Lower_95,Upper_95');
    const mlRun = snap.runs.find((r) => r.agentSlug === 'machine_learning')!;
    expect((mlRun.structuredData as { forecast?: { metrics?: unknown } }).forecast?.metrics).toBeDefined();
  });

  it('data agent with no dataset is reported as skipped, not as a fake success', async () => {
    installLlm({
      planner: () => ({
        ...defaultPlan,
        steps: [
          { stepNumber: 1, title: 'Profile data', agentSlug: 'data_analyst', priority: 'high', dependsOn: [], rationale: '' },
          { stepNumber: 2, title: 'Research', agentSlug: 'research', priority: 'high', dependsOn: [], rationale: '' },
        ],
      }),
    });
    const ctx = await setup();
    const s = await import('../src/db/schema.ts');
    await ctx.db.delete(s.datasets).where(eq(s.datasets.workspaceId, ctx.ws.id));
    await (await run(ctx)).promise;
    const snap = await snapshot(ctx);
    const data = snap.runs.find((r) => r.agentSlug === 'data_analyst')!;
    expect(data.status).toBe('skipped');
    expect(data.outputContent).toMatch(/Skipped/);
    expect(snap.tools.some((t) => t.toolName === 'exploratory_data_profiler')).toBe(false);
  });

  it('workspace memory is retrieved by the memory agent and fed to the planner', async () => {
    const { calls } = installLlm();
    const ctx = await setup();
    await (await run(ctx)).promise; // starter memory item is seeded with the workspace
    const snap = await snapshot(ctx);
    const memoryRun = snap.runs.find((r) => r.agentSlug === 'memory')!;
    expect(memoryRun.outputContent).toContain('Q4 Net Retention & Cost Efficiency Benchmark');
    expect(calls.find((c) => c.kind === 'planner')!.prompt).toContain('Q4 Net Retention');
  });

  it('embedding outage degrades retrieval visibly instead of failing or hiding it', async () => {
    installLlm();
    const gemini = await import('../src/server/gemini.ts');
    vi.mocked(gemini.embedTexts).mockRejectedValue(new Error('400 INVALID_ARGUMENT'));
    const ctx = await setup();
    const result = await (await run(ctx)).promise;
    const memoryRun = (await snapshot(ctx)).runs.find((r) => r.agentSlug === 'memory')!;
    expect(result.status).toBe('completed');
    expect(memoryRun.outputContent).toMatch(/semantic ranking was unavailable/);
    expect((memoryRun.structuredData as { embeddingAvailable: boolean }).embeddingAvailable).toBe(false);
  });

  it('stored state is isolated per task: two runs do not mix runs or artifacts', async () => {
    installLlm();
    const a = await setup('first task');
    const s = await import('../src/db/schema.ts');
    const [second] = await a.db
      .insert(s.tasks)
      .values({ workspaceId: a.ws.id, userId: a.task.userId, title: 't2', prompt: 'second task', status: 'queued' })
      .returning();
    await (await run(a)).promise;
    await (await run({ ...a, task: second, prompt: 'second task' })).promise;

    const runsA = await a.db.select().from(s.agentRuns).where(eq(s.agentRuns.taskId, a.task.id));
    const runsB = await a.db.select().from(s.agentRuns).where(eq(s.agentRuns.taskId, second.id));
    expect(runsA).toHaveLength(6);
    expect(runsB).toHaveLength(6);
    const reports = await a.db
      .select()
      .from(s.artifacts)
      .where(and(eq(s.artifacts.workspaceId, a.ws.id), eq(s.artifacts.type, 'report_md')));
    expect(reports.map((r) => r.taskId).sort()).toEqual([a.task.id, second.id].sort());
  });
});
