/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { executeTool } from '../src/ai/registry';
import { ALICE, BOB, ctxFor, day, docsUnder, get, put, seed, today, workout } from './helpers';

const WEEK = { Mon: 'ct', Tue: 'ct', Wed: 'ct', Thu: 'ct', Fri: 'ct', Sat: 'ct', Sun: 'ct' };
const path = `users/${ALICE}/fittrackWorkouts`;
const all = () => docsUnder(`${path}/`).map((k) => get(k));

beforeEach(() => {
  seed();
});

const run = async (args: any, confirmed: boolean): Promise<any> => {
  const out: any = await executeTool(await ctxFor(ALICE), 'log_missed_workouts', args, { confirmed });
  return out.kind === 'result' ? out.result : out;
};

test('previews first, fills only empty past days outside leave, and never twice', async () => {
  const before = all().length;
  const bobBefore = docsUnder(`users/${BOB}/fittrackWorkouts`).length;
  put(`${path}/real-old`, { ...workout('real-old', day(-20)), splitId: 'ct' });
  const args = { from: day(-12), to: day(3), skip: [{ from: day(-6), to: day(-4) }], week: WEEK };

  const preview: any = await run(args, false);
  assert.equal(preview.kind, 'confirmation_required');
  assert.equal(all().length, before + 1, 'preview writes nothing');

  const done: any = await run(args, true);
  assert.equal(done.ok, true);
  const dates: string[] = done.data.workouts.map((w: any) => w.date);
  assert.ok(dates.length > 0);
  assert.ok(dates.every((d) => d < today()), 'never today or later');
  assert.ok(!dates.some((d) => d >= day(-6) && d <= day(-4)), 'leave days skipped');
  assert.equal(all().length, before + 1 + dates.length);
  assert.equal(docsUnder(`users/${BOB}/fittrackWorkouts`).length, bobBefore);
  assert.equal(get(`users/${ALICE}/fittrack/state`).habits[dates[0]].workout, true);

  const filled = all().filter((w: any) => w.backfilledFrom);
  assert.equal(filled.length, dates.length);
  assert.ok(filled.every((w: any) => w.totalSets > 0 && w.exercises.every((e: any) => e.sets.every((s: any) => s.done))));

  const again: any = await run(args, true);
  assert.equal(again.data.added, 0);
});

test('a split with no earlier workout is reported, not invented', async () => {
  const result: any = await run({ from: day(-3), to: day(-1), week: { ...WEEK, Mon: 'push', Tue: 'push', Wed: 'push', Thu: 'push', Fri: 'push', Sat: 'push', Sun: 'push' } }, false);
  assert.equal(result.ok, false);
  assert.match(result.error.message, /no earlier workout/);
});
