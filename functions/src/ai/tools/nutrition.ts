import { z } from 'zod';
import { computeNutritionTargets, scaleNutrients, sumNutrients } from '@/lib/nutrition/nutritionCalculators';
import { getNutritionSuggestions, getLoggedFoodIds } from '@/lib/nutrition/nutritionSuggestions';
import { INDIAN_FOOD_DATABASE, getFoodById } from '@/lib/nutrition/indianFoodDatabase';
import { nutrientsForServings } from '@/lib/nutrition/nutritionUtils';
import { getDailyGoal } from '@/lib/water/waterUtils';
import { getDayKeyForDate } from '@/workout/utils';
import { MEAL_SLOT_LABELS, MEAL_SLOT_ORDER, type FoodItem, type MealSlot, type NutrientsPerServing } from '@/types/nutrition';
import type { DayKey } from '@/workout/types';
import { baseMeta, type ToolContext } from '../context';
import { ToolError, UNITS } from '../envelope';
import * as repo from '../repo';
import { assertNotFuture, dateSchema, normalizeName, resolveRange, round } from './shared';
import { defineTool } from './tool';

const NUTRIENT_UNITS = {
  calories: UNITS.calories,
  proteinG: 'g',
  carbsG: 'g',
  fatG: 'g',
  fiberG: 'g',
  '*Mg': 'mg',
  '*Mcg': 'mcg',
};

const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'] as const satisfies readonly MealSlot[];

const mealSlotSchema = z.enum(MEAL_SLOTS).describe('Meal: breakfast, lunch, dinner, snack, pre_workout or post_workout');

function macros(n: NutrientsPerServing) {
  return {
    calories: Math.round(n.calories),
    proteinG: round(n.proteinG),
    carbsG: round(n.carbsG),
    fatG: round(n.fatG),
    fiberG: round(n.fiberG),
  };
}

function remaining(targets: NutrientsPerServing, totals: NutrientsPerServing) {
  const t = macros(targets);
  const c = macros(totals);
  return {
    calories: t.calories - c.calories,
    proteinG: round(t.proteinG - c.proteinG),
    carbsG: round(t.carbsG - c.carbsG),
    fatG: round(t.fatG - c.fatG),
    fiberG: round(t.fiberG - c.fiberG),
  };
}

/** Same target computation as useDietTracker (without the weight bookkeeping fields). */
async function computedTargets(ctx: ToolContext): Promise<NutrientsPerServing> {
  const [{ profile }, state, settings] = await Promise.all([
    repo.getProfile(ctx),
    repo.getState(ctx),
    repo.getNutritionSettings(ctx),
  ]);
  const { targetWeightKg, currentWeightKg, ...nutrients } = computeNutritionTargets(
    profile,
    settings.gainPace,
    settings.targetWeightKg ?? state.weeklyGoals.targetWeight ?? profile.weight + 5,
    settings.overrides
  );
  void targetWeightKg;
  void currentWeightKg;
  return nutrients;
}

type FoodSource = 'app_food_database' | 'shared_food_database' | 'user_custom_food';

const SOURCE_NOTE: Record<FoodSource, string> = {
  app_food_database: 'reference values from the app food database',
  shared_food_database: 'values from the shared food database',
  user_custom_food: 'values entered by the user (estimate)',
};

async function allFoods(ctx: ToolContext): Promise<{ food: FoodItem; source: FoodSource }[]> {
  const [custom, global] = await Promise.all([repo.getCustomFoods(ctx), repo.getGlobalFoods(ctx)]);
  const seen = new Set<string>();
  const out: { food: FoodItem; source: FoodSource }[] = [];
  const add = (food: FoodItem, source: FoodSource) => {
    if (seen.has(food.id)) return;
    seen.add(food.id);
    out.push({ food, source });
  };
  custom.forEach((f) => add(f, 'user_custom_food'));
  INDIAN_FOOD_DATABASE.forEach((f) => add(f, 'app_food_database'));
  global.forEach((f) => add(f, 'shared_food_database'));
  return out;
}

async function findFoodById(ctx: ToolContext, id: string) {
  const builtIn = getFoodById(id);
  if (builtIn) return { food: builtIn, source: 'app_food_database' as FoodSource };
  const match = (await allFoods(ctx)).find((f) => f.food.id === id);
  if (!match) throw new ToolError('not_found', `No food with id "${id}". Use search_foods to find the id.`);
  return match;
}

/* ------------------------------------------------------------------- reads */

