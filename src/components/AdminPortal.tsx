import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  BellRing,
  Calendar,
  Car,
  CheckCircle2,
  ClipboardList,
  Clock,
  Cloud,
  CreditCard,
  Crown,
  Download,
  ExternalLink,
  FileCheck2,
  KeyRound,
  Landmark,
  Lock,
  LogOut,
  MapPin,
  Navigation,
  Pencil,
  Phone,
  Power,
  Receipt,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  AdminActivityCategory,
  AdminActivityLog,
  AppStateSnapshot,
  DriverEmploymentStatus,
  DriverProfile,
  RideRecord,
  UserAccount,
  UserRole,
} from '../shared/types';
import { ReceiptCardModal } from './ReceiptCardModal';
import { validatePasswordStrength } from '../shared/passwordPolicy';
import {
  calculateDriverDailyNet,
  getBusinessDateString,
  getRideStatusLifecycleRank,
  getScheduledDispatchOpenAt,
  isDriverRegularQueueEligible,
  isDriverVipQueueEligible,
  isPrematureFutureScheduledCompletion,
  isRideStatusTerminal,
  isScheduledRidePastExpired,
  isScheduledRideReadyForDispatch,
  isSupervisorVetSrDriver,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
} from '../shared/pricing';
import {
  DELETED_ACCOUNTS_UPDATED_EVENT,
  mergeServerDeletedAccountsToLocal,
  readLocalDeletedAccounts,
  type LocalDeletedAccountEntry,
} from '../utils/deletedAccountsStore';
import {
  canApproveCashOwedCheckout,
  getAdminPermissionSummary,
  isFullAdminAccount,
  isJackAdmin,
  isLimitedChatRefundAdmin,
  LIMITED_ADMIN_MAX_REFUND_DOLLARS,
} from '../shared/adminPermissions';
import { buildGoogleMapsLocationUrls } from '../utils/alarmAudio';
import { LiveMap } from './LiveMap';
import { AdminChatPanel } from './AdminChatPanel';
import { AdminAnalyticsPanel } from './AdminAnalyticsPanel';
import { AdminTransactionsPanel } from './AdminTransactionsPanel';
import { AdminRiderProfilesPanel } from './AdminRiderProfilesPanel';
import { AdminOnboardingPortal } from './AdminOnboardingPortal';
import { AdminLaunchReadinessPanel } from './AdminLaunchReadinessPanel';
import { AdminAdminsPanel } from './AdminAdminsPanel';
import { AdminDriversPanel } from './AdminDriversPanel';
import { AdminDriverCheckoutPanel } from './AdminDriverCheckoutPanel';
import {
  AnimatedRideCardList,
  AnimatedRideCardPresence,
} from './AnimatedRideCardList';
import { AdminRideEditModal } from './AdminRideEditModal';
import type { AdminTransactionRange } from '../shared/types';
import { useFirebase } from '../contexts/FirebaseContext';
import {
  readLocalTerminalRides,
  recordLocalTerminalRide,
  removeLocalTerminalRide,
  removeLocalTerminalRidesBatch,
  TERMINAL_RIDES_UPDATED_EVENT,
} from '../utils/terminalRidesStore';

interface AdminPortalProps {
  state: AppStateSnapshot;
  activeAdmin: UserAccount;
  authToken: string;
  focusChatNonce?: number;
  onSignOut: () => void;
  onRefresh: () => Promise<void>;
  onSwitchToDriverView?: (driverId: string) => void;
}

type AdminTab =
  | 'onboarding'
  | 'driver_checkout'
  | 'admins'
  | 'drivers'
  | 'riders'
  | 'transactions'
  | 'analytics'
  | 'activity'
  | 'fleet'
  | 'scheduled'
  | 'reconciliation'
  | 'chat'
  | 'launch';

const ACTIVITY_CATEGORY_META: Record<
  AdminActivityCategory,
  { label: string; badgeClass: string }
