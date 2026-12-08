import { httpsCallable } from 'firebase/functions';
import { getFirebaseFunctions } from '@/firebase/config';

/** Gemini conversation content, kept opaque on the client and sent back as-is. */
export type AskAiContent = { role: 'user' | 'model'; parts: Record<string, unknown>[] };

export interface AskAiPendingAction {
  callId: string;
  tool: string;
  title: string;
  preview: string;
}

export interface AskAiActivity {
  tool: string;
  title: string;
  ok: boolean;
  status: 'ok' | 'error' | 'awaiting_confirmation' | 'declined';
}

export interface AskAiResponse {
  history: AskAiContent[];
  reply?: string;
  pendingActions?: AskAiPendingAction[];
  activity: AskAiActivity[];
  model?: string;
}

export interface AskAiRequest {
  history: AskAiContent[];
  message?: string;
  decisions?: Record<string, boolean>;
}

/** Calls the `askAi` Cloud Function (auth is attached automatically by Firebase). */
export async function callAskAi(req: AskAiRequest): Promise<AskAiResponse> {
  const fn = httpsCallable<AskAiRequest, AskAiResponse>(getFirebaseFunctions(), 'askAi', { timeout: 125_000 });
  const res = await fn(req);
  return res.data;
}

export function askAiErrorMessage(err: unknown): string {
  const e = err as { code?: string; message?: string };
  switch (e.code) {
    case 'functions/resource-exhausted':
      return e.message || 'Too many requests — try again in a minute.';
    case 'functions/failed-precondition':
      return e.message || 'Ask AI is not configured yet.';
    case 'functions/unauthenticated':
      return 'Your session expired. Sign in again.';
    case 'functions/deadline-exceeded':
      return 'That took too long. Try a simpler question.';
    default:
      return e.message && !e.message.startsWith('internal') ? e.message : 'Ask AI is unavailable right now. Please try again.';
  }
}