export const getDailyDiet = defineTool({
  name: 'get_daily_diet',
  title: 'Get daily diet',
  description:
    'Returns what the user logged to eat on a day, grouped by meal (food, servings, calories and macros per entry), the day\'s totals, targets and what remains (calories, protein, carbs, fat, fibre), plus micronutrient totals. Use for "how much protein have I had today", "what did I eat yesterday", "how many calories are left".',
  access: 'read',
  scope: 'nutrition:read',
  input: z.object({ date: dateSchema.optional().describe('Defaults to today') }),
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    const log = await repo.getNutritionLog(ctx, date);
    const targets = log?.targets ?? (await computedTargets(ctx));
    const entries = log?.entries ?? [];
    const totals = log?.totals ?? sumNutrients(entries);
    const meals = MEAL_SLOT_ORDER.map((slot) => ({
      meal: slot,
      label: MEAL_SLOT_LABELS[slot],
      entries: entries
        .filter((e) => e.mealSlot === slot)
        .map((e) => ({
          entryId: e.id,
          name: e.name,
          servings: e.servings,
          ...macros(e.nutrients),
          valueSource: e.isCustom ? 'custom entry (estimate)' : 'food database',
        })),
    })).filter((m) => m.entries.length > 0);
    return {
      ok: true,
      data: {
        date,
        meals,
        totals: macros(totals),
        targets: macros(targets),
        remaining: remaining(targets, totals),
        micronutrients: {
          calciumMg: Math.round(totals.calciumMg),
          ironMg: round(totals.ironMg),
          magnesiumMg: Math.round(totals.magnesiumMg),
          potassiumMg: Math.round(totals.potassiumMg),
        },
        goalMet: log?.completed ?? false,
      },
      meta: baseMeta(ctx, {
        dateRange: { from: date, to: date },
        units: NUTRIENT_UNITS,
        notes: ['Nutrient values are database/user estimates, not lab-verified. Negative remaining = over target.'],
        ...(entries.length === 0 ? { missingData: [`No food logged on ${date}.`] } : {}),
      }),
    };
  },
});

export const getNutritionSummary = defineTool({
  name: 'get_nutrition_summary',
  title: 'Get nutrition summary and trends',
  description:
    'Day-by-day calories, protein, carbs, fat and fibre against targets over a date range (default last 7 days, max 92), with averages over logged days, days logged, and days the protein/calorie goals were met. Use for calorie or protein trends, weekly diet reviews and food history overviews.',
  access: 'read',
  scope: 'nutrition:read',
  input: z.object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
  }),
  async run(ctx, args) {
    const range = resolveRange(ctx, args.from, args.to, 7, 92);
    const logs = await repo.getNutritionLogsInRange(ctx, range.from, range.to);
    const days = Object.keys(logs)
      .sort()
      .filter((d) => (logs[d].entries ?? []).length > 0)
      .map((date) => {
        const l = logs[date];
        const t = macros(l.totals);
        const target = macros(l.targets);
        return {
          date,
          entries: l.entries.length,
          ...t,
          targetCalories: target.calories,
          targetProteinG: target.proteinG,
          proteinGoalMet: t.proteinG >= target.proteinG * 0.95,
          caloriesWithin10Percent: Math.abs(t.calories - target.calories) <= target.calories * 0.1,
        };
      });
    const avg = (k: 'calories' | 'proteinG' | 'carbsG' | 'fatG' | 'fiberG') =>
      days.length ? round(days.reduce((s, d) => s + d[k], 0) / days.length) : null;
    const totalDays = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
    return {
      ok: true,
      data: {
        daysInRange: totalDays,
        daysLogged: days.length,
        averagesOverLoggedDays: {
          calories: avg('calories'),
          proteinG: avg('proteinG'),
          carbsG: avg('carbsG'),
          fatG: avg('fatG'),
          fiberG: avg('fiberG'),
        },
        daysProteinGoalMet: days.filter((d) => d.proteinGoalMet).length,
        daysCaloriesOnTarget: days.filter((d) => d.caloriesWithin10Percent).length,
        days,
      },
      meta: baseMeta(ctx, {
        dateRange: range,
        units: NUTRIENT_UNITS,
        notes: ['Averages only include days with at least one food entry; unlogged days are not zero-calorie days.'],
        ...(days.length < totalDays ? { missingData: [`${totalDays - days.length} day(s) in the range have no food logged.`] } : {}),
      }),
    };
  },
});

