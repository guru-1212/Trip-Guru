'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dayjs from 'dayjs';
import toast from 'react-hot-toast';
import { BookOpen, Check, ChevronDown, Clock, Flame, History, House, Play, Search, Trophy, X } from 'lucide-react';
import { PageTransition } from '@/components/workout/PageTransition';
import { WorkoutModeSwitch } from '@/components/home/WorkoutModeSwitch';
import { HomeExerciseMedia, HomeMediaPreview } from '@/components/home/HomeExerciseMedia';
import { ActiveHomeWorkoutView } from '@/components/home/ActiveHomeWorkoutView';
import { HomeWorkoutHistoryList } from '@/components/home/HomeWorkoutHistoryList';
import { useActiveHomeWorkout, useHomeWorkouts } from '@/hooks/useHomeWorkouts';
import {
  HOME_FOCUS_COLORS,
  HOME_FOCUS_ORDER,
  HOME_ROUTINES,
  buildHomeWorkoutSession,
  computeHomeWorkoutStats,
  createActiveHomeWorkout,
  describeHomePrescription,
  estimateHomeMinutes,
  filterHomeExercises,
  resolveRoutine,
  type HomeExercise,
  type HomeFocus,
  type HomeRoutine,
} from '@/workout/homeWorkout';
import { formatMinutes, generateId } from '@/workout/utils';
import { cn } from '@/lib/utils';

type Tab = 'start' | 'history';

