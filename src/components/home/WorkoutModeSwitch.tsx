'use client';

import Link from 'next/link';
import { Dumbbell, House } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Segmented "Gym | Home" switch shown at the top of both workout pages. */
export function WorkoutModeSwitch({ active, className }: { active: 'gym' | 'home'; className?: string }) {
  const items = [
    { id: 'gym' as const, href: '/fittrack/workout', label: 'Gym workout', icon: Dumbbell },
    { id: 'home' as const, href: '/fittrack/home-workout', label: 'Home workout', icon: House },
  ];
  return (
    <div
      role="tablist"
      aria-label="Workout type"
      className={cn('inline-flex rounded-xl border border-border bg-muted/40 p-1 gap-1', className)}
    >
      {items.map(({ id, href, label, icon: Icon }) => {
        const isActive = active === id;
        return (
          <Link
            key={id}
            href={href}
            role="tab"
            aria-selected={isActive}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors',
              isActive
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-background'
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </Link>
        );
      })}
    </div>
  );
}
