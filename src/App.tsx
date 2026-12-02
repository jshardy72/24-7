import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Car,
  CheckCircle2,
  Cloud,
  MessageSquare,
  QrCode,
  Shield,
  Smartphone,
  User,
  X,
} from 'lucide-react';
import type { AppStateSnapshot, UserRole } from './shared/types';
import { canDriverReceiveRide, isScheduledRideReadyForDispatch } from './shared/pricing';
import { RiderView } from './components/RiderView';
import { RiderAuthGate, type RiderAuthSession } from './components/RiderAuthGate';
import { DriverView } from './components/DriverView';
import { DriverAuthGate, type DriverAuthSession } from './components/DriverAuthGate';
import { CarPlayView } from './components/CarPlayView';
import { AdminPortal } from './components/AdminPortal';
import { AdminChatPanel } from './components/AdminChatPanel';
import { AdminAuthGate, type AdminAuthSession } from './components/AdminAuthGate';
import { JackPostLoginModeModal } from './components/JackPostLoginModeModal';
import { QRShareModal, type QRShareTab } from './components/QRShareModal';
import {
  DriverIncomingFlashOverlay,
  RiderArrivalFlashOverlay,
} from './components/FullScreenAlerts';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { FirebaseCloudModal } from './components/FirebaseCloudModal';
import { useFirebase } from './contexts/FirebaseContext';
import { getDefaultInCarSystem, type InCarDisplayMode } from './utils/driverSafety';

type AppWorkspace = 'rider' | 'driver' | 'carplay' | 'admin';

