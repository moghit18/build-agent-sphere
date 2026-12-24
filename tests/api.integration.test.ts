import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, hasTestDb, resetDatabase } from './helpers/db.ts';
import { hangUntilAborted, installLlm } from './helpers/llm.ts';
import { api, startTestServer, type TestServer } from './helpers/server.ts';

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

// Only Firebase token verification is replaced: tokens map to fixed identities, anything else is rejected.
vi.mock('../src/lib/firebase-admin.ts', () => {
  const users: Record<string, { uid: string; email: string; name: string }> = {
    'token-alice': { uid: 'uid-alice', email: 'alice@example.com', name: 'Alice' },
    'token-alice-2': { uid: 'uid-alice', email: 'alice@example.com', name: 'Alice' },
    'token-bob': { uid: 'uid-bob', email: 'bob@example.com', name: 'Bob' },
  };
  return {
    adminAuth: {
      verifyIdToken: vi.fn(async (token: string) => {
        const u = users[token];
        if (!u) throw new Error('Firebase ID token has invalid signature');
        return u;
      }),
    },
  };
});

const A = 'token-alice';
const B = 'token-bob';

async function readSse(res: Response) {
  const text = await res.text();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((frame) => {
      const event = /^event: (.*)$/m.exec(frame)?.[1] ?? 'message';
      const data = JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? 'null');
      return { event, data };
    });
}

