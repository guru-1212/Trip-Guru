/**
 * Server-side (Admin SDK) data access for the AI tools.
 *
 * Mirrors the document paths and write semantics of the app's client data layer
 * (src/firebase/*.firestore.ts) so the app sees AI-made changes exactly as if the
 * user had made them in the UI. The Admin SDK bypasses security rules, so every
 * function here takes the uid from the verified ToolContext — never from tool input.
 */
import * as admin from 'firebase-admin';
import type {
  BodyStat,
  CustomExercise,
  HabitDay,
  PersonalRecord,
  SplitPlans,
  UserProfile,
  WeeklyGoals,
  WorkoutSession,
} from '@/workout/types';
import type { Target, TargetAttempt } from '@/workout/targets';
import type { HomeExerciseDoc, HomeWorkoutSession } from '@/workout/homeWorkout';
import type {
  FoodItem,
  NutrientsPerServing,
  NutritionLogDoc,
  NutritionLogEntry,
  NutritionSettings,
} from '@/types/nutrition';
import type { WaterIntakeEntry, WaterLogDoc, WaterSettings } from '@/types/water';
import { DEFAULT_DAILY_GOAL_GYM, DEFAULT_DAILY_GOAL_REST } from '@/types/water';
import { normalizeProfile, getWeekStart } from '@/workout/utils';
import { isNutritionGoalMet, sumNutrients } from '@/lib/nutrition/nutritionCalculators';
import type { ToolContext } from './context';

const { FieldPath, FieldValue } = admin.firestore;

/* ------------------------------------------------------------------ FitTrack */

export interface FitTrackState {
  prs: Record<string, PersonalRecord>;
  habits: Record<string, HabitDay>;
  weeklyGoals: WeeklyGoals;
  splitPlans: SplitPlans;
  restDays: string[];
  targets: Target[];
}

/** Same defaults as defaultStateDoc() in src/firebase/fittrack.firestore.ts. */
function defaultWeeklyGoals(): WeeklyGoals {
  return {
    workoutsPerWeek: 5,
    volumeTarget: 50000,
    proteinGoal: 150,
    sleepGoal: 8,
    targetWeight: 75,
    weekStart: getWeekStart(),
  };
}

export async function getProfile(ctx: ToolContext): Promise<{ profile: UserProfile; exists: boolean }> {
  const snap = await ctx.db.doc(`users/${ctx.fittrackUid}/fittrack/profile`).get();
  return {
    profile: normalizeProfile(snap.exists ? (snap.data() as Partial<UserProfile>) : null),
    exists: snap.exists,
  };
}