export default function HomeWorkoutPage() {
  const {
    ownerUid,
    uid,
    userName,
    exercises,
    sessions,
    loading,
    saveSession,
    deleteSession,
  } = useHomeWorkouts();
  const { active, setActive, ready } = useActiveHomeWorkout(ownerUid);

  const [tab, setTab] = useState<Tab>('start');
  const [focusFilter, setFocusFilter] = useState<HomeFocus | 'All'>('All');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [expandedRoutine, setExpandedRoutine] = useState<string | null>(null);
  const [preview, setPreview] = useState<HomeExercise | null>(null);

  // Deep link: /fittrack/home-workout?tab=history (read once; avoids a Suspense boundary).
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t === 'history') setTab('history');
  }, []);

  const today = dayjs().format('YYYY-MM-DD');
  const stats = useMemo(() => computeHomeWorkoutStats(sessions, today), [sessions, today]);
  const todaySessions = useMemo(() => sessions.filter((s) => s.date === today), [sessions, today]);

  const filtered = useMemo(
    () => filterHomeExercises(exercises, { search, focus: focusFilter }),
    [exercises, search, focusFilter]
  );
  const selectedExercises = useMemo(() => {
    const byId = new Map(exercises.map((e) => [e.id, e]));
    return selected.map((id) => byId.get(id)).filter((e): e is HomeExercise => !!e);
  }, [selected, exercises]);

  const startSession = useCallback(
    (list: HomeExercise[], title: string, routineId?: string) => {
      if (list.length === 0) {
        toast.error('Pick at least one exercise');
        return;
      }
      if (active && !window.confirm('A home workout is already in progress. Replace it?')) return;
      setActive(createActiveHomeWorkout(list, { id: generateId(), title, routineId, now: Date.now() }));
      setSelected([]);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [active, setActive]
  );

  const startRoutine = (routine: HomeRoutine) => startSession(resolveRoutine(routine, exercises), routine.name, routine.id);

  const finish = async (notes: string) => {
    if (!active) return;
    const session = buildHomeWorkoutSession(active, {
      now: Date.now(),
      loggedByUid: uid ?? undefined,
      loggedByName: userName || undefined,
      notes,
    });
    if (!session) {
      toast.error('Log at least one set first');
      return;
    }
    setActive(null);
    const ok = await saveSession(session);
    if (ok) toast.success('Home workout saved! 🏠💪');
    setTab('history');
  };

  const toggleSelected = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  if (!ready || (loading && exercises.length === 0)) {
    return <div className="text-muted-foreground">Loading…</div>;
  }

  if (active) {
    return (
      <PageTransition>
        <ActiveHomeWorkoutView
          active={active}
          library={exercises}
          onChange={(updater) => setActive((prev) => (prev ? updater(prev) : prev))}
          onFinish={(notes) => void finish(notes)}
          onDiscard={() => {
            setActive(null);
            toast('Workout discarded');
          }}
        />
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      <div className={cn('space-y-6', selected.length > 0 && 'pb-28')}>
        <WorkoutModeSwitch active="home" />

        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="ft-title-lg flex items-center gap-2">
              <House className="h-6 w-6 text-primary shrink-0" /> Home Workout
            </h1>
            <p className="ft-subtitle mt-1">No equipment — just bodyweight. Pick a routine or build your own.</p>
          </div>
          <Link href="/fittrack/exercises?library=home" className="ft-btn ft-btn--secondary ft-btn--sm inline-flex items-center gap-1.5">
            <BookOpen className="h-4 w-4" /> Manage exercises & GIFs
          </Link>
        </header>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Today', value: `${stats.todaySessions} · ${formatMinutes(stats.todayMinutes)}`, icon: Clock },
            { label: 'This week', value: String(stats.weekSessions), icon: Flame },
            { label: 'Streak', value: `${stats.streakDays} day${stats.streakDays === 1 ? '' : 's'}`, icon: Trophy },
            { label: 'All time', value: String(stats.totalSessions), icon: History },
          ].map(({ label, value, icon: Icon }) => (
            <div key={label} className="ft-card p-3">
              <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-1">
                <Icon className="h-3 w-3" /> {label}
              </p>
              <p className="text-lg font-black tabular-nums mt-0.5">{value}</p>
            </div>
          ))}
        </div>

        <div className="flex gap-2" role="tablist">
          {(
            [
              { id: 'start', label: 'Start a workout', icon: Play },
              { id: 'history', label: `History${sessions.length ? ` (${sessions.length})` : ''}`, icon: History },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={cn('ft-chip', tab === id && 'ft-chip--active')}
              onClick={() => setTab(id)}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>

        {tab === 'history' ? (
          <HomeWorkoutHistoryList sessions={sessions} currentUid={uid} onDelete={(id) => void deleteSession(id)} />
        ) : (
          <>
            {todaySessions.length > 0 && (
              <div className="ft-today-banner">
                <div className="w-10 h-10 rounded-lg bg-primary flex items-center justify-center text-primary-foreground shrink-0">
                  <Check className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">
                    {todaySessions.length} home workout{todaySessions.length === 1 ? '' : 's'} done today
                  </p>
                  <p className="text-sm text-muted-foreground truncate">
                    {todaySessions.map((s) => s.title).join(', ')}
                  </p>
                </div>
                <button type="button" className="ft-btn ft-btn--secondary ft-btn--sm" onClick={() => setTab('history')}>
                  View
                </button>
              </div>
            )}

            <section className="space-y-3">
              <h2 className="ft-section-title">Routines</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {HOME_ROUTINES.map((routine) => {
                  const list = resolveRoutine(routine, exercises);
                  const open = expandedRoutine === routine.id;
                  return (
                    <div key={routine.id} className="ft-card p-4 space-y-3">
                      <div className="flex items-start gap-3">
                        <div
                          className="w-1.5 self-stretch rounded-full shrink-0"
                          style={{ backgroundColor: HOME_FOCUS_COLORS[routine.focus] }}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="font-bold">{routine.name}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">{routine.description}</p>
                          <p className="text-[11px] font-semibold text-muted-foreground mt-1.5">
                            {list.length} exercises · ~{formatMinutes(estimateHomeMinutes(list))} · {routine.level}
                          </p>
                        </div>
                      </div>
                      <div className="flex -space-x-2">
                        {list.slice(0, 6).map((e) => (
                          <HomeExerciseMedia key={e.id} exercise={e} className="h-8 w-8 rounded-full ring-2 ring-background" />
                        ))}
                      </div>
                      {open && (
                        <ol className="text-sm space-y-1">
                          {list.map((e, i) => (
                            <li key={e.id} className="flex items-center gap-2 min-w-0">
                              <span className="text-muted-foreground tabular-nums w-5 shrink-0">{i + 1}.</span>
                              <button type="button" className="font-semibold hover:underline text-left min-w-0 truncate" onClick={() => setPreview(e)}>
                                {e.name}
                              </button>
                              <span className="text-muted-foreground text-xs ml-auto shrink-0 text-right">{describeHomePrescription(e)}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="ft-btn ft-btn--primary ft-btn--sm flex-1 inline-flex items-center justify-center gap-1.5"
                          onClick={() => startRoutine(routine)}
                        >
                          <Play className="h-3.5 w-3.5" /> Start
                        </button>
                        <button
                          type="button"
                          className="ft-btn ft-btn--secondary ft-btn--sm inline-flex items-center gap-1"
                          onClick={() => setExpandedRoutine(open ? null : routine.id)}
                          aria-expanded={open}
                        >
                          {open ? 'Hide' : 'Exercises'}
                          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="space-y-3">
              <div>
                <h2 className="ft-section-title">Build your own</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Tap exercises in the order you want to do them, then press Start.
                </p>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <input
                  className="ft-input pl-10"
                  placeholder="Search push-ups, core, cardio…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {(['All', ...HOME_FOCUS_ORDER] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFocusFilter(f)}
                    className={cn(
                      'text-xs px-3 py-1.5 rounded-full border font-semibold transition-colors',
                      focusFilter === f ? 'text-white border-transparent' : 'border-border text-muted-foreground hover:text-foreground'
                    )}
                    style={
                      focusFilter === f
                        ? { backgroundColor: f === 'All' ? 'hsl(var(--primary))' : HOME_FOCUS_COLORS[f] }
                        : undefined
                    }
                  >
                    {f}
                  </button>
                ))}
              </div>

              {filtered.length === 0 ? (
                <div className="ft-card ft-card-padded text-center text-sm text-muted-foreground">
                  No exercises match. Add your own in the Exercise Library → Home tab.
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {filtered.map((e) => {
                    const order = selected.indexOf(e.id);
                    const isSelected = order !== -1;
                    return (
                      <div
                        key={e.id}
                        className={cn(
                          'ft-card p-2.5 flex items-center gap-3 transition-colors',
                          isSelected && 'border-primary bg-primary/5'
                        )}
                      >
                        <HomeExerciseMedia exercise={e} className="h-14 w-14" showBadge onClick={() => setPreview(e)} />
                        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggleSelected(e.id)}>
                          <p className="text-sm font-semibold truncate">{e.name}</p>
                          <p className="text-[11px] text-muted-foreground truncate">
                            {describeHomePrescription(e)} · {e.level}
                          </p>
                          <p className="text-[10px] font-bold uppercase tracking-wider mt-0.5" style={{ color: HOME_FOCUS_COLORS[e.focus] }}>
                            {e.focus}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleSelected(e.id)}
                          aria-pressed={isSelected}
                          aria-label={isSelected ? `Remove ${e.name}` : `Add ${e.name}`}
                          className={cn(
                            'h-8 w-8 rounded-full border-2 flex items-center justify-center text-xs font-black shrink-0',
                            isSelected ? 'bg-primary border-primary text-primary-foreground' : 'border-border text-transparent'
                          )}
                        >
                          {isSelected ? order + 1 : <Check className="h-4 w-4" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {selected.length > 0 && tab === 'start' && (
          <div className="ft-action-bar">
            <button
              type="button"
              className="ft-btn ft-btn--ghost ft-btn--sm shrink-0 inline-flex items-center gap-1 !px-2.5"
              onClick={() => setSelected([])}
              aria-label="Clear selection"
            >
              <X className="h-4 w-4" /> <span className="max-[399px]:sr-only">Clear</span>
            </button>
            <button
              type="button"
              className="ft-btn ft-btn--primary ft-btn--block inline-flex items-center justify-center gap-1.5 min-w-0 whitespace-nowrap"
              onClick={() => startSession(selectedExercises, 'Custom Home Workout')}
            >
              <Play className="h-4 w-4 shrink-0" />
              <span className="truncate">
                Start {selected.length}
                <span className="max-[399px]:hidden"> exercise{selected.length === 1 ? '' : 's'}</span> · ~
                {formatMinutes(estimateHomeMinutes(selectedExercises))}
              </span>
            </button>
          </div>
        )}

        <HomeMediaPreview exercise={preview} onClose={() => setPreview(null)} />
      </div>
    </PageTransition>
  );
}
