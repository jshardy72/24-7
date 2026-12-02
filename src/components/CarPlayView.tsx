import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BatteryCharging,
  BatteryWarning,
  Car,
  CheckCircle2,
  Clock,
  Coffee,
  DollarSign,
  ExternalLink,
  Flag,
  LogOut,
  MapPin,
  Maximize2,
  MessageSquare,
  Minimize2,
  Navigation,
  Power,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import type { DriverProfile, RideRecord } from '../shared/types';
import {
  buildGoogleMapsAppUrls,
  buildGoogleMapsAreaUrls,
  buildNavigationUrl,
  computeLiveWaitTimer,
  getNavAppLabel,
} from '../utils/alarmAudio';
import { getPhoneGpsPosition } from '../utils/phoneGps';
import { useDriverDeviceSafety } from '../utils/driverSafety';
import { DailySafetyChecklistModal } from './DailySafetyChecklistModal';

interface CarPlayViewProps {
  driver: DriverProfile;
  authToken: string;
  businessDate: string;
  onRefresh: () => Promise<void>;
  inCarSystem: 'apple_carplay' | 'android_play';
  autoActivated?: boolean;
  incomingRide: RideRecord | null;
  activeRide: RideRecord | null;
  queuedRide: RideRecord | null;
  onChangeInCarSystem: (system: 'apple_carplay' | 'android_play') => void;
  onSwitchToPhoneOnly: () => void;
  onExitCarPlay: () => void;
  onStatusAction: (action: 'go_online' | 'take_break' | 'return_from_break' | 'log_off_day') => Promise<void>;
  onAcceptRide: (rideId: string) => Promise<void>;
  onDeclineRide: (rideId: string) => Promise<void>;
  onArrived: (rideId: string) => Promise<void>;
  onCashPaid: (rideId: string) => Promise<void>;
  onStartRide: (rideId: string) => Promise<void>;
  onStopArrived: (rideId: string) => Promise<void>;
  onStopProceed: (rideId: string) => Promise<void>;
  onCompleteRide: (rideId: string) => Promise<void>;
  onCancelDriver: (
    rideId: string,
    reason: 'no_child_seat' | 'no_show',
    opts?: { childrenWithoutSeat?: number; attemptedEntryWithoutSeat?: boolean }
  ) => Promise<void>;
  onFlagBanned: (rideId: string) => Promise<void>;
  onQuickAdminPing: () => Promise<void>;
}

/**
 * Dedicated Apple CarPlay & Android Play In-Dash Car Screen Experience
 * - Automatically placed on the car's screen when activated so driver operates 100% on car display
 * - Live safety monitoring: reminds & checks that phone is on a charger, always connected, and stationary (no motion)
 * - Continuous background GPS streaming so riders & admins always have live driver tracking
 * - Oversized safe-driving controls for ALL driver operations (no phone handling required)
 */
