'use client';

import { useEffect, useState } from 'react';
import { PersonStanding } from 'lucide-react';
import { HOME_FOCUS_COLORS, type HomeExercise } from '@/workout/homeWorkout';
import { cn } from '@/lib/utils';

interface HomeExerciseMediaProps {
  exercise: Pick<HomeExercise, 'name' | 'focus' | 'mediaUrl' | 'mediaType'>;
  className?: string;
  /** Show a small "GIF" tag on animated media. */
  showBadge?: boolean;
  onClick?: () => void;
}

/** GIF / image for a home exercise, or a coloured placeholder when none is set. */
export function HomeExerciseMedia({ exercise, className, showBadge, onClick }: HomeExerciseMediaProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [exercise.mediaUrl]);

  const color = HOME_FOCUS_COLORS[exercise.focus] ?? 'hsl(var(--primary))';
  const hasMedia = !!exercise.mediaUrl && !failed;
  const Wrapper = onClick ? 'button' : 'div';

  return (
    <Wrapper
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'relative shrink-0 overflow-hidden rounded-lg border border-border bg-muted/40 flex items-center justify-center',
        onClick && 'cursor-zoom-in',
        className
      )}
      style={hasMedia ? undefined : { backgroundColor: `${color}18`, color }}
      aria-label={onClick ? `Preview ${exercise.name}` : undefined}
    >
      {hasMedia ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={exercise.mediaUrl}
          alt={exercise.name}
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <PersonStanding className="h-1/2 w-1/2 opacity-80" />
      )}
      {showBadge && hasMedia && exercise.mediaType === 'gif' && (
        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 text-[8px] font-black text-white">
          GIF
        </span>
      )}
    </Wrapper>
  );
}

interface HomeMediaPreviewProps {
  exercise: Pick<HomeExercise, 'name' | 'focus' | 'mediaUrl' | 'mediaType' | 'tips'> | null;
  onClose: () => void;
}

/** Full-screen preview; GIFs play here at full size. */
export function HomeMediaPreview({ exercise, onClose }: HomeMediaPreviewProps) {
  useEffect(() => {
    if (!exercise) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exercise, onClose]);

  if (!exercise) return null;
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <button
        type="button"
        aria-label="Close preview"
        className="absolute inset-0 bg-black/90 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="relative z-10 w-full max-w-lg max-h-full overflow-y-auto flex flex-col items-center gap-3 py-2">
        {exercise.mediaUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={exercise.mediaUrl}
            alt={exercise.name}
            className="max-w-full max-h-[55dvh] object-contain rounded-xl shadow-2xl bg-white"
          />
        ) : (
          <HomeExerciseMedia exercise={exercise} className="h-40 w-40 min-[400px]:h-48 min-[400px]:w-48" />
        )}
        <p className="text-base font-bold text-white text-center">{exercise.name}</p>
        {exercise.tips.length > 0 && (
          <ul className="text-sm text-white/80 space-y-1 list-disc pl-5 max-w-md">
            {exercise.tips.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        )}
        <button type="button" className="ft-btn ft-btn--secondary ft-btn--sm" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
