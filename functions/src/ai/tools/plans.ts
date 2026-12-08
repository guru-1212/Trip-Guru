import { z } from 'zod';
import { getExercisesForSplit } from '@/workout/exerciseLibrary';
import { RECOMMENDED_BY_MUSCLE, getRecommendedForSplit } from '@/workout/recommendedExercises';
import { getMuscleFromSplit, normalizeScheduleValue, suggestWeight } from '@/workout/utils';
import { computeMuscleRecovery } from '@/workout/recovery';
import {
  getCurrentBest,
  getAllTimeBest,
  getTargetProgressPercent,
  projectAchievement,
} from '@/workout/targets';
import type { PlannedExercise, SplitId, WeekSchedule, WorkoutSession } from '@/workout/types';
import { baseMeta } from '../context';
import { ToolError, UNITS } from '../envelope';
import * as repo from '../repo';
import {
  DAY_KEYS,
  allExercises,
  bestSet,
  findExercise,
  muscleSchema,
  resolveVariation,
  round,
  shiftDate,
  splitIdSchema,
  splitName,
} from './shared';
import { defineTool } from './tool';

export const getCurrentWorkoutPlan = defineTool({
  name: 'get_current_workout_plan',
  title: 'Get current workout plan',
  description:
    "Returns the user's weekly training plan: the split for each weekday, the muscles each split covers, the saved per-split plans (exercises with planned weights/reps), upcoming rest days and weekly goals.",
  access: 'read',
  scope: 'plans:read',
  input: z.object({}),
  async run(ctx) {
    const [{ profile }, state, custom] = await Promise.all([
      repo.getProfile(ctx),
      repo.getState(ctx),
      repo.getCustomExercises(ctx),
    ]);
    const names = new Map(allExercises(custom).map((e) => [e.id, e.name]));
    const plans = Object.entries(state.splitPlans)
      .filter(([, list]) => (list ?? []).length > 0)
      .map(([split, list]) => ({
        split: { id: split, name: splitName(split as SplitId) },
        exercises: (list ?? []).map((p) => ({
          exerciseId: p.exerciseId,
          name: names.get(p.exerciseId) ?? p.exerciseId,
          variation: p.variation,
          sets: p.sets.map((s) => ({ weightKg: s.weight, reps: s.reps })),
        })),
      }));
    return {
      ok: true,
      data: {
        weeklySchedule: DAY_KEYS.map((day) => {
          const splits = normalizeScheduleValue(profile.weekSchedule[day]);
          return {
            day,
            splits: splits.map((s) => ({ id: s, name: splitName(s), muscles: s === 'rest' ? [] : getMuscleFromSplit(s) })),
          };
        }),
        savedSplitPlans: plans,
        upcomingRestDays: state.restDays.filter((d) => d >= ctx.today).sort(),
        weeklyGoals: { workoutsPerWeek: state.weeklyGoals.workoutsPerWeek, volumeTargetKg: state.weeklyGoals.volumeTarget },
      },
      meta: baseMeta(ctx, { units: { weightKg: UNITS.weight } }),
    };
  },
});

function lastBest(workouts: WorkoutSession[], exerciseId: string) {
  for (const w of workouts) {
    const ex = w.exercises.find((e) => e.exerciseId === exerciseId);
    const best = ex ? bestSet(ex.sets) : null;
    if (best) return { date: w.date, ...best };
  }
  return null;
}

