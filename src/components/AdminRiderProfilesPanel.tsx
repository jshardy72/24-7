import React, { useEffect, useMemo, useState } from 'react';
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
import {
  DELETED_ACCOUNTS_UPDATED_EVENT,
  readLocalDeletedAccounts,
  recordLocalDeletedAccount,
} from '../utils/deletedAccountsStore';
import { getSessionRequestHeaders } from '../utils/sessionHeaders';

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
  mjsddsEnabled: boolean;
  mjsddsDiscountAmount: string;
}

export const AdminRiderProfilesPanel: React.FC<AdminRiderProfilesPanelProps> = ({
  riders,
  blockedAddresses,
  authToken,
  activeAdminId,
  canManageSensitiveActions = true,
  onNotice,
  onError,
  onRefresh,
  callAdminApi,
}) => {
  const isJackMainAdmin = activeAdminId === 'admin-2';
  const {
    isCloudAdminVerified,
    cloudRiderDirectory,
    cloudDeletedAccounts,
    saveCloudRiderRecord,
    deleteCloudRiderRecord,
    saveCloudDeletedAccountTombstone,
  } = useFirebase();
  const [localDeletedAccounts, setLocalDeletedAccounts] = useState(() =>
    readLocalDeletedAccounts()
  );
  useEffect(() => {
    const syncLocal = () => setLocalDeletedAccounts(readLocalDeletedAccounts());
    window.addEventListener(DELETED_ACCOUNTS_UPDATED_EVENT, syncLocal);
    window.addEventListener('storage', syncLocal);
    return () => {
      window.removeEventListener(DELETED_ACCOUNTS_UPDATED_EVENT, syncLocal);
      window.removeEventListener('storage', syncLocal);
    };
  }, []);
  const [listTab, setListTab] = useState<RiderListTab>('all');
  const [search, setSearch] = useState('');
  const [vipFilterOnly, setVipFilterOnly] = useState(false);

  // Selected customer: when non-null, ONLY this customer's information is displayed
  const [selectedRiderId, setSelectedRiderId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<RiderEditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [savingMjsddsQuick, setSavingMjsddsQuick] = useState(false);
  const [inlineSaveSuccess, setInlineSaveSuccess] = useState<string | null>(null);
  const [inlineSaveError, setInlineSaveError] = useState<string | null>(null);
  const [togglingDiscountId, setTogglingDiscountId] = useState<string | null>(null);
  const [confirmDeleteRiderId, setConfirmDeleteRiderId] = useState<string | null>(null);
  const [deletingRiderId, setDeletingRiderId] = useState<string | null>(null);

  // Permanent Block / Unblock Rider with Reason state (Single Customer screen & List Rows)
  const [blockActionReason, setBlockActionReason] = useState('');
  const [blockActionBusy, setBlockActionBusy] = useState(false);
  const [blockActionFeedback, setBlockActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [listBlockOpenRiderId, setListBlockOpenRiderId] = useState<string | null>(null);
  const [listBlockReason, setListBlockReason] = useState('');
  const [listBlockBusyId, setListBlockBusyId] = useState<string | null>(null);
  const [listInlineFeedback, setListInlineFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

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

  // Filter out any rider that has a local or Cloud Firestore permanent deletion tombstone
  // so an erased rider NEVER flashes back during container restarts or SSE refreshes.
  const visibleRiders = useMemo(() => {
    const tombIds = new Set<string>();
    const tombPhones = new Set<string>();
    for (const t of localDeletedAccounts) {
      if (t.accountType !== 'rider') continue;
      if (t.accountId) tombIds.add(t.accountId);
      if (t.phoneDigits && t.phoneDigits.length >= 7) tombPhones.add(t.phoneDigits);
    }
    for (const t of cloudDeletedAccounts) {
      if (t.accountType !== 'rider') continue;
      if (t.accountId) tombIds.add(t.accountId);
      if (t.phoneDigits && t.phoneDigits.length >= 7) tombPhones.add(t.phoneDigits);
    }
    if (tombIds.size === 0 && tombPhones.size === 0) return riders;
    return riders.filter((r) => {
      if (tombIds.has(r.id)) return false;
      const digits = String(r.phone || '').replace(/\D/g, '');
      const phone10 = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits.slice(-10);
      if (phone10.length >= 7 && tombPhones.has(phone10)) return false;
      return true;
    });
  }, [riders, localDeletedAccounts, cloudDeletedAccounts]);

  const currentRiders = useMemo(
    () => visibleRiders.filter((r) => !isRiderCurrentlyBlocked(r)),
    [visibleRiders, activeBlocksByRider]
  );

  const blockedRiders = useMemo(
    () => visibleRiders.filter((r) => isRiderCurrentlyBlocked(r)),
    [visibleRiders, activeBlocksByRider]
  );

  const selectedRider = useMemo(
    () => (selectedRiderId ? visibleRiders.find((r) => r.id === selectedRiderId) || null : null),
    [visibleRiders, selectedRiderId]
  );

  const openCustomerRecord = (r: UserAccount) => {
    setSelectedRiderId(r.id);
    setConfirmDeleteRiderId(null);
    setBlockActionReason('');
    setBlockActionFeedback(null);
    setInlineSaveSuccess(null);
    setInlineSaveError(null);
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
      mjsddsEnabled: Boolean(r.mjsddsEnabled),
      mjsddsDiscountAmount:
        typeof r.mjsddsDiscountAmount === 'number' && r.mjsddsDiscountAmount > 0
          ? r.mjsddsDiscountAmount.toFixed(2)
          : r.mjsddsEnabled
            ? '0.00'
            : '',
    });
  };

  const mirrorRiderToCloud = async (
    r: UserAccount,
    overrides: Partial<{
      name: string;
      phone: string;
      email: string;
      homeAddress: string;
      billingAddress: string;
      isVip: boolean;
      mjsddsEnabled: boolean;
      mjsddsDiscountAmount: number;
      isBlocked: boolean;
      isBanned: boolean;
      unpaidBalance: number;
      referredByName: string;
    }>
  ) => {
    if (!isCloudAdminVerified) return;
    await saveCloudRiderRecord({
      riderId: r.id,
      name: overrides.name ?? r.name,
      phone: overrides.phone ?? r.phone,
      email: overrides.email ?? r.email ?? '',
      homeAddress: overrides.homeAddress ?? r.homeAddress ?? '',
      billingAddress: overrides.billingAddress ?? r.billingAddress ?? r.homeAddress ?? '',
      isVip: overrides.isVip ?? Boolean(r.isVip),
      mjsddsEnabled: overrides.mjsddsEnabled ?? Boolean(r.mjsddsEnabled),
      mjsddsDiscountAmount: overrides.mjsddsDiscountAmount ?? Number(r.mjsddsDiscountAmount || 0),
      isBlocked: overrides.isBlocked ?? Boolean(r.isBlocked),
      isBanned: overrides.isBanned ?? Boolean(r.isBanned),
      unpaidBalance: overrides.unpaidBalance ?? Number(r.unpaidBalance || 0),
      referredByName: overrides.referredByName ?? r.referredByName ?? r.referredByEmployee ?? '',
    });
  };

  const handleSaveMjsddsQuick = async (r: UserAccount) => {
    if (!editDraft || !isJackMainAdmin) return;
    setInlineSaveError(null);
    setInlineSaveSuccess(null);
    const parsedMjsddsPrice =
      editDraft.mjsddsEnabled && editDraft.mjsddsDiscountAmount.trim() !== ''
        ? Number(editDraft.mjsddsDiscountAmount)
        : 0;
    if (
      editDraft.mjsddsEnabled &&
      (!Number.isFinite(parsedMjsddsPrice) || parsedMjsddsPrice < 0 || parsedMjsddsPrice > 10000)
    ) {
      const msg = 'Please enter a valid MJSDDS customer price between $0.00 and $10,000.00.';
      setInlineSaveError(msg);
      onError(msg);
      return;
    }
    const cleanMjsddsPrice = editDraft.mjsddsEnabled
      ? Math.round(Math.max(0, parsedMjsddsPrice) * 100) / 100
      : 0;

    setSavingMjsddsQuick(true);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/mjsdds-discount`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          mjsddsEnabled: editDraft.mjsddsEnabled,
          mjsddsDiscountAmount: cleanMjsddsPrice,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || 'Could not save MJSDDS discount.';
        setInlineSaveError(msg);
        onError(msg);
        return;
      }
      const savedEnabled = Boolean(data.mjsddsEnabled);
      const savedAmount = Number(data.mjsddsDiscountAmount ?? cleanMjsddsPrice);
      setEditDraft((prev) =>
        prev
          ? {
              ...prev,
              mjsddsEnabled: savedEnabled,
              mjsddsDiscountAmount: savedEnabled ? savedAmount.toFixed(2) : '',
            }
          : prev
      );
      await onRefresh();
      await mirrorRiderToCloud(r, {
        mjsddsEnabled: savedEnabled,
        mjsddsDiscountAmount: savedAmount,
      });
      const okMsg = savedEnabled
        ? `Saved MJSDDS Fixed Customer Price ($${savedAmount.toFixed(2)}) permanently for ${r.name}.`
        : `Removed MJSDDS discount permanently for ${r.name}.`;
      setInlineSaveSuccess(okMsg);
      onNotice(okMsg);
    } catch {
      const msg = 'Network error while saving MJSDDS discount. Please try again.';
      setInlineSaveError(msg);
      onError(msg);
    } finally {
      setSavingMjsddsQuick(false);
    }
  };

  const handleSaveRiderEdit = async (e: React.FormEvent, r: UserAccount) => {
    e.preventDefault();
    if (!editDraft) return;
    setInlineSaveError(null);
    setInlineSaveSuccess(null);

    const cleanName = editDraft.name.trim();
    const cleanPhone = editDraft.phone.trim();
    const phoneDigits = cleanPhone.replace(/\D/g, '');
    if (!cleanName) {
      const msg = 'Full Name is required before saving.';
      setInlineSaveError(msg);
      onError(msg);
      return;
    }
    if (phoneDigits.length < 7) {
      const msg = 'Please enter a valid Telephone # (at least 7 digits).';
      setInlineSaveError(msg);
      onError(msg);
      return;
    }

    const parsedMjsddsPrice =
      editDraft.mjsddsEnabled && editDraft.mjsddsDiscountAmount.trim() !== ''
        ? Number(editDraft.mjsddsDiscountAmount)
        : 0;
    if (
      isJackMainAdmin &&
      editDraft.mjsddsEnabled &&
      (!Number.isFinite(parsedMjsddsPrice) || parsedMjsddsPrice < 0 || parsedMjsddsPrice > 10000)
    ) {
      const msg = 'Please enter a valid MJSDDS customer price between $0.00 and $10,000.00.';
      setInlineSaveError(msg);
      onError(msg);
      return;
    }
    const cleanMjsddsPrice = editDraft.mjsddsEnabled
      ? Math.round(Math.max(0, parsedMjsddsPrice) * 100) / 100
      : 0;

    setSavingEdit(true);
    try {
      const payload: Record<string, unknown> = {
        name: cleanName,
        phone: cleanPhone,
        email: editDraft.email.trim(),
        homeAddress: editDraft.homeAddress.trim(),
        billingAddress: editDraft.billingAddress.trim(),
        referredByName: editDraft.referredByName.trim(),
        isVip: editDraft.isVip,
      };
      if (isJackMainAdmin) {
        payload.mjsddsEnabled = editDraft.mjsddsEnabled;
        payload.mjsddsDiscountAmount = cleanMjsddsPrice;
      }
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/profile`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || 'Could not save customer profile updates.';
        setInlineSaveError(msg);
        onError(msg);
        return;
      }

      const savedVip = typeof data.isVip === 'boolean' ? data.isVip : editDraft.isVip;
      const savedMjsddsEnabled =
        typeof data.mjsddsEnabled === 'boolean'
          ? data.mjsddsEnabled
          : isJackMainAdmin
            ? editDraft.mjsddsEnabled
            : Boolean(r.mjsddsEnabled);
      const savedMjsddsAmount =
        typeof data.mjsddsDiscountAmount === 'number'
          ? data.mjsddsDiscountAmount
          : isJackMainAdmin
            ? cleanMjsddsPrice
            : Number(r.mjsddsDiscountAmount || 0);

      setEditDraft({
        name: typeof data.name === 'string' ? data.name : cleanName,
        phone: typeof data.phone === 'string' ? data.phone : cleanPhone,
        email: typeof data.email === 'string' ? data.email : editDraft.email.trim(),
        homeAddress:
          typeof data.homeAddress === 'string' ? data.homeAddress : editDraft.homeAddress.trim(),
        billingAddress:
          typeof data.billingAddress === 'string'
            ? data.billingAddress
            : editDraft.billingAddress.trim(),
        referredByName:
          typeof data.referredByName === 'string'
            ? data.referredByName
            : editDraft.referredByName.trim(),
        isVip: savedVip,
        mjsddsEnabled: savedMjsddsEnabled,
        mjsddsDiscountAmount: savedMjsddsEnabled ? savedMjsddsAmount.toFixed(2) : '',
      });

      // Refresh server state FIRST so cloud sync sees the updated SQLite timestamp before mirroring
      await onRefresh();
      await mirrorRiderToCloud(r, {
        name: cleanName,
        phone: cleanPhone,
        email: editDraft.email.trim(),
        homeAddress: editDraft.homeAddress.trim(),
        billingAddress: editDraft.billingAddress.trim(),
        isVip: savedVip,
        mjsddsEnabled: savedMjsddsEnabled,
        mjsddsDiscountAmount: savedMjsddsAmount,
        referredByName: editDraft.referredByName.trim(),
      });

      const discountNotes = [
        savedMjsddsEnabled ? `MJSDDS Fixed Price: $${savedMjsddsAmount.toFixed(2)}` : null,
        savedVip ? 'VIP Pricing Enabled' : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const okMsg = `Saved permanently for ${cleanName}${
        discountNotes ? ` (${discountNotes})` : ''
      }. Payment details remain locked.`;
      setInlineSaveSuccess(okMsg);
      onNotice(okMsg);
    } catch {
      const msg = 'Network error while saving customer profile. Please try again.';
      setInlineSaveError(msg);
      onError(msg);
    } finally {
      setSavingEdit(false);
    }
  };

  const handlePermanentBlockRider = async (
    r: UserAccount,
    reasonText: string,
    fromList = false
  ) => {
    const cleanReason = reasonText.trim();
    if (cleanReason.length < 3) {
      const msg = 'Please enter a reason (at least 3 characters) before blocking this rider.';
      if (fromList) {
        setListInlineFeedback({ type: 'error', message: msg });
      } else {
        setBlockActionFeedback({ type: 'error', message: msg });
      }
      onError(msg);
      return;
    }
    if (fromList) {
      setListBlockBusyId(r.id);
      setListInlineFeedback(null);
    } else {
      setBlockActionBusy(true);
      setBlockActionFeedback(null);
    }
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/block`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ reason: cleanReason }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || `Could not block ${r.name}.`;
        if (fromList) setListInlineFeedback({ type: 'error', message: msg });
        else setBlockActionFeedback({ type: 'error', message: msg });
        onError(msg);
        return;
      }
      await onRefresh();
      await mirrorRiderToCloud(r, { isBlocked: true, isBanned: true });
      const okMsg = `Permanently blocked ${r.name} from using the system. Reason saved: ${cleanReason}`;
      if (fromList) {
        setListBlockOpenRiderId(null);
        setListBlockReason('');
        setListInlineFeedback({ type: 'success', message: okMsg });
      } else {
        setBlockActionReason('');
        setBlockActionFeedback({ type: 'success', message: okMsg });
      }
      onNotice(okMsg);
    } catch {
      const msg = `Network error while blocking ${r.name}. Please try again.`;
      if (fromList) setListInlineFeedback({ type: 'error', message: msg });
      else setBlockActionFeedback({ type: 'error', message: msg });
      onError(msg);
    } finally {
      if (fromList) setListBlockBusyId(null);
      else setBlockActionBusy(false);
    }
  };

  const handlePermanentUnblockRider = async (
    r: UserAccount,
    reasonText: string,
    fromList = false
  ) => {
    const cleanReason = reasonText.trim();
    if (cleanReason.length < 3) {
      const msg = 'Please enter a reason (at least 3 characters) before unblocking this rider.';
      if (fromList) {
        setListInlineFeedback({ type: 'error', message: msg });
      } else {
        setBlockActionFeedback({ type: 'error', message: msg });
      }
      onError(msg);
      return;
    }
    if (fromList) {
      setListBlockBusyId(r.id);
      setListInlineFeedback(null);
    } else {
      setBlockActionBusy(true);
      setBlockActionFeedback(null);
    }
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/unblock`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ resolutionType: 'override_with_reason', reason: cleanReason }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || `Could not unblock ${r.name}.`;
        if (fromList) setListInlineFeedback({ type: 'error', message: msg });
        else setBlockActionFeedback({ type: 'error', message: msg });
        onError(msg);
        return;
      }
      await onRefresh();
      await mirrorRiderToCloud(r, { isBlocked: false, isBanned: false, unpaidBalance: 0 });
      const okMsg = `Permanently unblocked ${r.name} and restored system access. Reason saved: ${cleanReason}`;
      if (fromList) {
        setListBlockOpenRiderId(null);
        setListBlockReason('');
        setListInlineFeedback({ type: 'success', message: okMsg });
      } else {
        setBlockActionReason('');
        setBlockActionFeedback({ type: 'success', message: okMsg });
      }
      onNotice(okMsg);
    } catch {
      const msg = `Network error while unblocking ${r.name}. Please try again.`;
      if (fromList) setListInlineFeedback({ type: 'error', message: msg });
      else setBlockActionFeedback({ type: 'error', message: msg });
      onError(msg);
    } finally {
      if (fromList) setListBlockBusyId(null);
      else setBlockActionBusy(false);
    }
  };

  const handleDeleteRiderAccount = async (r: UserAccount) => {
    setDeletingRiderId(r.id);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({
          Authorization: `Bearer ${authToken}`,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || `Unable to delete rider account ${r.name}.`);
        return;
      }
      // Record local tombstone IMMEDIATELY (before Firestore snapshot or state refresh) so
      // AdminPortal Cloud Sync can NEVER race and re-upload or resurrect this erased rider.
      recordLocalDeletedAccount({
        accountId: r.id,
        accountType: 'rider',
        phone: r.phone,
        name: r.name,
      });
      if (isCloudAdminVerified) {
        await saveCloudDeletedAccountTombstone({
          accountId: r.id,
          accountType: 'rider',
          phone: r.phone,
          name: r.name,
          deletedBy: activeAdminId,
        });
        const targetPhoneDigits = String(r.phone || '').replace(/\D/g, '').slice(-10);
        const idsToDelete = new Set<string>([r.id]);
        if (targetPhoneDigits.length >= 7) {
          for (const rec of cloudRiderDirectory) {
            const recDigits = String(rec.phone || '').replace(/\D/g, '').slice(-10);
            if (recDigits && recDigits === targetPhoneDigits && rec.riderId) {
              idsToDelete.add(rec.riderId);
            }
          }
        }
        for (const delId of idsToDelete) {
          await deleteCloudRiderRecord(delId);
        }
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
    setBlockActionFeedback(null);
    try {
      const res = await callAdminApi(
        `/api/admin/riders/${encodeURIComponent(r.id)}/unblock`,
        { resolutionType: 'settled_account' },
        `Account settled for ${r.name}. Rider account and blocked pickup address cleared.`
      );
      if (res.ok) {
        await mirrorRiderToCloud(r, { isBlocked: false, isBanned: false, unpaidBalance: 0 });
        setBlockActionFeedback({
          type: 'success',
          message: `Account settled & unblocked permanently for ${r.name}.`,
        });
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
        credentials: 'same-origin',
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
    () => visibleRiders.filter((r) => Boolean(r.isVip) || Boolean(r.mjsddsEnabled)),
    [visibleRiders]
  );

  const handleQuickToggleDiscount = async (r: UserAccount) => {
    const currentlyDiscounted = Boolean(r.isVip);
    const nextVip = !currentlyDiscounted;
    setTogglingDiscountId(r.id);
    setListInlineFeedback(null);
    try {
      const resp = await fetch(`/api/admin/riders/${encodeURIComponent(r.id)}/discounts`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ isVip: nextVip }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || `Could not update VIP discount for ${r.name}.`;
        setListInlineFeedback({ type: 'error', message: msg });
        onError(msg);
        return;
      }
      await onRefresh();
      await mirrorRiderToCloud(r, { isVip: nextVip });
      const okMsg = nextVip
        ? `Saved permanently: VIP Discount enabled for ${r.name}.`
        : `Saved permanently: VIP Discount removed for ${r.name}.`;
      setListInlineFeedback({ type: 'success', message: okMsg });
      onNotice(okMsg);
    } catch {
      const msg = `Network error updating VIP discount for ${r.name}.`;
      setListInlineFeedback({ type: 'error', message: msg });
      onError(msg);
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
          : visibleRiders;
  const vipCount = discountedRiders.length;
  const q = search.trim().toLowerCase();
  const filteredRiders = activeListSource.filter((r) => {
    const hasAnyDiscount = Boolean(r.isVip) || Boolean(r.mjsddsEnabled);
    if (vipFilterOnly && !hasAnyDiscount) return false;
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
                {editDraft.mjsddsEnabled && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 border border-blue-300 px-2 py-0.5 text-xs font-extrabold text-blue-900">
                    MJSDDS · ${Number(editDraft.mjsddsDiscountAmount || 0).toFixed(2)}
                  </span>
                )}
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

        {/* Single Customer Editable Profile, Masked Card, MJSDDS & VIP Pricing Boxes, Permanent Block/Unblock With Reason, and Action Buttons BELOW */}
        <form
          noValidate
          onSubmit={(e) => handleSaveRiderEdit(e, r)}
          className="p-5 space-y-6 text-xs"
        >
          {/* MJSDDS DISCOUNT — JACK HARDY ONLY FIXED CUSTOMER PRICE */}
          {isJackMainAdmin ? (
            <div
              className={`rounded-xl border-2 p-4 space-y-3 transition-colors ${
                editDraft.mjsddsEnabled
                  ? 'border-blue-600 bg-blue-50/75'
                  : 'border-slate-300 bg-white'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={editDraft.mjsddsEnabled}
                  onChange={(e) =>
                    setEditDraft({
                      ...editDraft,
                      mjsddsEnabled: e.target.checked,
                      mjsddsDiscountAmount:
                        e.target.checked && editDraft.mjsddsDiscountAmount === ''
                          ? '10.00'
                          : editDraft.mjsddsDiscountAmount,
                    })
                  }
                  className="mt-0.5 h-5 w-5 accent-blue-700 cursor-pointer"
                />
                <div className="flex-1">
                  <div className="text-sm font-extrabold text-slate-900 flex flex-wrap items-center gap-2">
                    <span>MJSDDS Discount — Fixed Customer Price</span>
                    <span className="rounded bg-blue-700 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-white">
                      Jack Hardy Only
                    </span>
                    {r.mjsddsEnabled && (
                      <span className="rounded bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                        Saved on Server: ${Number(r.mjsddsDiscountAmount || 0).toFixed(2)}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-700">
                    Set the exact customer price this rider will <strong>always pay</strong> as their
                    total ride fare. <strong>100% of MJSDDS rides are dispatched to Jack Hardy only</strong>{' '}
                    and <strong>100% of the fare is paid to Jack</strong> ($0 company share).
                  </p>
                </div>
              </label>

              <div className="pl-8 flex flex-wrap items-end gap-3">
                {editDraft.mjsddsEnabled && (
                  <div className="w-60">
                    <label className="block text-xs font-extrabold text-blue-950 mb-1">
                      MJSDDS Customer Price (Total Fare Rider Pays) *
                    </label>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-extrabold text-slate-600">
                        $
                      </span>
                      <input
                        type="number"
                        min="0"
                        max="10000"
                        step="0.01"
                        value={editDraft.mjsddsDiscountAmount}
                        onChange={(e) =>
                          setEditDraft({
                            ...editDraft,
                            mjsddsDiscountAmount: e.target.value,
                          })
                        }
                        placeholder="e.g. 10.00"
                        className="w-full rounded-xl border-2 border-blue-400 bg-white pl-7 pr-3 py-2 text-sm font-mono font-extrabold text-slate-950 focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  disabled={savingMjsddsQuick || savingEdit}
                  onClick={() => void handleSaveMjsddsQuick(r)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingMjsddsQuick
                    ? 'Saving MJSDDS...'
                    : editDraft.mjsddsEnabled
                      ? 'Save MJSDDS Price'
                      : 'Save MJSDDS Removal'}
                </button>
                {editDraft.mjsddsEnabled && (
                  <div className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-[11px] font-semibold text-blue-950">
                    Rider always pays{' '}
                    <span className="font-mono font-extrabold text-blue-800">
                      ${Number(editDraft.mjsddsDiscountAmount || 0).toFixed(2)}
                    </span>{' '}
                    (+ optional tip) · 100% dispatched &amp; paid to Jack Hardy.
                  </div>
                )}
              </div>
            </div>
          ) : (
            r.mjsddsEnabled && (
              <div className="rounded-xl border-2 border-blue-300 bg-blue-50/70 p-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-extrabold text-blue-950">
                    MJSDDS Discount Active — Customer Price: $
                    {Number(r.mjsddsDiscountAmount || 0).toFixed(2)}
                  </div>
                  <p className="mt-0.5 text-xs text-blue-900">
                    100% dispatched to Jack Hardy only · 100% of fare paid to Jack Hardy. Only Jack
                    Hardy may add or modify MJSDDS pricing.
                  </p>
                </div>
              </div>
            )
          )}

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
                VIP Senior / Veteran Pricing (Admin Checkmark Required · 100% Paid to Driver)
              </div>
              <p className="mt-0.5 text-xs text-slate-600">
                Only riders with this VIP checkmark receive Senior &amp; Veteran pricing: $10.00
                flat for up to 30 miles, 50% mileage after 30 miles, 50% off pickup/drop-off fees
                outside 30 miles ($7.50 for &gt;30–45 mi / $12.50 over 45 mi), and $0 time &amp;
                card fees.
                Click <strong>SAVE</strong> below to update the database.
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
              <label className="block font-bold text-slate-700 mb-1">Email Address</label>
              <input
                type="email"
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
              Security Protected: Credit card numbers are masked to the last 4 digits. Only riders
              may change the credit card on their own account — Admins are NEVER allowed to remove
              or replace a rider&apos;s credit card.
            </div>
          </div>

          {/* PERMANENT SYSTEM ACCESS CONTROL — BLOCK / UNBLOCK RIDER WITH REASON SPACE */}
          <div
            className={`rounded-xl border-2 p-4 space-y-3 ${
              riderIsBlocked
                ? 'border-red-300 bg-red-50/75'
                : 'border-slate-300 bg-slate-50/60'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className={`text-sm font-extrabold flex items-center gap-2 ${
                  riderIsBlocked ? 'text-red-950' : 'text-slate-900'
                }`}
              >
                <ShieldAlert
                  className={`h-5 w-5 ${riderIsBlocked ? 'text-red-700' : 'text-slate-600'}`}
                />
                {riderIsBlocked
                  ? 'Rider Account BLOCKED From Using System'
                  : 'System Access — Block Rider From Using System'}
              </div>
              {r.unpaidBalance > 0 && (
                <span className="font-mono tabular-nums text-xs font-extrabold text-red-800">
                  Unpaid Balance: ${r.unpaidBalance.toFixed(2)}
                </span>
              )}
            </div>

            {riderIsBlocked ? (
              <div className="space-y-2">
                {r.blockReason && (
                  <div className="rounded-xl border border-red-200 bg-white p-3 text-xs text-slate-800">
                    <strong className="text-red-900">Saved Block Reason:</strong> {r.blockReason}
                  </div>
                )}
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
                  !r.blockReason && (
                    <div className="rounded-xl border border-red-200 bg-white p-3 space-y-1">
                      <div className="text-xs text-slate-700">
                        <strong>Blocked Reason:</strong>{' '}
                        {r.isBanned
                          ? 'Account Blocked by Admin / Driver'
                          : r.unpaidBalance > 0
                            ? `Unpaid cancellation / ride balance of $${r.unpaidBalance.toFixed(2)}`
                            : 'Account blocked'}
                      </div>
                    </div>
                  )
                )}

                <div className="rounded-xl border border-emerald-300 bg-white p-3.5 space-y-2.5">
                  <label className="block font-extrabold text-emerald-950">
                    Reason to Unblock Rider &amp; Restore System Access *
                  </label>
                  <input
                    type="text"
                    value={blockActionReason}
                    onChange={(e) => setBlockActionReason(e.target.value)}
                    placeholder="Enter reason for unblocking this rider (saved permanently on server)..."
                    className="w-full rounded-xl border border-emerald-400 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={unblockingBusy || blockActionBusy}
                      onClick={() => void handleSettledAccountUnblock(r)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-400 bg-emerald-50 px-3.5 py-1.5 text-xs font-extrabold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Settled Account &amp; Unblock
                    </button>
                    <button
                      type="button"
                      disabled={blockActionBusy || blockActionReason.trim().length < 3}
                      onClick={() => void handlePermanentUnblockRider(r, blockActionReason, false)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-1.5 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {blockActionBusy ? 'Saving...' : 'Unblock Rider (Save Permanently)'}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                <p className="text-xs text-slate-600">
                  Block <strong>{r.name}</strong> from signing in or booking rides on the system.
                  Enter a reason below — this block status and reason are saved permanently on the
                  server.
                </p>
                <label className="block font-extrabold text-red-950">
                  Reason for Blocking Rider *
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    type="text"
                    value={blockActionReason}
                    onChange={(e) => setBlockActionReason(e.target.value)}
                    placeholder="Enter reason for blocking this rider from using the system..."
                    className="flex-1 min-w-[220px] rounded-xl border border-red-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                  <button
                    type="button"
                    disabled={blockActionBusy || blockActionReason.trim().length < 3}
                    onClick={() => void handlePermanentBlockRider(r, blockActionReason, false)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-red-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-red-800 disabled:opacity-40 cursor-pointer"
                  >
                    <ShieldAlert className="h-4 w-4" />
                    {blockActionBusy ? 'Saving...' : 'Block Rider (Save Permanently)'}
                  </button>
                </div>
              </div>
            )}

            {blockActionFeedback && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs font-bold flex items-center gap-2 ${
                  blockActionFeedback.type === 'success'
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                    : 'border-red-300 bg-red-50 text-red-900'
                }`}
              >
                {blockActionFeedback.type === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
                )}
                <span>{blockActionFeedback.message}</span>
              </div>
            )}
          </div>

          {/* INLINE SAVE CONFIRMATION / ERROR FEEDBACK DIRECTLY ABOVE SAVE BUTTON */}
          {inlineSaveError && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-900 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
              <span>{inlineSaveError}</span>
            </div>
          )}
          {inlineSaveSuccess && (
            <div className="rounded-xl border-2 border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-950 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>{inlineSaveSuccess}</span>
            </div>
          )}

          {/* ACTION BUTTONS BELOW RIDER'S INFORMATION & SYSTEM ACCESS */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="text-[11px] font-semibold text-slate-600">
              All changes (MJSDDS fixed price, VIP discount, contact info &amp; block status) are
              saved permanently to the server database and cloud backup.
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
                Back to List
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

        {/* Delete Rider Account (Danger Zone — Main Admin Jack Hardy ONLY) */}
        {canManageSensitiveActions && isJackMainAdmin && (
          <div className="border-t border-red-200 bg-red-50/50 p-5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5">
              <div className="font-extrabold text-red-950 flex items-center gap-1.5">
                <Trash2 className="h-4 w-4 text-red-700" />
                Delete Rider Account (Jack Hardy Only)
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
              View all riders and update contact, address, and VIP details (credit card &amp; payment
              methods cannot be edited by Admins; customer records are permanently preserved unless
              explicitly deleted by Jack Hardy).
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

      {listInlineFeedback && (
        <div className="px-5 pt-3">
          <div
            className={`rounded-xl border px-3.5 py-2.5 text-xs font-bold flex items-center gap-2 ${
              listInlineFeedback.type === 'success'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                : 'border-red-300 bg-red-50 text-red-900'
            }`}
          >
            {listInlineFeedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
            )}
            <span>{listInlineFeedback.message}</span>
          </div>
        </div>
      )}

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
            const isVip = Boolean(r.isVip);
            const isMjsdds = Boolean(r.mjsddsEnabled);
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
                    : isMjsdds
                      ? 'bg-blue-50/35 hover:bg-blue-50/65'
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
                      {isMjsdds && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 border border-blue-300 px-2 py-0.5 text-xs font-extrabold text-blue-900">
                          MJSDDS · ${Number(r.mjsddsDiscountAmount || 0).toFixed(2)} (Jack Only)
                        </span>
                      )}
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
                        ? 'VIP Active'
                        : 'Add VIP'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openCustomerRecord(r)}
                    className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-800 hover:bg-blue-100 cursor-pointer"
                  >
                    {isJackMainAdmin ? 'Edit / MJSDDS' : 'Edit Info'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (listBlockOpenRiderId === r.id) {
                        setListBlockOpenRiderId(null);
                        setListBlockReason('');
                      } else {
                        setListBlockOpenRiderId(r.id);
                        setListBlockReason('');
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer ${
                      riderIsBlocked
                        ? 'border-emerald-400 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                        : 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100'
                    }`}
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {riderIsBlocked ? 'Unblock Rider' : 'Block Rider'}
                  </button>
                  {canManageSensitiveActions &&
                    isJackMainAdmin &&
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

                {/* Inline Block / Unblock Reason Drawer Directly on Each Rider Row */}
                {listBlockOpenRiderId === r.id && (
                  <div
                    className={`w-full mt-2 rounded-xl border p-3 space-y-2 ${
                      riderIsBlocked
                        ? 'border-emerald-300 bg-emerald-50/80'
                        : 'border-red-300 bg-red-50/80'
                    }`}
                  >
                    <div
                      className={`text-xs font-extrabold ${
                        riderIsBlocked ? 'text-emerald-950' : 'text-red-950'
                      }`}
                    >
                      {riderIsBlocked
                        ? `Unblock ${r.name} & Restore System Access (Saved Permanently)`
                        : `Block ${r.name} From Using the System (Saved Permanently)`}
                    </div>
                    {riderIsBlocked && r.blockReason && (
                      <div className="text-[11px] text-red-900">
                        <strong>Current Block Reason:</strong> {r.blockReason}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={listBlockReason}
                        onChange={(e) => setListBlockReason(e.target.value)}
                        placeholder={
                          riderIsBlocked
                            ? 'Enter reason for unblocking this rider...'
                            : 'Enter reason for blocking this rider from the system...'
                        }
                        className="flex-1 min-w-[220px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setListBlockOpenRiderId(null);
                          setListBlockReason('');
                        }}
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={listBlockBusyId === r.id || listBlockReason.trim().length < 3}
                        onClick={() =>
                          riderIsBlocked
                            ? void handlePermanentUnblockRider(r, listBlockReason, true)
                            : void handlePermanentBlockRider(r, listBlockReason, true)
                        }
                        className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold text-white disabled:opacity-40 cursor-pointer ${
                          riderIsBlocked
                            ? 'bg-emerald-700 hover:bg-emerald-800'
                            : 'bg-red-700 hover:bg-red-800'
                        }`}
                      >
                        <Save className="h-3.5 w-3.5" />
                        {listBlockBusyId === r.id
                          ? 'Saving...'
                          : riderIsBlocked
                            ? 'Save Unblock'
                            : 'Save Block'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
