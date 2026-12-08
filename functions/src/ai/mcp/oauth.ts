/**
 * Minimal OAuth 2.1 authorization server for the Trip Guru MCP endpoint, following
 * the MCP authorization spec:
 *  - RFC 9728 protected-resource metadata, RFC 8414 authorization-server metadata
 *  - Authorization code + PKCE (S256 only), refresh-token rotation
 *  - Client ID Metadata Documents (client_id is an https URL) and RFC 7591 dynamic
 *    client registration (still used by Gemini / older clients)
 *  - RFC 8707 resource indicators, RFC 9207 `iss` in the authorization response
 *
 * Users sign in with their existing Trip Guru (Firebase) account on the /connect-ai
 * consent page. Tokens are random opaque strings; only their SHA-256 hashes are stored
 * (aiOAuth* collections are server-only — firestore.rules has no match for them).
 */
import * as admin from 'firebase-admin';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  ACCESS_TOKEN_TTL_SEC,
  AUTH_CODE_TTL_SEC,
  AUTH_REQUEST_TTL_SEC,
  REFRESH_TOKEN_TTL_SEC,
  appOrigin,
  mcpResourceUrl,
} from '../config';
import { ALL_SCOPES, OFFLINE_ACCESS, SCOPE_DESCRIPTIONS, isScope, parseRequestedScopes, type Scope } from '../scopes';

function db() {
  if (!admin.apps.length) admin.initializeApp();
  return admin.firestore();
}

const Timestamp = admin.firestore.Timestamp;

export const randomToken = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const sha256b64url = (s: string) => createHash('sha256').update(s).digest('base64url');

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export class OAuthError extends Error {
  constructor(
    public readonly error: string,
    public readonly description: string,
    public readonly status = 400
  ) {
    super(description);
  }
}

/* ---------------------------------------------------------------- metadata */

export function protectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [appOrigin()],
    scopes_supported: ALL_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'Trip Guru',
    resource_documentation: `${appOrigin()}/connect-ai`,
  };
}

export function authorizationServerMetadata() {
  const o = appOrigin();
  return {
    issuer: o,
    authorization_endpoint: `${o}/mcp-auth/authorize`,
    token_endpoint: `${o}/mcp-auth/token`,
    registration_endpoint: `${o}/mcp-auth/register`,
    revocation_endpoint: `${o}/mcp-auth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [...ALL_SCOPES, OFFLINE_ACCESS],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${o}/connect-ai`,
  };
}

/* ------------------------------------------------------------------ clients */

export interface OAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  secretHash?: string;
  clientUri?: string;
  kind: 'dcr' | 'cimd';
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** https everywhere, http only for loopback (native apps); no fragments. */
export function validateRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

function isPrivateAddress(ip: string): boolean {
  if (ip.includes(':')) {
    const v = ip.toLowerCase();
    return v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:');
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  );
}

