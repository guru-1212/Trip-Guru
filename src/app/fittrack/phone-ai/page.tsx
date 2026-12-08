'use client';

/**
 * Step 1 of on-device Ask AI: a speed test. Downloads a small open model into the browser
 * (WebLLM on WebGPU), asks it questions about SAMPLE data and reports how fast and how
 * accurate it is on this phone. It reads and writes none of the user's data.
 */
import { useEffect, useRef, useState } from 'react';
import { Cpu, Download, Loader2, Play, Trash2 } from 'lucide-react';
import type { MLCEngine } from '@mlc-ai/web-llm';

const MODELS = [
  { key: 'tiny', label: 'Tiny · SmolLM2 360M', f16: 'SmolLM2-360M-Instruct-q4f16_1-MLC', f32: 'SmolLM2-360M-Instruct-q4f32_1-MLC' },
  { key: 'small', label: 'Small · Llama 3.2 1B', f16: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', f32: 'Llama-3.2-1B-Instruct-q4f32_1-MLC' },
  { key: 'medium', label: 'Medium · Qwen3 1.7B', f16: 'Qwen3-1.7B-q4f16_1-MLC', f32: 'Qwen3-1.7B-q4f32_1-MLC' },
  { key: 'large', label: 'Large · Llama 3.2 3B', f16: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', f32: 'Llama-3.2-3B-Instruct-q4f32_1-MLC' },
] as const;

const SYSTEM =
  'You are a fitness assistant. Answer in 2-3 short sentences using only the DATA given. ' +
  'Copy numbers exactly. Do not calculate new numbers.';

/** Same shape the real version will send: numbers already worked out by app code. */
const TESTS = [
  {
    question: 'How much protein is left today?',
    data: 'Protein eaten today: 82 g. Daily target: 126 g. Remaining: 44 g.',
    expect: '44 g left (82 g of 126 g)',
  },
  {
    question: 'How was my training this week?',
    data: 'Workouts this week: 3 (Mon chest+back, Wed legs, Fri shoulders). Total sets: 48. Last week: 2 workouts.',
    expect: '3 workouts, 48 sets, one more than last week',
  },
  {
    question: 'What should I eat to finish my protein?',
    data: 'Protein remaining: 44 g. Options: paneer 100 g = 18 g protein; 3 egg whites = 11 g protein; curd 200 g = 7 g protein.',
    expect: 'suggests foods from the list with their own protein values',
  },
];

interface Result {
  question: string;
  expect: string;
  answer: string;
  firstWordSec?: number;
  totalSec?: number;
  tokensPerSec?: number;
}

interface Device {
  webgpu: boolean;
  f16: boolean;
  gpu: string;
  ramGb?: number;
}

export default function PhoneAiTestPage() {
  const [device, setDevice] = useState<Device | null>(null);
  const [modelKey, setModelKey] = useState<(typeof MODELS)[number]['key']>('tiny');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [loadSec, setLoadSec] = useState<number | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState('');
  const engineRef = useRef<MLCEngine | null>(null);
  const gpuLog = useRef('');

  // WebLLM only reports WHY the graphics chip dropped the model through console.error.
  useEffect(() => {
    const original = console.error;
    console.error = (...args: unknown[]) => {
      if (/device lost|webgpu/i.test(String(args[0]))) {
        gpuLog.current = args
          .map((a) => {
            const info = a as { reason?: string; message?: string } | null;
            return info && typeof info === 'object' ? [info.reason, info.message].filter(Boolean).join(': ') : String(a);
          })
          .join(' ');
      }
      original(...args);
    };
    return () => {
      console.error = original;
    };
  }, []);

  /** A lost graphics device disposes the model, so drop it and let the user load again. */
  const fail = (e: unknown) => {
    const message = (e as Error)?.message || String(e);
    setError([message, gpuLog.current].filter(Boolean).join(' — '));
    if (/disposed|device.*lost|lost.*device/i.test(`${message} ${gpuLog.current}`)) {
      engineRef.current = null;
      setLoaded(null);
    }
  };

  const model = MODELS.find((m) => m.key === modelKey)!;
  const modelId = device?.f16 ? model.f16 : model.f32;

  useEffect(() => {
    (async () => {
      const nav = navigator as unknown as {
        deviceMemory?: number;
        gpu?: { requestAdapter: () => Promise<null | { features: Set<string>; info?: { vendor?: string; architecture?: string } }> };
      };
      const adapter = nav.gpu ? await nav.gpu.requestAdapter().catch(() => null) : null;
      setDevice({
        webgpu: Boolean(adapter),
        f16: Boolean(adapter?.features.has('shader-f16')),
        gpu: [adapter?.info?.vendor, adapter?.info?.architecture].filter(Boolean).join(' ') || 'unknown',
        ramGb: nav.deviceMemory,
      });
    })();
    return () => {
      void engineRef.current?.unload();
    };
  }, []);

  const load = async () => {
    setBusy(true);
    setError('');
    setResults([]);
    gpuLog.current = '';
    const started = performance.now();
    try {
      // Ask the browser not to evict the downloaded model when storage runs low.
      await navigator.storage?.persist?.();
      const { CreateMLCEngine } = await import('@mlc-ai/web-llm');
      await engineRef.current?.unload();
      engineRef.current = null;
      setLoaded(null);
      // A short context window needs much less graphics memory than the default 4096.
      engineRef.current = await CreateMLCEngine(
        modelId,
        { initProgressCallback: (p) => setStatus(p.text) },
        { context_window_size: 1024 }
      );
      setLoaded(modelId);
      setLoadSec((performance.now() - started) / 1000);
      setStatus('');
    } catch (e) {
      fail(e);
      setStatus('');
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setBusy(true);
    setError('');
    gpuLog.current = '';
    const done: Result[] = [];
    try {
      for (const t of TESTS) {
        const started = performance.now();
        let firstWordSec: number | undefined;
        let tokensPerSec: number | undefined;
        let answer = '';
        const stream = await engine.chat.completions.create({
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `DATA: ${t.data}\n\nQUESTION: ${t.question}` },
          ],
          stream: true,
          stream_options: { include_usage: true },
          temperature: 0.2,
          max_tokens: 160,
          ...(modelId.startsWith('Qwen3') ? { extra_body: { enable_thinking: false } } : {}),
        });
        for await (const chunk of stream) {
          const piece = chunk.choices[0]?.delta?.content ?? '';
          if (piece && firstWordSec === undefined) firstWordSec = (performance.now() - started) / 1000;
          answer += piece;
          if (chunk.usage) tokensPerSec = chunk.usage.extra?.decode_tokens_per_s;
          setResults([...done, { question: t.question, expect: t.expect, answer: clean(answer) }]);
        }
        done.push({
          question: t.question,
          expect: t.expect,
          answer: clean(answer),
          firstWordSec,
          tokensPerSec,
          totalSec: (performance.now() - started) / 1000,
        });
        setResults([...done]);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const { deleteModelAllInfoInCache } = await import('@mlc-ai/web-llm');
      await engineRef.current?.unload();
      engineRef.current = null;
      await deleteModelAllInfoInCache(modelId);
      setLoaded(null);
      setResults([]);
      setStatus('Model removed from this phone.');
    } catch (e) {
      setError((e as Error)?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="ft-title-lg flex items-center gap-2">
          <Cpu className="h-6 w-6 text-primary" /> Phone AI speed test
        </h1>
        <p className="ft-subtitle">Runs an AI model inside this phone, using sample data only.</p>
      </div>

      <div className="ft-card ft-card-padded space-y-1 text-sm">
        {!device ? (
          <p>Checking this phone…</p>
        ) : (
          <>
            <p>Graphics support (WebGPU): <b>{device.webgpu ? 'Yes' : 'No'}</b></p>
            <p>Graphics chip: <b>{device.gpu}</b></p>
            <p>16-bit support: <b>{device.f16 ? 'Yes' : 'No (using larger files)'}</b></p>
            {device.ramGb && <p>Memory reported by browser: <b>{device.ramGb} GB or more</b></p>}
            {!device.webgpu && (
              <p className="text-destructive">This browser can&apos;t run the model. Update Chrome and open this page in it.</p>
            )}
          </>
        )}
      </div>

      <div className="ft-card ft-card-padded space-y-3">
        <p className="text-sm font-semibold">1. Pick a model (on Wi-Fi). Keep the screen on while testing.</p>
        <div className="flex flex-wrap gap-2">
          {MODELS.map((m) => (
            <button
              key={m.key}
              type="button"
              className={`ft-chip ${m.key === modelKey ? 'ft-chip--active' : ''}`}
              onClick={() => setModelKey(m.key)}
              disabled={busy}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="ft-btn ft-btn--primary" onClick={() => void load()} disabled={busy || !device?.webgpu}>
            <Download className="h-4 w-4" /> Download &amp; load
          </button>
          <button type="button" className="ft-btn ft-btn--primary" onClick={() => void run()} disabled={busy || loaded !== modelId}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} 2. Run test
          </button>
          <button type="button" className="ft-btn ft-btn--ghost" onClick={() => void remove()} disabled={busy}>
            <Trash2 className="h-4 w-4" /> Remove model
          </button>
        </div>
        {status && <p className="text-xs text-muted-foreground break-words">{status}</p>}
        {loaded && loadSec !== null && <p className="text-xs">Loaded in <b>{loadSec.toFixed(0)} s</b></p>}
        {error && <p className="text-sm text-destructive break-words whitespace-pre-wrap">{error}</p>}
      </div>

      {results.map((r) => (
        <div key={r.question} className="ft-card ft-card-padded space-y-2 text-sm">
          <p className="font-semibold">{r.question}</p>
          <p className="whitespace-pre-wrap break-words">{r.answer || '…'}</p>
          <p className="text-xs text-muted-foreground">Correct answer: {r.expect}</p>
          {r.totalSec !== undefined && (
            <p className="text-xs">
              First word: <b>{r.firstWordSec?.toFixed(1) ?? '–'} s</b> · Total: <b>{r.totalSec.toFixed(1)} s</b> · Speed:{' '}
              <b>{r.tokensPerSec ? r.tokensPerSec.toFixed(1) : '–'} tokens/s</b>
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

/** Reasoning models may emit an empty <think> block even with thinking turned off. */
function clean(text: string) {
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
}
