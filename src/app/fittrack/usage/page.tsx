'use client';

import { useCallback, useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { Gauge, Loader2, RefreshCw } from 'lucide-react';
import { getFirebaseFunctions } from '@/firebase/config';
import { cn } from '@/lib/utils';

interface UsageReport {
  generatedAt: string;
  dayResetsAt: string;
  items: { id: string; label: string; period: 'day' | 'month'; used: number; limit: number }[];
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const num = (n: number) => n.toLocaleString('en-IN');

export default function UsagePage() {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await httpsCallable<Record<string, never>, UsageReport>(getFirebaseFunctions(), 'getUsage')({});
      setReport(res.data);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setError(err.code === 'functions/internal' ? "Couldn't load usage. Try again later." : err.message || 'Failed');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="ft-title-lg flex items-center gap-2">
            <Gauge className="h-6 w-6 text-primary" /> Usage
          </h1>
          <p className="ft-subtitle">How much of the free Firebase limit your app has used.</p>
        </div>
        <button type="button" className="ft-btn ft-btn--ghost ft-btn--sm" onClick={() => void load()} disabled={busy} aria-label="Refresh">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </button>
      </div>

      {error && <div className="ft-card ft-card-padded text-sm text-destructive">{error}</div>}

      {report && (
        <>
          {(['day', 'month'] as const).map((period) => (
            <div key={period} className="ft-card ft-card-padded space-y-4">
              <p className="font-semibold">
                {period === 'day' ? 'Today' : 'This month'}
                {period === 'day' && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">resets at {time(report.dayResetsAt)}</span>
                )}
              </p>
              {report.items
                .filter((i) => i.period === period)
                .map((i) => {
                  const percent = (i.used / i.limit) * 100;
                  return (
                    <div key={i.id} className="space-y-1">
                      <div className="flex justify-between gap-2 text-sm">
                        <span>{i.label}</span>
                        <span className="tabular-nums">
                          <b>{num(i.used)}</b> of {num(i.limit)}
                        </span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn('h-full rounded-full', percent >= 90 ? 'bg-red-500' : percent >= 70 ? 'bg-orange-500' : 'bg-primary')}
                          style={{ width: `${Math.min(100, i.used ? Math.max(1, percent) : 0)}%` }}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {percent > 100
                          ? 'Over the free limit; extra use is billed.'
                          : `${percent < 1 && i.used ? 'Under 1' : Math.round(percent)}% used`}
                      </p>
                    </div>
                  );
                })}
            </div>
          ))}
          <p className="text-xs text-center text-muted-foreground">
            Checked at {time(report.generatedAt)}. Google&apos;s figures can be a few minutes behind. This is usage, not your bill.
          </p>
        </>
      )}
    </div>
  );
}
