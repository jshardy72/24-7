import { useEffect } from 'react';

export interface StayAwakeOptions {
  /** True when running on a detected mobile phone (tighter watchdog + silent no-sleep fallback). */
  isPhone?: boolean;
  /** True when Driver App is open or driver is online (enforces keep-awake on all devices). */
  alwaysKeepAwake?: boolean;
}

/**
 * Keeps the device screen awake while active (e.g. when a Driver or Admin is logged in).
 * - Primary: Native Screen Wake Lock API (iOS Safari 16.4+, Chrome/Android, Edge, installed PWAs),
 *   automatically re-acquired on visibility restore, focus, pageshow, wake-lock release, and touch.
 * - Fallback: Lightweight muted playsInline canvas-video loop that engages ONLY if the
 *   browser does not support Screen Wake Lock or temporarily denies it, preventing auto-lock without
 *   interfering with CarPlay, Bluetooth audio, calls, or dispatch alarms.
 */
export function useStayAwake(active: boolean, options?: StayAwakeOptions) {
  const isPhone = Boolean(options?.isPhone);
  const alwaysKeepAwake = Boolean(options?.alwaysKeepAwake);
  const forceFallbackEligible = isPhone || alwaysKeepAwake;

  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof navigator === 'undefined') {
      return;
    }

    const wakeLockApi = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
    const supportsNativeWakeLock = Boolean(
      wakeLockApi && typeof wakeLockApi.request === 'function'
    );

    let disposed = false;
    let sentinel: WakeLockSentinel | null = null;

    // Fallback keep-awake video state (zero audio, phone-only when native wakeLock is unavailable)
    let fallbackVideo: HTMLVideoElement | null = null;
    let fallbackCanvas: HTMLCanvasElement | null = null;
    let fallbackStream: MediaStream | null = null;
    let fallbackDrawTimer: number | null = null;
    let fallbackRunning = false;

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
      fallbackCanvas = null;
    };

    const startFallbackVideo = () => {
      if (!forceFallbackEligible || disposed || fallbackRunning || document.visibilityState !== 'visible') {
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

        fallbackCanvas = canvas;
        fallbackStream = stream;
        fallbackVideo = video;
        fallbackRunning = true;

        fallbackDrawTimer = window.setInterval(drawFrame, 4_000);

        const playPromise = video.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            // Will retry on next user touch gesture
            stopFallbackVideo();
          });
        }
      } catch {
        stopFallbackVideo();
      }
    };

    const acquire = async () => {
      if (disposed || document.visibilityState !== 'visible') return;

      if (supportsNativeWakeLock && wakeLockApi) {
        if (sentinel && !sentinel.released) {
          if (fallbackRunning) stopFallbackVideo();
          return;
        }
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
                  void acquire();
                }
              }, 350);
            }
          });
          return;
        } catch {
          // Native wake lock may require user gesture or be restricted on this browser -> use fallback
          if (forceFallbackEligible) {
            startFallbackVideo();
          }
          return;
        }
      }

      if (forceFallbackEligible) {
        startFallbackVideo();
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
    window.addEventListener('online', handleResume);
    window.addEventListener('touchstart', handleResume, { passive: true });
    window.addEventListener('pointerdown', handleResume, { passive: true });
    window.addEventListener('click', handleResume, { passive: true });
    window.addEventListener('keydown', handleResume, { passive: true });

    const watchdogMs = forceFallbackEligible ? 8_000 : 30_000;
    const watchdog = window.setInterval(() => {
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) {
        void acquire();
      }
    }, watchdogMs);

    return () => {
      disposed = true;
      window.clearInterval(watchdog);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleResume);
      window.removeEventListener('touchstart', handleResume);
      window.removeEventListener('pointerdown', handleResume);
      window.removeEventListener('click', handleResume);
      window.removeEventListener('keydown', handleResume);
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
      sentinel = null;
      stopFallbackVideo();
    };
  }, [active, forceFallbackEligible]);
}
