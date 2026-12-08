import React, { useEffect, useMemo, useState } from 'react';
import { getSessionRequestHeaders } from '../utils/sessionHeaders';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HelpCircle,
  KeyRound,
  Lock,
  LogOut,
  Phone,
  Shield,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { auth as firebaseAuth, googleProvider } from '../firebase';
import { validatePasswordStrength } from '../shared/passwordPolicy';
import {
  DuplicateSetupWarningBox,
  type SupportAccountContext,
} from './DuplicateSetupWarningBox';

export interface AdminAuthSession {
  token: string;
  adminId: string;
  adminName: string;
  role: 'admin' | 'co_admin';
  mustChangePassword: boolean;
  requiresModeSelection?: boolean;
}

interface VerifiedAdminProfile {
  name: string;
  phone: string;
  email: string;
  role: 'admin' | 'co_admin';
  adminTitle: string;
  isAlsoDriver: boolean;
}

interface AdminAuthGateProps {
  auth: AdminAuthSession | null;
  onAuthenticated: (session: AdminAuthSession) => void;
  onPasswordChanged: () => void;
  onSignOut: () => void;
}

export const AdminAuthGate: React.FC<AdminAuthGateProps> = ({
  auth,
  onAuthenticated,
  onPasswordChanged,
  onSignOut,
}) => {
  const [statusLoading, setStatusLoading] = useState(true);
  const [mandiPasswordSet, setMandiPasswordSet] = useState(true);
  const [jackPasswordSet, setJackPasswordSet] = useState(true);
  const [mode, setMode] = useState<'login' | 'setup'>('login');

  // Sign-in state
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');

  // Two-step First-Time Log In & Set Up Password state (same exact protocol as Drivers)
  const [setupPhone, setSetupPhone] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [verifiedProfile, setVerifiedProfile] = useState<VerifiedAdminProfile | null>(null);
  const [infoConfirmed, setInfoConfirmed] = useState(false);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');

  // Giant Flashing Red Box Warning state
  const [duplicateWarning, setDuplicateWarning] = useState<{
    message: string;
    supportAccount: SupportAccountContext | null;
    attemptedPhone: string;
  } | null>(null);

  // Mandatory login-screen password reset request state
  const [showResetRequest, setShowResetRequest] = useState(false);
  const [resetPhone, setResetPhone] = useState('');
  const [resetReason, setResetReason] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);

  // Forced immediate personal password change state
  const [currentTempPwd, setCurrentTempPwd] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/admin-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const mSet = Boolean(data.mandiPasswordSet);
        const jSet = Boolean(data.jackPasswordSet);
        setMandiPasswordSet(mSet);
        setJackPasswordSet(jSet);
        if (!mSet && !jSet) {
          setMode('setup');
        }
      })
      .catch(() => {
        // Default to standard login form
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const setupStrength = useMemo(
    () => validatePasswordStrength(setupPassword),
    [setupPassword]
  );
  const setupMatch = setupPassword.length > 0 && setupPassword === setupConfirm;

  const changeStrength = useMemo(
    () => validatePasswordStrength(newPassword),
    [newPassword]
  );
  const changeMatch = newPassword.length > 0 && newPassword === confirmPassword;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!phone.trim() || !password) {
      setErrorMsg('Enter your Admin telephone number and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/admin-login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ phone: phone.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Invalid Admin telephone number or password.');
        if (data.needsInitialSetup) {
          setSetupPhone(phone.trim());
        }
        return;
      }
      if (data.mustChangePassword) {
        setCurrentTempPwd(password);
      }
      setPassword('');
      onAuthenticated({
        token: data.token,
        adminId: data.adminId,
        adminName: data.adminName,
        role: data.role,
        mustChangePassword: Boolean(data.mustChangePassword),
        requiresModeSelection: Boolean(data.requiresModeSelection),
      });
    } catch {
      setErrorMsg('Network error while signing in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMainAdminGoogleAuth = async (resetPassword: boolean) => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setGoogleBusy(true);
    try {
      let currentUser = firebaseAuth.currentUser;
      if (!currentUser || currentUser.email?.toLowerCase() !== 'jshardy72@outlook.com') {
        const cred = await signInWithPopup(firebaseAuth, googleProvider);
        currentUser = cred.user;
      }
      const idToken = await currentUser.getIdToken(true);
      const res = await fetch('/api/auth/admin-google-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, resetPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(
          data.error ||
            'Main Admin Google Sign-In requires signing in with jshardy72@outlook.com.'
        );
        return;
      }
      if (resetPassword && data.passwordCleared) {
        setJackPasswordSet(false);
        setMode('setup');
        setSetupPhone(String(data.phone || '614-512-4390'));
        setVerifiedProfile(null);
        setInfoConfirmed(false);
        setShowResetRequest(false);
        setNoticeMsg(
          'Main Admin password reset verified via Google! Click "First-Time Log In & Verify Information" below to set your new 8–16 character password.'
        );
        return;
      }
      onAuthenticated({
        token: data.token,
        adminId: data.adminId,
        adminName: data.adminName,
        role: data.role,
        mustChangePassword: false,
        requiresModeSelection: Boolean(data.requiresModeSelection),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setErrorMsg(
        msg.includes('popup-closed')
          ? 'Google sign-in popup was closed before completing verification.'
          : 'Unable to complete Main Admin Google sign-in. Please try again.'
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleFirstTimeLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!setupPhone.trim()) {
      setErrorMsg('Enter your authorized Admin telephone number.');
      return;
    }
    setLookupLoading(true);
    try {
      const res = await fetch('/api/auth/admin-first-time-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: setupPhone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.alreadySetUp || data.warningMessage) {
          setDuplicateWarning({
            message: data.warningMessage || 'WARNING: CALL MANDY OR JACK ASAP',
            supportAccount: data.supportAccount || null,
            attemptedPhone: setupPhone.trim(),
          });
          return;
        }
        setErrorMsg(data.error || 'Unable to locate your Admin profile.');
        return;
      }
      setVerifiedProfile(data.profile);
      setInfoConfirmed(false);
    } catch {
      setErrorMsg('Network error looking up your Admin profile.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleInitialSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!verifiedProfile) {
      setErrorMsg('Verify your Admin telephone number and profile information first.');
      return;
    }
    if (!infoConfirmed) {
      setErrorMsg('Please confirm that your Admin information above is correct before continuing.');
      return;
    }
    if (!setupStrength.valid) {
      setErrorMsg(setupStrength.errors.join(' '));
      return;
    }
    if (!setupMatch) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/admin-initial-setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: setupPhone.trim(), password: setupPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.alreadySetUp || data.warningMessage) {
          setSetupPassword('');
          setSetupConfirm('');
          setDuplicateWarning({
            message: data.warningMessage || 'WARNING: CALL MANDY OR JACK ASAP',
            supportAccount: data.supportAccount || null,
            attemptedPhone: setupPhone.trim(),
          });
          return;
        }
        setErrorMsg(data.error || 'Could not initialize Admin password.');
        return;
      }
      setSetupPassword('');
      setSetupConfirm('');
      onAuthenticated({
        token: data.token,
        adminId: data.adminId,
        adminName: data.adminName,
        role: data.role,
        mustChangePassword: false,
        requiresModeSelection: Boolean(data.requiresModeSelection),
      });
    } catch {
      setErrorMsg('Network error during Admin setup. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestAdminReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!resetPhone.trim()) {
      setErrorMsg('Enter your Admin telephone number to request a password change.');
      return;
    }
    setResetSubmitting(true);
    try {
      const res = await fetch('/api/auth/admin-request-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: resetPhone.trim(),
          reason: resetReason.trim() || 'Admin requested password change from Admin login screen',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not submit Admin password change request.');
      } else {
        setNoticeMsg(
          data.message ||
            'Admin password change request submitted. Either Mandi Bonnette or Jack Hardy can complete the reset in the Admin App.'
        );
        setResetReason('');
        setShowResetRequest(false);
      }
    } catch {
      setErrorMsg('Network error submitting Admin password reset request.');
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleForceChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auth) return;
    setErrorMsg(null);

    if (!currentTempPwd) {
      setErrorMsg('Enter the temporary password issued for your reset.');
      return;
    }
    if (!changeStrength.valid) {
      setErrorMsg(changeStrength.errors.join(' '));
      return;
    }
    if (!changeMatch) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    if (currentTempPwd === newPassword) {
      setErrorMsg('New password must be different from your temporary password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/admin-change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${auth.token}`,
        },
        body: JSON.stringify({
          currentPassword: currentTempPwd,
          newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not update Admin password.');
        return;
      }
      setCurrentTempPwd('');
      setNewPassword('');
      setConfirmPassword('');
      onPasswordChanged();
    } catch {
      setErrorMsg('Network error updating Admin password.');
    } finally {
      setSubmitting(false);
    }
  };

  // =========================================================================
  // VIEW 2: MANDATORY IMMEDIATE PERSONAL PASSWORD CHANGE (After Reset)
  // =========================================================================
  if (auth && auth.mustChangePassword) {
    return (
      <div className="mx-auto max-w-lg py-4">
        <div className="rounded-3xl border-2 border-blue-700 bg-white p-6 sm:p-8 shadow-sm space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <img
                src="/assets/aistudio/24.7.design_365311a0.jpg"
                alt="24/7 Rides — The RideShare that cares"
                className="h-14 w-14 rounded-2xl object-cover object-center border border-slate-200 bg-white"
              />
              <div>
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-700">
                  Admin Password Change Required
                </div>
                <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
                  Set Your Private Admin Password
                </h1>
                <p className="text-xs text-slate-600">
                  Signed in as <strong>{auth.adminName}</strong>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>

          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 flex items-start gap-2.5">
            <KeyRound className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              Choose your own private password right now (8 to 16 characters). Neither Mandi
              Bonnette nor Jack Hardy can view each other&apos;s personal passwords.
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleForceChangePassword} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Temporary Reset Password
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={currentTempPwd}
                onChange={(e) => setCurrentTempPwd(e.target.value)}
                placeholder="Enter temporary reset password"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                New Private Admin Password (8 to 16 Characters)
              </label>
              <input
                type="password"
                required
                minLength={8}
                maxLength={16}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="8 to 16 chars, A-Z, a-z, 0-9"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                maxLength={16}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !changeStrength.valid || !changeMatch}
              className="w-full min-h-[46px] rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
            >
              {submitting ? 'Saving Private Password...' : 'Save Private Password & Enter Admin App'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const anyUnset = !mandiPasswordSet || !jackPasswordSet;

  return (
    <div className="mx-auto max-w-lg py-4">
      {duplicateWarning && (
        <DuplicateSetupWarningBox
          warningMessage={duplicateWarning.message}
          supportAccount={duplicateWarning.supportAccount}
          attemptedPhone={duplicateWarning.attemptedPhone}
          onClose={() => setDuplicateWarning(null)}
          onProceedToSignInWithTempPassword={(tel) => {
            setDuplicateWarning(null);
            setMode('login');
            setPhone(tel);
            setPassword('');
            setNoticeMsg(
              'Enter your Admin telephone number and the one-time temporary password from Mandi or Jack to sign in and set a new private password.'
            );
          }}
        />
      )}

      <div className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
        <div className="flex items-center gap-3.5">
          <img
            src="/assets/aistudio/24.7.design_365311a0.jpg"
            alt="24/7 Rides — The RideShare that cares"
            className="h-16 w-16 rounded-2xl object-cover object-center border border-slate-200 bg-white"
          />
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-blue-700">
              24/7 Rides · Authorized Administration
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
              Admin App Sign-In
            </h1>
            <p className="text-xs text-slate-600">
              Jack Hardy (Supervisor), Mandi Bonnette (Supervisor) &amp; Onboarded Admins
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-4 text-xs text-blue-950 flex items-start gap-2.5">
          <Shield className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-extrabold">
              Telephone + Password Sign-In · Main Admin Dual-Mode Access
            </div>
            <p className="text-blue-900/90 leading-relaxed">
              Admins sign in with their <strong>telephone number</strong> and an{' '}
              <strong>8–16 character password</strong>. Main Admin <strong>Jack Hardy</strong> may
              run <strong>Supervisor Chat and Driver at the same time</strong> (both must be
              selected after log in). All other Admins with a Driver account may only be logged into
              one account at a time.
            </p>
          </div>
        </div>

        {!statusLoading && (
          <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg(null);
              }}
              className={`flex-1 rounded-lg py-2 font-bold cursor-pointer ${
                mode === 'login' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              Admin Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('setup');
                setErrorMsg(null);
                setVerifiedProfile(null);
                setInfoConfirmed(false);
                if (!setupPhone && phone) setSetupPhone(phone);
              }}
              className={`flex-1 rounded-lg py-2 font-bold cursor-pointer ${
                mode === 'setup' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              First-Time Log In &amp; Set Up Password
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {errorMsg}
          </div>
        )}
        {noticeMsg && (
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {noticeMsg}
          </div>
        )}

        {statusLoading ? (
          <div className="h-36 animate-pulse rounded-2xl bg-slate-100" />
        ) : mode === 'setup' ? (
          !verifiedProfile ? (
            <form onSubmit={handleFirstTimeLookup} className="space-y-4">
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start gap-2">
                <KeyRound className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>Step 1 of 2 — Verify Your Admin Information:</strong> Enter your authorized
                  Admin telephone number on file
                  {anyUnset
                    ? !mandiPasswordSet && !jackPasswordSet
                      ? ' (Mandi Bonnette, Jack Hardy, or newly onboarded Admin)'
                      : !mandiPasswordSet
                        ? ' (Mandi Bonnette or newly onboarded Admin)'
                        : ' (Jack Hardy or newly onboarded Admin)'
                    : ' (newly onboarded Admin account)'}{' '}
                  to confirm your details and set your 8–16 character password.
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Authorized Admin Telephone Number
                </label>
                <div className="relative">
                  <Phone className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    autoComplete="tel"
                    value={setupPhone}
                    onChange={(e) => setSetupPhone(e.target.value)}
                    placeholder="e.g. 6145124390 (no dashes needed)"
                    className="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={lookupLoading}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <UserCheck className="h-4 w-4" />
                {lookupLoading
                  ? 'Looking Up Admin Profile...'
                  : 'First-Time Log In & Verify Information'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleInitialSetup} className="space-y-4">
              <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-extrabold text-emerald-950 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                    Step 2 of 2 — Confirm Your Admin Information
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setVerifiedProfile(null);
                      setInfoConfirmed(false);
                    }}
                    className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                  >
                    Change Phone
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-emerald-200 bg-white p-3 text-slate-800">
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Full Name</div>
                    <div className="font-extrabold text-slate-900">{verifiedProfile.name}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Role / Title</div>
                    <div className="font-bold text-blue-800">{verifiedProfile.adminTitle}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Telephone</div>
                    <div className="font-mono font-bold text-slate-900">{verifiedProfile.phone}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Email</div>
                    <div className="font-semibold text-slate-800 truncate">{verifiedProfile.email}</div>
                  </div>
                  {verifiedProfile.isAlsoDriver && (
                    <div className="sm:col-span-2 text-[11px] font-bold text-amber-800 bg-amber-50 rounded-lg px-2.5 py-1.5 border border-amber-200">
                      Dual Account: You also have a Driver profile (may only be signed into one at a
                      time).
                    </div>
                  )}
                </div>

                <label className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-white p-2.5 text-xs font-extrabold text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={infoConfirmed}
                    onChange={(e) => setInfoConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-700"
                  />
                  <span>
                    I verify that my Admin name, telephone number, and role information above are
                    correct.
                  </span>
                </label>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Create Private Admin Password (8 to 16 Characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={16}
                  autoComplete="new-password"
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  placeholder="8 to 16 chars (A-Z, a-z, 0-9)"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Confirm Private Admin Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={16}
                  autoComplete="new-password"
                  value={setupConfirm}
                  onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between font-bold text-slate-800">
                  <span>Password Requirements (8–16 chars · Same as Drivers)</span>
                  <span
                    className={
                      setupStrength.strengthLabel === 'Strong'
                        ? 'text-emerald-700'
                        : setupStrength.strengthLabel === 'Good'
                          ? 'text-blue-700'
                          : 'text-amber-700'
                    }
                  >
                    {setupStrength.strengthLabel} ({setupPassword.length}/16)
                  </span>
                </div>
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {[
                    {
                      ok: setupStrength.minLength && setupStrength.maxLength,
                      label: '8 to 16 characters (Required)',
                    },
                    { ok: setupStrength.hasUpper, label: 'Uppercase A–Z (Required)' },
                    { ok: setupStrength.hasLower, label: 'Lowercase a–z (Required)' },
                    { ok: setupStrength.hasNumber, label: 'Number 0–9 (Required)' },
                    { ok: setupStrength.hasSpecial, label: 'Special char (Encouraged)' },
                    { ok: setupMatch, label: 'Passwords match' },
                  ].map((rule) => (
                    <li
                      key={rule.label}
                      className={`flex items-center gap-1.5 font-semibold ${
                        rule.ok ? 'text-emerald-700' : 'text-slate-600'
                      }`}
                    >
                      <CheckCircle2
                        className={`h-3.5 w-3.5 shrink-0 ${
                          rule.ok ? 'text-emerald-600' : 'text-slate-300'
                        }`}
                      />
                      {rule.label}
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="submit"
                disabled={submitting || !infoConfirmed || !setupStrength.valid || !setupMatch}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
              >
                <ShieldCheck className="h-4 w-4" />
                {submitting
                  ? 'Setting Up Admin Account...'
                  : 'Confirm Info, Set Password & Sign In'}
              </button>
            </form>
          )
        ) : (
          <>
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Admin Telephone Number
                </label>
                <div className="relative">
                  <Phone className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    autoComplete="username"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="e.g. 6145124390 (no dashes needed)"
                    className="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your 8–16 character Admin password"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Lock className="h-4 w-4" />
                {submitting ? 'Verifying Admin Credentials...' : 'Sign In to Admin App'}
              </button>
            </form>

            {/* Main Admin Jack Verified Google Sign-In & Password Recovery */}
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2.5 text-xs">
              <div className="font-extrabold text-emerald-950 flex items-center gap-1.5">
                <Cloud className="h-4 w-4 text-emerald-700" />
                Main Admin (Jack Hardy) — Google Verified Sign-In &amp; Cloud Restore
              </div>
              <p className="text-emerald-900/90 leading-relaxed">
                Sign straight in with <strong>jshardy72@outlook.com</strong> (also automatically
                restores all saved Admins, Drivers &amp; Riders from Permanent Cloud Backup), or
                reset Jack&apos;s phone password anytime.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => void handleMainAdminGoogleAuth(false)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {googleBusy ? 'Verifying Google...' : 'Sign In as Jack (Google Verified)'}
                </button>
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => void handleMainAdminGoogleAuth(true)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-400 bg-white px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Reset Jack&apos;s Password (via Google)
                </button>
              </div>
            </div>

            {/* Mandatory Login-Screen Admin Password Change Request */}
            <div className="border-t border-slate-200 pt-4 space-y-3">
              <button
                type="button"
                onClick={() => {
                  setShowResetRequest(!showResetRequest);
                  if (!resetPhone && phone) setResetPhone(phone);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                <HelpCircle className="h-4 w-4" />
                {showResetRequest
                  ? 'Hide Admin Password Change Request'
                  : 'Request Admin Password Change / Reset'}
              </button>

              {showResetRequest && (
                <form
                  onSubmit={handleRequestAdminReset}
                  className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs"
                >
                  <div className="font-bold text-slate-900">
                    Request Admin Password Change (Required Before Reset)
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    Submit your Admin telephone number here. Both Mandi Bonnette and Jack Hardy have
                    equal reset privileges inside the Admin App, and neither can see the
                    other&apos;s personal password.
                  </p>
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    value={resetPhone}
                    onChange={(e) => setResetPhone(e.target.value)}
                    placeholder="e.g. 6145124390 (no dashes needed)"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                  <input
                    type="text"
                    value={resetReason}
                    onChange={(e) => setResetReason(e.target.value)}
                    placeholder="Reason for password change request"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={resetSubmitting}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {resetSubmitting ? 'Submitting Request...' : 'Submit Admin Reset Request'}
                  </button>
                </form>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
