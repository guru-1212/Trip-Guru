/**
 * Consistent response structure for every AI tool, regardless of which assistant
 * (Gemini, ChatGPT, Claude, …) called it.
 */

export interface ToolMeta {
  /** ISO timestamp the data was read. */
  generatedAt: string;
  /** IANA timezone used to interpret dates ("today", date keys). */
  timezone: string;
  /** Inclusive date range the data covers, when relevant. */
  dateRange?: { from: string; to: string };
  /** Units for numeric fields, e.g. { weight: 'kg', calories: 'kcal' }. */
  units?: Record<string, string>;
  /** Explanations the assistant should pass on (estimates, caveats). */
  notes?: string[];
  /** Data the user has not recorded — never invent values for these. */
  missingData?: string[];
  pagination?: { limit: number; returned: number; hasMore: boolean; nextCursor?: string };
}

export interface ToolSuccess {
  ok: true;
  data: unknown;
  meta: ToolMeta;
}

export type ToolErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'forbidden'
  | 'rate_limited'
  | 'conflict'
  | 'internal';

export interface ToolFailure {
  ok: false;
  error: { code: ToolErrorCode; message: string };
}

export type ToolResult = ToolSuccess | ToolFailure;

/** Throw from a tool to return a clean, user-safe error to the assistant. */
export class ToolError extends Error {
  constructor(public readonly code: ToolErrorCode, message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export const UNITS = {
  weight: 'kg',
  volume: 'kg (weight × reps, completed sets only)',
  duration: 'seconds',
  calories: 'kcal',
  macros: 'g',
  minerals: 'mg',
  vitamins: 'mcg / mg as named',
  water: 'ml',
  height: 'cm',
} as const;
