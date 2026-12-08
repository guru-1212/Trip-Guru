'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bot, Check, Loader2, Maximize2, Plug, Send, Sparkles, Trash2, Wrench, X } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { SimpleMarkdown } from '@/components/ai/SimpleMarkdown';
import { cn } from '@/lib/utils';
import {
  askAiErrorMessage,
  callAskAi,
  type AskAiActivity,
  type AskAiContent,
  type AskAiPendingAction,
} from '@/lib/ai/askAi';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  activity?: AskAiActivity[];
  pending?: AskAiPendingAction[];
  /** callId → approved, once the user answered */
  decided?: Record<string, boolean>;
  error?: boolean;
}

interface Conversation {
  messages: ChatMessage[];
  history: AskAiContent[];
}

const SUGGESTIONS = [
  'What should I train today?',
  'How much protein have I had today, and what can I eat to hit my target?',
  'Summarise my training this week',
  'Am I neglecting any muscle group?',
  'How is my weight trending this month?',
  'Log 500 ml of water',
];

const EMPTY: Conversation = { messages: [], history: [] };
const storageKey = (uid: string) => `tg_ask_ai_v1:${uid}`;
const newId = () => Math.random().toString(36).slice(2);

function activityLabel(a: AskAiActivity) {
  if (a.status === 'awaiting_confirmation') return `${a.title} — needs your OK`;
  if (a.status === 'declined') return `${a.title} — declined`;
  return a.ok ? a.title : `${a.title} — failed`;
}

/**
 * The Ask AI chat. `page` is the full /fittrack/ask-ai screen; `panel` is the compact
 * version inside the floating Ask AI sheet. Both share the same conversation
 * (sessionStorage), and only one of them is mounted at a time.
 */
