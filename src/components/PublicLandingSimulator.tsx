import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Calculator,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  Crosshair,
  DollarSign,
  Loader2,
  MapPin,
  Navigation,
  Plus,
  Shield,
  Trash2,
  User,
  UserPlus,
} from 'lucide-react';
import type { DriverProfile, PaymentMethod } from '../shared/types';
import {
  AIRPORT_PRESETS,
  DOWNTOWN_MANSFIELD,
  IN_ZONE_MILEAGE_RATE,
  OUT_OF_PERIMETER_FEE,
  OUT_ZONE_MILEAGE_RATE,
  PERIMETER_FEE_RADIUS_MILES,
  SENIOR_VETERAN_FLAT_MILES,
  SERVICE_RADIUS_MILES,
  TIME_RATE_PER_MIN,
  calculateRideQuote,
  haversineMiles,
} from '../shared/pricing';
import {
  autocompleteAddress,
  geocodeStreetAndZip,
  getPhoneGpsPosition,
  reverseGeocodeCoords,
  type AddressSuggestion,
} from '../utils/phoneGps';
import { LiveMap } from './LiveMap';

interface SimPoint {
  address: string;
  lat: number;
  lng: number;
}

interface PublicLandingSimulatorProps {
  drivers?: DriverProfile[];
  onOpenRiderSignUp: () => void;
  onOpenRiderApp: () => void;
  onOpenDriverApp: () => void;
  onOpenAdminApp: () => void;
  onOpenQR?: () => void;
}