> = {
  refund_billing: {
    label: 'Refunds & Billing',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  queue_override: {
    label: 'Queue Override',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  driver_status: {
    label: 'Driver Status',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-200',
  },
  onboarding_docs: {
    label: 'Onboarding & Docs',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  guest_approval: {
    label: 'Guest Approval',
    badgeClass: 'bg-purple-50 text-purple-800 border-purple-200',
  },
  blocks_discounts: {
    label: 'Blocks & Discounts',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  security_auth: {
    label: 'Security & Passwords',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  },
};

const EMPLOYMENT_STATUS_LABELS: Record<DriverEmploymentStatus, string> = {
  active: 'Active',
  new_hire: 'New Hire',
  temp_driver: 'Temporary Driver (Inactive)',
  suspended: 'Suspended',
  terminated: 'Terminated (Blocks ALL Apps)',
  voluntary_quit: 'Voluntary Quit',
  voluntary_termination: 'Voluntary Termination (Not Blocked)',
  rehireable_termination: 'Rehireable Termination (Not Blocked)',
};

export const AdminPortal: React.FC<AdminPortalProps> = ({
  state,
  activeAdmin,
  authToken,
  focusChatNonce,
  onSignOut,
  onRefresh,
  onSwitchToDriverView,
}) => {
  // Strict RBAC Permissions:
  // - Full Admins (Jack Hardy & Mandi Bonnette): Complete Admin Portal access
  // - Admin Only accounts (Gage, Alex, and anyone labeled Admin Only): Live Fleet, Scheduled Rides, Supervisor Chat, Riders, and Transactions (refunds up to $25.00 max)
  const isJackOwner = isJackAdmin(activeAdmin);
  const isLimitedAdmin = isJackOwner ? false : isLimitedChatRefundAdmin(activeAdmin);
  const isMainAdmin = isJackOwner || isFullAdminAccount(activeAdmin);
  const canAccessFullOps = isJackOwner || !isLimitedAdmin;
  const canAccessOnboarding = isJackOwner || isMainAdmin;
  const canAccessDriverCheckout = isJackOwner || canApproveCashOwedCheckout(activeAdmin); // Jack Hardy & Mandi Bonnette (Cash Out to Admin)
  const canAccessCompliance = isJackOwner || isMainAdmin;
  const canAccessActivityLog = isJackOwner || isMainAdmin;
  const canAccessLaunch = isJackOwner || isMainAdmin;
  const canAccessSupervisorChat = true; // ALL Admins have access to Supervisor Chat
  const adminPermissionBadge = isJackOwner
    ? 'Master Owner · Unrestricted Full Access'
    : getAdminPermissionSummary(activeAdmin);

  const [tab, setTab] = useState<AdminTab>(() =>
    isLimitedAdmin ? 'fleet' : canAccessOnboarding ? 'onboarding' : 'fleet'
  );
  const [transactionRange, setTransactionRange] = useState<AdminTransactionRange>('daily');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [squareStatus, setSquareStatus] = useState<{
    configured: boolean;
    connected: boolean;
    environment: 'production';
    hasAccessToken: boolean;
    hasApplicationId: boolean;
    hasLocationId: boolean;
    hasEnvironment: boolean;
    environmentMismatch: boolean;
    locationId: string | null;
    locationName: string | null;
    cardProcessingEnabled: boolean;
    error: string | null;
  } | null>(null);
  const [squareStatusLoading, setSquareStatusLoading] = useState(false);
  const [incidentQuoteDrafts, setIncidentQuoteDrafts] = useState<
    Record<string, { amount: string; vendorName: string; quoteNotes: string }>
  >({});
  const [directIncidentRideId, setDirectIncidentRideId] = useState<string>('');
  const [directIncidentType, setDirectIncidentType] = useState<'cleanup' | 'vehicle_damage'>(
    'cleanup'
  );
  const [directIncidentVendor, setDirectIncidentVendor] = useState<string>('');
  const [directIncidentAmount, setDirectIncidentAmount] = useState<string>('');
  const [directIncidentNotes, setDirectIncidentNotes] = useState<string>('');
  const [incidentBusyId, setIncidentBusyId] = useState<string | null>(null);
  const [receiptModalRide, setReceiptModalRide] = useState<RideRecord | null>(null);
  const [editingRideId, setEditingRideId] = useState<string | null>(null);
  const [showPastScheduledRides, setShowPastScheduledRides] = useState(false);
  const [localTerminalRides, setLocalTerminalRides] = useState(() => readLocalTerminalRides());
  useEffect(() => {
    const syncLocal = () => setLocalTerminalRides(readLocalTerminalRides());
    window.addEventListener(TERMINAL_RIDES_UPDATED_EVENT, syncLocal);
    window.addEventListener('storage', syncLocal);
    return () => {
      window.removeEventListener(TERMINAL_RIDES_UPDATED_EVENT, syncLocal);
      window.removeEventListener('storage', syncLocal);
    };
  }, []);
  const allIncidentCharges = useMemo(
    () => state.incidentCharges || [],
    [state.incidentCharges]
  );
  const pendingIncidentCharges = useMemo(
    () => allIncidentCharges.filter((i) => i.status === 'reported'),
    [allIncidentCharges]
  );

  const fetchSquareAdminStatus = useCallback(async () => {
    if (!authToken) return;
    setSquareStatusLoading(true);
    try {
      const res = await fetch('/api/admin/payments/square/status', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const data = await res.json();
        setSquareStatus(data);
      }
    } catch {
      // ignore transient network failure
    } finally {
      setSquareStatusLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    if (tab === 'reconciliation') {
      void fetchSquareAdminStatus();
    }
  }, [tab, fetchSquareAdminStatus]);

  const {
    user: firebaseUser,
    authBusy: firebaseAuthBusy,
    isCloudAdminVerified,
    cloudStaffRoster,
    cloudStaffLoaded,
    cloudRiderDirectory,
    cloudRidersLoaded,
    cloudScheduledRides,
    cloudScheduledRidesLoaded,
    cloudDeletedAccounts,
    cloudDeletedAccountsLoaded,
    cloudRideLedger,
    cloudRideLedgerLoaded,
    signInWithGoogle,
    saveCloudStaffRecord,
    deleteCloudStaffRecord,
    saveCloudRiderRecord,
    deleteCloudRiderRecord,
    saveCloudScheduledRideRecord,
    deleteCloudScheduledRideRecord,
    saveCloudDeletedAccountTombstone,
    saveCloudRideLedgerRecord,
    deleteCloudRideLedgerRecord,
  } = useFirebase();
  const cloudSyncInFlightRef = useRef(false);
  const localTombstoneSyncInFlightRef = useRef(false);
  const backedUpStaffIdsRef = useRef<Set<string>>(new Set());
  const backedUpRiderFingerprintRef = useRef<Map<string, string>>(new Map());
  const backedUpScheduledFingerprintRef = useRef<Map<string, string>>(new Map());
  const backedUpRideLedgerFingerprintRef = useRef<Map<string, string>>(new Map());
  const cleanedTombstoneCloudIdsRef = useRef<Set<string>>(new Set());
  const syncedLocalTombstonesToServerRef = useRef<Set<string>>(new Set());
  const syncedTombstonesToCloudRef = useRef<Set<string>>(new Set());
  const [localDeletedAccounts, setLocalDeletedAccounts] = useState<LocalDeletedAccountEntry[]>(() =>
    readLocalDeletedAccounts()
  );
  const [manualCloudRestoring, setManualCloudRestoring] = useState(false);

  const handleManualRestoreAllFromCloud = useCallback(async () => {
    if (!isCloudAdminVerified || !authToken || manualCloudRestoring) return;
    setManualCloudRestoring(true);
    setErrorMsg(null);
    try {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      };
      const isPurgedRec = (riderName?: string | null, riderId?: string | null, rideId?: string | null) =>
        String(riderName || '').trim().toLowerCase() === 'square customer' ||
        String(riderId || '').trim() === 'rider-sq-28btw8t5Khfc' ||
        String(rideId || '').trim() === 'ride-1797472763142-ihv40';

      let restoredStaff = 0;
      let restoredRiders = 0;
      let restoredScheduled = 0;
      let restoredLedger = 0;

      if (cloudStaffRoster.length > 0) {
        const resp = await fetch('/api/admin/staff/sync-from-cloud', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ records: cloudStaffRoster }),
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          restoredStaff = Number(data.restoredCount || 0);
        }
      }

      const validRiders = cloudRiderDirectory.filter(
        (r) =>
          String(r.name || '').trim().toLowerCase() !== 'square customer' &&
          r.riderId !== 'rider-sq-28btw8t5Khfc'
      );
      if (validRiders.length > 0) {
        const resp = await fetch('/api/admin/riders/sync-from-cloud', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ records: validRiders }),
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          restoredRiders = Number(data.restoredCount || 0);
        }
      }

      const validScheduled = cloudScheduledRides.filter(
        (r) => r.rideId && !isPurgedRec(r.riderName, r.riderId, r.rideId)
      );
      if (validScheduled.length > 0) {
        const resp = await fetch('/api/admin/scheduled-rides/sync-from-cloud', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ records: validScheduled }),
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          restoredScheduled = Number(data.restoredCount || 0);
        }
      }

      const validLedger = cloudRideLedger.filter(
        (r) => r.rideId && !isPurgedRec(r.riderName, r.riderId, r.rideId)
      );
      if (validLedger.length > 0) {
        const resp = await fetch('/api/admin/rides/sync-from-cloud', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ records: validLedger }),
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          restoredLedger = Number(data.restoredCount || 0);
        }
      }

      await onRefresh();
      const totalRides = restoredScheduled + restoredLedger;
      const totalAccounts = restoredStaff + restoredRiders;
      if (totalRides > 0 || totalAccounts > 0) {
        setNotice(
          `Restored ${totalRides} ride(s) (${restoredScheduled} scheduled, ${restoredLedger} ledger) and ${totalAccounts} account(s) from Permanent Cloud Backup.`
        );
      } else {
        setNotice(
          `Cloud Backup verified — all ${validScheduled.length} cloud scheduled ride(s) and ${validLedger.length} cloud ride record(s) are already synced on this server.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to restore from Cloud Backup right now.');
    } finally {
      setManualCloudRestoring(false);
    }
  }, [
    isCloudAdminVerified,
    authToken,
    manualCloudRestoring,
    cloudStaffRoster,
    cloudRiderDirectory,
    cloudScheduledRides,
    cloudRideLedger,
    onRefresh,
  ]);

  useEffect(() => {
    const refreshLocalTombstones = () => {
      setLocalDeletedAccounts(readLocalDeletedAccounts());
    };
    window.addEventListener(DELETED_ACCOUNTS_UPDATED_EVENT, refreshLocalTombstones);
    window.addEventListener('storage', refreshLocalTombstones);
    return () => {
      window.removeEventListener(DELETED_ACCOUNTS_UPDATED_EVENT, refreshLocalTombstones);
      window.removeEventListener('storage', refreshLocalTombstones);
    };
  }, []);

  // Independent Permanent Deletion Tombstone Sync: runs for Main Admins EVEN BEFORE Google Cloud sign-in,
  // guaranteeing that any rider/staff explicitly erased by an Admin never reappears after a server restart.
  useEffect(() => {
    if (!isMainAdmin || !authToken) return;
    if (localTombstoneSyncInFlightRef.current) return;

    const unsyncedLocal = localDeletedAccounts.filter(
      (t) => !syncedLocalTombstonesToServerRef.current.has(`${t.accountType}:${t.accountId}`)
    );
    if (unsyncedLocal.length === 0 && state.users.length > 0) {
      // Still check once if any currently visible rider matches a local tombstone
      const localRiderIds = new Set(
        localDeletedAccounts.filter((t) => t.accountType === 'rider').map((t) => t.accountId)
      );
      const localRiderPhones = new Set(
        localDeletedAccounts
          .filter((t) => t.accountType === 'rider' && t.phoneDigits)
          .map((t) => t.phoneDigits)
      );
      const resurrectedRider = state.users.some((u) => {
        if (u.role !== 'rider') return false;
        const phone10 = String(u.phone || '').replace(/\D/g, '').slice(-10);
        return localRiderIds.has(u.id) || (Boolean(phone10) && localRiderPhones.has(phone10));
      });
      if (!resurrectedRider) return;
    }

    localTombstoneSyncInFlightRef.current = true;
    const syncLocalTombstones = async () => {
      try {
        const tombResp = await fetch('/api/admin/deleted-accounts', {
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${authToken}` },
        });
        const serverKnownKeys = new Set<string>();
        if (tombResp.ok) {
          const tombData = (await tombResp.json().catch(() => ({}))) as {
            deletedAccounts?: Array<{
              accountId: string;
              accountType: 'staff' | 'rider';
              phoneDigits?: string | null;
              name?: string | null;
              deletedAt?: string;
            }>;
          };
          const serverList = tombData.deletedAccounts || [];
          mergeServerDeletedAccountsToLocal(serverList);
          for (const t of serverList) {
            serverKnownKeys.add(`${t.accountType}:${t.accountId}`);
          }
        }
        const toPush = localDeletedAccounts.filter(
          (t) => !serverKnownKeys.has(`${t.accountType}:${t.accountId}`)
        );
        if (toPush.length > 0) {
          const pushResp = await fetch('/api/admin/deleted-accounts/sync', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ tombstones: toPush }),
          });
          if (pushResp.ok) {
            const pushData = (await pushResp.json().catch(() => ({}))) as {
              removedCount?: number;
            };
            for (const t of toPush) {
              syncedLocalTombstonesToServerRef.current.add(`${t.accountType}:${t.accountId}`);
            }
            if (Number(pushData.removedCount || 0) > 0) {
              await onRefresh();
            }
          }
        } else {
          for (const t of localDeletedAccounts) {
            syncedLocalTombstonesToServerRef.current.add(`${t.accountType}:${t.accountId}`);
          }
        }
      } catch {
        // Retry automatically on next state refresh
      } finally {
        localTombstoneSyncInFlightRef.current = false;
      }
    };
    void syncLocalTombstones();
  }, [isMainAdmin, authToken, localDeletedAccounts, state.users, onRefresh]);

  // Automatically restore any cloud-backed Admins, Drivers, Riders, Scheduled Rides, and Full Ride/Square Ledger
  // missing from the server (e.g. after server reboot, container reset, or app republish) while strictly honoring
  // permanent Admin deletion tombstones (local + server + Cloud Firestore /deletedAccounts) and mirroring saved
  // profiles, scheduled rides, and all rides/Square transactions to Cloud Firestore.
  // NEVER auto-purges any account, password, ride, or transaction.
  useEffect(() => {
    if (
      !isMainAdmin ||
      !isCloudAdminVerified ||
      !cloudStaffLoaded ||
      !cloudRidersLoaded ||
      !cloudScheduledRidesLoaded ||
      !cloudDeletedAccountsLoaded ||
      !cloudRideLedgerLoaded ||
      !authToken
    ) {
      return;
    }
    if (cloudSyncInFlightRef.current) return;

    const serverStaffUsers = state.users.filter(
      (u) => u.id !== 'admin-2' && (u.role === 'driver' || u.role === 'admin' || u.role === 'co_admin')
    );
    const serverStaffIds = new Set(serverStaffUsers.map((u) => u.id));
    const serverStaffPhones = new Set(
      serverStaffUsers.map((u) => String(u.phone || '').replace(/\D/g, '').slice(-10)).filter(Boolean)
    );
    const cloudStaffIds = new Set(cloudStaffRoster.map((c) => c.staffId));

    const candidateMissingStaffOnServer = cloudStaffRoster.filter((rec) => {
      if (!rec.staffId || rec.staffId === 'admin-2') return false;
      const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
      return !serverStaffIds.has(rec.staffId) && (!phoneKey || !serverStaffPhones.has(phoneKey));
    });
    const missingStaffInCloud = serverStaffUsers.filter(
      (u) => !cloudStaffIds.has(u.id) && !backedUpStaffIdsRef.current.has(u.id)
    );

    // Combine permanent tombstones from both local browser storage AND Cloud Firestore /deletedAccounts
    const combinedDeletedStaffIds = new Set<string>();
    const combinedDeletedStaffPhones = new Set<string>();
    const combinedDeletedRiderIds = new Set<string>();
    const combinedDeletedRiderPhones = new Set<string>();
    const cloudTombstoneKeySet = new Set<string>();

    for (const t of localDeletedAccounts) {
      if (t.accountType === 'staff') {
        combinedDeletedStaffIds.add(t.accountId);
        if (t.phoneDigits) combinedDeletedStaffPhones.add(t.phoneDigits);
      } else if (t.accountType === 'rider') {
        combinedDeletedRiderIds.add(t.accountId);
        if (t.phoneDigits) combinedDeletedRiderPhones.add(t.phoneDigits);
      }
    }
    for (const t of cloudDeletedAccounts) {
      cloudTombstoneKeySet.add(`${t.accountType}:${t.accountId}`);
      if (t.accountType === 'staff') {
        combinedDeletedStaffIds.add(t.accountId);
        if (t.phoneDigits) combinedDeletedStaffPhones.add(t.phoneDigits);
      } else if (t.accountType === 'rider') {
        combinedDeletedRiderIds.add(t.accountId);
        if (t.phoneDigits) combinedDeletedRiderPhones.add(t.phoneDigits);
      }
    }

    const serverRiderUsers = state.users.filter((u) => {
      if (u.role !== 'rider') return false;
      const phoneKey = String(u.phone || '').replace(/\D/g, '').slice(-10);
      if (combinedDeletedRiderIds.has(u.id)) return false;
      if (phoneKey && combinedDeletedRiderPhones.has(phoneKey)) return false;
      return true;
    });
    const serverRiderById = new Map(serverRiderUsers.map((u) => [u.id, u]));
    const serverRiderByPhone = new Map(
      serverRiderUsers
        .map((u) => [String(u.phone || '').replace(/\D/g, '').slice(-10), u] as const)
        .filter(([k]) => Boolean(k))
    );

    const staleCloudTombstoneRiders = cloudRiderDirectory.filter((rec) => {
      const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
      const isDeleted =
        combinedDeletedRiderIds.has(rec.riderId) ||
        (Boolean(phoneKey) && combinedDeletedRiderPhones.has(phoneKey));
      return isDeleted && !cleanedTombstoneCloudIdsRef.current.has(`rider:${rec.riderId}`);
    });

    const unsyncedTombstonesToServer = [
      ...localDeletedAccounts.map((t) => ({
        accountId: t.accountId,
        accountType: t.accountType,
        phoneDigits: t.phoneDigits,
        name: t.name,
      })),
      ...cloudDeletedAccounts.map((t) => ({
        accountId: t.accountId,
        accountType: t.accountType,
        phoneDigits: t.phoneDigits,
        name: t.name,
      })),
    ].filter(
      (t) => !syncedLocalTombstonesToServerRef.current.has(`${t.accountType}:${t.accountId}`)
    );

    const unsyncedTombstonesToCloud = localDeletedAccounts.filter(
      (t) =>
        !cloudTombstoneKeySet.has(`${t.accountType}:${t.accountId}`) &&
        !syncedTombstonesToCloudRef.current.has(`${t.accountType}:${t.accountId}`)
    );

    const candidateRidersToSyncFromCloud = cloudRiderDirectory.filter((rec) => {
      if (!rec.riderId || rec.riderId === 'admin-2') return false;
      const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
      if (
        combinedDeletedRiderIds.has(rec.riderId) ||
        (Boolean(phoneKey) && combinedDeletedRiderPhones.has(phoneKey))
      ) {
        return false;
      }
      const localMatch =
        serverRiderById.get(rec.riderId) || (phoneKey ? serverRiderByPhone.get(phoneKey) : undefined);
      if (!localMatch) return true;
      const cloudUpdatedMs = Number(rec.updatedAtMs || 0);
      const localUpdatedMs = localMatch.updatedAt ? Date.parse(localMatch.updatedAt) || 0 : 0;
      const cloudHasSpecialState =
        Boolean(rec.isVip) || Boolean(rec.mjsddsEnabled) || Boolean(rec.isBlocked) || Boolean(rec.isBanned);
      const localHasSpecialState =
        Boolean(localMatch.isVip) ||
        Boolean(localMatch.mjsddsEnabled) ||
        Boolean(localMatch.isBlocked) ||
        Boolean(localMatch.isBanned);
      const fieldsDiffer =
        Boolean(rec.isVip) !== Boolean(localMatch.isVip) ||
        Boolean(rec.mjsddsEnabled) !== Boolean(localMatch.mjsddsEnabled) ||
        Number(rec.mjsddsDiscountAmount || 0) !== Number(localMatch.mjsddsDiscountAmount || 0) ||
        Boolean(rec.isBlocked) !== Boolean(localMatch.isBlocked) ||
        Boolean(rec.isBanned) !== Boolean(localMatch.isBanned);
      const cloudIsNewer =
        cloudUpdatedMs > localUpdatedMs + 2000 ||
        (localUpdatedMs === 0 && cloudHasSpecialState && !localHasSpecialState);
      return cloudIsNewer && fieldsDiffer;
    });

    const cloudRiderById = new Map(cloudRiderDirectory.map((c) => [c.riderId, c]));
    const ridersNeedBackupCheck = serverRiderUsers.some((r) => {
      const phoneKey = String(r.phone || '').replace(/\D/g, '').slice(-10);
      if (combinedDeletedRiderIds.has(r.id) || (phoneKey && combinedDeletedRiderPhones.has(phoneKey))) {
        return false;
      }
      const existingCloud = cloudRiderById.get(r.id);
      if (!existingCloud) return true;
      const cloudUpdatedMs = Number(existingCloud.updatedAtMs || 0);
      const localUpdatedMs = r.updatedAt ? Date.parse(r.updatedAt) || 0 : 0;
      if (cloudUpdatedMs > localUpdatedMs + 2000) return false;
      const localKey = `${r.name}|${r.phone}|${r.email}|${r.homeAddress}|${r.billingAddress || ''}|${Boolean(r.isVip)}|${Boolean(r.mjsddsEnabled)}|${Number(r.mjsddsDiscountAmount || 0)}|${Boolean(r.isBlocked)}|${Boolean(r.isBanned)}|${Number(r.unpaidBalance || 0)}|${r.cardLast4 || ''}|${r.cardBrand || ''}|${Boolean(r.cardAuthorized)}|${r.preferredDriverId || ''}|${Boolean(existingCloud?.passwordHash)}`;
      return backedUpRiderFingerprintRef.current.get(r.id) !== localKey;
    });

    const serverScheduledRides = state.rides.filter((r) => r.isScheduled);
    const serverRideById = new Map(state.rides.map((r) => [r.id, r]));
    const serverScheduledById = new Map(serverScheduledRides.map((r) => [r.id, r]));
    const missingScheduledRidesOnServer = cloudScheduledRides.filter((rec) => {
      if (!rec.rideId) return false;
      if (cleanedTombstoneCloudIdsRef.current.has(`scheduled:${rec.rideId}`)) return false;
      const localRide = serverScheduledById.get(rec.rideId);
      if (!localRide) return true;
      const prematureFutureComplete = isPrematureFutureScheduledCompletion(
        { isScheduled: true, scheduledFor: localRide.scheduledFor || rec.scheduledFor },
        rec.status
      );
      if (
        !prematureFutureComplete &&
        getRideStatusLifecycleRank(rec.status) > getRideStatusLifecycleRank(localRide.status)
      ) {
        return true;
      }
      if (
        !isRideStatusTerminal(localRide.status) &&
        Boolean(rec.scheduledAccepted) &&
        !Boolean(localRide.scheduledAccepted)
      ) {
        return true;
      }
      return false;
    });
    const cloudScheduledById = new Map(cloudScheduledRides.map((c) => [c.rideId, c]));
    const scheduledRidesNeedBackupCheck = serverScheduledRides.some((sr) => {
      const existingCloud = cloudScheduledById.get(sr.id);
      const cloudPrematureFutureComplete = Boolean(
        existingCloud &&
          isPrematureFutureScheduledCompletion(
            { isScheduled: true, scheduledFor: sr.scheduledFor || existingCloud.scheduledFor },
            existingCloud.status
          )
      );
      if (
        existingCloud &&
        !cloudPrematureFutureComplete &&
        getRideStatusLifecycleRank(existingCloud.status) > getRideStatusLifecycleRank(sr.status)
      ) {
        return false;
      }
      const localKey = `${sr.status}|${sr.driverId || ''}|${sr.driverName || ''}|${Boolean(sr.scheduledAccepted)}|${sr.scheduledFor || ''}|${sr.pickupAddress}|${sr.dropoffAddress}|${Number(sr.totalFare || 0)}|${Number(sr.driverShare || 0)}|${Number(sr.companyShare || 0)}`;
      return (
        !existingCloud ||
        cloudPrematureFutureComplete ||
        backedUpScheduledFingerprintRef.current.get(sr.id) !== localKey
      );
    });

    // Full Ride & Square Ledger Cloud Sync checks
    const isPurgedCloudRide = (
      riderName?: string | null,
      riderId?: string | null,
      rideId?: string | null
    ): boolean =>
      String(riderName || '').trim().toLowerCase() === 'square customer' ||
      String(riderId || '').trim() === 'rider-sq-28btw8t5Khfc' ||
      String(rideId || '').trim() === 'ride-1797472763142-ihv40';

    const staleSquareCustomerCloudRides = cloudRideLedger.filter(
      (rec) =>
        Boolean(rec.rideId) &&
        isPurgedCloudRide(rec.riderName, rec.riderId, rec.rideId) &&
        !cleanedTombstoneCloudIdsRef.current.has(`rideLedger:${rec.rideId}`)
    );

    const cloudRideLedgerById = new Map(cloudRideLedger.map((c) => [c.rideId, c]));
    const missingRideLedgerOnServer = cloudRideLedger.filter((rec) => {
      if (!rec.rideId) return false;
      if (isPurgedCloudRide(rec.riderName, rec.riderId, rec.rideId)) return false;
      const localRide = serverRideById.get(rec.rideId);
      if (!localRide) return true;
      const prematureFutureComplete = isPrematureFutureScheduledCompletion(
        {
          isScheduled: Boolean(localRide.isScheduled || rec.isScheduled),
          scheduledFor: localRide.scheduledFor || rec.scheduledFor,
        },
        rec.status
      );
      if (
        !prematureFutureComplete &&
        getRideStatusLifecycleRank(rec.status) > getRideStatusLifecycleRank(localRide.status)
      ) {
        return true;
      }
      return false;
    });
    const rideLedgerNeedsBackupCheck = state.rides.some((r) => {
      if (isPurgedCloudRide(r.riderName, r.riderId, r.id)) return false;
      const existingCloud = cloudRideLedgerById.get(r.id);
      const cloudPrematureFutureComplete = Boolean(
        existingCloud &&
          isPrematureFutureScheduledCompletion(
            {
              isScheduled: Boolean(r.isScheduled || existingCloud.isScheduled),
              scheduledFor: r.scheduledFor || existingCloud.scheduledFor,
            },
            existingCloud.status
          )
      );
      if (
        existingCloud &&
        !cloudPrematureFutureComplete &&
        getRideStatusLifecycleRank(existingCloud.status) > getRideStatusLifecycleRank(r.status)
      ) {
        return false;
      }
      const localKey = `${r.status}|${r.driverId || ''}|${r.driverName || ''}|${r.pickupAddress}|${r.dropoffAddress}|${r.scheduledFor || ''}|${Number(r.totalFare || 0)}|${Number(r.tipAmount || 0)}|${Number(r.refundAmount || 0)}|${r.squarePaymentId || ''}|${r.completedAt || ''}`;
      return !existingCloud || backedUpRideLedgerFingerprintRef.current.get(r.id) !== localKey;
    });

    if (
      candidateMissingStaffOnServer.length === 0 &&
      missingStaffInCloud.length === 0 &&
      candidateRidersToSyncFromCloud.length === 0 &&
      staleCloudTombstoneRiders.length === 0 &&
      unsyncedTombstonesToServer.length === 0 &&
      unsyncedTombstonesToCloud.length === 0 &&
      !ridersNeedBackupCheck &&
      missingScheduledRidesOnServer.length === 0 &&
      !scheduledRidesNeedBackupCheck &&
      missingRideLedgerOnServer.length === 0 &&
      staleSquareCustomerCloudRides.length === 0 &&
      !rideLedgerNeedsBackupCheck
    ) {
      return;
    }

    cloudSyncInFlightRef.current = true;
    const runSync = async () => {
      try {
        // 1. Load permanent Admin deletion tombstones FIRST (union of server + local + Cloud Firestore /deletedAccounts)
        //    so deleted staff/riders can NEVER be re-uploaded or resurrected across Dev/Published containers or devices.
        const deletedStaffIds = new Set<string>(combinedDeletedStaffIds);
        const deletedStaffPhones = new Set<string>(combinedDeletedStaffPhones);
        const deletedRiderIds = new Set<string>(combinedDeletedRiderIds);
        const deletedRiderPhones = new Set<string>(combinedDeletedRiderPhones);
        const serverKnownTombstoneKeys = new Set<string>();
        const serverTombstonesList: Array<{
          accountId: string;
          accountType: 'staff' | 'rider';
          phoneDigits?: string | null;
          name?: string | null;
          deletedAt?: string;
        }> = [];

        const tombResp = await fetch('/api/admin/deleted-accounts', {
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (tombResp.ok) {
          const tombData = (await tombResp.json().catch(() => ({}))) as {
            deletedAccounts?: Array<{
              accountId: string;
              accountType: 'staff' | 'rider';
              phoneDigits?: string | null;
              name?: string | null;
              deletedAt?: string;
            }>;
          };
          const serverList = tombData.deletedAccounts || [];
          serverTombstonesList.push(...serverList);
          mergeServerDeletedAccountsToLocal([
            ...serverList,
            ...cloudDeletedAccounts.map((t) => ({
              accountId: t.accountId,
              accountType: t.accountType,
              phoneDigits: t.phoneDigits,
              name: t.name,
            })),
          ]);
          for (const t of serverList) {
            serverKnownTombstoneKeys.add(`${t.accountType}:${t.accountId}`);
            if (t.accountType === 'staff') {
              deletedStaffIds.add(t.accountId);
              if (t.phoneDigits) deletedStaffPhones.add(t.phoneDigits);
            } else if (t.accountType === 'rider') {
              deletedRiderIds.add(t.accountId);
              if (t.phoneDigits) deletedRiderPhones.add(t.phoneDigits);
            }
          }
        }

        // Push any Cloud or local tombstones missing on this server container (purges baked-in riders immediately!)
        const dedupServerPush = new Map<
          string,
          { accountId: string; accountType: 'rider' | 'staff'; phoneDigits: string; name: string }
        >();
        for (const t of unsyncedTombstonesToServer) {
          const key = `${t.accountType}:${t.accountId}`;
          if (!serverKnownTombstoneKeys.has(key)) {
            dedupServerPush.set(key, t);
          } else {
            syncedLocalTombstonesToServerRef.current.add(key);
          }
        }
        const tombstonesMissingOnServer = Array.from(dedupServerPush.values());
        let removedStaleRidersFromServer = false;
        if (tombstonesMissingOnServer.length > 0) {
          const syncTombResp = await fetch('/api/admin/deleted-accounts/sync', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ tombstones: tombstonesMissingOnServer }),
          });
          if (syncTombResp.ok) {
            const syncTombData = (await syncTombResp.json().catch(() => ({}))) as {
              removedCount?: number;
            };
            for (const t of tombstonesMissingOnServer) {
              syncedLocalTombstonesToServerRef.current.add(`${t.accountType}:${t.accountId}`);
            }
            if (Number(syncTombData.removedCount || 0) > 0) {
              removedStaleRidersFromServer = true;
            }
          }
        }

        // Mirror any server or local tombstones missing in Cloud Firestore /deletedAccounts
        const tombstonesToMirrorCloud = [
          ...unsyncedTombstonesToCloud.map((t) => ({
            accountId: t.accountId,
            accountType: t.accountType,
            phoneDigits: t.phoneDigits,
            name: t.name,
          })),
          ...serverTombstonesList
            .filter(
              (t) =>
                !cloudTombstoneKeySet.has(`${t.accountType}:${t.accountId}`) &&
                !syncedTombstonesToCloudRef.current.has(`${t.accountType}:${t.accountId}`)
            )
            .map((t) => ({
              accountId: t.accountId,
              accountType: t.accountType,
              phoneDigits: String(t.phoneDigits || ''),
              name: String(t.name || ''),
            })),
        ];
        for (const t of tombstonesToMirrorCloud) {
          const key = `${t.accountType}:${t.accountId}`;
          if (syncedTombstonesToCloudRef.current.has(key)) continue;
          const ok = await saveCloudDeletedAccountTombstone({
            accountId: t.accountId,
            accountType: t.accountType,
            phoneDigits: t.phoneDigits,
            name: t.name,
            deletedBy: activeAdmin.name,
          });
          if (ok) {
            syncedTombstonesToCloudRef.current.add(key);
          }
        }

        // Remove any stale Firestore docs for explicitly Admin-deleted staff (e.g., Alex Massey)
        for (const rec of cloudStaffRoster) {
          const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
          const isTombstoned =
            deletedStaffIds.has(rec.staffId) || (Boolean(phoneKey) && deletedStaffPhones.has(phoneKey));
          if (isTombstoned && !cleanedTombstoneCloudIdsRef.current.has(`staff:${rec.staffId}`)) {
            cleanedTombstoneCloudIdsRef.current.add(`staff:${rec.staffId}`);
            await deleteCloudStaffRecord(rec.staffId);
          }
        }

        // Remove any stale Firestore docs for explicitly Admin-deleted riders
        for (const rec of cloudRiderDirectory) {
          const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
          const isTombstoned =
            deletedRiderIds.has(rec.riderId) || (Boolean(phoneKey) && deletedRiderPhones.has(phoneKey));
          if (isTombstoned && !cleanedTombstoneCloudIdsRef.current.has(`rider:${rec.riderId}`)) {
            cleanedTombstoneCloudIdsRef.current.add(`rider:${rec.riderId}`);
            await deleteCloudRiderRecord(rec.riderId);
          }
        }

        const missingStaffOnServer = candidateMissingStaffOnServer.filter((rec) => {
          const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
          return !deletedStaffIds.has(rec.staffId) && (!phoneKey || !deletedStaffPhones.has(phoneKey));
        });

        const missingRidersOnServer = candidateRidersToSyncFromCloud.filter((rec) => {
          const phoneKey = String(rec.phone || '').replace(/\D/g, '').slice(-10);
          return !deletedRiderIds.has(rec.riderId) && (!phoneKey || !deletedRiderPhones.has(phoneKey));
        });

        let restoredStaffCount = 0;
        let restoredRiderCount = 0;

        if (missingStaffOnServer.length > 0) {
          const resp = await fetch('/api/admin/staff/sync-from-cloud', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ records: missingStaffOnServer }),
          });
          if (resp.ok) {
            const data = await resp.json().catch(() => ({}));
            restoredStaffCount = Number(data.restoredCount || 0);
            if (Array.isArray(data.tombstonedIds)) {
              for (const tid of data.tombstonedIds as string[]) {
                cleanedTombstoneCloudIdsRef.current.add(`staff:${tid}`);
                await deleteCloudStaffRecord(tid);
              }
            }
          }
        }

        if (missingRidersOnServer.length > 0) {
          const resp = await fetch('/api/admin/riders/sync-from-cloud', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ records: missingRidersOnServer }),
          });
          if (resp.ok) {
            const data = await resp.json().catch(() => ({}));
            restoredRiderCount = Number(data.restoredCount || 0);
            if (Array.isArray(data.tombstonedIds)) {
              for (const tid of data.tombstonedIds as string[]) {
                cleanedTombstoneCloudIdsRef.current.add(`rider:${tid}`);
                await deleteCloudRiderRecord(tid);
              }
            }
          }
        }

        let restoredScheduledCount = 0;
        if (missingScheduledRidesOnServer.length > 0) {
          const resp = await fetch('/api/admin/scheduled-rides/sync-from-cloud', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ records: missingScheduledRidesOnServer }),
          });
          if (resp.ok) {
            const data = await resp.json().catch(() => ({}));
            restoredScheduledCount = Number(data.restoredCount || 0);
            if (Array.isArray(data.purgedIds)) {
              for (const pid of data.purgedIds as string[]) {
                const cloudRec = cloudScheduledById.get(pid);
                if (
                  pid === 'ride-1797472763142-ihv40' ||
                  isPurgedCloudRide(cloudRec?.riderName, cloudRec?.riderId, pid)
                ) {
                  cleanedTombstoneCloudIdsRef.current.add(`scheduled:${pid}`);
                  await deleteCloudScheduledRideRecord(pid);
                }
              }
            }
          }
        }

        // Explicitly purged SQUARE CUSTOMER transactions: delete from Cloud Firestore /rideLedger permanently
        for (const staleSq of staleSquareCustomerCloudRides) {
          cleanedTombstoneCloudIdsRef.current.add(`rideLedger:${staleSq.rideId}`);
          await deleteCloudRideLedgerRecord(staleSq.rideId);
        }

        let restoredLedgerRidesCount = 0;
        if (missingRideLedgerOnServer.length > 0) {
          const resp = await fetch('/api/admin/rides/sync-from-cloud', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ records: missingRideLedgerOnServer }),
          });
          if (resp.ok) {
            const data = await resp.json().catch(() => ({}));
            restoredLedgerRidesCount = Number(data.restoredCount || 0);
            if (Array.isArray(data.purgedIds)) {
              for (const pid of data.purgedIds as string[]) {
                cleanedTombstoneCloudIdsRef.current.add(`rideLedger:${pid}`);
                await deleteCloudRideLedgerRecord(pid);
              }
            }
          }
        }

        if (
          restoredStaffCount > 0 ||
          restoredRiderCount > 0 ||
          restoredScheduledCount > 0 ||
          restoredLedgerRidesCount > 0
        ) {
          setNotice(
            `Restored ${restoredStaffCount} staff account(s), ${restoredRiderCount} rider account(s), and ${restoredScheduledCount + restoredLedgerRidesCount} ride(s) automatically from Permanent Cloud Backup.`
          );
          await onRefresh();
        } else if (removedStaleRidersFromServer) {
          await onRefresh();
        }

        if (missingStaffInCloud.length > 0) {
          const driverById = new Map(state.drivers.map((d) => [d.userId, d]));
          for (const u of missingStaffInCloud) {
            backedUpStaffIdsRef.current.add(u.id);
            const d = driverById.get(u.id);
            const classification: 'driver_only' | 'admin_only' | 'driver_and_admin' =
              u.role === 'driver'
                ? 'driver_only'
                : u.isAlsoDriver || (d && (d.isAdminDriver || d.isApproved))
                  ? 'driver_and_admin'
                  : 'admin_only';
            await saveCloudStaffRecord({
              staffId: u.id,
              name: u.name,
              phone: u.phone,
              email: u.email || '',
              role: u.role === 'admin' || u.role === 'co_admin' ? u.role : 'driver',
              adminTitle: u.adminTitle || '',
              classification,
              isAlsoDriver: Boolean(u.isAlsoDriver),
              isBanned: Boolean(u.isBanned),
              employmentStatus: d?.employmentStatus || 'active',
              vehicleMake: d?.vehicleMake || '',
              vehicleModel: d?.vehicleModel || '',
              vehicleYear: Number(d?.vehicleYear || 2024),
              vehicleColor: d?.vehicleColor || '',
              licensePlate: d?.licensePlate || '',
              driverLicenseNumber: d?.driverLicenseNumber || '',
              driverDob: d?.driverDob || '',
              licenseExpiry: d?.licenseExpiry || '',
              insuranceCompanyName: d?.insuranceCompanyName || '',
              insurancePolicyNumber: d?.insurancePolicyNumber || '',
              insuranceCoverageStart: d?.insuranceCoverageStart || '',
              insuranceExpiry: d?.insuranceExpiry || '',
              registrationExpiry: d?.registrationExpiry || '',
              regularRidesApproved: d ? (d.vipOnly ? false : d.regularRidesApproved !== false) : false,
              vipRidesApproved: Boolean(d?.vipOnly || d?.vipRidesApproved),
              vipOnly: Boolean(d?.vipOnly),
              subcontractorAcknowledged: Boolean(d?.subcontractorAcknowledged ?? true),
            });
          }
        }

        // Mirror all riders (including salted scrypt passwordHash & masked card metadata) to Cloud Firestore
        // CRITICAL: NEVER overwrite a newer Cloud Firestore record with older/default SQLite data!
        if (ridersNeedBackupCheck && serverRiderUsers.length > 0) {
          const snapResp = await fetch('/api/admin/riders/backup-snapshot', {
            credentials: 'same-origin',
            headers: { Authorization: `Bearer ${authToken}` },
          });
          if (snapResp.ok) {
            const snapData = (await snapResp.json().catch(() => ({}))) as {
              riders?: Array<{
                riderId: string;
                name: string;
                phone: string;
                email: string;
                homeAddress: string;
                billingAddress: string;
                isVip: boolean;
                mjsddsEnabled?: boolean;
                mjsddsDiscountAmount?: number;
                isBlocked: boolean;
                isBanned: boolean;
                unpaidBalance: number;
                referredByName: string;
                passwordHash: string;
                mustChangePassword: boolean;
                cardLast4: string;
                cardBrand: string;
                cardAuthorized: boolean;
                preferredDriverId: string;
                updatedAt?: string;
              }>;
            };
            for (const r of snapData.riders || []) {
              const rPhoneKey = String(r.phone || '').replace(/\D/g, '').slice(-10);
              if (
                deletedRiderIds.has(r.riderId) ||
                (Boolean(rPhoneKey) && deletedRiderPhones.has(rPhoneKey))
              ) {
                continue;
              }
              const existingCloud = cloudRiderById.get(r.riderId);
              const cloudUpdatedMs = Number(existingCloud?.updatedAtMs || 0);
              const localUpdatedMs = r.updatedAt ? Date.parse(r.updatedAt) || 0 : 0;
              const cloudHasSpecialState =
                Boolean(existingCloud?.isVip) ||
                Boolean(existingCloud?.mjsddsEnabled) ||
                Boolean(existingCloud?.isBlocked) ||
                Boolean(existingCloud?.isBanned);
              const localHasSpecialState =
                Boolean(r.isVip) ||
                Boolean(r.mjsddsEnabled) ||
                Boolean(r.isBlocked) ||
                Boolean(r.isBanned);
              // Safety guard: never overwrite a newer Cloud Firestore rider record with older/stale SQLite defaults
              if (
                existingCloud &&
                (cloudUpdatedMs > localUpdatedMs + 2000 ||
                  (localUpdatedMs === 0 && cloudHasSpecialState && !localHasSpecialState))
              ) {
                continue;
              }
              const needsWrite =
                !existingCloud ||
                existingCloud.name !== r.name ||
                existingCloud.phone !== r.phone ||
                existingCloud.email !== r.email ||
                existingCloud.homeAddress !== r.homeAddress ||
                existingCloud.billingAddress !== r.billingAddress ||
                Boolean(existingCloud.isVip) !== Boolean(r.isVip) ||
                Boolean(existingCloud.mjsddsEnabled) !== Boolean(r.mjsddsEnabled) ||
                Number(existingCloud.mjsddsDiscountAmount || 0) !== Number(r.mjsddsDiscountAmount || 0) ||
                Boolean(existingCloud.isBlocked) !== Boolean(r.isBlocked) ||
                Boolean(existingCloud.isBanned) !== Boolean(r.isBanned) ||
                Number(existingCloud.unpaidBalance || 0) !== Number(r.unpaidBalance || 0) ||
                (existingCloud.passwordHash || '') !== (r.passwordHash || '') ||
                Boolean(existingCloud.mustChangePassword) !== Boolean(r.mustChangePassword) ||
                (existingCloud.cardLast4 || '') !== (r.cardLast4 || '') ||
                (existingCloud.cardBrand || '') !== (r.cardBrand || '') ||
                Boolean(existingCloud.cardAuthorized) !== Boolean(r.cardAuthorized) ||
                (existingCloud.preferredDriverId || '') !== (r.preferredDriverId || '');

              const stateMatch = serverRiderUsers.find((u) => u.id === r.riderId);
              if (stateMatch) {
                const localKey = `${stateMatch.name}|${stateMatch.phone}|${stateMatch.email}|${stateMatch.homeAddress}|${stateMatch.billingAddress || ''}|${Boolean(stateMatch.isVip)}|${Boolean(stateMatch.mjsddsEnabled)}|${Number(stateMatch.mjsddsDiscountAmount || 0)}|${Boolean(stateMatch.isBlocked)}|${Boolean(stateMatch.isBanned)}|${Number(stateMatch.unpaidBalance || 0)}|${stateMatch.cardLast4 || ''}|${stateMatch.cardBrand || ''}|${Boolean(stateMatch.cardAuthorized)}|${stateMatch.preferredDriverId || ''}|${Boolean(r.passwordHash || existingCloud?.passwordHash)}`;
                backedUpRiderFingerprintRef.current.set(r.riderId, localKey);
              }

              if (needsWrite) {
                await saveCloudRiderRecord({
                  riderId: r.riderId,
                  name: r.name,
                  phone: r.phone,
                  email: r.email,
                  homeAddress: r.homeAddress,
                  billingAddress: r.billingAddress,
                  isVip: r.isVip,
                  mjsddsEnabled: Boolean(r.mjsddsEnabled),
                  mjsddsDiscountAmount: Number(r.mjsddsDiscountAmount || 0),
                  isBlocked: r.isBlocked,
                  isBanned: r.isBanned,
                  unpaidBalance: r.unpaidBalance,
                  referredByName: r.referredByName,
                  passwordHash: r.passwordHash,
                  mustChangePassword: r.mustChangePassword,
                  cardLast4: r.cardLast4,
                  cardBrand: r.cardBrand,
                  cardAuthorized: r.cardAuthorized,
                  preferredDriverId: r.preferredDriverId,
                });
              }
            }
          }
        }
        // Mirror all scheduled rides to Permanent Cloud Firestore Backup so they NEVER disappear on reboot/reset/update
        if (scheduledRidesNeedBackupCheck && serverScheduledRides.length > 0) {
          const snapResp = await fetch('/api/admin/scheduled-rides/backup-snapshot', {
            credentials: 'same-origin',
            headers: { Authorization: `Bearer ${authToken}` },
          });
          if (snapResp.ok) {
            const snapData = (await snapResp.json().catch(() => ({}))) as {
              scheduledRides?: Array<{
                rideId: string;
                riderId: string;
                riderName: string;
                riderPhone: string;
                isGuest: boolean;
                driverId: string;
                driverName: string;
                requestedDriverId: string;
                pickupAddress: string;
                pickupLat: number;
                pickupLng: number;
                dropoffAddress: string;
                dropoffLat: number;
                dropoffLng: number;
                scheduledFor: string;
                scheduledAccepted: boolean;
                scheduledAcceptedAt: string;
                scheduledDispatchLeadMinutes: number;
                status:
                  | 'pending_admin_approval'
                  | 'requested'
                  | 'accepted'
                  | 'queued'
                  | 'arrived'
                  | 'in_progress'
                  | 'at_stop'
                  | 'completed'
                  | 'cancelled_rider'
                  | 'cancelled_driver';
                paymentMethod: 'card' | 'cash';
                distanceMiles: number;
                durationMinutes: number;
                pickupDistanceFromMansfield: number;
                dropoffDistanceFromMansfield: number;
                baseMileageFee: number;
                baseTimeFee: number;
                pickupZoneFee: number;
                dropoffZoneFee: number;
                needsCarSeat: boolean;
                carSeatFee: number;
                outOfRangeFee: number;
                bookingFee: number;
                discountType: string;
                discountAmount: number;
                tipAmount: number;
                totalFare: number;
                driverShare: number;
                companyShare: number;
                receiptNumber: string;
                businessDate: string;
                bookedAt: string;
              }>;
            };
            for (const sr of snapData.scheduledRides || []) {
              const existingCloud = cloudScheduledById.get(sr.rideId);
              // STRICT MONOTONIC GUARD: Never overwrite a completed/cancelled (or more advanced) Cloud status
              // with a stale local 'requested'/'accepted' status from another server or device!
              if (
                existingCloud &&
                getRideStatusLifecycleRank(existingCloud.status) > getRideStatusLifecycleRank(sr.status)
              ) {
                continue;
              }
              const needsWrite =
                !existingCloud ||
                existingCloud.status !== sr.status ||
                (existingCloud.driverId || '') !== (sr.driverId || '') ||
                (existingCloud.driverName || '') !== (sr.driverName || '') ||
                Boolean(existingCloud.scheduledAccepted) !== Boolean(sr.scheduledAccepted) ||
                (existingCloud.scheduledFor || '') !== (sr.scheduledFor || '') ||
                existingCloud.pickupAddress !== sr.pickupAddress ||
                existingCloud.dropoffAddress !== sr.dropoffAddress ||
                Number(existingCloud.totalFare || 0) !== Number(sr.totalFare || 0) ||
                Number(existingCloud.driverShare || 0) !== Number(sr.driverShare || 0) ||
                Number(existingCloud.companyShare || 0) !== Number(sr.companyShare || 0);

              let mirrorOk = true;
              if (needsWrite) {
                mirrorOk = await saveCloudScheduledRideRecord(sr);
              }

              const stateMatch = serverScheduledRides.find((r) => r.id === sr.rideId);
              if (stateMatch && mirrorOk) {
                const localKey = `${stateMatch.status}|${stateMatch.driverId || ''}|${stateMatch.driverName || ''}|${Boolean(stateMatch.scheduledAccepted)}|${stateMatch.scheduledFor || ''}|${stateMatch.pickupAddress}|${stateMatch.dropoffAddress}|${Number(stateMatch.totalFare || 0)}|${Number(stateMatch.driverShare || 0)}|${Number(stateMatch.companyShare || 0)}`;
                backedUpScheduledFingerprintRef.current.set(sr.rideId, localKey);
              }
            }
          }
        }
        // Mirror all rides & Square transactions to Permanent Cloud Firestore /rideLedger
        // so Square-paid rides and daily rides NEVER disappear across container restarts!
        if (rideLedgerNeedsBackupCheck && state.rides.length > 0) {
          const snapResp = await fetch('/api/admin/rides/backup-snapshot', {
            credentials: 'same-origin',
            headers: { Authorization: `Bearer ${authToken}` },
          });
          if (snapResp.ok) {
            const snapData = (await snapResp.json().catch(() => ({}))) as {
              rides?: Array<{
                rideId: string;
                riderId: string;
                riderName: string;
                riderPhone: string;
                isGuest: boolean;
                isScheduled: boolean;
                scheduledFor: string;
                driverId: string;
                driverName: string;
                pickupAddress: string;
                pickupLat: number;
                pickupLng: number;
                dropoffAddress: string;
                dropoffLat: number;
                dropoffLng: number;
                status:
                  | 'pending_admin_approval'
                  | 'requested'
                  | 'accepted'
                  | 'queued'
                  | 'arrived'
                  | 'in_progress'
                  | 'at_stop'
                  | 'completed'
                  | 'cancelled_rider'
                  | 'cancelled_driver';
                paymentMethod: 'card' | 'cash';
                paymentProvider: 'card' | 'cash' | 'square';
                cardLast4: string;
                cardBrand: string;
                squarePaymentId: string;
                squareReceiptUrl: string;
                distanceMiles: number;
                durationMinutes: number;
                discountType: string;
                discountAmount: number;
                tipAmount: number;
                totalFare: number;
                driverShare: number;
                companyShare: number;
                refundAmount: number;
                receiptNumber: string;
                businessDate: string;
                bookedAt: string;
                completedAt: string;
              }>;
            };
            for (const lr of snapData.rides || []) {
              const existingCloud = cloudRideLedgerById.get(lr.rideId);
              if (
                existingCloud &&
                getRideStatusLifecycleRank(existingCloud.status) > getRideStatusLifecycleRank(lr.status)
              ) {
                continue;
              }
              const localKey = `${lr.status}|${lr.driverId || ''}|${lr.driverName || ''}|${lr.pickupAddress}|${lr.dropoffAddress}|${lr.scheduledFor || ''}|${Number(lr.totalFare || 0)}|${Number(lr.tipAmount || 0)}|${Number(lr.refundAmount || 0)}|${lr.squarePaymentId || ''}|${lr.completedAt || ''}`;
              const needsWrite =
                !existingCloud || backedUpRideLedgerFingerprintRef.current.get(lr.rideId) !== localKey;
              if (!needsWrite) continue;

              const mirrorOk = await saveCloudRideLedgerRecord({
                rideId: lr.rideId,
                riderId: lr.riderId,
                riderName: lr.riderName,
                riderPhone: lr.riderPhone,
                isGuest: lr.isGuest,
                isScheduled: lr.isScheduled,
                scheduledFor: lr.scheduledFor,
                driverId: lr.driverId,
                driverName: lr.driverName,
                pickupAddress: lr.pickupAddress,
                pickupLat: lr.pickupLat,
                pickupLng: lr.pickupLng,
                dropoffAddress: lr.dropoffAddress,
                dropoffLat: lr.dropoffLat,
                dropoffLng: lr.dropoffLng,
                status: lr.status,
                paymentMethod: lr.paymentMethod,
                paymentProvider: lr.paymentProvider,
                cardLast4: lr.cardLast4,
                cardBrand: lr.cardBrand,
                squarePaymentId: lr.squarePaymentId,
                squareReceiptUrl: lr.squareReceiptUrl,
                distanceMiles: lr.distanceMiles,
                durationMinutes: lr.durationMinutes,
                discountType: lr.discountType,
                discountAmount: lr.discountAmount,
                tipAmount: lr.tipAmount,
                totalFare: lr.totalFare,
                driverShare: lr.driverShare,
                companyShare: lr.companyShare,
                refundAmount: lr.refundAmount,
                receiptNumber: lr.receiptNumber,
                businessDate: lr.businessDate,
                bookedAt: lr.bookedAt,
                completedAt: lr.completedAt,
              });
              if (mirrorOk) {
                backedUpRideLedgerFingerprintRef.current.set(lr.rideId, localKey);
              }
            }
          }
        }
      } finally {
        cloudSyncInFlightRef.current = false;
      }
    };
    void runSync();
  }, [
    isMainAdmin,
    isCloudAdminVerified,
    cloudStaffLoaded,
    cloudRidersLoaded,
    cloudScheduledRidesLoaded,
    cloudDeletedAccountsLoaded,
    cloudRideLedgerLoaded,
    cloudStaffRoster,
    cloudRiderDirectory,
    cloudScheduledRides,
    cloudDeletedAccounts,
    cloudRideLedger,
    authToken,
    activeAdmin.name,
    state.users,
    state.drivers,
    state.rides,
    onRefresh,
    saveCloudStaffRecord,
    deleteCloudStaffRecord,
    saveCloudRiderRecord,
    deleteCloudRiderRecord,
    saveCloudScheduledRideRecord,
    deleteCloudScheduledRideRecord,
    saveCloudDeletedAccountTombstone,
    saveCloudRideLedgerRecord,
    deleteCloudRideLedgerRecord,
    localDeletedAccounts,
  ]);

  const maskedAdminLine = useMemo(() => {
    const digits = String(activeAdmin.phone || '').replace(/\D/g, '');
    return digits.length >= 4 ? `•••-•••-${digits.slice(-4)}` : 'Masked';
  }, [activeAdmin.phone]);

  useEffect(() => {
    if (!isMainAdmin && transactionRange === '12m') {
      setTransactionRange('90d');
    }
    if (isLimitedAdmin) {
      if (
        tab !== 'fleet' &&
        tab !== 'scheduled' &&
        tab !== 'chat' &&
        tab !== 'riders' &&
        tab !== 'transactions'
      ) {
        setTab('fleet');
      }
      return;
    }
    if (
      (!canAccessOnboarding && tab === 'onboarding') ||
      (!canAccessDriverCheckout && tab === 'driver_checkout') ||
      (!canAccessCompliance && tab === 'drivers') ||
      (!isMainAdmin && tab === 'admins') ||
      tab === 'analytics' ||
      tab === 'activity' ||
      tab === 'reconciliation' ||
      (!canAccessLaunch && tab === 'launch') ||
      (!canAccessSupervisorChat && tab === 'chat')
    ) {
      setTab('fleet');
    }
  }, [
    isLimitedAdmin,
    isMainAdmin,
    transactionRange,
    canAccessOnboarding,
    canAccessDriverCheckout,
    canAccessCompliance,
    canAccessLaunch,
    canAccessSupervisorChat,
    tab,
  ]);

  useEffect(() => {
    if (focusChatNonce && focusChatNonce > 0 && canAccessSupervisorChat) {
      setTab('chat');
    }
  }, [focusChatNonce, canAccessSupervisorChat]);

  // Fare Adjust, Guest Decision Reason & Assignment state
  const [adjustDrafts, setAdjustDrafts] = useState<Record<string, { total: string; note: string }>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [assignRideSelections, setAssignRideSelections] = useState<Record<string, string>>({});
  const [guestReasonDrafts, setGuestReasonDrafts] = useState<Record<string, string>>({});

  // Onboarding Portal: 2 Role Check Marks (Driver and/or Admin) + Telephone Username + In-Person Verification
  const [obClassification, setObClassification] = useState<
    'driver_only' | 'admin_only' | 'driver_and_admin'
  >('driver_only');
  const obIsDriver = obClassification === 'driver_only' || obClassification === 'driver_and_admin';
  const obIsAdmin = obClassification === 'admin_only' || obClassification === 'driver_and_admin';
  const toggleObRoleCheck = (roleKey: 'driver' | 'admin', checked: boolean) => {
    const nextDriver = roleKey === 'driver' ? checked : obIsDriver;
    const nextAdmin = roleKey === 'admin' ? checked : obIsAdmin;
    if (!nextDriver && !nextAdmin) return;
    if (nextDriver && nextAdmin) setObClassification('driver_and_admin');
    else if (nextAdmin) setObClassification('admin_only');
    else setObClassification('driver_only');
  };

  // Main Admin Jack Hardy Personal Profile & Password Editor (for Publishing)
  const jackDriverRecord = useMemo(
    () => state.drivers.find((d) => d.userId === activeAdmin.id) || null,
    [state.drivers, activeAdmin.id]
  );
  const [showJackProfileEditor, setShowJackProfileEditor] = useState(false);
  const [jackName, setJackName] = useState(activeAdmin.name || 'Jack Hardy');
  const [jackEmail, setJackEmail] = useState(activeAdmin.email || '');
  const [jackHomeAddress, setJackHomeAddress] = useState(activeAdmin.homeAddress || '');
  const [jackVehicleMake, setJackVehicleMake] = useState(jackDriverRecord?.vehicleMake || 'Chevrolet');
  const [jackVehicleModel, setJackVehicleModel] = useState(jackDriverRecord?.vehicleModel || 'Suburban');
  const [jackVehicleYear, setJackVehicleYear] = useState(String(jackDriverRecord?.vehicleYear || 2024));
  const [jackVehicleColor, setJackVehicleColor] = useState(jackDriverRecord?.vehicleColor || 'Black');
  const [jackPlate, setJackPlate] = useState(jackDriverRecord?.licensePlate || 'OH-247-JACK');
  const [jackNewPwd, setJackNewPwd] = useState('');
  const [jackConfirmPwd, setJackConfirmPwd] = useState('');
  const [savingJackProfile, setSavingJackProfile] = useState(false);

  const handleSaveJackProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (jackNewPwd && jackNewPwd !== jackConfirmPwd) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    setSavingJackProfile(true);
    try {
      const resp = await fetch('/api/admin/my-profile', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          name: jackName.trim(),
          email: jackEmail.trim(),
          homeAddress: jackHomeAddress.trim(),
          vehicleMake: jackVehicleMake.trim(),
          vehicleModel: jackVehicleModel.trim(),
          vehicleYear: Number(jackVehicleYear) || 2024,
          vehicleColor: jackVehicleColor.trim(),
          licensePlate: jackPlate.trim(),
          ...(jackNewPwd ? { newPassword: jackNewPwd } : {}),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorMsg(data.error || 'Could not update personal profile.');
        return;
      }
      setJackNewPwd('');
      setJackConfirmPwd('');
      setShowJackProfileEditor(false);
      await onRefresh();
      setNotice(
        `Main Admin personal profile updated${data.passwordUpdated ? ' (new login password saved)' : ''}. Login telephone number remains 614-512-4390.`
      );
    } catch {
      setErrorMsg('Network error updating personal profile.');
    } finally {
      setSavingJackProfile(false);
    }
  };

  const [obName, setObName] = useState('');
  const [obEmail, setObEmail] = useState('');
  const [obPhone, setObPhone] = useState('');
  const [obMake, setObMake] = useState('Honda');
  const [obModel, setObModel] = useState('Accord');
  const [obYear, setObYear] = useState('2024');
  const [obColor, setObColor] = useState('Blue');
  const [obPlate, setObPlate] = useState('');
  const [obLicNumber, setObLicNumber] = useState('');
  const [obDob, setObDob] = useState('1990-01-15');
  const [obLicVerified, setObLicVerified] = useState(false);
  const [obLicFile, setObLicFile] = useState('');
  const [obLicExp, setObLicExp] = useState('2028-12-31');
  const [obInsCompany, setObInsCompany] = useState('');
  const [obInsPolicy, setObInsPolicy] = useState('');
  const [obInsStart, setObInsStart] = useState('2026-01-01');
  const [obInsVerified, setObInsVerified] = useState(false);
  const [obInsFile, setObInsFile] = useState('');
  const [obInsExp, setObInsExp] = useState('2027-12-31');
  const [obRegVerified, setObRegVerified] = useState(false);
  const [obRegFile, setObRegFile] = useState('');
  const [obRegExp, setObRegExp] = useState('2027-12-31');
  const [obSubcontractorAck, setObSubcontractorAck] = useState(false);
  // Driver Onboarding 2-Checkmark Queue Permissions:
  // - Driver (Regular Rides Only) checked by default
  // - VIP Rides (Any & All Rides — requires BOTH Driver + VIP Rides checked)
  const [obRegularRidesApproved, setObRegularRidesApproved] = useState(true);
  const [obVipRidesApproved, setObVipRidesApproved] = useState(false);
  const [obRefName, setObRefName] = useState('');
  const [obIsEmpRef, setObIsEmpRef] = useState(false);
  const [obRefEmp, setObRefEmp] = useState(state.employees[0]?.name || '');

  // Onboarding Portal: Inline Existing Driver Document Renewal & Verification Editor
  const [editingDocDriverId, setEditingDocDriverId] = useState<string | null>(null);
  const [editDocForm, setEditDocForm] = useState({
    driverLicenseNumber: '',
    driverDob: '',
    licenseExpiry: '',
    licenseVerified: false,
    insuranceCompanyName: '',
    insurancePolicyNumber: '',
    insuranceCoverageStart: '',
    insuranceExpiry: '',
    insuranceVerified: false,
    registrationExpiry: '',
    registrationVerified: false,
  });

  // Password Reset Fulfillment (Strictly Masked — Zero Visibility — Requires Login-Screen Request)
  const [resetPwdDrafts, setResetPwdDrafts] = useState<Record<string, string>>({});
  const [resetConfirmDrafts, setResetConfirmDrafts] = useState<Record<string, string>>({});
  const [resetInPersonChecked, setResetInPersonChecked] = useState<Record<string, boolean>>({});

  // 4-Option Driver Employment Status + Mandatory Legal Reason
  const [statusDrafts, setStatusDrafts] = useState<Record<string, DriverEmploymentStatus>>({});
  const [statusReasonDrafts, setStatusReasonDrafts] = useState<Record<string, string>>({});

  // Admin Activity Log Filters (Mandi Bonnette & Jack Hardy Shared Audit Trail)
  const [activityAdminFilter, setActivityAdminFilter] = useState<'all' | 'admin-1' | 'admin-2'>(
    'all'
  );
  const [activityCategoryFilter, setActivityCategoryFilter] = useState<
    'all' | AdminActivityCategory
  >('all');
  const [activitySearch, setActivitySearch] = useState('');
  const [jackRedispatchBusy, setJackRedispatchBusy] = useState(false);
  const [jackTargetDriverByRide, setJackTargetDriverByRide] = useState<Record<string, string>>({});

  const callAdminApi = async (url: string, body: object, successMessage: string) => {
    setErrorMsg(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ ...body, adminId: activeAdmin.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Admin operation failed.');
        return { ok: false, data };
      } else {
        setNotice(successMessage);
        await onRefresh();
        return { ok: true, data };
      }
    } catch {
      setErrorMsg('Network error while saving changes. Please try again.');
      return { ok: false, data: {} };
    }
  };

  // Jack Hardy ONLY: Master Live Dispatch Refresh (syncs all rides in current use onto Driver Apps & re-dispatches lost/open rides)
  const handleJackRefreshAndDispatchAll = useCallback(async () => {
    if (!isJackOwner) return;
    setErrorMsg(null);
    setJackRedispatchBusy(true);
    try {
      const res = await fetch('/api/admin/rides/dispatch-all-open', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ adminId: activeAdmin.id }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        dispatchedCount?: number;
        syncedCurrentCount?: number;
        healedDrivers?: number;
        updatedRideIds?: string[];
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'Live dispatch refresh failed.');
        return;
      }
      if (Array.isArray(data.updatedRideIds) && data.updatedRideIds.length > 0) {
        removeLocalTerminalRidesBatch(data.updatedRideIds);
      }
      const synced = Number(data.syncedCurrentCount || 0);
      const dispatched = Number(data.dispatchedCount || 0);
      const healed = Number(data.healedDrivers || 0);
      setNotice(
        `Live Dispatch Refreshed: ${synced} current ride${synced === 1 ? '' : 's'} synced to Driver App · ${dispatched} open/lost ride${dispatched === 1 ? '' : 's'} dispatched · ${healed} driver status${healed === 1 ? '' : 'es'} healed.`
      );
      await onRefresh();
    } catch {
      setErrorMsg('Network error during live dispatch refresh. Please try again.');
    } finally {
      setJackRedispatchBusy(false);
    }
  }, [isJackOwner, authToken, activeAdmin.id, onRefresh]);

  // Jack Hardy ONLY: Re-dispatch any individual lost or active ride either to #1 Queue OR directly as Current Ride on a Driver App
  const handleJackRedispatchRide = useCallback(
    async (
      ride: RideRecord,
      mode: 'queue' | 'make_current',
      explicitTargetDriverId?: string
    ) => {
      if (!isJackOwner) return;
      setErrorMsg(null);
      setJackRedispatchBusy(true);
      try {
        const targetDriverId =
          explicitTargetDriverId ??
          jackTargetDriverByRide[ride.id] ??
          ride.driverId ??
          ride.requestedDriverId ??
          '';
        const res = await fetch(`/api/admin/rides/${ride.id}/redispatch-now`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            adminId: activeAdmin.id,
            mode,
            targetDriverId: mode === 'make_current' && targetDriverId ? targetDriverId : undefined,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          status?: RideRecord['status'];
          driverId?: string | null;
          driverName?: string | null;
          scheduledFor?: string | null;
        };
        if (!res.ok) {
          setErrorMsg(data.error || 'Could not re-dispatch ride.');
          return;
        }
        // Clear any local terminal override so the ride immediately appears live on Driver/Rider apps
        removeLocalTerminalRide(ride.id);

        const nextStatus: RideRecord['status'] =
          data.status || (mode === 'make_current' ? 'accepted' : 'requested');
        const nextDriverId = mode === 'make_current' ? data.driverId || '' : '';
        const nextDriverName = mode === 'make_current' ? data.driverName || '' : '';
        const nextScheduledFor =
          data.scheduledFor ?? (ride.isScheduled ? new Date().toISOString() : '');

        // Immediately sync the re-dispatched active status to Cloud Firestore so cloud backup never reverts it
        if (isCloudAdminVerified) {
          try {
            if (ride.isScheduled) {
              const mirrorOk = await saveCloudScheduledRideRecord({
                rideId: ride.id,
                riderId: ride.riderId,
                riderName: ride.riderName,
                riderPhone: ride.riderPhone || '',
                isGuest: Boolean(ride.isGuest),
                driverId: nextDriverId,
                driverName: nextDriverName,
                requestedDriverId: ride.requestedDriverId || '',
                pickupAddress: ride.pickupAddress,
                pickupLat: ride.pickupLat,
                pickupLng: ride.pickupLng,
                dropoffAddress: ride.dropoffAddress,
                dropoffLat: ride.dropoffLat,
                dropoffLng: ride.dropoffLng,
                scheduledFor: nextScheduledFor || new Date().toISOString(),
                scheduledAccepted: mode === 'make_current',
                scheduledAcceptedAt: mode === 'make_current' ? new Date().toISOString() : '',
                scheduledDispatchLeadMinutes: Number(ride.scheduledDispatchLeadMinutes || 30),
                status: nextStatus,
                paymentMethod: ride.paymentMethod,
                distanceMiles: Number(ride.distanceMiles || 0),
                durationMinutes: Number(ride.durationMinutes || 0),
                pickupDistanceFromMansfield: Number(ride.pickupDistanceFromMansfield || 0),
                dropoffDistanceFromMansfield: Number(ride.dropoffDistanceFromMansfield || 0),
                baseMileageFee: Number(ride.baseMileageFee || 0),
                baseTimeFee: Number(ride.baseTimeFee || 0),
                pickupZoneFee: Number(ride.pickupZoneFee || 0),
                dropoffZoneFee: Number(ride.dropoffZoneFee || 0),
                needsCarSeat: Boolean(ride.needsCarSeat),
                carSeatFee: Number(ride.carSeatFee || 0),
                outOfRangeFee: Number(ride.outOfRangeFee || 0),
                bookingFee: Number(ride.bookingFee || 0),
                discountType: ride.discountType || '',
                discountAmount: Number(ride.discountAmount || 0),
                tipAmount: Number(ride.tipAmount || 0),
                totalFare: Number(ride.totalFare || 0),
                driverShare: Number(ride.driverShare || 0),
                companyShare: Number(ride.companyShare || 0),
                receiptNumber: ride.receiptNumber || '',
                businessDate: state.businessDate || ride.businessDate,
                bookedAt: ride.createdAt,
              });
              if (mirrorOk) {
                const localKey = `${nextStatus}|${nextDriverId}|${nextDriverName}|${mode === 'make_current'}|${nextScheduledFor}|${ride.pickupAddress}|${ride.dropoffAddress}|${Number(ride.totalFare || 0)}|${Number(ride.driverShare || 0)}|${Number(ride.companyShare || 0)}`;
                backedUpScheduledFingerprintRef.current.set(ride.id, localKey);
              }
            }
            await saveCloudRideLedgerRecord({
              rideId: ride.id,
              riderId: ride.riderId,
              riderName: ride.riderName,
              riderPhone: ride.riderPhone || '',
              isGuest: Boolean(ride.isGuest),
              isScheduled: Boolean(ride.isScheduled),
              scheduledFor: nextScheduledFor || '',
              driverId: nextDriverId,
              driverName: nextDriverName,
              pickupAddress: ride.pickupAddress,
              pickupLat: ride.pickupLat,
              pickupLng: ride.pickupLng,
              dropoffAddress: ride.dropoffAddress,
              dropoffLat: ride.dropoffLat,
              dropoffLng: ride.dropoffLng,
              status: nextStatus,
              paymentMethod: ride.paymentMethod,
              paymentProvider: ride.paymentProvider || (ride.squarePaymentId ? 'square' : ride.paymentMethod),
              cardLast4: ride.cardLast4 || '',
              cardBrand: ride.cardBrand || '',
              squarePaymentId: ride.squarePaymentId || '',
              squareReceiptUrl: ride.squareReceiptUrl || '',
              distanceMiles: Number(ride.distanceMiles || 0),
              durationMinutes: Number(ride.durationMinutes || 0),
              discountType: ride.discountType || '',
              discountAmount: Number(ride.discountAmount || 0),
              tipAmount: Number(ride.tipAmount || 0),
              totalFare: Number(ride.totalFare || 0),
              driverShare: Number(ride.driverShare || 0),
              companyShare: Number(ride.companyShare || 0),
              refundAmount: Number(ride.refundAmount || 0),
              receiptNumber: ride.receiptNumber || '',
              businessDate: state.businessDate || ride.businessDate,
              bookedAt: ride.createdAt,
              completedAt: '',
            });
          } catch {
            // Periodic cloud sync will retry automatically
          }
        }

        setNotice(
          mode === 'make_current'
            ? `Pushed ${ride.riderName}'s ride live as Current Ride on ${nextDriverName || 'Driver'}'s Driver App!`
            : `Re-dispatched ${ride.riderName}'s ride immediately to #1 priority Driver Queue!`
        );
        await onRefresh();
      } catch {
        setErrorMsg('Network error while re-dispatching ride. Please try again.');
      } finally {
        setJackRedispatchBusy(false);
      }
    },
    [
      isJackOwner,
      jackTargetDriverByRide,
      authToken,
      activeAdmin.id,
      isCloudAdminVerified,
      saveCloudScheduledRideRecord,
      saveCloudRideLedgerRecord,
      state.businessDate,
      onRefresh,
    ]
  );

  const handleOnboardDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const isAdminOnly = obClassification === 'admin_only';
    if (!obName.trim() || !obPhone.trim()) {
      setErrorMsg('Full Name and Telephone Number (Login Username) are required.');
      return;
    }
    if (!isAdminOnly) {
      if (!obLicNumber.trim() || !obDob || !obLicExp) {
        setErrorMsg("Driver's License Number, Birthdate, and License Expiration Date are required.");
        return;
      }
      if (!obInsCompany.trim() || !obInsPolicy.trim() || !obInsStart || !obInsExp) {
        setErrorMsg(
          'Insurance Company Name, Policy Number, Coverage Start Date, and Coverage End Date are required.'
        );
        return;
      }
      if (!obLicVerified || !obInsVerified || !obRegVerified) {
        setErrorMsg(
          "Admin must check 'Verified (Seen in Person)' for Driver's License, Auto Insurance, and Vehicle Registration."
        );
        return;
      }
      if (!obSubcontractorAck) {
        setErrorMsg(
          'Driver must acknowledge Independent Sub-Contractor status (responsible for own insurance, car fees, repairs, maintenance, taxes; no benefits).'
        );
        return;
      }
    }

    const classLabel =
      obClassification === 'admin_only'
        ? 'Admin Only'
        : obClassification === 'driver_and_admin'
          ? 'Driver & Admin'
          : 'Driver Only';

    const { ok, data } = await callAdminApi(
      '/api/admin/drivers/onboard',
      {
        classification: obClassification,
        name: obName.trim(),
        email: obEmail.trim(),
        phone: obPhone.trim(),
        vehicleMake: obMake.trim(),
        vehicleModel: obModel.trim(),
        vehicleYear: Number(obYear) || 2024,
        vehicleColor: obColor.trim(),
        licensePlate: obPlate.trim() || 'OH-247-NEW',
        driverLicenseNumber: obLicNumber.trim(),
        driverDob: obDob,
        licenseVerified: obLicVerified,
        licenseFileName: obLicFile.trim() || `DL_${obLicNumber.trim()}_Verified.pdf`,
        licenseExpiry: obLicExp,
        insuranceCompanyName: obInsCompany.trim(),
        insurancePolicyNumber: obInsPolicy.trim(),
        insuranceCoverageStart: obInsStart,
        insuranceVerified: obInsVerified,
        insuranceFileName: obInsFile.trim() || `${obInsCompany.trim()}_${obInsPolicy.trim()}.pdf`,
        insuranceExpiry: obInsExp,
        registrationVerified: obRegVerified,
        registrationFileName: obRegFile.trim() || 'InPerson_Registration_Verified.pdf',
        registrationExpiry: obRegExp,
        subcontractorAcknowledged: !isAdminOnly ? obSubcontractorAck : true,
        regularRidesApproved: !isAdminOnly ? obRegularRidesApproved : false,
        vipRidesApproved: !isAdminOnly ? obVipRidesApproved : false,
        referredByName: obRefName.trim() || null,
        referredByEmployee: obIsEmpRef ? obRefEmp : null,
      },
      `Onboarded ${obName.trim()} as ${classLabel} (Telephone Username: ${obPhone.trim()} · Password will be created at first login).`
    );
    if (ok) {
      if (data?.docsExpiredLocked) {
        setNotice(
          `Onboarded ${obName.trim()}, but one or more entered dates are expired — account was auto-locked immediately until updated.`
        );
      }
      setObClassification('driver_only');
      setObName('');
      setObEmail('');
      setObPhone('');
      setObPlate('');
      setObLicNumber('');
      setObDob('1990-01-15');
      setObLicVerified(false);
      setObInsCompany('');
      setObInsPolicy('');
      setObInsStart('2026-01-01');
      setObInsVerified(false);
      setObRegVerified(false);
      setObSubcontractorAck(false);
      setObRegularRidesApproved(true);
      setObVipRidesApproved(false);
      setObLicFile('');
      setObInsFile('');
      setObRegFile('');
      setObRefName('');
      setObIsEmpRef(false);
    }
  };

  const openEditDriverDocs = (d: DriverProfile) => {
    setEditingDocDriverId(d.userId);
    setEditDocForm({
      driverLicenseNumber: d.driverLicenseNumber || '',
      driverDob: d.driverDob || '1990-01-01',
      licenseExpiry: d.licenseExpiry || '2028-12-31',
      licenseVerified: d.licenseDocStatus === 'verified',
      insuranceCompanyName: d.insuranceCompanyName || '',
      insurancePolicyNumber: d.insurancePolicyNumber || '',
      insuranceCoverageStart: d.insuranceCoverageStart || '2026-01-01',
      insuranceExpiry: d.insuranceExpiry || '2027-12-31',
      insuranceVerified: d.insuranceDocStatus === 'verified',
      registrationExpiry: d.registrationExpiry || '2027-12-31',
      registrationVerified: d.registrationDocStatus === 'verified',
    });
  };

  const handleSaveDriverDocs = async (e: React.FormEvent, driverId: string, driverName: string) => {
    e.preventDefault();
    setErrorMsg(null);
    const { ok, data } = await callAdminApi(
      `/api/admin/drivers/${driverId}/update-documents`,
      editDocForm,
      `Updated & verified compliance documents for ${driverName}.`
    );
    if (ok) {
      setNotice(
        data?.docsExpiredLocked
          ? `Saved documents for ${driverName}, but at least one expiration date is expired — driver remains AUTO-LOCKED.`
          : `Verified & updated documents for ${driverName}. Any expired-document lock has been cleared automatically.`
      );
      setEditingDocDriverId(null);
    }
  };

  const handleAuthorizeStandardDriver247Reset = async (
    targetUserId: string,
    targetName: string,
    accountRole: UserRole,
    sendToSupportChat = true
  ) => {
    setErrorMsg(null);
    const isAdminAcct = accountRole === 'admin' || accountRole === 'co_admin';
    if (isAdminAcct) {
      await callAdminApi(
        '/api/admin/change-admin-password',
        { targetAdminId: targetUserId, useStandardReset: true, sendToSupportChat },
        `Authorized forgotten password reset for Admin ${targetName} — password reset to Driver247. They must set a private password immediately upon sign-in.`
      );
    } else {
      await callAdminApi(
        `/api/admin/drivers/${targetUserId}/set-temp-password`,
        { useStandardReset: true, inPersonConfirmed: true, sendToSupportChat },
        `Authorized forgotten password reset for Driver ${targetName} — password reset to Driver247. They must set a private password immediately upon sign-in.`
      );
    }
  };

  const handleGenerateAndSendTempPassword = async (
    targetUserId: string,
    targetName: string,
    accountRole: UserRole
  ) => {
    await handleAuthorizeStandardDriver247Reset(targetUserId, targetName, accountRole, true);
  };

  const handleFulfillResetRequest = async (
    reqId: string,
    targetUserId: string,
    targetName: string,
    accountRole: 'driver' | 'admin' | 'co_admin'
  ) => {
    setErrorMsg(null);
    const pwd = resetPwdDrafts[reqId] || '';
    const confirmPwd = resetConfirmDrafts[reqId] || '';
    const policy = validatePasswordStrength(pwd);

    if (!policy.valid) {
      setErrorMsg(policy.errors.join(' '));
      return;
    }
    if (pwd !== confirmPwd) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }

    if (accountRole === 'driver') {
      if (!resetInPersonChecked[reqId]) {
        setErrorMsg(
          'In-Person Confirmation Required: Driver must meet an Admin in person before their password can be reset (or click "Generate Temp & Send to Chat").'
        );
        return;
      }
      const { ok } = await callAdminApi(
        `/api/admin/drivers/${targetUserId}/set-temp-password`,
        { tempPassword: pwd, inPersonConfirmed: true },
        `Password reset completed for driver ${targetName}. Password is never displayed; driver must set a private personal password upon sign-in.`
      );
      if (ok) {
        setResetPwdDrafts((prev) => ({ ...prev, [reqId]: '' }));
        setResetConfirmDrafts((prev) => ({ ...prev, [reqId]: '' }));
        setResetInPersonChecked((prev) => ({ ...prev, [reqId]: false }));
      }
    } else {
      const { ok } = await callAdminApi(
        '/api/admin/change-admin-password',
        { targetAdminId: targetUserId, newPassword: pwd },
        `Admin password reset completed for ${targetName}. Password is never displayed; they must set their own private password immediately upon next login.`
      );
      if (ok) {
        setResetPwdDrafts((prev) => ({ ...prev, [reqId]: '' }));
        setResetConfirmDrafts((prev) => ({ ...prev, [reqId]: '' }));
      }
    }
  };

  const handleUpdateDriverStatus = async (driverId: string, driverName: string, fallbackStatus: DriverEmploymentStatus) => {
    setErrorMsg(null);
    const nextStatus = statusDrafts[driverId] || fallbackStatus;
    const reason = (statusReasonDrafts[driverId] || '').trim();
    if (reason.length < 3) {
      setErrorMsg(
        'Legal Reason Required: You must enter a documented reason (at least 3 characters) for changing driver status or removing app access.'
      );
      return;
    }
    const { ok } = await callAdminApi(
      `/api/admin/drivers/${driverId}/employment-status`,
      { employmentStatus: nextStatus, reason },
      nextStatus === 'terminated'
        ? `Updated ${driverName} to Terminated — driver is now BLOCKED from ALL apps. Legal reason logged.`
        : `Updated ${driverName} status to ${EMPLOYMENT_STATUS_LABELS[nextStatus]} (not blocked from apps). Legal reason logged.`
    );
    if (ok) {
      setStatusReasonDrafts((prev) => ({ ...prev, [driverId]: '' }));
    }
  };

  const handleGuestDecision = async (rideId: string, approve: boolean, reason: string) => {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setErrorMsg('A keyed-in reason is required before approving or declining a Guest Checkout ride.');
      return;
    }
    const { ok } = await callAdminApi(
      `/api/admin/rides/${rideId}/guest-decision`,
      { approve, reason: cleanReason },
      approve
        ? `Approved & dispatched Guest ride ${rideId} (reason sent to rider Live Chat).`
        : `Declined Guest ride ${rideId} (reason sent to rider Live Chat).`
    );
    if (ok) {
      setGuestReasonDrafts((prev) => ({ ...prev, [rideId]: '' }));
    }
  };

  // Summary Metrics
  const metrics = useMemo(() => {
    const todayRides = state.rides.filter((r) => r.businessDate === state.businessDate);
    const completed = todayRides.filter((r) => r.status === 'completed');
    const cancelledWithFee = todayRides.filter((r) => r.cancelFee > 0);

    const grossFares =
      completed.reduce((acc, r) => acc + r.totalFare, 0) +
      cancelledWithFee.reduce((acc, r) => acc + r.cancelFee, 0);
    const tipsTotal = completed.reduce((acc, r) => acc + (r.tipAmount || 0), 0);
    const faresExclTips = Math.max(0, grossFares - tipsTotal);
    const driverEarningsTotal =
      completed.reduce((acc, r) => acc + r.driverShare, 0) +
      cancelledWithFee.reduce((acc, r) => acc + r.cancelDriverShare, 0);
    const companyTotal =
      completed.reduce((acc, r) => acc + r.companyShare, 0) +
      cancelledWithFee.reduce((acc, r) => acc + r.cancelCompanyShare, 0);
    const totalRefunds = todayRides.reduce((acc, r) => acc + r.refundAmount, 0);

    const totalDriverCredit = state.drivers.reduce((a, d) => a + d.dailyCreditEarned, 0);
    const totalDriverTips = state.drivers.reduce((a, d) => a + d.dailyTips, 0);
    const totalDriverCash = state.drivers.reduce((a, d) => a + d.dailyCashCollected, 0);
    const totalDriverNet = calculateDriverDailyNet(
      totalDriverCredit,
      totalDriverTips,
      totalDriverCash
    );

    const activeBlocks = state.blockedAddresses.filter((b) => !b.clearedAt);
    const unreviewedCancels = state.cancellationLogs.filter((c) => !c.reviewedAt);
    const pendingGuests = state.rides.filter((r) => r.status === 'pending_admin_approval');
    const pendingDrivers = state.drivers.filter((d) => !d.isApproved);
    const lockedDrivers = state.drivers.filter((d) => d.status === 'locked_cash_owed');
    const expiredDocsDrivers = state.drivers.filter(
      (d) => d.docsExpiredLocked || d.status === 'locked_expired_docs'
    );
    const docAlertsDrivers = state.drivers.filter((d) => (d.documentReminders || []).length > 0);
    const pendingPasswordResets = (state.passwordResetRequests || []).filter(
      (r) => r.status === 'pending'
    );

    return {
      grossFares,
      tipsTotal,
      faresExclTips,
      driverEarningsTotal,
      companyTotal,
      totalRefunds,
      totalDriverCredit,
      totalDriverTips,
      totalDriverCash,
      totalDriverNet,
      activeBlocksCount: activeBlocks.length,
      unreviewedCancelsCount: unreviewedCancels.length,
      pendingGuestsCount: pendingGuests.length,
      pendingDriversCount: pendingDrivers.length,
      lockedDriversCount: lockedDrivers.length,
      expiredDocsDriversCount: expiredDocsDrivers.length,
      docAlertsDriversCount: docAlertsDrivers.length,
      pendingPasswordResetsCount: pendingPasswordResets.length,
    };
  }, [state]);

  const cloudTerminalScheduledRideIds = useMemo(() => {
    const ids = new Set<string>();
    const serverRideById = new Map(state.rides.map((r) => [r.id, r]));
    for (const [rideId, entry] of Object.entries(localTerminalRides)) {
      const serverRide = serverRideById.get(rideId);
      if (serverRide && isPrematureFutureScheduledCompletion(serverRide, entry.status)) {
        continue;
      }
      ids.add(rideId);
    }
    for (const sr of cloudScheduledRides) {
      if (!sr.rideId || !isRideStatusTerminal(sr.status)) continue;
      if (
        isPrematureFutureScheduledCompletion(
          { isScheduled: true, scheduledFor: sr.scheduledFor },
          sr.status
        )
      ) {
        continue;
      }
      ids.add(sr.rideId);
    }
    return ids;
  }, [cloudScheduledRides, localTerminalRides, state.rides]);

  const activeRides = useMemo(() => {
    const nowMs = Date.now();
    return state.rides.filter(
      (r) =>
        ['requested', 'accepted', 'queued', 'arrived', 'in_progress', 'at_stop'].includes(r.status) &&
        !r.completedAt &&
        !cloudTerminalScheduledRideIds.has(r.id) &&
        !isScheduledRidePastExpired(r, nowMs)
    );
  }, [state.rides, cloudTerminalScheduledRideIds]);

  const liveEditableRides = useMemo(() => {
    const nowMs = Date.now();
    return state.rides.filter(
      (r) =>
        [
          'pending_admin_approval',
          'requested',
          'accepted',
          'queued',
          'arrived',
          'in_progress',
          'at_stop',
        ].includes(r.status) &&
        !r.completedAt &&
        !cloudTerminalScheduledRideIds.has(r.id) &&
        !isScheduledRidePastExpired(r, nowMs)
    );
  }, [state.rides, cloudTerminalScheduledRideIds]);

  // Jack Hardy ONLY: Lost & Recoverable Rides (past-window uncompleted rides, rides hidden by stale cache, or dropped/cancelled rides from the past 72h)
  const jackRecoverableLostRides = useMemo(() => {
    if (!isJackOwner) return [];
    const nowMs = Date.now();
    const recentCutoffMs = nowMs - 72 * 60 * 60 * 1000;
    const liveIds = new Set(liveEditableRides.map((r) => r.id));
    return state.rides
      .filter((r) => {
        if (liveIds.has(r.id)) return false;
        if (r.status === 'completed') return false;
        if (
          String(r.riderName || '').trim().toLowerCase() === 'square customer' ||
          r.riderId === 'rider-sq-28btw8t5Khfc' ||
          r.id === 'ride-1797472763142-ihv40'
        ) {
          return false;
        }
        const refMs = Date.parse(r.scheduledFor || r.completedAt || r.createdAt);
        const isToday = r.businessDate === state.businessDate;
        const isRecent = Number.isFinite(refMs) && refMs >= recentCutoffMs;
        if (
          [
            'pending_admin_approval',
            'requested',
            'accepted',
            'queued',
            'arrived',
            'in_progress',
            'at_stop',
          ].includes(r.status)
        ) {
          return isToday || isRecent;
        }
        if (r.status === 'cancelled_rider' || r.status === 'cancelled_driver') {
          return isToday || isRecent;
        }
        return false;
      })
      .sort(
        (a, b) =>
          Date.parse(b.scheduledFor || b.completedAt || b.createdAt) -
          Date.parse(a.scheduledFor || a.completedAt || a.createdAt)
      );
  }, [isJackOwner, state.rides, state.businessDate, liveEditableRides]);

  const approvedDriversForRedispatch = useMemo(
    () =>
      state.drivers
        .filter((d) => d.isApproved)
        .sort((a, b) => {
          if (a.userId === 'admin-2') return -1;
          if (b.userId === 'admin-2') return 1;
          const rank = (s: string) =>
            s === 'available' ? 0 : s === 'on_ride' ? 1 : s === 'on_break' ? 2 : 3;
          return rank(a.status) - rank(b.status) || a.name.localeCompare(b.name);
        }),
    [state.drivers]
  );

  const editingRide = useMemo(
    () => (editingRideId ? state.rides.find((r) => r.id === editingRideId) || null : null),
    [state.rides, editingRideId]
  );

  const handleAdminRideSaved = useCallback(
    async (updatedRide: RideRecord, action: 'edited' | 'cancelled_no_charge') => {
      if (action === 'cancelled_no_charge') {
        recordLocalTerminalRide(
          updatedRide.id,
          'cancelled_rider',
          updatedRide.completedAt || new Date().toISOString()
        );
      }
      if (updatedRide.isScheduled && isCloudAdminVerified) {
        try {
          const mirrorOk = await saveCloudScheduledRideRecord({
            rideId: updatedRide.id,
            riderId: updatedRide.riderId,
            riderName: updatedRide.riderName,
            riderPhone: updatedRide.riderPhone || '',
            isGuest: Boolean(updatedRide.isGuest),
            driverId: updatedRide.driverId || '',
            driverName: updatedRide.driverName || '',
            requestedDriverId: updatedRide.requestedDriverId || '',
            pickupAddress: updatedRide.pickupAddress,
            pickupLat: updatedRide.pickupLat,
            pickupLng: updatedRide.pickupLng,
            dropoffAddress: updatedRide.dropoffAddress,
            dropoffLat: updatedRide.dropoffLat,
            dropoffLng: updatedRide.dropoffLng,
            scheduledFor: updatedRide.scheduledFor || '',
            scheduledAccepted: Boolean(updatedRide.scheduledAccepted),
            scheduledAcceptedAt: updatedRide.scheduledAcceptedAt || '',
            scheduledDispatchLeadMinutes: Number(updatedRide.scheduledDispatchLeadMinutes || 30),
            status: updatedRide.status,
            paymentMethod: updatedRide.paymentMethod,
            distanceMiles: Number(updatedRide.distanceMiles || 0),
            durationMinutes: Number(updatedRide.durationMinutes || 0),
            pickupDistanceFromMansfield: Number(updatedRide.pickupDistanceFromMansfield || 0),
            dropoffDistanceFromMansfield: Number(updatedRide.dropoffDistanceFromMansfield || 0),
            baseMileageFee: Number(updatedRide.baseMileageFee || 0),
            baseTimeFee: Number(updatedRide.baseTimeFee || 0),
            pickupZoneFee: Number(updatedRide.pickupZoneFee || 0),
            dropoffZoneFee: Number(updatedRide.dropoffZoneFee || 0),
            needsCarSeat: Boolean(updatedRide.needsCarSeat),
            carSeatFee: Number(updatedRide.carSeatFee || 0),
            outOfRangeFee: Number(updatedRide.outOfRangeFee || 0),
            bookingFee: Number(updatedRide.bookingFee || 0),
            discountType: updatedRide.discountType || '',
            discountAmount: Number(updatedRide.discountAmount || 0),
            tipAmount: Number(updatedRide.tipAmount || 0),
            totalFare: Number(updatedRide.totalFare || 0),
            driverShare: Number(updatedRide.driverShare || 0),
            companyShare: Number(updatedRide.companyShare || 0),
            receiptNumber: updatedRide.receiptNumber || '',
            businessDate: updatedRide.businessDate,
            bookedAt: updatedRide.createdAt,
          });
          if (mirrorOk) {
            const localKey = `${updatedRide.status}|${updatedRide.driverId || ''}|${updatedRide.driverName || ''}|${Boolean(updatedRide.scheduledAccepted)}|${updatedRide.scheduledFor || ''}|${updatedRide.pickupAddress}|${updatedRide.dropoffAddress}|${Number(updatedRide.totalFare || 0)}|${Number(updatedRide.driverShare || 0)}|${Number(updatedRide.companyShare || 0)}`;
            backedUpScheduledFingerprintRef.current.set(updatedRide.id, localKey);
          }
        } catch {
          // Periodic cloud sync will retry automatically
        }
      }
      if (isCloudAdminVerified) {
        try {
          const ledgerOk = await saveCloudRideLedgerRecord({
            rideId: updatedRide.id,
            riderId: updatedRide.riderId,
            riderName: updatedRide.riderName,
            riderPhone: updatedRide.riderPhone || '',
            isGuest: Boolean(updatedRide.isGuest),
            isScheduled: Boolean(updatedRide.isScheduled),
            scheduledFor: updatedRide.scheduledFor || '',
            driverId: updatedRide.driverId || '',
            driverName: updatedRide.driverName || '',
            pickupAddress: updatedRide.pickupAddress,
            pickupLat: updatedRide.pickupLat,
            pickupLng: updatedRide.pickupLng,
            dropoffAddress: updatedRide.dropoffAddress,
            dropoffLat: updatedRide.dropoffLat,
            dropoffLng: updatedRide.dropoffLng,
            status: updatedRide.status,
            paymentMethod: updatedRide.paymentMethod,
            paymentProvider:
              updatedRide.paymentProvider === 'square' || Boolean(updatedRide.squarePaymentId)
                ? 'square'
                : updatedRide.paymentMethod === 'cash'
                  ? 'cash'
                  : 'card',
            cardLast4: updatedRide.cardLast4 || '',
            cardBrand: updatedRide.cardBrand || '',
            squarePaymentId: updatedRide.squarePaymentId || '',
            squareReceiptUrl: updatedRide.squareReceiptUrl || '',
            distanceMiles: Number(updatedRide.distanceMiles || 0),
            durationMinutes: Number(updatedRide.durationMinutes || 0),
            discountType: updatedRide.discountType || '',
            discountAmount: Number(updatedRide.discountAmount || 0),
            tipAmount: Number(updatedRide.tipAmount || 0),
            totalFare: Number(updatedRide.totalFare || 0),
            driverShare: Number(updatedRide.driverShare || 0),
            companyShare: Number(updatedRide.companyShare || 0),
            refundAmount: Number(updatedRide.refundAmount || 0),
            receiptNumber: updatedRide.receiptNumber || '',
            businessDate: updatedRide.businessDate,
            bookedAt: updatedRide.createdAt,
            completedAt: updatedRide.completedAt || '',
          });
          if (ledgerOk) {
            const ledgerKey = `${updatedRide.status}|${updatedRide.driverId || ''}|${updatedRide.driverName || ''}|${updatedRide.pickupAddress}|${updatedRide.dropoffAddress}|${updatedRide.scheduledFor || ''}|${Number(updatedRide.totalFare || 0)}|${Number(updatedRide.tipAmount || 0)}|${Number(updatedRide.refundAmount || 0)}|${updatedRide.squarePaymentId || ''}|${updatedRide.completedAt || ''}`;
            backedUpRideLedgerFingerprintRef.current.set(updatedRide.id, ledgerKey);
          }
        } catch {
          // Periodic cloud sync will retry automatically
        }
      }
      setEditingRideId(null);
      setErrorMsg(null);
      setNotice(
        action === 'cancelled_no_charge'
          ? `Cancelled ${updatedRide.isScheduled ? 'scheduled' : 'current'} ride for ${updatedRide.riderName} with $0.00 fee per customer request.`
          : `Saved permanent changes to ${updatedRide.isScheduled ? 'scheduled' : 'current'} ride for ${updatedRide.riderName} (payment info unchanged).`
      );
      await onRefresh();
    },
    [isCloudAdminVerified, saveCloudScheduledRideRecord, saveCloudRideLedgerRecord, onRefresh]
  );

  const pendingGuestRides = useMemo(
    () => state.rides.filter((r) => r.status === 'pending_admin_approval'),
    [state.rides]
  );

  const todayDailyRides = useMemo(
    () =>
      state.rides.filter((r) => {
        if (r.isScheduled) {
          const isTerminal =
            r.status === 'completed' ||
            r.status === 'cancelled_rider' ||
            r.status === 'cancelled_driver';
          // Safeguard: NEVER disappear before completion
          if (!isTerminal) return true;
          // Once completed/cancelled, remain until 00:00 AFTER the scheduled ride's business day
          const schedMs = r.scheduledFor ? Date.parse(r.scheduledFor) : NaN;
          const schedDate = Number.isFinite(schedMs)
            ? getBusinessDateString(new Date(schedMs))
            : r.businessDate;
          const effDate = schedDate > r.businessDate ? schedDate : r.businessDate;
          return effDate >= state.businessDate;
        }
        return r.businessDate === state.businessDate;
      }),
    [state.rides, state.businessDate]
  );

  const unassignedRides = useMemo(
    () => state.rides.filter((r) => r.status === 'requested'),
    [state.rides]
  );

  const activeBlocks = useMemo(
    () => state.blockedAddresses.filter((b) => !b.clearedAt),
    [state.blockedAddresses]
  );

  const riders = useMemo(
    () => state.users.filter((u) => u.role === 'rider'),
    [state.users]
  );

  const referredAccounts = useMemo(
    () => state.users.filter((u) => u.referredByName || u.referredByEmployee),
    [state.users]
  );

  // Customer Service Live Chat Routing State (1 Active Chat Max, Dual/Single Admin Online)
  const loggedInAdmins = useMemo(
    () => state.onlineAdmins.filter((a) => a.isOnline),
    [state.onlineAdmins]
  );

  const currentAdminOnline = useMemo(() => {
    const found = state.onlineAdmins.find((a) => a.id === activeAdmin.id);
    return found ? found.isOnline : true;
  }, [state.onlineAdmins, activeAdmin.id]);

  const myActiveRiderChatSession = useMemo(
    () =>
      state.chatSessions.find(
        (s) =>
          s.status === 'active' &&
          s.assignedAdminId === activeAdmin.id &&
          s.customerRole !== 'driver'
      ) || null,
    [state.chatSessions, activeAdmin.id]
  );

  const allActiveChatCount = useMemo(
    () => state.chatSessions.filter((s) => s.status === 'active').length,
    [state.chatSessions]
  );

  const ringingDriverChatSession = useMemo(
    () =>
      state.chatSessions.find((s) => s.status === 'ringing' && s.customerRole === 'driver') || null,
    [state.chatSessions]
  );

  const ringingChatSession = useMemo(
    () =>
      ringingDriverChatSession ||
      state.chatSessions.find((s) => s.status === 'ringing') ||
      null,
    [ringingDriverChatSession, state.chatSessions]
  );

  const waitingChatCount = useMemo(
    () => state.chatSessions.filter((s) => s.status === 'ringing' || s.status === 'queued').length,
    [state.chatSessions]
  );

  // Driver chats ALWAYS alert online Supervisors anytime (even while assisting a rider) so advice can be given ASAP.
  // Rider chats alert whenever this Supervisor has no active rider chat.
  const showFlashingChatPopup =
    canAccessSupervisorChat &&
    currentAdminOnline &&
    Boolean(ringingChatSession) &&
    (Boolean(ringingDriverChatSession) || !myActiveRiderChatSession);

  const handleAcceptChatSession = async (threadKey: string) => {
    const { ok } = await callAdminApi(
      `/api/admin/chat-sessions/${encodeURIComponent(threadKey)}/accept`,
      {},
      `Accepted Supervisor Chat (routed to your line ${maskedAdminLine}, masked to customer as "Supervisor Chat").`
    );
    if (ok) {
      setTab('chat');
    }
  };

  const handleRequeueChatSession = async (threadKey: string) => {
    await callAdminApi(
      `/api/admin/chat-sessions/${encodeURIComponent(threadKey)}/requeue`,
      {},
      'Chat placed back in Customer Service queue.'
    );
  };

  const handleCloseChatSession = async (threadKey: string) => {
    await callAdminApi(
      `/api/admin/chat-sessions/${encodeURIComponent(threadKey)}/close`,
      {},
      'Supervisor chat closed and permanently deleted. Next queued customer (if any) will alert automatically.'
    );
  };

  // Admin Activity Log — STRICTLY Overrides & Refunds ONLY
  const isOverrideOrRefundLog = (entry: AdminActivityLog): { isMatch: boolean; kind: 'refund' | 'override' } => {
    const actionLower = String(entry.action || '').toLowerCase();
    const summaryLower = String(entry.summary || '').toLowerCase();
    const isRefund =
      actionLower.includes('refund') ||
      (entry.category === 'refund_billing' && summaryLower.includes('refund'));
    if (isRefund) return { isMatch: true, kind: 'refund' };
    const isOverride =
      entry.category === 'queue_override' ||
      actionLower.includes('override') ||
      summaryLower.includes('overrode') ||
      summaryLower.includes('override');
    if (isOverride) return { isMatch: true, kind: 'override' };
    return { isMatch: false, kind: 'override' };
  };

  const activityLogs: AdminActivityLog[] = useMemo(
    () => (state.adminActivityLogs || []).filter((entry) => isOverrideOrRefundLog(entry).isMatch),
    [state.adminActivityLogs]
  );

  const activityStats = useMemo(() => {
    let mandiCount = 0;
    let jackCount = 0;
    let refundCount = 0;
    let overrideCount = 0;

    for (const log of activityLogs) {
      if (log.adminId === 'admin-1' || /\bmandi\b/i.test(log.adminName || '')) mandiCount += 1;
      else if (log.adminId === 'admin-2' || /\bjack\b/i.test(log.adminName || '')) jackCount += 1;
      const cls = isOverrideOrRefundLog(log);
      if (cls.kind === 'refund') refundCount += 1;
      else overrideCount += 1;
    }

    return {
      total: activityLogs.length,
      mandiCount,
      jackCount,
      refundCount,
      overrideCount,
    };
  }, [activityLogs]);

  const filteredActivityLogs = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    return activityLogs.filter((entry) => {
      if (activityAdminFilter === 'admin-2') {
        if (entry.adminId !== 'admin-2' && !/\bjack\b/i.test(entry.adminName || '')) return false;
      } else if (activityAdminFilter === 'admin-1') {
        if (entry.adminId !== 'admin-1' && !/\bmandi\b/i.test(entry.adminName || '')) return false;
      }
      if (activityCategoryFilter !== 'all') {
        const cls = isOverrideOrRefundLog(entry);
        if (activityCategoryFilter === 'refund_billing' && cls.kind !== 'refund') return false;
        if (activityCategoryFilter === 'queue_override' && cls.kind !== 'override') return false;
      }
      if (q) {
        const haystack = [
          entry.adminName,
          entry.action,
          entry.summary,
          entry.reason || '',
          entry.targetName || '',
          entry.targetId || '',
          entry.targetType,
          ACTIVITY_CATEGORY_META[entry.category]?.label || entry.category,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [activityLogs, activityAdminFilter, activityCategoryFilter, activitySearch]);

  const handleExportActivityCsv = () => {
    const csvCell = (value: string | null | undefined) => {
      const raw = String(value ?? '');
      const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const headers = [
      'Timestamp (ISO)',
      'Admin Name',
      'Admin Role',
      'Category',
      'Action',
      'Target Type',
      'Target Name',
      'Target ID',
      'Summary',
      'Reason / Notes',
    ];
    const rows = filteredActivityLogs.map((log) => [
      csvCell(log.createdAt),
      csvCell(log.adminName),
      csvCell('Supervisor'),
      csvCell(ACTIVITY_CATEGORY_META[log.category]?.label || log.category),
      csvCell(log.action),
      csvCell(log.targetType),
      csvCell(log.targetName || ''),
      csvCell(log.targetId || ''),
      csvCell(log.summary),
      csvCell(log.reason || ''),
    ]);
    const csvText = [headers.map(csvCell).join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `247rides-admin-activity-log-${state.businessDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setNotice(`Exported ${filteredActivityLogs.length} Admin Activity Log row(s) to CSV.`);
  };

  return (
    <div className="space-y-6">
      {/* FLASHING INCOMING SUPERVISOR CHAT POPUP (Jack Hardy & Mandi Bonnette ONLY) */}
      {canAccessSupervisorChat && showFlashingChatPopup && ringingChatSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
          <div className="w-full max-w-lg rounded-2xl border-4 bg-white overflow-hidden animate-admin-chat-flash">
            <div className="px-5 py-4 flex items-center justify-between gap-3 animate-admin-chat-header-flash">
              <div className="flex items-center gap-2.5">
                <BellRing className="h-6 w-6 shrink-0" />
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-wider">
                    {ringingChatSession.customerRole === 'driver'
                      ? 'Incoming Driver Question / Concern — Accept Anytime'
                      : 'Incoming Supervisor Chat'}
                  </div>
                  <div className="text-[11px] font-semibold opacity-95">
                    {ringingChatSession.customerRole === 'driver'
                      ? 'Driver Priority Chat — Accept anytime to lend advice ASAP (does not close active rider chats)'
                      : loggedInAdmins.length >= 2
                        ? `${loggedInAdmins.length} Admins Online — Accept or Place Back in Queue`
                        : `Only 1 Admin Online (${activeAdmin.name}) — All Requests Routed to You`}
                  </div>
                </div>
              </div>
              <span className="rounded-lg bg-black/20 px-2.5 py-1 text-[10px] font-extrabold uppercase">
                {ringingChatSession.customerRole === 'driver'
                  ? 'Driver · Accept Anytime'
                  : '1 Chat / Supervisor'}
              </span>
            </div>

            <div className="p-5 space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold text-slate-900">
                      {ringingChatSession.customerName}
                    </span>
                    {ringingChatSession.customerPhone && (
                      <span className="inline-flex items-center gap-1 rounded bg-white border border-blue-200 px-2 py-0.5 font-mono text-xs font-extrabold text-blue-900">
                        <Phone className="h-3 w-3 text-blue-700" />
                        {ringingChatSession.customerPhone}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-bold uppercase text-blue-700">
                    {ringingChatSession.customerRole}
                    {ringingChatSession.rideId ? ` · Ride ${ringingChatSession.rideId}` : ''}
                  </span>
                </div>
                <p className="text-sm text-slate-800 leading-relaxed">
                  &ldquo;{ringingChatSession.lastMessage}&rdquo;
                </p>
              </div>

              <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950 space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <Shield className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                  Supervisor Line (Masked as &ldquo;Supervisor Chat&rdquo;):{' '}
                  <span className="font-mono">{maskedAdminLine}</span>
                </div>
                <p className="text-[11px] text-blue-900/90">
                  Accepting routes this chat to {activeAdmin.name}&apos;s line while keeping your
                  personal number masked to the customer as &ldquo;Supervisor Chat.&rdquo; When both
                  Supervisors are online, incoming and queued chats automatically route to whichever
                  Supervisor becomes available.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => handleAcceptChatSession(ringingChatSession.threadKey)}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <CheckCircle2 className="h-5 w-5" />
                  Accept Chat
                </button>
                <button
                  type="button"
                  onClick={() => handleRequeueChatSession(ringingChatSession.threadKey)}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border-2 border-amber-500 bg-amber-50 px-4 py-3 text-sm font-extrabold text-amber-950 hover:bg-amber-100 cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  Place Back in Queue
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Supervisor Operations Header */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-blue-700">
              <Shield className="h-4 w-4" />
              <span>24/7 Rides Operations Portal · Mansfield, Ohio</span>
              {canAccessSupervisorChat && (
                <>
                  <span className="text-slate-300">·</span>
                  <span
                    className={
                      loggedInAdmins.length >= 2
                        ? 'text-emerald-700'
                        : loggedInAdmins.length === 1
                          ? 'text-blue-700'
                          : 'text-amber-700'
                    }
                  >
                    {loggedInAdmins.length >= 2
                      ? `${loggedInAdmins.length} Admins Online for Supervisor Chat`
                      : loggedInAdmins.length === 1
                        ? `1 Admin Online (${loggedInAdmins[0].name} handles Supervisor Chat)`
                        : 'No Admins Online for Supervisor Chat'}
                  </span>
                </>
              )}
            </div>
            <h1 className="mt-1 text-xl font-extrabold tracking-tight text-slate-900">
              {activeAdmin.name} — {activeAdmin.adminTitle || 'Supervisor'}
            </h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-slate-600">
              {canAccessSupervisorChat && (
                <>
                  <span className="font-mono font-semibold text-slate-800">
                    Supervisor Chat Line (Masked): {maskedAdminLine}
                  </span>
                  <span>·</span>
                </>
              )}
              <span>Business Day: {state.businessDate} (00:00–23:59)</span>
              <span
                className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${
                  isLimitedAdmin
                    ? 'bg-amber-100 text-amber-900 border border-amber-300'
                    : 'bg-blue-100 text-blue-900 border border-blue-300'
                }`}
              >
                {adminPermissionBadge}
              </span>
              <span className="rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide bg-emerald-100 text-emerald-900 border border-emerald-300">
                Live Mode
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Authenticated Supervisor Online Indicators */}
            {canAccessSupervisorChat && (
              <div className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-1.5 text-xs">
                {state.onlineAdmins.map((adm) => (
                  <span
                    key={adm.id}
                    className={`inline-flex items-center gap-1.5 font-bold ${
                      activeAdmin.id === adm.id ? 'text-blue-700' : 'text-slate-600'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        adm.isOnline ? 'bg-emerald-500' : 'bg-slate-400'
                      }`}
                    />
                    {adm.name}
                  </span>
                ))}
              </div>
            )}

            {/* Supervisor Online Toggle for Supervisor Chat Alerts (Jack & Mandi ONLY) */}
            {canAccessSupervisorChat && (
              <button
                type="button"
                onClick={() =>
                  callAdminApi(
                    '/api/admin/online-status',
                    { isOnline: !currentAdminOnline },
                    !currentAdminOnline
                      ? `${activeAdmin.name} is now Online for Supervisor Chat alerts.`
                      : `${activeAdmin.name} went Offline for Supervisor Chat. Remaining online Supervisor will handle requests.`
                  )
                }
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap ${
                  currentAdminOnline
                    ? 'border-blue-600 bg-blue-50 text-blue-900'
                    : 'border-slate-300 bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Power className="h-4 w-4" />
                {currentAdminOnline ? 'Supervisor Online (Chat ON)' : 'Supervisor Offline (Chat OFF)'}
              </button>
            )}

            {/* Jack Hardy ONLY: Master Live Dispatch Refresh across all lost & active rides */}
            {isJackOwner && (
              <button
                type="button"
                disabled={jackRedispatchBusy}
                onClick={() => void handleJackRefreshAndDispatchAll()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer whitespace-nowrap shadow-xs transition-colors"
              >
                <RefreshCw className={`h-4 w-4 ${jackRedispatchBusy ? 'animate-spin' : ''}`} />
                {jackRedispatchBusy ? 'Refreshing Dispatch...' : 'Refresh & Re-Dispatch Rides'}
              </button>
            )}

            {/* Live Fleet (Visible to ALL Admins) */}
            <button
              type="button"
              onClick={() => setTab('fleet')}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                tab === 'fleet'
                  ? 'border-blue-700 bg-blue-700 text-white'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <MapPin className="h-4 w-4" />
              Live Fleet
            </button>

            {canAccessOnboarding && (
              <button
                type="button"
                onClick={() => setTab('onboarding')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'onboarding'
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-blue-300 bg-blue-50 text-blue-900 hover:bg-blue-100'
                }`}
              >
                <FileCheck2 className="h-4 w-4" />
                Onboarding Portal
                {metrics.docAlertsDriversCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
                      tab === 'onboarding'
                        ? 'bg-white/25 text-white'
                        : 'bg-amber-600 text-white'
                    }`}
                  >
                    {metrics.expiredDocsDriversCount > 0
                      ? `${metrics.expiredDocsDriversCount} Locked · ${metrics.docAlertsDriversCount}`
                      : metrics.docAlertsDriversCount}
                  </span>
                )}
              </button>
            )}

            {/* Driver Checkout — Cash Out to Admin (Jack Hardy & Mandi Bonnette) */}
            {canAccessDriverCheckout && (
              <button
                type="button"
                onClick={() => setTab('driver_checkout')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'driver_checkout'
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100'
                }`}
              >
                <Receipt className="h-4 w-4" />
                Driver Checkout
              </button>
            )}

            {/* Admins Directory (Main Admin Only) */}
            {isMainAdmin && (
              <button
                type="button"
                onClick={() => setTab('admins')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'admins'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <Shield className="h-4 w-4" />
                Admins ({state.users.filter((u) => u.role === 'admin' || u.role === 'co_admin').length})
              </button>
            )}

            {/* Drivers Directory */}
            {canAccessCompliance && (
              <button
                type="button"
                onClick={() => setTab('drivers')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'drivers'
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <Car className="h-4 w-4" />
                Drivers ({state.drivers.length})
              </button>
            )}

            {/* Riders Directory (Visible to ALL Admins) */}
            <button
              type="button"
              onClick={() => setTab('riders')}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                tab === 'riders'
                  ? 'border-blue-700 bg-blue-700 text-white'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <Users className="h-4 w-4" />
              Riders ({riders.length})
            </button>

            {/* Special Scheduled Rides Button (Visible to ALL Admins) */}
            {(() => {
              const badgeNowMs = Date.now();
              const upcomingScheduledCount = state.rides.filter(
                (r) =>
                  r.isScheduled &&
                  !isRideStatusTerminal(r.status) &&
                  !r.completedAt &&
                  !cloudTerminalScheduledRideIds.has(r.id) &&
                  !isScheduledRidePastExpired(r, badgeNowMs)
              ).length;
              return (
                <button
                  type="button"
                  onClick={() => setTab('scheduled')}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-extrabold cursor-pointer whitespace-nowrap transition-colors ${
                    tab === 'scheduled'
                      ? 'border-amber-600 bg-amber-600 text-white'
                      : 'border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100'
                  }`}
                >
                  <Calendar className="h-4 w-4" />
                  Scheduled Rides
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
                      tab === 'scheduled'
                        ? 'bg-white/25 text-white'
                        : 'bg-amber-600 text-white'
                    }`}
                  >
                    {upcomingScheduledCount}
                  </span>
                </button>
              );
            })()}

            {/* Supervisor Chat Tab */}
            {canAccessSupervisorChat && (
              <button
                type="button"
                onClick={() => setTab('chat')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'chat'
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <BellRing className="h-4 w-4" />
                Supervisor Chat ({allActiveChatCount} Active · {waitingChatCount} Queue)
              </button>
            )}

            {/* 90-Day Transactions / Refunds button */}
            <button
              type="button"
              onClick={() => {
                setTransactionRange('90d');
                setTab('transactions');
              }}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                tab === 'transactions' && transactionRange === '90d'
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <Clock className="h-4 w-4" />
              {isLimitedAdmin
                ? `90-Day History (Refunds ≤ $${LIMITED_ADMIN_MAX_REFUND_DOLLARS})`
                : '90-Day Transactions'}
            </button>

            {/* ALL Transactions (12 Months) button shown ONLY on Main Admin screen */}
            {isMainAdmin && (
              <button
                type="button"
                onClick={() => {
                  setTransactionRange('12m');
                  setTab('transactions');
                }}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'transactions' && transactionRange === '12m'
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-blue-300 bg-blue-50 text-blue-900 hover:bg-blue-100'
                }`}
              >
                <Archive className="h-4 w-4" />
                ALL Transactions (12M)
              </button>
            )}

            {/* Launch Center (Main Admin Only) */}
            {canAccessLaunch && (
              <button
                type="button"
                onClick={() => setTab('launch')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'launch'
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : 'border-emerald-400 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                }`}
              >
                <Rocket className="h-4 w-4" />
                Launch Center (Live)
              </button>
            )}

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <LogOut className="h-4 w-4" />
              Admin Sign Out
            </button>
          </div>
        </div>
      </div>

      {/* Top-Level Permanent Cloud Profile Backup Strip (Full Admins Only — visible across all tabs) */}
      {isMainAdmin && (
        <div
          className={`rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
            isCloudAdminVerified
              ? 'border-emerald-300 bg-emerald-50/70 text-emerald-950'
              : 'border-blue-300 bg-blue-50/80 text-blue-950'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <Cloud
              className={`h-4 w-4 shrink-0 ${
                isCloudAdminVerified ? 'text-emerald-700' : 'text-blue-700'
              }`}
            />
            <div>
              {isCloudAdminVerified ? (
                <>
                  <span className="font-extrabold">Permanent Cloud Backup Active:</span>{' '}
                  <span>
                    {cloudStaffRoster.length} Staff, {cloudRiderDirectory.length} Riders,{' '}
                    {cloudScheduledRides.length} Scheduled Rides &amp; {cloudRideLedger.length} Ride
                    Records saved in Google Cloud (auto-restores across server reboots &amp; updates).
                  </span>
                </>
              ) : (
                <>
                  <span className="font-extrabold">Protect Profiles &amp; Scheduled Rides Across Reboots &amp; Updates:</span>{' '}
                  <span>
                    Connect Google Cloud Backup once with{' '}
                    <strong className="font-mono">jshardy72@outlook.com</strong> so every saved
                    Admin, Driver, Rider, and Scheduled Ride auto-saves &amp; auto-restores automatically.
                    {firebaseUser?.email ? ` (Currently signed in as ${firebaseUser.email})` : ''}
                  </span>
                </>
              )}
            </div>
          </div>
          {isCloudAdminVerified ? (
            <button
              type="button"
              disabled={manualCloudRestoring}
              onClick={() => void handleManualRestoreAllFromCloud()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${manualCloudRestoring ? 'animate-spin' : ''}`} />
              {manualCloudRestoring ? 'Restoring...' : 'Restore All From Cloud'}
            </button>
          ) : (
            <button
              type="button"
              disabled={firebaseAuthBusy}
              onClick={() => void signInWithGoogle()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Cloud className="h-3.5 w-3.5" />
              {firebaseAuthBusy ? 'Connecting...' : 'Connect Permanent Cloud Backup'}
            </button>
          )}
        </div>
      )}

      {/* KPI Financial & Operational Summary Strip (Full Admins Only) */}
      {canAccessFullOps ? (
        <div
          className={`grid grid-cols-2 ${
            canAccessCompliance ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
          } gap-3`}
        >
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-500">
              Daily Gross Volume (Nearest $1)
            </div>
            <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
              ${metrics.grossFares.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Driver 70% + Tips: ${metrics.driverEarningsTotal.toFixed(2)} · Fares: $
              {metrics.faresExclTips.toFixed(2)} · Tips: ${metrics.tipsTotal.toFixed(2)} · Refunds:
              ${metrics.totalRefunds.toFixed(2)}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-500">
              Company Revenue (30% of Fare Minus Tips · Nearest $1)
            </div>
            <div className="mt-1 font-mono text-2xl font-extrabold text-blue-700 tabular-nums">
              ${metrics.companyTotal.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              30% of fares excluding tips · 100% of tips to drivers · 0% card fee
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-500">
              Daily Total Board (70% Cards + 100% Tips − 30% Cash Owed)
            </div>
            <div
              className={`mt-1 font-mono text-lg font-extrabold tabular-nums ${
                metrics.totalDriverNet > 0
                  ? 'text-blue-700'
                  : metrics.totalDriverNet < 0
                    ? 'text-red-700'
                    : 'text-slate-900'
              }`}
            >
              {metrics.totalDriverNet >= 0
                ? `+$${metrics.totalDriverNet.toFixed(2)} Payout to Drivers`
                : `+$${Math.abs(metrics.totalDriverNet).toFixed(2)} Owed to Company`}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-600 font-mono tabular-nums">
              Cards (70%) +${metrics.totalDriverCredit.toFixed(2)} + Tips +$
              {metrics.totalDriverTips.toFixed(2)} − Cash Owed ${metrics.totalDriverCash.toFixed(2)}
            </div>
          </div>
          {canAccessCompliance && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-500">Blocked Riders / Addresses</div>
              <div className="mt-1 font-mono text-2xl font-extrabold text-red-700 tabular-nums">
                {metrics.activeBlocksCount}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {metrics.unreviewedCancelsCount} cancel log(s) awaiting review
              </div>
            </div>
          )}
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-500">Action Queue</div>
            <div className="mt-1 font-mono text-2xl font-extrabold text-amber-700 tabular-nums">
              {canAccessCompliance
                ? metrics.pendingGuestsCount +
                  metrics.pendingDriversCount +
                  metrics.pendingPasswordResetsCount
                : metrics.pendingGuestsCount}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {canAccessCompliance ? (
                <>
                  {metrics.pendingGuestsCount} guest · {metrics.pendingDriversCount} approval ·{' '}
                  {metrics.pendingPasswordResetsCount} pw reset
                </>
              ) : (
                <>{metrics.pendingGuestsCount} guest checkout request(s)</>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
          <div className="font-bold">
            Admin Only Access ({activeAdmin.name}): Authorized for{' '}
            <span className="underline">Live Fleet (Drivers Available &amp; Queue Moving)</span>,{' '}
            <span className="underline">Scheduled Rides</span>,{' '}
            <span className="underline">Supervisor Chat</span>,{' '}
            <span className="underline">Riders</span>, and{' '}
            <span className="underline">
              Transactions (Refunds up to ${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)} max)
            </span>
            .
          </div>
          <div className="text-[11px] font-semibold text-amber-900">
            Contact Mandi or Jack for refunds over ${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)} or
            Full Admin actions.
          </div>
        </div>
      )}

      {/* Feedback Banners */}
      {errorMsg && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {errorMsg}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB: ADMINS DIRECTORY                                             */}
      {/* ================================================================= */}
      {tab === 'admins' && isMainAdmin && (
        <AdminAdminsPanel
          users={state.users}
          drivers={state.drivers}
          onlineAdmins={state.onlineAdmins}
          passwordResetRequests={state.passwordResetRequests || []}
          activeAdmin={activeAdmin}
          authToken={authToken}
          onRefresh={onRefresh}
          onNotice={(msg) => {
            setErrorMsg(null);
            setNotice(msg);
          }}
          onError={(msg) => {
            setNotice(null);
            setErrorMsg(msg);
          }}
          onJumpToOnboarding={canAccessOnboarding ? () => setTab('onboarding') : undefined}
          onAuthorizeDriver247Reset={handleAuthorizeStandardDriver247Reset}
        />
      )}

      {/* ================================================================= */}
      {/* TAB: LIVE FLEET (WITH MANUAL QUEUE OVERRIDE)                      */}
      {/* ================================================================= */}
      {tab === 'fleet' && (
        <div className="space-y-6">

          {/* Guest Checkout Approval Queue — Mandatory Keyed-In Reason Sent Directly to Rider Live Chat (Full Admins Only) */}
          {!isLimitedAdmin && (
            <AnimatedRideCardPresence
              item={pendingGuestRides.length > 0 ? pendingGuestRides : null}
              getKey={() => 'guest-checkout-queue-panel'}
              renderItem={(guestQueue) => (
                <div className="rounded-2xl border-2 border-amber-500 bg-amber-50 p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-extrabold text-amber-950">
                      <Phone className="h-4 w-4 text-amber-700" />
                      Guest Checkout Rides — Approve or Decline with Mandatory Reason (Sent to Live Chat)
                    </div>
                    <button
                      type="button"
                      onClick={() => setTab('chat')}
                      className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-amber-700 cursor-pointer"
                    >
                      Open Guest Live Chat
                    </button>
                  </div>
                  <AnimatedRideCardList
                    items={guestQueue}
                    getKey={(gr) => gr.id}
                    itemSpacing="md"
                    renderItem={(gr) => {
                      const reasonVal = guestReasonDrafts[gr.id] || '';
                      return (
                        <div className="rounded-xl bg-white border border-amber-200 p-4 text-xs space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-sm font-extrabold text-slate-900">
                                {gr.riderName} · <span className="font-mono text-blue-700">{gr.riderPhone}</span>
                              </div>
                              <div className="text-slate-600 mt-0.5">
                                {gr.pickupAddress} → {gr.dropoffAddress} · Quoted{' '}
                                <span className="font-mono font-bold">${gr.totalFare.toFixed(2)}</span> (
                                {gr.paymentMethod.toUpperCase()})
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={reasonVal}
                              onChange={(e) =>
                                setGuestReasonDrafts((prev) => ({ ...prev, [gr.id]: e.target.value }))
                              }
                              placeholder="Enter mandatory approval or decline reason (sent to Guest Live Chat)..."
                              className="flex-1 min-w-[240px] rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900"
                            />
                            <button
                              type="button"
                              onClick={() => setEditingRideId(gr.id)}
                              className="inline-flex items-center gap-1 rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-900 hover:bg-indigo-100 cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit / Cancel Ride
                            </button>
                            <button
                              type="button"
                              disabled={!reasonVal.trim()}
                              onClick={() => handleGuestDecision(gr.id, false, reasonVal)}
                              className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100 disabled:opacity-40 cursor-pointer"
                            >
                              Decline
                            </button>
                            <button
                              type="button"
                              disabled={!reasonVal.trim()}
                              onClick={() => handleGuestDecision(gr.id, true, reasonVal)}
                              className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
                            >
                              Approve &amp; Dispatch Ride
                            </button>
                          </div>
                        </div>
                      );
                    }}
                  />
                </div>
              )}
            />
          )}

          {/* Real-Time Google Maps Live GPS Radar (All Drivers & Active Rides) */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Live Google Maps GPS Radar — Drivers &amp; Active Rides
                </h2>
                <p className="text-[11px] font-medium text-slate-500">
                  Auto-refreshes every 3 seconds with live GPS coordinates for all online drivers.
                </p>
              </div>
              <span className="text-xs text-slate-600 font-semibold">
                {activeRides.length} active ride(s) · {state.drivers.filter((d) => d.status === 'available').length}{' '}
                available · {state.drivers.filter((d) => d.status === 'on_ride').length} in ride
              </span>
            </div>
            <LiveMap
              drivers={state.drivers}
              activeRides={activeRides}
              showAllRides
              showRadarPing
              heightClass="h-[400px]"
            />
          </div>

          {/* Current & Active Rides (Edit / Cancel Without Charge & Live Driver GPS) */}
          <AnimatedRideCardPresence
            item={liveEditableRides.length > 0 ? liveEditableRides : null}
            getKey={() => 'active-dispatch-rides-panel'}
            renderItem={(activeList) => (
              <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-blue-50/50">
                  <div>
                    <h2 className="text-sm font-extrabold text-slate-900">
                      Current &amp; Active Rides — Edit Ride Details or Track Live Driver GPS
                    </h2>
                    <p className="text-xs text-slate-600">
                      All Admins can edit current or scheduled ride details (payment info locked) or cancel without charges per customer request.
                      {isJackOwner
                        ? ' Jack Hardy can refresh, re-dispatch, or push any ride directly as Current on a Driver App.'
                        : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isJackOwner && (
                      <button
                        type="button"
                        disabled={jackRedispatchBusy}
                        onClick={() => void handleJackRefreshAndDispatchAll()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                      >
                        <RefreshCw className={`h-3 w-3 ${jackRedispatchBusy ? 'animate-spin' : ''}`} />
                        Refresh &amp; Re-Dispatch All Rides
                      </button>
                    )}
                    <span className="font-mono text-xs font-bold text-blue-800 tabular-nums">
                      {activeList.length} active
                    </span>
                  </div>
                </div>
                <AnimatedRideCardList
                  items={activeList}
                  getKey={(ride) => ride.id}
                  divided
                  renderItem={(ride) => {
                    const drv = ride.driverId
                      ? state.drivers.find((d) => d.userId === ride.driverId) || null
                      : null;
                    const pinLat = drv ? drv.lat : ride.pickupLat;
                    const pinLng = drv ? drv.lng : ride.pickupLng;
                    const pinLabel = drv
                      ? `${drv.name} (24/7 Rides — ${ride.riderName})`
                      : `Pickup: ${ride.pickupAddress}`;
                    const mapUrls = buildGoogleMapsLocationUrls(pinLat, pinLng, pinLabel);
                    const selectedTargetDrv =
                      jackTargetDriverByRide[ride.id] ??
                      ride.driverId ??
                      ride.requestedDriverId ??
                      approvedDriversForRedispatch[0]?.userId ??
                      '';
                    return (
                      <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50 transition-colors">
                        <div className="space-y-0.5 min-w-[220px]">
                          <div className="font-extrabold text-slate-900">
                            {ride.riderName} → {drv ? drv.name : 'Awaiting Driver'}{' '}
                            <span className="ml-1 font-mono text-[10px] uppercase text-blue-700">
                              [{ride.status.replace(/_/g, ' ')}]
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {ride.pickupAddress} → {ride.dropoffAddress}
                          </div>
                          {ride.isScheduled && ride.scheduledFor && (() => {
                            const openAt = getScheduledDispatchOpenAt(ride.scheduledFor);
                            const ready = isScheduledRideReadyForDispatch(ride);
                            const chosenDrv = ride.requestedDriverId
                              ? state.drivers.find((d) => d.userId === ride.requestedDriverId)
                              : null;
                            return (
                              <div className="text-[11px] font-semibold text-blue-800">
                                Scheduled: {new Date(ride.scheduledFor).toLocaleString()} ·{' '}
                                {chosenDrv ? `Choice: ${chosenDrv.name}` : 'Default: First Available'} ·{' '}
                                {ready
                                  ? '30-Min Dispatch Active'
                                  : `Dispatches 30 min prior (${openAt ? openAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''})`}
                              </div>
                            );
                          })()}
                          <div className="font-mono text-[11px] text-slate-500">
                            {drv
                              ? `Driver GPS: ${drv.lat.toFixed(5)}, ${drv.lng.toFixed(5)}${
                                  drv.lastLocationUpdatedAt
                                    ? ` · Updated ${new Date(drv.lastLocationUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                                    : ''
                                }`
                              : `Pickup GPS: ${ride.pickupLat.toFixed(5)}, ${ride.pickupLng.toFixed(5)}`}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isJackOwner && (
                            <>
                              <select
                                aria-label={`Select driver for ${ride.riderName}`}
                                value={selectedTargetDrv}
                                onChange={(e) =>
                                  setJackTargetDriverByRide((prev) => ({
                                    ...prev,
                                    [ride.id]: e.target.value,
                                  }))
                                }
                                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-800"
                              >
                                {approvedDriversForRedispatch.map((d) => (
                                  <option key={d.userId} value={d.userId}>
                                    {d.name} ({d.status.replace('_', ' ')})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={jackRedispatchBusy}
                                onClick={() =>
                                  void handleJackRedispatchRide(ride, 'make_current', selectedTargetDrv)
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                              >
                                <Car className="h-3 w-3" />
                                Push Current to Driver App
                              </button>
                              <button
                                type="button"
                                disabled={jackRedispatchBusy}
                                onClick={() => void handleJackRedispatchRide(ride, 'queue')}
                                className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Re-Dispatch to Queue
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setEditingRideId(ride.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-800 cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                            Edit / Cancel Ride
                          </button>
                          {drv && (
                            <button
                              type="button"
                              onClick={() =>
                                callAdminApi(
                                  `/api/admin/drivers/${drv.userId}/request-location`,
                                  {},
                                  `On-demand GPS locate ping sent to ${drv.name}.`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800 cursor-pointer"
                            >
                              <MapPin className="h-3 w-3" />
                              Ping GPS
                            </button>
                          )}
                          <a
                            href={mapUrls.universalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-900 hover:bg-blue-50"
                          >
                            <Navigation className="h-3 w-3 text-blue-700" />
                            Google Maps
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                          <a
                            href={mapUrls.appleMapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800"
                          >
                            <MapPin className="h-3 w-3" />
                            Apple Maps
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                      </div>
                    );
                  }}
                />
              </div>
            )}
          />

          {/* Jack Hardy ONLY: Lost & Recoverable Rides Re-Dispatch Center */}
          {isJackOwner && (
            <div className="rounded-2xl border border-amber-300 bg-white overflow-hidden">
              <div className="border-b border-amber-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-amber-50/70">
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                    <RotateCcw className="h-4 w-4 text-amber-700" />
                    Jack Hardy Only — Lost Rides &amp; Live Dispatch Refresh
                  </h2>
                  <p className="text-xs text-slate-700">
                    Recover lost, past-window, or dropped rides from the last 72 hours and push them directly onto a Driver App as Current or back to #1 priority queue.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={jackRedispatchBusy}
                    onClick={() => void handleJackRefreshAndDispatchAll()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className={`h-3 w-3 ${jackRedispatchBusy ? 'animate-spin' : ''}`} />
                    Refresh &amp; Sync All Rides Now
                  </button>
                  <span className="font-mono text-xs font-bold text-amber-900">
                    {jackRecoverableLostRides.length} recoverable
                  </span>
                </div>
              </div>
              <AnimatedRideCardList
                items={jackRecoverableLostRides}
                getKey={(ride) => `lost-${ride.id}`}
                divided
                emptyState={
                  <div className="px-5 py-4 text-xs text-slate-600">
                    No lost or dropped rides found from the last 72 hours. Use <strong>Refresh &amp; Sync All Rides Now</strong> above anytime to verify all active rides stay current on Driver Apps.
                  </div>
                }
                renderItem={(ride) => {
                  const selectedTargetDrv =
                    jackTargetDriverByRide[ride.id] ??
                    ride.driverId ??
                    ride.requestedDriverId ??
                    approvedDriversForRedispatch[0]?.userId ??
                    '';
                  return (
                    <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-amber-50/40 transition-colors">
                      <div className="space-y-0.5 min-w-[220px]">
                        <div className="font-extrabold text-slate-900">
                          {ride.riderName}
                          {ride.riderPhone ? ` (${ride.riderPhone})` : ''}{' '}
                          <span className="ml-1 font-mono text-[10px] uppercase text-amber-800">
                            [{ride.status.replace(/_/g, ' ')}]
                          </span>
                          {ride.isScheduled && (
                            <span className="ml-1.5 font-mono text-[10px] text-blue-700">
                              · Scheduled{' '}
                              {ride.scheduledFor
                                ? new Date(ride.scheduledFor).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: 'numeric',
                                    minute: '2-digit',
                                  })
                                : ''}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {ride.pickupAddress} → {ride.dropoffAddress}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          Fare: ${Number(ride.totalFare || 0).toFixed(2)} ({ride.paymentMethod.toUpperCase()}) ·{' '}
                          {ride.driverName ? `Last Driver: ${ride.driverName}` : 'Unassigned'}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={`Select driver for lost ride ${ride.riderName}`}
                          value={selectedTargetDrv}
                          onChange={(e) =>
                            setJackTargetDriverByRide((prev) => ({
                              ...prev,
                              [ride.id]: e.target.value,
                            }))
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-800"
                        >
                          {approvedDriversForRedispatch.map((d) => (
                            <option key={d.userId} value={d.userId}>
                              {d.name} ({d.status.replace('_', ' ')})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={jackRedispatchBusy}
                          onClick={() =>
                            void handleJackRedispatchRide(ride, 'make_current', selectedTargetDrv)
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                        >
                          <Car className="h-3 w-3" />
                          Push Current to Driver App
                        </button>
                        <button
                          type="button"
                          disabled={jackRedispatchBusy}
                          onClick={() => void handleJackRedispatchRide(ride, 'queue')}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Re-Dispatch to Queue
                        </button>
                      </div>
                    </div>
                  );
                }}
              />
            </div>
          )}

          {/* Manual Driver Queue Override Table (Latest + Req 56) */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Manual Driver Queue &amp; Availability Override
                </h2>
                <p className="text-xs text-slate-500">
                  Available drivers automatically lead the queue ahead of in-ride drivers. Supervisors
                  can manually reorder, force online/break/offline, or directly assign rides.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Queue</th>
                    <th className="px-4 py-3 font-semibold">Driver &amp; Vehicle</th>
                    <th className="px-4 py-3 font-semibold">Live Status</th>
                    <th className="px-4 py-3 font-semibold">GPS Location</th>
                    <th className="px-4 py-3 font-semibold text-right">Manual Override Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.drivers.map((d) => (
                    <tr key={d.userId} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-extrabold text-slate-900 tabular-nums">
                        {d.queuePosition < 90 ? `#${d.queuePosition}` : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900 flex flex-wrap items-center gap-1.5">
                          <span>{d.name}</span>
                          {d.isAdminDriver && (
                            <span className="text-[11px] font-semibold text-blue-700">
                              ({d.adminTitle})
                            </span>
                          )}
                          {isDriverVipQueueEligible(d) ? (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-950">
                              <Crown className="h-2.5 w-2.5 text-amber-700" />
                              Driver + VIP
                            </span>
                          ) : isDriverRegularQueueEligible(d) ? (
                            <span className="rounded bg-slate-100 border border-slate-300 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                              Regular Only
                            </span>
                          ) : (
                            <span className="rounded bg-red-50 border border-red-200 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                              No Queue Access
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {d.vehicleColor} {d.vehicleMake} {d.vehicleModel} · {d.licensePlate} · ★
                          {d.ratingAvg.toFixed(2)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-bold uppercase">
                        <span
                          className={
                            d.status === 'available'
                              ? 'text-emerald-700'
                              : d.status === 'on_ride'
                                ? 'text-blue-700'
                                : d.status === 'on_break'
                                  ? 'text-amber-700'
                                  : d.status === 'locked_cash_owed' ||
                                      d.status === 'locked_expired_docs' ||
                                      d.docsExpiredLocked
                                    ? 'text-red-700'
                                    : 'text-slate-500'
                          }
                        >
                          {d.status === 'locked_expired_docs' || d.docsExpiredLocked
                            ? 'LOCKED — EXPIRED DOCS'
                            : d.status.replace(/_/g, ' ')}
                        </span>
                        {!d.isApproved && (
                          <div className="text-[10px] text-amber-700">Unapproved</div>
                        )}
                        <div
                          className={`mt-1 text-[10px] font-bold normal-case ${
                            d.dailySafetyChecklistCompletedToday
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {d.dailySafetyChecklistCompletedToday
                            ? `5/5 Safety Check ✓ ${
                                d.dailySafetyChecklistCompletedAt
                                  ? new Date(d.dailySafetyChecklistCompletedAt).toLocaleTimeString(
                                      [],
                                      { hour: '2-digit', minute: '2-digit' }
                                    )
                                  : ''
                              }`
                            : 'Daily 5-Point Check Pending'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-slate-600 space-y-1.5">
                        <div className="font-mono tabular-nums font-semibold text-slate-800">
                          {d.lat.toFixed(5)}, {d.lng.toFixed(5)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {d.lastLocationUpdatedAt
                            ? `Live GPS: ${new Date(d.lastLocationUpdatedAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}`
                            : 'Last known dispatch position'}
                        </div>
                        {(() => {
                          const locUrls = buildGoogleMapsLocationUrls(d.lat, d.lng, `${d.name} (24/7 Rides)`);
                          return (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  callAdminApi(
                                    `/api/admin/drivers/${d.userId}/request-location`,
                                    {},
                                    `On-demand GPS locate ping sent to ${d.name} (${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}).`
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-blue-800 cursor-pointer"
                                title="Request fresh background GPS update from driver phone"
                              >
                                <MapPin className="h-3 w-3" />
                                Locate Now
                              </button>
                              <a
                                href={locUrls.universalUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 rounded-md border border-blue-300 bg-white px-2 py-0.5 text-[10px] font-bold text-blue-900 hover:bg-blue-50"
                                title="Open live driver pin in free Google Maps"
                              >
                                <Navigation className="h-2.5 w-2.5 text-blue-700" />
                                Google Maps
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                              <a
                                href={locUrls.appleMapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-slate-800"
                                title="Open live driver pin in free Apple Maps"
                              >
                                <MapPin className="h-2.5 w-2.5" />
                                Apple Maps
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                '/api/admin/queue/override',
                                { driverId: d.userId, action: 'move_up' },
                                `Moved ${d.name} up in queue.`
                              )
                            }
                            className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
                            title="Move Up"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                '/api/admin/queue/override',
                                { driverId: d.userId, action: 'move_down' },
                                `Moved ${d.name} down in queue.`
                              )
                            }
                            className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
                            title="Move Down"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                '/api/admin/queue/override',
                                { driverId: d.userId, action: 'move_top' },
                                `Placed ${d.name} at #1 Top of Queue.`
                              )
                            }
                            className="rounded-lg border border-blue-300 bg-blue-50 px-2 py-1 font-bold text-blue-800 hover:bg-blue-100 cursor-pointer"
                          >
                            Top #1
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                '/api/admin/queue/override',
                                { driverId: d.userId, action: 'force_available' },
                                `Forced ${d.name} Available.`
                              )
                            }
                            className="rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1 font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                          >
                            Available
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                '/api/admin/queue/override',
                                { driverId: d.userId, action: 'force_break' },
                                `Placed ${d.name} on Break.`
                              )
                            }
                            className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                          >
                            Break
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                '/api/admin/queue/override',
                                { driverId: d.userId, action: 'force_offline' },
                                `Forced ${d.name} Offline.`
                              )
                            }
                            className="rounded-lg border border-slate-300 bg-slate-100 px-2 py-1 font-bold text-slate-700 hover:bg-slate-200 cursor-pointer"
                          >
                            Offline
                          </button>
                          {unassignedRides.length > 0 && d.isApproved && (
                            <div className="flex items-center gap-1 ml-1">
                              <select
                                value={assignRideSelections[d.userId] || unassignedRides[0].id}
                                onChange={(e) =>
                                  setAssignRideSelections({
                                    ...assignRideSelections,
                                    [d.userId]: e.target.value,
                                  })
                                }
                                className="rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                              >
                                {unassignedRides.map((ur) => (
                                  <option key={ur.id} value={ur.id}>
                                    {ur.riderName} (${ur.totalFare.toFixed(0)})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  callAdminApi(
                                    '/api/admin/queue/override',
                                    {
                                      driverId: d.userId,
                                      action: 'assign_ride',
                                      rideId:
                                        assignRideSelections[d.userId] || unassignedRides[0].id,
                                    },
                                    `Manually assigned ride to ${d.name}.`
                                  )
                                }
                                className="rounded-lg bg-slate-900 px-2 py-1 font-bold text-white hover:bg-slate-800 cursor-pointer"
                              >
                                Assign
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Daily 5-Point Vehicle Safety & Cleanliness Audit Log (Full Admins Only) */}
          {!isLimitedAdmin && (
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 bg-emerald-50/50 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-emerald-700" />
                  Daily 5-Point Vehicle Safety &amp; Cleanliness Audit Log
                </h2>
                <p className="text-xs text-slate-600">
                  Every driver must verify Tires/Brakes, Lights/Signals, Seatbelts/Anchors,
                  Windshield/Mirrors, and Interior Cleanliness once per business day before going
                  Available. All completions are stored on the backend for audit review.
                </p>
              </div>
              <div className="text-xs font-mono font-bold text-emerald-800">
                {(state.driverSafetyChecklists || []).filter(
                  (c) => c.businessDate === state.businessDate
                ).length}{' '}
                / {state.drivers.length} completed today ({state.businessDate})
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Business Date &amp; Time</th>
                    <th className="px-4 py-3 font-semibold">Driver &amp; Vehicle</th>
                    <th className="px-4 py-3 font-semibold">5-Point Verification</th>
                    <th className="px-4 py-3 font-semibold">Driver Notes</th>
                    <th className="px-4 py-3 font-semibold text-right">Audit ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(state.driverSafetyChecklists || []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        No daily vehicle safety &amp; cleanliness checklists recorded yet. Drivers
                        will be prompted to submit their 5-point check before going Available.
                      </td>
                    </tr>
                  ) : (
                    (state.driverSafetyChecklists || []).map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-800 whitespace-nowrap">
                          <div className="font-bold">{rec.businessDate}</div>
                          <div className="text-slate-500">
                            {new Date(rec.completedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{rec.driverName}</div>
                          <div className="text-[11px] text-slate-500">
                            {rec.vehicleSummary} ·{' '}
                            <span className="font-mono font-semibold">{rec.licensePlate}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1 text-[10px] font-bold text-emerald-800">
                            {rec.tiresAndBrakesOk && (
                              <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5">
                                ✓ Tires/Brakes
                              </span>
                            )}
                            {rec.lightsAndSignalsOk && (
                              <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5">
                                ✓ Lights/Horn
                              </span>
                            )}
                            {rec.seatbeltsAndRestraintsOk && (
                              <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5">
                                ✓ Seatbelts
                              </span>
                            )}
                            {rec.mirrorsAndWindshieldOk && (
                              <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5">
                                ✓ Glass/Mirrors
                              </span>
                            )}
                            {rec.interiorCleanAndOdorFreeOk && (
                              <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5">
                                ✓ Clean Cabin
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[11px] text-slate-600 max-w-[240px]">
                          {rec.notes || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-[10px] text-slate-500">
                          {rec.id}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB: RIDER BACKEND PROFILES — ADMIN-ONLY VIP & PRIVILEGED EDITOR  */}
      {/* ================================================================= */}
      {tab === 'riders' && (
        <div className="space-y-6">
          {/* Either-Admin Forgotten Password Authorization Queue (Drivers & Admins -> Driver247, Full Admins Only) */}
          {!isLimitedAdmin && (state.passwordResetRequests || []).filter((r) => r.status === 'pending').length > 0 && (
            <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-4 space-y-3">
              <div>
                <h3 className="text-sm font-extrabold text-amber-950 flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-amber-700" />
                  Pending Forgotten Password Authorizations — Drivers &amp; Admins (Resets to{' '}
                  <span className="font-mono">Driver247</span>)
                </h3>
                <p className="text-xs text-amber-900">
                  Either Admin may authorize a forgotten Driver or Admin password reset. Authorizing
                  resets the password to <strong className="font-mono">Driver247</strong> and
                  requires a private password change on sign-in.
                </p>
              </div>
              <div className="space-y-2">
                {(state.passwordResetRequests || [])
                  .filter((r) => r.status === 'pending')
                  .map((req) => {
                    const acctRole = req.accountRole || 'driver';
                    return (
                      <div
                        key={req.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white px-4 py-3 text-xs"
                      >
                        <div>
                          <div className="font-extrabold text-slate-900">
                            {req.driverName}{' '}
                            <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-700">
                              {acctRole === 'driver' ? 'Driver' : 'Admin'}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {req.driverPhone} · {req.reason || 'Forgotten password reset requested'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleAuthorizeStandardDriver247Reset(
                              req.driverId,
                              req.driverName,
                              acctRole,
                              true
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Authorize Reset → Driver247
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          <AdminRiderProfilesPanel
            riders={riders}
            blockedAddresses={state.blockedAddresses}
            authToken={authToken}
            activeAdminId={activeAdmin.id}
            canManageSensitiveActions={!isLimitedAdmin}
            onNotice={(msg) => setNotice(msg)}
            onError={(msg) => setErrorMsg(msg)}
            onRefresh={onRefresh}
            callAdminApi={callAdminApi}
          />
        </div>
      )}

      {/* ================================================================= */}
      {/* DEDICATED ADMIN ONBOARDING PORTAL (DL#, DOB, EXP, INSURANCE & AUTO-LOCK) */}
      {/* ================================================================= */}
      {tab === 'onboarding' && canAccessOnboarding && (
        <AdminOnboardingPortal
          state={state}
          activeAdmin={activeAdmin}
          authToken={authToken}
          onNotice={(msg) => setNotice(msg)}
          onError={(msg) => setErrorMsg(msg)}
          onRefresh={onRefresh}
        />
      )}

      {/* ================================================================= */}
      {/* TAB 2: PAYMENT RECONCILIATION (CREDIT VS CASH) & REFUNDS          */}
      {/* ================================================================= */}
      {tab === 'reconciliation' && (
        <div className="space-y-6">
          {/* SquareUp Direct In-App Card Processing & Manual Driver Payouts Banner */}
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-slate-900">
                <CreditCard className="h-4 w-4 text-emerald-700" />
                <span>SquareUp Direct In-App Card Processing</span>
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                    squareStatus?.connected && squareStatus?.cardProcessingEnabled
                      ? 'bg-emerald-700 text-white'
                      : squareStatus?.configured
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-700 text-white'
                  }`}
                >
                  {squareStatusLoading && !squareStatus
                    ? 'Checking...'
                    : squareStatus?.connected && squareStatus?.cardProcessingEnabled
                      ? `Connected · ${squareStatus.environment}`
                      : squareStatus?.configured
                        ? 'Check Square Secrets'
                        : 'Awaiting 4 Square Secrets'}
                </span>
                <span className="rounded bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-white">
                  Driver Payouts: Manual by Admin
                </span>
              </div>
              <p className="text-xs text-slate-700 leading-relaxed">
                {squareStatus?.connected && squareStatus?.cardProcessingEnabled ? (
                  <>
                    Connected to SquareUp location{' '}
                    <strong>{squareStatus.locationName || squareStatus.locationId}</strong> (
                    {squareStatus.environment}). Customer debit/credit cards process immediately
                    inside 24/7 Rides when they click Pay — never redirecting to squareup.com.
                  </>
                ) : (
                  <>
                    Enter <code className="font-mono font-bold">SQUARE_ACCESS_TOKEN</code>,{' '}
                    <code className="font-mono font-bold">SQUARE_APPLICATION_ID</code>,{' '}
                    <code className="font-mono font-bold">SQUARE_LOCATION_ID</code>, and{' '}
                    <code className="font-mono font-bold">SQUARE_ENVIRONMENT</code> in{' '}
                    <strong>Settings → Secrets</strong> to activate live in-app SquareUp card
                    processing.
                  </>
                )}
              </p>
              {squareStatus?.error && (
                <div className="text-[11px] font-bold text-amber-900">{squareStatus.error}</div>
              )}
            </div>
            <div className="flex flex-col items-end gap-1.5 text-right text-[11px] font-semibold text-slate-700">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={squareStatusLoading}
                  onClick={() => void fetchSquareAdminStatus()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-white px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${squareStatusLoading ? 'animate-spin' : ''}`} />
                  {squareStatusLoading ? 'Checking Square...' : 'Verify Square Connection'}
                </button>
                <button
                  type="button"
                  onClick={() => void onRefresh()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-50 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh Daily Totals
                </button>
              </div>
              <div className="text-emerald-800 font-extrabold">
                Driver Tips (15% · 20% · 25% · Custom): 100% Paid to Drivers
              </div>
            </div>
          </div>

          {/* Daily Total Board (Formula: Credit Cards + Tips - Cash) — Read-Only Totals */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Daily Total ({state.businessDate})
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Formula: <strong className="font-mono text-slate-900">Credit Cards + Card Tips − Cash Owed (30% of Cash Fares Minus Tips) = Net</strong>.
                  If <strong className="text-red-700">negative (−)</strong>, cash is owed to Admins.
                  If <strong className="text-blue-700">positive (+)</strong>, amount is owed to the Driver for Admin payout.
                </p>
              </div>
              {canAccessDriverCheckout && (
                <button
                  type="button"
                  onClick={() => setTab('driver_checkout')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 cursor-pointer"
                >
                  Open Driver Checkout →
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Driver</th>
                    <th className="px-4 py-3 font-semibold text-right">Credit Cards (+)</th>
                    <th className="px-4 py-3 font-semibold text-right">Card Tips (+)</th>
                    <th className="px-4 py-3 font-semibold text-right">Cash Owed — 30% (−)</th>
                    <th className="px-4 py-3 font-semibold text-right">Net (Cards + Tips − Cash Owed)</th>
                    <th className="px-4 py-3 font-semibold">Driver Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Checkout Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.drivers.map((d) => {
                    const net = calculateDriverDailyNet(
                      d.dailyCreditEarned,
                      d.dailyTips,
                      d.dailyCashCollected
                    );
                    const pendingSettlement = state.settlements.find(
                      (s) => s.driverId === d.userId && s.status === 'pending'
                    );
                    const effectiveNet =
                      net !== 0 ? net : pendingSettlement ? pendingSettlement.netAmount : 0;
                    const isLocked = d.status === 'locked_cash_owed';
                    return (
                      <tr key={d.userId} className={isLocked ? 'bg-red-50/50' : 'hover:bg-slate-50'}>
                        <td className="px-4 py-3 font-bold text-slate-900">
                          <div>{d.name}</div>
                          <div className="text-[11px] font-normal text-slate-500">
                            Out-of-Zone: ${d.dailyOutOfRangeFees.toFixed(2)}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                          +${d.dailyCreditEarned.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                          +${d.dailyTips.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-amber-700 tabular-nums">
                          -${d.dailyCashCollected.toFixed(2)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-extrabold tabular-nums ${
                            effectiveNet > 0
                              ? 'text-blue-700'
                              : effectiveNet < 0
                                ? 'text-red-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {effectiveNet > 0
                            ? `+$${effectiveNet.toFixed(2)} (${
                                net === 0 && pendingSettlement
                                  ? 'End-of-Day Payout Pending'
                                  : 'Owed to Driver'
                              })`
                            : effectiveNet < 0
                              ? `-$${Math.abs(effectiveNet).toFixed(2)} (Cash Owed to Admins)`
                              : '$0.00 Settled'}
                        </td>
                        <td className="px-4 py-3 font-bold">
                          {isLocked ? (
                            <span className="inline-flex items-center gap-1 text-red-700">
                              <Lock className="h-3.5 w-3.5" /> LOCKED (Cash Owed)
                            </span>
                          ) : (
                            <span className="text-slate-600 uppercase">{d.status.replace(/_/g, ' ')}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {effectiveNet < 0 || isLocked ? (
                            <button
                              type="button"
                              onClick={() => setTab('driver_checkout')}
                              className="inline-flex items-center rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-800 hover:bg-red-100 cursor-pointer"
                            >
                              Cash Owed · Open Checkout →
                            </button>
                          ) : effectiveNet > 0 ? (
                            <span className="text-blue-700 font-bold">Owed to Driver (Manual)</span>
                          ) : (
                            <span className="text-emerald-700 font-bold">Balanced ($0.00)</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="border-t-2 border-slate-300 bg-slate-100/90 font-mono text-xs font-extrabold tabular-nums">
                  <tr>
                    <td className="px-4 py-3 font-sans text-slate-900 uppercase tracking-wide">
                      Daily Total ({state.drivers.length} Drivers)
                    </td>
                    <td className="px-4 py-3 text-right text-emerald-800">
                      +${metrics.totalDriverCredit.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right text-emerald-800">
                      +${metrics.totalDriverTips.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right text-amber-800">
                      -${metrics.totalDriverCash.toFixed(2)}
                    </td>
                    <td
                      className={`px-4 py-3 text-right ${
                        metrics.totalDriverNet > 0
                          ? 'text-blue-800'
                          : metrics.totalDriverNet < 0
                            ? 'text-red-800'
                            : 'text-slate-700'
                      }`}
                    >
                      {metrics.totalDriverNet > 0
                        ? `+$${metrics.totalDriverNet.toFixed(2)} (Owed to Drivers)`
                        : metrics.totalDriverNet < 0
                          ? `-$${Math.abs(metrics.totalDriverNet).toFixed(2)} (Cash Owed to Admins)`
                          : '$0.00 Balanced'}
                    </td>
                    <td colSpan={2} className="px-4 py-3 text-right font-sans text-[11px] font-semibold text-slate-600">
                      Credit Cards + Tips − Cash
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Daily Rides Ledger — Current Business Day ONLY (00:00–23:59 Eastern Time) */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Daily Rides — Current Business Day ({state.businessDate} · 00:00–23:59)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Displays ONLY rides for today&apos;s business day plus safeguarded scheduled rides ({todayDailyRides.length} ride
                  {todayDailyRides.length === 1 ? '' : 's'}). Scheduled rides stay safeguarded until completed and roll into <strong>90-Day</strong> &amp;{' '}
                  <strong>12-Month Transaction History</strong> at 00:00 after the scheduled ride&apos;s business day (never purged).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setTransactionRange('90d');
                    setTab('transactions');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  90-Day History →
                </button>
                {isMainAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setTransactionRange('12m');
                      setTab('transactions');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                  >
                    12-Month History →
                  </button>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Ride / Reference</th>
                    <th className="px-4 py-3 font-semibold">Rider / Driver</th>
                    <th className="px-4 py-3 font-semibold text-right">Fare / Splits</th>
                    <th className="px-4 py-3 font-semibold">Admin Fare Adjust</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {todayDailyRides.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-xs text-slate-500">
                        <div className="font-bold text-slate-700">
                          No rides recorded yet for current business day {state.businessDate} (00:00–23:59).
                        </div>
                        <div className="mt-1">
                          Prior business days roll off at 00:00 Eastern Time and remain preserved in 90-Day &amp; 12-Month Transaction History.
                        </div>
                      </td>
                    </tr>
                  ) : todayDailyRides.map((r) => {
                    const aDraft = adjustDrafts[r.id] || {
                      total: r.totalFare.toFixed(2),
                      note: 'Driver chat adjustment',
                    };
                    return (
                      <tr key={r.id} className="hover:bg-slate-50 align-top">
                        <td className="px-4 py-3">
                          {r.receiptNumber && (
                            <div className="font-mono text-xs font-extrabold text-blue-800">
                              Receipt #{r.receiptNumber}
                            </div>
                          )}
                          {r.isScheduled && (
                            <div className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-950 my-0.5">
                              SCHEDULED · {r.businessDate}
                            </div>
                          )}
                          <div className="font-mono text-[11px] font-semibold text-slate-700">
                            {r.id}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {r.paymentMethod === 'cash'
                              ? 'CASH'
                              : `CARD${r.cardLast4 ? ` · •••• ${r.cardLast4}` : ''}`}{' '}
                            · {r.status.replace(/_/g, ' ')}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setReceiptModalRide(r)}
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-800 hover:bg-blue-100 cursor-pointer"
                            >
                              <Receipt className="h-3 w-3" />
                              View Receipt
                            </button>
                            {r.status !== 'cancelled_rider' && r.status !== 'cancelled_driver' && (
                              <button
                                type="button"
                                onClick={() => setEditingRideId(r.id)}
                                className="inline-flex items-center gap-1 rounded-md border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-900 hover:bg-indigo-100 cursor-pointer"
                              >
                                <Pencil className="h-3 w-3" />
                                Edit / Cancel Ride
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">
                            {r.riderName} → {r.driverName || 'Unassigned'}
                          </div>
                          <div className="text-[11px] text-slate-500 max-w-[200px] truncate">
                            {r.pickupAddress} → {r.dropoffAddress}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <div className="font-extrabold text-slate-900">
                            ${r.totalFare.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Drv ${r.driverShare.toFixed(2)} · Co ${r.companyShare.toFixed(2)}
                          </div>
                          {r.isMjsddsRide || r.discountType === 'mjsdds' ? (
                            <div className="text-[10px] font-extrabold text-blue-700">
                              MJSDDS · 100% Paid to Jack ($0 Co)
                            </div>
                          ) : (
                            (r.isVipRide || r.discountType) && (
                              <div className="text-[10px] font-bold text-amber-700">
                                VIP · 100% Drv (Gas Offset) · Charity Fees Assumed
                              </div>
                            )
                          )}
                          {r.tipAmount > 0 && (
                            <div className="text-[11px] font-bold text-emerald-700">
                              Tip ${r.tipAmount.toFixed(2)} (100% Drv)
                            </div>
                          )}
                          {r.refundAmount > 0 && (
                            <div className="mt-1 space-y-0.5">
                              <div className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                REFUNDED -${r.refundAmount.toFixed(2)}
                              </div>
                              <div className="text-[10px] font-medium text-slate-600">
                                {r.refundApprovedBy ? `Approved by ${r.refundApprovedBy}` : 'Approved in Transactions'}
                                {r.refundReceiptNumber ? ` · Receipt #${r.refundReceiptNumber}` : ''}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              step="0.01"
                              value={aDraft.total}
                              onChange={(e) =>
                                setAdjustDrafts({
                                  ...adjustDrafts,
                                  [r.id]: { ...aDraft, total: e.target.value },
                                })
                              }
                              className="w-20 rounded-lg border border-slate-300 px-2 py-1 font-mono"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                callAdminApi(
                                  `/api/admin/rides/${r.id}/adjust-fare`,
                                  { newTotalFare: Number(aDraft.total), note: aDraft.note },
                                  `Adjusted fare for ${r.id} to $${Number(aDraft.total).toFixed(2)}.`
                                )
                              }
                              className="rounded-lg bg-slate-900 px-2.5 py-1 font-bold text-white hover:bg-slate-800 cursor-pointer"
                            >
                              Adjust
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cleanup Fee & Vehicle Damage Quote Billing (100% Driver / $0 Company) */}
          <div className="rounded-2xl border border-amber-300 bg-white overflow-hidden">
            <div className="border-b border-amber-200 bg-amber-50/70 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-700" />
                  Cleanup Fee &amp; Vehicle Damage Quotes (100% Paid to Driver · $0 Company)
                </h2>
                <p className="text-xs text-slate-700 mt-0.5">
                  Variable quote-based billing: When a rider makes a mess (bodily fluids/odors) or
                  damages a vehicle, enter the certified cleaner or repair shop quote below to
                  charge the rider. <strong>Driver receives 100%</strong>; company receives $0.00.
                </p>
              </div>
              {pendingIncidentCharges.length > 0 && (
                <span className="rounded-full bg-red-600 px-3 py-1 text-xs font-extrabold text-white">
                  {pendingIncidentCharges.length} Pending Driver Alert
                  {pendingIncidentCharges.length === 1 ? '' : 's'}
                </span>
              )}
            </div>

            <div className="p-5 space-y-5">
              {/* Pending Driver-Reported Incidents */}
              {pendingIncidentCharges.length > 0 ? (
                <div className="space-y-3">
                  <div className="text-xs font-extrabold uppercase tracking-wide text-amber-900">
                    Awaiting Certified Cleaner / Repair Shop Quote
                  </div>
                  {pendingIncidentCharges.map((inc) => {
                    const draft = incidentQuoteDrafts[inc.id] || {
                      amount: '',
                      vendorName: '',
                      quoteNotes: '',
                    };
                    return (
                      <div
                        key={inc.id}
                        className="rounded-xl border border-amber-300 bg-amber-50/50 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="font-extrabold text-slate-900">
                            <span
                              className={`mr-2 inline-block rounded px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                                inc.type === 'cleanup'
                                  ? 'bg-amber-200 text-amber-950'
                                  : 'bg-red-200 text-red-950'
                              }`}
                            >
                              {inc.type === 'cleanup' ? 'Cleanup Fee' : 'Vehicle Damage'}
                            </span>
                            Rider: {inc.riderName} · Driver: {inc.driverName} · Ride {inc.rideId}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Reported {new Date(inc.createdAt).toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs text-slate-700">
                          <strong>Driver Report:</strong> {inc.driverNotes}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs">
                          <input
                            type="text"
                            value={draft.vendorName}
                            onChange={(e) =>
                              setIncidentQuoteDrafts({
                                ...incidentQuoteDrafts,
                                [inc.id]: { ...draft, vendorName: e.target.value },
                              })
                            }
                            placeholder={
                              inc.type === 'cleanup'
                                ? 'Certified cleaner name *'
                                : 'Repair shop name *'
                            }
                            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                          />
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            value={draft.amount}
                            onChange={(e) =>
                              setIncidentQuoteDrafts({
                                ...incidentQuoteDrafts,
                                [inc.id]: { ...draft, amount: e.target.value },
                              })
                            }
                            placeholder="Quote amount ($) *"
                            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                          />
                          <input
                            type="text"
                            value={draft.quoteNotes}
                            onChange={(e) =>
                              setIncidentQuoteDrafts({
                                ...incidentQuoteDrafts,
                                [inc.id]: { ...draft, quoteNotes: e.target.value },
                              })
                            }
                            placeholder="Quote # / invoice notes"
                            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                          />
                          <button
                            type="button"
                            disabled={
                              incidentBusyId === inc.id ||
                              !draft.amount ||
                              Number(draft.amount) <= 0
                            }
                            onClick={async () => {
                              setIncidentBusyId(inc.id);
                              try {
                                const amt = Number(draft.amount);
                                await callAdminApi(
                                  `/api/admin/incidents/${inc.id}/charge`,
                                  {
                                    amount: amt,
                                    vendorName:
                                      draft.vendorName.trim() ||
                                      (inc.type === 'cleanup'
                                        ? 'Certified Cleaner Quote'
                                        : 'Repair Shop Quote'),
                                    quoteNotes: draft.quoteNotes.trim(),
                                  },
                                  `Billed $${amt.toFixed(2)} ${
                                    inc.type === 'cleanup'
                                      ? 'Cleanup Fee'
                                      : 'Vehicle Damage'
                                  } to ${inc.riderName} (100% credited to ${inc.driverName}).`
                                );
                              } finally {
                                setIncidentBusyId(null);
                              }
                            }}
                            className="rounded-lg bg-amber-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-40 cursor-pointer"
                          >
                            {incidentBusyId === inc.id
                              ? 'Charging...'
                              : 'Charge Rider (100% to Driver)'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                  No pending driver-reported mess or vehicle damage alerts right now.
                </div>
              )}

              {/* Direct Admin Cleanup / Damage Quote Entry for Any Ride */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="text-xs font-extrabold text-slate-900">
                  Log &amp; Charge Certified Cleaner / Repair Shop Quote on Any Ride (100% to Driver)
                </div>
                <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5 text-xs">
                  <select
                    value={directIncidentRideId}
                    onChange={(e) => setDirectIncidentRideId(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs md:col-span-2"
                  >
                    <option value="">Select ride (Rider · Driver · ID)...</option>
                    {state.rides.slice(0, 60).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.riderName} ({r.driverName || 'No Driver'}) · {r.businessDate} · {r.id}
                      </option>
                    ))}
                  </select>
                  <select
                    value={directIncidentType}
                    onChange={(e) =>
                      setDirectIncidentType(e.target.value as 'cleanup' | 'vehicle_damage')
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="cleanup">Cleanup Fee (Mess / Fluids / Odors)</option>
                    <option value="vehicle_damage">Vehicle Damage (Repair Shop Quote)</option>
                  </select>
                  <input
                    type="text"
                    value={directIncidentVendor}
                    onChange={(e) => setDirectIncidentVendor(e.target.value)}
                    placeholder={
                      directIncidentType === 'cleanup'
                        ? 'Certified cleaner name'
                        : 'Repair shop name'
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={directIncidentAmount}
                    onChange={(e) => setDirectIncidentAmount(e.target.value)}
                    placeholder="Quote ($) *"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    type="text"
                    value={directIncidentNotes}
                    onChange={(e) => setDirectIncidentNotes(e.target.value)}
                    placeholder="Quote reference / damage or cleanup description..."
                    className="flex-1 min-w-[220px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                  <button
                    type="button"
                    disabled={
                      incidentBusyId === 'direct' ||
                      !directIncidentRideId ||
                      !directIncidentAmount ||
                      Number(directIncidentAmount) <= 0
                    }
                    onClick={async () => {
                      setIncidentBusyId('direct');
                      try {
                        const amt = Number(directIncidentAmount);
                        await callAdminApi(
                          `/api/admin/rides/${directIncidentRideId}/incident-charge`,
                          {
                            type: directIncidentType,
                            amount: amt,
                            vendorName:
                              directIncidentVendor.trim() ||
                              (directIncidentType === 'cleanup'
                                ? 'Certified Cleaner Quote'
                                : 'Repair Shop Quote'),
                            quoteNotes: directIncidentNotes.trim(),
                            driverNotes: directIncidentNotes.trim(),
                          },
                          `Billed $${amt.toFixed(2)} ${
                            directIncidentType === 'cleanup' ? 'Cleanup Fee' : 'Vehicle Damage'
                          } (100% credited to driver).`
                        );
                        setDirectIncidentAmount('');
                        setDirectIncidentVendor('');
                        setDirectIncidentNotes('');
                      } finally {
                        setIncidentBusyId(null);
                      }
                    }}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  >
                    {incidentBusyId === 'direct'
                      ? 'Billing...'
                      : 'Charge Rider (100% to Driver)'}
                  </button>
                </div>
              </div>

              {/* Incident Billing History */}
              {allIncidentCharges.filter((i) => i.status !== 'reported').length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3.5 py-2.5 font-semibold">Type / Vendor Quote</th>
                        <th className="px-3.5 py-2.5 font-semibold">Rider / Driver</th>
                        <th className="px-3.5 py-2.5 font-semibold">Status</th>
                        <th className="px-3.5 py-2.5 font-semibold text-right">
                          Amount (100% Drv / $0 Co)
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {allIncidentCharges
                        .filter((i) => i.status !== 'reported')
                        .slice(0, 20)
                        .map((inc) => (
                          <tr key={inc.id}>
                            <td className="px-3.5 py-2.5">
                              <div className="font-bold text-slate-900">
                                {inc.type === 'cleanup' ? 'Cleanup Fee' : 'Vehicle Damage'} ·{' '}
                                {inc.vendorName || 'Quoted'}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {inc.quoteNotes || inc.driverNotes}
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-700">
                              <div className="font-semibold">{inc.riderName}</div>
                              <div className="text-[11px] text-slate-500">
                                Driver: {inc.driverName} · Ride {inc.rideId}
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5">
                              <span
                                className={`inline-block rounded px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                                  inc.status === 'charged'
                                    ? 'bg-emerald-100 text-emerald-900'
                                    : 'bg-red-100 text-red-900'
                                }`}
                              >
                                {inc.status === 'charged'
                                  ? 'Charged to Card'
                                  : 'Unpaid — Rider Blocked'}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                              <div className="font-extrabold text-emerald-700">
                                ${inc.amount.toFixed(2)}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                Drv ${inc.driverShare.toFixed(2)} · Co $0.00
                              </div>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB: DRIVERS ONLY                                                 */}
      {/* ================================================================= */}
      {tab === 'drivers' && canAccessCompliance && (
        <AdminDriversPanel
          drivers={state.drivers}
          users={state.users}
          passwordResetRequests={state.passwordResetRequests || []}
          activeAdmin={activeAdmin}
          authToken={authToken}
          onRefresh={onRefresh}
          onNotice={(msg) => {
            setErrorMsg(null);
            setNotice(msg);
          }}
          onError={(msg) => {
            setNotice(null);
            setErrorMsg(msg);
          }}
          onJumpToOnboarding={canAccessOnboarding ? () => setTab('onboarding') : undefined}
          callAdminApi={callAdminApi}
          onAuthorizeDriver247Reset={handleAuthorizeStandardDriver247Reset}
        />
      )}

      {/* ================================================================= */}
      {/* TAB 4: ADMIN ACTIVITY LOG (Jack Hardy ONLY)                       */}
      {/* ================================================================= */}
      {tab === 'activity' && canAccessActivityLog && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <ClipboardList className="h-5 w-5 text-blue-700" />
                  Admin Activity Log — Overrides &amp; Refunds Only
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Displays only Admin actions for overrides (queue overrides &amp; block overrides)
                  and ride refunds with full Admin attribution.
                </p>
              </div>
              <button
                type="button"
                onClick={handleExportActivityCsv}
                disabled={filteredActivityLogs.length === 0}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <Download className="h-4 w-4 text-blue-700" />
                Export Filtered CSV ({filteredActivityLogs.length})
              </button>
            </div>

            {/* Activity Breakdown KPI Strip (Overrides & Refunds Only) */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-slate-500">Total Overrides &amp; Refunds</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-slate-900 tabular-nums">
                  {activityStats.total}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-emerald-800">Refunds Issued</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-emerald-900 tabular-nums">
                  {activityStats.refundCount}
                </div>
              </div>
              <div className="rounded-xl border border-sky-200 bg-sky-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-sky-800">Admin Overrides</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-sky-900 tabular-nums">
                  {activityStats.overrideCount}
                </div>
              </div>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-indigo-800">Jack Hardy</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-indigo-900 tabular-nums">
                  {activityStats.jackCount}
                </div>
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-blue-800">Mandi Bonnette</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-blue-900 tabular-nums">
                  {activityStats.mandiCount}
                </div>
              </div>
            </div>

            {/* Filter Controls */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Filter by Admin
                </label>
                <select
                  value={activityAdminFilter}
                  onChange={(e) =>
                    setActivityAdminFilter(e.target.value as 'all' | 'admin-1' | 'admin-2')
                  }
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                >
                  <option value="all">All Admins</option>
                  <option value="admin-2">Jack Hardy</option>
                  <option value="admin-1">Mandi Bonnette</option>
                </select>
              </div>

              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Filter by Action Type
                </label>
                <select
                  value={activityCategoryFilter}
                  onChange={(e) =>
                    setActivityCategoryFilter(e.target.value as 'all' | AdminActivityCategory)
                  }
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                >
                  <option value="all">All Overrides &amp; Refunds</option>
                  <option value="refund_billing">Refunds Only</option>
                  <option value="queue_override">Overrides Only</option>
                </select>
              </div>

              <div className="md:col-span-4">
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Search Audit Records
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={activitySearch}
                    onChange={(e) => setActivitySearch(e.target.value)}
                    placeholder="Search driver, rider, ride ID, refund, reason..."
                    className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400"
                  />
                </div>
              </div>

              <div className="md:col-span-2 flex items-end">
                <button
                  type="button"
                  onClick={() => {
                    setActivityAdminFilter('all');
                    setActivityCategoryFilter('all');
                    setActivitySearch('');
                  }}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Clear Filters
                </button>
              </div>
            </div>
          </div>

          {/* Chronological Audit Table */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Chronological Operations Log ({filteredActivityLogs.length} matching)
              </h3>
              <span className="text-[11px] font-semibold text-slate-500">
                Newest actions shown first · Persisted in SQLite audit ledger
              </span>
            </div>

            {filteredActivityLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No Admin Activity Log entries match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-bold whitespace-nowrap">Timestamp</th>
                      <th className="px-4 py-3 font-bold whitespace-nowrap">Admin</th>
                      <th className="px-4 py-3 font-bold whitespace-nowrap">Operation</th>
                      <th className="px-4 py-3 font-bold whitespace-nowrap">Target</th>
                      <th className="px-4 py-3 font-bold">Details &amp; Documented Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredActivityLogs.map((entry) => {
                      const catMeta = ACTIVITY_CATEGORY_META[entry.category] || {
                        label: entry.category,
                        badgeClass: 'bg-slate-100 text-slate-800 border-slate-200',
                      };
                      const dt = new Date(entry.createdAt);
                      const formattedTime = Number.isNaN(dt.getTime())
                        ? entry.createdAt
                        : dt.toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                            second: '2-digit',
                          });
                      const isMandi = entry.adminId === 'admin-1';

                      return (
                        <tr key={entry.id} className="hover:bg-slate-50/70 align-top">
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap tabular-nums">
                            {formattedTime}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-extrabold text-slate-900">{entry.adminName}</div>
                            <span
                              className={`mt-1 inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                                isMandi
                                  ? 'border-blue-200 bg-blue-50 text-blue-800'
                                  : 'border-indigo-200 bg-indigo-50 text-indigo-800'
                              }`}
                            >
                              Supervisor
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${catMeta.badgeClass}`}
                            >
                              {catMeta.label}
                            </span>
                            <div className="mt-1 font-bold text-slate-900">{entry.action}</div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                              {entry.targetType}
                            </div>
                            <div className="font-bold text-slate-800">
                              {entry.targetName || '—'}
                            </div>
                            {entry.targetId && (
                              <div className="font-mono text-[10px] text-slate-500">
                                {entry.targetId}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-700 leading-relaxed min-w-[280px]">
                            <div>{entry.summary}</div>
                            {entry.reason && (
                              <div className="mt-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700">
                                <span className="font-bold text-slate-900">Reason:</span>{' '}
                                {entry.reason}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB: ALL SCHEDULED RIDES (Visible to ALL Admins)                  */}
      {/* ================================================================= */}
      {tab === 'scheduled' && (() => {
        const nowMs = Date.now();
        const isScheduledRecordDone = (r: RideRecord) =>
          isRideStatusTerminal(r.status) ||
          Boolean(r.completedAt) ||
          cloudTerminalScheduledRideIds.has(r.id) ||
          isScheduledRidePastExpired(r, nowMs);

        const allScheduled = state.rides.filter((r) => r.isScheduled);
        const upcomingScheduled = allScheduled
          .filter((r) => !isScheduledRecordDone(r))
          .sort(
            (a, b) =>
              Date.parse(a.scheduledFor || a.createdAt) - Date.parse(b.scheduledFor || b.createdAt)
          );
        const pastScheduled = allScheduled
          .filter((r) => isScheduledRecordDone(r))
          .sort(
            (a, b) =>
              Date.parse(b.scheduledFor || b.createdAt) - Date.parse(a.scheduledFor || a.createdAt)
          );

        const renderScheduledCard = (sr: RideRecord) => {
          const assignedDrv = sr.driverId
            ? state.drivers.find((d) => d.userId === sr.driverId) || null
            : null;
          const schedMs = sr.scheduledFor ? Date.parse(sr.scheduledFor) : NaN;
          const minsUntil = Number.isFinite(schedMs)
            ? Math.round((schedMs - nowMs) / 60_000)
            : null;
          const leadMins = sr.scheduledDispatchLeadMinutes || SCHEDULED_DISPATCH_LEAD_MINUTES;
          const openAt = getScheduledDispatchOpenAt(sr.scheduledFor, leadMins);
          const isTerminalStatus = isRideStatusTerminal(sr.status);
          const isPastExpired = !isTerminalStatus && isScheduledRidePastExpired(sr, nowMs);
          const isDone = isScheduledRecordDone(sr);
          const driverOfflineNearPickup =
            !isDone &&
            sr.status === 'requested' &&
            sr.scheduledAccepted &&
            assignedDrv &&
            (assignedDrv.status === 'offline' || assignedDrv.status === 'on_break') &&
            minsUntil !== null &&
            minsUntil <= 45;

          return (
            <div
              key={sr.id}
              className={`rounded-2xl border bg-white p-4 space-y-3 ${
                driverOfflineNearPickup
                  ? 'border-red-400 ring-2 ring-red-100'
                  : isDone
                    ? 'border-slate-200 opacity-75'
                    : sr.scheduledAccepted
                      ? 'border-blue-200'
                      : 'border-amber-300'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-md px-2.5 py-0.5 text-[11px] font-extrabold uppercase ${
                        isDone
                          ? 'bg-slate-100 text-slate-700'
                          : sr.status !== 'requested'
                            ? 'bg-emerald-100 text-emerald-900'
                            : sr.scheduledAccepted
                              ? 'bg-blue-100 text-blue-900'
                              : 'bg-amber-100 text-amber-950'
                      }`}
                    >
                      {isTerminalStatus
                        ? sr.status.replace('_', ' ')
                        : isPastExpired
                          ? 'PAST WINDOW / CLOSED'
                          : cloudTerminalScheduledRideIds.has(sr.id)
                            ? 'COMPLETED / CLOSED'
                            : sr.status !== 'requested'
                              ? `ACTIVE: ${sr.status.replace('_', ' ')}`
                              : sr.scheduledAccepted
                                ? 'CONFIRMED ON DRIVER SCHEDULE'
                                : 'AWAITING DRIVER ACCEPTANCE (1ST PRIORITY)'}
                    </span>
                    <span className="text-sm font-extrabold text-slate-900">
                      {sr.scheduledFor ? new Date(sr.scheduledFor).toLocaleString() : 'TBD'}
                    </span>
                    {!isDone && minsUntil !== null && (
                      <span className="font-mono text-xs font-bold text-blue-700">
                        ({minsUntil > 0 ? `in ${minsUntil} min` : `${Math.abs(minsUntil)} min past`})
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-700">
                    <span className="font-bold text-slate-900">Rider:</span> {sr.riderName}
                    {sr.riderPhone ? ` (${sr.riderPhone})` : ''} ·{' '}
                    <span className="font-bold text-slate-900">Fare:</span>{' '}
                    <span className="font-mono font-bold text-emerald-700">
                      ${sr.totalFare.toFixed(2)}
                    </span>{' '}
                    ({sr.paymentMethod.toUpperCase()})
                  </div>
                  <div className="text-xs text-slate-700">
                    <span className="font-semibold">Route:</span> {sr.pickupAddress} → {sr.dropoffAddress}
                  </div>
                  <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      <span className="font-semibold text-slate-800">Driver:</span>{' '}
                      {sr.driverName ? (
                        <>
                          <strong>{sr.driverName}</strong>
                          {assignedDrv ? ` (${assignedDrv.status.replace('_', ' ')})` : ''}
                        </>
                      ) : (
                        <span className="text-amber-800 font-bold">Unassigned — Broadcasting First Priority</span>
                      )}
                    </span>
                    {openAt && !isDone && (
                      <span>
                        · 15-Min Auto-Redispatch: <strong>#1 Priority</strong>
                        {sr.scheduledRedispatch15mAt ? ' (Redispatched)' : ''}
                        {sr.scheduledRedispatch15mDriverAckAt ? ' · Driver Queued ✓' : ''}
                        {sr.scheduledRedispatch15mRiderAckAt ? ' · Rider On Way ✓' : ''}
                      </span>
                    )}
                  </div>
                </div>

                {(!isDone || !isTerminalStatus || (isJackOwner && sr.status !== 'completed')) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {isJackOwner && sr.status !== 'completed' && (
                      <>
                        <button
                          type="button"
                          disabled={jackRedispatchBusy}
                          onClick={() =>
                            void handleJackRedispatchRide(
                              sr,
                              'make_current',
                              sr.driverId || sr.requestedDriverId || approvedDriversForRedispatch[0]?.userId
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                        >
                          <Car className="h-3.5 w-3.5" />
                          Push Current to Driver App
                        </button>
                        <button
                          type="button"
                          disabled={jackRedispatchBusy}
                          onClick={() => void handleJackRedispatchRide(sr, 'queue')}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3 py-2 text-xs font-extrabold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Re-Dispatch to Queue
                        </button>
                      </>
                    )}
                    {!isTerminalStatus && (
                      <button
                        type="button"
                        onClick={() => setEditingRideId(sr.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-700 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-800 cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit / Cancel Ride
                      </button>
                    )}
                    {!isDone && sr.driverId && (
                      <button
                        type="button"
                        onClick={() =>
                          callAdminApi(
                            `/api/admin/rides/${sr.id}/send-scheduled-reminder`,
                            {},
                            `2-hour pickup reminder sent to ${sr.driverName || 'assigned driver'}!`
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
                      >
                        <BellRing className="h-3.5 w-3.5" />
                        {sr.scheduledReminder2hSentAt ? 'Resend Reminder' : 'Send Reminder Now'}
                      </button>
                    )}
                    {isJackOwner && !isDone && sr.status === 'requested' && sr.driverId && (
                      <button
                        type="button"
                        onClick={() =>
                          callAdminApi(
                            `/api/admin/rides/${sr.id}/reopen-scheduled`,
                            {},
                            'Scheduled ride re-opened to first-priority queue.'
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100 cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Re-Open to Queue
                      </button>
                    )}
                  </div>
                )}
              </div>

              {driverOfflineNearPickup && (
                <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-900 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  Alert: Assigned driver {assignedDrv?.name} is currently {assignedDrv?.status.replace('_', ' ')} within 45 minutes of pickup! Send a reminder or re-open to queue.
                </div>
              )}

              {sr.scheduledReminder2hSentAt && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-950">
                  <span className="font-extrabold">
                    2-Hour Reminder Sent ({new Date(sr.scheduledReminder2hSentAt).toLocaleString()} · Driver App Alert):
                  </span>{' '}
                  {sr.scheduledReminder2hMessage}
                </div>
              )}
            </div>
          );
        };

        return (
          <div className="space-y-4">
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
                  <Calendar className="h-5 w-5 text-amber-700" />
                  Upcoming Scheduled Rides ({upcomingScheduled.length} Upcoming · {pastScheduled.length} Past/Completed)
                </h2>
                <p className="text-xs text-slate-700 mt-0.5">
                  Scheduled rides have first priority, dispatch immediately to available drivers, and are safeguarded until completed (rolling into 90-Day &amp; 12-Month Transaction History only at 00:00 after the scheduled ride&apos;s business day). Completed and past-window rides are archived below and never re-dispatched.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isJackOwner && (
                  <button
                    type="button"
                    disabled={jackRedispatchBusy}
                    onClick={() => void handleJackRefreshAndDispatchAll()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${jackRedispatchBusy ? 'animate-spin' : ''}`} />
                    Refresh &amp; Re-Dispatch All Rides
                  </button>
                )}
                {isMainAdmin && isCloudAdminVerified && (
                  <button
                    type="button"
                    disabled={manualCloudRestoring}
                    onClick={() => void handleManualRestoreAllFromCloud()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                  >
                    <Cloud className="h-3.5 w-3.5" />
                    {manualCloudRestoring ? 'Restoring...' : 'Restore From Cloud'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onRefresh}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3.5 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh Schedule
                </button>
              </div>
            </div>

            <AnimatedRideCardList
              items={upcomingScheduled}
              getKey={(sr) => sr.id}
              itemSpacing="md"
              emptyState={
                <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                  No upcoming scheduled rides right now.
                </div>
              }
              renderItem={(sr) => renderScheduledCard(sr)}
            />

            {pastScheduled.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <button
                  type="button"
                  onClick={() => setShowPastScheduledRides((v) => !v)}
                  className="w-full flex items-center justify-between text-left text-xs font-extrabold uppercase tracking-wide text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Archive className="h-4 w-4 text-slate-500" />
                    Completed, Cancelled &amp; Past Scheduled Rides ({pastScheduled.length})
                  </span>
                  <span className="text-[11px] font-bold text-blue-700">
                    {showPastScheduledRides ? 'Hide History ▲' : 'Show History ▼'}
                  </span>
                </button>
                {showPastScheduledRides && (
                  <AnimatedRideCardList
                    items={pastScheduled}
                    getKey={(sr) => sr.id}
                    itemSpacing="md"
                    className="pt-1"
                    renderItem={(sr) => renderScheduledCard(sr)}
                  />
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* ================================================================= */}
      {/* TAB 5: SUPERVISOR CHAT (ALL ADMINS)                               */}
      {/* ================================================================= */}
      {tab === 'chat' && canAccessSupervisorChat && (
        <AdminChatPanel
          title="Supervisor Chat Desk (1 Active Chat Max)"
          messages={state.chatMessages}
          chatSessions={state.chatSessions}
          currentUserId={activeAdmin.id}
          currentUserName={`${activeAdmin.name} (${activeAdmin.adminTitle || 'Supervisor'})`}
          currentUserRole={activeAdmin.role}
          activeAdminPhone={maskedAdminLine}
          onlineAdminCount={loggedInAdmins.length}
          allRides={state.rides}
          onAcceptSession={handleAcceptChatSession}
          onRequeueSession={handleRequeueChatSession}
          onCloseSession={handleCloseChatSession}
          onGuestDecision={canAccessFullOps ? handleGuestDecision : undefined}
          onSendMessage={async (payload) => {
            const res = await fetch('/api/chat', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Unable to send message.');
            await onRefresh();
          }}
          onGenerateTempPasswordForThread={
            isMainAdmin
              ? async (targetUserId, customerRole, customerName) => {
                  await handleGenerateAndSendTempPassword(targetUserId, customerName, customerRole);
                }
              : undefined
          }
        />
      )}
      {/* ================================================================= */}
      {/* TAB: ANALYTICS (Daily Ride Volume, Average Fare & Driver Metrics) */}
      {/* ================================================================= */}
      {tab === 'analytics' && (
        <AdminAnalyticsPanel
          rides={state.rides}
          drivers={state.drivers}
          settlements={state.settlements}
          cancellationLogs={state.cancellationLogs}
          businessDate={state.businessDate}
        />
      )}

      {/* ================================================================= */}
      {/* TAB: TRANSACTIONS (Daily Business Day, 90-Day & 12-Month Archive) */}
      {/* ================================================================= */}
      {tab === 'transactions' && (
        <AdminTransactionsPanel
          authToken={authToken}
          isMainAdmin={isMainAdmin}
          businessDate={state.businessDate}
          maxRefundAmount={isLimitedAdmin ? LIMITED_ADMIN_MAX_REFUND_DOLLARS : null}
          range={!isMainAdmin && transactionRange === '12m' ? '90d' : transactionRange}
          onChangeRange={(nextRange) =>
            setTransactionRange(!isMainAdmin && nextRange === '12m' ? '90d' : nextRange)
          }
          onRefundIssued={onRefresh}
          onEditRide={(rideId) => setEditingRideId(rideId)}
          existingRideIds={new Set(state.rides.map((r) => r.id))}
        />
      )}

      {/* ================================================================= */}
      {/* TAB: DRIVER CHECKOUT — CASH OWED COLLECTION (Jack & Mandi ONLY)   */}
      {/* ================================================================= */}
      {tab === 'driver_checkout' && canAccessDriverCheckout && (
        <AdminDriverCheckoutPanel
          activeAdmin={activeAdmin}
          businessDate={state.businessDate}
          drivers={state.drivers}
          settlements={state.settlements}
          callAdminApi={callAdminApi}
        />
      )}

      {/* ================================================================= */}
      {/* TAB: LAUNCH READINESS & GO-LIVE CENTER (Main Admin Only)          */}
      {/* ================================================================= */}
      {tab === 'launch' && canAccessLaunch && (
        <AdminLaunchReadinessPanel
          authToken={authToken}
          onRefresh={onRefresh}
          onJumpToReconciliation={() =>
            setTab(canAccessDriverCheckout ? 'driver_checkout' : 'fleet')
          }
          onJumpToOnboarding={() => setTab('onboarding')}
          onJumpToCompliance={() => setTab('drivers')}
        />
      )}
      <ReceiptCardModal
        ride={receiptModalRide}
        authToken={authToken}
        onClose={() => setReceiptModalRide(null)}
        onReceiptSent={onRefresh}
      />
      <AdminRideEditModal
        ride={editingRide}
        drivers={state.drivers}
        authToken={authToken}
        onClose={() => setEditingRideId(null)}
        onSaved={handleAdminRideSaved}
      />
    </div>
  );
};
