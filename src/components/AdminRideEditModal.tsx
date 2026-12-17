import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Calendar,
  Car,
  CheckCircle2,
  Lock,
  MapPin,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { DriverProfile, RideRecord, RideStatus, RideStop } from '../shared/types';
import { getSessionRequestHeaders } from '../utils/sessionHeaders';
import { geocodeStreetAndZip } from '../utils/phoneGps';

interface AdminRideEditModalProps {
  ride: RideRecord | null;
  drivers: DriverProfile[];
  authToken: string;
  onClose: () => void;
  onSaved: (updatedRide: RideRecord, action: 'edited' | 'cancelled_no_charge') => Promise<void>;
}

function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

interface EditableStopDraft {
  id?: string;
  address: string;
}

export const AdminRideEditModal: React.FC<AdminRideEditModalProps> = ({
  ride,
  drivers,
  authToken,
  onClose,
  onSaved,
}) => {
  const [pickupAddress, setPickupAddress] = useState('');
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [assignedDriverId, setAssignedDriverId] = useState('');
  const [rideStatus, setRideStatus] = useState<RideStatus>('requested');
  const [needsCarSeat, setNeedsCarSeat] = useState(false);
  const [upcomingStops, setUpcomingStops] = useState<EditableStopDraft[]>([]);
  const [adminNote, setAdminNote] = useState('');

  const [cancelReason, setCancelReason] = useState('');
  const [confirmCancelStep, setConfirmCancelStep] = useState(false);

  const [busyAction, setBusyAction] = useState<'save' | 'cancel' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const lockedStopsCount = useMemo(() => {
    if (!ride) return 0;
    return ride.currentStopIndex >= 0 ? Math.min(ride.currentStopIndex + 1, ride.stops.length) : 0;
  }, [ride]);

  const lockedStops: RideStop[] = useMemo(() => {
    if (!ride) return [];
    return ride.stops.slice(0, lockedStopsCount);
  }, [ride, lockedStopsCount]);

  const eligibleDrivers = useMemo(
    () =>
      drivers.filter(
        (d) =>
          d.isApproved &&
          d.employmentStatus !== 'terminated' &&
          d.employmentStatus !== 'suspended'
      ),
    [drivers]
  );

  // Sync draft state ONLY when opening a different ride (never overwrites Admin typing during live SSE refreshes)
  useEffect(() => {
    if (!ride) return;
    setPickupAddress(ride.pickupAddress || '');
    setDropoffAddress(ride.dropoffAddress || '');
    setScheduledLocal(ride.scheduledFor ? toDatetimeLocalValue(ride.scheduledFor) : '');
    setAssignedDriverId(ride.driverId || '');
    setRideStatus(ride.status);
    setNeedsCarSeat(Boolean(ride.needsCarSeat));
    const lockedCount =
      ride.currentStopIndex >= 0 ? Math.min(ride.currentStopIndex + 1, ride.stops.length) : 0;
    setUpcomingStops(
      ride.stops.slice(lockedCount).map((s) => ({
        id: s.id,
        address: s.address,
      }))
    );
    setAdminNote('');
    setCancelReason('');
    setConfirmCancelStep(false);
    setBusyAction(null);
    setErrorMsg(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ride?.id]);

  if (!ride) return null;

  const isInMotion = ride.status === 'in_progress' || ride.status === 'at_stop';
  const maxUpcomingStops = Math.max(0, 6 - lockedStops.length);

  const handleAddStop = () => {
    if (upcomingStops.length >= maxUpcomingStops) return;
    setUpcomingStops((prev) => [...prev, { address: '' }]);
  };

  const handleUpdateStop = (idx: number, val: string) => {
    setUpcomingStops((prev) => prev.map((s, i) => (i === idx ? { ...s, address: val } : s)));
  };

  const handleRemoveStop = (idx: number) => {
    setUpcomingStops((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSaveChanges = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedPickup = pickupAddress.trim();
    const trimmedDropoff = dropoffAddress.trim();
    if (!trimmedPickup) {
      setErrorMsg('Please enter a pickup address.');
      return;
    }
    if (!trimmedDropoff) {
      setErrorMsg('Please enter a destination address.');
      return;
    }

    let scheduledIso: string | undefined;
    if (ride.isScheduled) {
      if (!scheduledLocal.trim()) {
        setErrorMsg('Please select a scheduled pickup date and time.');
        return;
      }
      const parsed = new Date(scheduledLocal);
      if (Number.isNaN(parsed.getTime())) {
        setErrorMsg('Please enter a valid scheduled pickup date and time.');
        return;
      }
      scheduledIso = parsed.toISOString();
    } else if (scheduledLocal.trim()) {
      const parsed = new Date(scheduledLocal);
      if (Number.isNaN(parsed.getTime())) {
        setErrorMsg('Please enter a valid scheduled pickup date and time.');
        return;
      }
      scheduledIso = parsed.toISOString();
    }

    setBusyAction('save');
    try {
      const extractZip = (addr: string) => {
        const m = addr.match(/\b(\d{5})\b/);
        return m ? m[1] : undefined;
      };

      let pickupCoords: { lat: number; lng: number } | null = null;
      if (trimmedPickup !== ride.pickupAddress) {
        const geo = await geocodeStreetAndZip(trimmedPickup, extractZip(trimmedPickup)).catch(
          () => null
        );
        if (geo) pickupCoords = { lat: geo.lat, lng: geo.lng };
      }

      let dropoffCoords: { lat: number; lng: number } | null = null;
      if (trimmedDropoff !== ride.dropoffAddress) {
        const geo = await geocodeStreetAndZip(trimmedDropoff, extractZip(trimmedDropoff)).catch(
          () => null
        );
        if (geo) dropoffCoords = { lat: geo.lat, lng: geo.lng };
      }

      const cleanStops = upcomingStops
        .map((s) => ({ id: s.id, address: s.address.trim() }))
        .filter((s) => Boolean(s.address));
      const geocodedStops = await Promise.all(
        cleanStops.map(async (s) => {
          const existingStop = s.id ? ride.stops.find((rs) => rs.id === s.id) : undefined;
          if (existingStop && existingStop.address === s.address) {
            return { id: s.id, address: s.address, lat: existingStop.lat, lng: existingStop.lng };
          }
          const geo = await geocodeStreetAndZip(s.address, extractZip(s.address)).catch(
            () => null
          );
          return geo
            ? { id: s.id, address: s.address, lat: geo.lat, lng: geo.lng }
            : { id: s.id, address: s.address };
        })
      );

      const payload: Record<string, unknown> = {
        pickupAddress: trimmedPickup,
        dropoffAddress: trimmedDropoff,
        needsCarSeat,
        stops: geocodedStops,
        adminNote: adminNote.trim(),
      };
      if (pickupCoords) {
        payload.pickupLat = pickupCoords.lat;
        payload.pickupLng = pickupCoords.lng;
      }
      if (dropoffCoords) {
        payload.dropoffLat = dropoffCoords.lat;
        payload.dropoffLng = dropoffCoords.lng;
      }
      if (scheduledIso) {
        payload.scheduledFor = scheduledIso;
      }
      if (!isInMotion) {
        payload.assignedDriverId = assignedDriverId;
      }
      if (rideStatus !== ride.status) {
        payload.status = rideStatus;
      }

      const res = await fetch(`/api/admin/rides/${encodeURIComponent(ride.id)}/edit`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        }),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ride) {
        setErrorMsg(data?.error || 'Unable to save ride changes.');
        return;
      }
      await onSaved(data.ride as RideRecord, 'edited');
    } catch {
      setErrorMsg('Network error while saving ride changes.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelNoCharge = async () => {
    setErrorMsg(null);
    setBusyAction('cancel');
    try {
      const res = await fetch(`/api/admin/rides/${encodeURIComponent(ride.id)}/cancel-no-charge`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        }),
        body: JSON.stringify({
          reason: cancelReason.trim() || 'Customer requested cancellation (No Charge)',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ride) {
        setErrorMsg(data?.error || 'Unable to cancel this ride.');
        return;
      }
      await onSaved(data.ride as RideRecord, 'cancelled_no_charge');
    } catch {
      setErrorMsg('Network error while cancelling ride.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-ride-edit-title"
    >
      <div className="my-auto w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide ${
                  ride.isScheduled ? 'bg-blue-600 text-white' : 'bg-emerald-600 text-white'
                }`}
              >
                {ride.isScheduled ? 'Scheduled Ride' : 'Current Ride'}
              </span>
              <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-[11px] uppercase text-slate-200">
                {ride.status.replace(/_/g, ' ')}
              </span>
            </div>
            <h2 id="admin-ride-edit-title" className="text-base font-extrabold">
              Edit Ride Request — {ride.riderName}
            </h2>
            <p className="text-xs text-slate-300">
              {ride.riderPhone ? `Phone: ${ride.riderPhone} · ` : ''}
              Changes apply permanently ONLY when you click Save Changes.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busyAction !== null}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer disabled:opacity-40"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[82vh] overflow-y-auto p-5 space-y-5">
          {errorMsg && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-900 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          {/* Read-Only Payment Lock Notice */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <Lock className="h-4 w-4 text-slate-600 mt-0.5 shrink-0" />
              <div className="text-xs">
                <div className="font-extrabold text-slate-900">
                  Payment Information Locked (Read-Only)
                </div>
                <div className="text-slate-600">
                  Method:{' '}
                  <span className="font-bold text-slate-900 uppercase">
                    {ride.paymentMethod}
                    {ride.cardLast4 ? ` •••• ${ride.cardLast4}` : ''}
                  </span>{' '}
                  · Current Quoted Fare:{' '}
                  <span className="font-mono font-bold text-emerald-700">
                    ${ride.totalFare.toFixed(2)}
                  </span>
                  {ride.tipAmount > 0 ? ` (incl. $${ride.tipAmount.toFixed(2)} tip)` : ''}
                </div>
              </div>
            </div>
            <span className="text-[11px] font-semibold text-slate-500">
              Payment details cannot be modified by Admins
            </span>
          </div>

          {/* Ride Details Form */}
          <form onSubmit={handleSaveChanges} className="space-y-4">
            <div className="grid grid-cols-1 gap-3.5">
              <div>
                <label className="block text-xs font-extrabold text-slate-800 mb-1">
                  <MapPin className="inline h-3.5 w-3.5 text-emerald-600 mr-1" />
                  Pickup Address
                </label>
                <input
                  type="text"
                  value={pickupAddress}
                  onChange={(e) => setPickupAddress(e.target.value)}
                  maxLength={240}
                  required
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  placeholder="Enter pickup street address..."
                />
              </div>

              <div>
                <label className="block text-xs font-extrabold text-slate-800 mb-1">
                  <MapPin className="inline h-3.5 w-3.5 text-blue-700 mr-1" />
                  Dropoff / Destination Address
                </label>
                <input
                  type="text"
                  value={dropoffAddress}
                  onChange={(e) => setDropoffAddress(e.target.value)}
                  maxLength={240}
                  required
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  placeholder="Enter destination street address..."
                />
              </div>

              <div>
                <label className="block text-xs font-extrabold text-slate-800 mb-1">
                  <Calendar className="inline h-3.5 w-3.5 text-blue-700 mr-1" />
                  {ride.isScheduled
                    ? 'Scheduled Pickup Date & Time *'
                    : 'Scheduled Pickup Date & Time (Optional — set to reschedule)'}
                </label>
                <input
                  type="datetime-local"
                  value={scheduledLocal}
                  onChange={(e) => setScheduledLocal(e.target.value)}
                  required={ride.isScheduled}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                {ride.isScheduled && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Changing the scheduled pickup time automatically updates the 2-hour driver
                    reminder and 15-minute first-priority redispatch schedule.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-extrabold text-slate-800 mb-1">
                    <Car className="inline h-3.5 w-3.5 text-slate-700 mr-1" />
                    Assigned Driver
                  </label>
                  <select
                    value={assignedDriverId}
                    onChange={(e) => setAssignedDriverId(e.target.value)}
                    disabled={isInMotion}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    <option value="">Unassigned — Open First-Priority Queue</option>
                    {eligibleDrivers.map((d) => (
                      <option key={d.userId} value={d.userId}>
                        {d.name} ({d.status.replace(/_/g, ' ')})
                      </option>
                    ))}
                  </select>
                  {isInMotion && (
                    <p className="mt-1 text-[11px] text-amber-800 font-semibold">
                      Driver cannot be reassigned while trip is in progress.
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-extrabold text-slate-800 mb-1">
                    Ride Status
                  </label>
                  <select
                    value={rideStatus}
                    onChange={(e) => setRideStatus(e.target.value as RideStatus)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="requested">Requested (Open Dispatch)</option>
                    <option value="accepted">Accepted (En Route)</option>
                    <option value="queued">Queued</option>
                    <option value="arrived">Arrived at Pickup</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                  </select>
                </div>
              </div>

              {/* Stops Editor */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800">
                    Extra Stops ({lockedStops.length + upcomingStops.length}/6)
                  </span>
                  {upcomingStops.length < maxUpcomingStops && (
                    <button
                      type="button"
                      onClick={handleAddStop}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-bold text-blue-800 hover:bg-blue-50 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      Add Stop
                    </button>
                  )}
                </div>

                {lockedStops.map((st, idx) => (
                  <div
                    key={st.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-950"
                  >
                    <span className="flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      Stop {idx + 1} (Visited): {st.address}
                    </span>
                  </div>
                ))}

                {upcomingStops.length === 0 && lockedStops.length === 0 && (
                  <p className="text-[11px] text-slate-500">No extra stops on this ride.</p>
                )}

                {upcomingStops.map((st, idx) => (
                  <div key={st.id || `new-${idx}`} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={st.address}
                      onChange={(e) => handleUpdateStop(idx, e.target.value)}
                      maxLength={240}
                      placeholder={`Stop ${lockedStops.length + idx + 1} address...`}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveStop(idx)}
                      className="rounded-lg border border-red-200 bg-white p-1.5 text-red-700 hover:bg-red-50 cursor-pointer"
                      aria-label="Remove stop"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={needsCarSeat}
                  onChange={(e) => setNeedsCarSeat(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                Child Car Seat Needed
              </label>

              <div>
                <label className="block text-xs font-extrabold text-slate-800 mb-1">
                  Admin Change Note (Optional — Saved to Permanent Audit Log)
                </label>
                <input
                  type="text"
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  maxLength={240}
                  placeholder="e.g. Rider called to adjust pickup address / pickup time..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Save / Close Buttons */}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={onClose}
                disabled={busyAction !== null}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
              >
                Close Without Saving
              </button>
              <button
                type="submit"
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-extrabold text-white hover:bg-blue-800 cursor-pointer disabled:opacity-40"
              >
                <Save className="h-3.5 w-3.5" />
                {busyAction === 'save' ? 'Saving Changes...' : 'Save Changes'}
              </button>
            </div>
          </form>

          {/* Cancel Without Charges ($0.00) Section */}
          <div className="rounded-xl border-2 border-red-200 bg-red-50/70 p-4 space-y-3">
            <div className="flex items-start gap-2">
              <Ban className="h-4 w-4 text-red-700 mt-0.5 shrink-0" />
              <div className="text-xs">
                <div className="font-extrabold text-red-950">
                  Cancel Ride Without Charges ($0.00) — Per Customer Request
                </div>
                <p className="text-red-900/90 mt-0.5">
                  Cancels this {ride.isScheduled ? 'scheduled' : 'current'} ride permanently at{' '}
                  <strong>$0.00 fee</strong>. No card is charged, no balance is owed, and the rider
                  or address is never blocked.
                </p>
              </div>
            </div>

            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              maxLength={240}
              placeholder="Customer request reason (e.g. Rider called to cancel trip)..."
              className="w-full rounded-xl border border-red-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
            />

            {!confirmCancelStep ? (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setConfirmCancelStep(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-400 bg-white px-4 py-2 text-xs font-extrabold text-red-800 hover:bg-red-100 cursor-pointer disabled:opacity-40"
                >
                  <Ban className="h-3.5 w-3.5" />
                  Cancel Ride — No Charge ($0.00)
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-white px-3.5 py-2.5">
                <span className="text-xs font-extrabold text-red-900">
                  Confirm permanent $0.00 cancellation for {ride.riderName}?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setConfirmCancelStep(false)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Keep Ride
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleCancelNoCharge}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-extrabold text-white hover:bg-red-800 cursor-pointer disabled:opacity-40"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    {busyAction === 'cancel' ? 'Cancelling...' : 'Confirm $0.00 Cancel'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
