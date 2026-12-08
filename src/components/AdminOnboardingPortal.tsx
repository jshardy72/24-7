import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Car,
  CheckCircle2,
  Cloud,
  CloudOff,
  Crown,
  KeyRound,
  Landmark,
  Save,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type { AppStateSnapshot, DriverProfile, UserAccount } from '../shared/types';
import { matchesPhoneSearch, validatePasswordStrength } from '../shared/passwordPolicy';
import {
  getAdminPermissionSummary,
  isLimitedChatRefundAdmin,
  isMandiAdmin,
} from '../shared/adminPermissions';
import { useFirebase } from '../contexts/FirebaseContext';

type StaffClassification = 'driver_only' | 'admin_only' | 'driver_and_admin';
type OnboardingScreen = 'home' | 'new' | 'existing';
type DriverCategoryTab = 'current' | 'inactive' | 'blocked';
type EditableEmpStatus = 'active' | 'temp_driver' | 'terminated' | 'voluntary_quit' | 'suspended';

interface StaffDirectoryEntry {
  user: UserAccount;
  driver: DriverProfile | null;
  classification: StaffClassification;
  category: DriverCategoryTab;
  isActive: boolean;
  isPaymentBlocked: boolean;
  isPaperworkBlocked: boolean;
  blockReasons: string[];
  inactiveReasonLabel: string | null;
  isMainAdminJack: boolean;
}

interface AdminOnboardingPortalProps {
  state: AppStateSnapshot;
  activeAdmin: UserAccount;
  authToken: string;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onRefresh: () => Promise<void>;
}

const CLASSIFICATION_LABELS: Record<StaffClassification, string> = {
  driver_only: 'Driver Only',
  admin_only: 'Admin Only',
  driver_and_admin: 'Driver & Admin',
};

function deriveClassification(user: UserAccount, driver: DriverProfile | null): StaffClassification {
  if (user.role === 'driver') return 'driver_only';
  if (user.isAlsoDriver || (driver && (driver.isAdminDriver || driver.isApproved))) {
    return 'driver_and_admin';
  }
  return 'admin_only';
}

function deriveEntryStatus(
  user: UserAccount,
  driver: DriverProfile | null
): {
  category: DriverCategoryTab;
  isActive: boolean;
  isPaymentBlocked: boolean;
  isPaperworkBlocked: boolean;
  blockReasons: string[];
  inactiveReasonLabel: string | null;
} {
  if (user.id === 'admin-2') {
    return {
      category: 'current',
      isActive: true,
      isPaymentBlocked: false,
      isPaperworkBlocked: false,
      blockReasons: [],
      inactiveReasonLabel: null,
    };
  }

  const emp = driver?.employmentStatus;
  const isTerminatedOrTempOrDeactivated =
    Boolean(user.isBanned) ||
    Boolean(driver?.blockedFromAllApps) ||
    emp === 'terminated' ||
    emp === 'temp_driver' ||
    emp === 'voluntary_quit' ||
    emp === 'voluntary_termination' ||
    emp === 'rehireable_termination' ||
    emp === 'suspended' ||
    (driver !== null && user.role === 'driver' && !driver.isApproved);

  if (isTerminatedOrTempOrDeactivated) {
    const label =
      emp === 'temp_driver'
        ? 'Temporary Driver'
        : emp === 'terminated'
          ? 'Terminated'
          : emp === 'voluntary_quit' || emp === 'voluntary_termination'
            ? 'Voluntary Quit'
            : emp === 'rehireable_termination'
              ? 'Rehireable Termination'
              : emp === 'suspended'
                ? 'Suspended'
                : 'Inactive';
    return {
      category: 'inactive',
      isActive: false,
      isPaymentBlocked: false,
      isPaperworkBlocked: false,
      blockReasons: [],
      inactiveReasonLabel: label,
    };
  }

  // Payment or Paperwork Compliance Blocks (Drivers Blocked)
  const isPaymentBlocked = Boolean(driver && driver.status === 'locked_cash_owed');
  const expiredDocs: string[] = [];
  if (driver) {
    if (driver.licenseDocStatus === 'expired') expiredDocs.push("Driver's License");
    if (driver.insuranceDocStatus === 'expired') expiredDocs.push('Auto Insurance');
    if (driver.registrationDocStatus === 'expired') expiredDocs.push('Vehicle Registration');
  }
  const isPaperworkBlocked = Boolean(
    driver &&
      (driver.docsExpiredLocked ||
        driver.status === 'locked_expired_docs' ||
        expiredDocs.length > 0)
  );

  const blockReasons: string[] = [];
  if (isPaymentBlocked) {
    blockReasons.push('Payment Compliance — Cash Balance Owed');
  }
  if (isPaperworkBlocked) {
    blockReasons.push(
      expiredDocs.length > 0
        ? `Paperwork Compliance — Expired: ${expiredDocs.join(', ')}`
        : 'Paperwork Compliance — Expired Required Documents'
    );
  }

  if (isPaymentBlocked || isPaperworkBlocked) {
    return {
      category: 'blocked',
      isActive: true,
      isPaymentBlocked,
      isPaperworkBlocked,
      blockReasons,
      inactiveReasonLabel: null,
    };
  }

  return {
    category: 'current',
    isActive: true,
    isPaymentBlocked: false,
    isPaperworkBlocked: false,
    blockReasons: [],
    inactiveReasonLabel: null,
  };
}

