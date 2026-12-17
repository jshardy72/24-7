import type { NavAppPreference } from '../shared/types';
import { FREE_WAIT_MINUTES, WAIT_RATE_PER_MIN, round2 } from '../shared/pricing';

/**
 * Classic iPhone Alarm ("Alarm" / "Radar" high-attention rhythmic pulse) synthesized
 * via Web Audio API so it plays reliably with zero external MP3 dependencies whenever
 * the full-screen flash alert is active on Driver or Rider screens (Req 54).
 */
class ClassicIphoneAlarmController {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private active = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playPulseBurst() {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    // Classic iPhone Alarm 4-beep pattern at ~880Hz / 1760Hz harmonics
    const offsets = [0, 0.14, 0.28, 0.42];
    for (const offset of offsets) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(987.77, now + offset); // B5 sharp alarm tone
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.linearRampToValueAtTime(0.14, now + offset + 0.015);
      gain.gain.setValueAtTime(0.14, now + offset + 0.085);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.11);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.12);
    }
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.playPulseBurst();
    this.timer = window.setInterval(() => {
      if (this.active) {
        this.playPulseBurst();
      }
    }, 950);
  }

  stop() {
    this.active = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const iphoneAlarm = new ClassicIphoneAlarmController();

export const MID_RIDE_DANGER_ANNOUNCEMENT =
  'Danger, the rider has cancelled in mid ride. Drop rider where you are. If they paid upfront, they are charged still for the cancellation fee of 50% of the ride to credit card or from the cash accepted.';

function pickLoudEnglishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    return (
      voices.find((v) => /en-US/i.test(v.lang) && /Samantha|Google US English|Alex|Aaron|Microsoft/i.test(v.name)) ||
      voices.find((v) => /en-US/i.test(v.lang)) ||
      voices.find((v) => /^en/i.test(v.lang)) ||
      voices[0] ||
      null
    );
  } catch {
    return null;
  }
}

/**
 * Loud emergency danger siren + repeating full-volume spoken announcement
 * for mid-ride rider cancellations. Interleaves high-volume dual-tone alarm
 * bursts with loud SpeechSynthesis readouts until acknowledged by the driver.
 */
class MidRideDangerAlarmController {
  private ctx: AudioContext | null = null;
  private cycleTimer: number | null = null;
  private speechFallbackTimer: number | null = null;
  private active = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playLoudDangerSirenBurst() {
    const ctx = this.ensureContext();
    if (ctx) {
      const now = ctx.currentTime;
      // High-volume urgent dual-tone danger siren (6 rapid alternating blasts)
      const tones = [
        { offset: 0.0, freq1: 1120, freq2: 1480 },
        { offset: 0.18, freq1: 880, freq2: 1180 },
        { offset: 0.36, freq1: 1120, freq2: 1480 },
        { offset: 0.54, freq1: 880, freq2: 1180 },
        { offset: 0.72, freq1: 1200, freq2: 1600 },
        { offset: 0.90, freq1: 940, freq2: 1260 },
      ];
      for (const t of tones) {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();
        osc1.type = 'sawtooth';
        osc2.type = 'square';
        osc1.frequency.setValueAtTime(t.freq1, now + t.offset);
        osc2.frequency.setValueAtTime(t.freq2, now + t.offset);
        gain.gain.setValueAtTime(0.0001, now + t.offset);
        gain.gain.linearRampToValueAtTime(0.42, now + t.offset + 0.015);
        gain.gain.setValueAtTime(0.42, now + t.offset + 0.13);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + t.offset + 0.165);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now + t.offset);
        osc2.start(now + t.offset);
        osc1.stop(now + t.offset + 0.17);
        osc2.stop(now + t.offset + 0.17);
      }
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([450, 140, 450, 140, 450]);
      } catch {
        // Ignore vibration permission errors
      }
    }
  }

  speakOnce(onFinished?: () => void) {
    if (typeof window === 'undefined') return;
    const synth = (window as Window & { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
    if (!synth) {
      if (onFinished) {
        this.speechFallbackTimer = window.setTimeout(onFinished, 2400);
      }
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(MID_RIDE_DANGER_ANNOUNCEMENT);
      utterance.lang = 'en-US';
      utterance.volume = 1.0;
      utterance.rate = 0.96;
      utterance.pitch = 1.05;
      const voice = pickLoudEnglishVoice();
      if (voice) utterance.voice = voice;

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.speechFallbackTimer !== null) {
          window.clearTimeout(this.speechFallbackTimer);
          this.speechFallbackTimer = null;
        }
        onFinished?.();
      };
      utterance.onend = done;
      utterance.onerror = done;
      // Fallback in case browser pauses speechSynthesis onend event
      this.speechFallbackTimer = window.setTimeout(done, 12500);
      window.speechSynthesis.speak(utterance);
    } catch {
      if (onFinished) {
        this.speechFallbackTimer = window.setTimeout(onFinished, 2400);
      }
    }
  }

  private runLoopCycle() {
    if (!this.active) return;
    this.playLoudDangerSirenBurst();
    this.cycleTimer = window.setTimeout(() => {
      if (!this.active) return;
      this.speakOnce(() => {
        if (!this.active) return;
        this.cycleTimer = window.setTimeout(() => {
          this.runLoopCycle();
        }, 900);
      });
    }, 1150);
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.runLoopCycle();
  }

  stop() {
    this.active = false;
    if (this.cycleTimer !== null) {
      window.clearTimeout(this.cycleTimer);
      this.cycleTimer = null;
    }
    if (this.speechFallbackTimer !== null) {
      window.clearTimeout(this.speechFallbackTimer);
      this.speechFallbackTimer = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore
      }
    }
  }
}

