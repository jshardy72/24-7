import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Flame,
  Globe,
  KeyRound,
  Landmark,
  Lock,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Unlock,
} from 'lucide-react';
import type { LaunchReadinessSnapshot } from '../shared/types';

interface AdminLaunchReadinessPanelProps {
  authToken: string;
  onRefresh: () => Promise<void>;
  onJumpToReconciliation: () => void;
  onJumpToOnboarding: () => void;
  onJumpToCompliance: () => void;
}

function isSafeStripeConnectUrl(url: string | null | undefined): boolean {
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
}

export const AdminLaunchReadinessPanel: React.FC<AdminLaunchReadinessPanelProps> = ({
  authToken,
  onRefresh,
  onJumpToReconciliation,
  onJumpToOnboarding,
  onJumpToCompliance,
}) => {
  const [readiness, setReadiness] = useState<LaunchReadinessSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmLiveCheck, setConfirmLiveCheck] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [driverLinks, setDriverLinks] = useState<Record<string, string>>({});

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/launch-readiness', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Unable to load launch readiness diagnostics.');
        return;
      }
      setReadiness(data as LaunchReadinessSnapshot);
    } catch {
      setErrorMsg('Network error loading launch readiness.');
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    void loadReadiness();
  }, [loadReadiness]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } catch {
      setErrorMsg('Clipboard copy blocked — please copy the value manually.');
    }
  };

  const handleToggleSandboxMode = async (nextSandbox: boolean) => {
    setBusyAction('sandbox_toggle');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch('/api/admin/settings/sandbox-mode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          sandboxMode: nextSandbox,
          confirmLive: !nextSandbox ? confirmLiveCheck : false,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Unable to update Sandbox/Live mode.');
        return;
      }
      setConfirmLiveCheck(false);
      setNoticeMsg(
        nextSandbox
          ? 'App returned to Sandbox Mode (auto sign-in enabled for testing).'
          : 'Live Mode is now ACTIVE — all Rider, Driver, and Admin logins are strictly enforced.'
      );
      await onRefresh();
      await loadReadiness();
    } catch {
      setErrorMsg('Network error updating app mode.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadBackup = async () => {
    setBusyAction('backup_export');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch('/api/admin/backup/export', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setErrorMsg(errData.error || 'Unable to export backup snapshot.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const today = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `247rides-backup-${today}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNoticeMsg(`Database backup snapshot downloaded (247rides-backup-${today}.json).`);
    } catch {
      setErrorMsg('Failed to download backup snapshot.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateDriverStripeLink = async (driverId: string, driverName: string) => {
    setBusyAction(`onboard-${driverId}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/drivers/${encodeURIComponent(driverId)}/stripe/connect-onboarding`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !isSafeStripeConnectUrl(data.url)) {
        setErrorMsg(data.error || `Unable to generate Stripe onboarding link for ${driverName}.`);
        return;
      }
      setDriverLinks((prev) => ({ ...prev, [driverId]: data.url }));
      setNoticeMsg(`Stripe Express onboarding link generated for ${driverName}.`);
      await loadReadiness();
    } catch {
      setErrorMsg('Network error creating driver Stripe onboarding link.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncDriverStripe = async (driverId: string, driverName: string) => {
    setBusyAction(`sync-${driverId}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/drivers/${encodeURIComponent(driverId)}/stripe/sync-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Unable to sync Stripe Connect status for ${driverName}.`);
        return;
      }
      setNoticeMsg(
        data.payoutsEnabled
          ? `${driverName} Stripe Connect payouts are active.`
          : `${driverName} Stripe status synced (${data.status || 'pending'}).`
      );
      await onRefresh();
      await loadReadiness();
    } catch {
      setErrorMsg('Network error syncing driver Stripe status.');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !readiness) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 flex items-center gap-2">
        <RefreshCw className="h-4 w-4 animate-spin text-blue-600" />
        Checking live launch readiness...
      </div>
    );
  }

  if (!readiness) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
        {errorMsg || 'Unable to load launch readiness.'}
      </div>
    );
  }

  const approvedDrivers = readiness.drivers.filter((d) => d.isApproved);
  const stripeReadyDriversCount = approvedDrivers.filter((d) => d.stripePayoutsEnabled).length;
  const passwordReadyDriversCount = approvedDrivers.filter((d) => d.hasPassword).length;
  const stripeLive = readiness.stripe.configured && readiness.stripe.mode === 'live';

  return (
    <div className="space-y-6">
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

      {/* 1. SANDBOX MODE VS LIVE MODE SWITCH */}
      <div
        className={`rounded-2xl border-2 p-6 ${
          readiness.sandboxMode
            ? 'border-amber-400 bg-amber-50/70'
            : 'border-emerald-500 bg-emerald-50/60'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Rocket
                className={`h-5 w-5 ${
                  readiness.sandboxMode ? 'text-amber-700' : 'text-emerald-700'
                }`}
              />
              <h2 className="text-lg font-extrabold text-slate-900">
                {readiness.sandboxMode
                  ? 'Currently in Sandbox Mode (Auto Sign-In Active)'
                  : 'LIVE MODE ACTIVE (Full Authentication Enforced)'}
              </h2>
            </div>
            <p className="text-xs text-slate-700 max-w-2xl leading-relaxed">
              {readiness.sandboxMode
                ? 'Sandbox Mode bypasses Rider, Driver, and Admin login screens so you can preview screens quickly. Before accepting real customers, switch to Live Mode so every Rider, Driver, and Admin must sign in with their own password.'
                : 'Real-world authentication is enforced across Rider, Driver, and Admin portals. Sandbox auto-login links are locked out.'}
            </p>
            {readiness.sandboxMode && !stripeLive && (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                Stripe is currently{' '}
                {readiness.stripe.mode === 'test' ? 'in Test Mode (sk_test_)' : 'not configured yet'}.
                You can still enable Live Mode to test real login credentials anytime.
              </div>
            )}
          </div>

          <div className="flex flex-col items-start lg:items-end gap-2.5 shrink-0">
            {readiness.sandboxMode ? (
              <>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmLiveCheck}
                    onChange={(e) => setConfirmLiveCheck(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-400 text-emerald-700"
                  />
                  Confirm switching to Live Mode (enforces all passwords)
                </label>
                <button
                  type="button"
                  disabled={!confirmLiveCheck || busyAction === 'sandbox_toggle'}
                  onClick={() => void handleToggleSandboxMode(false)}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  <Lock className="h-4 w-4" />
                  {busyAction === 'sandbox_toggle' ? 'Activating Live Mode...' : 'Activate Live Mode'}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busyAction === 'sandbox_toggle'}
                onClick={() => void handleToggleSandboxMode(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-amber-400 bg-white px-4 py-2.5 text-xs font-extrabold text-amber-900 hover:bg-amber-50 disabled:opacity-50 cursor-pointer"
              >
                <Unlock className="h-4 w-4" />
                {busyAction === 'sandbox_toggle' ? 'Switching...' : 'Return to Sandbox Mode'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. FOUR LAUNCH PILLARS */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Stripe Connect */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Landmark className="h-4 w-4 text-indigo-600" />
              Stripe Connect Payment Acceptor
            </div>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                stripeLive
                  ? 'bg-emerald-100 text-emerald-800'
                  : readiness.stripe.configured
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-slate-100 text-slate-700'
              }`}
            >
              {stripeLive
                ? 'Live Keys Active'
                : readiness.stripe.configured
                  ? 'Test Mode Keys'
                  : 'Keys Needed'}
            </span>
          </div>
          <div className="text-xs text-slate-600 space-y-1.5">
            <div className="flex items-center justify-between">
              <span>API Keys (`STRIPE_SECRET_KEY` + Publishable)</span>
              <span className="font-bold text-slate-900">
                {readiness.stripe.configured ? 'Configured' : 'Missing'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Webhook Secret (`STRIPE_WEBHOOK_SECRET`)</span>
              <span className="font-bold text-slate-900">
                {readiness.stripe.webhookConfigured ? 'Configured' : 'Optional / Not Set'}
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
            <div className="text-[11px] font-bold text-slate-700">
              Stripe Webhook Endpoint URL (Event: <code className="font-mono">account.updated</code>)
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate font-mono text-[11px] text-slate-800">
                {readiness.stripe.suggestedWebhookUrl}
              </code>
              <button
                type="button"
                onClick={() => void copyText('webhook', readiness.stripe.suggestedWebhookUrl)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {copiedKey === 'webhook' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copy
                  </>
                )}
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onJumpToReconciliation}
            className="text-xs font-bold text-indigo-700 hover:underline cursor-pointer"
          >
            Open Payment Reconciliation &amp; Stripe Balance →
          </button>
        </div>

        {/* App URL & Redirects */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Globe className="h-4 w-4 text-blue-600" />
              Live Domain &amp; Redirect URL (`APP_URL`)
            </div>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                readiness.appUrl.configured
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {readiness.appUrl.configured ? 'Configured' : 'Using Request Host'}
            </span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Driver Stripe Express onboarding links redirect back to <code className="font-mono">APP_URL</code>.
            For live usage, set <code className="font-mono">APP_URL</code> in <strong>Settings → Secrets</strong> to your shared or custom HTTPS URL.
          </p>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
            <div className="text-[11px] font-bold text-slate-700">
              Current Origin ({readiness.appUrl.configured ? 'APP_URL' : 'Detected Host'})
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate font-mono text-[11px] text-slate-800">
                {readiness.appUrl.value || readiness.appUrl.suggestedOrigin}
              </code>
              <button
                type="button"
                onClick={() =>
                  void copyText('appurl', readiness.appUrl.value || readiness.appUrl.suggestedOrigin)
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {copiedKey === 'appurl' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copy
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Firebase Cloud Sync */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Flame className="h-4 w-4 text-orange-600" />
              Firebase Cloud Sync
            </div>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                readiness.firebase.configured
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {readiness.firebase.configured ? 'Provisioned' : 'Not Configured'}
            </span>
          </div>
          <div className="text-xs text-slate-600 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span>Project ID</span>
              <code className="font-mono text-[11px] font-bold text-slate-900">
                {readiness.firebase.projectId || '—'}
              </code>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Firestore DB</span>
              <code className="font-mono text-[11px] font-bold text-slate-900 truncate max-w-[230px]">
                {readiness.firebase.firestoreDatabaseId || '—'}
              </code>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>QR Share Web Link</span>
              <span className="font-bold text-slate-900">
                {readiness.firebase.firebaseWebUrl ? 'Saved' : 'Optional'}
              </span>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Riders signing in with Google sync saved places and cloud receipts directly to Firestore.
          </p>
        </div>

        {/* Database & JSON Backup */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Database className="h-4 w-4 text-slate-700" />
              Server Database &amp; Backups
            </div>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-800">
              {(readiness.database.fileSizeBytes / 1024).toFixed(0)} KB
            </span>
          </div>
          <div className="grid grid-cols-4 gap-2 text-center rounded-xl bg-slate-50 border border-slate-200 p-2.5">
            <div>
              <div className="text-[10px] font-semibold text-slate-500">Users</div>
              <div className="font-mono text-sm font-extrabold text-slate-900">
                {readiness.database.counts.users}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold text-slate-500">Drivers</div>
              <div className="font-mono text-sm font-extrabold text-slate-900">
                {readiness.database.counts.drivers}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold text-slate-500">Rides</div>
              <div className="font-mono text-sm font-extrabold text-slate-900">
                {readiness.database.counts.rides}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold text-slate-500">Tx Archive</div>
              <div className="font-mono text-sm font-extrabold text-slate-900">
                {readiness.database.counts.transactions}
              </div>
            </div>
          </div>
          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2">
            Dispatch state runs on local SQLite (<code className="font-mono">data/rideshare.db</code>). Download regular JSON snapshots below before redeploying or upgrading hosting.
          </p>
          <button
            type="button"
            disabled={busyAction === 'backup_export'}
            onClick={() => void handleDownloadBackup()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            {busyAction === 'backup_export' ? 'Preparing Snapshot...' : 'Download Full JSON Backup'}
          </button>
        </div>
      </div>

      {/* 3. DRIVER STRIPE CONNECT EXPRESS & PASSWORD READINESS */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Driver Stripe Connect &amp; Login Readiness ({stripeReadyDriversCount}/{approvedDrivers.length}{' '}
              Stripe Payout Ready · {passwordReadyDriversCount}/{approvedDrivers.length} Passwords Set)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Every approved driver should have a login password and an active Stripe Connect Express payout account before Live launch.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onJumpToOnboarding}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Onboarding Portal
            </button>
            <button
              type="button"
              onClick={onJumpToCompliance}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Passwords &amp; Approvals
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Driver</th>
                <th className="px-4 py-3">Approval</th>
                <th className="px-4 py-3">Password</th>
                <th className="px-4 py-3">Stripe Connect Payouts</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {readiness.drivers.map((drv) => {
                const pendingUrl = driverLinks[drv.userId];
                return (
                  <tr key={drv.userId} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-bold text-slate-900">{drv.name}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                          drv.isApproved
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {drv.isApproved ? 'Approved' : 'Pending'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {drv.hasPassword && !drv.mustChangePassword ? (
                        <span className="text-emerald-700 font-bold">Ready</span>
                      ) : drv.hasPassword ? (
                        <span className="text-amber-700 font-bold">Temp Reset Pending</span>
                      ) : (
                        <span className="text-red-700 font-bold">Not Set</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {drv.stripePayoutsEnabled ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                          <CheckCircle2 className="h-3 w-3" /> Active
                        </span>
                      ) : drv.stripeAccountId ? (
                        <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                          {drv.stripeAccountStatus || 'Pending'}
                        </span>
                      ) : (
                        <span className="text-slate-500 font-semibold">Not Connected</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-2">
                        {readiness.stripe.configured && !drv.stripePayoutsEnabled && (
                          <button
                            type="button"
                            disabled={busyAction === `onboard-${drv.userId}`}
                            onClick={() => void handleCreateDriverStripeLink(drv.userId, drv.name)}
                            className="rounded-lg bg-indigo-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-800 disabled:opacity-50 cursor-pointer"
                          >
                            {busyAction === `onboard-${drv.userId}`
                              ? 'Generating...'
                              : drv.stripeAccountId
                                ? 'Onboarding Link'
                                : 'Onboard Stripe'}
                          </button>
                        )}
                        {pendingUrl && isSafeStripeConnectUrl(pendingUrl) && (
                          <a
                            href={pendingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-800 hover:bg-indigo-100"
                          >
                            Open Link <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {drv.stripeAccountId && (
                          <button
                            type="button"
                            disabled={busyAction === `sync-${drv.userId}`}
                            onClick={() => void handleSyncDriverStripe(drv.userId, drv.name)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Sync
                          </button>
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

      {/* 4. ADMIN & SUPERVISOR CREDENTIALS CHECK */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-blue-700" />
            Admin &amp; Supervisor Accounts
          </div>
          <button
            type="button"
            onClick={() => void loadReadiness()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" /> Re-check All
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {readiness.admins.map((adm) => (
            <div
              key={adm.id}
              className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex items-center justify-between gap-3"
            >
              <div>
                <div className="text-xs font-extrabold text-slate-900">{adm.name}</div>
                <div className="text-[11px] text-slate-600">
                  {adm.role === 'admin' ? 'Main Supervisor' : 'Co-Admin'} ·{' '}
                  {adm.hasPhone ? 'Phone on file' : 'No phone on file'}
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-bold">
                <KeyRound className="h-3.5 w-3.5 text-slate-500" />
                {adm.hasPassword && !adm.mustChangePassword ? (
                  <span className="text-emerald-700">Password Set</span>
                ) : adm.hasPassword ? (
                  <span className="text-amber-700">Temp Password Pending</span>
                ) : (
                  <span className="text-red-700">Password Not Set</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
