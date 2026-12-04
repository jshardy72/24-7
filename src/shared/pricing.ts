import type { FareQuoteInput, FareQuoteResult } from './types';

export const DOWNTOWN_MANSFIELD = {
  name: 'Downtown Mansfield, Ohio, USA (30 N Diamond Street, Mansfield, Ohio 44902)',
  address: '30 N Diamond Street, Mansfield, Ohio 44902',
  lat: 40.7591,
  lng: -82.5122,
};

export const SERVICE_RADIUS_MILES = 30;
export const IN_ZONE_MILEAGE_RATE = 1.25; // Req 50: $1.25/mi inside 30-mile radius from Downtown Mansfield, Ohio, USA
export const OUT_ZONE_MILEAGE_RATE = 1.50; // Req 50: $1.50/mi outside 30-mile radius from Downtown Mansfield, Ohio, USA
export const TIME_RATE_PER_MIN = 0.50; // Req 1: $0.50/min
export const WAIT_RATE_PER_MIN = 0.75; // Req 27/33/41/43: $0.75/min after 5 free minutes
export const FREE_WAIT_MINUTES = 5;
export const BOOKING_FEE = 3.50; // $3.50 flat booking fee (100% Company)
export const CARD_PROCESSING_FEE_RATE = 0.045; // 4.5% Credit Card/Debit Card processing fee (100% Company)
export const CASH_PAYOUT_ATM_FEE = 5.00; // Req 41: $5.00 ATM fee deducted from credit when requesting cash
export const DRIVER_BASE_SPLIT = 0.70; // Req 18/50: 70% Driver
export const COMPANY_BASE_SPLIT = 0.30; // Req 18/50: 30% Company
export const DISCOUNT_RATE = 0.50; // 50% rate after 30 miles for Admin-verified Senior or Veteran accounts
export const SENIOR_VETERAN_FLAT_FARE = 10.00; // $10 flat charge for first 30 miles (100% goes to Driver)
export const SENIOR_VETERAN_FLAT_MILES = 30; // First 30 miles covered by $10 flat charge
export const SENIOR_VETERAN_AFTER_30_MULTIPLIER = 0.50; // 50% of per-mile & dropoff zone fee after 30 miles

export const DRIVER_IN_RANGE_CANCEL_FEE = 15.00; // Req 56: $15 no-show in-range (70% driver / 30% company)
export const NO_CHILD_SEAT_ARRIVAL_FEE = 50.00; // $50 flat fee when attempting to enter vehicle without a car seat after driver arrival (75% driver / 25% company)
export const DRIVER_OUT_RANGE_CANCEL_BASE = 50.00; // Req 60: $50 + pickup fee (90% driver / 10% company)
export const DRIVER_OUT_RANGE_VIP_CANCEL_FEE = 25.00; // VIP out-of-range no-show: $25.00 flat (100% driver / $0 company)
export const RIDER_EARLY_CANCEL_FEE = 7.50; // $7.50 if rider cancels within 5 min after acceptance before arrival (70% driver / 30% company)
export const RIDER_LATE_CANCEL_FEE = 10.00; // Req 56: $10 if rider cancels >5 min after acceptance before arrival (70% driver / 30% company)

export const COMPANY_CONTACT_PHONE = '863-614-3476';
export const HIDDEN_ADMIN_CHAT_RELAY = '863-614-3476';
export const JACK_HARDY_PHONE = '614-512-4390';
export const REQUESTED_DRIVER_RESPONSE_WINDOW_MINUTES = 30;
export const SUPERVISOR_VET_SR_DRIVER_IDS = ['admin-1', 'admin-2'] as const;

export function isSupervisorVetSrDriver(driverId?: string | null, phone?: string | null): boolean {
  if (driverId === 'admin-1' || driverId === 'admin-2') return true;
  if (phone) {
    const digits = phone.replace(/\D/g, '').slice(-10);
    if (digits === '6145124390' || digits === '8636143476') return true;
  }
  return false;
}

export function isDriverRegularQueueEligible(driver?: {
  userId?: string | null;
  phone?: string | null;
  regularRidesApproved?: boolean | number | null;
  vipOnly?: boolean | number | null;
} | null): boolean {
  if (!driver) return false;
  // Drivers marked "VIP Only" NEVER receive regular rides — ONLY VIP rides
  if (Boolean(driver.vipOnly)) return false;
  if (isSupervisorVetSrDriver(driver.userId, driver.phone)) return true;
  if (driver.regularRidesApproved === undefined || driver.regularRidesApproved === null) {
    return true;
  }
  return Boolean(driver.regularRidesApproved);
}

export function isDriverVipQueueEligible(driver?: {
  userId?: string | null;
  phone?: string | null;
  regularRidesApproved?: boolean | number | null;
  vipRidesApproved?: boolean | number | null;
  vipOnly?: boolean | number | null;
  vetSrApproved?: boolean | number | null;
} | null): boolean {
  if (!driver) return false;
  // Drivers marked "VIP Only" are ALWAYS eligible for VIP rides (and ONLY VIP rides)
  if (Boolean(driver.vipOnly)) return true;
  // Jack Hardy (6145124390) and Mandi Bonnette (8636143476) are ALWAYS automatically eligible for VIP rides
  if (isSupervisorVetSrDriver(driver.userId, driver.phone)) return true;
  // All other drivers MUST have BOTH Driver (regular) AND VIP Rides checked in Driver Onboarding
  const hasDriverCheck = isDriverRegularQueueEligible(driver);
  const hasVipCheck = Boolean(driver.vipRidesApproved ?? driver.vetSrApproved);
  return hasDriverCheck && hasVipCheck;
}

