import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  Crown,
  KeyRound,
  Lock,
  MapPin,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  UserCheck,
} from 'lucide-react';
import type { BlockedAddress, UserAccount } from '../shared/types';
import { matchesPhoneSearch } from '../shared/passwordPolicy';
import { useFirebase } from '../contexts/FirebaseContext';

type RiderListTab = 'all' | 'current' | 'discounts' | 'blocked';

interface AdminRiderProfilesPanelProps {
  riders: UserAccount[];
  blockedAddresses: BlockedAddress[];
  authToken: string;
  activeAdminId: string;
  canManageSensitiveActions?: boolean;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onRefresh: () => Promise<void>;
  callAdminApi: (
    url: string,
    body: object,
    successMessage: string
  ) => Promise<{ ok: boolean; data: Record<string, unknown> }>;
}

interface RiderEditDraft {
  name: string;
  phone: string;
  email: string;
  homeAddress: string;
  billingAddress: string;
  referredByName: string;
  isVip: boolean;
}

export const AdminRiderProfilesPanel: React.FC<AdminRiderProfilesPanelProps> = ({
  riders,
  blockedAddresses,
  authToken,
  canManageSensitiveActions = true,
  onNotice,
  onError,
  onRefresh,
  callAdminApi,
}) => {
  const { isCloudAdminVerified, saveCloudRiderRecord, deleteCloudRiderRecord } = useFirebase();
  const [listTab, setListTab] = useState<RiderListTab>('all');
  const [search, setSearch] = useState('');
  const [vipFilterOnly, setVipFilterOnly] = useState(false);

  // Selected customer: when non-null, ONLY this customer's information is displayed
  const [selectedRiderId, setSelectedRiderId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<RiderEditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [togglingDiscountId, setTogglingDiscountId] = useState<string | null>(null);
  const [confirmDeleteRiderId, setConfirmDeleteRiderId] = useState<string | null>(null);
  const [deletingRiderId, setDeletingRiderId] = useState<string | null>(null);

  // Block Override with Reason state (for blocked riders)
  const [showOverrideReasonBox, setShowOverrideReasonBox] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [unblockingBusy, setUnblockingBusy] = useState(false);

  // Rider Forgotten Password Reset (Verify Last 4 of Last Accepted Payment -> Send to Supervisor Chat)
  const [verifyLast4Input, setVerifyLast4Input] = useState('');
  const [cashOnlyConfirmed, setCashOnlyConfirmed] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [issuedTempPwds, setIssuedTempPwds] = useState<Record<string, string>>({});

  // Map active (uncleared) blocked pickup addresses per riderId
  const activeBlocksByRider = useMemo(() => {
    const map = new Map<string, BlockedAddress[]>();
    for (const b of blockedAddresses) {
      if (b.clearedAt) continue;
      if (b.riderId) {
        const list = map.get(b.riderId) || [];
        list.push(b);
        map.set(b.riderId, list);
      }
    }
    return map;
  }, [blockedAddresses]);

  const isRiderCurrentlyBlocked = (r: UserAccount) => {
    const addrBlocks = activeBlocksByRider.get(r.id) || [];
    return Boolean(r.isBlocked || r.isBanned || addrBlocks.length > 0);
  };

  const currentRiders = useMemo(
    () => riders.filter((r) => !isRiderCurrentlyBlocked(r)),
    [riders, activeBlocksByRider]
  );

  const blockedRiders = useMemo(
    () => riders.filter((r) => isRiderCurrentlyBlocked(r)),
    [riders, activeBlocksByRider]
  );

  const selectedRider = useMemo(
    () => (selectedRiderId ? riders.find((r) => r.id === selectedRiderId) || null : null),
    [riders, selectedRiderId]
  );

  const openCustomerRecord = (r: UserAccount) => {
    setSelectedRiderId(r.id);
    setConfirmDeleteRiderId(null);
    setShowOverrideReasonBox(false);
    setOverrideReason('');
    setVerifyLast4Input('');
    setCashOnlyConfirmed(false);
    setEditDraft({
      name: r.name || '',
      phone: r.phone || '',
      email: r.email || '',
      homeAddress: r.homeAddress || '',
      billingAddress: r.billingAddress || r.homeAddress || '',
      referredByName: r.referredByName || r.referredByEmployee || '',
      isVip: Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount),
    });
  };

  const handleSaveRiderEdit = async (e: React.FormEvent, r: UserAccount) => {
    e.preventDefault();
    if (!editDraft) return;
    setSavingEdit(true);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          name: editDraft.name.trim(),
          phone: editDraft.phone.trim(),
          email: editDraft.email.trim(),
          homeAddress: editDraft.homeAddress.trim(),
          billingAddress: editDraft.billingAddress.trim(),
          referredByName: editDraft.referredByName.trim(),
          isVip: editDraft.isVip,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || 'Could not save customer profile updates.');
        return;
      }
      if (isCloudAdminVerified) {
        await saveCloudRiderRecord({
          riderId: r.id,
          name: editDraft.name.trim(),
          phone: editDraft.phone.trim(),
          email: editDraft.email.trim(),
          homeAddress: editDraft.homeAddress.trim(),
          billingAddress: editDraft.billingAddress.trim(),
          isVip: editDraft.isVip,
          isBlocked: Boolean(r.isBlocked),
          isBanned: Boolean(r.isBanned),
          unpaidBalance: Number(r.unpaidBalance || 0),
          referredByName: editDraft.referredByName.trim(),
        });
      }
      await onRefresh();
      onNotice(
        `Saved updates for ${editDraft.name.trim()}${
          editDraft.isVip ? ' (VIP Pricing Enabled)' : ''
        }. Payment details remain locked.`
      );
    } catch {
      onError('Network error while saving customer profile.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteRiderAccount = async (r: UserAccount) => {
    setDeletingRiderId(r.id);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || `Unable to delete rider account ${r.name}.`);
        return;
      }
      if (isCloudAdminVerified) {
        await deleteCloudRiderRecord(r.id);
      }
      setConfirmDeleteRiderId(null);
      if (selectedRiderId === r.id) {
        setSelectedRiderId(null);
        setEditDraft(null);
      }
      await onRefresh();
      onNotice(`Permanently deleted rider account: ${r.name}.`);
    } catch {
      onError('Network error while deleting rider account.');
    } finally {
      setDeletingRiderId(null);
    }
  };

  const handleSettledAccountUnblock = async (r: UserAccount) => {
    setUnblockingBusy(true);
    try {
      const res = await callAdminApi(
        `/api/admin/riders/${encodeURIComponent(r.id)}/unblock`,
        { resolutionType: 'settled_account' },
        `Account settled for ${r.name}. Rider account and blocked pickup address cleared.`
      );
      if (res.ok) {
        setShowOverrideReasonBox(false);
        setOverrideReason('');
      }
    } finally {
      setUnblockingBusy(false);
    }
  };

  const handleOverrideWithReasonUnblock = async (r: UserAccount) => {
    const trimmed = overrideReason.trim();
    if (trimmed.length < 3) {
      onError('Please enter an override reason (at least 3 characters) before overriding the block.');
      return;
    }
    setUnblockingBusy(true);
    try {
      const res = await callAdminApi(
        `/api/admin/riders/${encodeURIComponent(r.id)}/unblock`,
        { resolutionType: 'override_with_reason', reason: trimmed },
        `Overrode block & pickup address block for ${r.name}. Reason logged: ${trimmed}`
      );
      if (res.ok) {
        setShowOverrideReasonBox(false);
        setOverrideReason('');
      }
    } finally {
      setUnblockingBusy(false);
    }
  };

  const handleResetRiderPassword = async (e: React.FormEvent, r: UserAccount) => {
    e.preventDefault();
    setResetBusy(true);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          verifiedLast4: verifyLast4Input.replace(/\D/g, '').slice(-4),
          cashOnlyVerified: cashOnlyConfirmed,
          sendToSupervisorChat: true,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || 'Could not reset rider password.');
        return;
      }
      if (typeof data.temporaryPassword === 'string') {
        setIssuedTempPwds((prev) => ({ ...prev, [r.id]: data.temporaryPassword }));
      }
      setVerifyLast4Input('');
      setCashOnlyConfirmed(false);
      await onRefresh();
      onNotice(
        `Verified payment and reset password for ${r.name}. Temporary password sent directly into Supervisor Chat.`
      );
    } catch {
      onError('Network error while resetting rider password.');
    } finally {
      setResetBusy(false);
    }
  };

  const discountedRiders = useMemo(
    () => riders.filter((r) => Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount)),
    [riders]
  );

  const handleQuickToggleDiscount = async (r: UserAccount) => {
    const currentlyDiscounted = Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount);
    const nextVip = !currentlyDiscounted;
    setTogglingDiscountId(r.id);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          name: r.name,
          phone: r.phone,
          email: r.email || '',
          homeAddress: r.homeAddress || '',
          billingAddress: r.billingAddress || r.homeAddress || '',
          referredByName: r.referredByName || r.referredByEmployee || '',
          isVip: nextVip,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || `Could not update discount for ${r.name}.`);
        return;
      }
      await onRefresh();
      onNotice(
        nextVip
          ? `Enabled VIP / Discount pricing for ${r.name}.`
          : `Removed VIP / Discount pricing for ${r.name}.`
      );
    } catch {
      onError(`Network error updating discount for ${r.name}.`);
    } finally {
      setTogglingDiscountId(null);
    }
  };

  const activeListSource =
    listTab === 'blocked'
      ? blockedRiders
      : listTab === 'discounts'
        ? discountedRiders
        : listTab === 'current'
          ? currentRiders
          : riders;
  const vipCount = discountedRiders.length;
  const q = search.trim().toLowerCase();
  const filteredRiders = activeListSource.filter((r) => {
    const isVip = Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount);
    if (vipFilterOnly && !isVip) return false;
    if (!q) return true;
    const blocks = activeBlocksByRider.get(r.id) || [];
    const blockHay = blocks.map((b) => `${b.address} ${b.reason}`).join(' ').toLowerCase();
    return (
      r.name.toLowerCase().includes(q) ||
      matchesPhoneSearch(r.phone, q) ||
      (r.email || '').toLowerCase().includes(q) ||
      (r.homeAddress || '').toLowerCase().includes(q) ||
      blockHay.includes(q)
    );
  });

  // =========================================================================
  // SINGLE CUSTOMER FOCUSED SCREEN (ONLY THIS CUSTOMER'S INFO SHOWS UP)
  // =========================================================================
  if (selectedRider && editDraft) {
    const r = selectedRider;
    const riderBlocks = activeBlocksByRider.get(r.id) || [];
    const riderIsBlocked = isRiderCurrentlyBlocked(r);

    return (
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedRiderId(null);
                setEditDraft(null);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to{' '}
              {listTab === 'blocked'
                ? 'Blocked Riders'
                : listTab === 'discounts'
                  ? 'Rider Discounts'
                  : listTab === 'current'
                    ? 'Riders Current'
                    : 'All Riders'}
            </button>
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <span>{r.name}</span>
                {editDraft.isVip && (
                  <span className="inline-flex items-center gap-1 text-xs font-extrabold text-amber-800">
                    <Crown className="h-4 w-4 text-amber-600" />
                    VIP
                  </span>
                )}
                {riderIsBlocked && (
                  <span className="text-xs font-extrabold text-red-700">· BLOCKED</span>
                )}
              </h3>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {r.phone} · {r.email || 'No email'}
                {r.unpaidBalance > 0 ? ` · Balance Owed: $${r.unpaidBalance.toFixed(2)}` : ''}
              </p>
            </div>
          </div>
        </div>

        {/* Single Customer Editable Profile, Masked Card, VIP Pricing Checkbox, Blocked Pickup Address & Reasons, and Action Buttons BELOW */}
        <form onSubmit={(e) => handleSaveRiderEdit(e, r)} className="p-5 space-y-6 text-xs">
          {/* VIP PRICING CHECK BOX */}
          <label
            className={`flex items-start gap-3 rounded-xl border-2 p-4 cursor-pointer select-none transition-colors ${
              editDraft.isVip
                ? 'border-amber-500 bg-amber-50/70'
                : 'border-slate-300 bg-white hover:bg-slate-50'
            }`}
          >
            <input
              type="checkbox"
              checked={editDraft.isVip}
              onChange={(e) => setEditDraft({ ...editDraft, isVip: e.target.checked })}
              className="mt-0.5 h-5 w-5 accent-amber-600 cursor-pointer"
            />
            <div>
              <div className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                <Crown
                  className={`h-4 w-4 ${editDraft.isVip ? 'text-amber-600' : 'text-slate-400'}`}
                />
                VIP Pricing (100% Paid to Driver · Charity &amp; Community)
              </div>
              <p className="mt-0.5 text-xs text-slate-600">
                Applies $10.00 flat rate for the first 30 miles (50% after 30 miles). ALL VIP rides
                pay 100% to the driver to offset gas; the company assumes all booking ($3.50) and
                credit card fees as a charity &amp; community contribution. Click{' '}
                <strong>SAVE</strong> below to update the database.
              </p>
            </div>
          </label>

          {/* Customer Contact & Address Fields */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={editDraft.name}
                onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Telephone # *</label>
              <input
                type="tel"
                inputMode="tel"
                required
                value={editDraft.phone}
                onChange={(e) => setEditDraft({ ...editDraft, phone: e.target.value })}
                placeholder="e.g. 4195550112 (no dashes needed)"
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Email Address *</label>
              <input
                type="email"
                required
                value={editDraft.email}
                onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Home / Pickup Address</label>
              <input
                type="text"
                value={editDraft.homeAddress}
                onChange={(e) => setEditDraft({ ...editDraft, homeAddress: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Billing Address</label>
              <input
                type="text"
                value={editDraft.billingAddress}
                onChange={(e) => setEditDraft({ ...editDraft, billingAddress: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Referred By (Optional)</label>
              <input
                type="text"
                value={editDraft.referredByName}
                onChange={(e) => setEditDraft({ ...editDraft, referredByName: e.target.value })}
                placeholder="Driver or staff referral name"
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
              />
            </div>
          </div>

          {/* Payment Method / Credit Card — Admins See Last 4 Digits ONLY */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
              <CreditCard className="h-4 w-4 text-slate-600 shrink-0" />
              {r.cardAuthorized && r.cardLast4 ? (
                <span>
                  Saved Card on File:{' '}
                  <span className="font-mono text-slate-950">
                    {r.cardBrand ? `${r.cardBrand} ` : ''}•••• •••• •••• {r.cardLast4}
                  </span>
                </span>
              ) : (
                <span>No Saved Card on File</span>
              )}
            </div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
              <Lock className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              Security Protected: Admins can ONLY see the last 4 digits — full card numbers are
              permanently masked and cannot be viewed or edited by staff.
            </div>
          </div>

          {/* BLOCKED PICKUP ADDRESS & BLOCKED REASONS SECTION */}
          {riderIsBlocked && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-extrabold text-red-950 flex items-center gap-2">
                  <ShieldAlert className="h-5 w-5 text-red-700" />
                  Blocked Rider &amp; Pickup Address Status
                </div>
                {r.unpaidBalance > 0 && (
                  <span className="font-mono tabular-nums text-xs font-extrabold text-red-800">
                    Unpaid Balance: ${r.unpaidBalance.toFixed(2)}
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {riderBlocks.length > 0 ? (
                  riderBlocks.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-xl border border-red-200 bg-white p-3 space-y-1"
                    >
                      <div className="flex flex-wrap items-center gap-2 font-extrabold text-red-900">
                        <MapPin className="h-4 w-4 text-red-600 shrink-0" />
                        <span>Pickup Address Blocked:</span>
                        <span className="text-slate-900">{b.address}</span>
                      </div>
                      <div className="text-xs text-slate-700">
                        <strong>Blocked Reason:</strong> {b.reason}
                        {b.balanceOwed > 0 ? ` · Owed: $${b.balanceOwed.toFixed(2)}` : ''}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="rounded-xl border border-red-200 bg-white p-3 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-extrabold text-red-900">
                      <MapPin className="h-4 w-4 text-red-600 shrink-0" />
                      <span>Pickup Address Blocked:</span>
                      <span className="text-slate-900">
                        {r.homeAddress || 'Rider Account Blocked (All Pickups Restricted)'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-700">
                      <strong>Blocked Reason:</strong>{' '}
                      {r.isBanned
                        ? 'Account Banned by Admin'
                        : r.unpaidBalance > 0
                          ? `Unpaid cancellation / ride balance of $${r.unpaidBalance.toFixed(2)}`
                          : 'Account blocked by Admin'}
                    </div>
                  </div>
                )}
              </div>

              {/* Optional Override Reason Input (Shown when Admin clicks "Override with Reason") */}
              {showOverrideReasonBox && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2.5">
                  <label className="block font-extrabold text-amber-950">
                    Admin Override Reason (Required to Override Block) *
                  </label>
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="e.g. Approved one-time courtesy waiver after speaking with customer"
                    className="w-full rounded-xl border border-amber-400 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowOverrideReasonBox(false);
                        setOverrideReason('');
                      }}
                      className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={unblockingBusy || overrideReason.trim().length < 3}
                      onClick={() => handleOverrideWithReasonUnblock(r)}
                      className="min-h-[38px] rounded-xl bg-amber-700 px-4 py-1.5 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-40 cursor-pointer"
                    >
                      {unblockingBusy ? 'Overriding...' : 'Confirm Override'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ACTION BUTTONS BELOW RIDER'S INFORMATION & BLOCKED REASONS */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center gap-2.5">
              {riderIsBlocked && (
                <>
                  <button
                    type="button"
                    disabled={unblockingBusy}
                    onClick={() => handleSettledAccountUnblock(r)}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Settled Account
                  </button>
                  <button
                    type="button"
                    disabled={unblockingBusy}
                    onClick={() => setShowOverrideReasonBox((v) => !v)}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border-2 border-amber-500 bg-amber-50 px-4 py-2.5 text-xs font-extrabold text-amber-950 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                  >
                    <AlertTriangle className="h-4 w-4 text-amber-700" />
                    Override with Reason
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedRiderId(null);
                  setEditDraft(null);
                }}
                className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-700 px-7 py-2.5 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                {savingEdit ? 'Saving...' : 'SAVE'}
              </button>
            </div>
          </div>
        </form>

        {/* Forgotten Password Reset for THIS Single Customer (Full Admins Only — uses Supervisor Chat) */}
        {canManageSensitiveActions && (
          <form
            onSubmit={(e) => handleResetRiderPassword(e, r)}
            className="border-t border-slate-200 bg-amber-50/40 p-5 space-y-3 text-xs"
          >
            <div className="font-extrabold text-amber-950 flex items-center gap-1.5">
              <KeyRound className="h-4 w-4 text-amber-700" />
              Reset Forgotten Rider Password (Supervisor Chat Verification)
            </div>
            <p className="text-xs text-slate-700">
              Verify <strong>{r.name}</strong>&apos;s identity in Supervisor Chat, then reset below to
              send their new temporary password directly into Supervisor Chat.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 font-bold text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cashOnlyConfirmed}
                  onChange={(e) => setCashOnlyConfirmed(e.target.checked)}
                  className="h-4 w-4 accent-amber-700"
                />
                Verified rider identity in Supervisor Chat
              </label>
              <button
                type="submit"
                disabled={resetBusy || !cashOnlyConfirmed}
                className="min-h-[40px] rounded-xl bg-amber-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-40 cursor-pointer"
              >
                {resetBusy ? 'Resetting...' : 'Reset Password & Send to Chat'}
              </button>
            </div>
            {issuedTempPwds[r.id] && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                <span>
                  New Temporary Password (sent to Supervisor Chat):{' '}
                  <strong className="font-mono text-sm select-all">{issuedTempPwds[r.id]}</strong>
                </span>
                <span className="text-[11px] font-semibold text-emerald-800">
                  Single-use — give to rider
                </span>
              </div>
            )}
          </form>
        )}

        {/* Delete Rider Account (Danger Zone — Full Admins Jack & Mandi Only) */}
        {canManageSensitiveActions && (
          <div className="border-t border-red-200 bg-red-50/50 p-5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5">
              <div className="font-extrabold text-red-950 flex items-center gap-1.5">
                <Trash2 className="h-4 w-4 text-red-700" />
                Delete Rider Account
              </div>
              <p className="text-xs text-red-900/80">
                Permanently removes <strong>{r.name}</strong>&apos;s rider account, active sessions,
                password resets, and chat threads from the system.
              </p>
            </div>
            {confirmDeleteRiderId === r.id ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={deletingRiderId === r.id}
                  onClick={() => setConfirmDeleteRiderId(null)}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingRiderId === r.id}
                  onClick={() => void handleDeleteRiderAccount(r)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-red-700 px-4 py-1.5 text-xs font-extrabold text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deletingRiderId === r.id ? 'Deleting...' : 'Confirm Delete Account'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteRiderId(r.id)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-extrabold text-red-700 hover:bg-red-100 cursor-pointer"
              >
                <Trash2 className="h-4 w-4" />
                Delete Rider Account
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // RIDERS LIST VIEW WITH "RIDERS CURRENT" & "BLOCKED RIDERS" BUTTONS
  // =========================================================================
  return (
    <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
      <div className="border-b border-slate-200 bg-slate-50 px-5 py-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-blue-700" />
              All Riders — Edit Information &amp; Account Management
            </h3>
            <p className="mt-0.5 text-xs text-slate-600">
              View all riders, update contact/address/VIP details (credit card &amp; payment
              methods cannot be edited by Admins), or permanently delete a rider account.
            </p>
          </div>
          <div className="text-xs font-extrabold text-amber-900 flex items-center gap-1.5">
            <Crown className="h-4 w-4 text-amber-600" />
            {vipCount} VIP / {riders.length} Total Riders
          </div>
        </div>

        {/* Dedicated Category Buttons: All Riders | Riders Current | Discounts | Blocked Riders */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setListTab('all')}
            className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
              listTab === 'all'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
            }`}
          >
            <UserCheck className="h-4 w-4" />
            All Riders ({riders.length})
          </button>

          <button
            type="button"
            onClick={() => setListTab('current')}
            className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
              listTab === 'current'
                ? 'border-blue-600 bg-blue-700 text-white'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
            }`}
          >
            <UserCheck className="h-4 w-4" />
            Riders Current ({currentRiders.length})
          </button>

          <button
            type="button"
            onClick={() => setListTab('discounts')}
            className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
              listTab === 'discounts'
                ? 'border-amber-600 bg-amber-600 text-white'
                : 'border-amber-300 bg-white text-amber-900 hover:bg-amber-50'
            }`}
          >
            <Crown className="h-4 w-4" />
            Discounts ({vipCount})
          </button>

          <button
            type="button"
            onClick={() => setListTab('blocked')}
            className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
              listTab === 'blocked'
                ? 'border-red-600 bg-red-600 text-white'
                : 'border-red-300 bg-white text-red-800 hover:bg-red-50'
            }`}
          >
            <ShieldAlert className="h-4 w-4" />
            Blocked Riders ({blockedRiders.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customers by name, phone, email, or blocked address..."
              className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>
          <label className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-xs font-bold text-amber-950 cursor-pointer">
            <input
              type="checkbox"
              checked={vipFilterOnly}
              onChange={(e) => setVipFilterOnly(e.target.checked)}
              className="h-4 w-4 accent-amber-600 cursor-pointer"
            />
            <Crown className="h-3.5 w-3.5 text-amber-600" />
            Discounts / VIP Only
          </label>
        </div>
      </div>

      <div className="divide-y divide-slate-200 text-xs">
        {filteredRiders.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            {listTab === 'blocked'
              ? 'No blocked riders on file.'
              : listTab === 'discounts'
                ? 'No riders currently have a VIP / Discount applied.'
                : riders.length === 0
                  ? 'No rider accounts registered yet.'
                  : 'No riders match your search.'}
          </div>
        ) : (
          filteredRiders.map((r) => {
            const isVip = Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount);
            const blocks = activeBlocksByRider.get(r.id) || [];
            const riderIsBlocked = isRiderCurrentlyBlocked(r);
            const isConfirmingDelete = confirmDeleteRiderId === r.id;
            const isDeleting = deletingRiderId === r.id;
            return (
              <div
                key={r.id}
                className={`w-full flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition-colors ${
                  riderIsBlocked
                    ? 'bg-red-50/35 hover:bg-red-50/75'
                    : isVip
                      ? 'bg-amber-50/25 hover:bg-amber-50/60'
                      : 'bg-white hover:bg-blue-50/40'
                }`}
              >
                <div className="flex items-start gap-3">
                  {r.facePhoto ? (
                    <img
                      src={r.facePhoto}
                      alt={r.name}
                      className="h-10 w-10 rounded-full object-cover border border-slate-200 shrink-0"
                    />
                  ) : (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 border border-slate-200 font-extrabold text-slate-600">
                      {(r.name || 'R').slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">
                      <span>{r.name}</span>
                      {isVip && (
                        <span className="inline-flex items-center gap-1 text-xs font-extrabold text-amber-800">
                          <Crown className="h-3.5 w-3.5 text-amber-600" />
                          VIP Pricing
                        </span>
                      )}
                      {riderIsBlocked && (
                        <span className="text-xs font-extrabold text-red-700">
                          · Blocked{r.unpaidBalance > 0 ? ` ($${r.unpaidBalance.toFixed(2)})` : ''}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2">
                      <span className="font-mono tabular-nums font-semibold text-slate-800">
                        {r.phone}
                      </span>
                      <span>·</span>
                      <span>{r.email || 'No email'}</span>
                      {r.homeAddress && (
                        <>
                          <span>·</span>
                          <span className="text-slate-500">{r.homeAddress}</span>
                        </>
                      )}
                    </div>
                    {riderIsBlocked && (
                      <div className="text-[11px] text-red-800 flex flex-wrap items-center gap-1.5 pt-0.5 font-semibold">
                        <MapPin className="h-3.5 w-3.5 text-red-600 shrink-0" />
                        <span>
                          Pickup Address Blocked:{' '}
                          {blocks[0]?.address || r.homeAddress || 'All pickups blocked'}
                        </span>
                        {blocks[0]?.reason && (
                          <span className="font-normal text-red-700">· {blocks[0].reason}</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={togglingDiscountId === r.id}
                    onClick={() => void handleQuickToggleDiscount(r)}
                    className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer disabled:opacity-50 ${
                      isVip
                        ? 'border-amber-400 bg-amber-100 text-amber-950 hover:bg-amber-200'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-amber-50 hover:border-amber-300'
                    }`}
                  >
                    <Crown className={`h-3.5 w-3.5 ${isVip ? 'text-amber-700' : 'text-slate-400'}`} />
                    {togglingDiscountId === r.id
                      ? 'Saving...'
                      : isVip
                        ? 'Discount Active'
                        : 'Add Discount'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openCustomerRecord(r)}
                    className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-800 hover:bg-blue-100 cursor-pointer"
                  >
                    Edit Info
                  </button>
                  {canManageSensitiveActions &&
                    (isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteRiderId(null)}
                          className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteRiderAccount(r)}
                          className="inline-flex items-center gap-1 rounded-xl bg-red-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteRiderId(r.id)}
                        className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete User
                      </button>
                    ))}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