export const searchFoods = defineTool({
  name: 'search_foods',
  title: 'Search foods',
  description:
    "Searches the app's food database (Indian foods), the shared food database and the user's custom foods by name. Returns food ids (needed for log_food), serving size, and calories/macros per serving with where the values come from.",
  access: 'read',
  scope: 'nutrition:read',
  input: z.object({
    query: z.string().min(2).max(60).describe('Food name, e.g. "paneer", "dal", "egg"'),
    limit: z.number().int().min(1).max(25).optional().describe('Default 10'),
  }),
  async run(ctx, args) {
    const q = normalizeName(args.query);
    const foods = await allFoods(ctx);
    const scored = foods
      .map((f) => {
        const name = normalizeName(f.food.name);
        const alt = normalizeName(f.food.nameHi ?? '');
        let score = 0;
        if (name === q) score = 100;
        else if (name.startsWith(q)) score = 80;
        else if (name.includes(q)) score = 60;
        else if (alt && alt.includes(q)) score = 50;
        else if (f.food.category === args.query.toLowerCase() || f.food.tags?.includes(args.query.toLowerCase() as never)) score = 30;
        return { ...f, score };
      })
      .filter((f) => f.score > 0)
      .sort((a, b) => b.score - a.score || a.food.name.localeCompare(b.food.name));
    const limit = args.limit ?? 10;
    return {
      ok: true,
      data: {
        results: scored.slice(0, limit).map(({ food, source }) => ({
          foodId: food.id,
          name: food.name,
          serving: food.servingLabel,
          servingGrams: food.servingGrams ?? null,
          perServing: { ...macros(food.nutrients) },
          category: food.category,
          source,
          valueQuality: SOURCE_NOTE[source],
        })),
      },
      meta: baseMeta(ctx, {
        units: NUTRIENT_UNITS,
        pagination: { limit, returned: Math.min(limit, scored.length), hasMore: scored.length > limit },
        ...(scored.length === 0 ? { missingData: [`No food matching "${args.query}". log_food can take custom nutrition values instead.`] } : {}),
      }),
    };
  },
});

export const suggestMeals = defineTool({
  name: 'suggest_meals',
  title: 'Suggest foods to hit remaining targets',
  description:
    "Suggests foods from the app database to close today's remaining protein/calorie/fibre gap (the same suggestions the app shows), with servings and what each adds. Combine with the user's preferences to propose meals; use generate-style answers only from these real foods and values.",
  access: 'read',
  scope: 'nutrition:read',
  input: z.object({
    date: dateSchema.optional(),
    limit: z.number().int().min(1).max(12).optional().describe('Default 6'),
  }),
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    const log = await repo.getNutritionLog(ctx, date);
    const targets = log?.targets ?? (await computedTargets(ctx));
    const entries = log?.entries ?? [];
    const totals = log?.totals ?? sumNutrients(entries);
    const suggestions = getNutritionSuggestions(totals, targets, getLoggedFoodIds(entries), args.limit ?? 6);
    return {
      ok: true,
      data: {
        date,
        remaining: remaining(targets, totals),
        suggestions: suggestions.map((s) => ({
          foodId: s.food.id,
          name: s.food.name,
          servingSize: s.food.servingLabel,
          perServing: macros(s.food.nutrients),
          suggestedServings: s.servings,
          totalForSuggestedServings: macros(scaleNutrients(s.food.nutrients, s.servings)),
          benefit: s.benefit,
        })),
      },
      meta: baseMeta(ctx, { units: NUTRIENT_UNITS, notes: ['Values are reference estimates from the app food database.'] }),
    };
  },
});

export const getWaterIntake = defineTool({
  name: 'get_water_intake',
  title: 'Get water intake',
  description:
    "Returns water drunk on a day (each intake with time), total, the day's goal (gym-day or rest-day goal) and what is left. Also gives how many of the last 7 days met the goal.",
  access: 'read',
  scope: 'nutrition:read',
  input: z.object({ date: dateSchema.optional() }),
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    const [{ profile }, settings, logs] = await Promise.all([
      repo.getProfile(ctx),
      repo.getWaterSettings(ctx),
      repo.getWaterLogsInRange(ctx, resolveRange(ctx, undefined, date, 7).from, date),
    ]);
    const log = logs[date];
    const goal = log?.goalMl ?? getDailyGoal(profile.weekSchedule, getDayKeyForDate(date) as DayKey, settings);
    const total = log?.totalMl ?? 0;
    return {
      ok: true,
      data: {
        date,
        totalMl: total,
        goalMl: goal,
        remainingMl: Math.max(0, goal - total),
        goalMet: total >= goal,
        intakes: (log?.intakes ?? []).map((i) => ({ time: i.time, amountMl: i.amount, note: i.note ?? null })),
        last7DaysGoalMet: Object.values(logs).filter((l) => l.completed).length,
      },
      meta: baseMeta(ctx, {
        units: { totalMl: UNITS.water, goalMl: UNITS.water },
        ...(!log ? { missingData: [`No water logged on ${date}.`] } : {}),
      }),
    };
  },
});

