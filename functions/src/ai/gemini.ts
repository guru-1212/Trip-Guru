/**
 * Gemini (Google AI Studio API) adapter: exposes the shared tool catalogue as Gemini
 * function declarations and runs the function-calling loop. No business logic here —
 * every call goes through executeTool().
 */
import { GoogleGenAI, type Content, type FunctionCall, type FunctionDeclaration, type Part } from '@google/genai';
import { ASK_AI_MAX_TOOL_STEPS, geminiModels } from './config';
import type { ToolContext } from './context';
import type { ToolResult } from './envelope';
import { TOOLS, executeTool, getTool, inputJsonSchema } from './registry';

/** JSON Schema keywords Gemini's parametersJsonSchema understands; others are dropped. */
const ALLOWED_SCHEMA_KEYS = new Set([
  'type', 'format', 'title', 'description', 'enum', 'items', 'prefixItems', 'minItems', 'maxItems',
  'minimum', 'maximum', 'anyOf', 'oneOf', 'properties', 'additionalProperties', 'required',
  'minLength', 'maxLength', 'nullable', 'default', '$ref', '$defs',
]);

function sanitizeSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeSchema);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (!ALLOWED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' || k === '$defs') {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, sanitizeSchema(pv)]));
    } else {
      out[k] = sanitizeSchema(v);
    }
  }
  return out;
}

let declarationsCache: FunctionDeclaration[] | null = null;

export function geminiFunctionDeclarations(): FunctionDeclaration[] {
  declarationsCache ??= TOOLS.map((t) => ({
    name: t.name,
    description:
      t.access === 'write'
        ? `${t.description} The app shows the user a confirmation card before anything is saved, so call this directly when the user asks for the change.`
        : t.description,
    parametersJsonSchema: sanitizeSchema(inputJsonSchema(t)),
  }));
  return declarationsCache;
}

export function systemInstruction(ctx: ToolContext, userName: string): string {
  return [
    `You are Trip Guru's fitness assistant inside the Trip Guru app, talking with ${userName}.`,
    `Today is ${ctx.today} (timezone ${ctx.timezone}). Resolve "today", "yesterday", "this week" etc. from this date.`,
    'You can read and update the user\'s real Trip Guru data only through the provided tools.',
    'Rules:',
    '- Always call tools to get facts (workouts, diet, weight, goals, plans). Never invent workout history, foods eaten, weights or numbers. If a tool says data is missing, say so plainly.',
    '- Use metric units as returned (kg, kcal, g, ml). Copy every number exactly from the tool result field it belongs to (e.g. calories vs proteinG); never guess or recompute nutrition values. Mention when values are estimates.',
    '- To log or change something, call the write tool directly with the exact values the user gave; the app asks the user to confirm. Never claim something was saved unless the tool result says ok.',
    '- If a write tool result says the user declined, acknowledge it and do not retry.',
    '- For plans (workout or diet), base them on the user\'s real history, goals, targets and recovery. For diet plans prefer foods returned by search_foods / suggest_meals with their real nutrition values.',
    '- Give practical, concise answers formatted in short Markdown (headings, bullet lists, small tables). No long disclaimers; for pain, injury or medical conditions recommend a professional.',
    '- Only discuss this user\'s fitness, training, nutrition, hydration and related topics.',
  ].join('\n');
}

export interface PendingAction {
  callId: string;
  tool: string;
  title: string;
  preview: string;
}

export interface ToolActivity {
  tool: string;
  title: string;
  ok: boolean;
  status: 'ok' | 'error' | 'awaiting_confirmation' | 'declined';
}

export interface AskAiResult {
  history: Content[];
  reply?: string;
  pendingActions?: PendingAction[];
  activity: ToolActivity[];
  model?: string;
}

function callKey(index: number, call: FunctionCall): string {
  return call.id ?? `call_${index}`;
}

function functionResponsePart(call: FunctionCall, index: number, response: Record<string, unknown>): Part {
  return { functionResponse: { name: call.name, id: call.id ?? callKey(index, call), response } };
}

/**
 * Resolves the function calls of the last model turn.
 * Reads execute immediately. Writes execute only if `decisions[callId] === true`;
 * if a write has no decision yet, null is returned along with the actions needing
 * confirmation (nothing is changed in that case).
 */