export const midRideDangerAlarm = new MidRideDangerAlarmController();

/**
 * Attention-getting chime + spoken voice notice when a rider cancels an accepted
 * regular or scheduled ride (not in mid-ride).
 */
export function playRiderCancelledNotification(riderName: string, isScheduled = false) {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const notes = [880, 740, 587.33];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        const start = now + idx * 0.16;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.32, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.16);
      });
      window.setTimeout(() => {
        ctx.close().catch(() => {});
      }, 900);
    }
  } catch {
    // Ignore audio context autoplay limits
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([260, 120, 260]);
    } catch {
      // Ignore
    }
  }

  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const safeName = (riderName || 'The rider').trim();
      const text = isScheduled
        ? `Notice. Rider ${safeName} has cancelled their scheduled ride.`
        : `Notice. Rider ${safeName} has cancelled the ride.`;
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'en-US';
      utterance.volume = 1.0;
      utterance.rate = 0.98;
      const voice = pickLoudEnglishVoice();
      if (voice) utterance.voice = voice;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore speech synthesis errors
    }
  }
}

export type MobileDevicePlatform = 'ios' | 'android' | 'desktop';
export type RideshareTargetPlatform =
  | 'auto'
  | 'ios'
  | 'android'
  | 'apple_carplay'
  | 'android_auto'
  | 'android_play';

export interface GoogleMapsAppUrls {
  platform: MobileDevicePlatform;
  /** Smart auto-selected free URL that opens the installed Google Maps app on iOS/CarPlay, Android/Android Auto, or free Google Maps web on desktop */
  primaryUrl: string;
  /** Native iOS / Apple CarPlay installed Google Maps app URL scheme (comgooglemaps:// with live traffic) */
  iosUrl: string;
  /** Rideshare-standard iOS & Apple CarPlay x-callback URL (comgooglemaps-x-callback://) with Return-to-24/7-Rides button */
  iosCallbackUrl: string;
  /** Alias for Apple CarPlay using the exact same iOS rideshare code */
  carPlayUrl: string;
  /** Native Android & Android Auto installed Google Maps turn-by-turn GPS driving navigation URI (google.navigation:) */
  androidUrl: string;
  /** Alias for Android Auto / Android Play using the exact same Android rideshare code (with multi-stop intent support) */
  androidAutoUrl: string;
  /** Android Intent URL targeting com.google.android.apps.maps with automatic free fallback */
  androidIntentUrl: string;
  /** Free Universal Cross-Platform Google Maps Directions URL (no API key, $0 charges) */
  universalUrl: string;
  /** Free Apple Maps Turn-by-Turn Driving Directions URL (no API key, $0 charges) */
  appleMapsUrl: string;
}

export type DeviceMapsOs = 'apple' | 'google';

