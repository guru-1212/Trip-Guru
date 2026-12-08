import { z } from 'zod';
import type { Scope } from '../scopes';
import type { ToolContext } from '../context';
import type { ToolSuccess } from '../envelope';

/**
 * read  — only retrieves data the user is authorised to see.
 * write — creates or updates data; ALWAYS needs explicit user confirmation first.
 * There are deliberately no destructive (delete/reset) tools.
 */
export type ToolAccess = 'read' | 'write';

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  /** snake_case, action-oriented. */
  name: string;
  /** Short human title (MCP clients show it in permission prompts). */
  title: string;
  /** What it does, and when the assistant should (and should not) use it. */
  description: string;
  access: ToolAccess;
  scope: Scope;
  input: S;
  /**
   * Write tools only: plain-language summary of exactly what will change, shown to
   * the user for confirmation. Must not modify anything.
   */
  preview?: (ctx: ToolContext, args: z.output<S>) => Promise<string>;
  run: (ctx: ToolContext, args: z.output<S>) => Promise<ToolSuccess>;
}

export function defineTool<S extends z.ZodObject>(def: ToolDef<S>): ToolDef<S> {
  if (def.access === 'write' && !def.preview) {
    throw new Error(`Write tool ${def.name} must define preview()`);
  }
  return def;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDef<any>;
