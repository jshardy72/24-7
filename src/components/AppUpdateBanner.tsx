import React from 'react';
import { RefreshCw, ShieldCheck, Sparkles, Clock } from 'lucide-react';

interface AppUpdateBannerProps {
  roleLabel: 'Rider' | 'Driver' | 'Admin' | 'Driver & Admin';
  isOnActiveTrip: boolean;
  isApplyingUpdate: boolean;
  onRefreshNow: () => void;
  onRemindLater: () => void;
}

export const AppUpdateBanner: React.FC<AppUpdateBannerProps> = ({
  roleLabel,
  isOnActiveTrip,
  isApplyingUpdate,
  onRefreshNow,
  onRemindLater,
}) => {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-auto w-full max-w-7xl px-3 sm:px-6 pt-3"
    >
      <div
        className={`rounded-2xl border px-4 py-3 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isOnActiveTrip
            ? 'border-amber-300 bg-amber-50 text-amber-950'
            : 'border-blue-300 bg-blue-50 text-blue-950'
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
              isOnActiveTrip ? 'bg-amber-600 text-white' : 'bg-blue-700 text-white'
            }`}
          >
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-extrabold leading-snug">
              {isOnActiveTrip
                ? 'App Update Ready — Wait Until Safe / Trip Complete'
                : `New 24/7 Rides Update Available for ${roleLabel}`}
            </p>
            <p
              className={`mt-0.5 text-[11px] sm:text-xs font-medium leading-relaxed ${
                isOnActiveTrip ? 'text-amber-900' : 'text-blue-900'
              }`}
            >
              {isOnActiveTrip
                ? 'Your ride is unaffected and you stay signed in. Finish your trip or pull over safely, then refresh the window or app to apply the update.'
                : 'Your session is unaffected and you will stay signed in automatically. Refresh your window or app whenever it is safe to load the latest update.'}
            </p>
            <div className="mt-1 inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>Zero-logout update — stays signed in &amp; online</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 sm:pl-2">
          <button
            type="button"
            disabled={isApplyingUpdate}
            onClick={onRefreshNow}
            className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60 ${
              isOnActiveTrip
                ? 'bg-amber-700 hover:bg-amber-800'
                : 'bg-blue-700 hover:bg-blue-800'
            }`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isApplyingUpdate ? 'animate-spin' : ''}`} />
            <span>
              {isApplyingUpdate
                ? 'Refreshing (Staying Signed In)...'
                : isOnActiveTrip
                  ? 'Refresh When Safe'
                  : 'Refresh App Now'}
            </span>
          </button>
          {!isApplyingUpdate && (
            <button
              type="button"
              onClick={onRemindLater}
              className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold transition-colors cursor-pointer ${
                isOnActiveTrip
                  ? 'border-amber-300 bg-white text-amber-900 hover:bg-amber-100'
                  : 'border-blue-300 bg-white text-blue-900 hover:bg-blue-100'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Later</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
