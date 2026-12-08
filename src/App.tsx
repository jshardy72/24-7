import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Car,
  CheckCircle2,
  Cloud,
  MessageSquare,
  QrCode,
  RefreshCw,
  Shield,
  Smartphone,
  User,
  X,
} from 'lucide-react';
import type { AppStateSnapshot, UserRole } from './shared/types';
import {
  canDriverReceiveRide,
  getRideStatusLifecycleRank,
  isRideStatusTerminal,
  isScheduledRideIn15MinRedispatchWindow,
  isScheduledRidePastExpired,
  isScheduledRideReadyForDispatch,
} from './shared/pricing';
import { RiderView } from './components/RiderView';
import { RiderAuthGate, type RiderAuthSession } from './components/RiderAuthGate';
import { DriverView } from './components/DriverView';
import { DriverAuthGate, type DriverAuthSession } from './components/DriverAuthGate';
import { AdminPortal } from './components/AdminPortal';
import { AdminChatPanel } from './components/AdminChatPanel';
import { AdminAuthGate, type AdminAuthSession } from './components/AdminAuthGate';
import { JackPostLoginModeModal } from './components/JackPostLoginModeModal';
import { QRShareModal, type QRShareTab } from './components/QRShareModal';
import {
  DriverIncomingFlashOverlay,
  RiderArrivalFlashOverlay,
} from './components/FullScreenAlerts';
import {
  MobileAppInstallBanner,
  OfflineIndicator,
  PWAInstallButton,
} from './components/PWAInstallButton';
import { FirebaseCloudModal } from './components/FirebaseCloudModal';
import { useFirebase } from './contexts/FirebaseContext';
import { launchFreeGoogleMapsDirections } from './utils/alarmAudio';
import { usePhoneOrientation } from './hooks/usePhoneOrientation';
import { useStayAwake } from './hooks/useStayAwake';
import { useAppUpdate } from './hooks/useAppUpdate';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { PublicLandingSimulator } from './components/PublicLandingSimulator';
import { getSessionRequestHeaders } from './utils/sessionHeaders';

type AppWorkspace = 'home' | 'rider' | 'driver' | 'admin';