/** Fetches a Client ID Metadata Document with SSRF protections. */
async function fetchClientMetadataDocument(clientId: string): Promise<OAuthClient> {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    throw new OAuthError('invalid_client', 'client_id is not a valid URL');
  }
  if (url.protocol !== 'https:' || url.pathname === '/' || url.hash || url.username || url.password) {
    throw new OAuthError('invalid_client', 'client_id URL must be https with a path');
  }
  const host = url.hostname;
  if (isIP(host) || host.endsWith('.internal') || host.endsWith('.local') || host === 'localhost') {
    throw new OAuthError('invalid_client', 'client_id host is not allowed');
  }
  const addrs = await lookup(host, { all: true }).catch(() => []);
  if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new OAuthError('invalid_client', 'client_id host is not reachable');
  }
  const res = await fetch(url, {
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (!res || !res.ok) throw new OAuthError('invalid_client', 'Could not fetch the client metadata document');
  const text = await res.text();
  if (text.length > 64 * 1024) throw new OAuthError('invalid_client', 'Client metadata document too large');
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new OAuthError('invalid_client', 'Client metadata document is not JSON');
  }
  if (doc.client_id !== clientId) throw new OAuthError('invalid_client', 'client_id in metadata document does not match');
  const redirectUris = Array.isArray(doc.redirect_uris) ? (doc.redirect_uris as unknown[]).filter((u): u is string => typeof u === 'string') : [];
  if (!redirectUris.length || !redirectUris.every(validateRedirectUri)) {
    throw new OAuthError('invalid_client', 'Client metadata document has invalid redirect_uris');
  }
  const method = (doc.token_endpoint_auth_method as string | undefined) ?? 'none';
  if (method !== 'none') {
    // Secrets can't be shared via a public document; private_key_jwt is not supported.
    throw new OAuthError('invalid_client', `token_endpoint_auth_method ${method} is not supported for metadata-document clients`);
  }
  return {
    clientId,
    clientName: typeof doc.client_name === 'string' ? doc.client_name.slice(0, 100) : host,
    redirectUris,
    tokenEndpointAuthMethod: 'none',
    ...(typeof doc.client_uri === 'string' ? { clientUri: doc.client_uri } : {}),
    kind: 'cimd',
  };
}

export async function loadClient(clientId: string | undefined): Promise<OAuthClient> {
  if (!clientId || clientId.length > 512) throw new OAuthError('invalid_client', 'Missing or invalid client_id');
  if (clientId.startsWith('https://')) return fetchClientMetadataDocument(clientId);
  const snap = await db().doc(`aiOAuthClients/${encodeURIComponent(clientId)}`).get();
  if (!snap.exists) throw new OAuthError('invalid_client', 'Unknown client_id', 401);
  return snap.data() as OAuthClient;
}

/** RFC 7591 dynamic client registration. */
export async function registerClient(body: Record<string, unknown>) {
  const redirectUris = Array.isArray(body.redirect_uris) ? (body.redirect_uris as unknown[]) : [];
  if (
    redirectUris.length === 0 ||
    redirectUris.length > 10 ||
    !redirectUris.every((u): u is string => typeof u === 'string' && u.length < 2000 && validateRedirectUri(u))
  ) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https (or http on localhost) URLs');
  }
  const requestedMethod = (body.token_endpoint_auth_method as string | undefined) ?? 'client_secret_basic';
  const method: OAuthClient['tokenEndpointAuthMethod'] =
    requestedMethod === 'none' || requestedMethod === 'client_secret_post' ? requestedMethod : 'client_secret_basic';
  const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code', 'refresh_token'];
  if (!grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
    throw new OAuthError('invalid_client_metadata', 'Only authorization_code and refresh_token grants are supported');
  }
  const clientId = randomToken('tgc_');
  const secret = method === 'none' ? undefined : randomToken('tgs_');
  const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 100) : 'AI assistant';
  const client: OAuthClient = {
    clientId,
    clientName,
    redirectUris: redirectUris as string[],
    tokenEndpointAuthMethod: method,
    ...(secret ? { secretHash: sha256(secret) } : {}),
    ...(typeof body.client_uri === 'string' && body.client_uri.startsWith('https://') ? { clientUri: body.client_uri.slice(0, 300) } : {}),
    kind: 'dcr',
  };
  await db()
    .doc(`aiOAuthClients/${encodeURIComponent(clientId)}`)
    .set({ ...client, createdAt: admin.firestore.FieldValue.serverTimestamp() });
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_name: clientName,
    redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
    scope: [...ALL_SCOPES, OFFLINE_ACCESS].join(' '),
  };
}

/** Verifies client authentication at the token/revocation endpoints. */
export function authenticateClient(
  client: OAuthClient,
  presented: { secret?: string; method: 'none' | 'client_secret_post' | 'client_secret_basic' }
): void {
  if (client.tokenEndpointAuthMethod === 'none') return;
  if (!presented.secret || !client.secretHash || !safeEqual(sha256(presented.secret), client.secretHash)) {
    throw new OAuthError('invalid_client', 'Client authentication failed', 401);
  }
}

