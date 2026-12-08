import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Flame,
  Globe,
  Laptop,
  MessageSquare,
  Save,
  Share2,
  Shield,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';

export type QRShareTab = 'website' | 'rider' | 'driver' | 'admin' | 'firebase';
type QRPlatformMode = 'auto' | 'apple' | 'android';

interface QRShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultTab?: QRShareTab;
  isAdmin?: boolean;
  adminAuthToken?: string | null;
  mobileAppOnly?: boolean;
}

export const QRShareModal: React.FC<QRShareModalProps> = ({
  isOpen,
  onClose,
  defaultTab = 'rider',
  isAdmin = false,
  adminAuthToken = null,
  mobileAppOnly = false,
}) => {
  const resolvedDefaultTab: QRShareTab =
    mobileAppOnly && (defaultTab === 'website' || defaultTab === 'firebase' || defaultTab === 'admin')
      ? 'rider'
      : defaultTab;
  const [tab, setTab] = useState<QRShareTab>(resolvedDefaultTab);
  const [platform, setPlatform] = useState<QRPlatformMode>('auto');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);

  const liveOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://247rides.ai.studio';
  const [savedWebsiteUrl, setSavedWebsiteUrl] = useState<string>('');
  const [savedFirebaseWebUrl, setSavedFirebaseWebUrl] = useState<string>('');
  const [savedIosStoreUrl, setSavedIosStoreUrl] = useState<string>('');
  const [savedAndroidStoreUrl, setSavedAndroidStoreUrl] = useState<string>('');
  const [websiteInput, setWebsiteInput] = useState<string>('');
  const [firebaseInput, setFirebaseInput] = useState<string>('');
  const [iosStoreInput, setIosStoreInput] = useState<string>('');
  const [androidStoreInput, setAndroidStoreInput] = useState<string>('');
  const [savingLinks, setSavingLinks] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const nextTab: QRShareTab =
      mobileAppOnly && (defaultTab === 'website' || defaultTab === 'firebase' || defaultTab === 'admin')
        ? 'rider'
        : defaultTab;
    setTab(nextTab);
    if (nextTab === 'rider' || nextTab === 'driver' || nextTab === 'admin') {
      setPlatform('auto');
    }
  }, [defaultTab, mobileAppOnly]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    fetch('/api/public/share-links')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            websiteUrl?: string;
            firebaseWebUrl?: string;
            iosAppStoreUrl?: string;
            androidPlayStoreUrl?: string;
          } | null
        ) => {
          if (!active || !data) return;
          const w = (data.websiteUrl || '').trim();
          const f = (data.firebaseWebUrl || '').trim();
          const ios = (data.iosAppStoreUrl || '').trim();
          const android = (data.androidPlayStoreUrl || '').trim();
          setSavedWebsiteUrl(w);
          setSavedFirebaseWebUrl(f);
          setSavedIosStoreUrl(ios);
          setSavedAndroidStoreUrl(android);
          setWebsiteInput(w);
          setFirebaseInput(f);
          setIosStoreInput(ios);
          setAndroidStoreInput(android);
        }
      )
      .catch(() => {
        // Fallback cleanly to current origin
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const effectiveWebsiteBase = (
    websiteInput.trim() ||
    savedWebsiteUrl ||
    'https://247rides.ai.studio'
  ).replace(/\/$/, '');
  const effectiveFirebaseUrl = (
    firebaseInput.trim() ||
    savedFirebaseWebUrl ||
    liveOrigin
  ).replace(/\/$/, '');
  const effectiveIosStoreUrl = (iosStoreInput.trim() || savedIosStoreUrl).replace(/\/$/, '');
  const effectiveAndroidStoreUrl = (androidStoreInput.trim() || savedAndroidStoreUrl).replace(
    /\/$/,
    ''
  );

  // QR target URLs regenerated from the live primary website link (https://247rides.ai.studio):
  //  - Website: https://247rides.ai.studio
  //  - Rider App: Smart OS /get-app?app=rider (or direct iOS / Android install link)
  //  - Driver App: Smart OS /get-app?app=driver (or direct iOS / Android install link)
  //  - Admin App: Direct /?app=admin (or iOS / Android Home Screen install link)
  const targetUrl = (() => {
    if (tab === 'website') return effectiveWebsiteBase;
    if (tab === 'firebase') return effectiveFirebaseUrl;
    if (tab === 'admin') {
      if (platform === 'apple') {
        return `${effectiveWebsiteBase}/?app=admin&mobile=1&install=ios`;
      }
      if (platform === 'android') {
        return `${effectiveWebsiteBase}/?app=admin&mobile=1&install=android`;
      }
      return `${effectiveWebsiteBase}/?app=admin`;
    }
    if (platform === 'auto') {
      return `${effectiveWebsiteBase}/get-app?app=${tab}`;
    }
    if (platform === 'apple') {
      if (tab === 'rider' && effectiveIosStoreUrl) return effectiveIosStoreUrl;
      return `${effectiveWebsiteBase}/?app=${tab}&mobile=1&install=ios&platform=apple&signup=1`;
    }
    if (tab === 'rider' && effectiveAndroidStoreUrl) return effectiveAndroidStoreUrl;
    return `${effectiveWebsiteBase}/?app=${tab}&mobile=1&install=android&platform=android&signup=1`;
  })();

  const allFourQrLinks = [
    {
      id: 'website' as const,
      label: 'Website QR',
      filename: '247-rides-website-qr.png',
      url: effectiveWebsiteBase,
    },
    {
      id: 'rider' as const,
      label: 'Rider App QR',
      filename: '247-rides-rider-app-qr.png',
      url: `${effectiveWebsiteBase}/get-app?app=rider`,
    },
    {
      id: 'driver' as const,
      label: 'Driver App QR',
      filename: '247-rides-driver-app-qr.png',
      url: `${effectiveWebsiteBase}/get-app?app=driver`,
    },
    {
      id: 'admin' as const,
      label: 'Admin App QR',
      filename: '247-rides-admin-app-qr.png',
      url: `${effectiveWebsiteBase}/?app=admin`,
    },
  ];

  useEffect(() => {
    if (!isOpen || !targetUrl) return;
    QRCode.toDataURL(targetUrl, {
      width: 600,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [isOpen, targetUrl]);

  if (!isOpen) return null;

  const smsText =
    tab === 'website'
      ? `Visit 24/7 Rides Mansfield, Ohio online: ${targetUrl}`
      : tab === 'firebase'
        ? `Open the 24/7 Rides Firebase Web Portal: ${targetUrl}`
        : tab === 'admin'
          ? `Open the 24/7 Rides Admin App: ${targetUrl}`
          : tab === 'rider'
            ? platform === 'auto'
              ? `Get 24/7 Rides in Mansfield, Ohio! Opens Apple iOS / Android app download on phones, or the 24/7 Rides website on a computer: ${targetUrl}`
              : `Ride local in Mansfield, Ohio with 24/7 Rides! Download & sign up (${platform === 'apple' ? 'Apple iOS' : 'Android'}): ${targetUrl}`
            : platform === 'auto'
              ? `Drive with 24/7 Rides in Mansfield, Ohio! Smart app & website link: ${targetUrl}`
              : `Drive with 24/7 Rides in Mansfield, Ohio! Open Driver App (${platform === 'apple' ? 'Apple iOS' : 'Android'}): ${targetUrl}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopied(true);
      setShareFeedback('Link copied to clipboard.');
      setTimeout(() => {
        setCopied(false);
        setShareFeedback(null);
      }, 2200);
    } catch {
      setShareFeedback('Copy failed — please copy the link shown below.');
    }
  };

  const handleNativeShare = async () => {
    const shareTitle =
      tab === 'firebase'
        ? '24/7 Rides — Firebase Web Portal'
        : tab === 'website'
          ? '24/7 Rides — Mansfield, Ohio Website'
          : tab === 'admin'
            ? '24/7 Rides — Admin App'
            : tab === 'driver'
              ? '24/7 Rides — Driver App'
              : '24/7 Rides — Rider App Download';

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: shareTitle,
          text: smsText,
          url: targetUrl,
        });
        setShareFeedback('Shared successfully.');
        setTimeout(() => setShareFeedback(null), 2200);
        return;
      } catch {
        // User cancelled or share unsupported — fall back to copy
      }
    }
    await handleCopy();
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    const suffix =
      tab === 'rider' || tab === 'driver' || tab === 'admin' ? `${tab}-${platform}` : tab;
    link.download = `247-rides-${suffix}-qr.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleDownloadSpecificQr = async (url: string, filename: string) => {
    try {
      const dataUrl = await QRCode.toDataURL(url, {
        width: 600,
        margin: 2,
        errorCorrectionLevel: 'H',
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setShareFeedback(`Downloaded ${filename}`);
      setTimeout(() => setShareFeedback(null), 2200);
    } catch {
      setShareFeedback('Could not generate QR PNG download.');
    }
  };

  const handleSaveLinks = async () => {
    if (!isAdmin || !adminAuthToken) return;
    setSavingLinks(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const res = await fetch('/api/admin/share-links', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminAuthToken}`,
        },
        body: JSON.stringify({
          websiteUrl: websiteInput.trim(),
          firebaseWebUrl: firebaseInput.trim(),
          iosAppStoreUrl: iosStoreInput.trim(),
          androidPlayStoreUrl: androidStoreInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error || 'Could not save share links.');
      } else {
        setSavedWebsiteUrl(data.websiteUrl || '');
        setSavedFirebaseWebUrl(data.firebaseWebUrl || '');
        setSavedIosStoreUrl(data.iosAppStoreUrl || '');
        setSavedAndroidStoreUrl(data.androidPlayStoreUrl || '');
        setSaveMessage('Website, App Store, Google Play & Firebase links saved for all QR codes.');
      }
    } catch {
      setSaveError('Network error while saving links.');
    } finally {
      setSavingLinks(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/pwa-192x192.png"
              alt="24/7 Rides App Icon"
              className="h-11 w-11 rounded-xl border border-slate-200 bg-white object-contain p-0.5 shadow-xs shrink-0"
            />
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                {mobileAppOnly
                  ? '24/7 Rides — Rider & Driver Phone App'
                  : '24/7 Rides — Website & App QR Codes'}
              </h2>
              <p className="text-[11px] text-slate-600">
                {mobileAppOnly
                  ? 'iOS & Android downloadable app · Riders & Drivers'
                  : `Regenerated for ${effectiveWebsiteBase} · Website, Rider, Driver & Admin Apps`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
            aria-label="Close QR share modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* QR Switcher: Website, Rider App, Driver App, Admin App (+ Firebase Web) */}
        <div
          className={`mt-4 grid gap-1 rounded-xl bg-slate-100 p-1 ${
            mobileAppOnly ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-5'
          }`}
        >
          {(mobileAppOnly
            ? ([
                { id: 'rider', label: 'Rider App', icon: Smartphone },
                { id: 'driver', label: 'Driver App', icon: Smartphone },
              ] as const)
            : ([
                { id: 'website', label: 'Website', icon: Globe },
                { id: 'rider', label: 'Rider App', icon: Smartphone },
                { id: 'driver', label: 'Driver App', icon: Smartphone },
                { id: 'admin', label: 'Admin App', icon: Shield },
                { id: 'firebase', label: 'Firebase', icon: Flame },
              ] as const)
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  if (item.id === 'rider' || item.id === 'driver' || item.id === 'admin') {
                    setPlatform('auto');
                  }
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-2 px-2 text-xs font-bold transition-colors cursor-pointer ${
                  tab === item.id
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Smart Auto-Detect vs Apple iOS vs Android Switcher (for Rider / Driver / Admin app tabs) */}
        {(tab === 'rider' || tab === 'driver' || tab === 'admin') && (
          <div className="mt-3 space-y-2.5">
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setPlatform('auto')}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-bold transition-colors cursor-pointer ${
                  platform === 'auto'
                    ? 'border-blue-700 bg-blue-50 text-blue-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>{tab === 'admin' ? 'All Devices' : 'Smart OS'}</span>
              </button>
              <button
                type="button"
                onClick={() => setPlatform('apple')}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  platform === 'apple'
                    ? 'border-blue-700 bg-blue-50 text-blue-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" />
                <span>Apple iOS</span>
              </button>
              <button
                type="button"
                onClick={() => setPlatform('android')}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  platform === 'android'
                    ? 'border-blue-700 bg-blue-50 text-blue-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" />
                <span>Android</span>
              </button>
            </div>

            {platform === 'auto' && tab !== 'admin' && (
              <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-slate-700 space-y-1.5">
                <div className="font-bold text-blue-900">
                  Automatic OS Detection When Scanned:
                </div>
                <div className="flex items-center gap-2">
                  <Smartphone className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                  <span>
                    <strong>iPhone / iPad (iOS)</strong> →{' '}
                    {tab === 'rider' && effectiveIosStoreUrl
                      ? 'Apple App Store Download'
                      : `24/7 Rides ${tab === 'driver' ? 'Driver' : 'Rider'} iOS App`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Smartphone className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                  <span>
                    <strong>Android Phone</strong> →{' '}
                    {tab === 'rider' && effectiveAndroidStoreUrl
                      ? 'Google Play Store Download'
                      : `24/7 Rides ${tab === 'driver' ? 'Driver' : 'Rider'} Android App`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Laptop className="h-3.5 w-3.5 text-slate-700 shrink-0" />
                  <span>
                    <strong>Computer (Windows / Mac / Desktop)</strong> → 24/7 Rides Website (
                    {tab === 'driver' ? 'Driver Portal' : 'Rider Portal'})
                  </span>
                </div>
              </div>
            )}

            {platform === 'auto' && tab === 'admin' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 flex items-start gap-2">
                <Shield className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                <span>
                  Opens the <strong>24/7 Rides Admin Portal</strong> directly on iPhone, Android, or
                  Desktop (<code className="font-mono">{effectiveWebsiteBase}/?app=admin</code>).
                  Authorized Admin phone &amp; password sign-in is still required.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Website / Firebase Web Link Input (editable for Admin save or live preview) */}
        {(tab === 'website' || tab === 'firebase') && (
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
            <label className="block font-bold text-slate-800">
              {tab === 'firebase'
                ? 'Firebase Web URL (e.g. https://your-project.web.app)'
                : 'Website URL (used for Computer OS QR scans & Website QR)'}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="url"
                value={tab === 'firebase' ? firebaseInput : websiteInput}
                onChange={(e) => {
                  if (tab === 'firebase') {
                    setFirebaseInput(e.target.value);
                  } else {
                    setWebsiteInput(e.target.value);
                  }
                  setSaveMessage(null);
                  setSaveError(null);
                }}
                placeholder={tab === 'firebase' ? 'https://your-project.web.app' : liveOrigin}
                className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              {isAdmin && adminAuthToken && (
                <button
                  type="button"
                  disabled={savingLinks}
                  onClick={handleSaveLinks}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingLinks ? 'Saving...' : 'Save'}
                </button>
              )}
            </div>
            {saveMessage && <div className="text-[11px] font-bold text-emerald-700">{saveMessage}</div>}
            {saveError && <div className="text-[11px] font-bold text-red-700">{saveError}</div>}
          </div>
        )}

        {/* Admin App Store & Google Play Store Links Configuration (visible on Rider tab for Admins) */}
        {isAdmin && adminAuthToken && tab === 'rider' && (
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
            <div className="font-bold text-slate-800">
              App Store &amp; Google Play Redirect Links (Optional — Blank Uses Built-In iOS/Android Install)
            </div>
            <div className="grid grid-cols-1 gap-2">
              <input
                type="url"
                value={iosStoreInput}
                onChange={(e) => {
                  setIosStoreInput(e.target.value);
                  setSaveMessage(null);
                  setSaveError(null);
                }}
                placeholder="Apple App Store URL (e.g. https://apps.apple.com/app/24-7-rides/...)"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <input
                type="url"
                value={androidStoreInput}
                onChange={(e) => {
                  setAndroidStoreInput(e.target.value);
                  setSaveMessage(null);
                  setSaveError(null);
                }}
                placeholder="Google Play Store URL (e.g. https://play.google.com/store/apps/details?id=com.rides247.mansfield)"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">
                Desktop/Computer scans always go to your 24/7 Rides website.
              </span>
              <button
                type="button"
                disabled={savingLinks}
                onClick={handleSaveLinks}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Save className="h-3.5 w-3.5" />
                {savingLinks ? 'Saving...' : 'Save Links'}
              </button>
            </div>
            {saveMessage && <div className="text-[11px] font-bold text-emerald-700">{saveMessage}</div>}
            {saveError && <div className="text-[11px] font-bold text-red-700">{saveError}</div>}
          </div>
        )}

        {/* QR Display */}
        <div className="mt-4 flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50 p-5">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`24/7 Rides ${tab} QR code`}
              className="h-52 w-52 rounded-xl bg-white p-2 shadow-xs border border-slate-200"
            />
          ) : (
            <div className="h-52 w-52 animate-pulse rounded-xl bg-slate-200" />
          )}

          <div className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-center">
            <div className="text-xs font-extrabold text-slate-900">
              {tab === 'website'
                ? '24/7 Rides — Official Website QR'
                : tab === 'firebase'
                  ? '24/7 Rides — Firebase Web Link QR'
                  : tab === 'admin'
                    ? platform === 'auto'
                      ? '24/7 Rides — Admin App QR'
                      : `24/7 Rides — Admin App (${platform === 'apple' ? 'Apple iOS' : 'Android'})`
                    : tab === 'rider'
                      ? platform === 'auto'
                        ? '24/7 Rides — Smart OS Rider App & Website QR'
                        : `24/7 Rides — Rider App (${platform === 'apple' ? 'Apple iOS' : 'Android'})`
                      : platform === 'auto'
                        ? '24/7 Rides — Smart OS Driver App QR'
                        : `24/7 Rides — Driver App (${platform === 'apple' ? 'Apple iOS' : 'Android'})`}
            </div>
            <a
              href={targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center justify-center gap-1 font-mono text-[11px] text-blue-700 hover:underline break-all"
            >
              <span>{targetUrl}</span>
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>
          </div>
        </div>

        {shareFeedback && (
          <div className="mt-2.5 text-center text-xs font-bold text-emerald-700">
            {shareFeedback}
          </div>
        )}

        {/* Share, Text (SMS), Copy Link, Download QR PNG */}
        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-3 py-2.5 text-xs font-bold text-white hover:bg-blue-800 transition-colors cursor-pointer"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
            {copied
              ? 'Link Copied'
              : tab === 'firebase'
                ? 'Copy Firebase Link'
                : tab === 'rider'
                  ? 'Copy Smart QR Link'
                  : 'Copy Link'}
          </button>
          <button
            type="button"
            onClick={handleNativeShare}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-bold text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Share2 className="h-4 w-4" />
            {tab === 'firebase' ? 'Share Firebase Web' : 'Share Link'}
          </button>
          <a
            href={`sms:?&body=${encodeURIComponent(smsText)}`}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 transition-colors"
          >
            <MessageSquare className="h-3.5 w-3.5 text-blue-700" />
            Share via Text (SMS)
          </a>
          <button
            type="button"
            onClick={handleDownloadQr}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-emerald-700" />
            Download QR PNG
          </button>
        </div>

        {/* 1-Click Download All 4 Regenerated QR Codes for Live Link */}
        {!mobileAppOnly && (
          <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/60 p-3">
            <div className="text-xs font-bold text-slate-900">
              All 4 Regenerated QR Codes ({effectiveWebsiteBase})
            </div>
            <p className="mt-0.5 text-[11px] text-slate-600">
              Download print-ready high-resolution PNG QR codes for your website, Rider App, Driver
              App, and Admin App.
            </p>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              {allFourQrLinks.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleDownloadSpecificQr(item.url, item.filename)}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-800 hover:bg-blue-50 hover:border-blue-400 transition-colors cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Admin 1-Click Download of Apple App Store & Google Play Store Brand Icon Assets */}
        {isAdmin && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-xs font-bold text-slate-900">
              Apple App Store &amp; Google Play Store Brand Icons (24/7 Rides)
            </div>
            <p className="mt-0.5 text-[11px] text-slate-600">
              Ready-to-upload store assets generated from your 24/7 Rides logo (Bundle ID: <code className="font-mono">com.rides247.mansfield</code>).
            </p>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <a
                href="/apple-app-store-1024x1024.png"
                download="247-rides-apple-app-store-1024x1024.png"
                className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-800 hover:bg-blue-50 hover:border-blue-300 transition-colors"
              >
                <Download className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                Apple Store 1024×1024
              </a>
              <a
                href="/google-play-icon-512x512.png"
                download="247-rides-google-play-512x512.png"
                className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-800 hover:bg-emerald-50 hover:border-emerald-300 transition-colors"
              >
                <Download className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                Google Play 512×512
              </a>
              <a
                href="/google-play-feature-1024x500.png"
                download="247-rides-google-play-feature-1024x500.png"
                className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-800 hover:bg-emerald-50 hover:border-emerald-300 transition-colors"
              >
                <Download className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                Play Feature 1024×500
              </a>
              <a
                href="/apple-touch-icon.png"
                download="247-rides-ios-home-180x180.png"
                className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-800 hover:bg-blue-50 hover:border-blue-300 transition-colors"
              >
                <Download className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                iOS Home Icon 180×180
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
