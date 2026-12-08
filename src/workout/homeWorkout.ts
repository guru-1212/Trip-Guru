/**
 * Home workouts: equipment-free bodyweight training.
 *
 * Kept separate from the gym model (SplitId / WorkoutSession / PRs) so the gym
 * features, analytics and Cloud Functions are unaffected. Data lives under the
 * FitTrack owner's account (`users/{ownerUid}/fittrackHomeExercises` and
 * `users/{ownerUid}/fittrackHomeWorkouts`), which the existing
 * `users/{uid}/{document=**}` Firestore rule already covers for owners and
 * accepted training partners.
 *
 * This file is pure (no Firebase / DOM) so it can be unit tested.
 */
import dayjs from 'dayjs';
import type { Difficulty, MuscleGroup } from './types';
import { MAX_WORKOUT_SECONDS, formatDuration } from './utils';

export type HomeFocus = 'Full Body' | 'Upper Body' | 'Lower Body' | 'Core' | 'Cardio';

/** Reps-based ("15 squats") or time-based ("30 s plank"). */
export type HomeMeasure = 'reps' | 'time';

export type HomeMediaType = 'gif' | 'image';

export const HOME_FOCUS_ORDER: HomeFocus[] = ['Full Body', 'Upper Body', 'Lower Body', 'Core', 'Cardio'];

export const HOME_FOCUS_COLORS: Record<HomeFocus, string> = {
  'Full Body': '#8b5cf6',
  'Upper Body': '#ef4444',
  'Lower Body': '#22c55e',
  Core: '#f59e0b',
  Cardio: '#06b6d4',
};

export interface HomeExercise {
  id: string;
  name: string;
  focus: HomeFocus;
  muscles: MuscleGroup[];
  measure: HomeMeasure;
  defaultSets: number;
  /** Target reps per set (measure = reps). */
  defaultReps: number;
  /** Target seconds per set (measure = time). */
  defaultSeconds: number;
  restSeconds: number;
  level: Difficulty;
  tips: string[];
  /** Download URL (Firebase Storage) or pasted http(s) URL of a GIF / image. */
  mediaUrl?: string;
  /** Storage path when the media was uploaded, so it can be deleted. */
  mediaPath?: string;
  mediaType?: HomeMediaType;
  /** True for the defaults shipped with the app. */
  builtIn: boolean;
  createdBy?: string;
}

/**
 * Firestore doc in `fittrackHomeExercises/{id}`.
 * - Custom exercise: full fields, `builtIn: false`.
 * - Built-in: an override (media and/or edited defaults), `builtIn: true`.
 */
export type HomeExerciseDoc = Partial<Omit<HomeExercise, 'id' | 'builtIn'>> & {
  id: string;
  builtIn: boolean;
  updatedBy?: string;
  updatedAt?: unknown;
};

export interface HomeSetLog {
  /** Planned reps or seconds. */
  target: number;
  /** Achieved reps or seconds (editable). */
  actual: number;
  done: boolean;
}

export interface HomeSessionExercise {
  exerciseId: string;
  name: string;
  focus: HomeFocus;
  muscles: MuscleGroup[];
  measure: HomeMeasure;
  restSeconds: number;
  sets: HomeSetLog[];
}

/** In-progress session (kept on the device in localStorage). */
export interface ActiveHomeWorkout {
  id: string;
  title: string;
  routineId?: string;
  startedAt: number;
  exercises: HomeSessionExercise[];
}

/** Completed session in `fittrackHomeWorkouts/{id}`. */
export interface HomeWorkoutSession {
  id: string;
  /** Local date YYYY-MM-DD. */
  date: string;
  startedAt: number;
  completedAt: number;
  /** Seconds. */
  duration: number;
  title: string;
  routineId?: string;
  exercises: HomeSessionExercise[];
  totalSets: number;
  totalReps: number;
  totalSeconds: number;
  /** Who logged it (owner or a training partner). */
  loggedByUid?: string;
  loggedByName?: string;
  notes?: string;
}

export interface HomeRoutine {
  id: string;
  name: string;
  description: string;
  focus: HomeFocus;
  level: Difficulty;
  exerciseIds: string[];
}