export function detectMobilePlatform(): MobileDevicePlatform {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  if (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  ) {
    return 'ios';
  }
  return 'desktop';
}

/**
 * Always defaults to 100% Free Google Maps across iOS, Android, and Web
 * (automatically hands off to Apple CarPlay on iOS & Android Auto on Android when attached).
 */
export function detectDeviceMapsOs(): DeviceMapsOs {
  return 'google';
}

export function getOsDefaultNavApp(): NavAppPreference {
  return 'google_maps';
}

export function getOsDefaultMapLabel(_os?: DeviceMapsOs): string {
  return 'Google Maps';
}

export function getDeviceOsDisplayName(): string {
  if (typeof navigator === 'undefined') return 'Web';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'Android';
  if (/iPhone|iPod/i.test(ua)) return 'iPhone (iOS)';
  if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'iPad (iPadOS)';
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  return 'Web';
}

function resolveEffectivePlatform(target?: RideshareTargetPlatform): MobileDevicePlatform {
  if (target === 'ios' || target === 'apple_carplay') return 'ios';
  if (target === 'android' || target === 'android_auto' || target === 'android_play') {
    return 'android';
  }
  return detectMobilePlatform();
}

function getReturnCallbackUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    return `${window.location.origin}${window.location.pathname}?app=driver`;
  } catch {
    return '';
  }
}

/**
 * Generates the exact 100% FREE installed Google Maps app URL schemes used by rideshare apps (Uber/Lyft Driver)
 * identically across iOS, Apple CarPlay, Android, and Android Auto (Android Play) — NO API key and $0 charges:
 * - iOS & Apple CarPlay: comgooglemaps-x-callback:// & comgooglemaps:// (driving mode + live traffic + Return-to-App)
 * - Android & Android Auto: google.navigation:q=...&mode=d & intent://...package=com.google.android.apps.maps
 * - Cross-platform fallback: https://www.google.com/maps/dir/?api=1&...&travelmode=driving&dir_action=navigate
 */
