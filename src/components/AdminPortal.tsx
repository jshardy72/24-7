import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  BellRing,
  Car,
  CheckCircle2,
  ClipboardList,
  Clock,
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
  Phone,
  Power,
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
  UserAccount,
  UserRole,
} from '../shared/types';
import { validatePasswordStrength } from '../shared/passwordPolicy';
import {
  getScheduledDispatchOpenAt,
  isDriverRegularQueueEligible,
  isDriverVipQueueEligible,
  isScheduledRideReadyForDispatch,
  isSupervisorVetSrDriver,
} from '../shared/pricing';
import { buildGoogleMapsLocationUrls } from '../utils/alarmAudio';
import { LiveMap } from './LiveMap';
import { AdminChatPanel } from './AdminChatPanel';
import { AdminAnalyticsPanel } from './AdminAnalyticsPanel';
import { AdminTransactionsPanel } from './AdminTransactionsPanel';
import { AdminRiderProfilesPanel } from './AdminRiderProfilesPanel';
import { AdminOnboardingPortal } from './AdminOnboardingPortal';
import { AdminLaunchReadinessPanel } from './AdminLaunchReadinessPanel';
import type { AdminTransactionRange } from '../shared/types';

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
  | 'fleet'
  | 'riders'
  | 'analytics'
  | 'transactions'
  | 'onboarding'
  | 'reconciliation'
  | 'compliance'
  | 'activity'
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
  const [tab, setTab] = useState<AdminTab>('fleet');
  const [transactionRange, setTransactionRange] = useState<AdminTransactionRange>('90d');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Strict RBAC Permissions:
  // - Main Admin Jack Hardy (admin-2, role='admin'): Full Admin Portal access including Onboarding Portal, Activity Log, 12-Month Archive, & Personal Profile Editor
  // - Co-Admins (such as Mandi Bonnette once added via Onboarding): Live Fleet, Rider Profiles (VIP & Password Reset), Analytics, 90-Day Transactions, Reconciliation, Forgotten Password Authorization (Driver247), and Supervisor Chat
  const isMainAdmin = activeAdmin.role === 'admin' && activeAdmin.id === 'admin-2';
  const canAccessOnboarding = isMainAdmin;
  const canAccessCompliance = isMainAdmin;
  const canAccessActivityLog = isMainAdmin;
  const canAccessLaunch = isMainAdmin;
  const canAccessSupervisorChat = activeAdmin.role === 'admin' || activeAdmin.role === 'co_admin';

  const maskedAdminLine = useMemo(() => {
    const digits = String(activeAdmin.phone || '').replace(/\D/g, '');
    return digits.length >= 4 ? `•••-•••-${digits.slice(-4)}` : 'Masked';
  }, [activeAdmin.phone]);

  useEffect(() => {
    if (!isMainAdmin && transactionRange === '12m') {
      setTransactionRange('90d');
    }
    if (
      (!canAccessOnboarding && tab === 'onboarding') ||
      (!canAccessCompliance && tab === 'compliance') ||
      (!canAccessActivityLog && tab === 'activity') ||
      (!canAccessLaunch && tab === 'launch') ||
      (!canAccessSupervisorChat && tab === 'chat')
    ) {
      setTab('fleet');
    }
  }, [
    isMainAdmin,
    transactionRange,
    canAccessOnboarding,
    canAccessCompliance,
    canAccessActivityLog,
    canAccessLaunch,
    canAccessSupervisorChat,
    tab,
  ]);

  useEffect(() => {
    if (focusChatNonce && focusChatNonce > 0 && canAccessSupervisorChat) {
      setTab('chat');
    }
  }, [focusChatNonce, canAccessSupervisorChat]);

  // Refund, Fare Adjust, Guest Decision Reason & Assignment state
  const [refundDrafts, setRefundDrafts] = useState<Record<string, { amount: string; reason: string }>>({});
  const [adjustDrafts, setAdjustDrafts] = useState<Record<string, { total: string; note: string }>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [assignRideSelections, setAssignRideSelections] = useState<Record<string, string>>({});
  const [guestReasonDrafts, setGuestReasonDrafts] = useState<Record<string, string>>({});
  const [riderDiscountSearch, setRiderDiscountSearch] = useState('');

  // Stripe Connect Admin Status & Driver Onboarding Links
  const [stripeStatus, setStripeStatus] = useState<{
    configured: boolean;
    mode: 'test' | 'live' | 'unconfigured';
    hasSecretKey: boolean;
    hasPublishableKey: boolean;
    webhookConfigured: boolean;
    platformAccount: {
      id: string;
      businessName: string;
      chargesEnabled: boolean;
      payoutsEnabled: boolean;
      country: string;
      defaultCurrency: string;
    } | null;
    balanceAvailableUsd: number | null;
    balancePendingUsd: number | null;
    error: string | null;
  } | null>(null);
  const [stripeStatusLoading, setStripeStatusLoading] = useState(false);
  const [stripeDriverLinks, setStripeDriverLinks] = useState<Record<string, string>>({});
  const [stripeBusyDriverId, setStripeBusyDriverId] = useState<string | null>(null);

  const isSafeStripeHostUrl = (url?: string | null): boolean => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      return (
        parsed.protocol === 'https:' &&
        (parsed.hostname.endsWith('.stripe.com') || parsed.hostname === 'stripe.com')
      );
    } catch {
      return false;
    }
  };

  const fetchStripeAdminStatus = async () => {
    setStripeStatusLoading(true);
    try {
      const res = await fetch('/api/admin/payments/stripe/status', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const json = await res.json();
        setStripeStatus(json);
      }
    } catch {
      // ignore network error
    } finally {
      setStripeStatusLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'reconciliation') {
      void fetchStripeAdminStatus();
    }
  }, [tab, authToken]);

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

  const callAdminApi = async (url: string, body: object, successMessage: string) => {
    setErrorMsg(null);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ ...body, adminId: activeAdmin.id }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error || 'Admin operation failed.');
      return { ok: false, data };
    } else {
      setNotice(successMessage);
      await onRefresh();
      return { ok: true, data };
    }
  };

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
    const companyTotal =
      completed.reduce((acc, r) => acc + r.companyShare, 0) +
      cancelledWithFee.reduce((acc, r) => acc + r.cancelCompanyShare, 0);
    const totalRefunds = todayRides.reduce((acc, r) => acc + r.refundAmount, 0);

    const totalDriverCredit = state.drivers.reduce((a, d) => a + d.dailyCreditEarned, 0);
    const totalDriverCash = state.drivers.reduce((a, d) => a + d.dailyCashCollected, 0);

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
      companyTotal,
      totalRefunds,
      totalDriverCredit,
      totalDriverCash,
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

  const activeRides = useMemo(
    () =>
      state.rides.filter((r) =>
        ['requested', 'accepted', 'queued', 'arrived', 'in_progress', 'at_stop'].includes(r.status)
      ),
    [state.rides]
  );

  const pendingGuestRides = useMemo(
    () => state.rides.filter((r) => r.status === 'pending_admin_approval'),
    [state.rides]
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
      'Customer Service chat closed. Next queued customer (if any) will alert automatically.'
    );
  };

  // Admin Activity Log Derived Data & CSV Export
  const activityLogs: AdminActivityLog[] = useMemo(
    () => state.adminActivityLogs || [],
    [state.adminActivityLogs]
  );

  const activityStats = useMemo(() => {
    let mandiCount = 0;
    let jackCount = 0;
    let refundBillingCount = 0;
    let queueOverrideCount = 0;
    let statusChangesCount = 0;

    for (const log of activityLogs) {
      if (log.adminId === 'admin-1') mandiCount += 1;
      else if (log.adminId === 'admin-2') jackCount += 1;
      if (log.category === 'refund_billing') refundBillingCount += 1;
      if (log.category === 'queue_override') queueOverrideCount += 1;
      if (log.category === 'driver_status') statusChangesCount += 1;
    }

    return {
      total: activityLogs.length,
      mandiCount,
      jackCount,
      refundBillingCount,
      queueOverrideCount,
      statusChangesCount,
    };
  }, [activityLogs]);

  const filteredActivityLogs = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    return activityLogs.filter((entry) => {
      if (activityAdminFilter !== 'all' && entry.adminId !== activityAdminFilter) {
        return false;
      }
      if (activityCategoryFilter !== 'all' && entry.category !== activityCategoryFilter) {
        return false;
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
                        ? 'Both Supervisors Online (Jack Hardy & Mandi Bonnette) — Accept or Place Back in Queue'
                        : `Only 1 Supervisor Online (${activeAdmin.name}) — All Requests Routed to You`}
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
                      ? 'Both Supervisors Online (Jack Hardy & Mandi Bonnette — Supervisor Chat)'
                      : loggedInAdmins.length === 1
                        ? `1 Supervisor Online (${loggedInAdmins[0].name} handles Supervisor Chat)`
                        : 'No Supervisors Online for Supervisor Chat'}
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
                  state.sandboxMode
                    ? 'bg-amber-100 text-amber-900 border border-amber-300'
                    : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                }`}
              >
                {state.sandboxMode ? 'Sandbox Mode' : 'Live Mode'}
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

            {/* Admin-as-Driver Optional Toggle (Req 24, 31, 41) */}
            <button
              type="button"
              onClick={() =>
                callAdminApi(
                  '/api/admin/toggle-driver-mode',
                  { enabled: !activeAdmin.isAlsoDriver },
                  !activeAdmin.isAlsoDriver
                    ? `${activeAdmin.name} is now ALSO online as an available driver for riders to select.`
                    : `${activeAdmin.name} logged off Driver mode (still active as Admin).`
                )
              }
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap ${
                activeAdmin.isAlsoDriver
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <Car className="h-4 w-4" />
              {activeAdmin.isAlsoDriver ? 'Also Online as Driver (ON)' : 'Go Online as Driver'}
            </button>

            {activeAdmin.isAlsoDriver && onSwitchToDriverView && (
              <button
                type="button"
                onClick={() => onSwitchToDriverView(activeAdmin.id)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer whitespace-nowrap"
              >
                Open My Driver Console
              </button>
            )}

            {canAccessOnboarding && (
              <button
                type="button"
                onClick={() => setTab('onboarding')}
                title="Onboarding Portal"
                aria-label="Onboarding Portal"
                className={`relative inline-flex h-[40px] w-[40px] items-center justify-center rounded-xl border transition-colors cursor-pointer ${
                  tab === 'onboarding'
                    ? 'border-blue-600 bg-blue-50 text-blue-700'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 hover:text-blue-700'
                }`}
              >
                <FileCheck2 className="h-4 w-4" />
                {metrics.docAlertsDriversCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-600 px-1 text-[10px] font-extrabold text-white">
                    {metrics.docAlertsDriversCount}
                  </span>
                )}
              </button>
            )}

            {canAccessActivityLog && (
              <button
                type="button"
                onClick={() => setTab('activity')}
                title="Admin Activity Log"
                aria-label="Admin Activity Log"
                className={`relative inline-flex h-[40px] w-[40px] items-center justify-center rounded-xl border transition-colors cursor-pointer ${
                  tab === 'activity'
                    ? 'border-blue-600 bg-blue-50 text-blue-700'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 hover:text-blue-700'
                }`}
              >
                <ClipboardList className="h-4 w-4" />
              </button>
            )}

            {/* 90-Day Transactions button shown on BOTH admin screens (Jack Hardy & Mandi Bonnette) */}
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
              90-Day Transactions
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
                    : state.sandboxMode
                      ? 'border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100'
                      : 'border-emerald-400 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                }`}
              >
                <Rocket className="h-4 w-4" />
                {state.sandboxMode ? 'Go Live & Launch Center' : 'Launch Center (Live)'}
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

      {/* KPI Financial & Operational Summary Strip */}
      <div
        className={`grid grid-cols-2 ${
          canAccessCompliance ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
        } gap-3`}
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Daily Gross Volume</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            ${metrics.grossFares.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Refunds issued: ${metrics.totalRefunds.toFixed(2)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">
            Company Revenue (30% + $3.50 + 4.5% Card)
          </div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-blue-700 tabular-nums">
            ${metrics.companyTotal.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">100% booking &amp; card fees to company</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Driver Credit vs Cash</div>
          <div className="mt-1 font-mono text-lg font-extrabold text-slate-900 tabular-nums">
            +${metrics.totalDriverCredit.toFixed(2)} / -${metrics.totalDriverCash.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-amber-700 font-semibold">
            {metrics.lockedDriversCount} driver(s) locked for cash owed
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

      {/* Segmented Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 p-1">
        {(
          [
            { id: 'fleet', label: 'Live Fleet & Queue Override' },
            {
              id: 'riders',
              label: `Rider Profiles (VIP: ${riders.filter((r) => Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount)).length})`,
            },
            { id: 'analytics', label: 'Analytics' },
            { id: 'transactions', label: 'Transactions' },
            ...(canAccessOnboarding
              ? [
                  {
                    id: 'onboarding' as const,
                    label:
                      metrics.docAlertsDriversCount > 0
                        ? `Onboarding Portal (${metrics.expiredDocsDriversCount} Locked · ${metrics.docAlertsDriversCount} Doc Alerts)`
                        : 'Onboarding Portal',
                  },
                ]
              : []),
            { id: 'reconciliation', label: 'Payment Reconciliation & Refunds' },
            ...(canAccessCompliance
              ? [
                  {
                    id: 'compliance' as const,
                    label: `Drivers, Passwords, Blocks & Discounts (${
                      metrics.activeBlocksCount +
                      metrics.unreviewedCancelsCount +
                      metrics.pendingPasswordResetsCount
                    })`,
                  },
                ]
              : []),
            ...(canAccessActivityLog
              ? [
                  {
                    id: 'activity' as const,
                    label: `Activity Log (${activityLogs.length})`,
                  },
                ]
              : []),
            ...(canAccessSupervisorChat
              ? [
                  {
                    id: 'chat' as const,
                    label: `Supervisor Chat (${allActiveChatCount} Active · ${waitingChatCount} Queue)`,
                  },
                ]
              : []),
            ...(canAccessLaunch
              ? [
                  {
                    id: 'launch' as const,
                    label: state.sandboxMode
                      ? 'Launch Readiness (Sandbox)'
                      : 'Launch Readiness (Live)',
                  },
                ]
              : []),
          ] as Array<{ id: AdminTab; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
              tab === t.id
                ? 'bg-white text-blue-700 shadow-xs'
                : 'text-slate-700 hover:text-slate-950'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ================================================================= */}
      {/* TAB 1: LIVE FLEET MAP, GUEST CONFIRMATIONS & MANUAL QUEUE OVERRIDE */}
      {/* ================================================================= */}
      {tab === 'fleet' && (
        <div className="space-y-6">
          {/* Guest Checkout Approval Queue — Mandatory Keyed-In Reason Sent Directly to Rider Live Chat */}
          {pendingGuestRides.length > 0 && (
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
              {pendingGuestRides.map((gr) => {
                const reasonVal = guestReasonDrafts[gr.id] || '';
                return (
                  <div
                    key={gr.id}
                    className="rounded-xl bg-white border border-amber-200 p-4 text-xs space-y-3"
                  >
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
              })}
            </div>
          )}

          {/* Real-Time Mansfield Fleet & Rider Location Map */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-slate-900">
                Real-Time Driver &amp; Rider Locations (Mansfield 30-Mile Operations Map)
              </h2>
              <span className="text-xs text-slate-500">
                {activeRides.length} active ride(s) · {state.drivers.filter((d) => d.status === 'available').length}{' '}
                available driver(s)
              </span>
            </div>
            <LiveMap
              drivers={state.drivers}
              activeRides={activeRides}
              showAllRides
              heightClass="h-[380px]"
            />
          </div>

          {/* Active Rides & Live Driver GPS Launchers (Free Google Maps & Apple Maps) */}
          {activeRides.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-blue-50/50">
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">
                    Active Rides &amp; Live Driver Locations (Free Google Maps / Apple Maps)
                  </h2>
                  <p className="text-xs text-slate-600">
                    Click Google Maps or Apple Maps to open any active driver&apos;s live GPS pin at $0 cost.
                  </p>
                </div>
                <span className="font-mono text-xs font-bold text-blue-800">
                  {activeRides.length} active
                </span>
              </div>
              <div className="divide-y divide-slate-100">
                {activeRides.map((ride) => {
                  const drv = ride.driverId
                    ? state.drivers.find((d) => d.userId === ride.driverId) || null
                    : null;
                  const pinLat = drv ? drv.lat : ride.pickupLat;
                  const pinLng = drv ? drv.lng : ride.pickupLng;
                  const pinLabel = drv
                    ? `${drv.name} (24/7 Rides — ${ride.riderName})`
                    : `Pickup: ${ride.pickupAddress}`;
                  const mapUrls = buildGoogleMapsLocationUrls(pinLat, pinLng, pinLabel);
                  return (
                    <div
                      key={ride.id}
                      className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50"
                    >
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
                })}
              </div>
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

          {/* Daily 5-Point Vehicle Safety & Cleanliness Audit Log (Backend-Persisted Compliance Trail) */}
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
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB: RIDER BACKEND PROFILES — ADMIN-ONLY VIP & PRIVILEGED EDITOR  */}
      {/* ================================================================= */}
      {tab === 'riders' && (
        <div className="space-y-6">
          {/* Either-Admin Forgotten Password Authorization Queue (Drivers & Admins -> Driver247) */}
          {(state.passwordResetRequests || []).filter((r) => r.status === 'pending').length > 0 && (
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
          {/* Stripe Connect Platform & Marketplace Status Banner */}
          <div
            className={`rounded-2xl border p-4 flex flex-wrap items-start justify-between gap-4 ${
              stripeStatus?.configured
                ? 'border-indigo-200 bg-indigo-50/60'
                : 'border-amber-200 bg-amber-50/60'
            }`}
          >
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-slate-900">
                <CreditCard className="h-4 w-4 text-indigo-700" />
                <span>Stripe Connect Payment Acceptor</span>
                {stripeStatus?.configured ? (
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-900">
                    Connected · {stripeStatus.mode === 'live' ? 'Live Mode' : 'Test Mode'}
                  </span>
                ) : (
                  <span className="rounded bg-amber-200 px-2 py-0.5 text-[11px] font-extrabold text-amber-950">
                    Awaiting Keys in Settings → Secrets
                  </span>
                )}
              </div>
              {stripeStatus?.configured && stripeStatus.platformAccount ? (
                <div className="text-xs text-slate-700 space-y-1">
                  <div>
                    Platform: <strong>{stripeStatus.platformAccount.businessName}</strong> (
                    <code className="font-mono text-[11px]">{stripeStatus.platformAccount.id}</code>
                    ) · Charges:{' '}
                    <strong>{stripeStatus.platformAccount.chargesEnabled ? 'Enabled' : 'Pending'}</strong>{' '}
                    · Payouts:{' '}
                    <strong>{stripeStatus.platformAccount.payoutsEnabled ? 'Enabled' : 'Pending'}</strong>{' '}
                    · Webhook:{' '}
                    <strong>{stripeStatus.webhookConfigured ? 'Verified' : 'Optional'}</strong>
                  </div>
                  {stripeStatus.balanceAvailableUsd !== null && (
                    <div className="font-mono text-[11px] font-bold text-indigo-900">
                      Stripe Platform Balance — Available: $
                      {stripeStatus.balanceAvailableUsd.toFixed(2)} · Pending: $
                      {(stripeStatus.balancePendingUsd ?? 0).toFixed(2)} USD
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-700 leading-relaxed">
                  Add <code className="font-mono font-bold">STRIPE_SECRET_KEY</code> and{' '}
                  <code className="font-mono font-bold">STRIPE_PUBLISHABLE_KEY</code> (plus optional{' '}
                  <code className="font-mono font-bold">STRIPE_WEBHOOK_SECRET</code>) in AI Studio
                  Settings → Secrets to accept live card rides, refunds, and direct Express driver
                  payouts via Stripe Connect.
                  {stripeStatus?.error ? ` (${stripeStatus.error})` : ''}
                </p>
              )}
            </div>
            <div className="flex flex-col items-end gap-2 text-right text-[11px] font-semibold text-slate-700">
              <button
                type="button"
                disabled={stripeStatusLoading}
                onClick={() => {
                  void fetchStripeAdminStatus();
                  void onRefresh();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-white px-3 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${stripeStatusLoading ? 'animate-spin' : ''}`} />
                Refresh Stripe Status
              </button>
              <div className="text-emerald-800 font-extrabold">
                Driver Tips (15% · 20% · 25% · Custom): 100% Paid to Drivers
              </div>
            </div>
          </div>

          {/* Driver Credit vs Cash Reconciliation Ledger */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-extrabold text-slate-900">
                Driver Payment Reconciliation — Card Rides vs. Cash ({state.businessDate})
              </h2>
              <p className="text-xs text-slate-500">
                Card rides (including 100% of driver tips) are a credit to the driver. Cash rides
                are a debit. Drivers with Stripe Connect payouts enabled can be paid directly via
                Stripe Transfer.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Driver / Stripe Connect</th>
                    <th className="px-4 py-3 font-semibold text-right">Credit Earned</th>
                    <th className="px-4 py-3 font-semibold text-right">Cash Collected</th>
                    <th className="px-4 py-3 font-semibold text-right">Net Position</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Admin Reconciliation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.drivers.map((d) => {
                    const net = Number((d.dailyCreditEarned - d.dailyCashCollected).toFixed(2));
                    const isLocked = d.status === 'locked_cash_owed';
                    const driverOnboardingUrl = stripeDriverLinks[d.userId];
                    const busyThisDriver = stripeBusyDriverId === d.userId;
                    return (
                      <tr key={d.userId} className={isLocked ? 'bg-red-50/50' : 'hover:bg-slate-50'}>
                        <td className="px-4 py-3 font-bold text-slate-900">
                          <div>{d.name}</div>
                          <div className="text-[11px] font-normal text-slate-500">
                            Tips: ${d.dailyTips.toFixed(2)} · Out-of-Zone: $
                            {d.dailyOutOfRangeFees.toFixed(2)}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {d.stripePayoutsEnabled ? (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                Stripe Payouts Active ({d.stripeAccountId})
                              </span>
                            ) : d.stripeAccountId ? (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900">
                                Stripe Onboarding Pending
                              </span>
                            ) : (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                                Stripe Not Linked
                              </span>
                            )}
                            {stripeStatus?.configured && !d.stripePayoutsEnabled && (
                              <button
                                type="button"
                                disabled={busyThisDriver}
                                onClick={async () => {
                                  setStripeBusyDriverId(d.userId);
                                  setErrorMsg(null);
                                  try {
                                    const res = await fetch(
                                      `/api/drivers/${d.userId}/stripe/connect-onboarding`,
                                      {
                                        method: 'POST',
                                        headers: {
                                          'Content-Type': 'application/json',
                                          Authorization: `Bearer ${authToken}`,
                                        },
                                      }
                                    );
                                    const data = await res.json().catch(() => ({}));
                                    if (!res.ok) {
                                      setErrorMsg(data.error || 'Unable to generate Stripe link.');
                                    } else if (isSafeStripeHostUrl(data.url)) {
                                      setStripeDriverLinks((prev) => ({
                                        ...prev,
                                        [d.userId]: data.url,
                                      }));
                                      setNotice(
                                        `Generated Stripe Connect Express onboarding link for ${d.name}.`
                                      );
                                      await onRefresh();
                                    }
                                  } finally {
                                    setStripeBusyDriverId(null);
                                  }
                                }}
                                className="rounded border border-indigo-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-indigo-800 hover:bg-indigo-50 cursor-pointer"
                              >
                                {d.stripeAccountId ? 'Onboarding Link' : 'Onboard Stripe'}
                              </button>
                            )}
                            {isSafeStripeHostUrl(driverOnboardingUrl) && (
                              <a
                                href={driverOnboardingUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 rounded bg-indigo-700 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-indigo-800"
                              >
                                Open Link <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                            {d.stripeAccountId && stripeStatus?.configured && (
                              <button
                                type="button"
                                disabled={busyThisDriver}
                                onClick={async () => {
                                  setStripeBusyDriverId(d.userId);
                                  try {
                                    const res = await fetch(
                                      `/api/drivers/${d.userId}/stripe/sync-status`,
                                      {
                                        method: 'POST',
                                        headers: { Authorization: `Bearer ${authToken}` },
                                      }
                                    );
                                    if (res.ok) {
                                      setNotice(`Synced Stripe Connect status for ${d.name}.`);
                                      await onRefresh();
                                    }
                                  } finally {
                                    setStripeBusyDriverId(null);
                                  }
                                }}
                                className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                              >
                                Sync
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                          +${d.dailyCreditEarned.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-amber-700 tabular-nums">
                          -${d.dailyCashCollected.toFixed(2)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-extrabold tabular-nums ${
                            net > 0
                              ? 'text-blue-700'
                              : net < 0
                                ? 'text-red-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {net > 0
                            ? `+$${net.toFixed(2)} (Owed Driver)`
                            : net < 0
                              ? `-$${Math.abs(net).toFixed(2)} (Driver Owes Admin)`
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
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {net < 0 || isLocked ? (
                              <button
                                type="button"
                                onClick={() =>
                                  callAdminApi(
                                    `/api/admin/drivers/${d.userId}/reconcile`,
                                    { payoutMethod: 'cash_paid_to_admin' },
                                    `Marked cash paid for ${d.name} & unlocked queue access!`
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                              >
                                <Unlock className="h-3.5 w-3.5" />
                                Mark Cash Paid &amp; Unlock
                              </button>
                            ) : net > 0 ? (
                              <>
                                {stripeStatus?.configured && d.stripePayoutsEnabled && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      callAdminApi(
                                        `/api/admin/drivers/${d.userId}/reconcile`,
                                        { payoutMethod: 'stripe_connect' },
                                        `Sent $${net.toFixed(2)} via Stripe Connect transfer to ${d.name}.`
                                      )
                                    }
                                    className="rounded-lg bg-indigo-700 px-2.5 py-1.5 font-bold text-white hover:bg-indigo-800 cursor-pointer"
                                  >
                                    Pay via Stripe Connect (${net.toFixed(2)})
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    callAdminApi(
                                      `/api/admin/drivers/${d.userId}/reconcile`,
                                      { payoutMethod: 'direct_settlement' },
                                      `Marked $${net.toFixed(2)} settled for ${d.name}.`
                                    )
                                  }
                                  className="rounded-lg bg-blue-700 px-2.5 py-1.5 font-bold text-white hover:bg-blue-800 cursor-pointer"
                                >
                                  Mark Settled (${net.toFixed(2)})
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    callAdminApi(
                                      `/api/admin/drivers/${d.userId}/reconcile`,
                                      { payoutMethod: 'cash_pickup' },
                                      `Paid ${d.name} cash payout ($${Math.max(0, net - 5).toFixed(2)} + $5.00 ATM fee).`
                                    )
                                  }
                                  className="rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 font-bold text-amber-950 hover:bg-amber-100 cursor-pointer"
                                >
                                  Cash (-$5 ATM)
                                </button>
                              </>
                            ) : (
                              <span className="text-slate-400">Balanced</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pending Settlement Requests Log */}
          {state.settlements.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h3 className="text-sm font-extrabold text-slate-900">
                  Settlement Requests &amp; Payout Audit
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Driver / Date</th>
                      <th className="px-4 py-2.5 font-semibold">Settlement Method &amp; Receipt</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Net Amount</th>
                      <th className="px-4 py-2.5 font-semibold text-right">ATM Fee</th>
                      <th className="px-4 py-2.5 font-semibold">Status</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {state.settlements.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-2.5 font-bold text-slate-900">
                          {s.driverName}{' '}
                          <span className="font-mono font-normal text-slate-500">
                            · {s.businessDate}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">
                          <div className="font-semibold">
                            {s.payoutDestinationLabel ||
                              `${s.type.replace(/_/g, ' ')} · ${s.payoutMethod.replace(/_/g, ' ')}`}
                          </div>
                          {s.receiptNumber && (
                            <div className="font-mono text-[11px] font-extrabold text-slate-900">
                              Receipt #: {s.receiptNumber}
                            </div>
                          )}
                          {s.stripeTransferId && (
                            <div className="font-mono text-[10px] text-indigo-800">
                              Stripe Transfer: {s.stripeTransferId}
                            </div>
                          )}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono font-bold tabular-nums ${
                            s.netAmount < 0 ? 'text-red-700' : 'text-blue-700'
                          }`}
                        >
                          {s.netAmount < 0
                            ? `Owes $${Math.abs(s.netAmount).toFixed(2)}`
                            : `$${s.netAmount.toFixed(2)}`}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                          ${s.atmFee.toFixed(2)}
                        </td>
                        <td className="px-4 py-2.5 font-bold uppercase">
                          <span
                            className={s.status === 'paid' ? 'text-emerald-700' : 'text-amber-700'}
                          >
                            {s.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {s.status === 'pending' ? (
                            <button
                              type="button"
                              onClick={() =>
                                callAdminApi(
                                  `/api/admin/settlements/${s.id}/mark-paid`,
                                  {},
                                  `Marked settlement paid for ${s.driverName} and restored availability.`
                                )
                              }
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              Mark Paid
                            </button>
                          ) : (
                            <span className="text-slate-400">Paid</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Ride Transactions — Refunds & Admin-Only Fare Adjustments */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-extrabold text-slate-900">
                Ride Ledger — Refunds &amp; Admin-Only Fare Adjustments
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Ride / Reference</th>
                    <th className="px-4 py-3 font-semibold">Rider / Driver</th>
                    <th className="px-4 py-3 font-semibold text-right">Fare / Splits</th>
                    <th className="px-4 py-3 font-semibold">Admin Refund</th>
                    <th className="px-4 py-3 font-semibold">Admin Fare Adjust</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.rides.slice(0, 15).map((r) => {
                    const rDraft = refundDrafts[r.id] || {
                      amount: r.totalFare.toFixed(2),
                      reason: 'Admin refund',
                    };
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
                          <div className="font-mono text-[11px] font-semibold text-slate-700">
                            {r.id}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {r.paymentMethod === 'cash'
                              ? 'CASH'
                              : r.stripePaymentIntentId
                                ? `STRIPE${r.cardLast4 ? ` · •••• ${r.cardLast4}` : ''}`
                                : 'CARD'}{' '}
                            · {r.status.replace(/_/g, ' ')}
                          </div>
                          {r.stripePaymentIntentId && (
                            <div className="font-mono text-[10px] text-indigo-800">
                              {r.stripePaymentIntentId}
                            </div>
                          )}
                          {isSafeStripeHostUrl(r.stripeReceiptUrl) && (
                            <a
                              href={r.stripeReceiptUrl!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-[10px] font-bold text-indigo-700 hover:underline"
                            >
                              Stripe Receipt <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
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
                          {(r.isVipRide || r.discountType) && (
                            <div className="text-[10px] font-bold text-amber-700">
                              VIP · 100% Drv (Gas Offset) · Charity Fees Assumed
                            </div>
                          )}
                          {r.tipAmount > 0 && (
                            <div className="text-[11px] font-bold text-emerald-700">
                              Tip ${r.tipAmount.toFixed(2)} (100% Drv)
                            </div>
                          )}
                          {r.refundAmount > 0 && (
                            <div className="mt-1 space-y-0.5">
                              <div className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                APPROVED -${r.refundAmount.toFixed(2)}
                              </div>
                              <div className="text-[10px] font-medium text-slate-600">
                                {r.refundApprovedBy ? `Approved by ${r.refundApprovedBy}` : 'Approved in Admin Portal'}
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
                              value={rDraft.amount}
                              onChange={(e) =>
                                setRefundDrafts({
                                  ...refundDrafts,
                                  [r.id]: { ...rDraft, amount: e.target.value },
                                })
                              }
                              className="w-20 rounded-lg border border-slate-300 px-2 py-1 font-mono"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                callAdminApi(
                                  `/api/admin/rides/${r.id}/refund`,
                                  { amount: Number(rDraft.amount), reason: rDraft.reason },
                                  `Approved & sent $${Number(rDraft.amount).toFixed(2)} refund right away to ${r.riderName}.`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 font-bold text-white hover:bg-red-700 cursor-pointer whitespace-nowrap"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Approve &amp; Send Now
                            </button>
                          </div>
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
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: DRIVERS, PASSWORDS, BLOCKS & DISCOUNTS (Jack Hardy ONLY)   */}
      {/* ================================================================= */}
      {tab === 'compliance' && canAccessCompliance && (
        <div className="space-y-6">
          {/* Quick Link to Dedicated Onboarding Portal Tab (Main Administrator Only) */}
          {canAccessOnboarding && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50/70 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                  <UserPlus className="h-4 w-4 text-blue-700" />
                  Driver Onboarding, License/Insurance Verification &amp; Expiring Doc Auto-Lock
                </h2>
                <p className="text-xs text-slate-600">
                  Add new drivers, enter &amp; verify License # / DOB / Expiration &amp; Insurance
                  Policy details, and manage 45/35/25/15/5-day reminders inside the dedicated
                  Onboarding Portal.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTab('onboarding')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
              >
                <FileCheck2 className="h-4 w-4" />
                Open Onboarding Portal
              </button>
            </div>
          )}

          {/* Driver & Admin Password Change / Reset Requests Queue (Equal Privilege for Mandi & Jack — Zero Visibility) */}
          <div className="rounded-2xl border border-amber-200 bg-white overflow-hidden">
            <div className="border-b border-amber-200 bg-amber-50/70 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-amber-950 flex items-center gap-2">
                  <KeyRound className="h-5 w-5 text-amber-700" />
                  Password Change / Reset Requests — Drivers &amp; Admins ({metrics.pendingPasswordResetsCount} Pending)
                </h2>
                <p className="text-xs text-amber-900">
                  Mandi Bonnette &amp; Jack Hardy share equal password reset privileges, and NO ONE
                  can see or be reminded of any password. All changes MUST first be requested on the
                  Driver or Admin login screen; drivers must also meet an Admin in person.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Account &amp; Role</th>
                    <th className="px-4 py-3 font-semibold">Login-Screen Request &amp; Time</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">
                      Set Masked Reset Password (Zero Visibility)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(state.passwordResetRequests || []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                        No Driver or Admin password reset requests right now. Requests must be
                        submitted from the Driver or Admin login screen first.
                      </td>
                    </tr>
                  ) : (
                    (state.passwordResetRequests || []).map((req) => {
                      const acctRole = req.accountRole || 'driver';
                      const isAdminReq = acctRole === 'admin' || acctRole === 'co_admin';
                      const draftPwd = resetPwdDrafts[req.id] || '';
                      const draftConfirm = resetConfirmDrafts[req.id] || '';
                      const inPersonOk = Boolean(resetInPersonChecked[req.id]);
                      const policy = validatePasswordStrength(draftPwd);
                      const canSubmit =
                        policy.valid &&
                        draftPwd === draftConfirm &&
                        (isAdminReq || inPersonOk);

                      return (
                        <tr key={req.id} className="hover:bg-slate-50 align-top">
                          <td className="px-4 py-3">
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <span>{req.driverName}</span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold uppercase ${
                                  isAdminReq
                                    ? 'bg-blue-100 text-blue-800'
                                    : 'bg-slate-200 text-slate-700'
                                }`}
                              >
                                {isAdminReq ? 'Admin' : 'Driver'}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {req.driverPhone}
                              {req.driverEmail ? ` · ${req.driverEmail}` : ''}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-slate-800">
                              {req.reason || 'Login-screen password reset requested'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {new Date(req.createdAt).toLocaleString()}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-bold uppercase">
                            {req.status === 'pending' ? (
                              <span className="text-amber-700">Pending Admin Reset</span>
                            ) : (
                              <div className="text-emerald-700">
                                Completed
                                <div className="text-[11px] font-normal normal-case text-slate-500">
                                  by {req.handledByAdminName}
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {req.status === 'pending' ? (
                              <div className="flex flex-col items-end gap-1.5">
                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <input
                                    type="password"
                                    autoComplete="new-password"
                                    value={draftPwd}
                                    onChange={(e) =>
                                      setResetPwdDrafts({
                                        ...resetPwdDrafts,
                                        [req.id]: e.target.value,
                                      })
                                    }
                                    placeholder="New reset password (masked)"
                                    className="w-44 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                                  />
                                  <input
                                    type="password"
                                    autoComplete="new-password"
                                    value={draftConfirm}
                                    onChange={(e) =>
                                      setResetConfirmDrafts({
                                        ...resetConfirmDrafts,
                                        [req.id]: e.target.value,
                                      })
                                    }
                                    placeholder="Confirm password"
                                    className="w-36 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                                  />
                                  <button
                                    type="button"
                                    disabled={!canSubmit}
                                    onClick={() =>
                                      handleFulfillResetRequest(
                                        req.id,
                                        req.driverId,
                                        req.driverName,
                                        acctRole
                                      )
                                    }
                                    className="rounded-lg bg-blue-700 px-3 py-1.5 font-bold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
                                  >
                                    Apply Masked Reset
                                  </button>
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
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                                    title="Authorize forgotten password reset — sets password to Driver247 and notifies user"
                                  >
                                    <KeyRound className="h-3.5 w-3.5" />
                                    Authorize Reset → Driver247
                                  </button>
                                </div>
                                {!isAdminReq && (
                                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-900 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={inPersonOk}
                                      onChange={(e) =>
                                        setResetInPersonChecked({
                                          ...resetInPersonChecked,
                                          [req.id]: e.target.checked,
                                        })
                                      }
                                    />
                                    Confirmed driver is present in person with {activeAdmin.name}
                                  </label>
                                )}
                                {draftPwd.length > 0 && !policy.valid && (
                                  <div className="text-[10px] font-semibold text-red-700">
                                    {policy.errors[0]}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">Handled</span>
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

          {/* Driver Cancellation Administrative Review Log (No Car Seat $50 Flat · 75/25 & Rider Arrival Cancel 50%) */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <ShieldAlert className="h-5 w-5 text-red-600" />
                  Cancellation Administrative Review Log (No Car Seat $50 Flat &amp; 50% Arrival Cancel)
                </h2>
                <p className="text-xs text-slate-500">
                  No Car Seat (attempted to enter vehicle without car seat): $50.00 flat fee
                  (75% Driver = $37.50 / 25% Company = $12.50) · Rider cancel: $7.50 (≤5 min) /
                  $10.00 (&gt;5 min) / 50% after arrival · Out-of-range No Show: $50 + pickup fee
                  (90/10; VIP $25.00 100% Driver)
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Reason &amp; Zone</th>
                    <th className="px-4 py-3 font-semibold">Rider / Address / Driver</th>
                    <th className="px-4 py-3 font-semibold text-right">Fee &amp; Split</th>
                    <th className="px-4 py-3 font-semibold">Review Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.cancellationLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        No cancellation logs recorded yet.
                      </td>
                    </tr>
                  ) : (
                    state.cancellationLogs.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-extrabold text-red-700 uppercase">
                            {c.reason === 'no_child_seat'
                              ? 'NO CAR SEAT — ATTEMPTED ENTRY'
                              : c.reason.replace(/_/g, ' ')}
                          </div>
                          {c.reason === 'no_child_seat' && (
                            <div className="text-[11px] font-bold text-red-800">
                              Attempted to enter vehicle without a car seat · $50.00 flat fee
                            </div>
                          )}
                          <div className="text-[11px] text-slate-500">
                            {c.reason === 'no_child_seat'
                              ? 'No Car Seat (75/25)'
                              : c.isOutOfRange
                                ? 'Out-of-Range (90/10)'
                                : 'In-Range (70/30)'}{' '}
                            · {c.paymentMethod.toUpperCase()}
                            {c.unpaidBlocked ? ' · AUTO-BLOCKED' : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">
                            Rider: {c.riderName} · Driver: {c.driverName || 'N/A'}
                          </div>
                          <div className="text-[11px] text-slate-500">{c.pickupAddress}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <div className="font-extrabold text-slate-900">
                            ${c.totalFee.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            Drv ${c.driverShare.toFixed(2)} / Co ${c.companyShare.toFixed(2)}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {c.reviewedAt ? (
                            <div className="text-emerald-700 font-bold">
                              Reviewed
                              <div className="text-[11px] font-normal text-slate-500">
                                {c.adminNotes}
                              </div>
                            </div>
                          ) : (
                            <span className="font-bold text-amber-700">Needs Admin Review</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {!c.reviewedAt && (
                            <div className="flex items-center justify-end gap-1.5">
                              <input
                                type="text"
                                value={reviewNotes[c.id] || ''}
                                onChange={(e) =>
                                  setReviewNotes({ ...reviewNotes, [c.id]: e.target.value })
                                }
                                placeholder="Review note..."
                                className="w-32 rounded-lg border border-slate-300 px-2 py-1 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  callAdminApi(
                                    `/api/admin/cancellations/${c.id}/review`,
                                    { notes: reviewNotes[c.id] || 'Verified & logged' },
                                    `Marked cancellation ${c.id} as reviewed.`
                                  )
                                }
                                className="rounded-lg bg-blue-700 px-2.5 py-1.5 font-bold text-white hover:bg-blue-800 cursor-pointer"
                              >
                                Mark Reviewed
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Blocked Riders & Blocked Pickup Addresses (Unpaid Balances / Banned Flags) */}
          <div className="rounded-2xl border border-red-200 bg-white overflow-hidden">
            <div className="border-b border-red-200 bg-red-50/70 px-5 py-4">
              <h2 className="text-base font-extrabold text-red-950 flex items-center gap-2">
                <Lock className="h-5 w-5 text-red-700" />
                Blocked Riders &amp; Blocked Pickup Addresses (Admin-Only Clearance)
              </h2>
              <p className="text-xs text-red-900">
                No rides can be ordered by a blocked rider OR from a blocked pickup address until an
                Admin marks the balance PAID and unblocks it.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Blocked Address</th>
                    <th className="px-4 py-3 font-semibold">Rider &amp; Reason</th>
                    <th className="px-4 py-3 font-semibold text-right">Balance Owed</th>
                    <th className="px-4 py-3 font-semibold text-right">Admin Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeBlocks.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                        No active blocked addresses or unpaid rider balances.
                      </td>
                    </tr>
                  ) : (
                    activeBlocks.map((b) => (
                      <tr key={b.id} className="hover:bg-red-50/30">
                        <td className="px-4 py-3 font-bold text-slate-900">{b.address}</td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">
                            {b.riderName || 'Unknown Rider'}{' '}
                            {b.isBannedCustomer && (
                              <span className="text-red-700 font-extrabold">· BANNED CUSTOMER</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600">{b.reason}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-extrabold text-red-700 tabular-nums">
                          ${b.balanceOwed.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              callAdminApi(
                                `/api/admin/blocks/${b.id}/unblock`,
                                {},
                                `Marked balance PAID and unblocked ${b.address} & rider account!`
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                          >
                            <Unlock className="h-3.5 w-3.5" />
                            Mark Paid &amp; Unblock
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2-Column Row: Driver Compliance & 4-Option Status + Verified Riders Directory */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Driver Compliance, Admin-Only Retained Docs & 4-Option Employment Status Dropdown */}
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-5 py-4">
                <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                  <FileCheck2 className="h-4 w-4 text-blue-700" />
                  Sub-Contractor Drivers — Compliance &amp; 4-Option Status (Admin System Only)
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Retained ONLY in Admin system: Driver&apos;s License #, Auto Insurance &amp;
                  Vehicle Registration. Drivers are independent sub-contractors (no benefits).
                </p>
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {state.drivers.map((d) => {
                  const currentEmpStatus: DriverEmploymentStatus = d.employmentStatus || 'new_hire';
                  const selectedEmpStatus = statusDrafts[d.userId] || currentEmpStatus;
                  const legalReasonVal = statusReasonDrafts[d.userId] || '';
                  return (
                    <div
                      key={d.userId}
                      className={`p-4 space-y-3 ${d.blockedFromAllApps ? 'bg-red-50/40' : ''}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-0.5">
                          <div className="font-bold text-slate-900 flex flex-wrap items-center gap-1.5">
                            <span>{d.name}</span>
                            <span
                              className={
                                d.blockedFromAllApps
                                  ? 'text-red-700 font-extrabold'
                                  : d.isApproved
                                    ? 'text-emerald-700 font-bold'
                                    : 'text-amber-700 font-bold'
                              }
                            >
                              ·{' '}
                              {d.blockedFromAllApps
                                ? 'TERMINATED — BLOCKED FROM ALL APPS'
                                : EMPLOYMENT_STATUS_LABELS[currentEmpStatus]}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {d.email} · {d.phone}
                          </div>
                          <div className="text-[11px] text-slate-700">
                            <span className="font-bold text-blue-800">Admin-Only Records:</span>{' '}
                            DL #: <strong className="font-mono">{d.driverLicenseNumber || 'On File'}</strong> (
                            {d.licenseDocStatus} · exp {d.licenseExpiry || '—'}) · Ins:{' '}
                            <strong>{d.insuranceDocStatus}</strong> ({d.insuranceExpiry || '—'}) ·
                            Reg: <strong>{d.registrationDocStatus}</strong> ({d.registrationExpiry || '—'})
                          </div>
                          {d.employmentStatusReason && (
                            <div className="text-[11px] text-slate-600">
                              Last Legal Reason: <strong>{d.employmentStatusReason}</strong>
                              {d.employmentStatusUpdatedBy ? ` (${d.employmentStatusUpdatedBy})` : ''}
                            </div>
                          )}
                          <div className="text-[11px] font-semibold">
                            {d.mustChangePassword ? (
                              <span className="text-amber-700">
                                First-Login / Reset Password Active (Must Set Personal Password)
                              </span>
                            ) : (
                              <span className="text-emerald-700">
                                Personal Password Active (Hidden — Request on Driver Login Screen to
                                Reset)
                              </span>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            callAdminApi(
                              `/api/admin/drivers/${d.userId}/approval`,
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
                      </div>

                      {/* 4-Option Driver Employment Status Dropdown + Mandatory Legal Reason */}
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={selectedEmpStatus}
                            onChange={(e) =>
                              setStatusDrafts({
                                ...statusDrafts,
                                [d.userId]: e.target.value as DriverEmploymentStatus,
                              })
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
                              setStatusReasonDrafts({
                                ...statusReasonDrafts,
                                [d.userId]: e.target.value,
                              })
                            }
                            placeholder="Mandatory legal reason for status / access change..."
                            className="flex-1 min-w-[180px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            disabled={legalReasonVal.trim().length < 3}
                            onClick={() =>
                              handleUpdateDriverStatus(d.userId, d.name, currentEmpStatus)
                            }
                            className="rounded-lg bg-slate-900 px-3 py-1.5 font-bold text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                          >
                            Save Status
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Rider Backend Profiles — Admin-Only VIP Check Mark & Privileged Editor */}
            <AdminRiderProfilesPanel
              riders={riders}
              blockedAddresses={state.blockedAddresses}
              authToken={authToken}
              activeAdminId={activeAdmin.id}
              onNotice={(msg) => setNotice(msg)}
              onError={(msg) => setErrorMsg(msg)}
              onRefresh={onRefresh}
              callAdminApi={callAdminApi}
            />
          </div>

          {/* Admin-Only Employee Referral Tracking Analytics (Req 57) */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                <Users className="h-4 w-4 text-blue-700" />
                Employee Referral Tracking (Visible to Admins Only)
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">New Account</th>
                    <th className="px-4 py-2.5 font-semibold">Role</th>
                    <th className="px-4 py-2.5 font-semibold">Referred By</th>
                    <th className="px-4 py-2.5 font-semibold">Employee Credit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {referredAccounts.map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-2.5 font-bold text-slate-900">{u.name}</td>
                      <td className="px-4 py-2.5 uppercase text-slate-600">{u.role}</td>
                      <td className="px-4 py-2.5 text-slate-700">{u.referredByName || '—'}</td>
                      <td className="px-4 py-2.5 font-bold text-blue-700">
                        {u.referredByEmployee || 'Non-Employee'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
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
                  Admin Activity Log — Shared Audit Trail (Mandi Bonnette &amp; Jack Hardy)
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Every ride refund, fare adjustment, driver queue override, employment status
                  change, onboarding document verification, guest checkout decision, discount
                  toggle, and password reset fulfillment is automatically recorded here with full
                  attribution. Passwords and session tokens are never stored in logs.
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

            {/* Activity Breakdown KPI Strip */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-slate-500">Total Audit Entries</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-slate-900 tabular-nums">
                  {activityStats.total}
                </div>
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-blue-800">Mandi Bonnette</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-blue-900 tabular-nums">
                  {activityStats.mandiCount}
                </div>
              </div>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-indigo-800">Jack Hardy</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-indigo-900 tabular-nums">
                  {activityStats.jackCount}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-emerald-800">Refunds &amp; Billing</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-emerald-900 tabular-nums">
                  {activityStats.refundBillingCount}
                </div>
              </div>
              <div className="rounded-xl border border-sky-200 bg-sky-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-sky-800">Queue Overrides</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-sky-900 tabular-nums">
                  {activityStats.queueOverrideCount}
                </div>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-3.5 py-3">
                <div className="text-[11px] font-semibold text-amber-900">Status Changes</div>
                <div className="mt-0.5 font-mono text-xl font-extrabold text-amber-900 tabular-nums">
                  {activityStats.statusChangesCount}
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
                  <option value="all">All Supervisors (Jack &amp; Mandi)</option>
                  <option value="admin-2">Jack Hardy (Supervisor)</option>
                  <option value="admin-1">Mandi Bonnette (Supervisor)</option>
                </select>
              </div>

              <div className="md:col-span-3">
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Filter by Operation Type
                </label>
                <select
                  value={activityCategoryFilter}
                  onChange={(e) =>
                    setActivityCategoryFilter(e.target.value as 'all' | AdminActivityCategory)
                  }
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                >
                  <option value="all">All Categories</option>
                  <option value="refund_billing">Refunds &amp; Billing</option>
                  <option value="queue_override">Queue Overrides</option>
                  <option value="driver_status">Driver Status Changes</option>
                  <option value="onboarding_docs">Onboarding &amp; Documents</option>
                  <option value="guest_approval">Guest Ride Approvals</option>
                  <option value="blocks_discounts">Blocks &amp; 20% Discounts</option>
                  <option value="security_auth">Security &amp; Password Resets</option>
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
      {/* TAB 5: SUPERVISOR CHAT (Jack Hardy & Mandi Bonnette ONLY)         */}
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
          onGuestDecision={handleGuestDecision}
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
          onQuickRefund={async (rideId, amount, reason) => {
            await callAdminApi(
              `/api/admin/rides/${rideId}/refund`,
              { amount, reason },
              `Issued $${amount.toFixed(2)} refund on ${rideId}.`
            );
          }}
          onGenerateTempPasswordForThread={
            canAccessSupervisorChat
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
      {/* TAB: TRANSACTIONS (90-Day History + Main Admin 12-Month Archive)  */}
      {/* ================================================================= */}
      {tab === 'transactions' && (
        <AdminTransactionsPanel
          authToken={authToken}
          isMainAdmin={isMainAdmin}
          range={isMainAdmin ? transactionRange : '90d'}
          onChangeRange={(nextRange) =>
            setTransactionRange(isMainAdmin ? nextRange : '90d')
          }
          onRefundIssued={onRefresh}
        />
      )}

      {/* ================================================================= */}
      {/* TAB: LAUNCH READINESS & GO-LIVE CENTER (Main Admin Only)          */}
      {/* ================================================================= */}
      {tab === 'launch' && canAccessLaunch && (
        <AdminLaunchReadinessPanel
          authToken={authToken}
          onRefresh={onRefresh}
          onJumpToReconciliation={() => setTab('reconciliation')}
          onJumpToOnboarding={() => setTab('onboarding')}
          onJumpToCompliance={() => setTab('compliance')}
        />
      )}
    </div>
  );
};
