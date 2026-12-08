/**
 * Day-wise history: one entry per calendar day holding that day's gym
 * sessions (`fittrackWorkouts`) and home sessions (`fittrackHomeWorkouts`)
 * together, with day totals. Pure, built from the data already stored, so
 * nothing new is written to Firestore.
 */
import dayjs from 'dayjs';
import type { MuscleGroup, WorkoutSession } from './types';
import type { HomeWorkoutSession } from './homeWorkout';

export type HistoryKind = 'all' | 'gym' | 'home';

export interface DayTotals {
  sessions: number;
  /** Seconds. */
  seconds: number;
  sets: number;
  /** Reps from gym done sets + home rep sets. */
  reps: number;
  /** Gym volume (kg). */
  volume: number;
}

export interface DayHistoryEntry {
  /** Local date YYYY-MM-DD. */
  date: string;
  gym: WorkoutSession[];
  home: HomeWorkoutSession[];
  totals: DayTotals;
}

export function toDayKey(date: string | number): string {
  // "YYYY-MM-DD" is already local; anything else goes through dayjs (local time).
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = dayjs(date);
  return d.isValid() ? d.format('YYYY-MM-DD') : String(date).slice(0, 10);
}

function gymSortTime(w: WorkoutSession): number {
  return w.completedAt ?? dayjs(w.date).valueOf();
}

function gymDoneReps(w: WorkoutSession): number {
  let n = 0;
  for (const ex of w.exercises ?? []) {
    for (const s of ex.sets ?? []) if (s.done) n += Number(s.reps) || 0;
  }
  return n;
}

function gymDoneSets(w: WorkoutSession): number {
  if (typeof w.totalSets === 'number') return w.totalSets;
  let n = 0;
  for (const ex of w.exercises ?? []) n += (ex.sets ?? []).filter((s) => s.done).length;
  return n;
}

export function gymMatchesMuscle(w: WorkoutSession, muscle: string): boolean {
  return muscle === 'All' || (w.exercises ?? []).some((ex) => ex.muscle === muscle);
}

export function homeMatchesMuscle(s: HomeWorkoutSession, muscle: string): boolean {
  return muscle === 'All' || (s.exercises ?? []).some((ex) => (ex.muscles ?? []).includes(muscle as MuscleGroup));
}

/** Newest day first; inside a day, newest session first. */
export function buildDayHistory(
  gym: WorkoutSession[],
  home: HomeWorkoutSession[],
  opts: { kind?: HistoryKind; muscle?: string } = {}
): DayHistoryEntry[] {
  const kind = opts.kind ?? 'all';
  const muscle = opts.muscle ?? 'All';
  const map = new Map<string, DayHistoryEntry>();
  const entry = (date: string) => {
    let e = map.get(date);
    if (!e) {
      e = { date, gym: [], home: [], totals: { sessions: 0, seconds: 0, sets: 0, reps: 0, volume: 0 } };
      map.set(date, e);
    }
    return e;
  };

  if (kind !== 'home') {
    for (const w of gym) {
      if (!gymMatchesMuscle(w, muscle)) continue;
      const e = entry(toDayKey(w.date));
      e.gym.push(w);
      e.totals.sessions += 1;
      e.totals.seconds += Number(w.duration) || 0;
      e.totals.sets += gymDoneSets(w);
      e.totals.reps += gymDoneReps(w);
      e.totals.volume += Number(w.totalVolume) || 0;
    }
  }
  if (kind !== 'gym') {
    for (const s of home) {
      if (!homeMatchesMuscle(s, muscle)) continue;
      const e = entry(toDayKey(s.date));
      e.home.push(s);
      e.totals.sessions += 1;
      e.totals.seconds += Number(s.duration) || 0;
      e.totals.sets += Number(s.totalSets) || 0;
      e.totals.reps += Number(s.totalReps) || 0;
    }
  }

  return Array.from(map.values())
    .map((e) => ({
      ...e,
      gym: [...e.gym].sort((a, b) => gymSortTime(b) - gymSortTime(a)),
      home: [...e.home].sort((a, b) => b.completedAt - a.completedAt),
    }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** "Today", "Yesterday", or "Mon, Dec 7" (year added when not this year). */
export function formatDayLabel(date: string, now: dayjs.ConfigType = dayjs()): string {
  const today = dayjs(now).format('YYYY-MM-DD');
  const yesterday = dayjs(now).subtract(1, 'day').format('YYYY-MM-DD');
  if (date === today) return 'Today';
  if (date === yesterday) return 'Yesterday';
  const d = dayjs(date);
  return d.year() === dayjs(now).year() ? d.format('ddd, MMM D') : d.format('ddd, MMM D YYYY');
}
