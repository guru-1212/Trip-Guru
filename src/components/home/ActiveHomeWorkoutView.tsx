'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronUp, Clock, Minus, Pause, Play, Plus, Save, Timer, Trash2, X } from 'lucide-react';
import { HomeExerciseMedia, HomeMediaPreview } from './HomeExerciseMedia';
import {
  countHomeDoneSets,
  countHomeTotalSets,
  formatHomeTarget,
  toSessionExercise,
  type ActiveHomeWorkout,
  type HomeExercise,
  type HomeSessionExercise,
} from '@/workout/homeWorkout';
import { MAX_WORKOUT_SECONDS, formatClock, formatDuration, workoutElapsedSeconds } from '@/workout/utils';
import { cn } from '@/lib/utils';

interface ActiveHomeWorkoutViewProps {
  active: ActiveHomeWorkout;
  library: HomeExercise[];
  onChange: (updater: (prev: ActiveHomeWorkout) => ActiveHomeWorkout) => void;
  onFinish: (notes: string) => void;
  onDiscard: () => void;
}

function beep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
    osc.onended = () => void ctx.close();
  } catch {
    /* audio not available */
  }
  try {
    navigator.vibrate?.([200, 100, 200]);
  } catch {
    /* vibration not available */
  }
}

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Countdown for a timed set. Lives only in memory: a reload just stops it. */
interface SetTimer {
  exIndex: number;
  setIndex: number;
  endsAt: number | null;
  remainingMs: number;
}

