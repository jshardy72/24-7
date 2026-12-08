import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { getSessionRequestHeaders } from '../utils/sessionHeaders';

export interface SafeRefreshOptions {
  activeTokens: string[];
  workspace: 'home' | 'rider' | 'driver' | 'admin';
}

/**
 * Non-disruptive app update manager for 24/7 Rides:
 * - Never auto-reloads an active Driver or Admin window when a new update is published.
 * - Detects updates from BOTH the PWA Service Worker (prompt mode) AND server build version checks
 *   (via WebSocket connected/update events, keep-alive responses, and periodic /api/app-version checks).
 * - Flushes persistent keep-alive cookies + preserves the active workspace URL before reloading
 *   so Drivers and Admins stay signed in seamlessly after tapping "Refresh When Safe".
 */
export function useAppUpdate(enabledForNotifications: boolean) {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [bannerSnoozed, setBannerSnoozed] = useState(false);
  const [isApplyingUpdate, setIsApplyingUpdate] = useState(false);
  const [detectedAt, setDetectedAt] = useState<string | null>(null);

  const initialVersionRef = useRef<string | null>(null);
  const latestVersionRef = useRef<string | null>(null);
  const swNeedsRefreshRef = useRef(false);
  const updateSWFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const swRegistrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const snoozeTimerRef = useRef<number | null>(null);

  const triggerUpdateAvailable = useCallback(
    (newVersion?: string | null) => {
      if (newVersion && newVersion !== latestVersionRef.current) {
        latestVersionRef.current = newVersion;
        // A brand-new update arrived — clear any prior snooze so the user sees it
        setBannerSnoozed(false);
        if (snoozeTimerRef.current) {
          window.clearTimeout(snoozeTimerRef.current);
          snoozeTimerRef.current = null;
        }
      }
      setUpdateAvailable(true);
      setDetectedAt((prev) => prev || new Date().toISOString());

      // Optional gentle OS/browser notification if permission was already granted
      if (
        enabledForNotifications &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        document.visibilityState !== 'visible'
      ) {
        try {
          new Notification('24/7 Rides Update Ready', {
            body: 'A new app update is ready. Refresh your window or app when it is safe — you will stay signed in.',
            icon: '/pwa-192x192.png',
            tag: 'rides247-app-update',
          });
        } catch {
          // Ignore environments where Notification constructor is restricted
        }
      }
    },
    [enabledForNotifications]
  );

  // Called whenever WebSocket or keep-alive delivers a server build version
  const reportServerVersion = useCallback(
    (version?: string | null) => {
      if (!version || typeof version !== 'string') return;
      if (!initialVersionRef.current) {
        initialVersionRef.current = version;
        latestVersionRef.current = version;
        return;
      }
      if (version !== initialVersionRef.current) {
        triggerUpdateAvailable(version);
      }
    },
    [triggerUpdateAvailable]
  );

  // Register PWA Service Worker in non-disruptive prompt mode
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let disposed = false;

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        if (disposed) return;
        swNeedsRefreshRef.current = true;
        triggerUpdateAvailable(null);
      },
      onRegisteredSW(_swUrl, registration) {
        if (disposed || !registration) return;
        swRegistrationRef.current = registration;
      },
      onRegisterError() {
        // Non-fatal in preview or restricted WebViews
      },
    });
    updateSWFnRef.current = updateSW;

    const checkForUpdates = async () => {
      if (disposed) return;
      try {
        const res = await fetch('/api/app-version', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { version?: string };
          if (data?.version) {
            reportServerVersion(data.version);
          }
        }
      } catch {
        // Ignore transient offline errors
      }
      try {
        if (swRegistrationRef.current) {
          await swRegistrationRef.current.update();
        }
      } catch {
        // Ignore SW update check blips
      }
    };

    void checkForUpdates();
    const intervalId = window.setInterval(() => {
      void checkForUpdates();
    }, 60_000);

    const handleVisibilityOrOnline = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdates();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrOnline);
    window.addEventListener('online', handleVisibilityOrOnline);

    return () => {
      disposed = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
      window.removeEventListener('online', handleVisibilityOrOnline);
      if (snoozeTimerRef.current) {
        window.clearTimeout(snoozeTimerRef.current);
      }
    };
  }, [reportServerVersion, triggerUpdateAvailable]);

  // Snooze the banner for 10 minutes (keeps a compact status-bar button visible so user can refresh anytime)
  const snoozeBanner = useCallback(() => {
    setBannerSnoozed(true);
    if (snoozeTimerRef.current) {
      window.clearTimeout(snoozeTimerRef.current);
    }
    snoozeTimerRef.current = window.setTimeout(() => {
      setBannerSnoozed(false);
    }, 10 * 60_000);
  }, []);

  // Safely apply the update WITHOUT logging out the Driver or Admin
  const applyUpdateSafely = useCallback(async ({ activeTokens, workspace }: SafeRefreshOptions) => {
    if (isApplyingUpdate) return;
    setIsApplyingUpdate(true);

    try {
      // 1. Flush keep-alive for every active Driver/Admin session so persistent HttpOnly cookies & DB timestamps are fresh
      if (activeTokens.length > 0) {
        await Promise.all(
          activeTokens.map((tok) =>
            fetch('/api/auth/keep-alive', {
              method: 'POST',
              credentials: 'same-origin',
              headers: getSessionRequestHeaders({
                Authorization: `Bearer ${tok}`,
              }),
            }).catch(() => {
              // Best-effort flush
            })
          )
        );
      }

      // 2. Preserve current workspace (?app=driver / ?app=admin / ?app=rider) in URL so refresh returns right back here
      try {
        const url = new URL(window.location.href);
        if (workspace === 'home') {
          url.searchParams.delete('app');
        } else {
          url.searchParams.set('app', workspace);
        }
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      } catch {
        // Non-fatal
      }

      // 3. Activate waiting Service Worker if present, otherwise reload cleanly
      if (swNeedsRefreshRef.current && updateSWFnRef.current) {
        // Fallback safety reload in case waiting SW does not trigger controllerchange quickly
        const fallbackTimer = window.setTimeout(() => {
          window.location.reload();
        }, 2500);
        try {
          await updateSWFnRef.current(true);
        } finally {
          window.clearTimeout(fallbackTimer);
        }
        return;
      }

      window.location.reload();
    } catch {
      window.location.reload();
    }
  }, [isApplyingUpdate]);

  return {
    updateAvailable,
    bannerSnoozed,
    isApplyingUpdate,
    detectedAt,
    reportServerVersion,
    snoozeBanner,
    reopenBanner: () => setBannerSnoozed(false),
    applyUpdateSafely,
  };
}
