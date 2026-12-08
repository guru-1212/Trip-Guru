/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * End-to-end over real HTTP: OAuth discovery → dynamic client registration →
 * authorize → consent decision → PKCE token exchange → MCP initialize / tools/list /
 * tools/call with the official MCP client → refresh rotation → revocation.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mcp } from '../src/ai/mcp/http';
import { ALICE, BOB, get, seed, today } from './helpers';

let server: Server;
let base = '';

before(async () => {
  seed();
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.all('*', (req, res) => (mcp as any)(req, res));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.AI_APP_ORIGIN = base;
});

after(() => server?.close());

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const redirectUri = 'https://chat.example.com/oauth/callback';
let clientId = '';
let clientSecret = '';
let accessToken = '';
let refreshToken = '';

async function form(path: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body),
  });
}

async function authorizeFor(uid: string, scope?: string) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${base}/mcp`,
    ...(scope ? { scope } : {}),
  });
  const res = await fetch(`${base}/mcp-auth/authorize?${q}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const consent = new URL(res.headers.get('location')!);
  assert.equal(consent.pathname, '/connect-ai');
  const requestId = consent.searchParams.get('request')!;
  const decision = await fetch(`${base}/mcp-auth/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer test-id-token:${uid}` },
    body: JSON.stringify({ request_id: requestId, approve: true }),
  });
  assert.equal(decision.status, 200);
  const redirect = new URL((await decision.json()).redirect);
  assert.equal(redirect.searchParams.get('state'), 'xyz');
  assert.equal(redirect.searchParams.get('iss'), base);
  return redirect.searchParams.get('code')!;
}

test('unauthenticated MCP request gets 401 with resource metadata pointer', async () => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
  assert.match(res.headers.get('www-authenticate')!, /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);
  const bad = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: 'Bearer tgat_forged' }, body: '{}' });
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get('www-authenticate')!, /invalid_token/);
});

test('discovery metadata (RFC 9728 / RFC 8414)', async () => {
  const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(prm.resource, `${base}/mcp`);
  assert.deepEqual(prm.authorization_servers, [base]);
  const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(as.issuer, base);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.ok(as.registration_endpoint);
});

test('dynamic client registration validates redirect URIs', async () => {
  const bad = await fetch(`${base}/mcp-auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: ['http://evil.example.com/cb'] }),
  });
  assert.equal(bad.status, 400);
  const res = await fetch(`${base}/mcp-auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Test Assistant', redirect_uris: [redirectUri], token_endpoint_auth_method: 'client_secret_post' }),
  });
  assert.equal(res.status, 201);
  const reg = await res.json();
  clientId = reg.client_id;
  clientSecret = reg.client_secret;
  assert.ok(clientId && clientSecret);
  // Only a hash of the secret is stored.
  assert.doesNotMatch(JSON.stringify(get(`aiOAuthClients/${clientId}`)), new RegExp(clientSecret));
});

test('authorize rejects unregistered redirect URIs without redirecting', async () => {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'https://evil.example.com/cb', code_challenge: challenge, code_challenge_method: 'S256' });
  const res = await fetch(`${base}/mcp-auth/authorize?${q}`, { redirect: 'manual' });
  assert.equal(res.status, 400);
});

test('authorize without PKCE is reported to the client', async () => {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state: 's1' });
  const res = await fetch(`${base}/mcp-auth/authorize?${q}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('location')!);
  assert.equal(loc.searchParams.get('error'), 'invalid_request');
  assert.equal(loc.searchParams.get('state'), 's1');
});

test('consent decision requires a signed-in user', async () => {
  const res = await fetch(`${base}/mcp-auth/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'whatever-whatever-whatever', approve: true }),
  });
  assert.equal(res.status, 401);
});

test('token exchange enforces PKCE and single-use codes', async () => {
  const code = await authorizeFor(ALICE);
  const wrong = await form('/mcp-auth/token', { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret, code_verifier: randomBytes(32).toString('base64url') });
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).error, 'invalid_grant');
  // The failed attempt consumed the code (single use).
  const code2 = await authorizeFor(ALICE);
  const badSecret = await form('/mcp-auth/token', { grant_type: 'authorization_code', code: code2, redirect_uri: redirectUri, client_id: clientId, client_secret: 'nope', code_verifier: verifier });
  assert.equal(badSecret.status, 401);
  const code3 = await authorizeFor(ALICE);
  const res = await form('/mcp-auth/token', { grant_type: 'authorization_code', code: code3, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret, code_verifier: verifier, resource: `${base}/mcp` });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const tok = await res.json();
  assert.equal(tok.token_type, 'Bearer');
  accessToken = tok.access_token;
  refreshToken = tok.refresh_token;
  const replay = await form('/mcp-auth/token', { grant_type: 'authorization_code', code: code3, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret, code_verifier: verifier });
  assert.equal(replay.status, 400);
});

