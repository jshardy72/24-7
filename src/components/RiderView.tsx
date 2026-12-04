import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  Crosshair,
  DollarSign,
  ExternalLink,
  Heart,
  Lock,
  LogOut,
  MapPin,
  MessageSquare,
  Navigation,
  Plane,
  Plus,
  QrCode,
  Radio,
  Search,
  ShieldAlert,
  Smartphone,
  Star,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import type {
  AppStateSnapshot,
  PaymentMethod,
  ReceiptPreference,
  RideRecord,
  SquarePublicConfig,
  UserAccount,
} from '../shared/types';
import { RideProgressIndicator } from './RideProgressIndicator';
import { SquareCardForm, type SquareCardFormHandle } from './SquareCardForm';
import {
  CARD_PRIVACY_REMINDER,
  detectCardBrand,
  formatCardExpiryInput,
  formatCardNumberVisible,
  formatMaskedCardLabel,
  validateCardEntry,
} from '../shared/cardUtils';
import {
  AIRPORT_FEE_MAX_DRIVE_MINUTES,
  AIRPORT_PRESETS,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
  calculateRideQuote,
  canDriverReceiveRide,
  estimateLegMetrics,
  extractZipCode,
  getMinutesUntilScheduledDispatch,
  getScheduledDispatchOpenAt,
  isScheduledRideReadyForDispatch,
  normalizeAddress,
  resolveAddressCoordinates,
} from '../shared/pricing';
import {
  buildAppleMapsPlaceUrl,
  buildGoogleMapsAppUrls,
  buildGoogleMapsLocationUrls,
  buildGoogleMapsPlaceUrl,
  computeLiveWaitTimer,
  detectDeviceMapsOs,
  getDeviceOsDisplayName,
  getOsDefaultMapLabel,
  getOsDefaultNavApp,
  resolveOsFreeMapLinks,
} from '../utils/alarmAudio';
import {
  autocompleteAddress,
  geocodeStreetAndZip,
  getPhoneGpsPosition,
  reverseGeocodeCoords,
  type AddressSuggestion,
  type GeocodedLocation,
  type PhoneGpsReading,
} from '../utils/phoneGps';
import { LiveMap } from './LiveMap';
import { AdminChatPanel } from './AdminChatPanel';
import { RIDER_PRIVACY_DISCLAIMER } from './RiderAuthGate';
import { usePhoneOrientation } from '../hooks/usePhoneOrientation';

function isSafeSquareReceiptUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'squareup.com' ||
        parsed.hostname.endsWith('.squareup.com') ||
        parsed.hostname === 'squareupsandbox.com' ||
        parsed.hostname.endsWith('.squareupsandbox.com'))
    );
  } catch {
    return false;
  }
}

function toLocalDateTimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getDefaultScheduledDateTimeLocal(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  const mins = d.getMinutes();
  const rounded = Math.ceil(mins / 15) * 15;
  d.setMinutes(rounded, 0, 0);
  return toLocalDateTimeInputValue(d);
}

interface RiderViewProps {
  state: AppStateSnapshot;
  currentRider: UserAccount | null;
  riderAuthToken: string | null;
  guestOnlyMode: boolean;
  onSignOut?: () => void;
  onExitGuestMode?: () => void;
  onRefresh: () => Promise<void>;
  onOpenQR: () => void;
}

