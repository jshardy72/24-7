import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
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
  Smartphone,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AppStateSnapshot,
  DriverProfile,
  RideRecord,
} from '../shared/types';
import { RideProgressIndicator } from './RideProgressIndicator';
import {
  CASH_PAYOUT_ATM_FEE,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
  calculateDriverDailyNet,
  canDriverReceiveRide,
  getScheduledDispatchOpenAt,
  isScheduledRideReadyForDispatch,
} from '../shared/pricing';
import {
  buildGoogleMapsAppUrls,
  computeLiveWaitTimer,
  iphoneAlarm,
  launchFreeGoogleMapsDirections,
} from '../utils/alarmAudio';
import {
  geocodeStreetAndZip,
  getPhoneGpsPosition,
  reverseGeocodeCoords,
  type GeocodedLocation,
  type PhoneGpsReading,
} from '../utils/phoneGps';
import { LiveMap } from './LiveMap';
import { AdminChatPanel } from './AdminChatPanel';
import { DailySafetyChecklistModal } from './DailySafetyChecklistModal';
import { usePhoneOrientation } from '../hooks/usePhoneOrientation';

export interface InMotionCancelAlert {
  rideId: string;
  driverId: string;
  riderName: string;
  cancelFee: number;
  timestamp: string;
}

interface DriverViewProps {
  state: AppStateSnapshot;
  driver: DriverProfile;
  authToken: string;
  inMotionCancelAlert?: InMotionCancelAlert | null;
  onDismissInMotionCancel?: () => void;
  onSignOut: () => void;
  onRefresh: () => Promise<void>;
  onOpenQR: () => void;
}

