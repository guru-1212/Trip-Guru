'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MUSCLE_GROUPS, MUSCLE_COLORS } from '@/workout/constants';
import { HOME_FOCUS_ORDER, HOME_MEDIA_ACCEPT, validateHomeMediaFile, type HomeExercise, type HomeMeasure } from '@/workout/homeWorkout';
import type { Difficulty, MuscleGroup } from '@/workout/types';
import type { HomeExerciseInput } from '@/hooks/useHomeWorkouts';
import { cn } from '@/lib/utils';

interface HomeExerciseFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Exercise to edit; null to add a new one. */
  exercise: HomeExercise | null;
  onSubmit: (input: HomeExerciseInput, mediaFile: File | null) => Promise<void>;
}

const LEVELS: Difficulty[] = ['Beginner', 'Intermediate', 'Advanced'];

function emptyInput(): HomeExerciseInput {
  return {
    name: '',
    focus: 'Full Body',
    muscles: [],
    measure: 'reps',
    defaultSets: 3,
    defaultReps: 12,
    defaultSeconds: 30,
    restSeconds: 30,
    level: 'Beginner',
    tips: [],
  };
}

function toInput(ex: HomeExercise): HomeExerciseInput {
  return {
    name: ex.name,
    focus: ex.focus,
    muscles: ex.muscles,
    measure: ex.measure,
    defaultSets: ex.defaultSets,
    defaultReps: ex.defaultReps || 12,
    defaultSeconds: ex.defaultSeconds || 30,
    restSeconds: ex.restSeconds,
    level: ex.level,
    tips: ex.tips,
  };
}

function NumberField({
  label,
  value,
  min,
  max,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block space-y-1">
      <span className="ft-label">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          className="ft-input min-w-0 w-full"
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {suffix && <span className="text-xs text-muted-foreground shrink-0">{suffix}</span>}
      </div>
    </label>
  );
}

