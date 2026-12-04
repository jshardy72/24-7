import React, { useMemo, useState } from 'react';
import {
  KeyRound,
  Lock,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  DriverProfile,
  PasswordResetRequest,
  UserAccount,
} from '../shared/types';
import { matchesPhoneSearch } from '../shared/passwordPolicy';
import {
  getAdminPermissionSummary,
  isFullAdminAccount,
  isLimitedChatRefundAdmin,
  isMandiAdmin,
} from '../shared/adminPermissions';
import { useFirebase } from '../contexts/FirebaseContext';

interface AdminAdminsPanelProps {
  users: UserAccount[];
  drivers: DriverProfile[];
  onlineAdmins: Array<{ id: string; name: string; isOnline: boolean }>;
  passwordResetRequests: PasswordResetRequest[];
  activeAdmin: UserAccount;
  authToken: string;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onJumpToOnboarding?: () => void;
  onAuthorizeDriver247Reset?: (
    accountId: string,
    accountName: string,
    accountRole: 'driver' | 'admin' | 'co_admin',
    inPersonVerified: boolean
  ) => Promise<void>;
}

export const AdminAdminsPanel: React.FC<AdminAdminsPanelProps> = ({
  users,
  drivers,
  onlineAdmins,
  passwordResetRequests,
  activeAdmin,
  authToken,
  onRefresh,
  onNotice,
  onError,
  onJumpToOnboarding,
  onAuthorizeDriver247Reset,
}) => {
  const { isCloudAdminVerified, deleteCloudStaffRecord } = useFirebase();
  const [search, setSearch] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const actorIsJack =
    activeAdmin.id === 'admin-2' ||
    String(activeAdmin.name || '')
      .trim()
      .toLowerCase() === 'jack hardy';

  const onlineById = useMemo(
    () => new Map(onlineAdmins.map((o) => [o.id, o.isOnline])),
    [onlineAdmins]
  );
  const driverById = useMemo(
    () => new Map(drivers.map((d) => [d.userId, d])),
    [drivers]
  );

  const allAdmins = useMemo(() => {
    return users
      .filter((u) => u.role === 'admin' || u.role === 'co_admin')
      .sort((a, b) => {
        if (a.id === 'admin-2') return -1;
        if (b.id === 'admin-2') return 1;
        const aFull = isFullAdminAccount(a) ? 0 : 1;
        const bFull = isFullAdminAccount(b) ? 0 : 1;
        if (aFull !== bFull) return aFull - bFull;
        return a.name.localeCompare(b.name);
      });
  }, [users]);

  const q = search.trim().toLowerCase();
  const filteredAdmins = useMemo(() => {
    if (!q) return allAdmins;
    return allAdmins.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        matchesPhoneSearch(u.phone, q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.adminTitle || '').toLowerCase().includes(q)
    );
  }, [allAdmins, q]);

  const pendingAdminResets = useMemo(
    () =>
      passwordResetRequests.filter(
        (r) =>
          r.status === 'pending' &&
          (r.accountRole === 'admin' || r.accountRole === 'co_admin')
      ),
    [passwordResetRequests]
  );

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

  const handleDeleteAdmin = async (adm: UserAccount) => {
    setDeletingId(adm.id);
    try {
      const resp = await fetch(`/api/admin/staff/${encodeURIComponent(adm.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || `Could not delete admin account ${adm.name}.`);
        return;
      }
      if (isCloudAdminVerified) {
        await deleteCloudStaffRecord(adm.id);
      }
      setConfirmDeleteId(null);
      await onRefresh();
      onNotice(`Deleted Admin user: ${adm.name}.`);
    } catch {
      onError(`Network error deleting admin account ${adm.name}.`);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Search */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-blue-700" />
                Admins ({allAdmins.length})
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                All Admin &amp; Co-Admin accounts. Jack Hardy can never be deleted manually; Mandi
                Bonnette can only be deleted by Jack.
              </p>
            </div>
            {onJumpToOnboarding && (
              <button
                type="button"
                onClick={onJumpToOnboarding}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Add Admin in Onboarding
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search admins by name, telephone # (dashes optional), email, or title..."
              className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Admins Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Admin Name</th>
                <th className="px-4 py-3 font-semibold">Login Phone</th>
                <th className="px-4 py-3 font-semibold">Email</th>
                <th className="px-4 py-3 font-semibold">Access Level</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredAdmins.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    No admin accounts match your search.
                  </td>
                </tr>
              ) : (
                filteredAdmins.map((adm) => {
                  const limited = isLimitedChatRefundAdmin(adm);
                  const full = isFullAdminAccount(adm);
                  const chatOnline = Boolean(onlineById.get(adm.id));
                  const linkedDriver = driverById.get(adm.id);
                  const perm = getDeletePermission(adm.id, adm.name, adm.role);
                  const isConfirming = confirmDeleteId === adm.id;
                  const isBusy = deletingId === adm.id;

                  return (
                    <tr key={adm.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-bold text-slate-900">
                        <div className="flex items-center gap-1.5">
                          <span>{adm.name}</span>
                          {adm.id === activeAdmin.id && (
                            <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-extrabold text-blue-800">
                              YOU
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-normal text-slate-500">
                          {adm.adminTitle || (full ? 'Full Admin' : 'Admin')}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-slate-800 tabular-nums">
                        {adm.phone || '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{adm.email || '—'}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-extrabold ${
                            limited
                              ? 'bg-amber-100 text-amber-900 border border-amber-300'
                              : 'bg-blue-100 text-blue-900 border border-blue-300'
                          }`}
                        >
                          {getAdminPermissionSummary(adm)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 font-bold ${
                              chatOnline ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${
                                chatOnline ? 'bg-emerald-500' : 'bg-slate-400'
                              }`}
                            />
                            {chatOnline ? 'Online' : 'Offline'}
                          </span>
                          {linkedDriver && (
                            <span className="text-[11px] text-slate-500">
                              · Driver {linkedDriver.status.replace(/_/g, ' ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {!perm.allowed ? (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-[11px] font-bold text-slate-600">
                            <Lock className="h-3 w-3" />
                            {perm.badge}
                          </span>
                        ) : isConfirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteAdmin(adm)}
                              className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              {isBusy ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(adm.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-[11px] font-extrabold text-red-700 hover:bg-red-100 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                            Delete Admin
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pending Admin Password Reset Requests (only shown when pending) */}
      {pendingAdminResets.length > 0 && onAuthorizeDriver247Reset && (
        <div className="rounded-2xl border border-amber-200 bg-white overflow-hidden">
          <div className="border-b border-amber-200 bg-amber-50/70 px-5 py-3.5">
            <h3 className="text-sm font-extrabold text-amber-950 flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-amber-700" />
              Pending Admin Password Reset Requests ({pendingAdminResets.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {pendingAdminResets.map((req) => (
              <div
                key={req.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
              >
                <div>
                  <div className="font-bold text-slate-900">
                    {req.driverName}{' '}
                    <span className="font-mono font-normal text-slate-500">
                      · {req.driverPhone}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {req.reason || 'Login-screen password reset requested'} ·{' '}
                    {new Date(req.createdAt).toLocaleString()}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void onAuthorizeDriver247Reset(
                      req.driverId,
                      req.driverName,
                      req.accountRole === 'co_admin' ? 'co_admin' : 'admin',
                      true
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Authorize Reset → Driver247
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