export const AdminOnboardingPortal: React.FC<AdminOnboardingPortalProps> = ({
  state,
  activeAdmin,
  authToken,
  onNotice,
  onError,
  onRefresh,
}) => {
  const [screen, setScreen] = useState<OnboardingScreen>('home');
  const [driverTab, setDriverTab] = useState<DriverCategoryTab>('current');
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [inlineFormError, setInlineFormError] = useState<string | null>(null);

  const {
    user: firebaseUser,
    authBusy: cloudAuthBusy,
    isCloudAdminVerified,
    cloudStaffRoster,
    signInWithGoogle,
    saveCloudStaffRecord,
    deleteCloudStaffRecord,
  } = useFirebase();

  // Main Admin Jack Personal Info & Publishing Settings (collapsible)
  const [showJackEditor, setShowJackEditor] = useState(false);
  const jackDriver = useMemo(
    () => state.drivers.find((d) => d.userId === activeAdmin.id) || null,
    [state.drivers, activeAdmin.id]
  );
  const [jackForm, setJackForm] = useState({
    name: activeAdmin.name || 'Jack Hardy',
    email: activeAdmin.email || 'jack@247ridesmansfield.com',
    homeAddress: activeAdmin.homeAddress || '',
    vehicleMake: jackDriver?.vehicleMake || 'Chevrolet',
    vehicleModel: jackDriver?.vehicleModel || 'Suburban',
    vehicleYear: String(jackDriver?.vehicleYear || 2024),
    vehicleColor: jackDriver?.vehicleColor || 'Black',
    licensePlate: jackDriver?.licensePlate || 'OH-247-ADM',
    currentPassword: '',
    newPassword: '',
    confirmNewPassword: '',
  });
  const [savingJack, setSavingJack] = useState(false);

  // New Staff Onboarding Form State
  const [newClassification, setNewClassification] = useState<StaffClassification>('driver_only');
  const [newForm, setNewForm] = useState({
    name: '',
    phone: '',
    email: '',
    vehicleMake: 'Toyota',
    vehicleModel: 'Camry',
    vehicleYear: '2024',
    vehicleColor: 'Silver',
    licensePlate: '',
    driverLicenseNumber: '',
    driverDob: '1988-05-15',
    licenseExpiry: '2028-12-31',
    licenseVerified: true,
    insuranceCompanyName: 'Progressive',
    insurancePolicyNumber: '',
    insuranceCoverageStart: '2026-01-01',
    insuranceExpiry: '2027-12-31',
    insuranceVerified: true,
    registrationExpiry: '2027-12-31',
    registrationVerified: true,
    subcontractorAcknowledged: true,
    regularRidesApproved: true,
    vipRidesApproved: false,
    vipOnly: false,
  });
  const [savingNew, setSavingNew] = useState(false);

  // Single Selected Existing Staff Edit Draft
  const [editDraft, setEditDraft] = useState<{
    classification: StaffClassification;
    employmentStatus: EditableEmpStatus;
    clearPaymentLock: boolean;
    name: string;
    phone: string;
    email: string;
    vehicleMake: string;
    vehicleModel: string;
    vehicleYear: string;
    vehicleColor: string;
    licensePlate: string;
    driverLicenseNumber: string;
    driverDob: string;
    licenseExpiry: string;
    insuranceCompanyName: string;
    insurancePolicyNumber: string;
    insuranceCoverageStart: string;
    insuranceExpiry: string;
    registrationExpiry: string;
    regularRidesApproved: boolean;
    vipRidesApproved: boolean;
    vipOnly: boolean;
  } | null>(null);
  const [savingExisting, setSavingExisting] = useState(false);

  // Build unified directory of ALL staff (Drivers Current, Inactive, Drivers Blocked)
  const staffEntries = useMemo<StaffDirectoryEntry[]>(() => {
    const driverMap = new Map<string, DriverProfile>();
    for (const d of state.drivers) {
      driverMap.set(d.userId, d);
    }
    const staffUsers = state.users.filter(
      (u) => u.role === 'driver' || u.role === 'admin' || u.role === 'co_admin'
    );
    return staffUsers
      .map((user) => {
        const driver = driverMap.get(user.id) || null;
        const derived = deriveEntryStatus(user, driver);
        return {
          user,
          driver,
          classification: deriveClassification(user, driver),
          ...derived,
          isMainAdminJack: user.id === 'admin-2',
        };
      })
      .sort((a, b) => {
        if (a.isMainAdminJack !== b.isMainAdminJack) return a.isMainAdminJack ? -1 : 1;
        return a.user.name.localeCompare(b.user.name);
      });
  }, [state.users, state.drivers]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return staffEntries;
    return staffEntries.filter((entry) => {
      const hay = [
        entry.user.name,
        entry.user.phone,
        entry.user.email,
        CLASSIFICATION_LABELS[entry.classification],
        entry.driver?.licensePlate || '',
        entry.driver?.vehicleMake || '',
        entry.driver?.vehicleModel || '',
        entry.blockReasons.join(' '),
        entry.inactiveReasonLabel || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q) || matchesPhoneSearch(entry.user.phone, q);
    });
  }, [staffEntries, searchQuery]);

  const driversCurrent = useMemo(
    () => filteredEntries.filter((e) => e.category === 'current'),
    [filteredEntries]
  );
  const driversInactive = useMemo(
    () => filteredEntries.filter((e) => e.category === 'inactive'),
    [filteredEntries]
  );
  const driversBlocked = useMemo(
    () => filteredEntries.filter((e) => e.category === 'blocked'),
    [filteredEntries]
  );

  const totalCounts = useMemo(
    () => ({
      current: staffEntries.filter((e) => e.category === 'current').length,
      inactive: staffEntries.filter((e) => e.category === 'inactive').length,
      blocked: staffEntries.filter((e) => e.category === 'blocked').length,
    }),
    [staffEntries]
  );

  const selectedEntry = useMemo(
    () => (selectedStaffId ? staffEntries.find((e) => e.user.id === selectedStaffId) || null : null),
    [staffEntries, selectedStaffId]
  );

  const openStaffRecord = (entry: StaffDirectoryEntry) => {
    const d = entry.driver;
    const rawEmp = d?.employmentStatus;
    const initialEmpStatus: EditableEmpStatus = entry.isActive
      ? 'active'
      : rawEmp === 'temp_driver'
        ? 'temp_driver'
        : rawEmp === 'voluntary_quit' || rawEmp === 'voluntary_termination'
          ? 'voluntary_quit'
          : rawEmp === 'suspended'
            ? 'suspended'
            : 'terminated';

    setSelectedStaffId(entry.user.id);
    setConfirmDeleteStaffId(null);
    setEditDraft({
      classification: entry.classification,
      employmentStatus: initialEmpStatus,
      clearPaymentLock: false,
      name: entry.user.name || '',
      phone: entry.user.phone || '',
      email: entry.user.email || '',
      vehicleMake: d?.vehicleMake || '',
      vehicleModel: d?.vehicleModel || '',
      vehicleYear: d?.vehicleYear ? String(d.vehicleYear) : '',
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
      regularRidesApproved: d?.vipOnly ? false : d?.regularRidesApproved !== false,
      vipRidesApproved: Boolean(d?.vipOnly || d?.vipRidesApproved),
      vipOnly: Boolean(d?.vipOnly),
    });
  };

  const [confirmDeleteStaffId, setConfirmDeleteStaffId] = useState<string | null>(null);
  const [deletingStaff, setDeletingStaff] = useState(false);

  const handleDeleteStaffAccount = async (entry: StaffDirectoryEntry) => {
    setDeletingStaff(true);
    setInlineFormError(null);
    try {
      const resp = await fetch(`/api/admin/staff/${encodeURIComponent(entry.user.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || 'Could not remove staff account.';
        setInlineFormError(msg);
        onError(msg);
        return;
      }
      if (isCloudAdminVerified) {
        await deleteCloudStaffRecord(entry.user.id);
      }
      setConfirmDeleteStaffId(null);
      setSelectedStaffId(null);
      setEditDraft(null);
      onNotice(`Permanently removed ${entry.user.name} from the system.`);
      await onRefresh();
    } catch {
      const msg = 'Network error removing staff account.';
      setInlineFormError(msg);
      onError(msg);
    } finally {
      setDeletingStaff(false);
    }
  };

  const handleSaveJackProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (jackForm.newPassword) {
      const check = validatePasswordStrength(jackForm.newPassword);
      if (!check.valid) {
        onError(check.errors.join(' ') || 'Password does not meet security requirements.');
        return;
      }
      if (jackForm.newPassword !== jackForm.confirmNewPassword) {
        onError('New password and confirmation do not match.');
        return;
      }
    }
    setSavingJack(true);
    try {
      const resp = await fetch('/api/admin/my-profile', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          name: jackForm.name.trim(),
          email: jackForm.email.trim(),
          homeAddress: jackForm.homeAddress.trim(),
          vehicleMake: jackForm.vehicleMake.trim(),
          vehicleModel: jackForm.vehicleModel.trim(),
          vehicleYear: Number(jackForm.vehicleYear) || 2024,
          vehicleColor: jackForm.vehicleColor.trim(),
          licensePlate: jackForm.licensePlate.trim(),
          ...(jackForm.newPassword
            ? {
                currentPassword: jackForm.currentPassword,
                newPassword: jackForm.newPassword,
              }
            : {}),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        onError(data.error || 'Could not update personal profile.');
        return;
      }
      setJackForm((prev) => ({
        ...prev,
        currentPassword: '',
        newPassword: '',
        confirmNewPassword: '',
      }));
      setShowJackEditor(false);
      await onRefresh();
      onNotice('Main Admin personal profile updated. Login telephone remains 6145124390.');
    } catch {
      onError('Network error while saving Main Admin profile.');
    } finally {
      setSavingJack(false);
    }
  };

  const handleSaveNewStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNew(true);
    setInlineFormError(null);
    try {
      const isAdminOnly = newClassification === 'admin_only';
      const payload: Record<string, unknown> = {
        classification: newClassification,
        name: newForm.name.trim(),
        phone: newForm.phone.trim(),
        email: newForm.email.trim() || undefined,
      };

      if (!isAdminOnly) {
        Object.assign(payload, {
          vehicleMake: newForm.vehicleMake.trim(),
          vehicleModel: newForm.vehicleModel.trim(),
          vehicleYear: Number(newForm.vehicleYear) || 2024,
          vehicleColor: newForm.vehicleColor.trim(),
          licensePlate: newForm.licensePlate.trim().toUpperCase(),
          driverLicenseNumber: newForm.driverLicenseNumber.trim(),
          driverDob: newForm.driverDob,
          licenseExpiry: newForm.licenseExpiry,
          licenseVerified: newForm.licenseVerified,
          insuranceCompanyName: newForm.insuranceCompanyName.trim(),
          insurancePolicyNumber: newForm.insurancePolicyNumber.trim(),
          insuranceCoverageStart: newForm.insuranceCoverageStart,
          insuranceExpiry: newForm.insuranceExpiry,
          insuranceVerified: newForm.insuranceVerified,
          registrationExpiry: newForm.registrationExpiry,
          registrationVerified: newForm.registrationVerified,
          subcontractorAcknowledged: newForm.subcontractorAcknowledged,
          regularRidesApproved: newForm.vipOnly ? false : newForm.regularRidesApproved,
          vipRidesApproved: newForm.vipOnly ? true : newForm.vipRidesApproved,
          vipOnly: newForm.vipOnly,
        });
      }

      const resp = await fetch('/api/admin/drivers/onboard', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data.error || 'Could not save new staff account.';
        setInlineFormError(msg);
        onError(msg);
        return;
      }

      const savedId = String(data.userId || data.driverId || '');
      const savedName = newForm.name.trim();
      const savedPhone = newForm.phone.trim();
      const savedEmail = String(data.email || newForm.email.trim() || '');
      const isAdminAcc = newClassification === 'admin_only' || newClassification === 'driver_and_admin';
      const isMandi = isAdminAcc && isMandiAdmin({ name: savedName, role: 'co_admin' });
      const isLimited =
        isAdminAcc &&
        !isMandi &&
        isLimitedChatRefundAdmin({
          name: savedName,
          role: 'co_admin',
          isAlsoDriver: newClassification === 'driver_and_admin',
          staffClassification: newClassification,
        });
      const derivedRole: 'driver' | 'admin' | 'co_admin' = isMandi
        ? 'admin'
        : isAdminAcc
          ? 'co_admin'
          : 'driver';
      const derivedTitle = isMandi
        ? newClassification === 'driver_and_admin'
          ? 'Full Admin & Driver'
          : 'Full Admin'
        : isLimited || newClassification === 'admin_only'
          ? 'Admin Only (Live Fleet, Riders & ≤$25 Refunds)'
          : newClassification === 'driver_and_admin'
            ? 'Driver & Admin'
            : '';

      await onRefresh();
      let backedUpToCloud = false;
      if (isCloudAdminVerified && savedId) {
        backedUpToCloud = await saveCloudStaffRecord({
          staffId: savedId,
          name: savedName,
          phone: savedPhone,
          email: savedEmail,
          role: derivedRole,
          adminTitle: derivedTitle,
          classification: newClassification,
          isAlsoDriver: newClassification === 'driver_and_admin',
          isBanned: false,
          employmentStatus: 'active',
          vehicleMake: isAdminOnly ? '' : newForm.vehicleMake.trim(),
          vehicleModel: isAdminOnly ? '' : newForm.vehicleModel.trim(),
          vehicleYear: isAdminOnly ? 2024 : Number(newForm.vehicleYear) || 2024,
          vehicleColor: isAdminOnly ? '' : newForm.vehicleColor.trim(),
          licensePlate: isAdminOnly ? '' : newForm.licensePlate.trim().toUpperCase(),
          driverLicenseNumber: isAdminOnly ? '' : newForm.driverLicenseNumber.trim(),
          driverDob: isAdminOnly ? '' : newForm.driverDob,
          licenseExpiry: isAdminOnly ? '' : newForm.licenseExpiry,
          insuranceCompanyName: isAdminOnly ? '' : newForm.insuranceCompanyName.trim(),
          insurancePolicyNumber: isAdminOnly ? '' : newForm.insurancePolicyNumber.trim(),
          insuranceCoverageStart: isAdminOnly ? '' : newForm.insuranceCoverageStart,
          insuranceExpiry: isAdminOnly ? '' : newForm.insuranceExpiry,
          registrationExpiry: isAdminOnly ? '' : newForm.registrationExpiry,
          regularRidesApproved: isAdminOnly
            ? false
            : newForm.vipOnly
              ? false
              : newForm.regularRidesApproved,
          vipRidesApproved: isAdminOnly ? false : newForm.vipOnly ? true : newForm.vipRidesApproved,
          vipOnly: isAdminOnly ? false : newForm.vipOnly,
          subcontractorAcknowledged: isAdminOnly ? false : newForm.subcontractorAcknowledged,
        });
      }

      setNewForm({
        name: '',
        phone: '',
        email: '',
        vehicleMake: 'Toyota',
        vehicleModel: 'Camry',
        vehicleYear: '2024',
        vehicleColor: 'Silver',
        licensePlate: '',
        driverLicenseNumber: '',
        driverDob: '1988-05-15',
        licenseExpiry: '2028-12-31',
        licenseVerified: true,
        insuranceCompanyName: 'Progressive',
        insurancePolicyNumber: '',
        insuranceCoverageStart: '2026-01-01',
        insuranceExpiry: '2027-12-31',
        insuranceVerified: true,
        registrationExpiry: '2027-12-31',
        registrationVerified: true,
        subcontractorAcknowledged: true,
        regularRidesApproved: true,
        vipRidesApproved: false,
        vipOnly: false,
      });
      setScreen('existing');
      const wentToBlocked = Boolean(data.docsExpiredLocked);
      setDriverTab(wentToBlocked ? 'blocked' : 'current');
      onNotice(
        `Saved ${savedName} (${CLASSIFICATION_LABELS[newClassification]}) under ${
          wentToBlocked ? 'Drivers Blocked (expired document date on file)' : 'Drivers Current'
        }. Login telephone: ${savedPhone}.${
          backedUpToCloud ? ' Permanently backed up to Cloud Firestore.' : ''
        }`
      );
    } catch {
      const msg = 'Network error while saving new staff account.';
      setInlineFormError(msg);
      onError(msg);
    } finally {
      setSavingNew(false);
    }
  };

  const handleSaveExistingStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEntry || !editDraft) return;
    setSavingExisting(true);
    setInlineFormError(null);
    try {
      const isAdminOnly = editDraft.classification === 'admin_only';
      const isActive = editDraft.employmentStatus === 'active';
      const payload: Record<string, unknown> = {
        classification: editDraft.classification,
        isActive,
        employmentStatus: editDraft.employmentStatus,
        clearPaymentLock: editDraft.clearPaymentLock,
        name: editDraft.name.trim(),
        phone: editDraft.phone.trim(),
        email: editDraft.email.trim(),
      };

      if (!isAdminOnly) {
        Object.assign(payload, {
          vehicleMake: editDraft.vehicleMake.trim(),
          vehicleModel: editDraft.vehicleModel.trim(),
          vehicleYear: Number(editDraft.vehicleYear) || 2024,
          vehicleColor: editDraft.vehicleColor.trim(),
          licensePlate: editDraft.licensePlate.trim().toUpperCase(),
          driverLicenseNumber: editDraft.driverLicenseNumber.trim(),
          driverDob: editDraft.driverDob,
          licenseExpiry: editDraft.licenseExpiry,
          insuranceCompanyName: editDraft.insuranceCompanyName.trim(),
          insurancePolicyNumber: editDraft.insurancePolicyNumber.trim(),
          insuranceCoverageStart: editDraft.insuranceCoverageStart,
          insuranceExpiry: editDraft.insuranceExpiry,
          registrationExpiry: editDraft.registrationExpiry,
          regularRidesApproved: editDraft.vipOnly ? false : editDraft.regularRidesApproved,
          vipRidesApproved: editDraft.vipOnly ? true : editDraft.vipRidesApproved,
          vipOnly: editDraft.vipOnly,
        });
      }

      const resp = await fetch(`/api/admin/staff/${encodeURIComponent(selectedEntry.user.id)}`, {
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
        const msg = data.error || 'Could not save staff updates.';
        setInlineFormError(msg);
        onError(msg);
        return;
      }

      await onRefresh();

      if (isCloudAdminVerified && selectedEntry.user.id !== 'admin-2') {
        const isAdminAcc =
          editDraft.classification === 'admin_only' || editDraft.classification === 'driver_and_admin';
        const isMandi = isAdminAcc && isMandiAdmin({ name: editDraft.name.trim(), role: 'co_admin' });
        const isLimited =
          isAdminAcc &&
          !isMandi &&
          isLimitedChatRefundAdmin({
            name: editDraft.name.trim(),
            role: 'co_admin',
            isAlsoDriver: editDraft.classification === 'driver_and_admin',
            staffClassification: editDraft.classification,
          });
        await saveCloudStaffRecord({
          staffId: selectedEntry.user.id,
          name: editDraft.name.trim(),
          phone: editDraft.phone.trim(),
          email: editDraft.email.trim(),
          role: isMandi ? 'admin' : isAdminAcc ? 'co_admin' : 'driver',
          adminTitle: isMandi
            ? editDraft.classification === 'driver_and_admin'
              ? 'Full Admin & Driver'
              : 'Full Admin'
            : isLimited || editDraft.classification === 'admin_only'
              ? 'Admin Only (Live Fleet, Riders & ≤$25 Refunds)'
              : editDraft.classification === 'driver_and_admin'
                ? 'Driver & Admin'
                : '',
          classification: editDraft.classification,
          isAlsoDriver: editDraft.classification === 'driver_and_admin',
          isBanned: !isActive,
          employmentStatus: editDraft.employmentStatus,
          vehicleMake: isAdminOnly ? '' : editDraft.vehicleMake.trim(),
          vehicleModel: isAdminOnly ? '' : editDraft.vehicleModel.trim(),
          vehicleYear: isAdminOnly ? 2024 : Number(editDraft.vehicleYear) || 2024,
          vehicleColor: isAdminOnly ? '' : editDraft.vehicleColor.trim(),
          licensePlate: isAdminOnly ? '' : editDraft.licensePlate.trim().toUpperCase(),
          driverLicenseNumber: isAdminOnly ? '' : editDraft.driverLicenseNumber.trim(),
          driverDob: isAdminOnly ? '' : editDraft.driverDob,
          licenseExpiry: isAdminOnly ? '' : editDraft.licenseExpiry,
          insuranceCompanyName: isAdminOnly ? '' : editDraft.insuranceCompanyName.trim(),
          insurancePolicyNumber: isAdminOnly ? '' : editDraft.insurancePolicyNumber.trim(),
          insuranceCoverageStart: isAdminOnly ? '' : editDraft.insuranceCoverageStart,
          insuranceExpiry: isAdminOnly ? '' : editDraft.insuranceExpiry,
          registrationExpiry: isAdminOnly ? '' : editDraft.registrationExpiry,
          regularRidesApproved: isAdminOnly
            ? false
            : editDraft.vipOnly
              ? false
              : editDraft.regularRidesApproved,
          vipRidesApproved: isAdminOnly
            ? false
            : editDraft.vipOnly
              ? true
              : editDraft.vipRidesApproved,
          vipOnly: isAdminOnly ? false : editDraft.vipOnly,
          subcontractorAcknowledged: true,
        });
      }

      onNotice(
        `Saved updates for ${editDraft.name.trim()} (${CLASSIFICATION_LABELS[editDraft.classification]}).`
      );
      setSelectedStaffId(null);
      setEditDraft(null);
      setScreen('existing');
    } catch {
      const msg = 'Network error while saving staff updates.';
      setInlineFormError(msg);
      onError(msg);
    } finally {
      setSavingExisting(false);
    }
  };

  // =========================================================================
  // FOCUSED SINGLE STAFF MEMBER SCREEN (ONLY THIS PERSON'S INFO SHOWS UP)
  // =========================================================================
  if (selectedEntry && editDraft) {
    const isAdminOnly = editDraft.classification === 'admin_only';
    const isJack = selectedEntry.isMainAdminJack;
    const normPhone = editDraft.phone.replace(/\D/g, '');
    const isAutoVipPhone = normPhone === '6145124390' || normPhone === '8636143476';

    return (
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedStaffId(null);
                setEditDraft(null);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Staff List
            </button>
            <div>
              <h2 className="text-base font-extrabold text-slate-900">{selectedEntry.user.name}</h2>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                Login Phone: {selectedEntry.user.phone} ·{' '}
                {CLASSIFICATION_LABELS[selectedEntry.classification]} ·{' '}
                <span
                  className={
                    selectedEntry.category === 'blocked'
                      ? 'text-red-700 font-semibold'
                      : selectedEntry.category === 'inactive'
                        ? 'text-slate-600 font-semibold'
                        : 'text-emerald-700 font-semibold'
                  }
                >
                  {selectedEntry.category === 'blocked'
                    ? 'Drivers Blocked'
                    : selectedEntry.category === 'inactive'
                      ? `Inactive (${selectedEntry.inactiveReasonLabel || 'Deactivated'})`
                      : 'Drivers Current'}
                </span>
              </p>
            </div>
          </div>

          {!isJack && (
            <div className="flex items-center gap-2 text-xs">
              <label className="font-bold text-slate-700">Status List:</label>
              <select
                value={editDraft.employmentStatus}
                onChange={(e) =>
                  setEditDraft({
                    ...editDraft,
                    employmentStatus: e.target.value as EditableEmpStatus,
                  })
                }
                className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900"
              >
                <option value="active">Active (Drivers Current)</option>
                <option value="temp_driver">Inactive — Temporary Driver</option>
                <option value="terminated">Inactive — Terminated</option>
                <option value="voluntary_quit">Inactive — Voluntary Quit</option>
                <option value="suspended">Inactive — Suspended</option>
              </select>
            </div>
          )}
        </div>

        <form onSubmit={handleSaveExistingStaff} className="p-5 space-y-6 text-xs">
          {/* Payment or Paperwork Compliance Block Banner (Shown for Drivers Blocked) */}
          {selectedEntry.category === 'blocked' && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50/80 p-4 space-y-3">
              <div className="text-sm font-extrabold text-red-950 flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-red-700" />
                Driver Blocked — Payment / Paperwork Compliance
              </div>
              <ul className="list-disc pl-5 space-y-1 text-xs text-red-900 font-semibold">
                {selectedEntry.blockReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              {selectedEntry.isPaymentBlocked && (
                <label className="inline-flex items-center gap-2.5 rounded-xl border border-emerald-400 bg-white px-3.5 py-2.5 text-xs font-extrabold text-emerald-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editDraft.clearPaymentLock}
                    onChange={(e) =>
                      setEditDraft({ ...editDraft, clearPaymentLock: e.target.checked })
                    }
                    className="h-4 w-4 accent-emerald-600 cursor-pointer"
                  />
                  Mark Cash Payment Settled &amp; Unlock Payment Block on SAVE
                </label>
              )}
              {selectedEntry.isPaperworkBlocked && (
                <p className="text-xs text-red-900">
                  To clear a Paperwork Compliance block, update the expired License, Insurance, or
                  Registration date below and click <strong>SAVE</strong>.
                </p>
              )}
            </div>
          )}

          {/* 3 Classification Check Marks (Editable) */}
          <div className="space-y-2">
            <div className="text-xs font-extrabold text-slate-900">
              Staff Classification (Select One Check Mark)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(
                [
                  {
                    value: 'driver_only' as const,
                    label: 'Driver Only',
                    hint: 'Subcontractor driver app access',
                    disabled: isJack,
                  },
                  {
                    value: 'admin_only' as const,
                    label: 'Admin Only',
                    hint: 'No license, insurance, or vehicle needed',
                    disabled: false,
                  },
                  {
                    value: 'driver_and_admin' as const,
                    label: 'Driver & Admin',
                    hint: 'Both Driver App & Admin App access',
                    disabled: false,
                  },
                ] as const
              ).map((opt) => {
                const checked = editDraft.classification === opt.value;
                return (
                  <label
                    key={opt.value}
                    className={`flex items-start gap-2.5 rounded-xl border-2 p-3 transition-colors ${
                      opt.disabled
                        ? 'opacity-50 cursor-not-allowed border-slate-200 bg-slate-50'
                        : checked
                          ? 'border-blue-600 bg-blue-50/70 cursor-pointer'
                          : 'border-slate-200 bg-white hover:bg-slate-50 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={opt.disabled}
                      checked={checked}
                      onChange={() => {
                        if (!opt.disabled) {
                          setEditDraft({ ...editDraft, classification: opt.value });
                        }
                      }}
                      className="mt-0.5 h-4 w-4 accent-blue-700 cursor-pointer"
                    />
                    <div>
                      <div className="font-extrabold text-slate-900">{opt.label}</div>
                      <div className="text-[11px] text-slate-500">{opt.hint}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Core Identity & Login Phone */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-200 pt-5">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={editDraft.name}
                onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Telephone # (Login Username) *
              </label>
              <input
                type="tel"
                inputMode="tel"
                required
                readOnly={isJack}
                value={editDraft.phone}
                onChange={(e) => setEditDraft({ ...editDraft, phone: e.target.value })}
                placeholder="e.g. 4195550141 (no dashes needed)"
                className={`w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono tabular-nums ${
                  isJack ? 'bg-slate-100 text-slate-500' : 'bg-white text-slate-900'
                }`}
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Email Address</label>
              <input
                type="email"
                value={editDraft.email}
                onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs text-slate-900"
              />
            </div>
          </div>

          {/* Driver-Specific Fields — COMPLETELY HIDDEN WHEN ADMIN ONLY */}
          {!isAdminOnly && (
            <>
              <div className="border-t border-slate-200 pt-5 space-y-4">
                <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                  <Car className="h-4 w-4 text-blue-700" />
                  Vehicle Information &amp; License Plate
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Vehicle Make</label>
                    <input
                      type="text"
                      value={editDraft.vehicleMake}
                      onChange={(e) => setEditDraft({ ...editDraft, vehicleMake: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Vehicle Model</label>
                    <input
                      type="text"
                      value={editDraft.vehicleModel}
                      onChange={(e) => setEditDraft({ ...editDraft, vehicleModel: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Vehicle Year</label>
                    <input
                      type="number"
                      min={1995}
                      max={2030}
                      value={editDraft.vehicleYear}
                      onChange={(e) => setEditDraft({ ...editDraft, vehicleYear: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Vehicle Color</label>
                    <input
                      type="text"
                      value={editDraft.vehicleColor}
                      onChange={(e) => setEditDraft({ ...editDraft, vehicleColor: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">License Plate</label>
                    <input
                      type="text"
                      value={editDraft.licensePlate}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, licensePlate: e.target.value.toUpperCase() })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono uppercase"
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-5 space-y-4">
                <div className="text-xs font-extrabold text-slate-900">
                  Driver&apos;s License, Auto Insurance &amp; Registration
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Driver&apos;s License #
                    </label>
                    <input
                      type="text"
                      value={editDraft.driverLicenseNumber}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, driverLicenseNumber: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Birthdate (DOB)</label>
                    <input
                      type="date"
                      value={editDraft.driverDob}
                      onChange={(e) => setEditDraft({ ...editDraft, driverDob: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      License Expiration
                    </label>
                    <input
                      type="date"
                      value={editDraft.licenseExpiry}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, licenseExpiry: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Insurance Company
                    </label>
                    <input
                      type="text"
                      value={editDraft.insuranceCompanyName}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, insuranceCompanyName: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Policy Number</label>
                    <input
                      type="text"
                      value={editDraft.insurancePolicyNumber}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, insurancePolicyNumber: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Coverage Start Date
                    </label>
                    <input
                      type="date"
                      value={editDraft.insuranceCoverageStart}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, insuranceCoverageStart: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Insurance Expiration
                    </label>
                    <input
                      type="date"
                      value={editDraft.insuranceExpiry}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, insuranceExpiry: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Registration Expiration
                    </label>
                    <input
                      type="date"
                      value={editDraft.registrationExpiry}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, registrationExpiry: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* 3 Dispatch Queue Check Marks (Regular, VIP Rides, VIP Only) */}
              <div className="border-t border-slate-200 pt-5 space-y-2.5">
                <div className="text-xs font-extrabold text-slate-900">
                  Dispatch Queue Check Marks
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="flex items-start gap-2.5 rounded-xl border border-slate-300 bg-slate-50 p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!editDraft.vipOnly && editDraft.regularRidesApproved}
                      onChange={(e) =>
                        setEditDraft({
                          ...editDraft,
                          vipOnly: false,
                          regularRidesApproved: e.target.checked,
                        })
                      }
                      className="mt-0.5 h-4 w-4 accent-blue-700 cursor-pointer"
                    />
                    <div>
                      <div className="font-extrabold text-slate-900">Driver (Regular Rides)</div>
                      <div className="text-[11px] text-slate-600">
                        Approved for standard rides ONLY (no VIP unless VIP Rides is also checked).
                      </div>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50/50 p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isAutoVipPhone && !editDraft.vipOnly}
                      checked={!editDraft.vipOnly && (isAutoVipPhone || editDraft.vipRidesApproved)}
                      onChange={(e) =>
                        setEditDraft({
                          ...editDraft,
                          vipOnly: false,
                          vipRidesApproved: e.target.checked,
                        })
                      }
                      className="mt-0.5 h-4 w-4 accent-amber-600 cursor-pointer"
                    />
                    <div>
                      <div className="font-extrabold text-amber-950 flex items-center gap-1">
                        <Crown className="h-3.5 w-3.5 text-amber-700" />
                        VIP Rides (Regular + VIP)
                      </div>
                      <div className="text-[11px] text-amber-900">
                        {isAutoVipPhone
                          ? 'Automatically enabled for Jack & Mandi. All VIP rides pay 100% to driver (gas offset) with company-assumed fees.'
                          : 'Receives both Regular and VIP rides. All VIP rides pay 100% to driver (gas offset) with $0 company & card fees.'}
                      </div>
                    </div>
                  </label>
                  <label
                    className={`flex items-start gap-2.5 rounded-xl border-2 p-3 cursor-pointer ${
                      editDraft.vipOnly
                        ? 'border-amber-600 bg-amber-100/80'
                        : 'border-amber-300 bg-white hover:bg-amber-50/40'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={editDraft.vipOnly}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setEditDraft({
                          ...editDraft,
                          vipOnly: next,
                          regularRidesApproved: next ? false : true,
                          vipRidesApproved: next ? true : editDraft.vipRidesApproved,
                        });
                      }}
                      className="mt-0.5 h-4 w-4 accent-amber-700 cursor-pointer"
                    />
                    <div>
                      <div className="font-extrabold text-amber-950 flex items-center gap-1">
                        <Crown className="h-3.5 w-3.5 text-amber-700" />
                        VIP Only
                      </div>
                      <div className="text-[11px] text-amber-900">
                        ONLY dispatches VIP rides to this driver (100% paid to driver for gas; company assumes card fees for charity).
                      </div>
                    </div>
                  </label>
                </div>
              </div>
            </>
          )}

          {/* Inline Error Feedback Directly Above SAVE Button */}
          {inlineFormError && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-900 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{inlineFormError}</span>
            </div>
          )}

          {/* Permanent Retention Notice + Explicit Admin-Only Removal + Prominent SAVE Button */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-5">
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const actorIsJack =
                  activeAdmin.id === 'admin-2' ||
                  String(activeAdmin.name || '').trim().toLowerCase() === 'jack hardy';
                const targetNameNorm = String(selectedEntry.user.name || '').trim().toLowerCase();
                const targetIsJack =
                  selectedEntry.user.id === 'admin-2' || targetNameNorm === 'jack hardy';
                const targetIsMandi =
                  selectedEntry.user.id === 'admin-1' ||
                  targetNameNorm === 'mandi bonnette' ||
                  targetNameNorm.startsWith('mandi ');
                const canDeleteHere =
                  !targetIsJack &&
                  selectedEntry.user.id !== activeAdmin.id &&
                  (!targetIsMandi || actorIsJack);
                if (!canDeleteHere) return null;
                return confirmDeleteStaffId === selectedEntry.user.id ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-1.5">
                    <span className="text-[11px] font-bold text-red-900">
                      Permanently delete {selectedEntry.user.name}?
                    </span>
                    <button
                      type="button"
                      disabled={deletingStaff}
                      onClick={() => void handleDeleteStaffAccount(selectedEntry)}
                      className="rounded-lg bg-red-700 px-3 py-1 text-[11px] font-extrabold text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                    >
                      {deletingStaff ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteStaffId(null)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteStaffId(selectedEntry.user.id)}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete User
                  </button>
                );
              })()}
              <span className="text-[11px] font-semibold text-slate-500">
                Saved onboarding records are kept permanently until an Admin updates or removes them.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedStaffId(null);
                  setEditDraft(null);
                  setConfirmDeleteStaffId(null);
                }}
                className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingExisting}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-700 px-7 py-2.5 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                {savingExisting ? 'Saving...' : 'SAVE'}
              </button>
            </div>
          </div>
        </form>
      </div>
    );
  }

  // Helper to render the 3-Button Staff/Drivers Directory (Drivers Current | Inactive | Drivers Blocked)
  const renderStaffDirectory = (showSearch: boolean) => {
    const visibleList =
      driverTab === 'blocked'
        ? driversBlocked
        : driverTab === 'inactive'
          ? driversInactive
          : driversCurrent;

    return (
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-4 space-y-3.5">
          {/* 3 Dedicated Driver List Buttons: Drivers Current | Inactive | Drivers Blocked */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setDriverTab('current')}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
                driverTab === 'current'
                  ? 'border-blue-600 bg-blue-700 text-white'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
              }`}
            >
              <UserCheck className="h-4 w-4" />
              Drivers Current ({totalCounts.current})
            </button>

            <button
              type="button"
              onClick={() => setDriverTab('inactive')}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
                driverTab === 'inactive'
                  ? 'border-slate-700 bg-slate-800 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Users className="h-4 w-4" />
              Inactive ({totalCounts.inactive})
            </button>

            <button
              type="button"
              onClick={() => setDriverTab('blocked')}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border-2 px-5 py-2 text-xs font-extrabold transition-colors cursor-pointer ${
                driverTab === 'blocked'
                  ? 'border-red-600 bg-red-600 text-white'
                  : 'border-red-300 bg-white text-red-800 hover:bg-red-50'
              }`}
            >
              <ShieldAlert className="h-4 w-4" />
              Drivers Blocked ({totalCounts.blocked})
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              {driverTab === 'current' &&
                'Current active drivers and admins. Click any person to open and edit only their record.'}
              {driverTab === 'inactive' &&
                'Terminated, deactivated, or temporary drivers. Click any person to view, edit, or reactivate.'}
              {driverTab === 'blocked' &&
                'Drivers blocked for payment compliance (cash owed) or paperwork compliance (expired license, insurance, or registration).'}
            </span>
          </div>

          {showSearch && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search staff by name, telephone, email, plate, or block reason..."
                className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          )}
        </div>

        {visibleList.length === 0 ? (
          <div className="px-5 py-7 text-center text-xs text-slate-500">
            {driverTab === 'blocked'
              ? 'No drivers are currently blocked for payment or paperwork compliance.'
              : driverTab === 'inactive'
                ? 'No terminated or temporary inactive drivers on file.'
                : 'No current drivers match your search.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {visibleList.map((entry) => {
              const d = entry.driver;
              const hasVip =
                Boolean(d?.vipRidesApproved) ||
                entry.user.phone.replace(/\D/g, '') === '6145124390' ||
                entry.user.phone.replace(/\D/g, '') === '8636143476';
              return (
                <button
                  key={entry.user.id}
                  type="button"
                  onClick={() => openStaffRecord(entry)}
                  className={`w-full flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-left transition-colors cursor-pointer ${
                    entry.category === 'blocked'
                      ? 'bg-red-50/35 hover:bg-red-50/75'
                      : entry.category === 'inactive'
                        ? 'bg-slate-50/50 hover:bg-slate-100/80'
                        : 'bg-white hover:bg-blue-50/50'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">
                      <span>{entry.user.name}</span>
                      <span className="text-xs font-semibold text-blue-800">
                        · {CLASSIFICATION_LABELS[entry.classification]}
                      </span>
                      {(entry.user.role === 'admin' || entry.user.role === 'co_admin') && (
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold ${
                            isLimitedChatRefundAdmin(entry.user)
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-blue-100 text-blue-900'
                          }`}
                        >
                          {getAdminPermissionSummary(entry.user)}
                        </span>
                      )}
                      {entry.classification !== 'admin_only' && Boolean(d?.vipOnly) && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-amber-900">
                          <Crown className="h-3.5 w-3.5 text-amber-700" />
                          VIP Only
                        </span>
                      )}
                      {entry.classification !== 'admin_only' && !d?.vipOnly && hasVip && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-amber-800">
                          <Crown className="h-3.5 w-3.5 text-amber-600" />
                          VIP Queue
                        </span>
                      )}
                      {entry.inactiveReasonLabel && (
                        <span className="text-xs font-bold text-slate-600">
                          · {entry.inactiveReasonLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2">
                      <span className="font-mono tabular-nums font-semibold text-slate-800">
                        {entry.user.phone}
                      </span>
                      <span>·</span>
                      <span>{entry.user.email}</span>
                      {d && entry.classification !== 'admin_only' && (
                        <>
                          <span>·</span>
                          <span>
                            {d.vehicleYear} {d.vehicleColor} {d.vehicleMake} {d.vehicleModel} (
                            <span className="font-mono">{d.licensePlate}</span>)
                          </span>
                        </>
                      )}
                    </div>
                    {entry.blockReasons.length > 0 && (
                      <div className="pt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-red-800">
                        <AlertTriangle className="h-3.5 w-3.5 text-red-600 shrink-0" />
                        <span>{entry.blockReasons.join(' · ')}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    {entry.category === 'blocked' ? (
                      <span className="font-extrabold text-red-700">Blocked</span>
                    ) : entry.category === 'inactive' ? (
                      <span className="font-bold text-slate-600">Inactive</span>
                    ) : (
                      <span className="font-bold text-emerald-700">Current</span>
                    )}
                    <span className="font-bold text-blue-700">Open →</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* MAIN ONBOARDING PORTAL HEADER WITH NEW & EXISTING CHECK BOXES */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-blue-700" />
              Admin Onboarding Portal
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Telephone numbers serve as login usernames. Newly saved Drivers and Admins become active
              immediately and create their own password on first login.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowJackEditor((v) => !v)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
          >
            <Shield className="h-4 w-4 text-blue-700" />
            {showJackEditor ? 'Close My Personal Info' : 'My Personal Info (Jack)'}
          </button>
        </div>

        {/* Permanent Cloud Backup Status Bar (Protects Saved Onboarding Across Republishes & Server Restarts) */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3 text-xs ${
            isCloudAdminVerified
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
              : 'border-amber-200 bg-amber-50/80 text-amber-950'
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {isCloudAdminVerified ? (
              <>
                <Cloud className="h-4 w-4 text-emerald-700 shrink-0" />
                <span>
                  <strong>Permanent Cloud Backup Active</strong> — {cloudStaffRoster.length} onboarded
                  staff record{cloudStaffRoster.length === 1 ? '' : 's'} mirrored to Google Cloud
                  (automatically restored if the app republishes or restarts).
                </span>
              </>
            ) : (
              <>
                <CloudOff className="h-4 w-4 text-amber-700 shrink-0" />
                <span>
                  <strong>Cloud Backup Not Connected Yet</strong> — Sign in once with{' '}
                  <span className="font-mono">jshardy72@outlook.com</span> so all saved Onboarding
                  records stay permanently backed up across every app republish and server restart.
                  {firebaseUser && !isCloudAdminVerified
                    ? ` (Currently signed in as ${firebaseUser.email || 'another account'}.)`
                    : ''}
                </span>
              </>
            )}
          </div>
          {!isCloudAdminVerified && (
            <button
              type="button"
              disabled={cloudAuthBusy}
              onClick={() => void signInWithGoogle()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-amber-700 px-3.5 py-1.5 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
            >
              <Cloud className="h-3.5 w-3.5" />
              {cloudAuthBusy ? 'Connecting...' : 'Enable Permanent Cloud Backup'}
            </button>
          )}
        </div>

        {/* Collapsible Main Admin Jack Personal Info Editor */}
        {showJackEditor && (
          <form
            onSubmit={handleSaveJackProfile}
            className="border-b border-slate-200 bg-blue-50/30 p-5 space-y-4 text-xs"
          >
            <div className="font-extrabold text-slate-900 flex items-center gap-1.5">
              <KeyRound className="h-4 w-4 text-blue-700" />
              Main Admin Publishing Settings (Login Phone Fixed: 6145124390)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={jackForm.name}
                  onChange={(e) => setJackForm({ ...jackForm, name: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  value={jackForm.email}
                  onChange={(e) => setJackForm({ ...jackForm, email: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Home Address</label>
                <input
                  type="text"
                  value={jackForm.homeAddress}
                  onChange={(e) => setJackForm({ ...jackForm, homeAddress: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Vehicle (Make / Model)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={jackForm.vehicleMake}
                    onChange={(e) => setJackForm({ ...jackForm, vehicleMake: e.target.value })}
                    placeholder="Make"
                    className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  />
                  <input
                    type="text"
                    value={jackForm.vehicleModel}
                    onChange={(e) => setJackForm({ ...jackForm, vehicleModel: e.target.value })}
                    placeholder="Model"
                    className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">License Plate</label>
                <input
                  type="text"
                  value={jackForm.licensePlate}
                  onChange={(e) =>
                    setJackForm({ ...jackForm, licensePlate: e.target.value.toUpperCase() })
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono uppercase"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Current Password (if changing)
                </label>
                <input
                  type="password"
                  value={jackForm.currentPassword}
                  onChange={(e) => setJackForm({ ...jackForm, currentPassword: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">New Password (Optional)</label>
                <input
                  type="password"
                  value={jackForm.newPassword}
                  onChange={(e) => setJackForm({ ...jackForm, newPassword: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Confirm New Password</label>
                <input
                  type="password"
                  value={jackForm.confirmNewPassword}
                  onChange={(e) => setJackForm({ ...jackForm, confirmNewPassword: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowJackEditor(false)}
                className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingJack}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                {savingJack ? 'Saving...' : 'SAVE'}
              </button>
            </div>
          </form>
        )}

        {/* MAIN SCREEN SELECTION: NEW CHECK BOX & EXISTING CHECK BOX */}
        <div className="p-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label
              className={`flex items-center gap-3 rounded-xl border-2 px-4 py-3.5 cursor-pointer select-none transition-colors ${
                screen === 'new'
                  ? 'border-blue-600 bg-blue-50 text-blue-950'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <input
                type="checkbox"
                checked={screen === 'new'}
                onChange={(e) => setScreen(e.target.checked ? 'new' : 'home')}
                className="h-5 w-5 accent-blue-700 cursor-pointer"
              />
              <div>
                <div className="text-sm font-extrabold">NEW</div>
                <div className="text-xs text-slate-600">
                  Onboard a new Driver, Admin Only, or Driver &amp; Admin
                </div>
              </div>
            </label>

            <label
              className={`flex items-center gap-3 rounded-xl border-2 px-4 py-3.5 cursor-pointer select-none transition-colors ${
                screen === 'existing'
                  ? 'border-blue-600 bg-blue-50 text-blue-950'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <input
                type="checkbox"
                checked={screen === 'existing'}
                onChange={(e) => setScreen(e.target.checked ? 'existing' : 'home')}
                className="h-5 w-5 accent-blue-700 cursor-pointer"
              />
              <div>
                <div className="text-sm font-extrabold">EXISTING</div>
                <div className="text-xs text-slate-600">
                  Drivers Current ({totalCounts.current}) · Inactive ({totalCounts.inactive}) ·
                  Drivers Blocked ({totalCounts.blocked})
                </div>
              </div>
            </label>
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* SCREEN 1: NEW STAFF ONBOARDING SCREEN (WHEN NEW CHECK BOX CHECKED)  */}
      {/* =================================================================== */}
      {screen === 'new' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50 px-5 py-4">
              <h3 className="text-sm font-extrabold text-slate-900">New Staff Onboarding Form</h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Select a classification check mark below, complete the required fields, and click{' '}
                <strong>SAVE</strong> to activate the account immediately.
              </p>
            </div>

            <form onSubmit={handleSaveNewStaff} className="p-5 space-y-6 text-xs">
              {/* 3 CLASSIFICATION CHECK MARKS */}
              <div className="space-y-2">
                <div className="text-xs font-extrabold text-slate-900">
                  Classification Check Mark (Select One) *
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        value: 'driver_only' as const,
                        label: 'Driver Only',
                        hint: 'Requires DL, insurance, vehicle & plate',
                      },
                      {
                        value: 'admin_only' as const,
                        label: 'Admin Only',
                        hint: 'Permanent limited access (Gage Benner protocol): Live Fleet, Scheduled Rides, Chat, Riders & ≤$25 Refunds',
                      },
                      {
                        value: 'driver_and_admin' as const,
                        label: 'Driver & Admin',
                        hint: 'Full driver credentials + Co-Admin access',
                      },
                    ] as const
                  ).map((opt) => {
                    const checked = newClassification === opt.value;
                    return (
                      <label
                        key={opt.value}
                        className={`flex items-start gap-2.5 rounded-xl border-2 p-3 cursor-pointer transition-colors ${
                          checked
                            ? 'border-blue-600 bg-blue-50/70'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setNewClassification(opt.value)}
                          className="mt-0.5 h-4 w-4 accent-blue-700 cursor-pointer"
                        />
                        <div>
                          <div className="font-extrabold text-slate-900">{opt.label}</div>
                          <div className="text-[11px] text-slate-500">{opt.hint}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
                {newClassification === 'admin_only' && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-[11px] text-amber-950 space-y-1">
                    <div className="font-extrabold">
                      Permanent Admin-Only Access Protocol (Gage Benner Standard)
                    </div>
                    <p className="leading-relaxed">
                      Every onboarded <strong>Admin Only</strong> account is permanently restricted
                      exclusively to: <strong>Live Fleet (Drivers Available &amp; Queue Moving)</strong>,{' '}
                      <strong>Scheduled Rides</strong>, <strong>Supervisor Chat</strong>,{' '}
                      <strong>Riders</strong>, and <strong>Transactions (Refunds up to $25.00 max)</strong>.
                      No access to Onboarding, Driver Checkout, Daily Totals, Payouts, Analytics, or
                      Full Admin controls.
                    </p>
                  </div>
                )}
              </div>

              {/* CORE IDENTITY FIELDS (ALL CLASSIFICATIONS) */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-200 pt-5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={newForm.name}
                    onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
                    placeholder="e.g. Mandi Bonnette"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Telephone # (Login Username) *
                  </label>
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    value={newForm.phone}
                    onChange={(e) => setNewForm({ ...newForm, phone: e.target.value })}
                    placeholder="e.g. 8636143476 (no dashes needed)"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Email Address (Optional)
                  </label>
                  <input
                    type="email"
                    value={newForm.email}
                    onChange={(e) => setNewForm({ ...newForm, email: e.target.value })}
                    placeholder="name@example.com"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                  />
                </div>
              </div>

              {/* DRIVER-ONLY & DRIVER+ADMIN FIELDS — HIDDEN WHEN ADMIN ONLY */}
              {newClassification !== 'admin_only' && (
                <>
                  <div className="border-t border-slate-200 pt-5 space-y-4">
                    <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                      <Car className="h-4 w-4 text-blue-700" />
                      Vehicle Information &amp; License Plate
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Vehicle Make *</label>
                        <input
                          type="text"
                          required
                          value={newForm.vehicleMake}
                          onChange={(e) => setNewForm({ ...newForm, vehicleMake: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Vehicle Model *</label>
                        <input
                          type="text"
                          required
                          value={newForm.vehicleModel}
                          onChange={(e) => setNewForm({ ...newForm, vehicleModel: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Vehicle Year *</label>
                        <input
                          type="number"
                          required
                          min={1995}
                          max={2030}
                          value={newForm.vehicleYear}
                          onChange={(e) => setNewForm({ ...newForm, vehicleYear: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Vehicle Color *</label>
                        <input
                          type="text"
                          required
                          value={newForm.vehicleColor}
                          onChange={(e) => setNewForm({ ...newForm, vehicleColor: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">License Plate *</label>
                        <input
                          type="text"
                          required
                          value={newForm.licensePlate}
                          onChange={(e) =>
                            setNewForm({ ...newForm, licensePlate: e.target.value.toUpperCase() })
                          }
                          placeholder="OH-247-DRV"
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono uppercase"
                        />
                      </div>
                    </div>
                  </div>

                  {/* DL, INSURANCE & REGISTRATION */}
                  <div className="border-t border-slate-200 pt-5 space-y-4">
                    <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                      Driver&apos;s License, Auto Insurance &amp; Registration Verification
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Driver&apos;s License # *
                        </label>
                        <input
                          type="text"
                          required
                          value={newForm.driverLicenseNumber}
                          onChange={(e) =>
                            setNewForm({ ...newForm, driverLicenseNumber: e.target.value })
                          }
                          placeholder="OH-DL-123456"
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Birthdate *</label>
                        <input
                          type="date"
                          required
                          value={newForm.driverDob}
                          onChange={(e) => setNewForm({ ...newForm, driverDob: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          License Expiration *
                        </label>
                        <input
                          type="date"
                          required
                          value={newForm.licenseExpiry}
                          onChange={(e) =>
                            setNewForm({ ...newForm, licenseExpiry: e.target.value })
                          }
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Insurance Company *
                        </label>
                        <input
                          type="text"
                          required
                          value={newForm.insuranceCompanyName}
                          onChange={(e) =>
                            setNewForm({ ...newForm, insuranceCompanyName: e.target.value })
                          }
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Insurance Policy # *
                        </label>
                        <input
                          type="text"
                          required
                          value={newForm.insurancePolicyNumber}
                          onChange={(e) =>
                            setNewForm({ ...newForm, insurancePolicyNumber: e.target.value })
                          }
                          placeholder="POL-992837"
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Coverage Start *
                        </label>
                        <input
                          type="date"
                          required
                          value={newForm.insuranceCoverageStart}
                          onChange={(e) =>
                            setNewForm({ ...newForm, insuranceCoverageStart: e.target.value })
                          }
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Insurance Expiration *
                        </label>
                        <input
                          type="date"
                          required
                          value={newForm.insuranceExpiry}
                          onChange={(e) =>
                            setNewForm({ ...newForm, insuranceExpiry: e.target.value })
                          }
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Registration Expiration *
                        </label>
                        <input
                          type="date"
                          required
                          value={newForm.registrationExpiry}
                          onChange={(e) =>
                            setNewForm({ ...newForm, registrationExpiry: e.target.value })
                          }
                          className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-4 pt-1">
                      <label className="inline-flex items-center gap-2 font-bold text-emerald-900 cursor-pointer">
                        <input
                          type="checkbox"
                          required
                          checked={newForm.licenseVerified}
                          onChange={(e) =>
                            setNewForm({ ...newForm, licenseVerified: e.target.checked })
                          }
                          className="h-4 w-4 accent-emerald-600"
                        />
                        Driver&apos;s License Verified (Seen in Person) *
                      </label>
                      <label className="inline-flex items-center gap-2 font-bold text-emerald-900 cursor-pointer">
                        <input
                          type="checkbox"
                          required
                          checked={newForm.insuranceVerified}
                          onChange={(e) =>
                            setNewForm({ ...newForm, insuranceVerified: e.target.checked })
                          }
                          className="h-4 w-4 accent-emerald-600"
                        />
                        Insurance Verified (Seen in Person) *
                      </label>
                      <label className="inline-flex items-center gap-2 font-bold text-emerald-900 cursor-pointer">
                        <input
                          type="checkbox"
                          required
                          checked={newForm.registrationVerified}
                          onChange={(e) =>
                            setNewForm({ ...newForm, registrationVerified: e.target.checked })
                          }
                          className="h-4 w-4 accent-emerald-600"
                        />
                        Registration Verified (Seen in Person) *
                      </label>
                    </div>
                  </div>

                  {/* OPTIONAL MASKED PAYOUT */}
                  <div className="border-t border-slate-200 pt-5 space-y-3">
                    <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                      <Landmark className="h-4 w-4 text-slate-600" />
                      Optional Backup Payout Account (Masked — Only Last 4 Stored)
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                      No external payout account links are collected or stored.
                    </div>
                  </div>

                  {/* DISPATCH QUEUE 3 CHECK MARKS (REGULAR, VIP RIDES, VIP ONLY) + SUBCONTRACTOR AGREEMENT */}
                  <div className="border-t border-slate-200 pt-5 space-y-3">
                    <div className="text-xs font-extrabold text-slate-900">
                      Dispatch Queue Check Marks
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="flex items-start gap-2.5 rounded-xl border border-slate-300 bg-slate-50 p-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!newForm.vipOnly && newForm.regularRidesApproved}
                          onChange={(e) =>
                            setNewForm({
                              ...newForm,
                              vipOnly: false,
                              regularRidesApproved: e.target.checked,
                            })
                          }
                          className="mt-0.5 h-4 w-4 accent-blue-700"
                        />
                        <div>
                          <div className="font-extrabold text-slate-900">Driver (Regular Rides)</div>
                          <div className="text-[11px] text-slate-600">
                            Receives standard rides ONLY unless VIP Rides is also checked.
                          </div>
                        </div>
                      </label>
                      <label className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50/50 p-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!newForm.vipOnly && newForm.vipRidesApproved}
                          onChange={(e) =>
                            setNewForm({
                              ...newForm,
                              vipOnly: false,
                              vipRidesApproved: e.target.checked,
                            })
                          }
                          className="mt-0.5 h-4 w-4 accent-amber-600"
                        />
                        <div>
                          <div className="font-extrabold text-amber-950 flex items-center gap-1">
                            <Crown className="h-3.5 w-3.5 text-amber-700" />
                            VIP Rides (Regular + VIP)
                          </div>
                          <div className="text-[11px] text-amber-900">
                            Check alongside Driver for Regular + VIP rides (VIP rides pay 100% to driver for gas; $0 fees).
                          </div>
                        </div>
                      </label>
                      <label
                        className={`flex items-start gap-2.5 rounded-xl border-2 p-3 cursor-pointer ${
                          newForm.vipOnly
                            ? 'border-amber-600 bg-amber-100/80'
                            : 'border-amber-300 bg-white hover:bg-amber-50/40'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={newForm.vipOnly}
                          onChange={(e) => {
                            const next = e.target.checked;
                            setNewForm({
                              ...newForm,
                              vipOnly: next,
                              regularRidesApproved: next ? false : true,
                              vipRidesApproved: next ? true : newForm.vipRidesApproved,
                            });
                          }}
                          className="mt-0.5 h-4 w-4 accent-amber-700"
                        />
                        <div>
                          <div className="font-extrabold text-amber-950 flex items-center gap-1">
                            <Crown className="h-3.5 w-3.5 text-amber-700" />
                            VIP Only
                          </div>
                          <div className="text-[11px] text-amber-900">
                            ONLY dispatches VIP rides to this driver (100% paid to driver for gas; company assumes card fees for charity).
                          </div>
                        </div>
                      </label>
                    </div>

                    <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 cursor-pointer">
                      <input
                        type="checkbox"
                        required
                        checked={newForm.subcontractorAcknowledged}
                        onChange={(e) =>
                          setNewForm({ ...newForm, subcontractorAcknowledged: e.target.checked })
                        }
                        className="mt-0.5 h-4 w-4 accent-blue-700"
                      />
                      <span className="text-slate-700">
                        Confirmed Independent Sub-Contractor agreement (driver responsible for own
                        insurance, vehicle maintenance, repairs, and taxes; no benefits). *
                      </span>
                    </label>
                  </div>
                </>
              )}

              {/* INLINE ERROR FEEDBACK RIGHT ABOVE SAVE BUTTON */}
              {inlineFormError && (
                <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-900 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
                  <span>{inlineFormError}</span>
                </div>
              )}

              {/* PROMINENT SAVE BUTTON BELOW INFORMATION (BOTH DRIVER & ADMIN ONLY) */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  Clicking SAVE stores this{' '}
                  {newClassification === 'admin_only' ? 'Admin' : 'Subcontractor'} permanently in
                  the system (never auto-erased unless an Admin explicitly opens and edits or
                  removes the account).
                </div>
                <button
                  type="submit"
                  disabled={savingNew}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-8 py-2.5 text-sm font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-4 w-4" />
                  {savingNew ? 'Saving...' : 'SAVE'}
                </button>
              </div>
            </form>
          </div>

          {/* Keep 3-Button Staff/Drivers Roster always visible below */}
          {renderStaffDirectory(false)}
        </div>
      )}

      {/* =================================================================== */}
      {/* SCREEN 2: EXISTING STAFF SCREEN (OR MAIN HOME ROSTER)               */}
      {/* =================================================================== */}
      {(screen === 'existing' || screen === 'home') && renderStaffDirectory(screen === 'existing')}
    </div>
  );
};