/* ------------------------------------------------------------------- writes */

const logFoodInput = z.object({
  meal_slot: mealSlotSchema,
  servings: z.number().min(0.25).max(20).describe('Number of servings (see the serving size from search_foods)'),
  food_id: z.string().max(100).optional().describe('Food id from search_foods (preferred)'),
  custom_food: z
    .object({
      name: z.string().min(2).max(80),
      calories: z.number().min(0).max(3000).describe('kcal per serving'),
      protein_g: z.number().min(0).max(300),
      carbs_g: z.number().min(0).max(500),
      fat_g: z.number().min(0).max(300),
      fiber_g: z.number().min(0).max(100).optional(),
    })
    .optional()
    .describe('Only when the food is not in search_foods results; values are per serving and are stored as an estimate'),
  date: dateSchema.optional().describe('Defaults to today'),
});

async function prepareFood(ctx: ToolContext, args: z.output<typeof logFoodInput>) {
  if (!!args.food_id === !!args.custom_food) {
    throw new ToolError('invalid_input', 'Pass exactly one of food_id or custom_food.');
  }
  const date = args.date ?? ctx.today;
  assertNotFuture(ctx, date, 'A food log date');
  if (args.food_id) {
    const { food } = await findFoodById(ctx, args.food_id);
    return {
      date,
      entry: {
        foodId: food.id,
        name: food.name,
        mealSlot: args.meal_slot as MealSlot,
        servings: args.servings,
        nutrients: scaleNutrients(food.nutrients, args.servings),
        isCustom: false,
      },
      serving: food.servingLabel,
    };
  }
  const c = args.custom_food!;
  const per = repo.sanitizeNutrients({
    calories: c.calories,
    proteinG: c.protein_g,
    carbsG: c.carbs_g,
    fatG: c.fat_g,
    fiberG: c.fiber_g ?? 0,
  });
  return {
    date,
    entry: {
      name: c.name,
      mealSlot: args.meal_slot as MealSlot,
      servings: args.servings,
      nutrients: scaleNutrients(per, args.servings),
      isCustom: true,
    },
    serving: 'serving',
  };
}

export const logFood = defineTool({
  name: 'log_food',
  title: 'Log food',
  description:
    "Adds a food the user ate to their diet log for a meal. Prefer a food_id from search_foods; use custom_food only if the food isn't in the database (its values are marked as estimates). Only log food the user says they ate. Requires the user's confirmation.",
  access: 'write',
  scope: 'nutrition:write',
  input: logFoodInput,
  async preview(ctx, args) {
    const p = await prepareFood(ctx, args);
    const m = macros(p.entry.nutrients);
    return `Log ${p.entry.servings} × ${p.entry.name}${p.entry.isCustom ? ' (custom estimate)' : ` (${p.serving})`} for ${MEAL_SLOT_LABELS[p.entry.mealSlot]} on ${p.date}: ${m.calories} kcal, ${m.proteinG} g protein, ${m.carbsG} g carbs, ${m.fatG} g fat.`;
  },
  async run(ctx, args) {
    const p = await prepareFood(ctx, args);
    const targets = await computedTargets(ctx);
    const saved = await repo.addNutritionEntry(ctx, p.date, p.entry, targets);
    if (p.entry.foodId) await repo.pushRecentFood(ctx, p.entry.foodId);
    const log = await repo.getNutritionLog(ctx, p.date);
    return {
      ok: true,
      data: {
        saved: { entryId: saved.id, date: p.date, meal: saved.mealSlot, name: saved.name, servings: saved.servings, ...macros(saved.nutrients) },
        dayTotals: log ? macros(log.totals) : null,
        remaining: log ? remaining(log.targets, log.totals) : null,
      },
      meta: baseMeta(ctx, {
        units: NUTRIENT_UNITS,
        ...(p.entry.isCustom ? { notes: ['Custom food values are the user\'s/assistant\'s estimate.'] } : {}),
      }),
    };
  },
});

