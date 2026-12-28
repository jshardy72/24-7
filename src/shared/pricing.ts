import type { FareQuoteInput, FareQuoteResult } from './types';

export const DOWNTOWN_MANSFIELD = {
  name: 'Downtown Mansfield, Ohio, USA (30 N Diamond Street, Mansfield, Ohio 44902)',
  address: '30 N Diamond Street, Mansfield, Ohio 44902',
  lat: 40.7591,
  lng: -82.5122,
};

// Section 1.0: Pickup and Drop-Off Fees (measured from Downtown Mansfield; applied separately to pickup and drop-off)
// - 0 to 25 miles: $0
// - Outside 25 miles (>25 mi): $25.00
export const PERIMETER_FEE_RADIUS_MILES = 25;
export const OUT_OF_PERIMETER_FEE = 25.00;
export const SERVICE_RADIUS_MILES = 30;
export const LONG_DISTANCE_PERIMETER_MAX_MILES = 45;

// Section 2.0: Ride Rates and Other Charges
export const DISTANCE_RATE_PER_MILE = 1.25; // Default in-zone mileage rate (<= 30 mi from Downtown Mansfield)
export const IN_ZONE_MILEAGE_RATE = 1.25; // $1.25/mi within 30-mile radius of Downtown Mansfield
export const OUT_ZONE_MILEAGE_RATE = 1.50; // $1.50/mi outside 30-mile radius of Downtown Mansfield
export const TIME_RATE_PER_MIN = 0.60;
export const WAIT_RATE_PER_MIN = 0.75; // Unchanged: $0.75/min after 5 free minutes
export const FREE_WAIT_MINUTES = 5;
export const BOOKING_FEE = 0.00; // Booking fee removed ($0.00)
export const CAR_SEAT_FEE = 50.00; // $50.00 added automatically when car seat option is checked — no exceptions (70% Driver / 30% Company)
export const CARD_PROCESSING_FEE_RATE = 0.0; // 0% on all credit/debit card transactions
export const CASH_PAYOUT_ATM_FEE = 5.00;

// Section 4.0: Payment Split Between Driver and Company
export const DRIVER_BASE_SPLIT = 0.70;
export const COMPANY_BASE_SPLIT = 0.30;

// Admin-checked VIP Senior / Veteran pricing constants
export const DISCOUNT_RATE = 0.50;
export const SENIOR_VETERAN_FLAT_FARE = 10.00;
export const SENIOR_VETERAN_FLAT_MILES = 20;
export const SENIOR_VETERAN_AFTER_30_MULTIPLIER = 0.50;

// Section 3.0: Cancellations and No-Shows
export const RIDER_CANCEL_FREE_WINDOW_MINUTES = 5;
export const RIDER_CANCEL_FEE_WITHIN_30_MI = 10.00;
export const RIDER_CANCEL_FEE_30_TO_45_MI = 20.00;
export const RIDER_CANCEL_FEE_OVER_45_MI = 35.00;
export const AFTER_ARRIVAL_CANCEL_RATE = 0.90; // 90% of estimated fare (mileage + time * $0.60)
export const NO_SHOW_FEE_RATE = 0.75; // 75% of estimated fare (mileage + time * $0.60)
export const MID_RIDE_CANCEL_RATE = 0.50; // 50% of ride fare (70% Driver / 30% Company)
export const NO_CHILD_SEAT_ARRIVAL_FEE = 50.00; // $50.00 flat (70% Driver / 30% Company)

// Section 5.0 & 6.0: Official Rider Notices
export const DRIVER_CASH_LIMIT_NOTICE =
  'Drivers carry less than $20 in cash at all times (two $5 bills and ten $1 bills for change).';
export const CASH_ROUNDING_NOTICE =
  'All cash, credit card, and debit card transactions are rounded to the nearest whole dollar ($0.50 or more rounds up; $0.49 or less rounds down), with 0% card processing fee.';
export const RIDER_VIDEO_RECORDING_NOTICE =
  'Most cars have video and audio recording, and entering the vehicle counts as consent. Videos will NEVER be posted online — they are used only for driver safety and as proof if a crime is committed.';
export const RIDER_NO_FACIAL_COVERINGS_NOTICE =
  'No facial coverings are allowed in the ride at any time.';
export const RIDER_KEEP_APP_OPEN_NOTICE =
  'Keep the Rider App open until the ride is finished so you receive notifications, such as your driver’s arrival.';

export const COMPANY_CONTACT_PHONE = '863-614-3476';
export const HIDDEN_ADMIN_CHAT_RELAY = '863-614-3476';
export const JACK_HARDY_PHONE = '614-512-4390';
export const JACK_HARDY_USER_ID = 'admin-2';
export const REQUESTED_DRIVER_RESPONSE_WINDOW_MINUTES = 30;
export const SUPERVISOR_VET_SR_DRIVER_IDS = ['admin-1', 'admin-2'] as const;

export function isJackHardyDriver(driver?: {
  userId?: string | null;
  phone?: string | null;
} | null): boolean {
  if (!driver) return false;
  if (driver.userId === JACK_HARDY_USER_ID) return true;
  if (driver.phone) {
    const digits = driver.phone.replace(/\D/g, '').slice(-10);
    if (digits === '6145124390') return true;
  }
  return false;
}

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
  if (Boolean(driver.vipOnly)) return true;
  if (isSupervisorVetSrDriver(driver.userId, driver.phone)) return true;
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

export function isMjsddsRideRecord(ride?: {
  isMjsddsRide?: boolean | number | null;
  discountType?: string | null;
} | null): boolean {
  if (!ride) return false;
  return Boolean(ride.isMjsddsRide) || ride.discountType === 'mjsdds';
}

