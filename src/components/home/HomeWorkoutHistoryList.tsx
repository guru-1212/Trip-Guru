'use client';

import { useMemo, useState } from 'react';
import dayjs from 'dayjs';
import toast from 'react-hot-toast';
import { Clock, Copy, House, Trash2, User } from 'lucide-react';
import {
  HOME_FOCUS_COLORS,
  formatHomeSessionShareText,
  formatHomeTarget,
  groupHomeSessionsByDate,
  type HomeWorkoutSession,
} from '@/workout/homeWorkout';
import { formatDuration } from '@/workout/utils';
import { formatDayLabel } from '@/workout/dayHistory';
import { cn } from '@/lib/utils';

interface HomeWorkoutHistoryListProps {
  sessions: HomeWorkoutSession[];
  currentUid: string | null;
  onDelete: (id: string) => void;
  /** Limit to N days (newest first). */
  maxDays?: number;
  emptyText?: string;
}

export function HomeWorkoutHistoryList({
  sessions,
  currentUid,
  onDelete,
  maxDays,
  emptyText = 'No home workouts logged yet. Finish one and it shows up here.',
}: HomeWorkoutHistoryListProps) {
  const groups = useMemo(() => {
    const all = groupHomeSessionsByDate(sessions);
    return maxDays ? all.slice(0, maxDays) : all;
  }, [sessions, maxDays]);
  const today = dayjs().format('YYYY-MM-DD');

  if (groups.length === 0) {
    return <div className="ft-card ft-card-padded text-center text-sm text-muted-foreground">{emptyText}</div>;
  }

  return (
    <div className="space-y-5">
      {groups.map(({ date, sessions: list }) => {
        const seconds = list.reduce((n, s) => n + (s.duration || 0), 0);
        return (
          <section key={date} className="space-y-2">
            <h3 className="flex items-baseline justify-between gap-2 text-[11px] font-black uppercase tracking-widest text-muted-foreground">
              <span>{formatDayLabel(date)}</span>
              <span className="normal-case tracking-normal font-semibold tabular-nums">
                {list.length} workout{list.length === 1 ? '' : 's'} · {formatDuration(seconds)}
              </span>
            </h3>
            {list.map((s) => (
              <HomeSessionCard
                key={s.id}
                session={s}
                currentUid={currentUid}
                onDelete={onDelete}
                highlight={date === today}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}

/** One completed home session; tap to expand sets, copy or delete. */
export function HomeSessionCard({
  session: s,
  currentUid,
  onDelete,
  highlight,
}: {
  session: HomeWorkoutSession;
  currentUid: string | null;
  onDelete: (id: string) => void;
  highlight?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const byOther = s.loggedByUid && currentUid && s.loggedByUid !== currentUid;
  const focusCounts = new Map<string, number>();
  s.exercises.forEach((e) => focusCounts.set(e.focus, (focusCounts.get(e.focus) ?? 0) + 1));

  const share = async () => {
    try {
      await navigator.clipboard.writeText(formatHomeSessionShareText(s));
      toast.success('Workout copied to clipboard');
    } catch {
      toast.error('Failed to copy');
    }
  };

  return (
    <div className={cn('ft-card overflow-hidden', highlight && 'border-primary/30')}>
      <button
        type="button"
        className="w-full text-left p-4 flex items-start gap-3"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <House className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-bold text-sm truncate">{s.title}</p>
          <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {formatDuration(s.duration)}
            </span>
            <span className="tabular-nums">
              {s.startedAt ? `${dayjs(s.startedAt).format('h:mm A')} – ` : ''}
              {dayjs(s.completedAt).format('h:mm A')}
            </span>
            <span>
              {s.exercises.length} exercise{s.exercises.length === 1 ? '' : 's'} · {s.totalSets} sets
            </span>
            {s.totalReps > 0 && <span>{s.totalReps} reps</span>}
            {s.totalSeconds > 0 && <span>{formatHomeTarget('time', s.totalSeconds)} timed</span>}
          </p>
          <div className="flex flex-wrap gap-1 mt-1.5">
            {Array.from(focusCounts.keys()).map((f) => (
              <span
                key={f}
                className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: `${HOME_FOCUS_COLORS[f as keyof typeof HOME_FOCUS_COLORS] ?? '#888'}20`,
                  color: HOME_FOCUS_COLORS[f as keyof typeof HOME_FOCUS_COLORS],
                }}
              >
                {f}
              </span>
            ))}
            {byOther && s.loggedByName && (
              <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground inline-flex items-center gap-1">
                <User className="h-2.5 w-2.5" /> {s.loggedByName}
              </span>
            )}
          </div>
        </div>
      </button>
      {open && (
        <div className="border-t border-border px-4 py-3 space-y-2">
          <ol className="space-y-1.5">
            {s.exercises.map((ex, i) => (
              <li key={`${ex.exerciseId}-${i}`} className="text-sm flex gap-2">
                <span className="text-muted-foreground tabular-nums w-5 shrink-0">{i + 1})</span>
                <span className="min-w-0">
                  <span className="font-semibold">{ex.name}</span>
                  <span className="text-muted-foreground">
                    {' '}
                    — {ex.sets.map((set) => formatHomeTarget(ex.measure, set.actual)).join(', ')}
                  </span>
                </span>
              </li>
            ))}
          </ol>
          {s.notes && <p className="text-xs text-muted-foreground italic">“{s.notes}”</p>}
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              className="ft-btn ft-btn--secondary ft-btn--sm inline-flex items-center gap-1.5"
              onClick={() => void share()}
            >
              <Copy className="h-3.5 w-3.5" /> Copy
            </button>
            <button
              type="button"
              className="ft-btn ft-btn--ghost ft-btn--sm inline-flex items-center gap-1.5 text-red-500"
              onClick={() => {
                if (window.confirm('Delete this home workout from history?')) onDelete(s.id);
              }}
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
