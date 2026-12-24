import { beforeAll, describe, expect, it } from 'vitest';

let describeAuthError: typeof import('../src/lib/firebase.ts').describeAuthError;
let readApiJson: typeof import('../src/lib/firebase.ts').readApiJson;

beforeAll(async () => {
  (globalThis as { window?: unknown }).window = { location: { hostname: 'my-app.vercel.app' } };
  ({ describeAuthError, readApiJson } = await import('../src/lib/firebase.ts'));
});

describe('describeAuthError (login error messages)', () => {
  it.each([
    ['auth/popup-closed-by-user', /cancelled/i],
    ['auth/popup-blocked', /blocked the sign-in popup/i],
    ['auth/unauthorized-domain', /my-app\.vercel\.app.*Authorized domains/s],
    ['auth/network-request-failed', /Network error/i],
    ['auth/too-many-requests', /Too many/i],
    ['auth/operation-not-allowed', /not enabled/i],
  ])('%s gives an actionable message', (code, expected) => {
    expect(describeAuthError({ code })).toMatch(expected);
  });

  it('is silent for superseded popups and generic for unknown errors', () => {
    expect(describeAuthError({ code: 'auth/cancelled-popup-request' })).toBeNull();
    expect(describeAuthError(new Error('boom'))).toMatch(/Unable to complete Google sign-in/);
  });
});

describe('readApiJson (API integration safety)', () => {
  const res = (body: string, status = 200) => new Response(body, { status });

  it('parses successful JSON', async () => {
    await expect(readApiJson(res('{"a":1}'))).resolves.toEqual({ a: 1 });
  });

  it('surfaces the server error message on failure', async () => {
    await expect(readApiJson(res('{"error":"Workspace not found."}', 404))).rejects.toThrow('Workspace not found.');
  });

  it('explains an HTML response (e.g. API not deployed) instead of "Unexpected token <"', async () => {
    await expect(readApiJson(res('<!doctype html><html></html>', 200))).rejects.toThrow(/non-JSON.*not be deployed/s);
    await expect(readApiJson(res('<html>Not Found</html>', 404))).rejects.toThrow(/could not be found/);
  });

  it('maps statuses to meaningful messages when the body has none', async () => {
    await expect(readApiJson(res('', 401))).rejects.toThrow(/session has expired/);
    await expect(readApiJson(res('', 503))).rejects.toThrow(/server reported an error \(503\)/);
  });
});
