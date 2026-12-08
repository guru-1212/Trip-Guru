'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Bot, Check, Copy, Loader2, Plug, ShieldCheck, Unplug } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { getFirebaseAuth } from '@/firebase/config';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { rememberAfterLogin } from '@/lib/ai/afterLogin';

/**
 * /connect-ai
 *  - with ?request=…  → OAuth consent screen shown when ChatGPT / Claude / Gemini asks
 *    to connect to Trip Guru (the MCP server's authorization step).
 *  - without          → the MCP URL to paste into an assistant, and the list of
 *    connected assistants with a Disconnect button.
 */

interface RequestInfo {
  clientName: string;
  redirectHost: string;
  scopes: { scope: string; description: string }[];
  expiresAt: number;
}

interface Connection {
  clientId: string;
  clientName: string;
  scopes: string[];
  connectedAt: number;
  expiresAt: number;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getFirebaseAuth().currentUser?.getIdToken();
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
    cache: 'no-store',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error_description?: string }).error_description ?? `Request failed (${res.status})`);
  return body as T;
}

function SignInPrompt({ returnTo, what }: { returnTo: string; what: string }) {
  const router = useRouter();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in to Trip Guru</CardTitle>
        <CardDescription>{what}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button
          onClick={() => {
            rememberAfterLogin(returnTo);
            router.push('/login');
          }}
        >
          Sign in
        </Button>
      </CardContent>
    </Card>
  );
}

function Consent({ requestId }: { requestId: string }) {
  const [info, setInfo] = useState<RequestInfo | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);

  useEffect(() => {
    api<RequestInfo>(`/mcp-auth/request?id=${encodeURIComponent(requestId)}`)
      .then((r) => {
        setInfo(r);
        // Read access pre-selected; writes are opt-in.
        setSelected(new Set(r.scopes.map((s) => s.scope).filter((s) => s.endsWith(':read'))));
      })
      .catch((e: Error) => setError(e.message));
  }, [requestId]);

  const respond = async (approve: boolean) => {
    setWorking(true);
    setError('');
    try {
      const r = await api<{ redirect: string }>('/mcp-auth/decision', {
        method: 'POST',
        body: JSON.stringify({ request_id: requestId, approve, scopes: Array.from(selected) }),
      });
      window.location.href = r.redirect;
    } catch (e) {
      setError((e as Error).message);
      setWorking(false);
    }
  };

  if (error && !info) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Connection request not found</CardTitle>
          <CardDescription>{error}</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (!info) return <Loader2 className="h-6 w-6 animate-spin mx-auto" />;

  const toggle = (s: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" />
          {info.clientName} wants to access your Trip Guru account
        </CardTitle>
        <CardDescription>
          It will act only for you and will send you back to <strong>{info.redirectHost}</strong>. Only allow this if you
          just started connecting from that assistant.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          {info.scopes.map((s) => (
            <label key={s.scope} className="flex items-start gap-3 rounded-lg border border-border p-3 cursor-pointer">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={selected.has(s.scope)} onChange={() => toggle(s.scope)} />
              <span>
                <span className="block text-sm font-medium">{s.description}</span>
                <span className="block text-xs text-muted-foreground">
                  {s.scope}
                  {s.scope.endsWith(':write') ? ' — the assistant still asks before each change' : ''}
                </span>
              </span>
            </label>
          ))}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-2">
          <Button onClick={() => respond(true)} disabled={working || selected.size === 0}>
            {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Allow
          </Button>
          <Button variant="outline" onClick={() => respond(false)} disabled={working}>
            Deny
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">You can disconnect it any time from this page.</p>
      </CardContent>
    </Card>
  );
}

function Manage() {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const mcpUrl = typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '/mcp';

  const load = useCallback(() => {
    api<{ connections: Connection[] }>('/mcp-auth/connections')
      .then((r) => setConnections(r.connections))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const disconnect = async (clientId: string) => {
    await api('/mcp-auth/disconnect', { method: 'POST', body: JSON.stringify({ client_id: clientId }) }).catch((e: Error) =>
      setError(e.message)
    );
    load();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plug className="h-5 w-5 text-primary" /> Connect an AI assistant
          </CardTitle>
          <CardDescription>
            Add Trip Guru as a custom connector / MCP server in an AI assistant using this URL. You will be sent back here
            to approve access.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex gap-2">
            <code className="flex-1 rounded-md border border-border bg-muted px-3 py-2 text-sm break-all">{mcpUrl}</code>
            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard.writeText(mcpUrl);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </Button>
          </div>
          <ul className="list-disc pl-5 text-sm space-y-1 text-muted-foreground">
            <li>
              <strong>ChatGPT</strong> (web): Plugins / Apps → add a custom MCP server → paste the URL → OAuth. Needs a
              plan with custom MCP support (not the Free plan); Pro allows read-only.
            </li>
            <li>
              <strong>Claude</strong>: Settings → Connectors → Add custom connector → paste the URL.
            </li>
            <li>
              <strong>Gemini app</strong>: Settings → Connected Apps → add an MCP server (currently US only).
            </li>
          </ul>
          <p className="text-sm">
            Or use the built-in assistant:{' '}
            <Link href="/fittrack/ask-ai" className="text-primary font-medium inline-flex items-center gap-1">
              <Bot className="h-4 w-4" /> Ask AI
            </Link>
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connected assistants</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!connections && !error && <Loader2 className="h-5 w-5 animate-spin" />}
          {connections?.length === 0 && <p className="text-sm text-muted-foreground">No assistants are connected.</p>}
          {connections?.map((c) => (
            <div key={c.clientId} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
              <div>
                <p className="font-medium">{c.clientName}</p>
                <p className="text-xs text-muted-foreground">
                  {c.scopes.join(', ')} · since {new Date(c.connectedAt).toLocaleDateString()}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => disconnect(c.clientId)}>
                <Unplug className="h-4 w-4" /> Disconnect
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function ConnectAiInner() {
  const params = useSearchParams();
  const requestId = params.get('request');
  const { isAuthenticated, initialized } = useAuth();
  const returnTo = requestId ? `/connect-ai?request=${encodeURIComponent(requestId)}` : '/connect-ai';

  if (!initialized) return <Loader2 className="h-6 w-6 animate-spin mx-auto" />;
  if (!isAuthenticated) {
    return (
      <SignInPrompt
        returnTo={returnTo}
        what={requestId ? 'An AI assistant is asking to connect to your account. Sign in to review the request.' : 'Sign in to manage connected AI assistants.'}
      />
    );
  }
  return requestId ? <Consent requestId={requestId} /> : <Manage />;
}

export default function ConnectAiPage() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-xl px-4 py-10 space-y-6">
        <Link href="/fittrack/dashboard" className="text-sm text-muted-foreground">
          ← Trip Guru
        </Link>
        <Suspense fallback={<Loader2 className="h-6 w-6 animate-spin mx-auto" />}>
          <ConnectAiInner />
        </Suspense>
      </div>
    </main>
  );
}
