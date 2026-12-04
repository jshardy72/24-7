import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  MoreVertical,
  Share,
  WifiOff,
  X,
} from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

type ShortcutWorkspace = 'rider' | 'driver' | 'admin';
type ShortcutGuideTab = 'chrome' | 'safari';

const COMPANY_LOGO_ICON = '/apple-touch-icon.png?v=247logo';
const COMPANY_LOGO_ICON_192 = '/pwa-192x192.png?v=247logo';

interface AppShareLinks {
  websiteUrl: string;
  iosAppStoreUrl: string;
  androidPlayStoreUrl: string;
}

function useAppDownloadLinks(): AppShareLinks {
  const [links, setLinks] = useState<AppShareLinks>({
    websiteUrl: '',
    iosAppStoreUrl: '',
    androidPlayStoreUrl: '',
  });

  useEffect(() => {
    let active = true;
    fetch('/api/public/share-links')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            websiteUrl?: string;
            iosAppStoreUrl?: string;
            androidPlayStoreUrl?: string;
          } | null
        ) => {
          if (!active || !data) return;
          setLinks({
            websiteUrl: (data.websiteUrl || '').trim().replace(/\/$/, ''),
            iosAppStoreUrl: (data.iosAppStoreUrl || '').trim(),
            androidPlayStoreUrl: (data.androidPlayStoreUrl || '').trim(),
          });
        }
      )
      .catch(() => {
        // Fallback to live origin routes
      });
    return () => {
      active = false;
    };
  }, []);

  return links;
}