export function ActiveHomeWorkoutView({ active, library, onChange, onFinish, onDiscard }: ActiveHomeWorkoutViewProps) {
  const now = useNow(250);
  const [openIndex, setOpenIndex] = useState<number>(() => {
    const firstOpen = active.exercises.findIndex((e) => e.sets.some((s) => !s.done));
    return firstOpen === -1 ? 0 : firstOpen;
  });
  const [restEndsAt, setRestEndsAt] = useState<number | null>(null);
  const [setTimer, setSetTimer] = useState<SetTimer | null>(null);
  const [preview, setPreview] = useState<HomeExercise | null>(null);
  const [adding, setAdding] = useState(false);
  const [addQuery, setAddQuery] = useState('');
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [notes, setNotes] = useState('');
  const restBeeped = useRef(false);

  const libraryById = useMemo(() => new Map(library.map((e) => [e.id, e])), [library]);
  const done = countHomeDoneSets(active.exercises);
  const total = countHomeTotalSets(active.exercises);
  const elapsed = workoutElapsedSeconds(active.startedAt, now);
  const capped = elapsed >= MAX_WORKOUT_SECONDS;
  const startedLabel = dayjs(active.startedAt).isSame(dayjs(now), 'day')
    ? dayjs(active.startedAt).format('h:mm A')
    : dayjs(active.startedAt).format('ddd h:mm A');
  const doneReps = active.exercises.reduce(
    (n, e) => n + (e.measure === 'reps' ? e.sets.filter((s) => s.done).reduce((m, s) => m + s.actual, 0) : 0),
    0
  );
  const doneSeconds = active.exercises.reduce(
    (n, e) => n + (e.measure === 'time' ? e.sets.filter((s) => s.done).reduce((m, s) => m + s.actual, 0) : 0),
    0
  );
  const restLeft = restEndsAt ? Math.ceil((restEndsAt - now) / 1000) : 0;

  const timerRemaining = setTimer
    ? setTimer.endsAt
      ? Math.max(0, setTimer.endsAt - now)
      : setTimer.remainingMs
    : 0;

  // Rest finished → beep once.
  useEffect(() => {
    if (!restEndsAt) return;
    if (restLeft <= 0 && !restBeeped.current) {
      restBeeped.current = true;
      beep();
      setRestEndsAt(null);
    }
  }, [restEndsAt, restLeft]);

  const markSet = (exIndex: number, setIndex: number, isDone: boolean, actual?: number) => {
    const ex = active.exercises[exIndex];
    onChange((prev) => ({
      ...prev,
      exercises: prev.exercises.map((e, i) =>
        i !== exIndex
          ? e
          : {
              ...e,
              sets: e.sets.map((s, j) =>
                j !== setIndex ? s : { ...s, done: isDone, actual: actual ?? s.actual }
              ),
            }
      ),
    }));
    if (isDone) {
      const remainingInExercise = ex.sets.filter((s, j) => j !== setIndex && !s.done).length;
      if (ex.restSeconds > 0) {
        restBeeped.current = false;
        setRestEndsAt(Date.now() + ex.restSeconds * 1000);
      }
      if (remainingInExercise === 0) {
        const nextOpen = active.exercises.findIndex(
          (e, i) => i > exIndex && e.sets.some((s) => !s.done)
        );
        if (nextOpen !== -1) setOpenIndex(nextOpen);
      }
    }
  };

  // Timed set finished → record it.
  useEffect(() => {
    if (!setTimer?.endsAt) return;
    if (setTimer.endsAt - now <= 0) {
      const { exIndex, setIndex } = setTimer;
      const set = active.exercises[exIndex]?.sets[setIndex];
      setSetTimer(null);
      beep();
      if (set && !set.done) markSet(exIndex, setIndex, true, set.target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, setTimer]);

  const updateSetValue = (exIndex: number, setIndex: number, value: number) => {
    const v = Math.max(0, Math.min(9999, Math.round(value)));
    onChange((prev) => ({
      ...prev,
      exercises: prev.exercises.map((e, i) =>
        i !== exIndex ? e : { ...e, sets: e.sets.map((s, j) => (j !== setIndex ? s : { ...s, actual: v })) }
      ),
    }));
  };

  const addSet = (exIndex: number) =>
    onChange((prev) => ({
      ...prev,
      exercises: prev.exercises.map((e, i) => {
        if (i !== exIndex) return e;
        const last = e.sets[e.sets.length - 1];
        const target = last?.target ?? 10;
        return { ...e, sets: [...e.sets, { target, actual: last?.actual ?? target, done: false }] };
      }),
    }));

  const removeSet = (exIndex: number, setIndex: number) =>
    onChange((prev) => ({
      ...prev,
      exercises: prev.exercises.map((e, i) =>
        i !== exIndex || e.sets.length <= 1 ? e : { ...e, sets: e.sets.filter((_, j) => j !== setIndex) }
      ),
    }));

  const moveExercise = (from: number, to: number) => {
    if (to < 0 || to >= active.exercises.length) return;
    onChange((prev) => {
      const list = [...prev.exercises];
      const [item] = list.splice(from, 1);
      list.splice(to, 0, item);
      return { ...prev, exercises: list };
    });
    setOpenIndex(to);
    setSetTimer(null);
  };

  const removeExercise = (index: number) => {
    const ex = active.exercises[index];
    if (ex.sets.some((s) => s.done) && !window.confirm(`Remove ${ex.name}? Its completed sets will not be saved.`)) return;
    onChange((prev) => ({ ...prev, exercises: prev.exercises.filter((_, i) => i !== index) }));
    setSetTimer(null);
    setOpenIndex((o) => Math.max(0, o > index ? o - 1 : o));
  };

  const addExercise = (ex: HomeExercise) => {
    onChange((prev) => ({ ...prev, exercises: [...prev.exercises, toSessionExercise(ex)] }));
    setOpenIndex(active.exercises.length);
    setAdding(false);
    setAddQuery('');
  };

  const addCandidates = useMemo(() => {
    const q = addQuery.trim().toLowerCase();
    return library
      .filter((e) => !q || e.name.toLowerCase().includes(q) || e.focus.toLowerCase().includes(q))
      .slice(0, 30);
  }, [library, addQuery]);

  const renderTimedControls = (ex: HomeSessionExercise, exIndex: number, setIndex: number) => {
    const set = ex.sets[setIndex];
    const isThis = setTimer && setTimer.exIndex === exIndex && setTimer.setIndex === setIndex;
    if (set.done) return null;
    if (!isThis) {
      return (
        <button
          type="button"
          className="ft-btn ft-btn--secondary ft-btn--sm inline-flex items-center gap-1"
          onClick={() =>
            setSetTimer({ exIndex, setIndex, endsAt: Date.now() + set.actual * 1000, remainingMs: set.actual * 1000 })
          }
          aria-label={`Start ${set.actual} second timer`}
        >
          <Play className="h-3.5 w-3.5" /> Start
        </button>
      );
    }
    const running = !!setTimer.endsAt;
    return (
      <div className="flex items-center gap-1">
        <span className="font-black tabular-nums text-primary text-sm w-12 text-right">
          {Math.ceil(timerRemaining / 1000)}s
        </span>
        <button
          type="button"
          className="ft-btn ft-btn--secondary ft-btn--sm"
          onClick={() =>
            setSetTimer(
              running
                ? { ...setTimer, endsAt: null, remainingMs: timerRemaining }
                : { ...setTimer, endsAt: Date.now() + setTimer.remainingMs }
            )
          }
          aria-label={running ? 'Pause timer' : 'Resume timer'}
        >
          {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          className="ft-btn ft-btn--ghost ft-btn--sm"
          onClick={() => setSetTimer(null)}
          aria-label="Cancel timer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-4 pb-28">
      <header className="ft-card ft-card-padded sticky top-0 z-30 !py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-black uppercase tracking-widest text-primary">
              Home workout · {capped ? 'stopped' : 'live'}
            </p>
            <h1 className="ft-title truncate">{active.title}</h1>
            <p className="text-[11px] text-muted-foreground inline-flex items-center gap-1 mt-0.5">
              <Clock className="h-3 w-3 shrink-0" /> Started {startedLabel}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className={cn('text-xl font-black tabular-nums', capped && 'text-amber-500')}>{formatClock(elapsed)}</p>
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {done}/{total} sets
            </p>
          </div>
        </div>
        <div className="mt-2 h-1.5 rounded-full bg-muted overflow-hidden">
          <div
            className="h-full bg-primary transition-all"
            style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }}
          />
        </div>
        {restEndsAt && restLeft > 0 && (
          <div className="mt-2 flex items-center justify-between rounded-lg bg-primary/10 px-3 py-1.5 text-sm">
            <span className="inline-flex items-center gap-1.5 font-semibold text-primary">
              <Timer className="h-4 w-4" /> Rest {restLeft}s
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                className="text-xs font-bold text-primary px-2"
                onClick={() => setRestEndsAt((r) => (r ? r + 15000 : r))}
              >
                +15s
              </button>
              <button type="button" className="text-xs font-bold text-muted-foreground px-2" onClick={() => setRestEndsAt(null)}>
                Skip
              </button>
            </div>
          </div>
        )}
      </header>

      {capped && (
        <div role="status" className="ft-card ft-card-padded !py-3 border-amber-500/40 bg-amber-500/10 space-y-2">
          <p className="text-sm font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 shrink-0" /> Timer stopped after 3 hours
          </p>
          <p className="text-xs text-muted-foreground">
            Looks like this workout was left running. Duration is capped at 3h. Save what you logged or discard it.
          </p>
          <button type="button" className="ft-btn ft-btn--primary ft-btn--sm ft-btn--block" onClick={() => setConfirmFinish(true)}>
            <Check className="h-4 w-4" /> Finish workout
          </button>
        </div>
      )}

      {active.exercises.length === 0 && (
        <div className="ft-card ft-card-padded text-center text-sm text-muted-foreground">
          No exercises in this session. Add one below.
        </div>
      )}

      <div className="space-y-3">
        {active.exercises.map((ex, exIndex) => {
          const libEx = libraryById.get(ex.exerciseId);
          const mediaEx = libEx ?? { name: ex.name, focus: ex.focus, mediaUrl: undefined, mediaType: undefined, tips: [] };
          const exDone = ex.sets.filter((s) => s.done).length;
          const complete = exDone === ex.sets.length;
          const open = openIndex === exIndex;
          return (
            <div
              key={`${ex.exerciseId}-${exIndex}`}
              className={cn('ft-card overflow-hidden', complete && 'border-green-500/40', open && 'ring-1 ring-primary/30')}
            >
              <div className="flex items-center gap-3 p-3">
                <HomeExerciseMedia
                  exercise={mediaEx}
                  className={open ? 'h-16 w-16' : 'h-11 w-11'}
                  showBadge
                  onClick={libEx ? () => setPreview(libEx) : undefined}
                />
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => setOpenIndex(open ? -1 : exIndex)}
                  aria-expanded={open}
                >
                  <p className="font-bold text-sm truncate flex items-center gap-1.5">
                    {complete && <Check className="h-4 w-4 text-green-500 shrink-0" />}
                    {ex.name}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {exDone}/{ex.sets.length} sets · {formatHomeTarget(ex.measure, ex.sets[0]?.target ?? 0)}
                    {ex.restSeconds > 0 && ` · rest ${ex.restSeconds}s`}
                  </p>
                </button>
                <div className="flex flex-col shrink-0">
                  <button
                    type="button"
                    className="ft-library-icon-btn"
                    onClick={() => moveExercise(exIndex, exIndex - 1)}
                    disabled={exIndex === 0}
                    aria-label={`Move ${ex.name} up`}
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    className="ft-library-icon-btn"
                    onClick={() => moveExercise(exIndex, exIndex + 1)}
                    disabled={exIndex === active.exercises.length - 1}
                    aria-label={`Move ${ex.name} down`}
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {open && (
                <div className="border-t border-border px-3 pb-3 pt-2 space-y-2">
                  {libEx && libEx.tips.length > 0 && (
                    <p className="text-[11px] text-muted-foreground">💡 {libEx.tips[0]}</p>
                  )}
                  {ex.sets.map((set, setIndex) => (
                    <div
                      key={setIndex}
                      className={cn(
                        'flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border px-2 py-1.5',
                        set.done ? 'border-green-500/40 bg-green-500/5' : 'border-border'
                      )}
                    >
                      <span className="text-xs font-black text-muted-foreground w-10 shrink-0">Set {setIndex + 1}</span>
                      <div className="flex items-center gap-1 min-w-0">
                        <button
                          type="button"
                          className="ft-library-icon-btn"
                          onClick={() => updateSetValue(exIndex, setIndex, set.actual - (ex.measure === 'time' ? 5 : 1))}
                          aria-label="Decrease"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <input
                          type="number"
                          inputMode="numeric"
                          className="ft-input !h-8 !w-16 text-center text-sm font-bold tabular-nums !px-1"
                          value={set.actual}
                          onChange={(e) => updateSetValue(exIndex, setIndex, Number(e.target.value))}
                          aria-label={ex.measure === 'time' ? 'Seconds' : 'Reps'}
                        />
                        <button
                          type="button"
                          className="ft-library-icon-btn"
                          onClick={() => updateSetValue(exIndex, setIndex, set.actual + (ex.measure === 'time' ? 5 : 1))}
                          aria-label="Increase"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <span className="text-xs text-muted-foreground">{ex.measure === 'time' ? 'sec' : 'reps'}</span>
                      </div>
                      <div className="ml-auto flex items-center gap-1 shrink-0">
                      {ex.measure === 'time' && renderTimedControls(ex, exIndex, setIndex)}
                      <button
                        type="button"
                        className={cn(
                          'ft-btn ft-btn--sm shrink-0 inline-flex items-center gap-1',
                          set.done ? 'ft-btn--secondary text-green-600' : 'ft-btn--primary'
                        )}
                        onClick={() => {
                          if (setTimer?.exIndex === exIndex && setTimer.setIndex === setIndex) setSetTimer(null);
                          markSet(exIndex, setIndex, !set.done);
                        }}
                        aria-label={set.done ? `Undo set ${setIndex + 1}` : `Complete set ${setIndex + 1}`}
                      >
                        <Check className="h-3.5 w-3.5" />
                        {set.done ? 'Done' : 'Log'}
                      </button>
                      {ex.sets.length > 1 && !set.done && (
                        <button
                          type="button"
                          className="ft-library-icon-btn ft-library-icon-btn--danger"
                          onClick={() => removeSet(exIndex, setIndex)}
                          aria-label={`Remove set ${setIndex + 1}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                      </div>
                    </div>
                  ))}
                  <div className="flex justify-between pt-1">
                    <button type="button" className="text-xs font-bold text-primary inline-flex items-center gap-1" onClick={() => addSet(exIndex)}>
                      <Plus className="h-3.5 w-3.5" /> Add set
                    </button>
                    <button
                      type="button"
                      className="text-xs font-bold text-red-500 inline-flex items-center gap-1"
                      onClick={() => removeExercise(exIndex)}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Remove exercise
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {adding ? (
        <div className="ft-card ft-card-padded space-y-2">
          <div className="flex items-center gap-2">
            <input
              className="ft-input flex-1"
              placeholder="Search home exercises…"
              value={addQuery}
              onChange={(e) => setAddQuery(e.target.value)}
              autoFocus
            />
            <button type="button" className="ft-btn ft-btn--ghost ft-btn--sm" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
          <div className="max-h-72 overflow-y-auto space-y-1">
            {addCandidates.map((e) => (
              <button
                key={e.id}
                type="button"
                className="w-full flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted/60 text-left"
                onClick={() => addExercise(e)}
              >
                <HomeExerciseMedia exercise={e} className="h-9 w-9" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold truncate">{e.name}</span>
                  <span className="block text-[11px] text-muted-foreground">{e.focus}</span>
                </span>
                <Plus className="h-4 w-4 text-primary" />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <button type="button" className="ft-btn ft-btn--secondary ft-btn--block inline-flex items-center justify-center gap-1.5" onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" /> Add exercise
        </button>
      )}

      <div className="ft-action-bar">
        <button
          type="button"
          className="ft-btn ft-btn--primary ft-btn--lg ft-btn--block"
          onClick={() => setConfirmFinish(true)}
        >
          <Check className="h-5 w-5" />
          Finish workout ({done}/{total})
        </button>
      </div>

      {confirmFinish && (
        <div
          className="ft-overlay !items-end sm:!items-center !p-0 sm:!p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmFinish(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-finish-title"
            className="ft-modal w-full sm:max-w-md !rounded-b-none sm:!rounded-2xl max-h-[92dvh] overflow-y-auto space-y-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id="home-finish-title" className="ft-title-lg">Finish workout?</h2>
                <p className="text-xs text-muted-foreground mt-0.5 truncate">
                  {active.title} · started {startedLabel}
                </p>
              </div>
              <button
                type="button"
                className="ft-library-icon-btn shrink-0"
                onClick={() => setConfirmFinish(false)}
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {[
                { label: 'Time', value: formatDuration(elapsed) },
                { label: 'Sets', value: `${done}/${total}` },
                { label: doneSeconds > 0 && doneReps === 0 ? 'Timed' : 'Reps', value: doneSeconds > 0 && doneReps === 0 ? formatDuration(doneSeconds) : String(doneReps) },
              ].map((m) => (
                <div key={m.label} className="rounded-xl bg-muted/50 px-2 py-2 text-center min-w-0">
                  <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{m.label}</p>
                  <p className="text-base font-black tabular-nums truncate">{m.value}</p>
                </div>
              ))}
            </div>

            {done === 0 ? (
              <p className="text-sm rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300 px-3 py-2">
                No sets logged yet. Log at least one set to save, or discard this workout.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                {done} completed set{done === 1 ? '' : 's'} will be saved to your history.
                {done < total && ` ${total - done} unlogged set${total - done === 1 ? '' : 's'} will be skipped.`}
              </p>
            )}

            <textarea
              className="ft-textarea min-h-[60px] w-full"
              placeholder="How did it feel? (optional)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={300}
            />

            <div className="space-y-2">
              <button
                type="button"
                className="ft-btn ft-btn--primary ft-btn--lg ft-btn--block"
                disabled={done === 0}
                onClick={() => onFinish(notes)}
              >
                <Save className="h-5 w-5" /> Save workout
              </button>
              <button
                type="button"
                className="ft-btn ft-btn--secondary ft-btn--block"
                onClick={() => setConfirmFinish(false)}
              >
                <ArrowLeft className="h-4 w-4" /> Keep going
              </button>
              <div className="pt-2 border-t border-border">
                <button
                  type="button"
                  className="ft-btn ft-btn--ghost ft-btn--block !text-red-500 hover:!bg-red-500/10"
                  onClick={() => {
                    if (window.confirm('Discard this workout? Nothing will be saved.')) onDiscard();
                  }}
                >
                  <Trash2 className="h-4 w-4" /> Discard workout
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <HomeMediaPreview exercise={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