export function isDriverVetSrEligible(driver?: {
  userId?: string | null;
  phone?: string | null;
  regularRidesApproved?: boolean | number | null;
  vipRidesApproved?: boolean | number | null;
  vipOnly?: boolean | number | null;
  vetSrApproved?: boolean | number | null;
} | null): boolean {
  return isDriverVipQueueEligible(driver);
}

export function isVipRideRecord(ride?: {
  isVipRide?: boolean | number | null;
  discountType?: string | null;
} | null): boolean {
  if (!ride) return false;
  return (
    Boolean(ride.isVipRide) ||
    ride.discountType === 'vip' ||
    ride.discountType === 'senior' ||
    ride.discountType === 'military'
  );
}

export function canDriverReceiveRide(
  driver: {
    userId?: string | null;
    phone?: string | null;
    regularRidesApproved?: boolean | number | null;
    vipRidesApproved?: boolean | number | null;
    vipOnly?: boolean | number | null;
    vetSrApproved?: boolean | number | null;
  } | null | undefined,
  ride: {
    isVipRide?: boolean | number | null;
    discountType?: string | null;
  } | null | undefined
): boolean {
  if (!driver || !ride) return false;
  if (isVipRideRecord(ride)) {
    return isDriverVipQueueEligible(driver);
  }
  return isDriverRegularQueueEligible(driver);
}

export const AIRPORT_FEE_MAX_DRIVE_MINUTES = 90;

export interface AirportPreset {
  code: 'CMH' | 'CLE';
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
}

/**
 * The ONLY presets allowed on the Rider App main screen (Apple & Android):
 * John Glenn Columbus International Airport (CMH) and Cleveland Hopkins International Airport (CLE).
 */
export const AIRPORT_PRESETS: readonly AirportPreset[] = [
  {
    code: 'CMH',
    name: 'John Glenn Columbus Intl Airport',
    city: 'Columbus, OH',
    address: '4600 International Gateway, Columbus, OH 43219',
    lat: 39.9980,
    lng: -82.8919,
  },
  {
    code: 'CLE',
    name: 'Cleveland Hopkins Intl Airport',
    city: 'Cleveland, OH',
    address: '5300 Riverside Dr, Cleveland, OH 44135',
    lat: 41.4117,
    lng: -81.8498,
  },
];

export interface PresetLocation {
  label: string;
  address: string;
  lat: number;
  lng: number;
  category: 'mansfield' | 'regional' | 'out_of_zone';
}

export const PRESET_LOCATIONS: PresetLocation[] = [
  {
    label: 'Downtown Mansfield, Ohio',
    address: '30 N Diamond Street, Mansfield, Ohio 44902',
    lat: 40.7591,
    lng: -82.5122,
    category: 'mansfield',
  },
  {
    label: 'OhioHealth Mansfield Hospital',
    address: '335 Glessner Ave, Mansfield, OH 44903',
    lat: 40.7486,
    lng: -82.5236,
    category: 'mansfield',
  },
  {
    label: 'Mansfield Lahm Regional Airport',
    address: '2000 Harrington Memorial Rd, Mansfield, OH 44903',
    lat: 40.8214,
    lng: -82.5166,
    category: 'mansfield',
  },
  {
    label: 'Ontario Richland Mall',
    address: '2209 Richland Mall, Ontario, OH 44906',
    lat: 40.7668,
    lng: -82.5762,
    category: 'mansfield',
  },
  {
    label: 'Ohio State Reformatory',
    address: '100 Reformatory Rd, Mansfield, OH 44905',
    lat: 40.7839,
    lng: -82.5025,
    category: 'mansfield',
  },
  {
    label: 'Ashland University (In 30mi)',
    address: '401 College Ave, Ashland, OH 44805',
    lat: 40.8617,
    lng: -82.3237,
    category: 'regional',
  },
  {
    label: 'Shelby, OH (In 30mi)',
    address: '43 W Main St, Shelby, OH 44875',
    lat: 40.8814,
    lng: -82.6618,
    category: 'regional',
  },
  {
    label: 'Medina, OH (Out of 30mi — Ex. 2)',
    address: '132 N Elmwood Ave, Medina, OH 44256',
    lat: 41.1384,
    lng: -81.8638,
    category: 'out_of_zone',
  },
  {
    label: 'Columbus Airport — CMH (Out of 30mi)',
    address: '4600 International Gateway, Columbus, OH 43219',
    lat: 39.9980,
    lng: -82.8919,
    category: 'out_of_zone',
  },
  {
    label: 'Mentor, OH (Out of 30mi — Ex. 1)',
    address: '8500 Civic Center Blvd, Mentor, OH 44060',
    lat: 41.6662,
    lng: -81.3396,
    category: 'out_of_zone',
  },
  {
    label: 'Lakewood, OH (Out of 30mi — Ex. 1)',
    address: '12650 Detroit Ave, Lakewood, OH 44107',
    lat: 41.4820,
    lng: -81.7982,
    category: 'out_of_zone',
  },
  {
    label: 'Cleveland Hopkins Airport — CLE (Ex. 3)',
    address: '5300 Riverside Dr, Cleveland, OH 44135',
    lat: 41.4117,
    lng: -81.8498,
    category: 'out_of_zone',
  },
  {
    label: 'Dayton, OH Downtown (Ex. 3)',
    address: '101 W Third St, Dayton, OH 45402',
    lat: 39.7589,
    lng: -84.1916,
    category: 'out_of_zone',
  },
];

