/**
 * Ask AI — the in-app assistant (Gemini API, free tier).
 *
 * Callable from the signed-in app only: the Firebase Callable protocol verifies the
 * user's ID token, so the user is request.auth.uid and nobody else. The Gemini API key
 * is a Secret Manager secret, never shipped to the browser.
 *
 * Set it once with:  npx firebase-tools functions:secrets:set GEMINI_API_KEY
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { z } from 'zod';
import type { Content } from '@google/genai';
import { AI_REGION, ASK_AI_MESSAGES_PER_MINUTE } from './config';
import { createToolContext } from './context';
import { runAskAi } from './gemini';
import { consumeRateLimit } from './guard';
import { ALL_SCOPES } from './scopes';

const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');

const MAX_HISTORY_CONTENTS = 40;
const MAX_HISTORY_CHARS = 300_000;

const requestSchema = z
  .object({
    history: z
      .array(
        z.object({
          role: z.enum(['user', 'model']),
          parts: z.array(z.record(z.string(), z.unknown())).max(64),
        })
      )
      .max(200)
      .default([]),
    // nullish: the Firebase web SDK sends fields that are `undefined` as null.
    message: z.string().trim().min(1).max(4000).nullish(),
    decisions: z.record(z.string().max(100), z.boolean()).nullish(),
  })
  .refine((d) => d.message || d.decisions, 'Send a message or decisions');

/** Keeps the conversation bounded; always starts at a plain user message. */
function trimHistory(history: Content[]): Content[] {
  let h = history;
  while (h.length > MAX_HISTORY_CONTENTS || JSON.stringify(h).length > MAX_HISTORY_CHARS) {
    h = h.slice(1);
    const start = h.findIndex((c) => c.role === 'user' && (c.parts ?? []).some((p) => typeof p.text === 'string'));
    if (start < 0) return [];
    h = h.slice(start);
  }
  return h;
}

export const askAi = onCall(
  {
    region: AI_REGION,
    secrets: [GEMINI_API_KEY],
    timeoutSeconds: 120,
    memory: '512MiB',
    maxInstances: 3,
  },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to use Ask AI.');
    const parsed = requestSchema.safeParse(request.data);
    if (!parsed.success) {
      // Field paths and codes only, never the user's text.
      console.warn('[ask-ai] invalid request', parsed.error.issues.map((i) => `${i.path.join('.')}:${i.code}`));
      throw new HttpsError('invalid-argument', 'Invalid request.');
    }

    const uid = request.auth.uid;
    if (!(await consumeRateLimit(`askai_${uid}`, ASK_AI_MESSAGES_PER_MINUTE))) {
      throw new HttpsError('resource-exhausted', 'You are sending messages too quickly. Wait a minute.');
    }
    const apiKey = GEMINI_API_KEY.value();
    if (!apiKey) {
      throw new HttpsError('failed-precondition', 'Ask AI is not configured yet (missing GEMINI_API_KEY).');
    }

    // The in-app assistant acts with the signed-in user's own full access.
    const ctx = await createToolContext(uid, ALL_SCOPES, 'ask-ai');
    const userName = (request.auth.token.name as string | undefined)?.split(' ')[0] || 'the user';

    try {
      const result = await runAskAi({
        apiKey,
        ctx,
        userName,
        history: trimHistory(parsed.data.history as Content[]),
        message: parsed.data.message ?? undefined,
        decisions: parsed.data.decisions ?? undefined,
      });
      return result;
    } catch (err) {
      const status = (err as { status?: number }).status;
      console.error('[ask-ai] failed', status, (err as Error)?.message);
      if (status === 429) {
        throw new HttpsError('resource-exhausted', 'The free Gemini quota is used up for now. Try again later.');
      }
      throw new HttpsError('unavailable', 'Ask AI is unavailable right now. Please try again.');
    }
  }
);
