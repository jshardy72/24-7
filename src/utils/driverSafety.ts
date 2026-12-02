import { useEffect, useRef, useState } from 'react';
import { detectMobilePlatform } from './alarmAudio';

export type InCarDisplayMode = 'apple_carplay' | 'android_play' | 'phone_only';

export interface DriverDeviceSafetyStatus {
  platform: 'ios' | 'android' | 'desktop';
  charging: boolean | null; // null if Battery API unsupported on browser (e.g. iOS Safari)
  batteryLevel: number | null; // 0..100
  isOnline: boolean;
  motionWarningActive: boolean;
  lastMotionDetectedAt: number | null;
  wakeLockActive: boolean;
}

interface BatteryManagerLike {
  charging: boolean;
  level: number;
  addEventListener: (event: string, listener: () => void) => void;
  removeEventListener: (event: string, listener: () => void) => void;
}

export function getDefaultInCarSystem(): 'apple_carplay' | 'android_play' {
  const platform = detectMobilePlatform();
  return platform === 'android' ? 'android_play' : 'apple_carplay';
}

export function getInCarModeLabel(mode: InCarDisplayMode): string {
  if (mode === 'apple_carplay') return 'Apple CarPlay';
  if (mode === 'android_play') return 'Android Play';
  return 'Phone Only (Mounted)';
}

/**
 * Monitors real device safety telemetry for drivers:
 * - Battery charger connection state (Battery Status API where supported)
 * - Unexpected phone motion / handheld movement (DeviceMotion API when in CarPlay / Android Play mode)
 * - Network connection status (online/offline)
 * - Screen Wake Lock to keep CarPlay / Android Play / mounted phone screen active
 */
export function useDriverDeviceSafety(options: {
  monitorMotion: boolean;
  keepScreenAwake: boolean;
}): DriverDeviceSafetyStatus {
  const platform = detectMobilePlatform();
  const [charging, setCharging] = useState<boolean | null>(null);
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [motionWarningActive, setMotionWarningActive] = useState(false);
  const [lastMotionDetectedAt, setLastMotionDetectedAt] = useState<number | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const motionClearTimerRef = useRef<number | null>(null);

  // 1. Live Charger & Battery Monitor
  useEffect(() => {
    let battery: BatteryManagerLike | null = null;
    let disposed = false;

    const updateBattery = () => {
      if (!battery || disposed) return;
      setCharging(Boolean(battery.charging));
      setBatteryLevel(Math.round((battery.level ?? 1) * 100));
    };

    const nav = navigator as Navigator & {
      getBattery?: () => Promise<BatteryManagerLike>;
    };

    if (typeof nav !== 'undefined' && typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((bm) => {
          if (disposed) return;
          battery = bm;
          updateBattery();
          bm.addEventListener('chargingchange', updateBattery);
          bm.addEventListener('levelchange', updateBattery);
        })
        .catch(() => {
          // Battery API unavailable or blocked; keep null so UI shows static charger reminder
        });
    }

    return () => {
      disposed = true;
      if (battery) {
        battery.removeEventListener('chargingchange', updateBattery);
        battery.removeEventListener('levelchange', updateBattery);
      }
    };
  }, []);

  // 2. Network Connection Monitor
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // 3. Phone Motion / Handheld Movement Detector (for CarPlay / Android Play "without motion happening")
  useEffect(() => {
    if (!options.monitorMotion || typeof window === 'undefined') {
      setMotionWarningActive(false);
      return;
    }

    let lastX: number | null = null;
    let lastY: number | null = null;
    let lastZ: number | null = null;

    const handleMotion = (event: DeviceMotionEvent) => {
      const acc = event.acceleration;
      let magnitude = 0;

      if (acc && (acc.x !== null || acc.y !== null || acc.z !== null)) {
        magnitude = Math.sqrt(
          (acc.x || 0) * (acc.x || 0) +
            (acc.y || 0) * (acc.y || 0) +
            (acc.z || 0) * (acc.z || 0)
        );
      } else if (event.accelerationIncludingGravity) {
        const g = event.accelerationIncludingGravity;
        const gx = g.x || 0;
        const gy = g.y || 0;
        const gz = g.z || 0;
        if (lastX !== null && lastY !== null && lastZ !== null) {
          magnitude = Math.sqrt(
            (gx - lastX) * (gx - lastX) +
              (gy - lastY) * (gy - lastY) +
              (gz - lastZ) * (gz - lastZ)
          );
        }
        lastX = gx;
        lastY = gy;
        lastZ = gz;
      }

      // Threshold tuned to detect picking up / handling the phone while ignoring minor road vibration
      if (magnitude > 4.2) {
        setMotionWarningActive(true);
        setLastMotionDetectedAt(Date.now());
        if (motionClearTimerRef.current) {
          window.clearTimeout(motionClearTimerRef.current);
        }
        motionClearTimerRef.current = window.setTimeout(() => {
          setMotionWarningActive(false);
        }, 8000);
      }
    };

    window.addEventListener('devicemotion', handleMotion);
    return () => {
      window.removeEventListener('devicemotion', handleMotion);
      if (motionClearTimerRef.current) {
        window.clearTimeout(motionClearTimerRef.current);
      }
    };
  }, [options.monitorMotion]);

  // 4. Screen Wake Lock (keeps CarPlay / Android Play / mounted phone awake)
  useEffect(() => {
    if (!options.keepScreenAwake || typeof navigator === 'undefined') {
      setWakeLockActive(false);
      return;
    }

    let sentinel: { release?: () => Promise<void> } | null = null;
    let disposed = false;

    const requestLock = () => {
      const nav = navigator as Navigator & {
        wakeLock?: { request?: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
      };
      if (!nav.wakeLock?.request || disposed) return;
      nav.wakeLock
        .request('screen')
        .then((s) => {
          if (disposed) {
            s.release?.().catch(() => {});
            return;
          }
          sentinel = s;
          setWakeLockActive(true);
        })
        .catch(() => {
          setWakeLockActive(false);
        });
    };

    requestLock();
    const onVis = () => {
      if (document.visibilityState === 'visible') requestLock();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVis);
      if (sentinel?.release) {
        sentinel.release().catch(() => {});
      }
      setWakeLockActive(false);
    };
  }, [options.keepScreenAwake]);

  return {
    platform,
    charging,
    batteryLevel,
    isOnline,
    motionWarningActive,
    lastMotionDetectedAt,
    wakeLockActive,
  };
}
