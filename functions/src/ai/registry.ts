/**
 * The single catalogue of Trip Guru AI tools and the one code path that executes
 * them. Ask AI (Gemini), the MCP server (ChatGPT / Claude / Gemini connected apps)
 * and any future integration all go through executeTool(), so validation, scope
 * checks, confirmation, rate limiting and audit logging are identical everywhere.
 */
import { z } from 'zod';
import type { ToolContext } from './context';
import { ToolError, type ToolFailure, type ToolResult } from './envelope';
import { audit, consumeRateLimit } from './guard';
import { TOOL_CALLS_PER_MINUTE } from './config';
import type { AnyTool } from './tools/tool';
import { profileTools } from './tools/profile';
import { workoutTools } from './tools/workouts';
import { planTools } from './tools/plans';
import { nutritionTools } from './tools/nutrition';
import { progressTools } from './tools/progress';
import { libraryTools } from './tools/library';

export const TOOLS: AnyTool[] = [
  ...profileTools,
  ...workoutTools,
  ...planTools,
  ...nutritionTools,
  ...progressTools,
  ...libraryTools,
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
if (TOOL_MAP.size !== TOOLS.length) throw new Error('Duplicate AI tool name');

export function getTool(name: string): AnyTool | undefined {
  return TOOL_MAP.get(name);
}

/** JSON Schema for a tool's input (used by Gemini function declarations). */
export function inputJsonSchema(tool: AnyTool): Record<string, unknown> {
  const schema = z.toJSONSchema(tool.input, { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

export type ExecuteOutcome =
  | { kind: 'result'; result: ToolResult }
  | { kind: 'confirmation_required'; tool: string; title: string; preview: string; args: Record<string, unknown> };

function fail(code: ToolFailure['error']['code'], message: string): ExecuteOutcome {
  return { kind: 'result', result: { ok: false, error: { code, message } } };
}

function formatZodError(err: z.ZodError): string {
  return err.issues
    .slice(0, 6)
    .map((i) => `${i.path.length ? i.path.join('.') : 'input'}: ${i.message}`)
    .join('; ');
}

/**
 * Validates and runs a tool for the authenticated user in ctx.
 *
 * Write tools are two-step: without `confirmed`, nothing is changed and a preview of
 * the change is returned for the user to approve; the caller re-executes with
 * `confirmed: true` only after the user explicitly agreed.
 */
export async function executeTool(
  ctx: ToolContext,
  name: string,
  rawArgs: unknown,
  opts: { confirmed: boolean }
): Promise<ExecuteOutcome> {
  const started = Date.now();
  const tool = getTool(name);
  const argKeys = rawArgs && typeof rawArgs === 'object' ? Object.keys(rawArgs as object).slice(0, 20) : [];
  const record = (outcome: 'ok' | 'confirmation_requested' | 'error', errorCode?: string) =>
    audit({
      uid: ctx.authUid,
      client: ctx.client,
      tool: name.slice(0, 80),
      access: tool?.access ?? 'unknown',
      outcome,
      ...(errorCode ? { errorCode } : {}),
      argKeys,
      durationMs: Date.now() - started,
    });

  if (!tool) {
    await record('error', 'not_found');
    return fail('not_found', `Unknown tool "${name}".`);
  }
  if (!ctx.scopes.has(tool.scope)) {
    await record('error', 'forbidden');
    return fail('forbidden', `This connection was not granted the "${tool.scope}" permission. The user can reconnect and allow it.`);
  }
  if (!(await consumeRateLimit(`tool_${ctx.authUid}`, TOOL_CALLS_PER_MINUTE))) {
    await record('error', 'rate_limited');
    return fail('rate_limited', 'Too many requests. Wait a minute and try again.');
  }

  const parsed = tool.input.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    await record('error', 'invalid_input');
    return fail('invalid_input', formatZodError(parsed.error));
  }

  try {
    if (tool.access === 'write' && !opts.confirmed) {
      const preview = await tool.preview!(ctx, parsed.data);
      await record('confirmation_requested');
      return {
        kind: 'confirmation_required',
        tool: tool.name,
        title: tool.title,
        preview,
        args: parsed.data as Record<string, unknown>,
      };
    }
    const result = await tool.run(ctx, parsed.data);
    await record('ok');
    return { kind: 'result', result };
  } catch (err) {
    if (err instanceof ToolError) {
      await record('error', err.code);
      return fail(err.code, err.message);
    }
    // Never leak internals (paths, stack traces, Firestore details) to the assistant.
    console.error(`[ai] tool ${name} failed:`, (err as Error)?.message);
    await record('error', 'internal');
    return fail('internal', 'Something went wrong while reading Trip Guru data. Please try again.');
  }
}