export function buildGoogleMapsAppUrls(params: {
  destinationAddress: string;
  lat?: number;
  lng?: number;
  originLat?: number;
  originLng?: number;
  originAddress?: string;
  waypoints?: string[];
  targetPlatform?: RideshareTargetPlatform;
}): GoogleMapsAppUrls {
  const platform = resolveEffectivePlatform(params.targetPlatform);
  const cleanAddr = (params.destinationAddress || '').trim();
  const hasDestCoords =
    typeof params.lat === 'number' &&
    Number.isFinite(params.lat) &&
    typeof params.lng === 'number' &&
    Number.isFinite(params.lng);
  const hasOriginCoords =
    typeof params.originLat === 'number' &&
    Number.isFinite(params.originLat) &&
    typeof params.originLng === 'number' &&
    Number.isFinite(params.originLng);
  const cleanOriginAddr = (params.originAddress || '').trim();

  const destValue = cleanAddr || (hasDestCoords ? `${params.lat},${params.lng}` : '');
  const destEncoded = encodeURIComponent(destValue);
  const originValue = hasOriginCoords
    ? `${params.originLat},${params.originLng}`
    : cleanOriginAddr;
  const originEncoded = originValue ? encodeURIComponent(originValue) : '';

  const cleanWaypoints = (params.waypoints || []).map((w) => w.trim()).filter(Boolean);
  const waypointsParam =
    cleanWaypoints.length > 0
      ? `&waypoints=${encodeURIComponent(cleanWaypoints.join('|'))}`
      : '';

  // 1. Free Universal Google Maps Directions URL ($0, no API key; supports waypoints)
  const universalOrigin = originEncoded ? `&origin=${originEncoded}` : '';
  const universalUrl = `https://www.google.com/maps/dir/?api=1${universalOrigin}&destination=${destEncoded}${waypointsParam}&travelmode=driving&dir_action=navigate`;

  // 2. Native iOS & Apple CarPlay Installed Google Maps App URL Scheme (comgooglemaps:// with live traffic)
  const iosOriginParam = originEncoded ? `saddr=${originEncoded}&` : '';
  const iosUrl = `comgooglemaps://?${iosOriginParam}daddr=${destEncoded}&directionsmode=driving&views=traffic`;

  // 3. Rideshare-standard iOS & Apple CarPlay x-callback URL (adds "Back to 24/7 Rides" button inside Google Maps)
  const returnUrl = getReturnCallbackUrl();
  const callbackSuffix = returnUrl
    ? `&x-source=${encodeURIComponent('24/7 Rides')}&x-success=${encodeURIComponent(returnUrl)}`
    : `&x-source=${encodeURIComponent('24/7 Rides')}`;
  const iosCallbackUrl = `comgooglemaps-x-callback://?${iosOriginParam}daddr=${destEncoded}&directionsmode=driving&views=traffic${callbackSuffix}`;

  // 4. Native Android & Android Auto Installed Google Maps Turn-by-Turn Driving Navigation URI (google.navigation:)
  const androidDest = cleanAddr ? encodeURIComponent(cleanAddr) : `${params.lat},${params.lng}`;
  const androidUrl = `google.navigation:q=${androidDest}&mode=d`;

  // 5. Android & Android Auto Intent URL targeting com.google.android.apps.maps with automatic free fallback (supports multi-stop waypoints)
  const intentQuery = `api=1${universalOrigin}&destination=${destEncoded}${waypointsParam}&travelmode=driving&dir_action=navigate`;
  const androidIntentUrl = `intent://www.google.com/maps/dir/?${intentQuery}#Intent;scheme=https;package=com.google.android.apps.maps;S.browser_fallback_url=${encodeURIComponent(universalUrl)};end`;

  const carPlayUrl = iosCallbackUrl;
  const androidAutoUrl = cleanWaypoints.length > 0 ? androidIntentUrl : androidUrl;

  const primaryUrl =
    platform === 'ios'
      ? cleanWaypoints.length > 0
        ? universalUrl
        : carPlayUrl
      : platform === 'android'
        ? androidAutoUrl
        : universalUrl;

  // 6. Free Apple Maps Directions URL ($0, no API key; opens Apple Maps app on iOS/macOS or Apple Maps Web)
  const appleOrigin = originEncoded ? `&saddr=${originEncoded}` : '';
  const appleMapsUrl = `https://maps.apple.com/?daddr=${destEncoded}${appleOrigin}&dirflg=d`;

  return {
    platform,
    primaryUrl,
    iosUrl,
    iosCallbackUrl,
    carPlayUrl,
    androidUrl,
    androidAutoUrl,
    androidIntentUrl,
    universalUrl,
    appleMapsUrl,
  };
}

/**
 * Automatically launches 100% Free Google Maps turn-by-turn driving directions ($0, no API key).
 * - On iPhone connected to Apple CarPlay: opens installed Google Maps (`comgooglemaps-x-callback://` or universal link),
 *   which Apple CarPlay automatically displays on the vehicle screen.
 * - On Android connected to Android Auto: opens Google Maps turn-by-turn (`google.navigation:` or Android Intent),
 *   which Android Auto automatically displays on the vehicle screen.
 * - On Desktop: opens Free Google Maps Directions in a new tab without navigating away from the app.
 */
export function launchFreeGoogleMapsDirections(params: {
  destinationAddress: string;
  lat?: number;
  lng?: number;
  originLat?: number;
  originLng?: number;
  originAddress?: string;
  waypoints?: string[];
}): GoogleMapsAppUrls {
  const urls = buildGoogleMapsAppUrls(params);
  if (typeof document === 'undefined') return urls;

  const isNativeScheme =
    urls.primaryUrl.startsWith('comgooglemaps') ||
    urls.primaryUrl.startsWith('google.navigation:') ||
    urls.primaryUrl.startsWith('intent://');

  const anchor = document.createElement('a');
  anchor.href = isNativeScheme ? urls.primaryUrl : urls.universalUrl;
  anchor.rel = 'noopener noreferrer';
  if (!isNativeScheme) {
    anchor.target = '_blank';
  }
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return urls;
}

/**
 * Generates turn-by-turn navigation link honoring the chosen mapping app (Google Maps, Apple Maps, Waze)
 * and using the phone's live GPS coordinates as origin when available.
 * For Google Maps, uses the exact same 100% free installed app codes for iOS, Apple CarPlay, Android, and Android Auto ($0 charges).
 */
