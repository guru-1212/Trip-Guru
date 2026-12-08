import { z } from 'zod';
import { getExercisesForSplit } from '@/workout/exerciseLibrary';
import { getExerciseTargets, getSubMuscleName } from '@/workout/muscleCoverage';
import {
  HOME_EXERCISE_LIBRARY,
  HOME_ROUTINES,
  describeHomePrescription,
  estimateHomeMinutes,
  filterHomeExercises,
  mergeHomeExercises,
  resolveRoutine,
  type HomeExercise,
  type HomeFocus,
} from '@/workout/homeWorkout';
import { baseMeta } from '../context';
import { UNITS } from '../envelope';
import * as repo from '../repo';
import { allExercises, bestSet, findExercise, muscleSchema, normalizeName, splitIdSchema, splitName } from './shared';
import { defineTool } from './tool';

const HOME_FOCUS = ['Full Body', 'Upper Body', 'Lower Body', 'Core', 'Cardio'] as const satisfies readonly HomeFocus[];

export const searchExercises = defineTool({
  name: 'search_exercises',
  title: 'Search exercise library',
  description:
    "Searches the user's gym exercise library (built-in + their custom exercises) by name, muscle group, equipment or split. Returns exercise ids, muscle, equipment, difficulty and variations. Use to find the id for log_workout or to browse options.",
  access: 'read',
  scope: 'workouts:read',
  input: z.object({
    query: z.string().max(60).optional().describe('Name fragment, e.g. "curl"'),
    muscle: muscleSchema.optional(),
    equipment: z.string().max(40).optional().describe('e.g. Barbell, Dumbbell, Machine, Cable, Bodyweight'),
    split_id: splitIdSchema.optional(),
    limit: z.number().int().min(1).max(50).optional().describe('Default 15'),
  }),
  async run(ctx, args) {
    const lib = allExercises(await repo.getCustomExercises(ctx));
    const inSplit = args.split_id && args.split_id !== 'rest' ? new Set(getExercisesForSplit(args.split_id).map((e) => e.id)) : null;
    const q = args.query ? normalizeName(args.query) : '';
    const eq = args.equipment ? normalizeName(args.equipment) : '';
    const results = lib.filter(
      (e) =>
        (!q || normalizeName(e.name).includes(q) || e.variations.some((v) => normalizeName(v).includes(q))) &&
        (!args.muscle || e.muscle === args.muscle || e.secondary === args.muscle) &&
        (!eq || normalizeName(e.equipment).includes(eq)) &&
        (!inSplit || inSplit.has(e.id))
    );
    const limit = args.limit ?? 15;
    return {
      ok: true,
      data: {
        totalMatches: results.length,
        exercises: results.slice(0, limit).map((e) => ({
          exerciseId: e.id,
          name: e.name,
          muscle: e.muscle,
          secondaryMuscle: e.secondary ?? null,
          equipment: e.equipment,
          difficulty: e.difficulty,
          variations: e.variations,
          custom: e.custom,
        })),
      },
      meta: baseMeta(ctx, {
        pagination: { limit, returned: Math.min(limit, results.length), hasMore: results.length > limit },
        ...(results.length === 0 ? { missingData: ['No exercise matches these filters.'] } : {}),
      }),
    };
  },
});

