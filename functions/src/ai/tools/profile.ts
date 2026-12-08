import { z } from 'zod';
import { computeNutritionTargets } from '@/lib/nutrition/nutritionCalculators';
import { getDailyGoal } from '@/lib/water/waterUtils';
import { getDayKeyForDate, getPlannedSplitForDate, normalizeScheduleValue } from '@/workout/utils';
import { getCurrentBest, getTargetProgressPercent } from '@/workout/targets';
import type { DayKey } from '@/workout/types';
import { baseMeta } from '../context';
import { UNITS } from '../envelope';
import * as repo from '../repo';
import { DAY_KEYS, assertNotFuture, dateSchema, round, shiftDate, splitName } from './shared';
import { defineTool } from './tool';

function bmi(weightKg: number, heightCm: number): number | null {
  if (!weightKg || !heightCm) return null;
  return round(weightKg / (heightCm / 100) ** 2, 1);
}

export const getMyProfile = defineTool({
  name: 'get_my_profile',
  title: 'Get my profile',
  description:
    "Returns the user's Trip Guru fitness profile: name, age, gender, height, profile weight, fitness goal, unit and workout preferences, timezone, gym time and weekly training split. Use it first when you need to personalise advice.",
  access: 'read',
  scope: 'profile:read',
  input: z.object({}),
  async run(ctx) {
    const { profile, exists } = await repo.getProfile(ctx);
    const latest = await repo.latestBodyStat(ctx);
    return {
      ok: true,
      data: {
        name: profile.name,
        age: profile.age,
        gender: profile.gender,
        heightCm: profile.height,
        profileWeightKg: profile.weight,
        latestLoggedWeight: latest ? { weightKg: latest.weight, date: latest.date } : null,
        goal: profile.goal,
        preferences: {
          displayUnit: profile.prefs.unit,
          restTimerSeconds: profile.prefs.restTimer,
          defaultSets: profile.prefs.defaultSets,
        },
        timezone: ctx.timezone,
        gymTime: profile.gymTime,
        weeklySchedule: Object.fromEntries(
          DAY_KEYS.map((d) => [d, normalizeScheduleValue(profile.weekSchedule[d]).map(splitName).join(' + ') || 'Rest'])
        ),
      },
      meta: baseMeta(ctx, {
        units: { heightCm: UNITS.height, weightKg: UNITS.weight },
        ...(exists ? {} : { missingData: ['The user has not set up a profile yet; values are app defaults.'] }),
      }),
    };
  },
});

export const getFitnessGoals = defineTool({
  name: 'get_fitness_goals',
  title: 'Get fitness goals',
  description:
    "Returns the user's goals: overall fitness goal, weekly targets (workouts per week, weekly volume, protein, sleep, target weight), diet goal (gain pace, target weight/date) and active rep/hold targets with progress. Use for questions like \"what are my goals\" or \"am I on track\".",
  access: 'read',
  scope: 'profile:read',
  input: z.object({}),
  async run(ctx) {
    const [{ profile }, state, settings, attempts] = await Promise.all([
      repo.getProfile(ctx),
      repo.getState(ctx),
      repo.getNutritionSettings(ctx),
      repo.listTargetAttempts(ctx),
    ]);
    const g = state.weeklyGoals;
    return {
      ok: true,
      data: {
        fitnessGoal: profile.goal,
        weekly: {
          workoutsPerWeek: g.workoutsPerWeek,
          volumeTargetKg: g.volumeTarget,
          proteinGoalG: g.proteinGoal,
          sleepGoalHours: g.sleepGoal,
          targetWeightKg: g.targetWeight ?? null,
        },
        diet: {
          gainPace: settings.gainPace,
          targetWeightKg: settings.targetWeightKg ?? null,
          targetDate: settings.targetDate ?? null,
        },
        repTargets: state.targets
          .filter((t) => t.status === 'active' || t.status === 'achieved')
          .map((t) => ({
            id: t.id,
            name: t.name,
            status: t.status,
            goal: t.goalValue,
            unit: t.unit,
            currentBest: getCurrentBest(t, attempts),
            progressPercent: Math.round(getTargetProgressPercent(t, attempts)),
            targetDate: t.targetDate,
          })),
      },
      meta: baseMeta(ctx, { units: { volumeTargetKg: UNITS.volume, proteinGoalG: 'g', targetWeightKg: 'kg' } }),
    };
  },
});

