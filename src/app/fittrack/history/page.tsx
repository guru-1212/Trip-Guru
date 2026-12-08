'use client';

import { useState, useMemo } from 'react';
import dayjs from 'dayjs';
import { History, Share2, Timer, TrendingUp, Dumbbell, Filter, Target as TargetIcon, House, Clock, ChevronDown, Trash2 } from 'lucide-react';
import { PageTransition } from '@/components/workout/PageTransition';
import { useWorkoutStore } from '@/workout/WorkoutContext';
import { formatDuration, formatWeight, toSubVariationLabel } from '@/workout/utils';
import { MUSCLE_GROUPS } from '@/workout/constants';
import { formatAttemptSets } from '@/workout/targets';
import toast from 'react-hot-toast';
import { WorkoutSession } from '@/workout/types';
import { useHomeWorkouts } from '@/hooks/useHomeWorkouts';
import { HomeSessionCard } from '@/components/home/HomeWorkoutHistoryList';
import { buildDayHistory, formatDayLabel, type HistoryKind } from '@/workout/dayHistory';
import { formatHomeTarget } from '@/workout/homeWorkout';
import { cn } from '@/lib/utils';

const DAYS_PAGE = 30;
const KIND_OPTIONS: { id: HistoryKind; label: string; icon: typeof Dumbbell | null }[] = [
  { id: 'all', label: 'All', icon: null },
  { id: 'gym', label: 'Gym', icon: Dumbbell },
  { id: 'home', label: 'Home', icon: House },
];

const MUSCLE_FILTERS = ['All', ...MUSCLE_GROUPS];

