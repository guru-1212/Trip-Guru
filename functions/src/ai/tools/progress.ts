import { z } from 'zod';
import {
  calcTrainingOverview,
  detectOvertraining,
  getFavouriteExercise,
  getFavouriteSplit,
  getRangeDates,
  getRepRangeDistribution,
  getStackedVolumeByMuscle,
  getVolumeSplitDonut,
} from '@/workout/analytics';
import { baseMeta } from '../context';
import { UNITS } from '../envelope';
import * as repo from '../repo';
import { dateSchema, resolveRange, round, shiftDate } from './shared';
import { defineTool } from './tool';

export const getWeightHistory = defineTool({
  name: 'get_weight_history',
  title: 'Get weight history',
  description:
    'Returns logged body-weight entries in a date range (default last 90 days), first/last/min/max, total change, average weekly rate of change, and the target weight.',
  access: 'read',
  scope: 'analytics:read',
  input: z.object({ from: dateSchema.optional(), to: dateSchema.optional() }),
  async run(ctx, args) {
    const range = resolveRange(ctx, args.from, args.to, 90, 3660);
    const [stats, state, settings] = await Promise.all([
      repo.listBodyStats(ctx, range),
      repo.getState(ctx),
      repo.getNutritionSettings(ctx),
    ]);
    const chrono = [...stats].reverse();
    const first = chrono[0];
    const last = chrono[chrono.length - 1];
    const weeks = first && last ? (Date.parse(last.date) - Date.parse(first.date)) / (7 * 86_400_000) : 0;
    const change = first && last ? round(last.weight - first.weight, 1) : null;
    return {
      ok: true,
      data: {
        entries: chrono.map((s) => ({ date: s.date, weightKg: s.weight, notes: s.notes ?? null })),
        first: first ?? null,
        latest: last ?? null,
        minKg: stats.length ? Math.min(...stats.map((s) => s.weight)) : null,
        maxKg: stats.length ? Math.max(...stats.map((s) => s.weight)) : null,
        changeKg: change,
        avgChangePerWeekKg: change !== null && weeks >= 1 ? round(change / weeks, 2) : null,
        targetWeightKg: settings.targetWeightKg ?? state.weeklyGoals.targetWeight ?? null,
      },
      meta: baseMeta(ctx, {
        dateRange: range,
        units: { weightKg: UNITS.weight },
        ...(stats.length === 0 ? { missingData: ['No weigh-ins logged in this range.'] } : {}),
      }),
    };
  },
});

export const getTrainingAnalytics = defineTool({
  name: 'get_training_analytics',
  title: 'Get training analytics',
  description:
    'Training analytics for the last week / month / 3 months / year (the same as the app\'s Analytics page): workouts, rest days, training hours and average duration with change vs the previous period, volume share per muscle, weekly volume per muscle, rep-range distribution, favourite split and exercise, and overtraining alerts. Use for frequency, volume and "how is my training going" questions.',
  access: 'read',
  scope: 'analytics:read',
  input: z.object({ range: z.enum(['week', 'month', '3months', 'year']).describe('Look-back window') }),
  async run(ctx, args) {
    const { start, end, prevStart } = getRangeDates(args.range);
    const workouts = await repo.listWorkouts(ctx, { from: prevStart, to: end });
    const current = workouts.filter((w) => w.date >= start);
    const weeks = { week: 2, month: 5, '3months': 13, year: 52 }[args.range];
    const stacked = getStackedVolumeByMuscle(workouts, weeks);
    return {
      ok: true,
      data: {
        overview: calcTrainingOverview(workouts, args.range),
        volumeShareByMusclePercent: getVolumeSplitDonut(workouts, start, end).map((d) => ({ muscle: d.name, percent: d.value })),
        weeklyVolumeByMuscleKg: stacked.data,
        repRangeDistribution: getRepRangeDistribution(workouts, start, end),
        totalVolumeKg: Math.round(current.reduce((s, w) => s + (w.totalVolume ?? 0), 0)),
        favouriteSplit: current.length ? getFavouriteSplit(current) : null,
        favouriteExercise: current.length ? getFavouriteExercise(current) : null,
        overtrainingAlerts: detectOvertraining(workouts),
      },
      meta: baseMeta(ctx, {
        dateRange: { from: start, to: end },
        units: { trainingHours: 'hours', avgDuration: 'minutes', totalVolumeKg: UNITS.volume },
        notes: ['trends compare with the previous period of the same length.'],
        ...(current.length === 0 ? { missingData: ['No gym workouts in this period.'] } : {}),
      }),
    };
  },
});