export function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

/**
 * Authoritative Daily Driver Payout & Total Board Formula:
 *   Credit Cards + Tips - Cash = Net
 * - Negative (< 0): Cash owed to Admins
 * - Positive (> 0): Owed to Driver for Admin payout
 */
export function calculateDriverDailyNet(
  creditCards: number,
  tips: number,
  cash: number
): number {
  return round2(Number(creditCards || 0) + Number(tips || 0) - Number(cash || 0));
}

export function normalizeAddress(address: string): string {
  return address
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ');
}

export function haversineMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 3958.8;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Regional Ohio & US ZIP-code centroids used alongside street address matching
 * whenever live Google Maps Geocoding is unavailable or offline.
 */
export const ZIP_CODE_CENTROIDS: Record<string, { lat: number; lng: number; city: string; state: string }> = {
  '44901': { lat: 40.7591, lng: -82.5122, city: 'Mansfield', state: 'OH' },
  '44902': { lat: 40.7591, lng: -82.5122, city: 'Mansfield', state: 'OH' },
  '44903': { lat: 40.7939, lng: -82.5162, city: 'Mansfield', state: 'OH' },
  '44904': { lat: 40.6806, lng: -82.5819, city: 'Lexington', state: 'OH' },
  '44905': { lat: 40.7772, lng: -82.4648, city: 'Mansfield', state: 'OH' },
  '44906': { lat: 40.7646, lng: -82.5877, city: 'Ontario', state: 'OH' },
  '44907': { lat: 40.7351, lng: -82.5293, city: 'Mansfield', state: 'OH' },
  '44813': { lat: 40.6203, lng: -82.5110, city: 'Bellville', state: 'OH' },
  '44822': { lat: 40.5887, lng: -82.4249, city: 'Butler', state: 'OH' },
  '44843': { lat: 40.7031, lng: -82.4193, city: 'Lucas', state: 'OH' },
  '44864': { lat: 40.6584, lng: -82.3118, city: 'Perrysville', state: 'OH' },
  '44875': { lat: 40.8814, lng: -82.6618, city: 'Shelby', state: 'OH' },
  '44865': { lat: 40.9942, lng: -82.6671, city: 'Plymouth', state: 'OH' },
  '44805': { lat: 40.8687, lng: -82.3182, city: 'Ashland', state: 'OH' },
  '44842': { lat: 40.6348, lng: -82.2335, city: 'Loudonville', state: 'OH' },
  '44827': { lat: 40.7848, lng: -82.7357, city: 'Crestline', state: 'OH' },
  '44833': { lat: 40.7337, lng: -82.7899, city: 'Galion', state: 'OH' },
  '44820': { lat: 40.8084, lng: -82.9755, city: 'Bucyrus', state: 'OH' },
  '43338': { lat: 40.5489, lng: -82.8288, city: 'Mount Gilead', state: 'OH' },
  '43050': { lat: 40.3934, lng: -82.4857, city: 'Mount Vernon', state: 'OH' },
  '43019': { lat: 40.4809, lng: -82.5416, city: 'Fredericktown', state: 'OH' },
  '44691': { lat: 40.8051, lng: -81.9351, city: 'Wooster', state: 'OH' },
  '44256': { lat: 41.1384, lng: -81.8638, city: 'Medina', state: 'OH' },
  '43219': { lat: 39.9980, lng: -82.8919, city: 'Columbus', state: 'OH' },
  '43215': { lat: 39.9612, lng: -82.9988, city: 'Columbus', state: 'OH' },
  '44135': { lat: 41.4117, lng: -81.8498, city: 'Cleveland', state: 'OH' },
  '44114': { lat: 41.5055, lng: -81.6813, city: 'Cleveland', state: 'OH' },
  '44107': { lat: 41.4820, lng: -81.7982, city: 'Lakewood', state: 'OH' },
  '44060': { lat: 41.6662, lng: -81.3396, city: 'Mentor', state: 'OH' },
  '44308': { lat: 41.0814, lng: -81.5190, city: 'Akron', state: 'OH' },
  '44702': { lat: 40.7989, lng: -81.3784, city: 'Canton', state: 'OH' },
  '45402': { lat: 39.7589, lng: -84.1916, city: 'Dayton', state: 'OH' },
  '43604': { lat: 41.6528, lng: -83.5379, city: 'Toledo', state: 'OH' },
  '45202': { lat: 39.1031, lng: -84.5120, city: 'Cincinnati', state: 'OH' },
};

export function extractZipCode(address: string): string {
  const match = String(address || '').match(/\b(\d{5})(?:-\d{4})?\b/);
  return match ? match[1] : '';
}

export function combineStreetAndZip(street: string, zip: string): string {
  const cleanStreet = String(street || '').trim();
  const cleanZip = String(zip || '').replace(/[^\d-]/g, '').slice(0, 10).trim();
  if (!cleanStreet) return cleanZip;
  if (!cleanZip) return cleanStreet;
  if (cleanStreet.includes(cleanZip.slice(0, 5))) return cleanStreet;
  return `${cleanStreet}, ${cleanZip}`;
}

/**
 * Deterministic coordinate geocoder for manually typed addresses when Google Geocoding
 * is unavailable or offline. Recognizes 5-digit ZIP codes, Ohio cities/presets, and hashes
 * custom street numbers cleanly within the matching ZIP or Mansfield metro grid.
 */
