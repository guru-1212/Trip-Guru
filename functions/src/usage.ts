/**
 * Usage tab: how much of Google's no-cost quota the project has used.
 *
 * Figures come from Cloud Monitoring (the same source as the Firebase console), so they
 * cover the whole project and can lag by a few minutes. Only the accounts listed in
 * OWNER_EMAILS (functions/.env) may read them.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

/** No-cost quotas on the Blaze plan (firebase.google.com/pricing). */
const METRICS = [
  { id: 'reads', label: 'Database reads', metric: 'firestore.googleapis.com/document/read_count', period: 'day', limit: 50_000 },
  { id: 'writes', label: 'Database writes', metric: 'firestore.googleapis.com/document/write_count', period: 'day', limit: 20_000 },
  { id: 'deletes', label: 'Database deletes', metric: 'firestore.googleapis.com/document/delete_count', period: 'day', limit: 20_000 },
  { id: 'requests', label: 'Server requests', metric: 'run.googleapis.com/request_count', period: 'month', limit: 2_000_000 },
] as const;

const CACHE_MS = 60_000;

export interface UsageReport {
  generatedAt: string;
  /** When today's database quota resets. */
  dayResetsAt: string;
  items: { id: string; label: string; period: 'day' | 'month'; used: number; limit: number }[];
}

export type MetricTotal = (metric: string, startIso: string, endIso: string) => Promise<number>;

/** Quotas are counted in Pacific time. Returns the start of today and of this month there. */
export function quotaPeriods(now: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)])
  );
  const wallClock = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const offset = wallClock - Math.floor(now.getTime() / 1000) * 1000;
  const dayStart = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) - offset);
  return {
    dayStart,
    monthStart: new Date(Date.UTC(parts.year, parts.month - 1, 1) - offset),
    dayResetsAt: new Date(dayStart.getTime() + 24 * 60 * 60 * 1000),
  };
}

export async function buildUsageReport(total: MetricTotal, now = new Date()): Promise<UsageReport> {
  const { dayStart, monthStart, dayResetsAt } = quotaPeriods(now);
  const items = await Promise.all(
    METRICS.map(async (m) => ({
      id: m.id,
      label: m.label,
      period: m.period,
      limit: m.limit,
      used: await total(m.metric, (m.period === 'day' ? dayStart : monthStart).toISOString(), now.toISOString()),
    }))
  );
  return { generatedAt: now.toISOString(), dayResetsAt: dayResetsAt.toISOString(), items };
}

export function isOwner(email: unknown, allowed = process.env.OWNER_EMAILS): boolean {
  const list = (allowed ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return typeof email === 'string' && list.includes(email.toLowerCase());
}

const monitoringTotal: MetricTotal = async (metric, startIso, endIso) => {
  const project = process.env.GCLOUD_PROJECT;
  const { access_token } = await admin.credential.applicationDefault().getAccessToken();
  const seconds = Math.max(60, Math.ceil((Date.parse(endIso) - Date.parse(startIso)) / 1000));
  const query = new URLSearchParams({
    filter: `metric.type="${metric}"`,
    'interval.startTime': startIso,
    'interval.endTime': endIso,
    'aggregation.alignmentPeriod': `${seconds}s`,
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
  });
  const res = await fetch(`https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${query}`, {
    headers: { Authorization: `Bearer ${access_token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Monitoring API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as {
    timeSeries?: { points?: { value?: { int64Value?: string; doubleValue?: number } }[] }[];
  };
  // No series at all simply means nothing happened in the period.
  return (body.timeSeries ?? [])
    .flatMap((s) => s.points ?? [])
    .reduce((sum, p) => sum + Number(p.value?.int64Value ?? p.value?.doubleValue ?? 0), 0);
};

let cached: { at: number; report: UsageReport } | undefined;

export const getUsage = onCall({ region: 'us-central1', timeoutSeconds: 60, maxInstances: 1 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (!isOwner(request.auth.token.email)) {
    throw new HttpsError('permission-denied', 'Usage is visible only to the owner of this app.');
  }
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.report;
  try {
    const report = await buildUsageReport(monitoringTotal);
    cached = { at: Date.now(), report };
    return report;
  } catch (err) {
    console.error('[usage] failed', (err as Error)?.message);
    throw new HttpsError('unavailable', "Couldn't read usage from Google right now. Try again later.");
  }
});
