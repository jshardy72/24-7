import { useEffect } from 'react';

interface ForegroundAlertOptions {
  title: string;
  body: string;
  tag: string;
  vibrate?: number[];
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
 * Non-intrusive Driver Foreground & Alert Manager.
 * Activates when the Driver App is open:
 * 1. Requests Notification permission ONCE on the first interaction so incoming ride alerts
 *    can notify over other apps (such as Google Maps) and return to the Driver App on tap.
 * 2. Never hijacks taps/clicks with fullscreen toggles or aggressive blur->focus loops,
 *    so buttons, dropdowns, modals, keyboards, and navigation links stay 100% responsive.
 */
export function useDriverPhoneForeground(active: boolean) {
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    let notificationPromptAttempted = false;

    const handleFirstInteractionForNotifications = () => {
      if (notificationPromptAttempted) return;
      notificationPromptAttempted = true;
      window.removeEventListener('click', handleFirstInteractionForNotifications);

      if (typeof Notification === 'undefined') return;
      if (Notification.permission !== 'default') return;
      try {
        void Notification.requestPermission().catch(() => {});
      } catch {
        // ignore permission restriction
      }
    };

    const handleVisibilityRestore = () => {
      if (document.visibilityState === 'visible') {
        try {
          window.focus();
        } catch {
          // ignore
        }
      }
    };

    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      window.addEventListener('click', handleFirstInteractionForNotifications, {
        passive: true,
        once: true,
      });
    }
    document.addEventListener('visibilitychange', handleVisibilityRestore);

    return () => {
      window.removeEventListener('click', handleFirstInteractionForNotifications);
      document.removeEventListener('visibilitychange', handleVisibilityRestore);
    };
  }, [active]);
}
