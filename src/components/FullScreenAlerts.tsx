import React, { useEffect, useState } from 'react';
import { AlertTriangle, BellRing, CheckCircle2, MapPin, Navigation, XCircle } from 'lucide-react';
import type { RideRecord } from '../shared/types';
import { computeLiveWaitTimer, iphoneAlarm } from '../utils/alarmAudio';

interface DriverIncomingFlashProps {
  ride: RideRecord | null;
  onAccept: (rideId: string) => void;
  onDecline: (rideId: string) => void;
}

/**
 * Req 30, 41, 54, 57:
 * Entire screen flashes continuously + plays Classic iPhone Alarm sound upon incoming new ride
 * until accepted, declined, or picked up by another driver. NO option to toggle screen flash off!
 */
export const DriverIncomingFlashOverlay: React.FC<DriverIncomingFlashProps> = ({
  ride,
  onAccept,
  onDecline,
}) => {
  useEffect(() => {
    if (ride) {
      iphoneAlarm.start();
    } else {
      iphoneAlarm.stop();
    }
    return () => {
      iphoneAlarm.stop();
    };
  }, [ride]);

  if (!ride) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 animate-fullscreen-flash-driver">
      <div className="w-full max-w-lg rounded-3xl bg-white p-6 md:p-8 shadow-2xl border-4 border-white text-slate-900">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-red-700">
            <BellRing className="h-7 w-7 animate-bounce" />
            <h2 className="text-xl md:text-2xl font-extrabold tracking-tight">
              {ride.isSpecialRequest
                ? 'SPECIAL REQUESTED RIDE'
                : ride.isScheduled
                  ? 'SCHEDULED RIDE REQUEST'
                  : 'NEW RIDE DISPATCH'}
            </h2>
          </div>
          <span className="font-mono text-lg font-extrabold text-blue-700 tabular-nums">
            ${ride.driverShare.toFixed(2)} est.
          </span>
        </div>

        <p className="mt-1 text-sm font-medium text-slate-600">
          Rider: <strong className="text-slate-900">{ride.riderName}</strong> ·{' '}
          {ride.paymentMethod === 'cash' ? 'CASH UPFRONT' : 'CARD'} ·{' '}
          {ride.distanceMiles.toFixed(1)} mi ({ride.durationMinutes} min)
        </p>

        {(ride.isVipRide || ride.discountType) && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2 text-xs font-bold text-amber-950">
            VIP RIDE · 100% Paid to Driver (Gas Offset) · Company assumes all booking &amp; card fees for charity &amp; community.
          </div>
        )}

        {ride.isScheduled && ride.scheduledFor && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-sm font-semibold text-amber-950">
            Scheduled Pickup: {new Date(ride.scheduledFor).toLocaleString()}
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
            Includes +${ride.outOfRangeFee.toFixed(2)} Out-of-Zone Fee (100% Driver)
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
            <CheckCircle2 className="h-5 w-5" />
            Accept Ride
          </button>
        </div>
      </div>
    </div>
  );
};

interface RiderArrivalFlashProps {
  ride: RideRecord | null;
  onOnWayOut: (rideId: string) => void;
}

/**
 * Req 33, 41, 44, 54, 57:
 * Entire Rider screen flashes continuously + plays Classic iPhone Alarm sound when driver arrives,
 * showing 5-minute free countdown & $0.75/min wait charge warning until Rider taps
 * "I am on my way out". NO toggle to turn off screen flash!
 */
export const RiderArrivalFlashOverlay: React.FC<RiderArrivalFlashProps> = ({
  ride,
  onOnWayOut,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());

  const shouldFlash = Boolean(ride && ride.status === 'arrived' && !ride.riderOnWayOut);

  useEffect(() => {
    if (!shouldFlash) {
      iphoneAlarm.stop();
      return;
    }
    iphoneAlarm.start();
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.clearInterval(interval);
      iphoneAlarm.stop();
    };
  }, [shouldFlash]);

  if (!shouldFlash || !ride) return null;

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
              YOUR DRIVER HAS ARRIVED!
            </h2>
            <p className="text-sm font-semibold text-slate-600">
              {ride.driverName || 'Your 24/7 Rides Driver'} is waiting at {ride.pickupAddress}
            </p>
          </div>
        </div>

        <div className="mt-5 rounded-2xl bg-red-50 border-2 border-red-300 p-4 text-center">
          <div className="text-xs font-bold uppercase tracking-wide text-red-800">
            {timer.isChargingWait
              ? 'WAIT TIME CHARGES ACTIVE ($0.75 / MIN)'
              : 'FREE 5-MINUTE WAIT TIME COUNTDOWN'}
          </div>
          <div className="mt-1 font-mono text-4xl font-extrabold text-red-700 tabular-nums">
            {timer.formattedCountdown}
          </div>
          <div className="mt-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-red-900">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {timer.isChargingWait
              ? `Accruing wait charge: +$${timer.liveWaitFee.toFixed(2)} ($0.75/min)`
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
