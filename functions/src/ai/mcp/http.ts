/**
 * `mcp` HTTPS function: the remote MCP endpoint (Streamable HTTP, stateless JSON mode)
 * plus its OAuth 2.1 endpoints and discovery documents.
 *
 * Firebase Hosting rewrites these paths of the website origin to this function
 * (see firebase.json), so ChatGPT / Claude / Gemini see one origin:
 *   /mcp                                         MCP endpoint (POST)
 *   /.well-known/oauth-protected-resource[/mcp]  RFC 9728
 *   /.well-known/oauth-authorization-server      RFC 8414
 *   /mcp-auth/authorize | token | register | revoke
 *   /mcp-auth/request | decision | connections | disconnect   (used by /connect-ai)
 */
import * as admin from 'firebase-admin';
import { onRequest, type Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AI_REGION, OAUTH_ANON_CALLS_PER_MINUTE, appOrigin } from '../config';
import { createToolContext } from '../context';
import { consumeRateLimit } from '../guard';
import { createMcpServer } from './server';
import {
  OAuthError,
  RedirectableError,
  authenticateClient,
  authorizationServerMetadata,
  buildRedirect,
  decide,
  describeRequest,
  disconnect,
  exchangeCode,
  listConnections,
  loadClient,
  protectedResourceMetadata,
  refresh,
  registerClient,
  revokeToken,
  startAuthorization,
  verifyAccessToken,
} from './oauth';

const PUBLIC_CORS_PATHS = new Set([
  '/mcp',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/mcp-auth/token',
  '/mcp-auth/register',
  '/mcp-auth/revoke',
]);

function setPublicCors(res: Response): void {
  // Bearer-token APIs (no cookies), so any origin may call them (browser-based MCP clients).
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID');
  res.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version');
  res.set('Access-Control-Max-Age', '600');
}

function oauthError(res: Response, err: OAuthError): void {
  res.set('Cache-Control', 'no-store');
  if (err.status === 401) res.set('WWW-Authenticate', 'Basic realm="trip-guru"');
  res.status(err.status).json({ error: err.error, error_description: err.description });
}

function clientIp(req: Request): string {
  return (req.get('x-forwarded-for') ?? req.ip ?? 'unknown').split(',')[0].trim();
}

async function anonLimit(req: Request, res: Response, what: string): Promise<boolean> {
  if (await consumeRateLimit(`oauth_${what}_${clientIp(req)}`, OAUTH_ANON_CALLS_PER_MINUTE)) return true;
  res.status(429).json({ error: 'slow_down', error_description: 'Too many requests' });
  return false;
}

/** Firebase ID token of the signed-in website user (consent page / connections). */
async function requireFirebaseUser(req: Request): Promise<string> {
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) throw new OAuthError('unauthorized', 'Sign in first', 401);
  try {
    if (!admin.apps.length) admin.initializeApp();
    const decoded = await admin.auth().verifyIdToken(token, true);
    return decoded.uid;
  } catch {
    throw new OAuthError('unauthorized', 'Your session expired. Sign in again.', 401);
  }
}

/** Same-origin JSON endpoints used by the /connect-ai page. */
function assertSameOrigin(req: Request): void {
  const origin = req.get('origin');
  if (origin && origin !== appOrigin()) throw new OAuthError('forbidden', 'Cross-origin request refused', 403);
}

/** Parses client credentials from Basic auth or the form body. */
function clientCredentials(req: Request) {
  const body = (req.body ?? {}) as Record<string, string | undefined>;
  const auth = req.get('authorization') ?? '';
  if (auth.startsWith('Basic ')) {
    const [id, secret] = Buffer.from(auth.slice(6), 'base64').toString('utf8').split(':');
    return { clientId: decodeURIComponent(id ?? ''), secret: decodeURIComponent(secret ?? ''), method: 'client_secret_basic' as const };
  }
  if (body.client_secret) return { clientId: body.client_id, secret: body.client_secret, method: 'client_secret_post' as const };
  return { clientId: body.client_id, method: 'none' as const };
}

function unauthorized(res: Response, error?: string): void {
  const md = `${appOrigin()}/.well-known/oauth-protected-resource/mcp`;
  res.set(
    'WWW-Authenticate',
    `Bearer resource_metadata="${md}"${error ? `, error="${error}", error_description="The access token is invalid or expired"` : ''}`
  );
  res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
}

async function handleMcp(req: Request, res: Response): Promise<void> {
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no sessions to delete.
    res.set('Allow', 'POST, OPTIONS');
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
    return;
  }
  const header = req.get('authorization') ?? '';
  if (!header.startsWith('Bearer ')) return unauthorized(res);
  const token = await verifyAccessToken(header.slice(7).trim());
  if (!token) return unauthorized(res, 'invalid_token');

  const ctx = await createToolContext(token.uid, token.scopes, `mcp:${token.clientName}`.slice(0, 120));
  const server = createMcpServer(ctx);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(
    Object.assign(req, {
      auth: { token: '[redacted]', clientId: token.clientId, scopes: token.scopes, expiresAt: Math.floor(token.expiresAt / 1000) },
    }),
    res,
    req.body
  );
}