export const suggestExercises = defineTool({
  name: 'suggest_exercises',
  title: 'Suggest exercises',
  description:
    "Suggests exercises from the user's library for a split or a muscle group, putting the app's curated recommendations first, with when each was last done, the last best set, a suggested next weight and whether the muscle is recovered. Use when planning a session or replacing an exercise.",
  access: 'read',
  scope: 'plans:read',
  input: z.object({
    split_id: splitIdSchema.optional(),
    muscle: muscleSchema.optional(),
    limit: z.number().int().min(1).max(25).optional().describe('Default 8'),
  }),
  async run(ctx, args) {
    if (!args.split_id && !args.muscle) throw new ToolError('invalid_input', 'Pass split_id or muscle.');
    if (args.split_id === 'rest') throw new ToolError('invalid_input', 'Rest is not a training split.');
    const [workouts, custom] = await Promise.all([
      repo.listWorkouts(ctx, { from: shiftDate(ctx.today, -180), to: ctx.today }),
      repo.getCustomExercises(ctx),
    ]);
    const lib = allExercises(custom);
    const byId = new Map(lib.map((e) => [e.id, e]));
    let recommended: string[];
    let pool: string[];
    if (args.split_id) {
      recommended = getRecommendedForSplit(args.split_id);
      pool = getExercisesForSplit(args.split_id).map((e) => e.id);
    } else {
      recommended = RECOMMENDED_BY_MUSCLE[args.muscle!] ?? [];
      pool = lib.filter((e) => e.muscle === args.muscle).map((e) => e.id);
    }
    const ordered = Array.from(new Set([...recommended, ...pool])).filter((id) => byId.has(id));
    const recovery = computeMuscleRecovery(workouts.filter((w) => w.date >= shiftDate(ctx.today, -14)));
    const recoveryOf = (muscle: string) => {
      const r = Object.values(recovery).find((x) => x.name === muscle);
      return r ? r.status : 'recovered';
    };
    const suggestions = ordered.slice(0, args.limit ?? 8).map((id) => {
      const ex = byId.get(id)!;
      const last = lastBest(workouts, id);
      return {
        exerciseId: id,
        name: ex.name,
        muscle: ex.muscle,
        equipment: ex.equipment,
        difficulty: ex.difficulty,
        variations: ex.variations,
        curatedRecommendation: recommended.includes(id),
        muscleRecovery: recoveryOf(ex.muscle),
        lastPerformed: last,
        suggestedWeightKg: last ? suggestWeight(last.weightKg, last.reps, 'kg') : null,
      };
    });
    return {
      ok: true,
      data: { for: args.split_id ? splitName(args.split_id) : args.muscle, suggestions },
      meta: baseMeta(ctx, {
        units: { weightKg: UNITS.weight },
        notes: ['Weights suggested only from the user\'s own logged history; none if never logged.'],
      }),
    };
  },
});

const scheduleValue = z.union([splitIdSchema, z.array(splitIdSchema).min(1).max(3)]);

export const updateWeeklySchedule = defineTool({
  name: 'update_weekly_schedule',
  title: 'Update weekly split',
  description:
    "Changes which split the user trains on each weekday (e.g. after generating a new plan). Only the days given are changed. Use 'rest' for rest days; a list trains several splits that day. Requires the user's confirmation.",
  access: 'write',
  scope: 'plans:write',
  input: z.object({
    schedule: z
      .object({
        Mon: scheduleValue.optional(),
        Tue: scheduleValue.optional(),
        Wed: scheduleValue.optional(),
        Thu: scheduleValue.optional(),
        Fri: scheduleValue.optional(),
        Sat: scheduleValue.optional(),
        Sun: scheduleValue.optional(),
      })
      .refine((s) => Object.values(s).some((v) => v !== undefined), 'Give at least one day'),
  }),
  async preview(ctx, args) {
    const { profile } = await repo.getProfile(ctx);
    const changes = DAY_KEYS.filter((d) => args.schedule[d] !== undefined).map((d) => {
      const before = normalizeScheduleValue(profile.weekSchedule[d]).map(splitName).join(' + ') || 'Rest';
      const after = normalizeScheduleValue(args.schedule[d]!).map(splitName).join(' + ');
      return `${d}: ${before} → ${after}`;
    });
    return `Change the weekly split — ${changes.join('; ')}.`;
  },
  async run(ctx, args) {
    const { profile } = await repo.getProfile(ctx);
    const next: WeekSchedule = { ...profile.weekSchedule };
    for (const d of DAY_KEYS) {
      const v = args.schedule[d];
      if (v === undefined) continue;
      const list = Array.isArray(v) ? Array.from(new Set(v)) : [v];
      const training = list.filter((s) => s !== 'rest');
      next[d] = training.length === 0 ? 'rest' : training.length === 1 ? training[0] : training;
    }
    await repo.saveProfilePatch(ctx, { weekSchedule: next });
    return {
      ok: true,
      data: {
        weeklySchedule: Object.fromEntries(
          DAY_KEYS.map((d) => [d, normalizeScheduleValue(next[d]).map(splitName).join(' + ') || 'Rest'])
        ),
      },
      meta: baseMeta(ctx, { notes: ['Gym and water reminders are rescheduled automatically.'] }),
    };
  },
});