export const CarPlayView: React.FC<CarPlayViewProps> = ({
  driver,
  authToken,
  businessDate,
  onRefresh,
  inCarSystem,
  autoActivated = false,
  incomingRide,
  activeRide,
  queuedRide,
  onChangeInCarSystem,
  onSwitchToPhoneOnly,
  onExitCarPlay,
  onStatusAction,
  onAcceptRide,
  onDeclineRide,
  onArrived,
  onCashPaid,
  onStartRide,
  onStopArrived,
  onStopProceed,
  onCompleteRide,
  onCancelDriver,
  onFlagBanned,
  onQuickAdminPing,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  const [showSafetyChecklistModal, setShowSafetyChecklistModal] = useState(false);
  const [pingSent, setPingSent] = useState(false);
  const [safetyConfirmed, setSafetyConfirmed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [carPlayChildCount, setCarPlayChildCount] = useState(1);
  const [liveGps, setLiveGps] = useState<{ lat: number; lng: number } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastGpsPushRef = useRef<number>(0);
  const lastLocatePingRef = useRef<string | null>(driver.locateRequestedAt || null);

  const systemLabel = inCarSystem === 'android_play' ? 'Android Auto / Play' : 'Apple CarPlay (iOS)';

  // Live hardware safety monitoring: charger, connection, phone motion, and Screen Wake Lock
  const safety = useDriverDeviceSafety({
    monitorMotion: true,
    keepScreenAwake: true,
  });

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Track Fullscreen API state so Car Screen can fill the entire automotive display
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleCarFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be restricted in embedded previews; continue cleanly
    }
  };

  // Continuous background GPS push while operating on CarPlay / Android Play screen
  const pushGps = useCallback(
    async (lat: number, lng: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastGpsPushRef.current < 8000) return;
      lastGpsPushRef.current = now;
      setLiveGps({ lat, lng });
      try {
        await fetch(`/api/drivers/${driver.userId}/location`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ lat, lng }),
        });
      } catch {
        // Retry on next heartbeat
      }
    },
    [driver.userId, authToken]
  );

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }

    let watchId: number | null = null;
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => void pushGps(pos.coords.latitude, pos.coords.longitude, false),
        () => {},
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    } catch {
      // Heartbeat handles fallback
    }

    const heartbeat = window.setInterval(() => {
      navigator.geolocation.getCurrentPosition(
        (pos) => void pushGps(pos.coords.latitude, pos.coords.longitude, true),
        () => {},
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 12000 }
      );
    }, 15000);

    return () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      window.clearInterval(heartbeat);
    };
  }, [driver.status, pushGps]);

  // Immediately respond to Admin On-Demand "Locate Now" ping while on Car Screen
  useEffect(() => {
    if (driver.locateRequestedAt && driver.locateRequestedAt !== lastLocatePingRef.current) {
      lastLocatePingRef.current = driver.locateRequestedAt;
      getPhoneGpsPosition()
        .then((pos) => pushGps(pos.lat, pos.lng, true))
        .catch(() => {});
    }
  }, [driver.locateRequestedAt, pushGps]);

  const effectiveLat = liveGps?.lat ?? driver.lat;
  const effectiveLng = liveGps?.lng ?? driver.lng;

  const currentStop =
    activeRide && activeRide.status === 'at_stop' && activeRide.currentStopIndex >= 0
      ? activeRide.stops[activeRide.currentStopIndex]
      : null;

  const waitTimer = activeRide
    ? activeRide.status === 'arrived'
      ? computeLiveWaitTimer(
          activeRide.arrivedAt,
          nowMs,
          activeRide.isScheduled ? activeRide.scheduledFor : null
        )
      : currentStop
        ? computeLiveWaitTimer(currentStop.arrivedAt, nowMs)
        : null
    : null;

  const nextStopExists =
    activeRide &&
    activeRide.status === 'in_progress' &&
    activeRide.currentStopIndex + 1 < activeRide.stops.length;

  const navDestination = activeRide
    ? activeRide.status === 'accepted' || activeRide.status === 'arrived'
      ? { address: activeRide.pickupAddress, lat: activeRide.pickupLat, lng: activeRide.pickupLng }
      : nextStopExists
        ? {
            address: activeRide.stops[activeRide.currentStopIndex + 1].address,
            lat: activeRide.stops[activeRide.currentStopIndex + 1].lat,
            lng: activeRide.stops[activeRide.currentStopIndex + 1].lng,
          }
        : { address: activeRide.dropoffAddress, lat: activeRide.dropoffLat, lng: activeRide.dropoffLng }
    : null;

  return (
    <div
      ref={containerRef}
      className="relative rounded-3xl bg-slate-950 text-white border-4 border-slate-800 shadow-2xl overflow-hidden"
    >
      {/* First-Activation Car Screen Safety Gate (Charger + Always Connected + No Phone Motion) */}
      {!safetyConfirmed && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/95 p-5">
          <div className="w-full max-w-2xl rounded-3xl border-2 border-amber-400 bg-slate-900 p-6 sm:p-7 space-y-5 shadow-2xl">
            <div className="flex items-start gap-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-amber-500 text-slate-950">
                <ShieldAlert className="h-8 w-8" />
              </div>
              <div className="space-y-1.5">
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-400">
                  {autoActivated
                    ? `${systemLabel} Auto-Activated on Car Screen`
                    : `${systemLabel} Car Screen Safety Requirement`}
                </div>
                <h2 className="text-xl sm:text-2xl font-extrabold text-white leading-tight">
                  Operate 24/7 Rides Completely on Your Car&apos;s Screen
                </h2>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-2xl border border-amber-500/60 bg-amber-950/50 p-3.5 space-y-1.5">
                <div className="flex items-center gap-2 font-extrabold text-amber-300">
                  <BatteryCharging className="h-5 w-5 shrink-0" />
                  1. Phone On Charger
                </div>
                <p className="text-amber-100/90 leading-relaxed">
                  Your phone <strong>MUST be plugged into a charger</strong> at all times while
                  connected to {systemLabel}.
                </p>
              </div>
              <div className="rounded-2xl border border-blue-500/60 bg-blue-950/50 p-3.5 space-y-1.5">
                <div className="flex items-center gap-2 font-extrabold text-blue-300">
                  <Wifi className="h-5 w-5 shrink-0" />
                  2. Always Connected
                </div>
                <p className="text-blue-100/90 leading-relaxed">
                  Keep your phone <strong>always connected</strong> to {systemLabel} so 24/7 Rides
                  and dispatch alerts stay live on your car&apos;s screen.
                </p>
              </div>
              <div className="rounded-2xl border border-red-500/60 bg-red-950/50 p-3.5 space-y-1.5">
                <div className="flex items-center gap-2 font-extrabold text-red-300">
                  <Smartphone className="h-5 w-5 shrink-0" />
                  3. No Phone Motion
                </div>
                <p className="text-red-100/90 leading-relaxed">
                  Leave your phone <strong>stationary with NO motion happening</strong> — never pick
                  up or handle your phone while driving.
                </p>
              </div>
            </div>

            {safety.charging === false && (
              <div className="rounded-2xl border-2 border-red-500 bg-red-600/25 px-4 py-3 text-sm font-extrabold text-red-100 flex items-center gap-2.5">
                <BatteryWarning className="h-5 w-5 text-red-300 shrink-0" />
                CHARGER NOT DETECTED ({safety.batteryLevel}% battery) — Plug your phone into a
                charger right now before driving!
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={onSwitchToPhoneOnly}
                className="min-h-[52px] rounded-2xl border border-slate-700 bg-slate-800 px-4 py-3 text-xs sm:text-sm font-bold text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                No CarPlay / Android Play? Use Mounted Phone Mode
              </button>
              <button
                type="button"
                onClick={() => {
                  setSafetyConfirmed(true);
                  void toggleCarFullscreen();
                }}
                className="flex-1 sm:flex-none min-h-[56px] rounded-2xl bg-emerald-600 px-6 py-3 text-sm sm:text-base font-extrabold text-white hover:bg-emerald-500 cursor-pointer"
              >
                Confirm: On Charger, Connected &amp; No Motion — Launch Car Screen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CarPlay / Android Play Left Dock + Main Widescreen Console */}
      <div className="grid grid-cols-1 lg:grid-cols-[112px_1fr] min-h-[640px]">
        {/* Authentic Apple CarPlay / Android Play Sidebar Dock */}
        <aside className="flex lg:flex-col items-center justify-between gap-4 bg-slate-900 border-b lg:border-b-0 lg:border-r border-slate-800 px-4 py-4">
          <div className="flex lg:flex-col items-center gap-3">
            <div className="text-sm font-mono font-bold text-white tabular-nums">
              {new Date(nowMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </div>
            <img
              src="/assets/aistudio/24.7.design_365311a0.jpg"
              alt="24/7 Rides — The RideShare that cares"
              className="h-16 w-16 rounded-2xl object-cover object-center shadow-lg ring-2 ring-blue-500 bg-white"
            />
            <span className="text-[11px] font-extrabold text-blue-300 text-center leading-tight">
              24/7 Rides
              <br />
              {systemLabel}
            </span>
          </div>

          <div className="flex lg:flex-col items-center gap-2.5">
            <a
              href={
                navDestination
                  ? buildNavigationUrl(
                      driver.defaultNavApp,
                      navDestination.address,
                      navDestination.lat,
                      navDestination.lng,
                      effectiveLat,
                      effectiveLng,
                      inCarSystem
                    )
                  : buildGoogleMapsAreaUrls(
                      effectiveLat,
                      effectiveLng,
                      '24/7 Rides Mansfield Area',
                      inCarSystem
                    ).primaryUrl
              }
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-600 text-white hover:bg-blue-500 transition-colors"
              title={
                navDestination
                  ? `Free Installed ${getNavAppLabel(driver.defaultNavApp)} Navigation (${systemLabel})`
                  : `Open Free Installed Google Maps Area (${systemLabel})`
              }
            >
              <Navigation className="h-7 w-7" />
            </a>
            <button
              type="button"
              onClick={() => void toggleCarFullscreen()}
              className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              title={isFullscreen ? 'Exit Full Car Screen' : 'Fill Car Screen'}
            >
              {isFullscreen ? <Minimize2 className="h-6 w-6" /> : <Maximize2 className="h-6 w-6" />}
            </button>
            <button
              type="button"
              onClick={async () => {
                await onQuickAdminPing();
                setPingSent(true);
                setTimeout(() => setPingSent(false), 3000);
              }}
              className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-700 text-white hover:bg-blue-600 cursor-pointer"
              title="Supervisor Chat — Dispatch Available Supervisor (Accepted Anytime)"
            >
              <MessageSquare className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={onExitCarPlay}
              className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-800 text-slate-300 hover:bg-slate-700 cursor-pointer"
              title="Return to Phone Driver App"
            >
              <LogOut className="h-6 w-6" />
            </button>
          </div>
        </aside>

        {/* Main CarPlay / Android Play Dashboard */}
        <div className="p-5 sm:p-6 flex flex-col justify-between gap-4">
          {/* Persistent In-Car Safety Bar: Charger + Always Connected + Zero Phone Motion */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/60 bg-amber-950/50 px-4 py-2.5 text-xs">
              <div className="flex items-center gap-2 font-extrabold text-amber-200">
                <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
                <span>
                  {systemLabel} Active on Car Screen · Keep phone <strong>ON CHARGER</strong>,{' '}
                  <strong>ALWAYS CONNECTED</strong> &amp; <strong>STATIONARY (NO MOTION)</strong>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] font-bold">
                <span
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 ${
                    safety.charging === false
                      ? 'bg-red-600 text-white animate-pulse'
                      : 'bg-emerald-900/80 text-emerald-200'
                  }`}
                >
                  {safety.charging === false ? (
                    <>
                      <BatteryWarning className="h-3.5 w-3.5" />
                      UNPLUGGED ({safety.batteryLevel}%)
                    </>
                  ) : safety.charging === true ? (
                    <>
                      <BatteryCharging className="h-3.5 w-3.5" />
                      CHARGING ({safety.batteryLevel}%)
                    </>
                  ) : (
                    <>
                      <BatteryCharging className="h-3.5 w-3.5" />
                      CHARGER REQUIRED
                    </>
                  )}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 ${
                    safety.isOnline
                      ? 'bg-blue-900/80 text-blue-200'
                      : 'bg-red-600 text-white animate-pulse'
                  }`}
                >
                  {safety.isOnline ? (
                    <>
                      <Wifi className="h-3.5 w-3.5" />
                      CONNECTED
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-3.5 w-3.5" />
                      DISCONNECTED
                    </>
                  )}
                </span>
              </div>
            </div>

            {/* Live Motion Warning Alert if phone handling/motion is detected while in Car Screen mode */}
            {safety.motionWarningActive && (
              <div className="rounded-2xl border-2 border-red-400 bg-red-600 px-4 py-3 text-sm font-extrabold text-white flex items-center gap-3 animate-pulse">
                <AlertTriangle className="h-6 w-6 shrink-0" />
                <span>
                  PHONE MOTION DETECTED — Keep your phone stationary, plugged into a charger, and
                  connected with NO motion happening. Use your car&apos;s screen ONLY!
                </span>
              </div>
            )}

            {/* Live Unplugged Charger Alert */}
            {safety.charging === false && (
              <div className="rounded-2xl border-2 border-amber-400 bg-red-950/90 px-4 py-2.5 text-xs font-extrabold text-amber-200 flex items-center gap-2.5">
                <BatteryWarning className="h-5 w-5 text-amber-400 shrink-0" />
                <span>
                  CHARGER WARNING: Your phone is NOT charging ({safety.batteryLevel}%). Plug phone
                  into car charger immediately so {systemLabel} stays connected!
                </span>
              </div>
            )}
          </div>

          {/* Status Strip + Apple CarPlay / Android Play Selector */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-400">
                <span>
                  {driver.name} · {driver.vehicleColor} {driver.vehicleYear} {driver.vehicleMake}{' '}
                  {driver.vehicleModel}
                </span>
                <span aria-hidden="true">·</span>
                <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5">
                  <button
                    type="button"
                    onClick={() => onChangeInCarSystem('apple_carplay')}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                      inCarSystem === 'apple_carplay'
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Apple CarPlay (iOS)
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeInCarSystem('android_play')}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                      inCarSystem === 'android_play'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Android Auto / Play
                  </button>
                </div>
              </div>
              <div className="mt-1 flex items-center gap-3 text-lg font-extrabold">
                <span
                  className={
                    driver.status === 'available'
                      ? 'text-emerald-400'
                      : driver.status === 'on_ride'
                        ? 'text-blue-400'
                        : driver.status === 'on_break'
                          ? 'text-amber-400'
                          : driver.status === 'locked_cash_owed' ||
                              driver.status === 'locked_expired_docs' ||
                              driver.docsExpiredLocked
                            ? 'text-red-400'
                            : 'text-slate-400'
                  }
                >
                  {driver.status === 'locked_expired_docs' || driver.docsExpiredLocked
                    ? 'LOCKED — EXPIRED DOCS'
                    : driver.status.replace(/_/g, ' ').toUpperCase()}
                </span>
                {driver.queuePosition < 90 && (
                  <span className="font-mono text-sm text-slate-300">
                    Queue #{driver.queuePosition}
                  </span>
                )}
                {pingSent && (
                  <span className="text-xs font-semibold text-emerald-400">
                    Supervisor Chat dispatched — Supervisor can accept anytime!
                  </span>
                )}
              </div>
            </div>

            {/* Oversized Driver Shift Controls */}
            <div className="flex flex-wrap items-center gap-2.5">
              {driver.status === 'offline' && !driver.docsExpiredLocked && (
                <button
                  type="button"
                  onClick={() => {
                    if (!driver.dailySafetyChecklistCompletedToday) {
                      setShowSafetyChecklistModal(true);
                      return;
                    }
                    void onStatusAction('go_online');
                  }}
                  className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-emerald-600 px-5 py-3 text-base font-bold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  <Power className="h-5 w-5" />
                  {driver.dailySafetyChecklistCompletedToday ? 'Go Online' : 'Safety Check & Go Online'}
                </button>
              )}
              {driver.status === 'available' && (
                <button
                  type="button"
                  onClick={() => onStatusAction('take_break')}
                  className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-amber-600 px-5 py-3 text-base font-bold text-white hover:bg-amber-500 cursor-pointer"
                >
                  <Coffee className="h-5 w-5" />
                  Take Break
                </button>
              )}
              {driver.status === 'on_break' && !driver.docsExpiredLocked && (
                <button
                  type="button"
                  onClick={() => {
                    if (!driver.dailySafetyChecklistCompletedToday) {
                      setShowSafetyChecklistModal(true);
                      return;
                    }
                    void onStatusAction('return_from_break');
                  }}
                  className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-emerald-600 px-5 py-3 text-base font-bold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  <Power className="h-5 w-5" />
                  Return to Queue
                </button>
              )}
              {driver.status !== 'offline' &&
                driver.status !== 'locked_cash_owed' &&
                driver.status !== 'locked_expired_docs' &&
                !activeRide && (
                <button
                  type="button"
                  onClick={() => onStatusAction('log_off_day')}
                  className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-slate-800 border border-slate-700 px-5 py-3 text-base font-bold text-slate-100 hover:bg-slate-700 cursor-pointer"
                >
                  <LogOut className="h-5 w-5" />
                  Log Off Day
                </button>
              )}
            </div>
          </div>

          {(driver.docsExpiredLocked ||
            driver.status === 'locked_expired_docs' ||
            (driver.documentReminders || []).length > 0) && (
            <div
              className={`rounded-2xl border-2 px-4 py-3 text-xs font-bold ${
                driver.docsExpiredLocked || driver.status === 'locked_expired_docs'
                  ? 'border-red-500 bg-red-950/70 text-red-100'
                  : 'border-amber-500 bg-amber-950/60 text-amber-100'
              }`}
            >
              {(driver.documentReminders || []).map((rem) => (
                <div key={`${rem.docType}-${rem.expiryDate}`} className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{rem.message}</span>
                </div>
              ))}
            </div>
          )}

          {/* Incoming Ride Banner inside Car Screen */}
          {incomingRide && (
            <div className="rounded-2xl border-2 border-blue-400 bg-blue-950/80 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-lg font-extrabold text-white">
                  INCOMING{(incomingRide.isVipRide || incomingRide.discountType) ? ' VIP (100% DRIVER)' : ''}:{' '}
                  {incomingRide.riderName} · {incomingRide.distanceMiles.toFixed(1)} mi
                </div>
                <div className="font-mono text-xl font-extrabold text-emerald-400 tabular-nums">
                  ${incomingRide.driverShare.toFixed(2)} est.
                </div>
              </div>
              {(incomingRide.isVipRide || incomingRide.discountType) && (
                <div className="mt-1 text-xs font-bold text-amber-300">
                  VIP Charity Ride · 100% Paid to Driver (Gas Offset) · $0 Company / Booking / Card Fees
                </div>
              )}
              <div className="mt-2 text-sm text-blue-100">
                {incomingRide.pickupAddress} → {incomingRide.dropoffAddress}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => onDeclineRide(incomingRide.id)}
                  className="min-h-[56px] rounded-2xl bg-slate-800 text-base font-bold text-white hover:bg-slate-700 cursor-pointer"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => onAcceptRide(incomingRide.id)}
                  className="min-h-[56px] rounded-2xl bg-emerald-600 text-base font-bold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  Accept Ride
                </button>
              </div>
            </div>
          )}

          {/* Active Ride Oversized Car Screen Panel */}
          {activeRide ? (
            <div className="rounded-2xl bg-slate-900 border border-slate-700 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-400">
                    Active Ride · {activeRide.status.replace(/_/g, ' ')}
                  </div>
                  <div className="mt-0.5 text-2xl font-extrabold text-white">
                    {activeRide.riderName}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-2xl font-extrabold text-emerald-400 tabular-nums">
                    ${activeRide.totalFare.toFixed(2)}
                  </div>
                  <div className="text-xs font-semibold text-slate-400">
                    {activeRide.paymentMethod === 'cash'
                      ? activeRide.cashPaidUpfront
                        ? 'CASH PAID UPFRONT'
                        : 'COLLECT CASH UPFRONT'
                      : 'CARD RIDE'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                <div className="rounded-xl bg-slate-800/80 p-3.5">
                  <div className="text-xs text-slate-400 flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-blue-400" /> Pickup
                  </div>
                  <div className="mt-1 font-semibold text-white">{activeRide.pickupAddress}</div>
                </div>
                <div className="rounded-xl bg-slate-800/80 p-3.5">
                  <div className="text-xs text-slate-400 flex items-center gap-1.5">
                    <Navigation className="h-3.5 w-3.5 text-emerald-400" /> Dropoff
                  </div>
                  <div className="mt-1 font-semibold text-white">{activeRide.dropoffAddress}</div>
                </div>
              </div>

              {/* Live Wait Timer when Arrived or At Stop */}
              {waitTimer && (
                <div
                  className={`rounded-xl p-4 flex items-center justify-between ${
                    waitTimer.isChargingWait
                      ? 'bg-red-950 border border-red-600 text-red-100'
                      : 'bg-amber-950 border border-amber-600 text-amber-100'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Clock className="h-6 w-6 shrink-0" />
                    <div>
                      <div className="text-xs font-bold uppercase">
                        {waitTimer.isChargingWait
                          ? 'Auto Wait Charge Active ($0.75/min)'
                          : 'Free 5-Min Wait Countdown'}
                      </div>
                      <div className="text-sm font-semibold">
                        {waitTimer.isChargingWait
                          ? `+$${waitTimer.liveWaitFee.toFixed(2)} accruing automatically`
                          : 'Automatic billing begins after 5:00'}
                      </div>
                    </div>
                  </div>
                  <div className="font-mono text-3xl font-extrabold tabular-nums">
                    {waitTimer.formattedCountdown}
                  </div>
                </div>
              )}

              {/* Installed Google Maps App Driving Directions: Pickup → Destination (Identical Rideshare Code for iOS/CarPlay & Android/Android Auto) */}
              {(() => {
                const pickupUrls = buildGoogleMapsAppUrls({
                  originLat: effectiveLat,
                  originLng: effectiveLng,
                  destinationAddress: activeRide.pickupAddress,
                  lat: activeRide.pickupLat,
                  lng: activeRide.pickupLng,
                  targetPlatform: inCarSystem,
                });
                const destUrls = buildGoogleMapsAppUrls({
                  originLat:
                    activeRide.status === 'in_progress' || activeRide.status === 'at_stop'
                      ? effectiveLat
                      : activeRide.pickupLat,
                  originLng:
                    activeRide.status === 'in_progress' || activeRide.status === 'at_stop'
                      ? effectiveLng
                      : activeRide.pickupLng,
                  destinationAddress: activeRide.dropoffAddress,
                  lat: activeRide.dropoffLat,
                  lng: activeRide.dropoffLng,
                  waypoints: activeRide.stops.map((s) => s.address),
                  targetPlatform: inCarSystem,
                });
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-2xl border border-blue-700/70 bg-blue-950/60 p-3 space-y-2">
                      <a
                        href={pickupUrls.primaryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-blue-600 px-3 py-2 text-sm font-extrabold text-white hover:bg-blue-500"
                      >
                        <Navigation className="h-5 w-5" />
                        1. Google Maps → Pickup
                        <ExternalLink className="h-4 w-4" />
                      </a>
                      <div className="grid grid-cols-2 gap-2">
                        <a
                          href={pickupUrls.carPlayUrl}
                          className="rounded-lg bg-slate-800 py-1.5 text-center text-xs font-bold text-blue-200 hover:bg-slate-700"
                        >
                          iOS / CarPlay (Free)
                        </a>
                        <a
                          href={pickupUrls.androidAutoUrl}
                          className="rounded-lg bg-emerald-800 py-1.5 text-center text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          Android / Auto (Free)
                        </a>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-emerald-700/70 bg-emerald-950/50 p-3 space-y-2">
                      <a
                        href={destUrls.primaryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-sm font-extrabold text-white hover:bg-emerald-500"
                      >
                        <Navigation className="h-5 w-5" />
                        2. Google Maps → Destination
                        <ExternalLink className="h-4 w-4" />
                      </a>
                      <div className="grid grid-cols-2 gap-2">
                        <a
                          href={destUrls.carPlayUrl}
                          className="rounded-lg bg-slate-800 py-1.5 text-center text-xs font-bold text-emerald-200 hover:bg-slate-700"
                        >
                          iOS / CarPlay (Free)
                        </a>
                        <a
                          href={destUrls.androidAutoUrl}
                          className="rounded-lg bg-emerald-800 py-1.5 text-center text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          Android / Auto (Free)
                        </a>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Primary Oversized Action Buttons */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {navDestination && driver.defaultNavApp !== 'google_maps' && (
                  <a
                    href={buildNavigationUrl(
                      driver.defaultNavApp,
                      navDestination.address,
                      navDestination.lat,
                      navDestination.lng,
                      effectiveLat,
                      effectiveLng
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-blue-700 px-4 py-3 text-base font-bold text-white hover:bg-blue-600"
                  >
                    <Navigation className="h-5 w-5" />
                    Launch {getNavAppLabel(driver.defaultNavApp)}
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}

                {activeRide.status === 'accepted' && (
                  <button
                    type="button"
                    onClick={() => onArrived(activeRide.id)}
                    className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 py-3 text-base font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <MapPin className="h-5 w-5" />
                    Arrived at Pickup
                  </button>
                )}

                {activeRide.status === 'arrived' &&
                  activeRide.paymentMethod === 'cash' &&
                  !activeRide.cashPaidUpfront && (
                    <button
                      type="button"
                      onClick={() => onCashPaid(activeRide.id)}
                      className="sm:col-span-2 flex min-h-[60px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-extrabold text-white hover:bg-emerald-500 cursor-pointer ring-2 ring-emerald-300"
                    >
                      <DollarSign className="h-5 w-5" />
                      Did You Collect Cash? Tap Cash Collected (${activeRide.totalFare.toFixed(2)})
                    </button>
                  )}

                {activeRide.status === 'arrived' && (
                  <button
                    type="button"
                    disabled={activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront}
                    onClick={() => onStartRide(activeRide.id)}
                    className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-extrabold text-white hover:bg-emerald-500 disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Car className="h-5 w-5" />
                    {activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront
                      ? 'Tap Cash Collected First'
                      : 'Proceed to Destination'}
                  </button>
                )}

                {activeRide.status === 'in_progress' && nextStopExists && (
                  <button
                    type="button"
                    onClick={() => onStopArrived(activeRide.id)}
                    className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 py-3 text-base font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <MapPin className="h-5 w-5" />
                    Arrived at Stop {activeRide.currentStopIndex + 2}
                  </button>
                )}

                {activeRide.status === 'at_stop' && (
                  <button
                    type="button"
                    onClick={() => onStopProceed(activeRide.id)}
                    className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-extrabold text-white hover:bg-emerald-500 cursor-pointer"
                  >
                    <Navigation className="h-5 w-5" />
                    Proceed to Next Stop
                  </button>
                )}

                {activeRide.status === 'in_progress' && !nextStopExists && (
                  <button
                    type="button"
                    disabled={activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront}
                    onClick={() => onCompleteRide(activeRide.id)}
                    className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-extrabold text-white hover:bg-emerald-500 disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <CheckCircle2 className="h-5 w-5" />
                    {activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront
                      ? 'Cash Collected Required'
                      : 'Complete Dropoff'}
                  </button>
                )}
              </div>

              {/* Car Screen Arrived Cancel Options: Attempted Entry No Car Seat ($50 Flat · 75/25) & No Show + Flag Banned */}
              {activeRide.status === 'arrived' && (
                <div className="space-y-2.5 pt-2 border-t border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-950/50 border border-red-800/70 px-3 py-2">
                    <span className="text-xs font-bold text-red-200">
                      Attempted Entry Without Car Seat ($50.00 flat fee · 75% Driver / 25% Co. · VIP 100% Driver)
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        onCancelDriver(activeRide.id, 'no_child_seat', {
                          childrenWithoutSeat: carPlayChildCount,
                          attemptedEntryWithoutSeat: true,
                        })
                      }
                      className="flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-red-600 px-3 py-2.5 text-sm font-extrabold text-white hover:bg-red-500 cursor-pointer"
                    >
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                      Attempted Entry: No Car Seat ($50 Flat)
                    </button>
                    <button
                      type="button"
                      onClick={() => onCancelDriver(activeRide.id, 'no_show')}
                      className="flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-red-700 px-3 py-2.5 text-sm font-extrabold text-white hover:bg-red-600 cursor-pointer"
                    >
                      <XCircle className="h-4 w-4 shrink-0" />
                      Cancel: No Show
                    </button>
                    <button
                      type="button"
                      onClick={() => onFlagBanned(activeRide.id)}
                      className="flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-slate-800 border border-red-700 px-3 py-2.5 text-sm font-bold text-red-300 hover:bg-slate-700 cursor-pointer"
                    >
                      <Flag className="h-4 w-4 shrink-0" />
                      Flag Banned Rider
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-900 border border-slate-800 p-8 text-center">
              {driver.status === 'locked_cash_owed' ? (
                <div className="space-y-2 text-red-400">
                  <AlertTriangle className="h-10 w-10 mx-auto" />
                  <div className="text-xl font-extrabold">Account Locked — Cash Owed</div>
                  <p className="text-sm text-slate-300">
                    Pay your cash balance to Administration so an Admin can unlock your queue access.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <Car className="h-10 w-10 mx-auto text-blue-400" />
                  <div className="text-xl font-bold text-white">
                    {driver.status === 'available'
                      ? `Ready for Dispatch on ${systemLabel} — Mansfield, OH`
                      : 'Currently Offline / On Break'}
                  </div>
                  <p className="text-sm text-slate-400">
                    All incoming rides appear full-screen on your car display with Classic Alarm
                    audio. Keep your phone on a charger, always connected, and stationary.
                  </p>
                  <div className="pt-3 flex flex-wrap items-center justify-center gap-2.5">
                    {(() => {
                      const areaUrls = buildGoogleMapsAreaUrls(
                        effectiveLat,
                        effectiveLng,
                        '24/7 Rides Mansfield Live GPS Area',
                        inCarSystem
                      );
                      return (
                        <>
                          <a
                            href={areaUrls.primaryUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-extrabold text-white hover:bg-blue-500"
                          >
                            <Navigation className="h-4 w-4" />
                            Launch Free Installed Google Maps Area ($0)
                          </a>
                          <a
                            href={areaUrls.carPlayUrl}
                            className="inline-flex min-h-[48px] items-center rounded-xl bg-slate-800 border border-slate-700 px-3.5 py-2.5 text-xs font-bold text-blue-200 hover:bg-slate-700"
                          >
                            iOS / CarPlay
                          </a>
                          <a
                            href={areaUrls.androidAutoUrl}
                            className="inline-flex min-h-[48px] items-center rounded-xl bg-emerald-800 px-3.5 py-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                          >
                            Android / Auto
                          </a>
                        </>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Queued Ride Footer Strip (Max 1 Queued Ride) */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-900 border border-slate-800 px-5 py-3.5 text-sm">
            <div>
              <span className="text-slate-400 font-semibold">Queued Next Ride (Max 1): </span>
              {queuedRide ? (
                <span className="font-bold text-white">
                  {queuedRide.riderName} · {queuedRide.pickupAddress}
                </span>
              ) : (
                <span className="text-slate-500">None queued</span>
              )}
            </div>
            <div className="font-mono text-xs text-slate-300 tabular-nums">
              Credit: ${driver.dailyCreditEarned.toFixed(2)} · Cash: $
              {driver.dailyCashCollected.toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      {showSafetyChecklistModal && (
        <DailySafetyChecklistModal
          driver={driver}
          businessDate={businessDate}
          authToken={authToken}
          goAvailableOnSubmit
          darkTheme
          onClose={() => setShowSafetyChecklistModal(false)}
          onCompleted={async () => {
            setShowSafetyChecklistModal(false);
            await onRefresh();
          }}
        />
      )}
    </div>
  );
};
