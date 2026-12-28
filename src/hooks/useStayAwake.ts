import { useEffect } from 'react';

export interface StayAwakeOptions {
  /** True when running on a detected mobile phone (enables gentle no-sleep fallback if Wake Lock API is unsupported). */
  isPhone?: boolean;
  /** True when Driver App is open or driver is online (enforces native keep-awake on all devices). */
  alwaysKeepAwake?: boolean;
}

/**
 * Keeps the device screen awake while active (e.g. when a Driver or Admin is logged in).
 * - Primary: Native Screen Wake Lock API (iOS Safari 16.4+, Chrome/Android, Edge, installed PWAs),
 *   automatically re-acquired on visibility restore, pageshow, online, and a calm watchdog.
 * - Fallback: Lightweight muted playsInline canvas-video loop used ONLY on mobile phones whose
 *   browser genuinely does not support the native Screen Wake Lock API (never spammed on taps/clicks).
 */
export function useStayAwake(active: boolean, options?: StayAwakeOptions) {
  const isPhone = Boolean(options?.isPhone);
  const alwaysKeepAwake = Boolean(options?.alwaysKeepAwake);

  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof navigator === 'undefined') {
      return;
    }

    const wakeLockApi = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
    const supportsNativeWakeLock = Boolean(
      wakeLockApi && typeof wakeLockApi.request === 'function'
    );
    // Only consider the hidden video fallback on actual mobile phones that lack native Wake Lock support
    const allowPhoneVideoFallback = isPhone && !supportsNativeWakeLock;

    let disposed = false;
    let sentinel: WakeLockSentinel | null = null;
    let acquireInFlight = false;
    let lastAcquireAttemptMs = 0;

    // Fallback keep-awake video state (zero audio, phone-only when native wakeLock is unsupported)
    let fallbackVideo: HTMLVideoElement | null = null;
    let fallbackStream: MediaStream | null = null;
    let fallbackDrawTimer: number | null = null;
    let fallbackRunning = false;
    let fallbackFailedPermanently = false;

    const stopFallbackVideo = () => {
      fallbackRunning = false;
      if (fallbackDrawTimer !== null) {
        window.clearInterval(fallbackDrawTimer);
        fallbackDrawTimer = null;
      }
      if (fallbackVideo) {
        try {
          fallbackVideo.pause();
          fallbackVideo.srcObject = null;
          fallbackVideo.remove();
        } catch {
          // ignore cleanup failure
        }
        fallbackVideo = null;
      }
      if (fallbackStream) {
        try {
          fallbackStream.getTracks().forEach((t) => t.stop());
        } catch {
          // ignore cleanup failure
        }
        fallbackStream = null;
      }
    };

    const startFallbackVideo = () => {
      if (
        !allowPhoneVideoFallback ||
        fallbackFailedPermanently ||
        disposed ||
        fallbackRunning ||
        document.visibilityState !== 'visible'
      ) {
        return;
      }
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        const ctx = canvas.getContext('2d');
        const capture = (
          canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }
        ).captureStream;
        if (!ctx || typeof capture !== 'function') {
          fallbackFailedPermanently = true;
          return;
        }

        let tick = 0;
        const drawFrame = () => {
          tick = (tick + 1) % 2;
          ctx.fillStyle = tick === 0 ? '#000000' : '#010101';
          ctx.fillRect(0, 0, 16, 16);
        };
        drawFrame();

        const stream = capture.call(canvas, 1);
        const video = document.createElement('video');
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.setAttribute('aria-hidden', 'true');
        video.tabIndex = -1;
        video.style.position = 'fixed';
        video.style.width = '1px';
        video.style.height = '1px';
        video.style.opacity = '0.001';
        video.style.pointerEvents = 'none';
        video.style.bottom = '0';
        video.style.right = '0';
        video.style.zIndex = '-1';
        video.srcObject = stream;
        document.body?.appendChild(video);

        fallbackStream = stream;
        fallbackVideo = video;
        fallbackRunning = true;

        fallbackDrawTimer = window.setInterval(drawFrame, 8_000);

        const playPromise = video.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            fallbackFailedPermanently = true;
            stopFallbackVideo();
          });
        }
      } catch {
        fallbackFailedPermanently = true;
        stopFallbackVideo();
      }
    };

    const acquire = async (force = false) => {
      if (disposed || document.visibilityState !== 'visible' || acquireInFlight) return;
      if (sentinel && !sentinel.released) {
        if (fallbackRunning) stopFallbackVideo();
        return;
      }

      const nowMs = Date.now();
      if (!force && nowMs - lastAcquireAttemptMs < 10_000) {
        return;
      }
      lastAcquireAttemptMs = nowMs;

      if (supportsNativeWakeLock && wakeLockApi) {
        acquireInFlight = true;
        try {
          const lock = await wakeLockApi.request('screen');
          if (disposed) {
            await lock.release().catch(() => {});
            return;
          }
          sentinel = lock;
          if (fallbackRunning) stopFallbackVideo();
          lock.addEventListener?.('release', () => {
            if (sentinel === lock) {
              sentinel = null;
            }
            if (!disposed && document.visibilityState === 'visible') {
              window.setTimeout(() => {
                if (!disposed && document.visibilityState === 'visible') {
                  void acquire(true);
                }
              }, 800);
            }
          });
        } catch {
          // Native wake lock may be temporarily restricted until visibility/gesture — calm watchdog will retry
        } finally {
          acquireInFlight = false;
        }
        return;
      }

      if (allowPhoneVideoFallback) {
        startFallbackVideo();
      }
    };

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void acquire(true);
      }
    };

    const handleGestureOnceIfUnlocked = () => {
      if ((!sentinel || sentinel.released) && !fallbackRunning) {
        void acquire(false);
      }
    };

    void acquire(true);

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('online', handleResume);
    window.addEventListener('click', handleGestureOnceIfUnlocked, { passive: true });

    const watchdogMs = isPhone || alwaysKeepAwake ? 20_000 : 30_000;
    const watchdog = window.setInterval(() => {
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) {
        void acquire(false);
      }
    }, watchdogMs);

    return () => {
      disposed = true;
      window.clearInterval(watchdog);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleResume);
      window.removeEventListener('click', handleGestureOnceIfUnlocked);
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
      sentinel = null;
      stopFallbackVideo();
    };
  }, [active, isPhone, alwaysKeepAwake]);
}