export function resolveAddressCoordinates(address: string): {
  lat: number;
  lng: number;
} {
  const lower = address.toLowerCase().trim();
  for (const preset of PRESET_LOCATIONS) {
    if (
      lower === preset.address.toLowerCase() ||
      lower.includes(preset.label.toLowerCase().split('(')[0].trim())
    ) {
      return { lat: preset.lat, lng: preset.lng };
    }
  }
  if (lower.includes('30 n diamond') || lower.includes('diamond street') || lower.includes('diamond st')) {
    return { lat: DOWNTOWN_MANSFIELD.lat, lng: DOWNTOWN_MANSFIELD.lng };
  }

  // Deterministic micro-offset derived from street string so distinct houses in the same ZIP resolve distinctly
  let hash = 0;
  for (let i = 0; i < lower.length; i++) {
    hash = (hash * 31 + lower.charCodeAt(i)) % 10000;
  }
  const smallLatOffset = ((hash % 100) / 100 - 0.5) * 0.022;
  const smallLngOffset = (Math.floor(hash / 100) / 100 - 0.5) * 0.028;

  // 1. Check 5-digit ZIP code centroid first
  const zip = extractZipCode(address);
  if (zip && ZIP_CODE_CENTROIDS[zip]) {
    const base = ZIP_CODE_CENTROIDS[zip];
    return {
      lat: Number((base.lat + smallLatOffset).toFixed(6)),
      lng: Number((base.lng + smallLngOffset).toFixed(6)),
    };
  }

  if (lower.includes('mentor')) return { lat: 41.6662, lng: -81.3396 };
  if (lower.includes('lakewood')) return { lat: 41.4820, lng: -81.7982 };
  if (lower.includes('medina')) return { lat: 41.1384, lng: -81.8638 };
  if (lower.includes('cleveland') || lower.includes('cle')) {
    return { lat: 41.4117, lng: -81.8498 };
  }
  if (lower.includes('dayton')) return { lat: 39.7589, lng: -84.1916 };
  if (lower.includes('columbus') || lower.includes('cmh')) {
    return { lat: 39.9980, lng: -82.8919 };
  }
  if (lower.includes('akron')) return { lat: 41.0814, lng: -81.5190 };
  if (lower.includes('canton')) return { lat: 40.7989, lng: -81.3784 };
  if (lower.includes('wooster')) return { lat: 40.8051, lng: -81.9351 };
  if (lower.includes('ashland')) return { lat: 40.8617, lng: -82.3237 };
  if (lower.includes('shelby')) return { lat: 40.8814, lng: -82.6618 };
  if (lower.includes('lexington')) return { lat: 40.6789, lng: -82.5841 };
  if (lower.includes('ontario')) return { lat: 40.7595, lng: -82.5902 };
  if (lower.includes('galion')) return { lat: 40.7337, lng: -82.7899 };
  if (lower.includes('bucyrus')) return { lat: 40.8084, lng: -82.9755 };
  if (lower.includes('bellville')) return { lat: 40.6203, lng: -82.5110 };
  if (lower.includes('mount vernon') || lower.includes('mt vernon')) {
    return { lat: 40.3934, lng: -82.4857 };
  }

  // Deterministic offset inside Mansfield, OH for manually typed local street addresses
  const latOffset = ((hash % 100) / 100 - 0.5) * 0.08;
  const lngOffset = (Math.floor(hash / 100) / 100 - 0.5) * 0.1;
  return {
    lat: Number((DOWNTOWN_MANSFIELD.lat + latOffset).toFixed(6)),
    lng: Number((DOWNTOWN_MANSFIELD.lng + lngOffset).toFixed(6)),
  };
}

/**
 * Estimates road miles & traffic-adjusted minutes between two points.
 */
export function estimateLegMetrics(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): { miles: number; minutes: number } {
  const straight = haversineMiles(lat1, lng1, lat2, lng2);
  const miles = Math.max(0.8, round2(straight * 1.22));
  // Local streets avg ~27mph; regional roads ~38–48mph; Ohio interstate >30mi avg ~60mph
  const avgSpeedMph = miles > 30 ? 60 : miles > 15 ? 48 : miles > 8 ? 38 : 27;
  const trafficFactor = miles > 30 ? 1.08 : 1.12; // Normal daytime Mansfield/Ohio traffic
  const minutes = Math.max(4, Math.round((miles / avgSpeedMph) * 60 * trafficFactor));
  return { miles, minutes };
}

/**
 * Splits a leg's estimated road miles into miles inside vs. outside the 30-mile
 * radius from Downtown Mansfield, plus tracks which miles fall after cumulative
 * trip mile 30 (for VIP / Senior / Veteran over-30 pricing).
 */
function sampleLegZoneMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  legMiles: number,
  cumulativeMilesBeforeLeg: number
): {
  inZoneMiles: number;
  outZoneMiles: number;
  extraInZoneOver30: number;
  extraOutZoneOver30: number;
} {
  const STEPS = 200;
  const stepMiles = legMiles / STEPS;
  let inZoneMiles = 0;
  let outZoneMiles = 0;
  let extraInZoneOver30 = 0;
  let extraOutZoneOver30 = 0;

  for (let s = 0; s < STEPS; s++) {
    const t = (s + 0.5) / STEPS;
    const lat = lat1 + (lat2 - lat1) * t;
    const lng = lng1 + (lng2 - lng1) * t;
    const distFromCenter = haversineMiles(
      DOWNTOWN_MANSFIELD.lat,
      DOWNTOWN_MANSFIELD.lng,
      lat,
      lng
    );
    const isInside = distFromCenter <= SERVICE_RADIUS_MILES;
    if (isInside) {
      inZoneMiles += stepMiles;
    } else {
      outZoneMiles += stepMiles;
    }

    const segStart = cumulativeMilesBeforeLeg + s * stepMiles;
    const segEnd = segStart + stepMiles;
    if (segEnd > SENIOR_VETERAN_FLAT_MILES) {
      const overMiles = segEnd - Math.max(segStart, SENIOR_VETERAN_FLAT_MILES);
      if (isInside) {
        extraInZoneOver30 += overMiles;
      } else {
        extraOutZoneOver30 += overMiles;
      }
    }
  }

  return {
    inZoneMiles,
    outZoneMiles,
    extraInZoneOver30,
    extraOutZoneOver30,
  };
}