export const getBodyMetrics = defineTool({
  name: 'get_body_metrics',
  title: 'Get body metrics',
  description:
    'Returns current body metrics: height, latest logged body weight and its date, BMI computed from them, and the weight change over the last 30 days. For a full weight timeline use get_weight_history.',
  access: 'read',
  scope: 'profile:read',
  input: z.object({}),
  async run(ctx) {
    const { profile } = await repo.getProfile(ctx);
    const recent = await repo.listBodyStats(ctx, { from: shiftDate(ctx.today, -29), to: ctx.today });
    const latest = recent[0] ?? (await repo.latestBodyStat(ctx));
    const oldest = recent[recent.length - 1];
    const weight = latest?.weight ?? profile.weight;
    const missing: string[] = [];
    if (!latest) missing.push('No body weight has been logged; weight comes from the profile.');
    if (recent.length < 2) missing.push('Fewer than two weigh-ins in the last 30 days, so no 30-day change.');
    return {
      ok: true,
      data: {
        heightCm: profile.height,
        weightKg: weight,
        weightSource: latest ? 'logged' : 'profile',
        weightDate: latest?.date ?? null,
        bmi: bmi(weight, profile.height),
        change30DaysKg: recent.length >= 2 && oldest ? round(recent[0].weight - oldest.weight, 1) : null,
        weighInsLast30Days: recent.length,
      },
      meta: baseMeta(ctx, {
        units: { heightCm: UNITS.height, weightKg: UNITS.weight, bmi: 'kg/m²' },
        notes: ['BMI is computed from height and weight; it does not account for muscle mass.'],
        ...(missing.length ? { missingData: missing } : {}),
      }),
    };
  },
});

export const getDailyTargets = defineTool({
  name: 'get_daily_targets',
  title: 'Get daily targets',
  description:
    "Returns the user's targets for a day: calories, protein, carbs, fat, fibre and micronutrients (as the app computes them), the water goal (gym-day vs rest-day), and the planned training split. Use get_daily_diet to see how much has been consumed.",
  access: 'read',
  scope: 'nutrition:read',
  input: z.object({ date: dateSchema.optional().describe('Day to get targets for; defaults to today') }),
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    const [{ profile }, state, settings, water, log] = await Promise.all([
      repo.getProfile(ctx),
      repo.getState(ctx),
      repo.getNutritionSettings(ctx),
      repo.getWaterSettings(ctx),
      repo.getNutritionLog(ctx, date),
    ]);
    const computed = computeNutritionTargets(
      profile,
      settings.gainPace,
      settings.targetWeightKg ?? state.weeklyGoals.targetWeight ?? profile.weight + 5,
      settings.overrides
    );
    const { targetWeightKg, currentWeightKg, ...computedNutrients } = computed;
    const nutrients = log?.targets ?? computedNutrients;
    const dayKey = getDayKeyForDate(date) as DayKey;
    const planned = getPlannedSplitForDate(date, profile, state.restDays);
    return {
      ok: true,
      data: {
        date,
        nutrition: nutrients,
        nutritionTargetSource: log?.targets ? 'saved with that day\'s diet log' : 'computed from profile and diet settings',
        waterGoalMl: getDailyGoal(profile.weekSchedule, dayKey, water),
        plannedSplit: { id: planned, name: splitName(planned) },
        weightGoal: { currentWeightKg, targetWeightKg },
      },
      meta: baseMeta(ctx, {
        units: { calories: UNITS.calories, '*G': 'g', '*Mg': 'mg', '*Mcg': 'mcg', waterGoalMl: UNITS.water },
        notes: ['Targets are estimates from the app formula (BMR × activity, goal surplus) unless the user overrode them.'],
      }),
    };
  },
});

export const logBodyWeight = defineTool({
  name: 'log_body_weight',
  title: 'Log body weight',
  description:
    "Records the user's body weight for a day (one entry per day; logging again for the same date replaces it). Only call when the user has told you their weight. Requires the user's confirmation.",
  access: 'write',
  scope: 'profile:write',
  input: z.object({
    weight_kg: z.number().min(20).max(400).describe('Body weight in kilograms (convert from lbs if needed: lbs × 0.4536)'),
    date: dateSchema.optional().describe('Date of the weigh-in; defaults to today'),
    notes: z.string().max(200).optional(),
  }),
  async preview(ctx, args) {
    return `Log body weight ${round(args.weight_kg, 1)} kg for ${args.date ?? ctx.today}${args.notes ? ` (note: ${args.notes})` : ''}. Replaces any weight already logged that day.`;
  },
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    assertNotFuture(ctx, date, 'A weigh-in date');
    const stat = { date, weight: round(args.weight_kg, 1), ...(args.notes ? { notes: args.notes } : {}) };
    await repo.saveBodyStat(ctx, stat);
    return { ok: true, data: { saved: stat }, meta: baseMeta(ctx, { units: { weight: UNITS.weight } }) };
  },
});

export const profileTools = [getMyProfile, getFitnessGoals, getBodyMetrics, getDailyTargets, logBodyWeight];