export async function saveProfilePatch(ctx: ToolContext, patch: Partial<UserProfile>): Promise<void> {
  await ctx.db
    .doc(`users/${ctx.fittrackUid}/fittrack/profile`)
    .set({ ...patch, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

export async function getState(ctx: ToolContext): Promise<FitTrackState> {
  const snap = await ctx.db.doc(`users/${ctx.fittrackUid}/fittrack/state`).get();
  const d = (snap.data() ?? {}) as Partial<FitTrackState>;
  return {
    prs: d.prs ?? {},
    habits: d.habits ?? {},
    weeklyGoals: { ...defaultWeeklyGoals(), ...(d.weeklyGoals ?? {}) },
    splitPlans: d.splitPlans ?? {},
    restDays: d.restDays ?? [],
    targets: d.targets ?? [],
  };
}

export async function saveStatePatch(ctx: ToolContext, patch: Partial<FitTrackState>): Promise<void> {
  await ctx.db
    .doc(`users/${ctx.fittrackUid}/fittrack/state`)
    .set({ ...patch, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

function workoutsCol(ctx: ToolContext) {
  return ctx.db.collection(`users/${ctx.fittrackUid}/fittrackWorkouts`);
}

/** Gym workouts with date in [from, to] (inclusive), newest first. Omit bounds for all. */
export async function listWorkouts(
  ctx: ToolContext,
  range: { from?: string; to?: string } = {}
): Promise<WorkoutSession[]> {
  let q: admin.firestore.Query = workoutsCol(ctx);
  if (range.from) q = q.where('date', '>=', range.from);
  if (range.to) q = q.where('date', '<=', range.to);
  const snap = await q.orderBy('date', 'desc').get();
  return snap.docs.map((d) => {
    const data = d.data() as Omit<WorkoutSession, 'id'> & { updatedAt?: unknown };
    delete data.updatedAt;
    return { ...data, id: d.id } as WorkoutSession;
  });
}

export async function getWorkout(ctx: ToolContext, id: string): Promise<WorkoutSession | null> {
  const snap = await workoutsCol(ctx).doc(id).get();
  if (!snap.exists) return null;
  const data = snap.data() as Omit<WorkoutSession, 'id'> & { updatedAt?: unknown };
  delete data.updatedAt;
  return { ...data, id: snap.id } as WorkoutSession;
}

export async function saveWorkout(ctx: ToolContext, workout: WorkoutSession): Promise<void> {
  await workoutsCol(ctx)
    .doc(workout.id)
    .set({ ...workout, updatedAt: FieldValue.serverTimestamp() });
}

export async function getCustomExercises(ctx: ToolContext): Promise<CustomExercise[]> {
  const snap = await ctx.db.collection(`users/${ctx.fittrackUid}/fittrackCustomExercises`).get();
  return snap.docs.map((d) => ({ ...(d.data() as Omit<CustomExercise, 'id'>), id: d.id }));
}

/** Body weight entries in [from, to], newest first. */
export async function listBodyStats(
  ctx: ToolContext,
  range: { from?: string; to?: string } = {}
): Promise<BodyStat[]> {
  let q: admin.firestore.Query = ctx.db.collection(`users/${ctx.fittrackUid}/fittrackBodyStats`);
  if (range.from) q = q.where('date', '>=', range.from);
  if (range.to) q = q.where('date', '<=', range.to);
  const snap = await q.orderBy('date', 'desc').get();
  return snap.docs.map((d) => {
    const s = d.data() as BodyStat;
    return { date: s.date, weight: s.weight, ...(s.notes ? { notes: s.notes } : {}) };
  });
}

export async function latestBodyStat(ctx: ToolContext): Promise<BodyStat | null> {
  const snap = await ctx.db
    .collection(`users/${ctx.fittrackUid}/fittrackBodyStats`)
    .orderBy('date', 'desc')
    .limit(1)
    .get();
  if (snap.empty) return null;
  const s = snap.docs[0].data() as BodyStat;
  return { date: s.date, weight: s.weight, ...(s.notes ? { notes: s.notes } : {}) };
}

/** Same document id (the date) as saveFitTrackBodyStat(), so one entry per day. */
export async function saveBodyStat(ctx: ToolContext, stat: BodyStat): Promise<void> {
  await ctx.db
    .doc(`users/${ctx.fittrackUid}/fittrackBodyStats/${stat.date}`)
    .set({ ...stat, updatedAt: FieldValue.serverTimestamp() });
}

export async function listTargetAttempts(ctx: ToolContext): Promise<TargetAttempt[]> {
  const snap = await ctx.db.collection(`users/${ctx.fittrackUid}/fittrackTargetAttempts`).get();
  return snap.docs.map((d) => ({ ...(d.data() as Omit<TargetAttempt, 'id'>), id: d.id }));
}

/* -------------------------------------------------------------- Home workouts */

export async function listHomeWorkouts(
  ctx: ToolContext,
  range: { from?: string; to?: string } = {}
): Promise<HomeWorkoutSession[]> {
  let q: admin.firestore.Query = ctx.db.collection(`users/${ctx.fittrackUid}/fittrackHomeWorkouts`);
  if (range.from) q = q.where('date', '>=', range.from);
  if (range.to) q = q.where('date', '<=', range.to);
  const snap = await q.get();
  return snap.docs
    .map((d) => ({ ...(d.data() as Omit<HomeWorkoutSession, 'id'>), id: d.id }))
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
}

export async function listHomeExerciseDocs(ctx: ToolContext): Promise<HomeExerciseDoc[]> {
  const snap = await ctx.db.collection(`users/${ctx.fittrackUid}/fittrackHomeExercises`).get();
  return snap.docs.map((d) => {
    const data = d.data() as Omit<HomeExerciseDoc, 'id'>;
    return { ...data, id: d.id, builtIn: !!data.builtIn } as HomeExerciseDoc;
  });
}

/* ------------------------------------------------------------------ Nutrition */

function nutritionLogRef(ctx: ToolContext, dateKey: string) {
  return ctx.db.doc(`users/${ctx.authUid}/nutritionLogs/${dateKey}`);
}

export async function getNutritionSettings(ctx: ToolContext): Promise<NutritionSettings> {
  const snap = await ctx.db.doc(`users/${ctx.authUid}/nutritionSettings/settings`).get();
  const defaults: NutritionSettings = { gainPace: 'moderate', targetWeightKg: 75, timezone: ctx.timezone };
  return snap.exists ? { ...defaults, ...(snap.data() as NutritionSettings) } : defaults;
}

export async function getNutritionLog(ctx: ToolContext, dateKey: string): Promise<NutritionLogDoc | null> {
  const snap = await nutritionLogRef(ctx, dateKey).get();
  return snap.exists ? (snap.data() as NutritionLogDoc) : null;
}

/** Logs keyed by date for date keys in [from, to] (document ids are YYYY-MM-DD). */
export async function getNutritionLogsInRange(
  ctx: ToolContext,
  from: string,
  to: string
): Promise<Record<string, NutritionLogDoc>> {
  const snap = await ctx.db
    .collection(`users/${ctx.authUid}/nutritionLogs`)
    .where(FieldPath.documentId(), '>=', from)
    .where(FieldPath.documentId(), '<=', to)
    .get();
  const out: Record<string, NutritionLogDoc> = {};
  for (const d of snap.docs) out[d.id] = d.data() as NutritionLogDoc;
  return out;
}

/** Same rules as sanitizeNutrients() in nutrition.firestore.ts (Firestore rejects undefined). */
export function sanitizeNutrients(n: Partial<NutrientsPerServing>): NutrientsPerServing {
  const clean: NutrientsPerServing = {
    calories: n.calories ?? 0,
    proteinG: n.proteinG ?? 0,
    carbsG: n.carbsG ?? 0,
    fatG: n.fatG ?? 0,
    fiberG: n.fiberG ?? 0,
    calciumMg: n.calciumMg ?? 0,
    ironMg: n.ironMg ?? 0,
    magnesiumMg: n.magnesiumMg ?? 0,
    potassiumMg: n.potassiumMg ?? 0,
  };
  if (n.sodiumMg != null) clean.sodiumMg = n.sodiumMg;
  if (n.vitaminAMcg != null) clean.vitaminAMcg = n.vitaminAMcg;
  if (n.vitaminCMg != null) clean.vitaminCMg = n.vitaminCMg;
  if (n.vitaminDMcg != null) clean.vitaminDMcg = n.vitaminDMcg;
  if (n.vitaminB12Mcg != null) clean.vitaminB12Mcg = n.vitaminB12Mcg;
  return clean;
}

function sanitizeEntry(entry: NutritionLogEntry): NutritionLogEntry {
  const clean: NutritionLogEntry = {
    id: entry.id,
    name: entry.name,
    mealSlot: entry.mealSlot,
    servings: entry.servings,
    nutrients: sanitizeNutrients(entry.nutrients),
    time: entry.time,
    isCustom: entry.isCustom,
  };
  if (entry.foodId) clean.foodId = entry.foodId;
  return clean;
}

function buildLogDoc(entries: NutritionLogEntry[], targets: NutrientsPerServing): NutritionLogDoc {
  const safeEntries = entries.map(sanitizeEntry);
  const safeTargets = sanitizeNutrients(targets);
  const totals = sumNutrients(safeEntries);
  return { entries: safeEntries, totals, targets: safeTargets, completed: isNutritionGoalMet(totals, safeTargets) };
}

/** Transactional version of addNutritionEntry() — totals/completed recomputed the same way. */
export async function addNutritionEntry(
  ctx: ToolContext,
  dateKey: string,
  entry: Omit<NutritionLogEntry, 'id' | 'time'>,
  defaultTargets: NutrientsPerServing
): Promise<NutritionLogEntry> {
  const ref = nutritionLogRef(ctx, dateKey);
  const full: NutritionLogEntry = sanitizeEntry({
    ...entry,
    id: `nf_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    time: new Date().toISOString(),
  });
  await ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? (snap.data() as NutritionLogDoc) : null;
    const doc = buildLogDoc([...(existing?.entries ?? []), full], existing?.targets ?? defaultTargets);
    tx.set(ref, { ...doc, updatedAt: FieldValue.serverTimestamp() });
  });
  return full;
}

export async function updateNutritionEntry(
  ctx: ToolContext,
  dateKey: string,
  entryId: string,
  patch: Partial<Pick<NutritionLogEntry, 'servings' | 'nutrients' | 'mealSlot'>>
): Promise<NutritionLogEntry | null> {
  const ref = nutritionLogRef(ctx, dateKey);
  return ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data() as NutritionLogDoc;
    const target = data.entries.find((e) => e.id === entryId);
    if (!target) return null;
    const updated = { ...target, ...patch };
    const doc = buildLogDoc(
      data.entries.map((e) => (e.id === entryId ? updated : e)),
      data.targets
    );
    tx.set(ref, { ...doc, updatedAt: FieldValue.serverTimestamp() });
    return sanitizeEntry(updated);
  });
}

export async function getRecentFoodIds(ctx: ToolContext): Promise<string[]> {
  return (await getNutritionSettings(ctx)).recentFoodIds ?? [];
}

/** Same behaviour as updateRecentFoods(): prepend, dedupe, cap at 15. */
export async function pushRecentFood(ctx: ToolContext, foodId: string): Promise<void> {
  const ref = ctx.db.doc(`users/${ctx.authUid}/nutritionSettings/settings`);
  await ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = (snap.get('recentFoodIds') as string[] | undefined) ?? [];
    const updated = [foodId, ...current.filter((id) => id !== foodId)].slice(0, 15);
    tx.set(ref, { recentFoodIds: updated, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

export async function getCustomFoods(ctx: ToolContext): Promise<FoodItem[]> {
  const snap = await ctx.db.collection(`users/${ctx.authUid}/customFoods`).get();
  return snap.docs.map((d) => ({ ...(d.data() as FoodItem), id: d.id, isCustom: true }));
}

let globalFoodsCache: { at: number; items: FoodItem[] } | null = null;

/** Shared food database (globalFoods), cached for 5 minutes per instance. */
export async function getGlobalFoods(ctx: ToolContext): Promise<FoodItem[]> {
  if (globalFoodsCache && Date.now() - globalFoodsCache.at < 5 * 60_000) return globalFoodsCache.items;
  const snap = await ctx.db.collection('globalFoods').limit(2000).get();
  const items = snap.docs.map((d) => ({ ...(d.data() as FoodItem), id: d.id }));
  globalFoodsCache = { at: Date.now(), items };
  return items;
}

/* ---------------------------------------------------------------------- Water */

export async function getWaterSettings(ctx: ToolContext): Promise<WaterSettings> {
  const snap = await ctx.db.doc(`users/${ctx.authUid}/waterSettings/settings`).get();
  const defaults: WaterSettings = {
    dailyGoalRest: DEFAULT_DAILY_GOAL_REST,
    dailyGoalGym: DEFAULT_DAILY_GOAL_GYM,
    notificationsEnabled: false,
    timezone: ctx.timezone,
    schedule: [],
  };
  return snap.exists ? { ...defaults, ...(snap.data() as Partial<WaterSettings>) } : defaults;
}

export async function getWaterLogsInRange(
  ctx: ToolContext,
  from: string,
  to: string
): Promise<Record<string, WaterLogDoc>> {
  const snap = await ctx.db
    .collection(`users/${ctx.authUid}/waterLogs`)
    .where(FieldPath.documentId(), '>=', from)
    .where(FieldPath.documentId(), '<=', to)
    .get();
  const out: Record<string, WaterLogDoc> = {};
  for (const d of snap.docs) out[d.id] = d.data() as WaterLogDoc;
  return out;
}

/** Transactional version of addWaterIntake(). Triggers the existing onWaterLogWritten function. */
export async function addWaterIntake(
  ctx: ToolContext,
  dateKey: string,
  amountMl: number,
  defaultGoalMl: number,
  note?: string
): Promise<{ entry: WaterIntakeEntry; totalMl: number; goalMl: number }> {
  const ref = ctx.db.doc(`users/${ctx.authUid}/waterLogs/${dateKey}`);
  const entry: WaterIntakeEntry = {
    id: `wi_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    time: new Date().toISOString(),
    amount: amountMl,
    ...(note ? { note } : {}),
  };
  return ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? (snap.data() as WaterLogDoc) : null;
    const goalMl = existing?.goalMl ?? defaultGoalMl;
    const intakes = [...(existing?.intakes ?? []), entry].map((i) => ({
      id: i.id,
      time: i.time,
      amount: i.amount,
      ...(i.note ? { note: i.note } : {}),
    }));
    const totalMl = intakes.reduce((s, i) => s + i.amount, 0);
    tx.set(ref, {
      intakes,
      totalMl,
      goalMl,
      completed: totalMl >= goalMl,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { entry, totalMl, goalMl };
  });
}