/* ------------------------------------------------------------ authorization */

export interface AuthorizationRequestDoc {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: Scope[];
  resource: string;
  expireAt: admin.firestore.Timestamp;
}

export function normalizeResource(resource: string | undefined): string {
  const canonical = mcpResourceUrl();
  if (!resource) return canonical;
  if (resource.replace(/\/+$/, '') === canonical) return canonical;
  throw new OAuthError('invalid_target', 'Unknown resource; this server only protects ' + canonical);
}

/** An /authorize error that is reported to the client via its redirect_uri. */
export class RedirectableError extends OAuthError {
  constructor(
    error: string,
    description: string,
    public readonly redirectUri: string,
    public readonly state: string | undefined
  ) {
    super(error, description);
  }
}

/**
 * Validates an /authorize request. Client and redirect_uri problems are NOT
 * redirected (they'd be an open redirect); everything else is reported to the client.
 */
export async function startAuthorization(q: Record<string, string | undefined>): Promise<{ requestId: string }> {
  const client = await loadClient(q.client_id);
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    throw new OAuthError('invalid_request', 'redirect_uri is missing or not registered for this client');
  }
  const redirectErr = (error: string, description: string) =>
    new RedirectableError(error, description, redirectUri, q.state);
  if (q.response_type !== 'code') throw redirectErr('unsupported_response_type', 'Only response_type=code is supported');
  if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) {
    throw redirectErr('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  let resource: string;
  try {
    resource = normalizeResource(q.resource);
  } catch (e) {
    throw redirectErr('invalid_target', (e as Error).message);
  }
  const requestId = randomToken('');
  const doc: AuthorizationRequestDoc = {
    clientId: client.clientId,
    clientName: client.clientName,
    redirectUri,
    state: q.state ?? null,
    codeChallenge: q.code_challenge,
    scopes: parseRequestedScopes(q.scope),
    resource,
    expireAt: Timestamp.fromMillis(Date.now() + AUTH_REQUEST_TTL_SEC * 1000),
  };
  await db().doc(`aiOAuthRequests/${requestId}`).set(doc);
  return { requestId };
}

export function buildRedirect(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  u.searchParams.set('iss', appOrigin());
  return u.toString();
}

/** Public details of a pending request, for the consent screen. */
export async function describeRequest(requestId: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(requestId)) throw new OAuthError('invalid_request', 'Invalid request id', 404);
  const snap = await db().doc(`aiOAuthRequests/${requestId}`).get();
  const doc = snap.data() as AuthorizationRequestDoc | undefined;
  if (!doc || doc.expireAt.toMillis() < Date.now()) {
    throw new OAuthError('invalid_request', 'This connection request has expired. Start again from your AI assistant.', 404);
  }
  return {
    clientName: doc.clientName,
    redirectHost: new URL(doc.redirectUri).host,
    scopes: doc.scopes.map((s) => ({ scope: s, description: SCOPE_DESCRIPTIONS[s] })),
    expiresAt: doc.expireAt.toMillis(),
  };
}

