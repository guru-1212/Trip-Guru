import dayjs from 'dayjs';
import { z } from 'zod';
import {
  calcStreak,
  calcWorkoutVolume,
  countCompletedSets,
  estimateOneRepMax,
  generateId,
  getMuscleFromSplit,
  getPlannedSplitForDate,
  MAX_WORKOUT_SECONDS,
  recomputePRsForExercises,
  suggestWeight,
  syncWorkoutHabits,
  updatePRsFromWorkout,
} from '@/workout/utils';
import {
  calcConsistencyScore,
  detectOvertraining,
  getExerciseHistory,
  getHabitStreak,
  getMuscleTrainingGaps,
  getWeekProgress,
  getWeeklyMuscleTrainingCounts,
} from '@/workout/analytics';
import { computeMuscleRecovery, formatRecoveryEta } from '@/workout/recovery';
import { computeHomeWorkoutStats } from '@/workout/homeWorkout';
import { getRecommendedForSplit } from '@/workout/recommendedExercises';
import type { SplitId, WorkoutExercise, WorkoutSession } from '@/workout/types';
import { baseMeta, type ToolContext } from '../context';
import { ToolError, UNITS } from '../envelope';
import * as repo from '../repo';
import {
  MUSCLES,
  allExercises,
  assertNotFuture,
  bestSet,
  dateSchema,
  decodeCursor,
  findExercise,
  resolveRange,
  resolveVariation,
  round,
  shiftDate,
  splitIdSchema,
  splitName,
  summarizeWorkout,
  type ExerciseInfo,
} from './shared';
import { defineTool } from './tool';
import { fillMissedWorkouts } from './backfill';

/* ------------------------------------------------------------------- reads */

export const getWorkoutHistory = defineTool({
  name: 'get_workout_history',
  title: 'Get workout history',
  description:
    'Lists completed workouts (newest first) in a date range: gym sessions with split, duration, completed sets, volume and each exercise\'s best set, plus home (no-equipment) sessions. Defaults to the last 30 days. Use get_workout_details for every set of one workout. Only report workouts returned here — never assume others happened.',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({
    from: dateSchema.optional().describe('Start date (inclusive); default 30 days ago'),
    to: dateSchema.optional().describe('End date (inclusive); default today'),
    include_home: z.boolean().optional().describe('Include home workouts (default true)'),
    limit: z.number().int().min(1).max(50).optional().describe('Max workouts per page (default 20)'),
    cursor: z.string().optional().describe('nextCursor from a previous page'),
  }),
  async run(ctx, args) {
    const range = resolveRange(ctx, args.from, args.to, 30, 3660);
    const limit = args.limit ?? 20;
    const offset = decodeCursor(args.cursor);
    const [gym, home] = await Promise.all([
      repo.listWorkouts(ctx, range),
      args.include_home === false ? Promise.resolve([]) : repo.listHomeWorkouts(ctx, range),
    ]);
    const items = [
      ...gym.map((w) => ({ sortKey: `${w.date}|${w.completedAt ?? 0}`, item: summarizeWorkout(w) as unknown })),
      ...home.map((h) => ({
        sortKey: `${h.date}|${h.completedAt ?? 0}`,
        item: {
          id: h.id,
          type: 'home',
          date: h.date,
          title: h.title,
          durationSeconds: h.duration,
          completedSets: h.totalSets,
          totalReps: h.totalReps,
          totalSeconds: h.totalSeconds,
          exercises: h.exercises.map((e) => ({
            name: e.name,
            measure: e.measure,
            setsDone: e.sets.filter((s) => s.done).length,
            actual: e.sets.filter((s) => s.done).map((s) => s.actual),
          })),
        } as unknown,
      })),
    ].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
    const page = items.slice(offset, offset + limit).map((i) => i.item);
    const hasMore = offset + limit < items.length;
    return {
      ok: true,
      data: { totalInRange: items.length, gymWorkouts: gym.length, homeWorkouts: home.length, workouts: page },
      meta: baseMeta(ctx, {
        dateRange: range,
        units: { durationSeconds: UNITS.duration, totalVolumeKg: UNITS.volume, weightKg: UNITS.weight },
        pagination: { limit, returned: page.length, hasMore, ...(hasMore ? { nextCursor: String(offset + limit) } : {}) },
        ...(items.length === 0 ? { missingData: ['No workouts were logged in this date range.'] } : {}),
      }),
    };
  },
});

