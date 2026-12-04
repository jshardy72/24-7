import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CreditCard,
  KeyRound,
  Lock,
  LogOut,
  MessageSquare,
  Phone,
  Send,
  ShieldCheck,
  Upload,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import type { EmployeeOption, SquarePublicConfig } from '../shared/types';
import { SquareCardForm, type SquareCardFormHandle } from './SquareCardForm';
import {
  CARD_PRIVACY_REMINDER,
  detectCardBrand,
  formatCardExpiryInput,
  formatCardNumberVisible,
  validateCardEntry,
} from '../shared/cardUtils';

export interface RiderAuthSession {
  token: string;
  riderId: string;
  riderName: string;
  mustChangePassword: boolean;
  oneTimeCodeConsumed?: boolean;
}

export const RIDER_PRIVACY_DISCLAIMER =
  'WE DO NOT SELL OR KEEP YOUR PERSONAL INFORMATION ON FILE EXCEPT FOR NAME, HOME/BILLING ADDRESS, PHONE NUMBER, EMAIL ADDRESS, AND FACE PHOTO SO THAT WE MAY CONTACT YOU AND VERIFY IDENTITY FOR YOUR RIDES. THIS INFORMATION IS SECURED AND NOT ACCESSIBLE BY ANYONE NOR IS IT SOLD TO ANY COMPANY FOR ANY REASON.';

interface RiderAuthGateProps {
  auth: RiderAuthSession | null;
  employees: EmployeeOption[];
  onAuthenticated: (session: RiderAuthSession) => void;
  onPasswordChanged: () => void;
  onContinueOneTimeAfterReset: () => void;
  onSignOut: () => void;
  onContinueAsGuest: () => void;
  onRefreshState: () => Promise<void>;
}