async function connect(token: string) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

test('MCP: initialize, list tools with annotations, call a read tool', async () => {
  const client = await connect(accessToken);
  const { tools } = await client.listTools();
  assert.ok(tools.length >= 30);
  const logFood = tools.find((t) => t.name === 'log_food')!;
  assert.equal(logFood.annotations?.readOnlyHint, false);
  assert.ok((logFood.inputSchema.properties as any).confirm);
  const history = tools.find((t) => t.name === 'get_workout_history')!;
  assert.equal(history.annotations?.readOnlyHint, true);

  const res: any = await client.callTool({ name: 'get_workout_history', arguments: {} });
  assert.equal(res.isError, false);
  assert.deepEqual(res.structuredContent.data.workouts.map((w: any) => w.id).sort(), ['a1', 'a2']);
  await client.close();
});

test('MCP: write tool previews first, saves only with confirm=true', async () => {
  const client = await connect(accessToken);
  const preview: any = await client.callTool({ name: 'log_water', arguments: { amount_ml: 300 } });
  assert.equal(preview.structuredContent.status, 'confirmation_required');
  assert.equal(get(`users/${ALICE}/waterLogs/${today()}`), undefined);
  const saved: any = await client.callTool({ name: 'log_water', arguments: { amount_ml: 300, confirm: true } });
  assert.equal(saved.structuredContent.ok, true);
  assert.equal(get(`users/${ALICE}/waterLogs/${today()}`).totalMl, 300);
  assert.equal(get(`users/${BOB}/waterLogs/${today()}`), undefined);
  await client.close();
});

test('MCP: narrowed scopes hide tools', async () => {
  const code = await authorizeFor(BOB, 'workouts:read');
  const tok = await (await form('/mcp-auth/token', { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret, code_verifier: verifier })).json();
  const client = await connect(tok.access_token);
  const { tools } = await client.listTools();
  assert.ok(tools.every((t) => !t.name.startsWith('log_')), 'no write tools without write scope');
  assert.ok(!tools.some((t) => t.name === 'get_daily_diet'), 'no nutrition tools');
  const res: any = await client.callTool({ name: 'get_workout_history', arguments: {} });
  assert.deepEqual(res.structuredContent.data.workouts.map((w: any) => w.id), ['b1'], "Bob's token sees Bob's data");
  await client.close();
});

test('refresh token rotation and revocation', async () => {
  const r1 = await form('/mcp-auth/token', { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
  assert.equal(r1.status, 200);
  const t1 = await r1.json();
  const reuse = await form('/mcp-auth/token', { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
  assert.equal(reuse.status, 400, 'old refresh token no longer works');

  const ok = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${t1.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.notEqual(ok.status, 401);

  await form('/mcp-auth/revoke', { token: t1.access_token, client_id: clientId, client_secret: clientSecret });
  const revoked = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${t1.access_token}`, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(revoked.status, 401);
});

test('user can list and disconnect connected assistants', async () => {
  const headers = { 'content-type': 'application/json', authorization: `Bearer test-id-token:${ALICE}` };
  const list = await (await fetch(`${base}/mcp-auth/connections`, { headers })).json();
  assert.ok(list.connections.some((c: any) => c.clientName === 'Test Assistant'));
  const res = await (await fetch(`${base}/mcp-auth/disconnect`, { method: 'POST', headers, body: JSON.stringify({ client_id: clientId }) })).json();
  assert.ok(res.removed >= 1);
  const after = await (await fetch(`${base}/mcp-auth/connections`, { headers })).json();
  assert.equal(after.connections.length, 0);
});

test('metadata-document clients must be public https URLs (SSRF guard)', async () => {
  for (const id of ['http://example.com/client.json', 'https://127.0.0.1/client.json', 'https://localhost/client.json']) {
    const q = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256' });
    const res = await fetch(`${base}/mcp-auth/authorize?${q}`, { redirect: 'manual' });
    assert.equal(res.status, 400, id);
  }
});