export const getExerciseDetails = defineTool({
  name: 'get_exercise_details',
  title: 'Get exercise details and instructions',
  description:
    "Returns one gym exercise's details: primary/secondary muscle, the specific sub-muscles it targets, equipment, difficulty, variations, form tips (instructions), the splits it belongs to, and the user's PR and last performance.",
  access: 'read',
  scope: 'workouts:read',
  input: z.object({ exercise: z.string().min(2).max(80).describe('Exercise id or name') }),
  async run(ctx, args) {
    const [custom, state, workouts] = await Promise.all([
      repo.getCustomExercises(ctx),
      repo.getState(ctx),
      repo.listWorkouts(ctx, {}),
    ]);
    const ex = findExercise(args.exercise, allExercises(custom));
    const targets = getExerciseTargets(ex.id, custom);
    const lastWorkout = workouts.find((w) => w.exercises.some((e) => e.exerciseId === ex.id && e.sets.some((s) => s.done)));
    const lastEx = lastWorkout?.exercises.find((e) => e.exerciseId === ex.id);
    const pr = state.prs[ex.id];
    return {
      ok: true,
      data: {
        exerciseId: ex.id,
        name: ex.name,
        muscle: ex.muscle,
        secondaryMuscle: ex.secondary ?? null,
        targetedSubMuscles: {
          primary: targets.primary.map(getSubMuscleName),
          secondary: targets.secondary.map(getSubMuscleName),
        },
        equipment: ex.equipment,
        difficulty: ex.difficulty,
        variations: ex.variations,
        formTips: ex.tips,
        splits: ex.splitIds.map((s) => ({ id: s, name: splitName(s) })),
        custom: ex.custom,
        personalRecord: pr ? { weightKg: pr.weight, reps: pr.reps, date: pr.date, variation: pr.variation } : null,
        lastPerformed: lastWorkout && lastEx ? { date: lastWorkout.date, variation: lastEx.variation, bestSet: bestSet(lastEx.sets) } : null,
      },
      meta: baseMeta(ctx, {
        units: { weightKg: UNITS.weight },
        ...(ex.tips.length === 0 ? { missingData: ['No form tips are stored for this exercise.'] } : {}),
      }),
    };
  },
});

function homeExerciseView(e: HomeExercise) {
  return {
    exerciseId: e.id,
    name: e.name,
    focus: e.focus,
    muscles: e.muscles,
    level: e.level,
    prescription: describeHomePrescription(e),
    measure: e.measure,
    restSeconds: e.restSeconds,
    tips: e.tips,
    mediaUrl: e.mediaUrl ?? null,
    mediaType: e.mediaType ?? null,
    custom: !e.builtIn,
  };
}

export const getHomeWorkoutRoutines = defineTool({
  name: 'get_home_workout_routines',
  title: 'Get home workout routines',
  description:
    'Lists the ready-made no-equipment home routines (full body, upper, lower, core, cardio) with their exercises, sets × reps/time, estimated minutes, tips and GIF/image media links. Use for "give me a home workout" or when the user has no gym access.',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({ focus: z.enum(HOME_FOCUS).optional() }),
  async run(ctx, args) {
    const exercises = mergeHomeExercises(HOME_EXERCISE_LIBRARY, await repo.listHomeExerciseDocs(ctx));
    const routines = HOME_ROUTINES.filter((r) => !args.focus || r.focus === args.focus).map((r) => {
      const list = resolveRoutine(r, exercises);
      return {
        routineId: r.id,
        name: r.name,
        description: r.description,
        focus: r.focus,
        level: r.level,
        estimatedMinutes: estimateHomeMinutes(list),
        exercises: list.map(homeExerciseView),
      };
    });
    return {
      ok: true,
      data: { routines },
      meta: baseMeta(ctx, { units: { restSeconds: 'seconds', estimatedMinutes: 'minutes' } }),
    };
  },
});

export const searchHomeExercises = defineTool({
  name: 'search_home_exercises',
  title: 'Search home exercises',
  description:
    'Searches the no-equipment home exercise library (built-in + custom) by name, muscle or focus. Returns prescriptions, form tips and GIF/image media links (exercise media).',
  access: 'read',
  scope: 'workouts:read',
  input: z.object({
    query: z.string().max(60).optional(),
    muscle: muscleSchema.optional(),
    focus: z.enum(HOME_FOCUS).optional(),
    limit: z.number().int().min(1).max(50).optional().describe('Default 15'),
  }),
  async run(ctx, args) {
    const exercises = mergeHomeExercises(HOME_EXERCISE_LIBRARY, await repo.listHomeExerciseDocs(ctx));
    const results = filterHomeExercises(exercises, {
      search: args.query,
      muscle: args.muscle ?? 'All',
      focus: args.focus ?? 'All',
    });
    const limit = args.limit ?? 15;
    return {
      ok: true,
      data: { totalMatches: results.length, exercises: results.slice(0, limit).map(homeExerciseView) },
      meta: baseMeta(ctx, {
        pagination: { limit, returned: Math.min(limit, results.length), hasMore: results.length > limit },
        notes: ['mediaUrl is null when no GIF/image has been added for the exercise.'],
      }),
    };
  },
});

export const libraryTools = [searchExercises, getExerciseDetails, getHomeWorkoutRoutines, searchHomeExercises];
