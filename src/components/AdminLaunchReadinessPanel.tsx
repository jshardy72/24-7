import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Flame,
  Globe,
  KeyRound,
  Landmark,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { LaunchReadinessSnapshot } from '../shared/types';

interface AdminLaunchReadinessPanelProps {
  authToken: string;
  onRefresh: () => Promise<void>;
  onJumpToReconciliation: () => void;
  onJumpToOnboarding: () => void;
  onJumpToCompliance: () => void;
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [domainInput, setDomainInput] = useState<string>('https://247rides.ai.studio');
  const [editingDomain, setEditingDomain] = useState<boolean>(false);
  const [qrPreviews, setQrPreviews] = useState<Record<string, string>>({});
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const activeLiveDomain = useMemo(() => {
    const raw =
      readiness?.appUrl.publicDomain ||
      readiness?.appUrl.value ||
      domainInput ||
      'https://247rides.ai.studio';
    return raw.trim().replace(/\/$/, '');
  }, [readiness, domainInput]);

  const regeneratedQrItems = useMemo(
    () => [
      {
        key: 'qr_website',
        title: 'Website QR',
        filename: '247-rides-website-qr.png',
        url: activeLiveDomain,
      },
      {
        key: 'qr_rider',
        title: 'Rider App QR',
        filename: '247-rides-rider-app-qr.png',
        url: `${activeLiveDomain}/get-app?app=rider`,
      },
      {
        key: 'qr_driver',
        title: 'Driver App QR',
        filename: '247-rides-driver-app-qr.png',
        url: `${activeLiveDomain}/get-app?app=driver`,
      },
      {
        key: 'qr_admin',
        title: 'Admin App QR',
        filename: '247-rides-admin-app-qr.png',
        url: `${activeLiveDomain}/?app=admin`,
      },
    ],
    [activeLiveDomain]
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      regeneratedQrItems.map(async (item) => {
        try {
          const dataUrl = await QRCode.toDataURL(item.url, {
            width: 600,
            margin: 2,
            errorCorrectionLevel: 'H',
            color: { dark: '#0f172a', light: '#ffffff' },
          });
          return [item.key, dataUrl] as const;
        } catch {
          return [item.key, ''] as const;
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      setQrPreviews(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [regeneratedQrItems]);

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
      const snap = data as LaunchReadinessSnapshot;
      setReadiness(snap);
      setDomainInput(snap.appUrl.publicDomain || snap.appUrl.value || 'https://247rides.ai.studio');
    } catch {
      setErrorMsg('Network error loading launch readiness.');
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    void loadReadiness();
  }, [loadReadiness]);

  const handleSavePublicDomain = async () => {
    const trimmed = domainInput.trim();
    if (!trimmed) {
      setErrorMsg('Please enter a valid https:// domain URL.');
      return;
    }
    setBusyAction('save_domain');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch('/api/admin/share-links', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ websiteUrl: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not update the live domain URL.');
        return;
      }
      setEditingDomain(false);
      setNoticeMsg(`Live QR & share-link domain updated to ${data.websiteUrl || trimmed}.`);
      await loadReadiness();
    } catch {
      setErrorMsg('Network error saving live domain URL.');
    } finally {
      setBusyAction(null);
    }
  };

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

  const handleRestoreBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusyAction('backup_restore');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);
      const res = await fetch('/api/admin/backup/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(parsed),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Unable to restore backup file.');
        return;
      }
      const restoredUsers = Number(data.restoredUsers || 0);
      const restoredDrivers = Number(data.restoredDrivers || 0);
      setNoticeMsg(
        restoredUsers > 0 || restoredDrivers > 0
          ? `Restored ${restoredUsers} missing account(s) and ${restoredDrivers} missing driver profile(s) from ${file.name}. Existing profiles were kept untouched.`
          : `All profiles in ${file.name} are already present in the database. Nothing was overwritten.`
      );
      await onRefresh();
      await loadReadiness();
    } catch {
      setErrorMsg('Invalid JSON backup file. Please select an exported 247rides-backup JSON file.');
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
  const passwordReadyDriversCount = approvedDrivers.filter((d) => d.hasPassword).length;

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

      {/* 1. LIVE PRODUCTION STATUS — PERMANENT PROFILE PROTECTION */}
      <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/60 p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Lock className="h-5 w-5 text-emerald-700" />
              <h2 className="text-lg font-extrabold text-slate-900">
                LIVE PRODUCTION MODE — Permanent Profile Protection Active
              </h2>
            </div>
            <p className="text-xs text-slate-700 max-w-3xl leading-relaxed">
              Full password authentication is always enforced across Rider, Driver, and Admin portals.
              Saved Admin, Driver, and Rider profiles and trip records are never automatically
              erased and can only be edited or deleted individually by an authorized Admin.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 rounded-xl border border-emerald-400 bg-white px-4 py-2.5 text-xs font-extrabold text-emerald-800 shrink-0">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            Permanent Profile Protection Active
          </div>
        </div>
      </div>

      {/* 2. FOUR LAUNCH PILLARS */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* SquareUp Direct In-App Credit / Debit Card Processing */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Landmark className="h-4 w-4 text-emerald-700" />
              SquareUp In-App Card Processing
            </div>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                readiness.square.connected && readiness.square.cardProcessingEnabled
                  ? 'bg-emerald-100 text-emerald-800'
                  : readiness.square.configured
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-slate-100 text-slate-700'
              }`}
            >
              {readiness.square.connected && readiness.square.cardProcessingEnabled
                ? `Live (${readiness.square.environment})`
                : readiness.square.configured
                  ? 'Check Credentials'
                  : 'Enter 4 Secrets'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {[
              { key: 'SQUARE_ACCESS_TOKEN', ok: readiness.square.hasAccessToken },
              { key: 'SQUARE_APPLICATION_ID', ok: readiness.square.hasApplicationId },
              { key: 'SQUARE_LOCATION_ID', ok: readiness.square.hasLocationId },
              { key: 'SQUARE_ENVIRONMENT', ok: readiness.square.hasEnvironment },
            ].map((item) => (
              <div
                key={item.key}
                className={`rounded-lg border px-2 py-1.5 flex items-center justify-between gap-1 ${
                  item.ok
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                    : 'border-amber-200 bg-amber-50/70 text-amber-900'
                }`}
              >
                <code className="font-mono text-[10px] font-bold truncate">{item.key}</code>
                <span className="font-extrabold shrink-0">{item.ok ? 'Set' : 'Missing'}</span>
              </div>
            ))}
          </div>

          <div className="text-xs text-slate-600 space-y-1">
            <div className="flex items-center justify-between">
              <span>Environment</span>
              <span className="font-bold uppercase text-slate-900">
                {readiness.square.environment}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Square Location</span>
              <span className="font-bold text-slate-900 truncate max-w-[200px]">
                {readiness.square.locationName || readiness.square.locationId || 'Not connected'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Checkout Flow</span>
              <span className="font-bold text-emerald-700">
                Embedded In-App (No Redirect)
              </span>
            </div>
          </div>

          {readiness.square.error && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] font-bold text-amber-950 leading-relaxed">
              {readiness.square.error}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700 leading-relaxed">
            Enter your 4 Production Square keys in <strong>Settings → Secrets</strong> (
            <code className="font-mono">SQUARE_ACCESS_TOKEN</code>,{' '}
            <code className="font-mono">SQUARE_APPLICATION_ID</code>,{' '}
            <code className="font-mono">SQUARE_LOCATION_ID</code>, and{' '}
            <code className="font-mono">SQUARE_ENVIRONMENT</code> ={' '}
            <code className="font-mono">production</code>). Cards charge directly inside 24/7 Rides
            when the rider clicks Pay — never redirecting to squareup.com.
          </div>
          <button
            type="button"
            onClick={onJumpToReconciliation}
            className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
          >
            Open Driver Checkout &amp; Square Status →
          </button>
        </div>

        {/* App URL & Redirects */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Globe className="h-4 w-4 text-blue-600" />
              Live Domain URLs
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
            QR codes, rider share links, and app install links point to your primary live domain
            below. You can also set <code className="font-mono">APP_URL</code> in{' '}
            <strong>Settings → Secrets</strong> to{' '}
            <code className="font-mono font-bold">https://247rides.ai.studio</code>.
          </p>

          <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-blue-900">
                Primary Live Domain (QR Codes &amp; Share Links)
              </span>
              {!editingDomain && (
                <button
                  type="button"
                  onClick={() => setEditingDomain(true)}
                  className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                >
                  Edit
                </button>
              )}
            </div>
            {editingDomain ? (
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  placeholder="https://247rides.ai.studio"
                  className="flex-1 rounded-lg border border-blue-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  disabled={busyAction === 'save_domain'}
                  onClick={() => void handleSavePublicDomain()}
                  className="rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === 'save_domain' ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingDomain(false);
                    setDomainInput(
                      readiness.appUrl.publicDomain ||
                        readiness.appUrl.value ||
                        'https://247rides.ai.studio'
                    );
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate font-mono text-[11px] font-bold text-blue-950">
                  {readiness.appUrl.publicDomain ||
                    readiness.appUrl.value ||
                    'https://247rides.ai.studio'}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      'publicdomain',
                      readiness.appUrl.publicDomain ||
                        readiness.appUrl.value ||
                        'https://247rides.ai.studio'
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-bold text-blue-800 hover:bg-blue-50 cursor-pointer"
                >
                  {copiedKey === 'publicdomain' ? (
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
            )}
          </div>

          {/* 4 Regenerated QR Codes for Primary Live Link */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            {regeneratedQrItems.map((item) => {
              const imgUrl = qrPreviews[item.key];
              return (
                <div
                  key={item.key}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 flex flex-col items-center text-center gap-1.5"
                >
                  <div className="text-[11px] font-extrabold text-slate-900">{item.title}</div>
                  {imgUrl ? (
                    <img
                      src={imgUrl}
                      alt={item.title}
                      className="h-24 w-24 rounded-lg border border-slate-200 bg-white p-1"
                    />
                  ) : (
                    <div className="h-24 w-24 rounded-lg bg-slate-200 animate-pulse" />
                  )}
                  <code className="w-full truncate font-mono text-[10px] text-slate-600" title={item.url}>
                    {item.url}
                  </code>
                  <div className="flex w-full items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText(item.key, item.url)}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      {copiedKey === item.key ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy
                        </>
                      )}
                    </button>
                    {imgUrl && (
                      <a
                        href={imgUrl}
                        download={item.filename}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-blue-700 px-2 py-1 text-[10px] font-bold text-white hover:bg-blue-800"
                      >
                        <Download className="h-3 w-3" /> PNG
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {readiness.appUrl.hostingOrigin &&
            readiness.appUrl.hostingOrigin !==
              (readiness.appUrl.publicDomain || readiness.appUrl.value) && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                <div className="text-[11px] font-bold text-slate-700">
                  Connected Hosting Origin (`APP_URL`)
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate font-mono text-[11px] text-slate-700">
                    {readiness.appUrl.hostingOrigin}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText('appurl', readiness.appUrl.hostingOrigin || '')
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
            )}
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
            Admin, Driver, and Rider profiles sync permanently to Cloud Firestore when Permanent
            Cloud Backup is connected at the top of the Admin Portal.
          </p>
        </div>

        {/* Database & JSON Backup / Non-Destructive Restore */}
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
          <p className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
            Connect <strong>Permanent Cloud Backup</strong> above for automatic reboot/republish
            recovery, or download/restore a full JSON snapshot anytime below (Restore only adds
            missing profiles and never overwrites existing accounts).
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction === 'backup_export'}
              onClick={() => void handleDownloadBackup()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              {busyAction === 'backup_export' ? 'Preparing Snapshot...' : 'Download Full JSON Backup'}
            </button>
            <input
              ref={restoreInputRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleRestoreBackupFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={busyAction === 'backup_restore'}
              onClick={() => restoreInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-600 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              {busyAction === 'backup_restore' ? 'Restoring...' : 'Restore From JSON Backup'}
            </button>
          </div>
        </div>
      </div>

      {/* 3. DRIVER LOGIN & APPROVAL READINESS */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Driver Approval &amp; Login Readiness ({approvedDrivers.length}/
              {readiness.drivers.length} Approved · {passwordReadyDriversCount}/
              {approvedDrivers.length} Passwords Set)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Every approved driver sets their own personal login password on first sign-in. Driver
              payouts are distributed manually by Admin in Reconciliation.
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
                <th className="px-4 py-3">Payout Method</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {readiness.drivers.map((drv) => (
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
                    <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                      Manual Payout by Admin
                    </span>
                  </td>
                </tr>
              ))}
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
