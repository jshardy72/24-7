import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { WebSocketServer, WebSocket } from 'ws';
import Stripe from 'stripe';
import {
  calculateRideQuote,
  calculateCancellationFee,
  normalizeAddress,
  resolveAddressCoordinates,
  round2,
  getBusinessDateString,
  COMPANY_CONTACT_PHONE,
  HIDDEN_ADMIN_CHAT_RELAY,
  JACK_HARDY_PHONE,
  CASH_PAYOUT_ATM_FEE,
  WAIT_RATE_PER_MIN,
  FREE_WAIT_MINUTES,
  DOWNTOWN_MANSFIELD,
  SERVICE_RADIUS_MILES,
  ZIP_CODE_CENTROIDS,
  extractZipCode,
  combineStreetAndZip,
  haversineMiles,
  estimateLegMetrics,
  isSupervisorVetSrDriver,
  isDriverRegularQueueEligible,
  isDriverVipQueueEligible,
  isVipRideRecord,
  canDriverReceiveRide,
  PRESET_LOCATIONS,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
  getScheduledDispatchOpenAt,
  isScheduledRideReadyForDispatch,
} from './src/shared/pricing';

import {
  normalizePhoneDigits,
  validatePasswordStrength,
} from './src/shared/passwordPolicy';
import type {
  AdminActivityCategory,
  AdminActivityLog,
  AdminTransactionRange,
  AdminTransactionRecord,
  AdminTransactionType,
  AppStateSnapshot,
  BlockedAddress,
  CancellationLog,
  ChatMessage,
  ChatSession,
  DriverSafetyChecklistRecord,
  ChatSessionStatus,
  DriverDocumentReminder,
  DriverProfile,
  DriverStatus,
  PasswordResetRequest,
  RideRecord,
  RideStop,
  SettlementRecord,
  UserAccount,
  UserRole,
} from './src/shared/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(path.join(DATA_DIR, 'rideshare.db'));
db.pragma('journal_mode = WAL');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      adminTitle TEXT,
      isAlsoDriver INTEGER DEFAULT 0,
      homeAddress TEXT DEFAULT '',
      cardLast4 TEXT,
      cardBrand TEXT,
      seniorDiscount INTEGER DEFAULT 0,
      militaryDiscount INTEGER DEFAULT 0,
      preferredDriverId TEXT,
      isBlocked INTEGER DEFAULT 0,
      unpaidBalance REAL DEFAULT 0,
      isBanned INTEGER DEFAULT 0,
      referredByName TEXT,
      referredByEmployee TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drivers (
      userId TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      isAdminDriver INTEGER DEFAULT 0,
      adminTitle TEXT,
      vehicleMake TEXT NOT NULL,
      vehicleModel TEXT NOT NULL,
      vehicleYear INTEGER NOT NULL,
      vehicleColor TEXT NOT NULL,
      licensePlate TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'offline',
      queuePosition INTEGER NOT NULL DEFAULT 99,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      ratingAvg REAL NOT NULL DEFAULT 5.0,
      ratingCount INTEGER NOT NULL DEFAULT 0,
      defaultNavApp TEXT NOT NULL DEFAULT 'google_maps',
      isApproved INTEGER NOT NULL DEFAULT 0,
      licenseDocStatus TEXT NOT NULL DEFAULT 'missing',
      licenseExpiry TEXT,
      licenseFileName TEXT,
      insuranceDocStatus TEXT NOT NULL DEFAULT 'missing',
      insuranceExpiry TEXT,
      insuranceFileName TEXT,
      registrationDocStatus TEXT NOT NULL DEFAULT 'missing',
      registrationExpiry TEXT,
      registrationFileName TEXT,
      dailyCreditEarned REAL NOT NULL DEFAULT 0,
      dailyCashCollected REAL NOT NULL DEFAULT 0,
      dailyTips REAL NOT NULL DEFAULT 0,
      dailyOutOfRangeFees REAL NOT NULL DEFAULT 0,
      dailyCompanyShare REAL NOT NULL DEFAULT 0,
      dailyBookingFees REAL NOT NULL DEFAULT 0,
      cashPayoutRequested INTEGER NOT NULL DEFAULT 0,
      cashPayoutAtmFee REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS blocked_addresses (
      id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      normalizedAddress TEXT NOT NULL,
      balanceOwed REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      riderId TEXT,
      riderName TEXT,
      rideId TEXT,
      isBannedCustomer INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      clearedAt TEXT,
      clearedByAdminId TEXT
    );

    CREATE TABLE IF NOT EXISTS rides (
      id TEXT PRIMARY KEY,
      riderId TEXT NOT NULL,
      riderName TEXT NOT NULL,
      riderPhone TEXT NOT NULL,
      isGuest INTEGER NOT NULL DEFAULT 0,
      guestAdminApproved INTEGER NOT NULL DEFAULT 1,
      driverId TEXT,
      driverName TEXT,
      requestedDriverId TEXT,
      isSpecialRequest INTEGER NOT NULL DEFAULT 0,
      isScheduled INTEGER NOT NULL DEFAULT 0,
      scheduledFor TEXT,
      scheduledAccepted INTEGER NOT NULL DEFAULT 0,
      pickupAddress TEXT NOT NULL,
      pickupLat REAL NOT NULL,
      pickupLng REAL NOT NULL,
      pickupDistanceFromMansfield REAL NOT NULL,
      dropoffAddress TEXT NOT NULL,
      dropoffLat REAL NOT NULL,
      dropoffLng REAL NOT NULL,
      dropoffDistanceFromMansfield REAL NOT NULL,
      stopsJson TEXT NOT NULL DEFAULT '[]',
      currentStopIndex INTEGER NOT NULL DEFAULT -1,
      distanceMiles REAL NOT NULL,
      durationMinutes INTEGER NOT NULL,
      driverPickupMinutes INTEGER NOT NULL DEFAULT 0,
      driverPickupMiles REAL NOT NULL DEFAULT 0,
      paymentMethod TEXT NOT NULL,
      cashPaidUpfront INTEGER NOT NULL DEFAULT 0,
      receiptPreference TEXT NOT NULL DEFAULT 'both',
      cardLast4 TEXT,
      squareTransactionId TEXT,
      status TEXT NOT NULL,
      cancelReason TEXT,
      cancelledBy TEXT,
      childSeatAcknowledged INTEGER NOT NULL DEFAULT 0,
      riderOnWayOut INTEGER NOT NULL DEFAULT 0,
      declinedByJson TEXT NOT NULL DEFAULT '[]',
      acceptedAt TEXT,
      arrivedAt TEXT,
      startedAt TEXT,
      completedAt TEXT,
      waitMinutes REAL NOT NULL DEFAULT 0,
      waitFee REAL NOT NULL DEFAULT 0,
      baseMileageFee REAL NOT NULL DEFAULT 0,
      baseTimeFee REAL NOT NULL DEFAULT 0,
      pickupDistanceFee REAL NOT NULL DEFAULT 0,
      outOfRangeFee REAL NOT NULL DEFAULT 0,
      outOfRangeLabel TEXT,
      bookingFee REAL NOT NULL DEFAULT 3.5,
      discountType TEXT,
      discountAmount REAL NOT NULL DEFAULT 0,
      squareProcessingFee REAL NOT NULL DEFAULT 0,
      tipAmount REAL NOT NULL DEFAULT 0,
      tipPercent REAL,
      totalFare REAL NOT NULL DEFAULT 0,
      driverShare REAL NOT NULL DEFAULT 0,
      companyShare REAL NOT NULL DEFAULT 0,
      cancelFee REAL NOT NULL DEFAULT 0,
      cancelDriverShare REAL NOT NULL DEFAULT 0,
      cancelCompanyShare REAL NOT NULL DEFAULT 0,
      refundAmount REAL NOT NULL DEFAULT 0,
      refundReason TEXT,
      adminAdjustedNote TEXT,
      rating INTEGER,
      ratingComment TEXT,
      businessDate TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cancellation_logs (
      id TEXT PRIMARY KEY,
      rideId TEXT NOT NULL,
      driverId TEXT,
      driverName TEXT,
      riderId TEXT NOT NULL,
      riderName TEXT NOT NULL,
      pickupAddress TEXT NOT NULL,
      reason TEXT NOT NULL,
      childrenWithoutSeat INTEGER NOT NULL DEFAULT 1,
      attemptedEntryWithoutSeat INTEGER NOT NULL DEFAULT 0,
      isOutOfRange INTEGER NOT NULL DEFAULT 0,
      totalFee REAL NOT NULL,
      driverShare REAL NOT NULL,
      companyShare REAL NOT NULL,
      paymentMethod TEXT NOT NULL,
      unpaidBlocked INTEGER NOT NULL DEFAULT 0,
      reviewedByAdminId TEXT,
      reviewedAt TEXT,
      adminNotes TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      threadKey TEXT NOT NULL,
      senderId TEXT NOT NULL,
      senderName TEXT NOT NULL,
      senderRole TEXT NOT NULL,
      rideId TEXT,
      message TEXT NOT NULL,
      relayNumber TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_sessions (
      threadKey TEXT PRIMARY KEY,
      customerId TEXT NOT NULL,
      customerName TEXT NOT NULL,
      customerRole TEXT NOT NULL,
      rideId TEXT,
      lastMessage TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ringing',
      assignedAdminId TEXT,
      assignedAdminName TEXT,
      linkedAdminPhone TEXT,
      queuedAt TEXT NOT NULL,
      acceptedAt TEXT,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settlements (
      id TEXT PRIMARY KEY,
      driverId TEXT NOT NULL,
      driverName TEXT NOT NULL,
      businessDate TEXT NOT NULL,
      type TEXT NOT NULL,
      creditEarned REAL NOT NULL,
      cashCollected REAL NOT NULL,
      netAmount REAL NOT NULL,
      payoutMethod TEXT NOT NULL,
      atmFee REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      markedPaidByAdminId TEXT,
      markedPaidAt TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id TEXT PRIMARY KEY,
      driverId TEXT NOT NULL,
      driverName TEXT NOT NULL,
      driverEmail TEXT NOT NULL,
      driverPhone TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      handledByAdminId TEXT,
      handledByAdminName TEXT,
      handledAt TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `);

  // Idempotent column migrations for existing databases
  const userCols = (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  if (!userCols.includes('passwordHash')) {
    db.exec('ALTER TABLE users ADD COLUMN passwordHash TEXT');
  }
  if (!userCols.includes('mustChangePassword')) {
    db.exec('ALTER TABLE users ADD COLUMN mustChangePassword INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.includes('adminOnline')) {
    db.exec('ALTER TABLE users ADD COLUMN adminOnline INTEGER NOT NULL DEFAULT 1');
  }
  if (!userCols.includes('cardAuthorized')) {
    db.exec('ALTER TABLE users ADD COLUMN cardAuthorized INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.includes('idType')) {
    db.exec('ALTER TABLE users ADD COLUMN idType TEXT');
  }
  if (!userCols.includes('idDob')) {
    db.exec('ALTER TABLE users ADD COLUMN idDob TEXT');
  }
  if (!userCols.includes('idExpirationDate')) {
    db.exec('ALTER TABLE users ADD COLUMN idExpirationDate TEXT');
  }
  if (!userCols.includes('idVerified')) {
    db.exec('ALTER TABLE users ADD COLUMN idVerified INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.includes('idRedactedImage')) {
    db.exec('ALTER TABLE users ADD COLUMN idRedactedImage TEXT');
  }
  if (!userCols.includes('oneTimeResetPending')) {
    db.exec('ALTER TABLE users ADD COLUMN oneTimeResetPending INTEGER NOT NULL DEFAULT 0');
  }
  if (!userCols.includes('billingAddress')) {
    db.exec("ALTER TABLE users ADD COLUMN billingAddress TEXT NOT NULL DEFAULT ''");
  }
  if (!userCols.includes('facePhoto')) {
    db.exec('ALTER TABLE users ADD COLUMN facePhoto TEXT');
  }

  const pwReqCols = (
    db.prepare('PRAGMA table_info(password_reset_requests)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (pwReqCols.length > 0 && !pwReqCols.includes('accountRole')) {
    db.exec("ALTER TABLE password_reset_requests ADD COLUMN accountRole TEXT NOT NULL DEFAULT 'driver'");
  }

  // Backfill seeded demo riders with valid verified ID metadata, billing address & card authorization if not set
  db.exec(`
    UPDATE users
    SET cardAuthorized = CASE WHEN cardLast4 IS NOT NULL AND cardLast4 != '' THEN 1 ELSE cardAuthorized END,
        billingAddress = CASE WHEN billingAddress IS NULL OR billingAddress = '' THEN homeAddress ELSE billingAddress END,
        idType = COALESCE(idType, 'State Driver License'),
        idDob = COALESCE(idDob, '1988-05-14'),
        idExpirationDate = COALESCE(idExpirationDate, '2029-12-31'),
        idVerified = 1
    WHERE id IN ('rider-1', 'rider-2', 'rider-3')
  `);

  const driverCols = (
    db.prepare('PRAGMA table_info(drivers)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!driverCols.includes('inPersonVerifiedByAdmin')) {
    db.exec('ALTER TABLE drivers ADD COLUMN inPersonVerifiedByAdmin TEXT');
  }
  if (!driverCols.includes('inPersonVerifiedAt')) {
    db.exec('ALTER TABLE drivers ADD COLUMN inPersonVerifiedAt TEXT');
  }
  if (!driverCols.includes('driverLicenseNumber')) {
    db.exec('ALTER TABLE drivers ADD COLUMN driverLicenseNumber TEXT');
  }
  if (!driverCols.includes('employmentStatus')) {
    db.exec("ALTER TABLE drivers ADD COLUMN employmentStatus TEXT NOT NULL DEFAULT 'new_hire'");
  }
  if (!driverCols.includes('employmentStatusReason')) {
    db.exec('ALTER TABLE drivers ADD COLUMN employmentStatusReason TEXT');
  }
  if (!driverCols.includes('employmentStatusUpdatedBy')) {
    db.exec('ALTER TABLE drivers ADD COLUMN employmentStatusUpdatedBy TEXT');
  }
  if (!driverCols.includes('employmentStatusUpdatedAt')) {
    db.exec('ALTER TABLE drivers ADD COLUMN employmentStatusUpdatedAt TEXT');
  }
  if (!driverCols.includes('blockedFromAllApps')) {
    db.exec('ALTER TABLE drivers ADD COLUMN blockedFromAllApps INTEGER NOT NULL DEFAULT 0');
  }
  if (!driverCols.includes('subcontractorAcknowledged')) {
    db.exec('ALTER TABLE drivers ADD COLUMN subcontractorAcknowledged INTEGER NOT NULL DEFAULT 1');
  }
  if (!driverCols.includes('driverDob')) {
    db.exec('ALTER TABLE drivers ADD COLUMN driverDob TEXT');
  }
  if (!driverCols.includes('insuranceCompanyName')) {
    db.exec('ALTER TABLE drivers ADD COLUMN insuranceCompanyName TEXT');
  }
  if (!driverCols.includes('insurancePolicyNumber')) {
    db.exec('ALTER TABLE drivers ADD COLUMN insurancePolicyNumber TEXT');
  }
  if (!driverCols.includes('insuranceCoverageStart')) {
    db.exec('ALTER TABLE drivers ADD COLUMN insuranceCoverageStart TEXT');
  }
  if (!driverCols.includes('docsExpiredLocked')) {
    db.exec('ALTER TABLE drivers ADD COLUMN docsExpiredLocked INTEGER NOT NULL DEFAULT 0');
  }
  if (!driverCols.includes('lastLocationUpdatedAt')) {
    db.exec('ALTER TABLE drivers ADD COLUMN lastLocationUpdatedAt TEXT');
  }
  if (!driverCols.includes('locateRequestedAt')) {
    db.exec('ALTER TABLE drivers ADD COLUMN locateRequestedAt TEXT');
  }

  const settlementCols = (
    db.prepare('PRAGMA table_info(settlements)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!settlementCols.includes('payoutDestinationLabel')) {
    db.exec('ALTER TABLE settlements ADD COLUMN payoutDestinationLabel TEXT');
  }
  if (!settlementCols.includes('selfCheckout')) {
    db.exec('ALTER TABLE settlements ADD COLUMN selfCheckout INTEGER NOT NULL DEFAULT 0');
  }
  if (!settlementCols.includes('receiptNumber')) {
    db.exec('ALTER TABLE settlements ADD COLUMN receiptNumber TEXT');
  }

  const rideRefundCols = (
    db.prepare('PRAGMA table_info(rides)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!rideRefundCols.includes('refundStatus')) {
    db.exec("ALTER TABLE rides ADD COLUMN refundStatus TEXT NOT NULL DEFAULT 'none'");
  }
  if (!rideRefundCols.includes('refundApprovedBy')) {
    db.exec('ALTER TABLE rides ADD COLUMN refundApprovedBy TEXT');
  }
  if (!rideRefundCols.includes('refundIssuedAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN refundIssuedAt TEXT');
  }
  if (!rideRefundCols.includes('receiptNumber')) {
    db.exec('ALTER TABLE rides ADD COLUMN receiptNumber TEXT');
  }
  if (!rideRefundCols.includes('refundReceiptNumber')) {
    db.exec('ALTER TABLE rides ADD COLUMN refundReceiptNumber TEXT');
  }

  const userColsVip = (
    db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!userColsVip.includes('isVip')) {
    db.exec('ALTER TABLE users ADD COLUMN isVip INTEGER NOT NULL DEFAULT 0');
    // Automatically migrate any previously marked Senior or Veteran rider accounts into VIP
    db.exec('UPDATE users SET isVip = 1 WHERE seniorDiscount = 1 OR militaryDiscount = 1');
  }
  // Enforce VIP 100% Driver / $0 Company & exempt from booking/card fees on any stored VIP rides
  db.exec(`
    UPDATE rides
    SET bookingFee = 0,
        squareProcessingFee = 0,
        driverShare = totalFare,
        companyShare = 0,
        cancelDriverShare = cancelFee,
        cancelCompanyShare = 0
    WHERE discountType IN ('vip', 'senior', 'military')
  `);
  // Scrub any stored card details from users (no payment info stored on platform)
  db.exec(`
    UPDATE users
    SET cardLast4 = NULL,
        cardBrand = NULL,
        cardAuthorized = 0
  `);

  const driverColsQueue = (
    db.prepare('PRAGMA table_info(drivers)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!driverColsQueue.includes('regularRidesApproved')) {
    db.exec('ALTER TABLE drivers ADD COLUMN regularRidesApproved INTEGER NOT NULL DEFAULT 1');
  }
  if (!driverColsQueue.includes('vipRidesApproved')) {
    db.exec('ALTER TABLE drivers ADD COLUMN vipRidesApproved INTEGER NOT NULL DEFAULT 0');
    // ONLY Jack Hardy (admin-2) and Mandi Bonnette (admin-1) are automatically dispatched for VIP rides by default
    db.exec(
      "UPDATE drivers SET regularRidesApproved = 1, vipRidesApproved = 1 WHERE userId IN ('admin-1', 'admin-2')"
    );
  } else {
    // Always guarantee Jack & Mandi remain enabled for both Regular & VIP queues (unless explicitly set vipOnly)
    db.exec(
      "UPDATE drivers SET vipRidesApproved = 1 WHERE userId IN ('admin-1', 'admin-2')"
    );
  }
  if (!driverColsQueue.includes('vipOnly')) {
    db.exec('ALTER TABLE drivers ADD COLUMN vipOnly INTEGER NOT NULL DEFAULT 0');
  }

  const rideCols = (
    db.prepare('PRAGMA table_info(rides)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!rideCols.includes('paymentProvider')) {
    db.exec("ALTER TABLE rides ADD COLUMN paymentProvider TEXT NOT NULL DEFAULT 'card'");
  }
  if (!rideCols.includes('stripePaymentIntentId')) {
    db.exec('ALTER TABLE rides ADD COLUMN stripePaymentIntentId TEXT');
  }
  if (!rideCols.includes('stripeChargeId')) {
    db.exec('ALTER TABLE rides ADD COLUMN stripeChargeId TEXT');
  }
  if (!rideCols.includes('stripeTransferId')) {
    db.exec('ALTER TABLE rides ADD COLUMN stripeTransferId TEXT');
  }
  if (!rideCols.includes('stripeReceiptUrl')) {
    db.exec('ALTER TABLE rides ADD COLUMN stripeReceiptUrl TEXT');
  }
  if (!rideCols.includes('stripeRefundId')) {
    db.exec('ALTER TABLE rides ADD COLUMN stripeRefundId TEXT');
  }

  const driverColsStripe = (
    db.prepare('PRAGMA table_info(drivers)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!driverColsStripe.includes('stripeAccountId')) {
    db.exec('ALTER TABLE drivers ADD COLUMN stripeAccountId TEXT');
  }
  if (!driverColsStripe.includes('stripeOnboardingComplete')) {
    db.exec('ALTER TABLE drivers ADD COLUMN stripeOnboardingComplete INTEGER NOT NULL DEFAULT 0');
  }
  if (!driverColsStripe.includes('stripeChargesEnabled')) {
    db.exec('ALTER TABLE drivers ADD COLUMN stripeChargesEnabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!driverColsStripe.includes('stripePayoutsEnabled')) {
    db.exec('ALTER TABLE drivers ADD COLUMN stripePayoutsEnabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!driverColsStripe.includes('stripeAccountStatus')) {
    db.exec("ALTER TABLE drivers ADD COLUMN stripeAccountStatus TEXT NOT NULL DEFAULT 'not_connected'");
  }
  if (!driverColsStripe.includes('stripeConnectedAt')) {
    db.exec('ALTER TABLE drivers ADD COLUMN stripeConnectedAt TEXT');
  }

  const settlementColsStripe = (
    db.prepare('PRAGMA table_info(settlements)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!settlementColsStripe.includes('stripeTransferId')) {
    db.exec('ALTER TABLE settlements ADD COLUMN stripeTransferId TEXT');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS used_stripe_intents (
      paymentIntentId TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      referenceId TEXT NOT NULL,
      amountCents INTEGER NOT NULL,
      createdAt TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS driver_status_logs (
      id TEXT PRIMARY KEY,
      driverId TEXT NOT NULL,
      driverName TEXT NOT NULL,
      previousStatus TEXT NOT NULL,
      newStatus TEXT NOT NULL,
      blockedFromAllApps INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      changedByAdminId TEXT NOT NULL,
      changedByAdminName TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS driver_doc_reminders (
      id TEXT PRIMARY KEY,
      driverId TEXT NOT NULL,
      docType TEXT NOT NULL,
      expiryDate TEXT NOT NULL,
      milestoneDays INTEGER NOT NULL,
      message TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      UNIQUE(driverId, docType, expiryDate, milestoneDays)
    );

    CREATE TABLE IF NOT EXISTS admin_activity_logs (
      id TEXT PRIMARY KEY,
      adminId TEXT NOT NULL,
      adminName TEXT NOT NULL,
      adminRole TEXT NOT NULL,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      targetType TEXT NOT NULL,
      targetId TEXT,
      targetName TEXT,
      summary TEXT NOT NULL,
      reason TEXT,
      metadataJson TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_activity_created
      ON admin_activity_logs(createdAt DESC);

    CREATE TABLE IF NOT EXISTS archived_transactions (
      id TEXT PRIMARY KEY,
      transactionNumber TEXT NOT NULL,
      paymentTxnId TEXT,
      referenceId TEXT NOT NULL,
      rideId TEXT,
      type TEXT NOT NULL,
      occurredAt TEXT NOT NULL,
      businessDate TEXT NOT NULL,
      paymentMethod TEXT NOT NULL,
      amount REAL NOT NULL,
      refundedAmount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      riderId TEXT,
      riderName TEXT,
      driverId TEXT,
      driverName TEXT,
      licensePlate TEXT,
      routeSummary TEXT,
      notes TEXT,
      refundStatus TEXT DEFAULT 'none',
      refundApprovedBy TEXT,
      refundReceiptNumber TEXT,
      archivedAt TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_archived_txns_occurred
      ON archived_transactions(occurredAt DESC);

    CREATE INDEX IF NOT EXISTS idx_archived_txns_number
      ON archived_transactions(transactionNumber);

    CREATE TABLE IF NOT EXISTS driver_safety_checklists (
      id TEXT PRIMARY KEY,
      driverId TEXT NOT NULL,
      driverName TEXT NOT NULL,
      vehicleSummary TEXT NOT NULL,
      licensePlate TEXT NOT NULL,
      businessDate TEXT NOT NULL,
      tiresAndBrakesOk INTEGER NOT NULL DEFAULT 0,
      lightsAndSignalsOk INTEGER NOT NULL DEFAULT 0,
      seatbeltsAndRestraintsOk INTEGER NOT NULL DEFAULT 0,
      mirrorsAndWindshieldOk INTEGER NOT NULL DEFAULT 0,
      interiorCleanAndOdorFreeOk INTEGER NOT NULL DEFAULT 0,
      allPassed INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      completedAt TEXT NOT NULL,
      UNIQUE(driverId, businessDate)
    );

    CREATE INDEX IF NOT EXISTS idx_safety_checklists_date
      ON driver_safety_checklists(businessDate DESC, completedAt DESC);

    CREATE INDEX IF NOT EXISTS idx_safety_checklists_driver_date
      ON driver_safety_checklists(driverId, businessDate);
  `);

  const activityCount = (
    db.prepare('SELECT COUNT(*) as c FROM admin_activity_logs').get() as { c: number }
  ).c;
  if (activityCount === 0) {
    const t3 = new Date(Date.now() - 1000 * 60 * 95).toISOString();
    const t2 = new Date(Date.now() - 1000 * 60 * 52).toISOString();
    const t1 = new Date(Date.now() - 1000 * 60 * 18).toISOString();
    const insertSeedLog = db.prepare(`
      INSERT INTO admin_activity_logs (
        id, adminId, adminName, adminRole, category, action, targetType, targetId, targetName, summary, reason, metadataJson, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertSeedLog.run(
      'act-seed-1',
      'admin-2',
      'Jack Hardy',
      'admin',
      'onboarding_docs',
      'Driver Documents Verified',
      'driver',
      'driver-1',
      'Marcus Cole',
      "Verified Driver's License (OH-DL-482910), Progressive Auto Insurance, and Registration in Onboarding Portal.",
      'In-person inspection completed at Mansfield office',
      JSON.stringify({ licenseNumber: 'OH-DL-482910', insurancePolicy: 'PRG-OH-904821' }),
      t3
    );
    insertSeedLog.run(
      'act-seed-2',
      'admin-2',
      'Jack Hardy',
      'admin',
      'blocks_discounts',
      'Rider 20% Discount Updated',
      'rider',
      'rider-2',
      'Robert Miller',
      'Enabled Admin-Only Veteran Discount ($10 flat first 30 miles — 100% to driver, 50% rate after 30 miles, $0 time/platform/card fees).',
      'Verified military ID in person',
      JSON.stringify({ seniorDiscount: false, militaryDiscount: true }),
      t2
    );
    insertSeedLog.run(
      'act-seed-3',
      'admin-1',
      'Mandi Bonnette',
      'co_admin',
      'queue_override',
      'Driver Queue Verified',
      'driver',
      'driver-1',
      'Marcus Cole',
      'Confirmed priority #1 dispatch placement for Downtown Mansfield (30 N Diamond St) fleet rotation.',
      'Morning rush coverage alignment',
      JSON.stringify({ queuePosition: 1, status: 'available' }),
      t1
    );
  }

  // Ensure Main Admin Jack Hardy (6145124390) telephone number stays synced across users & drivers
  db.prepare("UPDATE users SET phone = '614-512-4390', role = 'admin' WHERE id = 'admin-2'").run();
  db.prepare("UPDATE drivers SET phone = '614-512-4390' WHERE userId = 'admin-2'").run();

  // Backfill Admin-only Driver's License numbers, DOB, and Insurance Policy records on seeded drivers where missing
  db.exec(`
    UPDATE drivers
    SET
      driverLicenseNumber = CASE userId
        WHEN 'admin-1' THEN 'OH-DL-863101'
        WHEN 'admin-2' THEN 'OH-DL-419202'
        WHEN 'driver-1' THEN 'OH-DL-482910'
        WHEN 'driver-2' THEN 'OH-DL-739204'
        WHEN 'driver-3' THEN 'OH-DL-615482'
        ELSE COALESCE(driverLicenseNumber, 'OH-DL-PENDING')
      END,
      driverDob = COALESCE(NULLIF(driverDob, ''), CASE userId
        WHEN 'admin-1' THEN '1984-04-18'
        WHEN 'admin-2' THEN '1981-09-22'
        WHEN 'driver-1' THEN '1988-03-14'
        WHEN 'driver-2' THEN '1991-07-29'
        WHEN 'driver-3' THEN '1986-11-05'
        ELSE '1990-01-01'
      END),
      insuranceCompanyName = COALESCE(NULLIF(insuranceCompanyName, ''), CASE userId
        WHEN 'admin-1' THEN 'Progressive Commercial'
        WHEN 'admin-2' THEN 'State Farm Auto'
        WHEN 'driver-1' THEN 'Progressive Auto'
        WHEN 'driver-2' THEN 'State Farm Commercial'
        WHEN 'driver-3' THEN 'GEICO Auto'
        ELSE 'Progressive Auto'
      END),
      insurancePolicyNumber = COALESCE(NULLIF(insurancePolicyNumber, ''), CASE userId
        WHEN 'admin-1' THEN 'PRG-OH-863001'
        WHEN 'admin-2' THEN 'SFM-OH-419202'
        WHEN 'driver-1' THEN 'PRG-OH-904821'
        WHEN 'driver-2' THEN 'SFM-OH-773410'
        WHEN 'driver-3' THEN 'GCO-OH-209155'
        ELSE 'POL-OH-PENDING'
      END),
      insuranceCoverageStart = COALESCE(NULLIF(insuranceCoverageStart, ''), '2026-01-01')
    WHERE driverLicenseNumber IS NULL OR driverLicenseNumber = ''
       OR driverDob IS NULL OR driverDob = ''
       OR insuranceCompanyName IS NULL OR insuranceCompanyName = ''
       OR insurancePolicyNumber IS NULL OR insurancePolicyNumber = ''
       OR insuranceCoverageStart IS NULL OR insuranceCoverageStart = ''
  `);
}

function seedIfEmpty() {
  const count = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  if (count > 0) return;

  const now = new Date();
  const iso = now.toISOString();
  const today = getBusinessDateString(now);

  const insertUser = db.prepare(`
    INSERT INTO users (
      id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress,
      cardLast4, cardBrand, seniorDiscount, militaryDiscount, preferredDriverId,
      isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Main Admin — Jack Hardy (614-512-4390); all other Admins (including Mandi) & Drivers are added via Onboarding Portal
  insertUser.run(
    'admin-2',
    'Jack Hardy',
    JACK_HARDY_PHONE,
    'jack.hardy@247ridesmansfield.com',
    'admin',
    'Supervisor',
    1,
    '140 Park Ave W, Mansfield, OH 44902',
    null,
    null,
    0,
    0,
    null,
    0,
    0,
    0,
    null,
    null,
    iso
  );

  // Riders
  insertUser.run(
    'rider-1',
    'Maya Lin',
    '419-555-0210',
    'maya.lin@example.com',
    'rider',
    null,
    0,
    '335 Glessner Ave, Mansfield, OH 44903',
    '4242',
    'Visa',
    0,
    0,
    'driver-1',
    0,
    0,
    0,
    'Elena Rodriguez',
    'Elena Rodriguez',
    iso
  );
  insertUser.run(
    'rider-2',
    'Robert Miller',
    '419-555-0233',
    'robert.miller@example.com',
    'rider',
    null,
    0,
    '100 Reformatory Rd, Mansfield, OH 44905',
    '8819',
    'Mastercard',
    0,
    1, // Admin-verified Military discount
    null,
    0,
    0,
    0,
    'Jack Hardy',
    'Jack Hardy',
    iso
  );
  insertUser.run(
    'rider-3',
    'Derek Vance',
    '419-555-0277',
    'derek.v@example.com',
    'rider',
    null,
    0,
    '412 W 4th St, Mansfield, OH 44902',
    null,
    null,
    0,
    0,
    null,
    1, // Blocked for unpaid No Car Seat ($50.00 flat) cash cancellation balance
    50.0,
    0,
    null,
    null,
    iso
  );

  const insertDriver = db.prepare(`
    INSERT INTO drivers (
      userId, name, phone, isAdminDriver, adminTitle, vehicleMake, vehicleModel, vehicleYear,
      vehicleColor, licensePlate, status, queuePosition, lat, lng, ratingAvg, ratingCount,
      defaultNavApp, isApproved, licenseDocStatus, licenseExpiry, licenseFileName,
      insuranceDocStatus, insuranceExpiry, insuranceFileName, registrationDocStatus,
      registrationExpiry, registrationFileName, dailyCreditEarned, dailyCashCollected,
      dailyTips, dailyOutOfRangeFees, dailyCompanyShare, dailyBookingFees,
      cashPayoutRequested, cashPayoutAtmFee
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Main Admin Jack Hardy driver profile (all other drivers & Mandi are added by Jack via Onboarding)
  insertDriver.run(
    'admin-2',
    'Jack Hardy',
    JACK_HARDY_PHONE,
    1,
    'Supervisor',
    'Chevrolet',
    'Suburban',
    2024,
    'Black',
    'OH-247-JACK',
    'offline',
    99,
    40.7689,
    -82.5021,
    5.0,
    64,
    'apple_maps',
    1,
    'verified',
    '2029-05-01',
    'OH_DL_Jack_Hardy.pdf',
    'verified',
    '2028-01-01',
    'Commercial_Fleet_Policy.pdf',
    'verified',
    '2028-03-31',
    'OH_Reg_247JACK.pdf',
    54.2,
    0,
    12.0,
    0,
    21.8,
    5.0,
    0,
    0
  );

  // Sample completed ride + sample No Child Seat cancelled ride + blocked address + pending settlement
  const insertRide = db.prepare(`
    INSERT INTO rides (
      id, riderId, riderName, riderPhone, isGuest, guestAdminApproved,
      driverId, driverName, requestedDriverId, isSpecialRequest,
      isScheduled, scheduledFor, scheduledAccepted,
      pickupAddress, pickupLat, pickupLng, pickupDistanceFromMansfield,
      dropoffAddress, dropoffLat, dropoffLng, dropoffDistanceFromMansfield,
      stopsJson, currentStopIndex, distanceMiles, durationMinutes,
      driverPickupMinutes, driverPickupMiles, paymentMethod, cashPaidUpfront,
      receiptPreference, cardLast4, squareTransactionId, status, cancelReason,
      cancelledBy, childSeatAcknowledged, riderOnWayOut, declinedByJson,
      acceptedAt, arrivedAt, startedAt, completedAt, waitMinutes, waitFee,
      baseMileageFee, baseTimeFee, pickupDistanceFee, outOfRangeFee, outOfRangeLabel,
      bookingFee, discountType, discountAmount, squareProcessingFee,
      tipAmount, tipPercent, totalFare, driverShare, companyShare,
      cancelFee, cancelDriverShare, cancelCompanyShare,
      refundAmount, refundReason, adminAdjustedNote, rating, ratingComment,
      businessDate, createdAt
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?
    )
  `);

  const earlier1 = new Date(now.getTime() - 95 * 60000).toISOString();
  const earlier2 = new Date(now.getTime() - 42 * 60000).toISOString();

  // Ride 1: Completed Mansfield -> Columbus Airport (shows $25 out-of-range fee 100% driver)
  insertRide.run(
    'ride-seed-1',
    'rider-1',
    'Maya Lin',
    '419-555-0210',
    0,
    1,
    'driver-1',
    'Marcus Cole',
    'driver-1',
    1,
    0,
    null,
    0,
    '335 Glessner Ave, Mansfield, OH 44903',
    40.7486,
    -82.5236,
    0.8,
    '4600 International Gateway, Columbus, OH 43219',
    39.998,
    -82.8919,
    56.1,
    '[]',
    -1,
    68.4,
    74,
    6,
    1.9,
    'card',
    0,
    'both',
    null,
    null,
    'completed',
    null,
    null,
    1,
    1,
    '[]',
    earlier1,
    earlier1,
    earlier1,
    earlier2,
    0,
    0,
    102.6,
    37.0,
    0,
    25.0,
    'Destination Outside 30-Mi Pickup Zone Fee ($25 — 100% Driver)',
    2.5,
    null,
    0,
    5.66,
    21.45,
    15,
    194.21,
    144.17,
    44.38,
    0,
    0,
    0,
    0,
    null,
    null,
    5,
    'Smooth airport trip, super punctual.',
    today,
    earlier1
  );

  // Ride 2: Driver cancelled for "No Car Seat" ($50 flat fee, 75% driver = $37.50 / 25% company = $12.50, unpaid cash -> blocked!)
  insertRide.run(
    'ride-seed-2',
    'rider-3',
    'Derek Vance',
    '419-555-0277',
    0,
    1,
    'driver-2',
    'Elena Rodriguez',
    null,
    0,
    0,
    null,
    0,
    '412 W 4th St, Mansfield, OH 44902',
    40.7615,
    -82.5265,
    0.6,
    '2209 Richland Mall, Ontario, OH 44906',
    40.7668,
    -82.5762,
    3.2,
    '[]',
    -1,
    3.9,
    10,
    5,
    1.5,
    'cash',
    0,
    'text',
    null,
    null,
    'cancelled_driver',
    'no_child_seat',
    'driver',
    1,
    0,
    '[]',
    earlier2,
    earlier2,
    null,
    earlier2,
    0,
    0,
    4.88,
    5.0,
    0,
    0,
    null,
    2.5,
    null,
    0,
    0,
    0,
    null,
    12.38,
    0,
    0,
    50.0,
    37.5,
    12.5,
    0,
    null,
    null,
    null,
    null,
    today,
    earlier2
  );

  // Cancellation log for Ride 2
  db.prepare(`
    INSERT INTO cancellation_logs (
      id, rideId, driverId, driverName, riderId, riderName, pickupAddress,
      reason, childrenWithoutSeat, attemptedEntryWithoutSeat, isOutOfRange,
      totalFee, driverShare, companyShare, paymentMethod,
      unpaidBlocked, reviewedByAdminId, reviewedAt, adminNotes, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'cancel-log-1',
    'ride-seed-2',
    'driver-2',
    'Elena Rodriguez',
    'rider-3',
    'Derek Vance',
    '412 W 4th St, Mansfield, OH 44902',
    'no_child_seat',
    1,
    1,
    0,
    50.0,
    37.5,
    12.5,
    'cash',
    1,
    null,
    null,
    null,
    earlier2
  );

  // Blocked Address record for 412 W 4th St, Mansfield, OH 44902
  db.prepare(`
    INSERT INTO blocked_addresses (
      id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
      rideId, isBannedCustomer, createdAt, clearedAt, clearedByAdminId
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'block-seed-1',
    '412 W 4th St, Mansfield, OH 44902',
    normalizeAddress('412 W 4th St, Mansfield, OH 44902'),
    50.0,
    'Unpaid $50.00 No Car Seat flat fee (1 child × $50.00 — attempted to enter vehicle without a car seat; cash ride)',
    'rider-3',
    'Derek Vance',
    'ride-seed-2',
    0,
    earlier2,
    null,
    null
  );

  // Pending End-of-Day Cash Settlement for Devon Brooks (locked until Admin marks paid)
  db.prepare(`
    INSERT INTO settlements (
      id, driverId, driverName, businessDate, type, creditEarned, cashCollected,
      netAmount, payoutMethod, atmFee, status, markedPaidByAdminId, markedPaidAt, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'settle-seed-1',
    'driver-3',
    'Devon Brooks',
    today,
    'end_of_day',
    18.5,
    74.0,
    -55.5, // Driver owes $55.50 cash to company
    'cash_paid_to_admin',
    0,
    'pending',
    null,
    null,
    earlier2
  );

  // Seed Admin Chat message
  db.prepare(`
    INSERT INTO chat_messages (
      id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'chat-seed-1',
    'rider-1',
    'rider-1',
    'Maya Lin',
    'rider',
    'ride-seed-1',
    'Hi Supervisor, thank you for the ride to CMH today! Just confirming my ride receipt went to my email.',
    HIDDEN_ADMIN_CHAT_RELAY,
    earlier2
  );
  db.prepare(`
    INSERT INTO chat_messages (
      id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'chat-seed-2',
    'rider-1',
    'admin-2',
    'Jack Hardy (Supervisor)',
    'admin',
    'ride-seed-1',
    'Confirmed Maya! Both your SMS and email ride receipts were sent.',
    JACK_HARDY_PHONE,
    iso
  );

  // Seed completed historical chat session for Maya Lin so queue starts clean
  db.prepare(`
    INSERT OR IGNORE INTO chat_sessions (
      threadKey, customerId, customerName, customerRole, rideId, lastMessage,
      status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'rider-1',
    'rider-1',
    'Maya Lin',
    'rider',
    'ride-seed-1',
    'Confirmed Maya! Both your SMS and email ride receipts were sent.',
    'closed',
    'admin-2',
    'Jack Hardy',
    JACK_HARDY_PHONE,
    earlier2,
    earlier2,
    iso
  );
}

initSchema();
seedIfEmpty();

// ---- UNIQUE NEVER-RESETTING RECEIPT NUMBERS (Driver License Plate + Monotonic Ascending Sequence) ----
function normalizePlateForReceipt(plate: string | null | undefined, fallback = 'PENDING'): string {
  const cleaned = String(plate || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

function getDriverLicensePlate(driverId: string | null | undefined): string | null {
  if (!driverId) return null;
  const row = db
    .prepare('SELECT licensePlate FROM drivers WHERE userId = ?')
    .get(String(driverId)) as { licensePlate?: string | null } | undefined;
  return row?.licensePlate ? String(row.licensePlate) : null;
}

const allocateNextReceiptSequenceTx = db.transaction((): number => {
  const row = db
    .prepare("SELECT value FROM app_settings WHERE key = 'receipt_sequence'")
    .get() as { value?: string } | undefined;
  const current = row?.value ? Number.parseInt(String(row.value), 10) : 0;
  const next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
  db.prepare(`
    INSERT INTO app_settings (key, value, updatedAt)
    VALUES ('receipt_sequence', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
  `).run(String(next), new Date().toISOString());
  return next;
});

function nextUniqueReceiptNumber(
  driverId?: string | null,
  explicitPlate?: string | null,
  fallbackPrefix = 'PENDING'
): string {
  const plate = explicitPlate || getDriverLicensePlate(driverId);
  const plateToken = normalizePlateForReceipt(plate, fallbackPrefix);
  const seq = allocateNextReceiptSequenceTx();
  return `${plateToken}-${String(seq).padStart(6, '0')}`;
}

function bindDriverPlateToReceipt(
  existingReceipt: string | null | undefined,
  driverId: string
): string {
  const plateToken = normalizePlateForReceipt(getDriverLicensePlate(driverId), '247RIDES');
  const existing = String(existingReceipt || '').trim();
  const seqMatch = existing.match(/-(\d{6,})$/);
  if (seqMatch) {
    return `${plateToken}-${seqMatch[1]}`;
  }
  return nextUniqueReceiptNumber(driverId, null, '247RIDES');
}

function backfillMissingReceiptNumbers(): void {
  const missingRides = db
    .prepare(
      "SELECT id, driverId, requestedDriverId FROM rides WHERE receiptNumber IS NULL OR TRIM(receiptNumber) = '' ORDER BY createdAt ASC, id ASC"
    )
    .all() as Array<{ id: string; driverId: string | null; requestedDriverId: string | null }>;
  for (const r of missingRides) {
    const recNo = nextUniqueReceiptNumber(r.driverId || r.requestedDriverId, null, 'PENDING');
    db.prepare('UPDATE rides SET receiptNumber = ? WHERE id = ?').run(recNo, r.id);
  }

  const missingSettlements = db
    .prepare(
      "SELECT id, driverId FROM settlements WHERE receiptNumber IS NULL OR TRIM(receiptNumber) = '' ORDER BY createdAt ASC, id ASC"
    )
    .all() as Array<{ id: string; driverId: string }>;
  for (const s of missingSettlements) {
    const recNo = nextUniqueReceiptNumber(s.driverId, null, '247RIDES');
    db.prepare('UPDATE settlements SET receiptNumber = ? WHERE id = ?').run(recNo, s.id);
  }
}

backfillMissingReceiptNumbers();

{
  const rideCols = (
    db.prepare('PRAGMA table_info(rides)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!rideCols.includes('cardBrand')) {
    db.exec('ALTER TABLE rides ADD COLUMN cardBrand TEXT');
  }
  // Normalize paymentProvider to card, cash, or stripe and clear any legacy Square links/tokens
  const clearParts = ["paymentProvider = CASE WHEN paymentMethod = 'cash' THEN 'cash' ELSE 'card' END"];
  const whereParts = ["paymentProvider NOT IN ('card', 'cash', 'stripe')"];
  if (rideCols.includes('squareTransactionId')) {
    clearParts.push('squareTransactionId = NULL');
    whereParts.push('squareTransactionId IS NOT NULL');
  }
  if (rideCols.includes('squareReceiptUrl')) {
    clearParts.push('squareReceiptUrl = NULL');
    whereParts.push('squareReceiptUrl IS NOT NULL');
  }
  db.prepare(
    `UPDATE rides SET ${clearParts.join(', ')} WHERE ${whereParts.join(' OR ')}`
  ).run();
}
db.prepare("DELETE FROM app_settings WHERE LOWER(key) LIKE '%square%'").run();
db.prepare(
  "UPDATE settlements SET payoutMethod = 'direct_settlement' WHERE payoutMethod NOT IN ('direct_settlement', 'cash_pickup', 'cash_paid_to_admin', 'stripe_connect')"
).run();

// Ensure Main Admin Jack Hardy (admin-2) retains admin role & Supervisor title without overwriting custom personal info changes
db.prepare(
  "UPDATE users SET role = 'admin', adminTitle = COALESCE(NULLIF(adminTitle, ''), 'Supervisor') WHERE id = 'admin-2'"
).run();
db.prepare(
  "UPDATE drivers SET adminTitle = COALESCE(NULLIF(adminTitle, ''), 'Supervisor') WHERE userId = 'admin-2'"
).run();
db.prepare(
  "UPDATE chat_messages SET senderName = 'Jack Hardy (Supervisor)', senderRole = 'admin' WHERE id = 'chat-seed-2'"
).run();
// Idempotent migration for per-child No Car Seat cancellation columns
{
  const cancelCols = (
    db.prepare('PRAGMA table_info(cancellation_logs)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!cancelCols.includes('childrenWithoutSeat')) {
    db.exec('ALTER TABLE cancellation_logs ADD COLUMN childrenWithoutSeat INTEGER NOT NULL DEFAULT 1');
  }
  if (!cancelCols.includes('attemptedEntryWithoutSeat')) {
    db.exec('ALTER TABLE cancellation_logs ADD COLUMN attemptedEntryWithoutSeat INTEGER NOT NULL DEFAULT 0');
  }
}
// Idempotent migration: update legacy $15 / 70-30 No Car Seat seed records to $50.00 flat (75% Driver = $37.50 / 25% Company = $12.50)
db.prepare(
  "UPDATE rides SET cancelFee = 50.0, cancelDriverShare = 37.5, cancelCompanyShare = 12.5 WHERE id = 'ride-seed-2' AND cancelReason = 'no_child_seat' AND cancelFee = 15.0"
).run();
db.prepare(
  "UPDATE cancellation_logs SET childrenWithoutSeat = 1, attemptedEntryWithoutSeat = 1, totalFee = 50.0, driverShare = 37.5, companyShare = 12.5 WHERE id = 'cancel-log-1' AND reason = 'no_child_seat' AND totalFee = 15.0"
).run();
db.prepare(
  "UPDATE blocked_addresses SET balanceOwed = CASE WHEN balanceOwed = 15.0 THEN 50.0 ELSE balanceOwed END, reason = 'Unpaid $50.00 No Car Seat flat fee (1 child × $50.00 — attempted to enter vehicle without a car seat; cash ride)' WHERE id = 'block-seed-1' AND reason LIKE '%$15.00%'"
).run();
db.prepare(
  "UPDATE users SET unpaidBalance = 50.0 WHERE id = 'rider-3' AND isBlocked = 1 AND unpaidBalance = 15.0"
).run();
db.prepare(
  "UPDATE admin_activity_logs SET adminId = 'admin-2', adminName = 'Jack Hardy', adminRole = 'admin' WHERE id = 'act-seed-1'"
).run();
db.prepare(
  "UPDATE admin_activity_logs SET adminRole = 'admin' WHERE id = 'act-seed-2' AND adminId = 'admin-2'"
).run();
db.prepare(
  "UPDATE admin_activity_logs SET adminRole = 'co_admin' WHERE id = 'act-seed-3' AND adminId = 'admin-1'"
).run();
db.prepare(
  "UPDATE users SET referredByName = 'Mandi Bonnette' WHERE referredByName IN ('Sarah Vance', 'Mandi')"
).run();
db.prepare(
  "UPDATE users SET referredByEmployee = 'Mandi Bonnette' WHERE referredByEmployee IN ('Sarah Vance', 'Mandi')"
).run();
db.prepare(
  "UPDATE drivers SET inPersonVerifiedByAdmin = 'Mandi Bonnette' WHERE inPersonVerifiedByAdmin IN ('Sarah Vance', 'Mandi')"
).run();
db.prepare(
  "UPDATE password_reset_requests SET handledByAdminName = 'Mandi Bonnette' WHERE handledByAdminName IN ('Sarah Vance', 'Mandi')"
).run();

const DEFAULT_RIDER_RESET_PASSWORD = '247RidesGuest';
const FORGOTTEN_STAFF_RESET_PASSWORD = 'Driver247';
const MAIN_ADMIN_DEFAULT_SCRYPT_HASH =
  '94d169a58947d1ff21f27220ba2bcf8c:244f81f0f31f19bf175cb84fee905485e9bbd09593ce4fec24c112e985c37d4f3be3d4f72b4bc7323546b5646492e48344cc9ab6d9d046d21782bb9574778075';

// ---- PASSWORD HASHING (scrypt + random salt + timing-safe compare) ----
function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(plain: string, stored: string | null | undefined): boolean {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(plain, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// One-time migration: Set Main Admin Jack Hardy's (6145124390) stored password hash without overwriting future personal updates
{
  const jackPwdMigrated = db
    .prepare("SELECT value FROM app_settings WHERE key = 'jack_password_v1'")
    .get() as { value?: string } | undefined;
  if (jackPwdMigrated?.value !== '1') {
    const envInitial = (process.env.MAIN_ADMIN_INITIAL_PASSWORD || '').trim();
    const initialHash = envInitial ? hashPassword(envInitial) : MAIN_ADMIN_DEFAULT_SCRYPT_HASH;
    db.prepare(
      "UPDATE users SET phone = '614-512-4390', role = 'admin', passwordHash = ?, mustChangePassword = 0 WHERE id = 'admin-2'"
    ).run(initialHash);
    db.prepare(
      "INSERT INTO app_settings (key, value, updatedAt) VALUES ('jack_password_v1', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt"
    ).run(new Date().toISOString());
  }
}

// One-time migration: Remove pre-seeded sample drivers & pre-seeded admin-1 so Main Admin Jack adds all drivers & Mandi via Onboarding
{
  const rosterCleaned = db
    .prepare("SELECT value FROM app_settings WHERE key = 'clean_staff_roster_v1'")
    .get() as { value?: string } | undefined;
  if (rosterCleaned?.value !== '1') {
    const legacyIds = [
      'admin-1',
      'driver-1',
      'driver-2',
      'driver-3',
      'driver-4',
      'driver-1795759125403-qdsmo',
      'driver-1795997769543-0ge4s',
      'rider-1795997769179-vkq9n',
    ];
    for (const lid of legacyIds) {
      db.prepare('DELETE FROM driver_safety_checklists WHERE driverId = ?').run(lid);
      db.prepare('DELETE FROM driver_status_logs WHERE driverId = ?').run(lid);
      db.prepare('DELETE FROM driver_doc_reminders WHERE driverId = ?').run(lid);
      db.prepare('DELETE FROM drivers WHERE userId = ?').run(lid);
      db.prepare('DELETE FROM users WHERE id = ?').run(lid);
    }
    db.prepare(
      "INSERT INTO app_settings (key, value, updatedAt) VALUES ('clean_staff_roster_v1', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt"
    ).run(new Date().toISOString());
  }
}

// Backfill default password ONLY for seeded riders without a password (onboarded drivers & admins ALWAYS keep passwordHash = NULL until first-time login!)
const uninitializedRiders = db
  .prepare("SELECT id FROM users WHERE role = 'rider' AND (passwordHash IS NULL OR passwordHash = '')")
  .all() as Array<{ id: string }>;
for (const rdr of uninitializedRiders) {
  db.prepare(
    'UPDATE users SET passwordHash = ?, mustChangePassword = 1, oneTimeResetPending = 1 WHERE id = ?'
  ).run(hashPassword(DEFAULT_RIDER_RESET_PASSWORD), rdr.id);
}

// ---- IN-MEMORY DRIVER AUTH SESSIONS (Bearer tokens) ----
interface DriverSession {
  userId: string;
  role: UserRole;
  mustChangePassword: boolean;
  createdAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const driverSessions = new Map<string, DriverSession>();

function createDriverSession(userId: string, role: UserRole, mustChangePassword: boolean): string {
  const token = crypto.randomBytes(32).toString('hex');
  driverSessions.set(token, {
    userId,
    role,
    mustChangePassword,
    createdAt: Date.now(),
  });
  return token;
}

function extractBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

function getBearerSession(req: express.Request): { token: string; session: DriverSession } | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = driverSessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    driverSessions.delete(token);
    return null;
  }
  return { token, session };
}

function revokeSessionsForUser(userId: string) {
  for (const [tok, sess] of driverSessions.entries()) {
    if (sess.userId === userId) {
      driverSessions.delete(tok);
    }
  }
}

function hasActiveDriverSessionForUser(userId: string): boolean {
  const now = Date.now();
  for (const [tok, sess] of driverSessions.entries()) {
    if (now - sess.createdAt > SESSION_TTL_MS) {
      driverSessions.delete(tok);
      continue;
    }
    if (sess.userId === userId) {
      return true;
    }
  }
  return false;
}

function requireDriverSession(
  req: express.Request,
  res: express.Response,
  expectedDriverId?: string | null
): DriverSession | null {
  const found = getBearerSession(req);
  if (!found) {
    res.status(401).json({ error: 'Driver sign-in required. Please log in with your email or phone and password.' });
    return null;
  }
  const { session } = found;
  if (session.mustChangePassword) {
    res.status(403).json({
      error: 'You must change your temporary password before performing driver actions.',
      mustChangePassword: true,
    });
    return null;
  }
  if (expectedDriverId && session.userId !== expectedDriverId) {
    res.status(403).json({ error: 'Authenticated driver does not match this operation.' });
    return null;
  }
  const drvBlock = db
    .prepare('SELECT blockedFromAllApps, employmentStatus FROM drivers WHERE userId = ?')
    .get(session.userId) as { blockedFromAllApps?: number; employmentStatus?: string } | undefined;
  if (drvBlock && (Boolean(drvBlock.blockedFromAllApps) || drvBlock.employmentStatus === 'terminated')) {
    revokeSessionsForUser(session.userId);
    res.status(403).json({
      error: 'Access Revoked: Your driver account has been terminated and blocked from all apps.',
    });
    return null;
  }
  return session;
}

const riderSessions = new Map<
  string,
  { userId: string; mustChangePassword: boolean; createdAt: number }
>();

interface AdminSession {
  userId: string;
  role: 'admin' | 'co_admin';
  mustChangePassword: boolean;
  createdAt: number;
}

const adminSessions = new Map<string, AdminSession>();

function createAdminSession(
  userId: string,
  role: 'admin' | 'co_admin',
  mustChangePassword = false
): string {
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, { userId, role, mustChangePassword, createdAt: Date.now() });
  return token;
}

function getAdminBearerSession(
  req: express.Request
): { token: string; session: AdminSession } | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = adminSessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    adminSessions.delete(token);
    return null;
  }
  return { token, session };
}

function revokeAdminSessionsForUser(userId: string) {
  for (const [tok, sess] of adminSessions.entries()) {
    if (sess.userId === userId) {
      adminSessions.delete(tok);
    }
  }
}

function hasActiveAdminSessionForUser(userId: string): boolean {
  const now = Date.now();
  for (const [tok, sess] of adminSessions.entries()) {
    if (now - sess.createdAt > SESSION_TTL_MS) {
      adminSessions.delete(tok);
      continue;
    }
    if (sess.userId === userId) {
      return true;
    }
  }
  return false;
}

function sanitizeFacePhotoDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 750_000) return null;
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function requireAdminSession(req: express.Request, res: express.Response): UserAccount | null {
  const found = getAdminBearerSession(req);
  if (!found) {
    res.status(401).json({
      error: 'Admin sign-in required. Please log in with your Admin phone number and password.',
    });
    return null;
  }
  if (found.session.mustChangePassword) {
    res.status(403).json({
      error: 'You must change your temporary password immediately before accessing the Admin Portal.',
      mustChangePassword: true,
    });
    return null;
  }
  const admin = isAdminUser(found.session.userId);
  if (!admin) {
    adminSessions.delete(found.token);
    res.status(403).json({ error: 'Admin authorization required.' });
    return null;
  }
  return admin;
}

// Strict Main Supervisor Guard: Only Main Admin Jack Hardy (admin-2, role === 'admin')
// Protects Driver/Admin Onboarding, Activity Log, and 12-Month Archives
function requireMainAdminSession(req: express.Request, res: express.Response): UserAccount | null {
  const admin = requireAdminSession(req, res);
  if (!admin) return null;
  if (admin.role !== 'admin' || admin.id !== 'admin-2') {
    res.status(403).json({
      error:
        'Access restricted: This Admin Portal section is limited to Main Admin Jack Hardy.',
    });
    return null;
  }
  return admin;
}

// Supervisor Chat Guard: Any authorized Admin (Main Admin Jack Hardy and onboarded Co-Admins such as Mandi Bonnette)
function requireSupervisorChatSession(
  req: express.Request,
  res: express.Response
): UserAccount | null {
  const admin = requireAdminSession(req, res);
  if (!admin) return null;
  if (admin.role !== 'admin' && admin.role !== 'co_admin') {
    res.status(403).json({
      error: 'Access restricted: Supervisor Chat requires an authorized Admin account.',
    });
    return null;
  }
  return admin;
}

function getStripeClient(): Stripe | null {
  const secret = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!secret) return null;
  return new Stripe(secret);
}

function getStripePublicConfig(): {
  configured: boolean;
  publishableKey: string | null;
  mode: 'test' | 'live' | 'unconfigured';
  connectEnabled: boolean;
} {
  const secret = (process.env.STRIPE_SECRET_KEY || '').trim();
  const pub = (
    process.env.STRIPE_PUBLISHABLE_KEY ||
    process.env.VITE_STRIPE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const mode: 'test' | 'live' | 'unconfigured' = secret.startsWith('sk_live_')
    ? 'live'
    : secret.startsWith('sk_test_') || secret.startsWith('rk_')
      ? 'test'
      : 'unconfigured';
  const configured = Boolean(secret && pub);
  return {
    configured,
    publishableKey: configured ? pub : null,
    mode,
    connectEnabled: configured,
  };
}

function isSafeStripeUrl(urlStr: string | null | undefined): boolean {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    return (
      u.protocol === 'https:' &&
      (u.hostname.endsWith('.stripe.com') || u.hostname === 'stripe.com')
    );
  } catch {
    return false;
  }
}

function resolveSafeAppOrigin(req: express.Request): string {
  const configuredAppUrl = (process.env.APP_URL || '').trim();
  if (configuredAppUrl && configuredAppUrl !== 'MY_APP_URL') {
    try {
      const parsed = new URL(configuredAppUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fallback to request host
    }
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const proto = forwardedProto === 'http' ? 'http' : 'https';
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function deriveStripeAccountStatus(acct: Stripe.Account): {
  status: 'pending' | 'active' | 'restricted';
  onboardingComplete: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
} {
  const chargesEnabled = Boolean(acct.charges_enabled);
  const payoutsEnabled = Boolean(acct.payouts_enabled);
  const onboardingComplete = Boolean(acct.details_submitted && payoutsEnabled);
  const disabledReason = acct.requirements?.disabled_reason;
  const status: 'pending' | 'active' | 'restricted' =
    chargesEnabled && payoutsEnabled
      ? 'active'
      : disabledReason
        ? 'restricted'
        : 'pending';
  return { status, onboardingComplete, chargesEnabled, payoutsEnabled };
}

function syncStripeAccountFields(driverId: string, acct: Stripe.Account) {
  const derived = deriveStripeAccountStatus(acct);
  const nowIso = new Date().toISOString();
  db.prepare(`
    UPDATE drivers
    SET stripeAccountId = ?,
        stripeOnboardingComplete = ?,
        stripeChargesEnabled = ?,
        stripePayoutsEnabled = ?,
        stripeAccountStatus = ?,
        stripeConnectedAt = COALESCE(stripeConnectedAt, ?)
    WHERE userId = ?
  `).run(
    acct.id,
    derived.onboardingComplete ? 1 : 0,
    derived.chargesEnabled ? 1 : 0,
    derived.payoutsEnabled ? 1 : 0,
    derived.status,
    nowIso,
    driverId
  );
  return derived;
}

function requireAdminOrMatchingDriverSession(
  req: express.Request,
  res: express.Response,
  targetDriverId: string
): { actorId: string; actorName: string; isAdmin: boolean } | null {
  const adminFound = getAdminBearerSession(req);
  if (adminFound && !adminFound.session.mustChangePassword) {
    const adminUser = isAdminUser(adminFound.session.userId);
    if (adminUser) {
      return { actorId: adminUser.id, actorName: adminUser.name, isAdmin: true };
    }
  }
  const drvFound = getBearerSession(req);
  if (drvFound && !drvFound.session.mustChangePassword && drvFound.session.userId === targetDriverId) {
    const drvUser = db
      .prepare('SELECT id, name FROM users WHERE id = ?')
      .get(drvFound.session.userId) as { id: string; name?: string } | undefined;
    return {
      actorId: drvFound.session.userId,
      actorName: drvUser?.name || 'Driver',
      isAdmin: false,
    };
  }
  res.status(401).json({ error: 'Driver or Admin sign-in required for Stripe Connect operations.' });
  return null;
}

async function verifyAndConsumeStripePaymentIntent(params: {
  stripe: Stripe;
  paymentIntentId: string;
  expectedAmountDollars: number;
  kind: 'ride_fare' | 'ride_tip' | 'unpaid_balance';
  referenceId: string;
}): Promise<{
  paymentIntentId: string;
  chargeId: string | null;
  receiptUrl: string | null;
  cardLast4: string | null;
  cardBrand: string | null;
  amountCents: number;
}> {
  const cleanId = params.paymentIntentId.trim();
  if (!cleanId.startsWith('pi_')) {
    throw new Error('Invalid Stripe PaymentIntent identifier.');
  }

  const alreadyUsedIntent = db
    .prepare('SELECT paymentIntentId FROM used_stripe_intents WHERE paymentIntentId = ?')
    .get(cleanId) as { paymentIntentId: string } | undefined;
  if (alreadyUsedIntent) {
    throw new Error('This Stripe payment has already been applied to another transaction.');
  }
  const alreadyUsedRide = db
    .prepare('SELECT id FROM rides WHERE stripePaymentIntentId = ?')
    .get(cleanId) as { id: string } | undefined;
  if (alreadyUsedRide) {
    throw new Error('This Stripe payment has already been used for another ride.');
  }

  const pi = await params.stripe.paymentIntents.retrieve(cleanId, {
    expand: ['latest_charge'],
  });
  if (pi.status !== 'succeeded') {
    throw new Error(`Stripe payment is not complete (status: ${pi.status}).`);
  }
  if (pi.currency !== 'usd') {
    throw new Error('Only USD Stripe payments are accepted.');
  }

  const expectedCents = Math.round(params.expectedAmountDollars * 100);
  if (expectedCents > 0 && pi.amount_received < expectedCents) {
    throw new Error(
      `Stripe payment amount ($${(pi.amount_received / 100).toFixed(2)}) does not cover the required total ($${(expectedCents / 100).toFixed(2)}).`
    );
  }

  let chargeId: string | null = null;
  let receiptUrl: string | null = null;
  let cardLast4: string | null = null;
  let cardBrand: string | null = null;

  const latestCharge = pi.latest_charge;
  if (latestCharge && typeof latestCharge !== 'string') {
    chargeId = latestCharge.id || null;
    receiptUrl = isSafeStripeUrl(latestCharge.receipt_url) ? latestCharge.receipt_url || null : null;
    const cardDetails = latestCharge.payment_method_details?.card;
    if (cardDetails) {
      cardLast4 = cardDetails.last4 || null;
      cardBrand = cardDetails.brand ? String(cardDetails.brand).toUpperCase() : null;
    }
  } else if (typeof latestCharge === 'string') {
    chargeId = latestCharge;
  }

  db.prepare(`
    INSERT INTO used_stripe_intents (paymentIntentId, kind, referenceId, amountCents, createdAt)
    VALUES (?, ?, ?, ?, ?)
  `).run(cleanId, params.kind, params.referenceId, pi.amount_received || expectedCents, new Date().toISOString());

  return {
    paymentIntentId: cleanId,
    chargeId,
    receiptUrl,
    cardLast4,
    cardBrand,
    amountCents: pi.amount_received || expectedCents,
  };
}

function maskAdminPhoneDisplay(phone?: string | null): string | null {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return 'Masked';
  return `•••-•••-${digits.slice(-4)}`;
}

function revokeRiderSessionsForUser(userId: string) {
  for (const [tok, sess] of riderSessions.entries()) {
    if (sess.userId === userId) {
      riderSessions.delete(tok);
    }
  }
}

function getRiderBearerSession(
  req: express.Request
): { token: string; session: { userId: string; mustChangePassword: boolean; createdAt: number } } | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = riderSessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    riderSessions.delete(token);
    return null;
  }
  return { token, session };
}

function isPhoneBlockedByTermination(phone: string | undefined | null): boolean {
  const digits = normalizePhoneDigits(String(phone || ''));
  if (digits.length < 7) return false;
  const terminatedDrivers = db
    .prepare("SELECT phone FROM drivers WHERE blockedFromAllApps = 1 OR employmentStatus = 'terminated'")
    .all() as Array<{ phone: string }>;
  return terminatedDrivers.some((d) => normalizePhoneDigits(d.phone) === digits);
}

function createRiderSession(userId: string, mustChangePassword = false): string {
  const token = crypto.randomBytes(32).toString('hex');
  riderSessions.set(token, { userId, mustChangePassword, createdAt: Date.now() });
  return token;
}

function parseIsoDateParts(iso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const check = new Date(y, mo - 1, d);
  if (check.getFullYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== d) {
    return null;
  }
  return { y, m: mo, d };
}

function computeDaysUntilIsoDate(expIso: string | null | undefined): number | null {
  if (!expIso || typeof expIso !== 'string') return null;
  const parts = parseIsoDateParts(expIso);
  if (!parts) return null;
  const today = new Date();
  const todayMid = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const expMid = new Date(parts.y, parts.m - 1, parts.d).getTime();
  return Math.floor((expMid - todayMid) / 86400000);
}

function getReminderMilestone(daysRemaining: number): 45 | 35 | 25 | 15 | 5 | 0 | null {
  if (daysRemaining <= 0) return 0;
  if (daysRemaining <= 5) return 5;
  if (daysRemaining <= 15) return 15;
  if (daysRemaining <= 25) return 25;
  if (daysRemaining <= 35) return 35;
  if (daysRemaining <= 45) return 45;
  return null;
}

function evaluateAndEnforceDriverDocuments(
  specificDriverId?: string
): { remindersByDriver: Map<string, DriverDocumentReminder[]>; stateChanged: boolean } {
  const remindersByDriver = new Map<string, DriverDocumentReminder[]>();
  let stateChanged = false;
  let queueNeedsNormalize = false;
  const nowIso = new Date().toISOString();

  const rows = (
    specificDriverId
      ? db.prepare('SELECT * FROM drivers WHERE userId = ?').all(specificDriverId)
      : db.prepare('SELECT * FROM drivers').all()
  ) as Record<string, unknown>[];

  const insertReminder = db.prepare(`
    INSERT OR IGNORE INTO driver_doc_reminders (
      id, driverId, docType, expiryDate, milestoneDays, message, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const getReminderRow = db.prepare(`
    SELECT createdAt FROM driver_doc_reminders
    WHERE driverId = ? AND docType = ? AND expiryDate = ? AND milestoneDays = ?
    LIMIT 1
  `);

  for (const d of rows) {
    const driverId = String(d.userId);
    const reminders: DriverDocumentReminder[] = [];
    let anyExpired = false;

    const docs: Array<{
      docType: 'license' | 'insurance' | 'registration';
      docLabel: string;
      expiry: string | null;
      statusCol: 'licenseDocStatus' | 'insuranceDocStatus' | 'registrationDocStatus';
      currentDocStatus: string;
    }> = [
      {
        docType: 'license',
        docLabel: "Driver's License",
        expiry: d.licenseExpiry ? String(d.licenseExpiry) : null,
        statusCol: 'licenseDocStatus',
        currentDocStatus: String(d.licenseDocStatus || 'missing'),
      },
      {
        docType: 'insurance',
        docLabel: 'Auto Insurance',
        expiry: d.insuranceExpiry ? String(d.insuranceExpiry) : null,
        statusCol: 'insuranceDocStatus',
        currentDocStatus: String(d.insuranceDocStatus || 'missing'),
      },
      {
        docType: 'registration',
        docLabel: 'Vehicle Registration',
        expiry: d.registrationExpiry ? String(d.registrationExpiry) : null,
        statusCol: 'registrationDocStatus',
        currentDocStatus: String(d.registrationDocStatus || 'missing'),
      },
    ];

    for (const doc of docs) {
      if (!doc.expiry) continue;
      const daysRemaining = computeDaysUntilIsoDate(doc.expiry);
      if (daysRemaining === null) continue;

      const milestone = getReminderMilestone(daysRemaining);
      if (milestone === null) continue;

      const isExpired = milestone === 0;
      if (isExpired) {
        anyExpired = true;
        if (doc.currentDocStatus !== 'expired') {
          db.prepare(`UPDATE drivers SET ${doc.statusCol} = 'expired' WHERE userId = ?`).run(
            driverId
          );
          stateChanged = true;
        }
      }

      const message = isExpired
        ? `EXPIRED — ACCOUNT LOCKED: Your ${doc.docLabel} reached expiration on ${doc.expiry}. Your account is locked immediately until an Admin verifies and updates this document in the Onboarding Portal.`
        : `${milestone}-Day Expiration Reminder: Your ${doc.docLabel} expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'} (${doc.expiry}). Submit renewed proof to an Admin before expiration to prevent automatic account lock.`;

      insertReminder.run(
        makeId('docrem'),
        driverId,
        doc.docType,
        doc.expiry,
        milestone,
        message,
        nowIso
      );

      const saved = getReminderRow.get(driverId, doc.docType, doc.expiry, milestone) as
        | { createdAt: string }
        | undefined;

      reminders.push({
        docType: doc.docType,
        docLabel: doc.docLabel,
        expiryDate: doc.expiry,
        daysRemaining,
        milestoneDays: milestone,
        isExpired,
        message,
        sentAt: saved?.createdAt || nowIso,
      });
    }

    reminders.sort((a, b) => a.daysRemaining - b.daysRemaining);
    remindersByDriver.set(driverId, reminders);

    const prevLocked = Boolean(d.docsExpiredLocked);
    const currentStatus = String(d.status || 'offline');

    if (anyExpired) {
      if (!prevLocked || (currentStatus !== 'locked_expired_docs' && currentStatus !== 'locked_cash_owed')) {
        const nextStatus = currentStatus === 'locked_cash_owed' ? 'locked_cash_owed' : 'locked_expired_docs';
        db.prepare(
          'UPDATE drivers SET docsExpiredLocked = 1, status = ?, queuePosition = 99 WHERE userId = ?'
        ).run(nextStatus, driverId);
        stateChanged = true;
        queueNeedsNormalize = true;
      }
    } else if (prevLocked || currentStatus === 'locked_expired_docs') {
      const restoredStatus = currentStatus === 'locked_expired_docs' ? 'offline' : currentStatus;
      db.prepare('UPDATE drivers SET docsExpiredLocked = 0, status = ? WHERE userId = ?').run(
        restoredStatus,
        driverId
      );
      stateChanged = true;
      queueNeedsNormalize = true;
    }
  }

  if (queueNeedsNormalize) {
    normalizeQueueOrdering();
  }

  return { remindersByDriver, stateChanged };
}

function isAdminUser(userId: string | undefined): UserAccount | null {
  if (!userId) return null;
  const row = db
    .prepare("SELECT * FROM users WHERE id = ? AND role IN ('admin', 'co_admin')")
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return mapUser(row);
}

function mapUser(
  r: Record<string, unknown>,
  includeAdminReferral = true,
  viewerUserId: string | null = null
): UserAccount {
  const role = r.role as UserRole;
  const userIdStr = String(r.id);
  const maskAdminPhone = !includeAdminReferral && (role === 'admin' || role === 'co_admin');
  const rawIsVip = Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount);
  // Expose VIP status to Admins (for backend VIP icon & checkbox) and to the rider's own session solely for accurate live fare quoting
  const canReceiveVipPricingFlag = includeAdminReferral || viewerUserId === userIdStr;
  return {
    id: userIdStr,
    name: String(r.name),
    phone: maskAdminPhone ? '' : String(r.phone),
    email: String(r.email),
    role,
    adminTitle: r.adminTitle ? String(r.adminTitle) : null,
    isAlsoDriver: Boolean(r.isAlsoDriver),
    homeAddress: String(r.homeAddress || ''),
    billingAddress: String(r.billingAddress || r.homeAddress || ''),
    facePhoto: r.facePhoto ? String(r.facePhoto) : null,
    cardLast4: null,
    cardBrand: null,
    cardAuthorized: false,
    cardEncrypted: false,
    hasPasswordSet: Boolean(r.passwordHash),
    idType: null,
    idDob: null,
    idExpirationDate: null,
    idVerified: false,
    idRedactedImage: null,
    isVip: canReceiveVipPricingFlag ? rawIsVip : false,
    seniorDiscount: includeAdminReferral ? Boolean(r.seniorDiscount) : false,
    militaryDiscount: includeAdminReferral ? Boolean(r.militaryDiscount) : false,
    preferredDriverId: r.preferredDriverId ? String(r.preferredDriverId) : null,
    isBlocked: Boolean(r.isBlocked),
    unpaidBalance: Number(r.unpaidBalance || 0),
    isBanned: Boolean(r.isBanned),
    referredByName: includeAdminReferral && r.referredByName ? String(r.referredByName) : null,
    referredByEmployee:
      includeAdminReferral && r.referredByEmployee ? String(r.referredByEmployee) : null,
    createdAt: String(r.createdAt),
  };
}

function mapRide(r: Record<string, unknown>): RideRecord {
  let stops: RideStop[] = [];
  let declinedByDriverIds: string[] = [];
  try {
    stops = JSON.parse(String(r.stopsJson || '[]'));
  } catch {
    stops = [];
  }
  try {
    declinedByDriverIds = JSON.parse(String(r.declinedByJson || '[]'));
  } catch {
    declinedByDriverIds = [];
  }
  return {
    id: String(r.id),
    riderId: String(r.riderId),
    riderName: String(r.riderName),
    riderPhone: String(r.riderPhone),
    isGuest: Boolean(r.isGuest),
    guestAdminApproved: Boolean(r.guestAdminApproved),
    driverId: r.driverId ? String(r.driverId) : null,
    driverName: r.driverName ? String(r.driverName) : null,
    requestedDriverId: r.requestedDriverId ? String(r.requestedDriverId) : null,
    isSpecialRequest: Boolean(r.isSpecialRequest),
    isScheduled: Boolean(r.isScheduled),
    scheduledFor: r.scheduledFor ? String(r.scheduledFor) : null,
    scheduledAccepted: Boolean(r.scheduledAccepted),
    pickupAddress: String(r.pickupAddress),
    pickupLat: Number(r.pickupLat),
    pickupLng: Number(r.pickupLng),
    pickupDistanceFromMansfield: Number(r.pickupDistanceFromMansfield),
    dropoffAddress: String(r.dropoffAddress),
    dropoffLat: Number(r.dropoffLat),
    dropoffLng: Number(r.dropoffLng),
    dropoffDistanceFromMansfield: Number(r.dropoffDistanceFromMansfield),
    stops,
    currentStopIndex: Number(r.currentStopIndex),
    distanceMiles: Number(r.distanceMiles),
    durationMinutes: Number(r.durationMinutes),
    driverPickupMinutes: Number(r.driverPickupMinutes),
    driverPickupMiles: Number(r.driverPickupMiles),
    paymentMethod: r.paymentMethod as 'card' | 'cash',
    cashPaidUpfront: Boolean(r.cashPaidUpfront),
    receiptPreference: r.receiptPreference as 'text' | 'email' | 'both' | 'none',
    cardLast4: r.cardLast4 ? String(r.cardLast4) : null,
    cardBrand: r.cardBrand ? String(r.cardBrand) : null,
    paymentProvider:
      r.paymentMethod === 'cash'
        ? 'cash'
        : r.paymentProvider === 'stripe' || Boolean(r.stripePaymentIntentId)
          ? 'stripe'
          : 'card',
    stripePaymentIntentId: r.stripePaymentIntentId ? String(r.stripePaymentIntentId) : null,
    stripeReceiptUrl: isSafeStripeUrl(r.stripeReceiptUrl ? String(r.stripeReceiptUrl) : null)
      ? String(r.stripeReceiptUrl)
      : null,
    stripeTransferId: r.stripeTransferId ? String(r.stripeTransferId) : null,
    stripeRefundId: r.stripeRefundId ? String(r.stripeRefundId) : null,
    status: r.status as RideRecord['status'],
    cancelReason: (r.cancelReason as RideRecord['cancelReason']) || null,
    cancelledBy: r.cancelledBy ? String(r.cancelledBy) : null,
    childSeatAcknowledged: Boolean(r.childSeatAcknowledged),
    riderOnWayOut: Boolean(r.riderOnWayOut),
    declinedByDriverIds,
    acceptedAt: r.acceptedAt ? String(r.acceptedAt) : null,
    arrivedAt: r.arrivedAt ? String(r.arrivedAt) : null,
    startedAt: r.startedAt ? String(r.startedAt) : null,
    completedAt: r.completedAt ? String(r.completedAt) : null,
    waitMinutes: Number(r.waitMinutes || 0),
    waitFee: Number(r.waitFee || 0),
    baseMileageFee: Number(r.baseMileageFee || 0),
    baseTimeFee: Number(r.baseTimeFee || 0),
    pickupDistanceFee: Number(r.pickupDistanceFee || 0),
    outOfRangeFee: Number(r.outOfRangeFee || 0),
    outOfRangeLabel: r.outOfRangeLabel ? String(r.outOfRangeLabel) : null,
    bookingFee: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
      ? 0
      : r.bookingFee != null
        ? Number(r.bookingFee)
        : 3.5,
    discountType: (r.discountType as 'senior' | 'military' | 'vip' | null) || null,
    isVipRide: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null }),
    discountAmount: Number(r.discountAmount || 0),
    cardProcessingFee: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
      ? 0
      : Number(r.squareProcessingFee || 0),
    tipAmount: Number(r.tipAmount || 0),
    tipPercent: r.tipPercent != null ? Number(r.tipPercent) : null,
    totalFare: Number(r.totalFare || 0),
    driverShare: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
      ? Number(r.totalFare || 0)
      : Number(r.driverShare || 0),
    companyShare: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
      ? 0
      : Number(r.companyShare || 0),
    cancelFee: Number(r.cancelFee || 0),
    cancelDriverShare: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
      ? Number(r.cancelFee || 0)
      : Number(r.cancelDriverShare || 0),
    cancelCompanyShare: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
      ? 0
      : Number(r.cancelCompanyShare || 0),
    refundAmount: Number(r.refundAmount || 0),
    refundReason: r.refundReason ? String(r.refundReason) : null,
    refundStatus:
      r.refundStatus === 'approved_sent' || Number(r.refundAmount || 0) > 0
        ? 'approved_sent'
        : 'none',
    refundApprovedBy: r.refundApprovedBy ? String(r.refundApprovedBy) : null,
    refundIssuedAt: r.refundIssuedAt ? String(r.refundIssuedAt) : null,
    receiptNumber: r.receiptNumber ? String(r.receiptNumber) : null,
    refundReceiptNumber: r.refundReceiptNumber ? String(r.refundReceiptNumber) : null,
    adminAdjustedNote: r.adminAdjustedNote ? String(r.adminAdjustedNote) : null,
    rating: r.rating != null ? Number(r.rating) : null,
    ratingComment: r.ratingComment ? String(r.ratingComment) : null,
    businessDate: String(r.businessDate),
    createdAt: String(r.createdAt),
  };
}

function getNextQueuePosition(): number {
  const row = db
    .prepare(
      "SELECT MAX(queuePosition) as maxPos FROM drivers WHERE status IN ('available', 'on_ride') AND queuePosition < 90"
    )
    .get() as { maxPos: number | null };
  return (row.maxPos ?? 0) + 1;
}

function normalizeQueueOrdering() {
  // Req 56: Available drivers come BEFORE drivers currently in an active ride
  const avail = db
    .prepare(
      "SELECT userId FROM drivers WHERE status = 'available' AND isApproved = 1 ORDER BY queuePosition ASC, userId ASC"
    )
    .all() as Array<{ userId: string }>;
  const inRide = db
    .prepare(
      "SELECT userId FROM drivers WHERE status = 'on_ride' AND isApproved = 1 ORDER BY queuePosition ASC, userId ASC"
    )
    .all() as Array<{ userId: string }>;

  const updatePos = db.prepare('UPDATE drivers SET queuePosition = ? WHERE userId = ?');
  let pos = 1;
  for (const d of avail) {
    updatePos.run(pos++, d.userId);
  }
  for (const d of inRide) {
    updatePos.run(pos++, d.userId);
  }
  db.prepare(
    "UPDATE drivers SET queuePosition = 99 WHERE status NOT IN ('available', 'on_ride') OR isApproved = 0"
  ).run();
}

function buildStateSnapshot(
  viewerRole: UserRole = 'rider',
  viewerUserId: string | null = null
): AppStateSnapshot {
  const { remindersByDriver } = evaluateAndEnforceDriverDocuments();
  const isAdminView = viewerRole === 'admin' || viewerRole === 'co_admin';
  const isMainAdminView = viewerRole === 'admin' && viewerUserId === 'admin-2';
  const isSupervisorChatAdmin = isAdminView;
  const rawUsers = db.prepare('SELECT * FROM users ORDER BY createdAt ASC').all() as Record<
    string,
    unknown
  >[];
  const users = rawUsers.map((r) => mapUser(r, isAdminView, viewerUserId));

  const ninetyDaysCutoffIso = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const rawRides = (
    isMainAdminView
      ? db.prepare('SELECT * FROM rides ORDER BY createdAt DESC').all()
      : db
          .prepare('SELECT * FROM rides WHERE createdAt >= ? ORDER BY createdAt DESC')
          .all(ninetyDaysCutoffIso)
  ) as Record<string, unknown>[];
  const rides = rawRides.map(mapRide);

  const activeByDriver: Record<string, string> = {};
  const queuedByDriver: Record<string, string> = {};
  for (const ride of rides) {
    if (!ride.driverId) continue;
    if (['accepted', 'arrived', 'in_progress', 'at_stop'].includes(ride.status)) {
      activeByDriver[ride.driverId] = ride.id;
    } else if (ride.status === 'queued') {
      queuedByDriver[ride.driverId] = ride.id;
    }
  }

  const rawUsersById = new Map<string, Record<string, unknown>>();
  for (const u of rawUsers) {
    rawUsersById.set(String(u.id), u);
  }

  const rawDrivers = db
    .prepare('SELECT * FROM drivers ORDER BY queuePosition ASC, name ASC')
    .all() as Record<string, unknown>[];
  const rawDriversById = new Map<string, Record<string, unknown>>();
  for (const rd of rawDrivers) {
    rawDriversById.set(String(rd.userId), rd);
  }
  // Enforce strict driver location visibility:
  // - Admins/Supervisors ALWAYS see all drivers' live locations.
  // - Riders ONLY see a driver's live location once that driver has accepted their active ride.
  // - Drivers NEVER see driver location indicators (background GPS stays silently on in the background).
  const acceptedDriverIdsForRider = new Set<string>();
  if (viewerRole === 'rider') {
    for (const ride of rides) {
      if (
        ride.driverId &&
        ['accepted', 'arrived', 'in_progress', 'at_stop'].includes(ride.status)
      ) {
        if (viewerUserId) {
          if (ride.riderId === viewerUserId) {
            acceptedDriverIdsForRider.add(ride.driverId);
          }
        } else if (ride.isGuest) {
          acceptedDriverIdsForRider.add(ride.driverId);
        }
      }
    }
  }

  const currentBusinessDate = getBusinessDateString();
  const todayChecklistByDriver = new Map<string, string>();
  const rawTodayChecklists = db
    .prepare(
      'SELECT driverId, completedAt FROM driver_safety_checklists WHERE businessDate = ? AND allPassed = 1'
    )
    .all(currentBusinessDate) as Array<{ driverId: string; completedAt: string }>;
  for (const row of rawTodayChecklists) {
    todayChecklistByDriver.set(String(row.driverId), String(row.completedAt));
  }

  const drivers: DriverProfile[] = rawDrivers.map((d) => {
    const userRec = rawUsersById.get(String(d.userId));
    const driverIdStr = String(d.userId);
    const checklistCompletedAt = todayChecklistByDriver.get(driverIdStr) || null;
    const canSeeLocation =
      isAdminView || (viewerRole === 'rider' && acceptedDriverIdsForRider.has(driverIdStr));
    return {
      userId: driverIdStr,
      name: String(d.name),
      // Always mask admin phone numbers from non-admin views (even when admin is driving)
      phone: !isAdminView && Boolean(d.isAdminDriver) ? '' : String(d.phone),
      email: userRec ? String(userRec.email || '') : '',
      isAdminDriver: Boolean(d.isAdminDriver),
      adminTitle: d.adminTitle ? String(d.adminTitle) : null,
      vehicleMake: String(d.vehicleMake),
      vehicleModel: String(d.vehicleModel),
      vehicleYear: Number(d.vehicleYear),
      vehicleColor: String(d.vehicleColor),
      licensePlate: String(d.licensePlate),
      status: d.status as DriverProfile['status'],
      queuePosition: Number(d.queuePosition),
      lat: canSeeLocation ? Number(d.lat) : DOWNTOWN_MANSFIELD.lat,
      lng: canSeeLocation ? Number(d.lng) : DOWNTOWN_MANSFIELD.lng,
      locationVisible: canSeeLocation,
      lastLocationUpdatedAt:
        canSeeLocation && d.lastLocationUpdatedAt ? String(d.lastLocationUpdatedAt) : null,
      // Keep locateRequestedAt for admins OR the driver's own silent background GPS ping listener
      locateRequestedAt:
        (isAdminView || (viewerRole === 'driver' && viewerUserId === driverIdStr)) &&
        d.locateRequestedAt
          ? String(d.locateRequestedAt)
          : null,
      ratingAvg: Number(d.ratingAvg),
      ratingCount: Number(d.ratingCount),
      defaultNavApp: d.defaultNavApp as DriverProfile['defaultNavApp'],
      isApproved: Boolean(d.isApproved),
      regularRidesApproved: Boolean(d.vipOnly)
        ? false
        : isSupervisorVetSrDriver(driverIdStr)
          ? true
          : d.regularRidesApproved === undefined || d.regularRidesApproved === null
            ? true
            : Boolean(d.regularRidesApproved),
      vipRidesApproved: Boolean(d.vipOnly)
        ? true
        : isSupervisorVetSrDriver(driverIdStr)
          ? true
          : Boolean(d.vipRidesApproved),
      vipOnly: Boolean(d.vipOnly),
      inPersonVerifiedByAdmin: d.inPersonVerifiedByAdmin
        ? String(d.inPersonVerifiedByAdmin)
        : null,
      inPersonVerifiedAt: d.inPersonVerifiedAt ? String(d.inPersonVerifiedAt) : null,
      hasPasswordSet: Boolean(userRec && userRec.passwordHash),
      mustChangePassword: Boolean(userRec && userRec.mustChangePassword),
      licenseDocStatus: d.licenseDocStatus as DriverProfile['licenseDocStatus'],
      // Driver Onboarding private documents (DL#, DOB, Insurance Policy & Registration) restricted strictly to Main Administrator!
      driverLicenseNumber:
        isMainAdminView && d.driverLicenseNumber ? String(d.driverLicenseNumber) : null,
      driverDob: isMainAdminView && d.driverDob ? String(d.driverDob) : null,
      licenseExpiry: isMainAdminView && d.licenseExpiry ? String(d.licenseExpiry) : null,
      licenseFileName: isMainAdminView && d.licenseFileName ? String(d.licenseFileName) : null,
      insuranceDocStatus: d.insuranceDocStatus as DriverProfile['insuranceDocStatus'],
      insuranceCompanyName:
        isMainAdminView && d.insuranceCompanyName ? String(d.insuranceCompanyName) : null,
      insurancePolicyNumber:
        isMainAdminView && d.insurancePolicyNumber ? String(d.insurancePolicyNumber) : null,
      insuranceCoverageStart:
        isMainAdminView && d.insuranceCoverageStart ? String(d.insuranceCoverageStart) : null,
      insuranceExpiry: isMainAdminView && d.insuranceExpiry ? String(d.insuranceExpiry) : null,
      insuranceFileName:
        isMainAdminView && d.insuranceFileName ? String(d.insuranceFileName) : null,
      registrationDocStatus: d.registrationDocStatus as DriverProfile['registrationDocStatus'],
      registrationExpiry:
        isMainAdminView && d.registrationExpiry ? String(d.registrationExpiry) : null,
      registrationFileName:
        isMainAdminView && d.registrationFileName ? String(d.registrationFileName) : null,
      docsExpiredLocked: Boolean(d.docsExpiredLocked) || d.status === 'locked_expired_docs',
      documentReminders: remindersByDriver.get(String(d.userId)) || [],
      employmentStatus: (d.employmentStatus || 'new_hire') as DriverProfile['employmentStatus'],
      employmentStatusReason:
        isAdminView && d.employmentStatusReason ? String(d.employmentStatusReason) : null,
      employmentStatusUpdatedBy:
        isAdminView && d.employmentStatusUpdatedBy ? String(d.employmentStatusUpdatedBy) : null,
      employmentStatusUpdatedAt:
        isAdminView && d.employmentStatusUpdatedAt ? String(d.employmentStatusUpdatedAt) : null,
      blockedFromAllApps: Boolean(d.blockedFromAllApps) || d.employmentStatus === 'terminated',
      subcontractorAcknowledged: d.subcontractorAcknowledged !== 0,
      dailyCreditEarned: round2(Number(d.dailyCreditEarned || 0)),
      dailyCashCollected: round2(Number(d.dailyCashCollected || 0)),
      dailyTips: round2(Number(d.dailyTips || 0)),
      dailyOutOfRangeFees: round2(Number(d.dailyOutOfRangeFees || 0)),
      dailyCompanyShare: round2(Number(d.dailyCompanyShare || 0)),
      dailyBookingFees: round2(Number(d.dailyBookingFees || 0)),
      cashPayoutRequested: Boolean(d.cashPayoutRequested),
      cashPayoutAtmFee: round2(Number(d.cashPayoutAtmFee || 0)),
      activeRideId: activeByDriver[String(d.userId)] || null,
      queuedRideId: queuedByDriver[String(d.userId)] || null,
      dailySafetyChecklistCompletedToday: Boolean(checklistCompletedAt),
      dailySafetyChecklistCompletedAt: checklistCompletedAt,
      stripeAccountId:
        isAdminView || (viewerRole === 'driver' && viewerUserId === driverIdStr)
          ? d.stripeAccountId
            ? String(d.stripeAccountId)
            : null
          : null,
      stripeOnboardingComplete: Boolean(d.stripeOnboardingComplete),
      stripeChargesEnabled: Boolean(d.stripeChargesEnabled),
      stripePayoutsEnabled: Boolean(d.stripePayoutsEnabled),
      stripeAccountStatus: (d.stripeAccountStatus ||
        (d.stripeAccountId ? 'pending' : 'not_connected')) as DriverProfile['stripeAccountStatus'],
    };
  });

  // Restrict Blocked Addresses & Cancellation Logs in Admin Portal strictly to Main Supervisor Jack Hardy
  // (Rider view retains blockedAddresses solely for pickup-block notice matching)
  const rawBlocks =
    !isAdminView || isMainAdminView
      ? (db
          .prepare('SELECT * FROM blocked_addresses ORDER BY createdAt DESC')
          .all() as Record<string, unknown>[])
      : [];
  const blockedAddresses: BlockedAddress[] = rawBlocks.map((b) => ({
    id: String(b.id),
    address: String(b.address),
    normalizedAddress: String(b.normalizedAddress),
    balanceOwed: round2(Number(b.balanceOwed || 0)),
    reason: String(b.reason),
    riderId: b.riderId ? String(b.riderId) : null,
    riderName: b.riderName ? String(b.riderName) : null,
    rideId: b.rideId ? String(b.rideId) : null,
    isBannedCustomer: Boolean(b.isBannedCustomer),
    createdAt: String(b.createdAt),
    clearedAt: b.clearedAt ? String(b.clearedAt) : null,
    clearedByAdminId: b.clearedByAdminId ? String(b.clearedByAdminId) : null,
  }));

  const rawCancels = isMainAdminView
    ? (db
        .prepare('SELECT * FROM cancellation_logs ORDER BY createdAt DESC')
        .all() as Record<string, unknown>[])
    : [];
  const cancellationLogs: CancellationLog[] = rawCancels.map((c) => ({
    id: String(c.id),
    rideId: String(c.rideId),
    driverId: c.driverId ? String(c.driverId) : null,
    driverName: c.driverName ? String(c.driverName) : null,
    riderId: String(c.riderId),
    riderName: String(c.riderName),
    pickupAddress: String(c.pickupAddress),
    reason: c.reason as CancellationLog['reason'],
    childrenWithoutSeat: Number(c.childrenWithoutSeat || 1),
    attemptedEntryWithoutSeat: Boolean(c.attemptedEntryWithoutSeat),
    isOutOfRange: Boolean(c.isOutOfRange),
    totalFee: round2(Number(c.totalFee || 0)),
    driverShare: round2(Number(c.driverShare || 0)),
    companyShare: round2(Number(c.companyShare || 0)),
    paymentMethod: c.paymentMethod as 'card' | 'cash',
    unpaidBlocked: Boolean(c.unpaidBlocked),
    reviewedByAdminId: c.reviewedByAdminId ? String(c.reviewedByAdminId) : null,
    reviewedAt: c.reviewedAt ? String(c.reviewedAt) : null,
    adminNotes: c.adminNotes ? String(c.adminNotes) : null,
    createdAt: String(c.createdAt),
  }));

  // Resolve customer phone numbers (for online Supervisors Jack & Mandi ONLY — admin numbers ALWAYS masked!)
  const resolveCustomerPhone = (
    customerId: string,
    rideId: string | null,
    role?: string
  ): string | null => {
    if (role === 'admin' || role === 'co_admin') return null;
    const u = rawUsersById.get(customerId);
    if (u && u.role !== 'admin' && u.role !== 'co_admin' && u.phone) {
      return String(u.phone);
    }
    const drv = rawDriversById.get(customerId);
    if (drv && !drv.isAdminDriver && drv.phone) {
      return String(drv.phone);
    }
    if (rideId) {
      const r = rides.find((ride) => ride.id === rideId);
      if (r && r.riderPhone) return r.riderPhone;
    }
    const rByCustomer = rides.find((ride) => ride.riderId === customerId);
    if (rByCustomer && rByCustomer.riderPhone) return rByCustomer.riderPhone;
    return null;
  };

  // CRITICAL:
  // 1. Supervisor Chat admin access is strictly limited to Jack Hardy (admin-2) & Mandi Bonnette (admin-1).
  //    Any other admin account receives [] for chatMessages and chatSessions.
  // 2. Password reset support threads (pwreset-*) are strictly Main Supervisor (Jack Hardy) ONLY.
  // 3. Admin phone numbers are ALWAYS masked; customer phone numbers are shown ONLY to online Supervisors (Jack & Mandi).
  const canViewAnyChat = !isAdminView || isSupervisorChatAdmin;
  const rawChats = canViewAnyChat
    ? (db
        .prepare('SELECT * FROM chat_messages ORDER BY createdAt ASC')
        .all() as Record<string, unknown>[])
    : [];
  const chatMessages: ChatMessage[] = rawChats
    .filter((m) => isMainAdminView || !String(m.threadKey || '').startsWith('pwreset-'))
    .map((m) => {
      const senderRole = m.senderRole as UserRole;
      const isCustomerSender = senderRole !== 'admin' && senderRole !== 'co_admin';
      const senderPhone =
        isSupervisorChatAdmin && isCustomerSender
          ? resolveCustomerPhone(
              String(m.senderId),
              m.rideId ? String(m.rideId) : null,
              senderRole
            )
          : null;
      return {
        id: String(m.id),
        threadKey: String(m.threadKey),
        senderId: String(m.senderId),
        // Mask Supervisor identity as "Supervisor Chat" on customer-facing views (admin # always stripped)
        senderName: !isAdminView && !isCustomerSender ? 'Supervisor Chat' : String(m.senderName),
        senderRole,
        rideId: m.rideId ? String(m.rideId) : null,
        message: String(m.message),
        ...(isSupervisorChatAdmin && senderPhone ? { senderPhone } : {}),
        ...(isSupervisorChatAdmin
          ? { relayNumber: maskAdminPhoneDisplay(String(m.relayNumber || '')) || 'Masked' }
          : {}),
        createdAt: String(m.createdAt),
      };
    });

  const rawChatSessions = canViewAnyChat
    ? (db
        .prepare('SELECT * FROM chat_sessions ORDER BY queuedAt ASC')
        .all() as Record<string, unknown>[])
    : [];
  const chatSessions: ChatSession[] = rawChatSessions
    .filter((cs) => isMainAdminView || !String(cs.threadKey || '').startsWith('pwreset-'))
    .map((cs) => {
      const customerRole = cs.customerRole as UserRole;
      const customerPhone = isSupervisorChatAdmin
        ? resolveCustomerPhone(
            String(cs.customerId),
            cs.rideId ? String(cs.rideId) : null,
            customerRole
          )
        : null;
      return {
        threadKey: String(cs.threadKey),
        customerId: String(cs.customerId),
        customerName: String(cs.customerName),
        customerRole,
        ...(isSupervisorChatAdmin && customerPhone ? { customerPhone } : {}),
        rideId: cs.rideId ? String(cs.rideId) : null,
        lastMessage: String(cs.lastMessage),
        status: cs.status as ChatSessionStatus,
        assignedAdminId: cs.assignedAdminId ? String(cs.assignedAdminId) : null,
        // Customer views ALWAYS see "Supervisor Chat" (never personal admin phone numbers)
        assignedAdminName: cs.assignedAdminName
          ? isAdminView
            ? String(cs.assignedAdminName)
            : 'Supervisor Chat'
          : null,
        ...(isSupervisorChatAdmin
          ? {
              linkedAdminPhone: cs.linkedAdminPhone
                ? maskAdminPhoneDisplay(String(cs.linkedAdminPhone))
                : null,
            }
          : {}),
        queuedAt: String(cs.queuedAt),
        acceptedAt: cs.acceptedAt ? String(cs.acceptedAt) : null,
        updatedAt: String(cs.updatedAt),
      };
    });

  const rawSettlements = (
    isMainAdminView
      ? db.prepare('SELECT * FROM settlements ORDER BY createdAt DESC').all()
      : db
          .prepare('SELECT * FROM settlements WHERE createdAt >= ? ORDER BY createdAt DESC')
          .all(ninetyDaysCutoffIso)
  ) as Record<string, unknown>[];
  const settlements: SettlementRecord[] = rawSettlements.map((s) => ({
    id: String(s.id),
    receiptNumber: s.receiptNumber ? String(s.receiptNumber) : null,
    driverId: String(s.driverId),
    driverName: String(s.driverName),
    businessDate: String(s.businessDate),
    type: s.type as SettlementRecord['type'],
    creditEarned: round2(Number(s.creditEarned || 0)),
    cashCollected: round2(Number(s.cashCollected || 0)),
    netAmount: round2(Number(s.netAmount || 0)),
    payoutMethod:
      s.payoutMethod === 'cash_pickup' ||
      s.payoutMethod === 'cash_paid_to_admin' ||
      s.payoutMethod === 'stripe_connect'
        ? (s.payoutMethod as SettlementRecord['payoutMethod'])
        : 'direct_settlement',
    atmFee: round2(Number(s.atmFee || 0)),
    status: s.status as 'pending' | 'paid',
    payoutDestinationLabel: s.payoutDestinationLabel ? String(s.payoutDestinationLabel) : null,
    stripeTransferId: s.stripeTransferId ? String(s.stripeTransferId) : null,
    selfCheckout: Boolean(s.selfCheckout),
    markedPaidByAdminId: s.markedPaidByAdminId ? String(s.markedPaidByAdminId) : null,
    markedPaidAt: s.markedPaidAt ? String(s.markedPaidAt) : null,
    createdAt: String(s.createdAt),
  }));

  const employees = users
    .filter((u) => u.role === 'admin' || u.role === 'co_admin' || u.role === 'driver')
    .map((u) => ({
      id: u.id,
      name: u.name,
      roleLabel: u.adminTitle || 'Driver',
    }));

  const rawAdminMap = new Map<string, Record<string, unknown>>();
  for (const ru of rawUsers) {
    if (ru.role === 'admin' || ru.role === 'co_admin') {
      rawAdminMap.set(String(ru.id), ru);
    }
  }

  const onlineAdmins = users
    .filter((u) => u.role === 'admin' || u.role === 'co_admin')
    .map((u) => {
      const raw = rawAdminMap.get(u.id);
      return {
        id: u.id,
        name: u.name,
        role: u.role as 'admin' | 'co_admin',
        title: u.adminTitle || 'Supervisor',
        // Always mask admin phone numbers — never expose raw numbers to customers
        ...(isSupervisorChatAdmin
          ? { phone: maskAdminPhoneDisplay(String(raw?.phone || u.phone)) || 'Masked' }
          : {}),
        isAlsoDriver: u.isAlsoDriver,
        isOnline: raw ? Number(raw.adminOnline ?? 1) === 1 : true,
      };
    });

  // Forgotten Password Reset Requests are visible to BOTH Main Admin Jack and Co-Admins (either Admin may authorize resets)
  const passwordResetRequests: PasswordResetRequest[] = isAdminView
    ? (
        db
          .prepare('SELECT * FROM password_reset_requests ORDER BY createdAt DESC')
          .all() as Record<string, unknown>[]
      ).map((pr) => ({
        id: String(pr.id),
        driverId: String(pr.driverId),
        driverName: String(pr.driverName),
        driverEmail: String(pr.driverEmail),
        driverPhone: String(pr.driverPhone),
        accountRole: (pr.accountRole as PasswordResetRequest['accountRole']) || 'driver',
        reason: pr.reason ? String(pr.reason) : null,
        status: pr.status as 'pending' | 'completed',
        handledByAdminId: pr.handledByAdminId ? String(pr.handledByAdminId) : null,
        handledByAdminName: pr.handledByAdminName ? String(pr.handledByAdminName) : null,
        handledAt: pr.handledAt ? String(pr.handledAt) : null,
        createdAt: String(pr.createdAt),
      }))
    : [];

  const adminActivityLogs: AdminActivityLog[] = isMainAdminView
    ? (
        db
          .prepare('SELECT * FROM admin_activity_logs ORDER BY createdAt DESC LIMIT 250')
          .all() as Record<string, unknown>[]
      ).map((row) => {
        let parsedMeta: Record<string, string | number | boolean | null> | undefined;
        if (typeof row.metadataJson === 'string' && row.metadataJson.trim()) {
          try {
            parsedMeta = JSON.parse(row.metadataJson) as Record<
              string,
              string | number | boolean | null
            >;
          } catch {
            parsedMeta = undefined;
          }
        }
        return {
          id: String(row.id),
          adminId: String(row.adminId),
          adminName: String(row.adminName),
          adminRole: row.adminRole === 'co_admin' ? 'co_admin' : 'admin',
          category: row.category as AdminActivityCategory,
          action: String(row.action),
          targetType: row.targetType as AdminActivityLog['targetType'],
          targetId: row.targetId ? String(row.targetId) : null,
          targetName: row.targetName ? String(row.targetName) : null,
          summary: String(row.summary),
          reason: row.reason ? String(row.reason) : null,
          metadata: parsedMeta,
          createdAt: String(row.createdAt),
        };
      })
    : [];

  const driverSafetyChecklists: DriverSafetyChecklistRecord[] = isAdminView
    ? (
        db
          .prepare(
            'SELECT * FROM driver_safety_checklists ORDER BY businessDate DESC, completedAt DESC LIMIT 200'
          )
          .all() as Record<string, unknown>[]
      ).map((row) => ({
        id: String(row.id),
        driverId: String(row.driverId),
        driverName: String(row.driverName),
        vehicleSummary: String(row.vehicleSummary),
        licensePlate: String(row.licensePlate),
        businessDate: String(row.businessDate),
        tiresAndBrakesOk: Boolean(row.tiresAndBrakesOk),
        lightsAndSignalsOk: Boolean(row.lightsAndSignalsOk),
        seatbeltsAndRestraintsOk: Boolean(row.seatbeltsAndRestraintsOk),
        mirrorsAndWindshieldOk: Boolean(row.mirrorsAndWindshieldOk),
        interiorCleanAndOdorFreeOk: Boolean(row.interiorCleanAndOdorFreeOk),
        allPassed: Boolean(row.allPassed),
        notes: row.notes ? String(row.notes) : null,
        completedAt: String(row.completedAt),
      }))
    : [];

  return {
    serverTime: new Date().toISOString(),
    businessDate: getBusinessDateString(),
    companyContact: 'Supervisor Chat',
    sandboxMode: isSandboxModeActive(),
    users,
    drivers,
    rides,
    blockedAddresses,
    cancellationLogs,
    chatMessages,
    chatSessions,
    settlements,
    passwordResetRequests,
    adminActivityLogs,
    driverSafetyChecklists,
    employees,
    onlineAdmins,
  };
}

function isSandboxModeActive(): boolean {
  try {
    const row = db
      .prepare("SELECT value FROM app_settings WHERE key = 'sandbox_mode'")
      .get() as { value?: string } | undefined;
    if (row?.value === '0') return false;
  } catch {
    // Table may not exist before initSchema completes
  }
  return true;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function logAdminActivity(entry: {
  admin: { id: string; name: string; role: string };
  category: AdminActivityCategory;
  action: string;
  targetType: AdminActivityLog['targetType'];
  targetId?: string | null;
  targetName?: string | null;
  summary: string;
  reason?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO admin_activity_logs (
      id, adminId, adminName, adminRole, category, action, targetType, targetId, targetName, summary, reason, metadataJson, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    makeId('act'),
    entry.admin.id,
    entry.admin.name,
    entry.admin.role === 'co_admin' ? 'co_admin' : 'admin',
    entry.category,
    entry.action,
    entry.targetType,
    entry.targetId ?? null,
    entry.targetName ?? null,
    entry.summary,
    entry.reason ?? null,
    entry.metadata ? JSON.stringify(entry.metadata) : null,
    now
  );
}

async function createServer() {
  const app = express();

  // Stripe Webhook must receive raw unparsed request body before express.json()
  app.post(
    '/api/payments/stripe/webhook',
    express.raw({ type: 'application/json' }),
    (req, res) => {
      const stripe = getStripeClient();
      const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
      if (!stripe || !webhookSecret) {
        return res.status(400).json({ error: 'Stripe webhook is not configured.' });
      }
      const sig = req.headers['stripe-signature'];
      if (typeof sig !== 'string' || !sig) {
        return res.status(400).json({ error: 'Missing Stripe signature header.' });
      }
      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
      } catch (err) {
        return res.status(400).json({
          error: `Webhook signature verification failed: ${err instanceof Error ? err.message : 'invalid signature'}`,
        });
      }

      if (event.type === 'account.updated') {
        const acct = event.data.object as Stripe.Account;
        const matchedDriver = db
          .prepare('SELECT userId FROM drivers WHERE stripeAccountId = ?')
          .get(acct.id) as { userId: string } | undefined;
        if (matchedDriver) {
          syncStripeAccountFields(matchedDriver.userId, acct);
          broadcastUpdate('driver:stripe_updated');
        }
      }

      return res.json({ received: true });
    }
  );

  app.use(express.json({ limit: '6mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url || '/', 'http://localhost').pathname;
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  function broadcastUpdate(eventType: string) {
    const payload = JSON.stringify({ type: eventType, timestamp: new Date().toISOString() });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    });
  }

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() }));
  });

  // Automatically check driver documentation expiration & send 45/35/25/15/5-day reminders and 0-day immediate lock
  evaluateAndEnforceDriverDocuments();
  setInterval(() => {
    const { stateChanged } = evaluateAndEnforceDriverDocuments();
    if (stateChanged) {
      broadcastUpdate('driver:doc_compliance_updated');
    }
  }, 60 * 1000);

  // ---- STATE SNAPSHOT (Strictly enforces Admin Bearer session & per-supervisor RBAC before exposing Admin-only fields) ----
  app.get('/api/state', (req, res) => {
    const roleParam = String(req.query.role || 'rider') as UserRole;
    let safeRole: UserRole = ['rider', 'driver', 'admin', 'co_admin'].includes(roleParam)
      ? roleParam
      : 'rider';
    let viewerUserId: string | null = null;
    if (safeRole === 'admin' || safeRole === 'co_admin') {
      const adminSess = getAdminBearerSession(req);
      if (!adminSess) {
        safeRole = 'rider';
      } else {
        safeRole = adminSess.session.role;
        viewerUserId = adminSess.session.userId;
      }
    } else if (safeRole === 'rider') {
      const riderSess = getRiderBearerSession(req);
      if (riderSess) {
        viewerUserId = riderSess.session.userId;
      } else {
        const userSess = getBearerSession(req);
        if (userSess && userSess.session.role === 'rider') {
          viewerUserId = userSess.session.userId;
        }
      }
    } else if (safeRole === 'driver') {
      const drvSess = getBearerSession(req);
      if (drvSess) {
        viewerUserId = drvSess.session.userId;
      }
    }
    res.json(buildStateSnapshot(safeRole, viewerUserId));
  });

  // ---- WEBSITE, FIREBASE WEB & APP STORE QR SHARE LINKS (Persisted in SQLite app_settings) ----
  const readAppSetting = (key: string): string => {
    try {
      const row = db
        .prepare('SELECT value FROM app_settings WHERE key = ?')
        .get(key) as { value?: string } | undefined;
      return typeof row?.value === 'string' ? row.value.trim() : '';
    } catch {
      return '';
    }
  };

  const sanitizeHttpUrl = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      return parsed.toString().replace(/\/$/, '');
    } catch {
      return null;
    }
  };

  app.get('/api/public/share-links', (_req, res) => {
    res.json({
      websiteUrl: readAppSetting('website_url'),
      firebaseWebUrl: readAppSetting('firebase_web_url'),
      iosAppStoreUrl: readAppSetting('ios_app_store_url'),
      androidPlayStoreUrl: readAppSetting('android_play_store_url'),
    });
  });

  app.put('/api/admin/share-links', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const body = req.body || {};
    const nextWebsiteUrl =
      body.websiteUrl !== undefined
        ? sanitizeHttpUrl(body.websiteUrl)
        : readAppSetting('website_url');
    const nextFirebaseWebUrl =
      body.firebaseWebUrl !== undefined
        ? sanitizeHttpUrl(body.firebaseWebUrl)
        : readAppSetting('firebase_web_url');
    const nextIosAppStoreUrl =
      body.iosAppStoreUrl !== undefined
        ? sanitizeHttpUrl(body.iosAppStoreUrl)
        : readAppSetting('ios_app_store_url');
    const nextAndroidPlayStoreUrl =
      body.androidPlayStoreUrl !== undefined
        ? sanitizeHttpUrl(body.androidPlayStoreUrl)
        : readAppSetting('android_play_store_url');
    if (
      nextWebsiteUrl === null ||
      nextFirebaseWebUrl === null ||
      nextIosAppStoreUrl === null ||
      nextAndroidPlayStoreUrl === null
    ) {
      return res.status(400).json({
        error:
          'Please enter valid http:// or https:// URLs (for example https://apps.apple.com/... or https://play.google.com/...).',
      });
    }
    const now = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO app_settings (key, value, updatedAt)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
    `);
    upsert.run('website_url', nextWebsiteUrl, now);
    upsert.run('firebase_web_url', nextFirebaseWebUrl, now);
    upsert.run('ios_app_store_url', nextIosAppStoreUrl, now);
    upsert.run('android_play_store_url', nextAndroidPlayStoreUrl, now);
    broadcastUpdate('settings:share_links_updated');
    res.json({
      ok: true,
      websiteUrl: nextWebsiteUrl,
      firebaseWebUrl: nextFirebaseWebUrl,
      iosAppStoreUrl: nextIosAppStoreUrl,
      androidPlayStoreUrl: nextAndroidPlayStoreUrl,
    });
  });

  // ---- SMART OS-DETECTING QR REDIRECT (/get-app) ----
  // Mobile iOS -> Apple App Store link (or iOS install flow)
  // Mobile Android -> Google Play Store link (or Android install flow)
  // Computer / Desktop OS (Windows, macOS, Linux, ChromeOS) -> 24/7 Rides Website
  app.get('/get-app', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Vary', 'User-Agent, Sec-CH-UA-Platform, Sec-CH-UA-Mobile');

    const rawApp = typeof req.query.app === 'string' ? req.query.app.trim().toLowerCase() : 'rider';
    const targetApp = rawApp === 'driver' ? 'driver' : 'rider';

    const ua = String(req.headers['user-agent'] || '');
    const chPlatform = String(req.headers['sec-ch-ua-platform'] || '').replace(/"/g, '');

    const isIOS = /iPhone|iPad|iPod|CriOS|FxiOS/i.test(ua) || /^iOS$/i.test(chPlatform);
    const isAndroid = !isIOS && (/Android/i.test(ua) || /^Android$/i.test(chPlatform));

    const safeWebsiteUrl = sanitizeHttpUrl(readAppSetting('website_url')) || '';
    const safeIosStoreUrl = sanitizeHttpUrl(readAppSetting('ios_app_store_url')) || '';
    const safeAndroidStoreUrl = sanitizeHttpUrl(readAppSetting('android_play_store_url')) || '';

    if (isIOS) {
      if (safeIosStoreUrl) {
        return res.redirect(302, safeIosStoreUrl);
      }
      return res.redirect(302, `/?app=${targetApp}&install=ios&signup=1`);
    }

    if (isAndroid) {
      if (safeAndroidStoreUrl) {
        return res.redirect(302, safeAndroidStoreUrl);
      }
      return res.redirect(302, `/?app=${targetApp}&install=android&signup=1`);
    }

    // Computer OS (Windows, macOS, Linux, ChromeOS, etc.) -> 24/7 Rides Website
    if (safeWebsiteUrl) {
      return res.redirect(302, safeWebsiteUrl);
    }
    return res.redirect(302, '/');
  });

  // ---- ADMIN AUTHENTICATION (Phone + Password; Equal Reset Privileges for Mandi & Jack; Zero Password Visibility; Must Request on Login Screen) ----
  app.get('/api/auth/admin-status', (_req, res) => {
    const mandi = db
      .prepare("SELECT passwordHash FROM users WHERE id = 'admin-1'")
      .get() as { passwordHash?: string | null } | undefined;
    const jack = db
      .prepare("SELECT passwordHash FROM users WHERE id = 'admin-2'")
      .get() as { passwordHash?: string | null } | undefined;
    const unsetAdmin = db
      .prepare("SELECT id FROM users WHERE role IN ('admin', 'co_admin') AND (passwordHash IS NULL OR passwordHash = '') LIMIT 1")
      .get() as { id: string } | undefined;
    res.json({
      mandiPasswordSet: Boolean(mandi?.passwordHash),
      jackPasswordSet: Boolean(jack?.passwordHash),
      anyAdminUnset: Boolean(unsetAdmin),
    });
  });

  // All sign-in protocols are bypassed ONLY while temporary Sandbox Mode is active;
  // when Live Mode is active (!isSandboxModeActive()), all sign-in protocols are strictly enforced.
  const LOGIN_SCREENS_DISABLED = process.env.DISABLE_LOGIN_SCREENS === 'true';

  app.post('/api/auth/open-session', (req, res) => {
    if (!isSandboxModeActive() && !LOGIN_SCREENS_DISABLED) {
      return res.status(403).json({
        error: 'Live Mode is active — all sign-in protocols are enforced. Please sign in with your credentials.',
      });
    }
    const { role, userId } = req.body || {};
    const requestedId = typeof userId === 'string' ? userId.trim() : '';

    if (role === 'admin') {
      const adminRow = (
        requestedId
          ? db
              .prepare("SELECT * FROM users WHERE id = ? AND role IN ('admin', 'co_admin')")
              .get(requestedId)
          : db
              .prepare(
                "SELECT * FROM users WHERE role IN ('admin', 'co_admin') ORDER BY CASE WHEN id = 'admin-2' THEN 0 ELSE 1 END, createdAt ASC LIMIT 1"
              )
              .get()
      ) as Record<string, unknown> | undefined;
      if (!adminRow) {
        return res.status(404).json({ error: 'No admin account available.' });
      }
      const adminId = String(adminRow.id);
      const adminRole: 'admin' | 'co_admin' =
        adminRow.role === 'admin' ? 'admin' : 'co_admin';
      const isMainAdminJack = adminId === 'admin-2';
      if (isMainAdminJack && !hasActiveAdminSessionForUser(adminId)) {
        // Both Supervisor Chat and Driver start unselected until Jack explicitly selects them
        const alreadyInDriver = hasActiveDriverSessionForUser(adminId);
        db.prepare('UPDATE users SET adminOnline = 0, isAlsoDriver = ? WHERE id = ?').run(
          alreadyInDriver ? 1 : 0,
          adminId
        );
        if (!alreadyInDriver) {
          db.prepare("UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?").run(
            adminId
          );
          normalizeQueueOrdering();
        }
      }
      const token = createAdminSession(adminId, adminRole, false);
      return res.json({
        token,
        adminId,
        adminName: String(adminRow.name),
        adminTitle: adminRow.adminTitle ? String(adminRow.adminTitle) : 'Admin',
        role: adminRole,
        isAlsoDriver: Boolean(adminRow.isAlsoDriver),
        mustChangePassword: false,
        sandboxSession: true,
        requiresModeSelection: isMainAdminJack,
      });
    }

    if (role === 'driver') {
      const driverRow = (
        requestedId
          ? db
              .prepare(
                "SELECT d.userId, d.name, u.role FROM drivers d JOIN users u ON u.id = d.userId WHERE d.userId = ? AND d.blockedFromAllApps = 0 AND d.employmentStatus != 'terminated'"
              )
              .get(requestedId)
          : db
              .prepare(
                "SELECT d.userId, d.name, u.role FROM drivers d JOIN users u ON u.id = d.userId WHERE d.blockedFromAllApps = 0 AND d.employmentStatus != 'terminated' ORDER BY CASE WHEN d.userId = 'admin-2' THEN 1 ELSE 0 END, d.queuePosition ASC LIMIT 1"
              )
              .get()
      ) as { userId: string; name: string; role: UserRole } | undefined;
      if (!driverRow) {
        return res.status(404).json({ error: 'No active driver account available.' });
      }
      const token = createDriverSession(driverRow.userId, driverRow.role, false);
      return res.json({
        token,
        driverId: driverRow.userId,
        driverName: driverRow.name,
        mustChangePassword: false,
        sandboxSession: true,
      });
    }

    if (role === 'rider') {
      const riderRow = (
        requestedId
          ? db.prepare("SELECT * FROM users WHERE id = ? AND role = 'rider'").get(requestedId)
          : db
              .prepare(
                "SELECT * FROM users WHERE role = 'rider' ORDER BY CASE WHEN id = 'rider-1' THEN 0 ELSE 1 END, createdAt ASC LIMIT 1"
              )
              .get()
      ) as Record<string, unknown> | undefined;
      if (!riderRow) {
        return res.status(404).json({ error: 'No rider account available.' });
      }
      const token = createRiderSession(String(riderRow.id), false);
      return res.json({
        token,
        riderId: String(riderRow.id),
        riderName: String(riderRow.name),
        email: String(riderRow.email || ''),
        mustChangePassword: false,
        sandboxSession: true,
      });
    }

    return res.status(400).json({ error: 'Invalid session role.' });
  });

  // Step 1 of Admin First-Time Login & Password Setup: verify telephone number & return profile info for confirmation
  app.post('/api/auth/admin-first-time-lookup', (req, res) => {
    const { phone } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    if (phoneDigits.length < 7) {
      return res.status(400).json({ error: 'Enter your authorized Admin telephone number on file.' });
    }

    const admins = db
      .prepare("SELECT * FROM users WHERE role IN ('admin', 'co_admin')")
      .all() as Record<string, unknown>[];
    const matched = admins.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === phoneDigits
    );
    if (!matched) {
      return res.status(403).json({
        error: 'Telephone number does not match an authorized Admin account on file.',
      });
    }
    if (matched.passwordHash) {
      logAdminActivity({
        admin: {
          id: String(matched.id),
          name: String(matched.name),
          role: matched.role === 'co_admin' ? 'co_admin' : 'admin',
        },
        category: 'security_auth',
        action: 'Blocked Duplicate First-Time Admin Setup Attempt',
        targetType: 'admin',
        targetId: String(matched.id),
        targetName: String(matched.name),
        summary: `Account ${String(matched.name)} (${String(matched.phone)}) attempted first-time setup after password was already created. Triggered WARNING: CALL MANDY OR JACK ASAP.`,
        reason: 'Security lockout on repeated first-time account setup',
      });
      broadcastUpdate('security:duplicate_setup_attempt');
      return res.status(403).json({
        alreadySetUp: true,
        warningMessage: 'WARNING: CALL MANDY OR JACK ASAP',
        error: 'WARNING: CALL MANDY OR JACK ASAP',
        supportAccount: {
          userId: String(matched.id),
          name: String(matched.name),
          phone: String(matched.phone),
          role: matched.role === 'co_admin' ? 'co_admin' : 'admin',
          threadKey: `pwreset-${String(matched.id)}`,
        },
      });
    }

    const linkedDriver = db
      .prepare('SELECT vehicleYear, vehicleColor, vehicleMake, vehicleModel, licensePlate FROM drivers WHERE userId = ?')
      .get(String(matched.id)) as Record<string, unknown> | undefined;

    res.json({
      ok: true,
      profile: {
        name: String(matched.name),
        phone: String(matched.phone),
        email: String(matched.email || ''),
        adminTitle: matched.adminTitle ? String(matched.adminTitle) : 'Admin',
        isAlsoDriver: Boolean(matched.isAlsoDriver),
        vehicleSummary: linkedDriver
          ? `${linkedDriver.vehicleYear} ${linkedDriver.vehicleColor} ${linkedDriver.vehicleMake} ${linkedDriver.vehicleModel} (${linkedDriver.licensePlate})`
          : null,
      },
    });
  });

  // One-time initial password creation for Admins (Mandi, Jack, or Admin-Only / Driver & Admin onboarded accounts)
  // If an Admin already set up their password and tries to re-set up as a first-time user, trigger WARNING: CALL MANDY OR JACK ASAP immediately.
  app.post('/api/auth/admin-initial-setup', (req, res) => {
    const { phone, password } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    const rawPwd = typeof password === 'string' ? password : '';

    if (phoneDigits.length < 7) {
      return res.status(400).json({
        error: 'Enter your telephone number on file.',
      });
    }

    const admins = db
      .prepare("SELECT * FROM users WHERE role IN ('admin', 'co_admin')")
      .all() as Record<string, unknown>[];
    const matched = admins.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === phoneDigits
    );
    if (!matched) {
      return res.status(403).json({
        error: 'Telephone number does not match an authorized Admin account on file.',
      });
    }
    if (matched.passwordHash) {
      logAdminActivity({
        admin: {
          id: String(matched.id),
          name: String(matched.name),
          role: matched.role === 'co_admin' ? 'co_admin' : 'admin',
        },
        category: 'security_auth',
        action: 'Blocked Duplicate First-Time Admin Setup Attempt',
        targetType: 'admin',
        targetId: String(matched.id),
        targetName: String(matched.name),
        summary: `Account ${String(matched.name)} (${String(matched.phone)}) attempted first-time setup after password was already created. Triggered WARNING: CALL MANDY OR JACK ASAP.`,
        reason: 'Security lockout on repeated first-time account setup',
      });
      broadcastUpdate('security:duplicate_setup_attempt');
      return res.status(403).json({
        alreadySetUp: true,
        warningMessage: 'WARNING: CALL MANDY OR JACK ASAP',
        error: 'WARNING: CALL MANDY OR JACK ASAP',
        supportAccount: {
          userId: String(matched.id),
          name: String(matched.name),
          phone: String(matched.phone),
          role: matched.role === 'co_admin' ? 'co_admin' : 'admin',
          threadKey: `pwreset-${String(matched.id)}`,
        },
      });
    }
    const pwdCheck = validatePasswordStrength(rawPwd);
    if (!pwdCheck.valid) {
      return res.status(400).json({
        error: `Password does not meet security requirements: ${pwdCheck.errors.join(' ')}`,
      });
    }

    const adminId = String(matched.id);
    const isMainAdminJack = adminId === 'admin-2';
    // Main Admin Jack (admin-2) may log into Supervisor Chat and Driver at the same time.
    // All other Admins with a Driver account may only be logged into one account at a time.
    if (!isMainAdminJack && hasActiveDriverSessionForUser(adminId)) {
      return res.status(409).json({
        activeOtherAccount: 'driver',
        error:
          'You are currently logged into your Driver account. Admins with both Admin and Driver accounts may only be logged into one account at a time — please sign out of the Driver App first.',
      });
    }

    const role = matched.role === 'co_admin' ? 'co_admin' : 'admin';
    db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?').run(
      hashPassword(rawPwd),
      adminId
    );
    if (isMainAdminJack) {
      // Main Admin Jack must explicitly select Supervisor Chat and/or Driver after logging in
      const alreadyInDriver = hasActiveDriverSessionForUser(adminId);
      db.prepare('UPDATE users SET adminOnline = 0, isAlsoDriver = ? WHERE id = ?').run(
        alreadyInDriver ? 1 : 0,
        adminId
      );
      if (!alreadyInDriver) {
        db.prepare("UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?").run(
          adminId
        );
        normalizeQueueOrdering();
      }
    }
    const token = createAdminSession(adminId, role, false);
    broadcastUpdate('admin:password_initialized');
    res.json({
      ok: true,
      token,
      adminId,
      adminName: String(matched.name),
      role,
      mustChangePassword: false,
      requiresModeSelection: isMainAdminJack,
    });
  });

  app.post('/api/auth/admin-login', (req, res) => {
    const { phone, password } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    const rawPwd = typeof password === 'string' ? password : '';

    if (phoneDigits.length < 7 || !rawPwd) {
      return res
        .status(400)
        .json({ error: 'Admin phone number and password are required.' });
    }

    const admins = db
      .prepare("SELECT * FROM users WHERE role IN ('admin', 'co_admin')")
      .all() as Record<string, unknown>[];
    const matched = admins.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === phoneDigits
    );

    if (!matched) {
      return res.status(401).json({ error: 'Invalid Admin phone number or password.' });
    }
    if (Boolean(matched.isBanned)) {
      return res.status(403).json({
        error: 'Access Deactivated: This Admin account is currently inactive. Contact Main Admin Jack Hardy.',
      });
    }
    if (!matched.passwordHash) {
      return res.status(401).json({
        needsInitialSetup: true,
        error:
          'No password has been set for this Admin account yet. Tap "First-Time Log In & Set Up Password" to verify your info and create your 8–16 character password.',
      });
    }
    if (!verifyPassword(rawPwd, String(matched.passwordHash))) {
      return res.status(401).json({ error: 'Invalid Admin phone number or password.' });
    }

    const adminId = String(matched.id);
    const isMainAdminJack = adminId === 'admin-2';
    // Main Admin Jack (admin-2) may log into Supervisor Chat and Driver at the same time.
    // All other Admins with a Driver account may only be logged into one account at a time.
    if (!isMainAdminJack && hasActiveDriverSessionForUser(adminId)) {
      return res.status(409).json({
        activeOtherAccount: 'driver',
        error:
          'You are currently logged into your Driver account. Admins with both Admin and Driver accounts may only be logged into one account at a time — please sign out of the Driver App first.',
      });
    }

    if (isMainAdminJack) {
      // Main Admin Jack must explicitly select Supervisor Chat and/or Driver after logging in
      const alreadyInDriver = hasActiveDriverSessionForUser(adminId);
      db.prepare('UPDATE users SET adminOnline = 0, isAlsoDriver = ? WHERE id = ?').run(
        alreadyInDriver ? 1 : 0,
        adminId
      );
      if (!alreadyInDriver) {
        db.prepare("UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?").run(
          adminId
        );
        normalizeQueueOrdering();
      }
      broadcastUpdate('admin:login_mode_reset');
    }

    const role = matched.role === 'co_admin' ? 'co_admin' : 'admin';
    const mustChangePassword = Boolean(matched.mustChangePassword);
    const token = createAdminSession(adminId, role, mustChangePassword);
    res.json({
      ok: true,
      token,
      adminId,
      adminName: String(matched.name),
      role,
      mustChangePassword,
      requiresModeSelection: isMainAdminJack,
    });
  });

  // Forced immediate personal password change when an Admin logs in with a reset temporary password
  app.post('/api/auth/admin-change-password', (req, res) => {
    const found = getAdminBearerSession(req);
    if (!found) {
      return res.status(401).json({ error: 'Admin session expired. Please sign in again.' });
    }
    const { currentPassword, newPassword } = req.body || {};
    const curPwd = typeof currentPassword === 'string' ? currentPassword : '';
    const nextPwd = typeof newPassword === 'string' ? newPassword : '';

    if (!curPwd || !nextPwd) {
      return res.status(400).json({ error: 'Current temporary password and new password are required.' });
    }
    const userRow = db
      .prepare('SELECT id, passwordHash FROM users WHERE id = ?')
      .get(found.session.userId) as { id: string; passwordHash?: string | null } | undefined;
    if (!userRow || !verifyPassword(curPwd, userRow.passwordHash)) {
      return res.status(401).json({ error: 'Current temporary password is incorrect.' });
    }
    if (curPwd === nextPwd) {
      return res.status(400).json({ error: 'New password must be different from your temporary password.' });
    }
    const check = validatePasswordStrength(nextPwd);
    if (!check.valid) {
      return res.status(400).json({
        error: `Password does not meet security requirements: ${check.errors.join(' ')}`,
      });
    }

    db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?').run(
      hashPassword(nextPwd),
      found.session.userId
    );
    // Redact any previously delivered temporary password message in support chat once redeemed
    db.prepare(
      "UPDATE chat_messages SET message = '[Temporary password redeemed and cleared after password change]' WHERE threadKey = ? AND message LIKE 'Temporary Password Issued by %'"
    ).run(`pwreset-${found.session.userId}`);
    found.session.mustChangePassword = false;
    broadcastUpdate('admin:password_changed');
    res.json({ ok: true, mustChangePassword: false });
  });

  // Admin Login-Screen Password Change / Reset Request (REQUIRED before any Admin password can be changed!)
  app.post('/api/auth/admin-request-reset', (req, res) => {
    const { phone, reason } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    if (phoneDigits.length < 7) {
      return res.status(400).json({ error: 'Enter your Admin telephone number to request a password change.' });
    }

    const admins = db
      .prepare("SELECT id, name, email, phone, role FROM users WHERE role IN ('admin', 'co_admin')")
      .all() as Array<{ id: string; name: string; email: string; phone: string; role: string }>;
    const matched = admins.find((u) => normalizePhoneDigits(u.phone) === phoneDigits);

    if (matched) {
      const cleanReason =
        typeof reason === 'string' && reason.trim()
          ? reason.trim().slice(0, 240)
          : 'Admin requested password change from Admin login screen';
      const now = new Date().toISOString();
      const existingPending = db
        .prepare("SELECT id FROM password_reset_requests WHERE driverId = ? AND status = 'pending' LIMIT 1")
        .get(matched.id) as { id: string } | undefined;
      if (existingPending) {
        db.prepare(
          'UPDATE password_reset_requests SET reason = ?, accountRole = ?, createdAt = ? WHERE id = ?'
        ).run(cleanReason, matched.role, now, existingPending.id);
      } else {
        db.prepare(`
          INSERT INTO password_reset_requests (
            id, driverId, driverName, driverEmail, driverPhone, accountRole, reason, status, createdAt
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(
          makeId('pwreq'),
          matched.id,
          matched.name,
          matched.email,
          matched.phone,
          matched.role,
          cleanReason,
          now
        );
      }
      broadcastUpdate('password_reset:requested');
    }

    res.json({
      ok: true,
      message:
        'Admin password change request submitted. Either Mandi Bonnette or Jack Hardy can now issue a temporary reset password inside the Admin Portal (neither Admin can view anyone else’s personal password).',
    });
  });

  app.post('/api/auth/admin-logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      const existing = adminSessions.get(token);
      adminSessions.delete(token);
      if (existing) {
        // Turn Supervisor Chat offline for this Admin on logout and requeue any active chats held by them
        const nowIso = new Date().toISOString();
        db.prepare('UPDATE users SET adminOnline = 0 WHERE id = ?').run(existing.userId);
        db.prepare(`
          UPDATE chat_sessions
          SET status = 'queued',
              assignedAdminId = NULL,
              assignedAdminName = NULL,
              linkedAdminPhone = NULL,
              acceptedAt = NULL,
              updatedAt = ?
          WHERE status = 'active' AND assignedAdminId = ?
        `).run(nowIso, existing.userId);
        promoteQueuedChatsForAvailableSupervisors(nowIso);
        broadcastUpdate('admin:logout');
      }
    }
    res.json({ ok: true });
  });

  function generateSecureTempPassword(): string {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghjkmnpqrstuvwxyz';
    const digits = '23456789';
    const special = '!@#$%&*';
    const all = upper + lower + digits + special;
    const pick = (pool: string) => pool[crypto.randomBytes(1)[0] % pool.length];
    const chars = [
      pick(upper),
      pick(upper),
      pick(lower),
      pick(lower),
      pick(digits),
      pick(digits),
      pick(special),
      pick(all),
      pick(all),
      pick(all),
    ];
    // Fisher-Yates shuffle using crypto.randomBytes
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomBytes(1)[0] % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return `247-${chars.join('')}`;
  }

  function deliverTempPasswordToSupportChat(params: {
    admin: { id: string; name: string; phone?: string | null; role: UserRole };
    targetId: string;
    targetName: string;
    targetRole: UserRole;
    tempPassword: string;
  }) {
    const threadKey = `pwreset-${params.targetId}`;
    const nowIso = new Date().toISOString();
    const relayPhone = params.admin.phone || HIDDEN_ADMIN_CHAT_RELAY;
    const msgText = `Temporary Password Issued by ${params.admin.name}: ${params.tempPassword} — Sign in with your telephone number on file and this temporary password. You MUST immediately create your own private password before proceeding.`;

    const existing = db
      .prepare('SELECT threadKey FROM chat_sessions WHERE threadKey = ?')
      .get(threadKey) as { threadKey: string } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE chat_sessions
        SET customerName = ?,
            lastMessage = ?,
            assignedAdminId = ?,
            assignedAdminName = ?,
            linkedAdminPhone = ?,
            acceptedAt = COALESCE(acceptedAt, ?),
            updatedAt = ?
        WHERE threadKey = ?
      `).run(
        `${params.targetName} (Password Reset Support)`,
        'Temporary password delivered via Support Chat',
        params.admin.id,
        params.admin.name,
        relayPhone,
        nowIso,
        nowIso,
        threadKey
      );
    } else {
      db.prepare(`
        INSERT INTO chat_sessions (
          threadKey, customerId, customerName, customerRole, rideId, lastMessage,
          status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
        ) VALUES (?, ?, ?, ?, NULL, ?, 'active', ?, ?, ?, ?, ?, ?)
      `).run(
        threadKey,
        params.targetId,
        `${params.targetName} (Password Reset Support)`,
        params.targetRole,
        'Temporary password delivered via Support Chat',
        params.admin.id,
        params.admin.name,
        relayPhone,
        nowIso,
        nowIso,
        nowIso
      );
    }

    db.prepare(`
      INSERT INTO chat_messages (
        id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `).run(
      makeId('chat'),
      threadKey,
      params.admin.id,
      params.admin.name,
      params.admin.role,
      msgText,
      relayPhone,
      nowIso
    );
    return threadKey;
  }

  // Either Admin (Main Admin Jack or Co-Admin such as Mandi) may authorize a forgotten Admin password reset -> resets to Driver247
  app.post('/api/admin/change-admin-password', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const { targetAdminId, newPassword, generateTempPassword, sendToSupportChat, useStandardReset } =
      req.body || {};
    const cleanTarget = typeof targetAdminId === 'string' ? targetAdminId.trim() : '';
    if (!cleanTarget) {
      return res.status(400).json({ error: 'Select an Admin account to reset.' });
    }

    const pendingReq = db
      .prepare("SELECT id FROM password_reset_requests WHERE driverId = ? AND status = 'pending' LIMIT 1")
      .get(cleanTarget) as { id: string } | undefined;
    if (!pendingReq && !sendToSupportChat) {
      return res.status(400).json({
        error:
          'Password Change Request Required: To reset a forgotten Admin password, it MUST first be requested on the Admin login screen.',
      });
    }

    const shouldUseStandard =
      useStandardReset === true ||
      (!generateTempPassword && !(typeof newPassword === 'string' && newPassword.trim()));
    const effectivePwd = shouldUseStandard
      ? FORGOTTEN_STAFF_RESET_PASSWORD
      : generateTempPassword
        ? generateSecureTempPassword()
        : typeof newPassword === 'string'
          ? newPassword
          : FORGOTTEN_STAFF_RESET_PASSWORD;

    const pwdCheck = validatePasswordStrength(effectivePwd);
    if (!pwdCheck.valid) {
      return res.status(400).json({
        error: `Password does not meet security requirements: ${pwdCheck.errors.join(' ')}`,
      });
    }

    const targetRow = db
      .prepare("SELECT id, name, role FROM users WHERE id = ? AND role IN ('admin', 'co_admin')")
      .get(cleanTarget) as { id: string; name: string; role: UserRole } | undefined;
    if (!targetRow) {
      return res.status(404).json({ error: 'Target Admin account not found.' });
    }

    const now = new Date().toISOString();
    // Always set mustChangePassword = 1 so the Admin immediately creates their own private password upon signing in with Driver247
    db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 1 WHERE id = ?').run(
      hashPassword(effectivePwd),
      cleanTarget
    );
    db.prepare(`
      UPDATE password_reset_requests
      SET status = 'completed', handledByAdminId = ?, handledByAdminName = ?, handledAt = ?
      WHERE driverId = ? AND status = 'pending'
    `).run(admin.id, admin.name, now, cleanTarget);
    revokeAdminSessionsForUser(cleanTarget);

    let supportThreadKey: string | null = null;
    if (sendToSupportChat || generateTempPassword) {
      supportThreadKey = deliverTempPasswordToSupportChat({
        admin,
        targetId: cleanTarget,
        targetName: targetRow.name,
        targetRole: targetRow.role,
        tempPassword: effectivePwd,
      });
    }

    logAdminActivity({
      admin,
      category: 'security_auth',
      action: 'Admin Forgotten Password Reset Authorized',
      targetType: 'admin',
      targetId: cleanTarget,
      targetName: targetRow.name,
      summary: `Authorized forgotten password reset for ${targetRow.name} (reset to standard temporary password; immediate private password change enforced).`,
      reason: sendToSupportChat
        ? 'Admin forgotten password authorized via Support Chat'
        : 'Admin forgotten password authorized by Supervisor',
      metadata: {
        mustChangePassword: true,
        sentViaSupportChat: Boolean(supportThreadKey),
        standardReset: effectivePwd === FORGOTTEN_STAFF_RESET_PASSWORD,
      },
    });

    broadcastUpdate('admin:password_changed');
    res.json({
      ok: true,
      targetAdminId: cleanTarget,
      targetAdminName: targetRow.name,
      mustChangePassword: true,
      resetToStandardDriver247: effectivePwd === FORGOTTEN_STAFF_RESET_PASSWORD,
      sentToSupportChat: Boolean(supportThreadKey),
      supportThreadKey,
    });
  });

  // ---- NEW ACCOUNT REGISTRATION (Riders ONLY — ONLY stores Name, Home/Billing Address, Phone, Email & Face Photo) ----
  app.post('/api/users/register', (req, res) => {
    const {
      name,
      phone,
      email,
      password,
      role,
      homeAddress,
      billingAddress,
      facePhoto,
      disclaimerAcknowledged,
    } = req.body || {};

    if (role === 'driver') {
      return res.status(403).json({
        error:
          "Drivers cannot self-register. You must meet in person with a 24/7 Rides Admin with valid proof (Driver's License, Auto Insurance, and Vehicle Registration) to be added to the system.",
      });
    }

    if (!disclaimerAcknowledged) {
      return res.status(400).json({
        error:
          'Legal Disclaimer Required: You must read and check the Privacy Disclaimer box at the bottom of the sign-up form before your Rider account can be created.',
      });
    }

    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim() : '';
    const cleanHome = typeof homeAddress === 'string' ? homeAddress.trim() : '';
    const cleanBilling = typeof billingAddress === 'string' && billingAddress.trim()
      ? billingAddress.trim()
      : cleanHome;
    const cleanFacePhoto = sanitizeFacePhotoDataUrl(facePhoto);

    if (!cleanName || !cleanPhone || role !== 'rider') {
      return res
        .status(400)
        .json({ error: 'Full name, telephone number, and valid rider role are required.' });
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ error: 'A valid email address is required for your Rider profile.' });
    }
    if (!cleanHome) {
      return res.status(400).json({ error: 'Home/billing address is required for your Rider profile.' });
    }
    if (!cleanFacePhoto) {
      return res.status(400).json({
        error: 'A valid face photo (JPEG, PNG, or WebP) is required to create a Rider account.',
      });
    }

    const rawPwd = typeof password === 'string' ? password : '';
    if (rawPwd.length < 8 || rawPwd.length > 16) {
      return res
        .status(400)
        .json({ error: 'Please choose an account password between 8 and 16 characters.' });
    }

    const phoneDigits = normalizePhoneDigits(cleanPhone);
    if (phoneDigits.length < 7) {
      return res.status(400).json({ error: 'Please provide a valid telephone number.' });
    }

    // Prevent duplicate rider phone registrations
    const existingRiders = db
      .prepare("SELECT id, phone FROM users WHERE role = 'rider'")
      .all() as Array<{ id: string; phone: string }>;
    if (existingRiders.some((u) => normalizePhoneDigits(u.phone) === phoneDigits)) {
      return res.status(409).json({
        error:
          'An account with this telephone number already exists. Use Rider Sign In with your telephone number and password.',
      });
    }

    const id = makeId('rider');
    const now = new Date().toISOString();
    const pwdHash = hashPassword(rawPwd);

    // STRICT DATA MINIMIZATION: Only store Name, Home/Billing Address, Phone Number, Email, Face Photo & hashed password
    db.prepare(`
      INSERT INTO users (
        id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress, billingAddress, facePhoto,
        cardLast4, cardBrand, cardAuthorized, passwordHash, mustChangePassword,
        idType, idDob, idExpirationDate, idVerified, idRedactedImage,
        seniorDiscount, militaryDiscount, preferredDriverId,
        isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee, createdAt
      ) VALUES (?, ?, ?, ?, 'rider', NULL, 0, ?, ?, ?, NULL, NULL, 0, ?, 0, NULL, NULL, NULL, 0, NULL, 0, 0, NULL, 0, 0, 0, NULL, NULL, ?)
    `).run(
      id,
      cleanName,
      cleanPhone,
      cleanEmail,
      cleanHome,
      cleanBilling,
      cleanFacePhoto,
      pwdHash,
      now
    );

    const token = createRiderSession(id, false);
    broadcastUpdate('user:created');
    res.json({ ok: true, id, token, riderName: cleanName });
  });

  // ---- RIDER FORGOTTEN PASSWORD: Mandatory Supervisor Chat + Admin Verification of Last 4 Digits of Last Accepted Payment ----
  app.post('/api/auth/rider-request-reset', (req, res) => {
    const { phone } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    if (phoneDigits.length < 7) {
      return res
        .status(400)
        .json({ error: 'Enter your registered telephone number to open Supervisor Chat for a password reset.' });
    }

    const riders = db
      .prepare("SELECT id, name, phone, isBanned FROM users WHERE role = 'rider'")
      .all() as Array<{ id: string; name: string; phone: string; isBanned?: number }>;
    const matched = riders.find((u) => normalizePhoneDigits(u.phone) === phoneDigits);

    if (!matched) {
      return res.status(404).json({
        error: 'No Rider account was found with that telephone number.',
      });
    }

    if (Boolean(matched.isBanned) || isPhoneBlockedByTermination(matched.phone)) {
      return res.status(403).json({
        error: 'Access Blocked: This account cannot be reset.',
      });
    }

    const threadKey = `pwreset-${matched.id}`;
    const nowIso = new Date().toISOString();
    const { availableSupervisors } = getSupervisorChatAvailability();
    const sessionStatus: ChatSessionStatus = availableSupervisors.length > 0 ? 'ringing' : 'queued';
    const routedPhone = availableSupervisors.length === 1 ? availableSupervisors[0].phone : null;
    const openingText =
      'RIDER FORGOTTEN PASSWORD REQUEST — Rider needs a password reset. Please verify the last 4 digits of their last accepted payment before resetting and giving them their new temporary password.';

    const existingSession = db
      .prepare('SELECT threadKey FROM chat_sessions WHERE threadKey = ?')
      .get(threadKey) as { threadKey: string } | undefined;

    if (existingSession) {
      db.prepare(`
        UPDATE chat_sessions
        SET customerName = ?, customerRole = 'rider', lastMessage = ?, status = ?, linkedAdminPhone = ?, updatedAt = ?
        WHERE threadKey = ?
      `).run(`${matched.name} (Password Reset)`, openingText, sessionStatus, routedPhone, nowIso, threadKey);
    } else {
      db.prepare(`
        INSERT INTO chat_sessions (
          threadKey, customerId, customerName, customerRole, rideId, lastMessage,
          status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
        ) VALUES (?, ?, ?, 'rider', NULL, ?, ?, NULL, NULL, ?, ?, NULL, ?)
      `).run(
        threadKey,
        matched.id,
        `${matched.name} (Password Reset)`,
        openingText,
        sessionStatus,
        routedPhone,
        nowIso,
        nowIso
      );
    }

    db.prepare(`
      INSERT INTO chat_messages (
        id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
      ) VALUES (?, ?, ?, ?, 'rider', NULL, ?, ?, ?)
    `).run(
      makeId('chat'),
      threadKey,
      matched.id,
      matched.name,
      'Forgotten Password Request: I need help resetting my Rider password. Please verify the last 4 digits of my last accepted payment.',
      HIDDEN_ADMIN_CHAT_RELAY,
      nowIso
    );

    broadcastUpdate('chat:message');
    res.json({
      ok: true,
      requiresSupervisorChat: true,
      threadKey,
      riderId: matched.id,
      riderName: matched.name,
      phone: matched.phone,
      message:
        'Supervisor Chat opened! Please message the Supervisor the last 4 digits of your last accepted payment. Once verified, the Admin will reset your password and send it to you right here in chat.',
    });
  });

  app.post('/api/auth/rider-login', (req, res) => {
    const { phone, password } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    const rawPwd = typeof password === 'string' ? password : '';

    if (phoneDigits.length < 7 || !rawPwd) {
      return res
        .status(400)
        .json({ error: 'Telephone number and password are required to sign in.' });
    }

    const riders = db
      .prepare("SELECT * FROM users WHERE role = 'rider'")
      .all() as Record<string, unknown>[];
    const matched = riders.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === phoneDigits
    );

    if (!matched) {
      return res
        .status(401)
        .json({ error: 'Invalid telephone number or password. Please try again.' });
    }

    if (!matched.passwordHash) {
      return res.status(401).json({
        error:
          'Your one-time passcode has expired because no new password was set. Click "Reset Password" on the Rider login screen to generate a fresh one-time login passcode.',
      });
    }

    // Exact case-sensitive password verification (strictly enforces upper/lowercase on 247RidesGuest and personal passwords)
    if (!verifyPassword(rawPwd, String(matched.passwordHash))) {
      return res
        .status(401)
        .json({ error: 'Invalid telephone number or password (passwords are case-sensitive).' });
    }

    if (Boolean(matched.isBanned) || isPhoneBlockedByTermination(String(matched.phone || ''))) {
      return res.status(403).json({
        error:
          'Access Blocked: This account has been terminated and blocked from all 24/7 Rides apps.',
      });
    }

    const isOneTimeReset =
      Boolean(matched.oneTimeResetPending) || Boolean(matched.mustChangePassword);

    if (isOneTimeReset) {
      // Immediately consume the one-time default passcode in DB so 247RidesGuest CANNOT be reused if they do not change it now!
      db.prepare(
        'UPDATE users SET passwordHash = NULL, oneTimeResetPending = 0, mustChangePassword = 1 WHERE id = ?'
      ).run(String(matched.id));
    }

    const token = createRiderSession(String(matched.id), isOneTimeReset);
    res.json({
      ok: true,
      token,
      riderId: String(matched.id),
      riderName: String(matched.name),
      mustChangePassword: isOneTimeReset,
      oneTimeCodeConsumed: isOneTimeReset,
    });
  });

  app.post('/api/auth/rider-change-password', (req, res) => {
    const found = getRiderBearerSession(req);
    if (!found) {
      return res.status(401).json({ error: 'Rider session expired. Please sign in again.' });
    }
    const { newPassword } = req.body || {};
    const nextPwd = typeof newPassword === 'string' ? newPassword : '';
    if (nextPwd.length < 6) {
      return res
        .status(400)
        .json({ error: 'New password must be at least 6 characters long.' });
    }
    if (nextPwd === DEFAULT_RIDER_RESET_PASSWORD) {
      return res.status(400).json({
        error: 'You must choose a personal password different from the default one-time passcode.',
      });
    }

    db.prepare(
      'UPDATE users SET passwordHash = ?, mustChangePassword = 0, oneTimeResetPending = 0 WHERE id = ?'
    ).run(hashPassword(nextPwd), found.session.userId);
    found.session.mustChangePassword = false;
    broadcastUpdate('rider:password_changed');
    res.json({ ok: true, mustChangePassword: false });
  });

  app.post('/api/auth/rider-logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      riderSessions.delete(token);
    }
    res.json({ ok: true });
  });

  // ---- RIDER SELF-PAY UNPAID CANCELLATION BALANCE (Unblocks Rider & Pickup Address) ----
  app.post('/api/riders/:id/pay-balance', async (req, res) => {
    const { id } = req.params;
    const { stripePaymentIntentId } = req.body || {};

    const riderSess = getRiderBearerSession(req);
    const adminSess = getAdminBearerSession(req);
    const isAuthorized =
      (riderSess && riderSess.session.userId === id) ||
      Boolean(adminSess && isAdminUser(adminSess.session.userId));
    if (!isAuthorized) {
      return res.status(401).json({ error: 'Please sign in to your rider account to pay your balance.' });
    }

    const rider = db
      .prepare("SELECT * FROM users WHERE id = ? AND role = 'rider'")
      .get(id) as Record<string, unknown> | undefined;
    if (!rider) return res.status(404).json({ error: 'Rider account not found.' });
    if (Boolean(rider.isBanned)) {
      return res.status(403).json({
        error: 'Banned accounts cannot self-unblock. Please contact 24/7 Rides Administration.',
      });
    }

    const balanceOwed = round2(Number(rider.unpaidBalance || 0));
    if (balanceOwed <= 0) {
      return res.status(400).json({ error: 'Your account has no unpaid balance due.' });
    }

    const stripe = getStripeClient();
    const stripeConfig = getStripePublicConfig();
    if (!stripe || !stripeConfig.configured) {
      return res.status(400).json({
        error:
          'Stripe Connect is awaiting API keys in Settings → Secrets. Please add STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY or contact Supervisor Chat.',
      });
    }

    if (typeof stripePaymentIntentId !== 'string' || !stripePaymentIntentId.trim()) {
      return res.status(400).json({
        error: 'Card payment confirmation via Stripe is required to clear your balance.',
      });
    }

    try {
      const verified = await verifyAndConsumeStripePaymentIntent({
        stripe,
        paymentIntentId: stripePaymentIntentId,
        expectedAmountDollars: balanceOwed,
        kind: 'unpaid_balance',
        referenceId: id,
      });

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET unpaidBalance = 0, isBlocked = 0 WHERE id = ?').run(id);
      db.prepare(
        'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ? WHERE riderId = ? AND clearedAt IS NULL AND isBannedCustomer = 0'
      ).run(nowIso, 'stripe-self-pay', id);

      broadcastUpdate('rider:balance_paid');
      return res.json({
        ok: true,
        paidAmount: balanceOwed,
        paymentIntentId: verified.paymentIntentId,
        receiptUrl: verified.receiptUrl,
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to verify Stripe payment.',
      });
    }
  });

  // ---- STEP 1 OF DRIVER FIRST-TIME LOGIN: LOOK UP & VERIFY ONBOARDED INFORMATION ----
  app.post('/api/auth/driver-first-time-lookup', (req, res) => {
    const { phone } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    if (phoneDigits.length < 7) {
      return res.status(400).json({ error: 'Enter your telephone number on file.' });
    }

    const candidateRows = db
      .prepare(`
        SELECT u.*, d.vehicleMake, d.vehicleModel, d.vehicleYear, d.vehicleColor, d.licensePlate,
               d.blockedFromAllApps, d.employmentStatus
        FROM users u
        INNER JOIN drivers d ON d.userId = u.id
      `)
      .all() as Record<string, unknown>[];

    const matchedUser = candidateRows.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === phoneDigits
    );
    if (!matchedUser) {
      return res.status(403).json({
        error:
          'Telephone number not found on file. You must be added by an Admin before setting up your first-time password.',
      });
    }
    if (
      Boolean(matchedUser.blockedFromAllApps) ||
      String(matchedUser.employmentStatus || '') === 'terminated'
    ) {
      return res.status(403).json({
        error:
          'Access Revoked: This driver has been Terminated and is blocked from all 24/7 Rides apps.',
      });
    }
    if (matchedUser.passwordHash) {
      logAdminActivity({
        admin: { id: 'admin-1', name: 'Security Monitor', role: 'admin' },
        category: 'security_auth',
        action: 'Blocked Duplicate First-Time Driver Setup Attempt',
        targetType: 'driver',
        targetId: String(matchedUser.id),
        targetName: String(matchedUser.name),
        summary: `Driver ${String(matchedUser.name)} (${String(matchedUser.phone)}) attempted first-time account setup after password was already created. Triggered WARNING: CALL MANDY OR JACK ASAP.`,
        reason: 'Security lockout on repeated first-time account setup',
      });
      broadcastUpdate('security:duplicate_setup_attempt');
      return res.status(403).json({
        alreadySetUp: true,
        warningMessage: 'WARNING: CALL MANDY OR JACK ASAP',
        error: 'WARNING: CALL MANDY OR JACK ASAP',
        supportAccount: {
          userId: String(matchedUser.id),
          name: String(matchedUser.name),
          phone: String(matchedUser.phone),
          role: matchedUser.role as UserRole,
          threadKey: `pwreset-${String(matchedUser.id)}`,
        },
      });
    }

    res.json({
      ok: true,
      profile: {
        name: String(matchedUser.name),
        phone: String(matchedUser.phone),
        email: String(matchedUser.email || ''),
        vehicleYear: Number(matchedUser.vehicleYear || 0),
        vehicleColor: String(matchedUser.vehicleColor || ''),
        vehicleMake: String(matchedUser.vehicleMake || ''),
        vehicleModel: String(matchedUser.vehicleModel || ''),
        licensePlate: String(matchedUser.licensePlate || ''),
        isAdminDriver: matchedUser.role === 'admin' || matchedUser.role === 'co_admin',
      },
    });
  });

  // ---- DRIVER FIRST-TIME USER PASSWORD SETUP (Telephone Number on File; Giant Warning if Already Set Up) ----
  app.post('/api/auth/driver-initial-setup', (req, res) => {
    const { phone, identifier, password } = req.body || {};
    const rawPhone =
      typeof phone === 'string' && phone.trim()
        ? phone.trim()
        : typeof identifier === 'string'
          ? identifier.trim()
          : '';
    const phoneDigits = normalizePhoneDigits(rawPhone);
    const rawPwd = typeof password === 'string' ? password : '';

    if (phoneDigits.length < 7) {
      return res.status(400).json({
        error: 'Enter your telephone number on file.',
      });
    }

    const candidateRows = db
      .prepare(`
        SELECT u.*
        FROM users u
        INNER JOIN drivers d ON d.userId = u.id
      `)
      .all() as Record<string, unknown>[];

    const matchedUser = candidateRows.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === phoneDigits
    );

    if (!matchedUser) {
      return res.status(403).json({
        error:
          'Telephone number not found on file. You must be onboarded in person by Supervisor Jack Hardy first.',
      });
    }

    const driverRec = db
      .prepare('SELECT blockedFromAllApps, employmentStatus FROM drivers WHERE userId = ?')
      .get(String(matchedUser.id)) as
      | { blockedFromAllApps?: number; employmentStatus?: string }
      | undefined;
    if (
      driverRec &&
      (Boolean(driverRec.blockedFromAllApps) || driverRec.employmentStatus === 'terminated')
    ) {
      return res.status(403).json({
        error:
          'Access Revoked: This driver has been Terminated and is blocked from all 24/7 Rides apps.',
      });
    }

    // CRITICAL SECURITY RULE: If a driver (or driver & admin) already set up their password and tries to
    // re-set up their account as a first-time user after forgetting their password, IMMEDIATELY trigger the giant flashing red warning!
    if (matchedUser.passwordHash) {
      logAdminActivity({
        admin: { id: 'admin-1', name: 'Security Monitor', role: 'admin' },
        category: 'security_auth',
        action: 'Blocked Duplicate First-Time Driver Setup Attempt',
        targetType: 'driver',
        targetId: String(matchedUser.id),
        targetName: String(matchedUser.name),
        summary: `Driver ${String(matchedUser.name)} (${String(matchedUser.phone)}) attempted first-time account setup after password was already created. Triggered WARNING: CALL MANDY OR JACK ASAP.`,
        reason: 'Security lockout on repeated first-time account setup',
      });
      broadcastUpdate('security:duplicate_setup_attempt');
      return res.status(403).json({
        alreadySetUp: true,
        warningMessage: 'WARNING: CALL MANDY OR JACK ASAP',
        error: 'WARNING: CALL MANDY OR JACK ASAP',
        supportAccount: {
          userId: String(matchedUser.id),
          name: String(matchedUser.name),
          phone: String(matchedUser.phone),
          role: matchedUser.role as UserRole,
          threadKey: `pwreset-${String(matchedUser.id)}`,
        },
      });
    }

    const pwdCheck = validatePasswordStrength(rawPwd);
    if (!pwdCheck.valid) {
      return res.status(400).json({
        error: `Password does not meet security requirements: ${pwdCheck.errors.join(' ')}`,
      });
    }

    const driverId = String(matchedUser.id);
    if (driverId !== 'admin-2' && hasActiveAdminSessionForUser(driverId)) {
      return res.status(409).json({
        activeOtherAccount: 'admin',
        error:
          'You are currently logged into your Admin account. Admins with both Admin and Driver accounts may only be logged into one account at a time — please sign out of the Admin Portal first.',
      });
    }

    db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?').run(
      hashPassword(rawPwd),
      driverId
    );

    const token = createDriverSession(driverId, matchedUser.role as UserRole, false);
    broadcastUpdate('driver:password_initialized');

    res.json({
      ok: true,
      token,
      driverId,
      driverName: String(matchedUser.name),
      mustChangePassword: false,
    });
  });

  // ---- DRIVER AUTHENTICATION (Telephone Number on File + Password; Supports Driver Only & Driver+Admin) ----
  app.post('/api/auth/driver-login', (req, res) => {
    const { phone, identifier, password } = req.body || {};
    const rawId =
      typeof phone === 'string' && phone.trim()
        ? phone.trim()
        : typeof identifier === 'string'
          ? identifier.trim()
          : '';
    const rawPwd = typeof password === 'string' ? password : '';

    if (!rawId || !rawPwd) {
      return res
        .status(400)
        .json({ error: 'Telephone number and password are required.' });
    }

    const idDigits = normalizePhoneDigits(rawId);
    if (idDigits.length < 7) {
      return res
        .status(400)
        .json({ error: 'Please sign in using your telephone number on file and password.' });
    }

    const candidateRows = db
      .prepare(`
        SELECT u.*
        FROM users u
        INNER JOIN drivers d ON d.userId = u.id
      `)
      .all() as Record<string, unknown>[];

    const matchedUser = candidateRows.find(
      (u) => normalizePhoneDigits(String(u.phone || '')) === idDigits
    );

    if (!matchedUser) {
      return res
        .status(401)
        .json({ error: 'Invalid telephone number or password.' });
    }

    const driverRec = db
      .prepare('SELECT blockedFromAllApps, employmentStatus FROM drivers WHERE userId = ?')
      .get(String(matchedUser.id)) as
      | { blockedFromAllApps?: number; employmentStatus?: string }
      | undefined;
    if (
      driverRec &&
      (Boolean(driverRec.blockedFromAllApps) || driverRec.employmentStatus === 'terminated')
    ) {
      return res.status(403).json({
        error:
          'Access Revoked: This driver has been Terminated and is blocked from all 24/7 Rides apps.',
      });
    }

    if (!matchedUser.passwordHash) {
      return res.status(401).json({
        needsInitialSetup: true,
        error:
          'No password has been created for this telephone number yet. Tap "First-Time Log In & Set Up Password" to verify your info and create your 8–16 character password.',
      });
    }

    const valid = verifyPassword(rawPwd, String(matchedUser.passwordHash));
    if (!valid) {
      return res
        .status(401)
        .json({ error: 'Invalid telephone number or password.' });
    }

    const driverId = String(matchedUser.id);
    if (driverId !== 'admin-2' && hasActiveAdminSessionForUser(driverId)) {
      return res.status(409).json({
        activeOtherAccount: 'admin',
        error:
          'You are currently logged into your Admin account. Admins with both Admin and Driver accounts may only be logged into one account at a time — please sign out of the Admin Portal first.',
      });
    }

    const mustChangePassword = Boolean(matchedUser.mustChangePassword);
    const token = createDriverSession(
      driverId,
      matchedUser.role as UserRole,
      mustChangePassword
    );

    res.json({
      ok: true,
      token,
      driverId,
      driverName: String(matchedUser.name),
      mustChangePassword,
    });
  });

  app.post('/api/auth/driver-change-password', (req, res) => {
    const found = getBearerSession(req);
    if (!found) {
      return res.status(401).json({ error: 'Driver session expired. Please sign in again.' });
    }
    const { currentPassword, newPassword } = req.body || {};
    const curPwd = typeof currentPassword === 'string' ? currentPassword : '';
    const nextPwd = typeof newPassword === 'string' ? newPassword : '';

    if (!curPwd || !nextPwd) {
      return res
        .status(400)
        .json({ error: 'Current temporary password and new password are required.' });
    }

    const userRow = db
      .prepare('SELECT id, name, passwordHash FROM users WHERE id = ?')
      .get(found.session.userId) as Record<string, unknown> | undefined;

    if (!userRow || !verifyPassword(curPwd, userRow.passwordHash as string | null)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    if (curPwd === nextPwd) {
      return res
        .status(400)
        .json({ error: 'New password must be different from your temporary password.' });
    }

    const check = validatePasswordStrength(nextPwd);
    if (!check.valid) {
      return res.status(400).json({
        error: `Password does not meet security requirements: ${check.errors.join(' ')}`,
      });
    }

    const newHash = hashPassword(nextPwd);
    db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?').run(
      newHash,
      found.session.userId
    );
    // Redact any previously delivered temporary password message in support chat once redeemed
    db.prepare(
      "UPDATE chat_messages SET message = '[Temporary password redeemed and cleared after password change]' WHERE threadKey = ? AND message LIKE 'Temporary Password Issued by %'"
    ).run(`pwreset-${found.session.userId}`);
    found.session.mustChangePassword = false;

    broadcastUpdate('driver:password_changed');
    res.json({ ok: true, mustChangePassword: false });
  });

  // ---- CONTACT SUPPORT CHAT FROM FLASHING WARNING BOX (Driver / Admin Password Reset Support) ----
  app.post('/api/auth/support-chat/start', (req, res) => {
    const { phone, initialMessage } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    if (phoneDigits.length < 7) {
      return res.status(400).json({ error: 'Valid telephone number on file is required to contact support.' });
    }

    const staffUsers = db
      .prepare("SELECT id, name, email, phone, role FROM users WHERE role IN ('driver', 'admin', 'co_admin')")
      .all() as Array<{ id: string; name: string; email: string; phone: string; role: UserRole }>;
    const matched = staffUsers.find((u) => normalizePhoneDigits(u.phone) === phoneDigits);
    if (!matched) {
      return res.status(404).json({ error: 'Account not found for this telephone number.' });
    }

    const nowIso = new Date().toISOString();
    const threadKey = `pwreset-${matched.id}`;
    const reasonText = 'Clicked CONTACT SUPPORT on flashing warning box — needs temporary password via chat';

    // Ensure pending password_reset_requests row exists so Mandi & Jack see it immediately in Admin Portal
    const existingPending = db
      .prepare("SELECT id FROM password_reset_requests WHERE driverId = ? AND status = 'pending' LIMIT 1")
      .get(matched.id) as { id: string } | undefined;
    if (existingPending) {
      db.prepare(
        'UPDATE password_reset_requests SET reason = ?, accountRole = ?, createdAt = ? WHERE id = ?'
      ).run(reasonText, matched.role, nowIso, existingPending.id);
    } else {
      db.prepare(`
        INSERT INTO password_reset_requests (
          id, driverId, driverName, driverEmail, driverPhone, accountRole, reason, status, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        makeId('pwreq'),
        matched.id,
        matched.name,
        matched.email || '',
        matched.phone,
        matched.role,
        reasonText,
        nowIso
      );
    }

    const activeOther = db
      .prepare("SELECT threadKey FROM chat_sessions WHERE status = 'active' AND threadKey != ? LIMIT 1")
      .get(threadKey) as { threadKey: string } | undefined;
    const existingSession = db
      .prepare('SELECT status FROM chat_sessions WHERE threadKey = ?')
      .get(threadKey) as { status: string } | undefined;
    const nextStatus: ChatSessionStatus =
      existingSession?.status === 'active'
        ? 'active'
        : activeOther
          ? 'queued'
          : 'ringing';

    const cleanInitialMsg =
      typeof initialMessage === 'string' && initialMessage.trim()
        ? initialMessage.trim().slice(0, 500)
        : `[PASSWORD RESET SUPPORT] Hi Mandi / Jack — this is ${matched.name} (${matched.phone}). I forgot my password and need a temporary password so I can sign in and immediately change it.`;

    if (existingSession) {
      db.prepare(`
        UPDATE chat_sessions
        SET customerName = ?,
            customerRole = ?,
            lastMessage = ?,
            status = ?,
            updatedAt = ?
        WHERE threadKey = ?
      `).run(
        `${matched.name} (Password Reset Support)`,
        matched.role,
        cleanInitialMsg,
        nextStatus,
        nowIso,
        threadKey
      );
    } else {
      db.prepare(`
        INSERT INTO chat_sessions (
          threadKey, customerId, customerName, customerRole, rideId, lastMessage,
          status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, ?, NULL, ?)
      `).run(
        threadKey,
        matched.id,
        `${matched.name} (Password Reset Support)`,
        matched.role,
        cleanInitialMsg,
        nextStatus,
        nowIso,
        nowIso
      );
    }

    // Add initial support message if the most recent message isn't identical within 30s
    const latestMsg = db
      .prepare('SELECT message, createdAt FROM chat_messages WHERE threadKey = ? ORDER BY createdAt DESC LIMIT 1')
      .get(threadKey) as { message: string; createdAt: string } | undefined;
    const recentSame =
      latestMsg &&
      latestMsg.message === cleanInitialMsg &&
      Date.now() - new Date(latestMsg.createdAt).getTime() < 30000;
    if (!recentSame) {
      db.prepare(`
        INSERT INTO chat_messages (
          id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
      `).run(
        makeId('chat'),
        threadKey,
        matched.id,
        matched.name,
        matched.role === 'driver' ? 'driver' : 'rider',
        cleanInitialMsg,
        HIDDEN_ADMIN_CHAT_RELAY,
        nowIso
      );
    }

    broadcastUpdate('password_reset:support_chat_started');
    res.json({
      ok: true,
      threadKey,
      userId: matched.id,
      name: matched.name,
      phone: matched.phone,
      role: matched.role,
    });
  });

  app.get('/api/auth/support-chat/:threadKey', (req, res) => {
    const { threadKey } = req.params;
    const phoneQuery = typeof req.query.phone === 'string' ? req.query.phone : '';
    const phoneDigits = normalizePhoneDigits(phoneQuery);
    if (!threadKey.startsWith('pwreset-') || phoneDigits.length < 7) {
      return res.status(403).json({ error: 'Authorized telephone verification required.' });
    }
    const targetUserId = threadKey.slice('pwreset-'.length);
    const userRow = db
      .prepare('SELECT id, name, phone, role FROM users WHERE id = ?')
      .get(targetUserId) as { id: string; name: string; phone: string; role: UserRole } | undefined;
    if (!userRow || normalizePhoneDigits(userRow.phone) !== phoneDigits) {
      return res.status(403).json({ error: 'Telephone number does not match this support thread.' });
    }

    const rawMsgs = db
      .prepare('SELECT id, threadKey, senderId, senderName, senderRole, rideId, message, createdAt FROM chat_messages WHERE threadKey = ? ORDER BY createdAt ASC')
      .all(threadKey) as Array<Record<string, unknown>>;
    const sessionRow = db
      .prepare('SELECT threadKey, status, assignedAdminName, updatedAt FROM chat_sessions WHERE threadKey = ?')
      .get(threadKey) as Record<string, unknown> | undefined;

    res.json({
      ok: true,
      threadKey,
      messages: rawMsgs.map((m) => ({
        id: String(m.id),
        threadKey: String(m.threadKey),
        senderId: String(m.senderId),
        senderName: String(m.senderName),
        senderRole: m.senderRole as UserRole,
        rideId: m.rideId ? String(m.rideId) : null,
        message: String(m.message),
        createdAt: String(m.createdAt),
      })),
      session: sessionRow
        ? {
            threadKey: String(sessionRow.threadKey),
            status: String(sessionRow.status),
            assignedAdminName: sessionRow.assignedAdminName ? String(sessionRow.assignedAdminName) : null,
            updatedAt: String(sessionRow.updatedAt),
          }
        : null,
    });
  });

  app.post('/api/auth/support-chat/:threadKey/message', (req, res) => {
    const { threadKey } = req.params;
    const { phone, message } = req.body || {};
    const phoneDigits = normalizePhoneDigits(typeof phone === 'string' ? phone : '');
    const cleanMsg = typeof message === 'string' ? message.trim().slice(0, 600) : '';
    if (!threadKey.startsWith('pwreset-') || phoneDigits.length < 7) {
      return res.status(403).json({ error: 'Authorized telephone verification required.' });
    }
    if (!cleanMsg) {
      return res.status(400).json({ error: 'Message text is required.' });
    }
    const targetUserId = threadKey.slice('pwreset-'.length);
    const userRow = db
      .prepare('SELECT id, name, phone, role FROM users WHERE id = ?')
      .get(targetUserId) as { id: string; name: string; phone: string; role: UserRole } | undefined;
    if (!userRow || normalizePhoneDigits(userRow.phone) !== phoneDigits) {
      return res.status(403).json({ error: 'Telephone number does not match this support thread.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE chat_sessions
      SET lastMessage = ?, updatedAt = ?
      WHERE threadKey = ?
    `).run(cleanMsg, nowIso, threadKey);

    const msgId = makeId('chat');
    db.prepare(`
      INSERT INTO chat_messages (
        id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `).run(
      msgId,
      threadKey,
      userRow.id,
      userRow.name,
      userRow.role === 'driver' ? 'driver' : 'rider',
      cleanMsg,
      HIDDEN_ADMIN_CHAT_RELAY,
      nowIso
    );

    broadcastUpdate('chat:message');
    res.json({ ok: true, id: msgId });
  });

  function executeDriverLogOffAutoPay(driverId: string): {
    ok: boolean;
    error?: string;
    status: DriverStatus;
    creditEarned: number;
    cashCollected: number;
    netAmount: number;
    owesCash: boolean;
    autoPaySettlement: {
      id: string;
      receiptNumber: string;
      amount: number;
      batchId: string;
      status: 'paid';
      message: string;
    } | null;
  } {
    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(driverId) as
      | Record<string, unknown>
      | undefined;
    if (!driver) {
      return {
        ok: false,
        error: 'Driver not found.',
        status: 'offline',
        creditEarned: 0,
        cashCollected: 0,
        netAmount: 0,
        owesCash: false,
        autoPaySettlement: null,
      };
    }

    const creditEarned = round2(Number(driver.dailyCreditEarned || 0));
    const cashCollected = round2(Number(driver.dailyCashCollected || 0));
    const netAmount = round2(creditEarned - cashCollected);
    const owesCash = netAmount < 0;

    const nextStatus: DriverStatus = owesCash ? 'locked_cash_owed' : 'offline';
    const nowIso = new Date().toISOString();
    let autoPaySettlement: {
      id: string;
      receiptNumber: string;
      amount: number;
      batchId: string;
      status: 'paid';
      message: string;
    } | null = null;

    if (netAmount > 0) {
      const settlementId = makeId('settle');
      const settleReceiptNumber = nextUniqueReceiptNumber(
        driverId,
        String(driver.licensePlate || ''),
        '247RIDES'
      );
      const destLabel = 'End-of-Day Earnings Logged (Direct Admin Settlement)';
      db.prepare(`
        INSERT INTO settlements (
          id, receiptNumber, driverId, driverName, businessDate, type, creditEarned, cashCollected,
          netAmount, payoutMethod, atmFee, status, payoutDestinationLabel,
          selfCheckout, markedPaidByAdminId, markedPaidAt, createdAt
        ) VALUES (?, ?, ?, ?, ?, 'end_of_day', ?, ?, ?, 'direct_settlement', 0, 'pending', ?, 0, NULL, NULL, ?)
      `).run(
        settlementId,
        settleReceiptNumber,
        driverId,
        String(driver.name),
        getBusinessDateString(),
        creditEarned,
        cashCollected,
        netAmount,
        destLabel,
        nowIso
      );

      db.prepare(`
        UPDATE drivers
        SET status = 'offline',
            queuePosition = 99,
            dailyCreditEarned = 0,
            dailyCashCollected = 0,
            dailyTips = 0,
            dailyOutOfRangeFees = 0,
            dailyCompanyShare = 0,
            dailyBookingFees = 0,
            cashPayoutRequested = 0,
            cashPayoutAtmFee = 0
        WHERE userId = ?
      `).run(driverId);

      autoPaySettlement = {
        id: settlementId,
        receiptNumber: settleReceiptNumber,
        amount: netAmount,
        batchId: '',
        status: 'paid',
        message: `Logged off for the day. Daily earnings of $${netAmount.toFixed(2)} logged for Admin settlement [Receipt ${settleReceiptNumber}].`,
      };
    } else if (owesCash) {
      const settleReceiptNumber = nextUniqueReceiptNumber(
        driverId,
        String(driver.licensePlate || ''),
        '247RIDES'
      );
      db.prepare(`
        INSERT INTO settlements (
          id, receiptNumber, driverId, driverName, businessDate, type, creditEarned, cashCollected,
          netAmount, payoutMethod, atmFee, status, payoutDestinationLabel, selfCheckout, createdAt
        ) VALUES (?, ?, ?, ?, ?, 'end_of_day', ?, ?, ?, 'cash_paid_to_admin', 0, 'pending', 'Cash Owed to Admin', 0, ?)
      `).run(
        makeId('settle'),
        settleReceiptNumber,
        driverId,
        String(driver.name),
        getBusinessDateString(),
        creditEarned,
        cashCollected,
        netAmount,
        nowIso
      );
      db.prepare(
        "UPDATE drivers SET status = 'locked_cash_owed', queuePosition = 99, cashPayoutRequested = 0, cashPayoutAtmFee = 0 WHERE userId = ?"
      ).run(driverId);
    } else {
      db.prepare(
        "UPDATE drivers SET status = 'offline', queuePosition = 99, cashPayoutRequested = 0, cashPayoutAtmFee = 0 WHERE userId = ?"
      ).run(driverId);
    }

    normalizeQueueOrdering();
    return {
      ok: true,
      status: nextStatus,
      creditEarned,
      cashCollected,
      netAmount,
      owesCash,
      autoPaySettlement,
    };
  }

  app.post('/api/auth/driver-logout', (req, res) => {
    const token = extractBearerToken(req);
    const sess = token ? driverSessions.get(token) : undefined;
    let autoPayResult: ReturnType<typeof executeDriverLogOffAutoPay> | null = null;
    if (sess) {
      autoPayResult = executeDriverLogOffAutoPay(sess.userId);
      if (!autoPayResult.ok) {
        return res.status(400).json({ error: autoPayResult.error });
      }
      driverSessions.delete(token!);
      broadcastUpdate('driver:logoff_autopay');
    } else if (token) {
      driverSessions.delete(token);
    }
    res.json({
      ok: true,
      autoPaySettlement: autoPayResult?.autoPaySettlement || null,
      owesCash: autoPayResult?.owesCash || false,
      netAmount: autoPayResult?.netAmount || 0,
    });
  });

  // Driver Login-Screen Password Change / Reset Request (REQUIRED before Mandi or Jack can change a driver's password!)
  app.post('/api/auth/driver-request-reset', (req, res) => {
    const { driverId, phone, identifier, reason } = req.body || {};
    const rawId =
      typeof phone === 'string' && phone.trim()
        ? phone.trim()
        : typeof identifier === 'string'
          ? identifier.trim()
          : '';
    const cleanDriverId = typeof driverId === 'string' ? driverId.trim() : '';
    if (!rawId && !cleanDriverId) {
      return res
        .status(400)
        .json({ error: 'Enter your registered telephone number to request a password change.' });
    }

    const idLower = rawId.toLowerCase();
    const idDigits = normalizePhoneDigits(rawId);
    const rows = db
      .prepare(`
        SELECT u.id, u.name, u.email, u.phone, u.role
        FROM users u
        INNER JOIN drivers d ON d.userId = u.id
      `)
      .all() as Array<{ id: string; name: string; email: string; phone: string; role: string }>;
    const matchedDriver = rows.find((u) => {
      if (cleanDriverId && u.id === cleanDriverId) return true;
      const uEmail = String(u.email || '').trim().toLowerCase();
      const uDigits = normalizePhoneDigits(String(u.phone || ''));
      return (
        (idDigits.length >= 7 && uDigits && uDigits === idDigits) ||
        (uEmail && uEmail === idLower)
      );
    });

    if (matchedDriver) {
      const cleanReason =
        typeof reason === 'string' && reason.trim()
          ? reason.trim().slice(0, 240)
          : 'Driver requested password change from Driver login screen';
      const now = new Date().toISOString();

      const existingPending = db
        .prepare("SELECT id FROM password_reset_requests WHERE driverId = ? AND status = 'pending' LIMIT 1")
        .get(matchedDriver.id) as { id: string } | undefined;

      if (existingPending) {
        db.prepare(
          "UPDATE password_reset_requests SET reason = ?, accountRole = 'driver', createdAt = ? WHERE id = ?"
        ).run(cleanReason, now, existingPending.id);
      } else {
        db.prepare(`
          INSERT INTO password_reset_requests (
            id, driverId, driverName, driverEmail, driverPhone, accountRole, reason, status, createdAt
          ) VALUES (?, ?, ?, ?, ?, 'driver', ?, 'pending', ?)
        `).run(
          makeId('pwreq'),
          matchedDriver.id,
          matchedDriver.name,
          matchedDriver.email,
          matchedDriver.phone,
          cleanReason,
          now
        );
      }
      broadcastUpdate('password_reset:requested');
    }

    res.json({
      ok: true,
      message:
        'Password change request submitted. Please see an Admin (Mandi Bonnette or Jack Hardy) in person so they can complete your reset securely.',
    });
  });

  // ---- RIDER PROFILE UPDATE (Changing Rider Information is Privileged ONLY to Admins!) ----
  app.patch('/api/users/:id/profile', (req, res) => {
    const { id } = req.params;
    const riderSess = getRiderBearerSession(req);
    if (!riderSess || riderSess.session.userId !== id) {
      return res.status(401).json({ error: 'Rider sign-in required.' });
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const protectedFields = [
      'name',
      'homeAddress',
      'billingAddress',
      'phone',
      'email',
      'facePhoto',
      'password',
      'cardNumber',
      'cardLast4',
      'cardBrand',
      'isVip',
      'seniorDiscount',
      'militaryDiscount',
    ];
    const attemptedProtected = protectedFields.some((key) => body[key] !== undefined);
    if (attemptedProtected) {
      return res.status(403).json({
        error:
          'Changing rider account information is privileged to Admins only. Please contact Supervisor Chat to request any updates to your profile.',
      });
    }

    // Allow only saving preferred driver selection from Rider booking screen
    if (body.preferredDriverId !== undefined) {
      const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(id) as
        | { id: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'User not found' });
      const nextPref =
        typeof body.preferredDriverId === 'string' && body.preferredDriverId.trim()
          ? body.preferredDriverId.trim()
          : null;
      db.prepare('UPDATE users SET preferredDriverId = ? WHERE id = ?').run(nextPref, id);
      broadcastUpdate('user:updated');
      return res.json({ ok: true });
    }

    return res.status(403).json({
      error:
        'Changing rider account information is privileged to Admins only. Please contact Supervisor Chat to request any updates.',
    });
  });

  // ---- STRIPE CONNECT CONFIGURATION, PAYMENT INTENTS & DRIVER ONBOARDING ----
  app.get('/api/payments/stripe/config', (_req, res) => {
    res.json(getStripePublicConfig());
  });

  app.get('/api/admin/payments/stripe/status', async (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const cfg = getStripePublicConfig();
    const stripe = getStripeClient();
    const webhookConfigured = Boolean((process.env.STRIPE_WEBHOOK_SECRET || '').trim());

    if (!stripe || !cfg.configured) {
      return res.json({
        ok: true,
        configured: false,
        mode: cfg.mode,
        hasSecretKey: Boolean((process.env.STRIPE_SECRET_KEY || '').trim()),
        hasPublishableKey: Boolean(
          (process.env.STRIPE_PUBLISHABLE_KEY || process.env.VITE_STRIPE_PUBLISHABLE_KEY || '').trim()
        ),
        webhookConfigured,
        platformAccount: null,
        balanceAvailableUsd: null,
        balancePendingUsd: null,
        error: null,
      });
    }

    try {
      const [acct, balance] = await Promise.all([
        stripe.accounts.retrieve(null),
        stripe.balance.retrieve(),
      ]);
      const availUsdCents = (balance.available || [])
        .filter((b) => b.currency === 'usd')
        .reduce((sum, b) => sum + b.amount, 0);
      const pendUsdCents = (balance.pending || [])
        .filter((b) => b.currency === 'usd')
        .reduce((sum, b) => sum + b.amount, 0);
      return res.json({
        ok: true,
        configured: true,
        mode: cfg.mode,
        hasSecretKey: true,
        hasPublishableKey: true,
        webhookConfigured,
        platformAccount: {
          id: acct.id,
          businessName:
            acct.business_profile?.name || acct.settings?.dashboard?.display_name || '24/7 Rides Platform',
          chargesEnabled: Boolean(acct.charges_enabled),
          payoutsEnabled: Boolean(acct.payouts_enabled),
          country: acct.country || 'US',
          defaultCurrency: (acct.default_currency || 'usd').toUpperCase(),
        },
        balanceAvailableUsd: round2(availUsdCents / 100),
        balancePendingUsd: round2(pendUsdCents / 100),
        error: null,
      });
    } catch (err) {
      return res.json({
        ok: false,
        configured: false,
        mode: cfg.mode,
        hasSecretKey: Boolean((process.env.STRIPE_SECRET_KEY || '').trim()),
        hasPublishableKey: Boolean(cfg.publishableKey),
        webhookConfigured,
        platformAccount: null,
        balanceAvailableUsd: null,
        balancePendingUsd: null,
        error: err instanceof Error ? err.message : 'Unable to reach Stripe API.',
      });
    }
  });

  app.post('/api/payments/stripe/create-ride-intent', async (req, res) => {
    const stripe = getStripeClient();
    const cfg = getStripePublicConfig();
    if (!stripe || !cfg.configured) {
      return res.status(400).json({
        error:
          'Stripe Connect is not configured yet. Add STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY in Settings → Secrets.',
      });
    }

    const {
      isGuest,
      pickupAddress,
      pickupLat,
      pickupLng,
      dropoffAddress,
      dropoffLat,
      dropoffLng,
      stops,
      requestedDriverId,
      tipPercent,
      customTipAmount,
    } = req.body || {};

    if (!pickupAddress || !dropoffAddress) {
      return res.status(400).json({ error: 'Pickup and dropoff addresses are required.' });
    }

    const normPickup = normalizeAddress(String(pickupAddress));
    const activeAddrBlock = db
      .prepare('SELECT id FROM blocked_addresses WHERE normalizedAddress = ? AND clearedAt IS NULL LIMIT 1')
      .get(normPickup) as { id: string } | undefined;
    if (activeAddrBlock) {
      return res.status(403).json({
        error: `Pickup address "${pickupAddress}" is currently blocked until cleared by an Admin.`,
      });
    }

    let riderRow: Record<string, unknown> | undefined;
    if (!isGuest) {
      const riderSess = getRiderBearerSession(req);
      if (!riderSess) {
        return res.status(401).json({
          error: 'Please sign in to your Rider account (or choose Guest Checkout) before paying.',
        });
      }
      riderRow = db.prepare('SELECT * FROM users WHERE id = ?').get(riderSess.session.userId) as
        | Record<string, unknown>
        | undefined;
      if (!riderRow) return res.status(404).json({ error: 'Rider account not found.' });
      if (Boolean(riderRow.isBlocked) || Number(riderRow.unpaidBalance || 0) > 0 || Boolean(riderRow.isBanned)) {
        return res.status(403).json({
          error: 'Account blocked or unpaid balance must be cleared before booking a ride.',
        });
      }
    }

    const isValidCoord = (lat: unknown, lng: unknown): boolean =>
      typeof lat === 'number' &&
      typeof lng === 'number' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180;

    const resolvedPickup = isValidCoord(pickupLat, pickupLng)
      ? { lat: Number(pickupLat), lng: Number(pickupLng) }
      : resolveAddressCoordinates(String(pickupAddress));
    const resolvedDropoff = isValidCoord(dropoffLat, dropoffLng)
      ? { lat: Number(dropoffLat), lng: Number(dropoffLng) }
      : resolveAddressCoordinates(String(dropoffAddress));

    const parsedStopCoords = Array.isArray(stops)
      ? stops
          .filter((s: { address?: string }) => s && String(s.address || '').trim().length > 0)
          .map((s: { address: string; lat?: number; lng?: number }) =>
            isValidCoord(s.lat, s.lng)
              ? { lat: Number(s.lat), lng: Number(s.lng) }
              : resolveAddressCoordinates(String(s.address))
          )
      : [];

    const isVipRider = Boolean(
      !isGuest && riderRow && (riderRow.isVip || riderRow.seniorDiscount || riderRow.militaryDiscount)
    );

    let driverPickupMinutes = 6;
    let driverPickupMiles = 2.0;
    const allOnlineDrivers = db
      .prepare("SELECT * FROM drivers WHERE isApproved = 1 AND status IN ('available', 'on_ride') ORDER BY queuePosition ASC")
      .all() as Record<string, unknown>[];
    const candidateDrivers = allOnlineDrivers.filter((d) =>
      canDriverReceiveRide(
        {
          userId: String(d.userId),
          phone: String(d.phone || ''),
          regularRidesApproved: d.regularRidesApproved as number | boolean | null,
          vipRidesApproved: d.vipRidesApproved as number | boolean | null,
          vipOnly: d.vipOnly as number | boolean | null,
        },
        { isVipRide: isVipRider }
      )
    );
    const targetDriver = requestedDriverId
      ? candidateDrivers.find((d) => String(d.userId) === String(requestedDriverId))
      : candidateDrivers[0];
    if (targetDriver) {
      const pickupLeg = estimateLegMetrics(
        Number(targetDriver.lat),
        Number(targetDriver.lng),
        resolvedPickup.lat,
        resolvedPickup.lng
      );
      driverPickupMiles = pickupLeg.miles;
      driverPickupMinutes = pickupLeg.minutes + (targetDriver.status === 'on_ride' ? 10 : 0);
    }

    const sanitizedTipPercent =
      tipPercent === 15 || tipPercent === 20 || tipPercent === 25 ? Number(tipPercent) : null;
    const sanitizedCustomTip =
      typeof customTipAmount === 'number' && Number.isFinite(customTipAmount) && customTipAmount > 0
        ? round2(Math.min(500, customTipAmount))
        : undefined;

    const quote = calculateRideQuote({
      pickupLat: resolvedPickup.lat,
      pickupLng: resolvedPickup.lng,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stops: parsedStopCoords,
      driverPickupMinutes,
      driverPickupMiles,
      paymentMethod: 'card',
      tipPercent: sanitizedCustomTip ? null : sanitizedTipPercent,
      customTipAmount: sanitizedCustomTip,
      isVip: isVipRider,
      seniorDiscount: riderRow ? Boolean(riderRow.seniorDiscount) : false,
      militaryDiscount: riderRow ? Boolean(riderRow.militaryDiscount) : false,
    });

    const amountCents = Math.max(50, Math.round(quote.totalFare * 100));
    try {
      const pi = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        allowed_payment_method_types: ['card'],
        description: `24/7 Rides Mansfield: ${String(pickupAddress).slice(0, 60)} -> ${String(dropoffAddress).slice(0, 60)}`,
        metadata: {
          kind: 'ride_fare',
          riderId: riderRow ? String(riderRow.id) : 'guest',
          isVip: isVipRider ? '1' : '0',
        },
      });
      return res.json({
        ok: true,
        clientSecret: pi.client_secret,
        paymentIntentId: pi.id,
        amountCents,
        quote,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to initialize Stripe payment.',
      });
    }
  });

  app.post('/api/payments/stripe/create-balance-intent', async (req, res) => {
    const stripe = getStripeClient();
    const cfg = getStripePublicConfig();
    if (!stripe || !cfg.configured) {
      return res.status(400).json({ error: 'Stripe Connect is not configured yet.' });
    }
    const riderSess = getRiderBearerSession(req);
    if (!riderSess) {
      return res.status(401).json({ error: 'Please sign in to your rider account.' });
    }
    const rider = db
      .prepare("SELECT * FROM users WHERE id = ? AND role = 'rider'")
      .get(riderSess.session.userId) as Record<string, unknown> | undefined;
    if (!rider) return res.status(404).json({ error: 'Rider account not found.' });
    if (Boolean(rider.isBanned)) {
      return res.status(403).json({ error: 'Banned accounts cannot self-unblock.' });
    }
    const balanceOwed = round2(Number(rider.unpaidBalance || 0));
    if (balanceOwed <= 0) {
      return res.status(400).json({ error: 'No unpaid balance due.' });
    }
    const amountCents = Math.max(50, Math.round(balanceOwed * 100));
    try {
      const pi = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        allowed_payment_method_types: ['card'],
        description: `24/7 Rides Unpaid Cancellation Balance (${String(rider.name)})`,
        metadata: {
          kind: 'unpaid_balance',
          riderId: String(rider.id),
        },
      });
      return res.json({
        ok: true,
        clientSecret: pi.client_secret,
        paymentIntentId: pi.id,
        amount: balanceOwed,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to initialize Stripe balance payment.',
      });
    }
  });

  app.post('/api/payments/stripe/create-tip-intent', async (req, res) => {
    const stripe = getStripeClient();
    const cfg = getStripePublicConfig();
    if (!stripe || !cfg.configured) {
      return res.status(400).json({ error: 'Stripe Connect is not configured yet.' });
    }
    const { rideId, tipMode, customTipAmount } = req.body || {};
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(String(rideId || '')) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    if (!ride.isGuest) {
      const found = getBearerSession(req);
      if (
        !found ||
        (found.session.userId !== ride.riderId &&
          found.session.role !== 'admin' &&
          found.session.role !== 'co_admin')
      ) {
        return res.status(403).json({
          error: 'Sign in to the rider account for this trip before adding a tip.',
        });
      }
    }

    const baseForTip = round2(
      Math.max(0, ride.totalFare - ride.tipAmount - ride.cardProcessingFee)
    );
    let newTipAmount = 0;
    if (tipMode === '15' || tipMode === '20' || tipMode === '25') {
      newTipAmount = round2((baseForTip * Number(tipMode)) / 100);
    } else if (tipMode === 'custom') {
      const parsed = Number(customTipAmount);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) {
        return res.status(400).json({ error: 'Custom tip must be between $0.00 and $500.00.' });
      }
      newTipAmount = round2(parsed);
    }
    const tipDelta = round2(newTipAmount - ride.tipAmount);
    if (tipDelta <= 0) {
      return res.status(400).json({ error: 'Select a tip higher than your current tip to charge via card.' });
    }
    const amountCents = Math.max(50, Math.round(tipDelta * 100));
    try {
      const pi = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        allowed_payment_method_types: ['card'],
        transfer_group: ride.id,
        description: `24/7 Rides Driver Tip (100% Driver) — Ride ${ride.receiptNumber || ride.id}`,
        metadata: {
          kind: 'ride_tip',
          rideId: ride.id,
          driverId: ride.driverId || '',
        },
      });
      return res.json({
        ok: true,
        clientSecret: pi.client_secret,
        paymentIntentId: pi.id,
        tipDelta,
        newTipAmount,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to create Stripe tip payment.',
      });
    }
  });

  app.post('/api/drivers/:id/stripe/connect-onboarding', async (req, res) => {
    const { id } = req.params;
    const actor = requireAdminOrMatchingDriverSession(req, res, id);
    if (!actor) return;

    const stripe = getStripeClient();
    const cfg = getStripePublicConfig();
    if (!stripe || !cfg.configured) {
      return res.status(400).json({
        error:
          'Stripe Connect is not configured yet. Add STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY in Settings → Secrets.',
      });
    }

    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });
    const userRow = db.prepare('SELECT email, name FROM users WHERE id = ?').get(id) as
      | { email?: string; name?: string }
      | undefined;

    try {
      let accountId = driver.stripeAccountId ? String(driver.stripeAccountId) : '';
      if (!accountId) {
        const acct = await stripe.accounts.create({
          type: 'express',
          country: 'US',
          email: userRow?.email || undefined,
          business_type: 'individual',
          capabilities: {
            card_payments: { requested: true },
            transfers: { requested: true },
          },
          metadata: {
            driverId: id,
            driverName: String(driver.name || userRow?.name || id),
            platform: '247rides_mansfield',
          },
        });
        accountId = acct.id;
        syncStripeAccountFields(id, acct);
      }

      const origin = resolveSafeAppOrigin(req);
      const accountLink = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: `${origin}/?app=driver&stripe_connect=refresh`,
        return_url: `${origin}/?app=driver&stripe_connect=return`,
        type: 'account_onboarding',
      });

      broadcastUpdate('driver:stripe_updated');
      return res.json({
        ok: true,
        accountId,
        url: accountLink.url,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to start Stripe Connect onboarding.',
      });
    }
  });

  app.post('/api/drivers/:id/stripe/sync-status', async (req, res) => {
    const { id } = req.params;
    const actor = requireAdminOrMatchingDriverSession(req, res, id);
    if (!actor) return;

    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(400).json({ error: 'Stripe Connect is not configured yet.' });
    }
    const driver = db
      .prepare('SELECT stripeAccountId FROM drivers WHERE userId = ?')
      .get(id) as { stripeAccountId?: string | null } | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });
    if (!driver.stripeAccountId) {
      return res.json({
        ok: true,
        connected: false,
        status: 'not_connected',
        onboardingComplete: false,
        chargesEnabled: false,
        payoutsEnabled: false,
      });
    }

    try {
      const acct = await stripe.accounts.retrieve(driver.stripeAccountId);
      const derived = syncStripeAccountFields(id, acct);
      broadcastUpdate('driver:stripe_updated');
      return res.json({
        ok: true,
        connected: true,
        accountId: acct.id,
        ...derived,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to sync Stripe Connect status.',
      });
    }
  });

  app.post('/api/drivers/:id/stripe/dashboard-link', async (req, res) => {
    const { id } = req.params;
    const actor = requireAdminOrMatchingDriverSession(req, res, id);
    if (!actor) return;

    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(400).json({ error: 'Stripe Connect is not configured yet.' });
    }
    const driver = db
      .prepare('SELECT stripeAccountId FROM drivers WHERE userId = ?')
      .get(id) as { stripeAccountId?: string | null } | undefined;
    if (!driver?.stripeAccountId) {
      return res.status(400).json({ error: 'Driver does not have a Stripe Connect account yet.' });
    }

    try {
      const loginLink = await stripe.accounts.createLoginLink(driver.stripeAccountId);
      return res.json({ ok: true, url: loginLink.url });
    } catch (err) {
      return res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Express dashboard login is available once Stripe onboarding is submitted.',
      });
    }
  });

  // ---- MAIN ADMIN LAUNCH READINESS, SANDBOX/LIVE TOGGLE & DATABASE BACKUP ----
  app.get('/api/admin/launch-readiness', (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const cfg = getStripePublicConfig();
    const webhookConfigured = Boolean((process.env.STRIPE_WEBHOOK_SECRET || '').trim());
    const rawAppUrl = (process.env.APP_URL || '').trim();
    const appUrlConfigured = Boolean(rawAppUrl && rawAppUrl !== 'MY_APP_URL');
    const suggestedOrigin = resolveSafeAppOrigin(req);

    let firebaseProjectId: string | null = null;
    let firestoreDatabaseId: string | null = null;
    try {
      const fbPath = path.join(__dirname, 'firebase-applet-config.json');
      if (fs.existsSync(fbPath)) {
        const parsed = JSON.parse(fs.readFileSync(fbPath, 'utf8')) as {
          projectId?: string;
          firestoreDatabaseId?: string;
        };
        firebaseProjectId = parsed.projectId || null;
        firestoreDatabaseId = parsed.firestoreDatabaseId || null;
      }
    } catch {
      // ignore invalid config read
    }
    const fbWebSetting = db
      .prepare("SELECT value FROM app_settings WHERE key = 'firebase_web_url'")
      .get() as { value?: string } | undefined;

    const adminRows = db
      .prepare(
        "SELECT id, name, role, phone, passwordHash, mustChangePassword FROM users WHERE role IN ('admin', 'co_admin') ORDER BY CASE WHEN id = 'admin-2' THEN 0 ELSE 1 END, createdAt ASC"
      )
      .all() as Array<Record<string, unknown>>;

    const driverRows = db
      .prepare(
        `SELECT d.userId, d.name, d.employmentStatus, d.isApproved, d.stripeAccountId, d.stripeAccountStatus,
                d.stripeOnboardingComplete, d.stripePayoutsEnabled, d.stripeChargesEnabled,
                u.passwordHash, u.mustChangePassword
         FROM drivers d
         LEFT JOIN users u ON u.id = d.userId
         ORDER BY d.isApproved DESC, d.name ASC`
      )
      .all() as Array<Record<string, unknown>>;

    let dbSizeBytes = 0;
    try {
      dbSizeBytes = fs.statSync(path.join(DATA_DIR, 'rideshare.db')).size;
    } catch {
      dbSizeBytes = 0;
    }

    const usersCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }
    ).cnt;
    const driversCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM drivers').get() as { cnt: number }
    ).cnt;
    const ridesCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM rides').get() as { cnt: number }
    ).cnt;
    const txCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM archived_transactions').get() as { cnt: number }
    ).cnt;

    return res.json({
      ok: true,
      sandboxMode: isSandboxModeActive(),
      stripe: {
        configured: cfg.configured,
        mode: cfg.mode,
        webhookConfigured,
        suggestedWebhookUrl: `${suggestedOrigin}/api/payments/stripe/webhook`,
      },
      appUrl: {
        configured: appUrlConfigured,
        value: appUrlConfigured ? rawAppUrl : null,
        suggestedOrigin,
      },
      firebase: {
        configured: Boolean(firebaseProjectId && firestoreDatabaseId),
        projectId: firebaseProjectId,
        firestoreDatabaseId,
        firebaseWebUrl: fbWebSetting?.value || null,
      },
      admins: adminRows.map((a) => ({
        id: String(a.id),
        name: String(a.name),
        role: (a.role === 'co_admin' ? 'co_admin' : 'admin') as UserRole,
        hasPassword: Boolean(a.passwordHash),
        mustChangePassword: Boolean(a.mustChangePassword),
        hasPhone: Boolean(String(a.phone || '').trim()),
      })),
      drivers: driverRows.map((d) => ({
        userId: String(d.userId),
        name: String(d.name),
        employmentStatus: String(d.employmentStatus || 'active'),
        isApproved: Boolean(d.isApproved),
        hasPassword: Boolean(d.passwordHash),
        mustChangePassword: Boolean(d.mustChangePassword),
        stripeAccountId: d.stripeAccountId ? String(d.stripeAccountId) : null,
        stripeAccountStatus: String(d.stripeAccountStatus || 'not_connected'),
        stripeOnboardingComplete: Boolean(d.stripeOnboardingComplete),
        stripePayoutsEnabled: Boolean(d.stripePayoutsEnabled),
        stripeChargesEnabled: Boolean(d.stripeChargesEnabled),
      })),
      database: {
        engine: 'SQLite (WAL local file)',
        fileSizeBytes: dbSizeBytes,
        counts: {
          users: usersCount,
          drivers: driversCount,
          rides: ridesCount,
          transactions: txCount,
        },
        ephemeralHostingWarning: true,
      },
    });
  });

  app.post('/api/admin/settings/sandbox-mode', (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const { sandboxMode, confirmLive } = req.body || {};
    if (typeof sandboxMode !== 'boolean') {
      return res.status(400).json({ error: 'sandboxMode boolean is required.' });
    }

    if (!sandboxMode) {
      if (confirmLive !== true) {
        return res.status(400).json({
          error: 'Confirm Live Mode switch before disabling Sandbox Mode.',
        });
      }
      const mainAdminRow = db
        .prepare('SELECT passwordHash, mustChangePassword FROM users WHERE id = ?')
        .get('admin-2') as { passwordHash?: string | null; mustChangePassword?: number } | undefined;
      if (!mainAdminRow?.passwordHash || Boolean(mainAdminRow.mustChangePassword)) {
        return res.status(400).json({
          error:
            'Main Admin password must be set (and not pending temporary change) before activating Live Mode.',
        });
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO app_settings (key, value, updatedAt)
       VALUES ('sandbox_mode', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`
    ).run(sandboxMode ? '1' : '0', now);

    if (!sandboxMode) {
      const currentToken = extractBearerToken(req);
      riderSessions.clear();
      driverSessions.clear();
      for (const token of Array.from(adminSessions.keys())) {
        if (token !== currentToken) {
          adminSessions.delete(token);
        }
      }
    }

    logAdminActivity({
      admin: { id: admin.id, name: admin.name, role: admin.role },
      category: 'security_auth',
      action: sandboxMode ? 'Switched App to Sandbox Mode' : 'Activated Live Mode (Sign-In Enforced)',
      targetType: 'system',
      targetId: 'sandbox_mode',
      targetName: sandboxMode ? 'Sandbox Mode' : 'Live Mode',
      summary: sandboxMode
        ? `${admin.name} switched the app back to Sandbox Mode.`
        : `${admin.name} activated Live Mode — all Rider, Driver, and Admin logins are now enforced.`,
    });

    broadcastUpdate('settings:sandbox_mode');
    return res.json({
      ok: true,
      sandboxMode,
    });
  });

  app.get('/api/admin/backup/export', (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const today = getBusinessDateString();
    const safeUsers = db
      .prepare(
        `SELECT id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress,
                cardLast4, cardBrand, seniorDiscount, militaryDiscount, preferredDriverId,
                isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee,
                mustChangePassword, createdAt
         FROM users ORDER BY createdAt ASC`
      )
      .all();
    const drivers = db.prepare('SELECT * FROM drivers ORDER BY name ASC').all();
    const rides = db.prepare('SELECT * FROM rides ORDER BY createdAt DESC').all();
    const settlements = db.prepare('SELECT * FROM settlements ORDER BY createdAt DESC').all();
    const blockedAddresses = db.prepare('SELECT * FROM blocked_addresses ORDER BY createdAt DESC').all();
    const cancellationLogs = db.prepare('SELECT * FROM cancellation_logs ORDER BY createdAt DESC').all();
    const transactionArchive = db.prepare('SELECT * FROM archived_transactions ORDER BY occurredAt DESC').all();
    const safeSettings = db
      .prepare(
        "SELECT key, value, updatedAt FROM app_settings WHERE key IN ('sandbox_mode', 'receipt_sequence', 'website_url', 'firebase_web_url', 'app_store_url', 'google_play_url')"
      )
      .all();

    logAdminActivity({
      admin: { id: admin.id, name: admin.name, role: admin.role },
      category: 'security_auth',
      action: 'Exported Database Backup Snapshot',
      targetType: 'system',
      targetId: 'backup_export',
      targetName: `247rides-backup-${today}.json`,
      summary: `${admin.name} exported a full JSON database backup snapshot.`,
    });

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="247rides-backup-${today}.json"`);
    return res.send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          businessDate: today,
          app: '24/7 Rides Mansfield',
          counts: {
            users: safeUsers.length,
            drivers: drivers.length,
            rides: rides.length,
            settlements: settlements.length,
            transactionArchive: transactionArchive.length,
          },
          data: {
            users: safeUsers,
            drivers,
            rides,
            settlements,
            blockedAddresses,
            cancellationLogs,
            transactionArchive,
            appSettings: safeSettings,
          },
        },
        null,
        2
      )
    );
  });

  // ---- BOOK A RIDE (Enforces Child Seat Ack, Block Checks, Guest Flag, Scheduled & Exact Fare) ----
  app.post('/api/rides', async (req, res) => {
    const {
      riderId,
      isGuest,
      guestName,
      guestPhone,
      pickupAddress,
      pickupLat,
      pickupLng,
      dropoffAddress,
      dropoffLat,
      dropoffLng,
      stops,
      requestedDriverId,
      isScheduled,
      scheduledFor,
      paymentMethod,
      receiptPreference,
      tipPercent,
      customTipAmount,
      childSeatAcknowledged,
    } = req.body || {};

    if (!childSeatAcknowledged) {
      return res.status(400).json({
        error:
          'Mandatory Child Seat Requirement must be acknowledged before booking a ride.',
      });
    }
    if (!pickupAddress || !dropoffAddress) {
      return res.status(400).json({ error: 'Pickup and dropoff addresses are required.' });
    }

    const scheduledFlag = Boolean(isScheduled);
    let normalizedScheduledFor: string | null = null;
    if (scheduledFlag) {
      const parsedScheduledMs =
        typeof scheduledFor === 'string' && scheduledFor.trim()
          ? Date.parse(scheduledFor.trim())
          : NaN;
      if (!Number.isFinite(parsedScheduledMs)) {
        return res.status(400).json({
          error: 'Please select a valid pickup date and time for your scheduled ride.',
        });
      }
      const nowMs = Date.now();
      if (parsedScheduledMs <= nowMs + 60_000) {
        return res.status(400).json({
          error: 'Scheduled pickup time must be in the future. Choose an upcoming date and time.',
        });
      }
      const maxAdvanceMs = 90 * 24 * 60 * 60 * 1000;
      if (parsedScheduledMs > nowMs + maxAdvanceMs) {
        return res.status(400).json({
          error: 'Scheduled rides can be booked up to 90 days in advance.',
        });
      }
      normalizedScheduledFor = new Date(parsedScheduledMs).toISOString();
    }

    const normPickup = normalizeAddress(String(pickupAddress));

    // Check Blocked Pickup Address FIRST (Req 44, Latest)
    const activeAddrBlock = db
      .prepare(
        'SELECT * FROM blocked_addresses WHERE normalizedAddress = ? AND clearedAt IS NULL LIMIT 1'
      )
      .get(normPickup) as Record<string, unknown> | undefined;

    if (activeAddrBlock) {
      const bal = round2(Number(activeAddrBlock.balanceOwed || 0));
      const banned = Boolean(activeAddrBlock.isBannedCustomer);
      return res.status(403).json({
        error: banned
          ? `Pickup address "${pickupAddress}" is flagged for a banned customer. An Admin must review and unblock this address.`
          : `Pickup address "${pickupAddress}" is BLOCKED due to an unpaid balance of $${bal.toFixed(2)} (${activeAddrBlock.reason}). The balance must be paid and cleared by an Admin before any rides can be ordered from this address.`,
        blockedAddress: true,
        balanceOwed: bal,
      });
    }

    let riderRow: Record<string, unknown> | undefined;
    if (!isGuest) {
      const riderSess = getRiderBearerSession(req);
      if (!riderSess) {
        return res.status(401).json({
          error:
            'Rider Login Required: Please sign in to your Rider account, or use One-Time Guest Checkout (requires Admin Live Chat approval).',
        });
      }
      const effectiveRiderId = riderSess.session.userId;
      if (riderId && riderId !== effectiveRiderId) {
        return res.status(403).json({ error: 'Authenticated rider account mismatch.' });
      }
      riderRow = db.prepare('SELECT * FROM users WHERE id = ?').get(effectiveRiderId) as
        | Record<string, unknown>
        | undefined;
      if (!riderRow) {
        return res.status(404).json({ error: 'Rider account not found.' });
      }
      if (Boolean(riderRow.isBlocked) || Number(riderRow.unpaidBalance || 0) > 0 || Boolean(riderRow.isBanned)) {
        const bal = round2(Number(riderRow.unpaidBalance || 0));
        return res.status(403).json({
          error: Boolean(riderRow.isBanned)
            ? 'Your account has been banned. Please contact 24/7 Rides Administration.'
            : `Your account is BLOCKED due to an outstanding unpaid balance of $${bal.toFixed(2)}. Please settle this balance with an Admin before booking another ride.`,
          blockedRider: true,
          balanceOwed: bal,
        });
      }
    }

    const phoneToCheck = isGuest ? String(guestPhone || '') : String(riderRow?.phone || '');
    if (isPhoneBlockedByTermination(phoneToCheck)) {
      return res.status(403).json({
        error:
          'Access Blocked: This phone number belongs to a Terminated driver and is blocked from all 24/7 Rides apps.',
      });
    }

    const isValidCoord = (lat: unknown, lng: unknown): boolean =>
      typeof lat === 'number' &&
      typeof lng === 'number' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180;

    const resolvedPickup = isValidCoord(pickupLat, pickupLng)
      ? { lat: Number(pickupLat), lng: Number(pickupLng) }
      : resolveAddressCoordinates(String(pickupAddress));
    const resolvedDropoff = isValidCoord(dropoffLat, dropoffLng)
      ? { lat: Number(dropoffLat), lng: Number(dropoffLng) }
      : resolveAddressCoordinates(String(dropoffAddress));

    const parsedStops: RideStop[] = Array.isArray(stops)
      ? stops
          .filter((s: { address?: string }) => s && String(s.address || '').trim().length > 0)
          .map((s: { address: string; lat?: number; lng?: number }, idx: number) => {
            const coords =
              typeof s.lat === 'number' && typeof s.lng === 'number'
                ? { lat: s.lat, lng: s.lng }
                : resolveAddressCoordinates(s.address);
            return {
              id: `stop-${idx + 1}`,
              address: String(s.address).trim(),
              lat: coords.lat,
              lng: coords.lng,
              arrivedAt: null,
              departedAt: null,
              waitMinutes: 0,
              waitFee: 0,
            };
          })
      : [];

    // VIP accounts ALWAYS receive Senior Citizen & Veterans Pricing ($10 first 30 mi, 50% after 30 mi, $0 fees) no matter what
    const isVipRider = Boolean(
      !isGuest && riderRow && (riderRow.isVip || riderRow.seniorDiscount || riderRow.militaryDiscount)
    );

    // Estimate driver pickup distance/time based ONLY on queue-eligible online drivers!
    // VIP rides ONLY route to Jack Hardy, Mandi Bonnette, or drivers checked for BOTH Driver + VIP Rides.
    // Regular rides ONLY route to drivers checked for Driver (Regular Rides).
    let driverPickupMinutes = 6;
    let driverPickupMiles = 2.0;
    const allOnlineDrivers = db
      .prepare(
        "SELECT * FROM drivers WHERE isApproved = 1 AND status IN ('available', 'on_ride') ORDER BY queuePosition ASC"
      )
      .all() as Record<string, unknown>[];
    const candidateDrivers = allOnlineDrivers.filter((d) =>
      canDriverReceiveRide(
        {
          userId: String(d.userId),
          phone: String(d.phone || ''),
          regularRidesApproved: d.regularRidesApproved as number | boolean | null,
          vipRidesApproved: d.vipRidesApproved as number | boolean | null,
          vipOnly: d.vipOnly as number | boolean | null,
        },
        { isVipRide: isVipRider }
      )
    );

    if (requestedDriverId) {
      const reqDriverRow = db
        .prepare('SELECT userId, phone, regularRidesApproved, vipRidesApproved, vipOnly FROM drivers WHERE userId = ?')
        .get(String(requestedDriverId)) as
        | { userId: string; phone?: string; regularRidesApproved?: number; vipRidesApproved?: number; vipOnly?: number }
        | undefined;
      if (
        reqDriverRow &&
        !canDriverReceiveRide(reqDriverRow, { isVipRide: isVipRider })
      ) {
        return res.status(400).json({
          error: isVipRider
            ? 'The selected driver is not approved for VIP rides. VIP rides are dispatched exclusively to eligible VIP drivers.'
            : Boolean(reqDriverRow.vipOnly)
              ? 'The selected driver is classified as VIP Only and only accepts VIP rides.'
              : 'The selected driver is not enabled for regular ride dispatch.',
        });
      }
    }

    const targetDriver = requestedDriverId
      ? candidateDrivers.find((d) => String(d.userId) === String(requestedDriverId))
      : candidateDrivers[0];

    if (targetDriver) {
      const pickupLeg = estimateLegMetrics(
        Number(targetDriver.lat),
        Number(targetDriver.lng),
        resolvedPickup.lat,
        resolvedPickup.lng
      );
      driverPickupMiles = pickupLeg.miles;
      driverPickupMinutes = pickupLeg.minutes + (targetDriver.status === 'on_ride' ? 10 : 0);
    }

    const payMethod: 'card' | 'cash' = paymentMethod === 'cash' ? 'cash' : 'card';
    const sanitizedTipPercent =
      tipPercent === 15 || tipPercent === 20 || tipPercent === 25 ? Number(tipPercent) : null;
    const sanitizedCustomTip =
      typeof customTipAmount === 'number' && Number.isFinite(customTipAmount) && customTipAmount > 0
        ? round2(Math.min(500, customTipAmount))
        : undefined;
    const quote = calculateRideQuote({
      pickupLat: resolvedPickup.lat,
      pickupLng: resolvedPickup.lng,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stops: parsedStops.map((s) => ({ lat: s.lat, lng: s.lng })),
      driverPickupMinutes,
      driverPickupMiles,
      paymentMethod: payMethod,
      tipPercent: sanitizedCustomTip ? null : sanitizedTipPercent,
      customTipAmount: sanitizedCustomTip,
      isVip: isVipRider,
      seniorDiscount: riderRow ? Boolean(riderRow.seniorDiscount) : false,
      militaryDiscount: riderRow ? Boolean(riderRow.militaryDiscount) : false,
    });

    const rideId = makeId('ride');
    const now = new Date().toISOString();
    const today = getBusinessDateString();
    const guestFlag = Boolean(isGuest);
    const status = guestFlag ? 'pending_admin_approval' : 'requested';

    const effectiveRiderId = guestFlag ? `guest-${Date.now()}` : String(riderRow!.id);
    const effectiveRiderName = guestFlag
      ? String(guestName || 'Guest Rider').trim()
      : String(riderRow!.name);
    const effectiveRiderPhone = guestFlag
      ? String(guestPhone || '419-555-0000').trim()
      : String(riderRow!.phone);

    let effectiveCardLast4: string | null = null;
    let effectiveCardBrand: string | null = null;
    let effectivePaymentProvider: 'card' | 'cash' | 'stripe' =
      payMethod === 'cash' ? 'cash' : 'card';
    let stripePaymentIntentId: string | null = null;
    let stripeChargeId: string | null = null;
    let stripeReceiptUrl: string | null = null;

    if (payMethod === 'card') {
      const stripe = getStripeClient();
      const stripeCfg = getStripePublicConfig();
      const rawIntentId =
        typeof req.body?.stripePaymentIntentId === 'string'
          ? req.body.stripePaymentIntentId.trim()
          : '';
      if (stripe && stripeCfg.configured) {
        if (!rawIntentId) {
          return res.status(400).json({
            error: 'Please complete card payment through Stripe Connect before booking your ride.',
          });
        }
        try {
          const verified = await verifyAndConsumeStripePaymentIntent({
            stripe,
            paymentIntentId: rawIntentId,
            expectedAmountDollars: quote.totalFare,
            kind: 'ride_fare',
            referenceId: rideId,
          });
          stripePaymentIntentId = verified.paymentIntentId;
          stripeChargeId = verified.chargeId;
          stripeReceiptUrl = verified.receiptUrl;
          effectiveCardLast4 = verified.cardLast4;
          effectiveCardBrand = verified.cardBrand;
          effectivePaymentProvider = 'stripe';
        } catch (err) {
          return res.status(400).json({
            error: err instanceof Error ? err.message : 'Unable to verify Stripe card payment.',
          });
        }
      }
    }

    const rideReceiptNumber = nextUniqueReceiptNumber(
      requestedDriverId ? String(requestedDriverId) : null,
      null,
      'PENDING'
    );

    db.prepare(`
      INSERT INTO rides (
        id, riderId, riderName, riderPhone, isGuest, guestAdminApproved,
        driverId, driverName, requestedDriverId, isSpecialRequest,
        isScheduled, scheduledFor, scheduledAccepted,
        pickupAddress, pickupLat, pickupLng, pickupDistanceFromMansfield,
        dropoffAddress, dropoffLat, dropoffLng, dropoffDistanceFromMansfield,
        stopsJson, currentStopIndex, distanceMiles, durationMinutes,
        driverPickupMinutes, driverPickupMiles, paymentMethod, cashPaidUpfront,
        receiptPreference, cardLast4, cardBrand, paymentProvider,
        stripePaymentIntentId, stripeChargeId, stripeReceiptUrl,
        status, cancelReason,
        cancelledBy, childSeatAcknowledged, riderOnWayOut, declinedByJson,
        waitMinutes, waitFee, baseMileageFee, baseTimeFee, pickupDistanceFee,
        outOfRangeFee, outOfRangeLabel, bookingFee, discountType, discountAmount,
        squareProcessingFee, tipAmount, tipPercent, totalFare, driverShare, companyShare,
        receiptNumber, businessDate, createdAt
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        NULL, NULL, ?, ?,
        ?, ?, 0,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, -1, ?, ?,
        ?, ?, ?, 0,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, NULL,
        NULL, 1, 0, '[]',
        0, 0, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?
      )
    `).run(
      rideId,
      effectiveRiderId,
      effectiveRiderName,
      effectiveRiderPhone,
      guestFlag ? 1 : 0,
      guestFlag ? 0 : 1,
      requestedDriverId ? String(requestedDriverId) : null,
      requestedDriverId ? 1 : 0,
      scheduledFlag ? 1 : 0,
      normalizedScheduledFor,
      String(pickupAddress).trim(),
      resolvedPickup.lat,
      resolvedPickup.lng,
      quote.pickupDistanceFromMansfield,
      String(dropoffAddress).trim(),
      resolvedDropoff.lat,
      resolvedDropoff.lng,
      quote.dropoffDistanceFromMansfield,
      JSON.stringify(parsedStops),
      quote.distanceMiles,
      quote.durationMinutes,
      driverPickupMinutes,
      driverPickupMiles,
      payMethod,
      String(receiptPreference || 'both'),
      effectiveCardLast4,
      effectiveCardBrand,
      effectivePaymentProvider,
      stripePaymentIntentId,
      stripeChargeId,
      stripeReceiptUrl,
      status,
      quote.baseMileageFee,
      quote.baseTimeFee,
      quote.pickupDistanceFee,
      quote.outOfRangeFee,
      quote.outOfRangeLabel,
      quote.bookingFee,
      quote.discountType,
      quote.discountAmount,
      quote.cardProcessingFee,
      quote.tipAmount,
      sanitizedCustomTip ? null : sanitizedTipPercent,
      quote.totalFare,
      quote.driverShare,
      quote.companyShare,
      rideReceiptNumber,
      today,
      now
    );

    // GUEST CHECKOUT: Automatically route rider into Admin Live Chat for Approve/Decline with mandatory reason!
    let guestChatThreadKey: string | null = null;
    if (guestFlag) {
      guestChatThreadKey = `guest-${rideId}`;
      const activeChat = db
        .prepare("SELECT threadKey FROM chat_sessions WHERE status = 'active' LIMIT 1")
        .get() as { threadKey: string } | undefined;
      const chatStatus: ChatSessionStatus = activeChat ? 'queued' : 'ringing';
      const guestSummaryMsg = `GUEST CHECKOUT APPROVAL REQUEST — ${effectiveRiderName} (${effectiveRiderPhone}): ${String(pickupAddress).trim()} → ${String(dropoffAddress).trim()} | Quoted $${quote.totalFare.toFixed(2)} (${payMethod.toUpperCase()}). Waiting for Admin Approve or Decline with reason.`;

      db.prepare(`
        INSERT INTO chat_sessions (
          threadKey, customerId, customerName, customerRole, rideId, lastMessage,
          status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
        ) VALUES (?, ?, ?, 'rider', ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?)
      `).run(
        guestChatThreadKey,
        effectiveRiderId,
        `${effectiveRiderName} (Guest)`,
        rideId,
        guestSummaryMsg,
        chatStatus,
        now,
        now
      );

      db.prepare(`
        INSERT INTO chat_messages (
          id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
        ) VALUES (?, ?, ?, ?, 'rider', ?, ?, ?, ?)
      `).run(
        makeId('msg'),
        guestChatThreadKey,
        effectiveRiderId,
        `${effectiveRiderName} (Guest)`,
        rideId,
        guestSummaryMsg,
        HIDDEN_ADMIN_CHAT_RELAY,
        now
      );
    }

    const dispatchOpenDate = normalizedScheduledFor
      ? getScheduledDispatchOpenAt(normalizedScheduledFor)
      : null;
    const readyForDispatchNow = isScheduledRideReadyForDispatch({
      isScheduled: scheduledFlag,
      scheduledFor: normalizedScheduledFor,
    });

    broadcastUpdate('ride:created');
    res.json({
      ok: true,
      id: rideId,
      receiptNumber: rideReceiptNumber,
      status,
      quote,
      guestChatThreadKey,
      isScheduled: scheduledFlag,
      scheduledFor: normalizedScheduledFor,
      dispatchOpensAt: dispatchOpenDate ? dispatchOpenDate.toISOString() : null,
      readyForDispatchNow,
    });
  });

  // ---- DRIVER ACCEPTS RIDE (First to accept wins; max 1 active + 1 queued; in-ride drivers at bottom of queue) ----
  app.post('/api/rides/:id/accept', (req, res) => {
    const { id } = req.params;
    const { driverId } = req.body || {};
    const session = requireDriverSession(req, res, driverId ? String(driverId) : null);
    if (!session) return;
    const actingDriverId = session.userId;

    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (ride.status !== 'requested') {
      return res.status(409).json({ error: 'This ride was already accepted or cancelled.' });
    }

    // Scheduled rides dispatch 30 minutes prior to pickup so a driver is assigned right on time and never late
    const rideIsScheduled = Boolean(ride.isScheduled);
    const rideScheduledFor = ride.scheduledFor ? String(ride.scheduledFor) : null;
    if (
      rideIsScheduled &&
      rideScheduledFor &&
      !isScheduledRideReadyForDispatch({ isScheduled: true, scheduledFor: rideScheduledFor })
    ) {
      const openAt = getScheduledDispatchOpenAt(rideScheduledFor);
      return res.status(400).json({
        error: `Scheduled ride dispatch opens ${SCHEDULED_DISPATCH_LEAD_MINUTES} minutes before pickup (${openAt ? openAt.toLocaleString() : '30 min prior'}) so a driver is never late.`,
        dispatchOpensAt: openAt ? openAt.toISOString() : null,
      });
    }

    evaluateAndEnforceDriverDocuments(actingDriverId);
    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(actingDriverId) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });
    if (!Boolean(driver.isApproved)) {
      return res.status(403).json({ error: 'Driver must be approved by an Admin first.' });
    }
    if (Boolean(driver.docsExpiredLocked) || driver.status === 'locked_expired_docs') {
      return res.status(403).json({
        error:
          'Account Locked — Expired Documentation: One or more required documents have expired. Contact an Admin to verify and update your documents in the Onboarding Portal to unlock your account.',
      });
    }
    if (driver.status === 'locked_cash_owed') {
      return res.status(403).json({
        error: 'Account locked until Admin marks your cash owed balance as paid.',
      });
    }
    if (driver.status === 'offline' || driver.status === 'on_break') {
      return res.status(400).json({ error: 'Go online to accept rides.' });
    }

    // Enforce Driver Onboarding 2-Checkmark Queue Access:
    // - Regular-only drivers (only Driver checked) NEVER receive VIP / Senior / Veteran rides
    // - Jack Hardy & Mandi Bonnette OR drivers with BOTH Driver + VIP Rides checked can accept any & all rides
    const rideIsVip = isVipRideRecord({
      discountType: ride.discountType ? String(ride.discountType) : null,
    });
    const driverQueueCheck = {
      userId: actingDriverId,
      phone: String(driver.phone || ''),
      regularRidesApproved: driver.regularRidesApproved as number | boolean | null,
      vipRidesApproved: driver.vipRidesApproved as number | boolean | null,
      vipOnly: driver.vipOnly as number | boolean | null,
    };
    if (!canDriverReceiveRide(driverQueueCheck, { isVipRide: rideIsVip })) {
      return res.status(403).json({
        error: rideIsVip
          ? 'VIP Queue Restriction: This ride belongs to a VIP account. Only VIP-approved or VIP Only drivers may accept VIP rides.'
          : Boolean(driver.vipOnly)
            ? 'VIP Only Classification: Your account is marked VIP Only and can ONLY be dispatched VIP rides.'
            : 'Regular Queue Restriction: Your Driver queue checkmark is not enabled in Driver Onboarding.',
      });
    }

    // Honor chosen driver priority, with automatic fallback to first available driver if chosen driver is offline,
    // declined, or within 15 minutes of a scheduled pickup time (so a driver is never late!)
    const requestedDrvId = ride.requestedDriverId ? String(ride.requestedDriverId) : null;
    if (requestedDrvId && requestedDrvId !== actingDriverId) {
      let declinedList: string[] = [];
      try {
        declinedList = JSON.parse(String(ride.declinedByJson || '[]'));
      } catch {
        declinedList = [];
      }
      const chosenDriver = db
        .prepare('SELECT userId, phone, isApproved, status, regularRidesApproved, vipRidesApproved, vipOnly FROM drivers WHERE userId = ?')
        .get(requestedDrvId) as Record<string, unknown> | undefined;
      const chosenOnlineAndEligible =
        Boolean(chosenDriver) &&
        Boolean(chosenDriver!.isApproved) &&
        (chosenDriver!.status === 'available' || chosenDriver!.status === 'on_ride') &&
        !declinedList.includes(requestedDrvId) &&
        canDriverReceiveRide(
          {
            userId: String(chosenDriver!.userId),
            phone: String(chosenDriver!.phone || ''),
            regularRidesApproved: chosenDriver!.regularRidesApproved as number | boolean | null,
            vipRidesApproved: chosenDriver!.vipRidesApproved as number | boolean | null,
            vipOnly: chosenDriver!.vipOnly as number | boolean | null,
          },
          { isVipRide: rideIsVip }
        );
      const minsUntilScheduled =
        rideIsScheduled && rideScheduledFor
          ? (Date.parse(rideScheduledFor) - Date.now()) / 60_000
          : Infinity;
      const inUrgentFallbackWindow = rideIsScheduled && minsUntilScheduled <= 15;
      if (chosenOnlineAndEligible && !inUrgentFallbackWindow) {
        return res.status(409).json({
          error: 'This ride is currently reserved for the rider’s chosen driver.',
        });
      }
    }

    // Enforce max 1 active ride + 1 queued ride (Req 5, 41)
    const activeRide = db
      .prepare(
        "SELECT id FROM rides WHERE driverId = ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
      )
      .get(actingDriverId) as { id: string } | undefined;
    const queuedRide = db
      .prepare("SELECT id FROM rides WHERE driverId = ? AND status = 'queued' LIMIT 1")
      .get(actingDriverId) as { id: string } | undefined;

    if (activeRide && queuedRide) {
      return res.status(409).json({
        error: 'Drivers may only hold 1 active ride and 1 queued ride at a time.',
      });
    }

    const now = new Date().toISOString();
    const nextRideStatus = activeRide ? 'queued' : 'accepted';
    const boundReceiptNumber = bindDriverPlateToReceipt(
      ride.receiptNumber ? String(ride.receiptNumber) : null,
      actingDriverId
    );

    db.prepare(
      'UPDATE rides SET driverId = ?, driverName = ?, status = ?, scheduledAccepted = 1, acceptedAt = ?, receiptNumber = ? WHERE id = ?'
    ).run(actingDriverId, String(driver.name), nextRideStatus, now, boundReceiptNumber, id);

    // Move driver to on_ride & bottom of queue (Req 56)
    const nextPos = getNextQueuePosition();
    db.prepare("UPDATE drivers SET status = 'on_ride', queuePosition = ? WHERE userId = ?").run(
      nextPos,
      actingDriverId
    );
    normalizeQueueOrdering();

    broadcastUpdate('ride:accepted');
    res.json({ ok: true, status: nextRideStatus, receiptNumber: boundReceiptNumber });
  });

  // ---- DRIVER DECLINES RIDE ----
  app.post('/api/rides/:id/decline', (req, res) => {
    const { id } = req.params;
    const { driverId } = req.body || {};
    const session = requireDriverSession(req, res, driverId ? String(driverId) : null);
    if (!session) return;

    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });

    let declined: string[] = [];
    try {
      declined = JSON.parse(String(ride.declinedByJson || '[]'));
    } catch {
      declined = [];
    }
    if (!declined.includes(session.userId)) {
      declined.push(session.userId);
    }
    db.prepare('UPDATE rides SET declinedByJson = ? WHERE id = ?').run(
      JSON.stringify(declined),
      id
    );
    broadcastUpdate('ride:declined');
    res.json({ ok: true });
  });

  // ---- DRIVER ARRIVED AT PICKUP (Triggers full-screen Rider flash + 5-min free timer) ----
  app.post('/api/rides/:id/arrived', (req, res) => {
    const { id } = req.params;
    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (!requireDriverSession(req, res, ride.driverId ? String(ride.driverId) : null)) return;

    const now = new Date().toISOString();
    db.prepare(
      "UPDATE rides SET status = 'arrived', arrivedAt = ?, riderOnWayOut = 0 WHERE id = ?"
    ).run(now, id);

    // Move driver GPS to pickup location
    if (ride.driverId) {
      db.prepare('UPDATE drivers SET lat = ?, lng = ? WHERE userId = ?').run(
        Number(ride.pickupLat),
        Number(ride.pickupLng),
        String(ride.driverId)
      );
    }

    broadcastUpdate('ride:arrived');
    res.json({ ok: true, arrivedAt: now });
  });

  // ---- RIDER TAPS "I AM ON MY WAY OUT" (Stops flashing arrival alert) ----
  app.post('/api/rides/:id/on-way-out', (req, res) => {
    const { id } = req.params;
    db.prepare('UPDATE rides SET riderOnWayOut = 1 WHERE id = ?').run(id);
    broadcastUpdate('ride:rider_on_way_out');
    res.json({ ok: true });
  });

  // ---- DRIVER CONFIRMS UPFRONT CASH PAYMENT (Req 1) ----
  app.post('/api/rides/:id/cash-paid', (req, res) => {
    const { id } = req.params;
    const ride = db.prepare('SELECT driverId FROM rides WHERE id = ?').get(id) as
      | { driverId: string | null }
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (!requireDriverSession(req, res, ride.driverId)) return;

    db.prepare('UPDATE rides SET cashPaidUpfront = 1 WHERE id = ?').run(id);
    broadcastUpdate('ride:cash_paid');
    res.json({ ok: true });
  });

  // ---- DRIVER STARTS RIDE / PROCEEDS TO DESTINATION (Auto-calculates pickup wait >5 min at $0.75/min) ----
  app.post('/api/rides/:id/start', (req, res) => {
    const { id } = req.params;
    const { simulatedExtraWaitMinutes } = req.body || {};
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    if (ride.paymentMethod === 'cash' && !ride.cashPaidUpfront) {
      return res.status(400).json({
        error: 'Cash payments MUST be paid upfront before leaving the pickup location.',
      });
    }

    const now = new Date();
    let elapsedMin = 0;
    if (ride.arrivedAt) {
      // Scheduled rides get free wait up to scheduled time + 5 min after scheduled time (Req 45)
      const baseTime =
        ride.isScheduled && ride.scheduledFor
          ? Math.max(new Date(ride.arrivedAt).getTime(), new Date(ride.scheduledFor).getTime())
          : new Date(ride.arrivedAt).getTime();
      elapsedMin = Math.max(0, (now.getTime() - baseTime) / 60000);
    }
    if (typeof simulatedExtraWaitMinutes === 'number' && simulatedExtraWaitMinutes > 0) {
      elapsedMin += simulatedExtraWaitMinutes;
    }

    const billableWaitMin = Math.max(0, Math.floor(elapsedMin - FREE_WAIT_MINUTES));
    const addedWaitFee = round2(billableWaitMin * WAIT_RATE_PER_MIN);
    const totalWaitMin = round2(ride.waitMinutes + billableWaitMin);
    const totalWaitFee = round2(ride.waitFee + addedWaitFee);

    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const newTotalFare = round2(ride.totalFare + addedWaitFee);
    // ALL VIP rides pay 100% to Driver (gas offset) with $0 company share
    const newDriverShare = isVip
      ? newTotalFare
      : round2(ride.driverShare + addedWaitFee * 0.7);
    const newCompanyShare = isVip
      ? 0
      : round2(ride.companyShare + addedWaitFee * 0.3);

    db.prepare(`
      UPDATE rides
      SET status = 'in_progress', startedAt = ?, riderOnWayOut = 1,
          waitMinutes = ?, waitFee = ?, totalFare = ?, driverShare = ?, companyShare = ?
      WHERE id = ?
    `).run(
      now.toISOString(),
      totalWaitMin,
      totalWaitFee,
      newTotalFare,
      newDriverShare,
      newCompanyShare,
      id
    );

    broadcastUpdate('ride:started');
    res.json({ ok: true, waitMinutes: totalWaitMin, waitFee: totalWaitFee });
  });

  // ---- MULTI-STOP: ARRIVED AT INTERMEDIATE STOP (Req 27, 41, 43) ----
  app.post('/api/rides/:id/stop-arrived', (req, res) => {
    const { id } = req.params;
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    const nextIdx = ride.currentStopIndex + 1;
    if (nextIdx >= ride.stops.length) {
      return res.status(400).json({ error: 'No remaining intermediate stops.' });
    }

    const now = new Date().toISOString();
    ride.stops[nextIdx].arrivedAt = now;

    db.prepare(
      "UPDATE rides SET status = 'at_stop', currentStopIndex = ?, stopsJson = ? WHERE id = ?"
    ).run(nextIdx, JSON.stringify(ride.stops), id);

    if (ride.driverId) {
      db.prepare('UPDATE drivers SET lat = ?, lng = ? WHERE userId = ?').run(
        ride.stops[nextIdx].lat,
        ride.stops[nextIdx].lng,
        ride.driverId
      );
    }

    broadcastUpdate('ride:at_stop');
    res.json({ ok: true, stopIndex: nextIdx });
  });

  // ---- MULTI-STOP: PROCEED TO NEXT STOP / DESTINATION (Auto $0.75/min after 5 free min) ----
  app.post('/api/rides/:id/stop-proceed', (req, res) => {
    const { id } = req.params;
    const { simulatedExtraWaitMinutes } = req.body || {};
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    const idx = ride.currentStopIndex;
    if (idx < 0 || idx >= ride.stops.length) {
      return res.status(400).json({ error: 'Not currently at an intermediate stop.' });
    }

    const now = new Date();
    const arrivedMs = ride.stops[idx].arrivedAt
      ? new Date(ride.stops[idx].arrivedAt!).getTime()
      : now.getTime();
    let elapsedMin = (now.getTime() - arrivedMs) / 60000;
    if (typeof simulatedExtraWaitMinutes === 'number' && simulatedExtraWaitMinutes > 0) {
      elapsedMin += simulatedExtraWaitMinutes;
    }

    const billableWaitMin = Math.max(0, Math.floor(elapsedMin - FREE_WAIT_MINUTES));
    const addedWaitFee = round2(billableWaitMin * WAIT_RATE_PER_MIN);

    ride.stops[idx].departedAt = now.toISOString();
    ride.stops[idx].waitMinutes = billableWaitMin;
    ride.stops[idx].waitFee = addedWaitFee;

    const totalWaitMin = round2(ride.waitMinutes + billableWaitMin);
    const totalWaitFee = round2(ride.waitFee + addedWaitFee);
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const newTotalFare = round2(ride.totalFare + addedWaitFee);
    // ALL VIP rides pay 100% to Driver (gas offset) with $0 company share
    const newDriverShare = isVip
      ? newTotalFare
      : round2(ride.driverShare + addedWaitFee * 0.7);
    const newCompanyShare = isVip
      ? 0
      : round2(ride.companyShare + addedWaitFee * 0.3);

    db.prepare(`
      UPDATE rides
      SET status = 'in_progress', stopsJson = ?, waitMinutes = ?, waitFee = ?,
          totalFare = ?, driverShare = ?, companyShare = ?
      WHERE id = ?
    `).run(
      JSON.stringify(ride.stops),
      totalWaitMin,
      totalWaitFee,
      newTotalFare,
      newDriverShare,
      newCompanyShare,
      id
    );

    broadcastUpdate('ride:stop_proceeded');
    res.json({ ok: true, stopWaitFee: addedWaitFee, totalWaitFee });
  });

  // ---- COMPLETE RIDE (Updates Driver Daily Credit/Cash Ledger + Promotes Queued Ride) ----
  app.post('/api/rides/:id/complete', (req, res) => {
    const { id } = req.params;
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    if (ride.paymentMethod === 'cash' && !ride.cashPaidUpfront) {
      return res.status(400).json({
        error: 'Cash Collected icon MUST be clicked before this trip can be completed.',
      });
    }

    const now = new Date().toISOString();
    db.prepare("UPDATE rides SET status = 'completed', completedAt = ? WHERE id = ?").run(now, id);

    if (ride.driverId) {
      // Credit vs Cash daily accounting (Req 1, 41, 44):
      // - ALL VIP rides pay 100% to Driver (to offset gas); Company assumes all booking & card fees ($0 company share).
      //   * Card VIP ride => driver credited 100% of totalFare
      //   * Cash VIP ride => driver keeps 100% of cash directly ($0 owed to company, so cashCollectedAdd = 0)
      // - Standard rides:
      //   * Credit card ride => credit to driver (driverShare)
      //   * Cash ride => driver collected totalFare cash
      const isVip = isVipRideRecord({ discountType: ride.discountType });
      const effectiveDriverShare = isVip ? ride.totalFare : ride.driverShare;
      const effectiveCompanyShare = isVip ? 0 : ride.companyShare;
      const effectiveBookingFee = isVip ? 0 : ride.bookingFee;
      const creditAdd = ride.paymentMethod === 'card' ? effectiveDriverShare : 0;
      const cashCollectedAdd =
        ride.paymentMethod === 'cash' ? (isVip ? 0 : ride.totalFare) : 0;

      db.prepare(`
        UPDATE drivers
        SET lat = ?, lng = ?,
            dailyCreditEarned = dailyCreditEarned + ?,
            dailyCashCollected = dailyCashCollected + ?,
            dailyTips = dailyTips + ?,
            dailyOutOfRangeFees = dailyOutOfRangeFees + ?,
            dailyCompanyShare = dailyCompanyShare + ?,
            dailyBookingFees = dailyBookingFees + ?
        WHERE userId = ?
      `).run(
        ride.dropoffLat,
        ride.dropoffLng,
        creditAdd,
        cashCollectedAdd,
        ride.tipAmount,
        ride.outOfRangeFee,
        effectiveCompanyShare,
        effectiveBookingFee,
        ride.driverId
      );

      // Promote queued ride if one exists, else return driver to available queue
      const queued = db
        .prepare("SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY createdAt ASC LIMIT 1")
        .get(ride.driverId) as { id: string } | undefined;

      if (queued) {
        db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
      } else {
        const nextPos = getNextQueuePosition();
        db.prepare(
          "UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?"
        ).run(nextPos, ride.driverId);
      }
      normalizeQueueOrdering();
    }

    broadcastUpdate('ride:completed');
    res.json({ ok: true });
  });

  // ---- DRIVER CANCELLATION: "No Child Seat" ($50 Flat per Child on Attempted Entry) or "No Show" ----
  app.post('/api/rides/:id/cancel-driver', (req, res) => {
    const { id } = req.params;
    const { reason, childrenWithoutSeat, attemptedEntryWithoutSeat } = req.body || {};
    if (reason !== 'no_child_seat' && reason !== 'no_show') {
      return res
        .status(400)
        .json({ error: "Driver cancellation reason must be 'no_child_seat' or 'no_show'." });
    }

    const parsedChildren = Math.floor(Number(childrenWithoutSeat ?? 1));
    const childCount =
      reason === 'no_child_seat'
        ? Math.max(1, Math.min(8, Number.isFinite(parsedChildren) ? parsedChildren : 1))
        : 0;
    const attemptedEntry =
      reason === 'no_child_seat' ? attemptedEntryWithoutSeat !== false : false;

    if (reason === 'no_child_seat' && !attemptedEntry) {
      return res.status(400).json({
        error:
          'Confirm that the rider attempted to enter the vehicle without a required car seat to charge the $50.00 flat fee.',
      });
    }

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    const isOutOfRange = ride.pickupDistanceFromMansfield > 30;
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const calc = calculateCancellationFee({
      cancelledBy: 'driver',
      reason,
      hasArrived: true,
      minutesSinceAccepted: 10,
      isPickupOutOfRange: isOutOfRange,
      outOfRangePickupFee: ride.outOfRangeFee > 0 ? Math.min(25, ride.outOfRangeFee) : 25,
      estimatedTotalFare: ride.totalFare,
      childrenWithoutSeat: childCount,
      isVipRide: isVip,
    });

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE rides
      SET status = 'cancelled_driver', cancelReason = ?, cancelledBy = 'driver',
          completedAt = ?, cancelFee = ?, cancelDriverShare = ?, cancelCompanyShare = ?
      WHERE id = ?
    `).run(reason, now, calc.cancelFee, calc.driverShare, calc.companyShare, id);

    // If cancellation fee goes unpaid (cash ride or card without payment on file/declined),
    // IMMEDIATELY block BOTH Rider and Pickup Address until paid or Admin override!
    const shouldBlockUnpaid =
      calc.cancelFee > 0 &&
      ((ride.paymentMethod === 'cash' && !ride.cashPaidUpfront) ||
        (ride.paymentMethod === 'card' && !ride.cardLast4) ||
        Boolean(req.body?.paymentFailed));
    if (shouldBlockUnpaid) {
      db.prepare(
        'UPDATE users SET isBlocked = 1, unpaidBalance = unpaidBalance + ? WHERE id = ?'
      ).run(calc.cancelFee, ride.riderId);

      const reasonText =
        reason === 'no_child_seat'
          ? `Unpaid $${calc.cancelFee.toFixed(2)} No Car Seat flat fee (attempted to enter vehicle without a car seat; ${ride.paymentMethod} ride)`
          : `Unpaid $${calc.cancelFee.toFixed(2)} No Show cancellation fee (${ride.paymentMethod} ride)`;

      db.prepare(`
        INSERT INTO blocked_addresses (
          id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
          rideId, isBannedCustomer, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(
        makeId('block'),
        ride.pickupAddress,
        normalizeAddress(ride.pickupAddress),
        calc.cancelFee,
        reasonText,
        ride.riderId,
        ride.riderName,
        ride.id,
        now
      );
    } else if (ride.driverId) {
      // Card ride: credit 100% of driverShare (100% of total on VIP); Cash VIP ride: driver already keeps 100% cash directly ($0 company)
      const creditAdd = isVip && ride.paymentMethod === 'cash' ? 0 : calc.driverShare;
      db.prepare(`
        UPDATE drivers
        SET dailyCreditEarned = dailyCreditEarned + ?,
            dailyCompanyShare = dailyCompanyShare + ?
        WHERE userId = ?
      `).run(creditAdd, calc.companyShare, ride.driverId);
    }

    // Log cancellation for Administrative Review
    db.prepare(`
      INSERT INTO cancellation_logs (
        id, rideId, driverId, driverName, riderId, riderName, pickupAddress,
        reason, childrenWithoutSeat, attemptedEntryWithoutSeat, isOutOfRange,
        totalFee, driverShare, companyShare, paymentMethod,
        unpaidBlocked, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      makeId('clog'),
      ride.id,
      ride.driverId,
      ride.driverName,
      ride.riderId,
      ride.riderName,
      ride.pickupAddress,
      reason,
      childCount || 1,
      attemptedEntry ? 1 : 0,
      isOutOfRange ? 1 : 0,
      calc.cancelFee,
      calc.driverShare,
      calc.companyShare,
      ride.paymentMethod,
      shouldBlockUnpaid ? 1 : 0,
      now
    );

    // Return driver to queue or promote queued ride
    if (ride.driverId) {
      const queued = db
        .prepare("SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY createdAt ASC LIMIT 1")
        .get(ride.driverId) as { id: string } | undefined;
      if (queued) {
        db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
      } else {
        db.prepare("UPDATE drivers SET status = 'available' WHERE userId = ?").run(ride.driverId);
      }
      normalizeQueueOrdering();
    }

    broadcastUpdate('ride:cancelled_driver');
    res.json({
      ok: true,
      cancelFee: calc.cancelFee,
      driverShare: calc.driverShare,
      companyShare: calc.companyShare,
      childrenWithoutSeat: childCount,
      attemptedEntryWithoutSeat: attemptedEntry,
      unpaidBlocked: shouldBlockUnpaid,
      splitLabel: calc.splitLabel,
    });
  });

  // ---- RIDER CANCELLATION ($7.50 ≤5 min post-accept, $10 >5 min post-accept, 50% fare if after arrival; 70/30 split) ----
  app.post('/api/rides/:id/cancel-rider', (req, res) => {
    const { id } = req.params;
    const { simulateLateCancel } = req.body || {};
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    const hasArrived = ride.status === 'arrived' || Boolean(ride.arrivedAt);
    const hasAccepted =
      hasArrived ||
      Boolean(ride.acceptedAt) ||
      ['accepted', 'queued', 'in_progress', 'at_stop'].includes(ride.status);
    let minSinceAccepted = 0;
    if (ride.acceptedAt) {
      minSinceAccepted = (Date.now() - new Date(ride.acceptedAt).getTime()) / 60000;
    }
    if (simulateLateCancel) {
      minSinceAccepted = Math.max(minSinceAccepted, 6);
    }

    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const calc = calculateCancellationFee({
      cancelledBy: 'rider',
      reason: 'rider_cancelled',
      hasArrived,
      hasAccepted,
      minutesSinceAccepted: minSinceAccepted,
      isPickupOutOfRange: ride.pickupDistanceFromMansfield > 30,
      outOfRangePickupFee: 25,
      estimatedTotalFare: ride.totalFare,
      isVipRide: isVip,
    });

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE rides
      SET status = 'cancelled_rider', cancelReason = 'rider_cancelled', cancelledBy = 'rider',
          completedAt = ?, cancelFee = ?, cancelDriverShare = ?, cancelCompanyShare = ?
      WHERE id = ?
    `).run(now, calc.cancelFee, calc.driverShare, calc.companyShare, id);

    // If rider cancellation fee goes unpaid, block BOTH Rider AND Pickup Address immediately!
    const shouldBlockUnpaid =
      calc.cancelFee > 0 &&
      ((ride.paymentMethod === 'cash' && !ride.cashPaidUpfront) ||
        (ride.paymentMethod === 'card' && !ride.cardLast4) ||
        Boolean(req.body?.paymentFailed));

    if (shouldBlockUnpaid) {
      db.prepare(
        'UPDATE users SET isBlocked = 1, unpaidBalance = unpaidBalance + ? WHERE id = ?'
      ).run(calc.cancelFee, ride.riderId);

      db.prepare(`
        INSERT INTO blocked_addresses (
          id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
          rideId, isBannedCustomer, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(
        makeId('block'),
        ride.pickupAddress,
        normalizeAddress(ride.pickupAddress),
        calc.cancelFee,
        `Unpaid $${calc.cancelFee.toFixed(2)} ${hasArrived ? '50% arrival' : minSinceAccepted >= 5 ? 'late (>5 min)' : 'post-accept (≤5 min)'} rider cancellation fee (${ride.paymentMethod} ride)`,
        ride.riderId,
        ride.riderName,
        ride.id,
        now
      );
    } else if (calc.cancelFee > 0 && ride.driverId) {
      const creditAdd = isVip && ride.paymentMethod === 'cash' ? 0 : calc.driverShare;
      db.prepare(`
        UPDATE drivers
        SET dailyCreditEarned = dailyCreditEarned + ?,
            dailyCompanyShare = dailyCompanyShare + ?
        WHERE userId = ?
      `).run(creditAdd, calc.companyShare, ride.driverId);
    }

    if (calc.cancelFee > 0) {
      db.prepare(`
        INSERT INTO cancellation_logs (
          id, rideId, driverId, driverName, riderId, riderName, pickupAddress,
          reason, isOutOfRange, totalFee, driverShare, companyShare, paymentMethod,
          unpaidBlocked, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'rider_cancelled', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        makeId('clog'),
        ride.id,
        ride.driverId,
        ride.driverName,
        ride.riderId,
        ride.riderName,
        ride.pickupAddress,
        ride.pickupDistanceFromMansfield > 30 ? 1 : 0,
        calc.cancelFee,
        calc.driverShare,
        calc.companyShare,
        ride.paymentMethod,
        shouldBlockUnpaid ? 1 : 0,
        now
      );
    }

    if (ride.driverId) {
      const queued = db
        .prepare("SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY createdAt ASC LIMIT 1")
        .get(ride.driverId) as { id: string } | undefined;
      if (queued) {
        db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
      } else {
        db.prepare("UPDATE drivers SET status = 'available' WHERE userId = ?").run(ride.driverId);
      }
      normalizeQueueOrdering();
    }

    broadcastUpdate('ride:cancelled_rider');
    res.json({ ok: true, ...calc, unpaidBlocked: shouldBlockUnpaid });
  });

  // ---- DRIVER FLAGS BANNED PREVIOUS CUSTOMER AT PICKUP ADDRESS (Req 44) ----
  app.post('/api/rides/:id/flag-banned', (req, res) => {
    const { id } = req.params;
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    const now = new Date().toISOString();
    db.prepare('UPDATE users SET isBlocked = 1, isBanned = 1 WHERE id = ?').run(ride.riderId);
    db.prepare(`
      INSERT INTO blocked_addresses (
        id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
        rideId, isBannedCustomer, createdAt
      ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, 1, ?)
    `).run(
      makeId('block'),
      ride.pickupAddress,
      normalizeAddress(ride.pickupAddress),
      'Flagged by driver as Banned Previous Customer at pickup address',
      ride.riderId,
      ride.riderName,
      ride.id,
      now
    );

    broadcastUpdate('block:updated');
    res.json({ ok: true });
  });

  // ---- POST-RIDE 1–5 STAR RATING (Req 32) ----
  app.post('/api/rides/:id/rate', (req, res) => {
    const { id } = req.params;
    const { rating, comment } = req.body || {};
    const stars = Math.min(5, Math.max(1, Math.round(Number(rating || 5))));
    const ride = db.prepare('SELECT driverId FROM rides WHERE id = ?').get(id) as
      | { driverId: string | null }
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });

    db.prepare('UPDATE rides SET rating = ?, ratingComment = ? WHERE id = ?').run(
      stars,
      String(comment || '').trim() || null,
      id
    );

    if (ride.driverId) {
      const driver = db
        .prepare('SELECT ratingAvg, ratingCount FROM drivers WHERE userId = ?')
        .get(ride.driverId) as { ratingAvg: number; ratingCount: number } | undefined;
      if (driver) {
        const newCount = driver.ratingCount + 1;
        const newAvg = round2((driver.ratingAvg * driver.ratingCount + stars) / newCount);
        db.prepare('UPDATE drivers SET ratingAvg = ?, ratingCount = ? WHERE userId = ?').run(
          newAvg,
          newCount,
          ride.driverId
        );
      }
    }

    broadcastUpdate('ride:rated');
    res.json({ ok: true });
  });

  // ---- DRIVER TIP UPDATE (15%, 20%, 25%, Custom Amount, or No Tip — 100% Paid to Driver) ----
  app.post('/api/rides/:id/tip', async (req, res) => {
    const { id } = req.params;
    const { tipMode, customTipAmount } = req.body || {};

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    // Enforce strict rider/admin ownership on registered accounts
    if (!ride.isGuest) {
      const found = getBearerSession(req);
      if (
        !found ||
        (found.session.userId !== ride.riderId &&
          found.session.role !== 'admin' &&
          found.session.role !== 'co_admin')
      ) {
        return res.status(403).json({
          error: 'Sign in to the rider account for this trip before updating the driver tip.',
        });
      }
    }

    const validModes = ['none', '15', '20', '25', 'custom'];
    const cleanMode = String(tipMode || 'none');
    if (!validModes.includes(cleanMode)) {
      return res.status(400).json({ error: 'Invalid tip option selected.' });
    }

    const baseForTip = round2(
      Math.max(0, ride.totalFare - ride.tipAmount - ride.cardProcessingFee)
    );
    let newTipAmount = 0;
    let newTipPercent: number | null = null;

    if (cleanMode === '15' || cleanMode === '20' || cleanMode === '25') {
      newTipPercent = Number(cleanMode);
      newTipAmount = round2((baseForTip * newTipPercent) / 100);
    } else if (cleanMode === 'custom') {
      const parsed = Number(customTipAmount);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) {
        return res.status(400).json({ error: 'Custom tip must be between $0.00 and $500.00.' });
      }
      newTipAmount = round2(parsed);
      newTipPercent = null;
    } else {
      // 'none' => No Tip ($0.00)
      newTipAmount = 0;
      newTipPercent = 0;
    }

    const tipDelta = round2(newTipAmount - ride.tipAmount);
    if (tipDelta < 0 && ride.status === 'completed') {
      return res.status(400).json({
        error: 'An already-paid tip cannot be reduced after completion. Contact Admin for a refund.',
      });
    }

    if (ride.paymentMethod === 'card' && tipDelta > 0) {
      const stripe = getStripeClient();
      const stripeCfg = getStripePublicConfig();
      const tipIntentId =
        typeof req.body?.stripePaymentIntentId === 'string'
          ? req.body.stripePaymentIntentId.trim()
          : '';
      if (stripe && stripeCfg.configured && (ride.stripePaymentIntentId || tipIntentId)) {
        if (!tipIntentId) {
          return res.status(400).json({
            error: 'Please authorize the added tip payment via Stripe Connect.',
          });
        }
        try {
          await verifyAndConsumeStripePaymentIntent({
            stripe,
            paymentIntentId: tipIntentId,
            expectedAmountDollars: tipDelta,
            kind: 'ride_tip',
            referenceId: id,
          });
        } catch (err) {
          return res.status(400).json({
            error: err instanceof Error ? err.message : 'Unable to verify Stripe tip payment.',
          });
        }
      }
    }

    // 100% of every tip dollar goes straight to driverShare (0% to company!)
    const newTotalFare = round2(ride.totalFare + tipDelta);
    const newDriverShare = round2(ride.driverShare + tipDelta);

    db.prepare(
      'UPDATE rides SET tipAmount = ?, tipPercent = ?, totalFare = ?, driverShare = ? WHERE id = ?'
    ).run(newTipAmount, newTipPercent, newTotalFare, newDriverShare, id);

    // If ride already completed, credit 100% of the added tip straight to driver's daily ledger
    if (ride.status === 'completed' && ride.driverId && tipDelta !== 0) {
      const isVip = isVipRideRecord({ discountType: ride.discountType });
      const creditDelta = ride.paymentMethod === 'card' ? tipDelta : 0;
      const cashDelta = ride.paymentMethod === 'cash' && !isVip ? tipDelta : 0;
      db.prepare(`
        UPDATE drivers
        SET dailyTips = dailyTips + ?,
            dailyCreditEarned = dailyCreditEarned + ?,
            dailyCashCollected = dailyCashCollected + ?
        WHERE userId = ?
      `).run(tipDelta, creditDelta, cashDelta, ride.driverId);
    }

    broadcastUpdate('ride:tipped');
    res.json({
      ok: true,
      tipAmount: newTipAmount,
      tipPercent: newTipPercent,
      totalFare: newTotalFare,
      driverShare: newDriverShare,
      tipDelta,
    });
  });

  // ---- DRIVER STATUS: ONLINE / TEMPORARY BREAK / LOG OFF FOR DAY (Req 1, 41, 44) ----
  app.post('/api/drivers/:id/status', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const { action, payoutMethod } = req.body || {};
    evaluateAndEnforceDriverDocuments(id);
    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    if (!Boolean(driver.isApproved)) {
      return res
        .status(403)
        .json({ error: 'Driver account requires Admin approval before going online.' });
    }

    if (
      (Boolean(driver.docsExpiredLocked) || driver.status === 'locked_expired_docs') &&
      action !== 'log_off_day'
    ) {
      return res.status(403).json({
        error:
          'Account Locked — Expired Documentation: Your account is locked immediately because one or more required documents have expired. Contact an Admin to verify and update your documents in the Onboarding Portal.',
      });
    }

    if (driver.status === 'locked_cash_owed' && action !== 'log_off_day') {
      return res.status(403).json({
        error:
          'You owe cash from your last shift. An Admin must mark your cash balance PAID before you can log back in.',
      });
    }

    if (action === 'go_online' || action === 'return_from_break') {
      // Enforce daily 5-point vehicle safety & cleanliness checklist before setting status to 'available'
      const todayBusinessDate = getBusinessDateString();
      const todayChecklist = db
        .prepare(
          'SELECT id, completedAt FROM driver_safety_checklists WHERE driverId = ? AND businessDate = ? AND allPassed = 1'
        )
        .get(id, todayBusinessDate) as { id: string; completedAt: string } | undefined;

      if (!todayChecklist) {
        return res.status(400).json({
          error:
            'Daily 5-Point Vehicle Safety & Cleanliness Checklist is required before switching your status to Available today.',
          requiresSafetyChecklist: true,
          businessDate: todayBusinessDate,
        });
      }

      // Req 44: Returning from break places driver back on the available list behind everyone before them!
      const nextPos = getNextQueuePosition();
      db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
        nextPos,
        id
      );
      normalizeQueueOrdering();
      broadcastUpdate('driver:online');
      return res.json({ ok: true, status: 'available' });
    }

    if (action === 'take_break') {
      // Req 44: Temporary break takes them off available list without ending business day
      db.prepare("UPDATE drivers SET status = 'on_break', queuePosition = 99 WHERE userId = ?").run(
        id
      );
      normalizeQueueOrdering();
      broadcastUpdate('driver:break');
      return res.json({ ok: true, status: 'on_break' });
    }

    if (action === 'log_off_day') {
      const result = executeDriverLogOffAutoPay(id);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      broadcastUpdate('driver:logoff_day');
      return res.json({
        ok: true,
        status: result.status,
        creditEarned: result.creditEarned,
        cashCollected: result.cashCollected,
        netAmount: result.netAmount,
        atmFee: 0,
        owesCash: result.owesCash,
        autoPaySettlement: result.autoPaySettlement,
      });
    }

    res.status(400).json({ error: 'Unknown driver status action.' });
  });

  // ---- DRIVER DAILY 5-POINT VEHICLE SAFETY & CLEANLINESS CHECKLIST (AUDIT LOGGED) ----
  app.get('/api/drivers/:id/safety-checklist/today', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const businessDate = getBusinessDateString();
    const row = db
      .prepare(
        'SELECT * FROM driver_safety_checklists WHERE driverId = ? AND businessDate = ? AND allPassed = 1'
      )
      .get(id, businessDate) as Record<string, unknown> | undefined;

    if (!row) {
      return res.json({ ok: true, businessDate, completedToday: false, checklist: null });
    }
    return res.json({
      ok: true,
      businessDate,
      completedToday: true,
      checklist: {
        id: String(row.id),
        driverId: String(row.driverId),
        driverName: String(row.driverName),
        vehicleSummary: String(row.vehicleSummary),
        licensePlate: String(row.licensePlate),
        businessDate: String(row.businessDate),
        tiresAndBrakesOk: Boolean(row.tiresAndBrakesOk),
        lightsAndSignalsOk: Boolean(row.lightsAndSignalsOk),
        seatbeltsAndRestraintsOk: Boolean(row.seatbeltsAndRestraintsOk),
        mirrorsAndWindshieldOk: Boolean(row.mirrorsAndWindshieldOk),
        interiorCleanAndOdorFreeOk: Boolean(row.interiorCleanAndOdorFreeOk),
        allPassed: Boolean(row.allPassed),
        notes: row.notes ? String(row.notes) : null,
        completedAt: String(row.completedAt),
      } satisfies DriverSafetyChecklistRecord,
    });
  });

  app.post('/api/drivers/:id/safety-checklist', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;

    evaluateAndEnforceDriverDocuments(id);
    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    const body = (req.body || {}) as Record<string, unknown>;
    const tiresAndBrakesOk = body.tiresAndBrakesOk === true;
    const lightsAndSignalsOk = body.lightsAndSignalsOk === true;
    const seatbeltsAndRestraintsOk = body.seatbeltsAndRestraintsOk === true;
    const mirrorsAndWindshieldOk = body.mirrorsAndWindshieldOk === true;
    const interiorCleanAndOdorFreeOk = body.interiorCleanAndOdorFreeOk === true;
    const goAvailable = body.goAvailable === true;

    if (
      !tiresAndBrakesOk ||
      !lightsAndSignalsOk ||
      !seatbeltsAndRestraintsOk ||
      !mirrorsAndWindshieldOk ||
      !interiorCleanAndOdorFreeOk
    ) {
      return res.status(400).json({
        error:
          'All 5 vehicle safety & cleanliness items must be verified and checked before submitting.',
      });
    }

    const rawNotes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
    const notes = rawNotes || null;
    const businessDate = getBusinessDateString();
    const nowIso = new Date().toISOString();

    const existing = db
      .prepare('SELECT * FROM driver_safety_checklists WHERE driverId = ? AND businessDate = ?')
      .get(id, businessDate) as Record<string, unknown> | undefined;

    let checklist: DriverSafetyChecklistRecord;
    let alreadyCompleted = false;

    if (existing && Boolean(existing.allPassed)) {
      alreadyCompleted = true;
      checklist = {
        id: String(existing.id),
        driverId: String(existing.driverId),
        driverName: String(existing.driverName),
        vehicleSummary: String(existing.vehicleSummary),
        licensePlate: String(existing.licensePlate),
        businessDate: String(existing.businessDate),
        tiresAndBrakesOk: Boolean(existing.tiresAndBrakesOk),
        lightsAndSignalsOk: Boolean(existing.lightsAndSignalsOk),
        seatbeltsAndRestraintsOk: Boolean(existing.seatbeltsAndRestraintsOk),
        mirrorsAndWindshieldOk: Boolean(existing.mirrorsAndWindshieldOk),
        interiorCleanAndOdorFreeOk: Boolean(existing.interiorCleanAndOdorFreeOk),
        allPassed: true,
        notes: existing.notes ? String(existing.notes) : null,
        completedAt: String(existing.completedAt),
      };
    } else {
      const checklistId = makeId('safety');
      const vehicleSummary = `${String(driver.vehicleColor || '').trim()} ${String(
        driver.vehicleYear || ''
      ).trim()} ${String(driver.vehicleMake || '').trim()} ${String(
        driver.vehicleModel || ''
      ).trim()}`.trim();
      const licensePlate = String(driver.licensePlate || '').trim();
      const driverName = String(driver.name || '').trim();

      db.prepare(`
        INSERT INTO driver_safety_checklists (
          id, driverId, driverName, vehicleSummary, licensePlate, businessDate,
          tiresAndBrakesOk, lightsAndSignalsOk, seatbeltsAndRestraintsOk,
          mirrorsAndWindshieldOk, interiorCleanAndOdorFreeOk, allPassed, notes, completedAt
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, 1, 1, 1, ?, ?)
      `).run(
        checklistId,
        id,
        driverName,
        vehicleSummary,
        licensePlate,
        businessDate,
        notes,
        nowIso
      );

      checklist = {
        id: checklistId,
        driverId: id,
        driverName,
        vehicleSummary,
        licensePlate,
        businessDate,
        tiresAndBrakesOk: true,
        lightsAndSignalsOk: true,
        seatbeltsAndRestraintsOk: true,
        mirrorsAndWindshieldOk: true,
        interiorCleanAndOdorFreeOk: true,
        allPassed: true,
        notes,
        completedAt: nowIso,
      };
    }

    let statusChangedToAvailable = false;
    if (
      goAvailable &&
      Boolean(driver.isApproved) &&
      !Boolean(driver.docsExpiredLocked) &&
      driver.status !== 'locked_expired_docs' &&
      driver.status !== 'locked_cash_owed' &&
      (driver.status === 'offline' || driver.status === 'on_break')
    ) {
      const nextPos = getNextQueuePosition();
      db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
        nextPos,
        id
      );
      normalizeQueueOrdering();
      statusChangedToAvailable = true;
    }

    broadcastUpdate('driver:safety_checklist');
    return res.json({
      ok: true,
      alreadyCompleted,
      statusChangedToAvailable,
      checklist,
    });
  });

  // ---- ADMIN AUDIT ENDPOINT: DAILY 5-POINT VEHICLE SAFETY & CLEANLINESS CHECKLISTS ----
  app.get('/api/admin/safety-checklists', (req, res) => {
    const adminSession = requireAdminSession(req, res);
    if (!adminSession) return;

    const rawDate =
      typeof req.query.businessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.businessDate)
        ? req.query.businessDate
        : null;
    const rawDriverId =
      typeof req.query.driverId === 'string' && req.query.driverId.trim()
        ? req.query.driverId.trim()
        : null;

    let rows: Record<string, unknown>[];
    if (rawDate && rawDriverId) {
      rows = db
        .prepare(
          'SELECT * FROM driver_safety_checklists WHERE businessDate = ? AND driverId = ? ORDER BY completedAt DESC LIMIT 500'
        )
        .all(rawDate, rawDriverId) as Record<string, unknown>[];
    } else if (rawDate) {
      rows = db
        .prepare(
          'SELECT * FROM driver_safety_checklists WHERE businessDate = ? ORDER BY completedAt DESC LIMIT 500'
        )
        .all(rawDate) as Record<string, unknown>[];
    } else if (rawDriverId) {
      rows = db
        .prepare(
          'SELECT * FROM driver_safety_checklists WHERE driverId = ? ORDER BY businessDate DESC, completedAt DESC LIMIT 500'
        )
        .all(rawDriverId) as Record<string, unknown>[];
    } else {
      rows = db
        .prepare(
          'SELECT * FROM driver_safety_checklists ORDER BY businessDate DESC, completedAt DESC LIMIT 500'
        )
        .all() as Record<string, unknown>[];
    }

    const checklists: DriverSafetyChecklistRecord[] = rows.map((row) => ({
      id: String(row.id),
      driverId: String(row.driverId),
      driverName: String(row.driverName),
      vehicleSummary: String(row.vehicleSummary),
      licensePlate: String(row.licensePlate),
      businessDate: String(row.businessDate),
      tiresAndBrakesOk: Boolean(row.tiresAndBrakesOk),
      lightsAndSignalsOk: Boolean(row.lightsAndSignalsOk),
      seatbeltsAndRestraintsOk: Boolean(row.seatbeltsAndRestraintsOk),
      mirrorsAndWindshieldOk: Boolean(row.mirrorsAndWindshieldOk),
      interiorCleanAndOdorFreeOk: Boolean(row.interiorCleanAndOdorFreeOk),
      allPassed: Boolean(row.allPassed),
      notes: row.notes ? String(row.notes) : null,
      completedAt: String(row.completedAt),
    }));

    return res.json({
      ok: true,
      businessDate: getBusinessDateString(),
      totalCount: checklists.length,
      checklists,
    });
  });

  // ---- DRIVER MID-DAY CASHOUT REQUEST (Admin Cash Pickup w/ $5 ATM fee or Negative Cash Owed submission) ----
  app.post('/api/drivers/:id/midday-settle', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const { payoutMethod } = req.body || {};
    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    const creditEarned = round2(Number(driver.dailyCreditEarned || 0));
    const cashCollected = round2(Number(driver.dailyCashCollected || 0));
    const netAmount = round2(creditEarned - cashCollected);
    const wantsCash = payoutMethod === 'cash_pickup' && netAmount > 0;
    const atmFee = wantsCash ? CASH_PAYOUT_ATM_FEE : 0;
    const finalNet = wantsCash ? round2(Math.max(0, netAmount - atmFee)) : netAmount;
    const owesCash = netAmount < 0;

    const resolvedMethod: SettlementRecord['payoutMethod'] = owesCash
      ? 'cash_paid_to_admin'
      : wantsCash
        ? 'cash_pickup'
        : 'direct_settlement';

    const destLabel =
      resolvedMethod === 'cash_pickup'
        ? 'Admin Cash Pickup (-$5 ATM)'
        : resolvedMethod === 'cash_paid_to_admin'
          ? 'Cash Owed to Admin'
          : 'Direct Admin Settlement';

    const middayReceiptNumber = nextUniqueReceiptNumber(id, String(driver.licensePlate || ''), '247RIDES');
    db.prepare(`
      INSERT INTO settlements (
        id, receiptNumber, driverId, driverName, businessDate, type, creditEarned, cashCollected,
        netAmount, payoutMethod, atmFee, status, payoutDestinationLabel, selfCheckout, createdAt
      ) VALUES (?, ?, ?, ?, ?, 'mid_day_cashout', ?, ?, ?, ?, ?, 'pending', ?, 0, ?)
    `).run(
      makeId('settle'),
      middayReceiptNumber,
      id,
      String(driver.name),
      getBusinessDateString(),
      creditEarned,
      cashCollected,
      finalNet,
      resolvedMethod,
      atmFee,
      destLabel,
      new Date().toISOString()
    );

    if (owesCash) {
      db.prepare("UPDATE drivers SET status = 'locked_cash_owed', queuePosition = 99 WHERE userId = ?").run(id);
      normalizeQueueOrdering();
    }

    broadcastUpdate('settlement:created');
    res.json({ ok: true, netAmount: finalNet, atmFee, owesCash });
  });

  // ---- DRIVER LIVE BACKGROUND GPS UPDATE ----
  app.patch('/api/drivers/:id/location', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const { lat, lng } = req.body || {};
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return res.status(400).json({ error: 'Valid GPS latitude and longitude are required.' });
    }
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE drivers SET lat = ?, lng = ?, lastLocationUpdatedAt = ? WHERE userId = ?').run(
      lat,
      lng,
      nowIso,
      id
    );
    broadcastUpdate('driver:location');
    res.json({ ok: true, lat, lng, lastLocationUpdatedAt: nowIso });
  });

  // ---- ADMIN ON-DEMAND DRIVER GPS LOCATE PING (Free Google Maps iOS/Android Links) ----
  app.post('/api/admin/drivers/:id/request-location', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const driver = db
      .prepare('SELECT userId, name, lat, lng, lastLocationUpdatedAt FROM drivers WHERE userId = ?')
      .get(id) as
      | {
          userId: string;
          name: string;
          lat: number;
          lng: number;
          lastLocationUpdatedAt?: string | null;
        }
      | undefined;
    if (!driver) {
      return res.status(404).json({ error: 'Driver not found.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE drivers SET locateRequestedAt = ? WHERE userId = ?').run(nowIso, id);

    logAdminActivity({
      admin,
      category: 'driver_status',
      action: 'On-Demand Driver GPS Locate Requested',
      targetType: 'driver',
      targetId: id,
      targetName: driver.name,
      summary: `Requested on-demand background GPS location check for ${driver.name} (${Number(driver.lat).toFixed(5)}, ${Number(driver.lng).toFixed(5)}).`,
      metadata: {
        lat: Number(driver.lat),
        lng: Number(driver.lng),
        lastLocationUpdatedAt: driver.lastLocationUpdatedAt || null,
      },
    });

    broadcastUpdate('driver:locate_requested');
    res.json({
      ok: true,
      driverId: id,
      driverName: driver.name,
      lat: Number(driver.lat),
      lng: Number(driver.lng),
      lastLocationUpdatedAt: driver.lastLocationUpdatedAt || null,
      locateRequestedAt: nowIso,
    });
  });

  // ---- FREE ADDRESS, BUSINESS & ZIP AUTOCOMPLETE ($0 Charges, No API Key Required) ----
  // Queries free OpenStreetMap Photon (great for business names + street + ZIP) & Nominatim biased to Mansfield, OH
  app.get('/api/maps/autocomplete', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2) {
      return res.json({ ok: true, suggestions: [] });
    }

    type SuggestionItem = {
      id: string;
      label: string;
      formattedAddress: string;
      businessName: string | null;
      streetAddress: string;
      city: string;
      state: string;
      postalCode: string;
      lat: number;
      lng: number;
      distanceFromMansfieldMiles: number;
      source: 'free_osm_locator' | 'free_photon_locator' | 'zip_street_locator' | 'preset';
    };

    const suggestions: SuggestionItem[] = [];
    const seen = new Set<string>();
    const pushUnique = (item: SuggestionItem) => {
      const key = `${item.formattedAddress.toLowerCase()}|${item.lat.toFixed(3)},${item.lng.toFixed(3)}`;
      if (seen.has(key)) return;
      seen.add(key);
      suggestions.push(item);
    };

    const qLower = q.toLowerCase();
    const detectedZip = extractZipCode(q);

    // 1. Instant local Mansfield / Ohio landmark & airport preset matches
    for (const preset of PRESET_LOCATIONS) {
      if (
        preset.label.toLowerCase().includes(qLower) ||
        preset.address.toLowerCase().includes(qLower)
      ) {
        const zip = extractZipCode(preset.address);
        const dist = round2(
          haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, preset.lat, preset.lng)
        );
        pushUnique({
          id: `preset-${preset.label}`,
          label: preset.label,
          formattedAddress: preset.address,
          businessName: preset.label.split('(')[0].trim(),
          streetAddress: preset.address,
          city: '',
          state: 'OH',
          postalCode: zip,
          lat: preset.lat,
          lng: preset.lng,
          distanceFromMansfieldMiles: dist,
          source: 'preset',
        });
      }
    }

    // 2. Query free Photon (OpenStreetMap POI/Business & Address Autocomplete biased to Mansfield, OH)
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2800);
      const photonUrl = new URL('https://photon.komoot.io/api/');
      photonUrl.searchParams.set('q', q);
      photonUrl.searchParams.set('lat', String(DOWNTOWN_MANSFIELD.lat));
      photonUrl.searchParams.set('lon', String(DOWNTOWN_MANSFIELD.lng));
      photonUrl.searchParams.set('limit', '6');
      photonUrl.searchParams.set('lang', 'en');

      const photonRes = await fetch(photonUrl.toString(), {
        headers: {
          'User-Agent': '247RidesMansfield/1.0 (dispatch@247rides.local)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (photonRes.ok) {
        const data = (await photonRes.json()) as {
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
            properties?: {
              osm_id?: number;
              name?: string;
              housenumber?: string;
              street?: string;
              city?: string;
              locality?: string;
              state?: string;
              postcode?: string;
              countrycode?: string;
            };
          }>;
        };
        for (const feat of data.features || []) {
          const props = feat.properties || {};
          if (props.countrycode && props.countrycode.toUpperCase() !== 'US') continue;
          const coords = feat.geometry?.coordinates;
          if (!coords || coords.length < 2) continue;
          const lngNum = Number(coords[0]);
          const latNum = Number(coords[1]);
          if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) continue;

          const streetLine = [props.housenumber, props.street].filter(Boolean).join(' ').trim();
          const bizName = props.name && props.name !== streetLine ? props.name.trim() : null;
          const cityPart = (props.city || props.locality || '').trim();
          const statePart = (props.state || 'OH').trim();
          const zipPart = (props.postcode || '').trim();
          const addrParts = [
            streetLine || bizName || '',
            cityPart,
            [statePart, zipPart].filter(Boolean).join(' '),
          ].filter(Boolean);
          const formatted =
            bizName && streetLine
              ? `${bizName}, ${streetLine}${cityPart ? `, ${cityPart}` : ''}${statePart || zipPart ? `, ${[statePart, zipPart].filter(Boolean).join(' ')}` : ''}`
              : addrParts.join(', ');
          if (!formatted) continue;

          const dist = round2(
            haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, latNum, lngNum)
          );
          pushUnique({
            id: `photon-${props.osm_id || `${latNum}-${lngNum}`}`,
            label: bizName || streetLine || formatted,
            formattedAddress: formatted,
            businessName: bizName,
            streetAddress: streetLine || formatted,
            city: cityPart,
            state: statePart,
            postalCode: zipPart || extractZipCode(formatted),
            lat: latNum,
            lng: lngNum,
            distanceFromMansfieldMiles: dist,
            source: 'free_photon_locator',
          });
        }
      }
    } catch {
      // Fall through cleanly to Nominatim
    }

    // 3. Supplement with free OpenStreetMap Nominatim if fewer than 4 results
    if (suggestions.length < 4) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2800);
        const nomUrl = new URL('https://nominatim.openstreetmap.org/search');
        nomUrl.searchParams.set('q', q);
        nomUrl.searchParams.set('format', 'jsonv2');
        nomUrl.searchParams.set('addressdetails', '1');
        nomUrl.searchParams.set('countrycodes', 'us');
        nomUrl.searchParams.set('limit', '5');
        nomUrl.searchParams.set('viewbox', '-83.10,41.20,-81.90,40.30');

        const nomRes = await fetch(nomUrl.toString(), {
          headers: {
            'User-Agent': '247RidesMansfield/1.0 (dispatch@247rides.local)',
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (nomRes.ok) {
          const nomData = (await nomRes.json()) as Array<{
            lat?: string;
            lon?: string;
            name?: string;
            display_name?: string;
            place_id?: number;
            address?: {
              house_number?: string;
              road?: string;
              city?: string;
              town?: string;
              village?: string;
              state?: string;
              postcode?: string;
            };
          }>;
          for (const item of nomData || []) {
            const latNum = Number(item.lat);
            const lngNum = Number(item.lon);
            if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) continue;
            const addr = item.address || {};
            const streetLine = [addr.house_number, addr.road].filter(Boolean).join(' ').trim();
            const bizName = item.name && item.name !== streetLine && item.name !== addr.road ? item.name.trim() : null;
            const cityPart = addr.city || addr.town || addr.village || '';
            const statePart = addr.state || 'OH';
            const zipPart = addr.postcode || detectedZip;
            const formatted =
              bizName && streetLine
                ? `${bizName}, ${streetLine}${cityPart ? `, ${cityPart}` : ''}, ${statePart}${zipPart ? ` ${zipPart}` : ''}`
                : streetLine && cityPart
                  ? `${streetLine}, ${cityPart}, ${statePart}${zipPart ? ` ${zipPart}` : ''}`
                  : item.display_name || q;
            const dist = round2(
              haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, latNum, lngNum)
            );
            pushUnique({
              id: `nom-${item.place_id || `${latNum}-${lngNum}`}`,
              label: bizName || streetLine || formatted,
              formattedAddress: formatted,
              businessName: bizName,
              streetAddress: streetLine || formatted,
              city: cityPart,
              state: statePart,
              postalCode: zipPart || extractZipCode(formatted),
              lat: latNum,
              lng: lngNum,
              distanceFromMansfieldMiles: dist,
              source: 'free_osm_locator',
            });
          }
        }
      } catch {
        // Ignore network errors — local fallback below
      }
    }

    // 4. Local Ohio ZIP centroid match if user typed a ZIP code or street + ZIP and remote returned nothing
    if (suggestions.length === 0 && detectedZip && ZIP_CODE_CENTROIDS[detectedZip]) {
      const zipInfo = ZIP_CODE_CENTROIDS[detectedZip];
      const coords = resolveAddressCoordinates(q);
      const formatted = q.toLowerCase().includes(zipInfo.city.toLowerCase())
        ? q
        : q.replace(detectedZip, '').trim()
          ? `${q.replace(detectedZip, '').trim().replace(/,\s*$/, '')}, ${zipInfo.city}, ${zipInfo.state} ${detectedZip}`
          : `${zipInfo.city}, ${zipInfo.state} ${detectedZip}`;
      const dist = round2(
        haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, coords.lat, coords.lng)
      );
      pushUnique({
        id: `zip-${detectedZip}`,
        label: formatted,
        formattedAddress: formatted,
        businessName: null,
        streetAddress: q,
        city: zipInfo.city,
        state: zipInfo.state,
        postalCode: detectedZip,
        lat: coords.lat,
        lng: coords.lng,
        distanceFromMansfieldMiles: dist,
        source: 'zip_street_locator',
      });
    }

    // Prefer nearby Mansfield/Ohio results first
    suggestions.sort((a, b) => a.distanceFromMansfieldMiles - b.distanceFromMansfieldMiles);
    return res.json({ ok: true, suggestions: suggestions.slice(0, 6) });
  });

  // ---- FREE SERVER-SIDE STREET, BUSINESS & ZIP GEOCODER (Zero Paid API Charges) ----
  // Uses free OpenStreetMap Nominatim + Photon biased to Mansfield/Richland County, Ohio + local ZIP/Street centroid fallback
  app.get('/api/maps/geocode', async (req, res) => {
    const street = typeof req.query.street === 'string' ? req.query.street.trim() : '';
    const zipRaw = typeof req.query.zip === 'string' ? req.query.zip.trim() : '';
    const zip = zipRaw.replace(/[^\d-]/g, '').slice(0, 10);
    const rawAddress = typeof req.query.address === 'string' ? req.query.address.trim() : '';

    const combinedAddress = combineStreetAndZip(rawAddress || street, zip);
    if (!combinedAddress) {
      return res.status(400).json({ error: 'Please enter a street address, business name, or ZIP code to locate.' });
    }

    const effectiveZip = zip.slice(0, 5) || extractZipCode(combinedAddress);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const nomUrl = new URL('https://nominatim.openstreetmap.org/search');
      nomUrl.searchParams.set('q', combinedAddress);
      nomUrl.searchParams.set('format', 'jsonv2');
      nomUrl.searchParams.set('addressdetails', '1');
      nomUrl.searchParams.set('countrycodes', 'us');
      nomUrl.searchParams.set('limit', '1');
      // Bias results toward 30-mile Mansfield, OH 44902 service area
      nomUrl.searchParams.set('viewbox', '-83.10,41.20,-81.90,40.30');

      const nomRes = await fetch(nomUrl.toString(), {
        headers: {
          'User-Agent': '247RidesMansfield/1.0 (dispatch@247rides.local)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (nomRes.ok) {
        const nomData = (await nomRes.json()) as Array<{
          lat?: string;
          lon?: string;
          name?: string;
          display_name?: string;
          place_id?: number;
          address?: {
            house_number?: string;
            road?: string;
            city?: string;
            town?: string;
            village?: string;
            state?: string;
            postcode?: string;
          };
        }>;
        const first = nomData?.[0];
        const latNum = Number(first?.lat);
        const lngNum = Number(first?.lon);
        if (first && Number.isFinite(latNum) && Number.isFinite(lngNum)) {
          const addr = first.address || {};
          const streetLine =
            [addr.house_number, addr.road].filter(Boolean).join(' ').trim() ||
            rawAddress ||
            street;
          const bizName = first.name && first.name !== streetLine && first.name !== addr.road ? first.name.trim() : null;
          const cityPart = addr.city || addr.town || addr.village || '';
          const statePart = addr.state || 'OH';
          const zipPart = addr.postcode || effectiveZip;
          const cleanFormatted =
            bizName && streetLine && cityPart
              ? `${bizName}, ${streetLine}, ${cityPart}, ${statePart}${zipPart ? ` ${zipPart}` : ''}`
              : streetLine && cityPart
                ? `${streetLine}, ${cityPart}, ${statePart}${zipPart ? ` ${zipPart}` : ''}`
                : first.display_name || combinedAddress;
          const dist = round2(
            haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, latNum, lngNum)
          );
          return res.json({
            ok: true,
            formattedAddress: cleanFormatted,
            streetAddress: streetLine || cleanFormatted,
            postalCode: zipPart || extractZipCode(cleanFormatted),
            lat: latNum,
            lng: lngNum,
            placeId: first.place_id ? String(first.place_id) : null,
            source: 'free_osm_locator',
            distanceFromMansfieldMiles: dist,
            isOutOfRange: dist > SERVICE_RADIUS_MILES,
          });
        }
      }
    } catch {
      // Fall through to Photon business lookup
    }

    // Try free Photon POI/Business lookup if Nominatim returned no match
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2800);
      const photonUrl = new URL('https://photon.komoot.io/api/');
      photonUrl.searchParams.set('q', combinedAddress);
      photonUrl.searchParams.set('lat', String(DOWNTOWN_MANSFIELD.lat));
      photonUrl.searchParams.set('lon', String(DOWNTOWN_MANSFIELD.lng));
      photonUrl.searchParams.set('limit', '1');
      photonUrl.searchParams.set('lang', 'en');

      const photonRes = await fetch(photonUrl.toString(), {
        headers: {
          'User-Agent': '247RidesMansfield/1.0 (dispatch@247rides.local)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (photonRes.ok) {
        const data = (await photonRes.json()) as {
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
            properties?: {
              osm_id?: number;
              name?: string;
              housenumber?: string;
              street?: string;
              city?: string;
              locality?: string;
              state?: string;
              postcode?: string;
            };
          }>;
        };
        const feat = data.features?.[0];
        const coords = feat?.geometry?.coordinates;
        if (feat && coords && coords.length >= 2) {
          const lngNum = Number(coords[0]);
          const latNum = Number(coords[1]);
          if (Number.isFinite(latNum) && Number.isFinite(lngNum)) {
            const props = feat.properties || {};
            const streetLine = [props.housenumber, props.street].filter(Boolean).join(' ').trim();
            const bizName = props.name && props.name !== streetLine ? props.name.trim() : null;
            const cityPart = (props.city || props.locality || '').trim();
            const statePart = (props.state || 'OH').trim();
            const zipPart = (props.postcode || effectiveZip || '').trim();
            const cleanFormatted =
              bizName && streetLine
                ? `${bizName}, ${streetLine}${cityPart ? `, ${cityPart}` : ''}, ${statePart}${zipPart ? ` ${zipPart}` : ''}`
                : [streetLine || bizName || combinedAddress, cityPart, [statePart, zipPart].filter(Boolean).join(' ')]
                    .filter(Boolean)
                    .join(', ');
            const dist = round2(
              haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, latNum, lngNum)
            );
            return res.json({
              ok: true,
              formattedAddress: cleanFormatted,
              streetAddress: streetLine || cleanFormatted,
              postalCode: zipPart || extractZipCode(cleanFormatted),
              lat: latNum,
              lng: lngNum,
              placeId: props.osm_id ? String(props.osm_id) : null,
              source: 'free_osm_locator',
              distanceFromMansfieldMiles: dist,
              isOutOfRange: dist > SERVICE_RADIUS_MILES,
            });
          }
        }
      }
    } catch {
      // Fall back seamlessly to local Mansfield/Ohio Street + ZIP Centroid Locator
    }

    // Local Offline / Instant Street + ZIP Centroid Locator ($0, zero external cost)
    const coords = resolveAddressCoordinates(combinedAddress);
    const zipInfo = effectiveZip ? ZIP_CODE_CENTROIDS[effectiveZip] : undefined;
    const baseText = (rawAddress || street).replace(effectiveZip, '').trim().replace(/,\s*$/, '');
    const formatted =
      zipInfo && baseText && !baseText.toLowerCase().includes(zipInfo.city.toLowerCase())
        ? `${baseText}, ${zipInfo.city}, ${zipInfo.state} ${effectiveZip}`
        : combinedAddress;
    const dist = round2(
      haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, coords.lat, coords.lng)
    );
    return res.json({
      ok: true,
      formattedAddress: formatted,
      streetAddress: rawAddress || street || formatted,
      postalCode: effectiveZip,
      lat: coords.lat,
      lng: coords.lng,
      placeId: null,
      source: 'zip_street_locator',
      distanceFromMansfieldMiles: dist,
      isOutOfRange: dist > SERVICE_RADIUS_MILES,
    });
  });

  // ---- FREE SERVER-SIDE REVERSE GEOCODER (Phone GPS Lat/Lng -> Street & ZIP, $0 Charges) ----
  app.get('/api/maps/reverse-geocode', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return res.status(400).json({ error: 'Valid GPS latitude and longitude are required.' });
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const nomUrl = new URL('https://nominatim.openstreetmap.org/reverse');
      nomUrl.searchParams.set('lat', String(lat));
      nomUrl.searchParams.set('lon', String(lng));
      nomUrl.searchParams.set('format', 'jsonv2');
      nomUrl.searchParams.set('addressdetails', '1');

      const nomRes = await fetch(nomUrl.toString(), {
        headers: {
          'User-Agent': '247RidesMansfield/1.0 (dispatch@247rides.local)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (nomRes.ok) {
        const nomData = (await nomRes.json()) as {
          display_name?: string;
          place_id?: number;
          address?: {
            house_number?: string;
            road?: string;
            city?: string;
            town?: string;
            village?: string;
            state?: string;
            postcode?: string;
          };
        };
        const addr = nomData?.address || {};
        const streetLine = [addr.house_number, addr.road].filter(Boolean).join(' ').trim();
        const cityPart = addr.city || addr.town || addr.village || '';
        const statePart = addr.state || 'OH';
        const zipPart = addr.postcode || '';
        const cleanFormatted =
          streetLine && cityPart
            ? `${streetLine}, ${cityPart}, ${statePart}${zipPart ? ` ${zipPart}` : ''}`
            : nomData.display_name || '';

        if (cleanFormatted) {
          const dist = round2(
            haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, lat, lng)
          );
          return res.json({
            ok: true,
            formattedAddress: cleanFormatted,
            streetAddress: streetLine || cleanFormatted,
            postalCode: zipPart || extractZipCode(cleanFormatted),
            lat,
            lng,
            placeId: nomData.place_id ? String(nomData.place_id) : null,
            source: 'free_osm_locator',
            distanceFromMansfieldMiles: dist,
            isOutOfRange: dist > SERVICE_RADIUS_MILES,
          });
        }
      }
    } catch {
      // Fall back cleanly to nearest known Ohio ZIP centroid + precise phone GPS
    }

    // Fallback: match nearest known ZIP area + precise phone GPS coordinates
    let nearestZip = '';
    let nearestCity = '';
    let nearestState = '';
    let bestDist = Infinity;
    for (const [z, info] of Object.entries(ZIP_CODE_CENTROIDS)) {
      const d = haversineMiles(lat, lng, info.lat, info.lng);
      if (d < bestDist) {
        bestDist = d;
        nearestZip = z;
        nearestCity = info.city;
        nearestState = info.state;
      }
    }
    const distFromMansfield = round2(
      haversineMiles(DOWNTOWN_MANSFIELD.lat, DOWNTOWN_MANSFIELD.lng, lat, lng)
    );
    const label =
      bestDist <= 18 && nearestZip
        ? `GPS Location near ${nearestCity}, ${nearestState} ${nearestZip} (${lat.toFixed(5)}, ${lng.toFixed(5)})`
        : `GPS Location (${lat.toFixed(5)}, ${lng.toFixed(5)})`;

    return res.json({
      ok: true,
      formattedAddress: label,
      streetAddress: label,
      postalCode: bestDist <= 18 ? nearestZip : '',
      lat,
      lng,
      placeId: null,
      source: 'phone_gps',
      distanceFromMansfieldMiles: distFromMansfield,
      isOutOfRange: distFromMansfield > SERVICE_RADIUS_MILES,
    });
  });

  // ---- DRIVER DEFAULT MAPPING APP (Req 38) ----
  app.patch('/api/drivers/:id/nav-app', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const { defaultNavApp } = req.body || {};
    if (!['google_maps', 'apple_maps', 'waze'].includes(defaultNavApp)) {
      return res.status(400).json({ error: 'Invalid navigation app.' });
    }
    db.prepare('UPDATE drivers SET defaultNavApp = ? WHERE userId = ?').run(defaultNavApp, id);
    broadcastUpdate('driver:updated');
    res.json({ ok: true });
  });

  // ---- DRIVER COMPLIANCE DOCUMENTS UPLOAD (Submitted for Admin Onboarding Verification; Never Self-Unlocks Expired Lock) ----
  app.post('/api/drivers/:id/documents', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const { docType, fileName, expiryDate } = req.body || {};
    if (!['license', 'insurance', 'registration'].includes(docType) || !fileName || !expiryDate) {
      return res.status(400).json({ error: 'Document type, file name, and expiry date required.' });
    }
    const daysLeft = computeDaysUntilIsoDate(String(expiryDate));
    if (daysLeft === null) {
      return res.status(400).json({ error: 'Please provide a valid expiration date (YYYY-MM-DD).' });
    }

    // Only an Admin verifying the document in the Onboarding Portal can verify & update expiration dates to clear an expired lock.
    const nextStatus = daysLeft <= 0 ? 'expired' : 'pending';

    if (docType === 'license') {
      db.prepare('UPDATE drivers SET licenseDocStatus = ?, licenseFileName = ? WHERE userId = ?').run(
        nextStatus,
        String(fileName).trim(),
        id
      );
    } else if (docType === 'insurance') {
      db.prepare('UPDATE drivers SET insuranceDocStatus = ?, insuranceFileName = ? WHERE userId = ?').run(
        nextStatus,
        String(fileName).trim(),
        id
      );
    } else {
      db.prepare('UPDATE drivers SET registrationDocStatus = ?, registrationFileName = ? WHERE userId = ?').run(
        nextStatus,
        String(fileName).trim(),
        id
      );
    }

    evaluateAndEnforceDriverDocuments(id);
    broadcastUpdate('driver:docs_updated');
    res.json({
      ok: true,
      status: nextStatus,
      message: 'Document reference submitted. An Admin must verify the document in person and update the Onboarding Portal.',
    });
  });

  // ---- SUPERVISOR CHAT ROUTING HELPERS (Jack Hardy & Mandi Bonnette — Concurrent Per-Supervisor Routing, Masked as "Supervisor Chat") ----
  function getSupervisorChatAvailability(): {
    onlineSupervisors: Array<{ id: string; name: string; phone: string }>;
    busyAdminIds: Set<string>;
    availableSupervisors: Array<{ id: string; name: string; phone: string }>;
  } {
    const onlineSupervisors = db
      .prepare(
        "SELECT id, name, phone FROM users WHERE role IN ('admin', 'co_admin') AND adminOnline = 1 ORDER BY CASE WHEN id = 'admin-2' THEN 0 ELSE 1 END"
      )
      .all() as Array<{ id: string; name: string; phone: string }>;
    // Only non-driver active chats count toward the 1-rider-chat-per-Supervisor capacity;
    // driver advice chats can ALWAYS be accepted anytime without blocking rider slots!
    const activeRows = db
      .prepare(
        "SELECT assignedAdminId FROM chat_sessions WHERE status = 'active' AND assignedAdminId IS NOT NULL AND customerRole != 'driver'"
      )
      .all() as Array<{ assignedAdminId: string }>;
    const busyAdminIds = new Set(activeRows.map((r) => String(r.assignedAdminId)));
    const availableSupervisors = onlineSupervisors.filter((s) => !busyAdminIds.has(s.id));
    return { onlineSupervisors, busyAdminIds, availableSupervisors };
  }

  function promoteQueuedChatsForAvailableSupervisors(nowIso: string): number {
    const { onlineSupervisors, availableSupervisors } = getSupervisorChatAvailability();
    let promoted = 0;

    // 1. Driver chats ALWAYS dispatch immediately as 'ringing' whenever ANY Supervisor is online so they can be accepted anytime for ASAP advice
    if (onlineSupervisors.length > 0) {
      const queuedDrivers = db
        .prepare(
          "SELECT threadKey FROM chat_sessions WHERE status = 'queued' AND customerRole = 'driver' ORDER BY queuedAt ASC"
        )
        .all() as Array<{ threadKey: string }>;
      const routedDriverPhone =
        availableSupervisors.length === 1
          ? availableSupervisors[0].phone
          : onlineSupervisors.length === 1
            ? onlineSupervisors[0].phone
            : null;
      for (const drv of queuedDrivers) {
        db.prepare(`
          UPDATE chat_sessions
          SET status = 'ringing',
              linkedAdminPhone = ?,
              updatedAt = ?
          WHERE threadKey = ?
        `).run(routedDriverPhone, nowIso, drv.threadKey);
        promoted += 1;
      }
    }

    if (availableSupervisors.length === 0) return promoted;

    // 2. Promote queued rider/customer chats up to available Supervisors' free rider slots
    const currentRingingRow = db
      .prepare(
        "SELECT COUNT(*) as cnt FROM chat_sessions WHERE status = 'ringing' AND customerRole != 'driver'"
      )
      .get() as { cnt: number };
    let ringingCount = Number(currentRingingRow?.cnt || 0);

    while (ringingCount < availableSupervisors.length) {
      const nextQueued = db
        .prepare(
          "SELECT threadKey FROM chat_sessions WHERE status = 'queued' AND customerRole != 'driver' ORDER BY queuedAt ASC LIMIT 1"
        )
        .get() as { threadKey: string } | undefined;
      if (!nextQueued) break;

      // When 1 Supervisor is currently available, route directly to their phone line (masked to customer as "Supervisor Chat")
      const routedPhone =
        availableSupervisors.length === 1 ? availableSupervisors[0].phone : null;
      db.prepare(`
        UPDATE chat_sessions
        SET status = 'ringing',
            linkedAdminPhone = ?,
            updatedAt = ?
        WHERE threadKey = ?
      `).run(routedPhone, nowIso, nextQueued.threadKey);
      ringingCount += 1;
      promoted += 1;
    }

    return promoted;
  }

  // ---- SUPERVISOR LIVE CHAT (Dual-Supervisor Available Routing, Masked as "Supervisor Chat") ----
  app.post('/api/chat', (req, res) => {
    const { threadKey, senderId, senderName, senderRole, rideId, message } = req.body || {};
    if (!threadKey || !senderId || !message || !String(message).trim()) {
      return res.status(400).json({ error: 'Message content is required.' });
    }

    const cleanThreadKey = String(threadKey).trim();
    const cleanMsg = String(message).trim();
    const nowIso = new Date().toISOString();
    const isAdminSender = senderRole === 'admin' || senderRole === 'co_admin';

    let relayPhone = HIDDEN_ADMIN_CHAT_RELAY;

    if (isAdminSender) {
      const admin = requireSupervisorChatSession(req, res);
      if (!admin) return;

      const existing = db
        .prepare('SELECT * FROM chat_sessions WHERE threadKey = ?')
        .get(cleanThreadKey) as Record<string, unknown> | undefined;
      const isDriverThread = String(existing?.customerRole || '') === 'driver';

      // Enforce 1 active rider/customer chat per Supervisor; DRIVER chats can ALWAYS be accepted & answered anytime for ASAP advice!
      if (!isDriverThread) {
        const myOtherActive = db
          .prepare(
            "SELECT threadKey, customerName FROM chat_sessions WHERE status = 'active' AND assignedAdminId = ? AND customerRole != 'driver' AND threadKey != ?"
          )
          .get(admin.id, cleanThreadKey) as { threadKey: string; customerName: string } | undefined;
        if (myOtherActive) {
          return res.status(409).json({
            error: `You already have an active Supervisor Chat with ${myOtherActive.customerName}. Close or re-queue that chat first.`,
          });
        }
      }

      if (
        existing &&
        String(existing.status) === 'active' &&
        existing.assignedAdminId &&
        String(existing.assignedAdminId) !== admin.id
      ) {
        return res.status(409).json({
          error: `This Supervisor Chat is currently active with ${String(existing.assignedAdminName || 'the other Supervisor')}.`,
        });
      }

      relayPhone = admin.phone || HIDDEN_ADMIN_CHAT_RELAY;

      // Ensure session is active & routed through this Supervisor's phone line (masked to customer as "Supervisor Chat")
      if (existing) {
        db.prepare(`
          UPDATE chat_sessions
          SET status = 'active',
              assignedAdminId = ?,
              assignedAdminName = ?,
              linkedAdminPhone = ?,
              lastMessage = ?,
              acceptedAt = COALESCE(acceptedAt, ?),
              updatedAt = ?
          WHERE threadKey = ?
        `).run(admin.id, admin.name, relayPhone, cleanMsg, nowIso, nowIso, cleanThreadKey);
      } else {
        db.prepare(`
          INSERT INTO chat_sessions (
            threadKey, customerId, customerName, customerRole, rideId, lastMessage,
            status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
          ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)
        `).run(
          cleanThreadKey,
          cleanThreadKey,
          cleanThreadKey,
          'rider',
          rideId ? String(rideId) : null,
          cleanMsg,
          admin.id,
          admin.name,
          relayPhone,
          nowIso,
          nowIso,
          nowIso
        );
      }
    } else {
      // Customer (rider or driver) sending a Supervisor Chat message
      const isDriverSender = String(senderRole || '') === 'driver';
      const existing = db
        .prepare('SELECT * FROM chat_sessions WHERE threadKey = ?')
        .get(cleanThreadKey) as Record<string, unknown> | undefined;

      if (existing && String(existing.status) === 'active') {
        relayPhone = String(existing.linkedAdminPhone || HIDDEN_ADMIN_CHAT_RELAY);
        db.prepare(`
          UPDATE chat_sessions
          SET lastMessage = ?, rideId = COALESCE(?, rideId), updatedAt = ?
          WHERE threadKey = ?
        `).run(cleanMsg, rideId ? String(rideId) : null, nowIso, cleanThreadKey);
      } else {
        // Route immediately to any available online Supervisor (Jack or Mandi).
        // Driver questions/concerns ALWAYS ring immediately whenever ANY Supervisor is online so they can be accepted anytime for ASAP advice!
        const { onlineSupervisors, availableSupervisors } = getSupervisorChatAvailability();
        const otherRingingRow = db
          .prepare(
            "SELECT COUNT(*) as cnt FROM chat_sessions WHERE status = 'ringing' AND customerRole != 'driver' AND threadKey != ?"
          )
          .get(cleanThreadKey) as { cnt: number };
        const otherRingingCount = Number(otherRingingRow?.cnt || 0);

        const canRingNow = isDriverSender
          ? onlineSupervisors.length > 0
          : availableSupervisors.length > 0 &&
            (String(existing?.status || '') === 'ringing' ||
              otherRingingCount < availableSupervisors.length);

        const nextStatus: ChatSessionStatus = canRingNow ? 'ringing' : 'queued';
        // When exactly 1 Supervisor is available, route directly to their phone (masked as "Supervisor Chat")
        const routedAdminPhone = canRingNow
          ? availableSupervisors.length === 1
            ? availableSupervisors[0].phone
            : isDriverSender && onlineSupervisors.length === 1
              ? onlineSupervisors[0].phone
              : null
          : null;
        if (routedAdminPhone) {
          relayPhone = routedAdminPhone;
        }

        if (existing) {
          db.prepare(`
            UPDATE chat_sessions
            SET customerName = ?,
                customerRole = ?,
                rideId = COALESCE(?, rideId),
                lastMessage = ?,
                status = ?,
                assignedAdminId = NULL,
                assignedAdminName = NULL,
                linkedAdminPhone = ?,
                queuedAt = CASE WHEN status = 'closed' THEN ? ELSE queuedAt END,
                acceptedAt = NULL,
                updatedAt = ?
            WHERE threadKey = ?
          `).run(
            String(senderName || 'Customer'),
            String(senderRole || 'rider'),
            rideId ? String(rideId) : null,
            cleanMsg,
            nextStatus,
            routedAdminPhone,
            nowIso,
            nowIso,
            cleanThreadKey
          );
        } else {
          db.prepare(`
            INSERT INTO chat_sessions (
              threadKey, customerId, customerName, customerRole, rideId, lastMessage,
              status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?)
          `).run(
            cleanThreadKey,
            String(senderId),
            String(senderName || 'Customer'),
            String(senderRole || 'rider'),
            rideId ? String(rideId) : null,
            cleanMsg,
            nextStatus,
            routedAdminPhone,
            nowIso,
            nowIso
          );
        }
      }
    }

    db.prepare(`
      INSERT INTO chat_messages (
        id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      makeId('chat'),
      cleanThreadKey,
      String(senderId),
      String(senderName || 'User'),
      String(senderRole || 'rider'),
      rideId ? String(rideId) : null,
      cleanMsg,
      relayPhone,
      nowIso
    );

    broadcastUpdate('chat:message');
    res.json({ ok: true });
  });

  // =========================================================================
  // ADMIN & CO-ADMIN ENDPOINTS (Strictly validated for admin / co_admin ONLY!)
  // =========================================================================

  // Toggle Supervisor Online Status for Supervisor Chat Routing (Jack Hardy & Mandi Bonnette ONLY)
  app.post('/api/admin/online-status', (req, res) => {
    const { isOnline } = req.body || {};
    const admin = requireSupervisorChatSession(req, res);
    if (!admin) return;

    const online = Boolean(isOnline);
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE users SET adminOnline = ? WHERE id = ?').run(online ? 1 : 0, admin.id);

    if (!online) {
      // If this Supervisor logs off while holding an active chat, release it so the other available Supervisor receives it (or queue it)
      db.prepare(`
        UPDATE chat_sessions
        SET status = 'queued',
            assignedAdminId = NULL,
            assignedAdminName = NULL,
            linkedAdminPhone = NULL,
            acceptedAt = NULL,
            updatedAt = ?
        WHERE status = 'active' AND assignedAdminId = ?
      `).run(nowIso, admin.id);
    }

    // Whenever a Supervisor becomes available (goes online or frees a slot), immediately route queued chats to the available Supervisor's masked line!
    promoteQueuedChatsForAvailableSupervisors(nowIso);

    broadcastUpdate('admin:online_status');
    res.json({ ok: true, isOnline: online });
  });

  // Accept Incoming or Queued Supervisor Chat (Jack Hardy & Mandi Bonnette ONLY — 1 Active Chat Per Supervisor)
  app.post('/api/admin/chat-sessions/:threadKey/accept', (req, res) => {
    const { threadKey } = req.params;
    const admin = requireSupervisorChatSession(req, res);
    if (!admin) return;

    const adminRow = db
      .prepare('SELECT adminOnline, phone FROM users WHERE id = ?')
      .get(admin.id) as { adminOnline: number; phone: string } | undefined;
    if (!adminRow || Number(adminRow.adminOnline) !== 1) {
      return res.status(400).json({
        error: `${admin.name} must be logged in as Online Supervisor to accept Supervisor Chats.`,
      });
    }

    const nowIso = new Date().toISOString();
    const acceptTx = db.transaction(() => {
      const target = db
        .prepare('SELECT * FROM chat_sessions WHERE threadKey = ?')
        .get(threadKey) as Record<string, unknown> | undefined;
      if (!target) {
        return { notFound: 'Chat session not found.' };
      }

      const isDriverChat = String(target.customerRole || '') === 'driver';

      // Driver chats can be accepted ANYTIME to lend advice ASAP (even while assisting a rider!).
      // For rider/customer chats, enforce 1 active rider chat per Supervisor.
      if (!isDriverChat) {
        const myExistingActive = db
          .prepare(
            "SELECT threadKey, customerName FROM chat_sessions WHERE status = 'active' AND assignedAdminId = ? AND customerRole != 'driver' AND threadKey != ?"
          )
          .get(admin.id, threadKey) as { threadKey: string; customerName: string } | undefined;
        if (myExistingActive) {
          return {
            conflict: `You already have an active Supervisor Chat with ${myExistingActive.customerName}. Close or re-queue your current chat first.`,
          };
        }
      }

      if (
        String(target.status) === 'active' &&
        target.assignedAdminId &&
        String(target.assignedAdminId) !== admin.id
      ) {
        return {
          conflict: `This chat was already accepted by ${String(target.assignedAdminName || 'the other Supervisor')}.`,
        };
      }

      db.prepare(`
        UPDATE chat_sessions
        SET status = 'active',
            assignedAdminId = ?,
            assignedAdminName = ?,
            linkedAdminPhone = ?,
            acceptedAt = ?,
            updatedAt = ?
        WHERE threadKey = ?
      `).run(admin.id, admin.name, adminRow.phone || admin.phone, nowIso, nowIso, threadKey);

      // If the other Supervisor is online & available and another chat is waiting, route it to them right away!
      promoteQueuedChatsForAvailableSupervisors(nowIso);

      return { ok: true, linkedPhone: adminRow.phone || admin.phone };
    });

    const outcome = acceptTx();
    if ('conflict' in outcome) {
      return res.status(409).json({ error: outcome.conflict });
    }
    if ('notFound' in outcome) {
      return res.status(404).json({ error: outcome.notFound });
    }

    broadcastUpdate('chat:accepted');
    res.json({ ok: true, threadKey, assignedAdminName: admin.name });
  });

  // Place Incoming or Active Supervisor Chat Back in Queue (Jack Hardy & Mandi Bonnette ONLY)
  app.post('/api/admin/chat-sessions/:threadKey/requeue', (req, res) => {
    const { threadKey } = req.params;
    const admin = requireSupervisorChatSession(req, res);
    if (!admin) return;

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(`
        UPDATE chat_sessions
        SET status = 'queued',
            assignedAdminId = NULL,
            assignedAdminName = NULL,
            linkedAdminPhone = NULL,
            acceptedAt = NULL,
            updatedAt = ?
        WHERE threadKey = ?
      `)
      .run(nowIso, threadKey);

    if (result.changes === 0) {
      return res.status(404).json({ error: 'Chat session not found.' });
    }

    // If another queued chat exists (different from the one just re-queued), promote it to the now-available Supervisor!
    const { availableSupervisors } = getSupervisorChatAvailability();
    if (availableSupervisors.length > 0) {
      const nextOther = db
        .prepare(
          "SELECT threadKey FROM chat_sessions WHERE status = 'queued' AND threadKey != ? ORDER BY queuedAt ASC LIMIT 1"
        )
        .get(threadKey) as { threadKey: string } | undefined;
      if (nextOther) {
        const routedPhone =
          availableSupervisors.length === 1 ? availableSupervisors[0].phone : null;
        db.prepare(
          "UPDATE chat_sessions SET status = 'ringing', linkedAdminPhone = ?, updatedAt = ? WHERE threadKey = ?"
        ).run(routedPhone, nowIso, nextOther.threadKey);
      }
    }

    broadcastUpdate('chat:requeued');
    res.json({ ok: true });
  });

  // End & Close Active Supervisor Chat (Jack Hardy & Mandi Bonnette ONLY)
  app.post('/api/admin/chat-sessions/:threadKey/close', (req, res) => {
    const { threadKey } = req.params;
    const admin = requireSupervisorChatSession(req, res);
    if (!admin) return;

    const nowIso = new Date().toISOString();
    const closeTx = db.transaction(() => {
      db.prepare(`
        UPDATE chat_sessions
        SET status = 'closed',
            updatedAt = ?
        WHERE threadKey = ?
      `).run(nowIso, threadKey);

      // As soon as this Supervisor becomes available, route the oldest queued chat straight to their masked line!
      promoteQueuedChatsForAvailableSupervisors(nowIso);
    });

    closeTx();
    broadcastUpdate('chat:closed');
    res.json({ ok: true });
  });

  // Toggle Admin / Co-Admin ALSO Online as Driver (Req 24, 31, 41)
  app.post('/api/admin/toggle-driver-mode', (req, res) => {
    const { enabled } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const active = Boolean(enabled);
    db.prepare('UPDATE users SET isAlsoDriver = ? WHERE id = ?').run(active ? 1 : 0, admin.id);
    if (active) {
      const nextPos = getNextQueuePosition();
      db.prepare(
        "UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?"
      ).run(nextPos, admin.id);
    } else {
      db.prepare(
        "UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?"
      ).run(admin.id);
    }
    normalizeQueueOrdering();
    logAdminActivity({
      admin,
      category: 'queue_override',
      action: active ? 'Admin Driver Mode Enabled' : 'Admin Driver Mode Disabled',
      targetType: 'driver',
      targetId: admin.id,
      targetName: admin.name,
      summary: active
        ? `${admin.name} went online as an active driver in the Mansfield dispatch queue.`
        : `${admin.name} switched off Driver Mode (remained active in Admin Portal).`,
      metadata: { isAlsoDriver: active },
    });
    broadcastUpdate('admin:driver_mode');
    res.json({ ok: true, isAlsoDriver: active });
  });

  // Approve / Decline Flagged Guest Ride via Admin Live Chat (Mandatory Keyed-In Reason)
  app.post('/api/admin/rides/:id/guest-decision', (req, res) => {
    const { id } = req.params;
    const { approve, reason } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (!cleanReason) {
      return res.status(400).json({
        error: 'A reason must be keyed in before approving or declining a Guest Checkout ride.',
      });
    }

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Guest ride not found.' });

    const nowIso = new Date().toISOString();
    const decisionNote = `${approve ? 'APPROVED' : 'DECLINED'} by ${admin.name}: ${cleanReason}`;

    if (approve) {
      db.prepare(
        "UPDATE rides SET guestAdminApproved = 1, status = 'requested', adminAdjustedNote = ? WHERE id = ?"
      ).run(decisionNote, id);
    } else {
      db.prepare(
        "UPDATE rides SET guestAdminApproved = 0, status = 'cancelled_driver', cancelReason = 'admin_cancelled', cancelledBy = 'admin', adminAdjustedNote = ?, completedAt = ? WHERE id = ?"
      ).run(decisionNote, nowIso, id);
    }

    // Deliver the Admin's Approve/Decline decision + keyed-in reason straight to the guest's Live Chat thread
    const existingSession = db
      .prepare('SELECT threadKey, status FROM chat_sessions WHERE rideId = ? OR threadKey = ? LIMIT 1')
      .get(id, `guest-${id}`) as { threadKey: string; status: string } | undefined;
    const targetThreadKey = existingSession?.threadKey || `guest-${id}`;
    const chatDecisionMsg = approve
      ? `✅ GUEST RIDE APPROVED — Reason: ${cleanReason}. Your ride is now dispatched to available drivers!`
      : `❌ GUEST RIDE DECLINED — Reason: ${cleanReason}`;

    db.prepare(`
      INSERT INTO chat_messages (
        id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      makeId('msg'),
      targetThreadKey,
      admin.id,
      `${admin.name} (${admin.adminTitle || 'Admin'})`,
      admin.role,
      id,
      chatDecisionMsg,
      admin.phone || HIDDEN_ADMIN_CHAT_RELAY,
      nowIso
    );

    if (existingSession) {
      db.prepare(`
        UPDATE chat_sessions
        SET lastMessage = ?,
            assignedAdminId = COALESCE(assignedAdminId, ?),
            assignedAdminName = COALESCE(assignedAdminName, ?),
            status = CASE WHEN status IN ('ringing', 'queued') THEN 'closed' ELSE status END,
            updatedAt = ?
        WHERE threadKey = ?
      `).run(chatDecisionMsg, admin.id, admin.name, nowIso, targetThreadKey);
    }

    logAdminActivity({
      admin,
      category: 'guest_approval',
      action: approve ? 'Guest Ride Approved' : 'Guest Ride Declined',
      targetType: 'ride',
      targetId: id,
      targetName: `${String(rideRow.riderName || 'Guest Rider')} (${id})`,
      summary: approve
        ? `Approved one-time Guest Checkout ride (${String(rideRow.pickupAddress || '')} -> ${String(rideRow.dropoffAddress || '')}) and dispatched to drivers.`
        : `Declined one-time Guest Checkout ride (${String(rideRow.pickupAddress || '')} -> ${String(rideRow.dropoffAddress || '')}).`,
      reason: cleanReason,
      metadata: {
        approved: Boolean(approve),
        quotedTotal: round2(Number(rideRow.totalFare || 0)),
      },
    });

    broadcastUpdate('ride:guest_decision');
    res.json({ ok: true, approved: Boolean(approve), reason: cleanReason, threadKey: targetThreadKey });
  });

  // Admin Refund (Full or Partial — records refund ledger entry and credits customer balance)
  app.post('/api/admin/rides/:id/refund', async (req, res) => {
    const { id } = req.params;
    const { amount, reason } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });

    const isMainAdmin = admin.role === 'admin' && admin.id !== 'admin-1';
    const rideCreatedMs = Date.parse(String(rideRow.createdAt || ''));
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
    if (Number.isFinite(rideCreatedMs) && Date.now() - rideCreatedMs > ninetyDaysMs && !isMainAdmin) {
      return res.status(403).json({
        error:
          'Main Admin Only: Transactions older than 90 days are archived on the backend and can only be researched or refunded by the Main Admin.',
      });
    }

    const refundAmt = round2(Math.max(0, Number(amount || 0)));
    if (refundAmt <= 0) {
      return res.status(400).json({ error: 'Refund amount must be greater than $0.00.' });
    }

    const nowIso = new Date().toISOString();
    const cleanReason = String(reason || 'Admin Instant Refund').trim();

    const refundReceiptNumber = nextUniqueReceiptNumber(
      rideRow.driverId ? String(rideRow.driverId) : null,
      null,
      '247RIDES'
    );

    let stripeRefundId: string | null = null;
    const stripe = getStripeClient();
    const rideIntentId = rideRow.stripePaymentIntentId ? String(rideRow.stripePaymentIntentId) : null;
    if (stripe && rideIntentId) {
      try {
        const stripeRefund = await stripe.refunds.create({
          payment_intent: rideIntentId,
          amount: Math.round(refundAmt * 100),
          reason: 'requested_by_customer',
          metadata: {
            rideId: id,
            approvedBy: admin.name,
            refundReceiptNumber,
          },
        });
        stripeRefundId = stripeRefund.id;
      } catch (err) {
        return res.status(502).json({
          error: `Stripe refund failed: ${err instanceof Error ? err.message : 'Unable to refund via Stripe'}`,
        });
      }
    }

    const note = `${cleanReason} [Receipt ${refundReceiptNumber}]${stripeRefundId ? ` [Stripe ${stripeRefundId}]` : ''} — Approved & Recorded by ${admin.name}`;
    db.prepare(`
      UPDATE rides
      SET refundAmount = ?,
          refundReason = ?,
          refundStatus = 'approved_sent',
          refundApprovedBy = ?,
          refundIssuedAt = ?,
          refundReceiptNumber = ?,
          stripeRefundId = COALESCE(?, stripeRefundId)
      WHERE id = ?
    `).run(refundAmt, note, admin.name, nowIso, refundReceiptNumber, stripeRefundId, id);

    // Immediately credit the customer's unpaid balance (if any) and unblock account/address if cleared right away
    const riderIdStr = rideRow.riderId ? String(rideRow.riderId) : null;
    if (riderIdStr && !Boolean(rideRow.isGuest)) {
      const riderUser = db
        .prepare('SELECT id, unpaidBalance, isBanned FROM users WHERE id = ?')
        .get(riderIdStr) as { id: string; unpaidBalance: number; isBanned: number } | undefined;
      if (riderUser && Number(riderUser.unpaidBalance || 0) > 0) {
        const nextBalance = round2(Math.max(0, Number(riderUser.unpaidBalance) - refundAmt));
        if (nextBalance === 0 && !Boolean(riderUser.isBanned)) {
          db.prepare('UPDATE users SET unpaidBalance = 0, isBlocked = 0 WHERE id = ?').run(riderIdStr);
          db.prepare(
            'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ? WHERE riderId = ? AND clearedAt IS NULL AND isBannedCustomer = 0'
          ).run(nowIso, admin.id, riderIdStr);
        } else {
          db.prepare('UPDATE users SET unpaidBalance = ? WHERE id = ?').run(nextBalance, riderIdStr);
        }
      }
    }

    logAdminActivity({
      admin,
      category: 'refund_billing',
      action: 'Refund Approved & Recorded for Customer',
      targetType: 'ride',
      targetId: id,
      targetName: `${String(rideRow.riderName || 'Rider')} (${id})`,
      summary: `Approved & recorded $${refundAmt.toFixed(2)} refund to ${String(rideRow.riderName || 'customer')} [Receipt ${refundReceiptNumber}] on ride ${id} (original total $${round2(Number(rideRow.totalFare || 0)).toFixed(2)}).`,
      reason: cleanReason,
      metadata: {
        refundAmount: refundAmt,
        refundStatus: 'approved_sent',
        refundApprovedBy: admin.name,
        refundIssuedAt: nowIso,
        refundReceiptNumber,
        originalFare: round2(Number(rideRow.totalFare || 0)),
        sentToCustomerImmediately: true,
      },
    });

    // Keep backend archive synchronized if refunding a >90-day archived ride
    db.prepare(`
      UPDATE archived_transactions
      SET refundedAmount = ?,
          refundStatus = 'approved_sent',
          refundApprovedBy = ?,
          refundReceiptNumber = ?
      WHERE rideId = ? AND type = 'ride_payment'
    `).run(refundAmt, admin.name, refundReceiptNumber, id);

    broadcastUpdate('ride:refunded');
    res.json({
      ok: true,
      refundAmount: refundAmt,
      refundStatus: 'approved_sent',
      refundApprovedBy: admin.name,
      refundIssuedAt: nowIso,
      refundReceiptNumber,
      sentToCustomerImmediately: true,
    });
  });

  // ---- ADMIN TRANSACTION HISTORY (90-Day History for Both Admins; 12-Month Archive for Main Admin ONLY) ----
  app.get('/api/admin/transactions', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const isMainAdmin = admin.role === 'admin' && admin.id !== 'admin-1';
    const rawRange = String(req.query.range || '90d').trim().toLowerCase();
    if (rawRange !== '90d' && rawRange !== '12m') {
      return res.status(400).json({ error: "Invalid range parameter. Expected '90d' or '12m'." });
    }
    const range: AdminTransactionRange = rawRange;

    if (range === '12m' && !isMainAdmin) {
      return res.status(403).json({
        error:
          'Main Admin Only: Transactions older than 90 days are stored on the backend archive and can only be accessed by the Main Admin.',
      });
    }

    const typeFilterRaw = String(req.query.type || 'all').trim().toLowerCase();
    const allowedTypes = new Set(['all', 'ride_payment', 'refund', 'driver_payout']);
    if (!allowedTypes.has(typeFilterRaw)) {
      return res.status(400).json({ error: 'Invalid transaction type filter.' });
    }

    const searchQuery = String(req.query.q || '').trim().toLowerCase().slice(0, 120);
    const nowMs = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const cutoff90Ms = nowMs - 90 * DAY_MS;
    const cutoff90Iso = new Date(cutoff90Ms).toISOString();
    const retentionDays = range === '12m' ? 365 : 90;
    const cutoffMs = nowMs - retentionDays * DAY_MS;
    const cutoffIso = new Date(cutoffMs).toISOString();

    // Map driver license plates for fast lookup
    const driverRows = db
      .prepare('SELECT userId, licensePlate FROM drivers')
      .all() as Array<{ userId: string; licensePlate: string | null }>;
    const plateByDriverId = new Map<string, string>();
    for (const d of driverRows) {
      if (d.licensePlate) plateByDriverId.set(String(d.userId), String(d.licensePlate));
    }

    // Helper to archive any >90-day ride / refund / settlement records into backend archived_transactions table
    const upsertArchiveStmt = db.prepare(`
      INSERT INTO archived_transactions (
        id, transactionNumber, paymentTxnId, referenceId, rideId, type, occurredAt, businessDate,
        paymentMethod, amount, refundedAmount, status, riderId, riderName, driverId, driverName,
        licensePlate, routeSummary, notes, refundStatus, refundApprovedBy, refundReceiptNumber, archivedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        transactionNumber = excluded.transactionNumber,
        paymentTxnId = excluded.paymentTxnId,
        amount = excluded.amount,
        refundedAmount = excluded.refundedAmount,
        status = excluded.status,
        refundStatus = excluded.refundStatus,
        refundApprovedBy = excluded.refundApprovedBy,
        refundReceiptNumber = excluded.refundReceiptNumber,
        notes = excluded.notes
    `);

    const syncOldRides = db
      .prepare('SELECT * FROM rides WHERE createdAt < ?')
      .all(cutoff90Iso) as Record<string, unknown>[];
    const syncOldSettlements = db
      .prepare('SELECT * FROM settlements WHERE createdAt < ?')
      .all(cutoff90Iso) as Record<string, unknown>[];

    const nowIso = new Date(nowMs).toISOString();
    const syncArchiveTx = db.transaction(() => {
      for (const r of syncOldRides) {
        const rideIdStr = String(r.id);
        const driverIdStr = r.driverId ? String(r.driverId) : null;
        const plate = driverIdStr ? plateByDriverId.get(driverIdStr) || null : null;
        const chargeAmount =
          String(r.status).startsWith('cancelled_') && Number(r.cancelFee || 0) > 0
            ? round2(Number(r.cancelFee || 0))
            : round2(Number(r.totalFare || 0));
        const paymentTxnId: string | null = r.stripePaymentIntentId
          ? String(r.stripePaymentIntentId)
          : null;
        const txnNumber =
          (r.receiptNumber && String(r.receiptNumber)) || rideIdStr;
        const route = `${String(r.pickupAddress || '')} -> ${String(r.dropoffAddress || '')}`;

        upsertArchiveStmt.run(
          `txn-ride-${rideIdStr}`,
          txnNumber,
          paymentTxnId,
          rideIdStr,
          rideIdStr,
          'ride_payment',
          String(r.createdAt),
          String(r.businessDate || String(r.createdAt).slice(0, 10)),
          String(r.paymentMethod || 'card'),
          chargeAmount,
          round2(Number(r.refundAmount || 0)),
          String(r.status || 'completed'),
          r.riderId ? String(r.riderId) : null,
          r.riderName ? String(r.riderName) : null,
          driverIdStr,
          r.driverName ? String(r.driverName) : null,
          plate,
          route,
          r.adminAdjustedNote ? String(r.adminAdjustedNote) : null,
          r.refundStatus ? String(r.refundStatus) : Number(r.refundAmount || 0) > 0 ? 'approved_sent' : 'none',
          r.refundApprovedBy ? String(r.refundApprovedBy) : null,
          r.refundReceiptNumber ? String(r.refundReceiptNumber) : null,
          nowIso
        );

        if (Number(r.refundAmount || 0) > 0) {
          const refOccurred = r.refundIssuedAt ? String(r.refundIssuedAt) : String(r.createdAt);
          const refTxnNum =
            (r.refundReceiptNumber && String(r.refundReceiptNumber)) ||
            `REF-${rideIdStr}`;
          upsertArchiveStmt.run(
            `txn-refund-${rideIdStr}`,
            refTxnNum,
            r.stripeRefundId ? String(r.stripeRefundId) : null,
            rideIdStr,
            rideIdStr,
            'refund',
            refOccurred,
            String(r.businessDate || refOccurred.slice(0, 10)),
            String(r.paymentMethod || 'card'),
            round2(Number(r.refundAmount || 0)),
            round2(Number(r.refundAmount || 0)),
            'approved_sent',
            r.riderId ? String(r.riderId) : null,
            r.riderName ? String(r.riderName) : null,
            driverIdStr,
            r.driverName ? String(r.driverName) : null,
            plate,
            route,
            r.refundReason ? String(r.refundReason) : null,
            'approved_sent',
            r.refundApprovedBy ? String(r.refundApprovedBy) : null,
            r.refundReceiptNumber ? String(r.refundReceiptNumber) : null,
            nowIso
          );
        }
      }

      for (const s of syncOldSettlements) {
        const sId = String(s.id);
        const driverIdStr = String(s.driverId);
        const plate = plateByDriverId.get(driverIdStr) || null;
        const occurred = s.markedPaidAt ? String(s.markedPaidAt) : String(s.createdAt);
        const txnNumber =
          (s.receiptNumber && String(s.receiptNumber)) ||
          sId;
        upsertArchiveStmt.run(
          `txn-settlement-${sId}`,
          txnNumber,
          s.stripeTransferId ? String(s.stripeTransferId) : null,
          sId,
          null,
          'driver_payout',
          occurred,
          String(s.businessDate || occurred.slice(0, 10)),
          s.payoutMethod === 'cash_pickup' ||
          s.payoutMethod === 'cash_paid_to_admin' ||
          s.payoutMethod === 'stripe_connect'
            ? String(s.payoutMethod)
            : 'direct_settlement',
          round2(Math.abs(Number(s.netAmount || 0))),
          0,
          String(s.status || 'paid'),
          null,
          null,
          driverIdStr,
          s.driverName ? String(s.driverName) : null,
          plate,
          s.payoutDestinationLabel ? String(s.payoutDestinationLabel) : String(s.type || 'end_of_day'),
          Number(s.netAmount || 0) < 0 ? 'Driver paid cash owed to company' : 'Driver payout settlement',
          'none',
          null,
          null,
          nowIso
        );
      }
    });
    syncArchiveTx();

    const byId = new Map<string, AdminTransactionRecord>();

    const toAgeDays = (iso: string): number => {
      const parsed = Date.parse(iso);
      if (!Number.isFinite(parsed)) return 0;
      return Math.max(0, Math.floor((nowMs - parsed) / DAY_MS));
    };

    // 1. Live rides within requested cutoff
    const rideRows = db
      .prepare('SELECT * FROM rides WHERE createdAt >= ? ORDER BY createdAt DESC')
      .all(cutoffIso) as Record<string, unknown>[];

    for (const r of rideRows) {
      const rideIdStr = String(r.id);
      const createdIso = String(r.createdAt);
      const ageDays = toAgeDays(createdIso);
      const isArchived = ageDays > 90;
      if (isArchived && range === '90d') continue;

      const driverIdStr = r.driverId ? String(r.driverId) : null;
      const plate = driverIdStr ? plateByDriverId.get(driverIdStr) || null : null;
      const statusStr = String(r.status || 'requested');
      const chargeAmount =
        statusStr.startsWith('cancelled_') && Number(r.cancelFee || 0) > 0
          ? round2(Number(r.cancelFee || 0))
          : round2(Number(r.totalFare || 0));
      const refundedAmt = round2(Number(r.refundAmount || 0));
      const remainingRefundable = round2(Math.max(0, chargeAmount - refundedAmt));
      const paymentTxnId: string | null = r.stripePaymentIntentId
        ? String(r.stripePaymentIntentId)
        : null;
      const txnNumber: string = r.receiptNumber
        ? String(r.receiptNumber)
        : rideIdStr;
      const route = `${String(r.pickupAddress || '')} -> ${String(r.dropoffAddress || '')}`;

      byId.set(`txn-ride-${rideIdStr}`, {
        id: `txn-ride-${rideIdStr}`,
        transactionNumber: txnNumber,
        paymentTxnId,
        referenceId: rideIdStr,
        rideId: rideIdStr,
        type: 'ride_payment',
        occurredAt: createdIso,
        businessDate: String(r.businessDate || createdIso.slice(0, 10)),
        paymentMethod: String(r.paymentMethod || 'card'),
        amount: chargeAmount,
        refundedAmount: refundedAmt,
        remainingRefundable,
        status: statusStr,
        riderId: r.riderId ? String(r.riderId) : null,
        riderName: r.riderName ? String(r.riderName) : null,
        driverId: driverIdStr,
        driverName: r.driverName ? String(r.driverName) : null,
        licensePlate: plate,
        routeSummary: route,
        notes: r.adminAdjustedNote ? String(r.adminAdjustedNote) : null,
        refundStatus:
          r.refundStatus === 'approved_sent' || refundedAmt > 0 ? 'approved_sent' : 'none',
        refundApprovedBy: r.refundApprovedBy ? String(r.refundApprovedBy) : null,
        refundReceiptNumber: r.refundReceiptNumber ? String(r.refundReceiptNumber) : null,
        ageDays,
        isArchivedAfter90Days: isArchived,
        canRefund: chargeAmount > 0 && (!isArchived || isMainAdmin),
      });

      if (refundedAmt > 0) {
        const refOccurred = r.refundIssuedAt ? String(r.refundIssuedAt) : createdIso;
        const refAgeDays = toAgeDays(refOccurred);
        const refArchived = refAgeDays > 90 || isArchived;
        if (!refArchived || range === '12m') {
          const refTxnNum: string = r.refundReceiptNumber
            ? String(r.refundReceiptNumber)
            : `REF-${rideIdStr}`;
          byId.set(`txn-refund-${rideIdStr}`, {
            id: `txn-refund-${rideIdStr}`,
            transactionNumber: refTxnNum,
            paymentTxnId: r.stripeRefundId ? String(r.stripeRefundId) : null,
            referenceId: rideIdStr,
            rideId: rideIdStr,
            type: 'refund',
            occurredAt: refOccurred,
            businessDate: String(r.businessDate || refOccurred.slice(0, 10)),
            paymentMethod: String(r.paymentMethod || 'card'),
            amount: refundedAmt,
            refundedAmount: refundedAmt,
            remainingRefundable,
            status: 'approved_sent',
            riderId: r.riderId ? String(r.riderId) : null,
            riderName: r.riderName ? String(r.riderName) : null,
            driverId: driverIdStr,
            driverName: r.driverName ? String(r.driverName) : null,
            licensePlate: plate,
            routeSummary: route,
            notes: r.refundReason ? String(r.refundReason) : null,
            refundStatus: 'approved_sent',
            refundApprovedBy: r.refundApprovedBy ? String(r.refundApprovedBy) : null,
            refundReceiptNumber: r.refundReceiptNumber ? String(r.refundReceiptNumber) : null,
            ageDays: refAgeDays,
            isArchivedAfter90Days: refArchived,
            canRefund: false,
          });
        }
      }
    }

    // 2. Settlements / driver payouts within requested cutoff
    const settlementRows = db
      .prepare('SELECT * FROM settlements WHERE createdAt >= ? ORDER BY createdAt DESC')
      .all(cutoffIso) as Record<string, unknown>[];

    for (const s of settlementRows) {
      const sId = String(s.id);
      const occurred = s.markedPaidAt ? String(s.markedPaidAt) : String(s.createdAt);
      const ageDays = toAgeDays(occurred);
      const isArchived = ageDays > 90;
      if (isArchived && range === '90d') continue;

      const driverIdStr = String(s.driverId);
      const plate = plateByDriverId.get(driverIdStr) || null;
      const txnNumber: string = s.receiptNumber
        ? String(s.receiptNumber)
        : sId;

      byId.set(`txn-settlement-${sId}`, {
        id: `txn-settlement-${sId}`,
        transactionNumber: txnNumber,
        paymentTxnId: s.stripeTransferId ? String(s.stripeTransferId) : null,
        referenceId: sId,
        rideId: null,
        type: 'driver_payout',
        occurredAt: occurred,
        businessDate: String(s.businessDate || occurred.slice(0, 10)),
        paymentMethod:
          s.payoutMethod === 'cash_pickup' ||
          s.payoutMethod === 'cash_paid_to_admin' ||
          s.payoutMethod === 'stripe_connect'
            ? String(s.payoutMethod)
            : 'direct_settlement',
        amount: round2(Math.abs(Number(s.netAmount || 0))),
        refundedAmount: 0,
        remainingRefundable: 0,
        status: String(s.status || 'paid'),
        riderId: null,
        riderName: null,
        driverId: driverIdStr,
        driverName: s.driverName ? String(s.driverName) : null,
        licensePlate: plate,
        routeSummary: s.payoutDestinationLabel
          ? String(s.payoutDestinationLabel)
          : String(s.type || 'end_of_day'),
        notes:
          Number(s.netAmount || 0) < 0
            ? 'Driver paid cash owed to company'
            : 'Driver payout settlement',
        refundStatus: 'none',
        refundApprovedBy: null,
        refundReceiptNumber: null,
        ageDays,
        isArchivedAfter90Days: isArchived,
        canRefund: false,
      });
    }

    // 3. Main Admin ONLY: include any backend-archived transactions (>90d up to 12 months) that may only exist in archived_transactions
    if (range === '12m' && isMainAdmin) {
      const archivedRows = db
        .prepare('SELECT * FROM archived_transactions WHERE occurredAt >= ? ORDER BY occurredAt DESC')
        .all(cutoffIso) as Record<string, unknown>[];

      for (const a of archivedRows) {
        const txId = String(a.id);
        if (byId.has(txId)) continue;
        const occurred = String(a.occurredAt);
        const ageDays = toAgeDays(occurred);
        const amt = round2(Number(a.amount || 0));
        const refAmt = round2(Number(a.refundedAmount || 0));
        const rideIdVal = a.rideId ? String(a.rideId) : null;
        byId.set(txId, {
          id: txId,
          transactionNumber: String(a.transactionNumber),
          paymentTxnId: a.paymentTxnId ? String(a.paymentTxnId) : null,
          referenceId: String(a.referenceId),
          rideId: rideIdVal,
          type: a.type as AdminTransactionType,
          occurredAt: occurred,
          businessDate: String(a.businessDate),
          paymentMethod: String(a.paymentMethod),
          amount: amt,
          refundedAmount: refAmt,
          remainingRefundable: round2(Math.max(0, amt - refAmt)),
          status: String(a.status),
          riderId: a.riderId ? String(a.riderId) : null,
          riderName: a.riderName ? String(a.riderName) : null,
          driverId: a.driverId ? String(a.driverId) : null,
          driverName: a.driverName ? String(a.driverName) : null,
          licensePlate: a.licensePlate ? String(a.licensePlate) : null,
          routeSummary: a.routeSummary ? String(a.routeSummary) : null,
          notes: a.notes ? String(a.notes) : null,
          refundStatus: a.refundStatus === 'approved_sent' ? 'approved_sent' : 'none',
          refundApprovedBy: a.refundApprovedBy ? String(a.refundApprovedBy) : null,
          refundReceiptNumber: a.refundReceiptNumber ? String(a.refundReceiptNumber) : null,
          ageDays,
          isArchivedAfter90Days: true,
          canRefund: a.type === 'ride_payment' && Boolean(rideIdVal) && amt > 0,
        });
      }
    }

    let transactions = Array.from(byId.values()).sort((a, b) =>
      b.occurredAt.localeCompare(a.occurredAt)
    );

    if (typeFilterRaw !== 'all') {
      transactions = transactions.filter((t) => t.type === typeFilterRaw);
    }

    if (searchQuery) {
      transactions = transactions.filter((t) => {
        const haystack = [
          t.transactionNumber,
          t.paymentTxnId || '',
          t.referenceId,
          t.riderName || '',
          t.driverName || '',
          t.licensePlate || '',
          t.routeSummary || '',
          t.businessDate,
          t.refundReceiptNumber || '',
          t.paymentMethod,
          t.status,
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(searchQuery);
      });
    }

    const archivedCount = transactions.filter((t) => t.isArchivedAfter90Days).length;
    const grossVolume = round2(
      transactions
        .filter((t) => t.type === 'ride_payment')
        .reduce((sum, t) => sum + t.amount, 0)
    );
    const totalRefunded = round2(
      transactions
        .filter((t) => t.type === 'refund')
        .reduce((sum, t) => sum + t.amount, 0)
    );
    const totalPayouts = round2(
      transactions
        .filter((t) => t.type === 'driver_payout')
        .reduce((sum, t) => sum + t.amount, 0)
    );

    res.json({
      ok: true,
      range,
      isMainAdmin,
      retentionDays,
      cutoffDate: cutoffIso,
      totalCount: transactions.length,
      archivedCount,
      summary: {
        grossVolume,
        totalRefunded,
        totalPayouts,
      },
      transactions,
    });
  });

  // Admin-Only Fare Adjustment (Req 41 — Drivers cannot adjust pricing)
  app.post('/api/admin/rides/:id/adjust-fare', (req, res) => {
    const { id } = req.params;
    const { newTotalFare, note } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    const adjusted = round2(Math.max(0, Number(newTotalFare)));
    const isSvRide = isVipRideRecord({ discountType: ride.discountType });
    let newDriverShare: number;
    let newCompanyShare: number;
    if (isSvRide) {
      // ALL VIP rides are 100% paid to Driver (to offset gas); Company share is $0.00
      newDriverShare = adjusted;
      newCompanyShare = 0;
    } else {
      const basePortion = Math.max(
        0,
        adjusted - ride.bookingFee - ride.cardProcessingFee - ride.outOfRangeFee - ride.tipAmount
      );
      newDriverShare = round2(basePortion * 0.7 + ride.outOfRangeFee + ride.tipAmount);
      newCompanyShare = round2(
        basePortion * 0.3 + ride.bookingFee + ride.cardProcessingFee
      );
    }

    db.prepare(
      'UPDATE rides SET totalFare = ?, driverShare = ?, companyShare = ?, adminAdjustedNote = ? WHERE id = ?'
    ).run(
      adjusted,
      newDriverShare,
      newCompanyShare,
      `${String(note || 'Admin fare adjustment')} (by ${admin.name})`,
      id
    );

    logAdminActivity({
      admin,
      category: 'refund_billing',
      action: 'Ride Fare Adjusted',
      targetType: 'ride',
      targetId: id,
      targetName: `${ride.riderName} (${id})`,
      summary: `Adjusted total fare from $${ride.totalFare.toFixed(2)} to $${adjusted.toFixed(2)} (Driver $${newDriverShare.toFixed(2)} / Company $${newCompanyShare.toFixed(2)}).`,
      reason: String(note || 'Admin fare adjustment').trim(),
      metadata: {
        previousFare: ride.totalFare,
        newTotalFare: adjusted,
      },
    });

    broadcastUpdate('ride:adjusted');
    res.json({ ok: true });
  });

  // Manual Driver Queue Override (Latest requirement!)
  app.post('/api/admin/queue/override', (req, res) => {
    const { driverId, action, rideId } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    evaluateAndEnforceDriverDocuments(String(driverId || ''));
    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(driverId) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    if (
      (Boolean(driver.docsExpiredLocked) || driver.status === 'locked_expired_docs') &&
      ['move_top', 'force_available', 'assign_ride'].includes(String(action))
    ) {
      return res.status(403).json({
        error:
          'Driver account is auto-locked due to expired documentation. Update and verify their expired document(s) in the Onboarding Portal first.',
      });
    }

    const prevStatus = String(driver.status || 'offline');
    const prevPos = Number(driver.queuePosition ?? 99);

    if (action === 'move_top') {
      db.prepare("UPDATE drivers SET queuePosition = 0, status = 'available' WHERE userId = ?").run(
        driverId
      );
      normalizeQueueOrdering();
    } else if (action === 'move_bottom') {
      const nextPos = getNextQueuePosition();
      db.prepare('UPDATE drivers SET queuePosition = ? WHERE userId = ?').run(nextPos, driverId);
      normalizeQueueOrdering();
    } else if (action === 'move_up') {
      const cur = Number(driver.queuePosition);
      if (cur > 1) {
        const swap = db
          .prepare('SELECT userId FROM drivers WHERE queuePosition = ? LIMIT 1')
          .get(cur - 1) as { userId: string } | undefined;
        if (swap) {
          db.prepare('UPDATE drivers SET queuePosition = ? WHERE userId = ?').run(cur, swap.userId);
          db.prepare('UPDATE drivers SET queuePosition = ? WHERE userId = ?').run(cur - 1, driverId);
        }
      }
      normalizeQueueOrdering();
    } else if (action === 'move_down') {
      const cur = Number(driver.queuePosition);
      const swap = db
        .prepare('SELECT userId FROM drivers WHERE queuePosition = ? LIMIT 1')
        .get(cur + 1) as { userId: string } | undefined;
      if (swap) {
        db.prepare('UPDATE drivers SET queuePosition = ? WHERE userId = ?').run(cur, swap.userId);
        db.prepare('UPDATE drivers SET queuePosition = ? WHERE userId = ?').run(cur + 1, driverId);
      }
      normalizeQueueOrdering();
    } else if (action === 'force_available') {
      const nextPos = getNextQueuePosition();
      db.prepare(
        "UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?"
      ).run(nextPos, driverId);
      normalizeQueueOrdering();
    } else if (action === 'force_break') {
      db.prepare(
        "UPDATE drivers SET status = 'on_break', queuePosition = 99 WHERE userId = ?"
      ).run(driverId);
      normalizeQueueOrdering();
    } else if (action === 'force_offline') {
      db.prepare(
        "UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?"
      ).run(driverId);
      normalizeQueueOrdering();
    } else if (action === 'assign_ride' && rideId) {
      const assignedRideRow = db
        .prepare('SELECT receiptNumber, discountType FROM rides WHERE id = ?')
        .get(rideId) as { receiptNumber?: string | null; discountType?: string | null } | undefined;
      if (
        assignedRideRow &&
        !canDriverReceiveRide(
          {
            userId: String(driver.userId),
            phone: String(driver.phone || ''),
            regularRidesApproved: driver.regularRidesApproved as number | boolean | null,
            vipRidesApproved: driver.vipRidesApproved as number | boolean | null,
            vipOnly: driver.vipOnly as number | boolean | null,
          },
          { discountType: assignedRideRow.discountType || null }
        )
      ) {
        return res.status(403).json({
          error: isVipRideRecord({ discountType: assignedRideRow.discountType || null })
            ? 'Cannot assign a VIP ride to this driver. Enable VIP Rides or VIP Only in Driver Onboarding.'
            : Boolean(driver.vipOnly)
              ? 'Cannot assign a regular ride to this driver because they are classified as VIP Only.'
              : 'Cannot assign a regular ride to this driver because their "Driver" queue checkmark is disabled in Driver Onboarding.',
        });
      }
      const boundReceiptNumber = bindDriverPlateToReceipt(
        assignedRideRow?.receiptNumber || null,
        driverId
      );
      db.prepare(
        "UPDATE rides SET driverId = ?, driverName = ?, status = 'accepted', acceptedAt = ?, receiptNumber = ? WHERE id = ?"
      ).run(driverId, String(driver.name), new Date().toISOString(), boundReceiptNumber, rideId);
      db.prepare("UPDATE drivers SET status = 'on_ride' WHERE userId = ?").run(driverId);
      normalizeQueueOrdering();
    }

    const updatedDriver = db
      .prepare('SELECT status, queuePosition FROM drivers WHERE userId = ?')
      .get(driverId) as { status: string; queuePosition: number } | undefined;
    const actionLabelMap: Record<string, string> = {
      move_top: 'Moved to Queue #1 (Top)',
      move_bottom: 'Moved to Bottom of Queue',
      move_up: 'Moved Up in Queue',
      move_down: 'Moved Down in Queue',
      force_available: 'Forced Online / Available',
      force_break: 'Forced On Break',
      force_offline: 'Forced Offline',
      assign_ride: `Manual Ride Dispatch (${String(rideId || '')})`,
    };
    const actionLabel = actionLabelMap[String(action)] || `Queue Override (${String(action)})`;

    logAdminActivity({
      admin,
      category: 'queue_override',
      action: `Queue Override: ${actionLabel}`,
      targetType: 'driver',
      targetId: String(driverId),
      targetName: String(driver.name),
      summary: `${String(driver.name)}: ${actionLabel} (status ${prevStatus} -> ${updatedDriver?.status || prevStatus}, queue #${prevPos} -> #${updatedDriver?.queuePosition ?? prevPos}).`,
      metadata: {
        overrideAction: String(action),
        previousStatus: prevStatus,
        newStatus: updatedDriver?.status || prevStatus,
        previousQueuePos: prevPos,
        newQueuePos: updatedDriver?.queuePosition ?? prevPos,
        rideId: rideId ? String(rideId) : null,
      },
    });

    broadcastUpdate('admin:queue_override');
    res.json({ ok: true });
  });

  // Mark Settlement Paid & Unlock Driver (Req 1, 41, 44, Latest)
  app.post('/api/admin/settlements/:id/mark-paid', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const settlement = db.prepare('SELECT * FROM settlements WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!settlement) return res.status(404).json({ error: 'Settlement not found.' });

    const now = new Date().toISOString();
    db.prepare(
      "UPDATE settlements SET status = 'paid', markedPaidByAdminId = ?, markedPaidAt = ? WHERE id = ?"
    ).run(admin.id, now, id);

    // Reset driver's daily settlement counters and unlock if locked_cash_owed!
    const driver = db
      .prepare('SELECT status FROM drivers WHERE userId = ?')
      .get(String(settlement.driverId)) as { status: string } | undefined;

    if (driver) {
      const nextStatus = driver.status === 'locked_cash_owed' ? 'available' : driver.status;
      const nextPos = nextStatus === 'available' ? getNextQueuePosition() : 99;
      db.prepare(`
        UPDATE drivers
        SET status = ?, queuePosition = ?, dailyCreditEarned = 0, dailyCashCollected = 0,
            dailyTips = 0, dailyOutOfRangeFees = 0, dailyCompanyShare = 0, dailyBookingFees = 0,
            cashPayoutRequested = 0, cashPayoutAtmFee = 0
        WHERE userId = ?
      `).run(nextStatus, nextPos, String(settlement.driverId));
      normalizeQueueOrdering();
    }

    logAdminActivity({
      admin,
      category: 'refund_billing',
      action: 'Settlement Marked Paid',
      targetType: 'settlement',
      targetId: id,
      targetName: String(settlement.driverName || settlement.driverId),
      summary: `Marked settlement ${id} paid for ${String(settlement.driverName || settlement.driverId)} (net $${round2(Number(settlement.netAmount || 0)).toFixed(2)}, method ${String(settlement.payoutMethod || '')}).`,
      metadata: {
        netAmount: round2(Number(settlement.netAmount || 0)),
        payoutMethod: String(settlement.payoutMethod || ''),
      },
    });

    broadcastUpdate('settlement:paid');
    res.json({ ok: true });
  });

  // Direct Driver Reconciliation Mark Paid & Unlock
  app.post('/api/admin/drivers/:id/reconcile', async (req, res) => {
    const { id } = req.params;
    const { payoutMethod } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    const now = new Date().toISOString();
    const credit = round2(Number(driver.dailyCreditEarned || 0));
    const cash = round2(Number(driver.dailyCashCollected || 0));
    const net = round2(credit - cash);
    const wantsCash = payoutMethod === 'cash_pickup' && net > 0;
    const wantsStripeConnect = payoutMethod === 'stripe_connect' && net > 0;
    const atmFee = wantsCash ? CASH_PAYOUT_ATM_FEE : 0;
    const finalNet = wantsCash ? round2(Math.max(0, net - atmFee)) : net;

    const resolvedMethod: SettlementRecord['payoutMethod'] =
      net < 0
        ? 'cash_paid_to_admin'
        : wantsCash
          ? 'cash_pickup'
          : wantsStripeConnect
            ? 'stripe_connect'
            : 'direct_settlement';

    const settlementId = makeId('settle');
    let stripeTransferId: string | null = null;
    if (wantsStripeConnect) {
      const stripe = getStripeClient();
      if (!stripe) {
        return res.status(400).json({ error: 'Stripe Connect is not configured yet.' });
      }
      const connectedId = driver.stripeAccountId ? String(driver.stripeAccountId) : '';
      if (!connectedId || !Boolean(driver.stripePayoutsEnabled)) {
        return res.status(400).json({
          error: `${String(driver.name)} must complete Stripe Connect onboarding before receiving Stripe Connect payouts.`,
        });
      }
      try {
        const transfer = await stripe.transfers.create({
          amount: Math.round(finalNet * 100),
          currency: 'usd',
          destination: connectedId,
          description: `24/7 Rides Driver Payout (${String(driver.name)} · ${getBusinessDateString()})`,
          metadata: {
            driverId: id,
            settlementId,
            businessDate: getBusinessDateString(),
          },
        });
        stripeTransferId = transfer.id;
      } catch (err) {
        return res.status(502).json({
          error: `Stripe Connect transfer failed: ${err instanceof Error ? err.message : 'Unable to send transfer.'}`,
        });
      }
    }

    const payoutDestinationLabel: string | null =
      resolvedMethod === 'cash_pickup'
        ? 'Admin Cash Pickup (-$5 ATM)'
        : resolvedMethod === 'cash_paid_to_admin'
          ? 'Cash Paid to Admin'
          : resolvedMethod === 'stripe_connect'
            ? `Stripe Connect Transfer${stripeTransferId ? ` (${stripeTransferId})` : ''}`
            : 'Direct Admin Settlement';

    const reconcileReceiptNumber = nextUniqueReceiptNumber(
      id,
      String(driver.licensePlate || ''),
      '247RIDES'
    );
    db.prepare(`
      INSERT INTO settlements (
        id, receiptNumber, driverId, driverName, businessDate, type, creditEarned, cashCollected,
        netAmount, payoutMethod, atmFee, status,
        payoutDestinationLabel, stripeTransferId, selfCheckout, markedPaidByAdminId, markedPaidAt, createdAt
      ) VALUES (?, ?, ?, ?, ?, 'end_of_day', ?, ?, ?, ?, ?, 'paid', ?, ?, 0, ?, ?, ?)
    `).run(
      settlementId,
      reconcileReceiptNumber,
      id,
      String(driver.name),
      getBusinessDateString(),
      credit,
      cash,
      finalNet,
      resolvedMethod,
      atmFee,
      payoutDestinationLabel,
      stripeTransferId,
      admin.id,
      now,
      now
    );

    // Also close any pending settlements for this driver
    db.prepare(
      "UPDATE settlements SET status = 'paid', markedPaidByAdminId = ?, markedPaidAt = ? WHERE driverId = ? AND status = 'pending'"
    ).run(admin.id, now, id);

    const nextStatus = driver.status === 'locked_cash_owed' ? 'available' : String(driver.status);
    const nextPos = nextStatus === 'available' ? getNextQueuePosition() : Number(driver.queuePosition);
    db.prepare(`
      UPDATE drivers
      SET status = ?, queuePosition = ?, dailyCreditEarned = 0, dailyCashCollected = 0,
          dailyTips = 0, dailyOutOfRangeFees = 0, dailyCompanyShare = 0, dailyBookingFees = 0,
          cashPayoutRequested = 0, cashPayoutAtmFee = 0
      WHERE userId = ?
    `).run(nextStatus, nextPos, id);
    normalizeQueueOrdering();

    logAdminActivity({
      admin,
      category: 'refund_billing',
      action: 'Driver Reconciliation Completed',
      targetType: 'driver',
      targetId: id,
      targetName: String(driver.name),
      summary: `Reconciled daily earnings for ${String(driver.name)}: credit $${credit.toFixed(2)} vs cash $${cash.toFixed(2)} (net $${finalNet.toFixed(2)}) via ${payoutDestinationLabel}.`,
      metadata: {
        creditEarned: credit,
        cashCollected: cash,
        netAmount: finalNet,
        atmFee,
        payoutMethod: resolvedMethod,
        payoutDestinationLabel,
      },
    });

    broadcastUpdate('driver:reconciled');
    res.json({ ok: true });
  });

  // Main Supervisor Only (Jack Hardy): Driver Employment Status & Non-Cash App Access Control
  app.post('/api/admin/drivers/:id/employment-status', (req, res) => {
    const { id } = req.params;
    const { employmentStatus, reason } = req.body || {};
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const allowedStatuses = [
      'new_hire',
      'terminated',
      'voluntary_termination',
      'rehireable_termination',
    ] as const;
    if (
      typeof employmentStatus !== 'string' ||
      !(allowedStatuses as readonly string[]).includes(employmentStatus)
    ) {
      return res.status(400).json({
        error:
          'Driver status must be one of: New Hire, Terminated, Voluntary Termination, or Rehireable Termination.',
      });
    }

    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (!cleanReason) {
      return res.status(400).json({
        error:
          'A legal reason must be keyed in before updating driver status or removing app access.',
      });
    }

    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    const now = new Date().toISOString();
    const prevStatus = String(driver.employmentStatus || 'new_hire');

    // Exact rule:
    // - Terminated => BLOCKS driver from ALL apps (Driver, CarPlay, Rider) and revokes sessions immediately
    // - Voluntary Termination / Rehireable Termination => Driver is NOT blocked from apps
    // - New Hire => Active and unblocked
    const isTerminatedBlocked = employmentStatus === 'terminated';
    const nextApproved = employmentStatus === 'new_hire' ? 1 : 0;

    if (isTerminatedBlocked) {
      db.prepare(`
        UPDATE drivers
        SET employmentStatus = 'terminated',
            employmentStatusReason = ?,
            employmentStatusUpdatedBy = ?,
            employmentStatusUpdatedAt = ?,
            blockedFromAllApps = 1,
            isApproved = 0,
            status = 'offline',
            queuePosition = 99
        WHERE userId = ?
      `).run(cleanReason, admin.name, now, id);

      db.prepare('UPDATE users SET isBlocked = 1, isBanned = 1 WHERE id = ?').run(id);
      revokeSessionsForUser(id);
      revokeRiderSessionsForUser(id);
    } else if (
      employmentStatus === 'voluntary_termination' ||
      employmentStatus === 'rehireable_termination'
    ) {
      db.prepare(`
        UPDATE drivers
        SET employmentStatus = ?,
            employmentStatusReason = ?,
            employmentStatusUpdatedBy = ?,
            employmentStatusUpdatedAt = ?,
            blockedFromAllApps = 0,
            isApproved = 0,
            status = 'offline',
            queuePosition = 99
        WHERE userId = ?
      `).run(employmentStatus, cleanReason, admin.name, now, id);

      // Explicitly NOT blocked from apps on voluntary or rehireable termination
      db.prepare('UPDATE users SET isBlocked = 0, isBanned = 0 WHERE id = ?').run(id);
    } else {
      // new_hire (Active / Rehired)
      db.prepare(`
        UPDATE drivers
        SET employmentStatus = 'new_hire',
            employmentStatusReason = ?,
            employmentStatusUpdatedBy = ?,
            employmentStatusUpdatedAt = ?,
            blockedFromAllApps = 0,
            isApproved = 1
        WHERE userId = ?
      `).run(cleanReason, admin.name, now, id);

      db.prepare('UPDATE users SET isBlocked = 0, isBanned = 0 WHERE id = ?').run(id);
    }

    db.prepare(`
      INSERT INTO driver_status_logs (
        id, driverId, driverName, previousStatus, newStatus, blockedFromAllApps,
        reason, changedByAdminId, changedByAdminName, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      makeId('dstat'),
      id,
      String(driver.name),
      prevStatus,
      employmentStatus,
      isTerminatedBlocked ? 1 : 0,
      cleanReason,
      admin.id,
      admin.name,
      now
    );

    normalizeQueueOrdering();

    logAdminActivity({
      admin,
      category: 'driver_status',
      action: 'Driver Employment Status Changed',
      targetType: 'driver',
      targetId: id,
      targetName: String(driver.name),
      summary: `Changed ${String(driver.name)} from ${prevStatus} to ${employmentStatus}${isTerminatedBlocked ? ' (Blocked from ALL apps & sessions revoked)' : ' (Not blocked from apps)'}.`,
      reason: cleanReason,
      metadata: {
        previousStatus: prevStatus,
        newStatus: employmentStatus,
        blockedFromAllApps: isTerminatedBlocked,
      },
    });

    broadcastUpdate('driver:employment_status');
    res.json({
      ok: true,
      employmentStatus,
      blockedFromAllApps: isTerminatedBlocked,
      isApproved: Boolean(nextApproved),
      reason: cleanReason,
    });
  });

  // Main Supervisor Only (Jack Hardy): Driver Compliance Approval
  app.post('/api/admin/drivers/:id/approval', (req, res) => {
    const { id } = req.params;
    const { approved, reason } = req.body || {};
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const isApp = Boolean(approved);
    if (isApp) {
      db.prepare(`
        UPDATE drivers
        SET isApproved = 1,
            blockedFromAllApps = 0,
            employmentStatus = CASE WHEN employmentStatus = 'terminated' THEN 'new_hire' ELSE employmentStatus END,
            licenseDocStatus = CASE WHEN licenseDocStatus = 'pending' THEN 'verified' ELSE licenseDocStatus END,
            insuranceDocStatus = CASE WHEN insuranceDocStatus = 'pending' THEN 'verified' ELSE insuranceDocStatus END,
            registrationDocStatus = CASE WHEN registrationDocStatus = 'pending' THEN 'verified' ELSE registrationDocStatus END
        WHERE userId = ?
      `).run(id);
      db.prepare('UPDATE users SET isBlocked = 0, isBanned = 0 WHERE id = ?').run(id);
    } else {
      const cleanReason = typeof reason === 'string' ? reason.trim() : '';
      if (!cleanReason) {
        return res.status(400).json({
          error: 'A legal reason must be keyed in to suspend or remove driver access.',
        });
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE drivers
        SET isApproved = 0,
            status = 'offline',
            queuePosition = 99,
            employmentStatusReason = ?,
            employmentStatusUpdatedBy = ?,
            employmentStatusUpdatedAt = ?
        WHERE userId = ?
      `).run(cleanReason, admin.name, now, id);
      revokeSessionsForUser(id);
    }
    const driverInfo = db.prepare('SELECT name FROM drivers WHERE userId = ?').get(id) as
      | { name: string }
      | undefined;
    normalizeQueueOrdering();

    logAdminActivity({
      admin,
      category: 'driver_status',
      action: isApp ? 'Driver Approved for Dispatch' : 'Driver Suspended / Access Removed',
      targetType: 'driver',
      targetId: id,
      targetName: driverInfo?.name || id,
      summary: isApp
        ? `Approved ${driverInfo?.name || id} for active driving and verified pending compliance status.`
        : `Suspended ${driverInfo?.name || id}, moved offline, and revoked active driver sessions.`,
      reason: !isApp ? String(reason || '').trim() : 'Compliance approved by Admin',
      metadata: { approved: isApp },
    });

    broadcastUpdate('driver:approval');
    res.json({ ok: true });
  });

  // Main Supervisor Only (Jack Hardy): Unblock Address & Clear Balance
  app.post('/api/admin/blocks/:id/unblock', (req, res) => {
    const { id } = req.params;
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const block = db.prepare('SELECT * FROM blocked_addresses WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!block) return res.status(404).json({ error: 'Blocked record not found.' });

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ?, balanceOwed = 0 WHERE id = ?'
    ).run(now, admin.id, id);

    if (block.riderId) {
      db.prepare(
        'UPDATE users SET isBlocked = 0, isBanned = 0, unpaidBalance = 0 WHERE id = ?'
      ).run(String(block.riderId));
    }

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Blocked Address Cleared',
      targetType: 'block',
      targetId: id,
      targetName: String(block.rawAddress || id),
      summary: `Cleared address block for ${String(block.rawAddress || id)} and zeroed owed cancellation balance ($${round2(Number(block.balanceOwed || 0)).toFixed(2)}).`,
      metadata: {
        previousBalanceOwed: round2(Number(block.balanceOwed || 0)),
        riderId: block.riderId ? String(block.riderId) : null,
      },
    });

    broadcastUpdate('block:cleared');
    res.json({ ok: true });
  });

  // Admins: Unblock Rider via "Settled Account" or "Override with Reason" (clears account & blocked pickup addresses)
  app.post('/api/admin/riders/:id/unblock', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const resolutionType =
      body.resolutionType === 'override_with_reason' ? 'override_with_reason' : 'settled_account';
    const overrideReason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';

    if (resolutionType === 'override_with_reason' && overrideReason.length < 3) {
      return res.status(400).json({
        error: 'Please enter a clear override reason (at least 3 characters) before overriding a rider block.',
      });
    }

    const riderRow = db.prepare('SELECT name, unpaidBalance FROM users WHERE id = ?').get(id) as
      | { name: string; unpaidBalance: number }
      | undefined;
    if (!riderRow) {
      return res.status(404).json({ error: 'Rider account not found.' });
    }

    const now = new Date().toISOString();
    const prevOwed = round2(Number(riderRow.unpaidBalance || 0));
    db.prepare('UPDATE users SET isBlocked = 0, isBanned = 0, unpaidBalance = 0 WHERE id = ?').run(
      id
    );
    db.prepare(
      'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ?, balanceOwed = 0 WHERE riderId = ? AND clearedAt IS NULL'
    ).run(now, admin.id, id);

    const actionLabel =
      resolutionType === 'override_with_reason'
        ? 'Rider Block Overridden (With Reason)'
        : 'Rider Block Cleared (Settled Account)';
    const summaryText =
      resolutionType === 'override_with_reason'
        ? `Overrode block & pickup address block for ${riderRow.name} (previous balance $${prevOwed.toFixed(2)}). Reason: ${overrideReason}`
        : `Settled account & cleared block + pickup address block for ${riderRow.name} (balance settled: $${prevOwed.toFixed(2)}).`;

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: actionLabel,
      targetType: 'rider',
      targetId: id,
      targetName: riderRow.name,
      summary: summaryText,
      reason:
        resolutionType === 'override_with_reason' ? overrideReason : 'Account settled with Admin',
      metadata: {
        resolutionType,
        overrideReason: resolutionType === 'override_with_reason' ? overrideReason : null,
        previousUnpaidBalance: prevOwed,
      },
    });

    broadcastUpdate('rider:unblocked');
    res.json({ ok: true, resolutionType });
  });

  // Admin-Only: VIP Check Mark Box Toggle (Applies Senior Citizen & Veterans Pricing no matter what + routes to VIP queue)
  app.post('/api/admin/riders/:id/discounts', (req, res) => {
    const { id } = req.params;
    const { isVip, seniorDiscount, militaryDiscount } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const riderRow = db.prepare("SELECT id, name FROM users WHERE id = ? AND role = 'rider'").get(id) as
      | { id: string; name: string }
      | undefined;
    if (!riderRow) return res.status(404).json({ error: 'Rider account not found.' });

    const nextVip =
      typeof isVip === 'boolean' ? isVip : Boolean(seniorDiscount || militaryDiscount);

    db.prepare(
      'UPDATE users SET isVip = ?, seniorDiscount = ?, militaryDiscount = ? WHERE id = ?'
    ).run(nextVip ? 1 : 0, 0, 0, id);

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Rider VIP Status Updated',
      targetType: 'rider',
      targetId: id,
      targetName: riderRow.name,
      summary: `${nextVip ? 'Enabled' : 'Removed'} Admin-Only VIP Check Mark for ${riderRow.name} (100% paid to driver to offset gas; company assumes all booking & credit card fees for charity & community).`,
      metadata: { isVip: nextVip },
    });

    broadcastUpdate('rider:discounts');
    res.json({ ok: true, isVip: nextVip });
  });

  // Admin-Only Privileged Rider Profile Editor (Name, Phone, Email, Home/Billing Address & VIP Check Mark — no payment credentials stored)
  app.patch('/api/admin/riders/:id/profile', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const existing = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'rider'").get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) return res.status(404).json({ error: 'Rider account not found.' });

    const body = (req.body || {}) as Record<string, unknown>;
    const nextName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 120)
        : String(existing.name || '');
    const nextPhone =
      typeof body.phone === 'string' && body.phone.trim()
        ? body.phone.trim().slice(0, 40)
        : String(existing.phone || '');
    const nextEmail =
      typeof body.email === 'string' && body.email.trim()
        ? body.email.trim().toLowerCase().slice(0, 160)
        : String(existing.email || '');
    const nextHome =
      typeof body.homeAddress === 'string'
        ? body.homeAddress.trim().slice(0, 240)
        : String(existing.homeAddress || '');
    const nextBilling =
      typeof body.billingAddress === 'string'
        ? body.billingAddress.trim().slice(0, 240)
        : String(existing.billingAddress || existing.homeAddress || '');

    const nextVip =
      typeof body.isVip === 'boolean'
        ? body.isVip
        : Boolean(existing.isVip || existing.seniorDiscount || existing.militaryDiscount);

    db.prepare(`
      UPDATE users
      SET name = ?, phone = ?, email = ?, homeAddress = ?, billingAddress = ?,
          isVip = ?, seniorDiscount = 0, militaryDiscount = 0,
          cardLast4 = NULL, cardBrand = NULL, cardAuthorized = 0
      WHERE id = ?
    `).run(
      nextName,
      nextPhone,
      nextEmail,
      nextHome,
      nextBilling,
      nextVip ? 1 : 0,
      id
    );

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Admin Updated Rider Backend Profile',
      targetType: 'rider',
      targetId: id,
      targetName: nextName,
      summary: `Updated rider profile for ${nextName} (VIP: ${nextVip ? 'YES' : 'NO'}).`,
      metadata: {
        isVip: nextVip,
      },
    });

    broadcastUpdate('user:updated');
    res.json({
      ok: true,
      isVip: nextVip,
      cardLast4: null,
      cardBrand: null,
      cardEncrypted: false,
    });
  });

  // Admin-Only (Either Admin): Reset Rider Forgotten Password AFTER verifying last 4 digits of last accepted payment, then send reset password to Rider in Supervisor Chat
  app.post('/api/admin/riders/:id/reset-password', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const riderRow = db
      .prepare("SELECT id, name, phone, cardLast4, cardBrand FROM users WHERE id = ? AND role = 'rider'")
      .get(id) as
      | { id: string; name: string; phone: string; cardLast4?: string | null; cardBrand?: string | null }
      | undefined;
    if (!riderRow) {
      return res.status(404).json({ error: 'Rider account not found.' });
    }

    const { verifiedLast4, cashOnlyVerified, sendToSupervisorChat } = req.body || {};

    // Look up the last 4 digits from the rider's most recent accepted card ride first, falling back to stored cardLast4
    const lastPaidRide = db
      .prepare(
        "SELECT cardLast4 FROM rides WHERE riderId = ? AND paymentMethod = 'card' AND cardLast4 IS NOT NULL AND TRIM(cardLast4) != '' AND status IN ('completed', 'accepted', 'arrived', 'in_progress', 'at_stop') ORDER BY COALESCE(completedAt, createdAt) DESC LIMIT 1"
      )
      .get(id) as { cardLast4?: string | null } | undefined;

    const expectedLast4 = String(lastPaidRide?.cardLast4 || riderRow.cardLast4 || '')
      .replace(/\D/g, '')
      .slice(-4);
    const submittedLast4 =
      typeof verifiedLast4 === 'string' ? verifiedLast4.replace(/\D/g, '').slice(-4) : '';

    if (expectedLast4.length === 4) {
      if (submittedLast4.length !== 4 || submittedLast4 !== expectedLast4) {
        return res.status(400).json({
          error:
            'Verification Failed: The last 4 digits entered do not match the last accepted payment on file for this Rider.',
        });
      }
    } else if (cashOnlyVerified !== true) {
      return res.status(400).json({
        error:
          'No card payment is on file for this Rider. Check "Verified Cash-Only Rider (No Card on File)" to proceed with the password reset.',
      });
    }

    const tempPwd = `Rdr${crypto.randomBytes(3).toString('hex').toUpperCase()}9`;
    const nowIso = new Date().toISOString();
    db.prepare(
      'UPDATE users SET passwordHash = ?, mustChangePassword = 1, oneTimeResetPending = 1 WHERE id = ?'
    ).run(hashPassword(tempPwd), id);
    revokeRiderSessionsForUser(id);

    const threadKey = `pwreset-${id}`;
    if (sendToSupervisorChat !== false) {
      const chatText = `Rider Password Reset Verified & Completed by ${admin.name}: Your temporary one-time password is ${tempPwd}. Sign in on the Rider login screen and immediately set your new private password.`;
      const existingSession = db
        .prepare('SELECT threadKey FROM chat_sessions WHERE threadKey = ?')
        .get(threadKey) as { threadKey: string } | undefined;
      if (existingSession) {
        db.prepare(`
          UPDATE chat_sessions
          SET status = 'active', assignedAdminId = ?, assignedAdminName = ?, lastMessage = ?, updatedAt = ?
          WHERE threadKey = ?
        `).run(admin.id, admin.name, 'Rider password reset delivered by Supervisor.', nowIso, threadKey);
      } else {
        db.prepare(`
          INSERT INTO chat_sessions (
            threadKey, customerId, customerName, customerRole, rideId, lastMessage,
            status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
          ) VALUES (?, ?, ?, 'rider', NULL, ?, 'active', ?, ?, ?, ?, ?, ?)
        `).run(
          threadKey,
          id,
          `${riderRow.name} (Password Reset)`,
          'Rider password reset delivered by Supervisor.',
          admin.id,
          admin.name,
          admin.phone,
          nowIso,
          nowIso,
          nowIso
        );
      }
      db.prepare(`
        INSERT INTO chat_messages (
          id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
      `).run(
        makeId('chat'),
        threadKey,
        admin.id,
        `${admin.name} (Supervisor)`,
        admin.role,
        chatText,
        HIDDEN_ADMIN_CHAT_RELAY,
        nowIso
      );
    }

    logAdminActivity({
      admin,
      category: 'security_auth',
      action: 'Rider Forgotten Password Reset Verified & Issued',
      targetType: 'rider',
      targetId: id,
      targetName: riderRow.name,
      summary: `Verified last accepted payment (${expectedLast4 ? `•••• ${expectedLast4}` : 'Cash-only account'}) and issued a temporary reset password to ${riderRow.name} via Supervisor Chat (password value never logged).`,
      metadata: {
        verifiedPaymentMethod: expectedLast4 ? 'card' : 'cash_only',
        sentToSupervisorChat: sendToSupervisorChat !== false,
      },
    });

    broadcastUpdate('rider:password_reset');
    res.json({
      ok: true,
      riderId: id,
      riderName: riderRow.name,
      temporaryPassword: tempPwd,
      threadKey,
      sentToSupervisorChat: sendToSupervisorChat !== false,
    });
  });

  // Main Admin Jack Hardy (admin-2) ONLY: Update own personal information & password upon publishing
  app.patch('/api/admin/my-profile', (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const existingUser = db.prepare('SELECT * FROM users WHERE id = ?').get(admin.id) as
      | Record<string, unknown>
      | undefined;
    if (!existingUser) return res.status(404).json({ error: 'Main Admin account not found.' });

    const body = (req.body || {}) as Record<string, unknown>;
    const nextName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 120)
        : String(existingUser.name || 'Jack Hardy');
    const nextEmail =
      typeof body.email === 'string' && body.email.trim()
        ? body.email.trim().toLowerCase().slice(0, 160)
        : String(existingUser.email || '');
    const nextHome =
      typeof body.homeAddress === 'string'
        ? body.homeAddress.trim().slice(0, 240)
        : String(existingUser.homeAddress || '');

    let passwordUpdated = false;
    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      const pwdCheck = validatePasswordStrength(body.newPassword);
      if (!pwdCheck.valid) {
        return res.status(400).json({
          error: `New password does not meet security requirements: ${pwdCheck.errors.join(' ')}`,
        });
      }
      db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?').run(
        hashPassword(body.newPassword),
        admin.id
      );
      passwordUpdated = true;
    }

    db.prepare(
      'UPDATE users SET name = ?, email = ?, homeAddress = ? WHERE id = ?'
    ).run(nextName, nextEmail, nextHome, admin.id);

    // Keep Jack's linked driver record in sync
    const existingDriver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(admin.id) as
      | Record<string, unknown>
      | undefined;
    if (existingDriver) {
      const nextMake =
        typeof body.vehicleMake === 'string' && body.vehicleMake.trim()
          ? body.vehicleMake.trim().slice(0, 60)
          : String(existingDriver.vehicleMake || '');
      const nextModel =
        typeof body.vehicleModel === 'string' && body.vehicleModel.trim()
          ? body.vehicleModel.trim().slice(0, 60)
          : String(existingDriver.vehicleModel || '');
      const nextYear =
        typeof body.vehicleYear === 'number' && Number.isFinite(body.vehicleYear)
          ? Math.round(body.vehicleYear)
          : Number(existingDriver.vehicleYear || 2024);
      const nextColor =
        typeof body.vehicleColor === 'string' && body.vehicleColor.trim()
          ? body.vehicleColor.trim().slice(0, 40)
          : String(existingDriver.vehicleColor || '');
      const nextPlate =
        typeof body.licensePlate === 'string' && body.licensePlate.trim()
          ? body.licensePlate.trim().toUpperCase().slice(0, 24)
          : String(existingDriver.licensePlate || '');

      db.prepare(`
        UPDATE drivers
        SET name = ?, vehicleMake = ?, vehicleModel = ?, vehicleYear = ?, vehicleColor = ?, licensePlate = ?
        WHERE userId = ?
      `).run(nextName, nextMake, nextModel, nextYear, nextColor, nextPlate, admin.id);
    }

    logAdminActivity({
      admin,
      category: 'security_auth',
      action: 'Main Admin Updated Personal Profile',
      targetType: 'admin',
      targetId: admin.id,
      targetName: nextName,
      summary: `Main Admin updated personal account details${passwordUpdated ? ' and rotated login password' : ''}.`,
      metadata: { passwordUpdated },
    });

    broadcastUpdate('user:updated');
    res.json({
      ok: true,
      name: nextName,
      email: nextEmail,
      homeAddress: nextHome,
      passwordUpdated,
    });
  });

  // Admin-Only: Update Driver Onboarding 2-Checkmark Queue Permissions (Driver = Regular Rides, VIP Rides = Any & All)
  app.post('/api/admin/drivers/:id/queue-permissions', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const driver = db.prepare('SELECT userId, name, regularRidesApproved, vipRidesApproved, vipOnly FROM drivers WHERE userId = ?').get(id) as
      | { userId: string; name: string; regularRidesApproved?: number; vipRidesApproved?: number; vipOnly?: number }
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    const body = (req.body || {}) as Record<string, unknown>;
    const isCoreSupervisor = isSupervisorVetSrDriver(id);
    const nextVipOnly =
      typeof body.vipOnly === 'boolean' ? body.vipOnly : Boolean(driver.vipOnly);
    const nextRegular = nextVipOnly
      ? false
      : isCoreSupervisor
        ? true
        : typeof body.regularRidesApproved === 'boolean'
          ? body.regularRidesApproved
          : Boolean(driver.regularRidesApproved ?? 1);
    const nextVip = nextVipOnly
      ? true
      : isCoreSupervisor
        ? true
        : typeof body.vipRidesApproved === 'boolean'
          ? body.vipRidesApproved
          : Boolean(driver.vipRidesApproved ?? 0);

    db.prepare(
      'UPDATE drivers SET regularRidesApproved = ?, vipRidesApproved = ?, vipOnly = ? WHERE userId = ?'
    ).run(nextRegular ? 1 : 0, nextVip ? 1 : 0, nextVipOnly ? 1 : 0, id);

    const queueSummary = nextVipOnly
      ? 'VIP Only (ONLY VIP Rides — No Regular Rides)'
      : nextRegular && nextVip
        ? 'Driver + VIP Rides (Any & All Rides)'
        : nextRegular
          ? 'Driver ONLY (Regular Rides Only — No VIP)'
          : nextVip
            ? 'VIP Checked Only (Requires BOTH Driver + VIP or VIP Only for dispatch)'
            : 'No Active Ride Queues';

    logAdminActivity({
      admin,
      category: 'onboarding_docs',
      action: 'Driver Queue Permissions Updated',
      targetType: 'driver',
      targetId: id,
      targetName: driver.name,
      summary: `Updated onboarding queue checkmarks for ${driver.name}: ${queueSummary}.`,
      metadata: {
        regularRidesApproved: nextRegular,
        vipRidesApproved: nextVip,
        vipOnly: nextVipOnly,
      },
    });

    broadcastUpdate('driver:queue_permissions');
    res.json({
      ok: true,
      regularRidesApproved: nextRegular,
      vipRidesApproved: nextVip,
      vipOnly: nextVipOnly,
      vipQueueEligible: isDriverVipQueueEligible({
        userId: id,
        regularRidesApproved: nextRegular,
        vipRidesApproved: nextVip,
        vipOnly: nextVipOnly,
      }),
      regularQueueEligible: isDriverRegularQueueEligible({
        userId: id,
        regularRidesApproved: nextRegular,
        vipOnly: nextVipOnly,
      }),
    });
  });

  // Main Supervisor Only (Jack Hardy): Review Cancellation Log Entry (No Child Seat / No Show)
  app.post('/api/admin/cancellations/:id/review', (req, res) => {
    const { id } = req.params;
    const { notes } = req.body || {};
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const cleanNotes = String(notes || 'Reviewed & approved').trim();
    const cancelRow = db
      .prepare('SELECT riderName, reason, feeCharged FROM cancellation_logs WHERE id = ?')
      .get(id) as { riderName: string; reason: string; feeCharged: number } | undefined;

    db.prepare(
      'UPDATE cancellation_logs SET reviewedByAdminId = ?, reviewedAt = ?, adminNotes = ? WHERE id = ?'
    ).run(admin.id, new Date().toISOString(), cleanNotes, id);

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Cancellation Log Reviewed',
      targetType: 'ride',
      targetId: id,
      targetName: cancelRow?.riderName || id,
      summary: `Reviewed cancellation log ${id} (${cancelRow?.reason || 'cancellation'}, fee $${round2(Number(cancelRow?.feeCharged || 0)).toFixed(2)}).`,
      reason: cleanNotes,
    });

    broadcastUpdate('cancellation:reviewed');
    res.json({ ok: true });
  });

  // Admin-Only Onboarding Portal: Supports Classification ('driver_only' | 'admin_only' | 'driver_and_admin')
  // Uses telephone number on file as username; passwords are created at FIRST LOGIN (never pre-assigned).
  app.post('/api/admin/drivers/onboard', (req, res) => {
    const {
      classification,
      name,
      email,
      phone,
      vehicleMake,
      vehicleModel,
      vehicleYear,
      vehicleColor,
      licensePlate,
      driverLicenseNumber,
      driverDob,
      licenseVerified,
      licenseFileName,
      licenseExpiry,
      insuranceCompanyName,
      insurancePolicyNumber,
      insuranceCoverageStart,
      insuranceVerified,
      insuranceFileName,
      insuranceExpiry,
      registrationVerified,
      registrationFileName,
      registrationExpiry,
      subcontractorAcknowledged,
      regularRidesApproved,
      vipRidesApproved,
      vipOnly,
      referredByName,
      referredByEmployee,
    } = req.body || {};

    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const cleanClassification: 'driver_only' | 'admin_only' | 'driver_and_admin' =
      classification === 'admin_only' || classification === 'driver_and_admin'
        ? classification
        : 'driver_only';
    const needsDriverRecord = cleanClassification !== 'admin_only';
    const isAdminAccount =
      cleanClassification === 'admin_only' || cleanClassification === 'driver_and_admin';

    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
    const normPhone = normalizePhoneDigits(cleanPhone);
    const rawEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanEmail = rawEmail || `${normPhone}@247ridesmansfield.com`;
    const cleanDlNum = typeof driverLicenseNumber === 'string' ? driverLicenseNumber.trim() : '';
    const cleanDob = typeof driverDob === 'string' ? driverDob.trim() : '';
    const cleanLicExp = typeof licenseExpiry === 'string' ? licenseExpiry.trim() : '';
    const cleanInsName = typeof insuranceCompanyName === 'string' ? insuranceCompanyName.trim() : '';
    const cleanInsPolicy = typeof insurancePolicyNumber === 'string' ? insurancePolicyNumber.trim() : '';
    const cleanInsStart = typeof insuranceCoverageStart === 'string' ? insuranceCoverageStart.trim() : '';
    const cleanInsExp = typeof insuranceExpiry === 'string' ? insuranceExpiry.trim() : '';
    const cleanRegExp = typeof registrationExpiry === 'string' ? registrationExpiry.trim() : '';

    if (!cleanName || normPhone.length < 7) {
      return res.status(400).json({
        error: 'Full name and a valid telephone number (used as login username) are required.',
      });
    }

    if (needsDriverRecord) {
      if (!cleanDlNum || !parseIsoDateParts(cleanDob) || !parseIsoDateParts(cleanLicExp)) {
        return res.status(400).json({
          error:
            "Driver's License Number, valid Birthdate (YYYY-MM-DD), and valid License Expiration Date are required.",
        });
      }
      if (
        !cleanInsName ||
        !cleanInsPolicy ||
        !parseIsoDateParts(cleanInsStart) ||
        !parseIsoDateParts(cleanInsExp)
      ) {
        return res.status(400).json({
          error:
            'Insurance Company Name, Policy Number, Coverage Start Date, and Coverage Expiration Date are required.',
        });
      }
      if (!parseIsoDateParts(cleanRegExp)) {
        return res.status(400).json({
          error: 'Valid Vehicle Registration Expiration Date is required.',
        });
      }
      if (!licenseVerified || !insuranceVerified || !registrationVerified) {
        return res.status(400).json({
          error:
            "Admin must click Verified (seen in person) for Driver's License, Auto Insurance, and Vehicle Registration.",
        });
      }
      if (!subcontractorAcknowledged) {
        return res.status(400).json({
          error:
            'Independent Sub-Contractor terms must be confirmed (driver responsible for own insurance, car fees, repairs, maintenance, and taxes; no benefits available).',
        });
      }
    }

    // Ensure telephone number is unique across ALL Drivers and Admins (since telephone number is the login username!)
    const existingStaff = db
      .prepare("SELECT id, name, email, phone, role FROM users WHERE role IN ('driver', 'admin', 'co_admin')")
      .all() as Array<{ id: string; name: string; email: string; phone: string; role: string }>;
    for (const existing of existingStaff) {
      if (normalizePhoneDigits(existing.phone) === normPhone) {
        return res.status(409).json({
          error: `An existing ${existing.role === 'driver' ? 'driver' : 'admin'} account (${existing.name}) already uses telephone number ${cleanPhone}.`,
        });
      }
    }

    const id = makeId(cleanClassification === 'admin_only' ? 'admin' : 'driver');
    const now = new Date().toISOString();
    const userRole: UserRole = isAdminAccount ? 'co_admin' : 'driver';
    const adminTitle =
      cleanClassification === 'admin_only'
        ? 'Operations Admin'
        : cleanClassification === 'driver_and_admin'
          ? 'Driver & Admin'
          : null;
    const isAlsoDriver = cleanClassification === 'driver_and_admin' ? 1 : 0;

    // ALL onboarded drivers & admins create their own private password on FIRST LOGIN (passwordHash = NULL).
    db.prepare(`
      INSERT INTO users (
        id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress,
        cardLast4, cardBrand, seniorDiscount, militaryDiscount, preferredDriverId,
        isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee,
        passwordHash, mustChangePassword, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', NULL, NULL, 0, 0, NULL, 0, 0, 0, ?, ?, NULL, 0, ?)
    `).run(
      id,
      cleanName,
      cleanPhone,
      cleanEmail,
      userRole,
      adminTitle,
      isAlsoDriver,
      referredByName ? String(referredByName).trim() : null,
      referredByEmployee ? String(referredByEmployee).trim() : null,
      now
    );

    const classificationLabel =
      cleanClassification === 'admin_only'
        ? 'Admin Only'
        : cleanClassification === 'driver_and_admin'
          ? 'Driver & Admin'
          : 'Driver Only';

    if (!needsDriverRecord) {
      logAdminActivity({
        admin,
        category: 'onboarding_docs',
        action: 'New Admin Onboarded (Admin Only)',
        targetType: 'admin',
        targetId: id,
        targetName: cleanName,
        summary: `Onboarded ${cleanName} as ${classificationLabel} using telephone username ${cleanPhone}. Password will be created on first login.`,
        reason: 'Admin Portal Onboarding — Admin Only classification',
        metadata: {
          classification: cleanClassification,
          phoneUsername: cleanPhone,
          firstLoginPasswordSetup: true,
        },
      });

      broadcastUpdate('driver:onboarded');
      return res.json({
        ok: true,
        driverId: id,
        userId: id,
        driverName: cleanName,
        classification: cleanClassification,
        email: cleanEmail,
        phone: cleanPhone,
        firstLoginPasswordSetup: true,
        docsExpiredLocked: false,
      });
    }

    const isAutoVipSupervisorPhone = normPhone === '6145124390' || normPhone === '8636143476';
    const driverVipOnlyFlag = vipOnly === true ? 1 : 0;
    const driverRegularQueueFlag = driverVipOnlyFlag === 1 ? 0 : regularRidesApproved === false ? 0 : 1;
    const driverVipQueueFlag =
      driverVipOnlyFlag === 1 || vipRidesApproved === true || isAutoVipSupervisorPhone ? 1 : 0;

    db.prepare(`
      INSERT INTO drivers (
        userId, name, phone, isAdminDriver, adminTitle, vehicleMake, vehicleModel, vehicleYear,
        vehicleColor, licensePlate, status, queuePosition, lat, lng, ratingAvg, ratingCount,
        defaultNavApp, isApproved, regularRidesApproved, vipRidesApproved, vipOnly,
        inPersonVerifiedByAdmin, inPersonVerifiedAt,
        driverLicenseNumber, driverDob,
        insuranceCompanyName, insurancePolicyNumber, insuranceCoverageStart, docsExpiredLocked,
        employmentStatus, employmentStatusReason,
        employmentStatusUpdatedBy, employmentStatusUpdatedAt, blockedFromAllApps, subcontractorAcknowledged,
        licenseDocStatus, licenseExpiry, licenseFileName,
        insuranceDocStatus, insuranceExpiry, insuranceFileName,
        registrationDocStatus, registrationExpiry, registrationFileName
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, 'offline', 99, 40.7584, -82.5154, 5.0, 0,
        'google_maps', 1, ?, ?, ?,
        ?, ?,
        ?, ?,
        ?, ?, ?, 0,
        'active', ?,
        ?, ?, 0, 1,
        'verified', ?, ?,
        'verified', ?, ?,
        'verified', ?, ?
      )
    `).run(
      id,
      cleanName,
      cleanPhone,
      cleanClassification === 'driver_and_admin' ? 1 : 0,
      adminTitle,
      String(vehicleMake || 'Sedan').trim(),
      String(vehicleModel || 'Standard').trim(),
      Number(vehicleYear) || 2024,
      String(vehicleColor || 'Silver').trim(),
      String(licensePlate || 'OH-247-NEW').trim(),
      driverRegularQueueFlag,
      driverVipQueueFlag,
      driverVipOnlyFlag,
      admin.name,
      now,
      cleanDlNum,
      cleanDob,
      cleanInsName,
      cleanInsPolicy,
      cleanInsStart,
      `New Hire onboarded by Admin via Onboarding Portal (${classificationLabel} · Telephone Username: ${cleanPhone})`,
      admin.name,
      now,
      cleanLicExp,
      String(licenseFileName || `DL_${cleanDlNum}_Verified.pdf`).trim(),
      cleanInsExp,
      String(insuranceFileName || `${cleanInsName}_${cleanInsPolicy}.pdf`).trim(),
      cleanRegExp,
      String(registrationFileName || 'AdminOnly_Registration_Verified.pdf').trim()
    );

    // Immediately enforce expiration checks & generate 45/35/25/15/5-day reminders (or auto-lock if any date is already expired)
    const { remindersByDriver } = evaluateAndEnforceDriverDocuments(id);
    const updatedDriver = db
      .prepare('SELECT status, docsExpiredLocked FROM drivers WHERE userId = ?')
      .get(id) as { status: string; docsExpiredLocked: number } | undefined;

    logAdminActivity({
      admin,
      category: 'onboarding_docs',
      action:
        cleanClassification === 'driver_and_admin'
          ? 'New Driver & Admin Onboarded'
          : 'New Driver Onboarded',
      targetType: 'driver',
      targetId: id,
      targetName: cleanName,
      summary: `Onboarded ${cleanName} (${classificationLabel} · Username: ${cleanPhone}) via Onboarding Portal with verified DL# ${cleanDlNum} (exp ${cleanLicExp}), ${cleanInsName} Policy ${cleanInsPolicy} (exp ${cleanInsExp}), Registration (exp ${cleanRegExp}). Password will be created on first login.`,
      reason: 'In-person document verification & Independent Sub-Contractor agreement confirmed',
      metadata: {
        classification: cleanClassification,
        phoneUsername: cleanPhone,
        firstLoginPasswordSetup: true,
        licenseExpiry: cleanLicExp,
        insuranceExpiry: cleanInsExp,
        registrationExpiry: cleanRegExp,
        docsExpiredLocked: Boolean(updatedDriver?.docsExpiredLocked),
      },
    });

    broadcastUpdate('driver:onboarded');
    res.json({
      ok: true,
      driverId: id,
      userId: id,
      driverName: cleanName,
      classification: cleanClassification,
      email: cleanEmail,
      phone: cleanPhone,
      firstLoginPasswordSetup: true,
      mustChangePassword: false,
      docsExpiredLocked: Boolean(updatedDriver?.docsExpiredLocked),
      status: updatedDriver?.status || 'offline',
      documentReminders: remindersByDriver.get(id) || [],
    });
  });

  // Main Admin Jack ONLY: Edit Existing Active or Inactive Staff Member (Corrections, Classification Changes, Reactivation/Deactivation)
  app.patch('/api/admin/staff/:id', (req, res) => {
    const { id } = req.params;
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const existingUser = db
      .prepare("SELECT * FROM users WHERE id = ? AND role IN ('driver', 'admin', 'co_admin')")
      .get(id) as Record<string, unknown> | undefined;
    if (!existingUser) {
      return res.status(404).json({ error: 'Staff member not found.' });
    }

    const existingDriver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;

    const body = (req.body || {}) as Record<string, unknown>;
    const isJack = id === 'admin-2';

    const requestedClass = body.classification;
    const cleanClassification: 'driver_only' | 'admin_only' | 'driver_and_admin' =
      requestedClass === 'admin_only' ||
      requestedClass === 'driver_and_admin' ||
      requestedClass === 'driver_only'
        ? requestedClass
        : existingUser.role === 'driver'
          ? 'driver_only'
          : existingDriver && Boolean(existingUser.isAlsoDriver || existingDriver.isApproved)
            ? 'driver_and_admin'
            : 'admin_only';

    if (isJack && cleanClassification === 'driver_only') {
      return res.status(400).json({
        error: 'Main Admin Jack Hardy cannot be downgraded to Driver Only.',
      });
    }

    const cleanName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 120)
        : String(existingUser.name || '');
    const cleanPhone =
      typeof body.phone === 'string' && body.phone.trim()
        ? body.phone.trim().slice(0, 40)
        : String(existingUser.phone || '');
    const normPhone = normalizePhoneDigits(cleanPhone);
    if (!cleanName || normPhone.length < 7) {
      return res.status(400).json({ error: 'Full name and a valid telephone number are required.' });
    }

    // Ensure telephone number uniqueness across staff
    const otherStaff = db
      .prepare("SELECT id, name, phone FROM users WHERE id != ? AND role IN ('driver', 'admin', 'co_admin')")
      .all(id) as Array<{ id: string; name: string; phone: string }>;
    for (const st of otherStaff) {
      if (normalizePhoneDigits(st.phone) === normPhone) {
        return res.status(409).json({
          error: `Another staff account (${st.name}) already uses telephone number ${cleanPhone}.`,
        });
      }
    }

    const cleanEmail =
      typeof body.email === 'string' && body.email.trim()
        ? body.email.trim().toLowerCase().slice(0, 160)
        : String(existingUser.email || `${normPhone}@247ridesmansfield.com`);

    const nextActive = typeof body.isActive === 'boolean' ? body.isActive : !Boolean(existingUser.isBanned);
    if (isJack && !nextActive) {
      return res.status(400).json({ error: 'Main Admin Jack Hardy cannot be deactivated.' });
    }

    const needsDriverRecord = cleanClassification !== 'admin_only';
    const isAdminAccount =
      cleanClassification === 'admin_only' || cleanClassification === 'driver_and_admin';
    const nextUserRole: UserRole = isJack ? 'admin' : isAdminAccount ? 'co_admin' : 'driver';
    const nextAdminTitle = isJack
      ? String(existingUser.adminTitle || 'Supervisor')
      : cleanClassification === 'admin_only'
        ? 'Operations Admin'
        : cleanClassification === 'driver_and_admin'
          ? 'Driver & Admin'
          : null;
    const nextIsAlsoDriver = cleanClassification === 'driver_and_admin' ? 1 : 0;
    const nowIso = new Date().toISOString();

    db.prepare(`
      UPDATE users
      SET name = ?, phone = ?, email = ?, role = ?, adminTitle = ?, isAlsoDriver = ?, isBanned = ?
      WHERE id = ?
    `).run(
      cleanName,
      cleanPhone,
      cleanEmail,
      nextUserRole,
      nextAdminTitle,
      nextIsAlsoDriver,
      nextActive ? 0 : 1,
      id
    );

    if (!nextActive) {
      revokeAdminSessionsForUser(id);
      revokeSessionsForUser(id);
    }

    if (needsDriverRecord) {
      const nextMake =
        typeof body.vehicleMake === 'string' && body.vehicleMake.trim()
          ? body.vehicleMake.trim().slice(0, 60)
          : String(existingDriver?.vehicleMake || 'Sedan');
      const nextModel =
        typeof body.vehicleModel === 'string' && body.vehicleModel.trim()
          ? body.vehicleModel.trim().slice(0, 60)
          : String(existingDriver?.vehicleModel || 'Standard');
      const nextYear =
        typeof body.vehicleYear === 'number' && Number.isFinite(body.vehicleYear)
          ? Math.round(body.vehicleYear)
          : typeof body.vehicleYear === 'string' && Number(body.vehicleYear)
            ? Math.round(Number(body.vehicleYear))
            : Number(existingDriver?.vehicleYear || 2024);
      const nextColor =
        typeof body.vehicleColor === 'string' && body.vehicleColor.trim()
          ? body.vehicleColor.trim().slice(0, 40)
          : String(existingDriver?.vehicleColor || 'Silver');
      const nextPlate =
        typeof body.licensePlate === 'string' && body.licensePlate.trim()
          ? body.licensePlate.trim().toUpperCase().slice(0, 24)
          : String(existingDriver?.licensePlate || 'OH-247-DRV');
      const nextDlNum =
        typeof body.driverLicenseNumber === 'string'
          ? body.driverLicenseNumber.trim().slice(0, 40)
          : String(existingDriver?.driverLicenseNumber || '');
      const nextDob =
        typeof body.driverDob === 'string'
          ? body.driverDob.trim().slice(0, 20)
          : String(existingDriver?.driverDob || '1990-01-01');
      const nextLicExp =
        typeof body.licenseExpiry === 'string' && body.licenseExpiry.trim()
          ? body.licenseExpiry.trim().slice(0, 20)
          : String(existingDriver?.licenseExpiry || '2028-12-31');
      const nextInsComp =
        typeof body.insuranceCompanyName === 'string'
          ? body.insuranceCompanyName.trim().slice(0, 80)
          : String(existingDriver?.insuranceCompanyName || '');
      const nextInsPolicy =
        typeof body.insurancePolicyNumber === 'string'
          ? body.insurancePolicyNumber.trim().slice(0, 60)
          : String(existingDriver?.insurancePolicyNumber || '');
      const nextInsStart =
        typeof body.insuranceCoverageStart === 'string' && body.insuranceCoverageStart.trim()
          ? body.insuranceCoverageStart.trim().slice(0, 20)
          : String(existingDriver?.insuranceCoverageStart || '2026-01-01');
      const nextInsExp =
        typeof body.insuranceExpiry === 'string' && body.insuranceExpiry.trim()
          ? body.insuranceExpiry.trim().slice(0, 20)
          : String(existingDriver?.insuranceExpiry || '2028-12-31');
      const nextRegExp =
        typeof body.registrationExpiry === 'string' && body.registrationExpiry.trim()
          ? body.registrationExpiry.trim().slice(0, 20)
          : String(existingDriver?.registrationExpiry || '2028-12-31');

      const isAutoVipPhone = normPhone === '6145124390' || normPhone === '8636143476';
      const nextVipOnly =
        typeof body.vipOnly === 'boolean'
          ? body.vipOnly
            ? 1
            : 0
          : existingDriver
            ? Number(existingDriver.vipOnly ?? 0)
            : 0;
      const nextRegular = nextVipOnly === 1
        ? 0
        : typeof body.regularRidesApproved === 'boolean'
          ? body.regularRidesApproved
            ? 1
            : 0
          : existingDriver
            ? Number(existingDriver.regularRidesApproved ?? 1)
            : 1;
      const nextVip = nextVipOnly === 1 || isAutoVipPhone
        ? 1
        : typeof body.vipRidesApproved === 'boolean'
          ? body.vipRidesApproved
            ? 1
            : 0
          : existingDriver
            ? Number(existingDriver.vipRidesApproved ?? 0)
            : 0;

      const nextEmpStatus: 'active' | 'temp_driver' | 'voluntary_quit' | 'suspended' | 'terminated' =
        nextActive
          ? 'active'
          : body.employmentStatus === 'temp_driver' ||
              body.employmentStatus === 'voluntary_quit' ||
              body.employmentStatus === 'suspended' ||
              body.employmentStatus === 'terminated'
            ? body.employmentStatus
            : 'terminated';
      const clearPaymentLock = body.clearPaymentLock === true;
      const shouldBlockApps = !nextActive && nextEmpStatus === 'terminated' ? 1 : 0;

      if (existingDriver) {
        db.prepare(`
          UPDATE drivers
          SET name = ?, phone = ?, isAdminDriver = ?, adminTitle = ?,
              vehicleMake = ?, vehicleModel = ?, vehicleYear = ?, vehicleColor = ?, licensePlate = ?,
              driverLicenseNumber = ?, driverDob = ?, licenseExpiry = ?, licenseDocStatus = 'verified',
              insuranceCompanyName = ?, insurancePolicyNumber = ?, insuranceCoverageStart = ?, insuranceExpiry = ?, insuranceDocStatus = 'verified',
              registrationExpiry = ?, registrationDocStatus = 'verified',
              regularRidesApproved = ?, vipRidesApproved = ?, vipOnly = ?,
              isApproved = ?, employmentStatus = ?, blockedFromAllApps = ?,
              employmentStatusUpdatedBy = ?, employmentStatusUpdatedAt = ?,
              dailyCashCollected = CASE WHEN ? = 1 THEN 0 ELSE dailyCashCollected END,
              dailyCompanyShare = CASE WHEN ? = 1 THEN 0 ELSE dailyCompanyShare END,
              status = CASE
                WHEN ? = 0 THEN 'offline'
                WHEN ? = 1 AND status = 'locked_cash_owed' THEN 'offline'
                ELSE status
              END,
              queuePosition = CASE WHEN ? = 0 THEN 99 ELSE queuePosition END
          WHERE userId = ?
        `).run(
          cleanName,
          cleanPhone,
          cleanClassification === 'driver_and_admin' ? 1 : 0,
          nextAdminTitle,
          nextMake,
          nextModel,
          nextYear,
          nextColor,
          nextPlate,
          nextDlNum,
          nextDob,
          nextLicExp,
          nextInsComp,
          nextInsPolicy,
          nextInsStart,
          nextInsExp,
          nextRegExp,
          nextRegular,
          nextVip,
          nextVipOnly,
          nextActive ? 1 : 0,
          nextEmpStatus,
          shouldBlockApps,
          admin.name,
          nowIso,
          clearPaymentLock ? 1 : 0,
          clearPaymentLock ? 1 : 0,
          nextActive ? 1 : 0,
          clearPaymentLock ? 1 : 0,
          nextActive ? 1 : 0,
          id
        );
      } else {
        db.prepare(`
          INSERT INTO drivers (
            userId, name, phone, isAdminDriver, adminTitle, vehicleMake, vehicleModel, vehicleYear,
            vehicleColor, licensePlate, status, queuePosition, lat, lng, ratingAvg, ratingCount,
            defaultNavApp, isApproved, regularRidesApproved, vipRidesApproved, vipOnly,
            inPersonVerifiedByAdmin, inPersonVerifiedAt,
            driverLicenseNumber, driverDob,
            insuranceCompanyName, insurancePolicyNumber, insuranceCoverageStart, docsExpiredLocked,
            employmentStatus, employmentStatusReason,
            employmentStatusUpdatedBy, employmentStatusUpdatedAt, blockedFromAllApps, subcontractorAcknowledged,
            licenseDocStatus, licenseExpiry, licenseFileName,
            insuranceDocStatus, insuranceExpiry, insuranceFileName,
            registrationDocStatus, registrationExpiry, registrationFileName
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, 'offline', 99, 40.7584, -82.5154, 5.0, 0,
            'google_maps', ?, ?, ?, ?,
            ?, ?,
            ?, ?,
            ?, ?, ?, 0,
            ?, ?,
            ?, ?, ?, 1,
            'verified', ?, 'AdminVerified_DL.pdf',
            'verified', ?, 'AdminVerified_Ins.pdf',
            'verified', ?, 'AdminVerified_Reg.pdf'
          )
        `).run(
          id,
          cleanName,
          cleanPhone,
          cleanClassification === 'driver_and_admin' ? 1 : 0,
          nextAdminTitle,
          nextMake,
          nextModel,
          nextYear,
          nextColor,
          nextPlate,
          nextActive ? 1 : 0,
          nextRegular,
          nextVip,
          nextVipOnly,
          admin.name,
          nowIso,
          nextDlNum,
          nextDob,
          nextInsComp,
          nextInsPolicy,
          nextInsStart,
          nextEmpStatus,
          `Classification updated to ${cleanClassification} by ${admin.name}`,
          admin.name,
          nowIso,
          nextActive ? 0 : 1,
          nextLicExp,
          nextInsExp,
          nextRegExp
        );
      }
      evaluateAndEnforceDriverDocuments(id);
      normalizeQueueOrdering();
    } else if (existingDriver) {
      // Switched to Admin Only: disable driver dispatch while preserving Admin access
      db.prepare(`
        UPDATE drivers
        SET name = ?, phone = ?, isAdminDriver = 0, adminTitle = ?, isApproved = 0,
            status = 'offline', queuePosition = 99,
            employmentStatus = ?, blockedFromAllApps = ?
        WHERE userId = ?
      `).run(
        cleanName,
        cleanPhone,
        nextAdminTitle,
        nextActive ? 'active' : 'terminated',
        nextActive ? 0 : 1,
        id
      );
      revokeSessionsForUser(id);
      normalizeQueueOrdering();
    }

    logAdminActivity({
      admin,
      category: 'onboarding_docs',
      action: 'Updated Existing Staff Record',
      targetType: needsDriverRecord ? 'driver' : 'admin',
      targetId: id,
      targetName: cleanName,
      summary: `Updated staff member ${cleanName} (${cleanClassification} · ${nextActive ? 'ACTIVE' : 'INACTIVE'} · Phone: ${cleanPhone}).`,
      metadata: {
        classification: cleanClassification,
        isActive: nextActive,
      },
    });

    broadcastUpdate('driver:updated');
    res.json({
      ok: true,
      id,
      name: cleanName,
      phone: cleanPhone,
      classification: cleanClassification,
      isActive: nextActive,
    });
  });

  // Admin Onboarding Portal: Update & Verify Driver's License, Birthdate, Expiration, Auto Insurance & Registration
  // Immediately auto-locks if any document is expired, or auto-unlocks when all expired documents are updated & verified by Admin.
  app.post('/api/admin/drivers/:id/update-documents', (req, res) => {
    const { id } = req.params;
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const existing = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) return res.status(404).json({ error: 'Driver not found.' });

    const {
      driverLicenseNumber,
      driverDob,
      licenseExpiry,
      licenseVerified,
      insuranceCompanyName,
      insurancePolicyNumber,
      insuranceCoverageStart,
      insuranceExpiry,
      insuranceVerified,
      registrationExpiry,
      registrationVerified,
    } = req.body || {};

    const cleanDlNum =
      typeof driverLicenseNumber === 'string' && driverLicenseNumber.trim()
        ? driverLicenseNumber.trim()
        : String(existing.driverLicenseNumber || '');
    const cleanDob =
      typeof driverDob === 'string' && driverDob.trim()
        ? driverDob.trim()
        : String(existing.driverDob || '');
    const cleanLicExp =
      typeof licenseExpiry === 'string' && licenseExpiry.trim()
        ? licenseExpiry.trim()
        : String(existing.licenseExpiry || '');
    const cleanInsName =
      typeof insuranceCompanyName === 'string' && insuranceCompanyName.trim()
        ? insuranceCompanyName.trim()
        : String(existing.insuranceCompanyName || '');
    const cleanInsPolicy =
      typeof insurancePolicyNumber === 'string' && insurancePolicyNumber.trim()
        ? insurancePolicyNumber.trim()
        : String(existing.insurancePolicyNumber || '');
    const cleanInsStart =
      typeof insuranceCoverageStart === 'string' && insuranceCoverageStart.trim()
        ? insuranceCoverageStart.trim()
        : String(existing.insuranceCoverageStart || '');
    const cleanInsExp =
      typeof insuranceExpiry === 'string' && insuranceExpiry.trim()
        ? insuranceExpiry.trim()
        : String(existing.insuranceExpiry || '');
    const cleanRegExp =
      typeof registrationExpiry === 'string' && registrationExpiry.trim()
        ? registrationExpiry.trim()
        : String(existing.registrationExpiry || '');

    if (!cleanDlNum || !parseIsoDateParts(cleanDob) || !parseIsoDateParts(cleanLicExp)) {
      return res.status(400).json({
        error: "Valid Driver's License Number, Birthdate, and License Expiration Date are required.",
      });
    }
    if (
      !cleanInsName ||
      !cleanInsPolicy ||
      !parseIsoDateParts(cleanInsStart) ||
      !parseIsoDateParts(cleanInsExp)
    ) {
      return res.status(400).json({
        error:
          'Valid Insurance Company Name, Policy Number, Coverage Start Date, and Coverage Expiration Date are required.',
      });
    }
    if (!parseIsoDateParts(cleanRegExp)) {
      return res.status(400).json({
        error: 'Valid Vehicle Registration Expiration Date is required.',
      });
    }
    if (!licenseVerified || !insuranceVerified || !registrationVerified) {
      return res.status(400).json({
        error:
          "Admin must check Verified (seen in person) for Driver's License, Auto Insurance, and Vehicle Registration.",
      });
    }

    const now = new Date().toISOString();
    const licDays = computeDaysUntilIsoDate(cleanLicExp) ?? -1;
    const insDays = computeDaysUntilIsoDate(cleanInsExp) ?? -1;
    const regDays = computeDaysUntilIsoDate(cleanRegExp) ?? -1;

    db.prepare(`
      UPDATE drivers
      SET
        driverLicenseNumber = ?,
        driverDob = ?,
        licenseExpiry = ?,
        licenseDocStatus = ?,
        insuranceCompanyName = ?,
        insurancePolicyNumber = ?,
        insuranceCoverageStart = ?,
        insuranceExpiry = ?,
        insuranceDocStatus = ?,
        registrationExpiry = ?,
        registrationDocStatus = ?,
        inPersonVerifiedByAdmin = ?,
        inPersonVerifiedAt = ?
      WHERE userId = ?
    `).run(
      cleanDlNum,
      cleanDob,
      cleanLicExp,
      licDays <= 0 ? 'expired' : 'verified',
      cleanInsName,
      cleanInsPolicy,
      cleanInsStart,
      cleanInsExp,
      insDays <= 0 ? 'expired' : 'verified',
      cleanRegExp,
      regDays <= 0 ? 'expired' : 'verified',
      admin.name,
      now,
      id
    );

    const { remindersByDriver } = evaluateAndEnforceDriverDocuments(id);
    const refreshed = db
      .prepare('SELECT status, docsExpiredLocked FROM drivers WHERE userId = ?')
      .get(id) as { status: string; docsExpiredLocked: number } | undefined;

    logAdminActivity({
      admin,
      category: 'onboarding_docs',
      action: 'Driver Documents Updated & Verified',
      targetType: 'driver',
      targetId: id,
      targetName: String(existing.name),
      summary: `Updated & verified documents for ${String(existing.name)}: DL# ${cleanDlNum} (exp ${cleanLicExp}), ${cleanInsName} #${cleanInsPolicy} (exp ${cleanInsExp}), Reg (exp ${cleanRegExp}). Status: ${refreshed?.status || 'offline'}.`,
      reason: refreshed?.docsExpiredLocked
        ? 'Account remains auto-locked due to expired document date'
        : 'All required documents verified in person by Admin',
      metadata: {
        licenseExpiry: cleanLicExp,
        insuranceExpiry: cleanInsExp,
        registrationExpiry: cleanRegExp,
        docsExpiredLocked: Boolean(refreshed?.docsExpiredLocked),
      },
    });

    broadcastUpdate('driver:documents_updated_by_admin');
    res.json({
      ok: true,
      driverId: id,
      driverName: String(existing.name),
      status: refreshed?.status || 'offline',
      docsExpiredLocked: Boolean(refreshed?.docsExpiredLocked),
      documentReminders: remindersByDriver.get(id) || [],
    });
  });

  // Either Admin (Main Admin Jack or Co-Admin such as Mandi): Authorize a Driver Forgotten Password Reset -> resets to Driver247
  app.post('/api/admin/drivers/:id/set-temp-password', (req, res) => {
    const { id } = req.params;
    const {
      tempPassword,
      inPersonConfirmed,
      generateTempPassword,
      sendToSupportChat,
      useStandardReset,
    } = req.body || {};
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const pendingReq = db
      .prepare("SELECT id FROM password_reset_requests WHERE driverId = ? AND status = 'pending' LIMIT 1")
      .get(id) as { id: string } | undefined;
    if (!pendingReq && !sendToSupportChat) {
      return res.status(400).json({
        error:
          'Login-Screen Request Required: To reset a forgotten driver password, the driver MUST first request the reset on the Driver login screen or via Support Chat.',
      });
    }

    const driverRow = db.prepare('SELECT userId, name FROM drivers WHERE userId = ?').get(id) as
      | { userId: string; name: string }
      | undefined;
    if (!driverRow) return res.status(404).json({ error: 'Driver not found.' });

    const shouldUseStandard =
      useStandardReset === true ||
      (!generateTempPassword && !(typeof tempPassword === 'string' && tempPassword.trim()));
    const effectiveTempPwd = shouldUseStandard
      ? FORGOTTEN_STAFF_RESET_PASSWORD
      : generateTempPassword
        ? generateSecureTempPassword()
        : typeof tempPassword === 'string'
          ? tempPassword
          : FORGOTTEN_STAFF_RESET_PASSWORD;

    const pwdCheck = validatePasswordStrength(effectiveTempPwd);
    if (!pwdCheck.valid) {
      return res.status(400).json({
        error: `Password must meet complexity policy: ${pwdCheck.errors.join(' ')}`,
      });
    }

    const hash = hashPassword(effectiveTempPwd);
    const now = new Date().toISOString();

    // Always set mustChangePassword = 1 so driver MUST immediately create their own private password after signing in with Driver247
    db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = 1 WHERE id = ?').run(
      hash,
      id
    );
    revokeSessionsForUser(id);

    db.prepare(`
      UPDATE password_reset_requests
      SET status = 'completed', handledByAdminId = ?, handledByAdminName = ?, handledAt = ?
      WHERE driverId = ? AND status = 'pending'
    `).run(admin.id, admin.name, now, id);

    let supportThreadKey: string | null = null;
    if (sendToSupportChat || generateTempPassword) {
      supportThreadKey = deliverTempPasswordToSupportChat({
        admin,
        targetId: id,
        targetName: driverRow.name,
        targetRole: 'driver',
        tempPassword: effectiveTempPwd,
      });
    }

    logAdminActivity({
      admin,
      category: 'security_auth',
      action: 'Driver Forgotten Password Reset Authorized',
      targetType: 'driver',
      targetId: id,
      targetName: driverRow.name,
      summary: `Authorized forgotten password reset for driver ${driverRow.name} (reset to standard temporary password; immediate private password change enforced).`,
      reason: sendToSupportChat
        ? 'Driver forgotten password authorized via Support Chat'
        : 'Driver forgotten password authorized by Supervisor',
      metadata: {
        inPersonConfirmed: Boolean(inPersonConfirmed),
        sentViaSupportChat: Boolean(supportThreadKey),
        mustChangePassword: true,
        standardReset: effectiveTempPwd === FORGOTTEN_STAFF_RESET_PASSWORD,
      },
    });

    broadcastUpdate('password_reset:completed');
    res.json({
      ok: true,
      driverId: id,
      driverName: driverRow.name,
      mustChangePassword: true,
      resetToStandardDriver247: effectiveTempPwd === FORGOTTEN_STAFF_RESET_PASSWORD,
      sentToSupportChat: Boolean(supportThreadKey),
      supportThreadKey,
    });
  });

  // Main Admin Jack Hardy (admin-2) ONLY: Post-Login Active Mode Selection (Supervisor Chat + Driver may run simultaneously, both explicitly selected after login)
  app.post('/api/admin/jack-post-login-modes', (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;
    if (admin.id !== 'admin-2') {
      return res.status(403).json({
        error: 'Simultaneous Supervisor Chat and Driver login is strictly limited to Main Admin Jack Hardy.',
      });
    }

    const { selectChat, selectDriver } = req.body || {};
    const chatOn = Boolean(selectChat);
    const driverOn = Boolean(selectDriver);
    const nowIso = new Date().toISOString();

    db.prepare('UPDATE users SET adminOnline = ?, isAlsoDriver = ? WHERE id = ?').run(
      chatOn ? 1 : 0,
      driverOn ? 1 : 0,
      admin.id
    );

    if (!chatOn) {
      db.prepare(`
        UPDATE chat_sessions
        SET status = 'queued',
            assignedAdminId = NULL,
            assignedAdminName = NULL,
            linkedAdminPhone = NULL,
            acceptedAt = NULL,
            updatedAt = ?
        WHERE status = 'active' AND assignedAdminId = ?
      `).run(nowIso, admin.id);
    }
    promoteQueuedChatsForAvailableSupervisors(nowIso);

    let driverSession: {
      token: string;
      driverId: string;
      driverName: string;
      mustChangePassword: boolean;
    } | null = null;
    let needsSafetyChecklist = false;

    if (driverOn) {
      // Keep Jack's Admin/Chat session active while ALSO opening his simultaneous Driver session!
      const token = createDriverSession(admin.id, admin.role, false);
      driverSession = {
        token,
        driverId: admin.id,
        driverName: admin.name,
        mustChangePassword: false,
      };
      const todayChecklist = db
        .prepare(
          'SELECT id FROM driver_safety_checklists WHERE driverId = ? AND businessDate = ? AND allPassed = 1'
        )
        .get(admin.id, getBusinessDateString()) as { id: string } | undefined;
      if (todayChecklist) {
        const nextPos = getNextQueuePosition();
        db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
          nextPos,
          admin.id
        );
      } else {
        needsSafetyChecklist = true;
      }
      normalizeQueueOrdering();
    } else {
      revokeSessionsForUser(admin.id);
      db.prepare("UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?").run(
        admin.id
      );
      normalizeQueueOrdering();
    }

    logAdminActivity({
      admin,
      category: 'security_auth',
      action: 'Main Admin Post-Login Mode Selection',
      targetType: 'admin',
      targetId: admin.id,
      targetName: admin.name,
      summary: `Jack Hardy selected post-login active modes: Supervisor Chat=${chatOn ? 'ON' : 'OFF'}, Driver=${driverOn ? 'ON' : 'OFF'}.`,
      metadata: { chatSelected: chatOn, driverSelected: driverOn },
    });

    broadcastUpdate('admin:jack_modes_updated');
    res.json({
      ok: true,
      chatSelected: chatOn,
      driverSelected: driverOn,
      driverSession,
      needsSafetyChecklist,
    });
  });

  // Admin-to-Driver Session Switch:
  // - Main Admin Jack Hardy (admin-2) keeps his Admin/Supervisor Chat session active simultaneously!
  // - All other Admins have their Admin session revoked atomically (one active account at a time).
  app.post('/api/admin/driver-session', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    if (!admin.isAlsoDriver) {
      return res
        .status(403)
        .json({ error: 'Select Driver mode ON before opening your Driver Console.' });
    }
    const isMainAdminJack = admin.id === 'admin-2';
    if (!isMainAdminJack) {
      // Enforce single-account exclusivity for all non-Jack Admins
      revokeAdminSessionsForUser(admin.id);
    }
    const token = createDriverSession(admin.id, admin.role, false);
    res.json({
      ok: true,
      token,
      driverId: admin.id,
      driverName: admin.name,
      mustChangePassword: false,
      switchedFromAdmin: !isMainAdminJack,
      keptAdminSession: isMainAdminJack,
    });
  });

  // ---- FRONTEND SERVING (Vite dev middleware in dev, dist/ in production) ----
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    // Purge any stale dev service worker previously registered by vite-plugin-pwa
    app.get('/dev-sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.send(
        `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((clients) => clients.forEach((c) => c.navigate(c.url)))
  );
});`
      );
    });

    app.use((req, res, next) => {
      if (req.method === 'GET' && (req.path === '/' || req.path.endsWith('.html'))) {
        res.setHeader('Cache-Control', 'no-store');
      }
      next();
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Background watcher: automatically alert connected drivers right at T-30 min before any scheduled ride
  const notifiedScheduledDispatchIds = new Set<string>();
  setInterval(() => {
    try {
      const pendingScheduled = db
        .prepare(
          "SELECT id, scheduledFor FROM rides WHERE status = 'requested' AND isScheduled = 1 AND scheduledFor IS NOT NULL"
        )
        .all() as Array<{ id: string; scheduledFor: string }>;
      const activeIds = new Set(pendingScheduled.map((r) => r.id));
      for (const oldId of Array.from(notifiedScheduledDispatchIds)) {
        if (!activeIds.has(oldId)) notifiedScheduledDispatchIds.delete(oldId);
      }
      let triggered = false;
      for (const sr of pendingScheduled) {
        if (
          !notifiedScheduledDispatchIds.has(sr.id) &&
          isScheduledRideReadyForDispatch({ isScheduled: true, scheduledFor: sr.scheduledFor })
        ) {
          notifiedScheduledDispatchIds.add(sr.id);
          triggered = true;
        }
      }
      if (triggered) {
        broadcastUpdate('ride:scheduled_dispatch_open');
      }
    } catch {
      // Non-fatal background check
    }
  }, 15_000);

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`24/7 Rides Mansfield server running on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start 24/7 Rides server:', err);
  process.exit(1);
});
