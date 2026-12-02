import React, { useState } from 'react';
import { Car, CheckCircle2, MessageSquare, ShieldCheck } from 'lucide-react';
import type { DriverAuthSession } from './DriverAuthGate';

interface JackPostLoginModeModalProps {
  adminToken: string;
  adminName: string;
  onConfirmed: (result: {
    chatSelected: boolean;
    driverSelected: boolean;
    driverSession: DriverAuthSession | null;
    needsSafetyChecklist: boolean;
  }) => void;
}

export const JackPostLoginModeModal: React.FC<JackPostLoginModeModalProps> = ({
  adminToken,
  adminName,
  onConfirmed,
}) => {
  // Both MUST start unchecked so Main Admin Jack explicitly selects them after log in
  const [selectChat, setSelectChat] = useState(false);
  const [selectDriver, setSelectDriver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/jack-post-login-modes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ selectChat, selectDriver }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not apply active modes. Please try again.');
        return;
      }
      onConfirmed({
        chatSelected: Boolean(data.chatSelected),
        driverSelected: Boolean(data.driverSelected),
        driverSession: data.driverSession || null,
        needsSafetyChecklist: Boolean(data.needsSafetyChecklist),
      });
    } catch {
      setErrorMsg('Network error saving selected modes. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl py-4">
      <form
        onSubmit={handleConfirm}
        className="rounded-3xl border-2 border-blue-700 bg-white p-6 sm:p-8 shadow-sm space-y-5"
      >
        <div className="flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-700 text-white shrink-0">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-blue-700">
              Main Admin · Post-Login Mode Selection
            </div>
            <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
              Welcome, {adminName}
            </h1>
            <p className="text-xs text-slate-600">
              Select which active mode(s) you want running for this session. Only Main Admin Jack
              may run Supervisor Chat and Driver at the same time — both must be selected after log
              in.
            </p>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">
            {errorMsg}
          </div>
        )}

        <div className="space-y-3">
          <label
            className={`flex items-start gap-3 rounded-2xl border-2 p-4 cursor-pointer transition-colors ${
              selectChat
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-200 bg-slate-50/50 hover:border-slate-300'
            }`}
          >
            <input
              type="checkbox"
              checked={selectChat}
              onChange={(e) => setSelectChat(e.target.checked)}
              className="mt-0.5 h-5 w-5 accent-blue-700 shrink-0 cursor-pointer"
            />
            <div className="flex-1">
              <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                <MessageSquare className="h-4 w-4 text-blue-700" />
                <span>1. Supervisor Chat (Online)</span>
              </div>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Go online to receive and answer Rider &amp; Driver Supervisor Chat requests while
                working in the Admin Portal or driving.
              </p>
            </div>
          </label>

          <label
            className={`flex items-start gap-3 rounded-2xl border-2 p-4 cursor-pointer transition-colors ${
              selectDriver
                ? 'border-emerald-600 bg-emerald-50/70'
                : 'border-slate-200 bg-slate-50/50 hover:border-slate-300'
            }`}
          >
            <input
              type="checkbox"
              checked={selectDriver}
              onChange={(e) => setSelectDriver(e.target.checked)}
              className="mt-0.5 h-5 w-5 accent-emerald-700 shrink-0 cursor-pointer"
            />
            <div className="flex-1">
              <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                <Car className="h-4 w-4 text-emerald-700" />
                <span>2. Driver Mode (Simultaneous Active Driver Session)</span>
              </div>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Sign into your Driver Console at the same time as Admin / Supervisor Chat so you can
                receive Regular and VIP rides without signing out of Admin.
              </p>
            </div>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              const bothOn = selectChat && selectDriver;
              setSelectChat(!bothOn);
              setSelectDriver(!bothOn);
            }}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-extrabold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <CheckCircle2 className="h-4 w-4 text-blue-700" />
            {selectChat && selectDriver
              ? 'Uncheck Both'
              : 'Select Both (Supervisor Chat + Driver)'}
          </button>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-2.5 text-sm font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
          >
            <ShieldCheck className="h-4 w-4" />
            {submitting
              ? 'Applying Selected Modes...'
              : selectChat && selectDriver
                ? 'Start Both: Chat + Driver'
                : selectChat
                  ? 'Start Supervisor Chat Only'
                  : selectDriver
                    ? 'Start Driver Mode Only'
                    : 'Enter Admin Portal Only (Both OFF)'}
          </button>
        </div>
      </form>
    </div>
  );
};