export const getWorkoutDetails = defineTool({
  name: 'get_workout_details',
  title: 'Get workout details',
  description:
    'Returns every exercise and set (weight, reps, completed or not) of one gym workout, by id from get_workout_history.',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({ workout_id: z.string().min(1).max(100) }),
  async run(ctx, args) {
    const w = await repo.getWorkout(ctx, args.workout_id);
    if (!w) throw new ToolError('not_found', 'No gym workout with that id. Use get_workout_history to list workouts.');
    return {
      ok: true,
      data: {
        ...summarizeWorkout(w),
        exercises: w.exercises.map((e) => ({
          exerciseId: e.exerciseId,
          name: e.name,
          muscle: e.muscle,
          variation: e.variation,
          notes: e.notes ?? null,
          sets: e.sets.map((s, i) => ({ set: i + 1, weightKg: s.weight, reps: s.reps, completed: s.done })),
        })),
      },
      meta: baseMeta(ctx, { units: { weightKg: UNITS.weight, durationSeconds: UNITS.duration } }),
    };
  },
});

function lastPerformance(workouts: WorkoutSession[], exerciseId: string) {
  for (const w of workouts) {
    const ex = w.exercises.find((e) => e.exerciseId === exerciseId);
    if (!ex) continue;
    const best = bestSet(ex.sets);
    if (best) return { date: w.date, variation: ex.variation, ...best };
  }
  return null;
}

function recoveryLookup(workouts: WorkoutSession[]) {
  const recovery = computeMuscleRecovery(workouts);
  return Object.values(recovery).map((r) => ({
    muscle: r.name,
    status: r.status,
    recoveryPercent: Math.round(r.recoveryPct),
    readyIn: r.etaHours > 0 ? formatRecoveryEta(r.etaHours) : 'ready',
    lastTrained: r.lastTrained ?? null,
  }));
}

export const getTodayWorkout = defineTool({
  name: 'get_today_workout',
  title: "Get today's workout",
  description:
    "Returns today's plan from the user's weekly split: the planned split, whether a workout is already logged today, the user's saved plan for that split (exercises, weights, reps), recommended exercises with the last performance and a suggested next weight, and recovery status of the muscles involved. Use for \"what should I train today\".",
  access: 'read',
  scope: 'plans:read',
  input: z.object({ date: dateSchema.optional().describe('Defaults to today') }),
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    const [{ profile }, state, recent, custom, homeToday] = await Promise.all([
      repo.getProfile(ctx),
      repo.getState(ctx),
      repo.listWorkouts(ctx, { from: shiftDate(date, -120), to: date }),
      repo.getCustomExercises(ctx),
      repo.listHomeWorkouts(ctx, { from: date, to: date }),
    ]);
    const lib = allExercises(custom);
    const byId = new Map(lib.map((e) => [e.id, e]));
    const split = getPlannedSplitForDate(date, profile, state.restDays);
    const doneToday = recent.filter((w) => w.date === date);
    const plan = split === 'rest' ? [] : state.splitPlans[split] ?? [];
    const recommended = split === 'rest' ? [] : getRecommendedForSplit(split);
    const muscles = split === 'rest' ? [] : getMuscleFromSplit(split);
    const recovery = recoveryLookup(recent).filter((r) => muscles.includes(r.muscle) || muscles.length === 0);
    return {
      ok: true,
      data: {
        date,
        plannedSplit: { id: split, name: splitName(split), muscles },
        isRestDay: split === 'rest',
        markedRestDay: state.restDays.includes(date),
        alreadyLogged: {
          gym: doneToday.map(summarizeWorkout),
          home: homeToday.map((h) => ({ id: h.id, title: h.title, durationSeconds: h.duration })),
        },
        savedPlan: plan.map((p) => ({
          exerciseId: p.exerciseId,
          name: byId.get(p.exerciseId)?.name ?? p.exerciseId,
          variation: p.variation,
          sets: p.sets.map((s) => ({ weightKg: s.weight, reps: s.reps })),
        })),
        recommendedExercises: recommended.slice(0, 8).map((id) => {
          const last = lastPerformance(recent, id);
          return {
            exerciseId: id,
            name: byId.get(id)?.name ?? id,
            lastPerformed: last,
            suggestedWeightKg: last ? suggestWeight(last.weightKg, last.reps, 'kg') : null,
          };
        }),
        muscleRecovery: recovery,
      },
      meta: baseMeta(ctx, {
        units: { weightKg: UNITS.weight },
        notes: [
          'suggestedWeightKg uses the app rule: +2.5 kg if the last best set reached 10+ reps, otherwise repeat the weight.',
          'Recovery is the app\'s estimate from training history, not a measurement.',
        ],
        ...(plan.length === 0 && split !== 'rest' ? { missingData: ['No saved plan for this split.'] } : {}),
      }),
    };
  },
});

