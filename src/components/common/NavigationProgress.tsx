'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Thin top progress bar for page switches. Starts the moment an internal link
 * to another page is tapped (before Next has the new page) and completes when
 * the pathname changes. Pages that load slowly also get `fittrack/loading.tsx`.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);
  const trickle = useRef<ReturnType<typeof setInterval> | null>(null);
  const safety = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = () => {
    if (trickle.current) clearInterval(trickle.current);
    if (safety.current) clearTimeout(safety.current);
    if (hide.current) clearTimeout(hide.current);
    trickle.current = safety.current = hide.current = null;
  };

  const done = () => {
    clearTimers();
    setProgress(100);
    hide.current = setTimeout(() => {
      setVisible(false);
      setProgress(0);
    }, 250);
  };

  // Finish when the new page is in place.
  useEffect(() => {
    done();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  useEffect(() => {
    const start = () => {
      clearTimers();
      setVisible(true);
      setProgress(12);
      trickle.current = setInterval(() => {
        setProgress((p) => (p >= 90 ? p : p + Math.max(1, (90 - p) * 0.12)));
      }, 200);
      // Never leave a stuck bar if navigation was cancelled.
      safety.current = setTimeout(done, 15000);
    };

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || !a.href || a.target === '_blank' || a.hasAttribute('download')) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      // Same page (only ?query / #hash changes) renders instantly.
      if (url.pathname === window.location.pathname) return;
      start();
    };

    document.addEventListener('click', onClick, true);
    window.addEventListener('ft:navigation-start', start);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('ft:navigation-start', start);
      clearTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!visible) return null;
  return (
    <div
      aria-hidden
      className="fixed inset-x-0 top-0 z-[100] h-[3px] pointer-events-none"
    >
      <div
        className="h-full bg-primary shadow-[0_0_8px_hsl(var(--primary))] transition-[width] duration-200 ease-out"
        style={{ width: `${progress}%` }}
      />
    </div>
  );
}

/** For programmatic navigation (router.push): show the bar right away. */
export function signalNavigationStart() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ft:navigation-start'));
}
