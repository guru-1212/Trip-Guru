/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { __control } from './fakes/firebase-admin';
import { executeTool } from '../src/ai/registry';
import { TOOL_CALLS_PER_MINUTE } from '../src/ai/config';
import { ALICE, BOB, ctxFor, day, docsUnder, get, put, seed, today } from './helpers';

beforeEach(() => seed());

async function run(uid: string, name: string, args: any = {}, opts = { confirmed: false }, scopes?: any) {
  const ctx = await ctxFor(uid, scopes);
  return executeTool(ctx, name, args, opts);
}

function ok(outcome: any) {
  assert.equal(outcome.kind, 'result');
  assert.equal(outcome.result.ok, true, JSON.stringify(outcome.result));
  return outcome.result;
}

test('user isolation: each user only sees their own workouts', async () => {
  const a = ok(await run(ALICE, 'get_workout_history'));
  const b = ok(await run(BOB, 'get_workout_history'));
  assert.deepEqual(a.data.workouts.map((w: any) => w.id).sort(), ['a1', 'a2']);
  assert.deepEqual(b.data.workouts.map((w: any) => w.id), ['b1']);
});

test('a user id passed as a tool argument is rejected, not used', async () => {
  const r = await run(ALICE, 'get_workout_history', { uid: BOB } as any);
  // Unknown keys are stripped by validation; data is still Alice's own.
  const data = ok(r).data;
  assert.ok(data.workouts.every((w: any) => w.id.startsWith('a')));
});

test('scope enforcement: missing scope → forbidden', async () => {
  const r: any = await run(ALICE, 'get_workout_history', {}, { confirmed: false }, ['nutrition:read']);
  assert.equal(r.result.ok, false);
  assert.equal(r.result.error.code, 'forbidden');
});

test('invalid input returns a clear validation error', async () => {
  const r: any = await run(ALICE, 'get_workout_history', { from: '2026-13-45' });
  assert.equal(r.result.error.code, 'invalid_input');
  assert.match(r.result.error.message, /from/);
});

test('empty history is reported as missing data, not invented', async () => {
  put('users/test-user-carol/fittrack/profile', { name: 'Carol', timezone: 'Asia/Kolkata' });
  const r = ok(await run('test-user-carol', 'get_workout_history'));
  assert.equal(r.data.workouts.length, 0);
  assert.ok(r.meta.missingData?.length);
  const diet = ok(await run('test-user-carol', 'get_daily_diet'));
  assert.equal(diet.data.meals.length, 0);
  assert.ok(diet.meta.missingData?.[0].includes('No food logged'));
});

test('pagination with limit and cursor', async () => {
  for (let i = 0; i < 5; i++) put(`users/${ALICE}/fittrackWorkouts/p${i}`, { ...get(`users/${ALICE}/fittrackWorkouts/a1`), date: day(-5 - i) });
  const first = ok(await run(ALICE, 'get_workout_history', { limit: 3 }));
  assert.equal(first.data.workouts.length, 3);
  assert.equal(first.meta.pagination.hasMore, true);
  const second = ok(await run(ALICE, 'get_workout_history', { limit: 3, cursor: first.meta.pagination.nextCursor }));
  assert.equal(second.data.workouts.length, 3);
  assert.equal(second.meta.pagination.hasMore, true);
  const ids = new Set([...first.data.workouts, ...second.data.workouts].map((w: any) => w.id));
  assert.equal(ids.size, 6);
});

test('write tools never change data without confirmation', async () => {
  const before = docsUnder(`users/${ALICE}/nutritionLogs`).length;
  const r: any = await run(ALICE, 'log_food', { meal_slot: 'breakfast', food_id: 'egg-boiled', servings: 2 });
  assert.equal(r.kind, 'confirmation_required');
  assert.match(r.preview, /2 × Boiled Egg/);
  assert.match(r.preview, /140 kcal/);
  assert.equal(docsUnder(`users/${ALICE}/nutritionLogs`).length, before);
});

