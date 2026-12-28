import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  captureDailySafetyTokenFromResponse,
  getSessionRequestHeaders,
  hasLocalDailySafetyReceiptForToday,
  saveDailySafetyReceipt,
} from '../utils/sessionHeaders';
import {
  AlertTriangle,
  Calendar,
  Car,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Coffee,
  CreditCard,
  Crosshair,
  DollarSign,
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
  ShieldAlert,
  Smartphone,
  Trash2,
  UserCheck,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppStateSnapshot,
  DriverProfile,
  RideRecord,
} from '../shared/types';
import { RideProgressIndicator } from './RideProgressIndicator';
import {
  AFTER_ARRIVAL_CANCEL_RATE,
  CAR_SEAT_FEE,
  CASH_PAYOUT_ATM_FEE,
  NO_SHOW_FEE_RATE,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
  SERVICE_RADIUS_MILES,
  calculateDriverDailyNet,
  calculateEstimatedTripFare,
  canDriverReceiveRide,
  getBusinessDateString,
  getScheduledDispatchOpenAt,
  isScheduledRideIn15MinRedispatchWindow,
  isScheduledRidePastExpired,
  isScheduledRideReadyForDispatch,
  split7030,
} from '../shared/pricing';
import {
  MID_RIDE_DANGER_ANNOUNCEMENT,
  computeLiveWaitTimer,
  iphoneAlarm,
  launchFreeGoogleMapsDirections,
  midRideDangerAlarm,
  playRiderCancelledNotification,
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
import { DriverWeeklyEarningsChart } from './DriverWeeklyEarningsChart';
import {
  AnimatedRideCardList,
  AnimatedRideCardPresence,
} from './AnimatedRideCardList';
import { usePhoneOrientation } from '../hooks/usePhoneOrientation';
import { triggerDriverForegroundAlert } from '../hooks/useDriverPhoneForeground';
import { useFirebase } from '../contexts/FirebaseContext';
import {
  readLocalTerminalRides,
  recordLocalTerminalRide,
  TERMINAL_RIDES_UPDATED_EVENT,
  type LocalTerminalRideEntry,
} from '../utils/terminalRidesStore';
import {
  isPrematureFutureScheduledCompletion,
  isRideStatusTerminal,
} from '../shared/pricing';

export interface InMotionCancelAlert {
  rideId: string;
  driverId: string;
  riderName: string;
  cancelFee: number;
  totalFare?: number;
  paymentMethod?: 'card' | 'cash';
  paidUpfront?: boolean;
  isScheduled?: boolean;
  scheduledFor?: string | null;
  pickupAddress?: string;
  dropoffAddress?: string;
  timestamp: string;
}

export interface DriverRiderCancelNotice {
  rideId: string;
  driverId: string;
  riderName: string;
  cancelFee: number;
  totalFare?: number;
  paymentMethod?: 'card' | 'cash';
  paidUpfront?: boolean;
  isScheduled?: boolean;
  scheduledFor?: string | null;
  pickupAddress?: string;
  dropoffAddress?: string;
  wasStatus?: string;
  timestamp: string;
}

interface DriverViewProps {
  state: AppStateSnapshot;
  driver: DriverProfile;
  authToken: string;
  inMotionCancelAlert?: InMotionCancelAlert | null;
  onDismissInMotionCancel?: () => void;
  driverRiderCancelNotice?: DriverRiderCancelNotice | null;
  onDismissDriverRiderCancelNotice?: () => void;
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
  driverRiderCancelNotice = null,
  onDismissDriverRiderCancelNotice,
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
  const [driverSection, setDriverSection] = useState<'dispatch' | 'earnings'>('dispatch');
  const [showScheduledModal, setShowScheduledModal] = useState(false);
  const [showQuickLocations, setShowQuickLocations] = useState(false);

  // Permanent Block / Unblock Rider controls (only available during an active ride with the rider)
  const [riderBlockOpenKey, setRiderBlockOpenKey] = useState<string | null>(null);
  const [riderBlockReason, setRiderBlockReason] = useState('');
  const [riderBlockSaving, setRiderBlockSaving] = useState(false);
  const [riderBlockFeedback, setRiderBlockFeedback] = useState<{
    key: string;
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const allRiderAccounts = useMemo(
    () =>
      state.users
        .filter((u) => u.role === 'rider')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.users]
  );

  const riderAccountById = useMemo(
    () => new Map(allRiderAccounts.map((u) => [u.id, u])),
    [allRiderAccounts]
  );

  const activeBlockedAddressCountByRider = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of state.blockedAddresses) {
      if (!b.clearedAt && b.riderId) {
        map.set(b.riderId, (map.get(b.riderId) || 0) + 1);
      }
    }
    return map;
  }, [state.blockedAddresses]);

  const isRiderAccountBlocked = useCallback(
    (riderId: string | null | undefined): boolean => {
      if (!riderId) return false;
      const u = riderAccountById.get(riderId);
      const addrCount = activeBlockedAddressCountByRider.get(riderId) || 0;
      return Boolean(u && (u.isBlocked || u.isBanned)) || addrCount > 0;
    },
    [riderAccountById, activeBlockedAddressCountByRider]
  );

  const handleSilentKeepAlive = useCallback(async () => {
    try {
      await fetch('/api/auth/keep-alive', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({ Authorization: `Bearer ${authToken}` }),
      }).catch(() => {});
      await onRefresh();
    } catch {
      // Silent retry on next interval
    }
  }, [authToken, onRefresh]);

  // Always-on dispatch refresh & phone keep-alive every 8s while Driver is online
  // plus immediate refresh whenever the phone screen wakes, regains focus, or reconnects
  useEffect(() => {
    if (driver.status !== 'available' && driver.status !== 'on_ride') return;
    void handleSilentKeepAlive();
    const interval = window.setInterval(() => {
      void handleSilentKeepAlive();
    }, 8_000);
    const onWake = () => {
      if (document.visibilityState === 'visible') {
        void handleSilentKeepAlive();
      }
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('pageshow', onWake);
    window.addEventListener('online', onWake);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('pageshow', onWake);
      window.removeEventListener('online', onWake);
    };
  }, [driver.status, handleSilentKeepAlive]);
  const [arrivalCancelTab, setArrivalCancelTab] = useState<
    'no_show' | 'rider_requested_after_arrival' | 'no_child_seat'
  >('no_show');
  const [noSeatChildCount, setNoSeatChildCount] = useState<number>(1);
  const [attemptedEntryConfirmed, setAttemptedEntryConfirmed] = useState<boolean>(false);
  const [confirmNoCarSeatCancel, setConfirmNoCarSeatCancel] = useState<boolean>(false);
  const [incidentRideId, setIncidentRideId] = useState<string | null>(null);
  const [incidentType, setIncidentType] = useState<'cleanup' | 'vehicle_damage'>('cleanup');
  const [incidentNotes, setIncidentNotes] = useState<string>('');
  const [incidentSubmitting, setIncidentSubmitting] = useState<boolean>(false);
  const [showDocsPanel, setShowDocsPanel] = useState(false);
  const [requestingReset, setRequestingReset] = useState(false);

  // Always-on silent Background GPS (never shown or disableable by drivers)
  const [driverPhoneGps, setDriverPhoneGps] = useState<PhoneGpsReading | null>(null);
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

  const hasActiveOrQueuedRideRef = useRef(false);
  const isDriverOnlineStatusRef = useRef(
    driver.status === 'available' || driver.status === 'on_ride'
  );
  isDriverOnlineStatusRef.current =
    driver.status === 'available' || driver.status === 'on_ride';

  const pushDriverGpsToServer = useCallback(
    async (lat: number, lng: number, force = false) => {
      const now = Date.now();
      const isLiveDuty = hasActiveOrQueuedRideRef.current || isDriverOnlineStatusRef.current;
      const minIntervalMs = isLiveDuty ? 3000 : 8000;
      if (!force && now - lastUploadedAtRef.current < minIntervalMs) return;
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

  // Always-On Silent Background GPS Tracking (streams every 3 seconds while online for live Rider & Admin radar)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }

    let watchId: number | null = null;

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
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 12000 }
      );
    } catch {
      // Fallback to interval poll below
    }

    // Live 3-second GPS heartbeat whenever online (available or on active ride) so Riders & Admins see live radar movement
    let heartbeatTimer: number | null = null;
    const scheduleNextHeartbeat = () => {
      const isLiveDuty = hasActiveOrQueuedRideRef.current || isDriverOnlineStatusRef.current;
      const delayMs = isLiveDuty ? 3000 : 12000;
      heartbeatTimer = window.setTimeout(() => {
        navigator.geolocation.getCurrentPosition(
          (pos) => handleCoords(pos, true),
          () => {},
          {
            enableHighAccuracy: true,
            maximumAge: isLiveDuty ? 2500 : 10000,
            timeout: 10000,
          }
        );
        scheduleNextHeartbeat();
      }, delayMs);
    };
    scheduleNextHeartbeat();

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
      if (heartbeatTimer !== null) window.clearTimeout(heartbeatTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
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

  const { isCloudAdminVerified, cloudScheduledRides, saveCloudScheduledRideRecord } = useFirebase();
  const [localTerminalRides, setLocalTerminalRides] = useState<
    Record<string, LocalTerminalRideEntry>
  >(() => readLocalTerminalRides());

  useEffect(() => {
    const syncLocal = () => setLocalTerminalRides(readLocalTerminalRides());
    window.addEventListener(TERMINAL_RIDES_UPDATED_EVENT, syncLocal);
    window.addEventListener('storage', syncLocal);
    return () => {
      window.removeEventListener(TERMINAL_RIDES_UPDATED_EVENT, syncLocal);
      window.removeEventListener('storage', syncLocal);
    };
  }, []);

  const cloudTerminalScheduledRideIds = useMemo(() => {
    const ids = new Set<string>();
    const serverRideById = new Map(state.rides.map((r) => [r.id, r]));
    for (const [rideId, entry] of Object.entries(localTerminalRides)) {
      const serverRide = serverRideById.get(rideId);
      if (serverRide && isPrematureFutureScheduledCompletion(serverRide, entry.status)) {
        continue;
      }
      ids.add(rideId);
    }
    for (const sr of cloudScheduledRides) {
      if (!sr.rideId || !isRideStatusTerminal(sr.status)) continue;
      if (
        isPrematureFutureScheduledCompletion(
          { isScheduled: true, scheduledFor: sr.scheduledFor },
          sr.status
        )
      ) {
        continue;
      }
      ids.add(sr.rideId);
    }
    return ids;
  }, [cloudScheduledRides, localTerminalRides, state.rides]);

  const activeRide: RideRecord | null = useMemo(
    () =>
      state.rides.find(
        (r) =>
          r.driverId === driver.userId &&
          !r.completedAt &&
          !cloudTerminalScheduledRideIds.has(r.id) &&
          ['accepted', 'arrived', 'in_progress', 'at_stop'].includes(r.status)
      ) || null,
    [state.rides, driver.userId, cloudTerminalScheduledRideIds]
  );

  const queuedRide: RideRecord | null = useMemo(
    () =>
      state.rides.find(
        (r) =>
          r.driverId === driver.userId &&
          !r.completedAt &&
          !cloudTerminalScheduledRideIds.has(r.id) &&
          r.status === 'queued'
      ) || null,
    [state.rides, driver.userId, cloudTerminalScheduledRideIds]
  );

  const hasActiveOrQueuedRide = Boolean(activeRide || queuedRide);
  useEffect(() => {
    setConfirmNoCarSeatCancel(false);
    setAttemptedEntryConfirmed(false);
  }, [activeRide?.id]);
  useEffect(() => {
    hasActiveOrQueuedRideRef.current = hasActiveOrQueuedRide;
    if (hasActiveOrQueuedRide) {
      void syncSilentBackgroundGps();
    }
  }, [hasActiveOrQueuedRide, syncSilentBackgroundGps]);

  const todayRides = useMemo(
    () =>
      state.rides.filter((r) => {
        if (r.driverId !== driver.userId) return false;
        if (!['completed', 'cancelled_driver', 'cancelled_rider'].includes(r.status)) return false;
        // Future scheduled rides NEVER count toward today's rides or cash totals until actually completed
        if (r.isScheduled && r.scheduledFor) {
          const schedMs = Date.parse(r.scheduledFor);
          if (Number.isFinite(schedMs)) {
            const schedBDate = getBusinessDateString(new Date(schedMs));
            if (schedBDate !== state.businessDate) {
              // Only allow a scheduled ride from another date if it was genuinely completed today (within 18h of scheduledFor)
              const compMs = r.completedAt ? Date.parse(r.completedAt) : NaN;
              const genuinelyCompletedToday =
                r.status === 'completed' &&
                Number.isFinite(compMs) &&
                getBusinessDateString(new Date(compMs)) === state.businessDate &&
                compMs >= schedMs &&
                compMs - schedMs <= 18 * 60 * 60 * 1000;
              if (!genuinelyCompletedToday) return false;
            }
          }
        }
        return r.businessDate === state.businessDate;
      }),
    [state.rides, driver.userId, state.businessDate]
  );

  const scheduledRides = useMemo(
    () =>
      state.rides
        .filter((r) => {
          if (!r.isScheduled) return false;
          if (['completed', 'cancelled_driver', 'cancelled_rider'].includes(r.status)) return false;
          if (r.completedAt) return false;
          if (cloudTerminalScheduledRideIds.has(r.id)) return false;
          if (isScheduledRidePastExpired(r, nowMs)) return false;
          if (r.driverId === driver.userId || r.requestedDriverId === driver.userId) return true;
          if (r.status !== 'requested' || r.driverId) return false;
          if (!canDriverReceiveRide(driver, r)) return false;
          if (!r.requestedDriverId) return true;
          // Fallback: if rider's requested driver is offline, on break, declined, or within 15 min of pickup,
          // surface this scheduled ride to all eligible drivers so it NEVER disappears!
          const requestedDrv = state.drivers.find((d) => d.userId === r.requestedDriverId);
          const requestedOnline =
            Boolean(requestedDrv) &&
            (requestedDrv!.status === 'available' || requestedDrv!.status === 'on_ride');
          const requestedDeclined =
            Array.isArray(r.declinedByDriverIds) && r.declinedByDriverIds.includes(r.requestedDriverId);
          const schedMs = r.scheduledFor ? Date.parse(r.scheduledFor) : NaN;
          const minsUntil = Number.isFinite(schedMs) ? (schedMs - nowMs) / 60_000 : 999;
          return !requestedOnline || requestedDeclined || minsUntil <= 15;
        })
        .sort(
          (a, b) =>
            Date.parse(a.scheduledFor || a.createdAt) - Date.parse(b.scheduledFor || b.createdAt)
        ),
    [state.rides, state.drivers, driver, nowMs, cloudTerminalScheduledRideIds]
  );

  // Uncompleted past-window scheduled rides from TODAY (so a missed/lost ride like Shelly Benner 2:20 PM can be re-dispatched in 1 tap!)
  const earlierTodayUncompletedScheduledRides = useMemo(
    () =>
      state.rides
        .filter((r) => {
          if (!r.isScheduled || r.completedAt) return false;
          if (['completed', 'cancelled_driver', 'cancelled_rider'].includes(r.status)) return false;
          if (cloudTerminalScheduledRideIds.has(r.id)) return false;
          if (['accepted', 'arrived', 'in_progress', 'at_stop', 'queued'].includes(r.status)) {
            return false;
          }
          if (!isScheduledRidePastExpired(r, nowMs)) return false;
          const schedBDate = r.scheduledFor
            ? getBusinessDateString(new Date(r.scheduledFor))
            : r.businessDate;
          if (schedBDate !== state.businessDate && r.businessDate !== state.businessDate) {
            return false;
          }
          return (
            r.driverId === driver.userId ||
            r.requestedDriverId === driver.userId ||
            (!r.driverId && canDriverReceiveRide(driver, r))
          );
        })
        .sort(
          (a, b) =>
            Date.parse(b.scheduledFor || b.createdAt) - Date.parse(a.scheduledFor || a.createdAt)
        ),
    [state.rides, state.businessDate, driver, nowMs, cloudTerminalScheduledRideIds]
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

  // Authoritative Driver Payout & Daily Total Board Formula:
  //   Credit Cards (70% of card fares minus tips) + Card Tips (100%) - Cash Owed (30% of cash fares minus tips) = Net
  const netDailyBalance = calculateDriverDailyNet(
    driver.dailyCreditEarned,
    driver.dailyTips,
    driver.dailyCashCollected
  );

  // Driver's End-of-Day Manual Payout settlements (keeps pending $70+ payouts visible after Log Off for Day!)
  const driverSettlements = useMemo(
    () =>
      (state.settlements || []).filter((s) => s.driverId === driver.userId),
    [state.settlements, driver.userId]
  );
  const pendingManualPayouts = useMemo(
    () => driverSettlements.filter((s) => s.status === 'pending' && s.netAmount > 0),
    [driverSettlements]
  );
  const pendingCashOwedSettlements = useMemo(
    () => driverSettlements.filter((s) => s.status === 'pending' && s.netAmount < 0),
    [driverSettlements]
  );
  const recentPaidSettlements = useMemo(
    () => driverSettlements.filter((s) => s.status === 'paid').slice(0, 4),
    [driverSettlements]
  );
  const totalPendingManualPayout = useMemo(
    () =>
      Math.round(
        pendingManualPayouts.reduce((sum, s) => sum + Math.max(0, s.netAmount), 0) * 100
      ) / 100,
    [pendingManualPayouts]
  );
  const totalPendingCashOwed = useMemo(
    () =>
      Math.round(
        pendingCashOwedSettlements.reduce((sum, s) => sum + Math.abs(Math.min(0, s.netAmount)), 0) * 100
      ) / 100,
    [pendingCashOwedSettlements]
  );
  const effectiveSettlementBalance =
    Math.round((netDailyBalance + totalPendingManualPayout - totalPendingCashOwed) * 100) / 100;

  // Today's Gross Credit vs Cash 70/30 Collection Breakdown (strictly completed rides only — future/open cash rides NEVER count until completed)
  const todayCollectionSummary = useMemo(() => {
    const completedToday = todayRides.filter((r) => r.status === 'completed');
    let grossCreditFares = 0;
    let grossCashFares = 0;
    let cardTips = 0;
    let cashTips = 0;
    let totalDriverShare = 0;
    let totalCompanyShare = 0;
    for (const r of completedToday) {
      if (r.status !== 'completed') continue;
      const fareExclTip = Math.max(0, r.totalFare - r.tipAmount);
      if (r.paymentMethod === 'card') {
        grossCreditFares += fareExclTip;
        cardTips += r.tipAmount;
      } else {
        grossCashFares += fareExclTip;
        cashTips += r.tipAmount;
      }
      totalDriverShare += r.driverShare;
      totalCompanyShare += r.companyShare;
    }
    return {
      grossCreditFares: Math.round(grossCreditFares * 100) / 100,
      grossCashFares: Math.round(grossCashFares * 100) / 100,
      grossCreditTotal: Math.round((grossCreditFares + cardTips) * 100) / 100,
      grossCashTotal: Math.round((grossCashFares + cashTips) * 100) / 100,
      totalFaresExclTips: Math.round((grossCreditFares + grossCashFares) * 100) / 100,
      cardTips: Math.round(cardTips * 100) / 100,
      cashTips: Math.round(cashTips * 100) / 100,
      totalDriverShare: Math.round(totalDriverShare * 100) / 100,
      totalCompanyShare: Math.round(totalCompanyShare * 100) / 100,
    };
  }, [todayRides]);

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

  // State-based fallback detector for ANY Rider Cancellation of an accepted, queued, arrived, in-progress, or scheduled ride
  const prevAssignedRidesRef = useRef<Map<string, RideRecord>>(new Map());
  const notifiedCancelIdsRef = useRef<Set<string>>(new Set());
  const [localInMotionCancel, setLocalInMotionCancel] = useState<InMotionCancelAlert | null>(null);
  const [localRiderCancelNotice, setLocalRiderCancelNotice] =
    useState<DriverRiderCancelNotice | null>(null);

  useEffect(() => {
    if (inMotionCancelAlert?.rideId) {
      notifiedCancelIdsRef.current.add(inMotionCancelAlert.rideId);
    }
  }, [inMotionCancelAlert?.rideId]);

  useEffect(() => {
    if (driverRiderCancelNotice?.rideId) {
      notifiedCancelIdsRef.current.add(driverRiderCancelNotice.rideId);
    }
  }, [driverRiderCancelNotice?.rideId]);

  useEffect(() => {
    const prevMap = prevAssignedRidesRef.current;
    if (prevMap.size > 0) {
      for (const [rideId, prevRide] of prevMap.entries()) {
        if (notifiedCancelIdsRef.current.has(rideId)) continue;
        const cancelledMatch = state.rides.find(
          (r) => r.id === rideId && r.status === 'cancelled_rider'
        );
        if (!cancelledMatch) continue;
        notifiedCancelIdsRef.current.add(rideId);

        const wasMidRide =
          cancelledMatch.cancelReason === 'rider_cancelled_in_motion' ||
          prevRide.status === 'in_progress' ||
          prevRide.status === 'at_stop';
        const paidUpfront =
          (cancelledMatch.paymentMethod === 'card' && Boolean(cancelledMatch.squarePaymentId)) ||
          (cancelledMatch.paymentMethod === 'cash' && Boolean(cancelledMatch.cashPaidUpfront));

        if (wasMidRide) {
          setLocalInMotionCancel({
            rideId: cancelledMatch.id,
            driverId: driver.userId,
            riderName: cancelledMatch.riderName || prevRide.riderName,
            cancelFee: cancelledMatch.cancelFee,
            totalFare: cancelledMatch.totalFare || prevRide.totalFare,
            paymentMethod: cancelledMatch.paymentMethod,
            paidUpfront,
            isScheduled: Boolean(cancelledMatch.isScheduled || prevRide.isScheduled),
            scheduledFor: cancelledMatch.scheduledFor || prevRide.scheduledFor || null,
            pickupAddress: cancelledMatch.pickupAddress || prevRide.pickupAddress,
            dropoffAddress: cancelledMatch.dropoffAddress || prevRide.dropoffAddress,
            timestamp: cancelledMatch.completedAt || new Date().toISOString(),
          });
        } else {
          setLocalRiderCancelNotice({
            rideId: cancelledMatch.id,
            driverId: driver.userId,
            riderName: cancelledMatch.riderName || prevRide.riderName,
            cancelFee: cancelledMatch.cancelFee,
            totalFare: cancelledMatch.totalFare || prevRide.totalFare,
            paymentMethod: cancelledMatch.paymentMethod,
            paidUpfront,
            isScheduled: Boolean(cancelledMatch.isScheduled || prevRide.isScheduled),
            scheduledFor: cancelledMatch.scheduledFor || prevRide.scheduledFor || null,
            pickupAddress: cancelledMatch.pickupAddress || prevRide.pickupAddress,
            dropoffAddress: cancelledMatch.dropoffAddress || prevRide.dropoffAddress,
            wasStatus: prevRide.status,
            timestamp: cancelledMatch.completedAt || new Date().toISOString(),
          });
        }
      }
    }

    const nextMap = new Map<string, RideRecord>();
    for (const r of state.rides) {
      if (r.driverId === driver.userId && !isRideStatusTerminal(r.status)) {
        nextMap.set(r.id, r);
      }
    }
    prevAssignedRidesRef.current = nextMap;
  }, [state.rides, driver.userId]);

  const activeInMotionCancel = inMotionCancelAlert || localInMotionCancel;
  const activeRiderCancelNotice = driverRiderCancelNotice || localRiderCancelNotice;

  useEffect(() => {
    if (activeInMotionCancel) {
      midRideDangerAlarm.start();
      triggerDriverForegroundAlert({
        title: 'DANGER — RIDER CANCELLED IN MID-RIDE',
        body: MID_RIDE_DANGER_ANNOUNCEMENT,
        tag: `247rides-in-motion-cancel-${activeInMotionCancel.rideId}`,
      });
      return () => {
        midRideDangerAlarm.stop();
      };
    }
  }, [activeInMotionCancel]);

  useEffect(() => {
    if (activeRiderCancelNotice && !activeInMotionCancel) {
      playRiderCancelledNotification(
        activeRiderCancelNotice.riderName,
        Boolean(activeRiderCancelNotice.isScheduled)
      );
      triggerDriverForegroundAlert({
        title: activeRiderCancelNotice.isScheduled
          ? 'SCHEDULED RIDE CANCELLED BY RIDER'
          : 'RIDE CANCELLED BY RIDER',
        body: `${activeRiderCancelNotice.riderName} has cancelled their ${activeRiderCancelNotice.isScheduled ? 'scheduled ' : ''}ride.`,
        tag: `247rides-rider-cancel-${activeRiderCancelNotice.rideId}`,
      });
    }
  }, [activeRiderCancelNotice, activeInMotionCancel]);

  // Sync local same-day 5-point inspection receipt whenever server confirms today's inspection
  useEffect(() => {
    if (driver.dailySafetyChecklistCompletedToday && state.businessDate) {
      saveDailySafetyReceipt(null, {
        driverId: driver.userId,
        businessDate: state.businessDate,
        completedAt: driver.dailySafetyChecklistCompletedAt || new Date().toISOString(),
      });
    }
  }, [
    driver.userId,
    driver.dailySafetyChecklistCompletedToday,
    driver.dailySafetyChecklistCompletedAt,
    state.businessDate,
  ]);

  const hasPassedInspectionToday = Boolean(
    driver.dailySafetyChecklistCompletedToday ||
      hasLocalDailySafetyReceiptForToday(driver.userId, state.businessDate)
  );

  const callApi = async (url: string, method: string, body?: object, successMsg?: string) => {
    setActionError(null);
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: getSessionRequestHeaders({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      }),
      body: body ? JSON.stringify(body) : undefined,
    });
    captureDailySafetyTokenFromResponse(res);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || 'Action could not be completed.', true);
    } else {
      // Immediately persist completed/cancelled rides to localStorage & Cloud Firestore
      // so closing the app or hitting a restarted server can NEVER re-dispatch them.
      const terminalMatch = url.match(/^\/api\/rides\/([^/]+)\/(complete|cancel-driver)$/);
      if (terminalMatch) {
        const targetRideId = decodeURIComponent(terminalMatch[1]);
        const targetStatus = terminalMatch[2] === 'complete' ? 'completed' : 'cancelled_driver';
        recordLocalTerminalRide(targetRideId, targetStatus, new Date().toISOString());
        const targetRide = state.rides.find((r) => r.id === targetRideId);
        if (targetRide?.isScheduled && isCloudAdminVerified) {
          try {
            await saveCloudScheduledRideRecord({
              rideId: targetRide.id,
              riderId: targetRide.riderId,
              riderName: targetRide.riderName,
              riderPhone: targetRide.riderPhone,
              isGuest: targetRide.isGuest,
              driverId: targetRide.driverId || driver.userId,
              driverName: targetRide.driverName || driver.name,
              requestedDriverId: targetRide.requestedDriverId || '',
              pickupAddress: targetRide.pickupAddress,
              pickupLat: targetRide.pickupLat,
              pickupLng: targetRide.pickupLng,
              dropoffAddress: targetRide.dropoffAddress,
              dropoffLat: targetRide.dropoffLat,
              dropoffLng: targetRide.dropoffLng,
              scheduledFor: targetRide.scheduledFor || targetRide.createdAt,
              scheduledAccepted: Boolean(targetRide.scheduledAccepted),
              scheduledAcceptedAt: targetRide.scheduledAcceptedAt || '',
              scheduledDispatchLeadMinutes: targetRide.scheduledDispatchLeadMinutes || 30,
              status: targetStatus,
              paymentMethod: targetRide.paymentMethod,
              distanceMiles: targetRide.distanceMiles,
              durationMinutes: targetRide.durationMinutes,
              pickupDistanceFromMansfield: targetRide.pickupDistanceFromMansfield,
              dropoffDistanceFromMansfield: targetRide.dropoffDistanceFromMansfield,
              baseMileageFee: Number(targetRide.baseMileageFee || 0),
              baseTimeFee: Number(targetRide.baseTimeFee || 0),
              pickupZoneFee: Number(targetRide.pickupZoneFee || 0),
              dropoffZoneFee: Number(targetRide.dropoffZoneFee || 0),
              needsCarSeat: Boolean(targetRide.needsCarSeat),
              carSeatFee: Number(targetRide.carSeatFee || 0),
              outOfRangeFee: Number(targetRide.outOfRangeFee || 0),
              bookingFee: Number(targetRide.bookingFee || 0),
              discountType: targetRide.discountType || '',
              discountAmount: Number(targetRide.discountAmount || 0),
              tipAmount: Number(targetRide.tipAmount || 0),
              totalFare: Number(targetRide.totalFare || 0),
              driverShare: Number(targetRide.driverShare || 0),
              companyShare: Number(targetRide.companyShare || 0),
              receiptNumber: targetRide.receiptNumber || '',
              businessDate: targetRide.businessDate || '',
              bookedAt: targetRide.createdAt,
            });
          } catch {
            // Local memory + App.tsx sync effect will retry if offline
          }
        }
      }
      // Immediately push fresh driver GPS coordinate on ride progress actions so Rider gets instant live location & ETA
      if (/^\/api\/rides\/[^/]+\/(accept|arrived|start|arrive-stop|next-stop)$/.test(url)) {
        void syncSilentBackgroundGps();
      }
      if (successMsg) {
        showToast(successMsg);
      }
    }
    await onRefresh();
    return { ok: res.ok, data };
  };

  const handleDriverRiderBlockStatus = async (
    riderId: string,
    riderName: string,
    shouldBlock: boolean,
    uiKey: string
  ) => {
    const trimmed = riderBlockReason.trim();
    if (trimmed.length < 3) {
      const msg = `Please enter a reason (at least 3 characters) to ${shouldBlock ? 'block' : 'unblock'} ${riderName}.`;
      setRiderBlockFeedback({ key: uiKey, type: 'error', message: msg });
      showToast(msg, true);
      return;
    }
    setRiderBlockSaving(true);
    setRiderBlockFeedback(null);
    try {
      const res = await fetch(`/api/driver/riders/${encodeURIComponent(riderId)}/block-status`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          blocked: shouldBlock,
          reason: trimmed,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg =
          data.error ||
          `Could not ${shouldBlock ? 'block' : 'unblock'} ${riderName}.`;
        setRiderBlockFeedback({ key: uiKey, type: 'error', message: msg });
        showToast(msg, true);
        return;
      }
      setRiderBlockReason('');
      setRiderBlockOpenKey(null);
      await onRefresh();
      const successMsg = shouldBlock
        ? `Permanently blocked ${riderName} from using the system. Reason saved: "${trimmed}".`
        : `Permanently unblocked ${riderName}. System access restored (Reason: "${trimmed}").`;
      setRiderBlockFeedback({ key: uiKey, type: 'success', message: successMsg });
      showToast(successMsg);
    } catch {
      const msg = `Network error while saving block status for ${riderName}.`;
      setRiderBlockFeedback({ key: uiKey, type: 'error', message: msg });
      showToast(msg, true);
    } finally {
      setRiderBlockSaving(false);
    }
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
      {/* Simplified Driver Top Status & Primary Actions */}
      <div
        className={`rounded-2xl border border-slate-200 bg-white ${
          phone.isPhone ? (phone.isLandscape ? 'p-3' : 'p-3.5') : 'p-4 sm:p-5'
        }`}
      >
        <div
          className={`flex flex-wrap items-center justify-between ${
            phone.isPhone ? 'gap-3' : 'gap-4'
          }`}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                className={`${
                  phone.isPhone ? 'text-lg' : 'text-xl'
                } font-extrabold tracking-tight text-slate-900`}
              >
                {driver.name}
              </h1>
              <span className="text-xs font-bold text-slate-400">·</span>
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
                    Queue #{driver.queuePosition}
                  </span>
                </>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {driver.vehicleColor} {driver.vehicleYear} {driver.vehicleMake} {driver.vehicleModel}{' '}
              ({driver.licensePlate}) · ★{driver.ratingAvg.toFixed(2)}
              {hasPassedInspectionToday ? ' · 5/5 Inspection Passed' : ''}
            </p>
          </div>

          <div
            className={`flex flex-wrap items-center gap-2 ${
              phone.isPhone && phone.isPortrait ? 'w-full' : ''
            }`}
          >
            {/* Primary Shift Controls */}
            {driver.status === 'offline' && !driver.docsExpiredLocked && (
              <button
                type="button"
                onClick={async () => {
                  if (!hasPassedInspectionToday) {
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
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Power className="h-4 w-4" />
                {hasPassedInspectionToday
                  ? 'Go Online'
                  : 'Inspect & Go Online'}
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
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Coffee className="h-4 w-4" />
                Take Break
              </button>
            )}

            {driver.status === 'on_break' && !driver.docsExpiredLocked && (
              <button
                type="button"
                onClick={async () => {
                  if (!hasPassedInspectionToday) {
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
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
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
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="h-4 w-4 text-red-600" />
                Log Off
              </button>
            )}

            {driver.status === 'on_ride' && !activeRide && (
              <button
                type="button"
                onClick={async () => {
                  const { ok, data } = await callApi(
                    `/api/drivers/${driver.userId}/status`,
                    'POST',
                    { action: 'sync_available' }
                  );
                  if (ok) {
                    showToast(data?.message || 'Status synced — you are now Available for dispatch.');
                  }
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Power className="h-4 w-4" />
                Not on a Ride? Sync Available
              </button>
            )}

            {/* Dedicated Scheduled Rides Button (replaces permanent main-page block) */}
            <button
              type="button"
              onClick={() => setShowScheduledModal(true)}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                scheduledRides.length + earlierTodayUncompletedScheduledRides.length > 0
                  ? 'border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <Calendar
                className={`h-4 w-4 ${
                  scheduledRides.length + earlierTodayUncompletedScheduledRides.length > 0
                    ? 'text-amber-700'
                    : 'text-blue-700'
                }`}
              />
              <span>Scheduled Rides</span>
              {scheduledRides.length + earlierTodayUncompletedScheduledRides.length > 0 && (
                <span className="rounded-md bg-amber-600 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-white tabular-nums">
                  {scheduledRides.length + earlierTodayUncompletedScheduledRides.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowDocsPanel(!showDocsPanel)}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                showDocsPanel
                  ? 'border-blue-600 bg-blue-50 text-blue-900'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <FileCheck2 className="h-4 w-4 text-blue-700" />
              Account &amp; Docs
            </button>

            <button
              type="button"
              onClick={onOpenQR}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <QrCode className="h-4 w-4" />
              Share QR
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="h-4 w-4 text-slate-700" />
              Sign Out
            </button>
          </div>
        </div>

        {/* Show 5-Point Vehicle Inspection Strip ONLY when not yet completed today */}
        {!hasPassedInspectionToday && !driver.docsExpiredLocked && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <span className="font-extrabold">5-Point Vehicle Inspection:</span> Required once
                today ({state.businessDate}) before going online.
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setChecklistAutoGoAvailable(
                  driver.status === 'offline' || driver.status === 'on_break'
                );
                setShowSafetyChecklistModal(true);
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-amber-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              Complete Inspection
            </button>
          </div>
        )}
      </div>

      {/* URGENT BLINKING MID-RIDE RIDER CANCELLATION DANGER ALERT + LOUD ALARM & VOICE */}
      {activeInMotionCancel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fullscreen-flash-driver"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl rounded-2xl border-4 border-amber-300 bg-red-700 p-6 text-white shadow-2xl space-y-4 animate-warning-flash">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-12 w-12 shrink-0 text-amber-300 animate-bounce" />
              <div className="space-y-1">
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-200">
                  DANGER ALERT — RIDER CANCELLED IN MID-RIDE
                </div>
                <h2 className="text-2xl sm:text-3xl font-extrabold leading-tight uppercase">
                  DROP RIDER WHERE YOU ARE
                </h2>
              </div>
            </div>

            <div className="rounded-xl border-2 border-amber-300/90 bg-red-950/90 p-4 space-y-2">
              <p className="text-base sm:text-lg font-extrabold leading-snug text-white">
                &ldquo;{MID_RIDE_DANGER_ANNOUNCEMENT}&rdquo;
              </p>
              <div className="text-xs font-bold text-amber-200">
                Rider: <span className="text-white">{activeInMotionCancel.riderName}</span>
                {activeInMotionCancel.paymentMethod && (
                  <>
                    {' • '}Payment:{' '}
                    <span className="text-white uppercase">
                      {activeInMotionCancel.paymentMethod === 'card'
                        ? activeInMotionCancel.paidUpfront
                          ? 'Credit Card (Paid Upfront)'
                          : 'Credit Card'
                        : activeInMotionCancel.paidUpfront
                          ? 'Cash Accepted Upfront'
                          : 'Cash'}
                    </span>
                  </>
                )}
              </div>
            </div>

            {activeInMotionCancel.cancelFee > 0 && (
              <div className="rounded-xl bg-amber-400/20 border-2 border-amber-300 px-4 py-3 text-sm font-extrabold text-amber-100 flex flex-wrap items-center justify-between gap-2">
                <span>50% Mid-Ride Cancellation Fee Charged:</span>
                <span className="text-lg font-mono text-white">
                  ${activeInMotionCancel.cancelFee.toFixed(2)}
                  {activeInMotionCancel.totalFare && activeInMotionCancel.totalFare > 0
                    ? ` (50% of $${activeInMotionCancel.totalFare.toFixed(2)})`
                    : ''}
                </span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => midRideDangerAlarm.speakOnce()}
                className="inline-flex items-center justify-center gap-2 min-h-[48px] rounded-xl border-2 border-amber-300 bg-red-950/90 px-4 py-3 text-sm font-extrabold text-amber-200 hover:bg-red-900 cursor-pointer"
              >
                <Volume2 className="h-5 w-5" />
                Replay Loud Announcement
              </button>
              <button
                type="button"
                onClick={() => {
                  midRideDangerAlarm.stop();
                  setLocalInMotionCancel(null);
                  onDismissInMotionCancel?.();
                }}
                className="flex-1 min-h-[52px] rounded-xl bg-white px-5 py-3 text-sm sm:text-base font-extrabold text-red-900 hover:bg-red-50 shadow-lg cursor-pointer"
              >
                Stop Alarm &amp; Acknowledge — Dropped Rider
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ACCEPTED / SCHEDULED RIDE CANCELLED BY RIDER NOTIFICATION MODAL */}
      {activeRiderCancelNotice && !activeInMotionCancel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border-4 border-amber-500 bg-white p-6 text-slate-900 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-10 w-10 shrink-0 text-red-600" />
              <div className="space-y-1">
                <div className="text-xs font-extrabold uppercase tracking-wider text-red-700">
                  {activeRiderCancelNotice.isScheduled
                    ? 'SCHEDULED RIDE CANCELLED BY RIDER'
                    : 'RIDE CANCELLED BY RIDER'}
                </div>
                <h2 className="text-xl font-extrabold leading-tight text-slate-900">
                  {activeRiderCancelNotice.riderName} Cancelled{' '}
                  {activeRiderCancelNotice.isScheduled ? 'Scheduled Ride' : 'the Ride'}
                </h2>
              </div>
            </div>

            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-1.5 text-sm text-slate-800">
              <p className="font-bold text-slate-900">
                The rider has cancelled this{' '}
                {activeRiderCancelNotice.isScheduled ? 'scheduled ' : ''}ride that you accepted. You
                do not need to proceed to pickup.
              </p>
              {activeRiderCancelNotice.isScheduled && activeRiderCancelNotice.scheduledFor && (
                <div className="text-xs font-extrabold text-indigo-800">
                  Scheduled Pickup:{' '}
                  {new Date(activeRiderCancelNotice.scheduledFor).toLocaleString([], {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </div>
              )}
              {activeRiderCancelNotice.pickupAddress && (
                <div className="text-xs text-slate-700">
                  <span className="font-bold">Pickup:</span> {activeRiderCancelNotice.pickupAddress}
                </div>
              )}
              {activeRiderCancelNotice.dropoffAddress && (
                <div className="text-xs text-slate-700">
                  <span className="font-bold">Dropoff:</span>{' '}
                  {activeRiderCancelNotice.dropoffAddress}
                </div>
              )}
            </div>

            {activeRiderCancelNotice.cancelFee > 0 && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-extrabold text-emerald-900 flex items-center justify-between gap-2">
                <span>Cancellation Fee Applied:</span>
                <span className="font-mono text-sm">
                  ${activeRiderCancelNotice.cancelFee.toFixed(2)}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setLocalRiderCancelNotice(null);
                onDismissDriverRiderCancelNotice?.();
              }}
              className="w-full min-h-[48px] rounded-xl bg-slate-900 px-5 py-3 text-sm font-extrabold text-white hover:bg-slate-800 cursor-pointer"
            >
              OK — Got It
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

      {/* Read-Only Compliance Documents & Account Actions (Admin-Only Editing) */}
      {showDocsPanel && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Account &amp; Compliance Documents
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Managed by Admin Onboarding ·{' '}
                {driver.isApproved ? 'Admin Approved' : 'Awaiting Admin Approval'}
                {driver.inPersonVerifiedByAdmin
                  ? ` · Verified by ${driver.inPersonVerifiedByAdmin}`
                  : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDocsPanel(false)}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              Close
            </button>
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

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs">
            <span className="font-semibold text-slate-800">
              Need to update your documents, vehicle info, or password?
            </span>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={requestingReset}
                onClick={handleRequestPasswordChange}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <KeyRound className="h-3.5 w-3.5 text-blue-700" />
                Request Password Change
              </button>
              <button
                type="button"
                onClick={() => setShowSupervisorChatModal(true)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Supervisor Chat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean Driver Section Switcher (Dispatch · Earnings) */}
      <div
        role="tablist"
        aria-label="Driver sections"
        className="flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-100/90 p-1.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={driverSection === 'dispatch'}
          onClick={() => setDriverSection('dispatch')}
          className={`flex-1 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-extrabold transition-colors whitespace-nowrap cursor-pointer ${
            driverSection === 'dispatch'
              ? 'bg-white text-blue-800 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Car className="h-4 w-4 shrink-0" />
          <span>Dispatch{activeRide ? ' · Active' : ''}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={driverSection === 'earnings'}
          onClick={() => setDriverSection('earnings')}
          className={`flex-1 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-extrabold transition-colors whitespace-nowrap cursor-pointer ${
            driverSection === 'earnings'
              ? 'bg-white text-blue-800 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <DollarSign className="h-4 w-4 shrink-0" />
          <span>Earnings</span>
          <span
            className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-extrabold tabular-nums ${
              effectiveSettlementBalance > 0
                ? 'bg-emerald-600 text-white'
                : effectiveSettlementBalance < 0
                  ? 'bg-red-600 text-white'
                  : 'bg-slate-200 text-slate-700'
            }`}
          >
            {effectiveSettlementBalance > 0
              ? `+$${effectiveSettlementBalance.toFixed(2)} Owed`
              : effectiveSettlementBalance < 0
                ? `-$${Math.abs(effectiveSettlementBalance).toFixed(2)} Owe`
                : '$0.00'}
          </span>
        </button>
      </div>

      {/* Live Cash & Credit Collected + GREEN (Owed to You) / RED (You Owe Admins) Settlement Board */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
          {/* Total Cash Collected Today */}
          <div className="p-3.5 bg-amber-50/40">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wide text-amber-900">
                Cash Collected Today
              </span>
              <span className="text-[10px] font-bold text-amber-700">
                30% Due: -${driver.dailyCashCollected.toFixed(2)}
              </span>
            </div>
            <div className="mt-1 font-mono text-xl font-extrabold text-slate-900 tabular-nums">
              ${todayCollectionSummary.grossCashTotal.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-600">
              Fares ${todayCollectionSummary.grossCashFares.toFixed(2)}
              {todayCollectionSummary.cashTips > 0
                ? ` · Cash Tips $${todayCollectionSummary.cashTips.toFixed(2)}`
                : ' · Driver keeps 70% + tips'}
            </div>
          </div>

          {/* Total Credit/Card Collected Today */}
          <div className="p-3.5 bg-slate-50/60">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wide text-slate-800">
                Credit Collected Today
              </span>
              <span className="text-[10px] font-bold text-emerald-700">
                Your 70% + Tips: +${(driver.dailyCreditEarned + driver.dailyTips).toFixed(2)}
              </span>
            </div>
            <div className="mt-1 font-mono text-xl font-extrabold text-slate-900 tabular-nums">
              ${todayCollectionSummary.grossCreditTotal.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-600">
              Card Fares ${todayCollectionSummary.grossCreditFares.toFixed(2)} · Card Tips $
              {driver.dailyTips.toFixed(2)}
            </div>
          </div>

          {/* Live Settlement Status — Lights up BRIGHT GREEN if Owed to Driver, BRIGHT RED if Driver Owes Admins */}
          <div
            className={`p-3.5 transition-colors ${
              effectiveSettlementBalance > 0
                ? 'bg-emerald-600 text-white'
                : effectiveSettlementBalance < 0
                  ? 'bg-red-600 text-white'
                  : 'bg-slate-100 text-slate-800'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-[11px] font-extrabold uppercase tracking-wide ${
                  effectiveSettlementBalance === 0 ? 'text-slate-600' : 'text-white/95'
                }`}
              >
                {effectiveSettlementBalance > 0
                  ? 'Owed to You (Payout)'
                  : effectiveSettlementBalance < 0
                    ? 'You Owe Admins'
                    : 'Balance Settled'}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold uppercase ${
                  effectiveSettlementBalance > 0
                    ? 'bg-emerald-800/80 text-emerald-50'
                    : effectiveSettlementBalance < 0
                      ? 'bg-red-800/80 text-red-50'
                      : 'bg-slate-200 text-slate-700'
                }`}
              >
                {effectiveSettlementBalance > 0
                  ? 'Admins Owe You'
                  : effectiveSettlementBalance < 0
                    ? 'Cash Due'
                    : 'Even'}
              </span>
            </div>
            <div className="mt-1 font-mono text-2xl font-extrabold tabular-nums">
              {effectiveSettlementBalance > 0
                ? `+$${effectiveSettlementBalance.toFixed(2)}`
                : effectiveSettlementBalance < 0
                  ? `-$${Math.abs(effectiveSettlementBalance).toFixed(2)}`
                  : '$0.00'}
            </div>
            <div
              className={`mt-0.5 text-[11px] font-semibold ${
                effectiveSettlementBalance === 0 ? 'text-slate-600' : 'text-white/90'
              }`}
            >
              {effectiveSettlementBalance > 0
                ? totalPendingManualPayout > 0
                  ? `Today ${netDailyBalance >= 0 ? `+$${netDailyBalance.toFixed(2)}` : `-$${Math.abs(netDailyBalance).toFixed(2)}`} + Prior Pending +$${totalPendingManualPayout.toFixed(2)}`
                  : 'Admins will pay you this net amount'
                : effectiveSettlementBalance < 0
                  ? totalPendingCashOwed > 0
                    ? `Today ${netDailyBalance >= 0 ? `+$${netDailyBalance.toFixed(2)}` : `-$${Math.abs(netDailyBalance).toFixed(2)}`} + Prior Due -$${totalPendingCashOwed.toFixed(2)}`
                    : 'Cash owed to Admins at end of shift'
                  : 'No balance owed either way'}
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 1: DISPATCH (Simplified Main Driving Screen) */}
      {driverSection === 'dispatch' && (
      <div
        className={
          phone.isPhone && phone.isLandscape
            ? 'grid grid-cols-12 gap-3 items-start'
            : 'grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start'
        }
      >
        {/* LEFT COLUMN (7 cols): Active Ride / Waiting + Queued Ride + Compact Daily Summary */}
        <div
          className={
            phone.isPhone && phone.isLandscape
              ? 'col-span-7 space-y-3'
              : 'lg:col-span-7 space-y-4 lg:space-y-5'
          }
        >
          {/* Active Ride Control Card */}
          <AnimatedRideCardPresence
            item={activeRide}
            getKey={(r) => r.id}
            emptyState={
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
                  Incoming ride offers appear automatically with audio alert. First driver to tap
                  Accept wins the dispatch.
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
            }
            renderItem={(activeRide) => (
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
                  {activeRide.paymentMethod === 'cash' ? (
                    <>
                      <div className="inline-block rounded-lg bg-amber-100 border border-amber-300 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-amber-950">
                        Collect Cash Upfront
                      </div>
                      <div className="mt-0.5 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
                        ${activeRide.totalFare.toFixed(2)}
                      </div>
                      <div className="text-[11px] font-semibold text-amber-900">
                        Collect exact full fare shown above
                        {activeRide.isMjsddsRide || activeRide.discountType === 'mjsdds'
                          ? ' (MJSDDS · 100% Paid to Jack)'
                          : (activeRide.isVipRide || activeRide.discountType) && ' (VIP Rate)'}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="inline-block rounded-lg bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-emerald-950">
                        Paid by Card · $0 Cash to Collect
                      </div>
                      <div className="mt-0.5 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
                        ${activeRide.totalFare.toFixed(2)}
                      </div>
                      <div className="text-[11px] font-semibold text-emerald-800">
                        Charged in-app
                        {activeRide.isMjsddsRide || activeRide.discountType === 'mjsdds'
                          ? ' (MJSDDS · 100% Paid to Jack)'
                          : (activeRide.isVipRide || activeRide.discountType) && ' (VIP Rate)'}
                      </div>
                    </>
                  )}
                  {activeRide.receiptNumber && (
                    <div className="mt-0.5 font-mono text-[11px] font-bold text-blue-800">
                      Receipt #{activeRide.receiptNumber}
                    </div>
                  )}
                </div>
              </div>

              {/* Driver Permanent Block / Unblock Rider Control on Active Ride */}
              {!activeRide.isGuest && activeRide.riderId && (() => {
                const arKey = `active-${activeRide.riderId}`;
                const arAccount = riderAccountById.get(activeRide.riderId);
                const arBlocked = isRiderAccountBlocked(activeRide.riderId);
                const isOpen = riderBlockOpenKey === arKey;
                return (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                            arBlocked
                              ? 'bg-red-100 text-red-900 border border-red-300'
                              : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                          }`}
                        >
                          {arBlocked ? 'Rider Blocked' : 'Rider Active'}
                        </span>
                        {arBlocked && arAccount?.blockReason && (
                          <span className="text-[11px] font-semibold text-red-800">
                            Reason: {arAccount.blockReason}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setRiderBlockOpenKey(isOpen ? null : arKey);
                          setRiderBlockReason('');
                          setRiderBlockFeedback(null);
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-extrabold cursor-pointer ${
                          arBlocked
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                            : 'border-red-300 bg-red-50 text-red-900 hover:bg-red-100'
                        }`}
                      >
                        {arBlocked ? (
                          <>
                            <UserCheck className="h-3.5 w-3.5" />
                            {isOpen ? 'Close' : 'Unblock Rider'}
                          </>
                        ) : (
                          <>
                            <ShieldAlert className="h-3.5 w-3.5" />
                            {isOpen ? 'Close' : 'Block Rider'}
                          </>
                        )}
                      </button>
                    </div>
                    {isOpen && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200">
                        <input
                          type="text"
                          value={riderBlockReason}
                          onChange={(e) => setRiderBlockReason(e.target.value)}
                          placeholder={
                            arBlocked
                              ? `Enter reason to permanently unblock ${activeRide.riderName}...`
                              : `Enter reason to permanently block ${activeRide.riderName} from the system...`
                          }
                          className="flex-1 min-w-[200px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={riderBlockSaving || riderBlockReason.trim().length < 3}
                          onClick={() =>
                            void handleDriverRiderBlockStatus(
                              activeRide.riderId!,
                              activeRide.riderName,
                              !arBlocked,
                              arKey
                            )
                          }
                          className={`rounded-lg px-3 py-1.5 text-xs font-extrabold text-white disabled:opacity-50 cursor-pointer ${
                            arBlocked
                              ? 'bg-emerald-700 hover:bg-emerald-800'
                              : 'bg-red-700 hover:bg-red-800'
                          }`}
                        >
                          {riderBlockSaving
                            ? 'Saving...'
                            : arBlocked
                              ? 'Save Unblock'
                              : 'Save Block'}
                        </button>
                      </div>
                    )}
                    {riderBlockFeedback && riderBlockFeedback.key === arKey && (
                      <div
                        className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${
                          riderBlockFeedback.type === 'success'
                            ? 'bg-emerald-50 border border-emerald-300 text-emerald-900'
                            : 'bg-red-50 border border-red-300 text-red-900'
                        }`}
                      >
                        {riderBlockFeedback.message}
                      </div>
                    )}
                  </div>
                );
              })()}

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

              {/* Live Automatic Wait Timer Readout (Shared early-arrival + 5-min free countdown for Driver & Rider) */}
              {waitTimer && (
                <div
                  className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 ${
                    waitTimer.isChargingWait
                      ? 'border-red-300 bg-red-50 text-red-950'
                      : waitTimer.isEarlyScheduledArrival
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                        : 'border-amber-300 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div>
                    <div className="text-xs font-extrabold uppercase">
                      {waitTimer.isChargingWait
                        ? 'Automatic $0.75/Min Wait Billing Active'
                        : waitTimer.isEarlyScheduledArrival
                          ? `Arrived ${waitTimer.earlyArrivalMinutes} Min Early + 5 Free Min (${waitTimer.totalFreeMinutes} Min Total Free)`
                          : 'Free 5-Minute Wait Countdown (Automatic)'}
                    </div>
                    <div className="text-xs">
                      {waitTimer.isChargingWait
                        ? `Auto-adding +$${waitTimer.liveWaitFee.toFixed(2)} (${waitTimer.billableMinutes} min) until you tap Proceed.`
                        : waitTimer.isEarlyScheduledArrival
                          ? `Rider notified of early arrival. No wait fee until 5 min after scheduled time${
                              waitTimer.freeWaitEndsAtMs
                                ? ` (${new Date(waitTimer.freeWaitEndsAtMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`
                                : ''
                            }.`
                          : 'Rider screen is flashing with alarm. Auto-charges $0.75/min after 5:00.'}
                    </div>
                  </div>
                  <div className="font-mono text-2xl font-extrabold tabular-nums">
                    {waitTimer.formattedCountdown}
                  </div>
                </div>
              )}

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

                {/* Always-Visible No Car Seat Cancel ($50.00 Charge) Button on Every Active Ride */}
                <button
                  type="button"
                  onClick={() => setConfirmNoCarSeatCancel((prev) => !prev)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-red-700 cursor-pointer"
                >
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  No Car Seat — Cancel (${CAR_SEAT_FEE.toFixed(2)})
                </button>
              </div>

              {confirmNoCarSeatCancel && (() => {
                const carSeatSplit = split7030(CAR_SEAT_FEE);
                return (
                  <div className="rounded-xl border-2 border-red-400 bg-red-50 p-3.5 space-y-2.5">
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-xs font-extrabold text-red-950">
                          Confirm No Car Seat Cancellation — ${CAR_SEAT_FEE.toFixed(2)} Charge
                        </div>
                        <p className="text-[11px] font-medium text-red-900 leading-relaxed">
                          Cancels this ride immediately and applies a{' '}
                          <strong>${CAR_SEAT_FEE.toFixed(2)} No Car Seat fee</strong> (70% Driver
                          ${carSeatSplit.driverShare.toFixed(2)} / 30% Company $
                          {carSeatSplit.companyShare.toFixed(2)}). Any unpaid fee immediately blocks
                          the rider and pickup address until paid or cleared by a Supervisor.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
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
                            setConfirmNoCarSeatCancel(false);
                            setAttemptedEntryConfirmed(false);
                            setNoSeatChildCount(1);
                            showToast(
                              `Cancelled (No Car Seat): $${Number(data?.cancelFee ?? CAR_SEAT_FEE).toFixed(2)} charged (Driver $${Number(data?.driverShare ?? carSeatSplit.driverShare).toFixed(2)} / Co. $${Number(data?.companyShare ?? carSeatSplit.companyShare).toFixed(2)}).${
                                data?.unpaidBlocked
                                  ? ' Rider & pickup address immediately BLOCKED until paid or Supervisor override.'
                                  : ''
                              }`
                            );
                          }
                        }}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-red-700 cursor-pointer"
                      >
                        <ShieldAlert className="h-4 w-4" />
                        Confirm Cancel &amp; Charge ${CAR_SEAT_FEE.toFixed(2)}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmNoCarSeatCancel(false)}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Keep Ride
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Driver Arrival Cancellation Protocol: No Show (75%), Rider Asked to Cancel After Arrival (90%), & No Car Seat ($50) */}
              {activeRide.status === 'arrived' && (() => {
                const estTripFare = calculateEstimatedTripFare(
                  activeRide.distanceMiles,
                  activeRide.durationMinutes,
                  {
                    baseMileageFee: activeRide.baseMileageFee,
                    isOutOfZone:
                      activeRide.pickupDistanceFromMansfield > SERVICE_RADIUS_MILES ||
                      activeRide.dropoffDistanceFromMansfield > SERVICE_RADIUS_MILES,
                  }
                );
                const noShowFee = Math.round(estTripFare * NO_SHOW_FEE_RATE * 100) / 100;
                const noShowSplit = split7030(noShowFee);
                const afterArrivalFee = Math.round(estTripFare * AFTER_ARRIVAL_CANCEL_RATE * 100) / 100;
                const afterArrivalSplit = split7030(afterArrivalFee);
                const carSeatSplit = split7030(CAR_SEAT_FEE);
                return (
                  <div className="rounded-xl border border-red-200 bg-red-50/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-extrabold text-red-900">
                        Driver Arrival Cancellation Protocol (Logged for Administrative Review)
                      </div>
                      <div className="inline-flex flex-wrap rounded-lg bg-red-100/90 p-0.5 text-[11px] font-bold gap-0.5">
                        <button
                          type="button"
                          onClick={() => setArrivalCancelTab('no_show')}
                          className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                            arrivalCancelTab === 'no_show'
                              ? 'bg-red-800 text-white shadow-xs'
                              : 'text-red-900 hover:bg-red-200/70'
                          }`}
                        >
                          No Show (75% · ${noShowFee.toFixed(2)})
                        </button>
                        <button
                          type="button"
                          onClick={() => setArrivalCancelTab('rider_requested_after_arrival')}
                          className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                            arrivalCancelTab === 'rider_requested_after_arrival'
                              ? 'bg-red-700 text-white shadow-xs'
                              : 'text-red-900 hover:bg-red-200/70'
                          }`}
                        >
                          Rider Asked to Cancel (90% · ${afterArrivalFee.toFixed(2)})
                        </button>
                        <button
                          type="button"
                          onClick={() => setArrivalCancelTab('no_child_seat')}
                          className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                            arrivalCancelTab === 'no_child_seat'
                              ? 'bg-red-600 text-white shadow-xs'
                              : 'text-red-900 hover:bg-red-200/70'
                          }`}
                        >
                          No Car Seat ($50)
                        </button>
                      </div>
                    </div>

                    {arrivalCancelTab === 'no_show' ? (
                      <div className="space-y-2.5 rounded-xl border border-red-300 bg-white/95 p-3.5">
                        <div className="text-xs font-extrabold text-red-900">
                          Rider NO SHOW — 75% of Estimated Fare (${noShowFee.toFixed(2)})
                        </div>
                        <p className="text-[11px] text-red-900/90 leading-relaxed">
                          Estimated trip fare ({activeRide.distanceMiles.toFixed(1)} mi = ${activeRide.baseMileageFee.toFixed(2)} +{' '}
                          {activeRide.durationMinutes} min × $0.60) ={' '}
                          <strong>${estTripFare.toFixed(2)}</strong>. No-Show charge is{' '}
                          <strong>75% = ${noShowFee.toFixed(2)}</strong> (
                          <strong>70% Driver = ${noShowSplit.driverShare.toFixed(2)}</strong> /{' '}
                          <strong>30% Company = ${noShowSplit.companyShare.toFixed(2)}</strong>).
                          Any unpaid balance immediately blocks BOTH the rider AND pickup address
                          until paid or cleared by a Supervisor.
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
                                  `Cancelled (No Show — 75%): $${data.cancelFee.toFixed(2)} charged (Driver $${data.driverShare.toFixed(2)} / Co. $${data.companyShare.toFixed(2)}).${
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
                            Cancel: No Show (${noShowFee.toFixed(2)})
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
                    ) : arrivalCancelTab === 'rider_requested_after_arrival' ? (
                      <div className="space-y-2.5 rounded-xl border border-red-300 bg-white/95 p-3.5">
                        <div className="text-xs font-extrabold text-red-900">
                          Rider Asked Driver to Cancel After Arrival — 90% of Estimated Fare ($
                          {afterArrivalFee.toFixed(2)})
                        </div>
                        <p className="text-[11px] text-red-900/90 leading-relaxed">
                          If the rider asks you to cancel after you have arrived, the app charges{' '}
                          <strong>90% of the estimated fare</strong> (90% × $
                          {estTripFare.toFixed(2)} = <strong>${afterArrivalFee.toFixed(2)}</strong>
                          ;{' '}
                          <strong>
                            70% Driver = ${afterArrivalSplit.driverShare.toFixed(2)}
                          </strong>{' '}
                          /{' '}
                          <strong>
                            30% Company = ${afterArrivalSplit.companyShare.toFixed(2)}
                          </strong>
                          ).
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              const { ok, data } = await callApi(
                                `/api/rides/${activeRide.id}/cancel-driver`,
                                'POST',
                                { reason: 'rider_requested_after_arrival' }
                              );
                              if (ok) {
                                showToast(
                                  `Cancelled (Rider Asked to Cancel After Arrival — 90%): $${data.cancelFee.toFixed(2)} charged (Driver $${data.driverShare.toFixed(2)} / Co. $${data.companyShare.toFixed(2)}).${
                                    data.unpaidBlocked
                                      ? ' Rider & pickup address immediately BLOCKED.'
                                      : ''
                                  }`
                                );
                              }
                            }}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-red-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-800 cursor-pointer"
                          >
                            <XCircle className="h-4 w-4" />
                            Cancel: Rider Requested After Arrival (${afterArrivalFee.toFixed(2)})
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 rounded-xl border border-red-300 bg-white/95 p-3.5">
                        <div className="text-xs font-extrabold text-red-900 flex items-center gap-1.5">
                          <ShieldAlert className="h-4 w-4 text-red-600 shrink-0" />
                          No Car Seat — Attempted to Get in the Ride Without a Car Seat ($50.00)
                        </div>
                        <p className="text-[11px] text-red-900/90 leading-relaxed">
                          If a rider <strong>attempts to get in the ride without a car seat</strong>,
                          a <strong>${CAR_SEAT_FEE.toFixed(2)} charge</strong> is applied with no
                          exceptions (
                          <strong>70% Driver = ${carSeatSplit.driverShare.toFixed(2)}</strong> /{' '}
                          <strong>30% Company = ${carSeatSplit.companyShare.toFixed(2)}</strong>).
                          Any unpaid fee immediately blocks BOTH the rider AND pickup address until
                          paid or cleared by a Supervisor.
                        </p>

                        <label className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-bold text-red-950 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={attemptedEntryConfirmed}
                            onChange={(e) => setAttemptedEntryConfirmed(e.target.checked)}
                            className="mt-0.5 h-4 w-4 accent-red-600"
                          />
                          <span>
                            Confirmed: Rider attempted to get in the ride without a required child
                            car seat (charge ${CAR_SEAT_FEE.toFixed(2)} — 70% Driver / 30% Company).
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
                                  `Cancelled (No Car Seat): $${data.cancelFee.toFixed(2)} charged (Driver $${data.driverShare.toFixed(2)} / Co. $${data.companyShare.toFixed(2)}).${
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
                            Cancel: Attempted Entry Without Car Seat ($50.00)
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
                );
              })()}

              {/* Driver Incident Alert: Cleanup Fee (Mess) or Vehicle Damage — 100% to Driver */}
              {['arrived', 'in_progress', 'at_stop'].includes(activeRide.status) && (
                <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-extrabold text-amber-950 flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
                      Vehicle Mess (Cleanup Fee) or Vehicle Damage? Alert Admin (100% to Driver)
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setIncidentRideId((prev) => (prev === activeRide.id ? null : activeRide.id));
                      }}
                      className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                    >
                      {incidentRideId === activeRide.id ? 'Close Report Form' : 'Report Cleanup / Damage'}
                    </button>
                  </div>
                  {incidentRideId === activeRide.id && (
                    <div className="rounded-xl border border-amber-200 bg-white p-3 space-y-2.5 text-xs">
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        Alert Admin immediately. Admin obtains a quote from a certified cleaner or
                        repair shop, sets the exact cost, and charges the rider. You receive{' '}
                        <strong>100% of the cleanup fee or repair cost</strong> ($0 to company).
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setIncidentType('cleanup')}
                          className={`rounded-lg border px-3 py-2 text-left text-xs font-bold cursor-pointer ${
                            incidentType === 'cleanup'
                              ? 'border-amber-600 bg-amber-100 text-amber-950'
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          Cleanup Fee (Bodily Fluids / Odors / Mess)
                        </button>
                        <button
                          type="button"
                          onClick={() => setIncidentType('vehicle_damage')}
                          className={`rounded-lg border px-3 py-2 text-left text-xs font-bold cursor-pointer ${
                            incidentType === 'vehicle_damage'
                              ? 'border-red-600 bg-red-100 text-red-950'
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          Vehicle Damage (Repair Shop Quote)
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={incidentNotes}
                        onChange={(e) => setIncidentNotes(e.target.value)}
                        placeholder={
                          incidentType === 'cleanup'
                            ? 'Describe the mess (e.g., bodily fluids, spill, heavy odor) for Admin & certified cleaner quote...'
                            : 'Describe the vehicle damage for Admin & repair shop quote...'
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                      <button
                        type="button"
                        disabled={incidentSubmitting}
                        onClick={async () => {
                          setIncidentSubmitting(true);
                          try {
                            const { ok } = await callApi(
                              `/api/rides/${activeRide.id}/report-incident`,
                              'POST',
                              {
                                type: incidentType,
                                driverNotes:
                                  incidentNotes.trim() ||
                                  (incidentType === 'cleanup'
                                    ? 'Rider made a mess in vehicle — certified cleaner quote requested.'
                                    : 'Rider damaged vehicle — repair shop quote requested.'),
                              }
                            );
                            if (ok) {
                              setIncidentNotes('');
                              setIncidentRideId(null);
                              showToast(
                                `Admin alerted for ${
                                  incidentType === 'cleanup' ? 'Cleanup Fee' : 'Vehicle Damage'
                                }! Once Admin enters the quote, 100% goes to you.`
                              );
                            }
                          } finally {
                            setIncidentSubmitting(false);
                          }
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {incidentSubmitting ? 'Alerting Admin...' : 'Alert Admin for Quote (100% to Driver)'}
                      </button>
                    </div>
                  )}
                </div>
              )}
              </div>
            )}
          />

          {/* Queued Ride Slot (Max 1 Queued Ride — Scheduled Rides Always #1 Priority) */}
          <AnimatedRideCardPresence
            item={queuedRide}
            getKey={(q) => q.id}
            renderItem={(qRide) => (
              <div
                className={`rounded-2xl border-2 p-4 space-y-3 ${
                  qRide.isScheduled
                    ? 'border-amber-400 bg-amber-50/90'
                    : 'border-blue-200 bg-blue-50/70'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-xs font-extrabold uppercase ${
                          qRide.isScheduled ? 'text-amber-950' : 'text-blue-800'
                        }`}
                      >
                        {qRide.isScheduled
                          ? '#1 PRIORITY SCHEDULED RIDE — QUEUED NEXT'
                          : 'Next Queued Ride (1 of 1 Queue Slot Filled)'}
                      </span>
                      {qRide.isScheduled && qRide.scheduledFor && (
                        <span className="rounded-md bg-red-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                          Pickup {new Date(qRide.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                        </span>
                      )}
                      {qRide.scheduledRedispatch15mRiderAckAt && (
                        <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                          Rider Confirmed: I am on my way
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-bold text-slate-900">
                      {qRide.riderName} · {qRide.pickupAddress} → {qRide.dropoffAddress}
                    </div>
                  </div>
                  <div className="font-mono text-sm font-extrabold text-blue-900 tabular-nums text-right">
                    {qRide.paymentMethod === 'cash' ? (
                      <span className="text-amber-900">
                        Collect Cash: ${qRide.totalFare.toFixed(2)}
                      </span>
                    ) : (
                      <span>Card: ${qRide.totalFare.toFixed(2)} ($0 Cash)</span>
                    )}
                  </div>
                </div>
                <RideProgressIndicator
                  ride={qRide}
                  perspective="driver"
                  compact
                />
              </div>
            )}
          />

          {/* Compact Today's Earnings Snapshot on Main Screen */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
              <div className="text-xs font-extrabold text-slate-900">
                Today&apos;s Summary ({state.businessDate} · {todayRides.length}{' '}
                {todayRides.length === 1 ? 'trip' : 'trips'})
              </div>
              <button
                type="button"
                onClick={() => setDriverSection('earnings')}
                className="text-xs font-bold text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                View Full Earnings →
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 divide-x divide-slate-200 bg-slate-50/70 text-center">
              <div className="p-3">
                <div className="text-[11px] font-semibold text-slate-500">Credit Collected</div>
                <div className="mt-0.5 font-mono text-base font-extrabold text-slate-900 tabular-nums">
                  ${todayCollectionSummary.grossCreditTotal.toFixed(2)}
                </div>
                <div className="text-[10px] font-semibold text-emerald-700">
                  70% + Tips: +${(driver.dailyCreditEarned + driver.dailyTips).toFixed(2)}
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] font-semibold text-slate-500">Cash Collected</div>
                <div className="mt-0.5 font-mono text-base font-extrabold text-slate-900 tabular-nums">
                  ${todayCollectionSummary.grossCashTotal.toFixed(2)}
                </div>
                <div className="text-[10px] font-semibold text-amber-700">
                  30% Owed: -${driver.dailyCashCollected.toFixed(2)}
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] font-semibold text-slate-500">Card Tips (100%)</div>
                <div className="mt-0.5 font-mono text-base font-extrabold text-emerald-700 tabular-nums">
                  +${driver.dailyTips.toFixed(2)}
                </div>
                <div className="text-[10px] font-semibold text-slate-500">
                  70% Credit: +${driver.dailyCreditEarned.toFixed(2)}
                </div>
              </div>
              <div
                className={`p-3 ${
                  effectiveSettlementBalance > 0
                    ? 'bg-emerald-600 text-white'
                    : effectiveSettlementBalance < 0
                      ? 'bg-red-600 text-white'
                      : 'bg-slate-100 text-slate-700'
                }`}
              >
                <div
                  className={`text-[11px] font-bold uppercase ${
                    effectiveSettlementBalance === 0 ? 'text-slate-500' : 'text-white/95'
                  }`}
                >
                  {effectiveSettlementBalance > 0
                    ? 'Owed to You'
                    : effectiveSettlementBalance < 0
                      ? 'You Owe Admins'
                      : 'Settled / Even'}
                </div>
                <div className="mt-0.5 font-mono text-base font-extrabold tabular-nums">
                  {effectiveSettlementBalance > 0
                    ? `+$${effectiveSettlementBalance.toFixed(2)}`
                    : effectiveSettlementBalance < 0
                      ? `-$${Math.abs(effectiveSettlementBalance).toFixed(2)}`
                      : '$0.00'}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols): Live Route Map + Collapsible Quick Waypoints */}
        <div
          className={
            phone.isPhone && phone.isLandscape
              ? 'col-span-5 space-y-3'
              : 'lg:col-span-5 space-y-4'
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
              <button
                type="button"
                onClick={() => setShowQuickLocations((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-bold text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                <MapPin className="h-3.5 w-3.5" />
                <span>Quick Waypoints</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    showQuickLocations ? 'rotate-180' : ''
                  }`}
                />
              </button>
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
              hideNavLinks
              heightClass={
                phone.isPhone ? (phone.isLandscape ? 'h-[210px]' : 'h-[230px]') : 'h-[300px]'
              }
            />

            {showQuickLocations && (
              <div className="border-t border-slate-200 pt-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    Add Location (Phone GPS or Street + ZIP)
                  </span>
                  <button
                    type="button"
                    disabled={customLocating}
                    onClick={handleAddLocationFromGps}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                  >
                    <Crosshair className="h-3.5 w-3.5" />
                    Add My GPS
                  </button>
                </div>
                <form
                  onSubmit={handleAddLocationByStreetZip}
                  className="grid grid-cols-[1fr_84px_auto] gap-1.5"
                >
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
                    onChange={(e) =>
                      setCustomZip(e.target.value.replace(/[^\d-]/g, '').slice(0, 10))
                    }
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
                    {savedLocations.map((loc) => (
                      <div
                        key={loc.formattedAddress}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            launchFreeGoogleMapsDirections({
                              originLat: driverPhoneGps?.lat ?? driver.lat,
                              originLng: driverPhoneGps?.lng ?? driver.lng,
                              destinationAddress: loc.formattedAddress,
                              lat: loc.lat,
                              lng: loc.lng,
                            })
                          }
                          className="min-w-0 flex-1 text-left font-bold text-slate-900 hover:text-blue-700 truncate cursor-pointer"
                        >
                          {loc.formattedAddress}
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setSavedLocations((prev) =>
                                prev.filter(
                                  (item) => item.formattedAddress !== loc.formattedAddress
                                )
                              )
                            }
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label="Remove saved location"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      )}

      {/* SECTION 2: EARNINGS (Weekly Visual Breakdown + Full Daily Log & Checkout) */}
      {driverSection === 'earnings' && (
        <div className="space-y-5">
          <DriverWeeklyEarningsChart
            driverId={driver.userId}
            businessDate={state.businessDate}
            rides={state.rides}
          />
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  Driver Daily Earnings Log ({state.businessDate} · 00:00–23:59)
                </h3>
                <p className="text-xs text-slate-500">
                  70/30 split applies to both Credit Cards and Cash (fares minus tips · 100% of tips
                  to Driver). Credit is a plus (+); Cash owed (30%) is a debit (−). Net driver pay
                  is distributed manually by Admin.
                </p>
              </div>
            </div>

            {/* Manual Driver Payouts Notice + Pending End-of-Day Payouts */}
            <div className="border-b border-slate-200 bg-emerald-50/40 px-5 py-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-slate-900">
                    <Landmark className="h-4 w-4 text-emerald-700" />
                    <span>Direct Manual Driver Payouts</span>
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                      Managed by Admin
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    When Credit Card fares (70%) + Card Tips exceed Cash Owed (30% of cash fares),
                    Admins pay you the difference manually. When Cash Owed exceeds your Credit +
                    Card Tips, you pay the difference to Admins in cash at end of day.
                  </p>
                </div>
                {effectiveSettlementBalance > 0 ? (
                  <div className="rounded-xl border-2 border-emerald-700 bg-emerald-600 px-4 py-2.5 text-right text-white shrink-0 shadow-xs">
                    <div className="text-[10px] font-extrabold uppercase tracking-wide text-emerald-50">
                      Owed to You (Manual Payout)
                    </div>
                    <div className="font-mono text-xl font-extrabold tabular-nums">
                      +${effectiveSettlementBalance.toFixed(2)}
                    </div>
                  </div>
                ) : effectiveSettlementBalance < 0 ? (
                  <div className="rounded-xl border-2 border-red-700 bg-red-600 px-4 py-2.5 text-right text-white shrink-0 shadow-xs">
                    <div className="text-[10px] font-extrabold uppercase tracking-wide text-red-50">
                      You Owe Admins (Cash Due)
                    </div>
                    <div className="font-mono text-xl font-extrabold tabular-nums">
                      -${Math.abs(effectiveSettlementBalance).toFixed(2)}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-300 bg-slate-100 px-4 py-2.5 text-right text-slate-700 shrink-0">
                    <div className="text-[10px] font-extrabold uppercase tracking-wide">
                      Balance Settled
                    </div>
                    <div className="font-mono text-xl font-extrabold tabular-nums">$0.00</div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[11px] grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <div className="text-slate-500 font-semibold">Total Credit Collected</div>
                  <div className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                    ${todayCollectionSummary.grossCreditTotal.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Fares ${todayCollectionSummary.grossCreditFares.toFixed(2)} · Tips $
                    {todayCollectionSummary.cardTips.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-semibold">Total Cash Collected</div>
                  <div className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                    ${todayCollectionSummary.grossCashTotal.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Fares ${todayCollectionSummary.grossCashFares.toFixed(2)} · Tips $
                    {todayCollectionSummary.cashTips.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-semibold">Total Fares (Excl. Tips)</div>
                  <div className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                    ${todayCollectionSummary.totalFaresExclTips.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 font-semibold">Company 30% / Driver 70%</div>
                  <div className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                    ${todayCollectionSummary.totalCompanyShare.toFixed(2)} / $
                    {Math.max(
                      0,
                      todayCollectionSummary.totalDriverShare -
                        todayCollectionSummary.cardTips -
                        todayCollectionSummary.cashTips
                    ).toFixed(2)}
                  </div>
                </div>
              </div>

              {pendingManualPayouts.length > 0 && (
                <div className="rounded-xl border border-blue-300 bg-blue-50/90 p-3 space-y-1.5 text-xs">
                  <div className="font-extrabold text-blue-950">
                    Pending End-of-Day Manual Payouts from Admins ({pendingManualPayouts.length})
                  </div>
                  {pendingManualPayouts.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white border border-blue-200 px-3 py-2"
                    >
                      <div className="text-[11px] text-slate-700">
                        <span className="font-bold text-slate-900">
                          {s.businessDate} · {s.receiptNumber || s.id}
                        </span>{' '}
                        · Credit+Tips +${s.creditEarned.toFixed(2)} − Cash Owed -$
                        {s.cashCollected.toFixed(2)}
                      </div>
                      <div className="font-mono font-extrabold text-blue-700 tabular-nums">
                        +${s.netAmount.toFixed(2)} Pending Admin Payout
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {pendingCashOwedSettlements.length > 0 && (
                <div className="rounded-xl border border-red-300 bg-red-50/90 p-3 space-y-1.5 text-xs">
                  <div className="font-extrabold text-red-950">
                    Pending End-of-Day Cash Owed to Admins ({pendingCashOwedSettlements.length})
                  </div>
                  {pendingCashOwedSettlements.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white border border-red-200 px-3 py-2"
                    >
                      <div className="text-[11px] text-slate-700">
                        <span className="font-bold text-slate-900">
                          {s.businessDate} · {s.receiptNumber || s.id}
                        </span>{' '}
                        · Credit+Tips +${s.creditEarned.toFixed(2)} − Cash Owed -$
                        {s.cashCollected.toFixed(2)}
                      </div>
                      <div className="font-mono font-extrabold text-red-700 tabular-nums">
                        -${Math.abs(s.netAmount).toFixed(2)} Cash Due to Admins
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {recentPaidSettlements.length > 0 && (
                <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-bold text-slate-700">Recent Completed Settlements:</span>
                  {recentPaidSettlements.map((s) => (
                    <span key={s.id} className="font-mono">
                      {s.businessDate}:{' '}
                      {s.netAmount >= 0
                        ? `+$${s.netAmount.toFixed(2)} Paid`
                        : `-$${Math.abs(s.netAmount).toFixed(2)} Cash Cleared`}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Daily Total Board Formula: Credit Cards + Card Tips - Cash Owed (30% of Cash Fares Minus Tips) = Net */}
            <div className="border-b border-slate-200 bg-slate-100/80 px-5 py-2 text-[11px] font-bold text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <span>
                Daily Total Board Formula:{' '}
                <strong className="font-mono text-slate-900">
                  Credit Cards (70%) + Card Tips (100%) − Cash Owed (30% of Cash Fares) = Net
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
                  Card Tips (+)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-emerald-700 tabular-nums">
                  +${driver.dailyTips.toFixed(2)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] font-semibold text-slate-500">
                  Cash Owed — 30% (−)
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold text-amber-700 tabular-nums">
                  -${driver.dailyCashCollected.toFixed(2)}
                </div>
              </div>
              <div
                className={`p-3.5 ${
                  netDailyBalance > 0
                    ? 'bg-emerald-600 text-white'
                    : netDailyBalance < 0
                      ? 'bg-red-600 text-white'
                      : 'bg-slate-100 text-slate-700'
                }`}
              >
                <div
                  className={`text-[11px] font-bold uppercase ${
                    netDailyBalance === 0 ? 'text-slate-500' : 'text-white/95'
                  }`}
                >
                  {netDailyBalance > 0
                    ? 'Owed to You (Today)'
                    : netDailyBalance < 0
                      ? 'You Owe Admins (Today)'
                      : 'Today Settled'}
                </div>
                <div className="mt-0.5 font-mono text-lg font-extrabold tabular-nums">
                  {netDailyBalance > 0
                    ? `+$${netDailyBalance.toFixed(2)}`
                    : netDailyBalance < 0
                      ? `-$${Math.abs(netDailyBalance).toFixed(2)}`
                      : '$0.00'}
                </div>
              </div>
            </div>

            {driver.status === 'locked_cash_owed' ? (
              <div className="border-b border-red-300 bg-red-50 px-5 py-3.5 text-xs font-bold text-red-950 flex items-start gap-2.5">
                <Lock className="h-4 w-4 text-red-700 shrink-0 mt-0.5" />
                <span>
                  <strong>END-OF-DAY CASH BALANCE OWED:</strong> You logged off for the day with a
                  calculated balance of{' '}
                  <span className="font-mono text-red-800">
                    ${Math.abs(Math.min(0, netDailyBalance)).toFixed(2)}
                  </span>{' '}
                  owed to 24/7 Rides. Pay <strong>Mandi Bonnette</strong> or{' '}
                  <strong>Jack Hardy</strong> to be marked PAID before your next shift.
                </span>
              </div>
            ) : netDailyBalance < 0 ? (
              <div className="border-b border-blue-200 bg-blue-50/70 px-5 py-3 text-xs font-medium text-blue-950 flex items-start gap-2.5">
                <DollarSign className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                <span>
                  <strong>Running Cash Total (-${Math.abs(netDailyBalance).toFixed(2)}):</strong>{' '}
                  Cash rides are added to your daily totals while you keep driving — you are{' '}
                  <strong>NOT</strong> logged off and do not need to check out mid-shift. Credit
                  card rides and tips offset this automatically, and you are only required to settle
                  the final calculated total when you tap <strong>Log Off for Day</strong>.
                </span>
              </div>
            ) : null}

            <div className="border-b border-slate-200 px-5 py-4 bg-white space-y-3 text-xs">
              {driver.status === 'locked_cash_owed' ? (
                <div className="text-xs font-bold text-red-800">
                  End-of-Day Cash Due: Pay ${Math.abs(Math.min(0, netDailyBalance)).toFixed(2)} to
                  Mandi Bonnette or Jack Hardy so an Admin can mark your shift PAID.
                </div>
              ) : netDailyBalance > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600">
                    Admin distributes your net daily balance manually when you log off for the day,
                    or you can request an in-person Admin cash payout (-${CASH_PAYOUT_ATM_FEE.toFixed(2)}{' '}
                    ATM fee).
                  </div>
                  <button
                    type="button"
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
                    className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-amber-700 cursor-pointer"
                  >
                    Request Admin Cash Payout (-${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM)
                  </button>
                </div>
              ) : (
                <div className="text-xs text-slate-600">
                  Cash collected is tracked automatically in your running daily totals. Keep driving
                  — your final calculated balance is only settled when you tap{' '}
                  <strong>Log Off for Day</strong>.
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
                    <th className="px-4 py-2.5 font-semibold text-right">Incident</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {todayRides.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        No completed or cancelled rides logged yet today.
                      </td>
                    </tr>
                  ) : (
                    todayRides.map((r) => (
                      <React.Fragment key={r.id}>
                        <tr className="hover:bg-slate-50">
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
                            {r.isMjsddsRide || r.discountType === 'mjsdds' ? (
                              <div className="text-[10px] font-extrabold text-blue-700">
                                MJSDDS · 100% Paid to Jack
                              </div>
                            ) : (
                              (r.isVipRide || r.discountType) && (
                                <div className="text-[10px] font-bold text-amber-700">
                                  VIP · 100% Driver (Gas Offset)
                                </div>
                              )
                            )}
                            {(r.cleanupFee ?? 0) > 0 && (
                              <div className="text-[10px] font-bold text-emerald-700">
                                +Cleanup ${(r.cleanupFee ?? 0).toFixed(2)} (100% Drv)
                              </div>
                            )}
                            {(r.vehicleDamageFee ?? 0) > 0 && (
                              <div className="text-[10px] font-bold text-emerald-700">
                                +Damage Repair ${(r.vehicleDamageFee ?? 0).toFixed(2)} (100% Drv)
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                            ${(r.status === 'completed' ? r.totalFare : r.cancelFee).toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums text-emerald-700">
                            $
                            {(r.status === 'completed'
                              ? r.driverShare
                              : r.cancelDriverShare
                            ).toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setIncidentRideId((prev) => (prev === r.id ? null : r.id))
                                }
                                className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                              >
                                {incidentRideId === r.id ? 'Close' : 'Cleanup / Damage'}
                              </button>
                            </div>
                          </td>
                        </tr>
                        {incidentRideId === r.id && (
                          <tr className="bg-amber-50/70">
                            <td colSpan={5} className="px-4 py-3 space-y-2">
                              <div className="text-xs font-extrabold text-amber-950">
                                Alert Admin: Cleanup Fee or Vehicle Damage for {r.riderName} (100%
                                goes to Driver)
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => setIncidentType('cleanup')}
                                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                                    incidentType === 'cleanup'
                                      ? 'border-amber-600 bg-amber-200 text-amber-950'
                                      : 'border-slate-300 bg-white text-slate-700'
                                  }`}
                                >
                                  Cleanup Fee (Mess / Fluids / Odors)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setIncidentType('vehicle_damage')}
                                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                                    incidentType === 'vehicle_damage'
                                      ? 'border-red-600 bg-red-200 text-red-950'
                                      : 'border-slate-300 bg-white text-slate-700'
                                  }`}
                                >
                                  Vehicle Damage (Repair Shop Quote)
                                </button>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <input
                                  type="text"
                                  value={incidentNotes}
                                  onChange={(e) => setIncidentNotes(e.target.value)}
                                  placeholder="Describe mess or damage for Admin quote..."
                                  className="flex-1 min-w-[200px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={incidentSubmitting}
                                  onClick={async () => {
                                    setIncidentSubmitting(true);
                                    try {
                                      const { ok } = await callApi(
                                        `/api/rides/${r.id}/report-incident`,
                                        'POST',
                                        {
                                          type: incidentType,
                                          driverNotes:
                                            incidentNotes.trim() ||
                                            (incidentType === 'cleanup'
                                              ? 'Post-ride cleanup fee quote requested by driver.'
                                              : 'Post-ride vehicle damage repair quote requested by driver.'),
                                        }
                                      );
                                      if (ok) {
                                        setIncidentNotes('');
                                        setIncidentRideId(null);
                                        showToast(
                                          `Admin alerted for ${
                                            incidentType === 'cleanup'
                                              ? 'Cleanup Fee'
                                              : 'Vehicle Damage'
                                          }. 100% of the quoted charge goes to you.`
                                        );
                                      }
                                    } finally {
                                      setIncidentSubmitting(false);
                                    }
                                  }}
                                  className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
                                >
                                  {incidentSubmitting ? 'Sending...' : 'Alert Admin'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Scheduled Rides Modal (Opened via Scheduled Rides button) */}
      {showScheduledModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 p-3 sm:p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Scheduled Rides"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-4">
              <div>
                <h2 className="text-base font-extrabold text-amber-950 flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-amber-700" />
                  Scheduled Rides ({scheduledRides.length})
                </h2>
                <p className="text-[11px] font-semibold text-amber-900 mt-0.5">
                  #1 Priority · Auto-redispatches 15 min before pickup
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowScheduledModal(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-amber-300 bg-white text-slate-700 hover:bg-amber-100 cursor-pointer"
                aria-label="Close Scheduled Rides"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3 overflow-y-auto">
              <AnimatedRideCardList
                items={scheduledRides}
                getKey={(sr) => sr.id}
                itemSpacing="md"
                emptyState={
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-10 text-center space-y-1.5">
                    <Calendar className="h-8 w-8 mx-auto text-slate-400" />
                    <div className="text-sm font-bold text-slate-800">
                      No upcoming scheduled rides right now
                    </div>
                    <p className="text-xs text-slate-500">
                      New scheduled rides and first-priority offers will appear here automatically.
                    </p>
                  </div>
                }
                renderItem={(sr) => {
                  const minsUntil = sr.scheduledFor
                    ? Math.round((new Date(sr.scheduledFor).getTime() - nowMs) / 60000)
                    : 60;
                  const leadMins = sr.scheduledDispatchLeadMinutes || SCHEDULED_DISPATCH_LEAD_MINUTES;
                  const openAt = getScheduledDispatchOpenAt(sr.scheduledFor, leadMins);
                  const dispatchReady = isScheduledRideReadyForDispatch(sr, nowMs);
                  const in15mRedispatch = isScheduledRideIn15MinRedispatchWindow(sr, nowMs);
                  const isAssignedToMe = sr.driverId === driver.userId && sr.scheduledAccepted;
                  const canAcceptNow = sr.status === 'requested' && !sr.driverId;
                  const canStartPickupEarly =
                    isAssignedToMe && sr.status === 'requested' && minsUntil <= 45;

                  return (
                    <div
                      className={`rounded-xl bg-white border p-3.5 text-xs space-y-2 ${
                        in15mRedispatch
                          ? 'border-red-400 ring-1 ring-red-200'
                          : isAssignedToMe
                            ? 'border-blue-300'
                            : 'border-amber-300'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-[11px] font-extrabold uppercase ${
                                sr.status === 'queued'
                                  ? 'text-red-700'
                                  : isAssignedToMe
                                    ? 'text-blue-700'
                                    : 'text-amber-800'
                              }`}
                            >
                              {sr.status === 'queued'
                                ? '#1 Priority Queued Next'
                                : isAssignedToMe
                                  ? 'My Scheduled Ride (#1 Priority)'
                                  : 'First Priority Offer'}
                            </span>
                            {in15mRedispatch && (
                              <span className="text-[11px] font-extrabold text-red-700">
                                · 15-Min Redispatch Active
                              </span>
                            )}
                            {sr.scheduledRedispatch15mRiderAckAt && (
                              <span className="text-[11px] font-extrabold text-emerald-700">
                                · Rider Confirmed
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-extrabold text-slate-900 text-sm">
                              {sr.scheduledFor ? new Date(sr.scheduledFor).toLocaleString() : 'TBD'}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-blue-700">
                              ({minsUntil > 0 ? `in ${minsUntil} min` : 'DUE NOW'})
                            </span>
                          </div>
                          <div className="font-bold text-slate-900">
                            {sr.riderName}
                            {sr.riderPhone ? ` · ${sr.riderPhone}` : ''} ·{' '}
                            {sr.paymentMethod === 'cash' ? (
                              <span className="font-mono text-amber-800 tabular-nums">
                                Collect Cash: ${sr.totalFare.toFixed(2)}
                              </span>
                            ) : (
                              <span className="font-mono text-emerald-700 tabular-nums">
                                Card: ${sr.totalFare.toFixed(2)} ($0 Cash)
                              </span>
                            )}
                          </div>
                          <div className="text-slate-700">
                            <span className="font-semibold">Pickup:</span> {sr.pickupAddress} →{' '}
                            <span className="font-semibold">Dropoff:</span> {sr.dropoffAddress}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {isAssignedToMe ? (
                              <>
                                Auto-redispatches 15 min before pickup (lead check ~{leadMins} min
                                prior
                                {openAt
                                  ? ` · ${openAt.toLocaleTimeString([], {
                                      hour: 'numeric',
                                      minute: '2-digit',
                                    })}`
                                  : ''}
                                ).
                              </>
                            ) : sr.requestedDriverId === driver.userId ? (
                              'Rider requested you — accept to lock onto your schedule.'
                            ) : (
                              'Accept to reserve on your schedule.'
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          {canAcceptNow &&
                            driver.status !== 'offline' &&
                            driver.status !== 'on_break' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  const { ok, data } = await callApi(
                                    `/api/rides/${sr.id}/accept`,
                                    'POST',
                                    { driverId: driver.userId },
                                    'Scheduled ride accepted!'
                                  );
                                  if (ok && data?.status === 'accepted') {
                                    launchFreeGoogleMapsDirections({
                                      originLat: driverPhoneGps?.lat ?? driver.lat,
                                      originLng: driverPhoneGps?.lng ?? driver.lng,
                                      destinationAddress: sr.pickupAddress,
                                      lat: sr.pickupLat,
                                      lng: sr.pickupLng,
                                    });
                                  }
                                }}
                                className="min-h-[40px] rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 whitespace-nowrap cursor-pointer"
                              >
                                Accept Scheduled Ride
                              </button>
                            )}
                          {canStartPickupEarly &&
                            driver.status !== 'offline' &&
                            driver.status !== 'on_break' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  const { ok, data } = await callApi(
                                    `/api/rides/${sr.id}/accept`,
                                    'POST',
                                    { driverId: driver.userId, startPickupNow: true },
                                    'Scheduled pickup started! Opening Free Google Maps directions.'
                                  );
                                  setShowScheduledModal(false);
                                  setDriverSection('dispatch');
                                  if (ok && data?.status === 'accepted') {
                                    launchFreeGoogleMapsDirections({
                                      originLat: driverPhoneGps?.lat ?? driver.lat,
                                      originLng: driverPhoneGps?.lng ?? driver.lng,
                                      destinationAddress: sr.pickupAddress,
                                      lat: sr.pickupLat,
                                      lng: sr.pickupLng,
                                    });
                                  }
                                }}
                                className="min-h-[40px] rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                              >
                                Start Pickup Now
                              </button>
                            )}
                          {dispatchReady && sr.status !== 'requested' && (
                            <span className="rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-extrabold text-white">
                              HEAD TO PICKUP NOW
                            </span>
                          )}
                          {isAssignedToMe && !canStartPickupEarly && sr.status === 'requested' && (
                            <span className="text-[11px] font-bold text-blue-800">
                              Scheduled &amp; Confirmed
                            </span>
                          )}
                        </div>
                      </div>

                      {isAssignedToMe && (
                        <div
                          className={`rounded-lg border px-3 py-2 text-[11px] font-semibold ${
                            sr.scheduledReminder2hSentAt
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          {sr.scheduledReminder2hSentAt ? (
                            <>
                              <span className="font-extrabold text-emerald-800">
                                2-Hour Reminder Sent (
                                {new Date(sr.scheduledReminder2hSentAt).toLocaleTimeString([], {
                                  hour: 'numeric',
                                  minute: '2-digit',
                                })}
                                ):
                              </span>{' '}
                              {sr.scheduledReminder2hMessage ||
                                'Please log on within 45 minutes of pickup time.'}
                            </>
                          ) : (
                            '2-hour reminder scheduled automatically (log on within 45 min of pickup).'
                          )}
                        </div>
                      )}
                    </div>
                  );
                }}
              />

              <AnimatedRideCardPresence
                item={
                  earlierTodayUncompletedScheduledRides.length > 0
                    ? earlierTodayUncompletedScheduledRides
                    : null
                }
                getKey={() => 'earlier-today-uncompleted-section'}
                renderItem={(missedList) => (
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    <div className="text-[11px] font-extrabold uppercase tracking-wide text-red-700">
                      Earlier Today — Uncompleted ({missedList.length}) · Tap to Re-Dispatch &amp; Start Now
                    </div>
                    <AnimatedRideCardList
                      items={missedList}
                      getKey={(sr) => sr.id}
                      itemSpacing="sm"
                      renderItem={(sr) => (
                        <div className="rounded-xl border border-red-300 bg-red-50/50 p-3.5 text-xs space-y-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="font-extrabold text-slate-900 text-sm">
                                {sr.riderName}
                                {sr.riderPhone ? ` · ${sr.riderPhone}` : ''} ·{' '}
                                <span className="font-mono text-amber-800 tabular-nums">
                                  ${sr.totalFare.toFixed(2)} ({sr.paymentMethod.toUpperCase()})
                                </span>
                              </div>
                              <div className="text-[11px] font-bold text-red-800">
                                Original Time:{' '}
                                {sr.scheduledFor ? new Date(sr.scheduledFor).toLocaleString() : 'Earlier Today'}
                              </div>
                              <div className="text-slate-700">
                                <span className="font-semibold">Pickup:</span> {sr.pickupAddress} →{' '}
                                <span className="font-semibold">Dropoff:</span> {sr.dropoffAddress}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                const { ok, data } = await callApi(
                                  `/api/rides/${sr.id}/redispatch-accept`,
                                  'POST',
                                  { driverId: driver.userId },
                                  `Re-dispatched & accepted ${sr.riderName}'s ride!`
                                );
                                if (ok) {
                                  setShowScheduledModal(false);
                                  setDriverSection('dispatch');
                                  if (data?.status === 'accepted') {
                                    launchFreeGoogleMapsDirections({
                                      originLat: driverPhoneGps?.lat ?? driver.lat,
                                      originLng: driverPhoneGps?.lng ?? driver.lng,
                                      destinationAddress: sr.pickupAddress,
                                      lat: sr.pickupLat,
                                      lng: sr.pickupLng,
                                    });
                                  }
                                }
                              }}
                              className="min-h-[40px] rounded-xl bg-red-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-red-700 whitespace-nowrap cursor-pointer"
                            >
                              Re-Dispatch &amp; Accept Now
                            </button>
                          </div>
                        </div>
                      )}
                    />
                  </div>
                )}
              />
            </div>
          </div>
        </div>
      )}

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
