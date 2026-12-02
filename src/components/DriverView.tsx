import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BatteryCharging,
  BatteryWarning,
  Calendar,
  Car,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Coffee,
  Copy,
  CreditCard,
  Crosshair,
  DollarSign,
  ExternalLink,
  FileCheck2,
  Flag,
  KeyRound,
  Landmark,
  Lock,
  LogOut,
  MapPin,
  MessageSquare,
  Navigation,
  Plus,
  Power,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  AppStateSnapshot,
  DriverProfile,
  NavAppPreference,
  RideRecord,
} from '../shared/types';
import { RideProgressIndicator } from './RideProgressIndicator';
import {
  CASH_PAYOUT_ATM_FEE,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
  canDriverReceiveRide,
  getScheduledDispatchOpenAt,
  isScheduledRideReadyForDispatch,
} from '../shared/pricing';
import {
  buildGoogleMapsAppUrls,
  buildNavigationUrl,
  computeLiveWaitTimer,
  detectDeviceMapsOs,
  getDeviceOsDisplayName,
  getNavAppLabel,
  getOsDefaultMapLabel,
  getOsDefaultNavApp,
  resolveOsFreeMapLinks,
} from '../utils/alarmAudio';
import {
  geocodeStreetAndZip,
  getPhoneGpsPosition,
  reverseGeocodeCoords,
  type GeocodedLocation,
  type PhoneGpsReading,
} from '../utils/phoneGps';
import {
  useDriverDeviceSafety,
  type InCarDisplayMode,
} from '../utils/driverSafety';
import { LiveMap } from './LiveMap';
import { AdminChatPanel } from './AdminChatPanel';
import { DailySafetyChecklistModal } from './DailySafetyChecklistModal';

interface DriverViewProps {
  state: AppStateSnapshot;
  driver: DriverProfile;
  authToken: string;
  inCarMode: InCarDisplayMode;
  autoLaunchCarScreen: boolean;
  onSelectInCarMode: (mode: InCarDisplayMode, launchImmediately?: boolean) => void;
  onToggleAutoLaunchCarScreen: (enabled: boolean) => void;
  onSignOut: () => void;
  onRefresh: () => Promise<void>;
  onEnterCarPlay: () => void;
  onOpenQR: () => void;
}