async function resolveCalls(
  ctx: ToolContext,
  calls: FunctionCall[],
  decisions: Record<string, boolean> | null,
  activity: ToolActivity[]
): Promise<{ responses: Part[] } | { pending: PendingAction[] }> {
  // Results of write calls whose preview already failed (e.g. invalid input).
  const previewFailures = new Map<string, ToolResult>();
  if (!decisions) {
    const pending: PendingAction[] = [];
    for (const [i, call] of calls.entries()) {
      const tool = getTool(call.name ?? '');
      if (tool?.access !== 'write') continue;
      const outcome = await executeTool(ctx, call.name!, call.args ?? {}, { confirmed: false });
      if (outcome.kind === 'confirmation_required') {
        pending.push({ callId: callKey(i, call), tool: tool.name, title: tool.title, preview: outcome.preview });
      } else {
        previewFailures.set(callKey(i, call), outcome.result);
      }
    }
    if (pending.length) {
      for (const p of pending) activity.push({ tool: p.tool, title: p.title, ok: true, status: 'awaiting_confirmation' });
      return { pending };
    }
  }

  const responses: Part[] = [];
  for (const [i, call] of calls.entries()) {
    const name = call.name ?? '';
    const tool = getTool(name);
    if (tool?.access === 'write' && !decisions) {
      // Never execute a write without an explicit decision: report the preview failure.
      const result = previewFailures.get(callKey(i, call)) ?? {
        ok: false,
        error: { code: 'internal', message: 'Could not prepare this change.' },
      };
      activity.push({ tool: name, title: tool.title, ok: false, status: 'error' });
      responses.push(functionResponsePart(call, i, result as unknown as Record<string, unknown>));
      continue;
    }
    if (tool?.access === 'write' && decisions && decisions[callKey(i, call)] !== true) {
      activity.push({ tool: name, title: tool.title, ok: false, status: 'declined' });
      responses.push(
        functionResponsePart(call, i, {
          ok: false,
          error: { code: 'declined', message: 'The user declined this action. Nothing was changed. Do not retry unless the user asks again.' },
        })
      );
      continue;
    }
    const outcome = await executeTool(ctx, name, call.args ?? {}, { confirmed: true });
    const result = outcome.kind === 'result' ? outcome.result : { ok: false, error: { code: 'internal', message: 'Unexpected state' } };
    activity.push({ tool: name, title: tool?.title ?? name, ok: result.ok, status: result.ok ? 'ok' : 'error' });
    responses.push(functionResponsePart(call, i, result as unknown as Record<string, unknown>));
  }
  return { responses };
}

function lastModelCalls(history: Content[]): FunctionCall[] {
  const last = history[history.length - 1];
  if (!last || last.role !== 'model') return [];
  return (last.parts ?? []).filter((p) => p.functionCall).map((p) => p.functionCall!);
}

/** Free-tier models are often briefly overloaded; skip a model for a while after it fails. */
const COOLDOWN_MS = 2 * 60_000;
const RETRYABLE = [404, 429, 500, 503, 504];
const coolingUntil = new Map<string, number>();
let lastGoodModel: string | null = null;

function modelOrder(): string[] {
  const configured = geminiModels();
  const sticky = lastGoodModel && configured.includes(lastGoodModel) ? [lastGoodModel] : [];
  const ordered = [...sticky, ...configured.filter((m) => m !== lastGoodModel)];
  const now = Date.now();
  const ready = ordered.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
  // If every model is cooling down, try them all anyway rather than failing outright.
  return ready.length ? [...ready, ...ordered.filter((m) => !ready.includes(m))] : ordered;
}

async function generate(ai: GoogleGenAI, contents: Content[], system: string) {
  let lastErr: unknown;
  for (const model of modelOrder()) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: system,
          tools: [{ functionDeclarations: geminiFunctionDeclarations() }],
          temperature: 0.4,
          // Fail fast and fall back instead of hanging the 120 s callable.
          httpOptions: { timeout: 45_000 },
        },
      });
      lastGoodModel = model;
      coolingUntil.delete(model);
      return { response, model };
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      console.warn(`[ask-ai] model ${model} failed (${status ?? 'no status'})`);
      // A client-side timeout has no status: treat it like an overloaded model.
      if (status && !RETRYABLE.includes(status)) break;
      coolingUntil.set(model, Date.now() + COOLDOWN_MS);
      if (lastGoodModel === model) lastGoodModel = null;
    }
  }
  throw lastErr;
}

/**
 * One conversational turn. Either `message` (new user text) or `decisions`
 * (answers to pending confirmations) continues the conversation in `history`.
 */
export async function runAskAi(opts: {
  apiKey: string;
  ctx: ToolContext;
  userName: string;
  history: Content[];
  message?: string;
  decisions?: Record<string, boolean>;
}): Promise<AskAiResult> {
  const ai = new GoogleGenAI({ apiKey: opts.apiKey });
  const system = systemInstruction(opts.ctx, opts.userName);
  const contents: Content[] = [...opts.history];
  const activity: ToolActivity[] = [];

  // Unanswered function calls from a paused turn: resolve them first. A new message
  // instead of a decision counts as declining the pending changes.
  const pendingCalls = lastModelCalls(contents);
  if (pendingCalls.length) {
    const resolved = await resolveCalls(opts.ctx, pendingCalls, opts.decisions ?? {}, activity);
    if ('responses' in resolved) contents.push({ role: 'user', parts: resolved.responses });
  }
  if (opts.message) contents.push({ role: 'user', parts: [{ text: opts.message }] });

  let model: string | undefined;
  for (let step = 0; step < ASK_AI_MAX_TOOL_STEPS; step++) {
    const gen = await generate(ai, contents, system);
    model = gen.model;
    const candidate = gen.response.candidates?.[0];
    if (!candidate?.content) {
      return {
        history: contents,
        reply: 'I could not produce an answer to that. Please rephrase and try again.',
        activity,
        model,
      };
    }
    contents.push({ role: 'model', parts: candidate.content.parts ?? [] });
    const calls = gen.response.functionCalls ?? [];
    if (calls.length === 0) {
      return { history: contents, reply: gen.response.text ?? '', activity, model };
    }
    const resolved = await resolveCalls(opts.ctx, calls, null, activity);
    if ('pending' in resolved) {
      return { history: contents, pendingActions: resolved.pending, activity, model };
    }
    contents.push({ role: 'user', parts: resolved.responses });
  }
  return {
    history: contents,
    reply: 'That needed more steps than I can take in one go. Could you narrow the question down?',
    activity,
    model,
  };
}