type BuiltInSeed = Omit<HomeExercise, 'builtIn' | 'defaultReps' | 'defaultSeconds' | 'restSeconds' | 'defaultSets'> & {
  defaultSets?: number;
  defaultReps?: number;
  defaultSeconds?: number;
  restSeconds?: number;
};

function seed(s: BuiltInSeed): HomeExercise {
  return {
    defaultSets: 3,
    defaultReps: s.measure === 'reps' ? 12 : 0,
    defaultSeconds: s.measure === 'time' ? 30 : 0,
    restSeconds: 30,
    ...s,
    builtIn: true,
  };
}

/** Default equipment-free exercises. Nothing here needs dumbbells, bars, chairs or bands. */
export const HOME_EXERCISE_LIBRARY: HomeExercise[] = [
  // ── Upper body ────────────────────────────────────────────────────────────
  seed({ id: 'home-push-up', name: 'Push-Up', focus: 'Upper Body', muscles: ['Chest', 'Triceps', 'Shoulders'], measure: 'reps', defaultReps: 12, level: 'Beginner', tips: ['Body in one straight line from head to heels', 'Lower until chest is a fist from the floor', 'Elbows about 45° from your body'] }),
  seed({ id: 'home-knee-push-up', name: 'Knee Push-Up', focus: 'Upper Body', muscles: ['Chest', 'Triceps'], measure: 'reps', defaultReps: 12, level: 'Beginner', tips: ['Knees on the floor, hips in line with shoulders', 'Great stepping stone to full push-ups'] }),
  seed({ id: 'home-wide-push-up', name: 'Wide Push-Up', focus: 'Upper Body', muscles: ['Chest', 'Shoulders'], measure: 'reps', defaultReps: 10, level: 'Intermediate', tips: ['Hands wider than shoulders', 'Keep core braced, do not sag hips'] }),
  seed({ id: 'home-diamond-push-up', name: 'Diamond Push-Up', focus: 'Upper Body', muscles: ['Triceps', 'Chest'], measure: 'reps', defaultReps: 8, level: 'Intermediate', tips: ['Thumbs and index fingers form a diamond under the chest', 'Elbows stay close to the ribs'] }),
  seed({ id: 'home-pike-push-up', name: 'Pike Push-Up', focus: 'Upper Body', muscles: ['Shoulders', 'Triceps'], measure: 'reps', defaultReps: 8, level: 'Intermediate', tips: ['Hips high in an inverted V', 'Lower the top of your head toward the floor between your hands'] }),
  seed({ id: 'home-shoulder-taps', name: 'Plank Shoulder Taps', focus: 'Upper Body', muscles: ['Shoulders', 'Core'], measure: 'reps', defaultReps: 20, level: 'Beginner', tips: ['High plank, feet wide for balance', 'Tap the opposite shoulder without rocking the hips'] }),
  seed({ id: 'home-superman', name: 'Superman', focus: 'Upper Body', muscles: ['Back'], measure: 'reps', defaultReps: 12, level: 'Beginner', tips: ['Lie face down, lift arms, chest and legs together', 'Pause for a second at the top, squeeze the lower back and glutes'] }),
  seed({ id: 'home-reverse-snow-angel', name: 'Reverse Snow Angel', focus: 'Upper Body', muscles: ['Back', 'Shoulders'], measure: 'reps', defaultReps: 10, level: 'Beginner', tips: ['Face down, arms hovering off the floor', 'Sweep arms from hips to overhead and back slowly'] }),
  seed({ id: 'home-arm-circles', name: 'Arm Circles', focus: 'Upper Body', muscles: ['Shoulders'], measure: 'time', defaultSeconds: 30, restSeconds: 15, level: 'Beginner', tips: ['Arms straight out to the side', 'Switch direction halfway through'] }),

  // ── Lower body ────────────────────────────────────────────────────────────
  seed({ id: 'home-squat', name: 'Bodyweight Squat', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['Feet shoulder-width, toes slightly out', 'Sit back and down, chest up', 'Knees track over toes'] }),
  seed({ id: 'home-sumo-squat', name: 'Sumo Squat', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['Wide stance, toes turned out', 'Push knees out as you lower'] }),
  seed({ id: 'home-jump-squat', name: 'Jump Squat', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 12, level: 'Intermediate', tips: ['Explode up from the squat', 'Land softly and go straight into the next rep'] }),
  seed({ id: 'home-squat-hold', name: 'Squat Hold', focus: 'Lower Body', muscles: ['Legs'], measure: 'time', defaultSeconds: 30, level: 'Beginner', tips: ['Hold the bottom of a squat, thighs near parallel', 'Arms forward for balance, breathe steadily'] }),
  seed({ id: 'home-forward-lunge', name: 'Forward Lunge', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 10, level: 'Beginner', tips: ['Step forward, both knees to ~90°', 'Reps are per leg'] }),
  seed({ id: 'home-reverse-lunge', name: 'Reverse Lunge', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 10, level: 'Beginner', tips: ['Step back, front knee stays over the ankle', 'Easier on the knees than forward lunges', 'Reps are per leg'] }),
  seed({ id: 'home-glute-bridge', name: 'Glute Bridge', focus: 'Lower Body', muscles: ['Legs', 'Core'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['Lie on your back, feet flat near hips', 'Drive hips up, squeeze glutes at the top'] }),
  seed({ id: 'home-single-leg-bridge', name: 'Single-Leg Glute Bridge', focus: 'Lower Body', muscles: ['Legs', 'Core'], measure: 'reps', defaultReps: 10, level: 'Intermediate', tips: ['One foot on the floor, other leg straight up', 'Keep hips level', 'Reps are per leg'] }),
  seed({ id: 'home-donkey-kick', name: 'Donkey Kicks', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['On all fours, kick one heel toward the ceiling', 'Keep the knee bent at 90°', 'Reps are per leg'] }),
  seed({ id: 'home-fire-hydrant', name: 'Fire Hydrants', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['On all fours, lift the bent knee out to the side', 'Do not rotate the torso', 'Reps are per leg'] }),
  seed({ id: 'home-calf-raise', name: 'Standing Calf Raise', focus: 'Lower Body', muscles: ['Legs'], measure: 'reps', defaultReps: 20, restSeconds: 20, level: 'Beginner', tips: ['Rise onto the balls of your feet', 'Pause at the top, lower slowly'] }),

  // ── Core ──────────────────────────────────────────────────────────────────
  seed({ id: 'home-plank', name: 'Plank', focus: 'Core', muscles: ['Core', 'Shoulders'], measure: 'time', defaultSeconds: 30, level: 'Beginner', tips: ['Elbows under shoulders', 'Squeeze glutes, do not let the hips sag'] }),
  seed({ id: 'home-side-plank', name: 'Side Plank', focus: 'Core', muscles: ['Core'], measure: 'time', defaultSeconds: 20, level: 'Intermediate', tips: ['Elbow under shoulder, body in a straight line', 'Time is per side'] }),
  seed({ id: 'home-crunch', name: 'Crunches', focus: 'Core', muscles: ['Core'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['Lift shoulder blades off the floor', 'Do not pull on your neck'] }),
  seed({ id: 'home-sit-up', name: 'Sit-Ups', focus: 'Core', muscles: ['Core'], measure: 'reps', defaultReps: 15, level: 'Beginner', tips: ['Feet flat, roll up all the way', 'Lower down with control'] }),
  seed({ id: 'home-bicycle-crunch', name: 'Bicycle Crunches', focus: 'Core', muscles: ['Core'], measure: 'reps', defaultReps: 20, level: 'Beginner', tips: ['Elbow toward the opposite knee', 'Slow and controlled beats fast'] }),
  seed({ id: 'home-leg-raise', name: 'Lying Leg Raises', focus: 'Core', muscles: ['Core'], measure: 'reps', defaultReps: 12, level: 'Intermediate', tips: ['Lower back pressed into the floor', 'Lower the legs slowly'] }),
  seed({ id: 'home-flutter-kicks', name: 'Flutter Kicks', focus: 'Core', muscles: ['Core'], measure: 'time', defaultSeconds: 30, level: 'Beginner', tips: ['Legs straight, small fast kicks', 'Keep the lower back down'] }),
  seed({ id: 'home-russian-twist', name: 'Russian Twist', focus: 'Core', muscles: ['Core'], measure: 'reps', defaultReps: 20, level: 'Beginner', tips: ['Lean back, feet up or down', 'Rotate the chest, not just the arms'] }),
  seed({ id: 'home-dead-bug', name: 'Dead Bug', focus: 'Core', muscles: ['Core'], measure: 'reps', defaultReps: 12, level: 'Beginner', tips: ['Opposite arm and leg extend together', 'Lower back stays glued to the floor'] }),
  seed({ id: 'home-bird-dog', name: 'Bird Dog', focus: 'Core', muscles: ['Core', 'Back'], measure: 'reps', defaultReps: 12, level: 'Beginner', tips: ['On all fours, extend opposite arm and leg', 'Hold for a second, keep hips square'] }),
  seed({ id: 'home-hollow-hold', name: 'Hollow Body Hold', focus: 'Core', muscles: ['Core'], measure: 'time', defaultSeconds: 20, level: 'Advanced', tips: ['Arms overhead, legs straight, shoulders and feet off the floor', 'Lower back pressed down'] }),

  // ── Cardio ────────────────────────────────────────────────────────────────
  seed({ id: 'home-jumping-jacks', name: 'Jumping Jacks', focus: 'Cardio', muscles: ['Legs', 'Shoulders'], measure: 'time', defaultSeconds: 45, restSeconds: 15, level: 'Beginner', tips: ['Land softly on the balls of your feet', 'Arms fully overhead each rep'] }),
  seed({ id: 'home-jog-in-place', name: 'Jog in Place', focus: 'Cardio', muscles: ['Legs'], measure: 'time', defaultSeconds: 60, restSeconds: 15, level: 'Beginner', tips: ['Easy pace to warm up', 'Swing the arms naturally'] }),
  seed({ id: 'home-high-knees', name: 'High Knees', focus: 'Cardio', muscles: ['Legs', 'Core'], measure: 'time', defaultSeconds: 30, restSeconds: 20, level: 'Beginner', tips: ['Drive knees to hip height', 'Stay on the balls of your feet'] }),
  seed({ id: 'home-butt-kicks', name: 'Butt Kicks', focus: 'Cardio', muscles: ['Legs'], measure: 'time', defaultSeconds: 30, restSeconds: 20, level: 'Beginner', tips: ['Heels toward glutes', 'Quick, light steps'] }),
  seed({ id: 'home-mountain-climbers', name: 'Mountain Climbers', focus: 'Cardio', muscles: ['Core', 'Shoulders', 'Legs'], measure: 'time', defaultSeconds: 30, level: 'Intermediate', tips: ['High plank, drive knees to chest alternately', 'Hips stay low'] }),
  seed({ id: 'home-skater-jumps', name: 'Skater Jumps', focus: 'Cardio', muscles: ['Legs'], measure: 'reps', defaultReps: 20, level: 'Intermediate', tips: ['Leap side to side, landing on one leg', 'Swing arms across for balance'] }),
  seed({ id: 'home-burpee', name: 'Burpees', focus: 'Full Body', muscles: ['Chest', 'Legs', 'Core'], measure: 'reps', defaultReps: 10, restSeconds: 45, level: 'Intermediate', tips: ['Squat, kick back to plank, chest to floor, jump up', 'Step back instead of jumping to make it easier'] }),

  // ── Full body ─────────────────────────────────────────────────────────────
  seed({ id: 'home-inchworm', name: 'Inchworm', focus: 'Full Body', muscles: ['Core', 'Shoulders', 'Legs'], measure: 'reps', defaultReps: 8, level: 'Beginner', tips: ['Fold forward, walk hands out to plank, walk back', 'Keep legs as straight as comfortable'] }),
  seed({ id: 'home-bear-crawl', name: 'Bear Crawl', focus: 'Full Body', muscles: ['Shoulders', 'Core', 'Legs'], measure: 'time', defaultSeconds: 30, level: 'Intermediate', tips: ['Knees hover an inch off the floor', 'Crawl forward and back with opposite hand and foot'] }),
  seed({ id: 'home-squat-to-reach', name: 'Squat to Overhead Reach', focus: 'Full Body', muscles: ['Legs', 'Shoulders'], measure: 'reps', defaultReps: 12, level: 'Beginner', tips: ['Squat down, then stand and reach tall onto your toes'] }),
];

export const HOME_ROUTINES: HomeRoutine[] = [
  {
    id: 'routine-beginner-full-body',
    name: 'Beginner Full Body',
    description: 'A gentle start: every major muscle, no jumping.',
    focus: 'Full Body',
    level: 'Beginner',
    exerciseIds: ['home-jog-in-place', 'home-squat', 'home-knee-push-up', 'home-glute-bridge', 'home-reverse-lunge', 'home-plank', 'home-bird-dog'],
  },
  {
    id: 'routine-upper-body',
    name: 'Upper Body Burn',
    description: 'Chest, shoulders, triceps and back using only push-up variations and floor work.',
    focus: 'Upper Body',
    level: 'Intermediate',
    exerciseIds: ['home-arm-circles', 'home-push-up', 'home-wide-push-up', 'home-diamond-push-up', 'home-pike-push-up', 'home-shoulder-taps', 'home-superman', 'home-reverse-snow-angel'],
  },
  {
    id: 'routine-lower-body',
    name: 'Legs & Glutes',
    description: 'Squats, lunges and glute work for strong legs.',
    focus: 'Lower Body',
    level: 'Beginner',
    exerciseIds: ['home-squat', 'home-reverse-lunge', 'home-sumo-squat', 'home-glute-bridge', 'home-donkey-kick', 'home-fire-hydrant', 'home-calf-raise', 'home-squat-hold'],
  },
  {
    id: 'routine-core',
    name: 'Core Crusher',
    description: 'Abs and obliques, front and side.',
    focus: 'Core',
    level: 'Beginner',
    exerciseIds: ['home-crunch', 'home-bicycle-crunch', 'home-leg-raise', 'home-flutter-kicks', 'home-russian-twist', 'home-dead-bug', 'home-plank', 'home-side-plank'],
  },
  {
    id: 'routine-hiit',
    name: 'HIIT Fat Burner',
    description: 'Short, intense cardio blocks to get the heart rate up.',
    focus: 'Cardio',
    level: 'Intermediate',
    exerciseIds: ['home-jumping-jacks', 'home-high-knees', 'home-burpee', 'home-mountain-climbers', 'home-jump-squat', 'home-skater-jumps', 'home-butt-kicks'],
  },
  {
    id: 'routine-full-body-intermediate',
    name: 'Full Body Strength',
    description: 'Harder variations for when the basics feel easy.',
    focus: 'Full Body',
    level: 'Advanced',
    exerciseIds: ['home-inchworm', 'home-burpee', 'home-push-up', 'home-jump-squat', 'home-pike-push-up', 'home-single-leg-bridge', 'home-bear-crawl', 'home-hollow-hold'],
  },
];

const VALID_FOCUS = new Set<HomeFocus>(HOME_FOCUS_ORDER);
const VALID_LEVELS = new Set<Difficulty>(['Beginner', 'Intermediate', 'Advanced']);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

/** Fill gaps in a stored custom exercise so the UI never sees undefined fields. */
export function normalizeCustomHomeExercise(docData: HomeExerciseDoc): HomeExercise | null {
  const name = (docData.name ?? '').trim();
  if (!name) return null;
  const measure: HomeMeasure = docData.measure === 'time' ? 'time' : 'reps';
  return {
    id: docData.id,
    name,
    focus: docData.focus && VALID_FOCUS.has(docData.focus) ? docData.focus : 'Full Body',
    muscles: Array.isArray(docData.muscles) ? docData.muscles : [],
    measure,
    defaultSets: clampInt(docData.defaultSets, 1, 20, 3),
    defaultReps: clampInt(docData.defaultReps, 0, 1000, measure === 'reps' ? 12 : 0),
    defaultSeconds: clampInt(docData.defaultSeconds, 0, 3600, measure === 'time' ? 30 : 0),
    restSeconds: clampInt(docData.restSeconds, 0, 600, 30),
    level: docData.level && VALID_LEVELS.has(docData.level) ? docData.level : 'Beginner',
    tips: Array.isArray(docData.tips) ? docData.tips.filter((t) => typeof t === 'string' && t.trim()) : [],
    mediaUrl: docData.mediaUrl || undefined,
    mediaPath: docData.mediaPath || undefined,
    mediaType: docData.mediaType,
    builtIn: false,
    createdBy: docData.createdBy,
  };
}

const OVERRIDABLE_FIELDS = [
  'name',
  'focus',
  'muscles',
  'measure',
  'defaultSets',
  'defaultReps',
  'defaultSeconds',
  'restSeconds',
  'level',
  'tips',
  'mediaUrl',
  'mediaPath',
  'mediaType',
] as const;

export const HOME_MEDIA_FIELDS = ['mediaUrl', 'mediaPath', 'mediaType'] as const;

/** Apply a stored override (media / edited defaults) on top of a built-in exercise. */
export function applyBuiltInOverride(base: HomeExercise, override: HomeExerciseDoc | undefined): HomeExercise {
  if (!override) return base;
  const out: HomeExercise = { ...base };
  for (const field of OVERRIDABLE_FIELDS) {
    const value = override[field];
    if (value === undefined || value === null || value === '') continue;
    (out as unknown as Record<string, unknown>)[field] = value;
  }
  // Re-run validation so a bad override cannot break the UI.
  const normalized = normalizeCustomHomeExercise({ ...out, builtIn: false });
  return normalized ? { ...normalized, builtIn: true } : base;
}

/** True when a built-in has edited fields beyond its media. */
export function hasNonMediaOverride(override: HomeExerciseDoc | undefined): boolean {
  if (!override) return false;
  return OVERRIDABLE_FIELDS.some(
    (f) => !(HOME_MEDIA_FIELDS as readonly string[]).includes(f) && override[f] !== undefined
  );
}

/** Built-ins (with overrides applied) followed by valid custom exercises. */
export function mergeHomeExercises(
  library: HomeExercise[],
  docs: HomeExerciseDoc[]
): HomeExercise[] {
  const byId = new Map(docs.filter((d) => d.builtIn).map((d) => [d.id, d]));
  const builtInIds = new Set(library.map((e) => e.id));
  const builtIns = library.map((ex) => applyBuiltInOverride(ex, byId.get(ex.id)));
  const customs = docs
    .filter((d) => !d.builtIn && !builtInIds.has(d.id))
    .map(normalizeCustomHomeExercise)
    .filter((e): e is HomeExercise => e !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...builtIns, ...customs];
}

export function groupHomeExercisesByFocus(
  exercises: HomeExercise[]
): { focus: HomeFocus; exercises: HomeExercise[] }[] {
  return HOME_FOCUS_ORDER.map((focus) => ({
    focus,
    exercises: exercises.filter((e) => e.focus === focus),
  })).filter((g) => g.exercises.length > 0);
}

export function filterHomeExercises(
  exercises: HomeExercise[],
  opts: { search?: string; muscle?: MuscleGroup | 'All'; focus?: HomeFocus | 'All'; missingMediaOnly?: boolean }
): HomeExercise[] {
  const q = (opts.search ?? '').trim().toLowerCase();
  return exercises.filter((e) => {
    if (opts.focus && opts.focus !== 'All' && e.focus !== opts.focus) return false;
    if (opts.muscle && opts.muscle !== 'All' && !e.muscles.includes(opts.muscle)) return false;
    if (opts.missingMediaOnly && e.mediaUrl) return false;
    if (!q) return true;
    return (
      e.name.toLowerCase().includes(q) ||
      e.focus.toLowerCase().includes(q) ||
      e.muscles.some((m) => m.toLowerCase().includes(q)) ||
      e.level.toLowerCase().includes(q)
    );
  });
}

export function targetFor(ex: Pick<HomeExercise, 'measure' | 'defaultReps' | 'defaultSeconds'>): number {
  return ex.measure === 'time' ? ex.defaultSeconds : ex.defaultReps;
}

export function formatHomeTarget(measure: HomeMeasure, value: number): string {
  if (measure === 'reps') return `${value} rep${value === 1 ? '' : 's'}`;
  if (value >= 60 && value % 60 === 0) return `${value / 60} min`;
  if (value >= 60) return `${Math.floor(value / 60)}m ${value % 60}s`;
  return `${value}s`;
}

export function describeHomePrescription(ex: HomeExercise): string {
  return `${ex.defaultSets} × ${formatHomeTarget(ex.measure, targetFor(ex))}`;
}

export function toSessionExercise(ex: HomeExercise): HomeSessionExercise {
  const target = targetFor(ex);
  return {
    exerciseId: ex.id,
    name: ex.name,
    focus: ex.focus,
    muscles: ex.muscles,
    measure: ex.measure,
    restSeconds: ex.restSeconds,
    sets: Array.from({ length: Math.max(1, ex.defaultSets) }, () => ({ target, actual: target, done: false })),
  };
}

export function createActiveHomeWorkout(
  exercises: HomeExercise[],
  opts: { id: string; title: string; routineId?: string; now: number }
): ActiveHomeWorkout {
  return {
    id: opts.id,
    title: opts.title,
    routineId: opts.routineId,
    startedAt: opts.now,
    exercises: exercises.map(toSessionExercise),
  };
}

/** Resolve a routine to exercises from the (merged) library, skipping unknown ids. */
export function resolveRoutine(routine: HomeRoutine, exercises: HomeExercise[]): HomeExercise[] {
  const byId = new Map(exercises.map((e) => [e.id, e]));
  return routine.exerciseIds.map((id) => byId.get(id)).filter((e): e is HomeExercise => !!e);
}

/** Rough minutes for a plan: ~3 s per rep, plus rest between sets. */
export function estimateHomeMinutes(exercises: HomeExercise[]): number {
  let seconds = 0;
  for (const ex of exercises) {
    const work = ex.measure === 'time' ? ex.defaultSeconds : ex.defaultReps * 3;
    seconds += ex.defaultSets * work + Math.max(0, ex.defaultSets - 1) * ex.restSeconds + ex.restSeconds;
  }
  return Math.max(1, Math.round(seconds / 60));
}

export function countHomeDoneSets(exercises: HomeSessionExercise[]): number {
  return exercises.reduce((n, ex) => n + ex.sets.filter((s) => s.done).length, 0);
}

export function countHomeTotalSets(exercises: HomeSessionExercise[]): number {
  return exercises.reduce((n, ex) => n + ex.sets.length, 0);
}

/**
 * Turn an in-progress session into the record that is saved. Only completed
 * sets are kept; exercises with nothing completed are dropped. Returns null
 * when nothing was completed.
 */
export function buildHomeWorkoutSession(
  active: ActiveHomeWorkout,
  opts: { now: number; loggedByUid?: string; loggedByName?: string; notes?: string }
): HomeWorkoutSession | null {
  const exercises = active.exercises
    .map((ex) => ({ ...ex, sets: ex.sets.filter((s) => s.done) }))
    .filter((ex) => ex.sets.length > 0);
  if (exercises.length === 0) return null;

  let totalReps = 0;
  let totalSeconds = 0;
  let totalSets = 0;
  for (const ex of exercises) {
    for (const s of ex.sets) {
      totalSets += 1;
      if (ex.measure === 'time') totalSeconds += s.actual;
      else totalReps += s.actual;
    }
  }

  const session: HomeWorkoutSession = {
    id: active.id,
    date: dayjs(active.startedAt).format('YYYY-MM-DD'),
    startedAt: active.startedAt,
    completedAt: opts.now,
    // A forgotten session is capped at 3h like the live clock.
    duration: Math.min(MAX_WORKOUT_SECONDS, Math.max(0, Math.round((opts.now - active.startedAt) / 1000))),
    title: active.title.trim() || 'Home Workout',
    exercises,
    totalSets,
    totalReps,
    totalSeconds,
  };
  if (active.routineId) session.routineId = active.routineId;
  if (opts.loggedByUid) session.loggedByUid = opts.loggedByUid;
  if (opts.loggedByName) session.loggedByName = opts.loggedByName;
  if (opts.notes?.trim()) session.notes = opts.notes.trim();
  return session;
}

export interface HomeWorkoutStats {
  todaySessions: number;
  todayMinutes: number;
  weekSessions: number;
  totalSessions: number;
  /** Consecutive days with a home session, ending today (or yesterday). */
  streakDays: number;
}

export function computeHomeWorkoutStats(sessions: HomeWorkoutSession[], today: string): HomeWorkoutStats {
  const todayD = dayjs(today);
  // Monday-based week, matching the rest of the app.
  const weekStart = todayD.subtract((todayD.day() + 6) % 7, 'day').format('YYYY-MM-DD');
  const dates = new Set(sessions.map((s) => s.date));

  const todayList = sessions.filter((s) => s.date === today);
  let streak = 0;
  let cursor = dates.has(today) ? todayD : todayD.subtract(1, 'day');
  while (dates.has(cursor.format('YYYY-MM-DD'))) {
    streak += 1;
    cursor = cursor.subtract(1, 'day');
  }

  return {
    todaySessions: todayList.length,
    todayMinutes: Math.round(todayList.reduce((n, s) => n + s.duration, 0) / 60),
    weekSessions: sessions.filter((s) => s.date >= weekStart && s.date <= today).length,
    totalSessions: sessions.length,
    streakDays: streak,
  };
}

/** Sessions grouped by date, newest first. */
export function groupHomeSessionsByDate(
  sessions: HomeWorkoutSession[]
): { date: string; sessions: HomeWorkoutSession[] }[] {
  const map = new Map<string, HomeWorkoutSession[]>();
  for (const s of sessions) {
    const list = map.get(s.date);
    if (list) list.push(s);
    else map.set(s.date, [s]);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([date, list]) => ({ date, sessions: [...list].sort((a, b) => b.completedAt - a.completedAt) }));
}

export function formatHomeSessionShareText(session: HomeWorkoutSession): string {
  const lines = [
    `🏠 ${session.title} — ${dayjs(session.date).format('MMM D, YYYY')}`,
    `${formatDuration(Math.max(60, session.duration))} · ${session.totalSets} sets${session.totalReps ? ` · ${session.totalReps} reps` : ''}${
      session.totalSeconds ? ` · ${formatHomeTarget('time', session.totalSeconds)} holds` : ''
    }`,
    '--------------------------------',
  ];
  session.exercises.forEach((ex, i) => {
    lines.push(`${i + 1}) ${ex.name}: ${ex.sets.map((s) => formatHomeTarget(ex.measure, s.actual)).join(', ')}`);
  });
  lines.push('', 'No equipment, just effort 💪');
  return lines.join('\n');
}

// ── Media ────────────────────────────────────────────────────────────────────

export const HOME_MEDIA_ACCEPT = 'image/gif,image/webp,image/png,image/jpeg';
export const HOME_MEDIA_MAX_BYTES = 10 * 1024 * 1024;

const ALLOWED_MEDIA_TYPES = new Set(['image/gif', 'image/webp', 'image/png', 'image/jpeg']);

/** Returns an error message, or null if the file can be uploaded. */
export function validateHomeMediaFile(file: { type: string; size: number; name: string }): string | null {
  const type = file.type || guessTypeFromName(file.name);
  if (!ALLOWED_MEDIA_TYPES.has(type)) return 'Use a GIF, WebP, PNG or JPG file';
  if (file.size > HOME_MEDIA_MAX_BYTES) return 'File is too large (max 10 MB)';
  return null;
}

function guessTypeFromName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  return '';
}

export function homeMediaTypeFor(fileTypeOrUrl: string): HomeMediaType {
  const v = fileTypeOrUrl.toLowerCase();
  return v.includes('gif') ? 'gif' : 'image';
}

/** File extension to store under (keeps .gif so animation survives). */
export function homeMediaExtension(file: { type: string; name: string }): string {
  const type = file.type || guessTypeFromName(file.name);
  if (type === 'image/gif') return 'gif';
  if (type === 'image/webp') return 'webp';
  if (type === 'image/png') return 'png';
  return 'jpg';
}

/** Strip undefined values: Firestore rejects them. */
export function stripUndefined<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}