export function buildNavigationUrl(
  navApp: NavAppPreference,
  destinationAddress: string,
  lat?: number,
  lng?: number,
  originLat?: number,
  originLng?: number,
  targetPlatform: RideshareTargetPlatform = 'auto'
): string {
  const hasDestCoords =
    typeof lat === 'number' && Number.isFinite(lat) && typeof lng === 'number' && Number.isFinite(lng);
  const hasOriginCoords =
    typeof originLat === 'number' &&
    Number.isFinite(originLat) &&
    typeof originLng === 'number' &&
    Number.isFinite(originLng);
  const destCoordStr = hasDestCoords ? `${lat},${lng}` : encodeURIComponent(destinationAddress);
  const cleanAddr = destinationAddress.trim();

  if (navApp === 'apple_maps') {
    const saddr = hasOriginCoords ? `&saddr=${originLat},${originLng}` : '';
    const daddr = cleanAddr ? encodeURIComponent(cleanAddr) : destCoordStr;
    return `https://maps.apple.com/?daddr=${daddr}${saddr}&dirflg=d`;
  }
  if (navApp === 'waze') {
    return `https://waze.com/ul?ll=${destCoordStr}&navigate=yes&q=${encodeURIComponent(cleanAddr || destCoordStr)}`;
  }
  // Default: 100% Free Installed Google Maps App (iOS/CarPlay comgooglemaps-x-callback://, Android/Android Auto google.navigation:, or Universal URL)
  return buildGoogleMapsAppUrls({
    destinationAddress: cleanAddr,
    lat,
    lng,
    originLat,
    originLng,
    targetPlatform,
  }).primaryUrl;
}

/**
 * Generates a free direct Google Maps search/place link ($0, no API key).
 */
export function buildGoogleMapsPlaceUrl(
  address: string,
  lat?: number,
  lng?: number
): string {
  const cleanAddr = address.trim();
  const query =
    cleanAddr.length > 0
      ? cleanAddr
      : typeof lat === 'number' && typeof lng === 'number'
        ? `${lat},${lng}`
        : '30 N Diamond Street, Mansfield, Ohio 44902';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/**
 * Generates a free direct Apple Maps search/place link ($0, no API key).
 */
export function buildAppleMapsPlaceUrl(
  address: string,
  lat?: number,
  lng?: number
): string {
  const cleanAddr = address.trim();
  const hasCoords =
    typeof lat === 'number' && Number.isFinite(lat) && typeof lng === 'number' && Number.isFinite(lng);
  const query = cleanAddr || (hasCoords ? `${lat},${lng}` : '30 N Diamond Street, Mansfield, Ohio 44902');
  const llSuffix = hasCoords ? `&ll=${lat.toFixed(6)},${lng.toFixed(6)}` : '';
  return `https://maps.apple.com/?q=${encodeURIComponent(query)}${llSuffix}`;
}

/**
 * Always returns 100% Free Google Maps as the primary map link ($0, no API key).
 */
export function resolveOsFreeMapLinks(
  googleUrl: string,
  appleUrl: string,
  _preferredApp?: NavAppPreference | 'auto'
): {
  isApplePrimary: boolean;
  primaryUrl: string;
  primaryAppName: 'Apple Maps' | 'Google Maps';
  secondaryUrl: string;
  secondaryAppName: 'Apple Maps' | 'Google Maps';
} {
  return {
    isApplePrimary: false,
    primaryUrl: googleUrl,
    primaryAppName: 'Google Maps',
    secondaryUrl: appleUrl,
    secondaryAppName: 'Apple Maps',
  };
}

export interface GoogleMapsLocationTrackerUrls {
  platform: MobileDevicePlatform;
  primaryUrl: string;
  /** Free iOS / Apple CarPlay Google Maps installed app pin link (comgooglemaps:// with traffic) */
  iosUrl: string;
  /** Free iOS / Apple CarPlay x-callback Google Maps installed app link with Return-to-App button */
  iosCallbackUrl: string;
  /** Alias for Apple CarPlay using the exact same iOS code */
  carPlayUrl: string;
  /** Free Android / Android Auto Google Maps installed app pin link (geo:) */
  androidUrl: string;
  /** Alias for Android Auto / Android Play using the exact same Android code */
  androidAutoUrl: string;
  /** Free cross-platform Google Maps universal pin link */
  universalUrl: string;
  /** Free Apple Maps live pin link (https://maps.apple.com/?ll=...) */
  appleMapsUrl: string;
}

/**
 * Generates 100% free Google Maps links identically for iOS, Apple CarPlay, Android, Android Auto, and Universal web/app
 * to track a driver's live background GPS location for riders and on-demand admin checks ($0 charges).
 */
export function buildGoogleMapsLocationUrls(
  lat: number,
  lng: number,
  label = '24/7 Rides Driver',
  targetPlatform: RideshareTargetPlatform = 'auto'
): GoogleMapsLocationTrackerUrls {
  const platform = resolveEffectivePlatform(targetPlatform);
  const safeLat = Number.isFinite(lat) ? lat.toFixed(6) : '40.759100';
  const safeLng = Number.isFinite(lng) ? lng.toFixed(6) : '-82.512200';
  const coords = `${safeLat},${safeLng}`;
  const encodedLabel = encodeURIComponent(label);
  const returnUrl = getReturnCallbackUrl();
  const callbackSuffix = returnUrl
    ? `&x-source=${encodeURIComponent('24/7 Rides')}&x-success=${encodeURIComponent(returnUrl)}`
    : `&x-source=${encodeURIComponent('24/7 Rides')}`;

  const universalUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coords)}`;
  const appleMapsUrl = `https://maps.apple.com/?ll=${safeLat},${safeLng}&q=${encodedLabel}`;
  const iosUrl = `comgooglemaps://?q=${encodeURIComponent(coords)}&center=${coords}&zoom=16&views=traffic`;
  const iosCallbackUrl = `comgooglemaps-x-callback://?q=${encodeURIComponent(coords)}&center=${coords}&zoom=16&views=traffic${callbackSuffix}`;
  const androidUrl = `geo:${coords}?z=16&q=${coords}(${encodedLabel})`;
  const carPlayUrl = iosCallbackUrl;
  const androidAutoUrl = androidUrl;

  const primaryUrl =
    platform === 'ios' ? iosCallbackUrl : platform === 'android' ? androidAutoUrl : universalUrl;

  return {
    platform,
    primaryUrl,
    iosUrl,
    iosCallbackUrl,
    carPlayUrl,
    androidUrl,
    androidAutoUrl,
    universalUrl,
    appleMapsUrl,
  };
}