async function route(req: Request, res: Response): Promise<void> {
  // Direct function URLs may strip the function name; Hosting passes the full path.
  const path = req.path === '/' ? '/mcp' : req.path.replace(/\/+$/, '') || '/';

  if (PUBLIC_CORS_PATHS.has(path)) setPublicCors(res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  switch (path) {
    case '/mcp':
      return handleMcp(req, res);

    case '/.well-known/oauth-protected-resource':
    case '/.well-known/oauth-protected-resource/mcp':
      res.set('Cache-Control', 'public, max-age=300');
      res.json(protectedResourceMetadata());
      return;

    case '/.well-known/oauth-authorization-server':
      res.set('Cache-Control', 'public, max-age=300');
      res.json(authorizationServerMetadata());
      return;

    case '/mcp-auth/authorize': {
      const q = Object.fromEntries(
        Object.entries(req.query).map(([k, v]) => [k, typeof v === 'string' ? v : undefined])
      );
      try {
        const { requestId } = await startAuthorization(q);
        res.redirect(302, `${appOrigin()}/connect-ai?request=${encodeURIComponent(requestId)}`);
      } catch (err) {
        if (err instanceof RedirectableError) {
          res.redirect(302, buildRedirect(err.redirectUri, { error: err.error, error_description: err.description, state: err.state }));
        } else if (err instanceof OAuthError) {
          res.status(400).type('text/plain').send(`Trip Guru could not start the connection: ${err.description}`);
        } else {
          throw err;
        }
      }
      return;
    }

    case '/mcp-auth/token': {
      if (req.method !== 'POST') return void res.status(405).end();
      if (!(await anonLimit(req, res, 'token'))) return;
      res.set('Cache-Control', 'no-store');
      res.set('Pragma', 'no-cache');
      const body = (req.body ?? {}) as Record<string, string | undefined>;
      const creds = clientCredentials(req);
      const client = await loadClient(creds.clientId);
      authenticateClient(client, creds);
      if (body.grant_type === 'authorization_code') {
        res.json(await exchangeCode(client, body));
      } else if (body.grant_type === 'refresh_token') {
        res.json(await refresh(client, body));
      } else {
        throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
      }
      return;
    }

    case '/mcp-auth/register': {
      if (req.method !== 'POST') return void res.status(405).end();
      if (!(await anonLimit(req, res, 'register'))) return;
      res.set('Cache-Control', 'no-store');
      res.status(201).json(await registerClient((req.body ?? {}) as Record<string, unknown>));
      return;
    }

    case '/mcp-auth/revoke': {
      if (req.method !== 'POST') return void res.status(405).end();
      if (!(await anonLimit(req, res, 'revoke'))) return;
      const creds = clientCredentials(req);
      const client = await loadClient(creds.clientId);
      authenticateClient(client, creds);
      await revokeToken(client, (req.body ?? {}).token as string | undefined);
      res.status(200).json({});
      return;
    }

    case '/mcp-auth/request': {
      assertSameOrigin(req);
      res.set('Cache-Control', 'no-store');
      res.json(await describeRequest(String(req.query.id ?? '')));
      return;
    }

    case '/mcp-auth/decision': {
      if (req.method !== 'POST') return void res.status(405).end();
      assertSameOrigin(req);
      const uid = await requireFirebaseUser(req);
      const body = (req.body ?? {}) as { request_id?: string; approve?: boolean; scopes?: string[] };
      const redirect = await decide(uid, String(body.request_id ?? ''), body.approve === true, Array.isArray(body.scopes) ? body.scopes : undefined);
      res.set('Cache-Control', 'no-store');
      res.json({ redirect });
      return;
    }

    case '/mcp-auth/connections': {
      assertSameOrigin(req);
      const uid = await requireFirebaseUser(req);
      res.set('Cache-Control', 'no-store');
      res.json({ connections: await listConnections(uid) });
      return;
    }

    case '/mcp-auth/disconnect': {
      if (req.method !== 'POST') return void res.status(405).end();
      assertSameOrigin(req);
      const uid = await requireFirebaseUser(req);
      const removed = await disconnect(uid, String((req.body ?? {}).client_id ?? ''));
      res.json({ removed });
      return;
    }

    default:
      res.status(404).json({ error: 'not_found' });
  }
}

export const mcp = onRequest(
  { region: AI_REGION, timeoutSeconds: 60, memory: '512MiB', maxInstances: 3, cors: false },
  async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      if (err instanceof OAuthError) return oauthError(res, err);
      console.error('[mcp] unhandled error', (err as Error)?.message);
      if (!res.headersSent) res.status(500).json({ error: 'server_error' });
    }
  }
);