export default function HistoryPage() {
  const { workouts, profile, hydrated, targets, targetAttempts, deleteWorkout } = useWorkoutStore();
  const { sessions: homeSessions, uid: currentUid, deleteSession: deleteHomeSession } = useHomeWorkouts();
  const [muscleFilter, setMuscleFilter] = useState('All');
  const [kind, setKind] = useState<HistoryKind>('all');
  const [daysShown, setDaysShown] = useState(DAYS_PAGE);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // One entry per day: that day's gym + home sessions together, with totals.
  const days = useMemo(
    () => buildDayHistory(workouts, homeSessions, { kind, muscle: muscleFilter }),
    [workouts, homeSessions, kind, muscleFilter]
  );
  const visibleDays = days.slice(0, daysShown);

  // Target attempts index by the session they were performed in.
  const attemptsBySession = useMemo(() => {
    const map = new Map<string, typeof targetAttempts>();
    for (const a of targetAttempts) {
      if (!a.sessionId) continue;
      const list = map.get(a.sessionId);
      if (list) list.push(a);
      else map.set(a.sessionId, [a]);
    }
    return map;
  }, [targetAttempts]);

  const generateShareText = (workout: WorkoutSession) => {
    const unit = profile.prefs.unit;
    let text = `${workout.splitName} - ${dayjs(workout.date).format('MMM D, YYYY')}\n`;
    text += `Duration: ${formatDuration(workout.duration)} | Volume: ${formatWeight(workout.totalVolume, unit)}\n`;
    text += `--------------------------------\n`;

    workout.exercises.forEach((ex, idx) => {
      text += `${idx + 1}) ${ex.name}\n`;
      text += `   ${toSubVariationLabel(0)}) ${ex.variation}\n`;
      const doneSets = ex.sets.filter(s => s.done);
      doneSets.forEach((set, sIdx) => {
        text += `      Set ${sIdx + 1}: ${formatWeight(set.weight, unit)} × ${set.reps}\n`;
      });
    });

    text += `\nShared via Athlete OS`;
    return text;
  };

  const handleShare = async (workout: WorkoutSession) => {
    const text = generateShareText(workout);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(workout.id);
      toast.success("Workout data copied to clipboard");
      setTimeout(() => setCopiedId(null), 2000);
    } catch (err) {
      toast.error("Failed to copy");
    }
  };

  const handleShareThisWeek = async () => {
    // Current week boundaries
    const startOfWeek = dayjs().startOf('week'); 
    const endOfWeek = dayjs().endOf('week');
    
    const thisWeekWorkouts = workouts.filter(w => {
      const d = dayjs(w.date);
      return d.valueOf() >= startOfWeek.valueOf() && d.valueOf() <= endOfWeek.valueOf();
    }).sort((a, b) => dayjs(a.date).valueOf() - dayjs(b.date).valueOf());

    const thisWeekHome = homeSessions
      .filter((h) => {
        const d = dayjs(h.date);
        return d.valueOf() >= startOfWeek.valueOf() && d.valueOf() <= endOfWeek.valueOf();
      })
      .sort((a, b) => a.completedAt - b.completedAt);

    if (thisWeekWorkouts.length === 0 && thisWeekHome.length === 0) {
      toast.error("No workouts found for this week yet.");
      return;
    }

    const unit = profile.prefs.unit;
    let text = `🏋️ This Week's Workout Summary (${startOfWeek.format('MMM D')} - ${endOfWeek.format('MMM D')})\n\n`;

    thisWeekWorkouts.forEach(workout => {
      text += `📅 ${workout.splitName} - ${dayjs(workout.date).format('dddd, MMM D')}\n`;
      text += `⏱️ ${formatDuration(workout.duration)} | ⚖️ ${formatWeight(workout.totalVolume, unit)} Vol\n`;
      
      workout.exercises.forEach((ex, idx) => {
        const doneSets = ex.sets.filter(s => s.done);
        if (doneSets.length === 0) return;
        text += `  ${idx + 1}. ${ex.name} ${ex.variation !== 'Standard' ? `(${ex.variation})` : ''}\n`;
        doneSets.forEach((set, sIdx) => {
          text += `     Set ${sIdx + 1}: ${formatWeight(set.weight, unit)} × ${set.reps}\n`;
        });
      });
      text += `\n`;
    });

    thisWeekHome.forEach((h) => {
      text += `🏠 ${h.title} - ${dayjs(h.date).format('dddd, MMM D')}\n`;
      text += `⏱️ ${formatDuration(h.duration)} | ${h.totalSets} sets\n`;
      h.exercises.forEach((ex, idx) => {
        text += `  ${idx + 1}. ${ex.name}: ${ex.sets.map((set) => formatHomeTarget(ex.measure, set.actual)).join(', ')}\n`;
      });
      text += `\n`;
    });

    text += `Shared via Athlete OS`;
    
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Weekly summary copied to clipboard!");
    } catch (err) {
      toast.error("Failed to copy weekly summary");
    }
  };

  if (!hydrated) return <div className="text-muted-foreground p-6">Loading...</div>;

  const unit = profile.prefs.unit;

  const renderGymCard = (workout: WorkoutSession) => {
    const end = workout.completedAt;
    const start = end ? end - (workout.duration || 0) * 1000 : undefined;
    return (
      <div key={workout.id} className="ft-card p-3 sm:p-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Dumbbell className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-bold text-sm sm:text-base text-foreground truncate">{workout.splitName}</h3>
            <div className="flex items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground mt-0.5 flex-wrap">
              <span className="inline-flex items-center gap-1">
                <Timer className="h-3 w-3" />
                {formatDuration(workout.duration)}
              </span>
              {start && end && (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Clock className="h-3 w-3" />
                  {dayjs(start).format('h:mm A')} – {dayjs(end).format('h:mm A')}
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                <TrendingUp className="h-3 w-3" />
                {formatWeight(workout.totalVolume, unit)} vol
              </span>
            </div>
          </div>
          <button
            onClick={() => handleShare(workout)}
            className={`ft-btn ft-btn--sm shrink-0 !px-2.5 ${copiedId === workout.id ? 'ft-btn--primary' : 'ft-btn--secondary'}`}
            aria-label="Copy workout"
          >
            <Share2 className="h-4 w-4" />
            <span className="hidden sm:inline">{copiedId === workout.id ? 'Copied!' : 'Share'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (window.confirm(`Delete the ${workout.splitName} workout of ${dayjs(workout.date).format('D MMM YYYY')}? This cannot be undone.`)) {
                deleteWorkout(workout.id);
              }
            }}
            className="ft-btn ft-btn--ghost ft-btn--sm shrink-0 !px-2.5 text-destructive"
            aria-label="Delete workout"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>

        {/* Target work is logged separately from the session; join on
            sessionId so it still shows up in the day's record. */}
        {(attemptsBySession.get(workout.id) ?? []).map((attempt) => {
          const target = targets.find((t) => t.id === attempt.targetId);
          if (!target) return null;
          return (
            <div
              key={attempt.id}
              className="flex items-center gap-2 text-sm bg-primary/10 border border-primary/20 px-3 py-2 rounded-lg min-w-0"
            >
              <TargetIcon className="h-4 w-4 text-primary shrink-0" />
              <span className="font-medium truncate">{target.name}</span>
              <span className="text-muted-foreground tabular-nums ml-auto shrink-0">
                {formatAttemptSets(attempt, target.unit)}
              </span>
              {attempt.isPR && <span className="ft-badge ft-badge--warning">PR</span>}
            </div>
          );
        })}

        <div className="space-y-2">
          {workout.exercises.map((ex, idx) => {
            const doneSets = ex.sets.filter(s => s.done);
            if (doneSets.length === 0) return null;
            return (
              <div key={`${ex.exerciseId}-${idx}`} className="bg-muted/30 p-2.5 sm:p-3 rounded-lg">
                <div className="flex justify-between items-start gap-2 mb-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-sm truncate">{ex.name}</p>
                    <p className="text-xs text-primary font-medium truncate">{ex.variation}</p>
                  </div>
                  <span className="text-xs font-medium text-muted-foreground tabular-nums shrink-0">
                    {doneSets.length} sets
                  </span>
                </div>
                <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {doneSets.map((set, sIdx) => (
                    <div key={sIdx} className="text-xs flex items-center justify-between gap-2 bg-background border border-border px-2 py-1 rounded min-w-0">
                      <span className="text-muted-foreground shrink-0">Set {sIdx + 1}</span>
                      <span className="font-semibold tabular-nums truncate">{formatWeight(set.weight, unit)} × {set.reps}</span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    );
  };

  const today = dayjs().format('YYYY-MM-DD');

  return (
    <PageTransition>
      <div className="space-y-5 pb-24">
        <header className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="ft-title text-2xl font-bold flex items-center gap-2">
                <History className="h-6 w-6 text-primary shrink-0" />
                Workout History
              </h1>
              <p className="ft-subtitle mt-1">Every day&apos;s gym and home workouts in one place.</p>
            </div>
            <button
              onClick={handleShareThisWeek}
              className="ft-btn ft-btn--secondary ft-btn--sm shrink-0 !px-2.5 sm:!px-3.5"
              aria-label="Share this week"
            >
              <Share2 className="h-4 w-4" />
              <span className="hidden min-[400px]:inline">This week</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Workout type" className="inline-flex rounded-xl border border-border bg-muted/40 p-1 gap-1">
              {KIND_OPTIONS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={kind === id}
                  onClick={() => {
                    setKind(id);
                    setDaysShown(DAYS_PAGE);
                  }}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors',
                    kind === id ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {Icon && <Icon className="h-3.5 w-3.5" />}
                  {label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 min-w-0 flex-1 sm:flex-none">
              <Filter className="h-4 w-4 text-muted-foreground shrink-0" />
              <span className="sr-only">Muscle</span>
              <select
                className="ft-input text-sm py-1.5 h-auto w-full sm:w-auto sm:min-w-[140px] min-w-0"
                value={muscleFilter}
                onChange={(e) => {
                  setMuscleFilter(e.target.value);
                  setDaysShown(DAYS_PAGE);
                }}
              >
                {MUSCLE_FILTERS.map(m => (
                  <option key={m} value={m}>{m === 'All' ? 'All muscles' : m}</option>
                ))}
              </select>
            </label>
          </div>
        </header>

        {days.length === 0 ? (
          <div className="ft-card ft-card-padded text-center py-12">
            {kind === 'home' ? (
              <House className="h-12 w-12 text-muted-foreground/30 mx-auto mb-3" />
            ) : (
              <Dumbbell className="h-12 w-12 text-muted-foreground/30 mx-auto mb-3" />
            )}
            <h3 className="text-lg font-semibold">No workouts found</h3>
            <p className="text-muted-foreground text-sm mt-1">
              {muscleFilter !== 'All'
                ? `No workouts found targeting ${muscleFilter}.`
                : 'Your completed workouts will appear here, grouped by day.'}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {visibleDays.map((day) => (
              <section key={day.date} className="space-y-2.5" aria-label={formatDayLabel(day.date)}>
                <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1 border-b border-border pb-1.5">
                  <h2 className={cn('text-sm font-black', day.date === today ? 'text-primary' : 'text-foreground')}>
                    {formatDayLabel(day.date)}
                    <span className="ml-2 text-xs font-semibold text-muted-foreground">
                      {dayjs(day.date).format('MMM D, YYYY')}
                    </span>
                  </h2>
                  <p className="text-[11px] font-semibold text-muted-foreground tabular-nums flex flex-wrap gap-x-2">
                    <span>{day.totals.sessions} workout{day.totals.sessions === 1 ? '' : 's'}</span>
                    <span>· {formatDuration(day.totals.seconds)}</span>
                    <span>· {day.totals.sets} sets</span>
                    {day.totals.reps > 0 && <span>· {day.totals.reps} reps</span>}
                    {day.totals.volume > 0 && <span>· {formatWeight(day.totals.volume, unit)}</span>}
                  </p>
                </div>
                {day.gym.map(renderGymCard)}
                {day.home.map((h) => (
                  <HomeSessionCard
                    key={h.id}
                    session={h}
                    currentUid={currentUid}
                    onDelete={(id) => void deleteHomeSession(id)}
                  />
                ))}
              </section>
            ))}
            {days.length > daysShown && (
              <button
                type="button"
                className="ft-btn ft-btn--secondary ft-btn--block"
                onClick={() => setDaysShown((n) => n + DAYS_PAGE)}
              >
                <ChevronDown className="h-4 w-4" /> Show older days ({days.length - daysShown} more)
              </button>
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