export const getWorkoutSummary = defineTool({
  name: 'get_workout_summary',
  title: 'Get weekly or monthly workout summary',
  description:
    'Summarises training for a week (Monday–Sunday) or calendar month: number of gym and home workouts, training days, total time, completed sets, volume, splits and muscles trained, with the previous period for comparison and weekly-goal progress. offset=0 is the current period, 1 the previous one, etc.',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({
    period: z.enum(['week', 'month']),
    offset: z.number().int().min(0).max(24).optional().describe('0 = current period (default), 1 = previous, …'),
  }),
  async run(ctx, args) {
    const offset = args.offset ?? 0;
    const unit = args.period === 'week' ? 'week' : 'month';
    const anchor = dayjs(ctx.today).subtract(offset, unit);
    const start =
      unit === 'week' ? anchor.subtract((anchor.day() + 6) % 7, 'day') : anchor.startOf('month');
    const end = unit === 'week' ? start.add(6, 'day') : anchor.endOf('month');
    const prevStart = unit === 'week' ? start.subtract(7, 'day') : start.subtract(1, 'month').startOf('month');
    const prevEnd = start.subtract(1, 'day');
    const f = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');
    const [all, home, state] = await Promise.all([
      repo.listWorkouts(ctx, { from: f(prevStart), to: f(end) }),
      repo.listHomeWorkouts(ctx, { from: f(prevStart), to: f(end) }),
      repo.getState(ctx),
    ]);
    const summarise = (from: string, to: string) => {
      const gym = all.filter((w) => w.date >= from && w.date <= to);
      const homeIn = home.filter((h) => h.date >= from && h.date <= to);
      const muscles: Record<string, { sessions: number; completedSets: number; volumeKg: number }> = {};
      for (const w of gym) {
        const seen = new Set<string>();
        for (const e of w.exercises) {
          const done = e.sets.filter((s) => s.done);
          if (!done.length) continue;
          const m = (muscles[e.muscle] ??= { sessions: 0, completedSets: 0, volumeKg: 0 });
          if (!seen.has(e.muscle)) m.sessions++;
          seen.add(e.muscle);
          m.completedSets += done.length;
          m.volumeKg += done.reduce((s, x) => s + x.weight * x.reps, 0);
        }
      }
      const splits: Record<string, number> = {};
      for (const w of gym) splits[splitName(w.splitId)] = (splits[splitName(w.splitId)] ?? 0) + 1;
      return {
        from,
        to,
        gymWorkouts: gym.length,
        homeWorkouts: homeIn.length,
        trainingDays: new Set([...gym.map((w) => w.date), ...homeIn.map((h) => h.date)]).size,
        totalMinutes: Math.round((gym.reduce((s, w) => s + (w.duration ?? 0), 0) + homeIn.reduce((s, h) => s + (h.duration ?? 0), 0)) / 60),
        completedSets: gym.reduce((s, w) => s + (w.totalSets ?? 0), 0) + homeIn.reduce((s, h) => s + (h.totalSets ?? 0), 0),
        gymVolumeKg: Math.round(gym.reduce((s, w) => s + (w.totalVolume ?? 0), 0)),
        splits,
        muscles: Object.fromEntries(
          Object.entries(muscles).map(([k, v]) => [k, { ...v, volumeKg: Math.round(v.volumeKg) }])
        ),
      };
    };
    const current = summarise(f(start), f(end));
    const previous = summarise(f(prevStart), f(prevEnd));
    const goals = state.weeklyGoals;
    return {
      ok: true,
      data: {
        period: args.period,
        current,
        previous,
        ...(args.period === 'week'
          ? {
              weeklyGoals: {
                workoutsTarget: goals.workoutsPerWeek,
                workoutsDone: current.gymWorkouts,
                volumeTargetKg: goals.volumeTarget,
                volumeDoneKg: current.gymVolumeKg,
              },
            }
          : {}),
      },
      meta: baseMeta(ctx, {
        dateRange: { from: current.from, to: current.to },
        units: { totalMinutes: 'minutes', gymVolumeKg: UNITS.volume },
        notes: ['Home (no-equipment) workouts count toward days/sets/time but not toward gym volume, matching the app.'],
        ...(current.gymWorkouts + current.homeWorkouts === 0 ? { missingData: ['No workouts logged in this period.'] } : {}),
      }),
    };
  },
});