async function compressFacePhotoToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Please select a valid JPEG, PNG, or WebP face photo.'));
      img.onload = () => {
        const maxSide = 420;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not process face photo in browser.'));
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export const RiderAuthGate: React.FC<RiderAuthGateProps> = ({
  auth,
  onAuthenticated,
  onPasswordChanged,
  onContinueOneTimeAfterReset,
  onSignOut,
  onContinueAsGuest,
  onRefreshState,
}) => {
  const [tab, setTab] = useState<'login' | 'signup'>('login');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Rider Login state
  const [loginPhone, setLoginPhone] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [resetLoading, setResetLoading] = useState(false);

  // Mandatory Supervisor Chat thread for Rider Forgotten Password (verify last 4 of last accepted payment)
  const [resetChatThreadKey, setResetChatThreadKey] = useState<string | null>(null);
  const [resetChatPhone, setResetChatPhone] = useState('');
  const [resetChatMessages, setResetChatMessages] = useState<
    Array<{ id: string; senderName: string; senderRole: string; message: string; createdAt: string }>
  >([]);
  const [resetChatDraft, setResetChatDraft] = useState('');
  const [resetChatSending, setResetChatSending] = useState(false);

  // Immediate password change after Supervisor password reset
  const [newPersonalPwd, setNewPersonalPwd] = useState('');
  const [confirmPersonalPwd, setConfirmPersonalPwd] = useState('');

  useEffect(() => {
    if (!resetChatThreadKey || !resetChatPhone) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/auth/support-chat/${encodeURIComponent(resetChatThreadKey)}?phone=${encodeURIComponent(resetChatPhone)}`
        );
        const data = await res.json();
        if (!cancelled && res.ok && Array.isArray(data.messages)) {
          setResetChatMessages(data.messages);
        }
      } catch {
        // ignore transient poll errors
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [resetChatThreadKey, resetChatPhone]);

  // Rider Sign-Up state (STRICT DATA MINIMIZATION: Name, Home/Billing Address, Phone, Email & Face Photo)
  const [regName, setRegName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regHomeAddress, setRegHomeAddress] = useState('');
  const [regBillingAddress, setRegBillingAddress] = useState('');
  const [billingSameAsHome, setBillingSameAsHome] = useState(true);
  const [regFacePhoto, setRegFacePhoto] = useState<string | null>(null);
  const [regFaceFileName, setRegFaceFileName] = useState<string | null>(null);
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [saveCardAtSignup, setSaveCardAtSignup] = useState(false);
  const [regCardNumber, setRegCardNumber] = useState('');
  const [regCardExpiry, setRegCardExpiry] = useState('');
  const [regCardCvv, setRegCardCvv] = useState('');
  const [regCardBillingSame, setRegCardBillingSame] = useState(true);
  const [regCardBillingAddress, setRegCardBillingAddress] = useState('');
  const [squareConfig, setSquareConfig] = useState<SquarePublicConfig>({
    configured: false,
    applicationId: null,
    locationId: null,
    environment: 'unconfigured',
    locationName: null,
  });
  const signupSquareCardRef = useRef<SquareCardFormHandle | null>(null);
  const [disclaimerChecked, setDisclaimerChecked] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/payments/square/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: SquarePublicConfig | null) => {
        if (active && data) setSquareConfig(data);
      })
      .catch(() => {
        // ignore transient errors
      });
    return () => {
      active = false;
    };
  }, []);

  const squareLive =
    squareConfig.configured &&
    Boolean(squareConfig.applicationId) &&
    Boolean(squareConfig.locationId) &&
    squareConfig.environment !== 'unconfigured';

  const handleFacePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const compressed = await compressFacePhotoToDataUrl(file);
      setRegFacePhoto(compressed);
      setRegFaceFileName(file.name);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load face photo.');
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!loginPhone.trim() || !loginPassword) {
      setErrorMsg('Enter your telephone number and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/rider-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: loginPhone.trim(), password: loginPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Invalid telephone number or password.');
        return;
      }
      setLoginPassword('');
      onAuthenticated({
        token: data.token,
        riderId: data.riderId,
        riderName: data.riderName,
        mustChangePassword: Boolean(data.mustChangePassword),
        oneTimeCodeConsumed: Boolean(data.oneTimeCodeConsumed),
      });
      await onRefreshState();
    } catch {
      setErrorMsg('Network error while signing in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRiderResetClick = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!loginPhone.trim()) {
      setErrorMsg(
        'Enter your registered telephone number above, then click Supervisor Chat Password Reset.'
      );
      return;
    }
    setResetLoading(true);
    try {
      const res = await fetch('/api/auth/rider-request-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: loginPhone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not open Supervisor Chat for password reset.');
      } else {
        setResetChatThreadKey(String(data.threadKey));
        setResetChatPhone(String(data.phone || loginPhone.trim()));
        setNoticeMsg(
          data.message ||
            'Supervisor Chat opened! Provide the last 4 digits of your last accepted payment so an Admin can verify and send your reset password.'
        );
      }
    } catch {
      setErrorMsg('Network error while opening Supervisor Chat.');
    } finally {
      setResetLoading(false);
    }
  };

  const handleSendResetChatMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetChatThreadKey || !resetChatPhone || !resetChatDraft.trim()) return;
    setResetChatSending(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/auth/support-chat/${encodeURIComponent(resetChatThreadKey)}/message`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: resetChatPhone, message: resetChatDraft.trim() }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not send message to Supervisor Chat.');
        return;
      }
      setResetChatDraft('');
      const pollRes = await fetch(
        `/api/auth/support-chat/${encodeURIComponent(resetChatThreadKey)}?phone=${encodeURIComponent(resetChatPhone)}`
      );
      const pollData = await pollRes.json();
      if (pollRes.ok && Array.isArray(pollData.messages)) {
        setResetChatMessages(pollData.messages);
      }
    } catch {
      setErrorMsg('Network error sending message to Supervisor Chat.');
    } finally {
      setResetChatSending(false);
    }
  };

  const handleChangeResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auth) return;
    setErrorMsg(null);

    if (newPersonalPwd.length < 8 || newPersonalPwd.length > 16) {
      setErrorMsg('Your new password must be between 8 and 16 characters.');
      return;
    }
    if (newPersonalPwd !== confirmPersonalPwd) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    if (newPersonalPwd === '247RidesGuest') {
      setErrorMsg('Please choose a personal password different from 247RidesGuest.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/rider-change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${auth.token}`,
        },
        body: JSON.stringify({ newPassword: newPersonalPwd }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not save new password.');
        return;
      }
      setNewPersonalPwd('');
      setConfirmPersonalPwd('');
      onPasswordChanged();
      await onRefreshState();
    } catch {
      setErrorMsg('Network error updating password.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    const effectiveBilling = billingSameAsHome ? regHomeAddress.trim() : regBillingAddress.trim();
    if (
      !regName.trim() ||
      !regPhone.trim() ||
      !regEmail.trim() ||
      !regHomeAddress.trim() ||
      !effectiveBilling
    ) {
      setErrorMsg(
        'All required Rider profile fields must be completed: Full Name, Home/Billing Address, Phone Number, and Email Address.'
      );
      return;
    }
    if (!regFacePhoto) {
      setErrorMsg('Please upload or take a Face Photo to create your Rider account.');
      return;
    }
    if (regPassword.length < 8 || regPassword.length > 16) {
      setErrorMsg('Choose an account password between 8 and 16 characters.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setErrorMsg('Password and confirmation do not match.');
      return;
    }
    if (!disclaimerChecked) {
      setErrorMsg(
        'You must read and check the Privacy Disclaimer box at the bottom before your account can be created.'
      );
      return;
    }

    let cardPayload: Record<string, unknown> = { saveCard: false };
    if (saveCardAtSignup) {
      const effectiveCardBilling = regCardBillingSame
        ? effectiveBilling
        : regCardBillingAddress.trim();
      if (effectiveCardBilling.length < 5) {
        setErrorMsg('Please enter the billing address associated with this card.');
        return;
      }
      if (squareLive) {
        if (!signupSquareCardRef.current?.isReady()) {
          setErrorMsg('Square secure card entry is still loading. Please wait a moment and try again.');
          return;
        }
        const tokenized = await signupSquareCardRef.current.tokenize();
        if (tokenized.error || !tokenized.token) {
          setErrorMsg(tokenized.error || 'Please enter valid debit/credit card details.');
          return;
        }
        cardPayload = {
          saveCard: true,
          squareSourceId: tokenized.token,
          cardBillingAddress: effectiveCardBilling,
        };
      } else {
        const cardCheck = validateCardEntry({
          cardNumber: regCardNumber,
          expiry: regCardExpiry,
          cvv: regCardCvv,
          billingAddress: effectiveCardBilling,
        });
        if (!cardCheck.valid) {
          setErrorMsg(cardCheck.error || 'Please check your debit/credit card information.');
          return;
        }
        cardPayload = {
          saveCard: true,
          cardLast4: cardCheck.last4,
          cardBrand: cardCheck.brand,
          cardExpMonth: cardCheck.expMonth,
          cardExpYear: cardCheck.expYear,
          cardBillingAddress: cardCheck.billingAddress,
        };
      }
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/users/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: 'rider',
          name: regName.trim(),
          phone: regPhone.trim(),
          email: regEmail.trim(),
          homeAddress: regHomeAddress.trim(),
          billingAddress: effectiveBilling,
          facePhoto: regFacePhoto,
          password: regPassword,
          disclaimerAcknowledged: true,
          ...cardPayload,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Unable to create Rider account.');
        return;
      }

      setRegPassword('');
      setRegConfirmPassword('');
      setRegCardNumber('');
      setRegCardExpiry('');
      setRegCardCvv('');
      setRegCardBillingAddress('');
      setSaveCardAtSignup(false);

      onAuthenticated({
        token: data.token,
        riderId: data.id,
        riderName: data.riderName || regName.trim(),
        mustChangePassword: false,
      });
      await onRefreshState();
    } catch {
      setErrorMsg('Network error creating Rider account.');
    } finally {
      setSubmitting(false);
    }
  };

  // =========================================================================
  // VIEW 2: IMMEDIATE PASSWORD CHANGE AFTER 247RidesGuest ONE-TIME RESET LOGIN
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
                  One-Time Passcode Used
                </div>
                <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
                  Change Your Password Immediately
                </h1>
                <p className="text-xs text-slate-600">
                  Signed in as <strong>{auth.riderName}</strong>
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
              You signed in with your Admin-issued temporary reset password. Set your new personal
              password right now (8 to 16 characters). If you skip changing it,{' '}
              <strong>this temporary reset password has already expired</strong> and will not work
              again.
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleChangeResetPassword} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                New Personal Password (8–16 Characters)
              </label>
              <input
                type="password"
                required
                minLength={8}
                maxLength={16}
                autoComplete="new-password"
                value={newPersonalPwd}
                onChange={(e) => setNewPersonalPwd(e.target.value)}
                placeholder="8 to 16 characters"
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
                value={confirmPersonalPwd}
                onChange={(e) => setConfirmPersonalPwd(e.target.value)}
                placeholder="Re-enter your personal password"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={
                submitting ||
                newPersonalPwd.length < 8 ||
                newPersonalPwd.length > 16 ||
                newPersonalPwd !== confirmPersonalPwd
              }
              className="w-full min-h-[46px] rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
            >
              {submitting ? 'Saving Password...' : 'Save New Password & Enter Rider App'}
            </button>

            <button
              type="button"
              onClick={onContinueOneTimeAfterReset}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Continue as One-Time Login Only (Passcode Already Expired)
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl py-4 space-y-5">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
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
                Rider Account Sign-In
              </h1>
              <p className="text-xs text-slate-600">
                Sign in or create your Rider profile to book rides — we only store Name, Home/Billing
                Address, Phone, Email &amp; Face Photo.
              </p>
            </div>
          </div>
        </div>

        {/* Mode Switcher: Sign In vs Create Rider Account */}
        <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 text-xs">
          <button
            type="button"
            onClick={() => {
              setTab('login');
              setErrorMsg(null);
            }}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg py-2.5 font-bold cursor-pointer ${
              tab === 'login' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Lock className="h-3.5 w-3.5" />
            Rider Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('signup');
              setErrorMsg(null);
            }}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg py-2.5 font-bold cursor-pointer ${
              tab === 'signup' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Create Rider Account
          </button>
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

        {tab === 'login' ? (
          <div className="space-y-4">
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Rider Telephone Number
                </label>
                <div className="relative">
                  <Phone className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    autoComplete="username"
                    value={loginPhone}
                    onChange={(e) => setLoginPhone(e.target.value)}
                    placeholder="e.g. 4195550112 (no dashes needed)"
                    className="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Password (Case-Sensitive)
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Lock className="h-4 w-4" />
                {submitting ? 'Signing In...' : 'Sign In to Rider App'}
              </button>
            </form>

            {/* Rider Forgotten Password -> Mandatory Supervisor Chat */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 max-w-md">
                  <div className="font-bold text-slate-900 flex items-center gap-1.5">
                    <MessageSquare className="h-4 w-4 text-blue-700" />
                    Forgot Your Rider Password? (Supervisor Chat Required)
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    To reset a forgotten Rider password, open <strong>Supervisor Chat</strong> and
                    verify the <strong>last 4 digits of your last accepted payment</strong>. Once
                    verified, an Admin will reset your password and send it to you directly in chat.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={resetLoading}
                  onClick={handleRiderResetClick}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-white px-3.5 py-2 font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  {resetLoading ? 'Opening Chat...' : 'Supervisor Chat Reset'}
                </button>
              </div>

              {resetChatThreadKey && (
                <div className="rounded-xl border-2 border-blue-300 bg-white p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-extrabold text-blue-950 flex items-center gap-1.5">
                      <ShieldCheck className="h-4 w-4 text-blue-700" />
                      Supervisor Chat — Password Reset Verification
                    </div>
                    <button
                      type="button"
                      onClick={() => setResetChatThreadKey(null)}
                      className="text-[11px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Close Chat
                    </button>
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                    {resetChatMessages.length === 0 ? (
                      <div className="text-[11px] text-slate-500 text-center py-3">
                        Connecting to Supervisor Chat...
                      </div>
                    ) : (
                      resetChatMessages.map((m) => {
                        const isAdminMsg = m.senderRole === 'admin' || m.senderRole === 'co_admin';
                        return (
                          <div
                            key={m.id}
                            className={`rounded-lg px-3 py-2 text-[11px] ${
                              isAdminMsg
                                ? 'bg-blue-700 text-white mr-6'
                                : 'bg-white border border-slate-200 text-slate-900 ml-6'
                            }`}
                          >
                            <div
                              className={`font-extrabold text-[10px] mb-0.5 ${
                                isAdminMsg ? 'text-blue-100' : 'text-slate-500'
                              }`}
                            >
                              {m.senderName}
                            </div>
                            <div className="leading-relaxed select-text">{m.message}</div>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <form onSubmit={handleSendResetChatMessage} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={resetChatDraft}
                      onChange={(e) => setResetChatDraft(e.target.value)}
                      placeholder="Message Supervisor (e.g. Last 4 digits of my last payment: 4242)..."
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                    />
                    <button
                      type="submit"
                      disabled={resetChatSending || !resetChatDraft.trim()}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send
                    </button>
                  </form>
                </div>
              )}
            </div>

            {/* One-Time Guest Rider Option */}
            <div className="rounded-2xl border-2 border-amber-400 bg-amber-50/70 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5 max-w-md">
                <div className="font-extrabold text-amber-950 flex items-center gap-1.5">
                  <UserCheck className="h-4 w-4 text-amber-700" />
                  One-Time Guest Rider?
                </div>
                <p className="text-amber-900 leading-relaxed">
                  One-time riders do not need an account, but every Guest Checkout ride is sent
                  directly to <strong>Admin Live Chat</strong> and must be approved by an Admin
                  before dispatch.
                </p>
              </div>
              <button
                type="button"
                onClick={onContinueAsGuest}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-amber-700 cursor-pointer whitespace-nowrap"
              >
                Continue as One-Time Guest
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleRegister} className="space-y-4 text-xs">
            <div className="rounded-2xl border border-blue-200 bg-blue-50/60 p-3 text-[11px] text-blue-950">
              <strong>Strict Privacy Notice:</strong> Your Rider account stores{' '}
              <strong>ONLY</strong> your Name, Home/Billing Address, Phone Number, Email Address,
              and Face Photo. No credit card numbers or payment accounts are stored on your account.
            </div>

            {/* Required Face Photo Upload / Camera Capture */}
            <div className="rounded-2xl border-2 border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {regFacePhoto ? (
                    <img
                      src={regFacePhoto}
                      alt="Rider Face Preview"
                      className="h-16 w-16 rounded-full object-cover border-2 border-emerald-500 shadow-xs"
                    />
                  ) : (
                    <div className="h-16 w-16 rounded-full border-2 border-dashed border-slate-300 bg-white flex items-center justify-center text-slate-400">
                      <Camera className="h-6 w-6" />
                    </div>
                  )}
                  <div>
                    <div className="font-extrabold text-slate-900">
                      Face Photo * {regFacePhoto && <span className="text-emerald-700">(Ready)</span>}
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Required for driver pickup verification. Clear photo of your face only.
                    </p>
                    {regFaceFileName && (
                      <div className="text-[11px] font-semibold text-blue-700 truncate max-w-[220px]">
                        {regFaceFileName}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    capture="user"
                    onChange={handleFacePhotoSelected}
                    className="hidden"
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleFacePhotoSelected}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3 py-2 text-[11px] font-extrabold text-white hover:bg-blue-800 cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Take Photo
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[11px] font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload Photo
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Phone Number *</label>
                <input
                  type="tel"
                  inputMode="tel"
                  required
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="e.g. 4195550190 (no dashes needed)"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">Email Address *</label>
                <input
                  type="email"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">Home Address *</label>
                <input
                  type="text"
                  required
                  value={regHomeAddress}
                  onChange={(e) => {
                    setRegHomeAddress(e.target.value);
                    if (billingSameAsHome) setRegBillingAddress(e.target.value);
                  }}
                  placeholder="Street, City, OH ZIP"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="sm:col-span-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-bold text-slate-700">Billing Address *</label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={billingSameAsHome}
                      onChange={(e) => {
                        setBillingSameAsHome(e.target.checked);
                        if (e.target.checked) setRegBillingAddress(regHomeAddress);
                      }}
                    />
                    Same as Home Address
                  </label>
                </div>
                <input
                  type="text"
                  required
                  disabled={billingSameAsHome}
                  value={billingSameAsHome ? regHomeAddress : regBillingAddress}
                  onChange={(e) => setRegBillingAddress(e.target.value)}
                  placeholder="Billing street, City, State ZIP"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Password * (8–16 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={16}
                  autoComplete="new-password"
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder="8 to 16 characters"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Confirm Password *</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={16}
                  autoComplete="new-password"
                  value={regConfirmPassword}
                  onChange={(e) => setRegConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
            </div>

            {/* OPTIONAL DEBIT / CREDIT CARD SAVE ON THIS ACCOUNT */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveCardAtSignup}
                  onChange={(e) => setSaveCardAtSignup(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-blue-700"
                />
                <div className="space-y-0.5">
                  <div className="font-extrabold text-slate-900 flex items-center gap-1.5">
                    <CreditCard className="h-4 w-4 text-blue-700 shrink-0" />
                    Optional: Save a Debit / Credit Card &amp; Billing Address on This Account
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Save your card for faster checkout on this account only. You can view the full
                    number while entering it now; after saving, it is permanently masked to the last
                    4 digits.
                  </p>
                </div>
              </label>

              {saveCardAtSignup && (
                <div className="space-y-3 rounded-xl border border-blue-200 bg-white p-3.5">
                  {squareLive && squareConfig.applicationId && squareConfig.locationId && squareConfig.environment !== 'unconfigured' ? (
                    <div className="space-y-3">
                      <SquareCardForm
                        ref={signupSquareCardRef}
                        applicationId={squareConfig.applicationId}
                        locationId={squareConfig.locationId}
                        environment={squareConfig.environment}
                        label="Debit / Credit Card (Full number visible while entering; masked to last 4 after saving)"
                        disabled={submitting}
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="sm:col-span-2">
                        <div className="flex items-center justify-between mb-1">
                          <label className="font-bold text-slate-700">
                            Debit / Credit Card Number *
                          </label>
                          {regCardNumber.replace(/\D/g, '').length >= 4 && (
                            <span className="text-[11px] font-extrabold text-blue-700">
                              {detectCardBrand(regCardNumber)}
                            </span>
                          )}
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-number"
                          required={saveCardAtSignup}
                          value={regCardNumber}
                          onChange={(e) => setRegCardNumber(formatCardNumberVisible(e.target.value))}
                          placeholder="Enter full card number (visible while typing)"
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono tracking-wider text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">
                          Expiration (MM/YY) *
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-exp"
                          required={saveCardAtSignup}
                          value={regCardExpiry}
                          onChange={(e) => setRegCardExpiry(formatCardExpiryInput(e.target.value))}
                          placeholder="MM/YY"
                          maxLength={5}
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">CVV *</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-csc"
                          required={saveCardAtSignup}
                          value={regCardCvv}
                          onChange={(e) =>
                            setRegCardCvv(e.target.value.replace(/\D/g, '').slice(0, 4))
                          }
                          placeholder="3 or 4 digits"
                          maxLength={4}
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900"
                        />
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-bold text-slate-700">Card Billing Address *</label>
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={regCardBillingSame}
                          onChange={(e) => setRegCardBillingSame(e.target.checked)}
                        />
                        Same as Account Billing Address
                      </label>
                    </div>
                    <input
                      type="text"
                      required={saveCardAtSignup}
                      disabled={regCardBillingSame}
                      value={
                        regCardBillingSame
                          ? billingSameAsHome
                            ? regHomeAddress
                            : regBillingAddress
                          : regCardBillingAddress
                      }
                      onChange={(e) => setRegCardBillingAddress(e.target.value)}
                      placeholder="Billing street, City, State ZIP"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 disabled:bg-slate-100"
                    />
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[11px] font-semibold text-emerald-950 flex items-start gap-2 leading-relaxed">
                <Lock className="h-3.5 w-3.5 text-emerald-700 shrink-0 mt-0.5" />
                <span>{CARD_PRIVACY_REMINDER}</span>
              </div>
            </div>

            {/* MANDATORY LEGAL PRIVACY DISCLAIMER */}
            <div className="rounded-2xl border-2 border-blue-700 bg-blue-50/80 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wide text-blue-950">
                <ShieldCheck className="h-4 w-4 text-blue-700 shrink-0" />
                Legal Privacy Disclaimer to Riders (Must Be Read &amp; Checked)
              </div>
              <p className="text-[11px] font-bold leading-relaxed text-slate-900">
                {RIDER_PRIVACY_DISCLAIMER}
              </p>
              <label className="flex items-start gap-2.5 rounded-xl border border-blue-300 bg-white p-3 text-xs font-extrabold text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  required
                  checked={disclaimerChecked}
                  onChange={(e) => setDisclaimerChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-blue-700"
                />
                <span>
                  I have read and acknowledge the Rider Privacy Disclaimer above. (Required — your
                  account cannot be created without checking this box.)
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting || !disclaimerChecked || !regFacePhoto}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" />
              {submitting ? 'Creating Rider Account...' : 'Create Rider Account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
