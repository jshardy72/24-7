import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  onOpenQRModal?: () => void;
  autoPromptPlatform?: 'ios' | 'android' | null;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  onOpenQRModal,
  autoPromptPlatform = null,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showAndroidGuide, setShowAndroidGuide] = useState(false);
  const [storeLinks, setStoreLinks] = useState<{
    iosAppStoreUrl: string;
    androidPlayStoreUrl: string;
  }>({ iosAppStoreUrl: '', androidPlayStoreUrl: '' });

  // When a rider lands from the Smart OS QR code (/get-app?app=rider), automatically surface
  // the OS-specific 24/7 Rides App Download sheet unless already running as an installed app.
  useEffect(() => {
    if (isInstalled || !autoPromptPlatform) return;
    if (autoPromptPlatform === 'ios') {
      setShowIOSGuide(true);
    } else if (autoPromptPlatform === 'android') {
      setShowAndroidGuide(true);
    }
  }, [autoPromptPlatform, isInstalled]);

  useEffect(() => {
    if (!showIOSGuide && !showAndroidGuide) return;
    let active = true;
    fetch('/api/public/share-links')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { iosAppStoreUrl?: string; androidPlayStoreUrl?: string } | null) => {
        if (!active || !data) return;
        setStoreLinks({
          iosAppStoreUrl: (data.iosAppStoreUrl || '').trim(),
          androidPlayStoreUrl: (data.androidPlayStoreUrl || '').trim(),
        });
      })
      .catch(() => {
        // Ignore network errors
      });
    return () => {
      active = false;
    };
  }, [showIOSGuide, showAndroidGuide]);

  if (isInstalled) return null;

  const renderIOSModal = () =>
    showIOSGuide ? (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
        <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-slate-200">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <img
                src="/apple-touch-icon.png"
                alt="24/7 Rides App Icon"
                className="h-12 w-12 rounded-xl border border-slate-200 bg-white shadow-xs shrink-0"
              />
              <div>
                <h3 className="text-base font-bold text-slate-900 leading-tight">
                  Get 24/7 Rides for iOS
                </h3>
                <p className="text-[11px] text-slate-600">iPhone &amp; iPad App</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
              aria-label="Close iOS download guide"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {storeLinks.iosAppStoreUrl && (
            <a
              href={storeLinks.iosAppStoreUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-bold text-white hover:bg-slate-800 transition-colors"
            >
              <Download className="h-4 w-4" />
              Open in Apple App Store
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}

          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="text-xs font-bold text-slate-900">
              Install Directly on iPhone / iPad (Instant App Icon):
            </div>
            <ol className="mt-2 space-y-1.5 text-xs text-slate-700 list-decimal pl-4">
              <li>
                Tap the <strong>Share</strong> icon in your Safari toolbar.
              </li>
              <li>
                Scroll down and tap <strong>Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong>Add</strong> to place the <strong>24/7 Rides</strong> logo icon on your Home Screen.
              </li>
            </ol>
          </div>

          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            className="mt-4 w-full rounded-xl bg-blue-700 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 cursor-pointer"
          >
            Continue to 24/7 Rides
          </button>
        </div>
      </div>
    ) : null;

  const renderAndroidModal = () =>
    showAndroidGuide ? (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
        <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-slate-200">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <img
                src="/google-play-icon-512x512.png"
                alt="24/7 Rides Android App Icon"
                className="h-12 w-12 rounded-xl border border-slate-200 bg-white shadow-xs shrink-0"
              />
              <div>
                <h3 className="text-base font-bold text-slate-900 leading-tight">
                  Get 24/7 Rides for Android
                </h3>
                <p className="text-[11px] text-slate-600">Google Play &amp; Android App</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAndroidGuide(false)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
              aria-label="Close Android download guide"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {storeLinks.androidPlayStoreUrl && (
            <a
              href={storeLinks.androidPlayStoreUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-2.5 text-sm font-bold text-white hover:bg-emerald-800 transition-colors"
            >
              <Download className="h-4 w-4" />
              Open in Google Play Store
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}

          {isInstallable ? (
            <button
              type="button"
              onClick={async () => {
                await install();
                setShowAndroidGuide(false);
              }}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 py-2.5 text-sm font-bold text-white hover:bg-blue-800 transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4" />
              Install 24/7 Rides App Now
            </button>
          ) : (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-xs font-bold text-slate-900">
                Install Directly on Android Phone:
              </div>
              <ol className="mt-2 space-y-1.5 text-xs text-slate-700 list-decimal pl-4">
                <li>
                  Tap the <strong>Menu (⋮)</strong> icon in Chrome at the top right.
                </li>
                <li>
                  Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </li>
                <li>
                  Confirm <strong>Install</strong> to add the <strong>24/7 Rides</strong> logo icon to your phone.
                </li>
              </ol>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowAndroidGuide(false)}
            className="mt-4 w-full rounded-xl border border-slate-300 bg-white py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Continue to 24/7 Rides
          </button>
        </div>
      </div>
    ) : null;

  if (isInstallable) {
    return (
      <>
        <button
          type="button"
          onClick={install}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Install 24/7 Rides
        </button>
        {renderIOSModal()}
        {renderAndroidModal()}
      </>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Smartphone className="h-3.5 w-3.5 text-blue-700" />
          Install iOS
        </button>
        {renderIOSModal()}
        {renderAndroidModal()}
      </>
    );
  }

  if (onOpenQRModal) {
    return (
      <>
        <button
          type="button"
          onClick={onOpenQRModal}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Smartphone className="h-3.5 w-3.5 text-blue-700" />
          iOS &amp; Android Apps
        </button>
        {renderIOSModal()}
        {renderAndroidModal()}
      </>
    );
  }

  return (
    <>
      {renderIOSModal()}
      {renderAndroidModal()}
    </>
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
