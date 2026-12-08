'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Bot } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useWorkoutStore } from '@/workout/WorkoutContext';
import { AskAiChat } from '@/components/ai/AskAiChat';

/**
 * Floating Ask AI button on every FitTrack page. Opens the chat as a bottom sheet on
 * phones and as a side panel on desktop. Hidden on the full Ask AI page itself, so only
 * one chat is mounted at a time.
 */
export function AskAiLauncher() {
  const pathname = usePathname();
  const { activeWorkout } = useWorkoutStore();
  const [open, setOpen] = useState(false);
  const onAskAiPage = pathname === '/fittrack/ask-ai';
  // The diet page has its own floating "+" button in the same corner on phones.
  const raise = Boolean(activeWorkout) || pathname === '/fittrack/diet';

  // Close when navigating (e.g. "open full screen") and lock page scroll while the sheet is open.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (onAskAiPage) return null;

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Ask AI"
          title="Ask AI"
          className={cn(
            'fixed right-4 z-[90] flex h-14 w-14 items-center justify-center rounded-full',
            'bg-primary text-primary-foreground shadow-lg shadow-primary/30 ring-4 ring-background/60',
            'transition-transform active:scale-95 lg:bottom-6 lg:right-6',
            // Sit above the mobile bottom nav; higher still where another floating control sits there.
            raise ? 'bottom-[10.5rem]' : 'bottom-[6.25rem]'
          )}
        >
          <Bot className="h-6 w-6" />
        </button>
      )}

      {open && (
        <div className="fixed inset-0 z-[110]" role="dialog" aria-modal="true" aria-label="Ask AI">
          <button
            type="button"
            className="absolute inset-0 bg-black/40 backdrop-blur-[2px]"
            aria-label="Close Ask AI"
            onClick={() => setOpen(false)}
          />
          <div
            className={cn(
              'absolute flex flex-col overflow-hidden bg-background text-foreground shadow-2xl border border-border',
              // Phone: bottom sheet. Desktop: panel in the bottom-right corner.
              'inset-x-0 bottom-0 h-[88dvh] rounded-t-3xl',
              'lg:inset-x-auto lg:right-6 lg:bottom-6 lg:h-[min(680px,calc(100vh-3rem))] lg:w-[420px] lg:rounded-3xl'
            )}
          >
            <div className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-muted lg:hidden" aria-hidden />
            <div className="min-h-0 flex-1">
              <AskAiChat variant="panel" onClose={() => setOpen(false)} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
