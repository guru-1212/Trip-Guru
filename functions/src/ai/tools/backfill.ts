/**
 * log_missed_workouts: adds the gym days the user trained but forgot to log, in one
 * step. Each filled day copies the exercises, weights and reps of the last workout of
 * the same split logged before it, so nothing is invented by the model.
 *
 * Never touches days that already have a workout, rest days, today or the future.
 * Filled sessions carry `backfilledFrom` (the copied date): they are never used as a
 * template themselves and don't trigger the "Workout saved" push.
 */
import { z } from 'zod';
import { generateId, getDayKeyForDate, getScheduledSplitsForDay, syncWorkoutHabits } from '@/workout/utils';
import type { SplitId, WorkoutSession } from '@/workout/types';
import { baseMeta, type ToolContext } from '../context';
import { ToolError } from '../envelope';
import * as repo from '../repo';
import { DAY_KEYS, dateSchema, daysBetween, shiftDate, splitIdSchema, splitName } from './shared';
import { defineTool } from './tool';

const MAX_RANGE_DAYS = 120;

type Filled = WorkoutSession & { backfilledFrom?: string };

const input = z.object({
  from: dateSchema.describe('First date to fill'),
  to: dateSchema.describe('Last date to fill (today and later dates are ignored)'),
  skip: z
    .array(z.object({ from: dateSchema, to: dateSchema }))
    .max(20)
    .optional()
    .describe('Date ranges (inclusive) the user did NOT train, e.g. leave or sickness. Use the same date twice for one day.'),
  week: z
    .object(Object.fromEntries(DAY_KEYS.map((d) => [d, splitIdSchema.optional()])) as Record<(typeof DAY_KEYS)[number], z.ZodOptional<typeof splitIdSchema>>)
    .optional()
    .describe('Split per weekday if the user gave one; a day left out or "rest" is not filled. Default: the weekly plan in their profile.'),
});

async function plan(ctx: ToolContext, args: z.output<typeof input>) {
  if (args.to < args.from) throw new ToolError('invalid_input', '"to" must not be before "from".');
  if (daysBetween(args.from, args.to) >= MAX_RANGE_DAYS) {
    throw new ToolError('invalid_input', `Fill at most ${MAX_RANGE_DAYS} days at a time.`);
  }
  const yesterday = shiftDate(ctx.today, -1);
  const last = args.to < yesterday ? args.to : yesterday;

  const [workouts, home, state, { profile, exists }] = await Promise.all([
    repo.listWorkouts(ctx) as Promise<Filled[]>,
    repo.listHomeWorkouts(ctx, { from: args.from, to: args.to }),
    repo.getState(ctx),
    repo.getProfile(ctx),
  ]);
  if (!args.week && !exists) throw new ToolError('not_found', 'No weekly plan in the profile. Pass "week".');

  const logged = new Set([...workouts.map((w) => w.date), ...home.map((h) => h.date)]);
  const restDays = new Set(state.restDays);
  // Newest first; only genuine logs with completed sets can be copied.
  const templates = workouts.filter((w) => !w.backfilledFrom && w.exercises.some((e) => e.sets.some((s) => s.done)));

  const fill: { date: string; split: SplitId; template: Filled }[] = [];
  const noTemplate: string[] = [];
  const skipped = { alreadyLogged: 0, restDay: 0, leave: 0 };

  for (let date = args.from; date <= last; date = shiftDate(date, 1)) {
    const day = getDayKeyForDate(date);
    const splits: SplitId[] = args.week
      ? [args.week[day]].filter((s): s is SplitId => Boolean(s) && s !== 'rest')
      : getScheduledSplitsForDay(profile, day);
    if (args.skip?.some((r) => date >= r.from && date <= r.to)) skipped.leave++;
    else if (logged.has(date)) skipped.alreadyLogged++;
    else if (!splits.length || restDays.has(date)) skipped.restDay++;
    else {
      for (const split of splits) {
        const template = templates.find((w) => w.splitId === split && w.date < date);
        if (template) fill.push({ date, split, template });
        else noTemplate.push(`${date} (${splitName(split)})`);
      }
    }
  }
  return { fill, noTemplate, skipped, workouts, state };
}

function copyOf(date: string, template: Filled): Filled {
  const exercises = template.exercises
    .map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) }))
    .filter((e) => e.sets.length > 0)
    .map(({ notes: _notes, ...e }) => ({ ...e, setsByVariation: { [e.variation]: e.sets } }));
  return {
    id: generateId(),
    date,
    splitId: template.splitId,
    splitName: template.splitName,
    duration: template.duration,
    exercises,
    totalSets: exercises.reduce((n, e) => n + e.sets.length, 0),
    totalVolume: exercises.reduce((v, e) => v + e.sets.reduce((s, set) => s + set.weight * set.reps, 0), 0),
    backfilledFrom: template.date,
  };
}

const skippedText = (p: Awaited<ReturnType<typeof plan>>) =>
  `Left alone: ${p.skipped.alreadyLogged} already logged, ${p.skipped.restDay} rest days, ${p.skipped.leave} leave days.` +
  (p.noTemplate.length ? ` Cannot fill (no earlier workout of that split): ${p.noTemplate.join(', ')}.` : '');

export const fillMissedWorkouts = defineTool({
  name: 'log_missed_workouts',
  title: 'Log missed workouts',
  description:
    'Logs the gym days in a date range that the user trained but forgot to log, copying the last earlier workout of the same split. Days already logged, rest days, today and future dates are never touched. Only use it when the user says they did train on those days; put leave or sick days in "skip". Call once for the whole range, show the user every date in the preview, and save only after they agree.',
  access: 'write',
  scope: 'workouts:write',
  input,
  async preview(ctx, args) {
    const p = await plan(ctx, args);
    if (!p.fill.length) throw new ToolError('not_found', `Nothing to fill. ${skippedText(p)}`);
    const lines = p.fill.map((f) => `${f.date} ${getDayKeyForDate(f.date)}: ${splitName(f.split)} (copy of ${f.template.date})`);
    return `Add ${p.fill.length} workouts:\n${lines.join('\n')}\n${skippedText(p)}`;
  },
  async run(ctx, args) {
    const p = await plan(ctx, args);
    const added = p.fill.map((f) => copyOf(f.date, f.template));
    for (const session of added) await repo.saveWorkout(ctx, session);
    // Copies can never beat an existing record, so only the habit ticks need updating.
    if (added.length) {
      await repo.saveStatePatch(ctx, { habits: syncWorkoutHabits([...added, ...p.workouts], p.state.habits) });
    }
    return {
      ok: true,
      data: {
        added: added.length,
        workouts: added.map((w) => ({ date: w.date, split: w.splitName, copiedFrom: w.backfilledFrom, sets: w.totalSets })),
        summary: skippedText(p),
      },
      meta: baseMeta(ctx),
    };
  },
});