const updateFoodInput = z.object({
  date: dateSchema.describe('Date of the diet log containing the entry'),
  entry_id: z.string().min(1).max(100).describe('entryId from get_daily_diet'),
  servings: z.number().min(0.25).max(20).optional(),
  meal_slot: mealSlotSchema.optional(),
});

async function prepareFoodUpdate(ctx: ToolContext, args: z.output<typeof updateFoodInput>) {
  if (args.servings === undefined && !args.meal_slot) {
    throw new ToolError('invalid_input', 'Pass servings and/or meal_slot to change.');
  }
  const log = await repo.getNutritionLog(ctx, args.date);
  const entry = log?.entries.find((e) => e.id === args.entry_id);
  if (!entry) throw new ToolError('not_found', `No diet entry ${args.entry_id} on ${args.date}. Use get_daily_diet.`);
  const patch: { servings?: number; nutrients?: NutrientsPerServing; mealSlot?: MealSlot } = {};
  if (args.servings !== undefined) {
    patch.servings = args.servings;
    patch.nutrients = nutrientsForServings(entry, args.servings);
  }
  if (args.meal_slot) patch.mealSlot = args.meal_slot;
  return { entry, patch };
}

export const updateFoodLog = defineTool({
  name: 'update_food_log',
  title: 'Update a food entry',
  description:
    "Changes the servings or meal of a food already logged (nutrients are rescaled). Get the entry id and date from get_daily_diet. Requires the user's confirmation.",
  access: 'write',
  scope: 'nutrition:write',
  input: updateFoodInput,
  async preview(ctx, args) {
    const { entry, patch } = await prepareFoodUpdate(ctx, args);
    const parts: string[] = [];
    if (patch.servings !== undefined) parts.push(`servings ${entry.servings} → ${patch.servings} (${Math.round(patch.nutrients!.calories)} kcal)`);
    if (patch.mealSlot) parts.push(`meal ${MEAL_SLOT_LABELS[entry.mealSlot]} → ${MEAL_SLOT_LABELS[patch.mealSlot]}`);
    return `Update "${entry.name}" on ${args.date}: ${parts.join(', ')}.`;
  },
  async run(ctx, args) {
    const { patch } = await prepareFoodUpdate(ctx, args);
    const updated = await repo.updateNutritionEntry(ctx, args.date, args.entry_id, patch);
    if (!updated) throw new ToolError('not_found', 'The entry no longer exists.');
    return {
      ok: true,
      data: { updated: { entryId: updated.id, name: updated.name, servings: updated.servings, meal: updated.mealSlot, ...macros(updated.nutrients) } },
      meta: baseMeta(ctx, { units: NUTRIENT_UNITS }),
    };
  },
});

export const logWater = defineTool({
  name: 'log_water',
  title: 'Log water',
  description: "Adds water the user drank to today's (or a past day's) water log. Requires the user's confirmation.",
  access: 'write',
  scope: 'nutrition:write',
  input: z.object({
    amount_ml: z.number().int().min(50).max(3000).describe('Amount in millilitres (1 glass ≈ 250 ml)'),
    date: dateSchema.optional(),
    note: z.string().max(100).optional(),
  }),
  async preview(ctx, args) {
    return `Log ${args.amount_ml} ml of water for ${args.date ?? ctx.today}.`;
  },
  async run(ctx, args) {
    const date = args.date ?? ctx.today;
    assertNotFuture(ctx, date, 'A water log date');
    const [{ profile }, settings] = await Promise.all([repo.getProfile(ctx), repo.getWaterSettings(ctx)]);
    const goal = getDailyGoal(profile.weekSchedule, getDayKeyForDate(date) as DayKey, settings);
    const r = await repo.addWaterIntake(ctx, date, args.amount_ml, goal, args.note);
    return {
      ok: true,
      data: { date, addedMl: args.amount_ml, totalMl: r.totalMl, goalMl: r.goalMl, remainingMl: Math.max(0, r.goalMl - r.totalMl) },
      meta: baseMeta(ctx, { units: { ml: UNITS.water } }),
    };
  },
});

export const nutritionTools = [
  getDailyDiet,
  getNutritionSummary,
  searchFoods,
  suggestMeals,
  getWaterIntake,
  logFood,
  updateFoodLog,
  logWater,
];
