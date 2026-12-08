export type UserRole = 'rider' | 'driver' | 'admin' | 'co_admin';

export type DriverStatus =
  | 'offline'
  | 'available'
  | 'on_ride'
  | 'on_break'
  | 'locked_cash_owed'
  | 'locked_expired_docs';

export interface DriverDocumentReminder {
  docType: 'license' | 'insurance' | 'registration';
  docLabel: string;
  expiryDate: string;
  daysRemaining: number;
  milestoneDays: 45 | 35 | 25 | 15 | 5 | 0;
  isExpired: boolean;
  message: string;
  sentAt: string;
}

export type DriverEmploymentStatus =
  | 'active'
  | 'new_hire'
  | 'temp_driver'
  | 'suspended'
  | 'terminated'
  | 'voluntary_quit'
  | 'voluntary_termination'
  | 'rehireable_termination';

export type NavAppPreference = 'google_maps' | 'apple_maps' | 'waze';

export type PaymentMethod = 'card' | 'cash';

export type ReceiptPreference = 'text' | 'email' | 'both' | 'none';

export type RideStatus =
  | 'pending_admin_approval'
  | 'requested'
  | 'accepted'
  | 'queued'
  | 'arrived'
  | 'in_progress'
  | 'at_stop'
  | 'completed'
  | 'cancelled_rider'
  | 'cancelled_driver';

export type CancelReason =
  | 'no_child_seat'
  | 'no_show'
  | 'rider_cancelled'
  | 'rider_cancelled_in_motion'
  | 'rider_requested_after_arrival'
  | 'admin_cancelled'
  | null;

export interface RideStop {
  id: string;
  address: string;
  lat: number;
  lng: number;
  arrivedAt?: string | null;
  departedAt?: string | null;
  waitMinutes: number;
  waitFee: number;
}

