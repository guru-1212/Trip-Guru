'use client';

import { Toaster } from 'react-hot-toast';
import { ProtectedRoute } from '@/components/common/ProtectedRoute';
import { LoadingSpinner } from '@/components/common/LoadingSpinner';
import { WorkoutProvider, useWorkoutStore } from '@/workout/WorkoutContext';
import { WorkoutSidebar } from '@/components/workout/WorkoutSidebar';
import { WorkoutBottomNav } from '@/components/workout/WorkoutBottomNav';
import { GlobalRestTimer } from '@/components/workout/GlobalRestTimer';
import { GlobalWorkoutTimer } from '@/components/workout/GlobalWorkoutTimer';
import { FitTrackNavbar } from '@/components/workout/FitTrackNavbar';
import { FitTrackSharedBanner } from '@/components/workout/FitTrackSharedBanner';
import { FitTrackCelebrationProvider } from '@/components/fittrack/FitTrackCelebrationProvider';
import { WeeklyWeighInPopup } from '@/components/fittrack/WeeklyWeighInPopup';
import { NavigationProgress } from '@/components/common/NavigationProgress';
import { AskAiLauncher } from '@/components/ai/AskAiLauncher';
import '@/fittrack/fittrack.css';

function FitTrackShell({ children }: { children: React.ReactNode }) {
  const { hydrated, syncing } = useWorkoutStore();

  if (!hydrated || syncing) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <LoadingSpinner label="Syncing FitTrack from cloud..." />
      </div>
    );
  }

  return (
    <div className="ft-app min-h-screen bg-background text-foreground">
      <FitTrackNavbar />
      <div className="flex">
        <WorkoutSidebar />
        <main className="flex-1 min-h-[calc(100vh-4rem)] pb-20 lg:pb-8 relative overflow-x-hidden">
          <div className="mx-auto w-full max-w-5xl px-4 sm:px-6 py-6 md:py-8 pb-28 lg:pb-10">
            <FitTrackSharedBanner />
            {children}
          </div>
        </main>
      </div>
      <WorkoutBottomNav />
      <GlobalWorkoutTimer />
      <GlobalRestTimer />
      <AskAiLauncher />
    </div>
  );
}

export default function FitTrackLayout({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <NavigationProgress />
      <WorkoutProvider>
        <FitTrackCelebrationProvider>
          <FitTrackShell>{children}</FitTrackShell>
          <WeeklyWeighInPopup />
          <Toaster
            position="top-center"
            toastOptions={{
              className: 'bg-background text-foreground border border-border shadow-2xl rounded-2xl font-bold text-sm',
              success: { iconTheme: { primary: 'hsl(var(--primary))', secondary: 'white' } },
            }}
          />
        </FitTrackCelebrationProvider>
      </WorkoutProvider>
    </ProtectedRoute>
  );
}
