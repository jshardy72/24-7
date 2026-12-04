import { useEffect, useState } from 'react';

export type ScreenOrientationMode = 'portrait' | 'landscape';

export interface PhoneOrientationState {
  isPhone: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  platformLabel: string;
  orientation: ScreenOrientationMode;
  isLandscape: boolean;
  isPortrait: boolean;
  viewportWidth: number;
  viewportHeight: number;
}

function readPhoneOrientationState(): PhoneOrientationState {
  if (typeof window === 'undefined') {
    return {
      isPhone: false,
      isIOS: false,
      isAndroid: false,
      platformLabel: 'Desktop',
      orientation: 'portrait',
      isLandscape: false,
      isPortrait: true,
      viewportWidth: 1280,
      viewportHeight: 800,
    };
  }

  const ua = window.navigator.userAgent || '';
  const uaLower = ua.toLowerCase();
  const isIPhone = /iphone|ipod/.test(uaLower);
  const isIPad =
    /ipad/.test(uaLower) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const isIOS = isIPhone || isIPad;
  const isAndroid = !isIOS && /android/.test(uaLower);
  const isMobileUA = isIPhone || (isAndroid && /mobile/.test(uaLower)) || /mobile/.test(uaLower);

  const width = Math.round(window.visualViewport?.width || window.innerWidth || 1280);
  const height = Math.round(window.visualViewport?.height || window.innerHeight || 800);
  const shortSide = Math.min(width, height);
  const longSide = Math.max(width, height);
  const isCoarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

  // Treat as Phone when:
  // - Running on iPhone / Android phone UA, OR
  // - Touch device with phone-class short side (<= 540px), OR
  // - Narrow phone viewport (shortSide <= 500px and longSide <= 960px)
  const isPhone =
    isMobileUA ||
    (isCoarsePointer && shortSide <= 540) ||
    (shortSide <= 500 && longSide <= 960);

  let orientation: ScreenOrientationMode = width > height ? 'landscape' : 'portrait';
  const screenOrientationType = window.screen?.orientation?.type;
  if (screenOrientationType) {
    if (screenOrientationType.startsWith('landscape')) {
      orientation = 'landscape';
    } else if (screenOrientationType.startsWith('portrait')) {
      orientation = 'portrait';
    }
  } else if (typeof window.matchMedia === 'function') {
    orientation = window.matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait';
  }
  // Ensure actual viewport aspect ratio wins when window is resized directly
  if (Math.abs(width - height) >= 40) {
    orientation = width > height ? 'landscape' : 'portrait';
  }

  const platformLabel = isIPhone
    ? 'iPhone'
    : isAndroid
      ? 'Android Phone'
      : isIPad
        ? 'iPad'
        : isPhone
          ? 'Mobile Phone'
          : 'Desktop';

  return {
    isPhone,
    isIOS,
    isAndroid,
    platformLabel,
    orientation,
    isLandscape: orientation === 'landscape',
    isPortrait: orientation === 'portrait',
    viewportWidth: width,
    viewportHeight: height,
  };
}

export function usePhoneOrientation(): PhoneOrientationState {
  const [info, setInfo] = useState<PhoneOrientationState>(() => readPhoneOrientationState());

  useEffect(() => {
    const sync = () => {
      setInfo(readPhoneOrientationState());
    };

    sync();

    const orientationMql = window.matchMedia?.('(orientation: landscape)');
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    window.visualViewport?.addEventListener('resize', sync);
    window.screen?.orientation?.addEventListener?.('change', sync);
    orientationMql?.addEventListener?.('change', sync);

    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      window.visualViewport?.removeEventListener('resize', sync);
      window.screen?.orientation?.removeEventListener?.('change', sync);
      orientationMql?.removeEventListener?.('change', sync);
    };
  }, []);

  return info;
}