/** The signed-in user approves or denies. Returns the URL to send the browser to. */
export async function decide(
  uid: string,
  requestId: string,
  approve: boolean,
  grantedScopes: string[] | undefined
): Promise<string> {
  const ref = db().doc(`aiOAuthRequests/${requestId}`);
  const doc = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.data() as AuthorizationRequestDoc | undefined;
    if (!d || d.expireAt.toMillis() < Date.now()) {
      throw new OAuthError('invalid_request', 'This connection request has expired. Start again from your AI assistant.', 404);
    }
    tx.delete(ref);
    return d;
  });
  if (!approve) {
    return buildRedirect(doc.redirectUri, { error: 'access_denied', error_description: 'The user denied access', state: doc.state });
  }
  const scopes = (grantedScopes ?? doc.scopes).filter(isScope).filter((s) => doc.scopes.includes(s));
  if (scopes.length === 0) {
    return buildRedirect(doc.redirectUri, { error: 'access_denied', error_description: 'No permissions were granted', state: doc.state });
  }
  const code = randomToken('tgac_');
  await db().doc(`aiOAuthCodes/${sha256(code)}`).set({
    uid,
    clientId: doc.clientId,
    clientName: doc.clientName,
    redirectUri: doc.redirectUri,
    codeChallenge: doc.codeChallenge,
    scopes,
    resource: doc.resource,
    expireAt: Timestamp.fromMillis(Date.now() + AUTH_CODE_TTL_SEC * 1000),
  });
  return buildRedirect(doc.redirectUri, { code, state: doc.state });
}

/* -------------------------------------------------------------------- tokens */

interface TokenDoc {
  type: 'access' | 'refresh';
  uid: string;
  clientId: string;
  clientName: string;
  scopes: Scope[];
  resource: string;
  expireAt: admin.firestore.Timestamp;
  createdAt: admin.firestore.Timestamp;
}

async function issueTokens(grant: Omit<TokenDoc, 'type' | 'expireAt' | 'createdAt'>) {
  const access = randomToken('tgat_');
  const refresh = randomToken('tgrt_');
  const now = Date.now();
  const batch = db().batch();
  batch.set(db().doc(`aiOAuthTokens/${sha256(access)}`), {
    ...grant,
    type: 'access',
    createdAt: Timestamp.fromMillis(now),
    expireAt: Timestamp.fromMillis(now + ACCESS_TOKEN_TTL_SEC * 1000),
  } satisfies TokenDoc);
  batch.set(db().doc(`aiOAuthTokens/${sha256(refresh)}`), {
    ...grant,
    type: 'refresh',
    createdAt: Timestamp.fromMillis(now),
    expireAt: Timestamp.fromMillis(now + REFRESH_TOKEN_TTL_SEC * 1000),
  } satisfies TokenDoc);
  await batch.commit();
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SEC,
    refresh_token: refresh,
    scope: grant.scopes.join(' '),
  };
}

export async function exchangeCode(
  client: OAuthClient,
  p: { code?: string; redirect_uri?: string; code_verifier?: string; resource?: string }
) {
  if (!p.code || !p.code_verifier) throw new OAuthError('invalid_request', 'code and code_verifier are required');
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier)) throw new OAuthError('invalid_grant', 'Invalid code_verifier');
  const ref = db().doc(`aiOAuthCodes/${sha256(p.code)}`);
  const code = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref); // single use
    return snap.data() as {
      uid: string; clientId: string; clientName: string; redirectUri: string;
      codeChallenge: string; scopes: Scope[]; resource: string; expireAt: admin.firestore.Timestamp;
    };
  });
  if (!code || code.expireAt.toMillis() < Date.now()) throw new OAuthError('invalid_grant', 'Authorization code is invalid or expired');
  if (code.clientId !== client.clientId) throw new OAuthError('invalid_grant', 'Code was issued to another client');
  if (p.redirect_uri && p.redirect_uri !== code.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri mismatch');
  if (!safeEqual(sha256b64url(p.code_verifier), code.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
  if (p.resource && normalizeResource(p.resource) !== code.resource) throw new OAuthError('invalid_target', 'resource mismatch');
  return issueTokens({ uid: code.uid, clientId: code.clientId, clientName: code.clientName, scopes: code.scopes, resource: code.resource });
}

export async function refresh(client: OAuthClient, p: { refresh_token?: string; scope?: string; resource?: string }) {
  if (!p.refresh_token) throw new OAuthError('invalid_request', 'refresh_token is required');
  const ref = db().doc(`aiOAuthTokens/${sha256(p.refresh_token)}`);
  const old = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref); // rotation: each refresh token works once
    return snap.data() as TokenDoc;
  });
  if (!old || old.type !== 'refresh' || old.expireAt.toMillis() < Date.now()) {
    throw new OAuthError('invalid_grant', 'Refresh token is invalid or expired');
  }
  if (old.clientId !== client.clientId) throw new OAuthError('invalid_grant', 'Token was issued to another client');
  if (p.resource && normalizeResource(p.resource) !== old.resource) throw new OAuthError('invalid_target', 'resource mismatch');
  const user = await admin.auth().getUser(old.uid).catch(() => null);
  if (!user || user.disabled) throw new OAuthError('invalid_grant', 'The account is no longer active');
  let scopes = old.scopes;
  if (p.scope) {
    const requested = p.scope.split(/\s+/).filter(isScope);
    scopes = old.scopes.filter((s) => requested.includes(s)); // may only narrow
  }
  return issueTokens({ uid: old.uid, clientId: old.clientId, clientName: old.clientName, scopes, resource: old.resource });
}

