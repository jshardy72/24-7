import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as unknown as { standalone?: boolean };
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true ||
    Boolean(cap?.isNativePlatform?.())
  );
}

function detectMobileAppQueryParam(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const appParam = (params.get('app') || '').toLowerCase();
  const mobileParam = params.get('mobile');
  const installParam = (params.get('install') || '').toLowerCase();
  return (
    appParam === 'mobile' ||
    mobileParam === '1' ||
    mobileParam === 'true' ||
    installParam === 'ios' ||
    installParam === 'android'
  );
}

export function isRiderDriverMobileAppContext(): boolean {
  return detectStandalone() || detectMobileAppQueryParam();
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectStandalone());
  const [isIOS, setIsIOS] = useState(false);
  const [isIOSSafari, setIsIOSSafari] = useState(false);
  const [isIOSChrome, setIsIOSChrome] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [isChrome, setIsChrome] = useState(false);
  const [isSafari, setIsSafari] = useState(false);

  useEffect(() => {
    setIsInstalled(detectStandalone());

    const ua = window.navigator.userAgent || '';
    const uaLower = ua.toLowerCase();
    const iosDetected =
      /iphone|ipad|ipod/.test(uaLower) ||
      (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
    const androidDetected = !iosDetected && /android/.test(uaLower);
    const iosChromeDetected = iosDetected && /crios/i.test(ua);
    const iosSafariDetected =
      iosDetected &&
      /safari/i.test(ua) &&
      !/crios|fxios|opios|edgios|duckduckgo|fban|fbav|instagram/i.test(ua);
    const chromeDetected =
      iosChromeDetected ||
      (/chrome|chromium/i.test(ua) && !/edg|opr|opera|samsungbrowser/i.test(ua));
    const safariDetected =
      iosSafariDetected ||
      (/safari/i.test(ua) && !/chrome|chromium|crios|fxios|opios|edg|edgios|android/i.test(ua));

    setIsIOS(iosDetected);
    setIsIOSSafari(iosSafariDetected);
    setIsIOSChrome(iosChromeDetected);
    setIsAndroid(androidDetected);
    setIsChrome(chromeDetected);
    setIsSafari(safariDetected);

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = () => {
      setIsInstalled(detectStandalone());
    };

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    mediaQuery.addEventListener?.('change', handleDisplayModeChange);
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      mediaQuery.removeEventListener?.('change', handleDisplayModeChange);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  const isRiderDriverAppOnly = isInstalled || detectMobileAppQueryParam();
  const browserLabel: 'Chrome' | 'Safari' | 'Browser' = isChrome
    ? 'Chrome'
    : isSafari
      ? 'Safari'
      : 'Browser';

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isIOSSafari,
    isIOSChrome,
    isAndroid,
    isChrome,
    isSafari,
    browserLabel,
    isMobileDevice: isIOS || isAndroid,
    isRiderDriverAppOnly,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  return isOnline;
}
