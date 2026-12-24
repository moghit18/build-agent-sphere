import { describe, expect, it } from 'vitest';
import { buildPriorContext, pickTargetColumn, sanitizePlanSteps } from '../src/server/orchestrator.ts';
import { describeError } from '../src/server/gemini.ts';
import { UserFacingError } from '../src/server/resilience.ts';
import type { PlanStep } from '../src/db/schema.ts';

describe('sanitizePlanSteps', () => {
  it('drops unknown agents and renumbers dependencies consistently', () => {
    const steps = sanitizePlanSteps([
      { stepNumber: 1, title: 'A', agentSlug: 'research', priority: 'high', dependsOn: [], rationale: 'r' },
      { stepNumber: 2, title: 'Bogus', agentSlug: 'hacker', priority: 'high', dependsOn: [1], rationale: 'r' },
      { stepNumber: 3, title: 'C', agentSlug: 'coding', priority: 'weird', dependsOn: [2, 1], rationale: 'r' },
    ]);
    expect(steps.map((s) => [s.stepNumber, s.agentSlug])).toEqual([
      [1, 'research'],
      [2, 'coding'],
    ]);
    // Dependency on the dropped step 2 disappears; dependency on step 1 is kept.
    expect(steps[1].dependsOn).toEqual([1]);
    expect(steps[1].priority).toBe('medium'); // invalid priority normalised
  });

  it('rejects forward and self dependencies and tolerates malformed input', () => {
    const steps = sanitizePlanSteps([
      { stepNumber: 1, title: 'A', agentSlug: 'research', priority: 'low', dependsOn: [1, 2], rationale: '' },
      { stepNumber: 2, title: 'B', agentSlug: 'coding', priority: 'low', dependsOn: [], rationale: '' },
    ]);
    expect(steps[0].dependsOn).toEqual([]);
    expect(sanitizePlanSteps(undefined)).toEqual([]);
    expect(sanitizePlanSteps('nope')).toEqual([]);
  });

  it('caps the plan at five steps', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      stepNumber: i + 1, title: `S${i}`, agentSlug: 'research', priority: 'low', dependsOn: [], rationale: '',
    }));
    expect(sanitizePlanSteps(many)).toHaveLength(5);
  });
});

describe('buildPriorContext', () => {
  const step = (n: number, dependsOn: number[]): PlanStep => ({
    stepNumber: n, title: 't', agentSlug: 'coding', priority: 'low', dependsOn, rationale: '',
  });
  const done = new Map([
    [1, { agentName: 'Research Agent', content: 'FACT-ONE' }],
    [2, { agentName: 'Data Analyst Agent', content: 'FACT-TWO' }],
  ]);

  it('passes only declared dependencies when present', () => {
    const ctx = buildPriorContext(step(3, [2]), done);
    expect(ctx).toContain('FACT-TWO');
    expect(ctx).not.toContain('FACT-ONE');
  });

  it('passes all earlier outputs when no dependencies are declared', () => {
    const ctx = buildPriorContext(step(3, []), done);
    expect(ctx).toContain('FACT-ONE');
    expect(ctx).toContain('FACT-TWO');
  });

  it('returns nothing for the first step and truncates very long outputs', () => {
    expect(buildPriorContext(step(1, []), new Map())).toBe('');
    const long = new Map([[1, { agentName: 'R', content: 'x'.repeat(10_000) }]]);
    expect(buildPriorContext(step(2, [1]), long).length).toBeLessThan(3500);
  });
});

describe('pickTargetColumn', () => {
  it('prefers a column mentioned in the prompt, else the first numeric column', () => {
    expect(pickTargetColumn('forecast support tickets', ['revenue', 'support_tickets'])).toBe('support_tickets');
    expect(pickTargetColumn('forecast something', ['revenue', 'cost'])).toBe('revenue');
    expect(pickTargetColumn('anything', [])).toBeUndefined();
  });

  it('does not match on empty tokens from leading underscores', () => {
    expect(pickTargetColumn('unrelated prompt', ['_', '_x', 'sales'])).toBe('_');
  });
});

describe('describeError', () => {
  it('hides internal error details but keeps a reference id', () => {
    const msg = describeError(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'), 'abc123');
    expect(msg).not.toContain('hunter2');
    expect(msg).not.toContain('10.0.0.5');
    expect(msg).toContain('abc123');
  });

  it('passes through intentional user-facing messages', () => {
    expect(describeError(new UserFacingError('CSV must include a header row.'))).toBe(
      'CSV must include a header row.',
    );
    expect(describeError(new Error('PERMISSION_DENIED'))).toMatch(/authentication failed/i);
  });
});