interface PWAInstallButtonProps {
  onOpenQRModal?: () => void;
  autoPromptPlatform?: 'ios' | 'android' | null;
  workspace?: ShortcutWorkspace;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  onOpenQRModal,
  autoPromptPlatform = null,
  workspace = 'rider',
}) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isIOSChrome,
    isAndroid,
    isChrome,
    isSafari,
    install,
  } = usePWAInstall();
  const [showShortcutModal, setShowShortcutModal] = useState(false);
  const [activeTab, setActiveTab] = useState<ShortcutGuideTab>('chrome');
  const storeLinks = useAppDownloadLinks();

  // Default the guide tab to the user's actual browser (Safari vs Chrome)
  useEffect(() => {
    if (isSafari && !isChrome) {
      setActiveTab('safari');
    } else if (isChrome || isAndroid) {
      setActiveTab('chrome');
    } else if (isIOS) {
      setActiveTab(isIOSChrome ? 'chrome' : 'safari');
    }
  }, [isSafari, isChrome, isAndroid, isIOS, isIOSChrome]);

  // Auto-surface install / Home Screen shortcut sheet when arriving via /get-app QR
  useEffect(() => {
    if (isInstalled || !autoPromptPlatform) return;
    setActiveTab(autoPromptPlatform === 'ios' && !isIOSChrome ? 'safari' : 'chrome');
    setShowShortcutModal(true);
  }, [autoPromptPlatform, isInstalled, isIOSChrome]);

  if (isInstalled) return null;

  const liveOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://247rides.ai.studio';
  const baseUrl = storeLinks.websiteUrl || 'https://247rides.ai.studio' || liveOrigin;

  const riderDownloadHref = isIOS && storeLinks.iosAppStoreUrl
    ? storeLinks.iosAppStoreUrl
    : isAndroid && storeLinks.androidPlayStoreUrl
      ? storeLinks.androidPlayStoreUrl
      : `${baseUrl}/get-app?app=rider`;

  const driverDownloadHref = isIOS && storeLinks.iosAppStoreUrl
    ? storeLinks.iosAppStoreUrl
    : isAndroid && storeLinks.androidPlayStoreUrl
      ? storeLinks.androidPlayStoreUrl
      : `${baseUrl}/get-app?app=driver`;

  const roleLabel =
    workspace === 'driver'
      ? 'Driver App'
      : workspace === 'rider'
        ? 'Rider App'
        : 'Rider & Driver App';
  const shortcutIconName =
    workspace === 'driver'
      ? '24/7 Driver'
      : workspace === 'rider'
        ? '24/7 Rider'
        : '24/7 Rides';

  const handlePrimaryClick = () => {
    setShowShortcutModal(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handlePrimaryClick}
        className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        title="Download 24/7 Rides App or add the official 24/7 Rides logo icon as a Home Screen shortcut (Chrome & Safari)"
      >
        <img
          src={COMPANY_LOGO_ICON_192}
          alt="24/7 Rides"
          className="h-5 w-5 rounded-md bg-white object-contain p-0.5 shrink-0"
        />
        <span>Download App</span>
      </button>

      {showShortcutModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 sm:p-6 shadow-xl border border-slate-200 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <img
                  src={COMPANY_LOGO_ICON}
                  alt="24/7 Rides Company App Icon"
                  className="h-14 w-14 rounded-2xl border border-slate-200 bg-white object-contain p-0.5 shadow-sm shrink-0"
                />
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 leading-tight">
                    24/7 Rides Phone App
                  </h3>
                  <p className="text-[11px] font-semibold text-blue-700">
                    Download Links &amp; Home Screen Icon · {roleLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowShortcutModal(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
                aria-label="Close app download and Home Screen shortcut modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Section 1: App Download Links (uses the app's official download links) */}
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
              <div className="text-xs font-extrabold text-slate-900">
                Download 24/7 Rides App Links
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <a
                  href={riderDownloadHref}
                  target={riderDownloadHref.startsWith(liveOrigin) ? undefined : '_blank'}
                  rel={riderDownloadHref.startsWith(liveOrigin) ? undefined : 'noopener noreferrer'}
                  className="flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-3 py-2.5 text-xs font-bold text-white hover:bg-blue-800 transition-colors"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span>Rider App Link</span>
                  <ExternalLink className="h-3 w-3 shrink-0 opacity-80" />
                </a>
                <a
                  href={driverDownloadHref}
                  target={driverDownloadHref.startsWith(liveOrigin) ? undefined : '_blank'}
                  rel={driverDownloadHref.startsWith(liveOrigin) ? undefined : 'noopener noreferrer'}
                  className="flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-bold text-white hover:bg-slate-800 transition-colors"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span>Driver App Link</span>
                  <ExternalLink className="h-3 w-3 shrink-0 opacity-80" />
                </a>
              </div>

              {(storeLinks.iosAppStoreUrl || storeLinks.androidPlayStoreUrl) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {storeLinks.iosAppStoreUrl && (
                    <a
                      href={storeLinks.iosAppStoreUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white py-2 px-2.5 text-[11px] font-bold text-slate-900 hover:bg-slate-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Apple App Store
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {storeLinks.androidPlayStoreUrl && (
                    <a
                      href={storeLinks.androidPlayStoreUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 py-2 px-2.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Google Play Store
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Section 2: Home Screen Shortcut using ONLY the Official 24/7 Rides Logo Icon */}
            <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/60 p-3.5 space-y-3">
              <div className="flex items-center gap-3">
                <div className="flex flex-col items-center shrink-0">
                  <img
                    src={COMPANY_LOGO_ICON}
                    alt="24/7 Rides Home Screen Shortcut Icon"
                    className="h-14 w-14 rounded-2xl border border-slate-200 bg-white object-contain p-0.5 shadow-md"
                  />
                  <span className="mt-1 text-[10px] font-bold text-slate-800">
                    {shortcutIconName}
                  </span>
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-extrabold text-blue-950">
                    Add Official Logo Icon to Home Screen
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-700 leading-snug">
                    Places this <strong>24/7 Rides</strong> company logo icon directly on your
                    phone&apos;s Home Screen panel in Chrome or Safari.
                  </p>
                </div>
              </div>

              {isInstallable && (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await install();
                    if (ok) setShowShortcutModal(false);
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 py-2.5 text-xs font-bold text-white hover:bg-blue-800 transition-colors cursor-pointer"
                >
                  <img
                    src={COMPANY_LOGO_ICON_192}
                    alt=""
                    className="h-4 w-4 rounded bg-white object-contain"
                  />
                  <span>Add {shortcutIconName} Icon Now (Chrome)</span>
                </button>
              )}

              {/* Browser Switcher: Chrome & Safari */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-white/80 border border-blue-100 p-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('chrome')}
                  className={`rounded-lg py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                    activeTab === 'chrome'
                      ? 'bg-blue-700 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Chrome (Android &amp; iPhone)
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('safari')}
                  className={`rounded-lg py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                    activeTab === 'safari'
                      ? 'bg-blue-700 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Safari (iPhone &amp; iPad)
                </button>
              </div>

              {activeTab === 'chrome' ? (
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-xs font-extrabold text-slate-900">
                    {isIOS
                      ? 'Chrome on iPhone / iPad:'
                      : 'Chrome on Android Phone:'}
                  </div>
                  {isIOS ? (
                    <ol className="mt-1.5 space-y-1.5 text-xs text-slate-700 list-decimal pl-4">
                      <li>
                        Tap the{' '}
                        <span className="inline-flex items-center gap-0.5 font-bold text-blue-700">
                          <Share className="h-3.5 w-3.5" /> Share
                        </span>{' '}
                        icon in the top-right address bar of <strong>Chrome</strong>.
                      </li>
                      <li>
                        Tap <strong>Add to Home Screen</strong>.
                      </li>
                      <li>
                        Tap <strong>Add</strong> — the <strong>24/7 Rides</strong> logo icon appears
                        on your Home Screen.
                      </li>
                    </ol>
                  ) : (
                    <ol className="mt-1.5 space-y-1.5 text-xs text-slate-700 list-decimal pl-4">
                      <li>
                        Tap the{' '}
                        <span className="inline-flex items-center gap-0.5 font-bold text-blue-700">
                          <MoreVertical className="h-3.5 w-3.5" /> Menu (⋮)
                        </span>{' '}
                        icon at the top right of <strong>Chrome</strong>.
                      </li>
                      <li>
                        Tap <strong>Add to Home screen</strong> (or <strong>Install app</strong>).
                      </li>
                      <li>
                        Tap <strong>Install</strong> or <strong>Create shortcut</strong> →{' '}
                        <strong>Add</strong> to place the <strong>24/7 Rides</strong> logo icon on
                        your phone&apos;s panel.
                      </li>
                    </ol>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-xs font-extrabold text-slate-900">
                    Safari on iPhone / iPad:
                  </div>
                  <ol className="mt-1.5 space-y-1.5 text-xs text-slate-700 list-decimal pl-4">
                    <li>
                      Tap the{' '}
                      <span className="inline-flex items-center gap-0.5 font-bold text-blue-700">
                        <Share className="h-3.5 w-3.5" /> Share
                      </span>{' '}
                      button in the bottom toolbar of <strong>Safari</strong>.
                    </li>
                    <li>
                      Scroll down and tap <strong>Add to Home Screen</strong>.
                    </li>
                    <li>
                      Tap <strong>Add</strong> — the <strong>24/7 Rides</strong> logo icon appears
                      on your phone&apos;s Home Screen.
                    </li>
                  </ol>
                </div>
              )}
            </div>

            <div className="mt-3 flex items-start gap-1.5 text-[11px] font-medium text-slate-600">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                Uses only the official <strong>24/7 Rides</strong> logo icon and opens in phone view
                with automatic Portrait &amp; Landscape resizing.
              </span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {onOpenQRModal && (
                <button
                  type="button"
                  onClick={() => {
                    setShowShortcutModal(false);
                    onOpenQRModal();
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white py-2.5 px-3 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  Share / Download QR
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowShortcutModal(false)}
                className="flex-1 rounded-xl bg-blue-700 py-2.5 px-3 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

interface MobileAppInstallBannerProps {
  onOpenQRModal?: () => void;
  workspace?: ShortcutWorkspace;
}

export const MobileAppInstallBanner: React.FC<MobileAppInstallBannerProps> = ({
  onOpenQRModal,
  workspace = 'rider',
}) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isIOSChrome,
    isAndroid,
    isChrome,
    isSafari,
    install,
  } = usePWAInstall();
  const storeLinks = useAppDownloadLinks();
  const [dismissed, setDismissed] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [guideTab, setGuideTab] = useState<ShortcutGuideTab>('chrome');

  useEffect(() => {
    if (isSafari && !isChrome) {
      setGuideTab('safari');
    } else if (isChrome || isAndroid) {
      setGuideTab('chrome');
    } else if (isIOS) {
      setGuideTab(isIOSChrome ? 'chrome' : 'safari');
    }
  }, [isSafari, isChrome, isAndroid, isIOS, isIOSChrome]);

  if (isInstalled || dismissed) return null;

  const liveOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://247rides.ai.studio';
  const baseUrl = storeLinks.websiteUrl || 'https://247rides.ai.studio' || liveOrigin;
  const targetRole = workspace === 'driver' ? 'driver' : 'rider';
  const roleLabel = targetRole === 'driver' ? 'Driver App' : 'Rider App';
  const shortcutName = targetRole === 'driver' ? '24/7 Driver' : '24/7 Rider';

  const activeDownloadHref =
    isIOS && storeLinks.iosAppStoreUrl
      ? storeLinks.iosAppStoreUrl
      : isAndroid && storeLinks.androidPlayStoreUrl
        ? storeLinks.androidPlayStoreUrl
        : `${baseUrl}/get-app?app=${targetRole}`;

  return (
    <div className="mb-4 rounded-2xl border border-blue-200 bg-blue-50/90 px-4 py-3 text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src={COMPANY_LOGO_ICON}
            alt="24/7 Rides Company App Icon"
            className="h-11 w-11 rounded-xl border border-blue-200 bg-white object-contain p-0.5 shadow-xs shrink-0"
          />
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-extrabold text-blue-950 leading-snug">
              24/7 Rides {roleLabel} — Download or Add Home Screen Icon
            </div>
            <div className="text-[11px] text-slate-700">
              Use the app download link or add the official <strong>24/7 Rides</strong> logo icon to
              your phone screen in Chrome or Safari.
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href={activeDownloadHref}
            target={activeDownloadHref.startsWith(liveOrigin) ? undefined : '_blank'}
            rel={activeDownloadHref.startsWith(liveOrigin) ? undefined : 'noopener noreferrer'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 transition-colors"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span>Download {roleLabel}</span>
          </a>

          {isInstallable ? (
            <button
              type="button"
              onClick={async () => {
                const ok = await install();
                if (!ok) setShowInstructions(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-white px-3 py-2 text-xs font-bold text-blue-900 hover:bg-blue-50 transition-colors cursor-pointer"
            >
              <img
                src={COMPANY_LOGO_ICON_192}
                alt=""
                className="h-4 w-4 rounded bg-white object-contain"
              />
              <span>Add Logo Shortcut</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowInstructions((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-white px-3 py-2 text-xs font-bold text-blue-900 hover:bg-blue-50 transition-colors cursor-pointer"
            >
              <img
                src={COMPANY_LOGO_ICON_192}
                alt=""
                className="h-4 w-4 rounded bg-white object-contain"
              />
              <span>Home Screen Shortcut</span>
            </button>
          )}

          {onOpenQRModal && (
            <button
              type="button"
              onClick={onOpenQRModal}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Links &amp; QR
            </button>
          )}
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-blue-100 cursor-pointer"
            aria-label="Dismiss app download and shortcut banner"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showInstructions && (
        <div className="mt-3 rounded-xl border border-blue-200 bg-white p-3.5 text-xs text-slate-700 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <img
                src={COMPANY_LOGO_ICON}
                alt="24/7 Rides Home Screen Icon"
                className="h-9 w-9 rounded-xl border border-slate-200 bg-white object-contain p-0.5 shadow-xs"
              />
              <span className="font-extrabold text-slate-900">
                Home Screen Shortcut Icon ({shortcutName})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setGuideTab('chrome')}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                  guideTab === 'chrome'
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Chrome (Android &amp; iPhone)
              </button>
              <button
                type="button"
                onClick={() => setGuideTab('safari')}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                  guideTab === 'safari'
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Safari (iPhone &amp; iPad)
              </button>
            </div>
          </div>

          {guideTab === 'chrome' ? (
            isIOS ? (
              <ol className="list-decimal pl-4 space-y-1">
                <li>
                  Tap the <strong>Share</strong> icon in the top-right address bar of{' '}
                  <strong>Chrome</strong>.
                </li>
                <li>
                  Tap <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> — the official <strong>24/7 Rides</strong> logo icon is
                  placed on your phone screen.
                </li>
              </ol>
            ) : (
              <ol className="list-decimal pl-4 space-y-1">
                <li>
                  Tap the <strong>Menu (⋮)</strong> button in the top-right corner of{' '}
                  <strong>Chrome</strong>.
                </li>
                <li>
                  Tap <strong>Add to Home screen</strong> (or <strong>Install app</strong>).
                </li>
                <li>
                  Tap <strong>Install</strong> or <strong>Create shortcut</strong> →{' '}
                  <strong>Add</strong> to place the official <strong>24/7 Rides</strong> logo icon
                  on your phone&apos;s panel.
                </li>
              </ol>
            )
          ) : (
            <ol className="list-decimal pl-4 space-y-1">
              <li>
                Tap the <strong>Share</strong> button in the bottom toolbar of{' '}
                <strong>Safari</strong>.
              </li>
              <li>
                Scroll down and tap <strong>Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong>Add</strong> — the official <strong>24/7 Rides</strong> logo icon is
                placed right on your iPhone/iPad Home Screen.
              </li>
            </ol>
          )}
        </div>
      )}
    </div>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg">
      <WifiOff className="h-4 w-4" />
      Offline Mode — Showing cached Mansfield dispatch data
    </div>
  );
};
