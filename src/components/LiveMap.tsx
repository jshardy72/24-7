import React, { useMemo } from 'react';
import { Car, ExternalLink, MapPin, Navigation } from 'lucide-react';
import type { DriverProfile, NavAppPreference, RideRecord } from '../shared/types';
import { DOWNTOWN_MANSFIELD, SERVICE_RADIUS_MILES, estimateLegMetrics } from '../shared/pricing';
import {
  buildGoogleMapsAppUrls,
  buildGoogleMapsAreaUrls,
} from '../utils/alarmAudio';

export interface ActiveDriverRouteOverlay {
  driverId: string;
  driverLat: number;
  driverLng: number;
  driverName: string;
  targetLat: number;
  targetLng: number;
  targetLabel: string;
  etaMinutes: number | null;
  distanceMiles: number | null;
  isApproachingPickup: boolean;
}

export interface NearbyAvailableDriverRadarItem {
  id: string;
  label: string;
  queuePosition?: number;
}

interface LiveMapProps {
  drivers: DriverProfile[];
  activeRides?: RideRecord[];
  pickupPoint?: { lat: number; lng: number; address: string } | null;
  dropoffPoint?: { lat: number; lng: number; address: string } | null;
  originPoint?: { lat: number; lng: number } | null;
  activeDriverRoute?: ActiveDriverRouteOverlay | null;
  selectedDriverId?: string | null;
  onSelectDriver?: (driverId: string) => void;
  navApp?: NavAppPreference;
  heightClass?: string;
  showAllRides?: boolean;
  hideNavLinks?: boolean;
  showRadarPing?: boolean;
  nearbyAvailableDrivers?: NearbyAvailableDriverRadarItem[];
  isSearchingForDriver?: boolean;
}

/**
 * 100% Free Interactive Mansfield, OH 20-Mile Radius Live GPS Dispatch Map.
 * Uses ZERO billable Google Maps Platform APIs ($0.00 cost) and launches directly
 * into the driver's or rider's installed Google Maps app via official free rideshare deep links:
 * - iOS: comgooglemaps-x-callback:// (with traffic & Return-to-24/7-Rides button)
 * - Android: google.navigation:q=...&mode=d & geo:lat,lng
 * - Cross-platform: https://www.google.com/maps/dir/?api=1&...
 */
