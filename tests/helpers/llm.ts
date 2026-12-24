import { vi } from 'vitest';
import * as gemini from '../../src/server/gemini.ts';

type Params = { prompt: string; systemInstruction: string; signal?: AbortSignal };
export type Handler = (p: Params) => unknown | Promise<unknown>;
export type AgentKind =
  | 'title'
  | 'planner'
  | 'qa'
  | 'revision'
  | 'research'
  | 'report'
  | 'coding'
  | 'data'
  | 'ml'
  | 'doc'
  | 'chat'
  | 'other';

export function kindOf(systemInstruction: string): AgentKind {
  const s = systemInstruction;
  if (s.includes('Planner Agent')) return 'planner';
  if (s.includes('Quality Assurance Agent')) return 'qa';
  if (s.includes('addressing QA gaps')) return 'revision';
  if (s.includes('Report Generation Agent')) return 'report';
  if (s.includes('Coding Agent')) return 'coding';
  if (s.includes('Data Analyst Agent')) return 'data';
  if (s.includes('Machine Learning Agent')) return 'ml';
  if (s.includes('Document Intelligence Agent')) return 'doc';
  if (s.includes('Research Agent')) return 'research';
  if (s.includes('enterprise task title')) return 'title';
  if (s.includes('Supervisor Agent of AgentSphere')) return 'chat';
  return 'other';
}

export const defaultPlan = {
  strategy: 'Research then implement.',
  requiresHumanApproval: false,
  approvalReason: '',
  approvalActionType: '',
  steps: [
    { stepNumber: 1, title: 'Research the market', agentSlug: 'research', priority: 'high', dependsOn: [], rationale: 'Need facts' },
    { stepNumber: 2, title: 'Write the module', agentSlug: 'coding', priority: 'medium', dependsOn: [1], rationale: 'Implement' },
  ],
};

export const defaultQa = {
  verdict: 'passed',
  notes: 'All outputs consistent.',
  missingItems: [] as string[],
  memoryCandidateTitle: 'Market insight',
  memoryCandidateContent: 'Market grows 12% annually.',
};

/** Deterministic fake embedding so retrieval ranking is testable without a network. */
export function fakeEmbedding(text: string): number[] {
  const v = new Array(8).fill(0);
  for (let i = 0; i < text.length; i++) v[i % 8] += text.charCodeAt(i) % 31;
  return v;
}

/**
 * Replaces the Gemini network calls (and only those) with scripted behaviour. The orchestrator,
 * routes and database code under test are the real implementations.
 */
export function installLlm(overrides: Partial<Record<AgentKind, Handler>> = {}) {
  const calls: { kind: AgentKind; prompt: string }[] = [];

  const dispatch = async (p: Params) => {
    const kind = kindOf(p.systemInstruction);
    calls.push({ kind, prompt: p.prompt });
    const custom = overrides[kind];
    if (custom) return custom(p);
    switch (kind) {
      case 'title':
        return { title: 'Scripted Task Title' };
      case 'planner':
        return defaultPlan;
      case 'qa':
        return defaultQa;
      case 'research':
        return 'Research findings: market grows 12% annually.';
      case 'coding':
        return 'export const module = () => 42;';
      case 'report':
        return '# Executive Report\n\nAll findings verified.';
      default:
        return `Output of ${kind} agent.`;
    }
  };

  vi.mocked(gemini.generateStructuredJSON).mockImplementation(((p: Params) => dispatch(p)) as never);
  vi.mocked(gemini.generateText).mockImplementation((async (p: Params) => dispatch(p)) as never);
  vi.mocked(gemini.researchWithSearch).mockImplementation((async (p: Params) => {
    const out = await dispatch(p);
    if (typeof out === 'string') {
      return { text: out, sources: [{ title: 'Example Source', uri: 'https://example.com/a' }] };
    }
    return out;
  }) as never);
  vi.mocked(gemini.embedTexts).mockImplementation((async (texts: string[]) =>
    texts.map(fakeEmbedding)) as never);

  return { calls };
}

/** A promise that never settles on its own but rejects when the signal aborts (like a real HTTP call). */
export function hangUntilAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true });
  });
}
