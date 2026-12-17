import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  CheckCircle2,
  MapPin,
  Navigation,
  XCircle,
} from 'lucide-react';
import type { RideRecord } from '../shared/types';
import {
  getMinutesUntilScheduledPickup,
  isScheduledRideIn15MinRedispatchWindow,
} from '../shared/pricing';
import { computeLiveWaitTimer, iphoneAlarm } from '../utils/alarmAudio';
import { triggerDriverForegroundAlert } from '../hooks/useDriverPhoneForeground';

interface DriverIncomingFlashProps {
  ride: RideRecord | null;
  driverHasActiveRide?: boolean;
  driverActiveRideId?: string | null;
  onAccept: (rideId: string) => void;
  onDecline: (rideId: string) => void;
}

/**
 * Req 30, 41, 54, 57 + Permanent 15-Minute Scheduled Ride Redispatch:
 * Entire screen flashes continuously + plays Classic iPhone Alarm sound upon incoming new ride
 * OR 15-minute pre-pickup scheduled ride redispatch (First Priority over all incoming rides)
 * until accepted/queued, declined, or picked up by another driver. NO option to toggle screen flash off!
 */
export const DriverIncomingFlashOverlay: React.FC<DriverIncomingFlashProps> = ({
  ride,
  driverHasActiveRide = false,
  driverActiveRideId = null,
  onAccept,
  onDecline,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    if (ride) {
      setNowMs(Date.now());
      iphoneAlarm.start();
      triggerDriverForegroundAlert({
        title: ride.isScheduled ? '24/7 Rides — Scheduled Pickup Alert' : '24/7 Rides — New Ride Request',
        body: `${ride.riderName} · Pickup: ${ride.pickupAddress} → ${ride.dropoffAddress} ($${ride.totalFare.toFixed(2)})`,
        tag: `247rides-incoming-${ride.id}`,
      });
      const interval = window.setInterval(() => {
        setNowMs(Date.now());
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([350, 150, 350]);
          }
        } catch {
          // ignore vibration restrictions
        }
      }, 5_000);
      return () => {
        window.clearInterval(interval);
        iphoneAlarm.stop();
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(0);
          }
        } catch {
          // ignore
        }
      };
    } else {
      iphoneAlarm.stop();
    }
    return () => {
      iphoneAlarm.stop();
    };
  }, [ride]);

  if (!ride) return null;

  const is15MinRedispatch = Boolean(
    ride.isScheduled &&
      ride.scheduledFor &&
      isScheduledRideIn15MinRedispatchWindow(ride, nowMs)
  );
  const minsUntilPickup = ride.scheduledFor
    ? getMinutesUntilScheduledPickup(ride.scheduledFor, nowMs)
    : null;
  const isDifferentActiveRide = Boolean(
    driverHasActiveRide && driverActiveRideId && driverActiveRideId !== ride.id
  );
  const willQueueFirstPriority =
    is15MinRedispatch && (ride.status === 'queued' || isDifferentActiveRide);

  const acceptLabel = is15MinRedispatch
    ? willQueueFirstPriority
      ? 'Add to #1 Priority Queue'
      : 'Confirm & Head to Pickup'
    : ride.isScheduled && ride.scheduledAccepted
      ? 'Start Pickup Now'
      : ride.isScheduled
        ? 'Accept Scheduled Ride'
        : 'Accept Ride';

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-fullscreen-flash-driver">
      <div className="w-full max-w-lg rounded-3xl bg-white p-6 md:p-8 shadow-2xl border-4 border-white text-slate-900">
        {is15MinRedispatch && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-extrabold uppercase tracking-wide text-white">
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="h-4 w-4 shrink-0" />
              15-MIN SCHEDULED REDISPATCH · #1 PRIORITY
            </span>
            {minsUntilPickup !== null && (
              <span className="font-mono">
                {minsUntilPickup > 0 ? `IN ${minsUntilPickup} MIN` : 'PICKUP DUE NOW'}
              </span>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-red-700">
            <BellRing className="h-7 w-7 animate-bounce shrink-0" />
            <h2 className="text-xl md:text-2xl font-extrabold tracking-tight">
              {is15MinRedispatch
                ? willQueueFirstPriority
                  ? 'SCHEDULED RIDE — QUEUE #1 NEXT!'
                  : 'SCHEDULED PICKUP — HEAD OUT NOW!'
                : ride.isScheduled && ride.scheduledAccepted
                  ? 'SCHEDULED PICKUP — HEAD TO PICKUP NOW'
                  : ride.isScheduled
                    ? 'FIRST-PRIORITY SCHEDULED RIDE'
                    : ride.isSpecialRequest
                      ? 'SPECIAL REQUESTED RIDE'
                      : 'NEW RIDE DISPATCH'}
            </h2>
          </div>
          <div className="text-right shrink-0">
            <div
              className={`inline-block rounded-lg px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${
                ride.paymentMethod === 'cash'
                  ? 'bg-amber-100 text-amber-950 border border-amber-300'
                  : 'bg-emerald-100 text-emerald-950 border border-emerald-300'
              }`}
            >
              {ride.paymentMethod === 'cash' ? 'Collect Cash' : 'Card ($0 Cash)'}
            </div>
            <div className="font-mono text-xl font-extrabold text-slate-900 tabular-nums">
              ${ride.totalFare.toFixed(2)}
            </div>
          </div>
        </div>

        <p className="mt-1 text-sm font-medium text-slate-600">
          Rider: <strong className="text-slate-900">{ride.riderName}</strong>
          {ride.riderPhone ? ` · ${ride.riderPhone}` : ''} ·{' '}
          {ride.paymentMethod === 'cash' ? 'CASH UPFRONT' : 'PAID BY CARD'} ·{' '}
          {ride.distanceMiles.toFixed(1)} mi ({ride.durationMinutes} min)
        </p>

        {ride.scheduledRedispatch15mRiderAckAt && (
          <div className="mt-3 rounded-xl bg-emerald-50 border-2 border-emerald-400 px-3.5 py-2 text-xs font-extrabold text-emerald-950 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
            Rider Confirmed: &ldquo;I am on my way!&rdquo; (
            {new Date(ride.scheduledRedispatch15mRiderAckAt).toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })}
            )
          </div>
        )}

        {ride.isMjsddsRide || ride.discountType === 'mjsdds' ? (
          <div className="mt-3 rounded-xl bg-blue-50 border border-blue-300 px-3.5 py-2 text-xs font-extrabold text-blue-950">
            MJSDDS DISCOUNT RIDE · 100% Dispatched to Jack Hardy Only · 100% of Fare Paid to Jack ($0 Company Fee).
          </div>
        ) : (
          (ride.isVipRide || ride.discountType) && (
            <div className="mt-3 rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2 text-xs font-bold text-amber-950">
              VIP RIDE · 100% Paid to Driver (Gas Offset) · Company assumes all card fees for charity &amp; community.
            </div>
          )
        )}

        {ride.isScheduled && ride.scheduledFor && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-sm font-semibold text-amber-950 space-y-1">
            <div>
              Scheduled Pickup:{' '}
              <span className="font-extrabold">
                {new Date(ride.scheduledFor).toLocaleString()}
              </span>
            </div>
            <div className="text-xs font-medium text-amber-900">
              {is15MinRedispatch
                ? willQueueFirstPriority
                  ? 'Scheduled rides have #1 PRIORITY over all other incoming rides. Tap below to lock this ride into your #1 Priority Queue right after your current drop-off so you are never late!'
                  : '15-Minute Automatic Scheduled Redispatch! Scheduled rides have #1 PRIORITY — confirm now to head to pickup so you arrive right on time.'
                : ride.scheduledAccepted
                  ? 'Time to head to pickup now based on your distance! Arriving early gives the rider extra free time until 5 min after the scheduled time.'
                  : 'Accept now to lock onto My Scheduled Rides (you stay available for regular rides). Auto-redispatches 15 minutes before pickup with #1 priority.'}
            </div>
          </div>
        )}

        <div className="mt-4 space-y-2.5 rounded-2xl bg-slate-50 p-4 border border-slate-200 text-sm">
          <div className="flex items-start gap-2.5">
            <MapPin className="h-4 w-4 text-blue-700 mt-0.5 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-slate-500">Pickup</div>
              <div className="font-semibold text-slate-900">{ride.pickupAddress}</div>
            </div>
          </div>
          {ride.stops.length > 0 && (
            <div className="flex items-start gap-2.5">
              <Navigation className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  Intermediate Stops ({ride.stops.length})
                </div>
                <div className="text-slate-800">
                  {ride.stops.map((s) => s.address).join(' → ')}
                </div>
              </div>
            </div>
          )}
          <div className="flex items-start gap-2.5">
            <MapPin className="h-4 w-4 text-slate-900 mt-0.5 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-slate-500">Dropoff</div>
              <div className="font-semibold text-slate-900">{ride.dropoffAddress}</div>
            </div>
          </div>
        </div>

        {ride.outOfRangeFee > 0 && (
          <p className="mt-3 text-xs font-semibold text-emerald-700">
            Includes +${ride.outOfRangeFee.toFixed(2)}{' '}
            {ride.outOfRangeLabel || 'Pickup / Drop-Off Fee'} (70% Driver / 30% Company)
          </p>
        )}

        <div className="mt-6 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onDecline(ride.id)}
            className="flex min-h-[54px] items-center justify-center gap-2 rounded-2xl border-2 border-slate-300 bg-white px-4 py-3 text-base font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
          >
            <XCircle className="h-5 w-5 text-red-600" />
            Decline
          </button>
          <button
            type="button"
            onClick={() => onAccept(ride.id)}
            className="flex min-h-[54px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-bold text-white hover:bg-emerald-700 shadow-lg cursor-pointer"
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            {acceptLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

interface RiderArrivalFlashProps {
  ride: RideRecord | null;
  onOnWayOut: (rideId: string) => void;
  onScheduledRiderOnWay?: (rideId: string) => void;
}

/**
 * Req 33, 41, 44, 54, 57 + Permanent 15-Minute Scheduled Ride Redispatch:
 * Entire Rider screen flashes continuously + plays Classic iPhone Alarm sound when:
 *  1) Driver arrives at pickup (5-minute free countdown & $0.75/min wait charge warning until Rider taps "I am on my way out"), OR
 *  2) Scheduled ride reaches 15 minutes before pickup time (redispatched to Rider app with flashing screen until Rider taps "I am on my way").
 * NO toggle to turn off screen flash!
 */
export const RiderArrivalFlashOverlay: React.FC<RiderArrivalFlashProps> = ({
  ride,
  onOnWayOut,
  onScheduledRiderOnWay,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());

  const isArrivalMode = Boolean(ride && ride.status === 'arrived' && !ride.riderOnWayOut);
  const isScheduled15mMode = Boolean(
    ride &&
      !isArrivalMode &&
      ride.isScheduled &&
      ride.scheduledFor &&
      ['requested', 'accepted', 'queued'].includes(ride.status) &&
      isScheduledRideIn15MinRedispatchWindow(ride, nowMs) &&
      !ride.scheduledRedispatch15mRiderAckAt
  );
  const shouldFlash = isArrivalMode || isScheduled15mMode;

  useEffect(() => {
    if (!shouldFlash) {
      iphoneAlarm.stop();
      return;
    }
    setNowMs(Date.now());
    iphoneAlarm.start();
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.clearInterval(interval);
      iphoneAlarm.stop();
    };
  }, [shouldFlash]);

  if (!shouldFlash || !ride) return null;

  if (isScheduled15mMode && ride.scheduledFor) {
    const schedMs = Date.parse(ride.scheduledFor);
    const remainingSec = Math.max(0, Math.floor((schedMs - nowMs) / 1000));
    const remMins = Math.floor(remainingSec / 60);
    const remSecs = remainingSec % 60;
    const formattedScheduledCountdown = `${String(remMins).padStart(2, '0')}:${String(remSecs).padStart(2, '0')}`;
    const minsUntil = Math.ceil(remainingSec / 60);

    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 animate-fullscreen-flash-rider">
        <div className="w-full max-w-lg rounded-3xl bg-white p-6 md:p-8 shadow-2xl border-4 border-white text-slate-900">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-extrabold uppercase tracking-wide text-white">
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="h-4 w-4 shrink-0" />
              15-MIN SCHEDULED RIDE REDISPATCH
            </span>
            <span className="font-mono">#1 PRIORITY</span>
          </div>

          <div className="flex items-center gap-3 text-red-700">
            <BellRing className="h-8 w-8 animate-bounce shrink-0" />
            <div>
              <h2 className="text-2xl font-extrabold tracking-tight">
                {remainingSec > 0
                  ? `SCHEDULED PICKUP IN ${minsUntil} MIN!`
                  : 'YOUR SCHEDULED PICKUP IS DUE NOW!'}
              </h2>
              <p className="text-sm font-semibold text-slate-600">
                {ride.driverName
                  ? `${ride.driverName} is queued up with #1 priority for your pickup at ${ride.pickupAddress}.`
                  : `Your scheduled ride has been redispatched with #1 priority to your driver for pickup at ${ride.pickupAddress}.`}
              </p>
            </div>
          </div>

          <div className="mt-5 rounded-2xl border-2 border-blue-400 bg-blue-50 p-4 text-center">
            <div className="text-xs font-bold uppercase tracking-wide text-blue-900">
              TIME UNTIL SCHEDULED PICKUP ({new Date(ride.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})
            </div>
            <div className="mt-1 font-mono text-4xl font-extrabold tabular-nums text-blue-800">
              {remainingSec > 0 ? formattedScheduledCountdown : '00:00'}
            </div>
            <div className="mt-2 text-xs font-semibold text-blue-950">
              Tap &ldquo;I am on my way&rdquo; below to confirm you are getting ready so your driver knows you&apos;re all set!
            </div>
          </div>

          <div className="mt-3 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700 space-y-1">
            <div>
              <span className="font-bold text-slate-900">Pickup:</span> {ride.pickupAddress}
            </div>
            <div>
              <span className="font-bold text-slate-900">Dropoff:</span> {ride.dropoffAddress}
            </div>
          </div>

          {ride.paymentMethod === 'cash' && (
            <div className="mt-3 rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2 text-xs font-semibold text-amber-950">
              Reminder: Cash fare (${ride.totalFare.toFixed(2)}) must be paid upfront before departing pickup.
            </div>
          )}

          <button
            type="button"
            onClick={() =>
              onScheduledRiderOnWay ? onScheduledRiderOnWay(ride.id) : onOnWayOut(ride.id)
            }
            className="mt-6 w-full min-h-[56px] rounded-2xl bg-blue-700 px-6 py-4 text-lg font-extrabold text-white hover:bg-blue-800 shadow-lg cursor-pointer"
          >
            I am on my way
          </button>
        </div>
      </div>
    );
  }

  const timer = computeLiveWaitTimer(
    ride.arrivedAt,
    nowMs,
    ride.isScheduled ? ride.scheduledFor : null
  );

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 animate-fullscreen-flash-rider">
      <div className="w-full max-w-lg rounded-3xl bg-white p-6 md:p-8 shadow-2xl border-4 border-white text-slate-900">
        <div className="flex items-center gap-3 text-red-700">
          <BellRing className="h-8 w-8 animate-bounce shrink-0" />
          <div>
            <h2 className="text-2xl font-extrabold tracking-tight">
              {timer.isEarlyScheduledArrival
                ? `DRIVER ARRIVED ${timer.earlyArrivalMinutes} MIN EARLY!`
                : 'YOUR DRIVER HAS ARRIVED!'}
            </h2>
            <p className="text-sm font-semibold text-slate-600">
              {ride.driverName || 'Your 24/7 Rides Driver'} is waiting at {ride.pickupAddress}
            </p>
          </div>
        </div>

        <div
          className={`mt-5 rounded-2xl border-2 p-4 text-center ${
            timer.isChargingWait
              ? 'bg-red-50 border-red-400'
              : timer.isEarlyScheduledArrival
                ? 'bg-emerald-50 border-emerald-400'
                : 'bg-red-50 border-red-300'
          }`}
        >
          <div
            className={`text-xs font-bold uppercase tracking-wide ${
              timer.isChargingWait
                ? 'text-red-800'
                : timer.isEarlyScheduledArrival
                  ? 'text-emerald-900'
                  : 'text-red-800'
            }`}
          >
            {timer.isChargingWait
              ? 'WAIT TIME CHARGES ACTIVE ($0.75 / MIN)'
              : timer.isEarlyScheduledArrival
                ? `${timer.earlyArrivalMinutes} MIN EARLY + 5 FREE MIN (${timer.totalFreeMinutes} MIN TOTAL FREE)`
                : 'FREE 5-MINUTE WAIT TIME COUNTDOWN'}
          </div>
          <div
            className={`mt-1 font-mono text-4xl font-extrabold tabular-nums ${
              timer.isChargingWait
                ? 'text-red-700'
                : timer.isEarlyScheduledArrival
                  ? 'text-emerald-800'
                  : 'text-red-700'
            }`}
          >
            {timer.formattedCountdown}
          </div>
          <div
            className={`mt-2 flex items-center justify-center gap-1.5 text-xs font-semibold ${
              timer.isChargingWait
                ? 'text-red-900'
                : timer.isEarlyScheduledArrival
                  ? 'text-emerald-950'
                  : 'text-red-900'
            }`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {timer.isChargingWait
              ? `Accruing wait charge: +$${timer.liveWaitFee.toFixed(2)} ($0.75/min)`
              : timer.isEarlyScheduledArrival
                ? `Your driver arrived ${timer.earlyArrivalMinutes} min before your scheduled time! No wait fee is charged during those ${timer.earlyArrivalMinutes} extra min + 5 free min after your scheduled time${
                    timer.freeWaitEndsAtMs
                      ? ` ($0.75/min starts at ${new Date(timer.freeWaitEndsAtMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`
                      : ''
                  }.`
                : 'You have 5 minutes to meet your driver before $0.75/min wait charges begin automatically!'}
          </div>
        </div>

        {ride.paymentMethod === 'cash' && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2 text-xs font-semibold text-amber-950">
            Reminder: Cash fare (${ride.totalFare.toFixed(2)}) must be paid upfront before departing pickup.
          </div>
        )}

        <button
          type="button"
          onClick={() => onOnWayOut(ride.id)}
          className="mt-6 w-full min-h-[56px] rounded-2xl bg-blue-700 px-6 py-4 text-lg font-extrabold text-white hover:bg-blue-800 shadow-lg cursor-pointer"
        >
          I am on my way out
        </button>
      </div>
    </div>
  );
};