export const LiveMap: React.FC<LiveMapProps> = ({
  drivers,
  activeRides = [],
  pickupPoint,
  dropoffPoint,
  originPoint,
  activeDriverRoute = null,
  selectedDriverId,
  onSelectDriver,
  navApp: _navApp,
  heightClass = 'h-[360px]',
  showAllRides = false,
  hideNavLinks = false,
  showRadarPing = false,
  nearbyAvailableDrivers = [],
  isSearchingForDriver = false,
}) => {
  const visibleDrivers = useMemo(
    () =>
      drivers.filter(
        (d) =>
          d.locationVisible !== false &&
          d.isApproved &&
          (d.status === 'available' || d.status === 'on_ride' || showAllRides)
      ),
    [drivers, showAllRides]
  );

  // Compute bounding projection for zero-cost live GPS dispatch map
  const projection = useMemo(() => {
    const lats: number[] = activeDriverRoute ? [] : [DOWNTOWN_MANSFIELD.lat];
    const lngs: number[] = activeDriverRoute ? [] : [DOWNTOWN_MANSFIELD.lng];
    visibleDrivers.forEach((d) => {
      lats.push(d.lat);
      lngs.push(d.lng);
    });
    if (activeDriverRoute) {
      lats.push(activeDriverRoute.driverLat, activeDriverRoute.targetLat);
      lngs.push(activeDriverRoute.driverLng, activeDriverRoute.targetLng);
    }
    if (pickupPoint) {
      lats.push(pickupPoint.lat);
      lngs.push(pickupPoint.lng);
    }
    if (dropoffPoint) {
      lats.push(dropoffPoint.lat);
      lngs.push(dropoffPoint.lng);
    }
    if (originPoint && !activeDriverRoute) {
      lats.push(originPoint.lat);
      lngs.push(originPoint.lng);
    }
    if (showAllRides) {
      activeRides.forEach((r) => {
        lats.push(r.pickupLat, r.dropoffLat);
        lngs.push(r.pickupLng, r.dropoffLng);
      });
    }
    if (lats.length === 0) {
      lats.push(DOWNTOWN_MANSFIELD.lat);
      lngs.push(DOWNTOWN_MANSFIELD.lng);
    }

    const latPad = activeDriverRoute ? 0.025 : 0.06;
    const lngPad = activeDriverRoute ? 0.035 : 0.09;
    const minLat = Math.min(...lats) - latPad;
    const maxLat = Math.max(...lats) + latPad;
    const minLng = Math.min(...lngs) - lngPad;
    const maxLng = Math.max(...lngs) + lngPad;

    const toXY = (lat: number, lng: number) => {
      const x = ((lng - minLng) / Math.max(0.008, maxLng - minLng)) * 100;
      const y = ((maxLat - lat) / Math.max(0.008, maxLat - minLat)) * 100;
      return {
        x: Math.min(93, Math.max(7, x)),
        y: Math.min(82, Math.max(15, y)),
      };
    };

    return { toXY, minLat, maxLat, minLng, maxLng };
  }, [
    visibleDrivers,
    pickupPoint,
    dropoffPoint,
    originPoint,
    activeDriverRoute,
    activeRides,
    showAllRides,
  ]);

  const mansfieldXY = projection.toXY(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng);
  const pickupXY = pickupPoint ? projection.toXY(pickupPoint.lat, pickupPoint.lng) : null;
  const dropoffXY = dropoffPoint ? projection.toXY(dropoffPoint.lat, dropoffPoint.lng) : null;
  const activeDriverXY = activeDriverRoute
    ? projection.toXY(activeDriverRoute.driverLat, activeDriverRoute.driverLng)
    : null;
  const activeTargetXY = activeDriverRoute
    ? projection.toXY(activeDriverRoute.targetLat, activeDriverRoute.targetLng)
    : null;

  // Center point for the rider radar ping sweep when scanning nearby available drivers
  const radarAnchorXY = pickupXY || mansfieldXY;
  const showAmbientNearbyRadar =
    showRadarPing &&
    !activeDriverRoute &&
    (nearbyAvailableDrivers.length > 0 || isSearchingForDriver);

  // Privacy-safe ambient radar blips representing available drivers in the service zone
  // without exposing exact unaccepted driver GPS coordinates before ride acceptance.
  const ambientNearbyDriverBlips = useMemo(() => {
    if (!showRadarPing || activeDriverRoute || visibleDrivers.length > 0) return [];
    const capped = nearbyAvailableDrivers.slice(0, 6);
    const total = capped.length;
    if (total === 0) return [];

    return capped.map((driver, idx) => {
      let hash = 0;
      for (let i = 0; i < driver.id.length; i += 1) {
        hash = (hash * 31 + driver.id.charCodeAt(i)) % 360;
      }
      const baseAngleDeg = (idx * (360 / total) + (hash % 32) - 16 + 325) % 360;
      const angleRad = (baseAngleDeg * Math.PI) / 180;
      const radiusX = 16 + (idx % 2) * 7 + (hash % 4);
      const radiusY = 14 + ((idx + 1) % 2) * 6 + (hash % 3);
      const x = Math.min(84, Math.max(16, radarAnchorXY.x + Math.cos(angleRad) * radiusX));
      const y = Math.min(72, Math.max(24, radarAnchorXY.y + Math.sin(angleRad) * radiusY));
      return {
        ...driver,
        x,
        y,
        delayIndex: idx % 4,
      };
    });
  }, [showRadarPing, activeDriverRoute, visibleDrivers.length, nearbyAvailableDrivers, radarAnchorXY.x, radarAnchorXY.y]);

  // Compute free installed Google Maps app launch URLs (no API key, $0 charges)
  // When tracking an active driver, ALWAYS anchor on the DRIVER's live GPS location & route to target (never the rider's location)
  const navTarget = activeDriverRoute
    ? {
        lat: activeDriverRoute.targetLat,
        lng: activeDriverRoute.targetLng,
        address: activeDriverRoute.targetLabel,
      }
    : dropoffPoint || pickupPoint || null;
  const focusLat = activeDriverRoute
    ? activeDriverRoute.driverLat
    : originPoint?.lat ?? navTarget?.lat ?? DOWNTOWN_MANSFIELD.lat;
  const focusLng = activeDriverRoute
    ? activeDriverRoute.driverLng
    : originPoint?.lng ?? navTarget?.lng ?? DOWNTOWN_MANSFIELD.lng;

  const freeAreaUrls = useMemo(
    () =>
      buildGoogleMapsAreaUrls(
        focusLat,
        focusLng,
        activeDriverRoute
          ? `24/7 Rides Driver: ${activeDriverRoute.driverName}`
          : '24/7 Rides Mansfield Live GPS Area'
      ),
    [focusLat, focusLng, activeDriverRoute]
  );

  const freeNavUrls = useMemo(() => {
    if (!navTarget) return null;
    return buildGoogleMapsAppUrls({
      destinationAddress: navTarget.address,
      lat: navTarget.lat,
      lng: navTarget.lng,
      originLat: activeDriverRoute ? activeDriverRoute.driverLat : originPoint?.lat,
      originLng: activeDriverRoute ? activeDriverRoute.driverLng : originPoint?.lng,
    });
  }, [navTarget, originPoint, activeDriverRoute]);

  return (
    <div
      className={`relative w-full ${heightClass} overflow-hidden rounded-xl border border-slate-200 bg-slate-100 select-none`}
    >
      {/* Clean topographic & road grid SVG ($0 local GPS projection) */}
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 h-full w-full"
      >
        <defs>
          <pattern id="mansfield-grid" width="8" height="8" patternUnits="userSpaceOnUse">
            <path
              d="M 8 0 L 0 0 0 8"
              fill="none"
              stroke="#e2e8f0"
              strokeWidth="0.3"
            />
          </pattern>
        </defs>
        <rect width="100" height="100" fill="#f8fafc" />
        <rect width="100" height="100" fill="url(#mansfield-grid)" />

        {/* Major Ohio Highway Corridors (I-71, US-30, US-42) */}
        <path
          d="M 10 92 Q 48 56 88 12"
          fill="none"
          stroke="#cbd5e1"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M 4 50 Q 50 48 96 52"
          fill="none"
          stroke="#cbd5e1"
          strokeWidth="1.0"
          strokeLinecap="round"
        />
        <path
          d="M 42 5 L 54 95"
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="0.8"
        />

        {/* 20-Mile Service Geofence Ring around Downtown Mansfield */}
        <circle
          cx={mansfieldXY.x}
          cy={mansfieldXY.y}
          r="34"
          fill="rgba(29, 78, 216, 0.05)"
          stroke="#1d4ed8"
          strokeWidth="0.55"
          strokeDasharray="2 1.5"
        />

        {/* Active route line between Pickup & Dropoff */}
        {pickupXY && dropoffXY && (
          <line
            x1={pickupXY.x}
            y1={pickupXY.y}
            x2={dropoffXY.x}
            y2={dropoffXY.y}
            stroke="#1d4ed8"
            strokeWidth="0.9"
            strokeDasharray="2 1"
            strokeOpacity={activeDriverRoute ? '0.45' : '0.95'}
          />
        )}

        {/* Live Driver-to-Pickup / Driver-to-Destination glowing route line */}
        {activeDriverXY && activeTargetXY && activeDriverRoute && (
          <g>
            <line
              x1={activeDriverXY.x}
              y1={activeDriverXY.y}
              x2={activeTargetXY.x}
              y2={activeTargetXY.y}
              stroke={activeDriverRoute.isApproachingPickup ? '#10b981' : '#2563eb'}
              strokeWidth="2.4"
              strokeOpacity="0.25"
              strokeLinecap="round"
            />
            <line
              x1={activeDriverXY.x}
              y1={activeDriverXY.y}
              x2={activeTargetXY.x}
              y2={activeTargetXY.y}
              stroke={activeDriverRoute.isApproachingPickup ? '#059669' : '#2563eb'}
              strokeWidth="1.2"
              strokeLinecap="round"
              strokeDasharray="2.5 1.2"
            />
          </g>
        )}

        {/* Active Rides lines in Admin View */}
        {showAllRides &&
          activeRides.map((r) => {
            const p = projection.toXY(r.pickupLat, r.pickupLng);
            const d = projection.toXY(r.dropoffLat, r.dropoffLng);
            return (
              <line
                key={r.id}
                x1={p.x}
                y1={p.y}
                x2={d.x}
                y2={d.y}
                stroke="#0284c7"
                strokeWidth="0.6"
                strokeOpacity="0.65"
              />
            );
          })}
      </svg>

      {/* Smooth Rider Live Radar Sweep & Concentric Ping Field */}
      {showAmbientNearbyRadar && (
        <div
          style={{ left: `${radarAnchorXY.x}%`, top: `${radarAnchorXY.y}%` }}
          className="absolute -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none"
          aria-hidden="true"
        >
          <div className="relative h-56 w-56 flex items-center justify-center">
            {/* Subtle rotating radar sweep aperture */}
            <div
              className={`absolute inset-2 rounded-full live-map-radar-sweep ${
                isSearchingForDriver
                  ? 'bg-[conic-gradient(from_0deg,rgba(37,99,235,0.22)_0deg,rgba(37,99,235,0.06)_52deg,transparent_105deg,transparent_360deg)]'
                  : 'bg-[conic-gradient(from_0deg,rgba(16,185,129,0.20)_0deg,rgba(16,185,129,0.05)_52deg,transparent_105deg,transparent_360deg)]'
              }`}
            />
            {/* Three staggered concentric radar ping waves */}
            <span
              className={`absolute inset-0 rounded-full border-[1.5px] live-map-radar-wave ${
                isSearchingForDriver
                  ? 'border-blue-600/45 bg-blue-500/8'
                  : 'border-emerald-500/45 bg-emerald-400/8'
              }`}
            />
            <span
              className={`absolute inset-0 rounded-full border-[1.5px] live-map-radar-wave [animation-delay:1.1s] ${
                isSearchingForDriver
                  ? 'border-blue-500/40 bg-blue-400/6'
                  : 'border-emerald-500/40 bg-emerald-400/6'
              }`}
            />
            <span
              className={`absolute inset-0 rounded-full border-[1.5px] live-map-radar-wave [animation-delay:2.2s] ${
                isSearchingForDriver
                  ? 'border-blue-400/35 bg-blue-400/4'
                  : 'border-emerald-400/35 bg-emerald-400/4'
              }`}
            />
          </div>
        </div>
      )}

      {/* Downtown Mansfield Center Marker (hidden when zoomed in on live assigned driver tracking) */}
      {!activeDriverRoute && (
        <div
          style={{ left: `${mansfieldXY.x}%`, top: `${mansfieldXY.y}%` }}
          className="absolute -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none"
        >
          <div className="flex flex-col items-center">
            <div className="h-2.5 w-2.5 rounded-full bg-blue-700 ring-4 ring-blue-700/20" />
            <span className="mt-1 rounded bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 shadow-xs border border-slate-200 whitespace-nowrap">
              Downtown Mansfield, OH · {SERVICE_RADIUS_MILES}-Mi Radius
            </span>
          </div>
        </div>
      )}

      {/* Privacy-Safe Ambient Nearby Available Driver Radar Beacons (Rider Map pre-acceptance) */}
      {ambientNearbyDriverBlips.map((d) => {
        const isSelected = selectedDriverId === d.id;
        const primaryDelayClass =
          d.delayIndex === 0
            ? ''
            : d.delayIndex === 1
              ? '[animation-delay:0.55s]'
              : d.delayIndex === 2
                ? '[animation-delay:1.1s]'
                : '[animation-delay:1.65s]';
        const secondaryDelayClass =
          d.delayIndex === 0
            ? '[animation-delay:1.2s]'
            : d.delayIndex === 1
              ? '[animation-delay:1.75s]'
              : d.delayIndex === 2
                ? '[animation-delay:2.3s]'
                : '[animation-delay:0.45s]';

        return (
          <div
            key={`ambient-radar-${d.id}`}
            style={{ left: `${d.x}%`, top: `${d.y}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 z-20"
          >
            <div className="relative flex items-center justify-center">
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute h-11 w-11 rounded-full border-2 live-map-radar-ping ${primaryDelayClass} ${
                  isSelected
                    ? 'border-blue-500/65 bg-blue-500/15'
                    : 'border-emerald-500/65 bg-emerald-400/15'
                }`}
              />
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute h-11 w-11 rounded-full border live-map-radar-ping ${secondaryDelayClass} ${
                  isSelected
                    ? 'border-blue-400/50 bg-blue-400/10'
                    : 'border-emerald-400/50 bg-emerald-400/10'
                }`}
              />
              <button
                type="button"
                onClick={() => onSelectDriver?.(d.id)}
                title={`Available nearby driver: ${d.label} (tap to request)`}
                className={`relative flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold shadow-md border transition-transform hover:scale-105 active:scale-95 cursor-pointer whitespace-nowrap ${
                  isSelected
                    ? 'bg-blue-700 text-white border-blue-900 ring-2 ring-blue-300/80'
                    : 'bg-emerald-600 text-white border-emerald-800 hover:bg-emerald-700'
                }`}
              >
                <Car className="h-3 w-3 shrink-0" />
                <span>{d.label}</span>
                {typeof d.queuePosition === 'number' && d.queuePosition < 90 && (
                  <span className="font-mono text-[10px] opacity-90">#{d.queuePosition}</span>
                )}
              </button>
            </div>
          </div>
        );
      })}

      {/* Pickup Marker */}
      {pickupXY && pickupPoint && (
        <div
          style={{ left: `${pickupXY.x}%`, top: `${pickupXY.y}%` }}
          className="absolute -translate-x-1/2 -translate-y-full z-20"
        >
          <div className="flex items-center gap-1 rounded-lg bg-blue-700 px-2 py-1 text-[11px] font-bold text-white shadow-md whitespace-nowrap">
            <MapPin className="h-3 w-3" />
            Pickup
          </div>
        </div>
      )}

      {/* Dropoff Marker */}
      {dropoffXY && dropoffPoint && (
        <div
          style={{ left: `${dropoffXY.x}%`, top: `${dropoffXY.y}%` }}
          className="absolute -translate-x-1/2 -translate-y-full z-20"
        >
          <div className="flex items-center gap-1 rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-bold text-white shadow-md whitespace-nowrap">
            <MapPin className="h-3 w-3" />
            Dropoff
          </div>
        </div>
      )}

      {/* Active Ride Rider Pins (Admin View) */}
      {showAllRides &&
        activeRides.map((r) => {
          const p = projection.toXY(r.pickupLat, r.pickupLng);
          return (
            <div
              key={r.id}
              style={{ left: `${p.x}%`, top: `${p.y}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-10"
            >
              <div className="rounded-md bg-sky-700 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow whitespace-nowrap">
                Rider: {r.riderName.split(' ')[0]}
              </div>
            </div>
          );
        })}

      {/* Highlighted Live Assigned Driver Car Marker with Road ETA */}
      {activeDriverRoute && activeDriverXY && (
        <div
          style={{ left: `${activeDriverXY.x}%`, top: `${activeDriverXY.y}%` }}
          className="absolute -translate-x-1/2 -translate-y-1/2 z-40 pointer-events-none"
        >
          <div className="relative flex items-center justify-center">
            {showRadarPing && (
              <>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute h-14 w-14 rounded-full border-2 live-map-radar-ping ${
                    activeDriverRoute.isApproachingPickup
                      ? 'border-emerald-500/70 bg-emerald-400/20'
                      : 'border-blue-500/70 bg-blue-400/20'
                  }`}
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute h-14 w-14 rounded-full border live-map-radar-ping [animation-delay:1.2s] ${
                    activeDriverRoute.isApproachingPickup
                      ? 'border-emerald-400/50 bg-emerald-300/10'
                      : 'border-blue-400/50 bg-blue-300/10'
                  }`}
                />
              </>
            )}
            <div
              className={`relative flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-extrabold text-white shadow-lg border-2 whitespace-nowrap ${
                activeDriverRoute.isApproachingPickup
                  ? 'bg-emerald-600 border-emerald-900 ring-4 ring-emerald-400/40'
                  : 'bg-blue-700 border-blue-950 ring-4 ring-blue-400/40'
              }`}
            >
              <Car className="h-4 w-4 shrink-0" />
              <span>{activeDriverRoute.driverName.split(' ')[0]}</span>
              {activeDriverRoute.etaMinutes !== null && (
                <span className="rounded bg-black/25 px-1.5 py-0.5 font-mono text-[10px] font-extrabold tabular-nums">
                  {activeDriverRoute.etaMinutes === 0
                    ? 'ARRIVED'
                    : `${activeDriverRoute.etaMinutes} min`}
                  {activeDriverRoute.distanceMiles !== null && activeDriverRoute.etaMinutes > 0
                    ? ` · ${activeDriverRoute.distanceMiles.toFixed(1)} mi`
                    : ''}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Live Driver Pins */}
      {visibleDrivers
        .filter((d) => !activeDriverRoute || d.userId !== activeDriverRoute.driverId)
        .map((d, idx) => {
          const pos = projection.toXY(d.lat, d.lng);
          const eta = pickupPoint
            ? estimateLegMetrics(d.lat, d.lng, pickupPoint.lat, pickupPoint.lng).minutes +
              (d.status === 'on_ride' ? 10 : 0)
            : null;
          const isSelected = selectedDriverId === d.userId;
          const showPinPing = showRadarPing && d.status === 'available';
          const staggerClass =
            idx % 3 === 0 ? '' : idx % 3 === 1 ? '[animation-delay:0.75s]' : '[animation-delay:1.5s]';
          const staggerSecondClass =
            idx % 3 === 0
              ? '[animation-delay:1.2s]'
              : idx % 3 === 1
                ? '[animation-delay:1.95s]'
                : '[animation-delay:0.35s]';

          return (
            <div
              key={d.userId}
              style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-30"
            >
              <div className="relative flex items-center justify-center">
                {showPinPing && (
                  <>
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute h-11 w-11 rounded-full border-2 live-map-radar-ping ${staggerClass} ${
                        isSelected
                          ? 'border-blue-500/65 bg-blue-400/15'
                          : 'border-emerald-500/65 bg-emerald-400/15'
                      }`}
                    />
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute h-11 w-11 rounded-full border live-map-radar-ping ${staggerSecondClass} ${
                        isSelected
                          ? 'border-blue-400/50 bg-blue-400/10'
                          : 'border-emerald-400/50 bg-emerald-400/10'
                      }`}
                    />
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onSelectDriver?.(d.userId)}
                  className={`relative flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold shadow-md border transition-transform hover:scale-105 cursor-pointer whitespace-nowrap ${
                    isSelected
                      ? 'bg-blue-700 text-white border-blue-900 ring-2 ring-blue-300'
                      : d.status === 'available'
                        ? 'bg-emerald-600 text-white border-emerald-800'
                        : d.status === 'on_ride'
                          ? 'bg-amber-600 text-white border-amber-800'
                          : d.status === 'locked_cash_owed'
                            ? 'bg-red-700 text-white border-red-900'
                            : 'bg-slate-600 text-white border-slate-800'
                  }`}
                >
                  <Car className="h-3.5 w-3.5 shrink-0" />
                  <span>{d.name.split(' ')[0]}</span>
                  {d.queuePosition < 90 && (
                    <span className="font-mono text-[10px] opacity-90">#{d.queuePosition}</span>
                  )}
                  {eta !== null && (
                    <span className="font-mono text-[10px] opacity-95 tabular-nums">· {eta}m</span>
                  )}
                </button>
              </div>
            </div>
          );
        })}

      {/* Map Corner Legend — When tracking a live driver, shows Driver Live Location & ETA prominently */}
      {activeDriverRoute ? (
        <div className="absolute top-2.5 left-2.5 right-2.5 z-30 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/95 px-3 py-1.5 text-[11px] font-bold text-slate-800 shadow-sm border border-emerald-200">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>
              Driver: {activeDriverRoute.driverName} ·{' '}
              <span className="font-mono text-[10px] text-slate-600">
                {activeDriverRoute.driverLat.toFixed(4)}, {activeDriverRoute.driverLng.toFixed(4)}
              </span>
            </span>
          </span>
          <span
            className={`rounded px-2 py-0.5 font-mono text-[11px] font-extrabold text-white ${
              activeDriverRoute.isApproachingPickup ? 'bg-emerald-600' : 'bg-blue-700'
            }`}
          >
            {activeDriverRoute.etaMinutes === 0
              ? 'DRIVER ARRIVED'
              : activeDriverRoute.etaMinutes !== null
                ? `ETA ~${activeDriverRoute.etaMinutes} min${
                    activeDriverRoute.distanceMiles !== null
                      ? ` · ${activeDriverRoute.distanceMiles.toFixed(1)} mi`
                      : ''
                  }`
                : 'LIVE GPS'}
          </span>
        </div>
      ) : (
        <div className="absolute top-3 left-3 z-30 flex flex-wrap items-center gap-2.5 rounded-lg bg-white/95 px-3 py-1.5 text-[11px] font-medium text-slate-700 shadow-xs border border-slate-200">
          <span>Mansfield, OH ({SERVICE_RADIUS_MILES}mi)</span>
          <span className="text-slate-300">·</span>
          <span className="text-emerald-700 font-semibold tabular-nums">
            {ambientNearbyDriverBlips.length > 0
              ? `${nearbyAvailableDrivers.length} Available Nearby`
              : 'Available'}
          </span>
          <span className="text-amber-700 font-semibold">In Ride</span>
          {showAllRides && <span className="text-red-700 font-semibold">Locked</span>}
        </div>
      )}

      {/* 100% Free Google Maps Launcher Bar (hidden in Driver App where navigation auto-launches by default) */}
      {!hideNavLinks && (() => {
        const mapHref = freeNavUrls ? freeNavUrls.primaryUrl : freeAreaUrls.universalUrl;
        const webHref = freeNavUrls ? freeNavUrls.universalUrl : freeAreaUrls.universalUrl;
        const isNativeScheme =
          mapHref.startsWith('comgooglemaps') ||
          mapHref.startsWith('google.navigation:') ||
          mapHref.startsWith('intent://');
        return (
          <div className="absolute bottom-2.5 left-2.5 right-2.5 z-30 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/95 px-2.5 py-2 shadow-md border border-blue-200">
            <a
              href={mapHref}
              target={isNativeScheme ? undefined : '_blank'}
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-blue-800"
            >
              <Navigation className="h-3.5 w-3.5" />
              {activeDriverRoute
                ? `Track Driver Live Route${
                    activeDriverRoute.etaMinutes && activeDriverRoute.etaMinutes > 0
                      ? ` (ETA ~${activeDriverRoute.etaMinutes} min)`
                      : ''
                  }`
                : freeNavUrls
                  ? 'Free Google Maps Directions'
                  : 'Open Free Google Maps'}
              <ExternalLink className="h-3 w-3 opacity-80" />
            </a>

            {isNativeScheme && (
              <a
                href={webHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-200"
              >
                Google Maps Web
                <ExternalLink className="h-3 w-3 opacity-80" />
              </a>
            )}
          </div>
        );
      })()}
    </div>
  );
};