export const DriverView: React.FC<DriverViewProps> = ({
  state,
  driver,
  authToken,
  inCarMode,
  autoLaunchCarScreen,
  onSelectInCarMode,
  onToggleAutoLaunchCarScreen,
  onSignOut,
  onRefresh,
  onEnterCarPlay,
  onOpenQR,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [arrivalCancelTab, setArrivalCancelTab] = useState<'no_child_seat' | 'no_show'>(
    'no_child_seat'
  );
  const [noSeatChildCount, setNoSeatChildCount] = useState<number>(1);
  const [attemptedEntryConfirmed, setAttemptedEntryConfirmed] = useState<boolean>(false);
  const [showDocsPanel, setShowDocsPanel] = useState(false);
  const [docType, setDocType] = useState<'license' | 'insurance' | 'registration'>('license');
  const [docFileName, setDocFileName] = useState('');
  const [docExpiry, setDocExpiry] = useState('2028-12-31');
  const [requestingReset, setRequestingReset] = useState(false);

  // Always-on silent Background GPS (never shown or disableable by drivers)
  const [driverPhoneGps, setDriverPhoneGps] = useState<PhoneGpsReading | null>(null);
  const [showNavUrls, setShowNavUrls] = useState(false);
  const [copiedUrlLabel, setCopiedUrlLabel] = useState<string | null>(null);
  const [showSupervisorChatModal, setShowSupervisorChatModal] = useState(false);
  const [showSafetyChecklistModal, setShowSafetyChecklistModal] = useState(false);
  const [checklistAutoGoAvailable, setChecklistAutoGoAvailable] = useState(true);
  const [stripeConnectBusy, setStripeConnectBusy] = useState(false);
  const [stripeOnboardingUrl, setStripeOnboardingUrl] = useState<string | null>(null);
  const [stripeDashboardUrl, setStripeDashboardUrl] = useState<string | null>(null);

  const isSafeStripeHostUrl = (url?: string | null): boolean => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      return (
        parsed.protocol === 'https:' &&
        (parsed.hostname.endsWith('.stripe.com') || parsed.hostname === 'stripe.com')
      );
    } catch {
      return false;
    }
  };

  // Driver "Add Location from Phone GPS / Street + ZIP"
  const [customStreet, setCustomStreet] = useState('');
  const [customZip, setCustomZip] = useState('44902');
  const [customLocating, setCustomLocating] = useState(false);
  const [savedLocations, setSavedLocations] = useState<GeocodedLocation[]>([]);
  const [phoneMountSafetyAck, setPhoneMountSafetyAck] = useState(false);
  const lastUploadedAtRef = useRef<number>(0);
  const lastHandledLocatePingRef = useRef<string | null>(driver.locateRequestedAt || null);

  // Live charger & screen wake monitoring for Phone-Only mounted drivers
  const deviceSafety = useDriverDeviceSafety({
    monitorMotion: false,
    keepScreenAwake: driver.status === 'available' || driver.status === 'on_ride',
  });

  const showToast = (msg: string, isErr = false) => {
    if (isErr) {
      setActionError(msg);
      setActionNotice(null);
    } else {
      setActionNotice(msg);
      setActionError(null);
    }
  };

  const pushDriverGpsToServer = useCallback(
    async (lat: number, lng: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastUploadedAtRef.current < 8000) return;
      lastUploadedAtRef.current = now;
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
        // Ignore transient network errors; next heartbeat retries automatically
      }
    },
    [driver.userId, authToken]
  );

  const syncSilentBackgroundGps = useCallback(async () => {
    try {
      const reading = await getPhoneGpsPosition();
      setDriverPhoneGps(reading);
      await pushDriverGpsToServer(reading.lat, reading.lng, true);
    } catch {
      // Silent retry on next heartbeat — never shown to driver
    }
  }, [pushDriverGpsToServer]);

  // Always-On Silent Background GPS Tracking (never disableable or displayed to drivers; visible only to admins and accepted riders)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }

    let watchId: number | null = null;
    let wakeLockSentinel: { release?: () => Promise<void> } | null = null;

    const handleCoords = (pos: GeolocationPosition, force = false) => {
      const reading: PhoneGpsReading = {
        lat: Number(pos.coords.latitude.toFixed(6)),
        lng: Number(pos.coords.longitude.toFixed(6)),
        accuracyMeters: Math.round(pos.coords.accuracy || 0),
        timestamp: pos.timestamp || Date.now(),
      };
      setDriverPhoneGps(reading);
      void pushDriverGpsToServer(reading.lat, reading.lng, force);
    };

    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => handleCoords(pos, false),
        () => {},
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    } catch {
      // Fallback to interval poll below
    }

    // Request Screen Wake Lock when available to keep background GPS alive while driving
    const navWithWake = navigator as Navigator & {
      wakeLock?: { request?: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
    };
    if (navWithWake.wakeLock?.request) {
      navWithWake.wakeLock
        .request('screen')
        .then((sentinel) => {
          wakeLockSentinel = sentinel;
        })
        .catch(() => {});
    }

    // 15-second silent background heartbeat re-sync
    const heartbeat = window.setInterval(() => {
      navigator.geolocation.getCurrentPosition(
        (pos) => handleCoords(pos, true),
        () => {},
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 12000 }
      );
    }, 15000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        navigator.geolocation.getCurrentPosition(
          (pos) => handleCoords(pos, true),
          () => {},
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
        );
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      window.clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (wakeLockSentinel?.release) {
        wakeLockSentinel.release().catch(() => {});
      }
    };
  }, [pushDriverGpsToServer]);

  // Respond silently & immediately to Admin On-Demand "Locate Now" ping!
  useEffect(() => {
    if (
      driver.locateRequestedAt &&
      driver.locateRequestedAt !== lastHandledLocatePingRef.current
    ) {
      lastHandledLocatePingRef.current = driver.locateRequestedAt;
      void syncSilentBackgroundGps();
    }
  }, [driver.locateRequestedAt, syncSilentBackgroundGps]);

  const handleCopyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrlLabel(label);
      setTimeout(() => setCopiedUrlLabel(null), 2000);
    } catch {
      showToast('Copy not supported in this browser.', true);
    }
  };

  const handleAddLocationFromGps = async () => {
    setCustomLocating(true);
    try {
      const gps = await getPhoneGpsPosition();
      setDriverPhoneGps(gps);
      await pushDriverGpsToServer(gps.lat, gps.lng, true);
      const rev = await reverseGeocodeCoords(gps.lat, gps.lng);
      setSavedLocations((prev) => [
        rev,
        ...prev.filter((item) => item.formattedAddress !== rev.formattedAddress),
      ]);
      showToast(`Added Phone GPS location: ${rev.formattedAddress}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to capture Phone GPS.', true);
    } finally {
      setCustomLocating(false);
    }
  };

  const handleAddLocationByStreetZip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customStreet.trim() && !customZip.trim()) return;
    setCustomLocating(true);
    try {
      const loc = await geocodeStreetAndZip(customStreet.trim(), customZip.trim());
      setSavedLocations((prev) => [
        loc,
        ...prev.filter((item) => item.formattedAddress !== loc.formattedAddress),
      ]);
      setCustomStreet('');
      showToast(`Located & saved: ${loc.formattedAddress}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to locate address.', true);
    } finally {
      setCustomLocating(false);
    }
  };

  const activeRide: RideRecord | null = useMemo(
    () =>
      state.rides.find(
        (r) =>
          r.driverId === driver.userId &&
          ['accepted', 'arrived', 'in_progress', 'at_stop'].includes(r.status)
      ) || null,
    [state.rides, driver.userId]
  );

  const queuedRide: RideRecord | null = useMemo(
    () =>
      state.rides.find((r) => r.driverId === driver.userId && r.status === 'queued') || null,
    [state.rides, driver.userId]
  );

  const todayRides = useMemo(
    () =>
      state.rides.filter(
        (r) =>
          r.driverId === driver.userId &&
          r.businessDate === state.businessDate &&
          ['completed', 'cancelled_driver', 'cancelled_rider'].includes(r.status)
      ),
    [state.rides, driver.userId, state.businessDate]
  );

  // Detect driver's phone OS automatically so iPhone/iOS defaults to free Apple Maps & Android defaults to free Google Maps
  const driverDeviceOs = useMemo(() => detectDeviceMapsOs(), []);
  const driverOsName = useMemo(() => getDeviceOsDisplayName(), []);
  const driverOsDefaultNavApp = useMemo(() => getOsDefaultNavApp(), []);
  const driverOsDefaultMapLabel = useMemo(
    () => getOsDefaultMapLabel(driverDeviceOs),
    [driverDeviceOs]
  );
  const autoSyncedOsNavRef = useRef(false);
  useEffect(() => {
    if (autoSyncedOsNavRef.current) return;
    if (!authToken || !driver?.userId) return;
    const manualKey = `247rides_driver_nav_manual_${driver.userId}`;
    const hasManualOverride =
      typeof window !== 'undefined' && window.localStorage.getItem(manualKey) === '1';
    if (hasManualOverride) {
      autoSyncedOsNavRef.current = true;
      return;
    }
    if (driver.defaultNavApp !== driverOsDefaultNavApp) {
      autoSyncedOsNavRef.current = true;
      fetch(`/api/drivers/${driver.userId}/nav-app`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ defaultNavApp: driverOsDefaultNavApp }),
      })
        .then(() => onRefresh())
        .catch(() => {});
    } else {
      autoSyncedOsNavRef.current = true;
    }
  }, [driver.userId, driver.defaultNavApp, authToken, driverOsDefaultNavApp, onRefresh]);

  const scheduledRides = useMemo(
    () =>
      state.rides
        .filter((r) => {
          if (!r.isScheduled || !r.scheduledFor) return false;
          if (['completed', 'cancelled_driver', 'cancelled_rider'].includes(r.status)) return false;
          if (r.driverId === driver.userId || r.requestedDriverId === driver.userId) return true;
          // Also surface unassigned upcoming scheduled rides this driver is eligible for
          return (
            r.status === 'requested' &&
            !r.driverId &&
            !r.requestedDriverId &&
            canDriverReceiveRide(driver, r)
          );
        })
        .sort((a, b) => Date.parse(a.scheduledFor || '') - Date.parse(b.scheduledFor || '')),
    [state.rides, driver]
  );

  const waitTimer = useMemo(() => {
    if (!activeRide) return null;
    if (activeRide.status === 'arrived') {
      return computeLiveWaitTimer(
        activeRide.arrivedAt,
        nowMs,
        activeRide.isScheduled ? activeRide.scheduledFor : null
      );
    }
    if (activeRide.status === 'at_stop' && activeRide.currentStopIndex >= 0) {
      const stop = activeRide.stops[activeRide.currentStopIndex];
      return computeLiveWaitTimer(stop?.arrivedAt, nowMs);
    }
    return null;
  }, [activeRide, nowMs]);

  const netDailyBalance = Number(
    (driver.dailyCreditEarned - driver.dailyCashCollected).toFixed(2)
  );

  const nextStopExists =
    activeRide &&
    activeRide.status === 'in_progress' &&
    activeRide.currentStopIndex + 1 < activeRide.stops.length;

  const navTarget = activeRide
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

  const callApi = async (url: string, method: string, body?: object, successMsg?: string) => {
    setActionError(null);
    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'Action could not be completed.', true);
    } else if (successMsg) {
      showToast(successMsg);
    }
    await onRefresh();
    return { ok: res.ok, data };
  };

  const handleUploadDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docFileName.trim()) return;
    await callApi(
      `/api/drivers/${driver.userId}/documents`,
      'POST',
      { docType, fileName: docFileName.trim(), expiryDate: docExpiry },
      `${docType.toUpperCase()} document uploaded & verified against expiration date.`
    );
    setDocFileName('');
  };

  const handleRequestPasswordChange = async () => {
    setRequestingReset(true);
    try {
      await callApi(
        '/api/auth/driver-request-reset',
        'POST',
        {
          driverId: driver.userId,
          reason: 'Driver requested password change by Admin from Driver App',
        },
        'Password change request sent to 24/7 Rides Administration (Mandi Bonnette & Jack Hardy).'
      );
    } finally {
      setRequestingReset(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Driver Top Status & Shift Control Bar (NO "one ride at a time" icon, NO flash toggle, NO bank section!) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
                {driver.name}
              </h1>
              <span className="text-xs font-bold text-slate-500">·</span>
              <span
                className={`text-xs font-extrabold uppercase ${
                  driver.status === 'available'
                    ? 'text-emerald-700'
                    : driver.status === 'on_ride'
                      ? 'text-blue-700'
                      : driver.status === 'on_break'
                        ? 'text-amber-700'
                        : driver.status === 'locked_cash_owed' ||
                            driver.status === 'locked_expired_docs' ||
                            driver.docsExpiredLocked
                          ? 'text-red-700'
                          : 'text-slate-500'
                }`}
              >
                {driver.status === 'locked_expired_docs' || driver.docsExpiredLocked
                  ? 'LOCKED — EXPIRED DOCS'
                  : driver.status.replace(/_/g, ' ')}
              </span>
              {driver.queuePosition < 90 && (
                <>
                  <span className="text-xs text-slate-400">·</span>
                  <span className="font-mono text-xs font-bold text-slate-800">
                    Queue Position #{driver.queuePosition}
                  </span>
                </>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {driver.vehicleColor} {driver.vehicleYear} {driver.vehicleMake} {driver.vehicleModel}{' '}
              ({driver.licensePlate}) · Rating ★{driver.ratingAvg.toFixed(2)} ({driver.ratingCount}{' '}
              trips) · Business Day {state.businessDate} (00:00–23:59)
              {driver.inPersonVerifiedByAdmin
                ? ` · In-Person Verified by ${driver.inPersonVerifiedByAdmin}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* CarPlay / Android Play Mode Button with Blue Heart App Icon */}
            <button
              type="button"
              onClick={onEnterCarPlay}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-slate-950 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
            >
              <img
                src="/assets/aistudio/24.7.design_365311a0.jpg"
                alt="24/7 Rides CarPlay / Android Play Icon"
                className="h-6 w-6 rounded-md object-cover object-center bg-white"
              />
              CarPlay / Android Play
            </button>

            {/* Shift Controls: Online / Take Break / Return from Break / Log Off for Day */}
            {driver.status === 'offline' && !driver.docsExpiredLocked && (
              <button
                type="button"
                onClick={async () => {
                  if (!driver.dailySafetyChecklistCompletedToday) {
                    setChecklistAutoGoAvailable(true);
                    setShowSafetyChecklistModal(true);
                    return;
                  }
                  const { ok, data } = await callApi(
                    `/api/drivers/${driver.userId}/status`,
                    'POST',
                    { action: 'go_online' },
                    'You are now ONLINE in the dispatch queue.'
                  );
                  if (!ok && data?.requiresSafetyChecklist) {
                    setChecklistAutoGoAvailable(true);
                    setShowSafetyChecklistModal(true);
                  }
                }}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
              >
                <Power className="h-4 w-4" />
                {driver.dailySafetyChecklistCompletedToday
                  ? 'Go Online'
                  : 'Complete Safety Check & Go Online'}
              </button>
            )}

            {driver.status === 'available' && (
              <button
                type="button"
                onClick={() =>
                  callApi(
                    `/api/drivers/${driver.userId}/status`,
                    'POST',
                    { action: 'take_break' },
                    'Paused for temporary break (removed from available list).'
                  )
                }
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100 cursor-pointer"
              >
                <Coffee className="h-4 w-4" />
                Take Break
              </button>
            )}

            {driver.status === 'on_break' && !driver.docsExpiredLocked && (
              <button
                type="button"
                onClick={async () => {
                  if (!driver.dailySafetyChecklistCompletedToday) {
                    setChecklistAutoGoAvailable(true);
                    setShowSafetyChecklistModal(true);
                    return;
                  }
                  const { ok, data } = await callApi(
                    `/api/drivers/${driver.userId}/status`,
                    'POST',
                    { action: 'return_from_break' },
                    'Returned from break — placed back in queue behind active drivers.'
                  );
                  if (!ok && data?.requiresSafetyChecklist) {
                    setChecklistAutoGoAvailable(true);
                    setShowSafetyChecklistModal(true);
                  }
                }}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
              >
                <Power className="h-4 w-4" />
                Return from Break
              </button>
            )}

            {driver.status !== 'offline' &&
              driver.status !== 'locked_cash_owed' &&
              driver.status !== 'locked_expired_docs' &&
              !activeRide && (
              <button
                type="button"
                onClick={async () => {
                  const { ok, data } = await callApi(
                    `/api/drivers/${driver.userId}/status`,
                    'POST',
                    { action: 'log_off_day' }
                  );
                  if (ok) {
                    showToast(
                      data.owesCash
                        ? `Logged off for day. Cash owed to Admins ($${Math.abs(data.netAmount).toFixed(2)}). Account locked until marked PAID by Admin.`
                        : data.autoPaySettlement?.message
                          ? data.autoPaySettlement.message
                          : 'Logged off for the day. Your daily earnings summary has been logged.'
                    );
                  }
                }}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                <LogOut className="h-4 w-4 text-red-600" />
                Log Off for Day
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowDocsPanel(!showDocsPanel)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <FileCheck2 className="h-4 w-4 text-blue-700" />
              Compliance Docs
            </button>

            <button
              type="button"
              disabled={requestingReset}
              onClick={handleRequestPasswordChange}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <KeyRound className="h-4 w-4 text-blue-700" />
              Request Password Change
            </button>

            <button
              type="button"
              onClick={onOpenQR}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
            >
              <QrCode className="h-4 w-4" />
              Share QR
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-200 cursor-pointer"
            >
              <LogOut className="h-4 w-4 text-slate-700" />
              Sign Out
            </button>
          </div>
        </div>

        {/* Default Navigation App Selector (Auto-Matched to Driver Phone OS: Apple Maps on iOS, Google Maps on Android) */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Navigation className="h-4 w-4 text-blue-700" />
            <span className="font-bold text-slate-700">
              Free Mapping App ({driverOsName} Default: {driverOsDefaultMapLabel}):
            </span>
            {(['google_maps', 'apple_maps', 'waze'] as NavAppPreference[]).map((app) => (
              <button
                key={app}
                type="button"
                onClick={() => {
                  try {
                    window.localStorage.setItem(`247rides_driver_nav_manual_${driver.userId}`, '1');
                  } catch {
                    // ignore storage errors
                  }
                  callApi(
                    `/api/drivers/${driver.userId}/nav-app`,
                    'PATCH',
                    { defaultNavApp: app },
                    `Default navigation set to ${getNavAppLabel(app)}.`
                  );
                }}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold cursor-pointer ${
                  driver.defaultNavApp === app
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {getNavAppLabel(app)}
                {app === driverOsDefaultNavApp ? ' (Phone OS)' : ''}
              </button>
            ))}
          </div>
        </div>

        {/* Daily 5-Point Vehicle Safety & Cleanliness Inspection Strip */}
        <div
          className={`mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            driver.dailySafetyChecklistCompletedToday
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
              : 'border-amber-300 bg-amber-50/80 text-amber-950'
          }`}
        >
          <div className="flex items-center gap-2">
            {driver.dailySafetyChecklistCompletedToday ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <ClipboardCheck className="h-4 w-4 shrink-0 text-amber-700" />
            )}
            <div>
              <span className="font-extrabold">
                Daily 5-Point Vehicle Safety &amp; Cleanliness Check ({state.businessDate}):{' '}
              </span>
              {driver.dailySafetyChecklistCompletedToday ? (
                <span>
                  Verified 5/5 at{' '}
                  <span className="font-mono font-bold">
                    {driver.dailySafetyChecklistCompletedAt
                      ? new Date(driver.dailySafetyChecklistCompletedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'today'}
                  </span>{' '}
                  · Audit logged
                </span>
              ) : (
                <span>
                  Required before switching your status to Available today.
                </span>
              )}
            </div>
          </div>
          {!driver.dailySafetyChecklistCompletedToday && !driver.docsExpiredLocked && (
            <button
              type="button"
              onClick={() => {
                setChecklistAutoGoAvailable(driver.status === 'offline' || driver.status === 'on_break');
                setShowSafetyChecklistModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-amber-700 cursor-pointer"
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              Complete 5-Point Checklist
            </button>
          )}
        </div>
      </div>

      {/* In-Vehicle Display Mode & Driver Safety Banner (Apple CarPlay / Android Play Auto-Launch OR Mounted Phone Warning) */}
      <div className="rounded-2xl border-2 border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wide text-slate-900 flex items-center gap-1.5">
              <Car className="h-4 w-4 text-blue-700" />
              In-Car Screen &amp; Driving Safety Mode
            </div>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Select whether your vehicle has Apple CarPlay, Android Play, or uses your phone on a
              mount.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'apple_carplay', label: 'Apple CarPlay' },
                { id: 'android_play', label: 'Android Play' },
                { id: 'phone_only', label: 'No CarPlay / Android Play (Phone)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  onSelectInCarMode(opt.id, opt.id !== 'phone_only')
                }
                className={`rounded-xl px-3 py-2 text-xs font-bold cursor-pointer transition-colors ${
                  inCarMode === opt.id
                    ? opt.id === 'phone_only'
                      ? 'bg-amber-600 text-white'
                      : 'bg-slate-950 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {inCarMode === 'phone_only' ? (
          <div className="rounded-xl border-2 border-amber-500 bg-amber-50 p-4 space-y-2.5 text-amber-950">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-6 w-6 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1 flex-1">
                <div className="text-sm font-extrabold uppercase tracking-wide text-amber-950">
                  SAFETY WARNING — PHONE MUST BE MOUNTED &amp; ON A CHARGER
                </div>
                <p className="text-xs font-semibold leading-relaxed">
                  Because this vehicle does not have Apple CarPlay or Android Play, you are using
                  24/7 Rides on your phone. For safety, your phone{' '}
                  <strong className="underline">
                    MUST be secured in a hands-free dashboard or windshield mount
                  </strong>{' '}
                  AND <strong className="underline">plugged into a charger</strong> at all times
                  while driving. Never hold your phone in your hand while operating your vehicle.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-amber-300/70">
              <label className="flex items-center gap-2 text-xs font-extrabold text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={phoneMountSafetyAck}
                  onChange={(e) => setPhoneMountSafetyAck(e.target.checked)}
                  className="h-4 w-4 rounded border-amber-600 text-amber-700"
                />
                Confirmed: My phone is securely mounted hands-free AND plugged into a charger.
              </label>

              <div className="flex items-center gap-2 text-xs font-mono font-bold">
                {deviceSafety.charging === false ? (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-white animate-pulse">
                    <BatteryWarning className="h-3.5 w-3.5" />
                    PLUG IN CHARGER NOW ({deviceSafety.batteryLevel}%)
                  </span>
                ) : deviceSafety.charging === true ? (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-white">
                    <BatteryCharging className="h-3.5 w-3.5" />
                    Charger Connected ({deviceSafety.batteryLevel}%)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-amber-200 px-2.5 py-1 text-amber-950">
                    <BatteryCharging className="h-3.5 w-3.5" />
                    Keep Phone On Charger
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-950">
            <div className="space-y-0.5 max-w-2xl">
              <div className="font-extrabold flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-blue-700 shrink-0" />
                {inCarMode === 'android_play' ? 'Android Play' : 'Apple CarPlay'} Auto-Launch
                Configured
              </div>
              <p className="text-[11px] leading-relaxed">
                When activated, 24/7 Rides automatically places the app onto your car&apos;s screen
                so you can run everything hands-free on the dash. Remember: your phone{' '}
                <strong>must stay plugged into a charger, always connected, and stationary without motion</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-1.5 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoLaunchCarScreen}
                  onChange={(e) => onToggleAutoLaunchCarScreen(e.target.checked)}
                  className="rounded border-blue-400 text-blue-700"
                />
                Auto-place on Car Screen
              </label>
              <button
                type="button"
                onClick={onEnterCarPlay}
                className="rounded-xl bg-slate-950 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-slate-800 cursor-pointer"
              >
                Open {inCarMode === 'android_play' ? 'Android Play' : 'Apple CarPlay'} Screen Now
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Feedback Notices & Lockout Banners */}
      {!driver.isApproved && (
        <div className="rounded-2xl border-2 border-amber-500 bg-amber-50 p-4 text-sm font-bold text-amber-950 flex items-center gap-3">
          <Lock className="h-5 w-5 text-amber-700 shrink-0" />
          Pending Admin Approval: Upload your current Driver&apos;s License, Insurance, and
          Registration. Only an Admin can approve your driver account to go online.
        </div>
      )}

      {(driver.docsExpiredLocked || driver.status === 'locked_expired_docs') && (
        <div className="rounded-2xl border-2 border-red-600 bg-red-50 p-5 text-red-950 flex items-start gap-3">
          <Lock className="h-6 w-6 text-red-700 shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h2 className="text-base font-extrabold text-red-900">
              Account Locked Immediately — Expired Documentation
            </h2>
            <p className="text-sm font-medium">
              One or more of your required compliance documents (Driver&apos;s License, Auto
              Insurance, or Vehicle Registration) has reached its expiration date. Your account is
              automatically blocked until <strong>Supervisor Jack Hardy</strong> verifies
              and updates your renewed documents in the Admin Onboarding Portal.
            </p>
            <div className="space-y-1 pt-1">
              {(driver.documentReminders || [])
                .filter((r) => r.isExpired)
                .map((rem) => (
                  <div
                    key={`${rem.docType}-${rem.expiryDate}`}
                    className="rounded-lg bg-white/90 border border-red-300 px-3 py-2 text-xs font-bold text-red-900"
                  >
                    {rem.docLabel}: Expired on{' '}
                    <span className="font-mono">{rem.expiryDate}</span> — Admin verification
                    required to unlock.
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {(driver.documentReminders || []).some((r) => !r.isExpired) && (
        <div className="rounded-2xl border-2 border-amber-500 bg-amber-50 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-extrabold uppercase text-amber-950">
            <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
            Expiring Documentation Reminders (45 / 35 / 25 / 15 / 5-Day Schedule)
          </div>
          <div className="space-y-2">
            {(driver.documentReminders || [])
              .filter((r) => !r.isExpired)
              .map((rem) => {
                const isUrgent = rem.milestoneDays <= 15;
                return (
                  <div
                    key={`${rem.docType}-${rem.expiryDate}-${rem.milestoneDays}`}
                    className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                      isUrgent
                        ? 'border-red-400 bg-red-50 text-red-950'
                        : 'border-amber-300 bg-white text-amber-950'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold">
                      <span>
                        {rem.milestoneDays}-Day Reminder · {rem.docLabel}
                      </span>
                      <span className="font-mono">
                        {rem.daysRemaining} day{rem.daysRemaining === 1 ? '' : 's'} left · Exp{' '}
                        {rem.expiryDate}
                      </span>
                    </div>
                    <p className="mt-1 font-medium leading-snug">{rem.message}</p>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {driver.status === 'locked_cash_owed' && (
        <div className="rounded-2xl border-2 border-red-600 bg-red-50 p-5 text-red-950 flex items-start gap-3">
          <Lock className="h-6 w-6 text-red-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-base font-extrabold text-red-900">
              Account Blocked — Negative Cashout Balance Owed to Admin
            </h2>
            <p className="mt-1 text-sm font-medium">
              Your cash rides exceeded your credit card earnings, leaving a negative cashout balance
              of <strong className="font-mono">-${Math.abs(netDailyBalance).toFixed(2)}</strong>.
              You must pay this balance to <strong>Mandi Bonnette</strong> or{' '}
              <strong>Jack Hardy</strong> and have them mark it <strong>PAID</strong> before you can
              continue driving.
            </p>
          </div>
        </div>
      )}

      {actionError && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {actionNotice}
        </div>
      )}

      {/* Scheduled Ride Reminder Alerts (30-Minute Advance Dispatch) */}
      {scheduledRides.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-extrabold uppercase text-amber-950">
            <span className="inline-flex items-center gap-2">
              <Calendar className="h-4 w-4 text-amber-700" />
              Upcoming Scheduled Rides ({SCHEDULED_DISPATCH_LEAD_MINUTES}-Min Early Dispatch)
            </span>
            <span className="text-[11px] font-bold normal-case text-amber-800">
              Dispatched 30 minutes prior so drivers are never late
            </span>
          </div>
          {scheduledRides.map((sr) => {
            const minsUntil = sr.scheduledFor
              ? Math.round((new Date(sr.scheduledFor).getTime() - nowMs) / 60000)
              : 60;
            const openAt = getScheduledDispatchOpenAt(sr.scheduledFor);
            const dispatchReady = isScheduledRideReadyForDispatch(sr, nowMs);
            return (
              <div
                key={sr.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white border border-amber-200 px-3.5 py-2.5 text-xs"
              >
                <div className="space-y-0.5">
                  <div>
                    <span className="font-bold text-slate-900">{sr.riderName}</span> ·{' '}
                    {sr.pickupAddress} → {sr.dropoffAddress}
                  </div>
                  <div className="text-slate-600">
                    Scheduled Pickup:{' '}
                    <span className="font-mono font-semibold text-slate-900">
                      {sr.scheduledFor ? new Date(sr.scheduledFor).toLocaleString() : 'TBD'}
                    </span>{' '}
                    ({minsUntil > 0 ? `in ${minsUntil} min` : 'DUE NOW'})
                    {openAt && (
                      <>
                        {' '}· Dispatch Opens:{' '}
                        <span className="font-mono font-semibold">
                          {openAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {sr.driverId === driver.userId
                      ? 'Assigned to You'
                      : sr.requestedDriverId === driver.userId
                        ? 'Rider Specifically Chose You'
                        : 'Open Scheduled Queue — First Available Driver at Dispatch Time'}
                  </div>
                </div>
                {dispatchReady ? (
                  <span className="rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-extrabold text-white">
                    {sr.driverId ? 'HEAD TO PICKUP NOW' : '30-MIN DISPATCH ACTIVE'}
                  </span>
                ) : (
                  <span className="rounded-lg bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-900">
                    Opens 30 min prior
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Compliance Document Upload Panel (Req 1) */}
      {showDocsPanel && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold text-slate-900">
              Driver Compliance Documents (Automated Expiration Check + Admin Verification)
            </h2>
            <span className="text-xs text-slate-500">
              Approval Status: {driver.isApproved ? 'Admin Approved' : 'Awaiting Admin Approval'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {[
              {
                label: "Driver's License",
                status: driver.licenseDocStatus,
                expiry: driver.licenseExpiry,
                file: driver.licenseFileName,
              },
              {
                label: 'Auto Insurance',
                status: driver.insuranceDocStatus,
                expiry: driver.insuranceExpiry,
                file: driver.insuranceFileName,
              },
              {
                label: 'Vehicle Registration',
                status: driver.registrationDocStatus,
                expiry: driver.registrationExpiry,
                file: driver.registrationFileName,
              },
            ].map((doc) => (
              <div
                key={doc.label}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1"
              >
                <div className="font-bold text-slate-900">{doc.label}</div>
                <div
                  className={`font-bold uppercase ${
                    doc.status === 'verified'
                      ? 'text-emerald-700'
                      : doc.status === 'pending'
                        ? 'text-amber-700'
                        : 'text-red-700'
                  }`}
                >
                  {doc.status}
                </div>
                <div className="text-slate-600 truncate">{doc.file || 'No file uploaded'}</div>
                <div className="font-mono text-slate-500">
                  Exp: {doc.expiry || 'Not provided'}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleUploadDoc} className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2">
            <select
              value={docType}
              onChange={(e) =>
                setDocType(e.target.value as 'license' | 'insurance' | 'registration')
              }
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
            >
              <option value="license">Driver&apos;s License</option>
              <option value="insurance">Auto Insurance</option>
              <option value="registration">Vehicle Registration</option>
            </select>
            <input
              type="text"
              required
              value={docFileName}
              onChange={(e) => setDocFileName(e.target.value)}
              placeholder="Document file name (e.g. OH_License_2028.pdf)"
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
            <input
              type="date"
              required
              value={docExpiry}
              onChange={(e) => setDocExpiry(e.target.value)}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload &amp; Verify
            </button>
          </form>
        </div>
      )}

      {/* Main 2-Column Driver Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (7 cols): Active Ride + Queued Ride + Daily Log */}
        <div className="lg:col-span-7 space-y-6">
          {/* Active Ride Control Card */}
          {activeRide ? (
            <div className="rounded-2xl border-2 border-blue-700 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold uppercase text-blue-700">
                    Active Ride · {activeRide.status.replace(/_/g, ' ')}
                  </span>
                  <h2 className="text-xl font-extrabold text-slate-900">
                    {activeRide.riderName}{' '}
                    <span className="text-sm font-medium text-slate-500">
                      ({activeRide.riderPhone})
                    </span>
                  </h2>
                </div>
                <div className="text-right">
                  <div className="font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
                    ${activeRide.totalFare.toFixed(2)}
                  </div>
                  <div className="text-xs font-semibold text-emerald-700">
                    {activeRide.isVipRide || activeRide.discountType ? (
                      <>
                        VIP · 100% Paid to Driver (Gas Offset): ${activeRide.driverShare.toFixed(2)} (
                        {activeRide.paymentMethod === 'cash'
                          ? 'CASH — Keep 100%'
                          : 'CARD — $0 Fees'})
                      </>
                    ) : (
                      <>
                        Driver Est. Share: ${activeRide.driverShare.toFixed(2)} (
                        {activeRide.paymentMethod === 'cash' ? 'CASH' : 'CARD'})
                      </>
                    )}
                  </div>
                  {(activeRide.isVipRide || activeRide.discountType) && (
                    <div className="mt-0.5 text-[11px] font-medium text-amber-800">
                      Company assumes booking &amp; card fees (Charity &amp; Community)
                    </div>
                  )}
                  {activeRide.receiptNumber && (
                    <div className="mt-0.5 font-mono text-[11px] font-bold text-blue-800">
                      Receipt #{activeRide.receiptNumber}
                    </div>
                  )}
                </div>
              </div>

              <RideProgressIndicator ride={activeRide} perspective="driver" />

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-sm">
                <div className="flex items-start gap-2">
                  <MapPin className="h-4 w-4 text-blue-700 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs text-slate-500">Pickup</div>
                    <div className="font-semibold text-slate-900">{activeRide.pickupAddress}</div>
                  </div>
                </div>
                {activeRide.stops.map((st, idx) => (
                  <div key={st.id} className="flex items-start gap-2">
                    <Clock className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                    <div>
                      <div className="text-xs text-amber-700 font-semibold">
                        Intermediate Stop {idx + 1}
                        {activeRide.currentStopIndex === idx && activeRide.status === 'at_stop'
                          ? ' (CURRENTLY WAITING)'
                          : st.departedAt
                            ? ' (COMPLETED)'
                            : ''}
                      </div>
                      <div className="font-medium text-slate-800">{st.address}</div>
                    </div>
                  </div>
                ))}
                <div className="flex items-start gap-2">
                  <Navigation className="h-4 w-4 text-slate-900 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs text-slate-500">Dropoff</div>
                    <div className="font-semibold text-slate-900">{activeRide.dropoffAddress}</div>
                  </div>
                </div>
              </div>

              {/* Live Automatic Wait Timer Readout (NO manual wait-charge button per Req 41!) */}
              {waitTimer && (
                <div
                  className={`rounded-xl border p-3.5 flex items-center justify-between ${
                    waitTimer.isChargingWait
                      ? 'border-red-300 bg-red-50 text-red-950'
                      : 'border-amber-300 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div>
                    <div className="text-xs font-extrabold uppercase">
                      {waitTimer.isChargingWait
                        ? 'Automatic $0.75/Min Wait Billing Active'
                        : 'Free 5-Minute Wait Countdown (Automatic)'}
                    </div>
                    <div className="text-xs">
                      {waitTimer.isChargingWait
                        ? `Auto-adding +$${waitTimer.liveWaitFee.toFixed(2)} (${waitTimer.billableMinutes} min) until you tap Proceed.`
                        : 'Rider screen is flashing with alarm. Auto-charges $0.75/min after 5:00.'}
                    </div>
                  </div>
                  <div className="font-mono text-2xl font-extrabold tabular-nums">
                    {waitTimer.formattedCountdown}
                  </div>
                </div>
              )}

              {/* Installed Google Maps App Driving Directions: Step 1 Pickup → Step 2 Destination (iOS & Android URLs) */}
              {(() => {
                const liveOriginLat = driverPhoneGps?.lat ?? driver.lat;
                const liveOriginLng = driverPhoneGps?.lng ?? driver.lng;
                const pickupNav = buildGoogleMapsAppUrls({
                  originLat: liveOriginLat,
                  originLng: liveOriginLng,
                  destinationAddress: activeRide.pickupAddress,
                  lat: activeRide.pickupLat,
                  lng: activeRide.pickupLng,
                });
                const destNav = buildGoogleMapsAppUrls({
                  originLat:
                    activeRide.status === 'in_progress' || activeRide.status === 'at_stop'
                      ? liveOriginLat
                      : activeRide.pickupLat,
                  originLng:
                    activeRide.status === 'in_progress' || activeRide.status === 'at_stop'
                      ? liveOriginLng
                      : activeRide.pickupLng,
                  destinationAddress: activeRide.dropoffAddress,
                  lat: activeRide.dropoffLat,
                  lng: activeRide.dropoffLng,
                  waypoints: activeRide.stops.map((s) => s.address),
                });
                const isPickupPhase =
                  activeRide.status === 'accepted' || activeRide.status === 'arrived';

                return (
                  <div className="rounded-xl border-2 border-blue-200 bg-blue-50/60 p-3.5 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-extrabold text-blue-950 flex items-center gap-1.5">
                        <Smartphone className="h-4 w-4 text-blue-700" />
                        Free Google Maps &amp; Apple Maps GPS Navigation ($0 · iOS &amp; Android)
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowNavUrls((v) => !v)}
                        className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                      >
                        {showNavUrls ? 'Hide App URLs' : 'View Free App URLs'}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {/* Leg 1: Drive to Pickup */}
                      <div
                        className={`rounded-xl border p-3 space-y-2 ${
                          isPickupPhase
                            ? 'border-blue-600 bg-white shadow-xs'
                            : 'border-slate-200 bg-white/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-blue-900">
                            1. Drive to Pickup Address
                          </span>
                          {isPickupPhase && (
                            <span className="rounded bg-blue-700 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                              ACTIVE LEG
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 truncate">
                          {activeRide.pickupAddress}
                        </div>
                        {(() => {
                          const pickupOsNav = resolveOsFreeMapLinks(
                            pickupNav.universalUrl,
                            pickupNav.appleMapsUrl,
                            driver.defaultNavApp
                          );
                          return (
                            <div className="flex flex-wrap gap-1.5">
                              <a
                                href={pickupOsNav.primaryUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-700 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-blue-800"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                {pickupOsNav.primaryAppName} (Free)
                              </a>
                              <a
                                href={pickupOsNav.secondaryUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-900 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-slate-800"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                {pickupOsNav.secondaryAppName} (Free)
                              </a>
                            </div>
                          );
                        })()}
                      </div>

                      {/* Leg 2: Drive to Destination */}
                      <div
                        className={`rounded-xl border p-3 space-y-2 ${
                          !isPickupPhase
                            ? 'border-emerald-600 bg-white shadow-xs'
                            : 'border-slate-200 bg-white/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-emerald-900">
                            2. Drive to Destination
                          </span>
                          {!isPickupPhase && (
                            <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                              ACTIVE LEG
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 truncate">
                          {activeRide.dropoffAddress}
                        </div>
                        {(() => {
                          const destOsNav = resolveOsFreeMapLinks(
                            destNav.universalUrl,
                            destNav.appleMapsUrl,
                            driver.defaultNavApp
                          );
                          return (
                            <div className="flex flex-wrap gap-1.5">
                              <a
                                href={destOsNav.primaryUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-emerald-700"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                {destOsNav.primaryAppName} (Free)
                              </a>
                              <a
                                href={destOsNav.secondaryUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-900 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-slate-800"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                {destOsNav.secondaryAppName} (Free)
                              </a>
                            </div>
                          );
                        })()}
                      </div>
                    </div>

                    {showNavUrls && (
                      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2 text-[11px]">
                        <div className="font-extrabold text-slate-800">
                          Free Rideshare-Standard Installed Google Maps App URLs ($0 No API Fees)
                        </div>
                        {[
                          { label: 'Pickup — iOS Return-to-App (comgooglemaps-x-callback://)', url: pickupNav.iosCallbackUrl },
                          { label: 'Pickup — Android Turn-by-Turn GPS (google.navigation:)', url: pickupNav.androidUrl },
                          { label: 'Destination — iOS Return-to-App (comgooglemaps-x-callback://)', url: destNav.iosCallbackUrl },
                          { label: 'Destination — Android Turn-by-Turn GPS (google.navigation:)', url: destNav.androidUrl },
                        ].map((item) => (
                          <div key={item.label} className="space-y-0.5">
                            <div className="flex items-center justify-between gap-2 font-bold text-slate-700">
                              <span>{item.label}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopyText(item.label, item.url)}
                                className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                              >
                                <Copy className="h-3 w-3" />
                                {copiedUrlLabel === item.label ? 'Copied!' : 'Copy'}
                              </button>
                            </div>
                            <div className="rounded bg-slate-100 px-2 py-1 font-mono text-[10px] text-slate-700 break-all">
                              {item.url}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Primary Trip Step Actions */}
              <div className="flex flex-wrap gap-2.5">
                {navTarget && driver.defaultNavApp !== 'google_maps' && (
                  <a
                    href={buildNavigationUrl(
                      driver.defaultNavApp,
                      navTarget.address,
                      navTarget.lat,
                      navTarget.lng,
                      driverPhoneGps?.lat ?? driver.lat,
                      driverPhoneGps?.lng ?? driver.lng
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-4 py-2 text-xs font-bold text-blue-900 hover:bg-blue-100"
                  >
                    <Navigation className="h-4 w-4" />
                    Navigate ({getNavAppLabel(driver.defaultNavApp)})
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}

                {activeRide.status === 'accepted' && (
                  <button
                    type="button"
                    onClick={() =>
                      callApi(
                        `/api/rides/${activeRide.id}/arrived`,
                        'POST',
                        {},
                        'Marked Arrived! Rider screen is now flashing with Classic Alarm & 5-min free timer.'
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <MapPin className="h-4 w-4" />
                    Arrived at Pickup
                  </button>
                )}

                {activeRide.status === 'arrived' &&
                  activeRide.paymentMethod === 'cash' &&
                  !activeRide.cashPaidUpfront && (
                    <div className="w-full rounded-xl border-2 border-emerald-500 bg-emerald-50 p-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="text-xs font-extrabold uppercase tracking-wide text-emerald-950 flex items-center gap-1.5">
                          <DollarSign className="h-4 w-4 text-emerald-700" />
                          Cash Payment Requested — Did You Collect Cash?
                        </div>
                        <p className="text-[11px] font-semibold text-emerald-900">
                          You MUST click <strong>Cash Collected</strong> after receiving{' '}
                          <span className="font-mono font-extrabold">
                            ${activeRide.totalFare.toFixed(2)}
                          </span>{' '}
                          from {activeRide.riderName}. You cannot proceed to the destination or
                          complete this trip until Cash Collected is confirmed.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          callApi(
                            `/api/rides/${activeRide.id}/cash-paid`,
                            'POST',
                            {},
                            'Cash Collected confirmed! You may now proceed to the destination.'
                          )
                        }
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 cursor-pointer shrink-0 shadow-xs"
                      >
                        <DollarSign className="h-4 w-4" />
                        Cash Collected (${activeRide.totalFare.toFixed(2)})
                      </button>
                    </div>
                  )}

                {activeRide.status === 'arrived' && (
                  <button
                    type="button"
                    disabled={activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront}
                    title={
                      activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront
                        ? 'Click the Cash Collected icon first before proceeding to the destination.'
                        : 'Proceed to destination'
                    }
                    onClick={() =>
                      callApi(
                        `/api/rides/${activeRide.id}/start`,
                        'POST',
                        {},
                        'Trip started — proceeding to destination.'
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Car className="h-4 w-4" />
                    {activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront
                      ? 'Proceed Locked — Click Cash Collected First'
                      : 'Proceed to Destination'}
                  </button>
                )}

                {activeRide.status === 'in_progress' && nextStopExists && (
                  <button
                    type="button"
                    onClick={() =>
                      callApi(
                        `/api/rides/${activeRide.id}/stop-arrived`,
                        'POST',
                        {},
                        'Arrived at intermediate stop — 5 free minutes started (then $0.75/min automatic).'
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <MapPin className="h-4 w-4" />
                    Arrived at Stop {activeRide.currentStopIndex + 2}
                  </button>
                )}

                {activeRide.status === 'at_stop' && (
                  <button
                    type="button"
                    onClick={() =>
                      callApi(
                        `/api/rides/${activeRide.id}/stop-proceed`,
                        'POST',
                        {},
                        'Departed stop — proceeding to next destination.'
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
                  >
                    <Navigation className="h-4 w-4" />
                    Proceed to Next Stop / Destination
                  </button>
                )}

                {activeRide.status === 'in_progress' && !nextStopExists && (
                  <div className="flex flex-wrap items-center gap-2">
                    {activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront && (
                      <button
                        type="button"
                        onClick={() =>
                          callApi(
                            `/api/rides/${activeRide.id}/cash-paid`,
                            'POST',
                            {},
                            'Cash Collected confirmed! You may now complete this trip.'
                          )
                        }
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <DollarSign className="h-4 w-4" />
                        Cash Collected (${activeRide.totalFare.toFixed(2)})
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront}
                      title={
                        activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront
                          ? 'Cash Collected icon must be clicked before completing a cash trip.'
                          : 'Complete Dropoff'
                      }
                      onClick={() =>
                        callApi(
                          `/api/rides/${activeRide.id}/complete`,
                          'POST',
                          {},
                          'Ride completed & logged to your daily earnings ledger!'
                        )
                      }
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {activeRide.paymentMethod === 'cash' && !activeRide.cashPaidUpfront
                        ? 'Complete Locked — Cash Collected Required'
                        : 'Complete Dropoff'}
                    </button>
                  </div>
                )}
              </div>

              {/* Driver Arrival Cancellation Protocol: No Car Seat ($50 Flat · 75% Driver / 25% Company) & No Show */}
              {activeRide.status === 'arrived' && (
                <div className="rounded-xl border border-red-200 bg-red-50/70 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-extrabold text-red-900">
                      Driver Arrival Cancellation Protocol (Logged for Administrative Review)
                    </div>
                    <div className="inline-flex rounded-lg bg-red-100/90 p-0.5 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => setArrivalCancelTab('no_child_seat')}
                        className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                          arrivalCancelTab === 'no_child_seat'
                            ? 'bg-red-600 text-white shadow-xs'
                            : 'text-red-900 hover:bg-red-200/70'
                        }`}
                      >
                        No Car Seat ($50 Flat)
                      </button>
                      <button
                        type="button"
                        onClick={() => setArrivalCancelTab('no_show')}
                        className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                          arrivalCancelTab === 'no_show'
                            ? 'bg-red-800 text-white shadow-xs'
                            : 'text-red-900 hover:bg-red-200/70'
                        }`}
                      >
                        No Show
                      </button>
                    </div>
                  </div>

                  {arrivalCancelTab === 'no_child_seat' ? (
                    <div className="space-y-3 rounded-xl border border-red-300 bg-white/95 p-3.5">
                      <div className="text-xs font-extrabold text-red-900 flex items-center gap-1.5">
                        <ShieldAlert className="h-4 w-4 text-red-600 shrink-0" />
                        No Car Seat — Attempted to Get in the Ride Without a Car Seat
                      </div>
                      <p className="text-[11px] text-red-900/90 leading-relaxed">
                        If a rider <strong>attempts to get in the ride without a car seat</strong>,
                        a <strong>$50.00 flat fee</strong> is charged (
                        {activeRide.isVipRide || activeRide.discountType ? (
                          <strong>VIP 100% Driver = $50.00 / $0.00 Company</strong>
                        ) : (
                          <>
                            <strong>75% Driver = $37.50</strong> /{' '}
                            <strong>25% Company = $12.50</strong>
                          </>
                        )}
                        ). Any unpaid fee immediately blocks BOTH the rider AND pickup address until
                        paid or cleared by a Supervisor.
                      </p>

                      {/* Confirmation that rider attempted to get in the ride without a car seat */}
                      <label className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-bold text-red-950 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={attemptedEntryConfirmed}
                          onChange={(e) => setAttemptedEntryConfirmed(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-red-600"
                        />
                        <span>
                          Confirmed: Rider attempted to get in the ride without a required child car
                          seat (charge $50.00 flat fee —{' '}
                          {activeRide.isVipRide || activeRide.discountType
                            ? '100% Driver / $0 Company'
                            : '75% Driver / 25% Company'}
                          ).
                        </span>
                      </label>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!attemptedEntryConfirmed}
                          onClick={async () => {
                            const { ok, data } = await callApi(
                              `/api/rides/${activeRide.id}/cancel-driver`,
                              'POST',
                              {
                                reason: 'no_child_seat',
                                childrenWithoutSeat: noSeatChildCount,
                                attemptedEntryWithoutSeat: true,
                              }
                            );
                            if (ok) {
                              setAttemptedEntryConfirmed(false);
                              setNoSeatChildCount(1);
                              showToast(
                                `Cancelled (Attempted to Get in Ride Without Car Seat): $${data.cancelFee.toFixed(2)} flat fee logged (Driver $${data.driverShare.toFixed(2)} / Co. $${data.companyShare.toFixed(2)}).${
                                  data.unpaidBlocked
                                    ? ' Rider & pickup address immediately BLOCKED until paid or Supervisor override.'
                                    : ''
                                }`
                              );
                            }
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-40 cursor-pointer"
                        >
                          <ShieldAlert className="h-4 w-4" />
                          Cancel: Attempted Entry Without Car Seat ($50.00 Flat)
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            callApi(
                              `/api/rides/${activeRide.id}/flag-banned`,
                              'POST',
                              {},
                              'Rider & pickup address flagged as Banned Previous Customer for Admin review.'
                            )
                          }
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-400 bg-white px-3.5 py-2 text-xs font-bold text-red-800 hover:bg-red-50 cursor-pointer"
                        >
                          <Flag className="h-4 w-4" />
                          Flag Banned Customer
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <p className="text-[11px] text-red-900/90 leading-relaxed">
                        <strong>No Show:</strong>{' '}
                        {activeRide.pickupDistanceFromMansfield > 30
                          ? activeRide.isVipRide || activeRide.discountType
                            ? 'Out-of-Range VIP Pickup triggers $25.00 flat fee (100% Driver / $0 Company).'
                            : 'Out-of-Range Pickup triggers $50 + pickup fee (90% Driver / 10% Company).'
                          : activeRide.isVipRide || activeRide.discountType
                            ? 'In-Range VIP Pickup triggers $15.00 fee (100% Driver / $0 Company).'
                            : 'In-Range Pickup triggers $15.00 fee (70% Driver = $10.50 / 30% Company = $4.50).'}{' '}
                        Any unpaid cancellation fee immediately blocks BOTH the rider AND pickup
                        address until paid or cleared by a Supervisor.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const { ok, data } = await callApi(
                              `/api/rides/${activeRide.id}/cancel-driver`,
                              'POST',
                              { reason: 'no_show' }
                            );
                            if (ok) {
                              showToast(
                                `Cancelled (No Show): $${data.cancelFee.toFixed(2)} fee logged for Admin review (Driver $${data.driverShare.toFixed(2)} / Co. $${data.companyShare.toFixed(2)}).${
                                  data.unpaidBlocked
                                    ? ' Rider & pickup address immediately BLOCKED.'
                                    : ''
                                }`
                              );
                            }
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-red-800 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-900 cursor-pointer"
                        >
                          <XCircle className="h-4 w-4" />
                          Cancel: No Show
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            callApi(
                              `/api/rides/${activeRide.id}/flag-banned`,
                              'POST',
                              {},
                              'Rider & pickup address flagged as Banned Previous Customer for Admin review.'
                            )
                          }
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-400 bg-white px-3.5 py-2 text-xs font-bold text-red-800 hover:bg-red-50 cursor-pointer"
                        >
                          <Flag className="h-4 w-4" />
                          Flag Banned Customer
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center space-y-2">
              <Car className="h-9 w-9 mx-auto text-blue-700" />
              <h2 className="text-base font-extrabold text-slate-900">
                {driver.status === 'available'
                  ? 'Online & Waiting for Next Dispatch'
                  : driver.status === 'on_break'
                    ? 'On Temporary Break'
                    : 'Currently Offline'}
              </h2>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Incoming rides flash full-screen with Classic Alarm audio until accepted, declined,
                or claimed by another driver. First driver to tap Accept wins the dispatch.
              </p>
              {todayRides[0] && todayRides[0].status === 'completed' && (
                <div className="pt-3 mt-3 border-t border-slate-200 text-left space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-800">
                      Last Completed Trip · {todayRides[0].riderName}
                    </span>
                    <span className="font-mono font-bold text-emerald-700 tabular-nums">
                      +${todayRides[0].driverShare.toFixed(2)} driver share
                    </span>
                  </div>
                  <RideProgressIndicator
                    ride={todayRides[0]}
                    perspective="driver"
                    compact
                  />
                </div>
              )}
            </div>
          )}

          {/* Queued Ride Slot (Max 1 Queued Ride — Req 5, 41) */}
          {queuedRide && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-extrabold uppercase text-blue-800">
                    Next Queued Ride (1 of 1 Queue Slot Filled)
                  </div>
                  <div className="text-sm font-bold text-slate-900">
                    {queuedRide.riderName} · {queuedRide.pickupAddress} → {queuedRide.dropoffAddress}
                  </div>
                </div>
                <div className="font-mono text-sm font-extrabold text-blue-900 tabular-nums">
                  ${queuedRide.driverShare.toFixed(2)} est.
                </div>
              </div>
              <RideProgressIndicator
                ride={queuedRide}
                perspective="driver"
                compact
              />
            </div>
          )}

          {/* Driver Daily Log (00:00–23:59) */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  Driver Daily Earnings Log ({state.businessDate} · 00:00–23:59)
                </h3>
                <p className="text-xs text-slate-500">
                  Card ride fares + 100% of tips = Credit to you · Cash collected = Debit owed ·
                  Paid via Stripe Connect or settled directly with Admin.
                </p>
              </div>
            </div>

            {/* Stripe Connect Express Driver Payouts Card */}
            <div className="border-b border-slate-200 bg-indigo-50/40 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-slate-900">
                  <Landmark className="h-4 w-4 text-indigo-700" />
                  <span>Stripe Connect Driver Payouts</span>
                  {driver.stripePayoutsEnabled ? (
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                      Active · Payouts Enabled
                    </span>
                  ) : driver.stripeAccountId ? (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                      Onboarding Pending
                    </span>
                  ) : (
                    <span className="rounded bg-slate-200 px-2 py-0.5 text-[10px] font-extrabold text-slate-700">
                      Not Connected
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-600">
                  {driver.stripePayoutsEnabled
                    ? `Connected Express account (${driver.stripeAccountId}) is ready to receive direct Stripe Connect payouts.`
                    : driver.stripeAccountId
                      ? `Account ${driver.stripeAccountId} started — finish Stripe Express verification to enable direct bank payouts.`
                      : 'Link your bank account or debit card securely through Stripe Express to receive direct card-earnings payouts.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!driver.stripePayoutsEnabled && (
                  <button
                    type="button"
                    disabled={stripeConnectBusy}
                    onClick={async () => {
                      setStripeConnectBusy(true);
                      try {
                        const { ok, data } = await callApi(
                          `/api/drivers/${driver.userId}/stripe/connect-onboarding`,
                          'POST',
                          {}
                        );
                        if (ok && isSafeStripeHostUrl(data.url)) {
                          setStripeOnboardingUrl(data.url);
                          showToast(
                            'Stripe Connect onboarding link ready — tap "Open Stripe Onboarding" to continue.'
                          );
                        }
                      } finally {
                        setStripeConnectBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-indigo-800 disabled:opacity-50 cursor-pointer"
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    {driver.stripeAccountId ? 'Generate Onboarding Link' : 'Connect Stripe Payouts'}
                  </button>
                )}

                {isSafeStripeHostUrl(stripeOnboardingUrl) && (
                  <a
                    href={stripeOnboardingUrl!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-800"
                  >
                    Open Stripe Onboarding <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}

                {driver.stripeAccountId && (
                  <button
                    type="button"
                    disabled={stripeConnectBusy}
                    onClick={async () => {
                      setStripeConnectBusy(true);
                      try {
                        const { ok, data } = await callApi(
                          `/api/drivers/${driver.userId}/stripe/sync-status`,
                          'POST',
                          {}
                        );
                        if (ok) {
                          showToast(
                            data.payoutsEnabled
                              ? 'Stripe Connect verified! Payouts are active.'
                              : 'Synced Stripe status — verification still pending.'
                          );
                        }
                      } finally {
                        setStripeConnectBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Sync Status
                  </button>
                )}

                {driver.stripeOnboardingComplete && !isSafeStripeHostUrl(stripeDashboardUrl) && (
                  <button
                    type="button"
                    disabled={stripeConnectBusy}
                    onClick={async () => {
                      setStripeConnectBusy(true);
                      try {
                        const { ok, data } = await callApi(
                          `/api/drivers/${driver.userId}/stripe/dashboard-link`,
                          'POST',
                          {}
                        );
                        if (ok && isSafeStripeHostUrl(data.url)) {
                          setStripeDashboardUrl(data.url);
                        }
                      } finally {
                        setStripeConnectBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-indigo-300 bg-white px-3 py-2 text-xs font-bold text-indigo-800 hover:bg-indigo-50 cursor-pointer"
                  >
                    Express Dashboard Link
                  </button>
                )}

                {isSafeStripeHostUrl(stripeDashboardUrl) && (
                  <a
                    href={stripeDashboardUrl!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-xl border border-indigo-300 bg-white px-3 py-2 text-xs font-extrabold text-indigo-800 hover:bg-indigo-50"
                  >
                    Open Stripe Dashboard <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50 text-center">
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  Earned Credits (Driver Share)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-emerald-700 tabular-nums">
                  +${driver.dailyCreditEarned.toFixed(2)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  Cash Rides Collected (Debit)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-amber-700 tabular-nums">
                  -${driver.dailyCashCollected.toFixed(2)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  {netDailyBalance >= 0 ? 'Net Daily Balance' : 'Cash Owed (LOCKED)'}
                </div>
                <div
                  className={`mt-0.5 font-mono text-lg font-extrabold tabular-nums ${
                    netDailyBalance >= 0 ? 'text-blue-700' : 'text-red-700'
                  }`}
                >
                  {netDailyBalance >= 0
                    ? `$${netDailyBalance.toFixed(2)}`
                    : `-$${Math.abs(netDailyBalance).toFixed(2)}`}
                </div>
              </div>
            </div>

            {(netDailyBalance < 0 || driver.status === 'locked_cash_owed') && (
              <div className="border-b border-red-300 bg-red-50 px-5 py-3.5 text-xs font-bold text-red-950 flex items-start gap-2.5">
                <Lock className="h-4 w-4 text-red-700 shrink-0 mt-0.5" />
                <span>
                  <strong>CASH OWED:</strong> Card ride earnings do not cover your cash rides. You owe{' '}
                  <span className="font-mono text-red-800">
                    ${Math.abs(Math.min(0, netDailyBalance)).toFixed(2)}
                  </span>{' '}
                  to 24/7 Rides. Pay <strong>Mandi Bonnette</strong> or <strong>Jack Hardy</strong>{' '}
                  to be marked PAID before dispatch access is unlocked.
                </span>
              </div>
            )}

            <div className="border-b border-slate-200 px-5 py-4 bg-white space-y-3 text-xs">
              {netDailyBalance >= 0 && driver.status !== 'locked_cash_owed' ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600">
                    {driver.stripePayoutsEnabled
                      ? `Admin settles net balances via Stripe Connect transfer or you can request an in-person Admin cash payout (-$${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM fee).`
                      : `Admin settles balances directly (or connect Stripe payouts above) or you can request an in-person Admin cash payout (-$${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM fee).`}
                  </div>
                  <button
                    type="button"
                    disabled={netDailyBalance <= 0}
                    onClick={async () => {
                      const { ok } = await callApi(
                        `/api/drivers/${driver.userId}/midday-settle`,
                        'POST',
                        { payoutMethod: 'cash_pickup' }
                      );
                      if (ok) {
                        showToast(
                          'Admin cash payout requested ($5.00 ATM fee noted). You can keep driving!'
                        );
                      }
                    }}
                    className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-amber-700 disabled:opacity-40 cursor-pointer"
                  >
                    Request Admin Cash Payout (-${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM)
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs font-bold text-red-800">
                    Cash Owed: Pay ${Math.abs(Math.min(0, netDailyBalance)).toFixed(2)}{' '}
                    to Mandi Bonnette or Jack Hardy
                  </div>
                  <button
                    type="button"
                    disabled={driver.dailyCreditEarned === 0 && driver.dailyCashCollected === 0}
                    onClick={async () => {
                      const { ok, data } = await callApi(
                        `/api/drivers/${driver.userId}/midday-settle`,
                        'POST',
                        { payoutMethod: 'cash_paid_to_admin' }
                      );
                      if (ok) {
                        showToast(
                          `Negative cashout (-$${Math.abs(data.netAmount).toFixed(2)}) logged. Account & self-checkout stay locked until Mandi Bonnette or Jack Hardy marks your cash balance PAID.`
                        );
                      }
                    }}
                    className="rounded-xl bg-red-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-800 disabled:opacity-40 cursor-pointer"
                  >
                    Submit Cash Owed Notice (-${Math.abs(Math.min(0, netDailyBalance)).toFixed(2)} Due)
                  </button>
                </div>
              )}
            </div>

            {/* Ride-by-Ride Daily Log Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Rider / Route</th>
                    <th className="px-4 py-2.5 font-semibold">Type</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Total</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Driver Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {todayRides.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                        No completed or cancelled rides logged yet today.
                      </td>
                    </tr>
                  ) : (
                    todayRides.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5">
                          <div className="font-bold text-slate-900">{r.riderName}</div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[240px]">
                            {r.pickupAddress} → {r.dropoffAddress}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-slate-700">
                          {r.status === 'completed'
                            ? r.paymentMethod === 'cash'
                              ? 'Cash Ride'
                              : 'Card Ride'
                            : `Cancel (${(r.cancelReason || '').replace(/_/g, ' ')})`}
                          {(r.isVipRide || r.discountType) && (
                            <div className="text-[10px] font-bold text-amber-700">
                              VIP · 100% Driver (Gas Offset)
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                          ${(r.status === 'completed' ? r.totalFare : r.cancelFee).toFixed(2)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums text-emerald-700">
                          $
                          {(r.status === 'completed' ? r.driverShare : r.cancelDriverShare).toFixed(
                            2
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols): Live Map + Admin Chat */}
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Mansfield Ride Route Map
              </h3>
            </div>
            <LiveMap
              drivers={[]}
              pickupPoint={
                activeRide
                  ? {
                      lat: activeRide.pickupLat,
                      lng: activeRide.pickupLng,
                      address: activeRide.pickupAddress,
                    }
                  : null
              }
              dropoffPoint={
                activeRide
                  ? {
                      lat: activeRide.dropoffLat,
                      lng: activeRide.dropoffLng,
                      address: activeRide.dropoffAddress,
                    }
                  : null
              }
              originPoint={null}
              navApp={driver.defaultNavApp}
              heightClass="h-[300px]"
            />
          </div>

          {/* Add Location from Phone GPS or Street + ZIP (Driver Quick Waypoints & Directions) */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-blue-700" />
                Add Location (Phone GPS or Street + ZIP)
              </h3>
              <button
                type="button"
                disabled={customLocating}
                onClick={handleAddLocationFromGps}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Crosshair className="h-3.5 w-3.5" />
                Add My Phone GPS
              </button>
            </div>
            <form onSubmit={handleAddLocationByStreetZip} className="grid grid-cols-[1fr_84px_auto] gap-1.5">
              <input
                type="text"
                value={customStreet}
                onChange={(e) => setCustomStreet(e.target.value)}
                placeholder="Street address..."
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                type="text"
                value={customZip}
                onChange={(e) => setCustomZip(e.target.value.replace(/[^\d-]/g, '').slice(0, 10))}
                placeholder="ZIP"
                className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={customLocating}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </form>
            {savedLocations.length > 0 && (
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {savedLocations.map((loc) => {
                  const urls = buildGoogleMapsAppUrls({
                    originLat: driverPhoneGps?.lat ?? driver.lat,
                    originLng: driverPhoneGps?.lng ?? driver.lng,
                    destinationAddress: loc.formattedAddress,
                    lat: loc.lat,
                    lng: loc.lng,
                  });
                  return (
                    <div
                      key={loc.formattedAddress}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-slate-900 truncate">
                          {loc.formattedAddress}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">
                          {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <a
                          href={urls.iosUrl}
                          className="rounded bg-slate-900 px-2 py-1 text-[10px] font-bold text-white hover:bg-slate-800"
                        >
                          iOS Nav
                        </a>
                        <a
                          href={urls.androidUrl}
                          className="rounded bg-emerald-700 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-800"
                        >
                          Android Nav
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            setSavedLocations((prev) =>
                              prev.filter((item) => item.formattedAddress !== loc.formattedAddress)
                            )
                          }
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                          aria-label="Remove saved location"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <AdminChatPanel
            title="Supervisor Chat — Driver Questions & Concerns"
            messages={state.chatMessages}
            chatSessions={state.chatSessions}
            currentUserId={driver.userId}
            currentUserName={driver.name}
            currentUserRole="driver"
            activeRide={activeRide}
            onSendMessage={async (payload) => {
              await fetch('/api/chat', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify(payload),
              });
              await onRefresh();
            }}
          />
        </div>
      </div>

      {/* Floating Supervisor Chat Icon — Dispatches immediately to available Supervisors (accepted anytime for ASAP advice) */}
      {(() => {
        const driverSession = state.chatSessions.find((s) => s.threadKey === driver.userId);
        const isLive = driverSession?.status === 'active' || driverSession?.status === 'ringing';
        return (
          <button
            type="button"
            onClick={() => setShowSupervisorChatModal(true)}
            className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2.5 rounded-full bg-blue-700 px-4 py-3 text-xs font-extrabold text-white shadow-lg shadow-blue-900/25 hover:bg-blue-800 active:scale-[0.98] transition-all cursor-pointer"
            aria-label="Supervisor Chat"
            title="Message available Supervisors with questions or concerns (accepted anytime for ASAP advice)"
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            <span>Supervisor Chat</span>
            {isLive && (
              <span className="rounded-full bg-emerald-400 px-2 py-0.5 text-[10px] font-extrabold text-slate-950 uppercase">
                {driverSession?.status === 'active' ? 'Live' : 'Alerting'}
              </span>
            )}
          </button>
        );
      })()}

      {/* Driver Supervisor Chat Modal */}
      {showSupervisorChatModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg shadow-2xl">
            <AdminChatPanel
              title="Supervisor Chat — Driver Questions & Concerns"
              onClose={() => setShowSupervisorChatModal(false)}
              messages={state.chatMessages}
              chatSessions={state.chatSessions}
              currentUserId={driver.userId}
              currentUserName={driver.name}
              currentUserRole="driver"
              activeRide={activeRide}
              onSendMessage={async (payload) => {
                await fetch('/api/chat', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${authToken}`,
                  },
                  body: JSON.stringify(payload),
                });
                await onRefresh();
              }}
            />
          </div>
        </div>
      )}
      {/* Daily 5-Point Vehicle Safety & Cleanliness Checklist Modal */}
      {showSafetyChecklistModal && (
        <DailySafetyChecklistModal
          driver={driver}
          businessDate={state.businessDate}
          authToken={authToken}
          goAvailableOnSubmit={checklistAutoGoAvailable}
          onClose={() => setShowSafetyChecklistModal(false)}
          onCompleted={async ({ statusChangedToAvailable }) => {
            setShowSafetyChecklistModal(false);
            await onRefresh();
            showToast(
              statusChangedToAvailable
                ? 'Daily 5-point vehicle safety & cleanliness checklist saved! You are now AVAILABLE.'
                : 'Daily 5-point vehicle safety & cleanliness checklist saved to audit log.'
            );
          }}
        />
      )}
    </div>
  );
};