export async function revokeToken(client: OAuthClient, token: string | undefined): Promise<void> {
  if (!token) return;
  const ref = db().doc(`aiOAuthTokens/${sha256(token)}`);
  const snap = await ref.get();
  if (snap.exists && (snap.data() as TokenDoc).clientId === client.clientId) await ref.delete();
}

export interface VerifiedToken {
  uid: string;
  clientId: string;
  clientName: string;
  scopes: Scope[];
  expiresAt: number;
}

/** Validates a bearer access token for the MCP resource. */
export async function verifyAccessToken(token: string): Promise<VerifiedToken | null> {
  if (!/^tgat_[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const snap = await db().doc(`aiOAuthTokens/${sha256(token)}`).get();
  const t = snap.data() as TokenDoc | undefined;
  if (!t || t.type !== 'access' || t.expireAt.toMillis() < Date.now()) return null;
  if (t.resource !== mcpResourceUrl()) return null;
  return { uid: t.uid, clientId: t.clientId, clientName: t.clientName, scopes: t.scopes, expiresAt: t.expireAt.toMillis() };
}

/* ------------------------------------------------- user-managed connections */

/** Connected AI apps for the user (grouped tokens), for the /connect-ai page. */
export async function listConnections(uid: string) {
  const snap = await db().collection('aiOAuthTokens').where('uid', '==', uid).get();
  const byClient = new Map<string, { clientId: string; clientName: string; scopes: Set<string>; lastIssued: number; expires: number }>();
  for (const d of snap.docs) {
    const t = d.data() as TokenDoc;
    if (t.expireAt.toMillis() < Date.now()) continue;
    const c = byClient.get(t.clientId) ?? { clientId: t.clientId, clientName: t.clientName, scopes: new Set(), lastIssued: 0, expires: 0 };
    t.scopes.forEach((s) => c.scopes.add(s));
    c.lastIssued = Math.max(c.lastIssued, t.createdAt.toMillis());
    c.expires = Math.max(c.expires, t.expireAt.toMillis());
    byClient.set(t.clientId, c);
  }
  return Array.from(byClient.values()).map((c) => ({
    clientId: c.clientId,
    clientName: c.clientName,
    scopes: Array.from(c.scopes),
    connectedAt: c.lastIssued,
    expiresAt: c.expires,
  }));
}

/** Revokes every token the user granted to one client. */
export async function disconnect(uid: string, clientId: string): Promise<number> {
  const snap = await db().collection('aiOAuthTokens').where('uid', '==', uid).get();
  const batch = db().batch();
  let n = 0;
  for (const d of snap.docs) {
    if ((d.data() as TokenDoc).clientId === clientId) {
      batch.delete(d.ref);
      n++;
    }
  }
  if (n) await batch.commit();
  return n;
}
