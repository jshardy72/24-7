import { useEffect } from 'react';

interface ForegroundAlertOptions {
  title: string;
  body: string;
  tag: string;
  vibrate?: number[];
}

function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  const mqStandalone =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches);
  const iosStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone
  );
  return mqStandalone || iosStandalone;
}

/**
 * Triggers foreground focus, mobile vibration, and (when backgrounded or permitted)
 * a high-priority system notification that brings the Driver App immediately back on top
 * when tapped.
 */
export function triggerDriverForegroundAlert(opts: ForegroundAlertOptions): void {
  if (typeof window === 'undefined') return;

  try {
    window.focus();
  } catch {
    // ignore focus restriction
  }

  const pattern = opts.vibrate || [450, 150, 450, 150, 650];
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore vibration restriction
  }

  // Send a high-priority system notification when the driver switched to another app (e.g. Google Maps)
  if (
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted' &&
    document.visibilityState !== 'visible'
  ) {
    const notifOptions: NotificationOptions & {
      renotify?: boolean;
      vibrate?: number[];
    } = {
      body: opts.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: opts.tag,
      renotify: true,
      requireInteraction: true,
      vibrate: pattern,
    };

    const showFallback = () => {
      try {
        const n = new Notification(opts.title, notifOptions);
        n.onclick = () => {
          try {
            window.focus();
          } catch {
            // ignore
          }
          n.close();
        };
      } catch {
        // Notification constructor may be restricted in some mobile WebViews
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(opts.title, notifOptions);
          }
          showFallback();
          return undefined;
        })
        .catch(() => {
          showFallback();
        });
    } else {
      showFallback();
    }
  }
}

/**
 * Phone-detected Driver Foreground & Keep-On-Top Manager.
 * Automatically activates when a Driver is signed in on a detected phone:
 * 1. Requests immersive Fullscreen mode on first touch (when not already an installed standalone PWA)
 *    so the Driver App covers browser bars and stays visually on top of the phone screen.
 * 2. Requests Notification permission once on gesture so incoming rides can alert over other apps
 *    (such as Google Maps) and bring the Driver App straight back to the foreground on tap.
 * 3. Re-focuses and re-applies fullscreen when the driver returns to the app.
 */
export function useDriverPhoneForeground(active: boolean) {
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    let notificationPromptAttempted = false;
    let fullscreenAttemptInFlight = false;

    const tryEnterFullscreen = () => {
      if (fullscreenAttemptInFlight || isStandaloneDisplayMode()) return;
      if (document.visibilityState !== 'visible') return;
      if (document.fullscreenElement) return;

      const rootEl = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (typeof rootEl.requestFullscreen === 'function') {
        fullscreenAttemptInFlight = true;
        Promise.resolve(rootEl.requestFullscreen({ navigationUI: 'hide' }))
          .catch(() => {
            // iOS Safari & some WebViews ignore fullscreen; standalone PWA shortcut handles chrome hiding
          })
          .finally(() => {
            fullscreenAttemptInFlight = false;
          });
      } else if (typeof rootEl.webkitRequestFullscreen === 'function') {
        try {
          rootEl.webkitRequestFullscreen();
        } catch {
          // ignore
        }
      }
    };

    const tryRequestNotifications = () => {
      if (notificationPromptAttempted) return;
      if (typeof Notification === 'undefined') return;
      if (Notification.permission !== 'default') {
        notificationPromptAttempted = true;
        return;
      }
      notificationPromptAttempted = true;
      try {
        void Notification.requestPermission().catch(() => {});
      } catch {
        // ignore
      }
    };

    const handleDriverGesture = () => {
      tryEnterFullscreen();
      tryRequestNotifications();
      try {
        window.focus();
      } catch {
        // ignore
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        try {
          window.focus();
        } catch {
          // ignore
        }
      }
    };

    const handleBlur = () => {
      if (document.visibilityState === 'visible') {
        window.setTimeout(() => {
          if (document.visibilityState === 'visible') {
            try {
              window.focus();
            } catch {
              // ignore
            }
          }
        }, 120);
      }
    };

    // Listen for driver interaction to satisfy mobile browser gesture requirements for Fullscreen & Notifications
    window.addEventListener('pointerdown', handleDriverGesture, { passive: true });
    window.addEventListener('touchstart', handleDriverGesture, { passive: true });
    window.addEventListener('click', handleDriverGesture, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('pageshow', handleVisibilityOrFocus);
    window.addEventListener('blur', handleBlur);

    return () => {
      window.removeEventListener('pointerdown', handleDriverGesture);
      window.removeEventListener('touchstart', handleDriverGesture);
      window.removeEventListener('click', handleDriverGesture);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('pageshow', handleVisibilityOrFocus);
      window.removeEventListener('blur', handleBlur);
    };
  }, [active]);
}
