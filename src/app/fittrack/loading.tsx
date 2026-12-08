import { Loader2 } from 'lucide-react';

/**
 * Shown inside the FitTrack shell (navbar / sidebar / bottom nav stay put)
 * while the next page is loading, so a tab switch never looks frozen.
 */
export default function FitTrackLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-3 py-24">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
      <p className="text-sm font-semibold text-muted-foreground">Loading…</p>
      <div className="w-full max-w-md space-y-3 mt-4" aria-hidden>
        <div className="h-24 rounded-xl bg-muted/60 animate-pulse" />
        <div className="h-16 rounded-xl bg-muted/50 animate-pulse" />
        <div className="h-16 rounded-xl bg-muted/40 animate-pulse" />
      </div>
    </div>
  );
}