export function isVipRideRecord(ride?: {
  isVipRide?: boolean | number | null;
  isMjsddsRide?: boolean | number | null;
  discountType?: string | null;
} | null): boolean {
  if (!ride) return false;
  if (isMjsddsRideRecord(ride)) return false;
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
    isMjsddsRide?: boolean | number | null;
    discountType?: string | null;
  } | null | undefined
): boolean {
  if (!driver || !ride) return false;
  // MJSDDS rides: 100% dispatched exclusively to Jack Hardy ONLY
  if (isMjsddsRideRecord(ride)) {
    return isJackHardyDriver(driver);
  }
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
    label: 'Ashland University (0–25 mi)',
    address: '401 College Ave, Ashland, OH 44805',
    lat: 40.8617,
    lng: -82.3237,
    category: 'regional',
  },
  {
    label: 'Shelby, OH (0–25 mi)',
    address: '43 W Main St, Shelby, OH 44875',
    lat: 40.8814,
    lng: -82.6618,
    category: 'regional',
  },
  {
    label: 'Medina, OH (>25 mi)',
    address: '132 N Elmwood Ave, Medina, OH 44256',
    lat: 41.1384,
    lng: -81.8638,
    category: 'out_of_zone',
  },
  {
    label: 'Columbus Airport — CMH (>25 mi)',
    address: '4600 International Gateway, Columbus, OH 43219',
    lat: 39.9980,
    lng: -82.8919,
    category: 'out_of_zone',
  },
  {
    label: 'Mentor, OH (>25 mi)',
    address: '8500 Civic Center Blvd, Mentor, OH 44060',
    lat: 41.6662,
    lng: -81.3396,
    category: 'out_of_zone',
  },
  {
    label: 'Lakewood, OH (>25 mi)',
    address: '12650 Detroit Ave, Lakewood, OH 44107',
    lat: 41.4820,
    lng: -81.7982,
    category: 'out_of_zone',
  },
  {
    label: 'Cleveland Hopkins Airport — CLE (>25 mi)',
    address: '5300 Riverside Dr, Cleveland, OH 44135',
    lat: 41.4117,
    lng: -81.8498,
    category: 'out_of_zone',
  },
  {
    label: 'Dayton, OH Downtown (>25 mi)',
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
 * Nearest Whole-Dollar Rounding Rule (Applies to ALL Cash, Credit Card, and Debit Card transactions):
 * 50 cents or more rounds UP to the next dollar; 49 cents or less rounds DOWN.
 */
export function roundToNearestDollar(amountDollars: number): number {
  const safe = round2(Math.max(0, Number.isFinite(amountDollars) ? amountDollars : 0));
  const totalCents = Math.round(safe * 100);
  const wholeDollars = Math.floor(totalCents / 100);
  const remainderCents = totalCents % 100;
  return remainderCents >= 50 ? wholeDollars + 1 : wholeDollars;
}

/**
 * Alias kept for backwards compatibility across imports; applies nearest-dollar rounding
 * ($0.50+ rounds UP, $0.49 or less rounds DOWN).
 */
export function roundCashToNearestDollar(amountDollars: number): number {
  return roundToNearestDollar(amountDollars);
}

/**
 * Section 4.0: 70/30 Whole-Dollar Split (Driver 70% / Company 30%)
 * - Driver receives 70% rounded to the nearest whole dollar ($0.50+ rounds UP; $0.49 or less rounds DOWN).
 * - Company receives the exact remainder (30% rounded to complement) so driverShare + companyShare === totalDollars.
 *
 * Examples:
 * - $9.00 fare -> 70% = $6.30 -> Driver = $6.00, Company = $3.00
 * - $10.00 fare -> 70% = $7.00 -> Driver = $7.00, Company = $3.00
 * - $18.00 fare -> 70% = $12.60 -> Driver = $13.00, Company = $5.00
 */
export function split7030(totalDollars: number): { driverShare: number; companyShare: number } {
  const safeTotal = round2(Math.max(0, Number.isFinite(totalDollars) ? totalDollars : 0));
  const exactDriver = round2(safeTotal * DRIVER_BASE_SPLIT);
  const driverShare = Math.min(safeTotal, roundToNearestDollar(exactDriver));
  const companyShare = round2(Math.max(0, safeTotal - driverShare));
  return {
    driverShare,
    companyShare,
  };
}

/**
 * Requirement 6 & 8 (Section 3.0):
 * Estimated fare for after-arrival (90%) and no-show (75%) cancellation charges:
 * mileage ($1.25/mi within 30 mi of Downtown Mansfield, $1.50/mi outside 30 mi) + durationMinutes * $0.60
 */
export function calculateEstimatedTripFare(
  distanceMiles: number,
  durationMinutes: number,
  options?: { baseMileageFee?: number | null; isOutOfZone?: boolean }
): number {
  const safeMiles = Math.max(0, Number.isFinite(distanceMiles) ? distanceMiles : 0);
  const safeMinutes = Math.max(0, Number.isFinite(durationMinutes) ? durationMinutes : 0);
  const mileageFee =
    typeof options?.baseMileageFee === 'number' &&
    Number.isFinite(options.baseMileageFee) &&
    options.baseMileageFee > 0
      ? options.baseMileageFee
      : safeMiles * (options?.isOutOfZone ? OUT_ZONE_MILEAGE_RATE : IN_ZONE_MILEAGE_RATE);
  return round2(mileageFee + safeMinutes * TIME_RATE_PER_MIN);
}

/**
 * Splits a trip's total driving miles into:
 * - First 30 miles at $1.25/mi when pickup or drop-off is within the 30-mile radius of Downtown Mansfield
 * - Miles after 30 miles at $1.50/mi (and all miles at $1.50/mi if both pickup and drop-off are outside the 30-mile radius)
 */
export function splitTripMilesByZone(
  distanceMiles: number,
  isPickupOutOfRange: boolean,
  isDropoffOutOfRange: boolean
): { inZoneMiles: number; outZoneMiles: number } {
  const safeMiles = round2(Math.max(0, Number.isFinite(distanceMiles) ? distanceMiles : 0));
  if (safeMiles === 0) return { inZoneMiles: 0, outZoneMiles: 0 };
  if (isPickupOutOfRange && isDropoffOutOfRange) {
    return { inZoneMiles: 0, outZoneMiles: safeMiles };
  }
  const inZoneMiles = round2(Math.min(safeMiles, SERVICE_RADIUS_MILES));
  const outZoneMiles = round2(Math.max(0, safeMiles - inZoneMiles));
  return { inZoneMiles, outZoneMiles };
}

/**
 * Authoritative Daily Driver Payout & Total Board Formula:
 *   Credit Cards (70% of card fares minus tips) + Card Tips (100%) − Cash Owed to Company (30% of cash fares minus tips) = Net
 * - Negative (< 0): Cash owed to Admins
 * - Positive (> 0): Owed to Driver for Admin payout
 */
export function calculateDriverDailyNet(
  creditCards: number,
  tips: number,
  cashOwedToCompany: number
): number {
  return round2(Number(creditCards || 0) + Number(tips || 0) - Number(cashOwedToCompany || 0));
}

/**
 * Cash Owed to Company / Admins on a Cash Ride:
 * On cash rides, the driver keeps their 70% share of the fare (minus tips) plus 100% of any cash tip in hand.
 * Only the Company's 30% share of the fare minus tips (plus 30% of any $50 car seat fee; $0 on VIP without car seat
 * and $0 on MJSDDS rides) is owed to the Company/Admins and subtracted from Credit Cards + Card Tips.
 *
 * Example: $10.00 fare + $5.00 tip = $15.00 total cash collected ->
 *   Company owed = 30% of $10.00 = $3.00 (subtracted from Credit Cards + Tips);
 *   Driver keeps = 70% of $10.00 ($7.00) + $5.00 tip = $12.00.
 */
export function calculateCashOwedToCompany(params: {
  paymentMethod: 'card' | 'cash';
  companyShare?: number | null;
  totalFare?: number;
  tipAmount?: number;
  discountType?: string | null;
  carSeatFee?: number;
}): number {
  if (params.paymentMethod !== 'cash') return 0;
  if (isMjsddsRideRecord({ discountType: params.discountType })) return 0;
  if (isVipRideRecord({ discountType: params.discountType })) {
    return split7030(params.carSeatFee || 0).companyShare;
  }
  if (
    typeof params.companyShare === 'number' &&
    Number.isFinite(params.companyShare) &&
    params.companyShare >= 0
  ) {
    return round2(params.companyShare);
  }
  const total = round2(Math.max(0, Number(params.totalFare || 0)));
  const tip = round2(Math.max(0, Number(params.tipAmount || 0)));
  const fareMinusTips = round2(Math.max(0, total - tip));
  return split7030(fareMinusTips).companyShare;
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
  '44874': { lat: 40.9645, lng: -82.3638, city: 'Savannah', state: 'OH' },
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

export function combineHouseStreetZip(houseNumber: string, street: string, zip: string): string {
  const cleanHouse = String(houseNumber || '').trim();
  const cleanStreet = String(street || '').trim();
  const cleanZip = String(zip || '').replace(/[^\d-]/g, '').slice(0, 10).trim();
  const streetPart = [cleanHouse, cleanStreet].filter(Boolean).join(' ').trim();
  return combineStreetAndZip(streetPart, cleanZip);
}

export function parseHouseStreetZip(fullAddress: string): {
  houseNumber: string;
  street: string;
  zip: string;
} {
  const trimmed = String(fullAddress || '').trim();
  if (!trimmed) return { houseNumber: '', street: '', zip: '' };
  const zip = extractZipCode(trimmed);
  const withoutZip = zip
    ? trimmed.replace(new RegExp(`[\\s,]*${zip}(?:-\\d{4})?\\s*$`), '').trim()
    : trimmed;
  const match = withoutZip.match(/^(\d+[A-Za-z0-9-]*)\s+(.+)$/);
  if (match) {
    return {
      houseNumber: match[1].trim(),
      street: match[2].replace(/,\s*$/, '').trim(),
      zip,
    };
  }
  return { houseNumber: '', street: withoutZip.replace(/,\s*$/, '').trim(), zip };
}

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

  let hash = 0;
  for (let i = 0; i < lower.length; i++) {
    hash = (hash * 31 + lower.charCodeAt(i)) % 10000;
  }
  const smallLatOffset = ((hash % 100) / 100 - 0.5) * 0.022;
  const smallLngOffset = (Math.floor(hash / 100) / 100 - 0.5) * 0.028;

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
  if (lower.includes('savannah')) return { lat: 40.9645, lng: -82.3638 };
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

  const latOffset = ((hash % 100) / 100 - 0.5) * 0.08;
  const lngOffset = (Math.floor(hash / 100) / 100 - 0.5) * 0.1;
  return {
    lat: Number((DOWNTOWN_MANSFIELD.lat + latOffset).toFixed(6)),
    lng: Number((DOWNTOWN_MANSFIELD.lng + lngOffset).toFixed(6)),
  };
}

export function estimateLegMetrics(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): { miles: number; minutes: number } {
  const straight = haversineMiles(lat1, lng1, lat2, lng2);
  const miles = Math.max(0.8, round2(straight * 1.22));
  const avgSpeedMph = miles > 30 ? 60 : miles > 15 ? 48 : miles > 8 ? 38 : 27;
  const trafficFactor = miles > 30 ? 1.08 : 1.12;
  const minutes = Math.max(4, Math.round((miles / avgSpeedMph) * 60 * trafficFactor));
  return { miles, minutes };
}

/**
 * Section 1.0 Pickup and Drop-Off Fees (measured from Downtown Mansfield):
 * - 0 to 25 miles: $0
 * - Outside 25 miles (>25 mi): $25.00
 */
export function getPerimeterFeeForDistance(distFromMansfieldMiles: number): number {
  if (distFromMansfieldMiles <= PERIMETER_FEE_RADIUS_MILES) return 0;
  return OUT_OF_PERIMETER_FEE;
}

/**
 * Section 3.0 Rider Cancellation Fee Tier (when rider cancels > 5 min after dispatch, before arrival):
 * - Within 30 miles: $10
 * - More than 30 up to 45 miles: $20
 * - More than 45 miles: $35
 */
export function getRiderCancellationFeeForDistance(distFromMansfieldMiles: number): number {
  if (distFromMansfieldMiles <= SERVICE_RADIUS_MILES) {
    return RIDER_CANCEL_FEE_WITHIN_30_MI;
  }
  if (distFromMansfieldMiles <= LONG_DISTANCE_PERIMETER_MAX_MILES) {
    return RIDER_CANCEL_FEE_30_TO_45_MI;
  }
  return RIDER_CANCEL_FEE_OVER_45_MI;
}

/**
 * 24/7 Rides Fare & Split Calculator (App Change Requirements Sections 1.0 - 5.0):
 * - Pickup & Drop-Off Fees (applied SEPARATELY to pickup and drop-off from Downtown Mansfield):
 *     * 0 to 25 mi: $0
 *     * >25 mi: $25.00
 *   (All other pickup/drop-off fees removed immediately.)
 * - Distance rate: $1.25 / mile within 30-mile radius of Downtown Mansfield; $1.50 / mile outside 30-mile radius
 * - Time rate: $0.60 / minute
 * - Wait time rate: $0.75 / minute (after 5 free minutes)
 * - Booking fee: $0.00 (removed)
 * - Car seat charge: $50.00 automatically added when checked (No exceptions; 70% Driver / 30% Company)
 * - Credit card processing fee: 0% ($0.00) on ALL card transactions
 * - Payment split: 70% Driver / 30% Company on Fare MINUS Tips rounded to nearest dollar (100% of Tips to Driver; 0% of Tips to Company)
 * - Payment amounts: Cash, Credit Card, and Debit Card all rounded to nearest whole dollar (>=50¢ up, <=49¢ down)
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

  // Trip distance & time are measured STRICTLY from Pickup -> Stops -> Drop-Off.
  // There are ZERO per-minute and ZERO per-mile charges for the driver traveling to pickup.
  const waypoints = [
    { lat: input.pickupLat, lng: input.pickupLng },
    ...(input.stops || []),
    { lat: input.dropoffLat, lng: input.dropoffLng },
  ];

  let distanceMiles = 0;
  let durationMinutes = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const leg = estimateLegMetrics(
      waypoints[i].lat,
      waypoints[i].lng,
      waypoints[i + 1].lat,
      waypoints[i + 1].lng
    );
    distanceMiles += leg.miles;
    durationMinutes += leg.minutes;
  }

  distanceMiles = round2(distanceMiles);
  const { inZoneMiles, outZoneMiles } = splitTripMilesByZone(
    distanceMiles,
    isPickupOutOfRange,
    isDropoffOutOfRange
  );
  const inZoneMileageFee = round2(inZoneMiles * IN_ZONE_MILEAGE_RATE);
  const outZoneMileageFee = round2(outZoneMiles * OUT_ZONE_MILEAGE_RATE);
  const baseMileageFee = round2(inZoneMileageFee + outZoneMileageFee);
  const effectiveMileageRate =
    outZoneMiles <= 0
      ? IN_ZONE_MILEAGE_RATE
      : inZoneMiles <= 0
        ? OUT_ZONE_MILEAGE_RATE
        : distanceMiles > 0
          ? round2(baseMileageFee / distanceMiles)
          : IN_ZONE_MILEAGE_RATE;
  const baseTimeFee = round2(durationMinutes * TIME_RATE_PER_MIN);
  const estimatedTripFare = calculateEstimatedTripFare(distanceMiles, durationMinutes, {
    baseMileageFee,
    isOutOfZone: outZoneMiles > 0 && inZoneMiles <= 0,
  });

  // Zero per-minute & zero per-mile charge to pickup (all obsolete pickup/dropoff travel fees removed).
  const pickupDistanceFee = 0;

  // Section 1.0: Location-based Pickup Fee & Drop-Off Fee apply separately from Downtown Mansfield:
  // 0 to 25 mi = $0 | >25 mi = $25.00
  const pickupZoneFee = getPerimeterFeeForDistance(pickupDist);
  const dropoffZoneFee = getPerimeterFeeForDistance(dropoffDist);
  const outOfRangeFee = round2(pickupZoneFee + dropoffZoneFee);

  let outOfRangeLabel: string | null = null;
  if (pickupZoneFee > 0 && dropoffZoneFee > 0) {
    outOfRangeLabel = `Pickup Fee ($${pickupZoneFee.toFixed(0)}) + Drop-Off Fee ($${dropoffZoneFee.toFixed(0)})`;
  } else if (pickupZoneFee > 0) {
    outOfRangeLabel = `Pickup Fee (>${PERIMETER_FEE_RADIUS_MILES} mi from Mansfield)`;
  } else if (dropoffZoneFee > 0) {
    outOfRangeLabel = `Drop-Off Fee (>${PERIMETER_FEE_RADIUS_MILES} mi from Mansfield)`;
  }

  const waitMinutes = Math.max(0, input.waitMinutes ?? 0);
  const waitFee = round2(waitMinutes * WAIT_RATE_PER_MIN);

  // Section 2.0: Car seat charge $50.00 added automatically when checked — NO EXCEPTIONS (70% Driver / 30% Company)
  const carSeatFee = input.needsCarSeat ? CAR_SEAT_FEE : 0;

  // Section 2.0: Credit card processing fee is 0% on ALL card transactions
  const cardProcessingFee = 0;

  // MJSDDS Discount (Configured exclusively by Jack Hardy):
  // - Jack enters the exact Customer Price (total fare the rider will ALWAYS pay)
  // - $0 booking fee, $0 card processing fee
  // - 100% of rides dispatched to Jack Hardy ONLY & 100% of the fare paid to Jack Hardy (driverShare = totalFare, companyShare = 0)
  if (input.isMjsdds) {
    const standardFareBeforeTip = round2(
      baseMileageFee + baseTimeFee + waitFee + outOfRangeFee + carSeatFee + BOOKING_FEE
    );
    const fixedCustomerPrice = round2(
      Math.max(
        0,
        Number.isFinite(Number(input.mjsddsDiscountAmount))
          ? Number(input.mjsddsDiscountAmount)
          : 0
      )
    );
    const subtotalBeforeCardFeeAndTip = fixedCustomerPrice;
    const discountAmount = round2(Math.max(0, standardFareBeforeTip - fixedCustomerPrice));

    let rawTipAmount = 0;
    if (typeof input.customTipAmount === 'number' && input.customTipAmount > 0) {
      rawTipAmount = round2(input.customTipAmount);
    } else if (input.tipPercent && input.tipPercent > 0) {
      rawTipAmount = round2((subtotalBeforeCardFeeAndTip * input.tipPercent) / 100);
    }
    const tipAmount = roundToNearestDollar(rawTipAmount);

    const rawTotal = round2(subtotalBeforeCardFeeAndTip + rawTipAmount);
    const roundedBaseFare = roundToNearestDollar(subtotalBeforeCardFeeAndTip);
    const totalFare = roundToNearestDollar(roundedBaseFare + tipAmount);
    const cashRoundingDelta = round2(totalFare - rawTotal);

    return {
      distanceMiles,
      durationMinutes,
      pickupDistanceFromMansfield: pickupDist,
      dropoffDistanceFromMansfield: dropoffDist,
      isPickupOutOfRange,
      isDropoffOutOfRange,
      mileageRatePerMile: effectiveMileageRate,
      inZoneMiles,
      outZoneMiles,
      inZoneMileageFee,
      outZoneMileageFee,
      baseMileageFee: fixedCustomerPrice,
      baseTimeFee: 0,
      pickupDistanceFee: 0,
      pickupZoneFee: 0,
      dropoffZoneFee: 0,
      outOfRangeFee: 0,
      outOfRangeLabel: null,
      carSeatFee: 0,
      bookingFee: 0,
      waitFee: 0,
      estimatedTripFare,
      discountType: 'mjsdds',
      discountAmount,
      isSeniorOrVeteranFare: false,
      isSupervisorVetSrFullPayout: false,
      isVipFullDriverPayout: false,
      isMjsddsFullDriverPayout: true,
      subtotalBeforeCardFeeAndTip,
      cardProcessingFee: 0,
      tipAmount,
      cashRoundingDelta,
      totalFare,
      driverShare: totalFare,
      companyShare: 0,
    };
  }

  const discountType: 'senior' | 'military' | 'vip' | null =
    input.isVip === false
      ? null
      : input.isVip
        ? 'vip'
        : input.militaryDiscount
          ? 'military'
          : input.seniorDiscount
            ? 'senior'
            : null;

  if (discountType) {
    const standardFareBeforeTip = round2(
      baseMileageFee + baseTimeFee + waitFee + outOfRangeFee + carSeatFee + BOOKING_FEE
    );

    const flatFirst30Fee = SENIOR_VETERAN_FLAT_FARE;
    const extraMilesOver30 = round2(Math.max(0, distanceMiles - SENIOR_VETERAN_FLAT_MILES));
    const inZoneCoveredByFlat = Math.min(inZoneMiles, SENIOR_VETERAN_FLAT_MILES);
    const remainingFlatMiles = Math.max(0, SENIOR_VETERAN_FLAT_MILES - inZoneCoveredByFlat);
    const extraInZoneMilesOver30 = round2(Math.max(0, inZoneMiles - inZoneCoveredByFlat));
    const extraOutZoneMilesOver30 = round2(Math.max(0, outZoneMiles - remainingFlatMiles));
    const extraMileageFee = round2(
      extraInZoneMilesOver30 * IN_ZONE_MILEAGE_RATE * SENIOR_VETERAN_AFTER_30_MULTIPLIER +
        extraOutZoneMilesOver30 * OUT_ZONE_MILEAGE_RATE * SENIOR_VETERAN_AFTER_30_MULTIPLIER
    );
    const extraMileageRatePerMile =
      extraMilesOver30 > 0
        ? round2(extraMileageFee / extraMilesOver30)
        : round2(effectiveMileageRate * SENIOR_VETERAN_AFTER_30_MULTIPLIER);
    const discountedOutOfRangeFee =
      outOfRangeFee > 0 ? round2(outOfRangeFee * SENIOR_VETERAN_AFTER_30_MULTIPLIER) : 0;

    // Car seat charge ($50) still applies with NO EXCEPTIONS
    const subtotalBeforeCardFeeAndTip = round2(
      flatFirst30Fee + extraMileageFee + waitFee + discountedOutOfRangeFee + carSeatFee
    );

    let rawTipAmount = 0;
    if (typeof input.customTipAmount === 'number' && input.customTipAmount > 0) {
      rawTipAmount = round2(input.customTipAmount);
    } else if (input.tipPercent && input.tipPercent > 0) {
      rawTipAmount = round2((subtotalBeforeCardFeeAndTip * input.tipPercent) / 100);
    }
    const tipAmount = roundToNearestDollar(rawTipAmount);

    const rawTotal = round2(subtotalBeforeCardFeeAndTip + rawTipAmount);
    const roundedBaseFare = roundToNearestDollar(subtotalBeforeCardFeeAndTip);
    const totalFare = roundToNearestDollar(roundedBaseFare + tipAmount);
    const cashRoundingDelta = round2(totalFare - rawTotal);

    // VIP rides pay 100% of ride fare + tip to driver; car seat $50 splits 70/30 per Section 4.0
    const carSeatSplit = split7030(carSeatFee);
    const companyShare = carSeatSplit.companyShare;
    const driverShare = round2(totalFare - companyShare);
    const discountAmount = round2(Math.max(0, standardFareBeforeTip - subtotalBeforeCardFeeAndTip));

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
      baseTimeFee: 0,
      pickupDistanceFee: 0,
      pickupZoneFee: pickupZoneFee > 0 ? round2(pickupZoneFee * SENIOR_VETERAN_AFTER_30_MULTIPLIER) : 0,
      dropoffZoneFee: dropoffZoneFee > 0 ? round2(dropoffZoneFee * SENIOR_VETERAN_AFTER_30_MULTIPLIER) : 0,
      outOfRangeFee: discountedOutOfRangeFee,
      outOfRangeLabel:
        discountedOutOfRangeFee > 0
          ? pickupZoneFee > 0 && dropoffZoneFee > 0
            ? `Pickup Fee ($${round2(pickupZoneFee * SENIOR_VETERAN_AFTER_30_MULTIPLIER).toFixed(2)}) + Drop-Off Fee ($${round2(dropoffZoneFee * SENIOR_VETERAN_AFTER_30_MULTIPLIER).toFixed(2)}) (50% VIP)`
            : `${outOfRangeLabel} (50% VIP)`
          : null,
      carSeatFee,
      bookingFee: 0,
      waitFee,
      estimatedTripFare,
      discountType,
      discountAmount,
      isSeniorOrVeteranFare: true,
      isSupervisorVetSrFullPayout: true,
      isVipFullDriverPayout: true,
      companyAssumedCharityFees: BOOKING_FEE,
      flatFirst30Fee,
      extraMilesOver30,
      extraInZoneMilesOver30,
      extraOutZoneMilesOver30,
      extraMileageRatePerMile,
      extraMileageFee,
      subtotalBeforeCardFeeAndTip,
      cardProcessingFee: 0,
      tipAmount,
      cashRoundingDelta,
      totalFare,
      driverShare,
      companyShare,
    };
  }

  // Standard Fare Calculation (Sections 1.0, 2.0, 4.0, 5.0)
  // Fare portion subject to 70/30 split: distance + time + wait + pickup/dropoff fees + car seat (NO booking fee)
  const splitEligibleFare = round2(
    baseMileageFee + baseTimeFee + waitFee + outOfRangeFee + carSeatFee
  );

  const subtotalBeforeCardFeeAndTip = splitEligibleFare;

  // Optional Driver Tip (100% Driver / 0% Company, rounded to nearest dollar)
  let rawTipAmount = 0;
  if (typeof input.customTipAmount === 'number' && input.customTipAmount > 0) {
    rawTipAmount = round2(input.customTipAmount);
  } else if (input.tipPercent && input.tipPercent > 0) {
    rawTipAmount = round2((subtotalBeforeCardFeeAndTip * input.tipPercent) / 100);
  }
  const tipAmount = roundToNearestDollar(rawTipAmount);

  const rawTotal = round2(subtotalBeforeCardFeeAndTip + rawTipAmount);
  // Section 5.0: ALL Cash, Credit Card, and Debit Card transactions rounded to nearest whole dollar (>=50¢ up, <=49¢ down)
  const roundedBaseFare = roundToNearestDollar(subtotalBeforeCardFeeAndTip);
  const totalFare = roundToNearestDollar(roundedBaseFare + tipAmount);
  const cashRoundingDelta = round2(totalFare - rawTotal);

  // Section 4.0 Split:
  // - Booking Fee: $0.00 (removed)
  // - Tip => 100% Driver / 0% Company
  // - Fare MINUS Tips => 70% Driver / 30% Company rounded to nearest whole dollar via split7030.
  //   Example: $9 fare + $20 tip = $29 total -> Company gets 30% of $9 = $3.00; Driver gets 70% of $9 ($6.00) + $20.00 tip = $26.00.
  const effectiveSplitBase = round2(Math.max(0, totalFare - tipAmount));
  const fareSplit = split7030(effectiveSplitBase);
  const driverShare = round2(fareSplit.driverShare + tipAmount);
  const companyShare = fareSplit.companyShare;

  return {
    distanceMiles,
    durationMinutes,
    pickupDistanceFromMansfield: pickupDist,
    dropoffDistanceFromMansfield: dropoffDist,
    isPickupOutOfRange,
    isDropoffOutOfRange,
    mileageRatePerMile: effectiveMileageRate,
    inZoneMiles,
    outZoneMiles,
    inZoneMileageFee,
    outZoneMileageFee,
    baseMileageFee,
    baseTimeFee,
    pickupDistanceFee,
    pickupZoneFee,
    dropoffZoneFee,
    outOfRangeFee,
    outOfRangeLabel,
    carSeatFee,
    bookingFee: BOOKING_FEE,
    waitFee,
    estimatedTripFare,
    discountType: null,
    discountAmount: 0,
    isSeniorOrVeteranFare: false,
    subtotalBeforeCardFeeAndTip,
    cardProcessingFee,
    tipAmount,
    cashRoundingDelta,
    totalFare,
    driverShare,
    companyShare,
  };
}

/**
 * Section 3.0 & 4.0 Cancellation & No-Show Calculator:
 * - Rider cancels <= 5 min after accept (before arrival) OR before accept => $0.00
 * - Rider cancels > 5 min after accept (before arrival):
 *     * <= 30 mi from Downtown Mansfield => $10.00
 *     * > 30 to 45 mi => $20.00
 *     * > 45 mi => $35.00
 * - Rider cancels after driver arrives (or asks driver to cancel after arrival) => 90% of estimated fare ($1.25/mi ≤30 mi, $1.50/mi >30 mi + $0.60/min)
 * - No-Show => 75% of estimated fare ($1.25/mi ≤30 mi, $1.50/mi >30 mi + $0.60/min)
 * - Mid-ride cancellation (cancels during active ride to avoid paying) => 50% of ride fare
 * - Attempted entry without required car seat => $50.00
 * All of the above split 70% Driver / 30% Company using split7030 (half-cent rounds UP for Driver; Company gets exact remainder).
 */
export function calculateCancellationFee(params: {
  cancelledBy: 'driver' | 'rider';
  reason:
    | 'no_child_seat'
    | 'no_show'
    | 'rider_cancelled'
    | 'rider_cancelled_in_motion'
    | 'rider_requested_after_arrival';
  hasArrived: boolean;
  hasAccepted?: boolean;
  isMidRide?: boolean;
  minutesSinceAccepted: number;
  pickupDistanceFromMansfield?: number;
  isPickupOutOfRange?: boolean;
  outOfRangePickupFee?: number;
  distanceMiles?: number;
  durationMinutes?: number;
  baseMileageFee?: number;
  estimatedTotalFare: number;
  totalFare?: number;
  childrenWithoutSeat?: number;
  isVipRide?: boolean;
  isMjsddsRide?: boolean;
}): {
  cancelFee: number;
  driverShare: number;
  companyShare: number;
  splitLabel: string;
} {
  // Estimated trip fare from $1.25/mi (<=30 mi) / $1.50/mi (>30 mi) + $0.60/min whenever distance & duration are available
  const estimatedFare =
    typeof params.distanceMiles === 'number' &&
    typeof params.durationMinutes === 'number' &&
    (params.distanceMiles > 0 || params.durationMinutes > 0)
      ? calculateEstimatedTripFare(params.distanceMiles, params.durationMinutes, {
          baseMileageFee: params.baseMileageFee,
          isOutOfZone: params.isPickupOutOfRange,
        })
      : round2(Math.max(0, Number(params.estimatedTotalFare || 0)));

  const build7030 = (total: number, label: string) => {
    const cleanTotal = roundToNearestDollar(Math.max(0, total));
    if (params.isMjsddsRide) {
      return {
        cancelFee: cleanTotal,
        driverShare: cleanTotal,
        companyShare: 0,
        splitLabel: `${label} (MJSDDS 100% Jack: $${cleanTotal.toFixed(2)} / Company: $0.00)`,
      };
    }
    const { driverShare, companyShare } = split7030(cleanTotal);
    return {
      cancelFee: cleanTotal,
      driverShare,
      companyShare,
      splitLabel: `${label} (70% Driver: $${driverShare.toFixed(2)} / 30% Company: $${companyShare.toFixed(2)})`,
    };
  };

  // 1. Mid-ride cancellation (rider cancels during active ride): 50% of ride fare (70/30)
  if (params.isMidRide || params.reason === 'rider_cancelled_in_motion') {
    const rideFareBase = round2(Math.max(estimatedFare, Number(params.totalFare || 0)));
    const fee50 = round2(rideFareBase * MID_RIDE_CANCEL_RATE);
    return build7030(
      fee50,
      `Mid-Ride Cancellation Fee (50% of $${rideFareBase.toFixed(2)} Ride Fare = $${fee50.toFixed(2)})`
    );
  }

  // 2. Driver cancellation reasons
  if (params.cancelledBy === 'driver') {
    if (params.reason === 'no_child_seat') {
      return build7030(NO_CHILD_SEAT_ARRIVAL_FEE, 'No Car Seat Fee ($50.00)');
    }
    if (params.reason === 'rider_requested_after_arrival') {
      const fee90 = round2(estimatedFare * AFTER_ARRIVAL_CANCEL_RATE);
      return build7030(
        fee90,
        `After-Arrival Cancellation (90% of $${estimatedFare.toFixed(2)} Estimated Fare = $${fee90.toFixed(2)})`
      );
    }
    // No-Show: 75% of estimated fare (70/30)
    const fee75 = round2(estimatedFare * NO_SHOW_FEE_RATE);
    return build7030(
      fee75,
      `Rider No-Show Charge (75% of $${estimatedFare.toFixed(2)} Estimated Fare = $${fee75.toFixed(2)})`
    );
  }

  // 3. Rider cancellation after driver has arrived: 90% of estimated fare (70/30)
  if (params.hasArrived) {
    const fee90 = round2(estimatedFare * AFTER_ARRIVAL_CANCEL_RATE);
    return build7030(
      fee90,
      `After-Arrival Cancellation (90% of $${estimatedFare.toFixed(2)} Estimated Fare = $${fee90.toFixed(2)})`
    );
  }

  // 4. Rider cancellation before driver accepts or within 5 minutes of dispatch: $0
  if (params.hasAccepted === false || params.minutesSinceAccepted <= RIDER_CANCEL_FREE_WINDOW_MINUTES) {
    return {
      cancelFee: 0,
      driverShare: 0,
      companyShare: 0,
      splitLabel: 'Free cancellation (within 5 minutes of dispatch / before acceptance)',
    };
  }

  // 5. Rider cancellation > 5 minutes after acceptance (before arrival): $10 / $20 / $35 by distance from Mansfield
  const pickupDist =
    typeof params.pickupDistanceFromMansfield === 'number' &&
    Number.isFinite(params.pickupDistanceFromMansfield)
      ? params.pickupDistanceFromMansfield
      : params.isPickupOutOfRange
        ? 35
        : 0;
  const tierFee = getRiderCancellationFeeForDistance(pickupDist);
  const tierText =
    pickupDist <= SERVICE_RADIUS_MILES
      ? 'Within 30 mi ($10.00)'
      : pickupDist <= LONG_DISTANCE_PERIMETER_MAX_MILES
        ? '>30–45 mi ($20.00)'
        : '>45 mi ($35.00)';

  return build7030(tierFee, `Cancellation Fee >5 Min After Dispatch — ${tierText}`);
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

export const SCHEDULED_DISPATCH_LEAD_MINUTES = 30;
export const SCHEDULED_REDISPATCH_MINUTES = 15;
export const SCHEDULED_MIN_DISPATCH_LEAD_MINUTES = 15;
export const SCHEDULED_MAX_DISPATCH_LEAD_MINUTES = 45;
export const SCHEDULED_SMS_REMINDER_MINUTES = 120;
export const SCHEDULED_PAST_GRACE_MINUTES = 30;

const RIDE_STATUS_LIFECYCLE_RANK: Record<string, number> = {
  pending_admin_approval: 0,
  requested: 1,
  queued: 2,
  accepted: 3,
  arrived: 4,
  in_progress: 5,
  at_stop: 6,
  completed: 10,
  cancelled_rider: 10,
  cancelled_driver: 10,
};

export function isRideStatusTerminal(status?: string | null): boolean {
  const s = String(status || '');
  return s === 'completed' || s === 'cancelled_rider' || s === 'cancelled_driver';
}

export function getRideStatusLifecycleRank(status?: string | null): number {
  const s = String(status || '');
  return RIDE_STATUS_LIFECYCLE_RANK[s] ?? 1;
}

/**
 * Returns true when a scheduled ride's pickup time is still >2 hours in the future
 * and a stale cache/cloud sync record claims it is already `completed`.
 * Future scheduled rides can still be explicitly cancelled (`cancelled_rider`/`cancelled_driver`),
 * but can NEVER be auto-completed before their scheduled pickup window arrives.
 */
export function isPrematureFutureScheduledCompletion(
  ride: {
    isScheduled?: boolean | number | null;
    scheduledFor?: string | null;
  },
  candidateStatus?: string | null,
  nowMs = Date.now()
): boolean {
  if (String(candidateStatus || '') !== 'completed') return false;
  if (!ride.scheduledFor) return false;
  if (ride.isScheduled === false || ride.isScheduled === 0) return false;
  const schedMs = Date.parse(ride.scheduledFor);
  if (!Number.isFinite(schedMs)) return false;
  return schedMs - nowMs > 2 * 60 * 60 * 1000;
}

export function isScheduledRidePastExpired(
  ride: {
    isScheduled?: boolean | number | null;
    scheduledFor?: string | null;
    status?: string | null;
  },
  nowMs = Date.now()
): boolean {
  if (!ride.isScheduled || !ride.scheduledFor) return false;
  if (isRideStatusTerminal(ride.status)) {
    return true;
  }
  // Never mark a live, accepted, or queued ride as expired — it must remain visible until completed or cancelled
  if (
    ride.status &&
    ['accepted', 'queued', 'arrived', 'in_progress', 'at_stop'].includes(String(ride.status))
  ) {
    return false;
  }
  const schedMs = Date.parse(ride.scheduledFor);
  if (!Number.isFinite(schedMs)) return false;
  const minsUntil = (schedMs - nowMs) / 60_000;
  return minsUntil < -SCHEDULED_PAST_GRACE_MINUTES;
}

export function computeScheduledDispatchLeadMinutes(
  distanceMiles?: number | null
): number {
  if (typeof distanceMiles !== 'number' || !Number.isFinite(distanceMiles) || distanceMiles < 0) {
    return SCHEDULED_DISPATCH_LEAD_MINUTES;
  }
  const estimatedDriveMinutes = Math.ceil(distanceMiles * 2.0);
  const withBuffer = estimatedDriveMinutes + 10;
  return Math.max(
    SCHEDULED_MIN_DISPATCH_LEAD_MINUTES,
    Math.min(SCHEDULED_MAX_DISPATCH_LEAD_MINUTES, withBuffer)
  );
}

export function getScheduledReminderAt(scheduledFor?: string | null): Date | null {
  if (!scheduledFor) return null;
  const ms = Date.parse(scheduledFor);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - SCHEDULED_SMS_REMINDER_MINUTES * 60_000);
}

export function getScheduledRedispatchAt(scheduledFor?: string | null): Date | null {
  if (!scheduledFor) return null;
  const ms = Date.parse(scheduledFor);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - SCHEDULED_REDISPATCH_MINUTES * 60_000);
}

