import React, { useMemo, useState } from 'react';
import {
  Car,
  KeyRound,
  Lock,
  Search,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  DriverEmploymentStatus,
  DriverProfile,
  PasswordResetRequest,
  UserAccount,
} from '../shared/types';
import { matchesPhoneSearch } from '../shared/passwordPolicy';
import { isMandiAdmin } from '../shared/adminPermissions';
import { useFirebase } from '../contexts/FirebaseContext';

const EMPLOYMENT_STATUS_LABELS: Record<DriverEmploymentStatus, string> = {
  new_hire: 'New Hire',
  terminated: 'Terminated (Blocked from ALL Apps)',
  voluntary_termination: 'Voluntary Termination',
  rehireable_termination: 'Rehireable Termination',
  active: 'Active',
  suspended: 'Suspended',
  temp_driver: 'Temp Driver',
  voluntary_quit: 'Voluntary Quit',
};

interface AdminDriversPanelProps {
  drivers: DriverProfile[];
  users: UserAccount[];
  passwordResetRequests: PasswordResetRequest[];
  activeAdmin: UserAccount;
  authToken: string;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onJumpToOnboarding?: () => void;
  callAdminApi: (
    url: string,
    body: object,
    successMessage: string
  ) => Promise<{ ok: boolean; data: Record<string, unknown> }>;
  onAuthorizeDriver247Reset?: (
    accountId: string,
    accountName: string,
    accountRole: 'driver' | 'admin' | 'co_admin',
    inPersonVerified: boolean
  ) => Promise<void>;
}

type DriverFilterTab = 'all' | 'online' | 'offline';