export const getExerciseHistoryTool = defineTool({
  name: 'get_exercise_history',
  title: 'Get exercise history',
  description:
    'Shows how one exercise has progressed: every session it was done (date, variation, completed sets, best set, estimated 1-rep max), the personal record, and a suggested next weight. Accepts an exercise id or name.',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({
    exercise: z.string().min(2).max(80).describe('Exercise id (e.g. "bench-press") or name'),
    limit: z.number().int().min(1).max(50).optional().describe('Most recent sessions to return (default 10)'),
  }),
  async run(ctx, args) {
    const [workouts, custom, state] = await Promise.all([
      repo.listWorkouts(ctx),
      repo.getCustomExercises(ctx),
      repo.getState(ctx),
    ]);
    const ex = findExercise(args.exercise, allExercises(custom));
    const history = getExerciseHistory(workouts, ex.id);
    const sessions = workouts
      .filter((w) => w.exercises.some((e) => e.exerciseId === ex.id))
      .map((w) => {
        const e = w.exercises.find((x) => x.exerciseId === ex.id)!;
        const best = bestSet(e.sets);
        return {
          date: w.date,
          workoutId: w.id,
          variation: e.variation,
          completedSets: e.sets.filter((s) => s.done).length,
          sets: e.sets.filter((s) => s.done).map((s) => ({ weightKg: s.weight, reps: s.reps })),
          bestSet: best,
          estimated1RmKg: best ? estimateOneRepMax(best.weightKg, best.reps) : null,
        };
      })
      .slice(0, args.limit ?? 10);
    const pr = state.prs[ex.id];
    const last = sessions[0]?.bestSet;
    return {
      ok: true,
      data: {
        exercise: { id: ex.id, name: ex.name, muscle: ex.muscle },
        timesPerformed: history.length,
        personalRecord: pr ? { weightKg: pr.weight, reps: pr.reps, date: pr.date, variation: pr.variation } : null,
        suggestedNextWeightKg: last ? suggestWeight(last.weightKg, last.reps, 'kg') : null,
        recentSessions: sessions,
      },
      meta: baseMeta(ctx, {
        units: { weightKg: UNITS.weight },
        notes: ['estimated1RmKg uses the Epley formula and is an estimate.'],
        ...(sessions.length === 0 ? { missingData: [`${ex.name} has never been logged.`] } : {}),
      }),
    };
  },
});

