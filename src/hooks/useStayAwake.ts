import { useEffect } from 'react';

export function useStayAwake(active: boolean) {
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof navigator === 'undefined') {
      return;
    }

    const wakeLockApi = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
    if (!wakeLockApi || typeof wakeLockApi.request !== 'function') {
      return;
    }

    let disposed = false;
    let sentinel: WakeLockSentinel | null = null;

    const acquire = async () => {
      if (disposed || document.visibilityState !== 'visible') return;
      if (sentinel && !sentinel.released) return;
      try {
        const lock = await wakeLockApi.request('screen');
        if (disposed) {
          await lock.release().catch(() => {});
          return;
        }
        sentinel = lock;
        lock.addEventListener?.('release', () => {
          if (sentinel === lock) {
            sentinel = null;
          }
        });
      } catch {
        // Wake Lock may require a user gesture on some mobile browsers; retry on next interaction
      }
    };

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };

    void acquire();

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('pointerdown', handleResume, { passive: true });
    window.addEventListener('keydown', handleResume, { passive: true });

    const watchdog = window.setInterval(() => {
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) {
        void acquire();
      }
    }, 30_000);

    return () => {
      disposed = true;
      window.clearInterval(watchdog);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('pointerdown', handleResume);
      window.removeEventListener('keydown', handleResume);
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
      sentinel = null;
    };
  }, [active]);
}