/**
 * Exact 24/7 Rides Fare & Split Calculator:
 * - Zero surge pricing.
 * - Mileage: $1.25/mi for miles inside the 30-mi radius of Downtown Mansfield,
 *   $1.50/mi ONLY for miles outside the 30-mi radius of Downtown Mansfield.
 * - Time: $0.50/min.
 * - Driver pickup distance charge ONLY if driver is >15 minutes away.
 * - Out-of-zone flat fees (100% to Driver; 50% off for VIP):
 *     * Pickup IN 30mi, Dropoff OUT 30mi => $25 (VIP: $12.50)
 *     * Pickup OUT 30mi, Dropoff IN 30mi => $25 (VIP: $12.50)
 *     * Pickup OUT 30mi, Dropoff OUT 30mi =>
 *         - Trip >55 mi => $50 ($25 pickup + $25 dropoff; VIP: $25.00)
 *         - Trip <=55 mi => $35 flat drive fee (VIP: $17.50)
 * - Booking Fee: $3.50 (100% Company; $0 for VIP).
 * - Wait Time: $0.75/min after 5 free minutes (70% Driver / 30% Company; 100% Driver for VIP).
 * - VIP / Senior / Veteran: $10 flat first 30 mi, then 50% of applicable per-mile rate
 *   ($0.625/mi in-zone, $0.75/mi out-of-zone), 100% paid to Driver (including 100% of cash transactions).
 * - Tip: 15%, 20%, 25%, or Custom (100% Driver).
 * - Credit Card/Debit Card processing fee: 4.5% (100% paid to Company; $0 on cash & VIP).
 */
