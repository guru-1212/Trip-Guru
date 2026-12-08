import dayjs from 'dayjs';
import { buildDayHistory, formatDayLabel, toDayKey } from './dayHistory';
import {
  MAX_WORKOUT_SECONDS,
  formatClock,
  formatDuration,
  formatMinutes,
  isWorkoutTimerCapped,
  workoutElapsedSeconds,
} from './utils';
import { buildHomeWorkoutSession, createActiveHomeWorkout, HOME_EXERCISE_LIBRARY } from './homeWorkout';
import type { WorkoutSession } from './types';
import type { HomeWorkoutSession } from './homeWorkout';

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(`Assertion Failed: ${message}`);
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('dayHistory + durations');

test('formatDuration reads hours and minutes', () => {
  assert(formatDuration(69 * 60 + 5) === '1h 9m', `69m05s → ${formatDuration(69 * 60 + 5)}`);
  assert(formatDuration(3600) === '1h', '1h exact');
  assert(formatDuration(45 * 60 + 30) === '45m', '45m');
  assert(formatDuration(30) === '30s', '30s');
  assert(formatDuration(0) === '0s', 'zero');
  assert(formatDuration(-5) === '0s', 'negative');
  assert(formatDuration(NaN) === '0s', 'NaN');
  assert(formatDuration(125 * 3600 + 30 * 60) === '125h 30m', 'large totals');
});

test('formatMinutes and formatClock', () => {
  assert(formatMinutes(69) === '1h 9m', 'minutes → 1h 9m');
  assert(formatMinutes(25) === '25m', '25m');
  assert(formatMinutes(0) === '0m', '0m');
  assert(formatClock(545) === '9:05', 'under an hour');
  assert(formatClock(69 * 60 + 5) === '1:09:05', 'over an hour');
});

test('workout clock freezes at 3 hours', () => {
  const start = 1_000_000;
  assert(workoutElapsedSeconds(start, start + 90_000) === 90, '90s');
  assert(!isWorkoutTimerCapped(start, start + 90_000), 'not capped');
  assert(workoutElapsedSeconds(start, start + 7 * 3600_000) === MAX_WORKOUT_SECONDS, 'capped at 3h');
  assert(isWorkoutTimerCapped(start, start + 3 * 3600_000), 'capped exactly at 3h');
  assert(workoutElapsedSeconds(start, start - 5000) === 0, 'clock skew');
});

test('home session saved after a forgotten 7h is capped at 3h', () => {
  const ex = HOME_EXERCISE_LIBRARY[0];
  const active = createActiveHomeWorkout([ex], { title: 'T', now: 0, id: 'a' });
  active.exercises[0].sets[0].done = true;
  const s = buildHomeWorkoutSession(active, { now: 7 * 3600_000 });
  assert(!!s && s.duration === MAX_WORKOUT_SECONDS, `duration ${s?.duration}`);
});

function gym(id: string, date: string, extra: Partial<WorkoutSession> = {}): WorkoutSession {
  return {
    id,
    date,
    splitId: 'ct',
    splitName: 'Chest & Triceps',
    duration: 3600,
    totalSets: 2,
    totalVolume: 1000,
    exercises: [
      {
        exerciseId: 'bench',
        name: 'Bench',
        variation: 'Standard',
        muscle: 'Chest',
        sets: [
          { weight: 50, reps: 10, done: true },
          { weight: 50, reps: 8, done: true },
          { weight: 50, reps: 8, done: false },
        ],
      },
    ],
    ...extra,
  } as WorkoutSession;
}

function home(id: string, date: string, completedAt: number): HomeWorkoutSession {
  return {
    id,
    date,
    startedAt: completedAt - 1200_000,
    completedAt,
    duration: 1200,
    title: 'Core',
    exercises: [
      {
        exerciseId: 'home-plank',
        name: 'Plank',
        focus: 'Core',
        muscles: ['Core'],
        measure: 'reps',
        restSeconds: 30,
        sets: [{ target: 10, actual: 12, done: true }],
      },
    ],
    totalSets: 1,
    totalReps: 12,
    totalSeconds: 0,
  };
}

test('gym and home sessions of the same day are grouped with totals', () => {
  const days = buildDayHistory(
    [gym('g1', '2026-12-07'), gym('g2', '2026-12-05')],
    [home('h1', '2026-12-07', dayjs('2026-12-07T19:00').valueOf()), home('h2', '2026-12-06', dayjs('2026-12-06T08:00').valueOf())]
  );
  assert(days.map((d) => d.date).join(',') === '2026-12-07,2026-12-06,2026-12-05', `order ${days.map((d) => d.date)}`);
  const d = days[0];
  assert(d.gym.length === 1 && d.home.length === 1, 'both kinds in one day');
  assert(d.totals.sessions === 2, 'sessions');
  assert(d.totals.seconds === 3600 + 1200, 'seconds');
  assert(d.totals.sets === 3, 'sets');
  assert(d.totals.reps === 18 + 12, `reps ${d.totals.reps} (only done gym sets)`);
  assert(d.totals.volume === 1000, 'volume gym only');
});

test('kind and muscle filters', () => {
  const g = [gym('g1', '2026-12-07')];
  const h = [home('h1', '2026-12-07', 1)];
  assert(buildDayHistory(g, h, { kind: 'gym' })[0].home.length === 0, 'gym only');
  assert(buildDayHistory(g, h, { kind: 'home' })[0].gym.length === 0, 'home only');
  const core = buildDayHistory(g, h, { muscle: 'Core' });
  assert(core.length === 1 && core[0].gym.length === 0 && core[0].home.length === 1, 'muscle filter');
  assert(buildDayHistory(g, h, { muscle: 'Back' }).length === 0, 'no match → no day');
});

test('ISO gym dates group by local day; sessions newest first', () => {
  const iso = dayjs('2026-12-07T21:30').toISOString();
  assert(toDayKey(iso) === '2026-12-07', `iso → ${toDayKey(iso)}`);
  const days = buildDayHistory(
    [gym('early', '2026-12-07', { completedAt: 100 }), gym('late', '2026-12-07', { completedAt: 200 })],
    []
  );
  assert(days[0].gym[0].id === 'late', 'newest first');
});

test('formatDayLabel', () => {
  const now = dayjs('2026-12-08T10:00');
  assert(formatDayLabel('2026-12-08', now) === 'Today', 'today');
  assert(formatDayLabel('2026-12-07', now) === 'Yesterday', 'yesterday');
  assert(formatDayLabel('2026-12-01', now) === 'Tue, Dec 1', formatDayLabel('2026-12-01', now));
  assert(formatDayLabel('2025-12-01', now) === 'Mon, Dec 1 2025', 'other year');
});

console.log(`dayHistory: ${passed} tests passed`);
