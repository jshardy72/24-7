import React, { useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  DAILY_SAFETY_CHECKLIST_ITEMS,
  type DailySafetyChecklistKey,
  type DriverProfile,
} from '../shared/types';
import {
  captureDailySafetyTokenFromResponse,
  getSessionRequestHeaders,
  saveDailySafetyReceipt,
} from '../utils/sessionHeaders';

interface DailySafetyChecklistModalProps {
  driver: DriverProfile;
  businessDate: string;
  authToken: string;
  goAvailableOnSubmit?: boolean;
  darkTheme?: boolean;
  onClose: () => void;
  onCompleted: (result: { statusChangedToAvailable: boolean; completedAt: string }) => void;
}

const INITIAL_CHECKS: Record<DailySafetyChecklistKey, boolean> = {
  tiresAndBrakesOk: false,
  lightsAndSignalsOk: false,
  seatbeltsAndRestraintsOk: false,
  mirrorsAndWindshieldOk: false,
  interiorCleanAndOdorFreeOk: false,
};

export const DailySafetyChecklistModal: React.FC<DailySafetyChecklistModalProps> = ({
  driver,
  businessDate,
  authToken,
  goAvailableOnSubmit = true,
  darkTheme = false,
  onClose,
  onCompleted,
}) => {
  const [checks, setChecks] = useState<Record<DailySafetyChecklistKey, boolean>>(INITIAL_CHECKS);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const completedCount = DAILY_SAFETY_CHECKLIST_ITEMS.filter((item) => checks[item.key]).length;
  const allChecked = completedCount === DAILY_SAFETY_CHECKLIST_ITEMS.length;

  const toggleItem = (key: DailySafetyChecklistKey) => {
    setChecks((prev) => ({ ...prev, [key]: !prev[key] }));
    if (error) setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allChecked) {
      setError('Please verify and check all 5 vehicle safety & cleanliness items before going Available.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const resp = await fetch(`/api/drivers/${encodeURIComponent(driver.userId)}/safety-checklist`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        }),
        body: JSON.stringify({
          ...checks,
          notes: notes.trim() || undefined,
          goAvailable: goAvailableOnSubmit,
        }),
      });
      captureDailySafetyTokenFromResponse(resp);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Could not save daily vehicle safety checklist.');
        return;
      }
      const completedAt = String(data.checklist?.completedAt || new Date().toISOString());
      saveDailySafetyReceipt(
        typeof data.dailySafetyToken === 'string' ? data.dailySafetyToken : null,
        {
          driverId: driver.userId,
          businessDate: String(data.checklist?.businessDate || businessDate),
          completedAt,
        }
      );
      onCompleted({
        statusChangedToAvailable: Boolean(data.statusChangedToAvailable),
        completedAt,
      });
    } catch {
      setError('Network error saving daily safety checklist. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="daily-safety-checklist-title"
    >
      <div
        className={`w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-2xl border shadow-2xl ${
          darkTheme
            ? 'border-slate-700 bg-slate-900 text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        <div
          className={`flex items-start justify-between gap-3 border-b px-5 py-4 ${
            darkTheme ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'
          }`}
        >
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
              <ClipboardCheck className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="daily-safety-checklist-title"
                className="text-base font-extrabold tracking-tight"
              >
                Daily 5-Point Vehicle Inspection (Once Per Business Day)
              </h2>
              <p className={`mt-0.5 text-xs ${darkTheme ? 'text-slate-400' : 'text-slate-600'}`}>
                Required only once each business day ({businessDate}, Eastern Time) ·{' '}
                <span className="font-semibold">
                  {driver.vehicleColor} {driver.vehicleYear} {driver.vehicleMake}{' '}
                  {driver.vehicleModel} ({driver.licensePlate})
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close checklist"
            className={`rounded-lg p-1.5 cursor-pointer ${
              darkTheme
                ? 'text-slate-400 hover:bg-slate-800 hover:text-white'
                : 'text-slate-500 hover:bg-slate-200 hover:text-slate-900'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {driver.dailySafetyChecklistCompletedToday ? (
          <div className="p-5 space-y-4">
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950 space-y-1.5">
              <div className="flex items-center gap-2 font-extrabold text-emerald-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                5-Point Inspection Already Completed for Today ({businessDate})
              </div>
              <p>
                The 5-point vehicle inspection is only required <strong>once each business day</strong>.
                {driver.dailySafetyChecklistCompletedAt && (
                  <>
                    {' '}
                    Completed at{' '}
                    <span className="font-mono font-bold">
                      {new Date(driver.dailySafetyChecklistCompletedAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                    . Valid through 11:59 PM Eastern Time today — no additional inspection is needed
                    when logging back on today.
                  </>
                )}
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-xl bg-emerald-600 px-5 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className={darkTheme ? 'text-slate-300' : 'text-slate-700'}>
              Inspect your vehicle and confirm all 5 items below (valid all day for {businessDate}):
            </span>
            <span
              className={`font-mono font-extrabold ${
                allChecked
                  ? 'text-emerald-600'
                  : darkTheme
                    ? 'text-amber-400'
                    : 'text-amber-700'
              }`}
            >
              {completedCount} / {DAILY_SAFETY_CHECKLIST_ITEMS.length} Verified
            </span>
          </div>

          <div className="space-y-2.5">
            {DAILY_SAFETY_CHECKLIST_ITEMS.map((item) => {
              const isChecked = checks[item.key];
              return (
                <label
                  key={item.key}
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                    isChecked
                      ? darkTheme
                        ? 'border-emerald-500/70 bg-emerald-950/40'
                        : 'border-emerald-400 bg-emerald-50/70'
                      : darkTheme
                        ? 'border-slate-700 bg-slate-800/60 hover:border-slate-600'
                        : 'border-slate-200 bg-slate-50/50 hover:border-slate-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleItem(item.key)}
                    className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-600 cursor-pointer"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold">{item.title}</span>
                      {isChecked && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      )}
                    </div>
                    <p
                      className={`mt-0.5 text-xs ${
                        darkTheme ? 'text-slate-400' : 'text-slate-600'
                      }`}
                    >
                      {item.description}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>

          <div>
            <label
              htmlFor="safety-checklist-notes"
              className={`block text-xs font-bold mb-1 ${
                darkTheme ? 'text-slate-300' : 'text-slate-700'
              }`}
            >
              Optional Vehicle Notes (recorded in daily audit log)
            </label>
            <input
              id="safety-checklist-notes"
              type="text"
              maxLength={300}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Freshly vacuumed, windshield washer fluid topped off..."
              className={`w-full rounded-xl border px-3 py-2 text-xs ${
                darkTheme
                  ? 'border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500'
                  : 'border-slate-300 bg-white text-slate-900 placeholder:text-slate-400'
              }`}
            />
          </div>

          <div
            className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[11px] ${
              darkTheme
                ? 'border-slate-700 bg-slate-800/50 text-slate-300'
                : 'border-blue-200 bg-blue-50/70 text-blue-950'
            }`}
          >
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
            <span>
              By submitting, you certify that your vehicle meets all 5 safety and cleanliness
              standards for today&apos;s shift. This completion is logged with your driver ID,
              vehicle plate, and timestamp for compliance audit records.
            </span>
          </div>

          {error && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className={`min-h-[42px] rounded-xl border px-4 py-2 text-xs font-bold cursor-pointer ${
                darkTheme
                  ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!allChecked || submitting}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-45 cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" />
              {submitting
                ? 'Saving Inspection...'
                : goAvailableOnSubmit
                  ? 'Submit 5-Point Inspection & Go Online'
                  : 'Submit 5-Point Inspection (Valid All Business Day)'}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};