export function calculateRideQuote(input: FareQuoteInput): FareQuoteResult {
  const pickupDist = round2(
    haversineMiles(
      DOWNTOWN_MANSFIELD.lat,
      DOWNTOWN_MANSFIELD.lng,
      input.pickupLat,
      input.pickupLng
    )
  );
  const dropoffDist = round2(
    haversineMiles(
      DOWNTOWN_MANSFIELD.lat,
      DOWNTOWN_MANSFIELD.lng,
      input.dropoffLat,
      input.dropoffLng
    )
  );

  const isPickupOutOfRange = pickupDist > SERVICE_RADIUS_MILES;
  const isDropoffOutOfRange = dropoffDist > SERVICE_RADIUS_MILES;

  // Compute multi-stop trip total distance, in-zone vs. out-of-zone mileage, & duration
  const waypoints = [
    { lat: input.pickupLat, lng: input.pickupLng },
    ...(input.stops || []),
    { lat: input.dropoffLat, lng: input.dropoffLng },
  ];

  let distanceMiles = 0;
  let durationMinutes = 0;
  let rawInZoneMiles = 0;
  let rawOutZoneMiles = 0;
  let rawExtraInZoneOver30 = 0;
  let rawExtraOutZoneOver30 = 0;

  for (let i = 0; i < waypoints.length - 1; i++) {
    const leg = estimateLegMetrics(
      waypoints[i].lat,
      waypoints[i].lng,
      waypoints[i + 1].lat,
      waypoints[i + 1].lng
    );
    const zoneSplit = sampleLegZoneMiles(
      waypoints[i].lat,
      waypoints[i].lng,
      waypoints[i + 1].lat,
      waypoints[i + 1].lng,
      leg.miles,
      distanceMiles
    );
    rawInZoneMiles += zoneSplit.inZoneMiles;
    rawOutZoneMiles += zoneSplit.outZoneMiles;
    rawExtraInZoneOver30 += zoneSplit.extraInZoneOver30;
    rawExtraOutZoneOver30 += zoneSplit.extraOutZoneOver30;
    distanceMiles += leg.miles;
    durationMinutes += leg.minutes;
  }

  distanceMiles = round2(distanceMiles);
  const inZoneMiles = round2(Math.min(distanceMiles, rawInZoneMiles));
  const outZoneMiles = round2(Math.max(0, distanceMiles - inZoneMiles));

  const inZoneMileageFee = round2(inZoneMiles * IN_ZONE_MILEAGE_RATE);
  const outZoneMileageFee = round2(outZoneMiles * OUT_ZONE_MILEAGE_RATE);
  const baseMileageFee = round2(inZoneMileageFee + outZoneMileageFee);

  const mileageRatePerMile =
    outZoneMiles === 0
      ? IN_ZONE_MILEAGE_RATE
      : inZoneMiles === 0
        ? OUT_ZONE_MILEAGE_RATE
        : distanceMiles > 0
          ? round2(baseMileageFee / distanceMiles)
          : IN_ZONE_MILEAGE_RATE;

  const baseTimeFee = round2(durationMinutes * TIME_RATE_PER_MIN);

  // Req 3: Pickup time/mileage ONLY for drivers > 15 minutes away
  const driverPickupMin = input.driverPickupMinutes ?? 0;
  const driverPickupMiles = input.driverPickupMiles ?? 0;
  const pickupMileageRate = isPickupOutOfRange
    ? OUT_ZONE_MILEAGE_RATE
    : IN_ZONE_MILEAGE_RATE;
  let pickupDistanceFee = 0;
  if (driverPickupMin > 15) {
    const billableMin = driverPickupMin - 15;
    const billableMiles = Math.max(0, driverPickupMiles - 7);
    pickupDistanceFee = round2(
      billableMin * TIME_RATE_PER_MIN + billableMiles * pickupMileageRate
    );
  }

  // Out-of-zone flat fees (100% to Driver)
  let outOfRangeFee = 0;
  let outOfRangeLabel: string | null = null;
  if (!isPickupOutOfRange && isDropoffOutOfRange) {
    outOfRangeFee = 25.0;
    outOfRangeLabel = 'Destination Outside 30-Mi Pickup Zone Fee ($25 — 100% Driver)';
  } else if (isPickupOutOfRange && !isDropoffOutOfRange) {
    outOfRangeFee = 25.0;
    outOfRangeLabel = 'Outside 30-Mi Pickup Zone Fee ($25 — 100% Driver)';
  } else if (isPickupOutOfRange && isDropoffOutOfRange) {
    if (distanceMiles > 55) {
      outOfRangeFee = 50.0;
      outOfRangeLabel =
        'Two-Zone Out-of-Area Fee: $25 Pickup + $25 Dropoff ($50 — 100% Driver)';
    } else {
      outOfRangeFee = 35.0;
      outOfRangeLabel =
        'Outside-Zone Origin & Destination Drive Fee ($35 — 100% Driver)';
    }
  }

  const waitMinutes = Math.max(0, input.waitMinutes ?? 0);
  const waitFee = round2(waitMinutes * WAIT_RATE_PER_MIN);

  // Admin-marked VIP / Senior / Veteran pricing (charity & community program):
  // - $10.00 flat for first 30 miles
  // - After 30 miles: 50% of per-mile rate ($0.625/mi inside 30-mi radius, $0.75/mi outside 30-mi radius)
  //   and 50% of out-of-zone flat fee ($12.50 / $17.50 / $25.00)
  // - Zero time charges ($0.00)
  // - Zero booking / platform setup fees ($0.00 — assumed by Company as charity & community contribution)
  // - Zero credit card processing fees ($0.00 — assumed by Company as charity & community contribution)
  // - ALL VIP RIDES ARE 100% PAID TO DRIVER (including 100% of cash transactions; companyShare = $0.00)
  const discountType: 'senior' | 'military' | 'vip' | null = input.isVip
    ? 'vip'
    : input.militaryDiscount
      ? 'military'
      : input.seniorDiscount
        ? 'senior'
        : null;

  if (discountType) {
    // Compute standard comparable pre-tip total (including standard booking & card processing fees) to show exact savings
    const standardBase = round2(baseMileageFee + baseTimeFee + pickupDistanceFee + waitFee);
    const standardPreCard = round2(standardBase + BOOKING_FEE + outOfRangeFee);
    const standardCardFee =
      input.paymentMethod === 'card' ? round2(standardPreCard * CARD_PROCESSING_FEE_RATE) : 0;
    const standardTotalBeforeTip = round2(standardPreCard + standardCardFee);

    const flatFirst30Fee = SENIOR_VETERAN_FLAT_FARE;
    const extraMilesOver30 = round2(Math.max(0, distanceMiles - SENIOR_VETERAN_FLAT_MILES));
    const extraInZoneMilesOver30 = round2(
      Math.min(extraMilesOver30, rawExtraInZoneOver30)
    );
    const extraOutZoneMilesOver30 = round2(
      Math.max(0, extraMilesOver30 - extraInZoneMilesOver30)
    );
    const extraMileageFee = round2(
      extraInZoneMilesOver30 * (IN_ZONE_MILEAGE_RATE * SENIOR_VETERAN_AFTER_30_MULTIPLIER) +
        extraOutZoneMilesOver30 * (OUT_ZONE_MILEAGE_RATE * SENIOR_VETERAN_AFTER_30_MULTIPLIER)
    );
    const extraMileageRatePerMile =
      extraMilesOver30 > 0
        ? extraOutZoneMilesOver30 === 0
          ? IN_ZONE_MILEAGE_RATE * SENIOR_VETERAN_AFTER_30_MULTIPLIER
          : extraInZoneMilesOver30 === 0
            ? OUT_ZONE_MILEAGE_RATE * SENIOR_VETERAN_AFTER_30_MULTIPLIER
            : Number((extraMileageFee / extraMilesOver30).toFixed(3))
        : (isPickupOutOfRange || isDropoffOutOfRange
            ? OUT_ZONE_MILEAGE_RATE
            : IN_ZONE_MILEAGE_RATE) * SENIOR_VETERAN_AFTER_30_MULTIPLIER;

    const discountedOutOfRangeFee =
      outOfRangeFee > 0 ? round2(outOfRangeFee * SENIOR_VETERAN_AFTER_30_MULTIPLIER) : 0;
    const discountedOutOfRangeLabel =
      discountedOutOfRangeFee > 0 && outOfRangeLabel
        ? `${outOfRangeLabel.replace(/\(\$\d+[^)]*\)/, '').trim()} (50% VIP Rate — $${discountedOutOfRangeFee.toFixed(2)}, 100% Driver)`
        : null;

    const svBookingFee = 0; // Company assumes $3.50 booking fee for charity & community
    const svTimeFee = 0; // Zero time charges
    const svPickupDistanceFee = 0; // Zero time/pickup charges
    const svCardProcessingFee = 0; // Company assumes 4.5% card processing fee for charity & community

    const subtotalBeforeCardFeeAndTip = round2(
      flatFirst30Fee + extraMileageFee + waitFee + discountedOutOfRangeFee
    );

    // Optional driver tip (100% to Driver)
    let tipAmount = 0;
    if (typeof input.customTipAmount === 'number' && input.customTipAmount > 0) {
      tipAmount = round2(input.customTipAmount);
    } else if (input.tipPercent && input.tipPercent > 0) {
      tipAmount = round2((subtotalBeforeCardFeeAndTip * input.tipPercent) / 100);
    }

    const totalFare = round2(subtotalBeforeCardFeeAndTip + tipAmount);

    // Revenue split for ALL VIP rides:
    // - 100% of ENTIRE fare (base, >30 mi, wait, out-of-zone, tip, & 100% of cash transactions) goes to Driver
    // - $0.00 company share; Company assumes all booking ($3.50) & credit card processing fees for charity & community
    const assumedCardProcessingFee =
      input.paymentMethod === 'card' ? round2(totalFare * CARD_PROCESSING_FEE_RATE) : 0;
    const companyAssumedCharityFees = round2(BOOKING_FEE + assumedCardProcessingFee);
    const driverShare = totalFare;
    const companyShare = 0;
    const discountAmount = round2(Math.max(0, standardTotalBeforeTip - subtotalBeforeCardFeeAndTip));

    return {
      distanceMiles,
      durationMinutes,
      pickupDistanceFromMansfield: pickupDist,
      dropoffDistanceFromMansfield: dropoffDist,
      isPickupOutOfRange,
      isDropoffOutOfRange,
      mileageRatePerMile: extraMileageRatePerMile,
      inZoneMiles,
      outZoneMiles,
      inZoneMileageFee,
      outZoneMileageFee,
      baseMileageFee: round2(flatFirst30Fee + extraMileageFee),
      baseTimeFee: svTimeFee,
      pickupDistanceFee: svPickupDistanceFee,
      outOfRangeFee: discountedOutOfRangeFee,
      outOfRangeLabel: discountedOutOfRangeLabel,
      bookingFee: svBookingFee,
      waitFee,
      discountType,
      discountAmount,
      isSeniorOrVeteranFare: true,
      isSupervisorVetSrFullPayout: true,
      isVipFullDriverPayout: true,
      companyAssumedCharityFees,
      flatFirst30Fee,
      extraMilesOver30,
      extraInZoneMilesOver30,
      extraOutZoneMilesOver30,
      extraMileageRatePerMile,
      extraMileageFee,
      subtotalBeforeCardFeeAndTip,
      cardProcessingFee: svCardProcessingFee,
      tipAmount,
      totalFare,
      driverShare,
      companyShare,
    };
  }

  // Standard (non-Senior / non-Veteran) pricing
  const netBaseFare = round2(baseMileageFee + baseTimeFee + pickupDistanceFee + waitFee);

  const subtotalBeforeCardFeeAndTip = round2(
    netBaseFare + BOOKING_FEE + outOfRangeFee
  );

  // Tip calculation (100% to Driver)
  let tipAmount = 0;
  if (typeof input.customTipAmount === 'number' && input.customTipAmount > 0) {
    tipAmount = round2(input.customTipAmount);
  } else if (input.tipPercent && input.tipPercent > 0) {
    tipAmount = round2((subtotalBeforeCardFeeAndTip * input.tipPercent) / 100);
  }

  // Credit Card/Debit Card 4.5% processing fee included in quote for card rides (100% paid to Company)
  const cardProcessingFee =
    input.paymentMethod === 'card'
      ? round2((subtotalBeforeCardFeeAndTip + tipAmount) * CARD_PROCESSING_FEE_RATE)
      : 0;

  const totalFare = round2(
    subtotalBeforeCardFeeAndTip + tipAmount + cardProcessingFee
  );

  // Revenue split:
  // Driver: 70% of netBaseFare + 100% outOfRangeFee + 100% tip
  // Company: 30% of netBaseFare + 100% bookingFee ($3.50) + 100% card processing fee (4.5%)
  const driverShare = round2(
    netBaseFare * DRIVER_BASE_SPLIT + outOfRangeFee + tipAmount
  );
  const companyShare = round2(
    netBaseFare * COMPANY_BASE_SPLIT + BOOKING_FEE + cardProcessingFee
  );

  return {
    distanceMiles,
    durationMinutes,
    pickupDistanceFromMansfield: pickupDist,
    dropoffDistanceFromMansfield: dropoffDist,
    isPickupOutOfRange,
    isDropoffOutOfRange,
    mileageRatePerMile,
    inZoneMiles,
    outZoneMiles,
    inZoneMileageFee,
    outZoneMileageFee,
    baseMileageFee,
    baseTimeFee,
    pickupDistanceFee,
    outOfRangeFee,
    outOfRangeLabel,
    bookingFee: BOOKING_FEE,
    waitFee,
    discountType: null,
    discountAmount: 0,
    isSeniorOrVeteranFare: false,
    subtotalBeforeCardFeeAndTip,
    cardProcessingFee,
    tipAmount,
    totalFare,
    driverShare,
    companyShare,
  };
}