export default function App() {
  // Detect deep link from QR code or car head unit (?app=driver, ?app=carplay, ?app=androidplay)
  const initialWorkspace = useMemo<AppWorkspace>(() => {
    if (typeof window === 'undefined') return 'rider';
    const params = new URLSearchParams(window.location.search);
    const appParam = params.get('app');
    if (appParam === 'driver') return 'driver';
    if (appParam === 'carplay' || appParam === 'androidplay') return 'carplay';
    if (appParam === 'admin') return 'admin';
    return 'rider';
  }, []);

  const autoInstallPlatform = useMemo<'ios' | 'android' | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const installParam = params.get('install');
    if (installParam === 'ios') return 'ios';
    if (installParam === 'android') return 'android';
    return null;
  }, []);

  const [inCarMode, setInCarMode] = useState<InCarDisplayMode>(() => {
    if (typeof window === 'undefined') return 'phone_only';
    const params = new URLSearchParams(window.location.search);
    const appParam = params.get('app');
    if (appParam === 'carplay') return 'apple_carplay';
    if (appParam === 'androidplay') return 'android_play';
    const saved = window.localStorage.getItem('247rides_incar_mode');
    if (saved === 'apple_carplay' || saved === 'android_play' || saved === 'phone_only') {
      return saved;
    }
    return 'phone_only';
  });

  const [autoLaunchCarScreen, setAutoLaunchCarScreen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = window.localStorage.getItem('247rides_incar_autolaunch');
    return saved === null ? true : saved === 'true';
  });
  const [carScreenAutoActivated, setCarScreenAutoActivated] = useState(false);
  const manualExitedCarScreenRef = useRef(false);

  const [workspace, setWorkspace] = useState<AppWorkspace>(initialWorkspace);
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [supervisorChatOpen, setSupervisorChatOpen] = useState(false);
  const [adminChatJumpNonce, setAdminChatJumpNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  // All session tokens are stored strictly in React memory (never localStorage/sessionStorage)
  const [riderAuth, setRiderAuth] = useState<RiderAuthSession | null>(null);
  const [riderGuestMode, setRiderGuestMode] = useState(false);
  const [driverAuth, setDriverAuth] = useState<DriverAuthSession | null>(null);
  const [adminAuth, setAdminAuth] = useState<AdminAuthSession | null>(null);
  const [jackNeedsModeSelection, setJackNeedsModeSelection] = useState(false);
  const sandboxOpeningRef = useRef<{ rider: boolean; driver: boolean; admin: boolean }>({
    rider: false,
    driver: false,
    admin: false,
  });
  const [globalNotice, setGlobalNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [qrDefaultTab, setQrDefaultTab] = useState<QRShareTab>('website');
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const { user: firebaseUser } = useFirebase();

  const roleForFetch: UserRole =
    workspace === 'admin' && adminAuth && !adminAuth.mustChangePassword
      ? adminAuth.role
      : workspace === 'rider'
        ? 'rider'
        : 'driver';

  const roleRef = useRef<UserRole>(roleForFetch);
  roleRef.current = roleForFetch;

  const activeAuthTokenRef = useRef<string | null>(null);
  activeAuthTokenRef.current =
    workspace === 'admin' && adminAuth && !adminAuth.mustChangePassword
      ? adminAuth.token
      : (workspace === 'driver' || workspace === 'carplay') &&
          driverAuth &&
          !driverAuth.mustChangePassword
        ? driverAuth.token
        : workspace === 'rider' && !riderGuestMode && riderAuth && !riderAuth.mustChangePassword
          ? riderAuth.token
          : null;

  const fetchState = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (activeAuthTokenRef.current) {
        headers.Authorization = `Bearer ${activeAuthTokenRef.current}`;
      }
      const res = await fetch(`/api/state?role=${encodeURIComponent(roleRef.current)}`, {
        headers,
      });
      if (!res.ok) return;
      const snapshot: AppStateSnapshot = await res.json();
      setState(snapshot);
    } finally {
      setLoading(false);
    }
  }, []);

  // Refetch whenever role or authenticated session changes
  useEffect(() => {
    fetchState();
  }, [fetchState, roleForFetch, riderAuth, driverAuth, adminAuth]);

  const openSandboxSession = useCallback(
    async (role: 'rider' | 'driver' | 'admin', userId?: string) => {
      if (sandboxOpeningRef.current[role]) return;
      sandboxOpeningRef.current[role] = true;
      try {
        const res = await fetch('/api/auth/open-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role, userId }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (role === 'rider') {
          setRiderGuestMode(false);
          setRiderAuth({
            token: data.token,
            riderId: data.riderId,
            riderName: data.riderName,
            mustChangePassword: false,
          });
        } else if (role === 'driver') {
          setDriverAuth({
            token: data.token,
            driverId: data.driverId,
            driverName: data.driverName,
            mustChangePassword: false,
          });
        } else if (role === 'admin') {
          setAdminAuth({
            token: data.token,
            adminId: data.adminId,
            adminName: data.adminName,
            role: data.role,
            mustChangePassword: false,
            requiresModeSelection: Boolean(data.requiresModeSelection),
          });
          setJackNeedsModeSelection(Boolean(data.requiresModeSelection && data.adminId === 'admin-2'));
        }
      } finally {
        sandboxOpeningRef.current[role] = false;
      }
    },
    []
  );

  // Temporary Sandbox Mode ONLY: bypass all sign-in protocols automatically (full sign-in protocols stay active when Live!)
  const isSandboxMode = Boolean(state?.sandboxMode);
  const prevSandboxModeRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (prevSandboxModeRef.current === true && !isSandboxMode) {
      setRiderAuth(null);
      setRiderGuestMode(false);
      setDriverAuth(null);
    }
    if (state) {
      prevSandboxModeRef.current = isSandboxMode;
    }
  }, [state, isSandboxMode]);

  useEffect(() => {
    if (!isSandboxMode) return;
    if (workspace === 'rider' && !riderAuth && !riderGuestMode) {
      void openSandboxSession('rider');
    } else if ((workspace === 'driver' || workspace === 'carplay') && !driverAuth) {
      void openSandboxSession('driver');
    } else if (workspace === 'admin' && !adminAuth) {
      void openSandboxSession('admin');
    }
  }, [isSandboxMode, workspace, riderAuth, riderGuestMode, driverAuth, adminAuth, openSandboxSession]);

  // Real-time WebSocket subscription with auto-reconnect
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onmessage = () => {
        fetchState();
      };
      ws.onclose = () => {
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [fetchState]);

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

  // 10-second dispatch clock so scheduled rides automatically alert drivers right at T-30 min before pickup
  const [dispatchNowMs, setDispatchNowMs] = useState<number>(() => Date.now());
  const hasPendingScheduledRides = useMemo(
    () => Boolean(state?.rides.some((r) => r.status === 'requested' && r.isScheduled && r.scheduledFor)),
    [state?.rides]
  );
  useEffect(() => {
    if (!hasPendingScheduledRides) return;
    setDispatchNowMs(Date.now());
    const t = window.setInterval(() => setDispatchNowMs(Date.now()), 10_000);
    return () => window.clearInterval(t);
  }, [hasPendingScheduledRides]);

  // Determine if current authenticated Driver (in Driver or CarPlay workspace) should receive full-screen flashing incoming ride alert
  const incomingRideForDriver = useMemo(() => {
    if (!state || !currentDriver || !driverAuth || driverAuth.mustChangePassword) return null;
    if (workspace !== 'driver' && workspace !== 'carplay') return null;
    if (!currentDriver.isApproved) return null;
    if (currentDriver.status !== 'available' && currentDriver.status !== 'on_ride') return null;
    if (currentDriver.activeRideId && currentDriver.queuedRideId) return null;

    return (
      state.rides.find((r) => {
        if (r.status !== 'requested') return false;
        if (r.declinedByDriverIds.includes(currentDriver.userId)) return false;
        // Scheduled rides only enter active dispatch 30 minutes prior to pickup so a driver is never late
        if (r.isScheduled && !isScheduledRideReadyForDispatch(r, dispatchNowMs)) return false;
        // Enforce 2-checkmark onboarding queue rules:
        // - Regular-only drivers NEVER receive VIP/Senior/Veteran rides
        // - Only Jack, Mandi, or drivers with BOTH Driver + VIP Rides checked receive VIP rides
        if (!canDriverReceiveRide(currentDriver, r)) return false;
        if (r.requestedDriverId) {
          if (r.requestedDriverId === currentDriver.userId) return true;
          // If the chosen driver is offline, ineligible, already declined, or pickup is <=15m away,
          // automatically fall back to the first available eligible driver so a driver is never late!
          const chosen = state.drivers.find((d) => d.userId === r.requestedDriverId);
          const chosenCanTake =
            Boolean(chosen) &&
            Boolean(chosen!.isApproved) &&
            (chosen!.status === 'available' || chosen!.status === 'on_ride') &&
            !r.declinedByDriverIds.includes(r.requestedDriverId) &&
            canDriverReceiveRide(chosen!, r);
          const minsUntilPickup =
            r.isScheduled && r.scheduledFor
              ? (Date.parse(r.scheduledFor) - dispatchNowMs) / 60_000
              : Infinity;
          if (chosenCanTake && !(r.isScheduled && minsUntilPickup <= 15)) {
            return false;
          }
        }
        const anyEligibleAvailableDrivers = state.drivers.some(
          (d) => d.isApproved && d.status === 'available' && canDriverReceiveRide(d, r)
        );
        if (currentDriver.status === 'on_ride' && anyEligibleAvailableDrivers) {
          return false;
        }
        return true;
      }) || null
    );
  }, [state, currentDriver, driverAuth, workspace, dispatchNowMs]);

  // Determine if current Rider (or Guest Rider in Rider workspace) should receive full-screen flashing arrival alert
  const arrivedRideForRider = useMemo(() => {
    if (!state || workspace !== 'rider') return null;
    if (!currentRider && !riderGuestMode) return null;
    return (
      state.rides.find(
        (r) =>
          ((currentRider && r.riderId === currentRider.id) || (riderGuestMode && r.isGuest)) &&
          r.status === 'arrived' &&
          !r.riderOnWayOut
      ) || null
    );
  }, [state, currentRider, riderGuestMode, workspace]);

  // Driver active & queued rides for CarPlay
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

  const driverQueuedRide = useMemo(() => {
    if (!state || !currentDriver) return null;
    return (
      state.rides.find(
        (r) => r.driverId === currentDriver.userId && r.status === 'queued'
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
          headers: { Authorization: `Bearer ${driverAuth.token}` },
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
          headers: { Authorization: `Bearer ${adminAuth.token}` },
        });
      } catch {
        // Best-effort sign-out
      }
    }
    setAdminAuth(null);
    setJackNeedsModeSelection(false);
    await fetchState();
  };

  const handleSelectInCarMode = (mode: InCarDisplayMode, launchImmediately = false) => {
    setInCarMode(mode);
    try {
      window.localStorage.setItem('247rides_incar_mode', mode);
    } catch {
      // Ignore storage restrictions
    }
    if (mode !== 'phone_only' && (launchImmediately || autoLaunchCarScreen)) {
      manualExitedCarScreenRef.current = false;
      setCarScreenAutoActivated(true);
      setWorkspace('carplay');
    } else if (mode === 'phone_only' && workspace === 'carplay') {
      manualExitedCarScreenRef.current = true;
      setWorkspace('driver');
    }
  };

  const handleToggleAutoLaunchCarScreen = (enabled: boolean) => {
    setAutoLaunchCarScreen(enabled);
    try {
      window.localStorage.setItem('247rides_incar_autolaunch', String(enabled));
    } catch {
      // Ignore storage restrictions
    }
  };

  // Automatically place 24/7 Rides onto CarPlay / Android Play Car Screen when activated & authenticated
  useEffect(() => {
    if (
      workspace === 'driver' &&
      driverAuth &&
      !driverAuth.mustChangePassword &&
      currentDriver &&
      autoLaunchCarScreen &&
      (inCarMode === 'apple_carplay' || inCarMode === 'android_play') &&
      !manualExitedCarScreenRef.current
    ) {
      setCarScreenAutoActivated(true);
      setWorkspace('carplay');
    }
  }, [workspace, driverAuth, currentDriver, autoLaunchCarScreen, inCarMode]);

  const activeInCarSystem: 'apple_carplay' | 'android_play' =
    inCarMode === 'android_play'
      ? 'android_play'
      : inCarMode === 'apple_carplay'
        ? 'apple_carplay'
        : getDefaultInCarSystem();

  // Main Admin Jack (admin-2) keeps his Admin/Supervisor Chat session active simultaneously with Driver!
  // All other Admins have their Admin session signed out automatically (one active account at a time).
  const handleAdminOpenDriverConsole = async () => {
    if (!currentAdmin || !adminAuth) return;
    const res = await fetch('/api/admin/driver-session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminAuth.token}`,
      },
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
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* TOP BAR CONTRACT: 3 clean single-line zones separated by gap-8 */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 sm:px-6 py-3">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setWorkspace('rider')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer"
          >
            <img
              src="/pwa-192x192.png"
              alt="24/7 Rides — The RideShare that cares"
              className="h-10 w-10 rounded-xl object-contain border border-slate-200 bg-white p-0.5 shadow-2xs"
            />
            <span className="font-display text-lg font-extrabold tracking-tight text-blue-800 whitespace-nowrap shrink-0">
              24/7 Rides
            </span>
          </button>

          {/* Zone 2: 4 Concise Single-Line Workspace Navigation Links */}
          <nav className="flex items-center gap-5 sm:gap-7 text-sm font-semibold text-slate-600 overflow-x-auto">
            {(
              [
                { id: 'rider', label: 'Rider App' },
                { id: 'driver', label: 'Driver App' },
                { id: 'carplay', label: 'CarPlay / Android Play' },
                { id: 'admin', label: 'Admin Portal' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'carplay') {
                    manualExitedCarScreenRef.current = false;
                    if (inCarMode === 'phone_only') {
                      const defaultSys = getDefaultInCarSystem();
                      setInCarMode(defaultSys);
                      try {
                        window.localStorage.setItem('247rides_incar_mode', defaultSys);
                      } catch {
                        // Ignore
                      }
                    }
                    setCarScreenAutoActivated(true);
                  }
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

          {/* Zone 3: 1 Primary Action (PWA Install / App Store Smart OS QR) */}
          <div className="shrink-0">
            <PWAInstallButton
              autoPromptPlatform={autoInstallPlatform}
              onOpenQRModal={() => {
                setQrDefaultTab(workspace === 'rider' ? 'rider' : 'website');
                setQrOpen(true);
              }}
            />
          </div>
        </div>
      </header>

      {/* Role Status Bar + Upper-Left Supervisor Message Button */}
      {state && (
        <div className="border-b border-slate-200 bg-slate-100/80">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-2 text-xs">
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

              {(workspace === 'driver' || workspace === 'carplay') && (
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

              {workspace === 'admin' && (
                <div className="flex items-center gap-2">
                  <Shield className="h-3.5 w-3.5 text-blue-700" />
                  {currentAdmin && adminAuth && !adminAuth.mustChangePassword ? (
                    <span className="font-bold text-slate-900">
                      {currentAdmin.name} ({currentAdmin.adminTitle || 'Supervisor'})
                    </span>
                  ) : (
                    <span>{isSandboxMode ? 'Opening Sandbox Admin...' : 'Admin Login Required'}</span>
                  )}
                </div>
              )}

              {/* Temporary Sandbox Account Switcher (Visible ONLY while Sandbox Mode is active; removed when Live) */}
              {isSandboxMode && (
                <div className="flex items-center gap-1.5 pl-2 border-l border-slate-200">
                  <span className="font-extrabold uppercase tracking-wider text-[10px] text-amber-800">
                    Sandbox:
                  </span>
                  {workspace === 'admin' && (
                    <select
                      aria-label="Sandbox Admin Switcher"
                      value={adminAuth?.adminId || ''}
                      onChange={(e) => {
                        if (e.target.value) void openSandboxSession('admin', e.target.value);
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-800 cursor-pointer"
                    >
                      {state.users
                        .filter((u) => u.role === 'admin' || u.role === 'co_admin')
                        .map((adm) => (
                          <option key={adm.id} value={adm.id}>
                            {adm.name} ({adm.id === 'admin-2' ? 'Main Admin' : 'Admin'} · {adm.phone})
                          </option>
                        ))}
                    </select>
                  )}
                  {(workspace === 'driver' || workspace === 'carplay') && (
                    <select
                      aria-label="Sandbox Driver Switcher"
                      value={driverAuth?.driverId || ''}
                      onChange={(e) => {
                        if (e.target.value) void openSandboxSession('driver', e.target.value);
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-800 cursor-pointer"
                    >
                      {state.drivers
                        .filter((d) => !d.blockedFromAllApps && d.employmentStatus !== 'terminated')
                        .map((d) => (
                          <option key={d.userId} value={d.userId}>
                            {d.name}
                          </option>
                        ))}
                    </select>
                  )}
                  {workspace === 'rider' && (
                    <select
                      aria-label="Sandbox Rider Switcher"
                      value={riderAuth?.riderId || ''}
                      onChange={(e) => {
                        if (e.target.value) void openSandboxSession('rider', e.target.value);
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-800 cursor-pointer"
                    >
                      {riders.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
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
                    <span>Website &amp; Firebase QR</span>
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
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 py-6">
        {loading || !state ? (
          <div className="space-y-4">
            <div className="h-24 animate-pulse rounded-2xl bg-slate-200" />
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 h-96 animate-pulse rounded-2xl bg-slate-200" />
              <div className="lg:col-span-5 h-96 animate-pulse rounded-2xl bg-slate-200" />
            </div>
          </div>
        ) : workspace === 'rider' ? (
          (!currentRider && !riderGuestMode) || riderAuth?.mustChangePassword ? (
            isSandboxMode ? (
              <div className="h-48 animate-pulse rounded-2xl bg-slate-200" />
            ) : (
              <RiderAuthGate
                auth={riderAuth}
                employees={state.employees}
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
            )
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
        ) : workspace === 'driver' || workspace === 'carplay' ? (
          !driverAuth || driverAuth.mustChangePassword || !currentDriver ? (
            isSandboxMode ? (
              <div className="h-48 animate-pulse rounded-2xl bg-slate-200" />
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
          ) : workspace === 'driver' ? (
            <DriverView
              state={state}
              driver={currentDriver}
              authToken={driverAuth.token}
              inCarMode={inCarMode}
              autoLaunchCarScreen={autoLaunchCarScreen}
              onSelectInCarMode={handleSelectInCarMode}
              onToggleAutoLaunchCarScreen={handleToggleAutoLaunchCarScreen}
              onSignOut={handleDriverSignOut}
              onRefresh={fetchState}
              onEnterCarPlay={() => {
                manualExitedCarScreenRef.current = false;
                if (inCarMode === 'phone_only') {
                  handleSelectInCarMode(getDefaultInCarSystem(), true);
                } else {
                  setCarScreenAutoActivated(true);
                  setWorkspace('carplay');
                }
              }}
              onOpenQR={() => {
                setQrDefaultTab('driver');
                setQrOpen(true);
              }}
            />
          ) : (
            <CarPlayView
              driver={currentDriver}
              authToken={driverAuth.token}
              businessDate={state.businessDate}
              onRefresh={fetchState}
              inCarSystem={activeInCarSystem}
              autoActivated={carScreenAutoActivated}
              incomingRide={incomingRideForDriver}
              activeRide={driverActiveRide}
              queuedRide={driverQueuedRide}
              onChangeInCarSystem={(sys) => handleSelectInCarMode(sys, false)}
              onSwitchToPhoneOnly={() => handleSelectInCarMode('phone_only', false)}
              onExitCarPlay={() => {
                manualExitedCarScreenRef.current = true;
                setWorkspace('driver');
              }}
              onStatusAction={(action) =>
                postJson(`/api/drivers/${currentDriver.userId}/status`, { action }, true)
              }
              onAcceptRide={(rideId) =>
                postJson(`/api/rides/${rideId}/accept`, { driverId: currentDriver.userId }, true)
              }
              onDeclineRide={(rideId) =>
                postJson(`/api/rides/${rideId}/decline`, { driverId: currentDriver.userId }, true)
              }
              onArrived={(rideId) => postJson(`/api/rides/${rideId}/arrived`, {}, true)}
              onCashPaid={(rideId) => postJson(`/api/rides/${rideId}/cash-paid`, {}, true)}
              onStartRide={(rideId) => postJson(`/api/rides/${rideId}/start`, {}, true)}
              onStopArrived={(rideId) => postJson(`/api/rides/${rideId}/stop-arrived`, {}, true)}
              onStopProceed={(rideId) => postJson(`/api/rides/${rideId}/stop-proceed`, {}, true)}
              onCompleteRide={(rideId) => postJson(`/api/rides/${rideId}/complete`, {}, true)}
              onCancelDriver={(rideId, reason, opts) =>
                postJson(
                  `/api/rides/${rideId}/cancel-driver`,
                  {
                    reason,
                    childrenWithoutSeat: opts?.childrenWithoutSeat,
                    attemptedEntryWithoutSeat: opts?.attemptedEntryWithoutSeat,
                  },
                  true
                )
              }
              onFlagBanned={(rideId) => postJson(`/api/rides/${rideId}/flag-banned`, {}, true)}
              onQuickAdminPing={() =>
                postJson(
                  '/api/chat',
                  {
                    threadKey: currentDriver.userId,
                    senderId: currentDriver.userId,
                    senderName: currentDriver.name,
                    senderRole: 'driver',
                    rideId: driverActiveRide?.id || null,
                    message: `${activeInCarSystem === 'android_play' ? 'Android Play' : 'CarPlay'} Quick Ping: Please contact me regarding my current dispatch.`,
                  },
                  true
                )
              }
            />
          )
        ) : workspace === 'admin' ? (
          !adminAuth || adminAuth.mustChangePassword || !currentAdmin ? (
            isSandboxMode ? (
              <div className="h-48 animate-pulse rounded-2xl bg-slate-200" />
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
                        : 'Entered Admin Portal with both Supervisor Chat and Driver Mode OFF.';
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
                workspace === 'driver' || workspace === 'carplay'
                  ? currentDriver?.userId || 'driver-guest'
                  : riderGuestMode || !currentRider
                    ? 'guest-session'
                    : currentRider.id
              }
              currentUserName={
                workspace === 'driver' || workspace === 'carplay'
                  ? currentDriver?.name || 'Driver'
                  : riderGuestMode || !currentRider
                    ? 'Guest Rider'
                    : currentRider.name
              }
              currentUserRole={
                workspace === 'driver' || workspace === 'carplay' ? 'driver' : 'rider'
              }
              activeRide={
                workspace === 'driver' || workspace === 'carplay' ? driverActiveRide : null
              }
              onSendMessage={async (payload) => {
                const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                const tok =
                  workspace === 'driver' || workspace === 'carplay'
                    ? driverAuth?.token
                    : riderAuth?.token;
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
            <span>Mansfield, Ohio (30-Mile Pickup Zone)</span>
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
              Rider QR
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
              Driver QR
            </button>
          </div>
        </div>
      </footer>

      {/* MANDATORY NON-DISABLEABLE FULL-SCREEN FLASHING ALERTS + CLASSIC IPHONE ALARM */}
      <DriverIncomingFlashOverlay
        ride={incomingRideForDriver}
        onAccept={(rideId) =>
          postJson(`/api/rides/${rideId}/accept`, { driverId: currentDriver?.userId }, true)
        }
        onDecline={(rideId) =>
          postJson(`/api/rides/${rideId}/decline`, { driverId: currentDriver?.userId }, true)
        }
      />

      <RiderArrivalFlashOverlay
        ride={arrivedRideForRider}
        onOnWayOut={(rideId) => postJson(`/api/rides/${rideId}/on-way-out`)}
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
