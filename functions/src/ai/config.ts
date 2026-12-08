/**
 * Runtime configuration for the AI integration (Ask AI + MCP server).
 *
 * Plain environment variables (functions/.env, functions/.env.<project>) — none of
 * these are secrets. The only secret, GEMINI_API_KEY, is a Secret Manager secret
 * declared in askAi.ts.
 */

export const AI_REGION = 'us-central1';
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function projectId(): string {
  if (process.env.GCLOUD_PROJECT) return process.env.GCLOUD_PROJECT;
  try {
    return (JSON.parse(process.env.FIREBASE_CONFIG || '{}') as { projectId?: string }).projectId ?? '';
  } catch {
    return '';
  }
}

/**
 * Public origin of the Trip Guru website. It is also the OAuth issuer and the MCP
 * resource origin: Firebase Hosting rewrites /mcp, /mcp-auth/** and
 * /.well-known/oauth-* to the `mcp` function, so everything is served from one origin.
 */
export function appOrigin(): string {
  const fromEnv = process.env.AI_APP_ORIGIN?.trim().replace(/\/+$/, '');
  if (fromEnv) return fromEnv;
  return `https://${projectId()}.web.app`;
}

/** Canonical MCP resource identifier (RFC 8707 / RFC 9728). */
export function mcpResourceUrl(): string {
  return `${appOrigin()}/mcp`;
}

/** Gemini models to try in order (first that works wins). Free-tier models by default. */
export function geminiModels(): string[] {
  return (process.env.GEMINI_MODEL || 'gemini-3.6-flash,gemini-3.8-flash,gemini-3.5-flash-lite,gemini-3.7-flash')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
export const AUTH_CODE_TTL_SEC = 120;
export const AUTH_REQUEST_TTL_SEC = 10 * 60;

/** Per-user limits (fixed one-minute windows). */
export const TOOL_CALLS_PER_MINUTE = 60;
export const ASK_AI_MESSAGES_PER_MINUTE = 10;
/** Per-IP limit for anonymous OAuth endpoints (client registration, token). */
export const OAUTH_ANON_CALLS_PER_MINUTE = 30;

/** Max tool round-trips Gemini may make for a single user message. */
export const ASK_AI_MAX_TOOL_STEPS = 8;