/**
 * Cancellation Fee Calculator
 */
export function calculateCancellationFee(params: {
  cancelledBy: 'driver' | 'rider';
  reason: 'no_child_seat' | 'no_show' | 'rider_cancelled';
  hasArrived: boolean;
  hasAccepted?: boolean;
  minutesSinceAccepted: number;
  isPickupOutOfRange: boolean;
  outOfRangePickupFee: number;
  estimatedTotalFare: number;
  childrenWithoutSeat?: number;
  isVipRide?: boolean;
}): {
  cancelFee: number;
  driverShare: number;
  companyShare: number;
  splitLabel: string;
} {
  const isVip = Boolean(params.isVipRide);
  const splitFor = (total: number, drvPct: number, regularLabel: string) => {
    if (isVip) {
      return {
        cancelFee: total,
        driverShare: total,
        companyShare: 0,
        splitLabel: `${regularLabel.split('·')[0].trim()} · VIP 100% Driver / $0 Company`,
      };
    }
    const driverShare = round2(total * drvPct);
    const companyShare = round2(total - driverShare);
    return {
      cancelFee: total,
      driverShare,
      companyShare,
      splitLabel: regularLabel,
    };
  };

  if (params.cancelledBy === 'driver') {
    // Child Car Seat Requirement after driver has arrived => $50.00 flat fee
    if (params.reason === 'no_child_seat' && params.hasArrived) {
      const total = round2(NO_CHILD_SEAT_ARRIVAL_FEE);
      return splitFor(
        total,
        0.75,
        `Attempted to Enter Vehicle Without Car Seat ($${total.toFixed(2)} Flat Fee · 75% Driver / 25% Company)`
      );
    }
    // Driver cancel after arrival: No Show
    if (params.isPickupOutOfRange) {
      if (isVip) {
        // VIP out-of-range no-show: $25.00 flat (100% Driver / $0 Company)
        return {
          cancelFee: DRIVER_OUT_RANGE_VIP_CANCEL_FEE,
          driverShare: DRIVER_OUT_RANGE_VIP_CANCEL_FEE,
          companyShare: 0,
          splitLabel: 'Out-of-Range VIP No-Show ($25.00 · VIP 100% Driver / $0 Company)',
        };
      }
      // Req 60: $50 + pickup fee, 90% Driver / 10% Company
      const pickupFee = params.outOfRangePickupFee > 0 ? params.outOfRangePickupFee : 25;
      const total = round2(DRIVER_OUT_RANGE_CANCEL_BASE + pickupFee);
      return splitFor(
        total,
        0.9,
        'Out-of-Range Driver Cancel ($50 + Pickup Fee · 90% Driver / 10% Company)'
      );
    }
    // Req 56: $15 no-show fee protocol, 70% Driver / 30% Company (100% Driver / $0 Company for VIP)
    return splitFor(
      DRIVER_IN_RANGE_CANCEL_FEE,
      0.7,
      'In-Range Driver Cancel ($15.00 · 70% Driver / 30% Company)'
    );
  }

  // Rider cancellation
  if (params.hasArrived) {
    // Req 1 & 56: 50% of estimated fare after driver arrived (100% Driver / $0 Company for VIP)
    const total = round2(params.estimatedTotalFare * 0.5);
    return splitFor(
      total,
      0.7,
      'Rider Cancelled After Arrival (50% Fare · 70% Driver / 30% Company)'
    );
  }

  // Free only if cancelled before any driver has accepted
  if (params.hasAccepted === false) {
    return {
      cancelFee: 0,
      driverShare: 0,
      companyShare: 0,
      splitLabel: 'Free cancellation (before driver accepts)',
    };
  }

  if (params.minutesSinceAccepted >= 5) {
    // Req 56: $10 cancel fee after 5 minutes of being accepted (100% Driver / $0 Company for VIP)
    return splitFor(
      RIDER_LATE_CANCEL_FEE,
      0.7,
      'Rider Cancelled >5 Min Post-Accept ($10.00 · 70% Driver / 30% Company)'
    );
  }

  // Within 5 minutes of driver acceptance (before arrival): $7.50 cancel fee
  return splitFor(
    RIDER_EARLY_CANCEL_FEE,
    0.7,
    'Rider Cancelled ≤5 Min Post-Accept ($7.50 · 70% Driver / 30% Company)'
  );
}