export const RiderView: React.FC<RiderViewProps> = ({
  state,
  currentRider,
  riderAuthToken,
  guestOnlyMode,
  onSignOut,
  onExitGuestMode,
  onRefresh,
  onOpenQR,
}) => {
  const phone = usePhoneOrientation();
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // One-Time Guest Checkout mode (enforced when rider chose Guest Checkout on login screen)
  const isGuestMode = guestOnlyMode || !currentRider;
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');

  // Detect rider's device OS so free Apple Maps (iOS/macOS) or free Google Maps (Android/PC) is auto-selected
  const riderDeviceOs = useMemo(() => detectDeviceMapsOs(), []);
  const riderOsName = useMemo(() => getDeviceOsDisplayName(), []);
  const riderOsNavApp = useMemo(() => getOsDefaultNavApp(), []);
  const riderDefaultMapName = useMemo(() => getOsDefaultMapLabel(riderDeviceOs), [riderDeviceOs]);

  // Booking form state — Single-box Pickup & Dropoff accepting street, business name, and/or ZIP code
  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupLocated, setPickupLocated] = useState<GeocodedLocation | null>(null);
  const [pickupLocating, setPickupLocating] = useState(false);
  const [pickupSuggestions, setPickupSuggestions] = useState<AddressSuggestion[]>([]);
  const [pickupShowSuggestions, setPickupShowSuggestions] = useState(false);
  const [pickupSearching, setPickupSearching] = useState(false);
  const [gpsStatusMsg, setGpsStatusMsg] = useState<string | null>(null);
  const [gpsErrorMsg, setGpsErrorMsg] = useState<string | null>(null);
  const [riderPhoneGps, setRiderPhoneGps] = useState<PhoneGpsReading | null>(null);
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [dropoffLocated, setDropoffLocated] = useState<GeocodedLocation | null>(null);
  const [dropoffLocating, setDropoffLocating] = useState(false);
  const [dropoffSuggestions, setDropoffSuggestions] = useState<AddressSuggestion[]>([]);
  const [dropoffShowSuggestions, setDropoffShowSuggestions] = useState(false);
  const [dropoffSearching, setDropoffSearching] = useState(false);
  const [stops, setStops] = useState<string[]>([]);
  const [stopCoordsMap, setStopCoordsMap] = useState<Record<string, { lat: number; lng: number }>>({});
  const [selectedDriverId, setSelectedDriverId] = useState<string>(
    currentRider?.preferredDriverId || ''
  );
  // Schedule Ride state (toggled by Schedule Ride button directly under Driver Selection)
  const [isScheduled, setIsScheduled] = useState(false);
  const [scheduledForLocal, setScheduledForLocal] = useState<string>(() =>
    getDefaultScheduledDateTimeLocal()
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('card');
  const [receiptPreference, setReceiptPreference] = useState<ReceiptPreference>('both');
  const [tipMode, setTipMode] = useState<'none' | '15' | '20' | '25' | 'custom'>('15');
  const [customTip, setCustomTip] = useState('');
  const [postTipMode, setPostTipMode] = useState<'none' | '15' | '20' | '25' | 'custom'>('20');
  const [postCustomTip, setPostCustomTip] = useState('');
  const [postTipBusy, setPostTipBusy] = useState(false);
  const [postTipMsg, setPostTipMsg] = useState<string | null>(null);
  const [postTipErr, setPostTipErr] = useState<string | null>(null);
  const [childSeatAck, setChildSeatAck] = useState(false);
  const [cashDisclaimerAck, setCashDisclaimerAck] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingSuccess, setBookingSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showLiveChat, setShowLiveChat] = useState(false);
  const [activeGuestThreadKey, setActiveGuestThreadKey] = useState<string | null>(null);

  // Square Up Web Payments configuration & card input refs
  const [squareConfig, setSquareConfig] = useState<SquarePublicConfig>({
    configured: false,
    applicationId: null,
    locationId: null,
    environment: 'unconfigured',
    locationName: null,
  });
  const bookingSquareCardRef = useRef<SquareCardFormHandle | null>(null);
  const balanceSquareCardRef = useRef<SquareCardFormHandle | null>(null);
  const postTipSquareCardRef = useRef<SquareCardFormHandle | null>(null);
  const [payingBalanceBusy, setPayingBalanceBusy] = useState(false);
  const [payingBalanceError, setPayingBalanceError] = useState<string | null>(null);

  // Saved Debit/Credit Card reuse, replace vs 1-time use, and visible-entry state (masked to last 4 after first use)
  const [cardUseChoice, setCardUseChoice] = useState<'ask' | 'use_saved' | 'new_card'>('ask');
  const [replaceSavedChoice, setReplaceSavedChoice] = useState<'ask' | 'replace' | 'one_time'>('ask');
  const [saveFirstCard, setSaveFirstCard] = useState(true);
  const [cardNumberInput, setCardNumberInput] = useState('');
  const [cardExpiryInput, setCardExpiryInput] = useState('');
  const [cardCvvInput, setCardCvvInput] = useState('');
  const [cardBillingInput, setCardBillingInput] = useState(
    currentRider?.cardBillingAddress || currentRider?.billingAddress || currentRider?.homeAddress || ''
  );
  const [removingSavedCard, setRemovingSavedCard] = useState(false);

  const hasSavedCard =
    !isGuestMode && Boolean(currentRider?.cardAuthorized && currentRider?.cardLast4);

  useEffect(() => {
    if (!cardBillingInput && currentRider) {
      setCardBillingInput(
        currentRider.cardBillingAddress || currentRider.billingAddress || currentRider.homeAddress || ''
      );
    }
  }, [currentRider, cardBillingInput]);

  useEffect(() => {
    if (!hasSavedCard) {
      setCardUseChoice('new_card');
      setReplaceSavedChoice('ask');
    } else {
      setCardUseChoice('ask');
      setReplaceSavedChoice('ask');
    }
  }, [hasSavedCard, currentRider?.cardLast4]);

  const handleRemoveSavedCard = async () => {
    if (!riderAuthToken) return;
    setRemovingSavedCard(true);
    setBookingError(null);
    try {
      const res = await fetch('/api/riders/me/saved-card', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${riderAuthToken}` },
      });
      if (res.ok) {
        setCardUseChoice('new_card');
        setReplaceSavedChoice('ask');
        await onRefresh();
      }
    } finally {
      setRemovingSavedCard(false);
    }
  };

  useEffect(() => {
    let active = true;
    fetch('/api/payments/square/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: SquarePublicConfig | null) => {
        if (active && data) {
          setSquareConfig(data);
        }
      })
      .catch(() => {
        // Keep unconfigured fallback
      });
    return () => {
      active = false;
    };
  }, [state.serverTime]);

  // Rider Profile Panel (Strictly Name, Home/Billing Address, Phone, Email, Face Photo — zero payment info stored)
  const [showProfilePanel, setShowProfilePanel] = useState(false);

  // Rating state
  const [ratingStars, setRatingStars] = useState(5);
  const [ratingComment, setRatingComment] = useState('');

  useEffect(() => {
    setSelectedDriverId(currentRider?.preferredDriverId || '');
  }, [currentRider?.id, currentRider?.preferredDriverId, isGuestMode]);

  const isVipAccount = !isGuestMode && Boolean(currentRider?.isVip);

  const onlineDrivers = useMemo(
    () =>
      state.drivers.filter(
        (d) =>
          d.isApproved &&
          (d.status === 'available' || d.status === 'on_ride') &&
          canDriverReceiveRide(d, { isVipRide: isVipAccount })
      ),
    [state.drivers, isVipAccount]
  );

  // For scheduled rides, riders may pick ANY approved eligible active driver (even if offline right now)
  // or leave default = First Available Driver at Pickup Time
  const schedulableDrivers = useMemo(
    () =>
      state.drivers.filter(
        (d) =>
          d.isApproved &&
          d.employmentStatus === 'active' &&
          !d.docsExpiredLocked &&
          d.status !== 'locked_cash_owed' &&
          d.status !== 'locked_expired_docs' &&
          canDriverReceiveRide(d, { isVipRide: isVipAccount })
      ),
    [state.drivers, isVipAccount]
  );

  const selectableDrivers = isScheduled ? schedulableDrivers : onlineDrivers;

  const hasPickup = pickupAddress.trim().length > 0;

  const effectivePickupAddress = useMemo(() => pickupAddress.trim(), [pickupAddress]);

  const pickupCoords = useMemo(() => {
    if (pickupLocated) {
      return { lat: pickupLocated.lat, lng: pickupLocated.lng };
    }
    if (!hasPickup) {
      return resolveAddressCoordinates('Mansfield, OH');
    }
    return resolveAddressCoordinates(effectivePickupAddress);
  }, [pickupLocated, hasPickup, effectivePickupAddress]);

  const hasDropoff = dropoffAddress.trim().length > 0;
  const dropoffCoords = useMemo(() => {
    if (!hasDropoff) return pickupCoords;
    if (dropoffLocated) {
      return { lat: dropoffLocated.lat, lng: dropoffLocated.lng };
    }
    return resolveAddressCoordinates(dropoffAddress);
  }, [dropoffAddress, dropoffLocated, hasDropoff, pickupCoords]);

  // Live free address / business / ZIP autocomplete for Pickup Address
  useEffect(() => {
    const q = pickupAddress.trim();
    if (q.length < 3 || (pickupLocated && pickupLocated.formattedAddress === q)) {
      setPickupSuggestions([]);
      setPickupSearching(false);
      return;
    }
    const ctrl = new AbortController();
    setPickupSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const items = await autocompleteAddress(q, ctrl.signal);
        setPickupSuggestions(items);
      } catch {
        // Ignore abort/network errors
      } finally {
        setPickupSearching(false);
      }
    }, 260);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [pickupAddress, pickupLocated]);

  // Live free address / business / ZIP autocomplete for Destination / Dropoff Address
  useEffect(() => {
    const q = dropoffAddress.trim();
    if (q.length < 3 || (dropoffLocated && dropoffLocated.formattedAddress === q)) {
      setDropoffSuggestions([]);
      setDropoffSearching(false);
      return;
    }
    const ctrl = new AbortController();
    setDropoffSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const items = await autocompleteAddress(q, ctrl.signal);
        setDropoffSuggestions(items);
      } catch {
        // Ignore abort/network errors
      } finally {
        setDropoffSearching(false);
      }
    }, 260);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [dropoffAddress, dropoffLocated]);

  const handleSelectPickupSuggestion = (s: AddressSuggestion) => {
    setPickupAddress(s.formattedAddress);
    setPickupLocated({
      formattedAddress: s.formattedAddress,
      streetAddress: s.streetAddress,
      postalCode: s.postalCode,
      lat: s.lat,
      lng: s.lng,
      placeId: s.id,
      source: 'zip_street_locator',
      distanceFromMansfieldMiles: s.distanceFromMansfieldMiles,
      isOutOfRange: s.distanceFromMansfieldMiles > 30,
    });
    setPickupShowSuggestions(false);
    setPickupSuggestions([]);
    setGpsErrorMsg(null);
    setGpsStatusMsg(`Pickup address verified: ${s.formattedAddress}`);
  };

  const handleSelectDropoffSuggestion = (s: AddressSuggestion) => {
    setDropoffAddress(s.formattedAddress);
    setDropoffLocated({
      formattedAddress: s.formattedAddress,
      streetAddress: s.streetAddress,
      postalCode: s.postalCode,
      lat: s.lat,
      lng: s.lng,
      placeId: s.id,
      source: 'zip_street_locator',
      distanceFromMansfieldMiles: s.distanceFromMansfieldMiles,
      isOutOfRange: s.distanceFromMansfieldMiles > 30,
    });
    setDropoffShowSuggestions(false);
    setDropoffSuggestions([]);
    setGpsErrorMsg(null);
    setGpsStatusMsg(`Destination verified: ${s.formattedAddress}`);
  };

  const handleLocatePickupByAddress = async () => {
    if (!pickupAddress.trim()) {
      setGpsErrorMsg('Enter a pickup street address, business name, or ZIP code to locate.');
      return;
    }
    setGpsErrorMsg(null);
    setGpsStatusMsg(null);
    setPickupLocating(true);
    try {
      const zip = extractZipCode(pickupAddress) || '';
      const located = await geocodeStreetAndZip(pickupAddress.trim(), zip);
      setPickupLocated(located);
      setPickupAddress(located.formattedAddress);
      setPickupShowSuggestions(false);
      setGpsStatusMsg(`Located pickup address: ${located.formattedAddress}`);
    } catch (err) {
      setGpsErrorMsg(err instanceof Error ? err.message : 'Unable to locate pickup address.');
    } finally {
      setPickupLocating(false);
    }
  };

  const handleUsePhoneGpsForPickup = async () => {
    setGpsErrorMsg(null);
    setGpsStatusMsg(null);
    setPickupLocating(true);
    try {
      const gps = await getPhoneGpsPosition();
      setRiderPhoneGps(gps);
      const located = await reverseGeocodeCoords(gps.lat, gps.lng);
      setPickupLocated(located);
      setPickupAddress(located.formattedAddress);
      setPickupShowSuggestions(false);
      setGpsStatusMsg(
        `Phone GPS locked (±${Math.round(gps.accuracyMeters)}m): ${located.formattedAddress}`
      );
    } catch (err) {
      setGpsErrorMsg(err instanceof Error ? err.message : 'Unable to access phone GPS.');
    } finally {
      setPickupLocating(false);
    }
  };

  const handleAddPhoneGpsAsStop = async () => {
    setGpsErrorMsg(null);
    setGpsStatusMsg(null);
    try {
      const gps = await getPhoneGpsPosition();
      setRiderPhoneGps(gps);
      const located = await reverseGeocodeCoords(gps.lat, gps.lng);
      setStops((prev) => [...prev, located.formattedAddress]);
      setStopCoordsMap((prev) => ({
        ...prev,
        [located.formattedAddress]: { lat: located.lat, lng: located.lng },
      }));
      setGpsStatusMsg(`Added your Phone GPS location as a stop: ${located.formattedAddress}`);
    } catch (err) {
      setGpsErrorMsg(err instanceof Error ? err.message : 'Unable to read phone GPS for stop.');
    }
  };

  const handleLocateDropoff = async () => {
    if (!dropoffAddress.trim()) return;
    setGpsErrorMsg(null);
    setDropoffLocating(true);
    try {
      const zip = extractZipCode(dropoffAddress) || '';
      const located = await geocodeStreetAndZip(dropoffAddress.trim(), zip);
      setDropoffLocated(located);
      setDropoffAddress(located.formattedAddress);
      setGpsStatusMsg(`Located destination: ${located.formattedAddress}`);
    } catch (err) {
      setGpsErrorMsg(err instanceof Error ? err.message : 'Unable to locate destination.');
    } finally {
      setDropoffLocating(false);
    }
  };

  const handleUsePhoneGpsForDropoff = async () => {
    setGpsErrorMsg(null);
    setDropoffLocating(true);
    try {
      const gps = await getPhoneGpsPosition();
      setRiderPhoneGps(gps);
      const located = await reverseGeocodeCoords(gps.lat, gps.lng);
      setDropoffLocated(located);
      setDropoffAddress(located.formattedAddress);
      setGpsStatusMsg(`Destination set from Phone GPS: ${located.formattedAddress}`);
    } catch (err) {
      setGpsErrorMsg(err instanceof Error ? err.message : 'Unable to access phone GPS.');
    } finally {
      setDropoffLocating(false);
    }
  };

  // Compute drive time from pickup to each of the ONLY two allowed airport presets (CMH & CLE)
  const airportPresetOptions = useMemo(() => {
    return AIRPORT_PRESETS.map((airport) => {
      const leg = estimateLegMetrics(
        pickupCoords.lat,
        pickupCoords.lng,
        airport.lat,
        airport.lng
      );
      return {
        ...airport,
        driveMinutes: leg.minutes,
        showTwentyFiveFeeHeadsUp: leg.minutes <= AIRPORT_FEE_MAX_DRIVE_MINUTES,
      };
    });
  }, [pickupCoords]);

  // Check if current pickup address is blocked in live state
  const matchingAddressBlock = useMemo(() => {
    const norm = normalizeAddress(pickupAddress);
    return (
      state.blockedAddresses.find(
        (b) => !b.clearedAt && b.normalizedAddress === norm
      ) || null
    );
  }, [state.blockedAddresses, pickupAddress]);

  const selectedDriverObj = useMemo(() => {
    if (selectedDriverId) {
      return (
        selectableDrivers.find((d) => d.userId === selectedDriverId) ||
        onlineDrivers[0] ||
        null
      );
    }
    return onlineDrivers[0] || null;
  }, [selectableDrivers, onlineDrivers, selectedDriverId]);

  const driverEta = useMemo(() => {
    if (!selectedDriverObj) return { minutes: 8, miles: 2.5 };
    const leg = estimateLegMetrics(
      selectedDriverObj.lat,
      selectedDriverObj.lng,
      pickupCoords.lat,
      pickupCoords.lng
    );
    return {
      miles: leg.miles,
      minutes: leg.minutes + (selectedDriverObj.status === 'on_ride' ? 10 : 0),
    };
  }, [selectedDriverObj, pickupCoords]);

  const liveQuote = useMemo(() => {
    return calculateRideQuote({
      pickupLat: pickupCoords.lat,
      pickupLng: pickupCoords.lng,
      dropoffLat: dropoffCoords.lat,
      dropoffLng: dropoffCoords.lng,
      stops: stops
        .filter((s) => s.trim().length > 0)
        .map((s) => stopCoordsMap[s.trim()] || resolveAddressCoordinates(s)),
      driverPickupMinutes: driverEta.minutes,
      driverPickupMiles: driverEta.miles,
      paymentMethod,
      tipPercent:
        tipMode === '15' ? 15 : tipMode === '20' ? 20 : tipMode === '25' ? 25 : null,
      customTipAmount: tipMode === 'custom' ? Number(customTip || 0) : undefined,
      isVip: isVipAccount,
      seniorDiscount: !isGuestMode && Boolean(currentRider?.seniorDiscount),
      militaryDiscount: !isGuestMode && Boolean(currentRider?.militaryDiscount),
    });
  }, [
    pickupCoords,
    dropoffCoords,
    stops,
    driverEta,
    paymentMethod,
    tipMode,
    customTip,
    isGuestMode,
    isVipAccount,
    currentRider?.seniorDiscount,
    currentRider?.militaryDiscount,
  ]);

  // Active & recent rides for current rider (or guest)
  const myRides = useMemo(() => {
    if (isGuestMode || !currentRider) {
      return state.rides.filter((r) => r.isGuest);
    }
    return state.rides.filter((r) => r.riderId === currentRider.id);
  }, [state.rides, currentRider, isGuestMode]);

  const activeRide: RideRecord | null = useMemo(
    () =>
      myRides.find((r) =>
        ['pending_admin_approval', 'requested', 'accepted', 'queued', 'arrived', 'in_progress', 'at_stop'].includes(
          r.status
        )
      ) || null,
    [myRides]
  );

  // Live Rider Route / Destination / Mid-Trip Stop Editor (available at all times during an active ride)
  const [editingRouteRideId, setEditingRouteRideId] = useState<string | null>(null);
  const [routeEditDropoff, setRouteEditDropoff] = useState('');
  const [routeEditDropoffCoords, setRouteEditDropoffCoords] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  const [routeEditStops, setRouteEditStops] = useState<
    Array<{ id?: string; address: string; lat?: number; lng?: number; locked: boolean }>
  >([]);
  const [routeEditSaving, setRouteEditSaving] = useState(false);
  const [routeEditLocating, setRouteEditLocating] = useState<string | null>(null);
  const [routeEditError, setRouteEditError] = useState<string | null>(null);
  const [routeEditNotice, setRouteEditNotice] = useState<string | null>(null);

  const openRouteEditor = (ride: RideRecord) => {
    setEditingRouteRideId(ride.id);
    setRouteEditDropoff(ride.dropoffAddress);
    setRouteEditDropoffCoords({ lat: ride.dropoffLat, lng: ride.dropoffLng });
    setRouteEditStops(
      ride.stops.map((s, idx) => ({
        id: s.id,
        address: s.address,
        lat: s.lat,
        lng: s.lng,
        locked: idx <= ride.currentStopIndex,
      }))
    );
    setRouteEditError(null);
    setRouteEditNotice(null);
  };

  const handleLocateRouteEditDropoff = async () => {
    const clean = routeEditDropoff.trim();
    if (!clean) return;
    setRouteEditLocating('dropoff');
    setRouteEditError(null);
    try {
      const geo = await geocodeStreetAndZip(clean, extractZipCode(clean) || undefined);
      setRouteEditDropoff(geo.formattedAddress || clean);
      setRouteEditDropoffCoords({ lat: geo.lat, lng: geo.lng });
    } catch {
      const fallback = resolveAddressCoordinates(clean);
      setRouteEditDropoffCoords({ lat: fallback.lat, lng: fallback.lng });
    } finally {
      setRouteEditLocating(null);
    }
  };

  const handleLocateRouteEditStop = async (idx: number) => {
    const item = routeEditStops[idx];
    if (!item || !item.address.trim()) return;
    setRouteEditLocating(`stop-${idx}`);
    setRouteEditError(null);
    try {
      const geo = await geocodeStreetAndZip(
        item.address.trim(),
        extractZipCode(item.address) || undefined
      );
      setRouteEditStops((prev) =>
        prev.map((s, i) =>
          i === idx
            ? { ...s, address: geo.formattedAddress || item.address.trim(), lat: geo.lat, lng: geo.lng }
            : s
        )
      );
    } catch {
      const fallback = resolveAddressCoordinates(item.address.trim());
      setRouteEditStops((prev) =>
        prev.map((s, i) => (i === idx ? { ...s, lat: fallback.lat, lng: fallback.lng } : s))
      );
    } finally {
      setRouteEditLocating(null);
    }
  };

  const routeEditPreviewQuote = useMemo(() => {
    if (!activeRide || editingRouteRideId !== activeRide.id) return null;
    const cleanDropoff = routeEditDropoff.trim() || activeRide.dropoffAddress;
    const resolvedDrop =
      routeEditDropoffCoords || resolveAddressCoordinates(cleanDropoff);
    const previewStops = routeEditStops
      .filter((s) => s.address.trim().length > 0)
      .map((s) => {
        const coords =
          typeof s.lat === 'number' && typeof s.lng === 'number'
            ? { lat: s.lat, lng: s.lng }
            : resolveAddressCoordinates(s.address.trim());
        return { lat: coords.lat, lng: coords.lng };
      });
    const q = calculateRideQuote({
      pickupLat: activeRide.pickupLat,
      pickupLng: activeRide.pickupLng,
      dropoffLat: resolvedDrop.lat,
      dropoffLng: resolvedDrop.lng,
      stops: previewStops,
      driverPickupMinutes: activeRide.driverPickupMinutes || 0,
      driverPickupMiles: activeRide.driverPickupMiles || 0,
      paymentMethod: activeRide.paymentMethod,
      tipPercent: activeRide.tipPercent ?? null,
      customTipAmount: activeRide.tipPercent === null ? activeRide.tipAmount : 0,
      seniorDiscount: activeRide.discountType === 'senior',
      militaryDiscount: activeRide.discountType === 'military',
      isVip: Boolean(activeRide.isVipRide || activeRide.discountType === 'vip'),
      waitMinutes: activeRide.waitMinutes || 0,
    });
    const extraStopWaitFee = activeRide.stops.reduce((acc, s) => acc + (s.waitFee || 0), 0);
    return {
      ...q,
      totalFare: Number((q.totalFare + extraStopWaitFee).toFixed(2)),
    };
  }, [activeRide, editingRouteRideId, routeEditDropoff, routeEditDropoffCoords, routeEditStops]);

  const handleSaveRouteUpdate = async () => {
    if (!activeRide) return;
    const cleanDropoff = routeEditDropoff.trim();
    if (!cleanDropoff) {
      setRouteEditError('Please enter a destination address.');
      return;
    }
    setRouteEditSaving(true);
    setRouteEditError(null);
    try {
      let dropCoords = routeEditDropoffCoords;
      if (!dropCoords) {
        try {
          const geo = await geocodeStreetAndZip(cleanDropoff, extractZipCode(cleanDropoff) || undefined);
          dropCoords = { lat: geo.lat, lng: geo.lng };
        } catch {
          const fb = resolveAddressCoordinates(cleanDropoff);
          dropCoords = { lat: fb.lat, lng: fb.lng };
        }
      }

      const resolvedStops: Array<{ id?: string; address: string; lat: number; lng: number }> = [];
      for (const st of routeEditStops) {
        const addr = st.address.trim();
        if (!addr) continue;
        if (typeof st.lat === 'number' && typeof st.lng === 'number') {
          resolvedStops.push({ id: st.id, address: addr, lat: st.lat, lng: st.lng });
        } else {
          try {
            const geo = await geocodeStreetAndZip(addr, extractZipCode(addr) || undefined);
            resolvedStops.push({
              id: st.id,
              address: geo.formattedAddress || addr,
              lat: geo.lat,
              lng: geo.lng,
            });
          } catch {
            const fb = resolveAddressCoordinates(addr);
            resolvedStops.push({ id: st.id, address: addr, lat: fb.lat, lng: fb.lng });
          }
        }
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (riderAuthToken) {
        headers.Authorization = `Bearer ${riderAuthToken}`;
      }
      const resp = await fetch(`/api/rides/${encodeURIComponent(activeRide.id)}/route`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          dropoffAddress: cleanDropoff,
          dropoffLat: dropCoords.lat,
          dropoffLng: dropCoords.lng,
          stops: resolvedStops,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setRouteEditError(data.error || 'Could not update route right now.');
        return;
      }
      setEditingRouteRideId(null);
      setRouteEditNotice(
        `Route updated! New fare: $${Number(data.newTotalFare ?? activeRide.totalFare).toFixed(2)} — Driver GPS rerouted automatically.`
      );
      await onRefresh();
    } catch {
      setRouteEditError('Network error while updating your route.');
    } finally {
      setRouteEditSaving(false);
    }
  };

  const unratedCompletedRide = useMemo(
    () => myRides.find((r) => r.status === 'completed' && r.rating === null) || null,
    [myRides]
  );

  const activeWaitTimer = useMemo(() => {
    if (!activeRide) return null;
    if (activeRide.status === 'arrived') {
      return computeLiveWaitTimer(
        activeRide.arrivedAt,
        nowMs,
        activeRide.isScheduled ? activeRide.scheduledFor : null
      );
    }
    if (activeRide.status === 'at_stop' && activeRide.currentStopIndex >= 0) {
      const stop = activeRide.stops[activeRide.currentStopIndex];
      return computeLiveWaitTimer(stop?.arrivedAt, nowMs);
    }
    return null;
  }, [activeRide, nowMs]);

  const submitRideRequest = async (overrideSquareSourceId?: string) => {
    setBookingError(null);
    setBookingSuccess(null);

    if (!childSeatAck) {
      setBookingError(
        'You MUST acknowledge the mandatory Ohio Child Seat Requirement before booking.'
      );
      return;
    }
    if (!hasPickup) {
      setBookingError('Please enter your pickup street address before booking.');
      return;
    }
    if (!hasDropoff) {
      setBookingError('Please enter your destination address before booking.');
      return;
    }
    if (paymentMethod === 'cash' && !cashDisclaimerAck) {
      setBookingError(
        'You MUST acknowledge the Cash Upfront Payment Disclaimer (fare collected BEFORE departure) before requesting a cash ride.'
      );
      return;
    }
    if (isGuestMode && (!guestName.trim() || !guestPhone.trim())) {
      setBookingError(
        'Guest name and phone number are required so you can be connected to Admin Live Chat for ride approval.'
      );
      return;
    }

    // Validate scheduled pickup date & time if Schedule Ride is enabled
    let scheduledForIso: string | null = null;
    if (isScheduled) {
      const parsed = scheduledForLocal ? new Date(scheduledForLocal) : null;
      if (!parsed || Number.isNaN(parsed.getTime())) {
        setBookingError('Please choose a valid date and time for your scheduled ride.');
        return;
      }
      if (parsed.getTime() <= Date.now() + 2 * 60_000) {
        setBookingError('Scheduled pickup time must be in the future (at least 2 minutes from now).');
        return;
      }
      scheduledForIso = parsed.toISOString();
    }

    setSubmitting(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (!isGuestMode && riderAuthToken) {
        headers.Authorization = `Bearer ${riderAuthToken}`;
      }

      const serializedStops = stops
        .filter((s) => s.trim().length > 0)
        .map((address) => ({
          address: address.trim(),
          ...(stopCoordsMap[address.trim()] || resolveAddressCoordinates(address)),
        }));
      const tipPercentVal =
        tipMode === '15' ? 15 : tipMode === '20' ? 20 : tipMode === '25' ? 25 : null;
      const customTipVal = tipMode === 'custom' ? Number(customTip || 0) : 0;

      let squareSourceId: string | null = null;
      let cardRequestBody: Record<string, unknown> = {};

      if (paymentMethod === 'card') {
        const squareLive =
          squareConfig.configured &&
          squareConfig.applicationId &&
          squareConfig.locationId &&
          squareConfig.environment !== 'unconfigured';

        if (overrideSquareSourceId) {
          squareSourceId = overrideSquareSourceId;
          cardRequestBody = {
            useSavedCard: false,
            cardAction: 'one_time',
            cardBillingAddress: cardBillingInput.trim(),
          };
        } else if (hasSavedCard) {
          if (cardUseChoice === 'ask') {
            setBookingError(
              `Please click YES to use your saved card ending in ${currentRider?.cardLast4}, or click NO to enter a different debit/credit card.`
            );
            return;
          }
          if (cardUseChoice === 'use_saved') {
            cardRequestBody = {
              useSavedCard: true,
              cardAction: 'use_saved',
            };
          } else {
            if (replaceSavedChoice === 'ask') {
              setBookingError(
                `Please choose whether to overwrite your saved card (•••• ${currentRider?.cardLast4}) with this new card, or keep your saved card and use this new card 1-time only.`
              );
              return;
            }
            const cardAction = replaceSavedChoice === 'replace' ? 'replace_saved' : 'one_time';
            if (squareLive) {
              if (!bookingSquareCardRef.current?.isReady()) {
                setBookingError(
                  'Square secure card entry is still loading. Please wait a moment and enter your card details.'
                );
                return;
              }
              const tokenized = await bookingSquareCardRef.current.tokenize();
              if (tokenized.error || !tokenized.token) {
                setBookingError(
                  tokenized.error || 'Please enter valid card details via Square before booking.'
                );
                return;
              }
              squareSourceId = tokenized.token;
              cardRequestBody = {
                useSavedCard: false,
                cardAction,
                cardBillingAddress: cardBillingInput.trim(),
              };
            } else {
              const check = validateCardEntry({
                cardNumber: cardNumberInput,
                expiry: cardExpiryInput,
                cvv: cardCvvInput,
                billingAddress: cardBillingInput,
              });
              if (!check.valid) {
                setBookingError(check.error || 'Please enter valid debit or credit card details.');
                return;
              }
              cardRequestBody = {
                useSavedCard: false,
                cardAction,
                cardLast4: check.last4,
                cardBrand: check.brand,
                cardExpMonth: check.expMonth,
                cardExpYear: check.expYear,
                cardBillingAddress: check.billingAddress,
              };
            }
          }
        } else {
          const cardAction = !isGuestMode && saveFirstCard ? 'save_new' : 'one_time';
          if (squareLive) {
            if (!bookingSquareCardRef.current?.isReady()) {
              setBookingError(
                'Square secure card entry is still loading. Please wait a moment and enter your card details.'
              );
              return;
            }
            const tokenized = await bookingSquareCardRef.current.tokenize();
            if (tokenized.error || !tokenized.token) {
              setBookingError(
                tokenized.error || 'Please enter valid card details via Square before booking.'
              );
              return;
            }
            squareSourceId = tokenized.token;
            cardRequestBody = {
              useSavedCard: false,
              cardAction,
              cardBillingAddress: cardBillingInput.trim(),
            };
          } else {
            const check = validateCardEntry({
              cardNumber: cardNumberInput,
              expiry: cardExpiryInput,
              cvv: cardCvvInput,
              billingAddress: cardBillingInput,
            });
            if (!check.valid) {
              setBookingError(check.error || 'Please enter valid debit or credit card details.');
              return;
            }
            cardRequestBody = {
              useSavedCard: false,
              cardAction,
              cardLast4: check.last4,
              cardBrand: check.brand,
              cardExpMonth: check.expMonth,
              cardExpYear: check.expYear,
              cardBillingAddress: check.billingAddress,
            };
          }
        }
      }

      const res = await fetch('/api/rides', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          riderId: isGuestMode || !currentRider ? null : currentRider.id,
          isGuest: isGuestMode,
          guestName: guestName.trim(),
          guestPhone: guestPhone.trim(),
          pickupAddress: effectivePickupAddress,
          pickupLat: pickupCoords.lat,
          pickupLng: pickupCoords.lng,
          dropoffAddress: dropoffAddress.trim(),
          dropoffLat: dropoffCoords.lat,
          dropoffLng: dropoffCoords.lng,
          stops: serializedStops,
          requestedDriverId: selectedDriverId || null,
          isScheduled,
          scheduledFor: scheduledForIso,
          paymentMethod,
          receiptPreference,
          tipPercent: tipPercentVal,
          customTipAmount: customTipVal,
          childSeatAcknowledged: childSeatAck,
          ...cardRequestBody,
          ...(squareSourceId ? { squareSourceId } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBookingError(data.error || 'Unable to place ride request.');
      } else {
        // Immediately wipe raw card entry inputs from memory so full card number is never visible again after use
        setCardNumberInput('');
        setCardExpiryInput('');
        setCardCvvInput('');
        setReplaceSavedChoice('ask');
        setCardUseChoice('ask');
        const openAtLabel =
          data.dispatchOpensAt && !data.readyForDispatchNow
            ? new Date(data.dispatchOpensAt).toLocaleString([], {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })
            : null;
        if (isGuestMode) {
          const guestThread = data.guestChatThreadKey || `guest-${data.id}`;
          setActiveGuestThreadKey(guestThread);
          setBookingSuccess(
            isScheduled && scheduledForIso
              ? `Scheduled Guest Ride (${new Date(scheduledForIso).toLocaleString()}) submitted! Sending you to Admin Live Chat for approval.`
              : 'Guest Checkout submitted! Sending you to Admin Live Chat now for Approve/Decline review.'
          );
          setChildSeatAck(false);
          setIsScheduled(false);
          await onRefresh();
          setShowLiveChat(true);
        } else {
          setBookingSuccess(
            isScheduled && scheduledForIso
              ? openAtLabel
                ? `Scheduled ride confirmed for ${new Date(scheduledForIso).toLocaleString()}! Dispatch opens at ${openAtLabel} (30 min before pickup) so your driver is never late.`
                : `Scheduled ride confirmed for ${new Date(scheduledForIso).toLocaleString()}! Drivers are being dispatched now.`
              : 'Ride dispatched! Drivers are being alerted now.'
          );
          setChildSeatAck(false);
          setIsScheduled(false);
          await onRefresh();
        }
      }
    } catch (err) {
      setBookingError(
        err instanceof Error ? err.message : 'Payment or booking failed. Please verify your card.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleBookRide = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitRideRequest();
  };

  const handlePayUnpaidBalanceWithSquare = async (overrideSquareSourceId?: string) => {
    if (!currentRider || currentRider.unpaidBalance <= 0) return;
    setPayingBalanceError(null);
    if (
      !squareConfig.configured ||
      !squareConfig.applicationId ||
      !squareConfig.locationId ||
      squareConfig.environment === 'unconfigured'
    ) {
      setPayingBalanceError('Square Up credit card processing is not configured yet.');
      return;
    }
    if (!overrideSquareSourceId && !balanceSquareCardRef.current?.isReady()) {
      setPayingBalanceError('Square card entry is still loading. Please wait a moment.');
      return;
    }
    setPayingBalanceBusy(true);
    try {
      let tokenToCharge = overrideSquareSourceId || '';
      if (!tokenToCharge) {
        const tokenized = await balanceSquareCardRef.current!.tokenize();
        if (tokenized.error || !tokenized.token) {
          setPayingBalanceError(
            tokenized.error || 'Enter your complete card number, expiration, CVV, and ZIP code.'
          );
          return;
        }
        tokenToCharge = tokenized.token;
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (riderAuthToken) headers.Authorization = `Bearer ${riderAuthToken}`;
      const payRes = await fetch(`/api/riders/${currentRider.id}/pay-balance`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ squareSourceId: tokenToCharge }),
      });
      const payData = await payRes.json().catch(() => ({}));
      if (!payRes.ok) {
        setPayingBalanceError(payData.error || 'Unable to apply balance payment.');
        return;
      }
      setBookingSuccess(
        `Paid $${Number(payData.paidAmount || currentRider.unpaidBalance).toFixed(2)} via Square — your account and pickup address are now unlocked!`
      );
      await onRefresh();
    } catch (err) {
      setPayingBalanceError(
        err instanceof Error ? err.message : 'Unable to process Square card payment.'
      );
    } finally {
      setPayingBalanceBusy(false);
    }
  };

  const handleApplyPostRideTip = async (ride: RideRecord, overrideSquareSourceId?: string) => {
    setPostTipErr(null);
    setPostTipMsg(null);
    setPostTipBusy(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (!isGuestMode && riderAuthToken) {
        headers.Authorization = `Bearer ${riderAuthToken}`;
      }

      const preTipSubtotal = Math.max(
        0,
        ride.totalFare - ride.tipAmount - ride.cardProcessingFee
      );
      const desiredTip =
        postTipMode === '15' || postTipMode === '20' || postTipMode === '25'
          ? Math.round(preTipSubtotal * Number(postTipMode)) / 100
          : postTipMode === 'custom'
            ? Math.max(0, Math.round(Number(postCustomTip || 0) * 100) / 100)
            : 0;
      const tipDelta = Math.round((desiredTip - ride.tipAmount) * 100) / 100;

      let squareSourceId: string | null = overrideSquareSourceId || null;
      if (
        !squareSourceId &&
        ride.paymentMethod === 'card' &&
        tipDelta > 0 &&
        squareConfig.configured &&
        squareConfig.applicationId &&
        squareConfig.locationId &&
        squareConfig.environment !== 'unconfigured' &&
        ride.squarePaymentId
      ) {
        if (!postTipSquareCardRef.current?.isReady()) {
          setPostTipErr('Enter your card details below to pay the added driver tip via Square.');
          return;
        }
        const tokenized = await postTipSquareCardRef.current.tokenize();
        if (tokenized.error || !tokenized.token) {
          setPostTipErr(
            tokenized.error || 'Please verify your card details to charge the added tip.'
          );
          return;
        }
        squareSourceId = tokenized.token;
      }

      const res = await fetch(`/api/rides/${ride.id}/tip`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tipMode: postTipMode,
          customTipAmount: postTipMode === 'custom' ? Number(postCustomTip || 0) : 0,
          ...(squareSourceId ? { squareSourceId } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPostTipErr(data.error || 'Unable to save driver tip.');
        return;
      }
      setPostTipMsg(
        Number(data.tipAmount || 0) > 0
          ? `Thank you! $${Number(data.tipAmount).toFixed(2)} tip paid — 100% credited directly to ${ride.driverName || 'your driver'}.`
          : 'No Tip ($0.00) confirmed for this ride.'
      );
      await onRefresh();
    } catch (err) {
      setPostTipErr(err instanceof Error ? err.message : 'Unable to process tip payment.');
    } finally {
      setPostTipBusy(false);
    }
  };

  const handleSavePreferredDriver = async (driverId: string) => {
    if (isGuestMode || !currentRider) return;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (riderAuthToken) headers.Authorization = `Bearer ${riderAuthToken}`;
    await fetch(`/api/users/${currentRider.id}/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ preferredDriverId: driverId || null }),
    });
    await onRefresh();
  };

  const handleCancelRider = async (rideId: string, simulateLateCancel = false) => {
    await fetch(`/api/rides/${rideId}/cancel-rider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ simulateLateCancel }),
    });
    await onRefresh();
  };

  const handleSubmitRating = async (rideId: string) => {
    await fetch(`/api/rides/${rideId}/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating: ratingStars, comment: ratingComment }),
    });
    setRatingComment('');
    await onRefresh();
  };

  const isRiderBlocked =
    !isGuestMode &&
    Boolean(currentRider && (currentRider.isBlocked || currentRider.unpaidBalance > 0 || currentRider.isBanned));

  return (
    <div className={phone.isPhone ? (phone.isLandscape ? 'space-y-3' : 'space-y-4') : 'space-y-6'}>
      {/* Rider Header Strip — Authenticated Rider or One-Time Guest Checkout */}
      <div
        className={`flex flex-wrap items-center justify-between rounded-2xl border border-slate-200 bg-white ${
          phone.isPhone
            ? phone.isLandscape
              ? 'gap-3 px-3 py-2.5'
              : 'gap-3 px-3.5 py-3'
            : 'gap-4 px-5 py-4'
        }`}
      >
        <div>
          {phone.isPhone && (
            <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-900">
              <Smartphone className="h-3.5 w-3.5 text-blue-700 shrink-0" />
              <span>
                {phone.platformLabel} View · {phone.isLandscape ? 'Landscape' : 'Portrait'}
              </span>
            </div>
          )}
          <h1
            className={`${
              phone.isPhone ? 'text-lg' : 'text-xl'
            } font-extrabold tracking-tight text-slate-900`}
          >
            {isGuestMode ? 'One-Time Guest Checkout (Admin Live Chat Approval)' : `Welcome, ${currentRider?.name}`}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>30-Mi Radius from Downtown Mansfield, Ohio</span>
            <span aria-hidden="true">·</span>
            <span>Zero Surge Pricing</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setShowLiveChat(true)}
              className="inline-flex items-center gap-1 font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Supervisor Chat</span>
            </button>
            {riderAuthToken && !isGuestMode && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-bold text-emerald-700">Signed In</span>
              </>
            )}
          </div>
        </div>

        <div
          className={`flex flex-wrap items-center gap-2 ${
            phone.isPhone && phone.isPortrait ? 'w-full' : ''
          }`}
        >
          {isGuestMode ? (
            onExitGuestMode && (
              <button
                type="button"
                onClick={onExitGuestMode}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
              >
                <Users className="h-4 w-4 text-blue-700" />
                Rider Sign In / Create Account
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                onClick={() => setShowProfilePanel(!showProfilePanel)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                {currentRider?.facePhoto ? (
                  <img
                    src={currentRider.facePhoto}
                    alt={currentRider.name}
                    className="h-5 w-5 rounded-full object-cover border border-slate-300"
                  />
                ) : (
                  <Users className="h-4 w-4 text-blue-700" />
                )}
                Rider Profile
              </button>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                  Sign Out
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onOpenQR}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
          >
            <QrCode className="h-4 w-4" />
            Share QR
          </button>
        </div>
      </div>

      {/* Rider Profile — Read-Only View (Changing Rider Information Is Privileged ONLY to Admins!) */}
      {showProfilePanel && !isGuestMode && currentRider && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {currentRider.facePhoto && (
                <img
                  src={currentRider.facePhoto}
                  alt={currentRider.name}
                  className="h-14 w-14 rounded-full object-cover border-2 border-blue-200"
                />
              )}
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Rider Profile — {currentRider.name}
                </h2>
                <p className="text-xs text-slate-500">
                  Account information is read-only here. Only an Admin can modify rider profile
                  details.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowProfilePanel(false);
                setShowLiveChat(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Request Update via Supervisor Chat
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="font-semibold text-slate-500">Phone Number</div>
              <div className="mt-0.5 font-mono font-bold text-slate-900">
                {currentRider.phone || '—'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="font-semibold text-slate-500">Email Address</div>
              <div className="mt-0.5 font-bold text-slate-900">{currentRider.email || '—'}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="font-semibold text-slate-500">Home Address</div>
              <div className="mt-0.5 font-bold text-slate-900">
                {currentRider.homeAddress || '—'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="font-semibold text-slate-500">Billing Address</div>
              <div className="mt-0.5 font-bold text-slate-900">
                {currentRider.cardBillingAddress ||
                  currentRider.billingAddress ||
                  currentRider.homeAddress ||
                  '—'}
              </div>
            </div>
            <div className="md:col-span-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-600 flex items-center gap-1.5">
                  <CreditCard className="h-3.5 w-3.5 text-emerald-700" />
                  Saved Payment Method (Masked — Last 4 Only)
                </div>
                {currentRider.cardAuthorized && currentRider.cardLast4 ? (
                  <div className="mt-0.5 font-mono font-extrabold text-slate-900">
                    {formatMaskedCardLabel(currentRider.cardLast4, currentRider.cardBrand)}
                    {currentRider.cardExpMonth && currentRider.cardExpYear
                      ? ` · Exp ${currentRider.cardExpMonth}/${currentRider.cardExpYear.slice(-2)}`
                      : ''}
                  </div>
                ) : (
                  <div className="mt-0.5 font-medium text-slate-600">
                    No saved card on file (you can save one during your next card ride)
                  </div>
                )}
              </div>
              {currentRider.cardAuthorized && currentRider.cardLast4 && (
                <button
                  type="button"
                  disabled={removingSavedCard}
                  onClick={() => void handleRemoveSavedCard()}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  {removingSavedCard ? 'Removing...' : 'Remove Saved Card'}
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 text-[11px] font-bold text-slate-800 leading-relaxed space-y-1">
            <div>{RIDER_PRIVACY_DISCLAIMER}</div>
            <div className="text-emerald-900">{CARD_PRIVACY_REMINDER}</div>
          </div>
        </div>
      )}

      {/* Blocked Rider or Blocked Address Alert Banner — Unblock via Supervisor Chat / Admin Override */}
      {(isRiderBlocked || matchingAddressBlock) && (
        <div className="rounded-2xl border-2 border-red-600 bg-red-50 p-5 text-red-950 space-y-3">
          <div className="flex items-start gap-3">
            <Lock className="h-6 w-6 text-red-700 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-1.5">
              <h2 className="text-base font-extrabold text-red-900">
                Account &amp; Pickup Address Blocked — Unpaid Cancellation Balance
              </h2>
              {isRiderBlocked && currentRider && (
                <p className="text-sm font-medium">
                  {currentRider.isBanned
                    ? 'This rider account is marked as BANNED. Contact 24/7 Rides Administration.'
                    : `Your account has an outstanding unpaid balance of $${currentRider.unpaidBalance.toFixed(2)}. Please contact Supervisor Chat to clear this balance and unblock your account.`}
                </p>
              )}
              {matchingAddressBlock && (
                <p className="text-sm font-medium">
                  Pickup address <strong>{matchingAddressBlock.address}</strong> is BLOCKED (
                  {matchingAddressBlock.reason} · Balance owed:{' '}
                  <strong className="font-mono">
                    ${matchingAddressBlock.balanceOwed.toFixed(2)}
                  </strong>
                  ). Please contact Supervisor Chat to clear this balance.
                </p>
              )}
            </div>
          </div>

          {!isGuestMode && currentRider && !currentRider.isBanned && currentRider.unpaidBalance > 0 && (
            <div className="rounded-xl border border-red-300 bg-white p-3.5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-slate-800">
                  Outstanding balance:{' '}
                  <span className="font-mono text-red-700">
                    ${currentRider.unpaidBalance.toFixed(2)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowLiveChat(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-extrabold text-blue-800 hover:bg-blue-100 cursor-pointer"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Contact Supervisor Chat
                </button>
              </div>
              {squareConfig.configured &&
                squareConfig.applicationId &&
                squareConfig.locationId &&
                squareConfig.environment !== 'unconfigured' && (
                  <div className="border-t border-slate-200 pt-3 space-y-2.5">
                    <SquareCardForm
                      ref={balanceSquareCardRef}
                      applicationId={squareConfig.applicationId}
                      locationId={squareConfig.locationId}
                      environment={squareConfig.environment}
                      label={`Pay $${currentRider.unpaidBalance.toFixed(2)} Balance & Unlock Account Immediately`}
                      disabled={payingBalanceBusy}
                      applePayAmount={currentRider.unpaidBalance}
                      applePayLabel="24/7 Rides Balance"
                      onApplePayTokenized={(token) => handlePayUnpaidBalanceWithSquare(token)}
                    />
                    {payingBalanceError && (
                      <div className="text-xs font-bold text-red-700">{payingBalanceError}</div>
                    )}
                    <button
                      type="button"
                      disabled={payingBalanceBusy}
                      onClick={() => void handlePayUnpaidBalanceWithSquare()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:bg-slate-400 cursor-pointer"
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      {payingBalanceBusy
                        ? 'Processing Square Payment...'
                        : `Pay $${currentRider.unpaidBalance.toFixed(2)} & Unlock Now`}
                    </button>
                  </div>
                )}
            </div>
          )}
        </div>
      )}

      {/* Post-Ride 1–5 Star Rating & 100%-to-Driver Tip Prompt */}
      {unratedCompletedRide &&
        (() => {
          const preTipSubtotal = Math.max(
            0,
            unratedCompletedRide.totalFare -
              unratedCompletedRide.tipAmount -
              unratedCompletedRide.cardProcessingFee
          );
          const selectedPostTip =
            postTipMode === '15' || postTipMode === '20' || postTipMode === '25'
              ? Math.round((preTipSubtotal * Number(postTipMode)) * 1) / 100
              : postTipMode === 'custom'
                ? Math.max(0, Math.round(Number(postCustomTip || 0) * 100) / 100)
                : 0;

          return (
            <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Rate &amp; Tip Your Driver: {unratedCompletedRide.driverName}
                  </h3>
                  <p className="text-xs text-slate-600">
                    {unratedCompletedRide.pickupAddress} → {unratedCompletedRide.dropoffAddress} ·
                    Total:{' '}
                    <span className="font-mono font-bold">
                      ${unratedCompletedRide.totalFare.toFixed(2)}
                    </span>
                    {unratedCompletedRide.tipAmount > 0 && (
                      <span className="ml-1.5 text-emerald-700 font-bold">
                        (Includes ${unratedCompletedRide.tipAmount.toFixed(2)} tip — 100% Driver)
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setRatingStars(n)}
                        className="p-1 cursor-pointer"
                        aria-label={`Rate ${n} stars`}
                      >
                        <Star
                          className={`h-6 w-6 ${
                            n <= ratingStars
                              ? 'fill-amber-400 text-amber-500'
                              : 'text-slate-300'
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={ratingComment}
                    onChange={(e) => setRatingComment(e.target.value)}
                    placeholder="Optional feedback..."
                    className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleSubmitRating(unratedCompletedRide.id)}
                    className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white hover:bg-blue-800 cursor-pointer"
                  >
                    Submit Rating
                  </button>
                </div>
              </div>

              <RideProgressIndicator
                ride={unratedCompletedRide}
                perspective="rider"
                compact
              />

              {/* Post-Ride 5-Option Driver Tip Box (15%, 20%, 25%, Custom Amount, No Tip — 100% Paid to Driver) */}
              <div className="rounded-xl border border-emerald-200 bg-white p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-slate-900">
                    Add a Tip for {unratedCompletedRide.driverName || 'Your Driver'}
                  </div>
                  <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                    100% Paid to Driver
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                  {(['15', '20', '25', 'custom', 'none'] as const).map((m) => {
                    const pctAmt =
                      m === '15' || m === '20' || m === '25'
                        ? ((preTipSubtotal * Number(m)) / 100).toFixed(2)
                        : null;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPostTipMode(m)}
                        className={`rounded-lg px-2 py-2 text-xs font-bold cursor-pointer transition-colors ${
                          postTipMode === m
                            ? 'bg-emerald-700 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {m === 'none'
                          ? 'No Tip'
                          : m === 'custom'
                            ? 'Custom Amount'
                            : `${m}% ($${pctAmt})`}
                      </button>
                    );
                  })}
                </div>
                {postTipMode === 'custom' && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-600">$</span>
                    <input
                      type="number"
                      min="0"
                      max="500"
                      step="0.50"
                      value={postCustomTip}
                      onChange={(e) => setPostCustomTip(e.target.value)}
                      placeholder="Enter custom tip amount (e.g. 10.00)"
                      className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono"
                    />
                  </div>
                )}

                {unratedCompletedRide.paymentMethod === 'card' &&
                  squareConfig.configured &&
                  squareConfig.applicationId &&
                  squareConfig.locationId &&
                  squareConfig.environment !== 'unconfigured' &&
                  Boolean(unratedCompletedRide.squarePaymentId) &&
                  selectedPostTip > unratedCompletedRide.tipAmount && (
                    <div className="border-t border-slate-200 pt-2.5">
                      <SquareCardForm
                        ref={postTipSquareCardRef}
                        applicationId={squareConfig.applicationId}
                        locationId={squareConfig.locationId}
                        environment={squareConfig.environment}
                        label={`Charge Additional Tip ($${(selectedPostTip - unratedCompletedRide.tipAmount).toFixed(2)}) via Square`}
                        disabled={postTipBusy}
                        applePayAmount={selectedPostTip - unratedCompletedRide.tipAmount}
                        applePayLabel="24/7 Rides Driver Tip"
                        onApplePayTokenized={(token) =>
                          handleApplyPostRideTip(unratedCompletedRide, token)
                        }
                      />
                    </div>
                  )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-[11px] text-slate-600">
                    Selected tip:{' '}
                    <strong className="font-mono text-emerald-800">
                      ${selectedPostTip.toFixed(2)}
                    </strong>{' '}
                    (100% goes to your driver)
                  </div>
                  <button
                    type="button"
                    disabled={postTipBusy}
                    onClick={() => handleApplyPostRideTip(unratedCompletedRide)}
                    className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:bg-slate-400 cursor-pointer"
                  >
                    {postTipBusy
                      ? 'Processing Tip...'
                      : postTipMode === 'none'
                        ? 'Confirm No Tip ($0.00)'
                        : `Send $${selectedPostTip.toFixed(2)} Tip to Driver`}
                  </button>
                </div>

                {postTipErr && (
                  <div className="text-xs font-bold text-red-700">{postTipErr}</div>
                )}
                {postTipMsg && (
                  <div className="text-xs font-bold text-emerald-700">{postTipMsg}</div>
                )}
              </div>
            </div>
          );
        })()}

      {/* Instant Approved Refunds Banner (Sent Right Away to Customer) */}
      {(() => {
        const refundedRides = myRides.filter((r) => r.refundAmount > 0).slice(0, 3);
        if (refundedRides.length === 0) return null;
        return (
          <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-950">
                <CheckCircle2 className="h-5 w-5 text-emerald-700 shrink-0" />
                <span>Refund Approved &amp; Sent Right Away</span>
              </div>
              <span className="rounded-md bg-emerald-700 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                Approved in Admin App · Sent Immediately
              </span>
            </div>
            <div className="divide-y divide-emerald-200 rounded-xl border border-emerald-200 bg-white">
              {refundedRides.map((rr) => (
                <div
                  key={rr.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-slate-900">
                      ${rr.refundAmount.toFixed(2)} Refund Approved
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">
                      Ride: {rr.pickupAddress} → {rr.dropoffAddress}
                    </div>
                    {rr.refundReason && (
                      <div className="text-[11px] text-emerald-800 font-medium">
                        {rr.refundReason}
                      </div>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono text-sm font-extrabold text-emerald-700 tabular-nums">
                      +${rr.refundAmount.toFixed(2)}
                    </div>
                    {rr.refundReceiptNumber && (
                      <div className="font-mono text-[10px] font-bold text-emerald-900">
                        Receipt #{rr.refundReceiptNumber}
                      </div>
                    )}
                    {rr.refundIssuedAt && (
                      <div className="text-[10px] text-slate-500">
                        {new Date(rr.refundIssuedAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Main 2-Column Workspace: Booking / Active Ride on Left, Live Map & Available Drivers on Right */}
      <div
        className={
          phone.isPhone && phone.isLandscape
            ? 'grid grid-cols-12 gap-3 items-start'
            : 'grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start'
        }
      >
        {/* LEFT COLUMN (7 cols): Booking Form OR Active Ride Tracker */}
        <div
          className={
            phone.isPhone && phone.isLandscape
              ? 'col-span-7 space-y-3'
              : 'lg:col-span-7 space-y-4 lg:space-y-6'
          }
        >
          {/* Active Ride Live Card */}
          {activeRide && (
            <div
              className={`rounded-2xl border-2 border-blue-700 bg-white space-y-4 ${
                phone.isPhone ? (phone.isLandscape ? 'p-3' : 'p-3.5') : 'p-5'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-700">
                    Active Ride · {activeRide.status.replace(/_/g, ' ')}
                  </span>
                  <h2 className="text-lg font-extrabold text-slate-900">
                    {activeRide.status === 'pending_admin_approval'
                      ? 'Sent to Admin Live Chat — Awaiting Approval Decision'
                      : activeRide.driverName
                        ? `Driver: ${activeRide.driverName}`
                        : activeRide.isScheduled &&
                            activeRide.scheduledFor &&
                            !isScheduledRideReadyForDispatch(activeRide, nowMs)
                          ? 'Scheduled Ride Confirmed — Dispatches 30 Min Before Pickup'
                          : 'Finding Nearest Available Driver...'}
                  </h2>
                  {activeRide.status === 'pending_admin_approval' && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveGuestThreadKey(`guest-${activeRide.id}`);
                        setShowLiveChat(true);
                      }}
                      className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Open Admin Live Chat for Guest Approval
                    </button>
                  )}
                  {activeRide.adminAdjustedNote && (
                    <div className="mt-1 text-xs font-bold text-emerald-700">
                      Admin Note: {activeRide.adminAdjustedNote}
                    </div>
                  )}
                </div>
                <div className="text-right">
                  <div className="font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
                    $
                    {(
                      activeRide.totalFare + (activeWaitTimer?.liveWaitFee || 0)
                    ).toFixed(2)}
                  </div>
                  <div className="text-xs text-slate-500">
                    {activeRide.paymentMethod === 'cash'
                      ? activeRide.cashPaidUpfront
                        ? 'Cash Collected Confirmed'
                        : 'Cash Due Upfront at Pickup'
                      : activeRide.squarePaymentId
                        ? `Paid via Square${activeRide.cardLast4 ? ` (${activeRide.cardBrand || 'Card'} •••• ${activeRide.cardLast4})` : ''}`
                        : 'Card Ride'}
                  </div>
                  {activeRide.receiptNumber && (
                    <div className="mt-0.5 font-mono text-[11px] font-bold text-blue-800">
                      Receipt #{activeRide.receiptNumber}
                    </div>
                  )}
                  {isSafeSquareReceiptUrl(activeRide.squareReceiptUrl) && (
                    <a
                      href={activeRide.squareReceiptUrl!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline"
                    >
                      Square Receipt <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              </div>

              <RideProgressIndicator ride={activeRide} perspective="rider" />

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-sm space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-200/80">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
                    Trip Route &amp; Mid-Trip Stops
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      editingRouteRideId === activeRide.id
                        ? setEditingRouteRideId(null)
                        : openRouteEditor(activeRide)
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1 text-[11px] font-extrabold text-blue-900 hover:bg-blue-100 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {editingRouteRideId === activeRide.id
                      ? 'Close Route Editor'
                      : 'Change Destination / Add Stop'}
                  </button>
                </div>

                {routeEditNotice && editingRouteRideId !== activeRide.id && (
                  <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    {routeEditNotice}
                  </div>
                )}

                <div>
                  <span className="text-xs font-semibold text-slate-500">Pickup: </span>
                  <span className="font-semibold text-slate-900">{activeRide.pickupAddress}</span>
                </div>
                {activeRide.stops.map((s, idx) => (
                  <div key={s.id}>
                    <span className="text-xs font-semibold text-amber-700">
                      Stop {idx + 1}:{' '}
                    </span>
                    <span className="text-slate-800">{s.address}</span>
                    {s.waitFee > 0 && (
                      <span className="ml-2 font-mono text-xs font-bold text-red-700">
                        (+${s.waitFee.toFixed(2)} wait)
                      </span>
                    )}
                  </div>
                ))}
                <div>
                  <span className="text-xs font-semibold text-slate-500">Dropoff: </span>
                  <span className="font-semibold text-slate-900">{activeRide.dropoffAddress}</span>
                </div>

                {/* Inline Live Destination / Mid-Trip Stop Editor (Available at All Times) */}
                {editingRouteRideId === activeRide.id && (
                  <div className="mt-2 rounded-xl border-2 border-blue-300 bg-white p-3.5 space-y-3 text-xs">
                    <div className="font-extrabold text-blue-950">
                      Update Destination or Add Mid-Trip Stops (Fare &amp; Driver GPS Update Immediately)
                    </div>

                    {/* Stops list */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-700">
                          Mid-Trip Stops ({routeEditStops.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setRouteEditStops((prev) => [
                              ...prev,
                              { address: '', locked: false },
                            ])
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-extrabold text-amber-950 hover:bg-amber-100 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Add Mid-Trip Stop
                        </button>
                      </div>

                      {routeEditStops.map((st, idx) => (
                        <div key={st.id || `new-stop-${idx}`} className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-bold text-amber-800 w-14 shrink-0">
                            Stop {idx + 1}:
                          </span>
                          {st.locked ? (
                            <span className="flex-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-slate-600">
                              {st.address} <span className="font-bold text-emerald-700">(Visited)</span>
                            </span>
                          ) : (
                            <>
                              <input
                                type="text"
                                value={st.address}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRouteEditStops((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? { ...item, address: val, lat: undefined, lng: undefined }
                                        : item
                                    )
                                  );
                                }}
                                placeholder="Enter stop address or business name"
                                className="flex-1 min-w-[180px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                              />
                              <button
                                type="button"
                                disabled={routeEditLocating === `stop-${idx}`}
                                onClick={() => void handleLocateRouteEditStop(idx)}
                                className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                {routeEditLocating === `stop-${idx}` ? '...' : 'Locate'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setRouteEditStops((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="rounded-lg border border-red-200 bg-red-50 p-1.5 text-red-700 hover:bg-red-100 cursor-pointer"
                                aria-label="Remove stop"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* Destination input */}
                    <div className="space-y-1.5">
                      <label className="block font-bold text-slate-700">
                        Final Destination Address
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={routeEditDropoff}
                          onChange={(e) => {
                            setRouteEditDropoff(e.target.value);
                            setRouteEditDropoffCoords(null);
                          }}
                          placeholder="Enter new destination address or ZIP"
                          className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-900"
                        />
                        <button
                          type="button"
                          disabled={routeEditLocating === 'dropoff'}
                          onClick={() => void handleLocateRouteEditDropoff()}
                          className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          {routeEditLocating === 'dropoff' ? 'Locating...' : 'Locate'}
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {AIRPORT_PRESETS.map((ap) => (
                          <button
                            key={ap.code}
                            type="button"
                            onClick={() => {
                              setRouteEditDropoff(ap.address);
                              setRouteEditDropoffCoords({ lat: ap.lat, lng: ap.lng });
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/70 px-2 py-1 text-[11px] font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                          >
                            <Plane className="h-3 w-3" />
                            {ap.code}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Immediate Recalculated Fare Preview */}
                    {routeEditPreviewQuote && (() => {
                      const delta = Number(
                        (routeEditPreviewQuote.totalFare - activeRide.totalFare).toFixed(2)
                      );
                      return (
                        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="text-blue-950 font-semibold">
                            Recalculated Fare Preview ({routeEditPreviewQuote.distanceMiles.toFixed(1)} mi · ~{routeEditPreviewQuote.durationMinutes} min)
                          </div>
                          <div className="font-mono font-extrabold text-slate-900 tabular-nums">
                            ${activeRide.totalFare.toFixed(2)} →{' '}
                            <span className="text-blue-800">
                              ${routeEditPreviewQuote.totalFare.toFixed(2)}
                            </span>{' '}
                            <span
                              className={
                                delta > 0
                                  ? 'text-amber-800'
                                  : delta < 0
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                              }
                            >
                              ({delta >= 0 ? `+$${delta.toFixed(2)}` : `-$${Math.abs(delta).toFixed(2)}`})
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {routeEditError && (
                      <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 font-bold text-red-800">
                        {routeEditError}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingRouteRideId(null)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={routeEditSaving}
                        onClick={() => void handleSaveRouteUpdate()}
                        className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                      >
                        {routeEditSaving ? 'Updating Route & GPS...' : 'Update Route, Fare & Driver GPS'}
                      </button>
                    </div>
                  </div>
                )}
                {activeRide.isScheduled && activeRide.scheduledFor && (() => {
                  const openAt = getScheduledDispatchOpenAt(activeRide.scheduledFor);
                  const readyNow = isScheduledRideReadyForDispatch(activeRide, nowMs);
                  const minsToOpen = getMinutesUntilScheduledDispatch(activeRide.scheduledFor, nowMs);
                  const chosenDrv = activeRide.requestedDriverId
                    ? state.drivers.find((d) => d.userId === activeRide.requestedDriverId)
                    : null;
                  return (
                    <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold text-blue-950">
                        <span className="inline-flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5 text-blue-700" />
                          Scheduled Pickup: {new Date(activeRide.scheduledFor).toLocaleString()}
                        </span>
                        <span className="font-mono text-[11px] text-blue-800">
                          {activeRide.driverId
                            ? 'Driver Assigned'
                            : readyNow
                              ? '30-Min Early Dispatch Active'
                              : `Dispatches in ${minsToOpen}m`}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-700">
                        Driver Preference:{' '}
                        <span className="font-bold text-slate-900">
                          {chosenDrv ? chosenDrv.name : 'First Available Driver at Pickup Time'}
                        </span>
                        {openAt && (
                          <>
                            {' '}· Early Dispatch Opens:{' '}
                            <span className="font-mono font-semibold">
                              {openAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                            </span>{' '}
                            ({SCHEDULED_DISPATCH_LEAD_MINUTES} min prior so your driver is never late)
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Live Driver Location Tracker (Free Google Maps & Apple Maps Links — Shown Immediately After Ride Is Requested) */}
              {(() => {
                const assignedDriver = activeRide.driverId
                  ? state.drivers.find((d) => d.userId === activeRide.driverId) || null
                  : null;
                const dispatchingDriver =
                  !assignedDriver && activeRide.requestedDriverId
                    ? state.drivers.find((d) => d.userId === activeRide.requestedDriverId) || null
                    : !assignedDriver
                      ? state.drivers
                          .filter((d) => d.isApproved && (d.status === 'available' || d.status === 'on_ride'))
                          .sort((a, b) => a.queuePosition - b.queuePosition)[0] || null
                      : null;
                const trackedDriver = assignedDriver || dispatchingDriver;

                if (!trackedDriver) {
                  const pickupLinks = buildGoogleMapsLocationUrls(
                    activeRide.pickupLat,
                    activeRide.pickupLng,
                    `Pickup: ${activeRide.pickupAddress}`
                  );
                  const pickupOsLinks = resolveOsFreeMapLinks(
                    pickupLinks.universalUrl,
                    pickupLinks.appleMapsUrl,
                    riderOsNavApp
                  );
                  return (
                    <div className="rounded-xl border-2 border-blue-200 bg-blue-50/70 p-3.5 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-extrabold text-blue-950">
                          <Radio className="h-4 w-4 text-blue-600 animate-pulse shrink-0" />
                          <span>
                            {activeRide.isScheduled &&
                            activeRide.scheduledFor &&
                            !isScheduledRideReadyForDispatch(activeRide, nowMs)
                              ? 'Scheduled Ride Queued — Auto-Dispatches 30 Min Before Pickup'
                              : 'Ride Requested — Searching for Next Available Driver'}
                          </span>
                        </div>
                        <span className="rounded-lg bg-blue-700 px-2.5 py-1 text-[11px] font-bold text-white">
                          {activeRide.isScheduled && !isScheduledRideReadyForDispatch(activeRide, nowMs)
                            ? 'SCHEDULED'
                            : 'LIVE DISPATCH'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-700">
                        As soon as a driver accepts, their live GPS pin will update here automatically for your device&apos;s free{' '}
                        <strong>{riderDefaultMapName}</strong> ({riderOsName}).
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <a
                          href={pickupOsLinks.primaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800"
                        >
                          <MapPin className="h-3.5 w-3.5" />
                          Pickup in {pickupOsLinks.primaryAppName} (Free · {riderOsName})
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        <a
                          href={pickupOsLinks.secondaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800"
                        >
                          <MapPin className="h-3.5 w-3.5" />
                          {pickupOsLinks.secondaryAppName} (Free)
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>
                  );
                }

                const isPendingAccept = !assignedDriver;
                const headingToPickup =
                  isPendingAccept ||
                  activeRide.status === 'accepted' ||
                  activeRide.status === 'queued' ||
                  activeRide.status === 'arrived';
                const targetLat = headingToPickup ? activeRide.pickupLat : activeRide.dropoffLat;
                const targetLng = headingToPickup ? activeRide.pickupLng : activeRide.dropoffLng;
                const liveLeg = estimateLegMetrics(
                  trackedDriver.lat,
                  trackedDriver.lng,
                  targetLat,
                  targetLng
                );
                const approxMins =
                  activeRide.status === 'arrived'
                    ? 0
                    : Math.max(1, liveLeg.minutes + (activeRide.status === 'queued' ? 8 : 0));
                const trackerLinks = buildGoogleMapsLocationUrls(
                  trackedDriver.lat,
                  trackedDriver.lng,
                  `24/7 Rides Driver: ${trackedDriver.name}`
                );
                const dirLinks = buildGoogleMapsAppUrls({
                  originLat: trackedDriver.lat,
                  originLng: trackedDriver.lng,
                  destinationAddress: headingToPickup
                    ? activeRide.pickupAddress
                    : activeRide.dropoffAddress,
                  lat: targetLat,
                  lng: targetLng,
                });

                return (
                  <div className="rounded-xl border-2 border-blue-200 bg-blue-50/70 p-3.5 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-extrabold text-blue-950">
                        <Radio className="h-4 w-4 text-emerald-600 animate-pulse shrink-0" />
                        <span>
                          {isPendingAccept ? 'Dispatching Nearest Driver' : 'Live Driver Location'} —{' '}
                          {trackedDriver.name} ({trackedDriver.vehicleColor}{' '}
                          {trackedDriver.vehicleMake} {trackedDriver.vehicleModel})
                        </span>
                      </div>
                      <div className="rounded-lg bg-blue-700 px-2.5 py-1 font-mono text-xs font-extrabold text-white tabular-nums">
                        {activeRide.status === 'arrived'
                          ? 'ARRIVED AT PICKUP'
                          : `ETA ~${approxMins} min · ${liveLeg.miles.toFixed(1)} mi`}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-700">
                      <span className="font-mono">
                        Driver GPS: {trackedDriver.lat.toFixed(5)}, {trackedDriver.lng.toFixed(5)}
                        {trackedDriver.lastLocationUpdatedAt
                          ? ` · Updated ${new Date(trackedDriver.lastLocationUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                          : ' · Live GPS tracking active'}
                      </span>
                      <span className="font-semibold text-blue-800">
                        {isPendingAccept
                          ? 'Awaiting driver acceptance'
                          : headingToPickup
                            ? 'Approaching your pickup'
                            : 'En route to destination'}
                      </span>
                    </div>
                    {(() => {
                      const pinOsLinks = resolveOsFreeMapLinks(
                        trackerLinks.universalUrl,
                        trackerLinks.appleMapsUrl,
                        riderOsNavApp
                      );
                      const routeOsLinks = resolveOsFreeMapLinks(
                        dirLinks.universalUrl,
                        dirLinks.appleMapsUrl,
                        riderOsNavApp
                      );
                      return (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <a
                            href={pinOsLinks.primaryUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800"
                            title={`Open driver live GPS pin in free ${pinOsLinks.primaryAppName} (${riderOsName} default)`}
                          >
                            <MapPin className="h-3.5 w-3.5" />
                            Driver in {pinOsLinks.primaryAppName} (Free · {riderOsName})
                            <ExternalLink className="h-3 w-3" />
                          </a>
                          <a
                            href={pinOsLinks.secondaryUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800"
                            title={`Open driver live GPS pin in free ${pinOsLinks.secondaryAppName}`}
                          >
                            <MapPin className="h-3.5 w-3.5" />
                            {pinOsLinks.secondaryAppName} (Free)
                            <ExternalLink className="h-3 w-3" />
                          </a>
                          <a
                            href={routeOsLinks.primaryUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-900 hover:bg-blue-50"
                          >
                            <Navigation className="h-3.5 w-3.5 text-blue-700" />
                            Route ({routeOsLinks.primaryAppName})
                          </a>
                          <a
                            href={routeOsLinks.secondaryUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
                          >
                            <Navigation className="h-3.5 w-3.5 text-slate-700" />
                            Route ({routeOsLinks.secondaryAppName})
                          </a>
                        </div>
                      );
                    })()}
                  </div>
                );
              })()}

              {/* Live 5-Min Countdown / $0.75/min Wait Notification (Req 33, 41, 43, 44) */}
              {activeWaitTimer && (
                <div
                  className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
                    activeWaitTimer.isChargingWait
                      ? 'border-red-400 bg-red-50 text-red-950'
                      : 'border-amber-400 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div>
                    <div className="text-xs font-extrabold uppercase">
                      {activeWaitTimer.isChargingWait
                        ? 'Wait Charges Active — $0.75 / Minute'
                        : activeRide.status === 'at_stop'
                          ? 'At Intermediate Stop — 5 Free Minutes'
                          : 'Driver Arrived — 5 Free Minutes Countdown'}
                    </div>
                    <p className="text-xs mt-0.5">
                      {activeWaitTimer.isChargingWait
                        ? `Live wait fee added: +$${activeWaitTimer.liveWaitFee.toFixed(2)} (${activeWaitTimer.billableMinutes} min billable)`
                        : 'You have 5 free minutes before $0.75/min automatic wait charges begin.'}
                    </p>
                  </div>
                  <div className="font-mono text-2xl font-extrabold tabular-nums">
                    {activeWaitTimer.formattedCountdown}
                  </div>
                </div>
              )}

              {/* Rider Cancellation Controls — Available at ALL times including in-motion (alerts driver to pull over & let rider out) */}
              {[
                'pending_admin_approval',
                'requested',
                'accepted',
                'queued',
                'arrived',
                'in_progress',
                'at_stop',
              ].includes(activeRide.status) && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                  <span className="text-xs text-slate-600">
                    {activeRide.status === 'in_progress' || activeRide.status === 'at_stop'
                      ? `Cancelling in motion immediately alerts your driver to pull over safely and let you out (50% fare fee: $${(activeRide.totalFare * 0.5).toFixed(2)}).`
                      : activeRide.status === 'arrived'
                        ? `Cancel after arrival fee: 50% ($${(activeRide.totalFare * 0.5).toFixed(2)})`
                        : ['pending_admin_approval', 'requested'].includes(activeRide.status)
                          ? 'Free cancellation before a driver accepts'
                          : 'Cancel fee: $7.50 (≤5 min) or $10.00 (>5 min after driver accepts)'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCancelRider(activeRide.id, false)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-800 hover:bg-red-100 cursor-pointer"
                    >
                      <XCircle className="h-4 w-4" />
                      {activeRide.status === 'in_progress' || activeRide.status === 'at_stop'
                        ? 'Cancel Ride (Stop & Let Me Out)'
                        : 'Cancel Ride'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* BOOK A RIDE FORM */}
          <form
            onSubmit={handleBookRide}
            className="rounded-2xl border border-slate-200 bg-white p-5 md:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-extrabold text-slate-900">
                Book a Ride — 24/7 Rides Mansfield
              </h2>
              <span className="text-xs font-mono text-slate-500">
                $1.25/mi in-zone · $1.50/mi out-of-zone · $0.50/min
              </span>
            </div>

            {/* MANDATORY FLASHING RED CHILD SEAT DISCLAIMER (Req 44, 57, Latest — Booking end of Rider App ONLY!) */}
            <div className="rounded-2xl border-2 p-4 animate-child-seat-flash">
              <div className="flex items-start gap-3">
                <ShieldAlert className="h-6 w-6 shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <div className="text-sm font-extrabold uppercase tracking-wide">
                    MANDATORY OHIO LAW: CHILD CAR SEAT REQUIREMENT
                  </div>
                  <p className="text-xs font-bold leading-relaxed">
                    Passengers legally required to ride in a child car seat or booster seat MUST
                    provide and install a proper child seat. By accepting these front-page terms, if
                    you attempt to enter the vehicle without a required child seat upon driver
                    arrival, the driver WILL CANCEL THE RIDE and you will be charged a{' '}
                    <strong>$50.00 flat fee</strong>. Cancelling after driver arrival for
                    any other reason charges <strong>50% of the fare</strong>. Any unpaid
                    cancellation fee immediately blocks BOTH your account AND pickup address until
                    paid or overridden by an Admin.
                  </p>
                </div>
              </div>
            </div>

            {/* Guest Name & Phone Fields when Guest Mode is active */}
            {isGuestMode && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
                <div className="text-xs font-bold text-amber-950">
                  Guest Checkout — Automatically Connects You to Admin Live Chat for Approve / Decline
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="Guest Full Name"
                    className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm"
                  />
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    value={guestPhone}
                    onChange={(e) => setGuestPhone(e.target.value)}
                    placeholder="Callback Phone (e.g. 4195550199)"
                    className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm"
                  />
                </div>
              </div>
            )}

            {/* Airport Presets — CMH & CLE ONLY (Apple & Android Rider Main Screen) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Plane className="h-3.5 w-3.5 text-blue-700" />
                  <span>Airport Destination Presets</span>
                </div>
                <span className="text-[11px] text-slate-500">
                  CMH &amp; CLE only
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                {airportPresetOptions.map((airport) => {
                  const isSelected =
                    dropoffAddress.trim().toLowerCase() === airport.address.toLowerCase();
                  return (
                    <button
                      key={airport.code}
                      type="button"
                      onClick={() => setDropoffAddress(airport.address)}
                      className={`rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-blue-700 bg-blue-50 text-blue-950'
                          : 'border-slate-200 bg-slate-50 text-slate-800 hover:border-blue-300 hover:bg-blue-50/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-extrabold tracking-tight text-blue-900">
                          {airport.code}
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-slate-500 tabular-nums">
                          ~{airport.driveMinutes} min
                        </span>
                      </div>
                      <div className="text-[11px] font-medium text-slate-600 truncate mt-0.5">
                        {airport.name}
                      </div>
                      {airport.showTwentyFiveFeeHeadsUp && (
                        <div className="mt-1 text-[11px] font-bold text-amber-800">
                          Heads up: +$25 airport fee
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Manual Pickup (Any Street + ZIP + Google Maps + Phone GPS), Stops, Dropoff (Manual ONLY — No Dropdown) */}
            <div className="space-y-3">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-700">
                    Pickup Address (Street, Business Name, or ZIP Code — Auto-Complete &amp; {riderDefaultMapName})
                  </label>
                  <button
                    type="button"
                    disabled={pickupLocating}
                    onClick={handleUsePhoneGpsForPickup}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-900 hover:bg-blue-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Crosshair className="h-3.5 w-3.5 text-blue-700" />
                    {pickupLocating ? 'Locating GPS...' : 'Use My Phone GPS'}
                  </button>
                </div>
                <div className="relative">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      value={pickupAddress}
                      onFocus={() => setPickupShowSuggestions(true)}
                      onBlur={() => window.setTimeout(() => setPickupShowSuggestions(false), 180)}
                      onChange={(e) => {
                        setPickupAddress(e.target.value);
                        setPickupLocated(null);
                        setPickupShowSuggestions(true);
                      }}
                      placeholder="Enter pickup address, business name, and/or ZIP (e.g. 123 Park Ave W 44902 or Walmart 44906)..."
                      className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={pickupLocating || !pickupAddress.trim()}
                      onClick={handleLocatePickupByAddress}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2.5 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Search className="h-3.5 w-3.5" />
                      {pickupLocating ? 'Locating...' : 'Locate'}
                    </button>
                  </div>

                  {pickupShowSuggestions && (pickupSearching || pickupSuggestions.length > 0) && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                      {pickupSearching && pickupSuggestions.length === 0 ? (
                        <div className="px-3.5 py-2.5 text-xs text-slate-500">
                          Searching addresses &amp; businesses...
                        </div>
                      ) : (
                        pickupSuggestions.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelectPickupSuggestion(s);
                            }}
                            className="w-full text-left px-3.5 py-2.5 text-xs hover:bg-blue-50 border-b border-slate-100 last:border-b-0 flex items-start justify-between gap-2 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">
                                {s.businessName || s.streetAddress}
                              </div>
                              <div className="text-[11px] text-slate-600 truncate">
                                {s.formattedAddress}
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-[10px] font-semibold text-blue-700">
                              {s.distanceFromMansfieldMiles.toFixed(1)} mi
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {gpsStatusMsg && (() => {
                  const verifyPlace = resolveOsFreeMapLinks(
                    buildGoogleMapsPlaceUrl(effectivePickupAddress, pickupCoords.lat, pickupCoords.lng),
                    buildAppleMapsPlaceUrl(effectivePickupAddress, pickupCoords.lat, pickupCoords.lng),
                    riderOsNavApp
                  );
                  return (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900">
                      <span>{gpsStatusMsg}</span>
                      <div className="flex items-center gap-2">
                        <a
                          href={verifyPlace.primaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-bold text-blue-700 hover:underline"
                        >
                          View in {verifyPlace.primaryAppName} (Free)
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        <a
                          href={verifyPlace.secondaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-slate-700 hover:underline"
                        >
                          {verifyPlace.secondaryAppName}
                        </a>
                      </div>
                    </div>
                  );
                })()}
                {gpsErrorMsg && (
                  <div className="mt-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-800">
                    {gpsErrorMsg}
                  </div>
                )}

                {hasPickup && (
                  <div className="mt-1 text-[11px] text-slate-500">
                    Distance from Downtown Mansfield, Ohio:{' '}
                    <span className="font-mono font-semibold">
                      {liveQuote.pickupDistanceFromMansfield.toFixed(1)} mi
                    </span>{' '}
                    {liveQuote.isPickupOutOfRange ? (
                      <span className="font-bold text-amber-700">
                        (Outside 30-mi radius from Downtown Mansfield, Ohio — Out-of-zone fee applies)
                      </span>
                    ) : (
                      <span className="text-emerald-700 font-semibold">(Inside 30-mi radius)</span>
                    )}
                  </div>
                )}
              </div>

              {/* Multi-Stop Inputs (Req 27, 41, 43) */}
              {stops.map((stopVal, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={stopVal}
                    onChange={(e) => {
                      const next = [...stops];
                      next[idx] = e.target.value;
                      setStops(next);
                    }}
                    placeholder={`Stop ${idx + 1} address, business, or ZIP (5 min free, then $0.75/min wait)`}
                    className="flex-1 rounded-xl border border-amber-300 bg-amber-50/40 px-3.5 py-2 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setStops(stops.filter((_, i) => i !== idx))}
                    className="rounded-xl border border-slate-200 p-2 text-slate-500 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                    aria-label="Remove stop"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setStops([...stops, ''])}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 hover:text-blue-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Intermediate Stop ($0.75/min after 5 free min)
                </button>
                <button
                  type="button"
                  onClick={handleAddPhoneGpsAsStop}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-800 hover:bg-blue-100 cursor-pointer"
                >
                  <Crosshair className="h-3 w-3" />
                  Add My GPS Location as Stop
                </button>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-700">
                    Destination / Dropoff Address (Street, Business Name, or ZIP Code)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={dropoffLocating || !dropoffAddress.trim()}
                      onClick={handleLocateDropoff}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <Search className="h-3 w-3" />
                      Locate
                    </button>
                    <button
                      type="button"
                      disabled={dropoffLocating}
                      onClick={handleUsePhoneGpsForDropoff}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                    >
                      <Crosshair className="h-3 w-3" />
                      Use Phone GPS
                    </button>
                  </div>
                </div>
                <div className="relative">
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    value={dropoffAddress}
                    onFocus={() => setDropoffShowSuggestions(true)}
                    onBlur={() => window.setTimeout(() => setDropoffShowSuggestions(false), 180)}
                    onChange={(e) => {
                      setDropoffAddress(e.target.value);
                      setDropoffLocated(null);
                      setDropoffShowSuggestions(true);
                    }}
                    placeholder="Enter destination street address, business name, and/or ZIP code..."
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                  />

                  {dropoffShowSuggestions && (dropoffSearching || dropoffSuggestions.length > 0) && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                      {dropoffSearching && dropoffSuggestions.length === 0 ? (
                        <div className="px-3.5 py-2.5 text-xs text-slate-500">
                          Searching destinations &amp; businesses...
                        </div>
                      ) : (
                        dropoffSuggestions.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelectDropoffSuggestion(s);
                            }}
                            className="w-full text-left px-3.5 py-2.5 text-xs hover:bg-blue-50 border-b border-slate-100 last:border-b-0 flex items-start justify-between gap-2 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">
                                {s.businessName || s.streetAddress}
                              </div>
                              <div className="text-[11px] text-slate-600 truncate">
                                {s.formattedAddress}
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-[10px] font-semibold text-blue-700">
                              {s.distanceFromMansfieldMiles.toFixed(1)} mi
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {hasDropoff && (() => {
                  const destPlaceLinks = resolveOsFreeMapLinks(
                    buildGoogleMapsPlaceUrl(dropoffAddress, dropoffCoords.lat, dropoffCoords.lng),
                    buildAppleMapsPlaceUrl(dropoffAddress, dropoffCoords.lat, dropoffCoords.lng),
                    riderOsNavApp
                  );
                  return (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <div>
                        Distance from Downtown Mansfield, Ohio:{' '}
                        <span className="font-mono font-semibold">
                          {liveQuote.dropoffDistanceFromMansfield.toFixed(1)} mi
                        </span>{' '}
                        {liveQuote.isDropoffOutOfRange && (
                          <span className="font-bold text-amber-700">
                            (Destination Outside 30-Mi Radius from Downtown Mansfield, Ohio — Surcharge shown in quote)
                          </span>
                        )}
                      </div>
                      <a
                        href={destPlaceLinks.primaryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold text-blue-700 hover:underline"
                      >
                        Verify in {destPlaceLinks.primaryAppName} (Free)
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Driver Choice + Schedule Ride Button Directly Underneath (30-Min Advance Dispatch) */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Driver Selection (Optional Choice of Driver)
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={selectedDriverId}
                        onChange={(e) => setSelectedDriverId(e.target.value)}
                        className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">
                          {isScheduled
                            ? 'First Available Driver at Pickup Time (Default)'
                            : 'First Available Driver (Fastest)'}
                        </option>
                        {selectableDrivers.map((d) => {
                          const isOnline = d.status === 'available' || d.status === 'on_ride';
                          const etaMin =
                            estimateLegMetrics(d.lat, d.lng, pickupCoords.lat, pickupCoords.lng)
                              .minutes + (d.status === 'on_ride' ? 10 : 0);
                          return (
                            <option key={d.userId} value={d.userId}>
                              {d.name}{' '}
                              {isOnline
                                ? `(${d.status === 'available' ? 'Available' : 'In Ride · Queue'} · ~${etaMin}m)`
                                : '(Scheduled Driver Choice)'}{' '}
                              · ★{d.ratingAvg.toFixed(1)}
                            </option>
                          );
                        })}
                      </select>
                      {!isGuestMode && currentRider && selectedDriverId && (
                        <button
                          type="button"
                          onClick={() => handleSavePreferredDriver(selectedDriverId)}
                          title="Save Preferred Driver to Account"
                          className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer whitespace-nowrap ${
                            currentRider.preferredDriverId === selectedDriverId
                              ? 'border-blue-700 bg-blue-50 text-blue-800'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <Heart className="h-3.5 w-3.5 text-blue-700" />
                          {currentRider.preferredDriverId === selectedDriverId ? 'Saved' : 'Save Pref'}
                        </button>
                      )}
                    </div>
                    {selectedDriverId ? (
                      <p className="mt-1 text-[11px] font-semibold text-blue-700">
                        Choice of Driver: {selectedDriverObj?.name || 'Selected Driver'}
                        {isScheduled
                          ? ' (dispatched 30 min prior; auto-falls back to first available if unavailable).'
                          : ' (Special Request).'}
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] text-slate-500">
                        {isScheduled
                          ? 'Default: First available driver during your scheduled pickup time.'
                          : 'Default: First available driver in queue.'}
                      </p>
                    )}
                  </div>

                  {/* Schedule Ride Button directly under Driver Selection */}
                  <button
                    type="button"
                    onClick={() => {
                      if (!isScheduled) {
                        setScheduledForLocal(getDefaultScheduledDateTimeLocal());
                        setIsScheduled(true);
                      } else {
                        setIsScheduled(false);
                      }
                    }}
                    className={`w-full inline-flex items-center justify-center gap-2 rounded-xl border-2 px-4 py-2.5 text-xs font-extrabold transition-colors cursor-pointer ${
                      isScheduled
                        ? 'border-blue-700 bg-blue-700 text-white hover:bg-blue-800'
                        : 'border-blue-300 bg-blue-50 text-blue-900 hover:bg-blue-100'
                    }`}
                  >
                    <Calendar className="h-4 w-4 shrink-0" />
                    {isScheduled
                      ? 'Scheduled Ride ON — Tap to Switch Back to Immediate Pickup'
                      : 'Schedule Ride (Choose Pickup Date, Time & Driver)'}
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Pickup Timing &amp; Dispatch Window
                  </label>
                  <div
                    className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                      isScheduled
                        ? 'border-blue-300 bg-blue-50 text-blue-950'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {isScheduled && scheduledForLocal ? (() => {
                      const schedDate = new Date(scheduledForLocal);
                      const valid = !Number.isNaN(schedDate.getTime());
                      const openAt = valid ? getScheduledDispatchOpenAt(schedDate.toISOString()) : null;
                      return (
                        <div className="space-y-1">
                          <div className="font-extrabold text-blue-900 flex items-center gap-1.5">
                            <Clock className="h-3.5 w-3.5 text-blue-700" />
                            Scheduled: {valid ? schedDate.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Select date & time'}
                          </div>
                          {openAt && (
                            <div className="text-[11px] text-blue-800">
                              Dispatches at{' '}
                              <span className="font-mono font-bold">
                                {openAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                              </span>{' '}
                              ({SCHEDULED_DISPATCH_LEAD_MINUTES} min early so your driver is never late)
                            </div>
                          )}
                        </div>
                      );
                    })() : (
                      <span>On-Demand Immediate Pickup (~{driverEta.minutes} min ETA)</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Expanded Schedule Ride Date/Time Picker when Schedule Ride is toggled ON */}
              {isScheduled && (() => {
                const schedDate = new Date(scheduledForLocal);
                const validSched = !Number.isNaN(schedDate.getTime());
                const dispatchOpenDate = validSched
                  ? getScheduledDispatchOpenAt(schedDate.toISOString())
                  : null;
                const readyImmediately =
                  validSched &&
                  isScheduledRideReadyForDispatch({
                    isScheduled: true,
                    scheduledFor: schedDate.toISOString(),
                  });
                const setQuickOffsetHours = (hrs: number) => {
                  const d = new Date(Date.now() + hrs * 60 * 60_000);
                  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
                  setScheduledForLocal(toLocalDateTimeInputValue(d));
                };
                const setTomorrowAt = (hour: number) => {
                  const d = new Date();
                  d.setDate(d.getDate() + 1);
                  d.setHours(hour, 0, 0, 0);
                  setScheduledForLocal(toLocalDateTimeInputValue(d));
                };

                return (
                  <div className="rounded-xl border-2 border-blue-200 bg-blue-50/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-extrabold text-blue-950 flex items-center gap-1.5">
                        <Calendar className="h-4 w-4 text-blue-700" />
                        Schedule Pickup Date &amp; Time
                      </div>
                      <span className="text-[11px] font-bold text-blue-800">
                        Dispatched {SCHEDULED_DISPATCH_LEAD_MINUTES} Minutes Prior
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Pickup Date &amp; Time Needed
                        </label>
                        <input
                          type="datetime-local"
                          required={isScheduled}
                          min={toLocalDateTimeInputValue(new Date(Date.now() + 5 * 60_000))}
                          value={scheduledForLocal}
                          onChange={(e) => setScheduledForLocal(e.target.value)}
                          className="w-full rounded-xl border border-blue-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <div className="text-[11px] font-bold text-slate-700 mb-1">
                          Quick Time Shortcuts
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => setQuickOffsetHours(1)}
                            className="rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                          >
                            +1 Hr
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuickOffsetHours(2)}
                            className="rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                          >
                            +2 Hrs
                          </button>
                          <button
                            type="button"
                            onClick={() => setTomorrowAt(8)}
                            className="rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                          >
                            Tomorrow 8:00 AM
                          </button>
                          <button
                            type="button"
                            onClick={() => setTomorrowAt(17)}
                            className="rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                          >
                            Tomorrow 5:00 PM
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-[11px] text-slate-700 space-y-0.5">
                      <div>
                        <span className="font-bold text-slate-900">Assigned Driver Rule:</span>{' '}
                        {selectedDriverId
                          ? `${selectedDriverObj?.name || 'Your chosen driver'} (with automatic fallback to the first available driver if unavailable)`
                          : 'First Available Driver during your scheduled pickup time (Default)'}
                      </div>
                      <div className="font-semibold text-blue-900">
                        {readyImmediately
                          ? 'Pickup is within 30 minutes — your scheduled ride will dispatch to drivers immediately upon booking.'
                          : dispatchOpenDate
                            ? `Early 30-Minute Dispatch: Automatically dispatched at ${dispatchOpenDate.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} so your driver can never be late.`
                            : 'Scheduled rides automatically dispatch 30 minutes before pickup time so your driver can never be late.'}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Payment Method (Card or Cash), Receipt Option & 5-Option Driver Tip Selector */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700">Payment Method</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('card')}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-bold cursor-pointer ${
                      paymentMethod === 'card'
                        ? 'border-blue-700 bg-blue-50 text-blue-900'
                        : 'border-slate-300 bg-white text-slate-700'
                    }`}
                  >
                    <CreditCard className="h-4 w-4 shrink-0" />
                    <span>Card (4.5% fee)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('cash')}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-bold cursor-pointer ${
                      paymentMethod === 'cash'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-slate-300 bg-white text-slate-700'
                    }`}
                  >
                    <DollarSign className="h-4 w-4" />
                    Cash (Paid Upfront)
                  </button>
                </div>

                {paymentMethod === 'cash' ? (
                  <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-3 space-y-2 text-[11px] text-amber-950">
                    <div className="font-extrabold uppercase tracking-wide flex items-center gap-1.5 text-amber-900">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                      Cash Ride Payment Disclaimer (Required Before Departure)
                    </div>
                    <p className="leading-relaxed font-medium">
                      Your full cash fare MUST be collected by the driver{' '}
                      <strong>BEFORE the driver will head to your destination</strong> (or any
                      stops). All standard ride fees (mileage, time, $3.50 booking fee, and
                      applicable out-of-zone fees) still apply — only the{' '}
                      <strong>4.5% Credit/Debit Card processing fee is waived ($0.00)</strong>.
                      Failure to pay upfront blocks both your account and pickup address until
                      cleared by an Admin.
                    </p>
                    <label className="flex items-start gap-2 font-bold text-amber-950 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={cashDisclaimerAck}
                        onChange={(e) => setCashDisclaimerAck(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-amber-500 text-amber-700"
                      />
                      <span>
                        I agree to pay the full quoted cash fare to my driver BEFORE departing for
                        my destination.
                      </span>
                    </label>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {/* Privacy & Last-4 Masking Guarantee */}
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[11px] font-semibold text-emerald-950 flex items-start gap-2 leading-relaxed">
                      <Lock className="h-3.5 w-3.5 text-emerald-700 shrink-0 mt-0.5" />
                      <span>{CARD_PRIVACY_REMINDER}</span>
                    </div>

                    {/* CASE 1: Rider already has a saved card -> Ask YES / NO to use card ending in last 4 */}
                    {hasSavedCard && currentRider?.cardLast4 && (
                      <div className="rounded-xl border-2 border-blue-200 bg-blue-50/60 p-3 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-[11px] font-extrabold text-blue-950">
                              Do you want to use the card ending in{' '}
                              <span className="font-mono">{currentRider.cardLast4}</span> for this
                              ride?
                            </div>
                            <div className="mt-0.5 text-xs font-mono font-bold text-slate-800">
                              {formatMaskedCardLabel(currentRider.cardLast4, currentRider.cardBrand)}
                              {currentRider.cardExpMonth && currentRider.cardExpYear
                                ? ` · Exp ${currentRider.cardExpMonth}/${currentRider.cardExpYear.slice(-2)}`
                                : ''}
                            </div>
                            {(currentRider.cardBillingAddress || currentRider.billingAddress) && (
                              <div className="mt-0.5 text-[11px] text-slate-600">
                                Billing:{' '}
                                {currentRider.cardBillingAddress || currentRider.billingAddress}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCardUseChoice('use_saved');
                              setReplaceSavedChoice('ask');
                              setBookingError(null);
                            }}
                            className={`rounded-xl border-2 px-3 py-2 text-xs font-extrabold cursor-pointer transition-colors ${
                              cardUseChoice === 'use_saved'
                                ? 'border-emerald-700 bg-emerald-700 text-white'
                                : 'border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-50'
                            }`}
                          >
                            YES — Use •••• {currentRider.cardLast4}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCardUseChoice('new_card');
                              setReplaceSavedChoice('ask');
                              setBookingError(null);
                            }}
                            className={`rounded-xl border-2 px-3 py-2 text-xs font-extrabold cursor-pointer transition-colors ${
                              cardUseChoice === 'new_card'
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                            }`}
                          >
                            NO — Use a New Card
                          </button>
                        </div>

                        {cardUseChoice === 'use_saved' && (
                          <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-[11px] font-bold text-emerald-900 flex items-center gap-1.5">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                            Ready — full ride transaction will charge your saved card ending in{' '}
                            {currentRider.cardLast4}.
                          </div>
                        )}
                      </div>
                    )}

                    {/* CASE 2: First card ride OR rider clicked NO to enter a new card */}
                    {(!hasSavedCard || cardUseChoice === 'new_card') && (
                      <div className="rounded-xl border border-slate-300 bg-white p-3 space-y-3">
                        <div className="text-[11px] font-extrabold text-slate-900 flex items-center justify-between gap-2">
                          <span>
                            {hasSavedCard
                              ? 'Enter New Debit / Credit Card Details'
                              : 'Enter Debit / Credit Card Details'}
                          </span>
                          {cardNumberInput.replace(/\D/g, '').length >= 4 && (
                            <span className="text-blue-700 font-bold">
                              {detectCardBrand(cardNumberInput)}
                            </span>
                          )}
                        </div>

                        {squareConfig.configured &&
                        squareConfig.applicationId &&
                        squareConfig.locationId &&
                        squareConfig.environment !== 'unconfigured' ? (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-emerald-950">
                              <span>Square Up Checkout</span>
                              {squareConfig.environment === 'sandbox' && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                  Sandbox
                                </span>
                              )}
                            </div>
                            <SquareCardForm
                              ref={bookingSquareCardRef}
                              applicationId={squareConfig.applicationId}
                              locationId={squareConfig.locationId}
                              environment={squareConfig.environment}
                              disabled={submitting}
                              applePayAmount={liveQuote?.totalFare ?? null}
                              applePayLabel="24/7 Rides"
                              onApplePayTokenized={(token) => submitRideRequest(token)}
                            />
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                Billing Address *
                              </label>
                              <input
                                type="text"
                                value={cardBillingInput}
                                onChange={(e) => setCardBillingInput(e.target.value)}
                                placeholder="Billing street, City, State ZIP"
                                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-900"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                Card Number * (Full number visible while entering; masked to last 4
                                after use)
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="cc-number"
                                value={cardNumberInput}
                                onChange={(e) =>
                                  setCardNumberInput(formatCardNumberVisible(e.target.value))
                                }
                                placeholder="0000 0000 0000 0000"
                                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-mono tracking-wider text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                Expiration (MM/YY) *
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="cc-exp"
                                value={cardExpiryInput}
                                onChange={(e) =>
                                  setCardExpiryInput(formatCardExpiryInput(e.target.value))
                                }
                                placeholder="MM/YY"
                                maxLength={5}
                                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-mono text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                CVV *
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="cc-csc"
                                value={cardCvvInput}
                                onChange={(e) =>
                                  setCardCvvInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                                }
                                placeholder="3 or 4 digits"
                                maxLength={4}
                                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-mono text-slate-900"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                Billing Address *
                              </label>
                              <input
                                type="text"
                                value={cardBillingInput}
                                onChange={(e) => setCardBillingInput(e.target.value)}
                                placeholder="Billing street, City, State ZIP"
                                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-900"
                              />
                            </div>
                          </div>
                        )}

                        {/* If rider already had a saved card and clicked NO -> Ask whether to Overwrite or 1-Time Use */}
                        {hasSavedCard && currentRider?.cardLast4 ? (
                          <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 space-y-2">
                            <div className="text-[11px] font-extrabold text-amber-950">
                              Replace your saved card (•••• {currentRider.cardLast4}) with this new
                              card?
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setReplaceSavedChoice('replace');
                                  setBookingError(null);
                                }}
                                className={`rounded-lg border px-2.5 py-2 text-[11px] font-extrabold cursor-pointer transition-colors ${
                                  replaceSavedChoice === 'replace'
                                    ? 'border-blue-700 bg-blue-700 text-white'
                                    : 'border-amber-300 bg-white text-slate-800 hover:bg-amber-100'
                                }`}
                              >
                                YES — Overwrite &amp; Save New Card
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReplaceSavedChoice('one_time');
                                  setBookingError(null);
                                }}
                                className={`rounded-lg border px-2.5 py-2 text-[11px] font-extrabold cursor-pointer transition-colors ${
                                  replaceSavedChoice === 'one_time'
                                    ? 'border-slate-900 bg-slate-900 text-white'
                                    : 'border-amber-300 bg-white text-slate-800 hover:bg-amber-100'
                                }`}
                              >
                                NO — Keep •••• {currentRider.cardLast4} (1-Time Use)
                              </button>
                            </div>
                          </div>
                        ) : (
                          !isGuestMode && (
                            <label className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50/50 p-2.5 text-[11px] font-bold text-slate-800 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={saveFirstCard}
                                onChange={(e) => setSaveFirstCard(e.target.checked)}
                                className="mt-0.5 h-4 w-4 accent-blue-700"
                              />
                              <span>
                                Save this debit/credit card &amp; billing address on my account only
                                for later use (masked to last 4 digits after first use).
                              </span>
                            </label>
                          )
                        )}
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Receipt Preference
                      </label>
                      <div className="grid grid-cols-4 gap-1">
                        {(['text', 'email', 'both', 'none'] as ReceiptPreference[]).map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => setReceiptPreference(opt)}
                            className={`rounded-lg py-1.5 text-[11px] font-bold capitalize cursor-pointer ${
                              receiptPreference === opt
                                ? 'bg-slate-900 text-white'
                                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 5-Option Driver Tip Selector: 15%, 20%, 25%, Custom Amount, No Tip — 100% Paid to Driver */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-bold text-slate-700">
                    Driver Tip
                  </label>
                  <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                    100% Paid to Driver
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['15', '20', '25'] as const).map((pct) => {
                    const estDollar = hasDropoff
                      ? ((liveQuote.subtotalBeforeCardFeeAndTip * Number(pct)) / 100).toFixed(2)
                      : null;
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setTipMode(pct)}
                        className={`rounded-lg py-2 px-1.5 text-xs font-bold cursor-pointer transition-colors ${
                          tipMode === pct
                            ? 'bg-blue-700 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        <div>{pct}%</div>
                        {estDollar && (
                          <div className="text-[10px] font-mono opacity-90">${estDollar}</div>
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTipMode('custom')}
                    className={`rounded-lg py-2 px-2 text-xs font-bold cursor-pointer transition-colors ${
                      tipMode === 'custom'
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    Custom Amount
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTipMode('none');
                      setCustomTip('');
                    }}
                    className={`rounded-lg py-2 px-2 text-xs font-bold cursor-pointer transition-colors ${
                      tipMode === 'none'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    No Tip ($0)
                  </button>
                </div>
                {tipMode === 'custom' && (
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                      $
                    </span>
                    <input
                      type="number"
                      min="0"
                      max="500"
                      step="0.50"
                      value={customTip}
                      onChange={(e) => setCustomTip(e.target.value)}
                      placeholder="Enter custom tip amount"
                      className="w-full rounded-xl border border-slate-300 pl-7 pr-3 py-1.5 text-sm font-mono"
                    />
                  </div>
                )}
                <p className="text-[11px] text-emerald-800 font-medium">
                  Every penny of your selected tip ({tipMode === 'none' ? 'No Tip · $0.00' : `$${liveQuote.tipAmount.toFixed(2)}`}) is paid 100% directly to your driver.
                </p>
              </div>
            </div>

            {/* Live Itemized Fare Breakdown */}
            {hasDropoff ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1.5 text-xs">
                {liveQuote.isSeniorOrVeteranFare ? (
                  <>
                    <div className="mb-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-emerald-950">
                      <div className="font-bold">
                        VIP Exempt Rate — 100% Cash or Credit Paid to Driver ($0 to Company)
                      </div>
                      <div className="mt-0.5 text-[11px] font-medium text-emerald-800">
                        VIP riders are exempt from all booking &amp; card fees (assumed by 24/7 Rides for charity &amp; community). Driver keeps 100% to offset gas.
                      </div>
                    </div>
                    <div className="flex justify-between text-slate-800 font-semibold">
                      <span>
                        First 30 Miles Flat Rate (100% to Driver · {Math.min(30, liveQuote.distanceMiles).toFixed(1)} mi used)
                      </span>
                      <span className="font-mono font-bold tabular-nums">
                        ${(liveQuote.flatFirst30Fee ?? 10).toFixed(2)}
                      </span>
                    </div>
                    {(liveQuote.extraMilesOver30 ?? 0) > 0 && (
                      <div className="flex justify-between text-slate-700">
                        <span>
                          After 30 Miles (100% to Driver · {(liveQuote.extraMilesOver30 ?? 0).toFixed(1)} mi × 50% rate $
                          {(liveQuote.extraMileageRatePerMile ?? liveQuote.mileageRatePerMile).toFixed(3)}/mi)
                        </span>
                        <span className="font-mono font-semibold tabular-nums">
                          +${(liveQuote.extraMileageFee ?? 0).toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Time &amp; Traffic Charges (Waived for VIP)</span>
                      <span className="font-mono tabular-nums">$0.00</span>
                    </div>
                    {liveQuote.outOfRangeFee > 0 && (
                      <div className="flex justify-between text-blue-800 font-bold">
                        <span>{liveQuote.outOfRangeLabel}</span>
                        <span className="font-mono tabular-nums">
                          +${liveQuote.outOfRangeFee.toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Booking Fee ($3.50 — Assumed by Company for Charity &amp; Community)</span>
                      <span className="font-mono tabular-nums">$0.00</span>
                    </div>
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Credit/Debit Card Fee (Assumed by Company for Charity &amp; Community)</span>
                      <span className="font-mono tabular-nums">$0.00</span>
                    </div>
                    {liveQuote.tipAmount > 0 && (
                      <div className="flex justify-between text-slate-700">
                        <span>Driver Tip (100% Driver)</span>
                        <span className="font-mono font-semibold tabular-nums">
                          +${liveQuote.tipAmount.toFixed(2)}
                        </span>
                      </div>
                    )}
                    {liveQuote.discountAmount > 0 && (
                      <div className="flex justify-between text-emerald-700 font-bold border-t border-emerald-200 pt-1.5">
                        <span>Total VIP Savings vs Standard Rate</span>
                        <span className="font-mono tabular-nums">
                          -${liveQuote.discountAmount.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {(liveQuote.inZoneMiles ?? 0) > 0 && (liveQuote.outZoneMiles ?? 0) > 0 ? (
                      <>
                        <div className="flex justify-between text-slate-700">
                          <span>
                            In-Zone Mileage ({(liveQuote.inZoneMiles ?? 0).toFixed(1)} mi inside 30-mi radius × $1.25/mi)
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            ${(liveQuote.inZoneMileageFee ?? 0).toFixed(2)}
                          </span>
                        </div>
                        <div className="flex justify-between text-slate-700">
                          <span>
                            Out-of-Zone Mileage ({(liveQuote.outZoneMiles ?? 0).toFixed(1)} mi beyond 30-mi radius × $1.50/mi)
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            ${(liveQuote.outZoneMileageFee ?? 0).toFixed(2)}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex justify-between text-slate-700">
                        <span>
                          Mileage ({liveQuote.distanceMiles.toFixed(1)} mi × $
                          {liveQuote.mileageRatePerMile.toFixed(2)}/mi)
                        </span>
                        <span className="font-mono font-semibold tabular-nums">
                          ${liveQuote.baseMileageFee.toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-700">
                      <span>Time &amp; Traffic ({liveQuote.durationMinutes} min × $0.50/min)</span>
                      <span className="font-mono font-semibold tabular-nums">
                        ${liveQuote.baseTimeFee.toFixed(2)}
                      </span>
                    </div>
                    {liveQuote.pickupDistanceFee > 0 && (
                      <div className="flex justify-between text-amber-800 font-semibold">
                        <span>Driver Pickup Distance Fee (&gt;15 min away)</span>
                        <span className="font-mono tabular-nums">
                          +${liveQuote.pickupDistanceFee.toFixed(2)}
                        </span>
                      </div>
                    )}
                    {liveQuote.outOfRangeFee > 0 && (
                      <div className="flex justify-between text-blue-800 font-bold">
                        <span>{liveQuote.outOfRangeLabel}</span>
                        <span className="font-mono tabular-nums">
                          +${liveQuote.outOfRangeFee.toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-700">
                      <span>24/7 Rides Booking Fee</span>
                      <span className="font-mono font-semibold tabular-nums">
                        ${liveQuote.bookingFee.toFixed(2)}
                      </span>
                    </div>
                    {liveQuote.tipAmount > 0 && (
                      <div className="flex justify-between text-slate-700">
                        <span>Driver Tip (100% Driver)</span>
                        <span className="font-mono font-semibold tabular-nums">
                          +${liveQuote.tipAmount.toFixed(2)}
                        </span>
                      </div>
                    )}
                    {paymentMethod === 'card' ? (
                      <div className="flex justify-between text-slate-600">
                        <span>Credit Card/Debit Card Processing Fee (4.5%)</span>
                        <span className="font-mono tabular-nums">
                          +${liveQuote.cardProcessingFee.toFixed(2)}
                        </span>
                      </div>
                    ) : (
                      <div className="flex justify-between text-emerald-700 font-semibold">
                        <span>Credit Card/Debit Card Processing Fee (4.5% — Waived for Cash)</span>
                        <span className="font-mono tabular-nums">$0.00</span>
                      </div>
                    )}
                  </>
                )}
                <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-slate-900">
                  <span>Total Quoted Fare (Zero Surge)</span>
                  <span className="font-mono tabular-nums">${liveQuote.totalFare.toFixed(2)}</span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-xs text-slate-600 text-center">
                Enter your destination address or tap <span className="font-bold text-slate-800">CMH</span> or{' '}
                <span className="font-bold text-slate-800">CLE</span> above to calculate your instant zero-surge fare quote.
              </div>
            )}

            {/* Mandatory Child Seat Checkbox */}
            <label className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/70 p-3 text-xs font-semibold text-red-950 cursor-pointer">
              <input
                type="checkbox"
                checked={childSeatAck}
                onChange={(e) => setChildSeatAck(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-red-400 text-red-600"
              />
              <span>
                I accept these front-page terms and confirm that any passenger legally required to
                use a child car seat has one ready; otherwise if attempting to enter the vehicle
                without one, the driver will cancel upon arrival and charge a{' '}
                <strong>$50.00 flat fee</strong> (and unpaid cancellation fees immediately
                block my account &amp; pickup address).
              </span>
            </label>

            {bookingError && (
              <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {bookingError}
              </div>
            )}
            {bookingSuccess && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {bookingSuccess}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || isRiderBlocked || Boolean(matchingAddressBlock)}
              className="w-full min-h-[48px] rounded-xl bg-blue-700 px-6 py-3 text-sm font-extrabold text-white hover:bg-blue-800 disabled:bg-slate-400 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {submitting
                ? isScheduled
                  ? 'Scheduling Ride...'
                  : 'Submitting Ride Request...'
                : !hasDropoff
                  ? isScheduled
                    ? 'Enter Destination to Schedule Ride'
                    : 'Enter Destination to Request Ride'
                  : isGuestMode
                    ? isScheduled
                      ? `Schedule Guest Ride ($${liveQuote.totalFare.toFixed(2)} · Admin Confirm)`
                      : `Request Guest Ride ($${liveQuote.totalFare.toFixed(2)} · Admin Confirm)`
                    : isScheduled
                      ? `Schedule 24/7 Ride — $${liveQuote.totalFare.toFixed(2)}`
                      : `Request 24/7 Ride Now — $${liveQuote.totalFare.toFixed(2)}`}
            </button>
          </form>
        </div>

        {/* RIGHT COLUMN (5 cols): Live Map (Driver location shared ONLY once ride is accepted) + Online Drivers List */}
        <div
          className={
            phone.isPhone && phone.isLandscape
              ? 'col-span-5 space-y-3'
              : 'lg:col-span-5 space-y-4 lg:space-y-6'
          }
        >
          {(() => {
            const visibleDriversForRider = state.drivers.filter((d) => d.locationVisible === true);
            const hasAcceptedDriverLocation = visibleDriversForRider.length > 0;
            return (
              <div
                className={`rounded-2xl border border-slate-200 bg-white space-y-3 ${
                  phone.isPhone && phone.isLandscape ? 'p-3' : 'p-4'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-extrabold text-slate-900">
                    {hasAcceptedDriverLocation
                      ? 'Live Ride & Driver Location Map'
                      : 'Mansfield Route & Pickup Map'}
                  </h3>
                  <span className="text-xs text-slate-500">
                    {onlineDrivers.length} driver{onlineDrivers.length === 1 ? '' : 's'} online
                  </span>
                </div>

                {!hasAcceptedDriverLocation && (
                  <p className="text-[11px] font-medium text-slate-600">
                    Your driver&apos;s live location will appear here once a driver accepts your ride. Default maps:{' '}
                    <strong>{riderDefaultMapName} (Free · {riderOsName})</strong>.
                  </p>
                )}

                <LiveMap
                  drivers={visibleDriversForRider}
                  pickupPoint={hasPickup ? { ...pickupCoords, address: effectivePickupAddress } : null}
                  dropoffPoint={hasDropoff ? { ...dropoffCoords, address: dropoffAddress } : null}
                  originPoint={riderPhoneGps ? { lat: riderPhoneGps.lat, lng: riderPhoneGps.lng } : null}
                  selectedDriverId={selectedDriverId || selectedDriverObj?.userId || null}
                  onSelectDriver={(id) => setSelectedDriverId(id)}
                  navApp={riderOsNavApp}
                  heightClass={
                    phone.isPhone ? (phone.isLandscape ? 'h-[210px]' : 'h-[230px]') : 'h-[300px]'
                  }
                />

                {/* Online Drivers Selectable Directory (Driver location hidden until ride is accepted) */}
                <div className="space-y-2 pt-1">
                  <div className="text-xs font-bold text-slate-700">
                    Online Drivers — Tap to Request Specific Driver
                  </div>
                  {onlineDrivers.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No drivers currently online.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                      {onlineDrivers.map((d) => {
                        const canSeeDriverLoc = d.locationVisible === true;
                        const leg = canSeeDriverLoc
                          ? estimateLegMetrics(d.lat, d.lng, pickupCoords.lat, pickupCoords.lng)
                          : null;
                        const etaMin = leg
                          ? leg.minutes + (d.status === 'on_ride' ? 10 : 0)
                          : null;
                        const isPicked = selectedDriverId === d.userId;
                        const isPref = !isGuestMode && currentRider?.preferredDriverId === d.userId;

                        return (
                          <div
                            key={d.userId}
                            onClick={() => setSelectedDriverId(isPicked ? '' : d.userId)}
                            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition-colors cursor-pointer ${
                              isPicked ? 'bg-blue-50' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-bold text-slate-900">
                                <Car className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                                <span className="truncate">{d.name}</span>
                                {isPref && (
                                  <span className="text-[10px] font-bold text-blue-700">
                                    · Preferred
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {d.vehicleColor} {d.vehicleMake} {d.vehicleModel} · ★
                                {d.ratingAvg.toFixed(2)} ·{' '}
                                {d.status === 'available' ? 'Available Now' : 'In Ride (1 Queue Slot)'}
                              </div>
                            </div>
                            <div className="text-right shrink-0 space-y-1">
                              {canSeeDriverLoc && leg && etaMin !== null ? (
                                <>
                                  <div className="font-mono font-extrabold text-emerald-700 tabular-nums">
                                    ~{etaMin} min
                                  </div>
                                  <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                    {leg.miles.toFixed(1)} mi away
                                  </div>
                                  <a
                                    href={buildGoogleMapsLocationUrls(d.lat, d.lng, `24/7 Rides Driver: ${d.name}`).primaryUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-0.5 text-[10px] font-bold text-blue-700 hover:underline"
                                  >
                                    <MapPin className="h-2.5 w-2.5" />
                                    Live Pin
                                  </a>
                                </>
                              ) : (
                                <span className="text-[10px] font-semibold text-slate-500">
                                  {d.status === 'available' ? 'Online' : 'On Ride'}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Floating Supervisor Chat Icon (Admin phone numbers always masked) */}
      <button
        type="button"
        onClick={() => setShowLiveChat(true)}
        className="fixed safe-bottom-fab z-40 inline-flex items-center gap-2.5 rounded-full bg-blue-700 px-4 py-3 text-xs font-extrabold text-white shadow-lg shadow-blue-900/25 hover:bg-blue-800 active:scale-[0.98] transition-all cursor-pointer"
        aria-label="Supervisor Chat"
      >
        <MessageSquare className="h-4 w-4 shrink-0" />
        <span>Supervisor Chat</span>
      </button>

      {/* Supervisor Chat Modal */}
      {showLiveChat && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg shadow-2xl">
            <AdminChatPanel
              title="Supervisor Chat"
              onClose={() => setShowLiveChat(false)}
              messages={state.chatMessages}
              chatSessions={state.chatSessions}
              currentUserId={
                isGuestMode || !currentRider
                  ? activeRide?.isGuest
                    ? activeRide.riderId
                    : 'guest-session'
                  : currentRider.id
              }
              currentUserName={
                isGuestMode || !currentRider ? guestName || 'Guest Rider' : currentRider.name
              }
              currentUserRole="rider"
              initialThreadKey={
                isGuestMode
                  ? activeGuestThreadKey ||
                    (activeRide?.isGuest ? `guest-${activeRide.id}` : 'guest-session')
                  : undefined
              }
              activeRide={activeRide}
              onSendMessage={async (payload) => {
                const res = await fetch('/api/chat', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Unable to send message.');
                await onRefresh();
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