export interface UserAccount {
  id: string;
  name: string;
  phone: string;
  email: string;
  role: UserRole;
  adminTitle?: string | null;
  isAlsoDriver: boolean;
  homeAddress: string;
  billingAddress?: string;
  facePhoto?: string | null;
  cardLast4: string | null;
  cardBrand: string | null;
  cardExpMonth?: string | null;
  cardExpYear?: string | null;
  cardBillingAddress?: string | null;
  cardAuthorized?: boolean;
  cardEncrypted?: boolean;
  hasSquareCardOnFile?: boolean;
  hasPasswordSet?: boolean;
  idType?: string | null;
  idDob?: string | null;
  idExpirationDate?: string | null;
  idVerified?: boolean;
  idRedactedImage?: string | null;
  // Admin-only VIP checkmark: enables Senior & Veteran VIP pricing (first 20 mi included, 50% mileage after 20 mi, $0 booking/card/per-min fees) & routes to VIP queue
  isVip?: boolean;
  // Jack Hardy (admin-2) ONLY MJSDDS discount: custom dollar amount off, 100% dispatched to Jack only, 100% of fare paid to Jack
  mjsddsEnabled?: boolean;
  mjsddsDiscountAmount?: number;
  seniorDiscount: boolean;
  militaryDiscount: boolean;
  preferredDriverId: string | null;
  isBlocked: boolean;
  unpaidBalance: number;
  isBanned: boolean;
  blockReason?: string | null;
  referredByName: string | null;
  referredByEmployee: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface DriverProfile {
  userId: string;
  name: string;
  phone: string;
  email: string;
  isAdminDriver: boolean;
  adminTitle?: string | null;
  vehicleMake: string;
  vehicleModel: string;
  vehicleYear: number;
  vehicleColor: string;
  licensePlate: string;
  status: DriverStatus;
  queuePosition: number;
  lat: number;
  lng: number;
  locationVisible?: boolean;
  lastLocationUpdatedAt?: string | null;
  locateRequestedAt?: string | null;
  ratingAvg: number;
  ratingCount: number;
  defaultNavApp: NavAppPreference;
  isApproved: boolean;
  // Onboarding 2-Checkmark Queue Permissions:
  // - regularRidesApproved ("Driver" checkmark): allows regular rides ONLY
  // - vipRidesApproved ("VIP Rides" checkmark): requires BOTH Driver + VIP Rides checked for VIP/Senior/Veteran rides
  //   (Jack Hardy & Mandi Bonnette are automatically dispatched for VIP rides by default)
  regularRidesApproved?: boolean;
  vipRidesApproved?: boolean;
  vipOnly?: boolean;
  inPersonVerifiedByAdmin?: string | null;
  inPersonVerifiedAt?: string | null;
  hasPasswordSet: boolean;
  mustChangePassword: boolean;
  licenseDocStatus: 'missing' | 'pending' | 'verified' | 'expired';
  driverLicenseNumber?: string | null;
  driverDob?: string | null;
  licenseExpiry: string | null;
  licenseFileName: string | null;
  insuranceDocStatus: 'missing' | 'pending' | 'verified' | 'expired';
  insuranceCompanyName?: string | null;
  insurancePolicyNumber?: string | null;
  insuranceCoverageStart?: string | null;
  insuranceExpiry: string | null;
  insuranceFileName: string | null;
  registrationDocStatus: 'missing' | 'pending' | 'verified' | 'expired';
  registrationExpiry: string | null;
  registrationFileName: string | null;
  docsExpiredLocked?: boolean;
  documentReminders?: DriverDocumentReminder[];
  employmentStatus?: DriverEmploymentStatus;
  employmentStatusReason?: string | null;
  employmentStatusUpdatedBy?: string | null;
  employmentStatusUpdatedAt?: string | null;
  blockedFromAllApps?: boolean;
  subcontractorAcknowledged?: boolean;
  dailyCreditEarned: number;
  dailyCashCollected: number;
  dailyTips: number;
  dailyOutOfRangeFees: number;
  dailyCompanyShare: number;
  dailyBookingFees: number;
  cashPayoutRequested: boolean;
  cashPayoutAtmFee: number;
  payoutUpdatedAt?: string | null;
  activeRideId?: string | null;
  queuedRideId?: string | null;
  // Daily 5-point vehicle safety & cleanliness inspection status for current business date
  dailySafetyChecklistCompletedToday?: boolean;
  dailySafetyChecklistCompletedAt?: string | null;
}

export type DailySafetyChecklistKey =
  | 'tiresAndBrakesOk'
  | 'lightsAndSignalsOk'
  | 'seatbeltsAndRestraintsOk'
  | 'mirrorsAndWindshieldOk'
  | 'interiorCleanAndOdorFreeOk';

export interface DailySafetyChecklistItemDef {
  key: DailySafetyChecklistKey;
  title: string;
  description: string;
}

export const DAILY_SAFETY_CHECKLIST_ITEMS: readonly DailySafetyChecklistItemDef[] = [
  {
    key: 'tiresAndBrakesOk',
    title: '1. Tires, Brakes & Warning Lights',
    description: 'Proper tire tread/inflation, responsive brakes, and no active safety warning lights.',
  },
  {
    key: 'lightsAndSignalsOk',
    title: '2. Lights, Turn Signals & Horn',
    description: 'Headlights, brake lights, turn signals, hazard flashers, and horn all work properly.',
  },
  {
    key: 'seatbeltsAndRestraintsOk',
    title: '3. Seatbelts & Child-Seat Anchors',
    description: 'All passenger seatbelts latch securely and child-seat LATCH anchors are accessible.',
  },
  {
    key: 'mirrorsAndWindshieldOk',
    title: '4. Windshield, Wipers & Mirrors',
    description: 'Clear windshield glass, working wipers, and clean, properly adjusted mirrors.',
  },
  {
    key: 'interiorCleanAndOdorFreeOk',
    title: '5. Interior Cleanliness & Odor-Free Cabin',
    description: 'Seats, floors, and trunk are clean, clutter-free, smoke-free, and rider-ready.',
  },
] as const;

export interface DriverSafetyChecklistRecord {
  id: string;
  driverId: string;
  driverName: string;
  vehicleSummary: string;
  licensePlate: string;
  businessDate: string;
  tiresAndBrakesOk: boolean;
  lightsAndSignalsOk: boolean;
  seatbeltsAndRestraintsOk: boolean;
  mirrorsAndWindshieldOk: boolean;
  interiorCleanAndOdorFreeOk: boolean;
  allPassed: boolean;
  notes: string | null;
  completedAt: string;
}

export interface PasswordResetRequest {
  id: string;
  driverId: string;
  driverName: string;
  driverEmail: string;
  driverPhone: string;
  accountRole?: 'driver' | 'admin' | 'co_admin';
  reason: string | null;
  status: 'pending' | 'completed';
  handledByAdminId: string | null;
  handledByAdminName: string | null;
  handledAt: string | null;
  createdAt: string;
}

export interface BlockedAddress {
  id: string;
  address: string;
  normalizedAddress: string;
  balanceOwed: number;
  reason: string;
  riderId: string | null;
  riderName: string | null;
  rideId: string | null;
  isBannedCustomer: boolean;
  createdAt: string;
  clearedAt: string | null;
  clearedByAdminId: string | null;
}

export interface RideRecord {
  id: string;
  riderId: string;
  riderName: string;
  riderPhone: string;
  isGuest: boolean;
  guestAdminApproved: boolean;
  driverId: string | null;
  driverName: string | null;
  requestedDriverId: string | null;
  isSpecialRequest: boolean;
  isScheduled: boolean;
  scheduledFor: string | null;
  scheduledAccepted: boolean;
  scheduledAcceptedAt?: string | null;
  scheduledActiveDispatchedAt?: string | null;
  scheduledReminder2hSentAt?: string | null;
  scheduledReminder2hStatus?: 'pending' | 'sent_sms' | 'sent_in_app' | 'skipped' | null;
  scheduledReminder2hMessage?: string | null;
  scheduledDispatchLeadMinutes?: number | null;
  scheduledRedispatch15mAt?: string | null;
  scheduledRedispatch15mDriverAckAt?: string | null;
  scheduledRedispatch15mRiderAckAt?: string | null;
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  pickupDistanceFromMansfield: number;
  dropoffAddress: string;
  dropoffLat: number;
  dropoffLng: number;
  dropoffDistanceFromMansfield: number;
  stops: RideStop[];
  currentStopIndex: number;
  distanceMiles: number;
  durationMinutes: number;
  driverPickupMinutes: number;
  driverPickupMiles: number;
  paymentMethod: PaymentMethod;
  cashPaidUpfront: boolean;
  receiptPreference: ReceiptPreference;
  cardLast4: string | null;
  cardBrand?: string | null;
  paymentProvider?: 'card' | 'cash' | 'square';
  squarePaymentId?: string | null;
  squareReceiptUrl?: string | null;
  squareRefundId?: string | null;
  status: RideStatus;
  cancelReason: CancelReason;
  cancelledBy: string | null;
  childSeatAcknowledged: boolean;
  riderOnWayOut: boolean;
  declinedByDriverIds: string[];
  acceptedAt: string | null;
  arrivedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  waitMinutes: number;
  waitFee: number;
  baseMileageFee: number;
  baseTimeFee: number;
  pickupDistanceFee: number;
  pickupZoneFee?: number;
  dropoffZoneFee?: number;
  outOfRangeFee: number;
  outOfRangeLabel: string | null;
  needsCarSeat?: boolean;
  carSeatFee?: number;
  cleanupFee?: number;
  vehicleDamageFee?: number;
  bookingFee: number;
  discountType: 'senior' | 'military' | 'vip' | 'mjsdds' | null;
  isVipRide?: boolean;
  isMjsddsRide?: boolean;
  discountAmount: number;
  cardProcessingFee: number;
  tipAmount: number;
  tipPercent: number | null;
  totalFare: number;
  driverShare: number;
  companyShare: number;
  cancelFee: number;
  cancelDriverShare: number;
  cancelCompanyShare: number;
  refundAmount: number;
  refundReason: string | null;
  refundStatus?: 'none' | 'approved_sent';
  refundApprovedBy?: string | null;
  refundIssuedAt?: string | null;
  receiptNumber?: string | null;
  refundReceiptNumber?: string | null;
  receiptSentAt?: string | null;
  receiptSmsStatus?: 'sent' | 'not_configured' | 'failed' | 'no_phone' | null;
  receiptEmailStatus?: 'sent' | 'not_configured' | 'failed' | 'no_email' | null;
  adminAdjustedNote: string | null;
  rating: number | null;
  ratingComment: string | null;
  businessDate: string;
  createdAt: string;
}

export interface CancellationLog {
  id: string;
  rideId: string;
  driverId: string | null;
  driverName: string | null;
  riderId: string;
  riderName: string;
  pickupAddress: string;
  reason:
    | 'no_child_seat'
    | 'no_show'
    | 'rider_cancelled'
    | 'rider_cancelled_in_motion'
    | 'rider_requested_after_arrival';
  childrenWithoutSeat?: number;
  attemptedEntryWithoutSeat?: boolean;
  isOutOfRange: boolean;
  totalFee: number;
  driverShare: number;
  companyShare: number;
  paymentMethod: PaymentMethod;
  unpaidBlocked: boolean;
  reviewedByAdminId: string | null;
  reviewedAt: string | null;
  adminNotes: string | null;
  createdAt: string;
}

export interface IncidentChargeRecord {
  id: string;
  rideId: string;
  riderId: string;
  riderName: string;
  driverId: string | null;
  driverName: string | null;
  type: 'cleanup' | 'vehicle_damage';
  status: 'reported' | 'charged' | 'unpaid_blocked';
  driverNotes: string;
  vendorName: string | null;
  quoteNotes: string | null;
  amount: number;
  driverShare: number;
  companyShare: number;
  squarePaymentId: string | null;
  createdAt: string;
  chargedAt: string | null;
  chargedByAdminId: string | null;
  chargedByAdminName: string | null;
}

export interface ChatMessage {
  id: string;
  threadKey: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  rideId: string | null;
  message: string;
  senderPhone?: string | null; // Customer phone shown ONLY to online Supervisors (Jack & Mandi); NEVER populated for admins
  relayNumber?: string; // ONLY populated internally; masked/stripped for customers
  createdAt: string;
}

export type ChatSessionStatus = 'ringing' | 'active' | 'queued' | 'closed';

export interface ChatSession {
  threadKey: string;
  customerId: string;
  customerName: string;
  customerRole: UserRole;
  customerPhone?: string | null; // Customer phone shown ONLY to online Supervisors (Jack & Mandi); stripped for customers
  rideId: string | null;
  lastMessage: string;
  status: ChatSessionStatus;
  assignedAdminId: string | null;
  assignedAdminName: string | null;
  linkedAdminPhone?: string | null; // Always masked (•••-•••-XXXX) for display; stripped for customers
  queuedAt: string;
  acceptedAt: string | null;
  updatedAt: string;
}

export interface SettlementRecord {
  id: string;
  receiptNumber?: string | null;
  driverId: string;
  driverName: string;
  businessDate: string;
  type: 'end_of_day' | 'mid_day_cashout';
  creditEarned: number;
  cashCollected: number;
  netAmount: number; // positive = company owes driver; negative = driver owes company
  payoutMethod:
    | 'direct_settlement'
    | 'cash_pickup'
    | 'cash_paid_to_admin';
  atmFee: number;
  status: 'pending' | 'paid';
  payoutDestinationLabel?: string | null;
  selfCheckout?: boolean;
  markedPaidByAdminId: string | null;
  markedPaidAt: string | null;
  createdAt: string;
}

export interface EmployeeOption {
  id: string;
  name: string;
  roleLabel: string;
}

export interface FareQuoteInput {
  pickupLat: number;
  pickupLng: number;
  dropoffLat: number;
  dropoffLng: number;
  stops?: Array<{ lat: number; lng: number }>;
  driverPickupMinutes?: number;
  driverPickupMiles?: number;
  paymentMethod: PaymentMethod;
  tipPercent?: number | null;
  customTipAmount?: number;
  seniorDiscount?: boolean;
  militaryDiscount?: boolean;
  isVip?: boolean;
  isMjsdds?: boolean;
  mjsddsDiscountAmount?: number;
  waitMinutes?: number;
  needsCarSeat?: boolean;
  isSupervisorVetSrDriver?: boolean;
}

export interface FareQuoteResult {
  distanceMiles: number;
  durationMinutes: number;
  pickupDistanceFromMansfield: number;
  dropoffDistanceFromMansfield: number;
  isPickupOutOfRange: boolean;
  isDropoffOutOfRange: boolean;
  mileageRatePerMile: number;
  inZoneMiles?: number;
  outZoneMiles?: number;
  inZoneMileageFee?: number;
  outZoneMileageFee?: number;
  baseMileageFee: number;
  baseTimeFee: number;
  pickupDistanceFee: number;
  pickupZoneFee: number;
  dropoffZoneFee: number;
  outOfRangeFee: number;
  outOfRangeLabel: string | null;
  carSeatFee: number;
  bookingFee: number;
  waitFee: number;
  estimatedTripFare: number;
  discountType: 'senior' | 'military' | 'vip' | 'mjsdds' | null;
  discountAmount: number;
  isSeniorOrVeteranFare?: boolean;
  isSupervisorVetSrFullPayout?: boolean;
  isVipFullDriverPayout?: boolean;
  isMjsddsFullDriverPayout?: boolean;
  companyAssumedCharityFees?: number;
  flatFirst30Fee?: number;
  extraMilesOver30?: number;
  extraInZoneMilesOver30?: number;
  extraOutZoneMilesOver30?: number;
  extraMileageRatePerMile?: number;
  extraMileageFee?: number;
  subtotalBeforeCardFeeAndTip: number;
  cardProcessingFee: number;
  tipAmount: number;
  cashRoundingDelta?: number;
  totalFare: number;
  driverShare: number;
  companyShare: number;
}

export type AdminActivityCategory =
  | 'refund_billing'
  | 'queue_override'
  | 'driver_status'
  | 'onboarding_docs'
  | 'guest_approval'
  | 'blocks_discounts'
  | 'security_auth';

export interface AdminActivityLog {
  id: string;
  adminId: string;
  adminName: string;
  adminRole: 'admin' | 'co_admin';
  category: AdminActivityCategory;
  action: string;
  targetType: 'ride' | 'driver' | 'rider' | 'block' | 'settlement' | 'admin' | 'system';
  targetId: string | null;
  targetName: string | null;
  summary: string;
  reason: string | null;
  metadata?: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface AppStateSnapshot {
  serverTime: string;
  businessDate: string;
  companyContact: string;
  users: UserAccount[];
  drivers: DriverProfile[];
  rides: RideRecord[];
  blockedAddresses: BlockedAddress[];
  cancellationLogs: CancellationLog[];
  incidentCharges?: IncidentChargeRecord[];
  chatMessages: ChatMessage[];
  chatSessions: ChatSession[];
  settlements: SettlementRecord[];
  passwordResetRequests: PasswordResetRequest[];
  adminActivityLogs?: AdminActivityLog[];
  driverSafetyChecklists?: DriverSafetyChecklistRecord[];
  employees: EmployeeOption[];
  onlineAdmins: Array<{
    id: string;
    name: string;
    role: 'admin' | 'co_admin';
    title: string;
    phone?: string; // Stripped for non-admin views (masked from customers)
    isAlsoDriver: boolean;
    isOnline: boolean;
  }>;
}

export type AdminTransactionRange = 'daily' | '90d' | '12m';

export type AdminTransactionType = 'ride_payment' | 'refund' | 'driver_payout';

export interface AdminTransactionRecord {
  id: string;
  transactionNumber: string;
  paymentTxnId: string | null;
  referenceId: string;
  rideId: string | null;
  type: AdminTransactionType;
  occurredAt: string;
  businessDate: string;
  paymentMethod: string;
  amount: number;
  refundedAmount: number;
  remainingRefundable: number;
  status: string;
  riderId: string | null;
  riderName: string | null;
  driverId: string | null;
  driverName: string | null;
  licensePlate: string | null;
  routeSummary: string | null;
  notes: string | null;
  refundStatus?: 'none' | 'approved_sent';
  refundApprovedBy?: string | null;
  refundReceiptNumber?: string | null;
  ageDays: number;
  isArchivedAfter90Days: boolean;
  canRefund: boolean;
}

export interface AdminTransactionsResponse {
  ok: boolean;
  range: AdminTransactionRange;
  businessDate?: string;
  isMainAdmin: boolean;
  retentionDays: number;
  cutoffDate: string;
  totalCount: number;
  archivedCount: number;
  summary: {
    grossVolume: number;
    totalRefunded: number;
    totalPayouts: number;
  };
  transactions: AdminTransactionRecord[];
}

export interface SquarePublicConfig {
  configured: boolean;
  environment: 'production';
  applicationId: string | null;
  locationId: string | null;
  locationName: string | null;
  sdkUrl: string;
  environmentMismatch?: boolean;
  missingFields?: string[];
  error?: string | null;
}

export interface LaunchReadinessSnapshot {
  ok: boolean;
  payments: {
    cardCheckoutEnabled: boolean;
    payoutMode: 'manual';
  };
  square: {
    configured: boolean;
    connected: boolean;
    environment: 'production';
    hasAccessToken: boolean;
    hasApplicationId: boolean;
    hasLocationId: boolean;
    hasEnvironment: boolean;
    locationId: string | null;
    locationName: string | null;
    cardProcessingEnabled: boolean;
    environmentMismatch: boolean;
    error: string | null;
  };
  appUrl: {
    configured: boolean;
    value: string | null;
    suggestedOrigin: string;
    publicDomain?: string;
    hostingOrigin?: string | null;
  };
  firebase: {
    configured: boolean;
    projectId: string | null;
    firestoreDatabaseId: string | null;
    firebaseWebUrl: string | null;
  };
  admins: Array<{
    id: string;
    name: string;
    role: UserRole;
    hasPassword: boolean;
    mustChangePassword: boolean;
    hasPhone: boolean;
  }>;
  drivers: Array<{
    userId: string;
    name: string;
    employmentStatus: string;
    isApproved: boolean;
    hasPassword: boolean;
    mustChangePassword: boolean;
  }>;
  database: {
    engine: string;
    fileSizeBytes: number;
    counts: {
      users: number;
      drivers: number;
      rides: number;
      transactions: number;
    };
    ephemeralHostingWarning: boolean;
  };
}