export function getBusinessDateString(date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) {
      return `${y}-${m}-${d}`;
    }
  } catch {
    // Fallback to local clock if Intl timezone data is unavailable
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Scheduled rides are dispatched 30 minutes prior to the requested pickup time
 * so the assigned driver has ample lead time and can never be late.
 */
export const SCHEDULED_DISPATCH_LEAD_MINUTES = 30;

export function getScheduledDispatchOpenAt(scheduledFor?: string | null): Date | null {
  if (!scheduledFor) return null;
  const ms = Date.parse(scheduledFor);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - SCHEDULED_DISPATCH_LEAD_MINUTES * 60_000);
}

export function isScheduledRideReadyForDispatch(
  ride: { isScheduled?: boolean | number | null; scheduledFor?: string | null },
  nowMs = Date.now()
): boolean {
  if (!ride.isScheduled || !ride.scheduledFor) return true;
  const openAt = getScheduledDispatchOpenAt(ride.scheduledFor);
  if (!openAt) return true;
  return nowMs >= openAt.getTime();
}

export function getMinutesUntilScheduledDispatch(
  scheduledFor?: string | null,
  nowMs = Date.now()
): number {
  const openAt = getScheduledDispatchOpenAt(scheduledFor);
  if (!openAt) return 0;
  return Math.max(0, Math.ceil((openAt.getTime() - nowMs) / 60_000));
}