export function AskAiChat({ variant, onClose }: { variant: 'page' | 'panel'; onClose?: () => void }) {
  const { uid } = useAuth();
  const [conv, setConv] = useState<Conversation>(EMPTY);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const loadedFor = useRef<string | null>(null);
  const panel = variant === 'panel';

  // Conversation lives only in this browser tab (sessionStorage), never on the server.
  useEffect(() => {
    if (!uid || loadedFor.current === uid) return;
    loadedFor.current = uid;
    try {
      const raw = sessionStorage.getItem(storageKey(uid));
      if (raw) setConv(JSON.parse(raw) as Conversation);
    } catch {
      /* ignore corrupt storage */
    }
  }, [uid]);

  useEffect(() => {
    if (uid && loadedFor.current === uid) {
      try {
        sessionStorage.setItem(storageKey(uid), JSON.stringify(conv));
      } catch {
        /* storage full — keep working in memory */
      }
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [conv, uid, busy]);

  const send = useCallback(
    async (opts: { message?: string; decisions?: Record<string, boolean> }, current: Conversation = conv) => {
      if (busy) return;
      setBusy(true);
      const userMsg: ChatMessage | null = opts.message ? { id: newId(), role: 'user', text: opts.message } : null;
      const base: Conversation = {
        history: current.history,
        // A new message while actions are pending means they are declined.
        messages: current.messages.map((m) =>
          m.pending && !m.decided && opts.message
            ? { ...m, decided: Object.fromEntries(m.pending.map((p) => [p.callId, false])) }
            : m
        ),
      };
      if (userMsg) base.messages = [...base.messages, userMsg];
      setConv(base);
      try {
        const res = await callAskAi({ history: base.history, message: opts.message, decisions: opts.decisions });
        const reply: ChatMessage = {
          id: newId(),
          role: 'assistant',
          text: res.reply ?? (res.pendingActions?.length ? 'Please confirm before I save this:' : ''),
          activity: res.activity,
          ...(res.pendingActions?.length ? { pending: res.pendingActions } : {}),
        };
        setConv({ history: res.history, messages: [...base.messages, reply] });
      } catch (err) {
        setConv({
          history: base.history,
          messages: [...base.messages, { id: newId(), role: 'assistant', text: askAiErrorMessage(err), error: true }],
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, conv]
  );

  const submit = () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    void send({ message: text });
  };

  const decide = (msgId: string, callId: string, approved: boolean) => {
    const msg = conv.messages.find((m) => m.id === msgId);
    if (!msg?.pending) return;
    const decided = { ...(msg.decided ?? {}), [callId]: approved };
    const next: Conversation = { ...conv, messages: conv.messages.map((m) => (m.id === msgId ? { ...m, decided } : m)) };
    setConv(next);
    if (msg.pending.every((p) => p.callId in decided)) void send({ decisions: decided }, next);
  };

  const clear = () => {
    setConv(EMPTY);
    if (uid) sessionStorage.removeItem(storageKey(uid));
  };

  const header = panel ? (
    <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
      <p className="font-bold flex items-center gap-2">
        <Bot className="h-5 w-5 text-primary" /> Ask AI
      </p>
      <div className="flex items-center gap-1">
        {conv.messages.length > 0 && (
          <button type="button" className="ft-btn ft-btn--ghost ft-btn--sm" onClick={clear} disabled={busy} aria-label="New chat" title="New chat">
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        <Link href="/fittrack/ask-ai" className="ft-btn ft-btn--ghost ft-btn--sm" onClick={onClose} aria-label="Open full screen" title="Open full screen">
          <Maximize2 className="h-4 w-4" />
        </Link>
        <button type="button" className="ft-btn ft-btn--ghost ft-btn--sm" onClick={onClose} aria-label="Close Ask AI" title="Close">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  ) : (
    <div className="flex items-center justify-between gap-3 mb-4">
      <div>
        <h1 className="ft-title-lg flex items-center gap-2">
          <Bot className="h-6 w-6 text-primary" /> Ask AI
        </h1>
        <p className="ft-subtitle">Ask about your workouts, diet and progress — answers use your real Trip Guru data.</p>
      </div>
      <div className="flex gap-2">
        <Link href="/connect-ai" className="ft-btn ft-btn--ghost ft-btn--sm" title="Connect ChatGPT, Claude or Gemini">
          <Plug className="h-4 w-4" />
          <span className="hidden sm:inline">Connect other AI</span>
        </Link>
        {conv.messages.length > 0 && (
          <button type="button" className="ft-btn ft-btn--ghost ft-btn--sm" onClick={clear} disabled={busy}>
            <Trash2 className="h-4 w-4" />
            <span className="hidden sm:inline">New chat</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className={panel ? 'flex h-full min-h-0 flex-col' : 'flex flex-col min-h-[calc(100vh-12rem)]'}>
      {header}

      <div className={cn('flex-1 space-y-3', panel && 'min-h-0 overflow-y-auto overscroll-contain px-3 py-3')}>
        {conv.messages.length === 0 && (
          <div className={cn('space-y-3', !panel && 'ft-card ft-card-padded')}>
            <p className="font-semibold flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" /> Try asking
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="ft-chip text-left" onClick={() => void send({ message: s })} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Ask AI never changes your data without asking: anything it wants to log or update is shown for you to
              approve first.
            </p>
          </div>
        )}

        {conv.messages.map((m) => (
          <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
            <div
              className={
                m.role === 'user'
                  ? 'max-w-[85%] rounded-2xl rounded-br-md bg-primary text-primary-foreground px-4 py-2.5 whitespace-pre-wrap break-words'
                  : `max-w-[92%] min-w-0 overflow-x-auto ft-card px-4 py-3 ${m.error ? 'border-destructive/50 text-destructive' : ''}`
              }
            >
              {m.role === 'assistant' && m.activity && m.activity.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {m.activity.map((a, i) => (
                    <span key={i} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      <Wrench className="h-3 w-3" />
                      {activityLabel(a)}
                    </span>
                  ))}
                </div>
              )}
              {m.role === 'assistant' ? <SimpleMarkdown text={m.text} /> : m.text}
              {m.pending && (
                <div className="mt-3 space-y-2">
                  {m.pending.map((p) => {
                    const d = m.decided?.[p.callId];
                    return (
                      <div key={p.callId} className="rounded-xl border border-border bg-muted/40 p-3 space-y-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{p.title}</p>
                        <p className="text-sm">{p.preview}</p>
                        {d === undefined ? (
                          <div className="flex gap-2">
                            <button type="button" className="ft-btn ft-btn--primary ft-btn--sm" disabled={busy} onClick={() => decide(m.id, p.callId, true)}>
                              <Check className="h-4 w-4" /> Save it
                            </button>
                            <button type="button" className="ft-btn ft-btn--ghost ft-btn--sm" disabled={busy} onClick={() => decide(m.id, p.callId, false)}>
                              <X className="h-4 w-4" /> Don&apos;t save
                            </button>
                          </div>
                        ) : (
                          <p className="text-xs font-semibold">{d ? 'Approved' : 'Declined'}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ))}

        {busy && (
          <div className="flex justify-start">
            <div className="ft-card px-4 py-3 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking your data…
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className={
          panel
            ? 'flex gap-2 items-end border-t border-border p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]'
            : 'sticky bottom-20 lg:bottom-4 mt-4 flex gap-2 items-end ft-card p-2'
        }
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          className="ft-textarea flex-1 min-h-[44px] max-h-40 resize-none border-0 bg-transparent focus:ring-0 text-base sm:text-sm"
          rows={1}
          maxLength={4000}
          placeholder="Ask about your training, diet or progress…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          disabled={busy}
          aria-label="Message"
        />
        <button type="submit" className="ft-btn ft-btn--primary ft-btn--icon" disabled={busy || !input.trim()} aria-label="Send">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </form>
      {!panel && (
        <p className="mt-2 text-[11px] text-center text-muted-foreground">
          AI can make mistakes — numbers come from your logs, advice is general guidance, not medical advice.
        </p>
      )}
    </div>
  );
}
