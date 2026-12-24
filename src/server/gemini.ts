import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';
import { UserFacingError } from './resilience.ts';

const apiKey = process.env['GEMINI_API_KEY'];

/**
 * Model names are configurable so a model retirement does not require a code change.
 * Defaults preserve the previously hardcoded values.
 */
const TEXT_MODEL = process.env['GEMINI_MODEL'] || 'gemini-4-hydrogen';
const EMBEDDING_MODEL = process.env['GEMINI_EMBEDDING_MODEL'] || 'gemini-embedding-2';

export const ai = new GoogleGenAI({
  apiKey: apiKey ?? '',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export function assertGeminiConfigured(): void {
  if (!process.env['GEMINI_API_KEY']) {
    throw new UserFacingError(
      'GEMINI_API_KEY is not configured. Add it to the server environment (AI Studio: Settings > Secrets; Vercel: Project Settings > Environment Variables).',
    );
  }
}

export async function generateText(params: {
  prompt: string;
  systemInstruction: string;
  thinkingLevel?: ThinkingLevel;
  signal?: AbortSignal;
}): Promise<string> {
  assertGeminiConfigured();
  const response = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: params.prompt,
    config: {
      systemInstruction: params.systemInstruction,
      abortSignal: params.signal,
      thinkingConfig: {
        thinkingLevel: params.thinkingLevel ?? ThinkingLevel.MEDIUM,
      },
    },
  });
  const text = (response.text ?? '').trim();
  if (!text) {
    // An empty answer is a failed call, not a successful agent output.
    throw new UserFacingError(
      'Gemini returned an empty response (it may have been blocked by safety filters).',
    );
  }
  return text;
}

export async function generateStructuredJSON<T>(params: {
  prompt: string;
  systemInstruction: string;
  schema: Schema;
  thinkingLevel?: ThinkingLevel;
  signal?: AbortSignal;
}): Promise<T> {
  assertGeminiConfigured();
  const response = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: params.prompt,
    config: {
      systemInstruction: params.systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: params.schema,
      abortSignal: params.signal,
      thinkingConfig: {
        thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
      },
    },
  });
  const raw = (response.text ?? '').trim();
  if (!raw) {
    throw new UserFacingError('Gemini returned an empty structured response.');
  }
  // Throws SyntaxError on malformed JSON; the orchestrator treats that as retryable.
  return JSON.parse(raw) as T;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export async function researchWithSearch(params: {
  prompt: string;
  systemInstruction: string;
  signal?: AbortSignal;
}): Promise<{ text: string; sources: GroundingSource[] }> {
  assertGeminiConfigured();
  const response = await ai.models.generateContent({
    model: TEXT_MODEL,
    contents: params.prompt,
    config: {
      systemInstruction: params.systemInstruction,
      tools: [{ googleSearch: {} }],
      abortSignal: params.signal,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.MEDIUM,
      },
    },
  });

  const chunks =
    response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources: GroundingSource[] = [];
  const seen = new Set<string>();

  for (const chunk of chunks) {
    const web = chunk.web;
    if (web?.uri && !seen.has(web.uri)) {
      seen.add(web.uri);
      sources.push({
        title: web.title || web.uri,
        uri: web.uri,
      });
    }
  }

  const text = (response.text ?? '').trim();
  if (!text) {
    throw new UserFacingError('Gemini returned an empty research response.');
  }
  return { text, sources };
}

export async function embedTexts(texts: string[], signal?: AbortSignal): Promise<number[][]> {
  assertGeminiConfigured();
  if (texts.length === 0) return [];

  const embeddings: number[][] = [];
  const batchSize = 16;
  for (let i = 0; i < texts.length; i += batchSize) {
    const slice = texts.slice(i, i + batchSize);
    const result = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: slice,
      config: { abortSignal: signal },
    });
    const batchEmbeddings = result.embeddings ?? [];
    if (batchEmbeddings.length !== slice.length) {
      // A silent mismatch would misalign vectors and corrupt retrieval.
      throw new UserFacingError(
        `Embedding service returned ${batchEmbeddings.length} vectors for ${slice.length} inputs.`,
      );
    }
    for (const item of batchEmbeddings) {
      embeddings.push(item.values ?? []);
    }
  }
  return embeddings;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/** Errors whose message is safe and useful to show to the end user. */
export function isUserFacingError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error);
  return (
    raw.includes('GEMINI_API_KEY is not configured') ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID') ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.includes('429') ||
    (error instanceof Error &&
      ['TimeoutError', 'CancelledError', 'UserFacingError'].includes(error.name))
  );
}

export function formatGeminiError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID')) {
    return 'Gemini API authentication failed. Verify the GEMINI_API_KEY server environment variable.';
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return 'Gemini API rate limit or quota exceeded. Please retry shortly or check your quota.';
  }
  return raw;
}

/**
 * Message safe to return to a client. Internal errors (database, driver, stack details)
 * are replaced by a generic message plus a reference ID that matches the server log line.
 */
export function describeError(error: unknown, ref?: string): string {
  if (isUserFacingError(error)) return formatGeminiError(error);
  return `An internal error occurred${ref ? ` (ref: ${ref})` : ''}. Please try again; if it persists, check the server logs.`;
}