export const DriverView: React.FC<DriverViewProps> = ({
  state,
  driver,
  authToken,
  inMotionCancelAlert = null,
  onDismissInMotionCancel,
  onSignOut,
  onRefresh,
  onOpenQR,
}) => {
  const phone = usePhoneOrientation();
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [refreshingDispatch, setRefreshingDispatch] = useState(false);

  const handleRefreshDispatch = useCallback(
    async (manual = false) => {
      if (manual) setRefreshingDispatch(true);
      try {
        await fetch('/api/auth/keep-alive', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${authToken}` },
        }).catch(() => {});
        await onRefresh();
      } finally {
        if (manual) setRefreshingDispatch(false);
      }
    },
    [authToken, onRefresh]
  );

  // Auto-refresh dispatch & keep backend active every 20s while Driver is online & waiting for dispatch
  useEffect(() => {
    if (driver.status !== 'available' && driver.status !== 'on_ride') return;
    const interval = window.setInterval(() => {
      void handleRefreshDispatch(false);
    }, 20_000);
    return () => window.clearInterval(interval);
  }, [driver.status, handleRefreshDispatch]);
  const [arrivalCancelTab, setArrivalCancelTab] = useState<'no_child_seat' | 'no_show'>(
    'no_child_seat'
  );
  const [noSeatChildCount, setNoSeatChildCount] = useState<number>(1);
  const [attemptedEntryConfirmed, setAttemptedEntryConfirmed] = useState<boolean>(false);
  const [showDocsPanel, setShowDocsPanel] = useState(false);
  const [requestingReset, setRequestingReset] = useState(false);

  // Always-on silent Background GPS (never shown or disableable by drivers)
  const [driverPhoneGps, setDriverPhoneGps] = useState<PhoneGpsReading | null>(null);
  const [showNavUrls, setShowNavUrls] = useState(false);
  const [copiedUrlLabel, setCopiedUrlLabel] = useState<string | null>(null);
  const [showSupervisorChatModal, setShowSupervisorChatModal] = useState(false);
  const [showSafetyChecklistModal, setShowSafetyChecklistModal] = useState(false);
  const [checklistAutoGoAvailable, setChecklistAutoGoAvailable] = useState(true);

  // Driver "Add Location from Phone GPS / Street + ZIP"
  const [customStreet, setCustomStreet] = useState('');
  const [customZip, setCustomZip] = useState('44902');
  const [customLocating, setCustomLocating] = useState(false);
  const [savedLocations, setSavedLocations] = useState<GeocodedLocation[]>([]);
  const lastUploadedAtRef = useRef<number>(0);
  const lastHandledLocatePingRef = useRef<string | null>(driver.locateRequestedAt || null);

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

  // Authoritative Driver Payout & Daily Total Board Formula: Credit Cards + Tips - Cash
  const netDailyBalance = calculateDriverDailyNet(
    driver.dailyCreditEarned,
    driver.dailyTips,
    driver.dailyCashCollected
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

  // Automatic GPS Reroute when Rider updates destination or mid-trip stops mid-ride
  const lastRouteSigRef = useRef<{ rideId: string; sig: string } | null>(null);
  const [routeRerouteBanner, setRouteRerouteBanner] = useState<{
    rideId: string;
    dropoffAddress: string;
    stopsCount: number;
    totalFare: number;
    updatedAt: string;
  } | null>(null);

  useEffect(() => {
    if (!activeRide) {
      lastRouteSigRef.current = null;
      setRouteRerouteBanner(null);
      return;
    }
    const sig = `${activeRide.dropoffAddress}|${activeRide.dropoffLat.toFixed(5)},${activeRide.dropoffLng.toFixed(5)}|${activeRide.stops
      .map((s) => `${s.address}@${s.lat.toFixed(5)},${s.lng.toFixed(5)}`)
      .join(';')}`;
    const prev = lastRouteSigRef.current;
    if (prev && prev.rideId === activeRide.id && prev.sig !== sig) {
      setRouteRerouteBanner({
        rideId: activeRide.id,
        dropoffAddress: activeRide.dropoffAddress,
        stopsCount: activeRide.stops.length,
        totalFare: activeRide.totalFare,
        updatedAt: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      });
      // Immediately relaunch free GPS navigation with the rider's updated destination/stops
      const remainingStops = activeRide.stops
        .filter((_, idx) => idx > activeRide.currentStopIndex)
        .map((s) => s.address);
      launchFreeGoogleMapsDirections({
        originLat: driver.lat,
        originLng: driver.lng,
        destinationAddress: activeRide.dropoffAddress,
        lat: activeRide.dropoffLat,
        lng: activeRide.dropoffLng,
        waypoints: remainingStops,
      });
      iphoneAlarm.start();
      window.setTimeout(() => {
        iphoneAlarm.stop();
      }, 1400);
    }
    lastRouteSigRef.current = { rideId: activeRide.id, sig };
  }, [activeRide, driver.lat, driver.lng]);

  // Fallback detector for In-Motion Rider Cancellation (complements instant WebSocket event)
  const prevInMotionRideRef = useRef<{ id: string; riderName: string } | null>(null);
  const [localInMotionCancel, setLocalInMotionCancel] = useState<InMotionCancelAlert | null>(null);

  useEffect(() => {
    if (activeRide && (activeRide.status === 'in_progress' || activeRide.status === 'at_stop')) {
      prevInMotionRideRef.current = { id: activeRide.id, riderName: activeRide.riderName };
      return;
    }
    const prev = prevInMotionRideRef.current;
    if (prev) {
      const cancelledMatch = state.rides.find(
        (r) =>
          r.id === prev.id &&
          r.status === 'cancelled_rider' &&
          r.cancelReason === 'rider_cancelled_in_motion'
      );
      if (cancelledMatch) {
        setLocalInMotionCancel({
          rideId: cancelledMatch.id,
          driverId: driver.userId,
          riderName: cancelledMatch.riderName || prev.riderName,
          cancelFee: cancelledMatch.cancelFee,
          timestamp: cancelledMatch.completedAt || new Date().toISOString(),
        });
      }
      prevInMotionRideRef.current = null;
    }
  }, [activeRide, state.rides, driver.userId]);

  const activeInMotionCancel = inMotionCancelAlert || localInMotionCancel;

  useEffect(() => {
    if (activeInMotionCancel) {
      iphoneAlarm.start();
      return () => {
        iphoneAlarm.stop();
      };
    }
  }, [activeInMotionCancel]);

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
    <div className={phone.isPhone ? (phone.isLandscape ? 'space-y-3' : 'space-y-4') : 'space-y-6'}>
      {/* Driver Top Status & Shift Control Bar (NO "one ride at a time" icon, NO flash toggle, NO bank section!) */}
      <div
        className={`rounded-2xl border border-slate-200 bg-white ${
          phone.isPhone ? (phone.isLandscape ? 'p-3' : 'p-3.5') : 'p-5'
        }`}
      >
        <div
          className={`flex flex-wrap items-center justify-between ${
            phone.isPhone ? 'gap-3' : 'gap-4'
          }`}
        >
          <div>
            {phone.isPhone && (
              <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-900">
                <Smartphone className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                <span>
                  {phone.platformLabel} View · {phone.isLandscape ? 'Landscape' : 'Portrait'}
                </span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <h1
                className={`${
                  phone.isPhone ? 'text-lg' : 'text-xl'
                } font-extrabold tracking-tight text-slate-900`}
              >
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

          <div
            className={`flex flex-wrap items-center gap-2 ${
              phone.isPhone && phone.isPortrait ? 'w-full' : ''
            }`}
          >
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
                  : 'Complete 5-Point Inspection & Go Online'}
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

        {/* 100% Free Google Maps Status Bar (Auto CarPlay & Android Auto when attached) */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-700">
            <Navigation className="h-4 w-4 text-blue-700 shrink-0" />
            <span className="font-bold text-slate-900">Free Google Maps Navigation:</span>
            <span>
              Directions launch automatically when you accept or start a ride (automatically shows on{' '}
              <strong>Apple CarPlay</strong> or <strong>Android Auto</strong> if connected).
            </span>
          </div>
        </div>

        {/* 5-Point Vehicle Inspection Strip (Strictly Once Per Business Day) */}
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
                5-Point Vehicle Inspection (Once Per Business Day):{' '}
              </span>
              {driver.dailySafetyChecklistCompletedToday ? (
                <span>
                  Passed 5/5 at{' '}
                  <span className="font-mono font-bold">
                    {driver.dailySafetyChecklistCompletedAt
                      ? new Date(driver.dailySafetyChecklistCompletedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'today'}
                  </span>{' '}
                  · Valid for all log-ons today ({state.businessDate}, until 11:59 PM Eastern)
                </span>
              ) : (
                <span>
                  Required once per business day ({state.businessDate}) before going online.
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
              Complete 5-Point Inspection
            </button>
          )}
        </div>
      </div>

      {/* URGENT IN-MOTION RIDER CANCELLATION SAFETY ALERT MODAL */}
      {activeInMotionCancel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-red-950/85 p-4 backdrop-blur-xs"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border-4 border-red-400 bg-red-700 p-6 text-white shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-10 w-10 shrink-0 text-amber-300 animate-pulse" />
              <div className="space-y-1">
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-200">
                  URGENT SAFETY NOTICE — RIDE CANCELLED IN MOTION
                </div>
                <h2 className="text-2xl font-extrabold leading-tight">
                  STOP SAFELY &amp; LET RIDER OUT
                </h2>
              </div>
            </div>
            <p className="text-sm font-bold leading-relaxed text-red-50">
              <strong>{activeInMotionCancel.riderName}</strong> just cancelled the ride while the
              vehicle was in motion. Please pull over safely as soon as possible and let the rider
              exit the vehicle.
            </p>
            {activeInMotionCancel.cancelFee > 0 && (
              <div className="rounded-xl bg-red-900/70 border border-red-400/50 px-4 py-2.5 text-xs font-bold text-amber-200">
                In-motion cancellation fee recorded: $
                {activeInMotionCancel.cancelFee.toFixed(2)}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                iphoneAlarm.stop();
                setLocalInMotionCancel(null);
                onDismissInMotionCancel?.();
              }}
              className="w-full min-h-[48px] rounded-xl bg-white px-5 py-3 text-sm font-extrabold text-red-900 hover:bg-red-50 cursor-pointer"
            >
              I Have Stopped Safely &amp; Let Rider Out — Acknowledge
            </button>
          </div>
        </div>
      )}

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

      {/* Read-Only Compliance Documents & Onboarding Info (Admin-Only Editing) */}
      {showDocsPanel && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Driver Compliance Documents (Read-Only · Managed by Admin Onboarding)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Profile settings, license, auto insurance, and registration records can only be updated by an Admin in the Onboarding Portal.
              </p>
            </div>
            <span className="text-xs font-semibold text-slate-600">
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
                <div className="text-slate-600 truncate">{doc.file || 'On file with Admin'}</div>
                <div className="font-mono text-slate-500">
                  Exp: {doc.expiry || 'Not provided'}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs">
            <span className="font-semibold text-slate-800">
              Need to update your insurance, license, registration, or vehicle details? Contact an Admin to update your Onboarding file.
            </span>
            <button
              type="button"
              onClick={() => setShowSupervisorChatModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer shrink-0"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Request Update via Supervisor Chat
            </button>
          </div>
        </div>
      )}

      {/* Main 2-Column Driver Workspace */}
      <div
        className={
          phone.isPhone && phone.isLandscape
            ? 'grid grid-cols-12 gap-3 items-start'
            : 'grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start'
        }
      >
        {/* LEFT COLUMN (7 cols): Active Ride + Queued Ride + Daily Log */}
        <div
          className={
            phone.isPhone && phone.isLandscape
              ? 'col-span-7 space-y-3'
              : 'lg:col-span-7 space-y-4 lg:space-y-6'
          }
        >
          {/* Active Ride Control Card */}
          {activeRide ? (
            <div
              className={`rounded-2xl border-2 border-blue-700 bg-white space-y-4 ${
                phone.isPhone ? (phone.isLandscape ? 'p-3' : 'p-3.5') : 'p-5'
              }`}
            >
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

              {routeRerouteBanner && routeRerouteBanner.rideId === activeRide.id && (
                <div className="rounded-xl border-2 border-amber-500 bg-amber-50 p-3.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-extrabold uppercase tracking-wide text-amber-900 flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
                      Rider Updated Route ({routeRerouteBanner.updatedAt}) — Fare &amp; GPS Rerouted
                    </div>
                    <div>
                      New Destination: <strong>{routeRerouteBanner.dropoffAddress}</strong> · Stops:{' '}
                      <strong>{routeRerouteBanner.stopsCount}</strong> · Updated Fare:{' '}
                      <strong className="font-mono">${routeRerouteBanner.totalFare.toFixed(2)}</strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const remainingStops = activeRide.stops
                          .filter((_, idx) => idx > activeRide.currentStopIndex)
                          .map((s) => s.address);
                        launchFreeGoogleMapsDirections({
                          originLat: driver.lat,
                          originLng: driver.lng,
                          destinationAddress: activeRide.dropoffAddress,
                          lat: activeRide.dropoffLat,
                          lng: activeRide.dropoffLng,
                          waypoints: remainingStops,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-blue-800 cursor-pointer"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      Open Rerouted GPS
                    </button>
                    <button
                      type="button"
                      onClick={() => setRouteRerouteBanner(null)}
                      className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                    >
                      OK
                    </button>
                  </div>
                </div>
              )}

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

              {/* 100% Free Google Maps Driving Directions (Auto-shows on Apple CarPlay & Android Auto when attached) */}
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
                const pickupIsNative =
                  pickupNav.primaryUrl.startsWith('comgooglemaps') ||
                  pickupNav.primaryUrl.startsWith('google.navigation:') ||
                  pickupNav.primaryUrl.startsWith('intent://');
                const destIsNative =
                  destNav.primaryUrl.startsWith('comgooglemaps') ||
                  destNav.primaryUrl.startsWith('google.navigation:') ||
                  destNav.primaryUrl.startsWith('intent://');

                return (
                  <div className="rounded-xl border-2 border-blue-200 bg-blue-50/60 p-3.5 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-extrabold text-blue-950 flex items-center gap-1.5">
                        <Smartphone className="h-4 w-4 text-blue-700" />
                        Free Google Maps GPS Directions (Auto CarPlay &amp; Android Auto)
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowNavUrls((v) => !v)}
                        className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                      >
                        {showNavUrls ? 'Hide App URLs' : 'View Free Google Maps URLs'}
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
                        <div className="flex flex-wrap gap-1.5">
                          <a
                            href={pickupNav.primaryUrl}
                            target={pickupIsNative ? undefined : '_blank'}
                            rel="noopener noreferrer"
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-700 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-blue-800"
                          >
                            <Navigation className="h-3.5 w-3.5" />
                            Free Google Maps (Pickup)
                          </a>
                          {pickupIsNative && (
                            <a
                              href={pickupNav.universalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                            >
                              Web
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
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
                        <div className="flex flex-wrap gap-1.5">
                          <a
                            href={destNav.primaryUrl}
                            target={destIsNative ? undefined : '_blank'}
                            rel="noopener noreferrer"
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-2 text-[11px] font-extrabold text-white hover:bg-emerald-700"
                          >
                            <Navigation className="h-3.5 w-3.5" />
                            Free Google Maps (Dropoff)
                          </a>
                          {destIsNative && (
                            <a
                              href={destNav.universalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                            >
                              Web
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    {showNavUrls && (
                      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2 text-[11px]">
                        <div className="font-extrabold text-slate-800">
                          Free Installed Google Maps App URLs (Auto CarPlay &amp; Android Auto · $0 API Fees)
                        </div>
                        {[
                          { label: 'Pickup — iOS / Apple CarPlay (comgooglemaps-x-callback://)', url: pickupNav.iosCallbackUrl },
                          { label: 'Pickup — Android / Android Auto (google.navigation:)', url: pickupNav.androidUrl },
                          { label: 'Destination — iOS / Apple CarPlay (comgooglemaps-x-callback://)', url: destNav.iosCallbackUrl },
                          { label: 'Destination — Android / Android Auto (google.navigation:)', url: destNav.androidUrl },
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
                    onClick={async () => {
                      const { ok } = await callApi(
                        `/api/rides/${activeRide.id}/start`,
                        'POST',
                        {},
                        'Trip started — opening Free Google Maps directions (auto CarPlay / Android Auto).'
                      );
                      if (ok) {
                        const firstStop = activeRide.stops[0];
                        launchFreeGoogleMapsDirections({
                          originLat: driverPhoneGps?.lat ?? driver.lat,
                          originLng: driverPhoneGps?.lng ?? driver.lng,
                          destinationAddress: activeRide.dropoffAddress,
                          lat: activeRide.dropoffLat,
                          lng: activeRide.dropoffLng,
                          waypoints: firstStop ? activeRide.stops.map((s) => s.address) : undefined,
                        });
                      }
                    }}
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
                    onClick={async () => {
                      const { ok } = await callApi(
                        `/api/rides/${activeRide.id}/stop-proceed`,
                        'POST',
                        {},
                        'Departed stop — opening Free Google Maps directions to next leg.'
                      );
                      if (ok) {
                        const remainingStops = activeRide.stops
                          .slice(activeRide.currentStopIndex + 1)
                          .map((s) => s.address);
                        launchFreeGoogleMapsDirections({
                          originLat: driverPhoneGps?.lat ?? driver.lat,
                          originLng: driverPhoneGps?.lng ?? driver.lng,
                          destinationAddress: activeRide.dropoffAddress,
                          lat: activeRide.dropoffLat,
                          lng: activeRide.dropoffLng,
                          waypoints: remainingStops.length > 0 ? remainingStops : undefined,
                        });
                      }
                    }}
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
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={refreshingDispatch}
                  onClick={() => void handleRefreshDispatch(true)}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-blue-300 bg-blue-50 px-4 py-2 text-xs font-bold text-blue-900 hover:bg-blue-100 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-blue-700 ${refreshingDispatch ? 'animate-spin' : ''}`} />
                  <span>{refreshingDispatch ? 'Refreshing Dispatch...' : 'Refresh Dispatch'}</span>
                </button>
              </div>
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
                  Card ride fares (processed via Square) + 100% of tips = Credit to you · Cash
                  collected = Debit owed · Net driver pay is distributed manually by Admin.
                </p>
              </div>
            </div>

            {/* Manual Driver Payouts & Square Card Processing Notice */}
            <div className="border-b border-slate-200 bg-emerald-50/40 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-slate-900">
                  <Landmark className="h-4 w-4 text-emerald-700" />
                  <span>Direct Manual Driver Payouts</span>
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                    Managed by Admin
                  </span>
                </div>
                <p className="text-[11px] text-slate-600">
                  Rider credit cards are accepted through Square Up. Admin distributes your net
                  daily driver pay manually via your agreed payout method (or in-person cash pickup
                  below).
                </p>
              </div>
            </div>

            {/* Daily Total Board Formula: Credit Cards + Tips - Cash = Net */}
            <div className="border-b border-slate-200 bg-slate-100/80 px-5 py-2 text-[11px] font-bold text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <span>
                Daily Total Board Formula:{' '}
                <strong className="font-mono text-slate-900">
                  Credit Cards + Tips − Cash = Net
                </strong>
              </span>
              <span className="text-slate-600">
                Positive (+) = Owed to Driver · Negative (−) = Cash Owed to Admins
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50 text-center">
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  Credit Cards (+)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-emerald-700 tabular-nums">
                  +${driver.dailyCreditEarned.toFixed(2)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  Tips (+)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-emerald-700 tabular-nums">
                  +${driver.dailyTips.toFixed(2)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  Cash (−)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-amber-700 tabular-nums">
                  -${driver.dailyCashCollected.toFixed(2)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  {netDailyBalance >= 0 ? 'Owed to Driver (Payout)' : 'Cash Owed to Admins'}
                </div>
                <div
                  className={`mt-0.5 font-mono text-lg font-extrabold tabular-nums ${
                    netDailyBalance >= 0 ? 'text-blue-700' : 'text-red-700'
                  }`}
                >
                  {netDailyBalance >= 0
                    ? `+$${netDailyBalance.toFixed(2)}`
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
                    Admin distributes your net daily balance manually from their payout app, or you
                    can request an in-person Admin cash payout (-${CASH_PAYOUT_ATM_FEE.toFixed(2)}{' '}
                    ATM fee).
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
                    disabled={
                      driver.dailyCreditEarned === 0 &&
                      driver.dailyTips === 0 &&
                      driver.dailyCashCollected === 0
                    }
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
        <div
          className={
            phone.isPhone && phone.isLandscape
              ? 'col-span-5 space-y-3'
              : 'lg:col-span-5 space-y-4 lg:space-y-6'
          }
        >
          <div
            className={`rounded-2xl border border-slate-200 bg-white space-y-3 ${
              phone.isPhone && phone.isLandscape ? 'p-3' : 'p-4'
            }`}
          >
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
              heightClass={
                phone.isPhone ? (phone.isLandscape ? 'h-[210px]' : 'h-[230px]') : 'h-[300px]'
              }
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
            className="fixed safe-bottom-fab z-40 inline-flex items-center gap-2.5 rounded-full bg-blue-700 px-4 py-3 text-xs font-extrabold text-white shadow-lg shadow-blue-900/25 hover:bg-blue-800 active:scale-[0.98] transition-all cursor-pointer"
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