const planInput = z.object({
  split_id: splitIdSchema,
  exercises: z
    .array(
      z.object({
        exercise: z.string().min(2).max(80).describe('Exercise id or name'),
        variation: z.string().max(60).optional(),
        sets: z
          .array(z.object({ weight_kg: z.number().min(0).max(500), reps: z.number().int().min(1).max(100) }))
          .min(1)
          .max(10),
      })
    )
    .max(15)
    .describe('Ordered exercises; an empty list clears the plan for this split'),
});

async function buildPlan(ctx: Parameters<typeof repo.getCustomExercises>[0], args: z.output<typeof planInput>) {
  if (args.split_id === 'rest') throw new ToolError('invalid_input', 'Cannot plan a rest split.');
  const lib = allExercises(await repo.getCustomExercises(ctx));
  return args.exercises.map((e): PlannedExercise & { name: string } => {
    const ex = findExercise(e.exercise, lib);
    return {
      exerciseId: ex.id,
      name: ex.name,
      variation: resolveVariation(ex, e.variation),
      sets: e.sets.map((s) => ({ weight: round(s.weight_kg, 2), reps: s.reps })),
    };
  });
}

export const saveSplitPlan = defineTool({
  name: 'save_split_plan',
  title: 'Save planned workout for a split',
  description:
    "Saves the \"plan next workout\" for a split: the ordered exercises with planned weights and reps that the app pre-fills when the user starts that split. Replaces the existing plan for that split. Requires the user's confirmation.",
  access: 'write',
  scope: 'plans:write',
  input: planInput,
  async preview(ctx, args) {
    const plan = await buildPlan(ctx, args);
    if (plan.length === 0) return `Clear the saved plan for ${splitName(args.split_id)}.`;
    return `Save this plan for ${splitName(args.split_id)} (replaces the current one): ${plan
      .map((p) => `${p.name} (${p.variation}) ${p.sets.map((s) => `${s.weight} kg × ${s.reps}`).join(', ')}`)
      .join('; ')}.`;
  },
  async run(ctx, args) {
    const plan = await buildPlan(ctx, args);
    const state = await repo.getState(ctx);
    const splitPlans = { ...state.splitPlans, [args.split_id]: plan.map(({ name: _name, ...p }) => p) };
    await repo.saveStatePatch(ctx, { splitPlans });
    return {
      ok: true,
      data: { split: splitName(args.split_id), exercises: plan },
      meta: baseMeta(ctx, { units: { weight: UNITS.weight } }),
    };
  },
});

export const getRepTargets = defineTool({
  name: 'get_rep_targets',
  title: 'Get rep / hold targets',
  description:
    'Lists the user\'s goal targets (e.g. "100 push-ups non-stop", "2-minute plank"): goal, baseline, current and all-time best, progress percent, training days and the app\'s projected achievement date.',
  access: 'read',
  scope: 'plans:read',
  input: z.object({ include_inactive: z.boolean().optional().describe('Include paused/archived targets (default false)') }),
  async run(ctx, args) {
    const [state, attempts] = await Promise.all([repo.getState(ctx), repo.listTargetAttempts(ctx)]);
    const targets = state.targets.filter(
      (t) => args.include_inactive || t.status === 'active' || t.status === 'achieved'
    );
    return {
      ok: true,
      data: {
        targets: targets.map((t) => {
          const projection = projectAchievement(t, attempts, ctx.today);
          return {
            id: t.id,
            name: t.name,
            exerciseId: t.exerciseId,
            unit: t.unit,
            status: t.status,
            goal: t.goalValue,
            baseline: t.baseline,
            currentBest: getCurrentBest(t, attempts),
            allTimeBest: getAllTimeBest(t, attempts),
            progressPercent: Math.round(getTargetProgressPercent(t, attempts)),
            trainingDays: t.trainingDays,
            userTargetDate: t.targetDate,
            projection,
            attemptsLogged: attempts.filter((a) => a.targetId === t.id).length,
          };
        }),
      },
      meta: baseMeta(ctx, {
        units: { reps: 'reps', seconds: 'seconds' },
        ...(targets.length === 0 ? { missingData: ['The user has no rep/hold targets.'] } : {}),
      }),
    };
  },
});

export const planTools = [getCurrentWorkoutPlan, suggestExercises, getRepTargets, updateWeeklySchedule, saveSplitPlan];
