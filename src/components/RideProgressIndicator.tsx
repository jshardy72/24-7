import React from 'react';
import {
  Check,
  Clock,
  Car,
  MapPin,
  Navigation,
  Flag,
  XCircle,
} from 'lucide-react';
import type { RideRecord } from '../shared/types';

interface RideProgressIndicatorProps {
  ride: RideRecord;
  perspective: 'rider' | 'driver';
  compact?: boolean;
}

interface StageDef {
  key: string;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  timestamp?: string | null;
}

function formatStepTime(iso?: string | null): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export const RideProgressIndicator: React.FC<RideProgressIndicatorProps> = ({
  ride,
  perspective,
  compact = false,
}) => {
  const isCancelled =
    ride.status === 'cancelled_rider' || ride.status === 'cancelled_driver';
  const isCompleted = ride.status === 'completed';

  const stages: StageDef[] =
    perspective === 'rider'
      ? [
          {
            key: 'requested',
            label: 'Requested',
            shortLabel: 'Requested',
            icon: Clock,
            timestamp: ride.createdAt,
          },
          {
            key: 'accepted',
            label: 'Accepted',
            shortLabel: 'Accepted',
            icon: Car,
            timestamp: ride.acceptedAt,
          },
          {
            key: 'arriving',
            label: 'Arriving',
            shortLabel: 'Arriving',
            icon: MapPin,
            timestamp: ride.arrivedAt,
          },
          {
            key: 'in_progress',
            label: 'In Progress',
            shortLabel: 'In Progress',
            icon: Navigation,
            timestamp: ride.startedAt,
          },
          {
            key: 'completed',
            label: 'Completed',
            shortLabel: 'Completed',
            icon: Flag,
            timestamp: ride.completedAt,
          },
        ]
      : [
          {
            key: 'accepted',
            label: 'Accepted',
            shortLabel: 'Accepted',
            icon: Car,
            timestamp: ride.acceptedAt,
          },
          {
            key: 'arriving',
            label: 'Arriving',
            shortLabel: 'Arriving',
            icon: MapPin,
            timestamp: ride.arrivedAt,
          },
          {
            key: 'in_progress',
            label: 'In Progress',
            shortLabel: 'In Progress',
            icon: Navigation,
            timestamp: ride.startedAt,
          },
          {
            key: 'completed',
            label: 'Completed',
            shortLabel: 'Completed',
            icon: Flag,
            timestamp: ride.completedAt,
          },
        ];

  // Determine the active step index within `stages`
  const riderOffset = perspective === 'rider' ? 1 : 0;
  let activeIndex = 0;

  switch (ride.status) {
    case 'pending_admin_approval':
    case 'requested':
      activeIndex = 0;
      break;
    case 'accepted':
    case 'queued':
      activeIndex = riderOffset; // 1 for rider, 0 for driver
      break;
    case 'arrived':
      activeIndex = riderOffset + 1; // 2 for rider, 1 for driver
      break;
    case 'in_progress':
    case 'at_stop':
      activeIndex = riderOffset + 2; // 3 for rider, 2 for driver
      break;
    case 'completed':
      activeIndex = stages.length - 1;
      break;
    case 'cancelled_rider':
    case 'cancelled_driver':
      // Reflect furthest point reached before cancellation
      if (ride.startedAt) activeIndex = riderOffset + 2;
      else if (ride.arrivedAt) activeIndex = riderOffset + 1;
      else if (ride.acceptedAt) activeIndex = riderOffset;
      else activeIndex = 0;
      break;
  }

  const totalSteps = stages.length;
  const progressFraction =
    totalSteps > 1 ? Math.min(1, Math.max(0, activeIndex / (totalSteps - 1))) : 1;

  // Human-readable current stage label and contextual guidance
  const getStatusCopy = (): { title: string; detail: string } => {
    switch (ride.status) {
      case 'pending_admin_approval':
        return {
          title: 'Requested',
          detail: 'Awaiting Admin Live Chat approval for Guest Checkout',
        };
      case 'requested':
        return {
          title: 'Requested',
          detail: ride.isScheduled
            ? 'Scheduled ride confirmed — dispatches 30 min before pickup'
            : 'Matching with the next available driver',
        };
      case 'queued':
        return {
          title: 'Accepted',
          detail:
            perspective === 'driver'
              ? 'Queued as your next trip after your current dropoff'
              : 'Driver assigned — finishing current trip before heading to you',
        };
      case 'accepted':
        return {
          title: 'Accepted',
          detail:
            perspective === 'driver'
              ? 'Head to pickup and tap Arrived at Pickup upon arrival'
              : `${ride.driverName || 'Your driver'} accepted and is on the way to pickup`,
        };
      case 'arrived':
        return {
          title: 'Arriving',
          detail:
            perspective === 'driver'
              ? 'At pickup — waiting for rider to board before starting trip'
              : `${ride.driverName || 'Your driver'} has arrived at your pickup address`,
        };
      case 'at_stop': {
        const stopNum = Math.max(1, ride.currentStopIndex + 1);
        return {
          title: 'In Progress',
          detail:
            perspective === 'driver'
              ? `Waiting at Stop ${stopNum} — tap Proceed when ready to continue`
              : `Paused at Stop ${stopNum} before continuing to destination`,
        };
      }
      case 'in_progress':
        return {
          title: 'In Progress',
          detail:
            perspective === 'driver'
              ? 'Trip underway — tap Complete Dropoff when you arrive'
              : 'On the way to your destination',
        };
      case 'completed':
        return {
          title: 'Completed',
          detail:
            perspective === 'driver'
              ? 'Dropoff completed and logged to your daily earnings'
              : 'Trip completed — thank you for riding with 24/7 Rides',
        };
      case 'cancelled_rider':
        return {
          title: 'Cancelled',
          detail: 'Cancelled by rider',
        };
      case 'cancelled_driver':
        return {
          title: 'Cancelled',
          detail: 'Cancelled by driver',
        };
    }
  };

  const statusCopy = getStatusCopy();
  const currentStepNumber = activeIndex + 1;
  const percentComplete = Math.round(progressFraction * 100);

  return (
    <div
      className={`rounded-xl border ${
        isCancelled
          ? 'border-red-200 bg-red-50/50'
          : isCompleted
            ? 'border-emerald-200 bg-emerald-50/50'
            : 'border-slate-200 bg-slate-50/80'
      } ${compact ? 'px-3.5 py-3' : 'px-4 py-3.5'} space-y-3`}
      aria-label="Ride lifecycle progress"
    >
      {/* Top status summary row — clean unboxed metadata with typographic separator */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span
            className={`font-extrabold ${
              isCancelled
                ? 'text-red-800'
                : isCompleted
                  ? 'text-emerald-800'
                  : 'text-blue-800'
            }`}
          >
            {statusCopy.title}
          </span>
          <span className="text-slate-300" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-600 font-medium">{statusCopy.detail}</span>
        </div>

        <div className="font-mono text-[11px] font-semibold text-slate-500 tabular-nums whitespace-nowrap shrink-0">
          {isCancelled
            ? 'Ride Ended'
            : `Step ${currentStepNumber} of ${totalSteps}`}
        </div>
      </div>

      {/* Horizontal visual step track */}
      <div
        className="relative"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={isCancelled ? 0 : percentComplete}
        aria-valuetext={`${statusCopy.title} — ${statusCopy.detail}`}
      >
        {/* Background rail & filled progress bar aligned with node centers */}
        <div
          className="absolute top-3.5 left-4 right-4 h-0.5 bg-slate-200 overflow-hidden rounded-full"
          aria-hidden="true"
        >
          <div
            className={`h-full w-full origin-left transition-transform duration-200 ease-out ${
              isCancelled
                ? 'bg-red-400'
                : isCompleted
                  ? 'bg-emerald-600'
                  : 'bg-blue-700'
            }`}
            style={{ transform: `scaleX(${progressFraction})` }}
          />
        </div>

        <ol
          className="relative grid gap-1"
          style={{
            gridTemplateColumns: `repeat(${totalSteps}, minmax(0, 1fr))`,
          }}
        >
          {stages.map((stage, idx) => {
            const Icon = stage.icon;
            const isPast = !isCancelled && (isCompleted ? true : idx < activeIndex);
            const isCurrent = !isCancelled && !isCompleted && idx === activeIndex;
            const isCancelledAt = isCancelled && idx === activeIndex;
            const timeStr =
              !compact && (isPast || isCurrent || isCancelledAt)
                ? formatStepTime(stage.timestamp)
                : null;

            return (
              <li
                key={stage.key}
                className="flex flex-col items-center text-center min-w-0"
                aria-current={isCurrent ? 'step' : undefined}
              >
                <div
                  className={`relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 transition-colors duration-200 ${
                    isCancelledAt
                      ? 'border-red-600 bg-red-600 text-white'
                      : isPast
                        ? isCompleted
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-blue-700 bg-blue-700 text-white'
                        : isCurrent
                          ? 'border-blue-700 bg-white text-blue-700 ring-4 ring-blue-100'
                          : 'border-slate-300 bg-white text-slate-400'
                  }`}
                >
                  {isCancelledAt ? (
                    <XCircle className="h-3.5 w-3.5" />
                  ) : isPast ? (
                    <Check className="h-3.5 w-3.5 stroke-[3]" />
                  ) : (
                    <Icon className="h-3.5 w-3.5" />
                  )}
                </div>

                <span
                  className={`mt-1.5 text-[11px] leading-tight whitespace-nowrap truncate max-w-full px-0.5 ${
                    isCancelledAt
                      ? 'font-bold text-red-800'
                      : isCurrent
                        ? 'font-extrabold text-blue-900'
                        : isPast
                          ? isCompleted
                            ? 'font-bold text-emerald-900'
                            : 'font-semibold text-slate-800'
                          : 'font-medium text-slate-500'
                  }`}
                >
                  {stage.shortLabel}
                </span>

                {timeStr && (
                  <span className="mt-0.5 font-mono text-[10px] text-slate-500 tabular-nums whitespace-nowrap">
                    {timeStr}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
};
