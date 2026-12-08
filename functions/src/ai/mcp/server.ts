/**
 * Builds an MCP server (official SDK) exposing the shared Trip Guru tool catalogue for
 * one authenticated user. Stateless: a fresh server per HTTP request.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { TOOLS, executeTool } from '../registry';

const INSTRUCTIONS = [
  "Trip Guru is the user's personal fitness tracker (gym and home workouts, weekly split, PRs, diet, water, body weight, goals).",
  'Use the tools to read real data; never invent workouts, foods, weights or numbers. When a result lists missingData, tell the user it is not recorded.',
  'Write tools (log_*, update_*, save_*) are two-step: call once with confirm=false (default) to get a preview, show it to the user, and call again with confirm=true only after the user explicitly agrees.',
  'Values are metric (kg, kcal, g, ml); dates are YYYY-MM-DD in the user timezone returned in meta.timezone.',
].join(' ');

const CONFIRM_FIELD = {
  confirm: z
    .boolean()
    .optional()
    .describe('false/omitted = preview only, nothing is saved. true = save; only after the user explicitly approved the preview.'),
};

export function createMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: 'trip-guru', title: 'Trip Guru', version: '1.0.0' }, { instructions: INSTRUCTIONS });

  for (const tool of TOOLS) {
    if (!ctx.scopes.has(tool.scope)) continue; // only what this connection was granted
    const isWrite = tool.access === 'write';
    const inputSchema = isWrite ? tool.input.extend(CONFIRM_FIELD) : tool.input;

    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: isWrite
          ? `${tool.description} Two-step: first call without confirm to get a preview for the user; call again with confirm=true only after they approve.`
          : tool.description,
        inputSchema,
        annotations: {
          title: tool.title,
          readOnlyHint: !isWrite,
          destructiveHint: false,
          idempotentHint: !isWrite,
          openWorldHint: false,
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (async (rawArgs: any): Promise<CallToolResult> => {
        const { confirm, ...args } = (rawArgs ?? {}) as Record<string, unknown> & { confirm?: boolean };
        const outcome = await executeTool(ctx, tool.name, args, { confirmed: isWrite && confirm === true });
        if (outcome.kind === 'confirmation_required') {
          const payload = {
            ok: true,
            status: 'confirmation_required',
            preview: outcome.preview,
            instructions: 'Nothing was saved. Show this preview to the user and call the tool again with the same arguments and confirm=true only if they approve.',
          };
          return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
        }
        const result = outcome.result;
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result as unknown as Record<string, unknown>,
          isError: !result.ok,
        };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any
    );
  }
  return server;
}