/**
 * Launches the driver's installed Google Maps app centered on their current live GPS area with live traffic
 * using the exact same free codes for iOS, Apple CarPlay, Android, and Android Auto ($0 charges, no API key).
 */
export function buildGoogleMapsAreaUrls(
  lat: number,
  lng: number,
  label = '24/7 Rides Mansfield Area',
  targetPlatform: RideshareTargetPlatform = 'auto'
): GoogleMapsLocationTrackerUrls {
  const platform = resolveEffectivePlatform(targetPlatform);
  const safeLat = Number.isFinite(lat) ? lat.toFixed(6) : '40.759100';
  const safeLng = Number.isFinite(lng) ? lng.toFixed(6) : '-82.512200';
  const coords = `${safeLat},${safeLng}`;
  const encodedLabel = encodeURIComponent(label);
  const returnUrl = getReturnCallbackUrl();
  const callbackSuffix = returnUrl
    ? `&x-source=${encodeURIComponent('24/7 Rides')}&x-success=${encodeURIComponent(returnUrl)}`
    : `&x-source=${encodeURIComponent('24/7 Rides')}`;

  const universalUrl = `https://www.google.com/maps/@${coords},15z`;
  const appleMapsUrl = `https://maps.apple.com/?ll=${safeLat},${safeLng}&q=${encodedLabel}&z=15`;
  const iosUrl = `comgooglemaps://?center=${coords}&zoom=15&views=traffic`;
  const iosCallbackUrl = `comgooglemaps-x-callback://?center=${coords}&zoom=15&views=traffic${callbackSuffix}`;
  const androidUrl = `geo:${coords}?z=15&q=${coords}(${encodedLabel})`;
  const carPlayUrl = iosCallbackUrl;
  const androidAutoUrl = androidUrl;

  const primaryUrl =
    platform === 'ios' ? iosCallbackUrl : platform === 'android' ? androidAutoUrl : universalUrl;

  return {
    platform,
    primaryUrl,
    iosUrl,
    iosCallbackUrl,
    carPlayUrl,
    androidUrl,
    androidAutoUrl,
    universalUrl,
    appleMapsUrl,
  };
}