export default function App() {
  // Detect deep link from QR code (?app=driver, ?app=rider, ?app=admin); default front page is Price Estimator ('home')
  const initialWorkspace = useMemo<AppWorkspace>(() => {
    if (typeof window === 'undefined') return 'home';
    const params = new URLSearchParams(window.location.search);
    const appParam = params.get('app');
    if (appParam === 'driver' || appParam === 'carplay' || appParam === 'androidplay') {
      return 'driver';
    }
    if (appParam === 'admin') return 'admin';
    if (appParam === 'rider' || appParam === 'signup') return 'rider';
    return 'home';
  }, []);

  const initialRiderAuthTab = useMemo<'login' | 'signup'>(() => {
    if (typeof window === 'undefined') return 'login';
    const params = new URLSearchParams(window.location.search);
    if (params.get('app') === 'signup' || params.get('mode') === 'signup') return 'signup';
    return 'login';
  }, []);

  const autoInstallPlatform = useMemo<'ios' | 'android' | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const installParam = params.get('install');
    if (installParam === 'ios') return 'ios';
    if (installParam === 'android') return 'android';
    return null;
  }, []);

  const [workspace, setWorkspace] = useState<AppWorkspace>(initialWorkspace);
  const [riderAuthInitialTab, setRiderAuthInitialTab] =
    useState<'login' | 'signup'>(initialRiderAuthTab);
  const phone = usePhoneOrientation();
  const isPhoneCompact = phone.isPhone && workspace !== 'admin';

  // Keep browser URL (?app=rider / ?app=driver) and Home Screen shortcut title in sync
  // so adding a shortcut icon in Chrome or Safari launches directly into Rider or Driver mode.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const appleTitle =
      workspace === 'driver'
        ? '24/7 Driver'
        : workspace === 'rider'
          ? '24/7 Rider'
          : workspace === 'admin'
            ? '24/7 Admin'
            : '24/7 Rides';
    const metaTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    if (metaTitle) {
      metaTitle.content = appleTitle;
    }
    const appNameMeta = document.querySelector<HTMLMetaElement>('meta[name="application-name"]');
    if (appNameMeta) {
      appNameMeta.content = appleTitle;
    }
    document.title =
      workspace === 'driver'
        ? '24/7 Driver — 24/7 Rides'
        : workspace === 'rider'
          ? '24/7 Rider — 24/7 Rides'
          : workspace === 'admin'
            ? '24/7 Admin — 24/7 Rides'
            : '24/7 Rides — Mansfield, Ohio';

    const url = new URL(window.location.href);
    if (workspace === 'home') {
      if (url.searchParams.has('app') || url.searchParams.has('mode')) {
        url.searchParams.delete('app');
        url.searchParams.delete('mode');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } else if (url.searchParams.get('app') !== workspace) {
      url.searchParams.set('app', workspace);
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, [workspace]);

  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [supervisorChatOpen, setSupervisorChatOpen] = useState(false);
  const [adminChatJumpNonce, setAdminChatJumpNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [restoringSession, setRestoringSession] = useState(true);
  // All session tokens are stored strictly in React memory (never localStorage/sessionStorage)
  const [riderAuth, setRiderAuth] = useState<RiderAuthSession | null>(null);
  const [riderGuestMode, setRiderGuestMode] = useState(false);
  const [driverAuth, setDriverAuth] = useState<DriverAuthSession | null>(null);
  const [adminAuth, setAdminAuth] = useState<AdminAuthSession | null>(null);
  const [jackNeedsModeSelection, setJackNeedsModeSelection] = useState(false);
  const [globalNotice, setGlobalNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [qrDefaultTab, setQrDefaultTab] = useState<QRShareTab>('website');
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const {
    user: firebaseUser,
    isCloudAdminVerified,
    cloudScheduledRides,
    cloudScheduledRidesLoaded,
    saveCloudScheduledRideRecord,
  } = useFirebase();

  const cloudTerminalScheduledRideIds = useMemo(() => {
    const ids = new Set<string>();
    for (const sr of cloudScheduledRides) {
      if (sr.rideId && isRideStatusTerminal(sr.status)) {
        ids.add(sr.rideId);
      }
    }
    return ids;
  }, [cloudScheduledRides]);

  const syncedTerminalToCloudRef = useRef<Set<string>>(new Set());
  const syncedTerminalFromCloudRef = useRef<Set<string>>(new Set());

  const roleForFetch: UserRole =
    workspace === 'admin' && adminAuth && !adminAuth.mustChangePassword
      ? adminAuth.role
      : workspace === 'rider' || workspace === 'home'
        ? 'rider'
        : 'driver';

  const roleRef = useRef<UserRole>(roleForFetch);
  roleRef.current = roleForFetch;

  const activeAuthTokenRef = useRef<string | null>(null);
  activeAuthTokenRef.current =
    workspace === 'admin' && adminAuth && !adminAuth.mustChangePassword
      ? adminAuth.token
      : workspace === 'driver' &&
          driverAuth &&
          !driverAuth.mustChangePassword
        ? driverAuth.token
        : workspace === 'rider' && !riderGuestMode && riderAuth && !riderAuth.mustChangePassword
          ? riderAuth.token
          : null;

  const [inMotionCancelAlert, setInMotionCancelAlert] = useState<{
    rideId: string;
    driverId: string;
    riderName: string;
    cancelFee: number;
    timestamp: string;
  } | null>(null);
  const currentDriverIdRef = useRef<string | null>(null);
  currentDriverIdRef.current = driverAuth?.driverId || null;

  const fetchState = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (activeAuthTokenRef.current) {
        headers.Authorization = `Bearer ${activeAuthTokenRef.current}`;
      }
      const res = await fetch(`/api/state?role=${encodeURIComponent(roleRef.current)}`, {
        credentials: 'same-origin',
        headers,
      });
      if (!res.ok) return;
      const snapshot: AppStateSnapshot = await res.json();
      setState(snapshot);
    } finally {
      setLoading(false);
    }
  }, []);

  const restoreSessionFromServer = useCallback(async (maxAttempts = 6) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetch('/api/auth/restore-session', {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: getSessionRequestHeaders(),
        });
        // Server rebooting / updating / cold-starting (5xx or 429) — retry cleanly instead of logging user out!
        if (res.status >= 500 || res.status === 429) {
          if (attempt < maxAttempts - 1) {
            await new Promise((resolve) =>
              window.setTimeout(resolve, Math.min(3500, 700 * (attempt + 1)))
            );
            continue;
          }
          return false;
        }
        if (!res.ok) return false;
        const data = (await res.json()) as {
          driver?: DriverAuthSession | null;
          admin?: AdminAuthSession | null;
        } | null;
        if (data?.driver) {
          setDriverAuth((prev) => {
            if (!prev) return data.driver ?? null;
            return { ...prev, ...data.driver };
          });
        }
        if (data?.admin) {
          setAdminAuth((prev) => {
            if (!prev) return data.admin ?? null;
            return { ...prev, ...data.admin };
          });
        }
        return Boolean(data?.driver || data?.admin);
      } catch {
        // Server reboot or phone still reconnecting cellular/Wi-Fi after wake — retry cleanly
        if (attempt < maxAttempts - 1) {
          await new Promise((resolve) =>
            window.setTimeout(resolve, Math.min(3500, 750 * (attempt + 1)))
          );
        }
      }
    }
    return false;
  }, []);

  // Silently restore any active Driver or Admin session from HttpOnly keep-alive cookie on reload/tab-wake/reboot
  useEffect(() => {
    let active = true;
    restoreSessionFromServer(6).finally(() => {
      if (active) setRestoringSession(false);
    });
    return () => {
      active = false;
    };
  }, [restoreSessionFromServer]);

  // If the phone wakes up or regains cellular/Wi-Fi while on Driver/Admin screen without in-memory auth, silently re-check cookie
  useEffect(() => {
    if (workspace === 'rider') return;
    const needsRestore =
      (workspace === 'driver' && !driverAuth) || (workspace === 'admin' && !adminAuth);
    if (!needsRestore) return;
    const tryHealOnWake = () => {
      if (document.visibilityState === 'visible') {
        void restoreSessionFromServer(2);
      }
    };
    document.addEventListener('visibilitychange', tryHealOnWake);
    window.addEventListener('online', tryHealOnWake);
    window.addEventListener('pageshow', tryHealOnWake);
    return () => {
      document.removeEventListener('visibilitychange', tryHealOnWake);
      window.removeEventListener('online', tryHealOnWake);
      window.removeEventListener('pageshow', tryHealOnWake);
    };
  }, [workspace, driverAuth, adminAuth, restoreSessionFromServer]);

  // Keep Driver App & Admin App awake (never dim/sleep/go idle while signed in and online)
  const keepDriverOrAdminAwake = Boolean(
    (driverAuth && !driverAuth.mustChangePassword) ||
      (adminAuth && !adminAuth.mustChangePassword)
  );
  useStayAwake(keepDriverOrAdminAwake);

  const activeDriverAdminTokens = useMemo(() => {
    const tokens: string[] = [];
    if (driverAuth?.token && !driverAuth.mustChangePassword) {
      tokens.push(driverAuth.token);
    }
    if (adminAuth?.token && !adminAuth.mustChangePassword) {
      tokens.push(adminAuth.token);
    }
    return tokens;
  }, [driverAuth, adminAuth]);

  const {
    updateAvailable,
    bannerSnoozed,
    isApplyingUpdate,
    reportServerVersion,
    snoozeBanner,
    reopenBanner,
    applyUpdateSafely,
  } = useAppUpdate(keepDriverOrAdminAwake);

  const reportServerVersionRef = useRef(reportServerVersion);
  reportServerVersionRef.current = reportServerVersion;

  const sendKeepAliveRef = useRef<() => Promise<void>>(async () => {});

  // Active keep-alive heartbeat (every 25s + dedicated 10-minute active phone check-in & wake recovery)
  // so signed-in Drivers and Admins NEVER time out or get logged out while on duty.
  useEffect(() => {
    if (activeDriverAdminTokens.length === 0) return;

    const sendKeepAlive = async () => {
      await Promise.all(
        activeDriverAdminTokens.map(async (tok) => {
          try {
            const res = await fetch('/api/auth/keep-alive', {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: getSessionRequestHeaders({
                Authorization: `Bearer ${tok}`,
              }),
            });
            if (res.ok) {
              const data = (await res.json()) as { appVersion?: string };
              if (data?.appVersion) {
                reportServerVersionRef.current(data.appVersion);
              }
            } else if (res.status === 401) {
              // Attempt silent cookie-backed session healing before ever letting a session lapse
              await restoreSessionFromServer(2);
            }
          } catch {
            // Transient network blip or server reboot — never log user out on temporary offline drop
          }
        })
      );
    };
    sendKeepAliveRef.current = sendKeepAlive;

    const handleWakeOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void sendKeepAlive();
        void fetchState();
      }
    };

    void sendKeepAlive();
    const heartbeatTimer = window.setInterval(() => {
      void sendKeepAlive();
    }, 25_000);

    // Explicit 10-minute active Driver/Admin phone ping (keeps session cookie, server & mobile state warm)
    const tenMinuteActivePingTimer = window.setInterval(() => {
      void sendKeepAlive();
      void fetchState();
    }, 10 * 60 * 1000);

    document.addEventListener('visibilitychange', handleWakeOrFocus);
    window.addEventListener('focus', handleWakeOrFocus);
    window.addEventListener('pageshow', handleWakeOrFocus);
    window.addEventListener('online', handleWakeOrFocus);

    return () => {
      window.clearInterval(heartbeatTimer);
      window.clearInterval(tenMinuteActivePingTimer);
      document.removeEventListener('visibilitychange', handleWakeOrFocus);
      window.removeEventListener('focus', handleWakeOrFocus);
      window.removeEventListener('pageshow', handleWakeOrFocus);
      window.removeEventListener('online', handleWakeOrFocus);
    };
  }, [activeDriverAdminTokens, fetchState, restoreSessionFromServer]);

  // Refetch whenever role or authenticated session changes
  useEffect(() => {
    fetchState();
  }, [fetchState, roleForFetch, riderAuth, driverAuth, adminAuth]);

  // Full password authentication is always enforced across Rider, Driver, and Admin portals.

  // Real-time WebSocket subscription with 25s ping/pong keep-alive & instant wake reconnect
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // Ignore closing socket
            }
          }
        }, 25_000);
        // Whenever the server reconnects after a reboot or update, refresh live state and silently heal/re-confirm sessions
        void fetchState();
        void sendKeepAliveRef.current();
        if (!currentDriverIdRef.current) {
          void restoreSessionFromServer(2);
        }
      };
      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data || '{}')) as {
            type?: string;
            appVersion?: string;
            rideId?: string;
            driverId?: string;
            riderName?: string;
            cancelFee?: number;
            timestamp?: string;
          };
          if (parsed.appVersion) {
            reportServerVersionRef.current(parsed.appVersion);
          }
          if (
            parsed.type === 'ride:cancelled_in_motion' &&
            parsed.rideId &&
            parsed.driverId &&
            currentDriverIdRef.current &&
            parsed.driverId === currentDriverIdRef.current
          ) {
            setInMotionCancelAlert({
              rideId: parsed.rideId,
              driverId: parsed.driverId,
              riderName: parsed.riderName || 'Rider',
              cancelFee: Number(parsed.cancelFee || 0),
              timestamp: parsed.timestamp || new Date().toISOString(),
            });
          }
          if (parsed.type === 'driver:keepalive_ping') {
            if (ws && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'ping' }));
              } catch {
                // Ignore closing socket
              }
            }
            void sendKeepAliveRef.current();
            return;
          }
          if (parsed.type === 'pong' || parsed.type === 'app:update_available') {
            return;
          }
        } catch {
          // Non-JSON payload triggers normal refresh
        }
        fetchState();
      };
      ws.onclose = () => {
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    const handleResumeConnection = () => {
      if (disposed) return;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        connect();
      }
    };

    connect();
    document.addEventListener('visibilitychange', handleResumeConnection);
    window.addEventListener('online', handleResumeConnection);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleResumeConnection);
      window.removeEventListener('online', handleResumeConnection);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      if (ws) ws.close();
    };
  }, [fetchState, restoreSessionFromServer]);

  const riders = useMemo(
    () => (state ? state.users.filter((u) => u.role === 'rider') : []),
    [state]
  );

  const currentRider = useMemo(
    () =>
      riderAuth && !riderAuth.mustChangePassword
        ? riders.find((r) => r.id === riderAuth.riderId) || null
        : null,
    [riders, riderAuth]
  );

  const currentDriver = useMemo(
    () =>
      state && driverAuth
        ? state.drivers.find((d) => d.userId === driverAuth.driverId) || null
        : null,
    [state, driverAuth]
  );

  const currentAdmin = useMemo(() => {
    if (!state || !adminAuth) return null;
    const admins = state.users.filter((u) => u.role === 'admin' || u.role === 'co_admin');
    return admins.find((a) => a.id === adminAuth.adminId) || null;
  }, [state, adminAuth]);

  // 10-second dispatch clock so scheduled rides automatically alert drivers & riders right at T-15 min (and lead window)
  const [dispatchNowMs, setDispatchNowMs] = useState<number>(() => Date.now());
  const hasPendingScheduledRides = useMemo(
    () =>
      Boolean(
        state?.rides.some(
          (r) =>
            r.isScheduled &&
            r.scheduledFor &&
            ['requested', 'accepted', 'queued'].includes(r.status)
        )
      ),
    [state?.rides]
  );
  useEffect(() => {
    if (!hasPendingScheduledRides) return;
    setDispatchNowMs(Date.now());
    const t = window.setInterval(() => setDispatchNowMs(Date.now()), 10_000);
    return () => window.clearInterval(t);
  }, [hasPendingScheduledRides]);

  // Determine if current authenticated Driver should receive full-screen flashing incoming ride alert
  // STRICT #1 PRIORITY: 15-minute scheduled ride redispatches ALWAYS surface first (even if driver is on another ride)
  const incomingRideForDriver = useMemo(() => {
    if (!state || !currentDriver || !driverAuth || driverAuth.mustChangePassword) return null;
    if (workspace !== 'driver') return null;
    if (!currentDriver.isApproved) return null;
    if (currentDriver.status !== 'available' && currentDriver.status !== 'on_ride') return null;

    // 1. Check for ANY assigned scheduled ride in the 15-minute pre-pickup redispatch window not yet acknowledged by this driver
    const assigned15mRedispatch = state.rides
      .filter(
        (r) =>
          r.isScheduled &&
          r.scheduledFor &&
          !cloudTerminalScheduledRideIds.has(r.id) &&
          r.driverId === currentDriver.userId &&
          ['requested', 'accepted', 'queued'].includes(r.status) &&
          isScheduledRideIn15MinRedispatchWindow(r, dispatchNowMs) &&
          !r.scheduledRedispatch15mDriverAckAt
      )
      .sort(
        (a, b) =>
          Date.parse(a.scheduledFor || a.createdAt) - Date.parse(b.scheduledFor || b.createdAt)
      );
    if (assigned15mRedispatch.length > 0) {
      return assigned15mRedispatch[0];
    }

    const currentQueuedRide = currentDriver.queuedRideId
      ? state.rides.find((r) => r.id === currentDriver.queuedRideId) || null
      : null;
    const queueFullWithScheduled = Boolean(
      currentDriver.activeRideId && currentDriver.queuedRideId && currentQueuedRide?.isScheduled
    );

    const candidates = state.rides.filter((r) => {
      if (r.status !== 'requested') return false;
      if (cloudTerminalScheduledRideIds.has(r.id)) return false;
      if (r.declinedByDriverIds.includes(currentDriver.userId)) return false;
      if (!canDriverReceiveRide(currentDriver, r)) return false;

      if (r.isScheduled && r.scheduledFor) {
        // Never flash or re-dispatch past/expired scheduled rides when signing in on another device
        if (isScheduledRidePastExpired(r, dispatchNowMs)) return false;
        // Scheduled rides can bump a non-scheduled queued ride, so only skip if queue is already filled with another scheduled ride
        if (queueFullWithScheduled) return false;
        const minsUntilPickup = (Date.parse(r.scheduledFor) - dispatchNowMs) / 60_000;
        const in15mWindow = isScheduledRideIn15MinRedispatchWindow(r, dispatchNowMs);
        // Already accepted onto a driver's schedule: stay quiet until distance-based active dispatch or 15-min redispatch window opens!
        if (r.scheduledAccepted && r.driverId) {
          if (!in15mWindow && !isScheduledRideReadyForDispatch(r, dispatchNowMs)) return false;
          if (r.driverId !== currentDriver.userId) {
            const assigned = state.drivers.find((d) => d.userId === r.driverId);
            const assignedOnline =
              assigned && (assigned.status === 'available' || assigned.status === 'on_ride');
            if (assignedOnline && minsUntilPickup > 15) return false;
          }
          return true;
        }
        // Unaccepted scheduled ride: FIRST PRIORITY — dispatch immediately upon booking to available drivers!
        if (r.requestedDriverId && r.requestedDriverId !== currentDriver.userId) {
          const chosen = state.drivers.find((d) => d.userId === r.requestedDriverId);
          const chosenCanTake =
            Boolean(chosen) &&
            Boolean(chosen!.isApproved) &&
            (chosen!.status === 'available' || chosen!.status === 'on_ride') &&
            !r.declinedByDriverIds.includes(r.requestedDriverId) &&
            canDriverReceiveRide(chosen!, r);
          if (chosenCanTake && minsUntilPickup > 15) return false;
        }
        return true;
      }

      // Regular non-scheduled rides cannot be offered if driver already has 1 active + 1 queued ride
      if (currentDriver.activeRideId && currentDriver.queuedRideId) return false;

      if (r.requestedDriverId && r.requestedDriverId !== currentDriver.userId) {
        const chosen = state.drivers.find((d) => d.userId === r.requestedDriverId);
        const chosenCanTake =
          Boolean(chosen) &&
          Boolean(chosen!.isApproved) &&
          (chosen!.status === 'available' || chosen!.status === 'on_ride') &&
          !r.declinedByDriverIds.includes(r.requestedDriverId) &&
          canDriverReceiveRide(chosen!, r);
        if (chosenCanTake) return false;
      }
      const anyEligibleAvailableDrivers = state.drivers.some(
        (d) => d.isApproved && d.status === 'available' && canDriverReceiveRide(d, r)
      );
      if (currentDriver.status === 'on_ride' && anyEligibleAvailableDrivers) {
        return false;
      }
      return true;
    });

    if (candidates.length === 0) return null;
    // Strict First-Priority Sorting:
    // 0. 15-min scheduled redispatches (assigned or urgent)
    // 1. Active scheduled pickups ready to head out NOW
    // 2. Newly booked unaccepted scheduled rides (immediate advance accept)
    // 3. Regular on-demand rides
    candidates.sort((a, b) => {
      const rank = (r: typeof a) => {
        if (r.isScheduled && isScheduledRideIn15MinRedispatchWindow(r, dispatchNowMs)) return 0;
        if (r.isScheduled && r.scheduledAccepted) return 1;
        if (r.isScheduled) return 2;
        return 3;
      };
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return Date.parse(a.scheduledFor || a.createdAt) - Date.parse(b.scheduledFor || b.createdAt);
    });
    return candidates[0];
  }, [state, currentDriver, driverAuth, workspace, dispatchNowMs, cloudTerminalScheduledRideIds]);

  // Keep completed/cancelled scheduled rides synchronized across Phone & Computer even without opening Admin Portal
  useEffect(() => {
    if (!isCloudAdminVerified || !cloudScheduledRidesLoaded || !state) return;
    const cloudById = new Map(cloudScheduledRides.map((c) => [c.rideId, c]));

    // 1. If a scheduled ride was just completed/cancelled on this device (e.g. phone Driver Console),
    // immediately mirror that terminal status to Cloud Firestore so other devices stop dispatching it.
    const terminalLocalToMirror = state.rides.filter((r) => {
      if (!r.isScheduled || !isRideStatusTerminal(r.status)) return false;
      const existingCloud = cloudById.get(r.id);
      if (existingCloud && getRideStatusLifecycleRank(existingCloud.status) >= getRideStatusLifecycleRank(r.status)) {
        return false;
      }
      const key = `${r.id}|${r.status}`;
      return !syncedTerminalToCloudRef.current.has(key);
    });

    if (terminalLocalToMirror.length > 0) {
      void (async () => {
        for (const r of terminalLocalToMirror) {
          const key = `${r.id}|${r.status}`;
          syncedTerminalToCloudRef.current.add(key);
          const ok = await saveCloudScheduledRideRecord({
            rideId: r.id,
            riderId: r.riderId,
            riderName: r.riderName,
            riderPhone: r.riderPhone,
            isGuest: r.isGuest,
            driverId: r.driverId || '',
            driverName: r.driverName || '',
            requestedDriverId: r.requestedDriverId || '',
            pickupAddress: r.pickupAddress,
            pickupLat: r.pickupLat,
            pickupLng: r.pickupLng,
            dropoffAddress: r.dropoffAddress,
            dropoffLat: r.dropoffLat,
            dropoffLng: r.dropoffLng,
            scheduledFor: r.scheduledFor || r.createdAt,
            scheduledAccepted: Boolean(r.scheduledAccepted),
            scheduledAcceptedAt: r.scheduledAcceptedAt || '',
            scheduledDispatchLeadMinutes: r.scheduledDispatchLeadMinutes || 30,
            status: r.status,
            paymentMethod: r.paymentMethod,
            distanceMiles: r.distanceMiles,
            durationMinutes: r.durationMinutes,
            pickupDistanceFromMansfield: r.pickupDistanceFromMansfield,
            dropoffDistanceFromMansfield: r.dropoffDistanceFromMansfield,
            baseMileageFee: Number(r.baseMileageFee || 0),
            baseTimeFee: Number(r.baseTimeFee || 0),
            pickupZoneFee: Number(r.pickupZoneFee || 0),
            dropoffZoneFee: Number(r.dropoffZoneFee || 0),
            needsCarSeat: Boolean(r.needsCarSeat),
            carSeatFee: Number(r.carSeatFee || 0),
            outOfRangeFee: Number(r.outOfRangeFee || 0),
            bookingFee: Number(r.bookingFee || 0),
            discountType: r.discountType || '',
            discountAmount: Number(r.discountAmount || 0),
            tipAmount: Number(r.tipAmount || 0),
            totalFare: Number(r.totalFare || 0),
            driverShare: Number(r.driverShare || 0),
            companyShare: Number(r.companyShare || 0),
            receiptNumber: r.receiptNumber || '',
            businessDate: r.businessDate || '',
            bookedAt: r.createdAt,
          });
          if (!ok) {
            syncedTerminalToCloudRef.current.delete(key);
          }
        }
      })();
    }

    // 2. If Cloud Firestore already marks a scheduled ride completed/cancelled while this server still has it open,
    // immediately push that terminal status into this server's DB when an Admin session is active.
    if (adminAuth?.token && !adminAuth.mustChangePassword) {
      const localById = new Map(state.rides.map((r) => [r.id, r]));
      const terminalCloudToPull = cloudScheduledRides.filter((rec) => {
        if (!rec.rideId || !isRideStatusTerminal(rec.status)) return false;
        const localRide = localById.get(rec.rideId);
        if (!localRide || isRideStatusTerminal(localRide.status)) return false;
        const key = `${rec.rideId}|${rec.status}`;
        return !syncedTerminalFromCloudRef.current.has(key);
      });
      if (terminalCloudToPull.length > 0) {
        for (const rec of terminalCloudToPull) {
          syncedTerminalFromCloudRef.current.add(`${rec.rideId}|${rec.status}`);
        }
        void fetch('/api/admin/scheduled-rides/sync-from-cloud', {
          method: 'POST',
          credentials: 'same-origin',
          headers: getSessionRequestHeaders({
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminAuth.token}`,
          }),
          body: JSON.stringify({ records: terminalCloudToPull }),
        })
          .then((resp) => {
            if (resp.ok) void fetchState();
          })
          .catch(() => {});
      }
    }
  }, [
    isCloudAdminVerified,
    cloudScheduledRidesLoaded,
    cloudScheduledRides,
    state,
    adminAuth,
    saveCloudScheduledRideRecord,
    fetchState,
  ]);

  // Determine if current Rider (or Guest Rider in Rider workspace) should receive full-screen flashing alert:
  // 1) Driver has arrived at pickup (status === 'arrived' && !riderOnWayOut)
  // 2) Permanent 15-Minute Scheduled Ride Redispatch (within 15 min of pickup && !scheduledRedispatch15mRiderAckAt)
  const arrivedRideForRider = useMemo(() => {
    if (!state || workspace !== 'rider') return null;
    if (!currentRider && !riderGuestMode) return null;
    const isMyRide = (r: AppStateSnapshot['rides'][number]) =>
      (Boolean(currentRider) && r.riderId === currentRider!.id) || (riderGuestMode && r.isGuest);

    const arrived = state.rides.find(
      (r) => isMyRide(r) && r.status === 'arrived' && !r.riderOnWayOut
    );
    if (arrived) return arrived;

    const scheduled15m = state.rides
      .filter(
        (r) =>
          isMyRide(r) &&
          r.isScheduled &&
          r.scheduledFor &&
          !cloudTerminalScheduledRideIds.has(r.id) &&
          ['requested', 'accepted', 'queued'].includes(r.status) &&
          isScheduledRideIn15MinRedispatchWindow(r, dispatchNowMs) &&
          !r.scheduledRedispatch15mRiderAckAt
      )
      .sort(
        (a, b) =>
          Date.parse(a.scheduledFor || a.createdAt) - Date.parse(b.scheduledFor || b.createdAt)
      );
    return scheduled15m[0] || null;
  }, [state, currentRider, riderGuestMode, workspace, dispatchNowMs, cloudTerminalScheduledRideIds]);

  // Driver active ride (used for Supervisor Chat ride reference)
  const driverActiveRide = useMemo(() => {
    if (!state || !currentDriver) return null;
    return (
      state.rides.find(
        (r) =>
          r.driverId === currentDriver.userId &&
          ['accepted', 'arrived', 'in_progress', 'at_stop'].includes(r.status)
      ) || null
    );
  }, [state, currentDriver]);

  const postJson = async (url: string, body?: object, includeDriverAuth = false) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (includeDriverAuth && driverAuth?.token) {
      headers.Authorization = `Bearer ${driverAuth.token}`;
    }
    await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(body || {}),
    });
    await fetchState();
  };

  const handleRiderSignOut = async () => {
    if (riderAuth?.token) {
      try {
        await fetch('/api/auth/rider-logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${riderAuth.token}` },
        });
      } catch {
        // Best-effort sign-out
      }
    }
    setRiderAuth(null);
    setRiderGuestMode(false);
    await fetchState();
  };

  const handleDriverSignOut = async () => {
    if (driverAuth?.token) {
      try {
        const res = await fetch('/api/auth/driver-logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: getSessionRequestHeaders({ Authorization: `Bearer ${driverAuth.token}` }),
        });
        const data = await res.json();
        if (!res.ok) {
          setGlobalNotice({
            type: 'error',
            message: data.error || 'Unable to complete driver sign-out right now.',
          });
          return;
        }
        if (data.autoPaySettlement?.message) {
          setGlobalNotice({
            type: 'success',
            message: data.autoPaySettlement.message,
          });
        }
      } catch {
        // Proceed with local sign-out
      }
    }
    setDriverAuth(null);
    await fetchState();
  };

  const handleAdminSignOut = async () => {
    if (adminAuth?.token) {
      try {
        await fetch('/api/auth/admin-logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: getSessionRequestHeaders({ Authorization: `Bearer ${adminAuth.token}` }),
        });
      } catch {
        // Best-effort sign-out
      }
    }
    setAdminAuth(null);
    setJackNeedsModeSelection(false);
    await fetchState();
  };

  // Main Admin Jack (admin-2) keeps his Admin/Supervisor Chat session active simultaneously with Driver!
  // All other Admins have their Admin session signed out automatically (one active account at a time).
  const handleAdminOpenDriverConsole = async () => {
    if (!currentAdmin || !adminAuth) return;
    const res = await fetch('/api/admin/driver-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getSessionRequestHeaders({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminAuth.token}`,
      }),
      body: JSON.stringify({ adminId: currentAdmin.id }),
    });
    if (res.ok) {
      const data = await res.json();
      if (!data.keptAdminSession) {
        setAdminAuth(null);
      }
      setDriverAuth({
        token: data.token,
        driverId: data.driverId,
        driverName: data.driverName,
        mustChangePassword: false,
      });
      setGlobalNotice({
        type: 'success',
        message: data.keptAdminSession
          ? 'Driver Console opened while keeping Main Admin Jack’s Supervisor Chat & Admin session active simultaneously.'
          : 'Switched to Driver Console. Your Admin session was signed out automatically (one active account at a time).',
      });
      setWorkspace('driver');
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-slate-50 text-slate-900">
      {/* TOP BAR CONTRACT: 3 clean single-line zones */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white">
        <div
          className={`mx-auto flex max-w-7xl items-center justify-between ${
            isPhoneCompact
              ? phone.isLandscape
                ? 'gap-3 px-3 py-1.5'
                : 'gap-3 px-3 py-2'
              : 'gap-8 px-4 sm:px-6 py-3'
          }`}
        >
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setWorkspace('home')}
            className="flex items-center gap-2 text-left whitespace-nowrap shrink-0 cursor-pointer"
          >
            <img
              src="/pwa-192x192.png"
              alt="24/7 Rides — The RideShare that cares"
              className={`${
                isPhoneCompact ? 'h-8 w-8 rounded-lg' : 'h-10 w-10 rounded-xl'
              } object-contain border border-slate-200 bg-white p-0.5 shadow-2xs`}
            />
            <span
              className={`font-display ${
                isPhoneCompact ? 'text-base' : 'text-lg'
              } font-extrabold tracking-tight text-blue-800 whitespace-nowrap shrink-0`}
            >
              24/7 Rides
            </span>
          </button>

          {/* Zone 2: Concise Single-Line Workspace Navigation Links */}
          <nav
            className={`flex items-center ${
              isPhoneCompact ? 'gap-3 text-xs sm:text-sm' : 'gap-5 sm:gap-7 text-sm'
            } font-semibold text-slate-600 overflow-x-auto`}
          >
            {(
              [
                { id: 'home', label: 'Price Estimator' },
                { id: 'rider', label: 'Rider App' },
                { id: 'driver', label: 'Driver App' },
                { id: 'admin', label: 'Admin App' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'rider') setRiderAuthInitialTab('login');
                  setWorkspace(item.id);
                }}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                  workspace === item.id
                    ? 'border-blue-700 text-blue-800 font-bold'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 Primary Action (Home Screen Shortcut Icon for Chrome & Safari) */}
          <div className="shrink-0">
            <PWAInstallButton
              workspace={workspace === 'home' ? 'rider' : workspace}
              autoPromptPlatform={autoInstallPlatform}
              onOpenQRModal={() => {
                setQrDefaultTab(
                  workspace === 'driver'
                    ? 'driver'
                    : workspace === 'admin'
                      ? 'admin'
                      : workspace === 'home'
                        ? 'website'
                        : 'rider'
                );
                setQrOpen(true);
              }}
            />
          </div>
        </div>
      </header>

      {/* Role Status Bar + Upper-Left Supervisor Message Button */}
      {state && (
        <div className="border-b border-slate-200 bg-slate-100/80">
          <div
            className={`mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 text-xs ${
              isPhoneCompact ? 'px-3 py-1.5' : 'px-4 sm:px-6 py-2'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2.5 text-slate-600 font-medium">
              {/* Upper-Left Supervisor Message Button */}
              {(() => {
                const onlineSupervisors = state.onlineAdmins.filter((a) => a.isOnline);
                const isRestrictedOtherAdmin =
                  workspace === 'admin' &&
                  currentAdmin &&
                  currentAdmin.role !== 'admin' &&
                  currentAdmin.role !== 'co_admin';
                if (isRestrictedOtherAdmin) return null;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      if (workspace === 'admin') {
                        setAdminChatJumpNonce((n) => n + 1);
                      } else {
                        setSupervisorChatOpen(true);
                      }
                    }}
                    title="Send a message to the online Supervisor (Admin numbers masked; customer number shown to Supervisor)"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-700 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-blue-800 shadow-xs transition-colors cursor-pointer"
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                    <span>Supervisor</span>
                    <span
                      className={`h-2 w-2 rounded-full ${
                        onlineSupervisors.length > 0 ? 'bg-emerald-400' : 'bg-slate-400'
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                );
              })()}

              {workspace === 'rider' && (
                <div className="flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5 text-blue-700" />
                  {currentRider ? (
                    <span className="font-bold text-slate-900">
                      Signed in as {currentRider.name}
                    </span>
                  ) : riderGuestMode ? (
                    <span className="font-bold text-amber-800">One-Time Guest Checkout</span>
                  ) : (
                    <span>Rider Login Required</span>
                  )}
                </div>
              )}

              {workspace === 'driver' && (
                <div className="flex items-center gap-1.5">
                  <Car className="h-3.5 w-3.5 text-blue-700" />
                  {currentDriver && driverAuth && !driverAuth.mustChangePassword ? (
                    <span className="font-bold text-slate-900">
                      Driver: {currentDriver.name} ({currentDriver.status.replace(/_/g, ' ')})
                    </span>
                  ) : (
                    <span>Driver Login Required</span>
                  )}
                </div>
              )}

              {isPhoneCompact &&
                ((workspace === 'driver' && (!currentDriver || !driverAuth || driverAuth.mustChangePassword)) ||
                  (workspace === 'rider' && (!currentRider && !riderGuestMode))) && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-900">
                    <Smartphone className="h-3 w-3 text-blue-700 shrink-0" />
                    <span>
                      {phone.platformLabel} · {phone.isLandscape ? 'Landscape' : 'Portrait'}
                    </span>
                  </span>
                )}

              {workspace === 'admin' && (
                <div className="flex items-center gap-2">
                  <Shield className="h-3.5 w-3.5 text-blue-700" />
                  {currentAdmin && adminAuth && !adminAuth.mustChangePassword ? (
                    <span className="font-bold text-slate-900">
                      {currentAdmin.name} ({currentAdmin.adminTitle || 'Supervisor'})
                    </span>
                  ) : (
                    <span>Admin Login Required</span>
                  )}
                </div>
              )}

              {/* Simultaneous Dual-Session Quick Switch for Main Admin Jack (Chat + Driver active together) */}
              {adminAuth?.adminId === 'admin-2' && driverAuth?.driverId === 'admin-2' && (
                <button
                  type="button"
                  onClick={() => {
                    if (workspace === 'admin') {
                      setWorkspace('driver');
                    } else {
                      setWorkspace('admin');
                      setAdminChatJumpNonce((n) => n + 1);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-extrabold text-white hover:bg-emerald-800 cursor-pointer"
                >
                  {workspace === 'admin' ? (
                    <>
                      <Car className="h-3 w-3" />
                      <span>Driver Active · Open Driver</span>
                    </>
                  ) : (
                    <>
                      <MessageSquare className="h-3 w-3" />
                      <span>Chat Active · Open Admin Chat</span>
                    </>
                  )}
                </button>
              )}

              {/* Compact non-intrusive Update Ready trigger if Driver/Admin snoozed the banner */}
              {updateAvailable && bannerSnoozed && keepDriverOrAdminAwake && (
                <button
                  type="button"
                  onClick={reopenBanner}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-100 px-2.5 py-1 text-[11px] font-extrabold text-blue-900 hover:bg-blue-200 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3 shrink-0" />
                  <span>Update Ready — Refresh When Safe</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5 text-slate-600">
              <span>Mansfield, OH · 24/7 Supervisor</span>
              {!(
                workspace === 'admin' &&
                currentAdmin &&
                currentAdmin.role !== 'admin' &&
                currentAdmin.role !== 'co_admin'
              ) && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (workspace === 'admin') {
                        setAdminChatJumpNonce((n) => n + 1);
                      } else {
                        setSupervisorChatOpen(true);
                      }
                    }}
                    className="inline-flex items-center gap-1 font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    <span>Supervisor Chat</span>
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      setQrDefaultTab('website');
                      setQrOpen(true);
                    }}
                    className="inline-flex items-center gap-1 font-bold text-slate-700 hover:text-blue-800 hover:underline cursor-pointer"
                  >
                    <QrCode className="h-3.5 w-3.5 text-blue-700" />
                    <span>Website &amp; App QRs</span>
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setCloudModalOpen(true)}
                    className="inline-flex items-center gap-1 font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
                  >
                    <Cloud className="h-3.5 w-3.5" />
                    <span>
                      {firebaseUser
                        ? firebaseUser.displayName?.split(' ')[0] || 'Cloud Synced'
                        : 'Google Sign-In'}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Non-Disruptive Safe Update Notification Banner for Signed-In Drivers & Admins */}
      {updateAvailable && !bannerSnoozed && keepDriverOrAdminAwake && (
        <AppUpdateBanner
          roleLabel={
            driverAuth && !driverAuth.mustChangePassword && adminAuth && !adminAuth.mustChangePassword
              ? 'Driver & Admin'
              : adminAuth && !adminAuth.mustChangePassword
                ? 'Admin'
                : 'Driver'
          }
          isOnActiveTrip={Boolean(driverActiveRide || incomingRideForDriver)}
          isApplyingUpdate={isApplyingUpdate}
          onRefreshNow={() => {
            void applyUpdateSafely({
              activeTokens: activeDriverAdminTokens,
              workspace,
            });
          }}
          onRemindLater={snoozeBanner}
        />
      )}

      {/* Global Auto-Pay / Session Notice Banner */}
      {globalNotice && (
        <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 pt-4">
          <div
            className={`rounded-2xl border px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
              globalNotice.type === 'success'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                : 'border-red-300 bg-red-50 text-red-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{globalNotice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setGlobalNotice(null)}
              className="rounded-lg p-1 hover:bg-black/5 cursor-pointer"
              aria-label="Dismiss notice"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* MAIN CONTENT VIEWPORT */}
      <main
        className={`mx-auto w-full max-w-7xl flex-1 ${
          isPhoneCompact
            ? phone.isLandscape
              ? 'px-3 py-2.5'
              : 'px-2.5 py-3'
            : 'px-4 sm:px-6 py-6'
        }`}
      >
        {workspace !== 'admin' && !(phone.isPhone && phone.isLandscape) && (
          <MobileAppInstallBanner
            workspace={workspace === 'home' ? 'rider' : workspace}
            onOpenQRModal={() => {
              setQrDefaultTab(
                workspace === 'driver' ? 'driver' : workspace === 'home' ? 'website' : 'rider'
              );
              setQrOpen(true);
            }}
          />
        )}
        {workspace === 'home' ? (
          <PublicLandingSimulator
            onOpenRiderSignUp={() => {
              setRiderAuthInitialTab('signup');
              setRiderGuestMode(false);
              setWorkspace('rider');
            }}
            onOpenRiderApp={() => {
              setRiderAuthInitialTab('login');
              setWorkspace('rider');
            }}
            onOpenDriverApp={() => setWorkspace('driver')}
            onOpenAdminApp={() => setWorkspace('admin')}
            onOpenQR={() => {
              setQrDefaultTab('website');
              setQrOpen(true);
            }}
          />
        ) : loading || !state ? (
          <div className="space-y-4">
            <div className="h-24 animate-pulse rounded-2xl bg-slate-200" />
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 h-96 animate-pulse rounded-2xl bg-slate-200" />
              <div className="lg:col-span-5 h-96 animate-pulse rounded-2xl bg-slate-200" />
            </div>
          </div>
        ) : workspace === 'rider' ? (
          (!currentRider && !riderGuestMode) || riderAuth?.mustChangePassword ? (
            <RiderAuthGate
              auth={riderAuth}
              employees={state.employees}
              initialTab={riderAuthInitialTab}
              onAuthenticated={(session) => {
                setRiderGuestMode(false);
                setRiderAuth(session);
              }}
              onPasswordChanged={() => {
                setRiderAuth((prev) => (prev ? { ...prev, mustChangePassword: false } : null));
              }}
              onContinueOneTimeAfterReset={() => {
                setRiderAuth((prev) => (prev ? { ...prev, mustChangePassword: false } : null));
              }}
              onSignOut={handleRiderSignOut}
              onContinueAsGuest={() => {
                setRiderAuth(null);
                setRiderGuestMode(true);
              }}
              onRefreshState={fetchState}
            />
          ) : (
            <RiderView
              state={state}
              currentRider={currentRider}
              riderAuthToken={riderAuth?.token || null}
              guestOnlyMode={riderGuestMode}
              onSignOut={handleRiderSignOut}
              onExitGuestMode={() => setRiderGuestMode(false)}
              onRefresh={fetchState}
              onOpenQR={() => {
                setQrDefaultTab('rider');
                setQrOpen(true);
              }}
            />
          )
        ) : workspace === 'driver' ? (
          !driverAuth || driverAuth.mustChangePassword || !currentDriver ? (
            restoringSession || (Boolean(driverAuth) && !driverAuth?.mustChangePassword && !currentDriver) ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm font-bold text-slate-600 shadow-xs">
                {restoringSession ? 'Restoring active Driver session...' : 'Syncing Driver Console...'}
              </div>
            ) : (
              <DriverAuthGate
                auth={driverAuth}
                companyContact={state.companyContact}
                onAuthenticated={(session) => {
                  setDriverAuth(session);
                }}
                onPasswordChanged={() => {
                  setDriverAuth((prev) => (prev ? { ...prev, mustChangePassword: false } : null));
                }}
                onSignOut={handleDriverSignOut}
                onRefreshState={fetchState}
              />
            )
          ) : (
            <DriverView
              state={state}
              driver={currentDriver}
              authToken={driverAuth.token}
              inMotionCancelAlert={
                inMotionCancelAlert && inMotionCancelAlert.driverId === currentDriver.userId
                  ? inMotionCancelAlert
                  : null
              }
              onDismissInMotionCancel={() => setInMotionCancelAlert(null)}
              onSignOut={handleDriverSignOut}
              onRefresh={fetchState}
              onOpenQR={() => {
                setQrDefaultTab('driver');
                setQrOpen(true);
              }}
            />
          )
        ) : workspace === 'admin' ? (
          !adminAuth || adminAuth.mustChangePassword || !currentAdmin ? (
            restoringSession || (Boolean(adminAuth) && !adminAuth?.mustChangePassword && !currentAdmin) ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm font-bold text-slate-600 shadow-xs">
                {restoringSession ? 'Restoring active Admin session...' : 'Syncing Admin Portal...'}
              </div>
            ) : (
              <AdminAuthGate
                auth={adminAuth}
                onAuthenticated={(session) => {
                  setAdminAuth(session);
                  setJackNeedsModeSelection(
                    Boolean(session.requiresModeSelection && session.adminId === 'admin-2')
                  );
                }}
                onPasswordChanged={() => {
                  setAdminAuth((prev) => (prev ? { ...prev, mustChangePassword: false } : null));
                }}
                onSignOut={handleAdminSignOut}
              />
            )
          ) : adminAuth.adminId === 'admin-2' && jackNeedsModeSelection ? (
            <JackPostLoginModeModal
              adminToken={adminAuth.token}
              adminName={currentAdmin.name}
              onConfirmed={({ chatSelected, driverSelected, driverSession, needsSafetyChecklist }) => {
                setJackNeedsModeSelection(false);
                if (driverSelected && driverSession) {
                  setDriverAuth(driverSession);
                } else if (!driverSelected && driverAuth?.driverId === 'admin-2') {
                  setDriverAuth(null);
                }
                const summary =
                  chatSelected && driverSelected
                    ? needsSafetyChecklist
                      ? 'Supervisor Chat + Driver both active! Open Driver Console to complete today’s 5-point safety check and go Available.'
                      : 'Supervisor Chat + Driver Mode are both active simultaneously.'
                    : chatSelected
                      ? 'Supervisor Chat is now ON (Driver Mode OFF).'
                      : driverSelected
                        ? 'Driver Mode is now active (Supervisor Chat OFF).'
                        : 'Entered Admin App with both Supervisor Chat and Driver Mode OFF.';
                setGlobalNotice({ type: 'success', message: summary });
                void fetchState();
              }}
            />
          ) : (
            <AdminPortal
              state={state}
              activeAdmin={currentAdmin}
              authToken={adminAuth.token}
              focusChatNonce={adminChatJumpNonce}
              onSignOut={handleAdminSignOut}
              onRefresh={fetchState}
              onSwitchToDriverView={() => {
                void handleAdminOpenDriverConsole();
              }}
            />
          )
        ) : null}
      </main>

      {/* Global Supervisor Chat Modal */}
      {supervisorChatOpen && state && workspace !== 'admin' && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-lg shadow-2xl">
            <AdminChatPanel
              title="Supervisor Chat"
              onClose={() => setSupervisorChatOpen(false)}
              messages={state.chatMessages}
              chatSessions={state.chatSessions}
              currentUserId={
                workspace === 'driver'
                  ? currentDriver?.userId || 'driver-guest'
                  : riderGuestMode || !currentRider
                    ? 'guest-session'
                    : currentRider.id
              }
              currentUserName={
                workspace === 'driver'
                  ? currentDriver?.name || 'Driver'
                  : riderGuestMode || !currentRider
                    ? 'Guest Rider'
                    : currentRider.name
              }
              currentUserRole={workspace === 'driver' ? 'driver' : 'rider'}
              activeRide={workspace === 'driver' ? driverActiveRide : null}
              onSendMessage={async (payload) => {
                const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                const tok = workspace === 'driver' ? driverAuth?.token : riderAuth?.token;
                if (tok) headers.Authorization = `Bearer ${tok}`;
                const res = await fetch('/api/chat', {
                  method: 'POST',
                  headers,
                  body: JSON.stringify(payload),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Unable to send message.');
                await fetchState();
              }}
            />
          </div>
        </div>
      )}

      {/* Clean Quiet Footer */}
      <footer className="border-t border-slate-200 bg-white mt-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 sm:px-6 py-4 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-800">24/7 Rides</span>
            <span>·</span>
            <span>Mansfield, Ohio (20-Mile Pickup Zone)</span>
            <span>·</span>
            <button
              type="button"
              onClick={() => {
                if (workspace === 'admin') {
                  if (currentAdmin?.role === 'admin' || currentAdmin?.role === 'co_admin') {
                    setAdminChatJumpNonce((n) => n + 1);
                  }
                } else {
                  setSupervisorChatOpen(true);
                }
              }}
              className="inline-flex items-center gap-1 font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Supervisor Chat</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setQrDefaultTab('website');
                setQrOpen(true);
              }}
              className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-800 cursor-pointer"
            >
              <QrCode className="h-3.5 w-3.5" />
              Website QR
            </button>
            <button
              type="button"
              onClick={() => {
                setQrDefaultTab('firebase');
                setQrOpen(true);
              }}
              className="inline-flex items-center gap-1 font-semibold text-amber-700 hover:text-amber-800 cursor-pointer"
            >
              <QrCode className="h-3.5 w-3.5" />
              Share Firebase Web Link
            </button>
            <button
              type="button"
              onClick={() => {
                setQrDefaultTab('rider');
                setQrOpen(true);
              }}
              className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-800 cursor-pointer"
            >
              <QrCode className="h-3.5 w-3.5" />
              Rider App QR
            </button>
            <button
              type="button"
              onClick={() => {
                setQrDefaultTab('driver');
                setQrOpen(true);
              }}
              className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-800 cursor-pointer"
            >
              <Smartphone className="h-3.5 w-3.5" />
              Driver App QR
            </button>
            <button
              type="button"
              onClick={() => {
                setQrDefaultTab('admin');
                setQrOpen(true);
              }}
              className="inline-flex items-center gap-1 font-semibold text-slate-800 hover:text-blue-800 cursor-pointer"
            >
              <Shield className="h-3.5 w-3.5 text-blue-700" />
              Admin App QR
            </button>
          </div>
        </div>
      </footer>

      {/* MANDATORY NON-DISABLEABLE FULL-SCREEN FLASHING ALERTS + CLASSIC IPHONE ALARM */}
      <DriverIncomingFlashOverlay
        ride={incomingRideForDriver}
        driverHasActiveRide={Boolean(currentDriver?.activeRideId)}
        driverActiveRideId={currentDriver?.activeRideId || null}
        onAccept={async (rideId) => {
          const acceptedRide = incomingRideForDriver;
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (driverAuth?.token) headers.Authorization = `Bearer ${driverAuth.token}`;
          const res = await fetch(`/api/rides/${rideId}/accept`, {
            method: 'POST',
            credentials: 'same-origin',
            headers,
            body: JSON.stringify({ driverId: currentDriver?.userId }),
          });
          const data = await res.json().catch(() => ({}));
          await fetchState();
          // Launch immediate Google Maps navigation only when ride is now the active 'accepted' pickup and not a past-expired ride
          if (
            res.ok &&
            acceptedRide &&
            data?.status === 'accepted' &&
            !isScheduledRidePastExpired(acceptedRide)
          ) {
            launchFreeGoogleMapsDirections({
              originLat: currentDriver?.lat,
              originLng: currentDriver?.lng,
              destinationAddress: acceptedRide.pickupAddress,
              lat: acceptedRide.pickupLat,
              lng: acceptedRide.pickupLng,
            });
          } else if (res.ok && data?.status === 'queued') {
            setGlobalNotice({
              type: 'success',
              message: acceptedRide?.isScheduled
                ? 'Scheduled ride locked into your #1 Priority Queue! It will launch automatically right after your current drop-off.'
                : 'Ride added to your next queue slot.',
            });
          } else if (res.ok && data?.status === 'scheduled_accepted') {
            setGlobalNotice({
              type: 'success',
              message:
                'Scheduled ride added to My Scheduled Rides! It will auto-redispatch 15 minutes before pickup with #1 priority so you are never late.',
            });
          } else if (!res.ok && data?.error) {
            setGlobalNotice({ type: 'error', message: String(data.error) });
          }
        }}
        onDecline={(rideId) =>
          postJson(`/api/rides/${rideId}/decline`, { driverId: currentDriver?.userId }, true)
        }
      />

      <RiderArrivalFlashOverlay
        ride={arrivedRideForRider}
        onOnWayOut={(rideId) => postJson(`/api/rides/${rideId}/on-way-out`)}
        onScheduledRiderOnWay={(rideId) =>
          postJson(`/api/rides/${rideId}/scheduled-rider-on-way`)
        }
      />

      {/* QR Code & Website / Firebase Web Link Share Modal */}
      <QRShareModal
        isOpen={qrOpen}
        onClose={() => setQrOpen(false)}
        defaultTab={qrDefaultTab}
        isAdmin={Boolean(adminAuth && !adminAuth.mustChangePassword)}
        adminAuthToken={adminAuth?.token || null}
      />

      {/* Firebase Cloud Account & Firestore Sync Modal */}
      <FirebaseCloudModal
        open={cloudModalOpen}
        onClose={() => setCloudModalOpen(false)}
        recentLocalRides={state?.rides || []}
      />

      <OfflineIndicator />
    </div>
  );
}