test('confirmed log_food writes the entry with recomputed totals, like the app', async () => {
  const r = ok(await run(ALICE, 'log_food', { meal_slot: 'breakfast', food_id: 'egg-boiled', servings: 2 }, { confirmed: true }));
  assert.equal(r.data.saved.calories, 140);
  const log = get(`users/${ALICE}/nutritionLogs/${today()}`);
  assert.equal(log.entries.length, 1);
  assert.equal(log.entries[0].foodId, 'egg-boiled');
  assert.equal(log.totals.proteinG, 12);
  assert.ok(log.targets.calories > 0, 'targets stored like the app does');
  assert.deepEqual(get(`users/${ALICE}/nutritionSettings/settings`).recentFoodIds, ['egg-boiled']);
  // Bob is untouched
  assert.equal(docsUnder(`users/${BOB}/nutritionLogs`).length, 0);
});

test('custom food is marked as an estimate; missing nutrients default to 0', async () => {
  ok(
    await run(
      ALICE,
      'log_food',
      { meal_slot: 'lunch', servings: 1, custom_food: { name: 'Home thali', calories: 650, protein_g: 20, carbs_g: 90, fat_g: 22 } },
      { confirmed: true }
    )
  );
  const entry = get(`users/${ALICE}/nutritionLogs/${today()}`).entries[0];
  assert.equal(entry.isCustom, true);
  assert.equal(entry.nutrients.fiberG, 0);
  const diet = ok(await run(ALICE, 'get_daily_diet'));
  assert.equal(diet.data.meals[0].entries[0].valueSource, 'custom entry (estimate)');
});

test('log_food needs exactly one of food_id / custom_food', async () => {
  const r: any = await run(ALICE, 'log_food', { meal_slot: 'lunch', servings: 1 });
  assert.equal(r.result.error.code, 'invalid_input');
});

test('update_food_log rescales nutrients', async () => {
  ok(await run(ALICE, 'log_food', { meal_slot: 'breakfast', food_id: 'egg-boiled', servings: 2 }, { confirmed: true }));
  const entryId = get(`users/${ALICE}/nutritionLogs/${today()}`).entries[0].id;
  ok(await run(ALICE, 'update_food_log', { date: today(), entry_id: entryId, servings: 3 }, { confirmed: true }));
  const log = get(`users/${ALICE}/nutritionLogs/${today()}`);
  assert.equal(log.entries[0].servings, 3);
  assert.equal(log.totals.calories, 210);
});

test('log_workout saves the session and updates PRs and habits', async () => {
  const args = {
    split_id: 'ct',
    duration_minutes: 50,
    exercises: [{ exercise: 'Bench Press', sets: [{ weight_kg: 80, reps: 5 }, { weight_kg: 60, reps: 10 }] }],
  };
  const preview: any = await run(ALICE, 'log_workout', args);
  assert.equal(preview.kind, 'confirmation_required');
  assert.match(preview.preview, /Bench Press \(Flat Barbell\): 80 kg × 5, 60 kg × 10/);
  const r = ok(await run(ALICE, 'log_workout', args, { confirmed: true }));
  assert.equal(r.data.newPersonalRecords[0].weightKg, 80);
  const state = get(`users/${ALICE}/fittrack/state`);
  assert.equal(state.prs['bench-press'].weight, 80);
  assert.equal(state.habits[today()].workout, true);
  const saved = get(`users/${ALICE}/fittrackWorkouts/${r.data.saved.id}`);
  assert.equal(saved.totalSets, 2);
  assert.equal(saved.totalVolume, 80 * 5 + 60 * 10);
  assert.ok(saved.exercises[0].sets.every((s: any) => s.done));
});

test('log_workout refuses future dates and accidental duplicates', async () => {
  const ex = [{ exercise: 'bench-press', sets: [{ weight_kg: 60, reps: 10 }] }];
  const future: any = await run(ALICE, 'log_workout', { date: day(2), split_id: 'ct', exercises: ex }, { confirmed: true });
  assert.equal(future.result.error.code, 'invalid_input');
  const dup: any = await run(ALICE, 'log_workout', { date: day(-1), split_id: 'ct', exercises: ex }, { confirmed: true });
  assert.equal(dup.result.error.code, 'conflict');
});