export const getPersonalRecords = defineTool({
  name: 'get_personal_records',
  title: 'Get personal records',
  description: "Lists the user's personal records (heaviest completed set) per exercise, newest first.",
  access: 'read',
  scope: 'workouts:read',
  input: z.object({ limit: z.number().int().min(1).max(100).optional().describe('Default 30') }),
  async run(ctx, args) {
    const [state, custom] = await Promise.all([repo.getState(ctx), repo.getCustomExercises(ctx)]);
    const names = new Map(allExercises(custom).map((e) => [e.id, e]));
    const prs = Object.entries(state.prs)
      .map(([id, pr]) => ({
        exerciseId: id,
        name: names.get(id)?.name ?? id,
        muscle: names.get(id)?.muscle ?? null,
        weightKg: pr.weight,
        reps: pr.reps,
        variation: pr.variation,
        date: pr.date,
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
    const limit = args.limit ?? 30;
    return {
      ok: true,
      data: { total: prs.length, records: prs.slice(0, limit) },
      meta: baseMeta(ctx, {
        units: { weightKg: UNITS.weight },
        pagination: { limit, returned: Math.min(limit, prs.length), hasMore: prs.length > limit },
        ...(prs.length === 0 ? { missingData: ['No personal records yet.'] } : {}),
      }),
    };
  },
});

export const getMuscleGroupBalance = defineTool({
  name: 'get_muscle_group_balance',
  title: 'Get muscle group balance',
  description:
    'Analyses training balance across Chest, Back, Shoulders, Triceps, Biceps, Legs and Core over recent weeks: sessions, completed sets and volume per muscle, last trained date, average days between sessions, this week\'s counts, overtraining alerts and under-trained muscles. Use for "am I neglecting anything" or "is my training balanced".',
  access: 'read',
  scope: 'analytics:read',
  input: z.object({ weeks: z.number().int().min(1).max(26).optional().describe('Look-back in weeks (default 4)') }),
  async run(ctx, args) {
    const weeks = args.weeks ?? 4;
    const range = { from: shiftDate(ctx.today, -(weeks * 7 - 1)), to: ctx.today };
    const workouts = await repo.listWorkouts(ctx, { from: shiftDate(ctx.today, -180), to: ctx.today });
    const inRange = workouts.filter((w) => w.date >= range.from);
    const gaps = new Map(getMuscleTrainingGaps(workouts).map((g) => [g.muscle, g.avgDays]));
    const thisWeek = new Map(getWeeklyMuscleTrainingCounts(workouts).map((c) => [c.muscle, c.count]));
    const perMuscle = MUSCLES.map((muscle) => {
      let sessions = 0;
      let sets = 0;
      let volume = 0;
      let last: string | null = null;
      for (const w of inRange) {
        const exs = w.exercises.filter((e) => e.muscle === muscle && e.sets.some((s) => s.done));
        if (!exs.length) continue;
        sessions++;
        if (!last || w.date > last) last = w.date;
        for (const e of exs) {
          const done = e.sets.filter((s) => s.done);
          sets += done.length;
          volume += done.reduce((s, x) => s + x.weight * x.reps, 0);
        }
      }
      if (!last) {
        const older = workouts.find((w) => w.exercises.some((e) => e.muscle === muscle && e.sets.some((s) => s.done)));
        last = older?.date ?? null;
      }
      return {
        muscle,
        sessions,
        completedSets: sets,
        setsPerWeek: round(sets / weeks, 1),
        volumeKg: Math.round(volume),
        lastTrained: last,
        avgDaysBetweenSessions: gaps.get(muscle) || null,
        sessionsThisWeek: thisWeek.get(muscle) ?? 0,
      };
    });
    const maxSets = Math.max(...perMuscle.map((m) => m.completedSets), 1);
    return {
      ok: true,
      data: {
        weeks,
        muscles: perMuscle,
        underTrained: perMuscle.filter((m) => m.completedSets < maxSets * 0.35).map((m) => m.muscle),
        overtrainingAlerts: detectOvertraining(workouts),
      },
      meta: baseMeta(ctx, {
        dateRange: range,
        units: { volumeKg: UNITS.volume },
        notes: ['Muscle is the primary muscle of each exercise as defined in the app library.', 'underTrained = under 35% of the most-trained muscle\'s set count in the period.'],
        ...(inRange.length === 0 ? { missingData: ['No gym workouts in this period.'] } : {}),
      }),
    };
  },
});

export const getRecoveryStatus = defineTool({
  name: 'get_recovery_status',
  title: 'Get muscle recovery status',
  description:
    'Estimates how recovered each muscle is (fatigued / recovering / recovered, percent, time until ready, last trained) from recent workouts, using the app\'s recovery model. Use for "what can I train today" or recovery advice.',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({}),
  async run(ctx) {
    const workouts = await repo.listWorkouts(ctx, { from: shiftDate(ctx.today, -14), to: ctx.today });
    return {
      ok: true,
      data: { muscles: recoveryLookup(workouts) },
      meta: baseMeta(ctx, {
        notes: ['Recovery is a model estimate based on muscles trained and typical recovery times; how the user feels matters more.'],
        ...(workouts.length === 0 ? { missingData: ['No workouts in the last 14 days — everything shows as recovered.'] } : {}),
      }),
    };
  },
});

export const getWorkoutConsistency = defineTool({
  name: 'get_workout_consistency',
  title: 'Get workout consistency',
  description:
    "Returns the app's consistency score for this week (with breakdown), the current daily workout streak, this week's progress against the weekly workout/volume goals, habit streaks, workouts in the last 30/90 days and home-workout stats.",
  access: 'read',
  scope: 'analytics:read',
  input: z.object({}),
  async run(ctx) {
    const [workouts, home, state, { profile }] = await Promise.all([
      repo.listWorkouts(ctx, { from: shiftDate(ctx.today, -365), to: ctx.today }),
      repo.listHomeWorkouts(ctx, { from: shiftDate(ctx.today, -365), to: ctx.today }),
      repo.getState(ctx),
      repo.getProfile(ctx),
    ]);
    const consistency = calcConsistencyScore(workouts, state.weeklyGoals, profile, state.habits);
    const week = getWeekProgress(workouts, state.weeklyGoals);
    const countSince = (days: number) => {
      const from = shiftDate(ctx.today, -(days - 1));
      return {
        gym: workouts.filter((w) => w.date >= from).length,
        home: home.filter((h) => h.date >= from).length,
        trainingDays: new Set([...workouts, ...home].filter((w) => w.date >= from).map((w) => w.date)).size,
      };
    };
    return {
      ok: true,
      data: {
        consistencyScore: consistency.score,
        breakdown: consistency.breakdown,
        currentStreakDays: calcStreak(workouts),
        thisWeek: {
          workouts: week.workouts,
          workoutsGoal: state.weeklyGoals.workoutsPerWeek,
          volumeKg: Math.round(week.volume),
          volumeGoalKg: state.weeklyGoals.volumeTarget,
        },
        habitStreaks: {
          workout: getHabitStreak(state.habits, 'workout'),
          water: getHabitStreak(state.habits, 'water'),
          protein: getHabitStreak(state.habits, 'protein'),
          sleep: getHabitStreak(state.habits, 'sleep'),
          steps: getHabitStreak(state.habits, 'steps'),
        },
        last30Days: countSince(30),
        last90Days: countSince(90),
        homeWorkouts: computeHomeWorkoutStats(home, ctx.today),
      },
      meta: baseMeta(ctx, { units: { volumeKg: UNITS.volume } }),
    };
  },
});

/* ------------------------------------------------------------------- writes */

const setSchema = z.object({
  weight_kg: z.number().min(0).max(500).describe('Weight in kg (0 for bodyweight)'),
  reps: z.number().int().min(1).max(200),
});

const exerciseEntrySchema = z.object({
  exercise: z.string().min(2).max(80).describe('Exercise id or exact name from the library (use search_exercises if unsure)'),
  variation: z.string().max(60).optional().describe('Variation name, e.g. "Incline Dumbbell"; defaults to the first variation'),
  sets: z.array(setSchema).min(1).max(20).describe('Completed sets only'),
  notes: z.string().max(300).optional(),
});

function buildExercises(entries: z.output<typeof exerciseEntrySchema>[], lib: ExerciseInfo[]): WorkoutExercise[] {
  return entries.map((entry) => {
    const ex = findExercise(entry.exercise, lib);
    const variation = resolveVariation(ex, entry.variation);
    const sets = entry.sets.map((s) => ({ weight: round(s.weight_kg, 2), reps: s.reps, done: true }));
    return {
      exerciseId: ex.id,
      name: ex.name,
      variation,
      muscle: ex.muscle,
      sets,
      setsByVariation: { [variation]: sets },
      ...(entry.notes ? { notes: entry.notes } : {}),
    };
  });
}

function describeExercises(exercises: WorkoutExercise[]): string {
  return exercises
    .map((e) => `${e.name} (${e.variation}): ${e.sets.map((s) => `${s.weight} kg × ${s.reps}`).join(', ')}`)
    .join('; ');
}

function estimateDurationSeconds(exercises: WorkoutExercise[]): number {
  const sets = exercises.reduce((n, e) => n + e.sets.length, 0);
  return Math.min(MAX_WORKOUT_SECONDS, sets * 150);
}

const logWorkoutInput = z.object({
  date: dateSchema.optional().describe('Day the workout was done; defaults to today'),
  split_id: splitIdSchema.optional().describe("Split trained; defaults to the user's planned split for that date"),
  duration_minutes: z.number().int().min(1).max(180).optional().describe('Workout length; estimated from set count if omitted'),
  exercises: z.array(exerciseEntrySchema).min(1).max(25),
  allow_duplicate: z.boolean().optional().describe('Set true only if the user confirms a second workout of the same split that day'),
});

async function prepareLogWorkout(ctx: ToolContext, args: z.output<typeof logWorkoutInput>) {
  const date = args.date ?? ctx.today;
  assertNotFuture(ctx, date, 'A workout date');
  const [{ profile }, state, custom] = await Promise.all([
    repo.getProfile(ctx),
    repo.getState(ctx),
    repo.getCustomExercises(ctx),
  ]);
  const split: SplitId = args.split_id ?? getPlannedSplitForDate(date, profile, state.restDays);
  if (split === 'rest') {
    if (args.split_id) throw new ToolError('invalid_input', "'rest' is not a training split; choose the split that was trained.");
    throw new ToolError('invalid_input', `${date} is a rest day in the user's plan; pass split_id for the split that was trained.`);
  }
  const exercises = buildExercises(args.exercises, allExercises(custom));
  const duration = args.duration_minutes ? args.duration_minutes * 60 : estimateDurationSeconds(exercises);
  return { date, split, exercises, duration, state, durationEstimated: !args.duration_minutes };
}

export const logWorkout = defineTool({
  name: 'log_workout',
  title: 'Log a workout',
  description:
    "Saves a completed gym workout (also used to log a single exercise) to the user's history, updating PRs and habits like the app does. Only log what the user says they actually did — never invent sets. Requires the user's confirmation.",
  access: 'write',
  scope: 'workouts:write',
  input: logWorkoutInput,
  async preview(ctx, args) {
    const p = await prepareLogWorkout(ctx, args);
    return `Log a ${splitName(p.split)} workout on ${p.date} (${Math.round(p.duration / 60)} min${p.durationEstimated ? ', estimated' : ''}): ${describeExercises(p.exercises)}.`;
  },
  async run(ctx, args) {
    const p = await prepareLogWorkout(ctx, args);
    const all = await repo.listWorkouts(ctx);
    const sameDay = all.find((w) => w.date === p.date && w.splitId === p.split);
    if (sameDay && !args.allow_duplicate) {
      throw new ToolError(
        'conflict',
        `A ${splitName(p.split)} workout is already logged on ${p.date} (id ${sameDay.id}). Use update_workout_log to add to it, or set allow_duplicate if the user really did two.`
      );
    }
    const session: WorkoutSession = {
      id: generateId(),
      date: p.date,
      ...(p.date === ctx.today ? { completedAt: Date.now() } : {}),
      splitId: p.split,
      splitName: splitName(p.split),
      duration: p.duration,
      exercises: p.exercises,
      totalSets: countCompletedSets(p.exercises),
      totalVolume: calcWorkoutVolume(p.exercises),
    };
    await repo.saveWorkout(ctx, session);
    const prs = updatePRsFromWorkout(session.exercises, session.date, p.state.prs);
    const newPrs = Object.keys(prs).filter((id) => prs[id] !== p.state.prs[id]);
    const habits = syncWorkoutHabits([session, ...all], p.state.habits);
    await repo.saveStatePatch(ctx, { prs, habits });
    return {
      ok: true,
      data: {
        saved: summarizeWorkout(session),
        newPersonalRecords: newPrs.map((id) => ({ exerciseId: id, weightKg: prs[id].weight, reps: prs[id].reps })),
      },
      meta: baseMeta(ctx, {
        units: { weightKg: UNITS.weight, durationSeconds: UNITS.duration },
        ...(p.durationEstimated ? { notes: ['Duration was estimated (~2.5 min per set).'] } : {}),
      }),
    };
  },
});

const updateWorkoutInput = z.object({
  workout_id: z.string().min(1).max(100),
  date: dateSchema.optional().describe('Move the workout to this date'),
  duration_minutes: z.number().int().min(1).max(180).optional(),
  replace_exercises: z.array(exerciseEntrySchema).min(1).max(25).optional().describe('Replaces ALL exercises/sets of the workout'),
  add_exercises: z.array(exerciseEntrySchema).min(1).max(25).optional().describe('Appends exercises to the workout'),
});

async function prepareUpdate(ctx: ToolContext, args: z.output<typeof updateWorkoutInput>) {
  if (!args.date && !args.duration_minutes && !args.replace_exercises && !args.add_exercises) {
    throw new ToolError('invalid_input', 'Nothing to change: pass date, duration_minutes, replace_exercises or add_exercises.');
  }
  if (args.replace_exercises && args.add_exercises) {
    throw new ToolError('invalid_input', 'Use either replace_exercises or add_exercises, not both.');
  }
  if (args.date) assertNotFuture(ctx, args.date, 'A workout date');
  const [existing, custom] = await Promise.all([repo.getWorkout(ctx, args.workout_id), repo.getCustomExercises(ctx)]);
  if (!existing) throw new ToolError('not_found', 'No gym workout with that id. Use get_workout_history to find it.');
  const lib = allExercises(custom);
  let exercises = existing.exercises;
  if (args.replace_exercises) exercises = buildExercises(args.replace_exercises, lib);
  if (args.add_exercises) exercises = [...existing.exercises, ...buildExercises(args.add_exercises, lib)];
  const updated: WorkoutSession = {
    ...existing,
    date: args.date ?? existing.date,
    duration: args.duration_minutes ? args.duration_minutes * 60 : existing.duration,
    exercises,
    totalSets: countCompletedSets(exercises),
    totalVolume: calcWorkoutVolume(exercises),
  };
  if (updated.date !== existing.date) delete updated.completedAt;
  return { existing, updated };
}

export const updateWorkoutLog = defineTool({
  name: 'update_workout_log',
  title: 'Update a logged workout',
  description:
    'Corrects a logged gym workout: move it to another date, change its duration, add exercises, or replace its exercises and sets. PRs are recomputed like the app does. Get the id from get_workout_history. Requires the user\'s confirmation.',
  access: 'write',
  scope: 'workouts:write',
  input: updateWorkoutInput,
  async preview(ctx, args) {
    const { existing, updated } = await prepareUpdate(ctx, args);
    const parts: string[] = [];
    if (updated.date !== existing.date) parts.push(`move from ${existing.date} to ${updated.date}`);
    if (updated.duration !== existing.duration) parts.push(`set duration to ${Math.round(updated.duration / 60)} min`);
    if (args.add_exercises) parts.push(`add ${describeExercises(updated.exercises.slice(existing.exercises.length))}`);
    if (args.replace_exercises) parts.push(`replace all exercises with ${describeExercises(updated.exercises)}`);
    return `Update the ${existing.splitName} workout of ${existing.date}: ${parts.join('; ')}.`;
  },
  async run(ctx, args) {
    const { existing, updated } = await prepareUpdate(ctx, args);
    await repo.saveWorkout(ctx, updated);
    const [all, state] = await Promise.all([repo.listWorkouts(ctx), repo.getState(ctx)]);
    const merged = all.map((w) => (w.id === updated.id ? updated : w));
    const affected = Array.from(new Set([...existing.exercises, ...updated.exercises].map((e) => e.exerciseId)));
    const prs = recomputePRsForExercises(merged, affected, state.prs);
    const habits = syncWorkoutHabits(merged, state.habits);
    await repo.saveStatePatch(ctx, { prs, habits });
    return {
      ok: true,
      data: { updated: summarizeWorkout(updated) },
      meta: baseMeta(ctx, { units: { weightKg: UNITS.weight, durationSeconds: UNITS.duration } }),
    };
  },
});

export const workoutTools = [
  getWorkoutHistory,
  getWorkoutDetails,
  getTodayWorkout,
  getWorkoutSummary,
  getExerciseHistoryTool,
  getPersonalRecords,
  getMuscleGroupBalance,
  getRecoveryStatus,
  getWorkoutConsistency,
  logWorkout,
  updateWorkoutLog,
  fillMissedWorkouts,
];
