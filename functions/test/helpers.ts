/* eslint-disable @typescript-eslint/no-explicit-any */
import { __control, __store } from './fakes/firebase-admin';
import { createToolContext, type ToolContext } from '../src/ai/context';
import { ALL_SCOPES, type Scope } from '../src/ai/scopes';
import { getLocalDateString } from '@/lib/water/waterUtils';

export const TZ = 'Asia/Kolkata';
export const ALICE = 'test-user-alice';
export const BOB = 'test-user-bob';

export function today(): string {
  return getLocalDateString(new Date(), TZ);
}

export function day(offset: number): string {
  const d = new Date(`${today()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

export function put(path: string, data: any) {
  __store.set(path, JSON.parse(JSON.stringify(data)));
}

export function get(path: string) {
  return __store.get(path);
}

export function docsUnder(prefix: string) {
  return Array.from(__store.keys()).filter((k) => k.startsWith(prefix));
}

export function workout(id: string, date: string, opts: { split?: string; exercises?: any[] } = {}) {
  const exercises = opts.exercises ?? [
    {
      exerciseId: 'bench-press',
      name: 'Bench Press',
      variation: 'Flat Barbell',
      muscle: 'Chest',
      sets: [
        { weight: 60, reps: 10, done: true },
        { weight: 70, reps: 8, done: true },
        { weight: 75, reps: 5, done: false },
      ],
    },
  ];
  return {
    date,
    splitId: opts.split ?? 'ct',
    splitName: 'Chest + Triceps',
    duration: 3600,
    exercises,
    totalSets: 2,
    totalVolume: 60 * 10 + 70 * 8,
  };
}

/** Fresh store with two users who each have their own private data. */
export function seed() {
  __control.reset();
  for (const uid of [ALICE, BOB]) {
    put(`users/${uid}`, { name: uid === ALICE ? 'Alice' : 'Bob' });
    put(`users/${uid}/fittrack/profile`, {
      name: uid === ALICE ? 'Alice' : 'Bob',
      age: 28,
      gender: 'Female',
      height: 165,
      weight: 60,
      goal: 'Build Muscle',
      timezone: TZ,
      weekSchedule: { Mon: 'ct', Tue: 'bb', Wed: 'sh', Thu: 'legs', Fri: 'ctbb', Sat: 'core', Sun: 'rest' },
    });
  }
  put(`users/${ALICE}/fittrackWorkouts/a1`, workout('a1', day(-1)));
  put(`users/${ALICE}/fittrackWorkouts/a2`, workout('a2', day(-3), { split: 'bb', exercises: [] }));
  put(`users/${ALICE}/fittrack/state`, {
    prs: { 'bench-press': { weight: 70, reps: 8, date: day(-1), variation: 'Flat Barbell' } },
    habits: {},
  });
  put(`users/${ALICE}/fittrackBodyStats/${day(-10)}`, { date: day(-10), weight: 61 });
  put(`users/${ALICE}/fittrackBodyStats/${day(-2)}`, { date: day(-2), weight: 60.2 });
  put(`users/${BOB}/fittrackWorkouts/b1`, workout('b1', day(-1), { split: 'legs' }));
}

export async function ctxFor(uid: string, scopes: Scope[] = ALL_SCOPES): Promise<ToolContext> {
  return createToolContext(uid, scopes, 'test');
}