export function getNavAppLabel(navApp: NavAppPreference): string {
  if (navApp === 'apple_maps') return 'Apple Maps';
  if (navApp === 'waze') return 'Waze';
  return 'Google Maps';
}

/**
 * Computes live free-wait countdown & accruing $0.75/min wait charge.
 * On scheduled rides where the driver arrives early, ALL extra minutes before
 * `scheduledFor` PLUS the 5 free minutes after `scheduledFor` are free and tick
 * down live together (e.g., 10 min early + 5 free min = 15:00 live countdown).
 */
export function computeLiveWaitTimer(
  arrivedAtIso: string | null | undefined,
  nowMs: number,
  scheduledForIso?: string | null
): {
  elapsedSeconds: number;
  freeRemainingSeconds: number;
  isChargingWait: boolean;
  billableMinutes: number;
  liveWaitFee: number;
  formattedCountdown: string;
  isEarlyScheduledArrival: boolean;
  earlyArrivalSeconds: number;
  earlyArrivalMinutes: number;
  totalFreeMinutes: number;
  freeWaitEndsAtMs: number | null;
} {
  if (!arrivedAtIso) {
    return {
      elapsedSeconds: 0,
      freeRemainingSeconds: FREE_WAIT_MINUTES * 60,
      isChargingWait: false,
      billableMinutes: 0,
      liveWaitFee: 0,
      formattedCountdown: '05:00',
      isEarlyScheduledArrival: false,
      earlyArrivalSeconds: 0,
      earlyArrivalMinutes: 0,
      totalFreeMinutes: FREE_WAIT_MINUTES,
      freeWaitEndsAtMs: null,
    };
  }

  const arrivedMs = new Date(arrivedAtIso).getTime();
  const schedMs = scheduledForIso ? new Date(scheduledForIso).getTime() : NaN;
  const isEarlyScheduledArrival = Number.isFinite(schedMs) && schedMs > arrivedMs;
  const earlyArrivalSeconds = isEarlyScheduledArrival
    ? Math.max(0, Math.round((schedMs - arrivedMs) / 1000))
    : 0;
  const earlyArrivalMinutes = isEarlyScheduledArrival
    ? Math.max(1, Math.round(earlyArrivalSeconds / 60))
    : 0;

  const billingBaseMs = isEarlyScheduledArrival ? schedMs : arrivedMs;
  const freeTotalSec = FREE_WAIT_MINUTES * 60;
  const freeWaitEndsAtMs = billingBaseMs + freeTotalSec * 1000;
  const totalFreeMinutes = Math.round((earlyArrivalSeconds + freeTotalSec) / 60);

  const elapsedSeconds = Math.max(0, Math.floor((nowMs - arrivedMs) / 1000));
  const freeRemainingSeconds = Math.max(0, Math.floor((freeWaitEndsAtMs - nowMs) / 1000));
  const overSeconds = Math.max(0, Math.floor((nowMs - freeWaitEndsAtMs) / 1000));
  const isChargingWait = nowMs > freeWaitEndsAtMs && overSeconds > 0;
  const billableMinutes = isChargingWait ? Math.ceil(overSeconds / 60) : 0;
  const liveWaitFee = round2(billableMinutes * WAIT_RATE_PER_MIN);

  const displaySec = isChargingWait ? overSeconds : freeRemainingSeconds;
  const mm = String(Math.floor(displaySec / 60)).padStart(2, '0');
  const ss = String(displaySec % 60).padStart(2, '0');

  return {
    elapsedSeconds,
    freeRemainingSeconds,
    isChargingWait,
    billableMinutes,
    liveWaitFee,
    formattedCountdown: `${mm}:${ss}`,
    isEarlyScheduledArrival,
    earlyArrivalSeconds,
    earlyArrivalMinutes,
    totalFreeMinutes,
    freeWaitEndsAtMs,
  };
}