export function HomeExerciseFormDialog({ open, onOpenChange, exercise, onSubmit }: HomeExerciseFormDialogProps) {
  const [input, setInput] = useState<HomeExerciseInput>(emptyInput);
  const [tipsText, setTipsText] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const next = exercise ? toInput(exercise) : emptyInput();
    setInput(next);
    setTipsText(next.tips.join('\n'));
    setMediaFile(null);
    setSaving(false);
  }, [open, exercise]);

  const patch = (p: Partial<HomeExerciseInput>) => setInput((prev) => ({ ...prev, ...p }));

  const toggleMuscle = (m: MuscleGroup) =>
    patch({ muscles: input.muscles.includes(m) ? input.muscles.filter((x) => x !== m) : [...input.muscles, m] });

  const submit = async () => {
    const name = input.name.trim();
    if (!name) {
      toast.error('Give the exercise a name');
      return;
    }
    if (input.defaultSets < 1 || input.defaultSets > 20) {
      toast.error('Sets must be between 1 and 20');
      return;
    }
    if (input.measure === 'reps' && (input.defaultReps < 1 || input.defaultReps > 1000)) {
      toast.error('Reps must be between 1 and 1000');
      return;
    }
    if (input.measure === 'time' && (input.defaultSeconds < 5 || input.defaultSeconds > 3600)) {
      toast.error('Time must be between 5 seconds and 60 minutes');
      return;
    }
    if (input.restSeconds < 0 || input.restSeconds > 600) {
      toast.error('Rest must be between 0 and 600 seconds');
      return;
    }
    setSaving(true);
    try {
      await onSubmit(
        {
          ...input,
          name,
          defaultSets: Math.round(input.defaultSets),
          defaultReps: input.measure === 'reps' ? Math.round(input.defaultReps) : 0,
          defaultSeconds: input.measure === 'time' ? Math.round(input.defaultSeconds) : 0,
          restSeconds: Math.round(input.restSeconds),
          tips: tipsText
            .split('\n')
            .map((t) => t.trim())
            .filter(Boolean),
        },
        mediaFile
      );
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="w-[calc(100%-1.5rem)] sm:max-w-[520px] rounded-2xl max-[400px]:p-4 max-h-[90dvh]">
        <DialogHeader>
          <DialogTitle className="text-xl font-black tracking-tight">
            {exercise ? `Edit ${exercise.name}` : 'Add home exercise'}
          </DialogTitle>
          <DialogDescription>
            Bodyweight only — no dumbbells, bars or machines. {exercise?.builtIn && 'Changes apply to your account; you can restore the defaults any time.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <label className="block space-y-1">
            <span className="ft-label">Name</span>
            <input
              className="ft-input"
              placeholder="e.g. Spiderman Push-Up"
              value={input.name}
              maxLength={60}
              onChange={(e) => patch({ name: e.target.value })}
              autoFocus
            />
          </label>

          <div className="space-y-1">
            <span className="ft-label">Focus</span>
            <div className="flex flex-wrap gap-2">
              {HOME_FOCUS_ORDER.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={cn('ft-chip !py-1.5 !text-xs', input.focus === f && 'ft-chip--active')}
                  onClick={() => patch({ focus: f })}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <span className="ft-label">Muscles worked</span>
            <div className="flex flex-wrap gap-2">
              {MUSCLE_GROUPS.map((m) => {
                const active = input.muscles.includes(m as MuscleGroup);
                const color = MUSCLE_COLORS[m];
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => toggleMuscle(m as MuscleGroup)}
                    className={cn(
                      'text-xs px-3 py-1.5 rounded-full border font-semibold transition-colors',
                      active ? 'text-white border-transparent' : 'border-border text-muted-foreground'
                    )}
                    style={active ? { backgroundColor: color, borderColor: color } : undefined}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <span className="ft-label">Counted by</span>
            <div className="flex flex-wrap gap-2">
              {(['reps', 'time'] as HomeMeasure[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={cn('ft-chip !py-1.5 !text-xs', input.measure === m && 'ft-chip--active')}
                  onClick={() => patch({ measure: m })}
                >
                  {m === 'reps' ? 'Reps' : 'Time (hold / interval)'}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 min-[400px]:gap-3">
            <NumberField label="Sets" value={input.defaultSets} min={1} max={20} onChange={(v) => patch({ defaultSets: v })} />
            {input.measure === 'reps' ? (
              <NumberField label="Reps" value={input.defaultReps} min={1} max={1000} onChange={(v) => patch({ defaultReps: v })} />
            ) : (
              <NumberField label="Time" value={input.defaultSeconds} min={5} max={3600} suffix="s" onChange={(v) => patch({ defaultSeconds: v })} />
            )}
            <NumberField label="Rest" value={input.restSeconds} min={0} max={600} suffix="s" onChange={(v) => patch({ restSeconds: v })} />
          </div>

          <div className="space-y-1">
            <span className="ft-label">Level</span>
            <div className="flex flex-wrap gap-2">
              {LEVELS.map((l) => (
                <button
                  key={l}
                  type="button"
                  className={cn('ft-chip !py-1.5 !text-xs', input.level === l && 'ft-chip--active')}
                  onClick={() => patch({ level: l })}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <label className="block space-y-1">
            <span className="ft-label">Form tips (one per line, optional)</span>
            <textarea
              className="ft-textarea min-h-[72px]"
              value={tipsText}
              onChange={(e) => setTipsText(e.target.value)}
              placeholder={'Keep your back straight\nBreathe out on the way up'}
            />
          </label>

          {!exercise && (
            <label className="block space-y-1">
              <span className="ft-label">GIF or image (optional)</span>
              <input
                type="file"
                accept={HOME_MEDIA_ACCEPT}
                className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-primary/10 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-primary"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  if (file) {
                    const err = validateHomeMediaFile(file);
                    if (err) {
                      toast.error(err);
                      e.target.value = '';
                      return;
                    }
                  }
                  setMediaFile(file);
                }}
              />
              <span className="text-[11px] text-muted-foreground">
                Animated GIFs are kept as-is so they play in the library and during the workout. Max 10 MB.
              </span>
            </label>
          )}
        </div>

        <DialogFooter className="gap-2">
          <button type="button" className="ft-btn ft-btn--secondary" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="ft-btn ft-btn--primary" onClick={() => void submit()} disabled={saving}>
            {saving ? 'Saving…' : exercise ? 'Save changes' : 'Add exercise'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
