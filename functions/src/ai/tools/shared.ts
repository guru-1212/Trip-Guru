import dayjs from 'dayjs';
import { z } from 'zod';
import { EXERCISE_LIBRARY } from '@/workout/exerciseLibrary';
import { SPLIT_NAMES } from '@/workout/constants';
import type { CustomExercise, MuscleGroup, SplitId, WorkoutSession } from '@/workout/types';
import { ToolError } from '../envelope';
import type { ToolContext } from '../context';

/* ------------------------------------------------------------------ schemas */

export const SPLIT_IDS = [
  'ct', 'bb', 'sh', 'ctbb', 'legs', 'core', 'coresh', 'legsh', 'push', 'pull', 'legscore', 'rest',
] as const satisfies readonly SplitId[];

export const TRAINING_SPLIT_IDS = SPLIT_IDS.filter((s) => s !== 'rest') as Exclude<SplitId, 'rest'>[];

export const MUSCLES = ['Chest', 'Back', 'Shoulders', 'Triceps', 'Biceps', 'Legs', 'Core'] as const satisfies readonly MuscleGroup[];

export const DAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const splitIdSchema = z
  .enum(SPLIT_IDS)
  .describe(
    'Training split id: ' +
      SPLIT_IDS.map((id) => `${id} = ${SPLIT_NAMES[id]}`).join('; ')
  );

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((v) => dayjs(v).isValid() && dayjs(v).format('YYYY-MM-DD') === v, 'Not a real calendar date')
  .describe('Date as YYYY-MM-DD in the user\'s timezone');

export const muscleSchema = z.enum(MUSCLES).describe('Muscle group');

/* -------------------------------------------------------------------- dates */

export function shiftDate(date: string, days: number): string {
  return dayjs(date).add(days, 'day').format('YYYY-MM-DD');
}

export function daysBetween(from: string, to: string): number {
  return dayjs(to).diff(dayjs(from), 'day');
}

/** Resolves an optional [from, to] to a bounded inclusive range ending today by default. */
export function resolveRange(
  ctx: ToolContext,
  from: string | undefined,
  to: string | undefined,
  defaultDays: number,
  maxDays = 366
): { from: string; to: string } {
  const end = to ?? ctx.today;
  const start = from ?? shiftDate(end, -(defaultDays - 1));
  if (start > end) throw new ToolError('invalid_input', '`from` must be on or before `to`.');
  if (daysBetween(start, end) + 1 > maxDays) {
    throw new ToolError('invalid_input', `Date range is too long; use at most ${maxDays} days.`);
  }
  return { from: start, to: end };
}

export function assertNotFuture(ctx: ToolContext, date: string, what: string): void {
  if (date > ctx.today) {
    throw new ToolError('invalid_input', `${what} cannot be in the future (today is ${ctx.today}).`);
  }
}

/** Offset-based cursor for paginated lists. */
export function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const n = Number.parseInt(cursor, 10);
  if (!Number.isFinite(n) || n < 0) throw new ToolError('invalid_input', 'Invalid cursor.');
  return n;
}

export function round(n: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/* ---------------------------------------------------------------- exercises */

export interface ExerciseInfo {
  id: string;
  name: string;
  muscle: MuscleGroup;
  secondary?: MuscleGroup;
  equipment: string;
  difficulty: string;
  variations: string[];
  tips: string[];
  splitIds: SplitId[];
  custom: boolean;
}

export function allExercises(custom: CustomExercise[]): ExerciseInfo[] {
  return [
    ...EXERCISE_LIBRARY.map((e) => ({
      id: e.id,
      name: e.name,
      muscle: e.muscle,
      ...(e.secondary ? { secondary: e.secondary } : {}),
      equipment: e.equipment,
      difficulty: e.difficulty,
      variations: e.variations,
      tips: e.tips,
      splitIds: e.splitIds,
      custom: false,
    })),
    ...custom.map((e) => ({
      id: e.id,
      name: e.name,
      muscle: e.muscle,
      ...(e.secondary ? { secondary: e.secondary } : {}),
      equipment: e.equipment,
      difficulty: e.difficulty,
      variations: e.variations ?? [],
      tips: e.notes ? [e.notes] : [],
      splitIds: [] as SplitId[],
      custom: true,
    })),
  ];
}

export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Finds an exercise by id or name (case/space-insensitive, then partial match).
 * Ambiguous or unknown names raise a helpful error instead of guessing.
 */
export function findExercise(query: string, list: ExerciseInfo[]): ExerciseInfo {
  const q = query.trim();
  const byId = list.find((e) => e.id === q);
  if (byId) return byId;
  const nq = normalizeName(q);
  const exact = list.filter((e) => normalizeName(e.name) === nq || normalizeName(e.id) === nq);
  if (exact.length === 1) return exact[0];
  const partial = list.filter(
    (e) => normalizeName(e.name).includes(nq) || (nq.length >= 4 && nq.includes(normalizeName(e.name)))
  );
  if (partial.length === 1) return partial[0];
  const candidates = (exact.length ? exact : partial).slice(0, 6);
  if (candidates.length > 1) {
    throw new ToolError(
      'invalid_input',
      `"${query}" matches several exercises: ${candidates.map((c) => `${c.name} (id: ${c.id})`).join(', ')}. Use the exact id.`
    );
  }
  throw new ToolError(
    'not_found',
    `No exercise called "${query}" in the user's library. Use search_exercises to find the right id.`
  );
}

/** Matches a requested variation against the exercise's variations; falls back to the first. */
export function resolveVariation(ex: ExerciseInfo, requested: string | undefined): string {
  if (!requested) return ex.variations[0] ?? 'Standard';
  const n = normalizeName(requested);
  const match =
    ex.variations.find((v) => normalizeName(v) === n) ??
    ex.variations.find((v) => normalizeName(v).includes(n) || n.includes(normalizeName(v)));
  return match ?? requested.trim();
}

/* ----------------------------------------------------------------- workouts */

export function bestSet(sets: { weight: number; reps: number; done: boolean }[]) {
  const best = sets
    .filter((s) => s.done)
    .sort((a, b) => b.weight - a.weight || b.reps - a.reps)[0];
  return best ? { weightKg: best.weight, reps: best.reps } : null;
}

export function summarizeWorkout(w: WorkoutSession) {
  return {
    id: w.id,
    type: 'gym' as const,
    date: w.date,
    split: { id: w.splitId, name: w.splitName || SPLIT_NAMES[w.splitId] || w.splitId },
    durationSeconds: w.duration ?? 0,
    completedSets: w.totalSets ?? 0,
    totalVolumeKg: Math.round(w.totalVolume ?? 0),
    exercises: (w.exercises ?? []).map((e) => ({
      exerciseId: e.exerciseId,
      name: e.name,
      muscle: e.muscle,
      variation: e.variation,
      completedSets: e.sets.filter((s) => s.done).length,
      bestSet: bestSet(e.sets),
    })),
  };
}

export function splitName(id: SplitId): string {
  return SPLIT_NAMES[id] ?? id;
}
