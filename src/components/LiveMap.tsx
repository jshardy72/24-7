import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APILoadingStatus,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Car, Crosshair, ExternalLink, MapPin, Navigation, Radio } from 'lucide-react';
import type { DriverProfile, NavAppPreference, RideRecord } from '../shared/types';
import { DOWNTOWN_MANSFIELD, SERVICE_RADIUS_MILES, estimateLegMetrics } from '../shared/pricing';
import {
  buildGoogleMapsAppUrls,
  buildGoogleMapsAreaUrls,
} from '../utils/alarmAudio';

const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
const GMP_ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];
const SERVICE_RADIUS_METERS = SERVICE_RADIUS_MILES * 1609.344;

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

interface ClosestDriverSummary {
  driver: DriverProfile;
  distanceMiles: number;
  etaMinutes: number;
}

interface DriverAdvancedPinProps {
  driver: DriverProfile;
  isSelected: boolean;
  isClosest: boolean;
  showRadarPing: boolean;
  etaMinutes: number | null;
  distanceMiles: number | null;
  isInfoOpen: boolean;
  onOpenInfo: (driverId: string) => void;
  onCloseInfo: () => void;
  onSelectDriver?: (driverId: string) => void;
  staggerIdx: number;
}

const DriverAdvancedPin: React.FC<DriverAdvancedPinProps> = ({
  driver,
  isSelected,
  isClosest,
  showRadarPing,
  etaMinutes,
  distanceMiles,
  isInfoOpen,
  onOpenInfo,
  onCloseInfo,
  onSelectDriver,
  staggerIdx,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const showPinPing = showRadarPing && (driver.status === 'available' || isClosest);
  const staggerClass =
    staggerIdx % 3 === 0
      ? ''
      : staggerIdx % 3 === 1
        ? '[animation-delay:0.7s]'
        : '[animation-delay:1.4s]';
  const staggerSecondClass =
    staggerIdx % 3 === 0
      ? '[animation-delay:1.15s]'
      : staggerIdx % 3 === 1
        ? '[animation-delay:1.85s]'
        : '[animation-delay:0.35s]';

  const zIndex = isSelected ? 60 : isClosest ? 55 : driver.status === 'available' ? 40 : 30;

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: driver.lat, lng: driver.lng }}
        zIndex={zIndex}
        title={`${driver.name} (${driver.status === 'available' ? 'Available' : 'In Ride'})`}
        onClick={() => {
          onOpenInfo(driver.userId);
          onSelectDriver?.(driver.userId);
        }}
      >
        <div className="relative flex flex-col items-center justify-center">
          {isClosest && (
            <span className="mb-0.5 rounded-full bg-emerald-700 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-white shadow border border-emerald-900 whitespace-nowrap">
              Closest
            </span>
          )}
          <div className="relative flex items-center justify-center">
            {showPinPing && (
              <>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute h-12 w-12 rounded-full border-2 live-map-radar-ping ${staggerClass} ${
                    isSelected
                      ? 'border-blue-500/70 bg-blue-400/20'
                      : isClosest
                        ? 'border-emerald-500/80 bg-emerald-400/25'
                        : 'border-emerald-500/60 bg-emerald-400/15'
                  }`}
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute h-12 w-12 rounded-full border live-map-radar-ping ${staggerSecondClass} ${
                    isSelected
                      ? 'border-blue-400/50 bg-blue-400/10'
                      : 'border-emerald-400/50 bg-emerald-400/10'
                  }`}
                />
              </>
            )}
            <div
              className={`relative flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-extrabold shadow-md border transition-transform hover:scale-105 cursor-pointer whitespace-nowrap ${
                isSelected
                  ? 'bg-blue-700 text-white border-blue-950 ring-2 ring-blue-300'
                  : isClosest
                    ? 'bg-emerald-600 text-white border-emerald-950 ring-2 ring-emerald-300'
                    : driver.status === 'available'
                      ? 'bg-emerald-600 text-white border-emerald-800'
                      : driver.status === 'on_ride'
                        ? 'bg-amber-600 text-white border-amber-800'
                        : driver.status === 'locked_cash_owed'
                          ? 'bg-red-700 text-white border-red-900'
                          : 'bg-slate-600 text-white border-slate-800'
              }`}
            >
              <Car className="h-3.5 w-3.5 shrink-0" />
              <span>{driver.name.split(' ')[0]}</span>
              {driver.queuePosition < 90 && (
                <span className="font-mono text-[10px] opacity-90">#{driver.queuePosition}</span>
              )}
              {etaMinutes !== null && (
                <span className="font-mono text-[10px] opacity-95 tabular-nums">
                  · {etaMinutes}m
                </span>
              )}
            </div>
          </div>
        </div>
      </AdvancedMarker>

      {isInfoOpen && marker && (
        <InfoWindow anchor={marker} onCloseClick={onCloseInfo} maxWidth={230}>
          <div className="p-1 text-xs text-slate-800 space-y-1">
            <div className="font-extrabold text-slate-900 flex items-center gap-1.5">
              <span>{driver.name}</span>
              {isClosest && (
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                  Closest
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-600">
              {driver.vehicleColor} {driver.vehicleYear} {driver.vehicleMake} {driver.vehicleModel}
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
              <span
                className={
                  driver.status === 'available'
                    ? 'text-emerald-700'
                    : driver.status === 'on_ride'
                      ? 'text-amber-700'
                      : 'text-slate-600'
                }
              >
                {driver.status === 'available'
                  ? 'Available Now'
                  : driver.status === 'on_ride'
                    ? 'On Active Ride'
                    : driver.status.replace(/_/g, ' ')}
              </span>
              {distanceMiles !== null && etaMinutes !== null && (
                <span className="font-mono text-slate-700 tabular-nums">
                  {distanceMiles.toFixed(1)} mi · ~{etaMinutes}m
                </span>
              )}
            </div>
            <div className="font-mono text-[10px] text-slate-500">
              GPS: {driver.lat.toFixed(4)}, {driver.lng.toFixed(4)}
            </div>
            {onSelectDriver && (
              <button
                type="button"
                onClick={() => {
                  onSelectDriver(driver.userId);
                  onCloseInfo();
                }}
                className="mt-1 w-full rounded-md bg-blue-700 px-2 py-1 text-[11px] font-bold text-white hover:bg-blue-800 cursor-pointer"
              >
                {isSelected ? 'Selected Driver' : 'Request This Driver'}
              </button>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
};

interface GoogleRadarOverlaysProps {
  visibleDrivers: DriverProfile[];
  activeRides: RideRecord[];
  pickupPoint?: { lat: number; lng: number; address: string } | null;
  dropoffPoint?: { lat: number; lng: number; address: string } | null;
  originPoint?: { lat: number; lng: number } | null;
  activeDriverRoute?: ActiveDriverRouteOverlay | null;
  closestDriver: ClosestDriverSummary | null;
  anchorPoint: { lat: number; lng: number };
  showAllRides: boolean;
  recenterNonce: number;
}

interface MapCircleHandle {
  setMap: (map: unknown) => void;
}

interface MapPolylineHandle {
  setMap: (map: unknown) => void;
  setPath: (path: Array<{ lat: number; lng: number }>) => void;
  setOptions: (options: Record<string, unknown>) => void;
}

const GoogleRadarOverlays: React.FC<GoogleRadarOverlaysProps> = ({
  visibleDrivers,
  activeRides,
  pickupPoint,
  dropoffPoint,
  originPoint,
  activeDriverRoute,
  closestDriver,
  anchorPoint,
  showAllRides,
  recenterNonce,
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const coreLib = useMapsLibrary('core');

  // Store imperative overlays strictly in useRef (never useState)
  const geofenceCircleRef = useRef<MapCircleHandle | null>(null);
  const pickupDropoffLineRef = useRef<MapPolylineHandle | null>(null);
  const activeDriverLineRef = useRef<MapPolylineHandle | null>(null);
  const closestTetherLineRef = useRef<MapPolylineHandle | null>(null);
  const adminRideLinesRef = useRef<MapPolylineHandle[]>([]);
  const userInteractedRef = useRef(false);
  const lastFitSigRef = useRef<string>('');

  // Track manual user drag/zoom so 3-second GPS refreshes never fight user panning
  useEffect(() => {
    if (!map) return;
    const dragListener = map.addListener('dragstart', () => {
      userInteractedRef.current = true;
    });
    const zoomListener = map.addListener('zoom_changed', () => {
      // Allow initial auto-fit; user zoom changes are respected after fit
    });
    return () => {
      dragListener.remove();
      zoomListener.remove();
    };
  }, [map]);

  // Reset userInteracted flag when user explicitly taps Re-center
  useEffect(() => {
    if (recenterNonce > 0) {
      userInteractedRef.current = false;
      lastFitSigRef.current = '';
    }
  }, [recenterNonce]);

  // Draw Mansfield service-radius geofence circle
  useEffect(() => {
    if (!map || !mapsLib) return;
    if (!geofenceCircleRef.current) {
      geofenceCircleRef.current = new mapsLib.Circle({
        map,
        center: { lat: DOWNTOWN_MANSFIELD.lat, lng: DOWNTOWN_MANSFIELD.lng },
        radius: SERVICE_RADIUS_METERS,
        strokeColor: '#1d4ed8',
        strokeOpacity: 0.35,
        strokeWeight: 1.5,
        fillColor: '#1d4ed8',
        fillOpacity: 0.03,
        clickable: false,
      });
    } else {
      geofenceCircleRef.current.setMap(map);
    }
    return () => {
      if (geofenceCircleRef.current) {
        geofenceCircleRef.current.setMap(null);
        geofenceCircleRef.current = null;
      }
    };
  }, [map, mapsLib]);

  // Draw Pickup -> Dropoff polyline
  const pickupLat = pickupPoint?.lat ?? null;
  const pickupLng = pickupPoint?.lng ?? null;
  const dropoffLat = dropoffPoint?.lat ?? null;
  const dropoffLng = dropoffPoint?.lng ?? null;
  const hasActiveRoute = Boolean(activeDriverRoute);

  useEffect(() => {
    if (!map || !mapsLib) return;
    if (pickupLat !== null && pickupLng !== null && dropoffLat !== null && dropoffLng !== null) {
      const path = [
        { lat: pickupLat, lng: pickupLng },
        { lat: dropoffLat, lng: dropoffLng },
      ];
      if (!pickupDropoffLineRef.current) {
        pickupDropoffLineRef.current = new mapsLib.Polyline({
          map,
          path,
          geodesic: true,
          strokeColor: '#1d4ed8',
          strokeOpacity: hasActiveRoute ? 0.45 : 0.85,
          strokeWeight: 3,
          clickable: false,
        });
      } else {
        pickupDropoffLineRef.current.setPath(path);
        pickupDropoffLineRef.current.setOptions({
          strokeOpacity: hasActiveRoute ? 0.45 : 0.85,
        });
      }
    } else if (pickupDropoffLineRef.current) {
      pickupDropoffLineRef.current.setMap(null);
      pickupDropoffLineRef.current = null;
    }
  }, [map, mapsLib, pickupLat, pickupLng, dropoffLat, dropoffLng, hasActiveRoute]);

  // Draw Live Active Driver -> Target polyline
  const activeDriverLat = activeDriverRoute?.driverLat ?? null;
  const activeDriverLng = activeDriverRoute?.driverLng ?? null;
  const activeTargetLat = activeDriverRoute?.targetLat ?? null;
  const activeTargetLng = activeDriverRoute?.targetLng ?? null;
  const isApproachingPickup = Boolean(activeDriverRoute?.isApproachingPickup);

  useEffect(() => {
    if (!map || !mapsLib) return;
    if (
      activeDriverLat !== null &&
      activeDriverLng !== null &&
      activeTargetLat !== null &&
      activeTargetLng !== null
    ) {
      const path = [
        { lat: activeDriverLat, lng: activeDriverLng },
        { lat: activeTargetLat, lng: activeTargetLng },
      ];
      const color = isApproachingPickup ? '#059669' : '#2563eb';
      if (!activeDriverLineRef.current) {
        activeDriverLineRef.current = new mapsLib.Polyline({
          map,
          path,
          geodesic: true,
          strokeColor: color,
          strokeOpacity: 0.92,
          strokeWeight: 4,
          clickable: false,
        });
      } else {
        activeDriverLineRef.current.setPath(path);
        activeDriverLineRef.current.setOptions({ strokeColor: color });
      }
    } else if (activeDriverLineRef.current) {
      activeDriverLineRef.current.setMap(null);
      activeDriverLineRef.current = null;
    }
  }, [
    map,
    mapsLib,
    activeDriverLat,
    activeDriverLng,
    activeTargetLat,
    activeTargetLng,
    isApproachingPickup,
  ]);

  // Draw Closest Driver -> Rider Anchor radar tether while ordering (no active assigned ride yet)
  const closestLat = !activeDriverRoute && !showAllRides ? closestDriver?.driver.lat ?? null : null;
  const closestLng = !activeDriverRoute && !showAllRides ? closestDriver?.driver.lng ?? null : null;
  const anchorLat = anchorPoint.lat;
  const anchorLng = anchorPoint.lng;

  useEffect(() => {
    if (!map || !mapsLib) return;
    if (closestLat !== null && closestLng !== null) {
      const path = [
        { lat: closestLat, lng: closestLng },
        { lat: anchorLat, lng: anchorLng },
      ];
      if (!closestTetherLineRef.current) {
        closestTetherLineRef.current = new mapsLib.Polyline({
          map,
          path,
          geodesic: true,
          strokeColor: '#059669',
          strokeOpacity: 0,
          strokeWeight: 3,
          clickable: false,
          icons: [
            {
              icon: {
                path: 'M 0,-1 0,1',
                strokeOpacity: 0.9,
                strokeColor: '#059669',
                scale: 3,
              },
              offset: '0',
              repeat: '14px',
            },
          ],
        });
      } else {
        closestTetherLineRef.current.setPath(path);
      }
    } else if (closestTetherLineRef.current) {
      closestTetherLineRef.current.setMap(null);
      closestTetherLineRef.current = null;
    }
  }, [map, mapsLib, closestLat, closestLng, anchorLat, anchorLng]);

  // Draw Admin Active Rides polylines
  const adminRidesKey = showAllRides
    ? activeRides
        .map(
          (r) =>
            `${r.id}:${r.pickupLat.toFixed(4)},${r.pickupLng.toFixed(4)}->${r.dropoffLat.toFixed(4)},${r.dropoffLng.toFixed(4)}`
        )
        .join('|')
    : '';

  useEffect(() => {
    if (!map || !mapsLib) return;
    adminRideLinesRef.current.forEach((line) => line.setMap(null));
    adminRideLinesRef.current = [];
    if (showAllRides && activeRides.length > 0) {
      adminRideLinesRef.current = activeRides.map(
        (r) =>
          new mapsLib.Polyline({
            map,
            path: [
              { lat: r.pickupLat, lng: r.pickupLng },
              { lat: r.dropoffLat, lng: r.dropoffLng },
            ],
            geodesic: true,
            strokeColor: '#0284c7',
            strokeOpacity: 0.7,
            strokeWeight: 2.5,
            clickable: false,
          })
      );
    }
    return () => {
      adminRideLinesRef.current.forEach((line) => line.setMap(null));
      adminRideLinesRef.current = [];
    };
  }, [map, mapsLib, showAllRides, adminRidesKey]);

  // Cleanup all polylines on unmount
  useEffect(() => {
    return () => {
      pickupDropoffLineRef.current?.setMap(null);
      activeDriverLineRef.current?.setMap(null);
      closestTetherLineRef.current?.setMap(null);
      adminRideLinesRef.current.forEach((line) => line.setMap(null));
    };
  }, []);

  // Smart auto-fit bounds on initial load, route/pickup changes, or explicit Re-center
  const fitSignature = [
    recenterNonce,
    activeDriverRoute
      ? `active:${activeDriverRoute.driverId}:${activeDriverRoute.targetLat.toFixed(3)},${activeDriverRoute.targetLng.toFixed(3)}`
      : 'browse',
    pickupLat !== null && pickupLng !== null ? `p:${pickupLat.toFixed(3)},${pickupLng.toFixed(3)}` : 'p:none',
    dropoffLat !== null && dropoffLng !== null ? `d:${dropoffLat.toFixed(3)},${dropoffLng.toFixed(3)}` : 'd:none',
    originPoint ? `o:${originPoint.lat.toFixed(3)},${originPoint.lng.toFixed(3)}` : 'o:none',
    visibleDrivers.length > 0 ? `drv:${visibleDrivers.length}` : 'drv:0',
    showAllRides ? `rides:${activeRides.length}` : '',
  ].join('|');

  useEffect(() => {
    if (!map) return;
    if (userInteractedRef.current && recenterNonce === 0) return;
    if (lastFitSigRef.current === fitSignature) return;
    lastFitSigRef.current = fitSignature;

    const points: Array<{ lat: number; lng: number }> = [];
    if (activeDriverRoute) {
      points.push(
        { lat: activeDriverRoute.driverLat, lng: activeDriverRoute.driverLng },
        { lat: activeDriverRoute.targetLat, lng: activeDriverRoute.targetLng }
      );
    } else {
      visibleDrivers.forEach((d) => points.push({ lat: d.lat, lng: d.lng }));
      if (pickupPoint) points.push({ lat: pickupPoint.lat, lng: pickupPoint.lng });
      if (dropoffPoint) points.push({ lat: dropoffPoint.lat, lng: dropoffPoint.lng });
      if (originPoint) points.push({ lat: originPoint.lat, lng: originPoint.lng });
      if (showAllRides) {
        activeRides.forEach((r) => {
          points.push({ lat: r.pickupLat, lng: r.pickupLng });
          points.push({ lat: r.dropoffLat, lng: r.dropoffLng });
        });
      }
    }

    if (points.length === 0) {
      map.setCenter({ lat: DOWNTOWN_MANSFIELD.lat, lng: DOWNTOWN_MANSFIELD.lng });
      map.setZoom(12);
      return;
    }

    if (points.length === 1) {
      map.setCenter(points[0]);
      map.setZoom(13);
      return;
    }

    if (coreLib?.LatLngBounds) {
      const bounds = new coreLib.LatLngBounds();
      points.forEach((pt) => bounds.extend(pt));
      map.fitBounds(bounds, { top: 64, right: 44, bottom: 72, left: 44 });
      const onceListener = map.addListener('idle', () => {
        const currentZoom = map.getZoom();
        if (typeof currentZoom === 'number' && currentZoom > 15) {
          map.setZoom(15);
        }
        onceListener.remove();
      });
    }
  }, [map, coreLib, fitSignature, recenterNonce]);

  return null;
};

interface GoogleRadarMapCanvasProps {
  visibleDrivers: DriverProfile[];
  activeRides: RideRecord[];
  pickupPoint?: { lat: number; lng: number; address: string } | null;
  dropoffPoint?: { lat: number; lng: number; address: string } | null;
  originPoint?: { lat: number; lng: number } | null;
  activeDriverRoute?: ActiveDriverRouteOverlay | null;
  closestDriver: ClosestDriverSummary | null;
  anchorPoint: { lat: number; lng: number };
  selectedDriverId?: string | null;
  onSelectDriver?: (driverId: string) => void;
  showAllRides: boolean;
  showRadarPing: boolean;
  recenterNonce: number;
  onFallbackRequired: () => void;
}

const GoogleRadarMapCanvas: React.FC<GoogleRadarMapCanvasProps> = ({
  visibleDrivers,
  activeRides,
  pickupPoint,
  dropoffPoint,
  originPoint,
  activeDriverRoute,
  closestDriver,
  anchorPoint,
  selectedDriverId,
  onSelectDriver,
  showAllRides,
  showRadarPing,
  recenterNonce,
  onFallbackRequired,
}) => {
  const apiStatus = useApiLoadingStatus();
  const [openInfoDriverId, setOpenInfoDriverId] = useState<string | null>(null);

  useEffect(() => {
    if (
      apiStatus === APILoadingStatus.FAILED ||
      apiStatus === APILoadingStatus.AUTH_FAILURE
    ) {
      onFallbackRequired();
    }
  }, [apiStatus, onFallbackRequired]);

  const initialCenter = useMemo(
    () =>
      activeDriverRoute
        ? { lat: activeDriverRoute.driverLat, lng: activeDriverRoute.driverLng }
        : pickupPoint
          ? { lat: pickupPoint.lat, lng: pickupPoint.lng }
          : originPoint
            ? { lat: originPoint.lat, lng: originPoint.lng }
            : { lat: DOWNTOWN_MANSFIELD.lat, lng: DOWNTOWN_MANSFIELD.lng },
    // Intentionally compute once for defaultCenter
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleCloseInfo = useCallback(() => setOpenInfoDriverId(null), []);

  return (
    <div className="absolute inset-0 h-full w-full">
      <GoogleMap
        mapId="DEMO_MAP_ID"
        internalUsageAttributionIds={GMP_ATTRIBUTION_IDS}
        defaultCenter={initialCenter}
        defaultZoom={12}
        gestureHandling="greedy"
        disableDefaultUI
        zoomControl
        clickableIcons={false}
        className="h-full w-full"
      >
        <GoogleRadarOverlays
          visibleDrivers={visibleDrivers}
          activeRides={activeRides}
          pickupPoint={pickupPoint}
          dropoffPoint={dropoffPoint}
          originPoint={originPoint}
          activeDriverRoute={activeDriverRoute}
          closestDriver={closestDriver}
          anchorPoint={anchorPoint}
          showAllRides={showAllRides}
          recenterNonce={recenterNonce}
        />

        {/* Pickup Marker */}
        {pickupPoint && (
          <AdvancedMarker
            position={{ lat: pickupPoint.lat, lng: pickupPoint.lng }}
            zIndex={45}
            title={`Pickup: ${pickupPoint.address}`}
          >
            <div className="flex items-center gap-1 rounded-lg bg-blue-700 px-2 py-1 text-[11px] font-bold text-white shadow-md border border-blue-900 whitespace-nowrap">
              <MapPin className="h-3 w-3 shrink-0" />
              <span>Pickup</span>
            </div>
          </AdvancedMarker>
        )}

        {/* Dropoff Marker */}
        {dropoffPoint && (
          <AdvancedMarker
            position={{ lat: dropoffPoint.lat, lng: dropoffPoint.lng }}
            zIndex={45}
            title={`Dropoff: ${dropoffPoint.address}`}
          >
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-bold text-white shadow-md border border-slate-700 whitespace-nowrap">
              <MapPin className="h-3 w-3 shrink-0" />
              <span>Dropoff</span>
            </div>
          </AdvancedMarker>
        )}

        {/* Rider Live GPS Marker ("You") when ordering and pickup isn't on same spot */}
        {originPoint && !activeDriverRoute && !showAllRides && (
          <AdvancedMarker
            position={{ lat: originPoint.lat, lng: originPoint.lng }}
            zIndex={35}
            title="Your Location"
          >
            <div className="relative flex items-center justify-center">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute h-9 w-9 rounded-full bg-blue-500/25 border border-blue-600/50 live-map-radar-ping"
              />
              <div className="h-3.5 w-3.5 rounded-full bg-blue-600 border-2 border-white shadow-md" />
            </div>
          </AdvancedMarker>
        )}

        {/* Active Ride Rider Pins (Admin View) */}
        {showAllRides &&
          activeRides.map((r) => (
            <AdvancedMarker
              key={`admin-ride-${r.id}`}
              position={{ lat: r.pickupLat, lng: r.pickupLng }}
              zIndex={25}
              title={`Rider: ${r.riderName} (${r.pickupAddress})`}
            >
              <div className="rounded-md bg-sky-700 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow border border-sky-900 whitespace-nowrap">
                Rider: {r.riderName.split(' ')[0]}
              </div>
            </AdvancedMarker>
          ))}

        {/* Highlighted Live Assigned Driver Marker */}
        {activeDriverRoute && (
          <AdvancedMarker
            position={{
              lat: activeDriverRoute.driverLat,
              lng: activeDriverRoute.driverLng,
            }}
            zIndex={80}
            title={`Assigned Driver: ${activeDriverRoute.driverName}`}
          >
            <div className="relative flex items-center justify-center">
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute h-14 w-14 rounded-full border-2 live-map-radar-ping ${
                  activeDriverRoute.isApproachingPickup
                    ? 'border-emerald-500/75 bg-emerald-400/25'
                    : 'border-blue-500/75 bg-blue-400/25'
                }`}
              />
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute h-14 w-14 rounded-full border live-map-radar-ping [animation-delay:1.15s] ${
                  activeDriverRoute.isApproachingPickup
                    ? 'border-emerald-400/55 bg-emerald-300/15'
                    : 'border-blue-400/55 bg-blue-300/15'
                }`}
              />
              <div
                className={`relative flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-extrabold text-white shadow-lg border-2 whitespace-nowrap ${
                  activeDriverRoute.isApproachingPickup
                    ? 'bg-emerald-600 border-emerald-950 ring-4 ring-emerald-400/40'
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
          </AdvancedMarker>
        )}

        {/* All Live Online Driver Markers */}
        {visibleDrivers
          .filter((d) => !activeDriverRoute || d.userId !== activeDriverRoute.driverId)
          .map((d, idx) => {
            const metrics = estimateLegMetrics(d.lat, d.lng, anchorPoint.lat, anchorPoint.lng);
            const eta = metrics.minutes + (d.status === 'on_ride' ? 10 : 0);
            const isClosest =
              !activeDriverRoute && !showAllRides && closestDriver?.driver.userId === d.userId;

            return (
              <DriverAdvancedPin
                key={d.userId}
                driver={d}
                isSelected={selectedDriverId === d.userId}
                isClosest={isClosest}
                showRadarPing={showRadarPing || isClosest}
                etaMinutes={eta}
                distanceMiles={metrics.miles}
                isInfoOpen={openInfoDriverId === d.userId}
                onOpenInfo={setOpenInfoDriverId}
                onCloseInfo={handleCloseInfo}
                onSelectDriver={onSelectDriver}
                staggerIdx={idx}
              />
            );
          })}
      </GoogleMap>
    </div>
  );
};

/**
 * Interactive Google Maps LIVE GPS Radar for 24/7 Rides (Mansfield, OH).
 * Shows real-time driver locations to Riders and Admins at all times (refreshed every 3 seconds),
 * automatically highlights the closest driver even while ordering, and falls back gracefully
 * to a local vector GPS radar only if the Google Maps API key is unavailable or quota-limited.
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
  showRadarPing = true,
  nearbyAvailableDrivers = [],
  isSearchingForDriver = false,
}) => {
  const [useSvgFallback, setUseSvgFallback] = useState<boolean>(!GOOGLE_MAPS_API_KEY);
  const [recenterNonce, setRecenterNonce] = useState(0);

  useEffect(() => {
    if (!GOOGLE_MAPS_API_KEY) {
      setUseSvgFallback(true);
      return;
    }
    const handleQuotaExceeded = () => {
      setUseSvgFallback(true);
    };
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    };
  }, []);

  const visibleDrivers = useMemo(
    () =>
      drivers.filter(
        (d) =>
          d.locationVisible !== false &&
          d.isApproved &&
          Number.isFinite(d.lat) &&
          Number.isFinite(d.lng) &&
          (d.status === 'available' || d.status === 'on_ride' || showAllRides)
      ),
    [drivers, showAllRides]
  );

  // Anchor used to calculate Closest Driver (Pickup -> Rider GPS -> Downtown Mansfield)
  const anchorPoint = useMemo(() => {
    if (pickupPoint) return { lat: pickupPoint.lat, lng: pickupPoint.lng };
    if (originPoint) return { lat: originPoint.lat, lng: originPoint.lng };
    return { lat: DOWNTOWN_MANSFIELD.lat, lng: DOWNTOWN_MANSFIELD.lng };
  }, [pickupPoint, originPoint]);

  // Identify the closest online driver to the rider (prefer Available drivers first, then On Ride)
  const closestDriver = useMemo<ClosestDriverSummary | null>(() => {
    if (visibleDrivers.length === 0) return null;
    const availablePool = visibleDrivers.filter((d) => d.status === 'available');
    const pool = availablePool.length > 0
      ? availablePool
      : visibleDrivers.filter((d) => d.status === 'on_ride');
    if (pool.length === 0) return null;

    let best: ClosestDriverSummary | null = null;
    for (const d of pool) {
      const leg = estimateLegMetrics(d.lat, d.lng, anchorPoint.lat, anchorPoint.lng);
      const etaMinutes = leg.minutes + (d.status === 'on_ride' ? 10 : 0);
      if (!best || leg.miles < best.distanceMiles) {
        best = {
          driver: d,
          distanceMiles: leg.miles,
          etaMinutes,
        };
      }
    }
    return best;
  }, [visibleDrivers, anchorPoint.lat, anchorPoint.lng]);

  // Fallback SVG projection (only used if Google Maps key is missing or quota exceeded)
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

    return { toXY };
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

  const radarAnchorXY = pickupXY || mansfieldXY;
  const showAmbientNearbyRadar =
    useSvgFallback &&
    showRadarPing &&
    !activeDriverRoute &&
    (nearbyAvailableDrivers.length > 0 || isSearchingForDriver || visibleDrivers.length > 0);

  // External Google Maps App launcher links (for turn-by-turn or full-screen open)
  const navTarget = activeDriverRoute
    ? {
        lat: activeDriverRoute.targetLat,
        lng: activeDriverRoute.targetLng,
        address: activeDriverRoute.targetLabel,
      }
    : dropoffPoint || pickupPoint || null;
  const focusLat = activeDriverRoute
    ? activeDriverRoute.driverLat
    : closestDriver?.driver.lat ?? originPoint?.lat ?? navTarget?.lat ?? DOWNTOWN_MANSFIELD.lat;
  const focusLng = activeDriverRoute
    ? activeDriverRoute.driverLng
    : closestDriver?.driver.lng ?? originPoint?.lng ?? navTarget?.lng ?? DOWNTOWN_MANSFIELD.lng;

  const freeAreaUrls = useMemo(
    () =>
      buildGoogleMapsAreaUrls(
        focusLat,
        focusLng,
        activeDriverRoute
          ? `24/7 Rides Driver: ${activeDriverRoute.driverName}`
          : closestDriver
            ? `24/7 Rides Closest Driver: ${closestDriver.driver.name}`
            : '24/7 Rides Mansfield Live GPS Area'
      ),
    [focusLat, focusLng, activeDriverRoute, closestDriver]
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

  const availableOnlineCount = visibleDrivers.filter((d) => d.status === 'available').length;
  const onRideOnlineCount = visibleDrivers.filter((d) => d.status === 'on_ride').length;

  const handleFallbackRequired = useCallback(() => {
    setUseSvgFallback(true);
  }, []);

  return (
    <div
      className={`relative w-full ${heightClass} overflow-hidden rounded-xl border border-slate-200 bg-slate-100 select-none`}
    >
      {/* PRIMARY DEFAULT: Interactive Live Google Maps GPS Radar */}
      {!useSvgFallback && GOOGLE_MAPS_API_KEY ? (
        <GoogleRadarMapCanvas
          visibleDrivers={visibleDrivers}
          activeRides={activeRides}
          pickupPoint={pickupPoint}
          dropoffPoint={dropoffPoint}
          originPoint={originPoint}
          activeDriverRoute={activeDriverRoute}
          closestDriver={closestDriver}
          anchorPoint={anchorPoint}
          selectedDriverId={selectedDriverId}
          onSelectDriver={onSelectDriver}
          showAllRides={showAllRides}
          showRadarPing={showRadarPing}
          recenterNonce={recenterNonce}
          onFallbackRequired={handleFallbackRequired}
        />
      ) : (
        /* AUTOMATIC FALLBACK: Local Vector GPS Radar when Google Maps key is absent or quota-reached */
        <>
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full"
          >
            <defs>
              <pattern id="mansfield-grid" width="8" height="8" patternUnits="userSpaceOnUse">
                <path d="M 8 0 L 0 0 0 8" fill="none" stroke="#e2e8f0" strokeWidth="0.3" />
              </pattern>
            </defs>
            <rect width="100" height="100" fill="#f8fafc" />
            <rect width="100" height="100" fill="url(#mansfield-grid)" />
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
            <circle
              cx={mansfieldXY.x}
              cy={mansfieldXY.y}
              r="34"
              fill="rgba(29, 78, 216, 0.05)"
              stroke="#1d4ed8"
              strokeWidth="0.55"
              strokeDasharray="2 1.5"
            />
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
            {activeDriverXY && activeTargetXY && activeDriverRoute && (
              <line
                x1={activeDriverXY.x}
                y1={activeDriverXY.y}
                x2={activeTargetXY.x}
                y2={activeTargetXY.y}
                stroke={activeDriverRoute.isApproachingPickup ? '#059669' : '#2563eb'}
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeDasharray="2.5 1.2"
              />
            )}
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

          {showAmbientNearbyRadar && (
            <div
              style={{ left: `${radarAnchorXY.x}%`, top: `${radarAnchorXY.y}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none"
              aria-hidden="true"
            >
              <div className="relative h-56 w-56 flex items-center justify-center">
                <span className="absolute inset-0 rounded-full border-[1.5px] border-emerald-500/45 bg-emerald-400/8 live-map-radar-wave" />
                <span className="absolute inset-0 rounded-full border-[1.5px] border-emerald-500/40 bg-emerald-400/6 live-map-radar-wave [animation-delay:1.1s]" />
              </div>
            </div>
          )}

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

          {activeDriverRoute && activeDriverXY && (
            <div
              style={{ left: `${activeDriverXY.x}%`, top: `${activeDriverXY.y}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-40 pointer-events-none"
            >
              <div
                className={`relative flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-extrabold text-white shadow-lg border-2 whitespace-nowrap ${
                  activeDriverRoute.isApproachingPickup
                    ? 'bg-emerald-600 border-emerald-900'
                    : 'bg-blue-700 border-blue-950'
                }`}
              >
                <Car className="h-4 w-4 shrink-0" />
                <span>{activeDriverRoute.driverName.split(' ')[0]}</span>
              </div>
            </div>
          )}

          {visibleDrivers
            .filter((d) => !activeDriverRoute || d.userId !== activeDriverRoute.driverId)
            .map((d) => {
              const pos = projection.toXY(d.lat, d.lng);
              const leg = estimateLegMetrics(d.lat, d.lng, anchorPoint.lat, anchorPoint.lng);
              const eta = leg.minutes + (d.status === 'on_ride' ? 10 : 0);
              const isClosest =
                !activeDriverRoute && !showAllRides && closestDriver?.driver.userId === d.userId;
              const isSelected = selectedDriverId === d.userId;

              return (
                <div
                  key={d.userId}
                  style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 z-30"
                >
                  <button
                    type="button"
                    onClick={() => onSelectDriver?.(d.userId)}
                    className={`relative flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold shadow-md border cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? 'bg-blue-700 text-white border-blue-900 ring-2 ring-blue-300'
                        : isClosest
                          ? 'bg-emerald-600 text-white border-emerald-900 ring-2 ring-emerald-300'
                          : d.status === 'available'
                            ? 'bg-emerald-600 text-white border-emerald-800'
                            : 'bg-amber-600 text-white border-amber-800'
                    }`}
                  >
                    <Car className="h-3.5 w-3.5 shrink-0" />
                    <span>{d.name.split(' ')[0]}</span>
                    {isClosest && (
                      <span className="rounded bg-black/25 px-1 text-[9px] font-extrabold uppercase">
                        Closest
                      </span>
                    )}
                    <span className="font-mono text-[10px] opacity-95 tabular-nums">· {eta}m</span>
                  </button>
                </div>
              );
            })}
        </>
      )}

      {/* TOP HUD BAR: Live GPS Radar Status + Assigned Driver or Closest Driver Callout */}
      {activeDriverRoute ? (
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 z-30 flex flex-wrap items-center justify-between gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/95 px-3 py-1.5 text-[11px] font-bold text-slate-800 shadow-md border border-emerald-300 flex-1 min-w-[200px]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>
                LIVE GPS: {activeDriverRoute.driverName} ·{' '}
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
                  : 'LIVE GPS · 3s'}
            </span>
          </div>
          {!useSvgFallback && (
            <button
              type="button"
              onClick={() => setRecenterNonce((n) => n + 1)}
              title="Re-center Live GPS Radar"
              className="pointer-events-auto inline-flex items-center gap-1 rounded-lg bg-white/95 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 shadow-md border border-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              <Crosshair className="h-3.5 w-3.5 text-blue-700" />
              <span className="hidden sm:inline">Center</span>
            </button>
          )}
        </div>
      ) : (
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 z-30 flex flex-wrap items-start justify-between gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg bg-white/95 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-md border border-slate-200">
            <span className="inline-flex items-center gap-1 font-extrabold text-emerald-700">
              <Radio className="h-3.5 w-3.5 animate-pulse" />
              <span>LIVE RADAR · 3s</span>
            </span>
            <span className="text-slate-300">|</span>
            {!showAllRides && closestDriver ? (
              <button
                type="button"
                onClick={() => onSelectDriver?.(closestDriver.driver.userId)}
                className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-extrabold text-emerald-800 border border-emerald-200 hover:bg-emerald-100 cursor-pointer"
                title="Tap to select closest driver"
              >
                <Car className="h-3 w-3 shrink-0" />
                <span>
                  Closest: {closestDriver.driver.name.split(' ')[0]} ·{' '}
                  {closestDriver.distanceMiles.toFixed(1)} mi (~{closestDriver.etaMinutes}m)
                </span>
              </button>
            ) : (
              <span className="text-emerald-700 font-bold tabular-nums">
                {availableOnlineCount} Available
              </span>
            )}
            {onRideOnlineCount > 0 && (
              <span className="text-amber-700 font-bold tabular-nums">
                · {onRideOnlineCount} In Ride
              </span>
            )}
            {showAllRides && (
              <span className="text-sky-700 font-bold tabular-nums">
                · {activeRides.length} Active Ride{activeRides.length === 1 ? '' : 's'}
              </span>
            )}
          </div>

          {!useSvgFallback && (
            <button
              type="button"
              onClick={() => setRecenterNonce((n) => n + 1)}
              title="Re-center Live GPS Radar"
              className="pointer-events-auto inline-flex items-center gap-1 rounded-lg bg-white/95 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 shadow-md border border-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              <Crosshair className="h-3.5 w-3.5 text-blue-700" />
              <span className="hidden sm:inline">Center</span>
            </button>
          )}
        </div>
      )}

      {/* Bottom External Google Maps Launcher Bar (hidden in Driver App where navigation auto-launches) */}
      {!hideNavLinks &&
        (() => {
          const mapHref = freeNavUrls ? freeNavUrls.primaryUrl : freeAreaUrls.universalUrl;
          const webHref = freeNavUrls ? freeNavUrls.universalUrl : freeAreaUrls.universalUrl;
          const isNativeScheme =
            mapHref.startsWith('comgooglemaps') ||
            mapHref.startsWith('google.navigation:') ||
            mapHref.startsWith('intent://');
          return (
            <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-12 z-30 flex flex-wrap items-center gap-2">
              <div className="pointer-events-auto inline-flex flex-wrap items-center gap-2 rounded-xl bg-white/95 px-2.5 py-1.5 shadow-md border border-blue-200">
                <a
                  href={mapHref}
                  target={isNativeScheme ? undefined : '_blank'}
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-blue-800"
                >
                  <Navigation className="h-3.5 w-3.5" />
                  {activeDriverRoute
                    ? `Open Live Route in Google Maps${
                        activeDriverRoute.etaMinutes && activeDriverRoute.etaMinutes > 0
                          ? ` (~${activeDriverRoute.etaMinutes}m)`
                          : ''
                      }`
                    : freeNavUrls
                      ? 'Open Directions in Google Maps'
                      : 'Open in Google Maps'}
                  <ExternalLink className="h-3 w-3 opacity-80" />
                </a>

                {isNativeScheme && (
                  <a
                    href={webHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200"
                  >
                    Web Map
                    <ExternalLink className="h-3 w-3 opacity-80" />
                  </a>
                )}
              </div>
            </div>
          );
        })()}
    </div>
  );
};