export const getProgressReport = defineTool({
  name: 'get_progress_report',
  title: 'Get weekly or monthly progress report',
  description:
    'One combined report for the last 7 or 30 days: workouts (gym + home), training days, volume, PRs set, nutrition averages vs targets, days logged, water goal days and weight change. Use for "give me my weekly report", "analyse my progress this month"; then interpret it for the user.',
  access: 'read',
  scope: 'analytics:read',
  input: z.object({ period: z.enum(['week', 'month']).describe('week = last 7 days, month = last 30 days') }),
  async run(ctx, args) {
    const days = args.period === 'week' ? 7 : 30;
    const range = { from: shiftDate(ctx.today, -(days - 1)), to: ctx.today };
    const [workouts, home, state, nutrition, water, weights] = await Promise.all([
      repo.listWorkouts(ctx, range),
      repo.listHomeWorkouts(ctx, range),
      repo.getState(ctx),
      repo.getNutritionLogsInRange(ctx, range.from, range.to),
      repo.getWaterLogsInRange(ctx, range.from, range.to),
      repo.listBodyStats(ctx, { from: shiftDate(range.from, -7), to: range.to }),
    ]);
    const loggedDays = Object.entries(nutrition).filter(([, l]) => (l.entries ?? []).length > 0);
    const avg = (f: (l: (typeof loggedDays)[number][1]) => number) =>
      loggedDays.length ? round(loggedDays.reduce((s, [, l]) => s + f(l), 0) / loggedDays.length) : null;
    const prsInRange = Object.entries(state.prs).filter(([, pr]) => pr.date >= range.from);
    const chronoWeights = [...weights].reverse();
    const missing: string[] = [];
    if (loggedDays.length === 0) missing.push('No food logged in this period.');
    if (weights.length < 2) missing.push('Not enough weigh-ins to show a weight change.');
    if (workouts.length + home.length === 0) missing.push('No workouts logged in this period.');
    return {
      ok: true,
      data: {
        period: args.period,
        training: {
          gymWorkouts: workouts.length,
          homeWorkouts: home.length,
          trainingDays: new Set([...workouts, ...home].map((w) => w.date)).size,
          totalMinutes: Math.round(([...workouts, ...home].reduce((s, w) => s + (w.duration ?? 0), 0)) / 60),
          gymVolumeKg: Math.round(workouts.reduce((s, w) => s + (w.totalVolume ?? 0), 0)),
          personalRecordsSet: prsInRange.length,
          workoutsPerWeekGoal: state.weeklyGoals.workoutsPerWeek,
        },
        nutrition: {
          daysLogged: loggedDays.length,
          avgCalories: avg((l) => l.totals.calories),
          avgTargetCalories: avg((l) => l.targets.calories),
          avgProteinG: avg((l) => l.totals.proteinG),
          avgTargetProteinG: avg((l) => l.targets.proteinG),
          daysGoalMet: loggedDays.filter(([, l]) => l.completed).length,
        },
        water: {
          daysLogged: Object.keys(water).length,
          daysGoalMet: Object.values(water).filter((w) => w.completed).length,
          avgMl: Object.keys(water).length
            ? Math.round(Object.values(water).reduce((s, w) => s + (w.totalMl ?? 0), 0) / Object.keys(water).length)
            : null,
        },
        weight: {
          start: chronoWeights[0] ?? null,
          latest: chronoWeights[chronoWeights.length - 1] ?? null,
          changeKg:
            chronoWeights.length >= 2
              ? round(chronoWeights[chronoWeights.length - 1].weight - chronoWeights[0].weight, 1)
              : null,
        },
      },
      meta: baseMeta(ctx, {
        dateRange: range,
        units: { calories: UNITS.calories, proteinG: 'g', water: UNITS.water, weight: UNITS.weight, gymVolumeKg: UNITS.volume },
        ...(missing.length ? { missingData: missing } : {}),
      }),
    };
  },
});

export const progressTools = [getWeightHistory, getTrainingAnalytics, getProgressReport];