export const PublicLandingSimulator: React.FC<PublicLandingSimulatorProps> = ({
  drivers = [],
  onOpenRiderSignUp,
  onOpenRiderApp,
  onOpenDriverApp,
  onOpenAdminApp,
}) => {
  const [pickupPoint, setPickupPoint] = useState<SimPoint | null>(null);
  const [dropoffPoint, setDropoffPoint] = useState<SimPoint | null>(null);
  const [pickupQuery, setPickupQuery] = useState<string>('');
  const [dropoffQuery, setDropoffQuery] = useState<string>('');

  const [deviceGpsSuggestion, setDeviceGpsSuggestion] = useState<SimPoint | null>(null);
  const [deviceGpsAccuracy, setDeviceGpsAccuracy] = useState<number | null>(null);
  const [gpsDetectStatus, setGpsDetectStatus] = useState<'idle' | 'detecting' | 'ready' | 'unavailable'>('idle');

  const [pickupSuggestions, setPickupSuggestions] = useState<AddressSuggestion[]>([]);
  const [dropoffSuggestions, setDropoffSuggestions] = useState<AddressSuggestion[]>([]);
  const [pickupFocused, setPickupFocused] = useState(false);
  const [dropoffFocused, setDropoffFocused] = useState(false);

  const [extraStops, setExtraStops] = useState<SimPoint[]>([]);
  const [stopDraft, setStopDraft] = useState('');
  const [addingStop, setAddingStop] = useState(false);

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('card');
  const [discountType, setDiscountType] = useState<'none' | 'senior' | 'military'>('none');

  const [locatingPickup, setLocatingPickup] = useState(false);
  const [resolvingPickup, setResolvingPickup] = useState(false);
  const [resolvingDropoff, setResolvingDropoff] = useState(false);
  const [lookupNotice, setLookupNotice] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const pickupDebounceRef = useRef<number | null>(null);
  const dropoffDebounceRef = useRef<number | null>(null);

  // Detect user's exact device GPS location in the background to suggest for Pickup (never pre-filling or defaulting the field)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsDetectStatus('unavailable');
      return;
    }
    let cancelled = false;
    setGpsDetectStatus('detecting');
    getPhoneGpsPosition()
      .then(async (gps) => {
        if (cancelled) return;
        setDeviceGpsAccuracy(gps.accuracyMeters || null);
        const rev = await reverseGeocodeCoords(gps.lat, gps.lng);
        if (cancelled) return;
        setDeviceGpsSuggestion({
          address: rev.formattedAddress,
          lat: rev.lat,
          lng: rev.lng,
        });
        setGpsDetectStatus('ready');
      })
      .catch(() => {
        if (!cancelled) {
          setGpsDetectStatus('unavailable');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Live pickup autocomplete
  useEffect(() => {
    if (!pickupFocused || pickupQuery.trim().length < 3) {
      setPickupSuggestions([]);
      return;
    }
    if (pickupDebounceRef.current) window.clearTimeout(pickupDebounceRef.current);
    pickupDebounceRef.current = window.setTimeout(async () => {
      try {
        const res = await autocompleteAddress(pickupQuery.trim());
        setPickupSuggestions(res.slice(0, 5));
      } catch {
        setPickupSuggestions([]);
      }
    }, 260);
    return () => {
      if (pickupDebounceRef.current) window.clearTimeout(pickupDebounceRef.current);
    };
  }, [pickupQuery, pickupFocused]);

  // Live dropoff autocomplete
  useEffect(() => {
    if (!dropoffFocused || dropoffQuery.trim().length < 3) {
      setDropoffSuggestions([]);
      return;
    }
    if (dropoffDebounceRef.current) window.clearTimeout(dropoffDebounceRef.current);
    dropoffDebounceRef.current = window.setTimeout(async () => {
      try {
        const res = await autocompleteAddress(dropoffQuery.trim());
        setDropoffSuggestions(res.slice(0, 5));
      } catch {
        setDropoffSuggestions([]);
      }
    }, 260);
    return () => {
      if (dropoffDebounceRef.current) window.clearTimeout(dropoffDebounceRef.current);
    };
  }, [dropoffQuery, dropoffFocused]);

  const applyGpsSuggestionAsPickup = (pt: SimPoint) => {
    setPickupPoint(pt);
    setPickupQuery(pt.address);
    setPickupSuggestions([]);
    setPickupFocused(false);
    setLookupError(null);
    setLookupNotice(`Pickup set to your GPS location: ${pt.address}`);
  };

  const handleUseMyGps = async () => {
    setLocatingPickup(true);
    setLookupError(null);
    setLookupNotice(null);
    try {
      const gps = await getPhoneGpsPosition();
      setDeviceGpsAccuracy(gps.accuracyMeters || null);
      const rev = await reverseGeocodeCoords(gps.lat, gps.lng);
      const pt: SimPoint = {
        address: rev.formattedAddress,
        lat: rev.lat,
        lng: rev.lng,
      };
      setDeviceGpsSuggestion(pt);
      setGpsDetectStatus('ready');
      applyGpsSuggestionAsPickup(pt);
    } catch (err) {
      setGpsDetectStatus('unavailable');
      setLookupError(err instanceof Error ? err.message : 'Unable to read GPS location.');
    } finally {
      setLocatingPickup(false);
    }
  };

  const handleLocatePickup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = pickupQuery.trim();
    if (!q) return;
    setResolvingPickup(true);
    setLookupError(null);
    setLookupNotice(null);
    try {
      const loc = await geocodeStreetAndZip(q);
      setPickupPoint({ address: loc.formattedAddress, lat: loc.lat, lng: loc.lng });
      setPickupQuery(loc.formattedAddress);
      setPickupSuggestions([]);
      setLookupNotice(`Pickup set to ${loc.formattedAddress}`);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Could not find that pickup address.');
    } finally {
      setResolvingPickup(false);
    }
  };

  const handleLocateDropoff = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = dropoffQuery.trim();
    if (!q) return;
    setResolvingDropoff(true);
    setLookupError(null);
    setLookupNotice(null);
    try {
      const loc = await geocodeStreetAndZip(q);
      setDropoffPoint({ address: loc.formattedAddress, lat: loc.lat, lng: loc.lng });
      setDropoffQuery(loc.formattedAddress);
      setDropoffSuggestions([]);
      setLookupNotice(`Destination set to ${loc.formattedAddress}`);
    } catch (err) {
      setLookupError(
        err instanceof Error ? err.message : 'Could not find that destination address.'
      );
    } finally {
      setResolvingDropoff(false);
    }
  };

  const handleAddStop = async () => {
    const q = stopDraft.trim();
    if (!q || extraStops.length >= 2) return;
    setAddingStop(true);
    setLookupError(null);
    try {
      const loc = await geocodeStreetAndZip(q);
      setExtraStops((prev) => [
        ...prev,
        { address: loc.formattedAddress, lat: loc.lat, lng: loc.lng },
      ]);
      setStopDraft('');
      setLookupNotice(`Added stop: ${loc.formattedAddress}`);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Unable to locate intermediate stop.');
    } finally {
      setAddingStop(false);
    }
  };

  const handleSwapEndpoints = () => {
    const prevPickup = pickupPoint;
    const prevDropoff = dropoffPoint;
    const prevPickupQuery = pickupQuery;
    const prevDropoffQuery = dropoffQuery;
    setPickupPoint(prevDropoff);
    setPickupQuery(prevDropoffQuery);
    setDropoffPoint(prevPickup);
    setDropoffQuery(prevPickupQuery);
    setLookupError(null);
    setLookupNotice(null);
  };

  const quote = useMemo(() => {
    if (!pickupPoint || !dropoffPoint) return null;
    return calculateRideQuote({
      pickupLat: pickupPoint.lat,
      pickupLng: pickupPoint.lng,
      dropoffLat: dropoffPoint.lat,
      dropoffLng: dropoffPoint.lng,
      stops: extraStops.map((s) => ({ lat: s.lat, lng: s.lng })),
      paymentMethod,
      isVip: discountType !== 'none',
      seniorDiscount: false,
      militaryDiscount: false,
      tipPercent: 0,
    });
  }, [pickupPoint, dropoffPoint, extraStops, paymentMethod, discountType]);

  const pickupMilesFromMansfield = useMemo(
    () =>
      pickupPoint
        ? haversineMiles(
            DOWNTOWN_MANSFIELD.lat,
            DOWNTOWN_MANSFIELD.lng,
            pickupPoint.lat,
            pickupPoint.lng
          )
        : null,
    [pickupPoint]
  );

  const dropoffMilesFromMansfield = useMemo(
    () =>
      dropoffPoint
        ? haversineMiles(
            DOWNTOWN_MANSFIELD.lat,
            DOWNTOWN_MANSFIELD.lng,
            dropoffPoint.lat,
            dropoffPoint.lng
          )
        : null,
    [dropoffPoint]
  );

  return (
    <div className="space-y-8">
      {/* ================================================================= */}
      {/* TOP HERO & LINKED APP LAUNCH BAR (BEFORE PRICE CHECKER)           */}
      {/* ================================================================= */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 md:p-8 shadow-2xs">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-500">
              <span>Mansfield, Ohio</span>
              <span aria-hidden="true">·</span>
              <span>{SERVICE_RADIUS_MILES}-Mile Local Zone &amp; Airport Transfers</span>
              <span aria-hidden="true">·</span>
              <span>Upfront Pricing, Zero Surge</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl md:text-4xl font-extrabold tracking-tight text-slate-900">
              Check your exact ride price before you sign up.
            </h1>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              24/7 Rides connects Mansfield &amp; Richland County riders with local, vetted drivers
              around the clock. Create a Rider account or open your app below, then simulate any
              pickup and destination to see your transparent upfront fare.
            </p>
          </div>

          <div className="shrink-0">
            <button
              type="button"
              onClick={onOpenRiderSignUp}
              className="inline-flex w-full sm:w-auto min-h-[52px] items-center justify-center gap-2.5 rounded-xl bg-blue-700 px-6 py-3.5 text-base font-extrabold text-white hover:bg-blue-800 shadow-sm transition-colors cursor-pointer"
            >
              <UserPlus className="h-5 w-5 shrink-0" />
              <span>Rider Sign Up</span>
            </button>
          </div>
        </div>

        {/* Properly Linked App Launch Buttons — Always Above the Price Simulator */}
        <div className="mt-6 pt-5 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <a
            href="/?app=rider"
            onClick={(e) => {
              e.preventDefault();
              onOpenRiderApp();
            }}
            className="flex items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3.5 text-left hover:bg-blue-100/80 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-700 text-white shrink-0">
                <User className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-extrabold text-slate-900">Rider App</div>
                <div className="text-xs text-slate-600">Sign in, book now, or schedule ahead</div>
              </div>
            </div>
            <span className="text-xs font-bold text-blue-700 shrink-0">Open →</span>
          </a>

          <a
            href="/?app=driver"
            onClick={(e) => {
              e.preventDefault();
              onOpenDriverApp();
            }}
            className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-left hover:bg-slate-100 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-900 text-white shrink-0">
                <Car className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-extrabold text-slate-900">Driver App</div>
                <div className="text-xs text-slate-600">Driver console, dispatch &amp; schedule</div>
              </div>
            </div>
            <span className="text-xs font-bold text-slate-700 shrink-0">Open →</span>
          </a>

          <a
            href="/?app=admin"
            onClick={(e) => {
              e.preventDefault();
              onOpenAdminApp();
            }}
            className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-left hover:bg-slate-100 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-800 text-white shrink-0">
                <Shield className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-extrabold text-slate-900">Admin App</div>
                <div className="text-xs text-slate-600">Operations, fleet &amp; dispatch portal</div>
              </div>
            </div>
            <span className="text-xs font-bold text-slate-700 shrink-0">Open →</span>
          </a>
        </div>
      </section>

      {/* ================================================================= */}
      {/* INTERACTIVE RIDE PRICE SIMULATOR                                  */}
      {/* ================================================================= */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Pickup, Destination, Stops & Payment Options */}
        <div className="lg:col-span-7 space-y-5 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <Calculator className="h-5 w-5 text-blue-700" />
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">Ride Price Simulator</h2>
                <p className="text-xs text-slate-500">
                  Enter any pickup &amp; destination to preview your exact 24/7 Rides fare — no
                  account required.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={!pickupQuery.trim() && !dropoffQuery.trim()}
              onClick={handleSwapEndpoints}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              Swap
            </button>
          </div>

          {lookupError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
              {lookupError}
            </div>
          )}
          {lookupNotice && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>{lookupNotice}</span>
            </div>
          )}

          {/* PICKUP INPUT */}
          <form onSubmit={handleLocatePickup} className="space-y-2 relative">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="sim-pickup-input"
                className="text-xs font-extrabold uppercase tracking-wide text-slate-700 flex items-center gap-1.5"
              >
                <MapPin className="h-3.5 w-3.5 text-blue-700" />
                Pickup Address
              </label>
              <button
                type="button"
                onClick={handleUseMyGps}
                disabled={locatingPickup}
                className="inline-flex items-center gap-1 text-xs font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer disabled:opacity-50"
              >
                {locatingPickup ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Crosshair className="h-3.5 w-3.5" />
                )}
                Use My GPS
              </button>
            </div>
            <div className="flex gap-2">
              <input
                id="sim-pickup-input"
                type="text"
                value={pickupQuery}
                onFocus={() => setPickupFocused(true)}
                onBlur={() => window.setTimeout(() => setPickupFocused(false), 180)}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickupQuery(val);
                  if (!val.trim() || (pickupPoint && val.trim() !== pickupPoint.address)) {
                    setPickupPoint(null);
                  }
                }}
                placeholder="Enter pickup street address, business, or ZIP..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={resolvingPickup || !pickupQuery.trim()}
                className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {resolvingPickup ? 'Finding...' : 'Set'}
              </button>
            </div>

            {pickupFocused && (deviceGpsSuggestion || pickupSuggestions.length > 0) && (
              <div className="absolute left-0 right-0 z-20 mt-1 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                {deviceGpsSuggestion && (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyGpsSuggestionAsPickup(deviceGpsSuggestion);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs bg-blue-50/80 hover:bg-blue-100/80 border-b border-blue-200 flex items-start justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="font-extrabold text-blue-900 flex items-center gap-1.5">
                        <Crosshair className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                        <span>Use My Exact Device GPS Location</span>
                      </div>
                      <div className="text-[11px] font-semibold text-blue-800 truncate mt-0.5">
                        {deviceGpsSuggestion.address}
                      </div>
                    </div>
                    {deviceGpsAccuracy ? (
                      <span className="shrink-0 font-mono text-[10px] font-bold text-blue-700">
                        ±{Math.round(deviceGpsAccuracy)}m
                      </span>
                    ) : null}
                  </button>
                )}
                {pickupSuggestions.map((sug) => (
                  <button
                    key={`${sug.lat}-${sug.lng}-${sug.formattedAddress}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setPickupPoint({
                        address: sug.formattedAddress,
                        lat: sug.lat,
                        lng: sug.lng,
                      });
                      setPickupQuery(sug.formattedAddress);
                      setPickupSuggestions([]);
                      setLookupNotice(`Pickup set to ${sug.formattedAddress}`);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-slate-800 hover:bg-blue-50 border-b border-slate-100 last:border-b-0 cursor-pointer"
                  >
                    {sug.formattedAddress}
                  </button>
                ))}
              </div>
            )}

            {/* Live Device GPS Exact-Location Suggestion (leaves input blank until user chooses to use it) */}
            {deviceGpsSuggestion &&
            pickupPoint?.address.trim().toLowerCase() !==
              deviceGpsSuggestion.address.trim().toLowerCase() ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs">
                <div className="min-w-0 flex items-start gap-2">
                  <Crosshair className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[11px] font-extrabold text-blue-900">
                      Suggested Pickup from Your Device GPS
                      {deviceGpsAccuracy ? ` (±${Math.round(deviceGpsAccuracy)}m)` : ''}
                    </div>
                    <div className="text-xs font-semibold text-slate-800 truncate">
                      {deviceGpsSuggestion.address}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => applyGpsSuggestionAsPickup(deviceGpsSuggestion)}
                  className="shrink-0 rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-blue-800 cursor-pointer"
                >
                  Use This Pickup
                </button>
              </div>
            ) : !pickupPoint && gpsDetectStatus === 'detecting' ? (
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-blue-700 pt-0.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>Reading your device GPS to suggest your exact pickup location...</span>
              </div>
            ) : !pickupPoint && gpsDetectStatus !== 'ready' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                <span>Want to use your exact current location for pickup?</span>
                <button
                  type="button"
                  disabled={locatingPickup}
                  onClick={handleUseMyGps}
                  className="inline-flex items-center gap-1 font-bold text-blue-700 hover:underline cursor-pointer disabled:opacity-50"
                >
                  <Crosshair className="h-3 w-3" />
                  {locatingPickup ? 'Locating...' : 'Detect My Device GPS'}
                </button>
              </div>
            ) : null}
          </form>

          {/* DESTINATION INPUT */}
          <form onSubmit={handleLocateDropoff} className="space-y-2 relative">
            <label
              htmlFor="sim-dropoff-input"
              className="text-xs font-extrabold uppercase tracking-wide text-slate-700 flex items-center gap-1.5"
            >
              <Navigation className="h-3.5 w-3.5 text-emerald-700" />
              Destination Address
            </label>
            <div className="flex gap-2">
              <input
                id="sim-dropoff-input"
                type="text"
                value={dropoffQuery}
                onFocus={() => setDropoffFocused(true)}
                onBlur={() => window.setTimeout(() => setDropoffFocused(false), 180)}
                onChange={(e) => {
                  const val = e.target.value;
                  setDropoffQuery(val);
                  if (!val.trim() || (dropoffPoint && val.trim() !== dropoffPoint.address)) {
                    setDropoffPoint(null);
                  }
                }}
                placeholder="Enter destination street address, business, or airport..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={resolvingDropoff || !dropoffQuery.trim()}
                className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {resolvingDropoff ? 'Finding...' : 'Set'}
              </button>
            </div>

            {dropoffFocused && dropoffSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 z-20 mt-1 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                {dropoffSuggestions.map((sug) => (
                  <button
                    key={`${sug.lat}-${sug.lng}-${sug.formattedAddress}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setDropoffPoint({
                        address: sug.formattedAddress,
                        lat: sug.lat,
                        lng: sug.lng,
                      });
                      setDropoffQuery(sug.formattedAddress);
                      setDropoffSuggestions([]);
                      setLookupNotice(`Destination set to ${sug.formattedAddress}`);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-slate-800 hover:bg-blue-50 border-b border-slate-100 last:border-b-0 cursor-pointer"
                  >
                    {sug.formattedAddress}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {AIRPORT_PRESETS.map((ap) => (
                <button
                  key={ap.code}
                  type="button"
                  onClick={() => {
                    setDropoffPoint({
                      address: ap.address,
                      lat: ap.lat,
                      lng: ap.lng,
                    });
                    setDropoffQuery(ap.address);
                    setLookupError(null);
                  }}
                  className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                >
                  {ap.code} Airport ({ap.city})
                </button>
              ))}
            </div>
          </form>

          {/* OPTIONAL EXTRA STOPS */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="text-xs font-bold text-slate-700">
              Optional Extra Stops ({extraStops.length}/2)
            </div>
            {extraStops.map((stop, idx) => (
              <div
                key={`${stop.address}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              >
                <span className="font-medium text-slate-800 truncate">
                  Stop {idx + 1}: {stop.address}
                </span>
                <button
                  type="button"
                  onClick={() => setExtraStops((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-red-600 hover:text-red-800 p-1 cursor-pointer"
                  aria-label="Remove stop"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {extraStops.length < 2 && (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={stopDraft}
                  onChange={(e) => setStopDraft(e.target.value)}
                  placeholder="Add an intermediate stop address (optional)..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={addingStop || !stopDraft.trim()}
                  onClick={() => void handleAddStop()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {addingStop ? 'Adding...' : 'Add Stop'}
                </button>
              </div>
            )}
          </div>

          {/* PAYMENT & RATE PREVIEW OPTIONS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-700">Payment Method</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('card')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold cursor-pointer ${
                    paymentMethod === 'card'
                      ? 'border-blue-700 bg-blue-50 text-blue-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  Card
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('cash')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold cursor-pointer ${
                    paymentMethod === 'cash'
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <DollarSign className="h-3.5 w-3.5" />
                  Cash
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-700">Rate Preview</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDiscountType('none')}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-bold cursor-pointer ${
                    discountType === 'none'
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Standard
                </button>
                <button
                  type="button"
                  onClick={() => setDiscountType(discountType === 'senior' ? 'none' : 'senior')}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-bold cursor-pointer ${
                    discountType !== 'none'
                      ? 'border-amber-600 bg-amber-50 text-amber-950'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  VIP (Senior / Veteran)
                </button>
              </div>
            </div>
          </div>

          {/* LIVE GOOGLE MAPS GPS RADAR PREVIEW */}
          <div className="pt-2">
            <LiveMap
              pickupPoint={pickupPoint}
              dropoffPoint={dropoffPoint}
              originPoint={
                deviceGpsSuggestion
                  ? { lat: deviceGpsSuggestion.lat, lng: deviceGpsSuggestion.lng }
                  : null
              }
              drivers={drivers}
              showRadarPing
            />
          </div>
        </div>

        {/* RIGHT COLUMN: LIVE FARE ESTIMATE & SIGN-UP CALL TO ACTION */}
        <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-20">
          <div className="rounded-2xl border-2 border-blue-200 bg-white p-6 shadow-sm space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <div className="text-xs font-extrabold uppercase tracking-wide text-blue-700">
                  Estimated Upfront Fare
                </div>
                <div className="mt-1 font-mono text-4xl font-extrabold tracking-tight text-slate-900 tabular-nums">
                  {quote ? `$${quote.totalFare.toFixed(2)}` : '—'}
                </div>
              </div>
              {quote ? (
                <div className="text-right text-xs text-slate-600 space-y-1">
                  <div className="font-mono font-bold text-slate-900">
                    {quote.distanceMiles.toFixed(1)} mi
                  </div>
                  <div className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    <span>~{quote.durationMinutes} min</span>
                  </div>
                </div>
              ) : (
                <div className="text-right text-[11px] font-semibold text-slate-500">
                  Enter pickup &amp;<br />destination
                </div>
              )}
            </div>

            {/* Route Summary */}
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2 text-xs">
              <div>
                <span className="font-bold text-slate-500">Pickup:</span>{' '}
                {pickupPoint ? (
                  <>
                    <span className="font-semibold text-slate-900">{pickupPoint.address}</span>
                    {pickupMilesFromMansfield !== null && (
                      <span className="ml-1 text-slate-500">
                        ({pickupMilesFromMansfield.toFixed(1)} mi from Downtown Mansfield)
                      </span>
                    )}
                  </>
                ) : (
                  <span className="italic text-slate-400">Not entered yet</span>
                )}
              </div>
              {extraStops.map((s, idx) => (
                <div key={`sum-stop-${idx}`}>
                  <span className="font-bold text-amber-700">Stop {idx + 1}:</span>{' '}
                  <span className="font-semibold text-slate-800">{s.address}</span>
                </div>
              ))}
              <div>
                <span className="font-bold text-slate-500">Dropoff:</span>{' '}
                {dropoffPoint ? (
                  <>
                    <span className="font-semibold text-slate-900">{dropoffPoint.address}</span>
                    {dropoffMilesFromMansfield !== null && (
                      <span className="ml-1 text-slate-500">
                        ({dropoffMilesFromMansfield.toFixed(1)} mi from Downtown Mansfield)
                      </span>
                    )}
                  </>
                ) : (
                  <span className="italic text-slate-400">Not entered yet</span>
                )}
              </div>
            </div>

            {/* Itemized Transparent Breakdown */}
            {quote ? (
              <div className="space-y-2 text-xs">
                {quote.isSeniorOrVeteranFare ? (
                  <>
                    <div className="flex justify-between text-slate-700">
                      <span>VIP Senior / Veteran Flat Rate (First {SENIOR_VETERAN_FLAT_MILES} Miles Included)</span>
                      <span className="font-mono font-bold text-slate-900">
                        ${(quote.flatFirst30Fee ?? 10).toFixed(2)}
                      </span>
                    </div>
                    {(quote.extraMilesOver30 ?? 0) > 0 && (
                      <div className="flex justify-between text-slate-700">
                        <span>
                          Additional Miles Over {SENIOR_VETERAN_FLAT_MILES} ({(quote.extraMilesOver30 ?? 0).toFixed(1)} mi @ 50%
                          mileage rate)
                        </span>
                        <span className="font-mono font-bold text-slate-900">
                          +${(quote.extraMileageFee ?? 0).toFixed(2)}
                        </span>
                      </div>
                    )}
                    {quote.outOfRangeFee > 0 && (
                      <div className="flex justify-between text-amber-900 font-semibold">
                        <span>{quote.outOfRangeLabel || `Out-of-Zone Fee (>${PERIMETER_FEE_RADIUS_MILES} mi · 50% VIP)`}</span>
                        <span className="font-mono">+${quote.outOfRangeFee.toFixed(2)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Per-Minute Charge (Always Waived for VIP)</span>
                      <span className="font-mono">$0.00</span>
                    </div>
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Credit Card Processing Fee (0%)</span>
                      <span className="font-mono">$0.00</span>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-950">
                      Applies ONLY to VIP Senior &amp; Veteran riders with the VIP checkmark enabled
                      by an Admin: $10 flat for up to {SENIOR_VETERAN_FLAT_MILES} miles, 50% mileage after{' '}
                      {SENIOR_VETERAN_FLAT_MILES} miles, 50% off pickup/drop-off fees outside{' '}
                      {PERIMETER_FEE_RADIUS_MILES} miles (${(OUT_OF_PERIMETER_FEE / 2).toFixed(2)} over {PERIMETER_FEE_RADIUS_MILES} mi), and
                      $0 time &amp; card fees.
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Driver Travel to Pickup (No Per-Mile / Per-Min Charge)</span>
                      <span className="font-mono">$0.00</span>
                    </div>
                    {(quote.inZoneMiles ?? 0) > 0 && (quote.outZoneMiles ?? 0) > 0 ? (
                      quote.isPickupOutOfRange && !quote.isDropoffOutOfRange ? (
                        <>
                          <div className="flex justify-between text-slate-700">
                            <span>
                              Outside {SERVICE_RADIUS_MILES}-Mi Radius ({(quote.outZoneMiles ?? 0).toFixed(1)} mi @ $
                              {OUT_ZONE_MILEAGE_RATE.toFixed(2)}/mi)
                            </span>
                            <span className="font-mono font-semibold text-slate-900">
                              ${(quote.outZoneMileageFee ?? 0).toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between text-slate-700">
                            <span>
                              Last {SERVICE_RADIUS_MILES} Miles Inside Radius ({(quote.inZoneMiles ?? 0).toFixed(1)} mi @ $
                              {IN_ZONE_MILEAGE_RATE.toFixed(2)}/mi)
                            </span>
                            <span className="font-mono font-semibold text-slate-900">
                              ${(quote.inZoneMileageFee ?? 0).toFixed(2)}
                            </span>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex justify-between text-slate-700">
                            <span>
                              First {SERVICE_RADIUS_MILES} Miles Inside Radius ({(quote.inZoneMiles ?? 0).toFixed(1)} mi @ $
                              {IN_ZONE_MILEAGE_RATE.toFixed(2)}/mi)
                            </span>
                            <span className="font-mono font-semibold text-slate-900">
                              ${(quote.inZoneMileageFee ?? 0).toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between text-slate-700">
                            <span>
                              Miles Outside {SERVICE_RADIUS_MILES}-Mi Radius ({(quote.outZoneMiles ?? 0).toFixed(1)} mi @ $
                              {OUT_ZONE_MILEAGE_RATE.toFixed(2)}/mi)
                            </span>
                            <span className="font-mono font-semibold text-slate-900">
                              ${(quote.outZoneMileageFee ?? 0).toFixed(2)}
                            </span>
                          </div>
                        </>
                      )
                    ) : (
                      <div className="flex justify-between text-slate-700">
                        <span>
                          Trip Distance ({quote.distanceMiles.toFixed(1)} mi @ $
                          {quote.mileageRatePerMile.toFixed(2)}/mi
                          {(quote.outZoneMiles ?? 0) > 0
                            ? ` · outside ${SERVICE_RADIUS_MILES}-mi radius`
                            : ` · within ${SERVICE_RADIUS_MILES}-mi radius`}
                          )
                        </span>
                        <span className="font-mono font-semibold text-slate-900">
                          ${quote.baseMileageFee.toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-700">
                      <span>
                        Trip Time (~{quote.durationMinutes} min @ ${TIME_RATE_PER_MIN.toFixed(2)}/min)
                      </span>
                      <span className="font-mono font-semibold text-slate-900">
                        ${quote.baseTimeFee.toFixed(2)}
                      </span>
                    </div>
                    {(quote.pickupZoneFee ?? 0) > 0 && (
                      <div className="flex justify-between text-amber-900 font-semibold">
                        <span>Pickup Fee (Location: {quote.pickupDistanceFromMansfield.toFixed(1)} mi from Downtown Mansfield)</span>
                        <span className="font-mono">+${(quote.pickupZoneFee ?? 0).toFixed(2)}</span>
                      </div>
                    )}
                    {(quote.dropoffZoneFee ?? 0) > 0 && (
                      <div className="flex justify-between text-amber-900 font-semibold">
                        <span>Drop-Off Fee (Location: {quote.dropoffDistanceFromMansfield.toFixed(1)} mi from Downtown Mansfield)</span>
                        <span className="font-mono">+${(quote.dropoffZoneFee ?? 0).toFixed(2)}</span>
                      </div>
                    )}
                    {paymentMethod === 'card' && (
                      <div className="flex justify-between text-emerald-700 font-semibold">
                        <span>Credit Card Processing Fee (0%)</span>
                        <span className="font-mono">$0.00</span>
                      </div>
                    )}
                  </>
                )}

                <div className="flex justify-between border-t border-slate-200 pt-2.5 text-sm font-extrabold text-slate-900">
                  <span>
                    Estimated Total (
                    {paymentMethod === 'cash' ? 'Cash' : 'Card'} · Nearest Dollar)
                  </span>
                  <span className="font-mono tabular-nums">${quote.totalFare.toFixed(2)}</span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-600">
                Enter both a <strong>Pickup Address</strong> (or tap your detected Device GPS
                suggestion) and a <strong>Destination Address</strong> to calculate your exact
                upfront fare breakdown.
              </div>
            )}

            {/* Ready to Ride Actions */}
            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={onOpenRiderSignUp}
                className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl bg-blue-700 px-5 py-3 text-sm font-extrabold text-white hover:bg-blue-800 shadow-xs transition-colors cursor-pointer"
              >
                <UserPlus className="h-4 w-4" />
                Create Rider Account &amp; Book Ride
              </button>
              <button
                type="button"
                onClick={onOpenRiderApp}
                className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Already have an account? Sign In to Rider App
              </button>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Rates: ${IN_ZONE_MILEAGE_RATE.toFixed(2)}/mi inside {SERVICE_RADIUS_MILES}-mile radius of
              Downtown Mansfield (${OUT_ZONE_MILEAGE_RATE.toFixed(2)}/mi outside {SERVICE_RADIUS_MILES}-mile radius) ·{' '}
              ${TIME_RATE_PER_MIN.toFixed(2)}/min · 0% card fee.
              Pickup or drop-off location outside {PERIMETER_FEE_RADIUS_MILES} mi of Mansfield: ${OUT_OF_PERIMETER_FEE.toFixed(2)} each.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