test('unknown exercise names are not guessed', async () => {
  const r: any = await run(ALICE, 'log_workout', { split_id: 'ct', exercises: [{ exercise: 'Quantum Flyes', sets: [{ weight_kg: 1, reps: 1 }] }] });
  assert.equal(r.result.error.code, 'not_found');
  assert.match(r.result.error.message, /search_exercises/);
});

test('reads use real data: exercise history, PRs, body metrics, summary', async () => {
  const hist = ok(await run(ALICE, 'get_exercise_history', { exercise: 'bench press' }));
  assert.equal(hist.data.timesPerformed, 1);
  assert.equal(hist.data.recentSessions[0].bestSet.weightKg, 70);
  assert.equal(hist.data.suggestedNextWeightKg, 70); // 8 reps < 10 → repeat weight
  const body = ok(await run(ALICE, 'get_body_metrics'));
  assert.equal(body.data.weightKg, 60.2);
  assert.equal(body.data.change30DaysKg, -0.8);
  const week = ok(await run(ALICE, 'get_workout_summary', { period: 'month' }));
  assert.ok(week.data.current.gymWorkouts + week.data.previous.gymWorkouts >= 1);
});

test('every read tool runs successfully for a user with data', async () => {
  const { TOOLS } = await import('../src/ai/registry');
  const argsFor: Record<string, any> = {
    get_workout_details: { workout_id: 'a1' },
    get_exercise_history: { exercise: 'bench-press' },
    get_workout_summary: { period: 'week' },
    suggest_exercises: { split_id: 'ct' },
    search_foods: { query: 'egg' },
    get_training_analytics: { range: 'month' },
    get_progress_report: { period: 'week' },
    get_exercise_details: { exercise: 'bench-press' },
  };
  for (const t of TOOLS.filter((x) => x.access === 'read')) {
    const r: any = await run(ALICE, t.name, argsFor[t.name] ?? {});
    assert.equal(r.result?.ok, true, `${t.name}: ${JSON.stringify(r.result?.error)}`);
    assert.ok(r.result.meta.generatedAt && r.result.meta.timezone, `${t.name} meta`);
  }
});

test('training partner sees the owner\'s workouts only when the invite is accepted', async () => {
  put(`users/${BOB}`, { name: 'Bob', fittrackLinkedOwnerId: ALICE });
  let r = ok(await run(BOB, 'get_workout_history'));
  assert.deepEqual(r.data.workouts.map((w: any) => w.id), ['b1'], 'not accepted → own data');
  put(`fittrackPartners/${ALICE}_${BOB}`, { inviteStatus: 'accepted' });
  r = ok(await run(BOB, 'get_workout_history'));
  assert.deepEqual(r.data.workouts.map((w: any) => w.id).sort(), ['a1', 'a2']);
});

test('database errors return a generic error without internal details', async () => {
  const ctx = await ctxFor(ALICE);
  __control.failReads = true;
  const r: any = await executeTool(ctx, 'get_workout_history', {}, { confirmed: false });
  __control.failReads = false;
  assert.equal(r.result.error.code, 'internal');
  assert.doesNotMatch(r.result.error.message, /internal\/path|UNAVAILABLE/);
});

test('audit log records the call without argument values', async () => {
  ok(await run(ALICE, 'search_foods', { query: 'paneer secret' }));
  const entries = docsUnder('aiAuditLogs/').map((k) => get(k));
  const e = entries.find((x) => x.tool === 'search_foods');
  assert.ok(e);
  assert.equal(e.uid, ALICE);
  assert.deepEqual(e.argKeys, ['query']);
  assert.doesNotMatch(JSON.stringify(entries), /paneer secret/);
});

test('rate limiting kicks in per user', async () => {
  const ctx = await ctxFor(ALICE);
  let limited = false;
  for (let i = 0; i <= TOOL_CALLS_PER_MINUTE; i++) {
    const r: any = await executeTool(ctx, 'get_my_profile', {}, { confirmed: false });
    if (r.result?.error?.code === 'rate_limited') limited = true;
  }
  assert.equal(limited, true);
  const bob: any = await run(BOB, 'get_my_profile');
  assert.equal(bob.result.ok, true, 'other users are not affected');
});