export const AdminDriversPanel: React.FC<AdminDriversPanelProps> = ({
  drivers,
  users,
  passwordResetRequests,
  activeAdmin,
  authToken,
  onRefresh,
  onNotice,
  onError,
  onJumpToOnboarding,
  callAdminApi,
  onAuthorizeDriver247Reset,
}) => {
  const { isCloudAdminVerified, deleteCloudStaffRecord } = useFirebase();
  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState<DriverFilterTab>('all');
  const [statusDrafts, setStatusDrafts] = useState<Record<string, DriverEmploymentStatus>>({});
  const [statusReasonDrafts, setStatusReasonDrafts] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const actorIsJack =
    activeAdmin.id === 'admin-2' ||
    String(activeAdmin.name || '')
      .trim()
      .toLowerCase() === 'jack hardy';

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  const onlineCount = useMemo(
    () => drivers.filter((d) => d.status === 'available' || d.status === 'on_ride').length,
    [drivers]
  );
  const offlineCount = drivers.length - onlineCount;

  const q = search.trim().toLowerCase();
  const filteredDrivers = useMemo(() => {
    return drivers
      .filter((d) => {
        const isOnline = d.status === 'available' || d.status === 'on_ride';
        if (filterTab === 'online' && !isOnline) return false;
        if (filterTab === 'offline' && isOnline) return false;
        if (!q) return true;
        const u = userById.get(d.userId);
        const vehicleStr = [d.vehicleYear, d.vehicleColor, d.vehicleMake, d.vehicleModel]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return (
          d.name.toLowerCase().includes(q) ||
          matchesPhoneSearch(d.phone || u?.phone || '', q) ||
          (d.email || u?.email || '').toLowerCase().includes(q) ||
          vehicleStr.includes(q) ||
          (d.licensePlate || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aOn = a.status === 'available' || a.status === 'on_ride' ? 0 : 1;
        const bOn = b.status === 'available' || b.status === 'on_ride' ? 0 : 1;
        if (aOn !== bOn) return aOn - bOn;
        return a.name.localeCompare(b.name);
      });
  }, [drivers, filterTab, q, userById]);

  const pendingDriverResetsById = useMemo(() => {
    const map = new Map<string, PasswordResetRequest>();
    for (const r of passwordResetRequests) {
      if (r.status === 'pending' && (r.accountRole || 'driver') === 'driver') {
        map.set(r.driverId, r);
      }
    }
    return map;
  }, [passwordResetRequests]);

  const getDeletePermission = (
    targetId: string,
    targetName: string,
    targetRole: string
  ): { allowed: boolean; badge?: string } => {
    const normName = String(targetName || '')
      .trim()
      .toLowerCase();
    if (targetId === 'admin-2' || normName === 'jack hardy') {
      return { allowed: false, badge: 'Protected (Cannot Delete)' };
    }
    const targetIsMandi =
      targetId === 'admin-1' || isMandiAdmin({ name: targetName, role: targetRole });
    if (targetIsMandi && !actorIsJack) {
      return { allowed: false, badge: 'Jack Only' };
    }
    if (targetId === activeAdmin.id) {
      return { allowed: false, badge: 'Signed In' };
    }
    return { allowed: true };
  };

  const handleSaveEmploymentStatus = async (
    driverId: string,
    driverName: string,
    currentStatus: DriverEmploymentStatus
  ) => {
    const nextStatus = statusDrafts[driverId] || currentStatus;
    const reason = (statusReasonDrafts[driverId] || '').trim();
    if (reason.length < 3) {
      onError('Please enter a brief legal reason before saving the driver employment status.');
      return;
    }
    const res = await callAdminApi(
      `/api/admin/drivers/${encodeURIComponent(driverId)}/employment-status`,
      { employmentStatus: nextStatus, reason },
      `Updated ${driverName}'s status to ${EMPLOYMENT_STATUS_LABELS[nextStatus]}.`
    );
    if (res.ok) {
      setStatusReasonDrafts((prev) => ({ ...prev, [driverId]: '' }));
    }
  };

  const handleDeleteDriver = async (d: DriverProfile) => {
    setDeletingId(d.userId);
    try {
      const resp = await fetch(`/api/admin/staff/${encodeURIComponent(d.userId)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || `Could not delete driver account ${d.name}.`);
        return;
      }
      if (isCloudAdminVerified) {
        await deleteCloudStaffRecord(d.userId);
      }
      setConfirmDeleteId(null);
      await onRefresh();
      onNotice(`Deleted Driver user: ${d.name}.`);
    } catch {
      onError(`Network error deleting driver account ${d.name}.`);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
      {/* Header & Filter Bar */}
      <div className="border-b border-slate-200 bg-slate-50 px-5 py-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <Car className="h-5 w-5 text-blue-700" />
              Drivers ({drivers.length})
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              All sub-contractor drivers (online &amp; offline), dispatch approval, compliance
              records, and 4-option employment status.
            </p>
          </div>
          {onJumpToOnboarding && (
            <button
              type="button"
              onClick={onJumpToOnboarding}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Add Driver in Onboarding
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: `All Drivers (${drivers.length})` },
              { id: 'online', label: `Online (${onlineCount})` },
              { id: 'offline', label: `Offline (${offlineCount})` },
            ] as Array<{ id: DriverFilterTab; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilterTab(f.id)}
              className={`rounded-xl border-2 px-4 py-1.5 text-xs font-extrabold transition-colors cursor-pointer ${
                filterTab === f.id
                  ? 'border-blue-700 bg-blue-700 text-white'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search drivers by name, telephone # (dashes optional), email, vehicle, or plate..."
            className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
          />
        </div>
      </div>

      {/* Drivers List */}
      <div className="divide-y divide-slate-200 text-xs">
        {filteredDrivers.length === 0 ? (
          <div className="p-8 text-center text-slate-500">
            {drivers.length === 0
              ? 'No drivers onboarded yet.'
              : 'No drivers match your search or filter.'}
          </div>
        ) : (
          filteredDrivers.map((d) => {
            const u = userById.get(d.userId);
            const currentEmpStatus: DriverEmploymentStatus = d.employmentStatus || 'new_hire';
            const selectedEmpStatus = statusDrafts[d.userId] || currentEmpStatus;
            const legalReasonVal = statusReasonDrafts[d.userId] || '';
            const isOnline = d.status === 'available' || d.status === 'on_ride';
            const vehicleSummary = [d.vehicleYear, d.vehicleColor, d.vehicleMake, d.vehicleModel]
              .filter(Boolean)
              .join(' ');
            const perm = getDeletePermission(d.userId, d.name, u?.role || 'driver');
            const isConfirmingDelete = confirmDeleteId === d.userId;
            const isDeleting = deletingId === d.userId;
            const pendingReset = pendingDriverResetsById.get(d.userId);

            return (
              <div
                key={d.userId}
                className={`p-5 space-y-3 ${d.blockedFromAllApps ? 'bg-red-50/40' : 'bg-white'}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-slate-900">
                      <span>{d.name}</span>
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-bold ${
                          isOnline ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            isOnline ? 'bg-emerald-500' : 'bg-slate-400'
                          }`}
                        />
                        {d.status.replace(/_/g, ' ').toUpperCase()}
                      </span>
                      <span
                        className={
                          d.blockedFromAllApps
                            ? 'text-xs text-red-700 font-extrabold'
                            : d.isApproved
                              ? 'text-xs text-emerald-700 font-bold'
                              : 'text-xs text-amber-700 font-bold'
                        }
                      >
                        ·{' '}
                        {d.blockedFromAllApps
                          ? 'TERMINATED — BLOCKED FROM ALL APPS'
                          : EMPLOYMENT_STATUS_LABELS[currentEmpStatus]}
                      </span>
                    </div>

                    <div className="font-mono text-[11px] text-slate-600 tabular-nums">
                      {d.phone || u?.phone || '—'} · {d.email || u?.email || 'No email'}
                      {vehicleSummary ? ` · ${vehicleSummary}` : ''}
                      {d.licensePlate ? ` (${d.licensePlate})` : ''}
                    </div>

                    <div className="text-[11px] text-slate-700">
                      <span className="font-bold text-blue-800">Admin-Only Records:</span> DL #:{' '}
                      <strong className="font-mono">{d.driverLicenseNumber || 'On File'}</strong> (
                      {d.licenseDocStatus} · exp {d.licenseExpiry || '—'}) · Ins:{' '}
                      <strong>{d.insuranceDocStatus}</strong> ({d.insuranceExpiry || '—'}) · Reg:{' '}
                      <strong>{d.registrationDocStatus}</strong> ({d.registrationExpiry || '—'})
                    </div>

                    {d.employmentStatusReason && (
                      <div className="text-[11px] text-slate-600">
                        Last Legal Reason: <strong>{d.employmentStatusReason}</strong>
                        {d.employmentStatusUpdatedBy ? ` (${d.employmentStatusUpdatedBy})` : ''}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void callAdminApi(
                          `/api/admin/drivers/${encodeURIComponent(d.userId)}/approval`,
                          { approved: !d.isApproved },
                          !d.isApproved
                            ? `Approved ${d.name} to drive for 24/7 Rides.`
                            : `Suspended ${d.name}'s dispatch approval.`
                        )
                      }
                      disabled={Boolean(d.blockedFromAllApps)}
                      className={`rounded-lg px-3 py-1.5 font-bold cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                        d.isApproved
                          ? 'border border-red-300 bg-red-50 text-red-800 hover:bg-red-100'
                          : 'bg-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {d.isApproved ? 'Suspend Dispatch' : 'Approve Driver'}
                    </button>

                    {!perm.allowed ? (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-[11px] font-bold text-slate-600">
                        <Lock className="h-3 w-3" />
                        {perm.badge}
                      </span>
                    ) : isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteDriver(d)}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(d.userId)}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        Delete Driver
                      </button>
                    )}
                  </div>
                </div>

                {/* Pending Driver Password Reset Banner (only if this driver requested one) */}
                {pendingReset && onAuthorizeDriver247Reset && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5">
                    <div className="text-[11px] font-semibold text-amber-950">
                      <KeyRound className="inline h-3.5 w-3.5 mr-1 text-amber-700" />
                      Pending Password Reset Request from Login Screen (
                      {new Date(pendingReset.createdAt).toLocaleString()})
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void onAuthorizeDriver247Reset(d.userId, d.name, 'driver', true)
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      Authorize Reset → Driver247
                    </button>
                  </div>
                )}

                {/* 4-Option Employment Status Dropdown + Mandatory Legal Reason */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedEmpStatus}
                      onChange={(e) =>
                        setStatusDrafts((prev) => ({
                          ...prev,
                          [d.userId]: e.target.value as DriverEmploymentStatus,
                        }))
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900"
                    >
                      <option value="new_hire">New Hire</option>
                      <option value="terminated">Terminated (Blocks ALL Apps)</option>
                      <option value="voluntary_termination">
                        Voluntary Termination (Not Blocked)
                      </option>
                      <option value="rehireable_termination">
                        Rehireable Termination (Not Blocked)
                      </option>
                    </select>
                    <input
                      type="text"
                      value={legalReasonVal}
                      onChange={(e) =>
                        setStatusReasonDrafts((prev) => ({
                          ...prev,
                          [d.userId]: e.target.value,
                        }))
                      }
                      placeholder="Mandatory legal reason for status / access change..."
                      className="flex-1 min-w-[180px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={legalReasonVal.trim().length < 3}
                      onClick={() =>
                        void handleSaveEmploymentStatus(d.userId, d.name, currentEmpStatus)
                      }
                      className="rounded-lg bg-slate-900 px-3 py-1.5 font-bold text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      Save Status
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