export function isScheduledRideIn15MinRedispatchWindow(
  ride: {
    isScheduled?: boolean | number | null;
    scheduledFor?: string | null;
    scheduledRedispatch15mAt?: string | null;
    status?: string | null;
  },
  nowMs = Date.now()
): boolean {
  if (!ride.isScheduled || !ride.scheduledFor) return false;
  if (isScheduledRidePastExpired(ride, nowMs)) return false;
  if (ride.scheduledRedispatch15mAt) return true;
  const redispatchAt = getScheduledRedispatchAt(ride.scheduledFor);
  if (!redispatchAt) return false;
  return nowMs >= redispatchAt.getTime();
}

export function getMinutesUntilScheduledPickup(
  scheduledFor?: string | null,
  nowMs = Date.now()
): number | null {
  if (!scheduledFor) return null;
  const ms = Date.parse(scheduledFor);
  if (!Number.isFinite(ms)) return null;
  return Math.round((ms - nowMs) / 60_000);
}

export function getScheduledDispatchOpenAt(
  scheduledFor?: string | null,
  leadMinutes?: number | null
): Date | null {
  if (!scheduledFor) return null;
  const ms = Date.parse(scheduledFor);
  if (!Number.isFinite(ms)) return null;
  const effectiveLead =
    typeof leadMinutes === 'number' && Number.isFinite(leadMinutes)
      ? Math.max(
          SCHEDULED_MIN_DISPATCH_LEAD_MINUTES,
          Math.min(SCHEDULED_MAX_DISPATCH_LEAD_MINUTES, Math.round(leadMinutes))
        )
      : SCHEDULED_DISPATCH_LEAD_MINUTES;
  return new Date(ms - effectiveLead * 60_000);
}

export function isScheduledRideReadyForDispatch(
  ride: {
    isScheduled?: boolean | number | null;
    scheduledFor?: string | null;
    scheduledDispatchLeadMinutes?: number | null;
    status?: string | null;
  },
  nowMs = Date.now()
): boolean {
  if (!ride.isScheduled || !ride.scheduledFor) return true;
  if (isScheduledRidePastExpired(ride, nowMs)) return false;
  const openAt = getScheduledDispatchOpenAt(
    ride.scheduledFor,
    ride.scheduledDispatchLeadMinutes
  );
  if (!openAt) return true;
  return nowMs >= openAt.getTime();
}

export function getMinutesUntilScheduledDispatch(
  scheduledFor?: string | null,
  nowMs = Date.now(),
  leadMinutes?: number | null
): number {
  const openAt = getScheduledDispatchOpenAt(scheduledFor, leadMinutes);
  if (!openAt) return 0;
  return Math.max(0, Math.ceil((openAt.getTime() - nowMs) / 60_000));
}