function stream(server: TestServer, token: string, wsId: number, body: unknown, signal?: AbortSignal) {
  return fetch(`${server.baseUrl}/api/workspaces/${wsId}/tasks/stream`, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!hasTestDb)('API: authentication, isolation and data integrity', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });
  beforeEach(async () => {
    await resetDatabase();
    installLlm();
  });
  afterAll(async () => {
    await server.close();
    await closeDatabase();
  });

  const boot = async (token: string) => (await api(server.baseUrl, token, 'GET', '/api/bootstrap')).json;

  describe('authentication', () => {
    it('registers a new user on first sign-in: user, 10 agents, default workspace and starter data', async () => {
      const r = await api(server.baseUrl, A, 'GET', '/api/bootstrap');
      expect(r.status).toBe(200);
      expect(r.json.user).toMatchObject({ uid: 'uid-alice', email: 'alice@example.com', displayName: 'Alice' });
      expect(r.json.agents).toHaveLength(10);
      expect(r.json.workspaces).toHaveLength(1);
      const ov = await api(server.baseUrl, A, 'GET', `/api/workspaces/${r.json.workspaces[0].id}/overview`);
      expect(ov.json.datasets).toHaveLength(1);
      expect(ov.json.documents).toHaveLength(1);
      expect(ov.json.memoryItems).toHaveLength(1);
    });

    it('login is idempotent and the session persists: same user, no duplicate data', async () => {
      const first = await boot(A);
      const second = await boot('token-alice-2'); // a refreshed token for the same Firebase uid
      expect(second.user.id).toBe(first.user.id);
      expect(second.workspaces).toHaveLength(1);
    });

    it('concurrent first-login requests create exactly one workspace (race condition fix)', async () => {
      const results = await Promise.all(Array.from({ length: 6 }, () => boot(A)));
      expect(new Set(results.map((r) => r.user.id)).size).toBe(1);
      const { db } = await import('../src/db/index.ts');
      const s = await import('../src/db/schema.ts');
      expect(await db.select().from(s.workspaces)).toHaveLength(1);
      expect(await db.select().from(s.datasets)).toHaveLength(1);
      expect(await db.select().from(s.documents)).toHaveLength(1);
      expect(await db.select().from(s.users)).toHaveLength(1);
    });

    it('rejects missing, malformed, empty and invalid/expired tokens with 401 and a clear message', async () => {
      const cases: [string, Record<string, string>][] = [
        ['no header', {}],
        ['wrong scheme', { Authorization: 'Basic abc' }],
        ['empty bearer', { Authorization: 'Bearer ' }],
        ['invalid token', { Authorization: 'Bearer forged.jwt.value' }],
      ];
      for (const [label, headers] of cases) {
        const res = await fetch(`${server.baseUrl}/api/bootstrap`, { headers });
        const json = await res.json();
        expect(res.status, label).toBe(401);
        expect(json.error, label).toMatch(/Unauthorized/);
      }
    });

    it('every data endpoint is protected (401 without a token)', async () => {
      const endpoints: [string, string][] = [
        ['GET', '/api/bootstrap'], ['GET', '/api/agents'], ['POST', '/api/workspaces'],
        ['GET', '/api/workspaces/1/overview'], ['POST', '/api/workspaces/1/tasks/stream'],
        ['GET', '/api/tasks/1'], ['POST', '/api/workspaces/1/documents'],
        ['POST', '/api/workspaces/1/documents/query'], ['POST', '/api/workspaces/1/datasets'],
        ['POST', '/api/datasets/1/forecast'], ['POST', '/api/approvals/1/decide'],
        ['POST', '/api/workspaces/1/memory'], ['DELETE', '/api/workspaces/1/memory/1'],
        ['GET', '/api/artifacts/1/download'], ['POST', '/api/workspaces/1/chat'], ['GET', '/api/workspaces/1/chat'],
      ];
      for (const [method, path] of endpoints) {
        const r = await api(server.baseUrl, null, method, path, method === 'POST' ? {} : undefined);
        expect(r.status, `${method} ${path}`).toBe(401);
      }
    });

    it('health endpoint is public and exposes no configuration', async () => {
      const r = await api(server.baseUrl, null, 'GET', '/api/health');
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ ok: true });
    });

    it('unknown API routes and malformed bodies return JSON errors, never HTML', async () => {
      await boot(A);
      const unknown = await api(server.baseUrl, A, 'GET', '/api/does-not-exist');
      expect(unknown.status).toBe(404);
      expect(unknown.json.error).toBeTruthy();

      const res = await fetch(`${server.baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${A}`, 'Content-Type': 'application/json' },
        body: '{ not json',
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    });

    it('sets security headers and hides the framework banner', async () => {
      const r = await api(server.baseUrl, null, 'GET', '/api/health');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('x-powered-by')).toBeNull();
    });
  });

  describe('cross-user isolation', () => {
    it('user B cannot read or modify anything in user A\'s workspace', async () => {
      const a = await boot(A);
      const b = await boot(B);
      const wsA = a.workspaces[0].id;

      // Alice creates one of everything (task via real streamed workflow).
      const sse = await readSse(await stream(server, A, wsA, { prompt: 'alice private task' }));
      const taskId = sse.find((e) => e.event === 'task_created')!.data.task.id as number;
      const mem = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsA}/memory`, { title: 'secret', content: 'alice only' });
      const memId = mem.json.memoryItem.id as number;
      const aliceOverview = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsA}/overview`)).json;
      const artifactId = aliceOverview.artifacts[0].id as number;
      const approvalId = aliceOverview.approvals[0].id as number;
      const datasetId = aliceOverview.datasets[0].id as number;

      const denied: [string, string, unknown?][] = [
        ['GET', `/api/workspaces/${wsA}/overview`],
        ['POST', `/api/workspaces/${wsA}/memory`, { title: 'x', content: 'y' }],
        ['DELETE', `/api/workspaces/${wsA}/memory/${memId}`],
        ['GET', `/api/tasks/${taskId}`],
        ['GET', `/api/artifacts/${artifactId}/download`],
        ['POST', `/api/approvals/${approvalId}/decide`, { decision: 'approved' }],
        ['POST', `/api/datasets/${datasetId}/forecast`, { targetColumn: 'x' }],
        ['POST', `/api/workspaces/${wsA}/documents`, { name: 'n', content: 'c' }],
        ['POST', `/api/workspaces/${wsA}/documents/query`, { question: 'q' }],
        ['POST', `/api/workspaces/${wsA}/datasets`, { name: 'n', csvText: 'a,b\n1,2' }],
        ['POST', `/api/workspaces/${wsA}/chat`, { message: 'hi' }],
        ['GET', `/api/workspaces/${wsA}/chat`],
      ];
      for (const [method, path, body] of denied) {
        const r = await api(server.baseUrl, B, method, path, body);
        expect([403, 404], `${method} ${path} -> ${r.status}`).toContain(r.status);
      }
      const streamRes = await stream(server, B, wsA, { prompt: 'sneaky' });
      expect(streamRes.status).toBe(404);

      // Nothing of Alice's changed, and Bob's own workspace contains none of her data.
      const after = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsA}/overview`)).json;
      expect(after.memoryItems.some((m: { id: number }) => m.id === memId)).toBe(true);
      expect(after.approvals.find((x: { id: number }) => x.id === approvalId).status).toBe('pending');
      expect(after.tasks).toHaveLength(1);

      const bobOverview = (await api(server.baseUrl, B, 'GET', `/api/workspaces/${b.workspaces[0].id}/overview`)).json;
      expect(bobOverview.tasks).toHaveLength(0);
      expect(bobOverview.artifacts).toHaveLength(0);
      expect(bobOverview.memoryItems.map((m: { title: string }) => m.title)).not.toContain('secret');
    });

    it('rejects invalid ids with a clean 4xx instead of a database error', async () => {
      await boot(A);
      for (const path of ['/api/tasks/abc', '/api/tasks/0', '/api/tasks/-5', '/api/artifacts/1e9999/download']) {
        const r = await api(server.baseUrl, A, 'GET', path);
        expect(r.status, path).toBe(400);
      }
      for (const id of ['abc', '-1', '0']) {
        const r = await api(server.baseUrl, A, 'GET', `/api/workspaces/${id}/overview`);
        expect(r.status, id).toBe(404);
      }
    });
  });

  describe('streamed workflows', () => {
    it('streams events and a terminal "done" event; task persisted as completed', async () => {
      const a = await boot(A);
      const res = await stream(server, A, a.workspaces[0].id, { prompt: 'run a workflow' });
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const events = await readSse(res);
      const names = events.map((e) => e.event);
      expect(names[0]).toBe('task_created');
      expect(names).toContain('workflow_event');
      expect(names.at(-1)).toBe('done');
      expect(events.at(-1)!.data.status).toBe('completed');
      expect(events[0].data.traceId).toBeTruthy();
      const task = (await api(server.baseUrl, A, 'GET', `/api/tasks/${events[0].data.task.id}`)).json;
      expect(task.task.status).toBe('completed');
      expect(task.task.title).toBe('Scripted Task Title'); // AI title applied after insert
    });

    it('reports workflow failure as an "error" event and a failed task (never a silent success)', async () => {
      installLlm({ planner: () => { throw new Error('API_KEY_INVALID'); } });
      const a = await boot(A);
      const events = await readSse(await stream(server, A, a.workspaces[0].id, { prompt: 'doomed' }));
      expect(events.at(-1)!.event).toBe('error');
      expect(events.at(-1)!.data.error).toMatch(/authentication failed/i);
      const taskId = events[0].data.task.id;
      expect((await api(server.baseUrl, A, 'GET', `/api/tasks/${taskId}`)).json.task.status).toBe('failed');
    });

    it('client disconnect cancels the running workflow on the server', async () => {
      installLlm({ research: (p) => hangUntilAborted(p.signal) });
      const a = await boot(A);
      const ctl = new AbortController();
      const res = await stream(server, A, a.workspaces[0].id, { prompt: 'long running' }, ctl.signal);
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let seen = '';
      while (!seen.includes('"agentSlug":"research"') || !seen.includes('agent_started')) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += dec.decode(value);
        if (/agent_started[\s\S]*"agentSlug":"research"/.test(seen)) break;
      }
      const taskId = JSON.parse(/event: task_created\ndata: (.*)\n/.exec(seen)![1]).task.id;
      ctl.abort();

      const { db } = await import('../src/db/index.ts');
      const s = await import('../src/db/schema.ts');
      let status = '';
      for (let i = 0; i < 50 && status !== 'cancelled'; i++) {
        await new Promise((r) => setTimeout(r, 100));
        status = (await db.select().from(s.tasks).where(eq(s.tasks.id, taskId)))[0].status;
      }
      expect(status).toBe('cancelled');
    });

    it('prevents duplicate execution of an identical in-flight task (409)', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const { db } = await import('../src/db/index.ts');
      const s = await import('../src/db/schema.ts');
      await db.insert(s.tasks).values({ workspaceId: wsId, userId: a.user.id, title: 't', prompt: 'same prompt', status: 'running' });
      const dup = await stream(server, A, wsId, { prompt: 'same prompt' });
      expect(dup.status).toBe(409);
      expect((await dup.json()).error).toMatch(/already running/);
      // A different prompt is fine.
      expect((await stream(server, A, wsId, { prompt: 'different prompt' })).status).toBe(200);
    });

    it('validates input: empty and oversized prompts', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      expect((await stream(server, A, wsId, { prompt: '   ' })).status).toBe(400);
      expect((await stream(server, A, wsId, { prompt: 'x'.repeat(20_001) })).status).toBe(413);
    });

    it('recovers tasks stuck in an active state after a dead worker, leaving fresh ones alone', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const { db } = await import('../src/db/index.ts');
      const s = await import('../src/db/schema.ts');
      const old = new Date(Date.now() - 60 * 60_000);
      await db.insert(s.tasks).values([
        { workspaceId: wsId, userId: a.user.id, title: 'stuck', prompt: 'p1', status: 'running', createdAt: old },
        { workspaceId: wsId, userId: a.user.id, title: 'fresh', prompt: 'p2', status: 'running' },
        { workspaceId: wsId, userId: a.user.id, title: 'done', prompt: 'p3', status: 'completed', createdAt: old },
      ]);
      const ov = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/overview`)).json;
      const by = Object.fromEntries(ov.tasks.map((t: { title: string; status: string }) => [t.title, t.status]));
      expect(by).toMatchObject({ stuck: 'failed', fresh: 'running', done: 'completed' });
      expect(ov.tasks.find((t: { title: string }) => t.title === 'stuck').qaNotes).toMatch(/interrupted/);
    });
  });

  describe('approvals and memory', () => {
    async function runToApproval() {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      await readSse(await stream(server, A, wsId, { prompt: 'produce an insight' }));
      const ov = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/overview`)).json;
      return { wsId, approval: ov.approvals[0], ov };
    }

    it('approving commits the insight to memory exactly once; replays are rejected with 409', async () => {
      const { wsId, approval, ov } = await runToApproval();
      expect(approval.status).toBe('pending');
      const before = ov.memoryItems.length;

      const first = await api(server.baseUrl, A, 'POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved', note: 'ok' });
      expect(first.status).toBe(200);
      expect(first.json.approval).toMatchObject({ status: 'approved', decidedBy: 'alice@example.com' });

      const replay = await api(server.baseUrl, A, 'POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved' });
      expect(replay.status).toBe(409);
      const flip = await api(server.baseUrl, A, 'POST', `/api/approvals/${approval.id}/decide`, { decision: 'rejected' });
      expect(flip.status).toBe(409);

      const after = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/overview`)).json;
      expect(after.memoryItems).toHaveLength(before + 1);
      expect(after.memoryItems.some((m: { title: string }) => m.title === 'Market insight')).toBe(true);
      expect(after.approvals[0].status).toBe('approved');
    });

    it('concurrent double-approval only executes once', async () => {
      const { wsId, approval, ov } = await runToApproval();
      const before = ov.memoryItems.length;
      const results = await Promise.all(
        Array.from({ length: 5 }, () => api(server.baseUrl, A, 'POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved' })),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(4);
      const after = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/overview`)).json;
      expect(after.memoryItems).toHaveLength(before + 1);
    });

    it('rejecting stores no memory', async () => {
      const { wsId, approval, ov } = await runToApproval();
      const r = await api(server.baseUrl, A, 'POST', `/api/approvals/${approval.id}/decide`, { decision: 'rejected' });
      expect(r.json.approval.status).toBe('rejected');
      const after = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/overview`)).json;
      expect(after.memoryItems).toHaveLength(ov.memoryItems.length);
    });

    it('manual memory add/delete persists and is scoped to the workspace', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const add = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/memory`, { title: 'T', content: 'C' });
      expect(add.status).toBe(201);
      expect(await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/memory`, { title: '', content: 'C' }).then((r) => r.status)).toBe(400);
      const del = await api(server.baseUrl, A, 'DELETE', `/api/workspaces/${wsId}/memory/${add.json.memoryItem.id}`);
      expect(del.status).toBe(200);
      const ov = (await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/overview`)).json;
      expect(ov.memoryItems.some((m: { title: string }) => m.title === 'T')).toBe(false);
    });
  });

  describe('documents, datasets, errors', () => {
    it('indexes a document with its chunks atomically and answers RAG queries with citations', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const up = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/documents`, { name: 'policy.md', content: 'Refunds take 5 days.\n\nShipping is free over $50.' });
      expect(up.status).toBe(201);
      const q = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/documents/query`, { question: 'How long do refunds take?' });
      expect(q.status).toBe(200);
      expect(q.json.citations.length).toBeGreaterThan(0);
      expect(q.json.answer).toBeTruthy();
    });

    it('does not leave a half-indexed document when embedding returns an incomplete result', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const gemini = await import('../src/server/gemini.ts');
      vi.mocked(gemini.embedTexts).mockResolvedValue([]);
      const up = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/documents`, { name: 'broken.md', content: 'some text' });
      expect(up.status).toBe(500);
      expect(up.json.error).toMatch(/incomplete|Embedding/);
      const { db } = await import('../src/db/index.ts');
      const s = await import('../src/db/schema.ts');
      const docs = await db.select().from(s.documents);
      expect(docs.some((d) => d.name === 'broken.md')).toBe(false);
    });

    it('rejects oversized documents with 413', async () => {
      const a = await boot(A);
      const r = await api(server.baseUrl, A, 'POST', `/api/workspaces/${a.workspaces[0].id}/documents`, { name: 'big', content: 'x'.repeat(1_000_001) });
      expect(r.status).toBe(413);
    });

    it('profiles an uploaded CSV, runs a forecast, and returns validation errors as 400 messages', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const csv = 'month,sales\nJan,10\nFeb,12\nMar,15\nApr,17\nMay,21';
      const up = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/datasets`, { name: 'sales.csv', csvText: csv });
      expect(up.status).toBe(201);
      expect(up.json.dataset.rowCount).toBe(5);
      const fc = await api(server.baseUrl, A, 'POST', `/api/datasets/${up.json.dataset.id}/forecast`, { targetColumn: 'sales', horizon: 3 });
      expect(fc.status).toBe(200);
      expect(fc.json.forecast.metrics.rSquared).toBeGreaterThan(0.9);

      const bad = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/datasets`, { name: 'bad.csv', csvText: 'only,header' });
      expect(bad.status).toBe(400);
      expect(bad.json.error).toMatch(/header row/);
      const badCol = await api(server.baseUrl, A, 'POST', `/api/datasets/${up.json.dataset.id}/forecast`, { targetColumn: 'month' });
      expect(badCol.status).toBe(400);
      expect(badCol.json.error).toMatch(/at least 3 numeric observations/);
    });

    it('internal database errors never leak details to the client (only a reference id)', async () => {
      const a = await boot(A);
      // A NUL byte is rejected by PostgreSQL, producing a genuine driver error.
      const r = await api(server.baseUrl, A, 'POST', `/api/workspaces/${a.workspaces[0].id}/memory`, { title: 'bad\u0000title', content: 'c' });
      expect(r.status).toBe(500);
      expect(r.json.error).toMatch(/internal error occurred \(ref: [0-9a-f]{8}\)/);
      expect(JSON.stringify(r.json)).not.toMatch(/invalid byte|insert into|memory_items|postgres/i);
    });

    it('chat persists conversation history per workspace', async () => {
      const a = await boot(A);
      const wsId = a.workspaces[0].id;
      const send = await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/chat`, { message: 'hello supervisor' });
      expect(send.status).toBe(200);
      const hist = await api(server.baseUrl, A, 'GET', `/api/workspaces/${wsId}/chat`);
      expect(hist.json.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
      expect(await api(server.baseUrl, A, 'POST', `/api/workspaces/${wsId}/chat`, { message: '' }).then((r) => r.status)).toBe(400);
    });
  });
});
