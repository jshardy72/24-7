import React, { useMemo, useState } from 'react';
import { getSessionRequestHeaders } from '../utils/sessionHeaders';
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  HelpCircle,
  KeyRound,
  Lock,
  LogOut,
  Phone,
  ShieldCheck,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { validatePasswordStrength } from '../shared/passwordPolicy';
import {
  DuplicateSetupWarningBox,
  type SupportAccountContext,
} from './DuplicateSetupWarningBox';

export interface DriverAuthSession {
  token: string;
  driverId: string;
  driverName: string;
  mustChangePassword: boolean;
}

interface VerifiedDriverProfile {
  name: string;
  phone: string;
  email: string;
  vehicleYear: number;
  vehicleColor: string;
  vehicleMake: string;
  vehicleModel: string;
  licensePlate: string;
  isAdminDriver?: boolean;
}

interface DriverAuthGateProps {
  auth: DriverAuthSession | null;
  companyContact: string;
  onAuthenticated: (session: DriverAuthSession) => void;
  onPasswordChanged: () => void;
  onSignOut: () => void;
  onRefreshState: () => Promise<void>;
}

export const DriverAuthGate: React.FC<DriverAuthGateProps> = ({
  auth,
  companyContact,
  onAuthenticated,
  onPasswordChanged,
  onSignOut,
  onRefreshState,
}) => {
  const [mode, setMode] = useState<'login' | 'setup'>('login');

  // Login form state (Telephone Number on file as username; strictly masked password)
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Two-step First-Time Log In & Set Up Password state
  const [setupPhone, setSetupPhone] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [verifiedProfile, setVerifiedProfile] = useState<VerifiedDriverProfile | null>(null);
  const [infoConfirmed, setInfoConfirmed] = useState(false);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');

  // Giant Flashing Red Box Warning state
  const [duplicateWarning, setDuplicateWarning] = useState<{
    message: string;
    supportAccount: SupportAccountContext | null;
    attemptedPhone: string;
  } | null>(null);

  // Mandatory login-screen password change request state
  const [showResetRequest, setShowResetRequest] = useState(false);
  const [resetPhone, setResetPhone] = useState('');
  const [resetReason, setResetReason] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);

  // Mandatory temporary password change state
  const [currentTempPwd, setCurrentTempPwd] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const setupStrength = useMemo(() => validatePasswordStrength(setupPassword), [setupPassword]);
  const setupMatch = setupPassword.length > 0 && setupPassword === setupConfirm;

  const strength = useMemo(() => validatePasswordStrength(newPassword), [newPassword]);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!phone.trim() || !password) {
      setErrorMsg('Enter your telephone number on file and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/driver-login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getSessionRequestHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ phone: phone.trim(), identifier: phone.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Unable to sign in.');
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
        driverId: data.driverId,
        driverName: data.driverName,
        mustChangePassword: Boolean(data.mustChangePassword),
      });
      await onRefreshState();
    } catch {
      setErrorMsg('Network error while signing in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFirstTimeLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!setupPhone.trim()) {
      setErrorMsg('Enter the telephone number your Admin entered during onboarding.');
      return;
    }
    setLookupLoading(true);
    try {
      const res = await fetch('/api/auth/driver-first-time-lookup', {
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
        setErrorMsg(data.error || 'Unable to locate your driver profile.');
        return;
      }
      setVerifiedProfile(data.profile);
      setInfoConfirmed(false);
    } catch {
      setErrorMsg('Network error looking up your driver profile.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleFirstTimeSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!verifiedProfile) {
      setErrorMsg('Verify your telephone number and profile information first.');
      return;
    }
    if (!infoConfirmed) {
      setErrorMsg('Please confirm that your driver information above is correct before continuing.');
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
      const res = await fetch('/api/auth/driver-initial-setup', {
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
        setErrorMsg(data.error || 'Could not set up first-time password.');
        return;
      }

      setSetupPassword('');
      setSetupConfirm('');
      onAuthenticated({
        token: data.token,
        driverId: data.driverId,
        driverName: data.driverName,
        mustChangePassword: false,
      });
      await onRefreshState();
    } catch {
      setErrorMsg('Network error during first-time setup. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestAdminReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!resetPhone.trim()) {
      setErrorMsg('Enter your registered telephone number to request a password change.');
      return;
    }
    setResetSubmitting(true);
    try {
      const res = await fetch('/api/auth/driver-request-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: resetPhone.trim(),
          identifier: resetPhone.trim(),
          reason: resetReason.trim() || 'Driver requested password change from Driver login screen',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not submit password reset request.');
      } else {
        setNoticeMsg(
          data.message ||
            'Password change request submitted. Contact Mandi Bonnette or Jack Hardy to receive a one-time temporary password.'
        );
        setResetReason('');
        setShowResetRequest(false);
        await onRefreshState();
      }
    } catch {
      setErrorMsg('Network error submitting password reset request.');
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleForceChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auth) return;
    setErrorMsg(null);

    if (!currentTempPwd) {
      setErrorMsg('Enter your temporary password from Mandi or Jack.');
      return;
    }
    if (!strength.valid) {
      setErrorMsg(strength.errors.join(' '));
      return;
    }
    if (!passwordsMatch) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    if (currentTempPwd === newPassword) {
      setErrorMsg('Your new password must be different from your temporary password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/driver-change-password', {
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
        setErrorMsg(data.error || 'Could not update password.');
        return;
      }

      setCurrentTempPwd('');
      setNewPassword('');
      setConfirmPassword('');
      onPasswordChanged();
      await onRefreshState();
    } catch {
      setErrorMsg('Network error updating password. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // =========================================================================
  // VIEW 2: MANDATORY IMMEDIATE PASSWORD CHANGE (After Temp Password Issued)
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
                  Action Required Before Proceeding
                </div>
                <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
                  Change Temporary Password Immediately
                </h1>
                <p className="text-xs text-slate-600">
                  Signed in as <strong>{auth.driverName}</strong>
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

          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs font-medium text-amber-950 flex items-start gap-2.5">
            <KeyRound className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              You signed in with a one-time temporary password from Mandi or Jack. Create your own
              private password right now (8 to 16 characters) before entering the Driver App.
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
                Temporary Password
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={currentTempPwd}
                onChange={(e) => setCurrentTempPwd(e.target.value)}
                placeholder="Enter temporary password"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                New Personal Password (8 to 16 Characters)
              </label>
              <input
                type="password"
                required
                minLength={8}
                maxLength={16}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="8 to 16 chars with A-Z, a-z, 0-9"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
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
                placeholder="Re-enter your new password"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-800">Password Requirements (8–16 chars)</span>
                <span
                  className={`font-extrabold uppercase ${
                    strength.strengthLabel === 'Strong'
                      ? 'text-emerald-700'
                      : strength.strengthLabel === 'Good'
                        ? 'text-blue-700'
                        : 'text-amber-700'
                  }`}
                >
                  Strength: {strength.strengthLabel}
                </span>
              </div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                {[
                  {
                    ok: strength.minLength && strength.maxLength,
                    label: '8 to 16 characters (Required)',
                  },
                  { ok: strength.hasUpper, label: 'Uppercase letter A–Z (Required)' },
                  { ok: strength.hasLower, label: 'Lowercase letter a–z (Required)' },
                  { ok: strength.hasNumber, label: 'Number 0–9 (Required)' },
                  {
                    ok: strength.hasSpecial,
                    label: 'Special character !@#$% (Encouraged)',
                    optional: true,
                  },
                  { ok: passwordsMatch, label: 'Passwords match' },
                ].map((item) => (
                  <li
                    key={item.label}
                    className={`flex items-center gap-1.5 font-semibold ${
                      item.ok
                        ? 'text-emerald-700'
                        : item.optional
                          ? 'text-slate-500'
                          : 'text-slate-700'
                    }`}
                  >
                    <CheckCircle2
                      className={`h-3.5 w-3.5 shrink-0 ${
                        item.ok ? 'text-emerald-600' : 'text-slate-300'
                      }`}
                    />
                    <span>{item.label}</span>
                  </li>
                ))}
              </ul>
            </div>

            <button
              type="submit"
              disabled={submitting || !strength.valid || !passwordsMatch}
              className="w-full min-h-[46px] rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
            >
              {submitting ? 'Updating Password...' : 'Save New Password & Enter Driver App'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: DRIVER SIGN-IN & FIRST-TIME LOG IN / SET UP PASSWORD
  // =========================================================================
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
              'Enter your telephone number and the one-time temporary password from Mandi or Jack to sign in and set a new private password.'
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
              24/7 Rides · Mansfield, Ohio
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
              Driver Portal Sign-In
            </h1>
            <p className="text-xs text-slate-600">
              Sign in with your telephone number and password (8–16 characters).
            </p>
          </div>
        </div>

        {/* Mode Switcher: Sign In vs First-Time Log In & Set Up Password */}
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
            Driver Sign In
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

        <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-4 text-xs text-blue-950 flex items-start gap-2.5">
          <UserCheck className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <div className="font-extrabold text-blue-950">
              Telephone Login · Single Active Session
            </div>
            <p className="text-blue-900/90 leading-relaxed">
              Once added by an Admin, enter your <strong>telephone number</strong> and click{' '}
              <strong>First-Time Log In &amp; Set Up Password</strong> to verify your info and create
              an 8–16 character password.
            </p>
            <p className="text-blue-900/90 leading-relaxed">
              Admins who also drive may only be logged into <strong>one portal at a time</strong>{' '}
              (Driver or Admin). Schedule onboarding: <span className="font-mono font-bold">{companyContact}</span>
            </p>
          </div>
        </div>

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

        {mode === 'setup' ? (
          !verifiedProfile ? (
            <form onSubmit={handleFirstTimeLookup} className="space-y-4">
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start gap-2">
                <KeyRound className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>Step 1 of 2 — Verify Your Information:</strong> Enter the telephone number
                  your Admin added to look up your profile and confirm your details are correct.
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Telephone Number on File (Username)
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
                    placeholder="e.g. 4195550141 (no dashes needed)"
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
                  ? 'Looking Up Profile...'
                  : 'First-Time Log In & Verify Information'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleFirstTimeSetup} className="space-y-4">
              {/* Verified Information Review Card */}
              <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-extrabold text-emerald-950 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                    Step 2 of 2 — Confirm Your Driver Information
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
                    <div className="text-[10px] font-bold uppercase text-slate-500">Telephone</div>
                    <div className="font-mono font-bold text-slate-900">{verifiedProfile.phone}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Email</div>
                    <div className="font-semibold text-slate-800 truncate">{verifiedProfile.email}</div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1">
                      <Car className="h-3 w-3 text-slate-600" />
                      Vehicle &amp; License Plate
                    </div>
                    <div className="font-bold text-slate-900">
                      {verifiedProfile.vehicleYear} {verifiedProfile.vehicleColor}{' '}
                      {verifiedProfile.vehicleMake} {verifiedProfile.vehicleModel} · Plate{' '}
                      <span className="font-mono text-blue-800">{verifiedProfile.licensePlate}</span>
                    </div>
                  </div>
                </div>

                <label className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-white p-2.5 text-xs font-extrabold text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={infoConfirmed}
                    onChange={(e) => setInfoConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-700"
                  />
                  <span>
                    I verify that my name, phone number, and vehicle information above are correct.
                  </span>
                </label>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Create Your Private Password (8 to 16 Characters)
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
                  Confirm Private Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={16}
                  autoComplete="new-password"
                  value={setupConfirm}
                  onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder="Re-enter your password"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between font-bold text-slate-800">
                  <span>Password Requirements (8–16 chars)</span>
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
                {submitting ? 'Creating Account Password...' : 'Confirm Info, Set Password & Sign In'}
              </button>
            </form>
          )
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Driver Telephone Number (Username)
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
                  placeholder="e.g. 4195550141 (no dashes needed)"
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
                placeholder="Enter your 8–16 character password"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
            >
              <Lock className="h-4 w-4" />
              {submitting ? 'Verifying Credentials...' : 'Sign In to Driver App'}
            </button>
          </form>
        )}

        {/* Mandatory Login-Screen Driver Password Change Request */}
        <div className="border-t border-slate-200 pt-4 space-y-3">
          <button
            type="button"
            onClick={() => {
              setShowResetRequest(!showResetRequest);
              if (!resetPhone && (phone || setupPhone)) setResetPhone(phone || setupPhone);
            }}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 hover:text-blue-900 cursor-pointer"
          >
            <HelpCircle className="h-4 w-4" />
            {showResetRequest
              ? 'Hide Password Change Request'
              : 'Forgot Password? Request Reset from Mandi or Jack'}
          </button>

          {showResetRequest && (
            <form
              onSubmit={handleRequestAdminReset}
              className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 space-y-3 text-xs"
            >
              <div className="font-extrabold text-amber-950">
                Request Driver Password Reset (Safety &amp; Security)
              </div>
              <p className="text-amber-900 leading-relaxed">
                Submit your telephone number below so Mandi Bonnette or Jack Hardy can issue a
                one-time temporary password (which you will immediately replace upon sign-in).
              </p>
              <input
                type="tel"
                inputMode="tel"
                required
                value={resetPhone}
                onChange={(e) => setResetPhone(e.target.value)}
                placeholder="e.g. 4195550141 (no dashes needed)"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
              <input
                type="text"
                value={resetReason}
                onChange={(e) => setResetReason(e.target.value)}
                placeholder="Reason (e.g. Forgot password / Security reset)"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
              <button
                type="submit"
                disabled={resetSubmitting}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {resetSubmitting ? 'Submitting Request...' : 'Submit Password Change Request'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
