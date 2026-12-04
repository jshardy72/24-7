import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { WebSocketServer, WebSocket } from 'ws';
import {
  calculateRideQuote,
  calculateCancellationFee,
  calculateDriverDailyNet,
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
  LIMITED_ADMIN_MAX_REFUND_DOLLARS,
  canApproveCashOwedCheckout,
  canApproveDriverPayoutCheckout,
  isFullAdminAccount,
  isLimitedChatRefundAdmin,
  isMandiAdmin,
} from './src/shared/adminPermissions';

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

const DB_PATH = path.join(DATA_DIR, 'rideshare.db');

function rebuildCorruptDatabase(dbPath: string): void {
  const rebuiltPath = `${dbPath}.rebuilt-${Date.now()}`;
  const backupPath = `${dbPath}.corrupt-${Date.now()}`;
  console.warn('[DB] Detected malformed SQLite disk image — starting automatic non-destructive salvage rebuild...');

  let src: Database.Database | null = null;
  let dst: Database.Database | null = null;

  try {
    src = new Database(dbPath, { readonly: true });
    dst = new Database(rebuiltPath);
    dst.pragma('journal_mode = DELETE');
    dst.pragma('synchronous = FULL');

    const tables = src
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL"
      )
      .all() as Array<{ name: string; sql: string }>;

    for (const tbl of tables) {
      try {
        dst.exec(tbl.sql);
      } catch (schemaErr) {
        console.warn(`[DB] Skipping table DDL for ${tbl.name}:`, schemaErr);
        continue;
      }

      let rows: Array<Record<string, unknown>> = [];
      try {
        rows = src.prepare(`SELECT * FROM "${tbl.name}"`).all() as Array<Record<string, unknown>>;
      } catch {
        // Fallback: scan rowid-by-rowid to salvage every intact row
        try {
          const idRows = src.prepare(`SELECT rowid FROM "${tbl.name}"`).all() as Array<{ rowid: number }>;
          for (const { rowid } of idRows) {
            try {
              const r = src.prepare(`SELECT * FROM "${tbl.name}" WHERE rowid = ?`).get(rowid) as
                | Record<string, unknown>
                | undefined;
              if (r) rows.push(r);
            } catch {
              // Skip unreadable corrupt row
            }
          }
        } catch {
          // Table completely unreadable; schema created empty above
        }
      }

      if (rows.length > 0) {
        const cols = Object.keys(rows[0]);
        const colList = cols.map((c) => `"${c}"`).join(', ');
        const placeholders = cols.map(() => '?').join(', ');
        const insertStmt = dst.prepare(
          `INSERT OR IGNORE INTO "${tbl.name}" (${colList}) VALUES (${placeholders})`
        );
        let salvagedCount = 0;
        for (const row of rows) {
          try {
            insertStmt.run(...cols.map((c) => row[c] ?? null));
            salvagedCount += 1;
          } catch {
            // Skip individual malformed row (e.g., corrupted NULL in NOT NULL column)
          }
        }
        console.log(`[DB] Salvaged ${salvagedCount}/${rows.length} row(s) from table "${tbl.name}"`);
      }
    }

    // Recreate non-auto indexes cleanly
    const indexes = src
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL"
      )
      .all() as Array<{ name: string; sql: string }>;
    for (const idx of indexes) {
      try {
        dst.exec(idx.sql);
      } catch {
        // Non-fatal; initSchema() ensures all required indexes exist
      }
    }

    const verify = dst.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (verify.length !== 1 || verify[0]?.integrity_check !== 'ok') {
      throw new Error(`Rebuilt database failed integrity_check: ${JSON.stringify(verify)}`);
    }
  } finally {
    try {
      src?.close();
    } catch {
      // ignore
    }
    try {
      dst?.close();
    } catch {
      // ignore
    }
  }

  // Archive corrupt file + remove stale WAL/SHM sidecar files, then atomically install rebuilt DB
  try {
    if (fs.existsSync(dbPath)) {
      fs.renameSync(dbPath, backupPath);
    }
  } catch {
    fs.copyFileSync(dbPath, backupPath);
    fs.unlinkSync(dbPath);
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      try {
        fs.unlinkSync(sidecar);
      } catch {
        // ignore
      }
    }
  }
  fs.renameSync(rebuiltPath, dbPath);
  console.log(`[DB] Successfully rebuilt healthy SQLite database (corrupt archive saved at ${path.basename(backupPath)}).`);
}

function openHealthyDatabase(dbPath: string): Database.Database {
  let needsRebuild = false;
  if (fs.existsSync(dbPath)) {
    let checkDb: Database.Database | null = null;
    try {
      checkDb = new Database(dbPath);
      checkDb.pragma('busy_timeout = 5000');
      const result = checkDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      if (result.length !== 1 || result[0]?.integrity_check !== 'ok') {
        console.warn('[DB] integrity_check failed:', result.slice(0, 5));
        needsRebuild = true;
      }
    } catch (err) {
      console.warn('[DB] SQLite open/integrity check threw:', err);
      needsRebuild = true;
    } finally {
      try {
        checkDb?.close();
      } catch {
        // ignore
      }
    }
  }

  if (needsRebuild) {
    rebuildCorruptDatabase(dbPath);
  }

  const healthyDb = new Database(dbPath);
  healthyDb.pragma('busy_timeout = 5000');
  // Use single-file atomic DELETE journal mode (no -wal/-shm sidecar files that can desync across container restarts)
  healthyDb.pragma('journal_mode = DELETE');
  healthyDb.pragma('synchronous = FULL');
  return healthyDb;
}

const db = openHealthyDatabase(DB_PATH);

// Ensure SQLite data is durably flushed to disk whenever Admin saves onboarding or account data
function flushDatabaseToDisk(): void {
  try {
    const mode = db.pragma('journal_mode', { simple: true });
    if (String(mode).toLowerCase() === 'wal') {
      db.pragma('wal_checkpoint(TRUNCATE)');
    }
  } catch {
    // Non-fatal; in DELETE + FULL synchronous mode every commit is already atomic on disk
  }
}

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
  if (!userCols.includes('cardExpMonth')) {
    db.exec('ALTER TABLE users ADD COLUMN cardExpMonth TEXT');
  }
  if (!userCols.includes('cardExpYear')) {
    db.exec('ALTER TABLE users ADD COLUMN cardExpYear TEXT');
  }
  if (!userCols.includes('cardBillingAddress')) {
    db.exec("ALTER TABLE users ADD COLUMN cardBillingAddress TEXT NOT NULL DEFAULT ''");
  }
  if (!userCols.includes('squareCustomerId')) {
    db.exec('ALTER TABLE users ADD COLUMN squareCustomerId TEXT');
  }
  if (!userCols.includes('squareCardId')) {
    db.exec('ALTER TABLE users ADD COLUMN squareCardId TEXT');
  }

  const pwReqCols = (
    db.prepare('PRAGMA table_info(password_reset_requests)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (pwReqCols.length > 0 && !pwReqCols.includes('accountRole')) {
    db.exec("ALTER TABLE password_reset_requests ADD COLUMN accountRole TEXT NOT NULL DEFAULT 'driver'");
  }

  // Legacy demo rider backfill removed — production server contains zero pre-seeded demo riders.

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
  // Saved cards store ONLY PCI-safe masked metadata (last 4 digits, brand, expiry, billing address, or Square token) — never full card numbers or CVV.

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
  if (!rideCols.includes('squarePaymentId')) {
    db.exec('ALTER TABLE rides ADD COLUMN squarePaymentId TEXT');
  }
  if (!rideCols.includes('squareReceiptUrl')) {
    db.exec('ALTER TABLE rides ADD COLUMN squareReceiptUrl TEXT');
  }
  if (!rideCols.includes('squareRefundId')) {
    db.exec('ALTER TABLE rides ADD COLUMN squareRefundId TEXT');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS used_square_sources (
      sourceHash TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      referenceId TEXT NOT NULL,
      paymentId TEXT NOT NULL,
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

    CREATE TABLE IF NOT EXISTS persistent_sessions (
      tokenHash TEXT PRIMARY KEY,
      sessionKind TEXT NOT NULL,
      userId TEXT NOT NULL,
      role TEXT NOT NULL,
      mustChangePassword INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL,
      lastActiveAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_persistent_sessions_kind_user
      ON persistent_sessions(sessionKind, userId);

    CREATE TABLE IF NOT EXISTS revoked_sessions (
      tokenHash TEXT PRIMARY KEY,
      revokedAt INTEGER NOT NULL
    );
  `);
  // Never overwrite existing Driver or Admin profile, phone, DOB, license, vehicle, or insurance fields on startup.
  // Onboarding & profile information is strictly modified only when an Admin saves changes.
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

  // Main Admin — Jack Hardy (614-512-4390); Mandi Bonnette, Drivers, and real Riders are added cleanly (no sandbox demo accounts)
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

  // Main Admin Jack Hardy driver profile (starts at $0.00 — all other drivers & Mandi are added via Onboarding)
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
    0,
    'google_maps',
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
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0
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
  // Normalize paymentProvider to card, cash, or square
  db.prepare(
    "UPDATE rides SET paymentProvider = CASE WHEN paymentMethod = 'cash' THEN 'cash' ELSE 'card' END WHERE paymentProvider NOT IN ('card', 'cash', 'square')"
  ).run();
}
db.prepare(
  "UPDATE settlements SET payoutMethod = 'direct_settlement' WHERE payoutMethod NOT IN ('direct_settlement', 'cash_pickup', 'cash_paid_to_admin')"
).run();

// Preserve all Admin & Driver onboarding/profile fields exactly as saved by Admins (never overwrite on startup)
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
const DEFAULT_RIDER_RESET_PASSWORD = '247RidesGuest';
const FORGOTTEN_STAFF_RESET_PASSWORD = 'Driver247';
const MAIN_ADMIN_DEFAULT_SCRYPT_HASH =
  'd70438c479034af25efffc4b5c8e666a:600879626476af7ae4f0d26f5ff52212503bae940b92bdea691ff399e44249d9ddacdfe44d659cef1c8ef8332b384c60375505998ae82135f786c4cc8a2a06d7';

const LEGACY_SANDBOX_RIDER_IDS = new Set(['rider-1', 'rider-2', 'rider-3']);
const LEGACY_SANDBOX_RIDER_PHONES = new Set(['4195550210', '4195550233', '4195550277']);

function isLegacySandboxRiderRecord(
  id: string | null | undefined,
  email?: string | null,
  phone?: string | null
): boolean {
  const cleanId = String(id || '').trim();
  if (!LEGACY_SANDBOX_RIDER_IDS.has(cleanId)) return false;
  const cleanEmail = String(email || '').trim().toLowerCase();
  const normPhone = normalizePhoneDigits(String(phone || ''));
  return (
    cleanEmail.endsWith('@example.com') ||
    LEGACY_SANDBOX_RIDER_PHONES.has(normPhone) ||
    (!cleanEmail && !normPhone)
  );
}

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

// One-time permanent removal of ONLY the 3 legacy demo seed riders (Maya Lin, Robert Miller, Derek Vance)
// and their seed rides/logs/chats. Never touches any real rider, driver, or admin account.
{
  const purgedLegacyRiders = db
    .prepare("SELECT value FROM app_settings WHERE key = 'purged_legacy_sandbox_riders_v1'")
    .get() as { value?: string } | undefined;
  if (purgedLegacyRiders?.value !== '1') {
    const purgeTx = db.transaction(() => {
      const legacyCandidates = db
        .prepare("SELECT id, email, phone FROM users WHERE id IN ('rider-1', 'rider-2', 'rider-3') AND role = 'rider'")
        .all() as Array<{ id: string; email: string | null; phone: string | null }>;
      const confirmedIds = legacyCandidates
        .filter((r) => isLegacySandboxRiderRecord(r.id, r.email, r.phone))
        .map((r) => r.id);

      for (const rid of confirmedIds) {
        db.prepare('DELETE FROM persistent_sessions WHERE userId = ?').run(rid);
        db.prepare('DELETE FROM password_reset_requests WHERE driverId = ?').run(rid);
        db.prepare('DELETE FROM blocked_addresses WHERE riderId = ?').run(rid);
        db.prepare('DELETE FROM chat_messages WHERE threadKey = ? OR threadKey = ? OR senderId = ?').run(
          rid,
          `pwreset-${rid}`,
          rid
        );
        db.prepare('DELETE FROM chat_sessions WHERE customerId = ? OR threadKey = ? OR threadKey = ?').run(
          rid,
          rid,
          `pwreset-${rid}`
        );
        db.prepare('DELETE FROM cancellation_logs WHERE riderId = ?').run(rid);
        db.prepare('DELETE FROM rides WHERE riderId = ?').run(rid);
        db.prepare("DELETE FROM users WHERE id = ? AND role = 'rider'").run(rid);
      }

      // Clean any orphaned legacy seed records tied to those 3 demo riders
      db.prepare("DELETE FROM blocked_addresses WHERE id = 'block-seed-1' AND riderId IN ('rider-1', 'rider-2', 'rider-3')").run();
      db.prepare("DELETE FROM cancellation_logs WHERE id = 'cancel-log-1' AND riderId IN ('rider-1', 'rider-2', 'rider-3')").run();
      db.prepare("DELETE FROM rides WHERE id IN ('ride-seed-1', 'ride-seed-2') AND riderId IN ('rider-1', 'rider-2', 'rider-3')").run();

      db.prepare(
        "INSERT INTO app_settings (key, value, updatedAt) VALUES ('purged_legacy_sandbox_riders_v1', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt"
      ).run(new Date().toISOString());
    });
    purgeTx();
    flushDatabaseToDisk();
  }
}

// One-time startup cleanup: remove any orphaned "Dual Staff Test" chat records so Supervisor Chat runs cleanly in LIVE mode
{
  const dualStaffCleaned = db
    .prepare("SELECT value FROM app_settings WHERE key = 'cleanup_dual_staff_test_chat_v1'")
    .get() as { value?: string } | undefined;
  if (dualStaffCleaned?.value !== '1') {
    db.prepare(
      "DELETE FROM chat_messages WHERE threadKey = 'driver-1795997769543-0ge4s' OR senderId = 'driver-1795997769543-0ge4s' OR LOWER(senderName) = 'dual staff test'"
    ).run();
    db.prepare(
      "DELETE FROM chat_sessions WHERE threadKey = 'driver-1795997769543-0ge4s' OR customerId = 'driver-1795997769543-0ge4s' OR LOWER(customerName) = 'dual staff test'"
    ).run();
    db.prepare(
      "INSERT INTO app_settings (key, value, updatedAt) VALUES ('cleanup_dual_staff_test_chat_v1', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt"
    ).run(new Date().toISOString());
    flushDatabaseToDisk();
  }
}

// One-time migration to apply Main Admin Jack Hardy's updated Admin & Driver password hash (both portals share admin-2's hash)
{
  const jackPwdMigrated = db
    .prepare("SELECT value FROM app_settings WHERE key = 'jack_password_v4'")
    .get() as { value?: string } | undefined;
  if (jackPwdMigrated?.value !== '1') {
    db.prepare(
      "UPDATE users SET passwordHash = ?, phone = ?, mustChangePassword = 0, oneTimeResetPending = 0, isBanned = 0, isBlocked = 0 WHERE id = 'admin-2'"
    ).run(MAIN_ADMIN_DEFAULT_SCRYPT_HASH, JACK_HARDY_PHONE);
    db.prepare(
      "UPDATE drivers SET phone = ?, isApproved = 1, blockedFromAllApps = 0, employmentStatus = 'active', docsExpiredLocked = 0 WHERE userId = 'admin-2'"
    ).run(JACK_HARDY_PHONE);
    const nowIso = new Date().toISOString();
    for (const key of ['jack_password_v4', 'jack_password_v3', 'jack_password_v2', 'jack_password_v1']) {
      db.prepare(
        "INSERT INTO app_settings (key, value, updatedAt) VALUES (?, '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt"
      ).run(key, nowIso);
    }
    flushDatabaseToDisk();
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
  lastActiveAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // Used for Rider sessions; Driver & Admin online sessions stay active until explicit sign-out
const DRIVER_SESSION_COOKIE = 'rides247_driver_sid';
const ADMIN_SESSION_COOKIE = 'rides247_admin_sid';
const DAILY_SAFETY_COOKIE = 'rides247_daily_safety';
const PERSISTENT_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 365; // 1 year (only cleared on explicit Sign Out or Admin revocation)
const DAILY_SAFETY_COOKIE_MAX_AGE_SEC = 60 * 60 * 48; // 48h transport TTL (strictly validated against Mansfield, Ohio businessDate)
const DAILY_SAFETY_HMAC_SECRET =
  process.env.SESSION_SECRET ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  '247rides-mansfield-daily-safety-receipt-v1';

const driverSessions = new Map<string, DriverSession>();

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(req: express.Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isEmbeddedIframeRequest(req?: express.Request): boolean {
  if (!req) return false;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchDest === 'iframe' || secFetchSite === 'cross-site') return true;
  if (host.includes('ais-dev-') || host.includes('ais-pre-')) return true;
  return false;
}

function buildCookieAttributes(maxAgeSec: number, req?: express.Request): string {
  // Top-level live mobile PWAs (https://247rides.ai.studio) use SameSite=Lax so iOS Safari & Android Chrome
  // never drop session cookies when the phone locks or sleeps. Embedded preview iframes use SameSite=None; Partitioned.
  if (isEmbeddedIframeRequest(req)) {
    return `Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  return `Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
}

function setPersistentSessionCookie(
  res: express.Response | undefined,
  name: string,
  token: string,
  req?: express.Request
) {
  if (!res) return;
  res.append(
    'Set-Cookie',
    `${name}=${encodeURIComponent(token)}; ${buildCookieAttributes(PERSISTENT_COOKIE_MAX_AGE_SEC, req)}`
  );
}

function clearPersistentSessionCookie(
  res: express.Response | undefined,
  name: string,
  req?: express.Request
) {
  if (!res) return;
  res.append(
    'Set-Cookie',
    `${name}=; ${buildCookieAttributes(0, req)}`
  );
}

type DailySafetyCookieMap = Record<string, { b: string; t: string }>;

function signDailySafetyPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', DAILY_SAFETY_HMAC_SECRET)
    .update(payloadB64)
    .digest('hex');
}

function parseSignedDailySafetyCookie(req: express.Request | undefined): DailySafetyCookieMap {
  if (!req) return {};
  const raw = parseCookies(req)[DAILY_SAFETY_COOKIE];
  if (!raw || !raw.includes('.')) return {};
  const dotIdx = raw.lastIndexOf('.');
  const payloadB64 = raw.slice(0, dotIdx);
  const sigHex = raw.slice(dotIdx + 1);
  if (!payloadB64 || !sigHex) return {};
  try {
    const expectedHex = signDailySafetyPayload(payloadB64);
    const sigBuf = Buffer.from(sigHex, 'hex');
    const expBuf = Buffer.from(expectedHex, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return {};
    }
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const today = getBusinessDateString();
    const cleaned: DailySafetyCookieMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof (v as { b?: unknown }).b === 'string' &&
        typeof (v as { t?: unknown }).t === 'string' &&
        (v as { b: string }).b === today
      ) {
        cleaned[k] = {
          b: (v as { b: string }).b,
          t: (v as { t: string }).t,
        };
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function setSignedDailySafetyCookie(
  req: express.Request | undefined,
  res: express.Response | undefined,
  driverId: string,
  businessDate: string,
  completedAt: string
) {
  if (!res) return;
  const existing = parseSignedDailySafetyCookie(req);
  const nextMap: DailySafetyCookieMap = {};
  const today = getBusinessDateString();
  for (const [k, v] of Object.entries(existing)) {
    if (v.b === today) nextMap[k] = v;
  }
  if (businessDate === today) {
    nextMap[driverId] = { b: businessDate, t: completedAt };
  }
  const trimmedEntries = Object.entries(nextMap).slice(-6);
  const payloadB64 = Buffer.from(JSON.stringify(Object.fromEntries(trimmedEntries)), 'utf8').toString(
    'base64url'
  );
  const sigHex = signDailySafetyPayload(payloadB64);
  res.append(
    'Set-Cookie',
    `${DAILY_SAFETY_COOKIE}=${encodeURIComponent(`${payloadB64}.${sigHex}`)}; ${buildCookieAttributes(DAILY_SAFETY_COOKIE_MAX_AGE_SEC, req)}`
  );
}

/**
 * Checks whether a driver has completed today's 5-point vehicle inspection (once per Mansfield, Ohio business day).
 * If the container restarted or republished mid-day and SQLite lost today's row, automatically restores it
 * from the tamper-proof HMAC-signed HttpOnly cookie so drivers NEVER get re-prompted on the same business day.
 */
function getDriverTodaySafetyChecklist(
  driverId: string,
  req?: express.Request,
  res?: express.Response
): Record<string, unknown> | undefined {
  const businessDate = getBusinessDateString();
  let row = db
    .prepare(
      'SELECT * FROM driver_safety_checklists WHERE driverId = ? AND allPassed = 1 AND businessDate = ? ORDER BY completedAt DESC LIMIT 1'
    )
    .get(driverId, businessDate) as Record<string, unknown> | undefined;

  if (row) {
    if (res) {
      setSignedDailySafetyCookie(
        req,
        res,
        driverId,
        String(row.businessDate || businessDate),
        String(row.completedAt)
      );
    }
    return row;
  }

  if (req) {
    const cookieEntry = parseSignedDailySafetyCookie(req)[driverId];
    if (cookieEntry && cookieEntry.b === businessDate) {
      const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(driverId) as
        | Record<string, unknown>
        | undefined;
      if (driver) {
        const checklistId = makeId('safety');
        const vehicleSummary = `${String(driver.vehicleColor || '').trim()} ${String(
          driver.vehicleYear || ''
        ).trim()} ${String(driver.vehicleMake || '').trim()} ${String(
          driver.vehicleModel || ''
        ).trim()}`.trim();
        const completedAt = cookieEntry.t || new Date().toISOString();
        db.prepare(`
          INSERT OR IGNORE INTO driver_safety_checklists (
            id, driverId, driverName, vehicleSummary, licensePlate, businessDate,
            tiresAndBrakesOk, lightsAndSignalsOk, seatbeltsAndRestraintsOk,
            mirrorsAndWindshieldOk, interiorCleanAndOdorFreeOk, allPassed, notes, completedAt
          ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, 1, 1, 1, NULL, ?)
        `).run(
          checklistId,
          driverId,
          String(driver.name || '').trim(),
          vehicleSummary,
          String(driver.licensePlate || '').trim(),
          businessDate,
          completedAt
        );
        flushDatabaseToDisk();
        row = db
          .prepare(
            'SELECT * FROM driver_safety_checklists WHERE driverId = ? AND allPassed = 1 AND businessDate = ? ORDER BY completedAt DESC LIMIT 1'
          )
          .get(driverId, businessDate) as Record<string, unknown> | undefined;
      }
    }
  }

  return row;
}

function hydrateAllTodaySafetyChecklistsFromCookie(req: express.Request): void {
  const map = parseSignedDailySafetyCookie(req);
  for (const driverId of Object.keys(map)) {
    getDriverTodaySafetyChecklist(driverId, req);
  }
}

const SESSION_SIGNING_SECRET =
  process.env.SESSION_SECRET ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  '247rides-mansfield-persistent-session-hmac-v2';

const revokedDriverBefore = new Map<string, number>();
const revokedAdminBefore = new Map<string, number>();

interface SignedSessionPayload {
  k: 'driver' | 'admin';
  u: string;
  r: UserRole;
  p: string;
  m: 0 | 1;
  iat: number;
  jti: string;
}

function getUserPasswordBindingPrefix(userId: string): string {
  const row = db
    .prepare('SELECT passwordHash FROM users WHERE id = ?')
    .get(userId) as { passwordHash?: string | null } | undefined;
  return String(row?.passwordHash || '').slice(0, 16);
}

function createSignedSessionToken(
  sessionKind: 'driver' | 'admin',
  userId: string,
  role: UserRole,
  mustChangePassword: boolean,
  now: number
): string {
  const payload: SignedSessionPayload = {
    k: sessionKind,
    u: userId,
    r: role,
    p: getUserPasswordBindingPrefix(userId),
    m: mustChangePassword ? 1 : 0,
    iat: now,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigHex = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(`v2.${payloadB64}`)
    .digest('hex');
  return `v2.${payloadB64}.${sigHex}`;
}

function verifySignedSessionToken(
  token: string,
  expectedKind: 'driver' | 'admin'
): SignedSessionPayload | null {
  if (!token.startsWith('v2.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigHex] = parts;
  if (!payloadB64 || !sigHex) return null;
  try {
    const expectedHex = crypto
      .createHmac('sha256', SESSION_SIGNING_SECRET)
      .update(`v2.${payloadB64}`)
      .digest('hex');
    const sigBuf = Buffer.from(sigHex, 'hex');
    const expBuf = Buffer.from(expectedHex, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<SignedSessionPayload>;
    if (
      !parsed ||
      parsed.k !== expectedKind ||
      typeof parsed.u !== 'string' ||
      !parsed.u ||
      typeof parsed.r !== 'string' ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    // Check explicit revocation table
    const isRevoked = db
      .prepare('SELECT 1 FROM revoked_sessions WHERE tokenHash = ? LIMIT 1')
      .get(hashSessionToken(token));
    if (isRevoked) return null;

    const revokedCutoff =
      expectedKind === 'driver'
        ? revokedDriverBefore.get(parsed.u) || 0
        : revokedAdminBefore.get(parsed.u) || 0;
    if (parsed.iat < revokedCutoff) return null;

    return {
      k: expectedKind,
      u: parsed.u,
      r: parsed.r as UserRole,
      p: typeof parsed.p === 'string' ? parsed.p : '',
      m: parsed.m === 1 ? 1 : 0,
      iat: parsed.iat,
      jti: typeof parsed.jti === 'string' ? parsed.jti : '',
    };
  } catch {
    return null;
  }
}

function persistSessionRow(
  token: string,
  sessionKind: 'driver' | 'admin',
  userId: string,
  role: string,
  mustChangePassword: boolean,
  now: number
) {
  db.prepare(`
    INSERT INTO persistent_sessions (tokenHash, sessionKind, userId, role, mustChangePassword, createdAt, lastActiveAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tokenHash) DO UPDATE SET
      mustChangePassword = excluded.mustChangePassword,
      lastActiveAt = excluded.lastActiveAt
  `).run(hashSessionToken(token), sessionKind, userId, role, mustChangePassword ? 1 : 0, now, now);
}

function deletePersistentSessionToken(token: string) {
  const tokenHash = hashSessionToken(token);
  db.prepare('DELETE FROM persistent_sessions WHERE tokenHash = ?').run(tokenHash);
  db.prepare(
    'INSERT OR REPLACE INTO revoked_sessions (tokenHash, revokedAt) VALUES (?, ?)'
  ).run(tokenHash, Date.now());
}

function updatePersistentSessionPasswordFlag(token: string, mustChangePassword: boolean) {
  db.prepare('UPDATE persistent_sessions SET mustChangePassword = ?, lastActiveAt = ? WHERE tokenHash = ?').run(
    mustChangePassword ? 1 : 0,
    Date.now(),
    hashSessionToken(token)
  );
}

function touchPersistentSession(token: string, now: number) {
  db.prepare('UPDATE persistent_sessions SET lastActiveAt = ? WHERE tokenHash = ?').run(
    now,
    hashSessionToken(token)
  );
}

function createDriverSession(
  userId: string,
  role: UserRole,
  mustChangePassword: boolean,
  res?: express.Response,
  req?: express.Request
): string {
  const now = Date.now();
  const token = createSignedSessionToken('driver', userId, role, mustChangePassword, now);
  driverSessions.set(token, {
    userId,
    role,
    mustChangePassword,
    createdAt: now,
    lastActiveAt: now,
  });
  persistSessionRow(token, 'driver', userId, role, mustChangePassword, now);
  setPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, token, req);
  return token;
}

function extractBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

function lookupDriverSessionByToken(token: string): DriverSession | null {
  const now = Date.now();
  const tokenHash = hashSessionToken(token);
  const explicitlyRevoked = db
    .prepare('SELECT 1 FROM revoked_sessions WHERE tokenHash = ? LIMIT 1')
    .get(tokenHash);
  if (explicitlyRevoked) {
    driverSessions.delete(token);
    return null;
  }

  let session = driverSessions.get(token);
  if (!session) {
    const row = db
      .prepare(
        "SELECT userId, role, mustChangePassword, createdAt, lastActiveAt FROM persistent_sessions WHERE tokenHash = ? AND sessionKind = 'driver'"
      )
      .get(tokenHash) as
      | { userId: string; role: string; mustChangePassword: number; createdAt: number; lastActiveAt: number }
      | undefined;
    if (row) {
      session = {
        userId: row.userId,
        role: row.role as UserRole,
        mustChangePassword: Boolean(row.mustChangePassword),
        createdAt: row.createdAt,
        lastActiveAt: now,
      };
      driverSessions.set(token, session);
      touchPersistentSession(token, now);
      return session;
    }

    // Self-healing fallback: if container scaled down / restarted / republished, verify signed v2 token against live DB
    const verified = verifySignedSessionToken(token, 'driver');
    if (!verified) return null;
    const userRow = db
      .prepare('SELECT id, role, isBanned, passwordHash, mustChangePassword FROM users WHERE id = ?')
      .get(verified.u) as
      | { id: string; role: string; isBanned?: number; passwordHash?: string | null; mustChangePassword?: number }
      | undefined;
    const drvRow = db
      .prepare('SELECT userId, blockedFromAllApps, employmentStatus FROM drivers WHERE userId = ?')
      .get(verified.u) as
      | { userId: string; blockedFromAllApps?: number; employmentStatus?: string }
      | undefined;
    if (
      !userRow ||
      !drvRow ||
      Boolean(userRow.isBanned) ||
      Boolean(drvRow.blockedFromAllApps) ||
      drvRow.employmentStatus === 'terminated'
    ) {
      return null;
    }
    const currentPwdPrefix = String(userRow.passwordHash || '').slice(0, 16);
    if (verified.p && currentPwdPrefix && verified.p !== currentPwdPrefix) {
      return null;
    }
    session = {
      userId: userRow.id,
      role: userRow.role as UserRole,
      mustChangePassword: Boolean(userRow.mustChangePassword),
      createdAt: verified.iat,
      lastActiveAt: now,
    };
    driverSessions.set(token, session);
    persistSessionRow(token, 'driver', session.userId, session.role, session.mustChangePassword, now);
    return session;
  }
  // Never expire Driver sessions while online — slide lastActiveAt forward
  if (now - session.lastActiveAt > 60_000) {
    session.lastActiveAt = now;
    touchPersistentSession(token, now);
  }
  return session;
}

function getBearerSession(req: express.Request): { token: string; session: DriverSession } | null {
  const token = extractBearerToken(req) || parseCookies(req)[DRIVER_SESSION_COOKIE] || null;
  if (!token) return null;
  const session = lookupDriverSessionByToken(token);
  if (!session) return null;
  return { token, session };
}

function revokeSessionsForUser(userId: string) {
  const now = Date.now();
  revokedDriverBefore.set(userId, now);
  for (const [tok, sess] of driverSessions.entries()) {
    if (sess.userId === userId) {
      driverSessions.delete(tok);
    }
  }
  db.prepare("DELETE FROM persistent_sessions WHERE sessionKind = 'driver' AND userId = ?").run(userId);
}

function hasActiveDriverSessionForUser(userId: string): boolean {
  for (const sess of driverSessions.values()) {
    if (sess.userId === userId) {
      return true;
    }
  }
  const row = db
    .prepare("SELECT 1 FROM persistent_sessions WHERE sessionKind = 'driver' AND userId = ? LIMIT 1")
    .get(userId);
  return Boolean(row);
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
  lastActiveAt: number;
}

const adminSessions = new Map<string, AdminSession>();

function createAdminSession(
  userId: string,
  role: 'admin' | 'co_admin',
  mustChangePassword = false,
  res?: express.Response,
  req?: express.Request
): string {
  const now = Date.now();
  const token = createSignedSessionToken('admin', userId, role, mustChangePassword, now);
  adminSessions.set(token, { userId, role, mustChangePassword, createdAt: now, lastActiveAt: now });
  persistSessionRow(token, 'admin', userId, role, mustChangePassword, now);
  setPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, token, req);
  return token;
}

function lookupAdminSessionByToken(token: string): AdminSession | null {
  const now = Date.now();
  const tokenHash = hashSessionToken(token);
  const explicitlyRevoked = db
    .prepare('SELECT 1 FROM revoked_sessions WHERE tokenHash = ? LIMIT 1')
    .get(tokenHash);
  if (explicitlyRevoked) {
    adminSessions.delete(token);
    return null;
  }

  let session = adminSessions.get(token);
  if (!session) {
    const row = db
      .prepare(
        "SELECT userId, role, mustChangePassword, createdAt, lastActiveAt FROM persistent_sessions WHERE tokenHash = ? AND sessionKind = 'admin'"
      )
      .get(tokenHash) as
      | { userId: string; role: string; mustChangePassword: number; createdAt: number; lastActiveAt: number }
      | undefined;
    if (row) {
      session = {
        userId: row.userId,
        role: row.role === 'co_admin' ? 'co_admin' : 'admin',
        mustChangePassword: Boolean(row.mustChangePassword),
        createdAt: row.createdAt,
        lastActiveAt: now,
      };
      adminSessions.set(token, session);
      touchPersistentSession(token, now);
      return session;
    }

    // Self-healing fallback: verify signed v2 Admin token against live DB across restarts/republishes
    const verified = verifySignedSessionToken(token, 'admin');
    if (!verified) return null;
    const userRow = db
      .prepare("SELECT id, role, isBanned, passwordHash, mustChangePassword FROM users WHERE id = ? AND role IN ('admin', 'co_admin')")
      .get(verified.u) as
      | { id: string; role: string; isBanned?: number; passwordHash?: string | null; mustChangePassword?: number }
      | undefined;
    if (!userRow || Boolean(userRow.isBanned)) {
      return null;
    }
    const currentPwdPrefix = String(userRow.passwordHash || '').slice(0, 16);
    if (verified.p && currentPwdPrefix && verified.p !== currentPwdPrefix) {
      return null;
    }
    session = {
      userId: userRow.id,
      role: userRow.role === 'co_admin' ? 'co_admin' : 'admin',
      mustChangePassword: Boolean(userRow.mustChangePassword),
      createdAt: verified.iat,
      lastActiveAt: now,
    };
    adminSessions.set(token, session);
    persistSessionRow(token, 'admin', session.userId, session.role, session.mustChangePassword, now);
    return session;
  }
  // Never expire Admin sessions while online — slide lastActiveAt forward
  if (now - session.lastActiveAt > 60_000) {
    session.lastActiveAt = now;
    touchPersistentSession(token, now);
  }
  return session;
}

function getAdminBearerSession(
  req: express.Request
): { token: string; session: AdminSession } | null {
  const token = extractBearerToken(req) || parseCookies(req)[ADMIN_SESSION_COOKIE] || null;
  if (!token) return null;
  const session = lookupAdminSessionByToken(token);
  if (!session) return null;
  return { token, session };
}

function revokeAdminSessionsForUser(userId: string) {
  revokedAdminBefore.set(userId, Date.now());
  for (const [tok, sess] of adminSessions.entries()) {
    if (sess.userId === userId) {
      adminSessions.delete(tok);
    }
  }
  db.prepare("DELETE FROM persistent_sessions WHERE sessionKind = 'admin' AND userId = ?").run(userId);
}

function hasActiveAdminSessionForUser(userId: string): boolean {
  for (const sess of adminSessions.values()) {
    if (sess.userId === userId) {
      return true;
    }
  }
  const row = db
    .prepare("SELECT 1 FROM persistent_sessions WHERE sessionKind = 'admin' AND userId = ? LIMIT 1")
    .get(userId);
  return Boolean(row);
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
    deletePersistentSessionToken(found.token);
    res.status(403).json({ error: 'Admin authorization required.' });
    return null;
  }
  return admin;
}

// Full Admin Guard: Main Admin Jack Hardy AND Mandi (plus any non-limited Full Admin).
// Strictly blocks Gage & Alex (who are limited to Live Fleet / Queue Moving, Riders, and refunds up to $25.00).
function requireFullAdminSession(req: express.Request, res: express.Response): UserAccount | null {
  const admin = requireAdminSession(req, res);
  if (!admin) return null;
  if (isLimitedChatRefundAdmin(admin) || !isFullAdminAccount(admin)) {
    res.status(403).json({
      error:
        'Admin Only Access: Admin Only accounts are limited to Live Fleet (Drivers Available & Queue Moving), Riders, and refunds up to $25.00. Contact Mandi or Jack for full Admin actions.',
    });
    return null;
  }
  return admin;
}

// Full Supervisor Guard: Main Admin Jack Hardy & Mandi (full Admin responsibilities across Onboarding, Activity Log, 12-Month Archives, Fleet, Compliance)
function requireMainAdminSession(req: express.Request, res: express.Response): UserAccount | null {
  return requireFullAdminSession(req, res);
}

// Supervisor Chat Guard: Full Admins Only (Jack Hardy & Mandi Bonnette)
function requireSupervisorChatSession(
  req: express.Request,
  res: express.Response
): UserAccount | null {
  return requireFullAdminSession(req, res);
}

const SQUARE_API_VERSION = '2024-10-17';

interface SquareLocationCache {
  cacheKey: string;
  locationId: string;
  locationName: string;
  businessName: string;
  currency: string;
  country: string;
  fetchedAt: number;
}

let squareLocationCache: SquareLocationCache | null = null;

function getSquareEnvConfig(): {
  accessToken: string;
  applicationId: string;
  explicitLocationId: string;
  environment: 'sandbox' | 'production' | 'unconfigured';
  apiBaseUrl: string;
  hasAccessToken: boolean;
  hasApplicationId: boolean;
  configured: boolean;
} {
  const accessToken = (process.env.SQUARE_ACCESS_TOKEN || '').trim();
  const applicationId = (process.env.SQUARE_APPLICATION_ID || '').trim();
  const rawLocationId = (process.env.SQUARE_LOCATION_ID || '').trim();
  // Guard against accidentally pasting an Application ID or Access Token into SQUARE_LOCATION_ID
  const explicitLocationId =
    rawLocationId &&
    rawLocationId !== applicationId &&
    !/^(sq0idp-|sandbox-sq0idb-|sq0csp-|EAAA)/i.test(rawLocationId)
      ? rawLocationId
      : '';
  const envRaw = (process.env.SQUARE_ENVIRONMENT || '').trim().toLowerCase();

  let environment: 'sandbox' | 'production' | 'unconfigured' = 'unconfigured';
  if (accessToken || applicationId) {
    if (envRaw === 'production' || envRaw === 'live') {
      environment = 'production';
    } else if (envRaw === 'sandbox' || envRaw === 'test') {
      environment = 'sandbox';
    } else if (applicationId.startsWith('sandbox-')) {
      environment = 'sandbox';
    } else {
      environment = 'production';
    }
  }

  const apiBaseUrl =
    environment === 'production'
      ? 'https://connect.squareup.com'
      : 'https://connect.squareupsandbox.com';

  return {
    accessToken,
    applicationId,
    explicitLocationId,
    environment,
    apiBaseUrl,
    hasAccessToken: Boolean(accessToken),
    hasApplicationId: Boolean(applicationId),
    configured: Boolean(accessToken && applicationId),
  };
}

function isSafeSquareReceiptUrl(urlStr: string | null | undefined): boolean {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    return (
      u.protocol === 'https:' &&
      (u.hostname === 'squareup.com' ||
        u.hostname.endsWith('.squareup.com') ||
        u.hostname === 'squareupsandbox.com' ||
        u.hostname.endsWith('.squareupsandbox.com'))
    );
  } catch {
    return false;
  }
}

const DEFAULT_PUBLIC_APP_URL = 'https://247rides.ai.studio';

function resolveRequestHostOrigin(req: express.Request): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const proto = forwardedProto === 'http' ? 'http' : 'https';
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function resolveSafeAppOrigin(req: express.Request): string {
  try {
    const savedRow = db
      .prepare("SELECT value FROM app_settings WHERE key = 'website_url'")
      .get() as { value?: string } | undefined;
    const savedUrl = String(savedRow?.value || '').trim();
    if (savedUrl) {
      const parsed = new URL(savedUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    }
  } catch {
    // ignore invalid saved URL
  }
  const configuredAppUrl = (process.env.APP_URL || '').trim();
  if (configuredAppUrl && configuredAppUrl !== 'MY_APP_URL') {
    try {
      const parsed = new URL(configuredAppUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fallback to default public domain or request host
    }
  }
  return DEFAULT_PUBLIC_APP_URL || resolveRequestHostOrigin(req);
}

async function squareApiRequest<T>(
  method: 'GET' | 'POST',
  apiPath: string,
  body?: Record<string, unknown>
): Promise<T> {
  const cfg = getSquareEnvConfig();
  if (!cfg.accessToken) {
    throw new Error('Square is not configured yet. Add SQUARE_ACCESS_TOKEN in Settings → Secrets.');
  }
  const response = await fetch(`${cfg.apiBaseUrl}${apiPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.accessToken}`,
      'Square-Version': SQUARE_API_VERSION,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const errors = Array.isArray(payload.errors)
      ? (payload.errors as Array<{ detail?: string; code?: string }>)
      : [];
    const detail = errors[0]?.detail || errors[0]?.code || `Square API error (${response.status})`;
    throw new Error(detail);
  }
  return payload as T;
}

async function resolveSquareLocation(forceRefresh = false): Promise<{
  locationId: string;
  locationName: string;
  businessName: string;
  currency: string;
  country: string;
} | null> {
  const cfg = getSquareEnvConfig();
  if (!cfg.configured) return null;

  const cacheKey = `${cfg.environment}:${cfg.applicationId}:${cfg.explicitLocationId}`;
  if (
    !forceRefresh &&
    squareLocationCache &&
    squareLocationCache.cacheKey === cacheKey &&
    Date.now() - squareLocationCache.fetchedAt < 10 * 60 * 1000
  ) {
    return {
      locationId: squareLocationCache.locationId,
      locationName: squareLocationCache.locationName,
      businessName: squareLocationCache.businessName,
      currency: squareLocationCache.currency,
      country: squareLocationCache.country,
    };
  }

  try {
    const data = await squareApiRequest<{
      locations?: Array<{
        id?: string;
        name?: string;
        business_name?: string;
        status?: string;
        currency?: string;
        country?: string;
        capabilities?: string[];
      }>;
    }>('GET', '/v2/locations');
    const locations = Array.isArray(data.locations) ? data.locations : [];
    const activeCardLocation =
      locations.find(
        (l) =>
          l.status === 'ACTIVE' &&
          Array.isArray(l.capabilities) &&
          l.capabilities.includes('CREDIT_CARD_PROCESSING')
      ) ||
      locations.find((l) => l.status === 'ACTIVE') ||
      locations[0];
    const matched =
      (cfg.explicitLocationId ? locations.find((l) => l.id === cfg.explicitLocationId) : undefined) ||
      activeCardLocation;

    const resolvedId = matched?.id || cfg.explicitLocationId;
    if (!resolvedId) return null;

    const result = {
      locationId: resolvedId,
      locationName: matched?.name || 'Primary Square Location',
      businessName: matched?.business_name || matched?.name || '24/7 Rides Mansfield',
      currency: matched?.currency || 'USD',
      country: matched?.country || 'US',
    };
    squareLocationCache = {
      cacheKey,
      ...result,
      fetchedAt: Date.now(),
    };
    return result;
  } catch (err) {
    if (cfg.explicitLocationId) {
      return {
        locationId: cfg.explicitLocationId,
        locationName: 'Configured Location',
        businessName: '24/7 Rides Mansfield',
        currency: 'USD',
        country: 'US',
      };
    }
    throw err;
  }
}

const ALLOWED_SAVED_CARD_BRANDS = new Set([
  'Visa',
  'Mastercard',
  'American Express',
  'Discover',
  'Debit / Credit',
  'VISA',
  'MASTERCARD',
  'AMERICAN_EXPRESS',
  'DISCOVER',
  'CARD',
]);

function sanitizeSavedCardMeta(input: {
  cardLast4?: unknown;
  cardBrand?: unknown;
  cardExpMonth?: unknown;
  cardExpYear?: unknown;
  cardBillingAddress?: unknown;
}): {
  cardLast4: string;
  cardBrand: string;
  cardExpMonth: string | null;
  cardExpYear: string | null;
  cardBillingAddress: string;
} | null {
  const digits4 = String(input.cardLast4 ?? '').replace(/\D/g, '');
  if (digits4.length !== 4) return null;
  const rawBrand = typeof input.cardBrand === 'string' ? input.cardBrand.trim() : '';
  const cardBrand = ALLOWED_SAVED_CARD_BRANDS.has(rawBrand) ? rawBrand : 'Debit / Credit';
  const rawMonth = String(input.cardExpMonth ?? '').replace(/\D/g, '');
  const monthNum = Number.parseInt(rawMonth, 10);
  const cardExpMonth =
    Number.isFinite(monthNum) && monthNum >= 1 && monthNum <= 12
      ? String(monthNum).padStart(2, '0')
      : null;
  const rawYear = String(input.cardExpYear ?? '').replace(/\D/g, '');
  const yearNum = rawYear.length === 2 ? 2000 + Number.parseInt(rawYear, 10) : Number.parseInt(rawYear, 10);
  const cardExpYear =
    Number.isFinite(yearNum) && yearNum >= 2024 && yearNum <= 2050 ? String(yearNum) : null;
  const cardBillingAddress =
    typeof input.cardBillingAddress === 'string'
      ? input.cardBillingAddress.trim().slice(0, 240)
      : '';
  return {
    cardLast4: digits4,
    cardBrand,
    cardExpMonth,
    cardExpYear,
    cardBillingAddress,
  };
}

async function createSquareCardPayment(params: {
  sourceId: string;
  customerId?: string | null;
  isCardOnFile?: boolean;
  amountDollars: number;
  kind: 'ride_fare' | 'ride_tip' | 'unpaid_balance';
  referenceId: string;
  note: string;
}): Promise<{
  paymentId: string;
  receiptUrl: string | null;
  cardLast4: string | null;
  cardBrand: string | null;
  expMonth: string | null;
  expYear: string | null;
  amountCents: number;
}> {
  const cleanSource = params.sourceId.trim();
  if (!cleanSource || cleanSource.length < 6 || cleanSource.length > 255) {
    throw new Error('Invalid Square card payment token.');
  }

  const sourceHash = crypto.createHash('sha256').update(cleanSource).digest('hex');
  if (!params.isCardOnFile) {
    const existingUse = db
      .prepare('SELECT paymentId FROM used_square_sources WHERE sourceHash = ?')
      .get(sourceHash) as { paymentId: string } | undefined;
    if (existingUse) {
      throw new Error('This card authorization token was already processed.');
    }
  }

  const loc = await resolveSquareLocation();
  if (!loc?.locationId) {
    throw new Error(
      'Unable to resolve Square Location ID. Add SQUARE_LOCATION_ID in Settings → Secrets or verify your Square Access Token.'
    );
  }

  const amountCents = Math.max(100, Math.round(params.amountDollars * 100));
  const idempotencyKey = crypto.randomUUID();

  const paymentPayload: Record<string, unknown> = {
    idempotency_key: idempotencyKey,
    source_id: cleanSource,
    location_id: loc.locationId,
    autocomplete: true,
    amount_money: {
      amount: amountCents,
      currency: 'USD',
    },
    reference_id: params.referenceId.slice(0, 40),
    note: params.note.slice(0, 480),
  };
  if (params.customerId && params.customerId.trim()) {
    paymentPayload.customer_id = params.customerId.trim();
  }

  const data = await squareApiRequest<{
    payment?: {
      id?: string;
      status?: string;
      receipt_url?: string;
      card_details?: {
        card?: {
          last_4?: string;
          card_brand?: string;
          exp_month?: number;
          exp_year?: number;
        };
      };
    };
  }>('POST', '/v2/payments', paymentPayload);

  const payment = data.payment;
  if (!payment?.id) {
    throw new Error('Square did not return a payment confirmation.');
  }
  if (payment.status !== 'COMPLETED' && payment.status !== 'APPROVED') {
    throw new Error(`Square payment was not completed (status: ${payment.status || 'UNKNOWN'}).`);
  }

  const receiptUrl = isSafeSquareReceiptUrl(payment.receipt_url)
    ? payment.receipt_url || null
    : null;
  const cardLast4 = payment.card_details?.card?.last_4 || null;
  const cardBrand = payment.card_details?.card?.card_brand
    ? String(payment.card_details.card.card_brand).toUpperCase()
    : null;
  const expMonth = payment.card_details?.card?.exp_month
    ? String(payment.card_details.card.exp_month).padStart(2, '0')
    : null;
  const expYear = payment.card_details?.card?.exp_year
    ? String(payment.card_details.card.exp_year)
    : null;

  if (!params.isCardOnFile) {
    db.prepare(`
      INSERT INTO used_square_sources (sourceHash, kind, referenceId, paymentId, amountCents, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(sourceHash, params.kind, params.referenceId, payment.id, amountCents, new Date().toISOString());
  }

  return {
    paymentId: payment.id,
    receiptUrl,
    cardLast4,
    cardBrand,
    expMonth,
    expYear,
    amountCents,
  };
}

async function saveSquareCardOnFileForRider(params: {
  riderId: string;
  riderName: string;
  riderEmail: string;
  existingCustomerId?: string | null;
  paymentId?: string;
  sourceId?: string;
  billingAddress?: string;
}): Promise<{
  squareCustomerId: string;
  squareCardId: string;
  cardLast4: string | null;
  cardBrand: string | null;
  expMonth: string | null;
  expYear: string | null;
} | null> {
  try {
    const cleanSource = String(params.sourceId || params.paymentId || '').trim();
    if (!cleanSource) return null;

    let customerId = (params.existingCustomerId || '').trim();
    if (!customerId) {
      const custResp = await squareApiRequest<{ customer?: { id?: string } }>('POST', '/v2/customers', {
        idempotency_key: crypto.randomUUID(),
        given_name: params.riderName.slice(0, 60),
        email_address: params.riderEmail.slice(0, 120),
        reference_id: params.riderId.slice(0, 60),
      });
      customerId = String(custResp.customer?.id || '').trim();
    }
    if (!customerId) return null;

    const cardBody: Record<string, unknown> = {
      customer_id: customerId,
    };
    if (params.billingAddress && params.billingAddress.trim()) {
      cardBody.billing_address = {
        address_line_1: params.billingAddress.trim().slice(0, 160),
      };
    }

    const cardResp = await squareApiRequest<{
      card?: {
        id?: string;
        last_4?: string;
        card_brand?: string;
        exp_month?: number;
        exp_year?: number;
      };
    }>('POST', '/v2/cards', {
      idempotency_key: crypto.randomUUID(),
      source_id: cleanSource,
      card: cardBody,
    });
    const cardId = String(cardResp.card?.id || '').trim();
    if (!cardId) return null;
    return {
      squareCustomerId: customerId,
      squareCardId: cardId,
      cardLast4: cardResp.card?.last_4 ? String(cardResp.card.last_4).replace(/\D/g, '').slice(-4) : null,
      cardBrand: cardResp.card?.card_brand ? String(cardResp.card.card_brand).toUpperCase() : null,
      expMonth: cardResp.card?.exp_month ? String(cardResp.card.exp_month).padStart(2, '0') : null,
      expYear: cardResp.card?.exp_year ? String(cardResp.card.exp_year) : null,
    };
  } catch {
    return null;
  }
}

async function createSquareRefund(params: {
  paymentId: string;
  amountDollars: number;
  reason: string;
}): Promise<{ refundId: string; status: string }> {
  const amountCents = Math.max(1, Math.round(params.amountDollars * 100));
  const data = await squareApiRequest<{
    refund?: {
      id?: string;
      status?: string;
    };
  }>('POST', '/v2/refunds', {
    idempotency_key: crypto.randomUUID(),
    payment_id: params.paymentId,
    amount_money: {
      amount: amountCents,
      currency: 'USD',
    },
    reason: params.reason.slice(0, 190),
  });
  if (!data.refund?.id) {
    throw new Error('Square did not return a refund confirmation.');
  }
  return {
    refundId: data.refund.id,
    status: data.refund.status || 'PENDING',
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
  viewerUserId: string | null = null,
  includeAdminCardLast4 = includeAdminReferral
): UserAccount {
  const role = r.role as UserRole;
  const userIdStr = String(r.id);
  const maskAdminPhone = !includeAdminReferral && (role === 'admin' || role === 'co_admin');
  const rawIsVip = Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount);
  // Expose VIP status to Admins (for backend VIP icon & checkbox) and to the rider's own session solely for accurate live fare quoting
  const canReceiveVipPricingFlag = includeAdminReferral || viewerUserId === userIdStr;
  const canSeeCardLast4 = includeAdminCardLast4 || viewerUserId === userIdStr;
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
    // Strictly masked saved-card metadata:
    // - Rider sees ONLY their own masked last 4, brand, expiry & billing address (NEVER full card number or CVV).
    // - Admins see ONLY the last 4 digits & brand for security purposes (staff/drivers cannot see any card info).
    cardLast4:
      canSeeCardLast4 && r.cardLast4
        ? String(r.cardLast4).replace(/\D/g, '').slice(-4) || null
        : null,
    cardBrand:
      canSeeCardLast4 && r.cardLast4 && r.cardBrand
        ? String(r.cardBrand)
        : null,
    cardExpMonth:
      viewerUserId === userIdStr && r.cardLast4 && r.cardExpMonth ? String(r.cardExpMonth) : null,
    cardExpYear:
      viewerUserId === userIdStr && r.cardLast4 && r.cardExpYear ? String(r.cardExpYear) : null,
    cardBillingAddress:
      viewerUserId === userIdStr && r.cardLast4
        ? String(r.cardBillingAddress || r.billingAddress || r.homeAddress || '')
        : null,
    cardAuthorized:
      canSeeCardLast4 &&
      Boolean(r.cardAuthorized) &&
      Boolean(r.cardLast4),
    cardEncrypted:
      canSeeCardLast4 && Boolean(r.cardLast4),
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
        : r.paymentProvider === 'square' || Boolean(r.squarePaymentId)
          ? 'square'
          : 'card',
    squarePaymentId: r.squarePaymentId ? String(r.squarePaymentId) : null,
    squareReceiptUrl: isSafeSquareReceiptUrl(r.squareReceiptUrl ? String(r.squareReceiptUrl) : null)
      ? String(r.squareReceiptUrl)
      : null,
    squareRefundId: r.squareRefundId ? String(r.squareRefundId) : null,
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
  const rawUsers = db.prepare('SELECT * FROM users ORDER BY createdAt ASC').all() as Record<
    string,
    unknown
  >[];
  const viewerRow = viewerUserId
    ? rawUsers.find((r) => String(r.id) === viewerUserId)
    : undefined;
  const isMainAdminView =
    isAdminView &&
    Boolean(
      viewerRow &&
        isFullAdminAccount({
          id: String(viewerRow.id),
          name: String(viewerRow.name || ''),
          role: String(viewerRow.role || ''),
          adminTitle: viewerRow.adminTitle ? String(viewerRow.adminTitle) : null,
        })
    );
  const isSupervisorChatAdmin = isAdminView;
  const users = rawUsers.map((r) => mapUser(r, isMainAdminView, viewerUserId, isAdminView));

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
      'SELECT driverId, completedAt FROM driver_safety_checklists WHERE allPassed = 1 AND businessDate = ? ORDER BY completedAt DESC'
    )
    .all(currentBusinessDate) as Array<{ driverId: string; completedAt: string }>;
  for (const row of rawTodayChecklists) {
    const dId = String(row.driverId);
    if (!todayChecklistByDriver.has(dId)) {
      todayChecklistByDriver.set(dId, String(row.completedAt));
    }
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
      s.payoutMethod === 'cash_pickup' || s.payoutMethod === 'cash_paid_to_admin'
        ? (s.payoutMethod as SettlementRecord['payoutMethod'])
        : 'direct_settlement',
    atmFee: round2(Number(s.atmFee || 0)),
    status: s.status as 'pending' | 'paid',
    payoutDestinationLabel: s.payoutDestinationLabel ? String(s.payoutDestinationLabel) : null,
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

// Sandbox Mode is permanently deactivated — Live Mode is always enforced.
function isSandboxModeActive(): boolean {
  return false;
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

function computeCurrentAppVersion(): string {
  const hash = crypto.createHash('sha256');
  if (process.env.K_REVISION) {
    hash.update(`rev:${process.env.K_REVISION}|`);
  }
  const distIndexPath = path.join(__dirname, 'dist', 'index.html');
  if (fs.existsSync(distIndexPath)) {
    try {
      hash.update(fs.readFileSync(distIndexPath));
    } catch {
      // Ignore transient read during build
    }
  }
  const watchedFiles = [
    'server.ts',
    'index.html',
    'package.json',
    'src/App.tsx',
    'src/components/DriverView.tsx',
    'src/components/AdminPortal.tsx',
    'src/components/RiderView.tsx',
  ];
  for (const rel of watchedFiles) {
    const full = path.join(__dirname, rel);
    try {
      const stat = fs.statSync(full);
      hash.update(`${rel}:${stat.size}:${Math.floor(stat.mtimeMs)}|`);
    } catch {
      // File may not exist in production bundle
    }
  }
  return hash.digest('hex').slice(0, 12);
}

async function createServer() {
  const app = express();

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

  let activeAppVersion = computeCurrentAppVersion();
  let activeAppVersionDeployedAt = new Date().toISOString();

  function refreshAppVersionIfChanged(): {
    version: string;
    deployedAt: string;
    changed: boolean;
  } {
    const latest = computeCurrentAppVersion();
    if (latest !== activeAppVersion) {
      activeAppVersion = latest;
      activeAppVersionDeployedAt = new Date().toISOString();
      const payload = JSON.stringify({
        type: 'app:update_available',
        appVersion: activeAppVersion,
        deployedAt: activeAppVersionDeployedAt,
        timestamp: activeAppVersionDeployedAt,
      });
      wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      });
      return {
        version: activeAppVersion,
        deployedAt: activeAppVersionDeployedAt,
        changed: true,
      };
    }
    return {
      version: activeAppVersion,
      deployedAt: activeAppVersionDeployedAt,
      changed: false,
    };
  }

  function broadcastUpdate(eventType: string) {
    const payload = JSON.stringify({
      type: eventType,
      appVersion: activeAppVersion,
      timestamp: new Date().toISOString(),
    });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    });
  }

  wss.on('connection', (ws) => {
    const currentVer = refreshAppVersionIfChanged();
    ws.send(
      JSON.stringify({
        type: 'connected',
        appVersion: currentVer.version,
        deployedAt: currentVer.deployedAt,
        timestamp: new Date().toISOString(),
      })
    );
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg && msg.type === 'ping' && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'pong',
              appVersion: activeAppVersion,
              deployedAt: activeAppVersionDeployedAt,
              timestamp: new Date().toISOString(),
            })
          );
        }
      } catch {
        // Ignore non-JSON frames
      }
    });
  });

  // Server-side WebSocket heartbeat every 25s + passive build-version watcher so online Drivers & Admins
  // stay connected seamlessly and receive a safe-refresh notice whenever an update is published.
  setInterval(() => {
    refreshAppVersionIfChanged();
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping();
        } catch {
          // Ignore closing sockets
        }
      }
    });
  }, 25_000);

  // Active 10-minute server-to-driver phone keep-alive ping so mobile browsers/PWAs never time out or drop sessions
  setInterval(() => {
    const pingPayload = JSON.stringify({
      type: 'driver:keepalive_ping',
      intervalMinutes: 10,
      appVersion: activeAppVersion,
      deployedAt: activeAppVersionDeployedAt,
      timestamp: new Date().toISOString(),
    });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(pingPayload);
        } catch {
          // Ignore closing sockets
        }
      }
    });
  }, 10 * 60 * 1000);

  // Public read-only build version endpoint so clients detect republishes without forced reloads
  app.get('/api/app-version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const latest = refreshAppVersionIfChanged();
    res.json({
      version: latest.version,
      deployedAt: latest.deployedAt,
    });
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
    hydrateAllTodaySafetyChecklistsFromCookie(req);
    if (viewerUserId && (safeRole === 'driver' || safeRole === 'admin' || safeRole === 'co_admin')) {
      getDriverTodaySafetyChecklist(viewerUserId, req, res);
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

  // Ensure the primary public live domain defaults to https://247rides.ai.studio
  // and migrate any older temporary *.run.app URL saved prior to the custom domain launch.
  {
    const existingWebsiteUrl = readAppSetting('website_url').trim();
    const migratedFlag = readAppSetting('update_qr_domain_247rides_v1').trim();
    const isLegacyTempUrl =
      !existingWebsiteUrl ||
      /\.run\.app\b/i.test(existingWebsiteUrl) ||
      /localhost|127\.0\.0\.1/i.test(existingWebsiteUrl);
    if (!existingWebsiteUrl || (migratedFlag !== '1' && isLegacyTempUrl)) {
      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO app_settings (key, value, updatedAt)
        VALUES ('website_url', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
      `).run(DEFAULT_PUBLIC_APP_URL, nowIso);
      db.prepare(`
        INSERT INTO app_settings (key, value, updatedAt)
        VALUES ('update_qr_domain_247rides_v1', '1', ?)
        ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt
      `).run(nowIso);
      flushDatabaseToDisk();
    } else if (migratedFlag !== '1') {
      db.prepare(`
        INSERT INTO app_settings (key, value, updatedAt)
        VALUES ('update_qr_domain_247rides_v1', '1', ?)
        ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = excluded.updatedAt
      `).run(new Date().toISOString());
      flushDatabaseToDisk();
    }
  }

  app.get('/api/public/share-links', (_req, res) => {
    res.json({
      websiteUrl: readAppSetting('website_url') || DEFAULT_PUBLIC_APP_URL,
      firebaseWebUrl: readAppSetting('firebase_web_url'),
      iosAppStoreUrl: readAppSetting('ios_app_store_url'),
      androidPlayStoreUrl: readAppSetting('android_play_store_url'),
    });
  });

  app.put('/api/admin/share-links', (req, res) => {
    const admin = requireFullAdminSession(req, res);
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
  // Supports ?app=rider, ?app=driver, and ?app=admin
  // Mobile iOS -> Apple App Store link (Rider, if configured) or iOS install flow
  // Mobile Android -> Google Play Store link (Rider, if configured) or Android install flow
  // Computer / Desktop OS -> Direct 24/7 Rides workspace on primary website domain
  app.get('/get-app', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Vary', 'User-Agent, Sec-CH-UA-Platform, Sec-CH-UA-Mobile');

    const rawApp = typeof req.query.app === 'string' ? req.query.app.trim().toLowerCase() : 'rider';
    const targetApp = rawApp === 'driver' ? 'driver' : rawApp === 'admin' ? 'admin' : 'rider';

    const ua = String(req.headers['user-agent'] || '');
    const chPlatform = String(req.headers['sec-ch-ua-platform'] || '').replace(/"/g, '');

    const isIOS = /iPhone|iPad|iPod|CriOS|FxiOS/i.test(ua) || /^iOS$/i.test(chPlatform);
    const isAndroid = !isIOS && (/Android/i.test(ua) || /^Android$/i.test(chPlatform));

    const safeWebsiteUrl = (sanitizeHttpUrl(readAppSetting('website_url')) || '').replace(/\/$/, '');
    const safeIosStoreUrl = sanitizeHttpUrl(readAppSetting('ios_app_store_url')) || '';
    const safeAndroidStoreUrl = sanitizeHttpUrl(readAppSetting('android_play_store_url')) || '';

    if (targetApp === 'admin') {
      if (isIOS) {
        return res.redirect(302, '/?app=admin&mobile=1&install=ios');
      }
      if (isAndroid) {
        return res.redirect(302, '/?app=admin&mobile=1&install=android');
      }
      return res.redirect(302, safeWebsiteUrl ? `${safeWebsiteUrl}/?app=admin` : '/?app=admin');
    }

    if (isIOS) {
      if (targetApp === 'rider' && safeIosStoreUrl) {
        return res.redirect(302, safeIosStoreUrl);
      }
      return res.redirect(302, `/?app=${targetApp}&mobile=1&install=ios&signup=1`);
    }

    if (isAndroid) {
      if (targetApp === 'rider' && safeAndroidStoreUrl) {
        return res.redirect(302, safeAndroidStoreUrl);
      }
      return res.redirect(302, `/?app=${targetApp}&mobile=1&install=android&signup=1`);
    }

    // Computer OS (Windows, macOS, Linux, ChromeOS, etc.) -> 24/7 Rides Website targeting the requested app
    if (safeWebsiteUrl) {
      return res.redirect(302, `${safeWebsiteUrl}/?app=${targetApp}`);
    }
    return res.redirect(302, `/?app=${targetApp}`);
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

  // Sandbox Mode & sign-in bypass are permanently deactivated; all sign-in protocols are always enforced.
  app.post('/api/auth/open-session', (_req, res) => {
    return res.status(403).json({
      error:
        'Sandbox Mode is permanently deactivated. Live Mode is always active — please sign in with your account credentials.',
    });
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
    const token = createAdminSession(adminId, role, false, res, req);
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
    const { phone, identifier, password } = req.body || {};
    const rawId =
      typeof phone === 'string' && phone.trim()
        ? phone.trim()
        : typeof identifier === 'string'
          ? identifier.trim()
          : '';
    const phoneDigits = normalizePhoneDigits(rawId);
    const lowerId = rawId.toLowerCase();
    const isJackEmailLookup =
      lowerId === 'jshardy72@outlook.com' || lowerId === 'jack.hardy@247ridesmansfield.com';
    const rawPwd = typeof password === 'string' ? password : '';

    if ((!isJackEmailLookup && phoneDigits.length < 7) || !rawPwd) {
      return res
        .status(400)
        .json({ error: 'Admin phone number and password are required.' });
    }

    const admins = db
      .prepare("SELECT * FROM users WHERE role IN ('admin', 'co_admin')")
      .all() as Record<string, unknown>[];
    const matched = admins.find((u) =>
      isJackEmailLookup
        ? String(u.id) === 'admin-2'
        : normalizePhoneDigits(String(u.phone || '')) === phoneDigits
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
    const storedHash = String(matched.passwordHash);
    const pwdMatches =
      verifyPassword(rawPwd, storedHash) ||
      (rawPwd !== rawPwd.trim() && verifyPassword(rawPwd.trim(), storedHash));
    if (!pwdMatches) {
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
    const token = createAdminSession(adminId, role, mustChangePassword, res, req);
    getDriverTodaySafetyChecklist(adminId, req, res);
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

  // Cryptographically verified Main Admin Google Sign-In (strictly restricted to verified jshardy72@outlook.com)
  // Verifies the Firebase ID token directly with Google Identity Toolkit so Main Admin Jack can never be locked out
  // across container restarts or republishes, and can optionally reset his phone+password securely.
  app.post('/api/auth/admin-google-login', async (req, res) => {
    const { idToken, resetPassword } = req.body || {};
    const rawIdToken = typeof idToken === 'string' ? idToken.trim() : '';
    if (!rawIdToken || rawIdToken.length > 8192) {
      return res.status(400).json({ error: 'Valid Google verification token is required.' });
    }

    let firebaseApiKey = '';
    try {
      const cfgPath = path.join(__dirname, 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { apiKey?: string };
        firebaseApiKey = String(parsed.apiKey || '').trim();
      }
    } catch {
      // handled below
    }
    if (!firebaseApiKey) {
      return res.status(503).json({ error: 'Firebase verification is not configured on this server.' });
    }

    let verifiedEmail = '';
    let emailVerified = false;
    try {
      const verifyResp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: rawIdToken }),
        }
      );
      if (!verifyResp.ok) {
        return res.status(401).json({ error: 'Google sign-in verification failed. Please try again.' });
      }
      const verifyData = (await verifyResp.json()) as {
        users?: Array<{ email?: string; emailVerified?: boolean; disabled?: boolean }>;
      };
      const fbUser = verifyData.users?.[0];
      if (!fbUser || fbUser.disabled) {
        return res.status(401).json({ error: 'Google account could not be verified.' });
      }
      verifiedEmail = String(fbUser.email || '').trim().toLowerCase();
      emailVerified = fbUser.emailVerified === true;
    } catch {
      return res.status(502).json({ error: 'Unable to reach Google verification service. Please try again.' });
    }

    if (!emailVerified || verifiedEmail !== 'jshardy72@outlook.com') {
      return res.status(403).json({
        error: 'Only verified Main Admin Jack Hardy (jshardy72@outlook.com) may use Main Admin Google Sign-In.',
      });
    }

    const jackRow = db.prepare("SELECT * FROM users WHERE id = 'admin-2'").get() as
      | Record<string, unknown>
      | undefined;
    if (!jackRow) {
      return res.status(404).json({ error: 'Main Admin account not found.' });
    }

    if (resetPassword === true) {
      db.prepare("UPDATE users SET passwordHash = NULL, mustChangePassword = 0 WHERE id = 'admin-2'").run();
      flushDatabaseToDisk();
      logAdminActivity({
        admin: { id: 'admin-2', name: String(jackRow.name || 'Jack Hardy'), role: 'admin' },
        category: 'security_auth',
        action: 'Main Admin Password Reset via Verified Google Account',
        targetType: 'admin',
        targetId: 'admin-2',
        targetName: String(jackRow.name || 'Jack Hardy'),
        summary: 'Jack Hardy verified with jshardy72@outlook.com via Google and unlocked First-Time Password Setup for 614-512-4390.',
      });
      return res.json({
        ok: true,
        passwordCleared: true,
        phone: String(jackRow.phone || JACK_HARDY_PHONE),
      });
    }

    const alreadyInDriver = hasActiveDriverSessionForUser('admin-2');
    db.prepare("UPDATE users SET adminOnline = 0, isAlsoDriver = ? WHERE id = 'admin-2'").run(
      alreadyInDriver ? 1 : 0
    );
    if (!alreadyInDriver) {
      db.prepare("UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = 'admin-2'").run();
      normalizeQueueOrdering();
    }
    broadcastUpdate('admin:login_mode_reset');

    const token = createAdminSession('admin-2', 'admin', false, res, req);
    logAdminActivity({
      admin: { id: 'admin-2', name: String(jackRow.name || 'Jack Hardy'), role: 'admin' },
      category: 'security_auth',
      action: 'Main Admin Signed In via Verified Google Account',
      targetType: 'admin',
      targetId: 'admin-2',
      targetName: String(jackRow.name || 'Jack Hardy'),
      summary: 'Jack Hardy signed in via cryptographically verified Google account (jshardy72@outlook.com).',
    });
    flushDatabaseToDisk();

    return res.json({
      ok: true,
      token,
      adminId: 'admin-2',
      adminName: String(jackRow.name || 'Jack Hardy'),
      role: 'admin' as const,
      mustChangePassword: false,
      requiresModeSelection: true,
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
    updatePersistentSessionPasswordFlag(found.token, false);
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
    const cookies = parseCookies(req);
    const token = extractBearerToken(req) || cookies[ADMIN_SESSION_COOKIE] || null;
    if (token) {
      const existing = lookupAdminSessionByToken(token);
      adminSessions.delete(token);
      deletePersistentSessionToken(token);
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
    clearPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, req);
    res.json({ ok: true });
  });

  // ---- ONLINE KEEP-ALIVE HEARTBEAT & SESSION RESTORE (Never go idle or log out Driver/Admin while online) ----
  app.post('/api/auth/keep-alive', (req, res) => {
    const cookies = parseCookies(req);
    const token =
      extractBearerToken(req) ||
      cookies[DRIVER_SESSION_COOKIE] ||
      cookies[ADMIN_SESSION_COOKIE] ||
      null;
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Authorization Bearer token required.' });
    }
    const now = Date.now();
    const adminSess = lookupAdminSessionByToken(token);
    if (adminSess) {
      const admin = isAdminUser(adminSess.userId);
      if (!admin) {
        adminSessions.delete(token);
        deletePersistentSessionToken(token);
        clearPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, req);
        return res.status(401).json({ ok: false, error: 'Admin session no longer active.' });
      }
      adminSess.lastActiveAt = now;
      touchPersistentSession(token, now);
      setPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, token, req);
      const verInfo = refreshAppVersionIfChanged();
      return res.json({
        ok: true,
        active: true,
        kind: 'admin',
        userId: admin.id,
        token,
        appVersion: verInfo.version,
        deployedAt: verInfo.deployedAt,
        serverTime: new Date(now).toISOString(),
      });
    }

    const driverSess = lookupDriverSessionByToken(token);
    if (driverSess) {
      const drvBlock = db
        .prepare('SELECT blockedFromAllApps, employmentStatus FROM drivers WHERE userId = ?')
        .get(driverSess.userId) as { blockedFromAllApps?: number; employmentStatus?: string } | undefined;
      if (drvBlock && (Boolean(drvBlock.blockedFromAllApps) || drvBlock.employmentStatus === 'terminated')) {
        revokeSessionsForUser(driverSess.userId);
        clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
        return res.status(403).json({ ok: false, error: 'Driver account access revoked.' });
      }
      driverSess.lastActiveAt = now;
      touchPersistentSession(token, now);
      setPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, token, req);
      const verInfo = refreshAppVersionIfChanged();
      return res.json({
        ok: true,
        active: true,
        kind: 'driver',
        userId: driverSess.userId,
        token,
        appVersion: verInfo.version,
        deployedAt: verInfo.deployedAt,
        serverTime: new Date(now).toISOString(),
      });
    }

    return res.status(401).json({ ok: false, error: 'Session not found.' });
  });

  app.get('/api/auth/restore-session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site') {
      return res.status(403).json({ error: 'Cross-site session restore blocked.' });
    }
    const origin = req.headers.origin;
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (origin && expectedHost) {
      try {
        if (new URL(origin).host !== expectedHost) {
          return res.status(403).json({ error: 'Origin mismatch.' });
        }
      } catch {
        return res.status(403).json({ error: 'Invalid origin.' });
      }
    }

    const cookies = parseCookies(req);
    let restoredDriver: {
      token: string;
      driverId: string;
      driverName: string;
      mustChangePassword: boolean;
    } | null = null;
    let restoredAdmin: {
      token: string;
      adminId: string;
      adminName: string;
      role: 'admin' | 'co_admin';
      mustChangePassword: boolean;
      requiresModeSelection: boolean;
    } | null = null;

    const driverCookieToken = cookies[DRIVER_SESSION_COOKIE];
    if (driverCookieToken) {
      const sess = lookupDriverSessionByToken(driverCookieToken);
      if (sess) {
        const drvRow = db
          .prepare('SELECT userId, name, blockedFromAllApps, employmentStatus FROM drivers WHERE userId = ?')
          .get(sess.userId) as
          | { userId: string; name: string; blockedFromAllApps?: number; employmentStatus?: string }
          | undefined;
        if (drvRow && !drvRow.blockedFromAllApps && drvRow.employmentStatus !== 'terminated') {
          setPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, driverCookieToken, req);
          getDriverTodaySafetyChecklist(drvRow.userId, req, res);
          restoredDriver = {
            token: driverCookieToken,
            driverId: drvRow.userId,
            driverName: drvRow.name,
            mustChangePassword: sess.mustChangePassword,
          };
        } else {
          driverSessions.delete(driverCookieToken);
          deletePersistentSessionToken(driverCookieToken);
          clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
        }
      } else {
        clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
      }
    }

    const adminCookieToken = cookies[ADMIN_SESSION_COOKIE];
    if (adminCookieToken) {
      const sess = lookupAdminSessionByToken(adminCookieToken);
      if (sess) {
        const adminUser = isAdminUser(sess.userId);
        if (adminUser) {
          setPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, adminCookieToken, req);
          getDriverTodaySafetyChecklist(adminUser.id, req, res);
          restoredAdmin = {
            token: adminCookieToken,
            adminId: adminUser.id,
            adminName: adminUser.name,
            role: adminUser.role === 'co_admin' ? 'co_admin' : 'admin',
            mustChangePassword: sess.mustChangePassword,
            requiresModeSelection: false,
          };
        } else {
          adminSessions.delete(adminCookieToken);
          deletePersistentSessionToken(adminCookieToken);
          clearPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, req);
        }
      } else {
        clearPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, req);
      }
    }

    res.json({
      driver: restoredDriver,
      admin: restoredAdmin,
    });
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
    const admin = requireFullAdminSession(req, res);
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

  // ---- NEW ACCOUNT REGISTRATION (Riders ONLY — ONLY stores Name, Home/Billing Address, Phone, Email, Face Photo & Optional Masked Card) ----
  app.post('/api/users/register', async (req, res) => {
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
      saveCard,
      squareSourceId,
      cardLast4,
      cardBrand,
      cardExpMonth,
      cardExpYear,
      cardBillingAddress,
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

    // Optional saved card at sign-up: store ONLY PCI-safe masked last 4, brand, expiry, billing address, and Square vault token (NEVER full card number or CVV)
    const cleanCardBilling =
      typeof cardBillingAddress === 'string' && cardBillingAddress.trim()
        ? cardBillingAddress.trim().slice(0, 240)
        : cleanBilling;
    let savedCardLast4: string | null = null;
    let savedCardBrand: string | null = null;
    let savedCardExpMonth: string | null = null;
    let savedCardExpYear: string | null = null;
    let savedSquareCustomerId: string | null = null;
    let savedSquareCardId: string | null = null;

    if (saveCard === true) {
      const sqCfg = getSquareEnvConfig();
      const rawSqSource = typeof squareSourceId === 'string' ? squareSourceId.trim() : '';
      if (sqCfg.configured && rawSqSource) {
        const vaulted = await saveSquareCardOnFileForRider({
          riderId: id,
          riderName: cleanName,
          riderEmail: cleanEmail,
          sourceId: rawSqSource,
          billingAddress: cleanCardBilling,
        });
        if (!vaulted || !vaulted.cardLast4) {
          return res.status(400).json({
            error:
              'Unable to save your debit/credit card via Square. Please double-check your card details or uncheck Save Card to finish creating your account.',
          });
        }
        savedSquareCustomerId = vaulted.squareCustomerId;
        savedSquareCardId = vaulted.squareCardId;
        savedCardLast4 = vaulted.cardLast4;
        savedCardBrand = vaulted.cardBrand || 'Debit / Credit';
        savedCardExpMonth = vaulted.expMonth;
        savedCardExpYear = vaulted.expYear;
      } else {
        const savedCardMeta = sanitizeSavedCardMeta({
          cardLast4,
          cardBrand,
          cardExpMonth,
          cardExpYear,
          cardBillingAddress: cleanCardBilling,
        });
        if (savedCardMeta) {
          savedCardLast4 = savedCardMeta.cardLast4;
          savedCardBrand = savedCardMeta.cardBrand;
          savedCardExpMonth = savedCardMeta.cardExpMonth;
          savedCardExpYear = savedCardMeta.cardExpYear;
        }
      }
    }

    const hasAuthorizedCard = Boolean(savedCardLast4);

    db.prepare(`
      INSERT INTO users (
        id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress, billingAddress, facePhoto,
        cardLast4, cardBrand, cardExpMonth, cardExpYear, cardBillingAddress, squareCustomerId, squareCardId, cardAuthorized, passwordHash, mustChangePassword,
        idType, idDob, idExpirationDate, idVerified, idRedactedImage,
        seniorDiscount, militaryDiscount, preferredDriverId,
        isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee, createdAt
      ) VALUES (?, ?, ?, ?, 'rider', NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, 0, NULL, 0, 0, NULL, 0, 0, 0, NULL, NULL, ?)
    `).run(
      id,
      cleanName,
      cleanPhone,
      cleanEmail,
      cleanHome,
      hasAuthorizedCard ? cleanCardBilling : cleanBilling,
      cleanFacePhoto,
      savedCardLast4,
      savedCardBrand,
      savedCardExpMonth,
      savedCardExpYear,
      hasAuthorizedCard ? cleanCardBilling : '',
      savedSquareCustomerId,
      savedSquareCardId,
      hasAuthorizedCard ? 1 : 0,
      pwdHash,
      now
    );

    flushDatabaseToDisk();
    const token = createRiderSession(id, false);
    broadcastUpdate('user:created');
    res.json({ ok: true, id, token, riderName: cleanName });
  });

  // Rider Only: Remove saved card from their own account
  app.delete('/api/riders/me/saved-card', (req, res) => {
    const found = getRiderBearerSession(req);
    if (!found) {
      return res.status(401).json({ error: 'Rider sign-in required to manage saved payment methods.' });
    }
    db.prepare(`
      UPDATE users
      SET cardLast4 = NULL,
          cardBrand = NULL,
          cardExpMonth = NULL,
          cardExpYear = NULL,
          cardBillingAddress = '',
          squareCustomerId = NULL,
          squareCardId = NULL,
          cardAuthorized = 0
      WHERE id = ? AND role = 'rider'
    `).run(found.session.userId);
    flushDatabaseToDisk();
    broadcastUpdate('user:card_removed');
    return res.json({ ok: true });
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

  // ---- RIDER SELF-PAY UNPAID CANCELLATION BALANCE (Square Up Card Charge -> Unblocks Rider & Address) ----
  app.post('/api/riders/:id/pay-balance', async (req, res) => {
    const { id } = req.params;
    const { squareSourceId } = req.body || {};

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

    const sqCfg = getSquareEnvConfig();
    if (!sqCfg.configured) {
      return res.status(400).json({
        error:
          'Square is awaiting API credentials in Settings → Secrets. Please add SQUARE_ACCESS_TOKEN and SQUARE_APPLICATION_ID or contact Supervisor Chat.',
      });
    }

    if (typeof squareSourceId !== 'string' || !squareSourceId.trim()) {
      return res.status(400).json({
        error: 'Card payment via Square is required to clear your unpaid balance.',
      });
    }

    try {
      const charged = await createSquareCardPayment({
        sourceId: squareSourceId,
        amountDollars: balanceOwed,
        kind: 'unpaid_balance',
        referenceId: id,
        note: `24/7 Rides Unpaid Cancellation Balance (${String(rider.name)})`,
      });

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET unpaidBalance = 0, isBlocked = 0 WHERE id = ?').run(id);
      db.prepare(
        'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ? WHERE riderId = ? AND clearedAt IS NULL AND isBannedCustomer = 0'
      ).run(nowIso, 'square-self-pay', id);

      broadcastUpdate('rider:balance_paid');
      return res.json({
        ok: true,
        paidAmount: balanceOwed,
        squarePaymentId: charged.paymentId,
        receiptUrl: charged.receiptUrl,
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to process Square balance payment.',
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

    const token = createDriverSession(driverId, matchedUser.role as UserRole, false, res, req);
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
    const lowerId = rawId.toLowerCase();
    const isJackEmailLookup =
      lowerId === 'jshardy72@outlook.com' || lowerId === 'jack.hardy@247ridesmansfield.com';
    if (!isJackEmailLookup && idDigits.length < 7) {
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

    const matchedUser = candidateRows.find((u) =>
      isJackEmailLookup
        ? String(u.id) === 'admin-2'
        : normalizePhoneDigits(String(u.phone || '')) === idDigits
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

    const storedDriverHash = String(matchedUser.passwordHash);
    const valid =
      verifyPassword(rawPwd, storedDriverHash) ||
      (rawPwd !== rawPwd.trim() && verifyPassword(rawPwd.trim(), storedDriverHash));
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
      mustChangePassword,
      res,
      req
    );
    const todayChecklist = getDriverTodaySafetyChecklist(driverId, req, res);

    res.json({
      ok: true,
      token,
      driverId,
      driverName: String(matchedUser.name),
      mustChangePassword,
      dailySafetyChecklistCompletedToday: Boolean(todayChecklist),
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
    updatePersistentSessionPasswordFlag(found.token, false);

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
    const dailyTips = round2(Number(driver.dailyTips || 0));
    const cashCollected = round2(Number(driver.dailyCashCollected || 0));
    const netAmount = calculateDriverDailyNet(creditEarned, dailyTips, cashCollected);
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
    const cookies = parseCookies(req);
    const token = extractBearerToken(req) || cookies[DRIVER_SESSION_COOKIE] || null;
    const sess = token ? lookupDriverSessionByToken(token) : null;
    let autoPayResult: ReturnType<typeof executeDriverLogOffAutoPay> | null = null;
    if (sess && token) {
      autoPayResult = executeDriverLogOffAutoPay(sess.userId);
      if (!autoPayResult.ok) {
        return res.status(400).json({ error: autoPayResult.error });
      }
      driverSessions.delete(token);
      deletePersistentSessionToken(token);
      broadcastUpdate('driver:logoff_autopay');
    } else if (token) {
      driverSessions.delete(token);
      deletePersistentSessionToken(token);
    }
    clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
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

  // ---- SQUARE UP CREDIT CARD PROCESSOR & APPLE PAY CONFIGURATION ----
  const APPLE_PAY_DOMAIN_FILE_NAME = 'apple-developer-merchantid-domain-association';
  const APPLE_PAY_PRIMARY_DOMAIN = '247rides.ai.studio';
  const APPLE_PAY_VERIFICATION_URL = `https://${APPLE_PAY_PRIMARY_DOMAIN}/.well-known/${APPLE_PAY_DOMAIN_FILE_NAME}`;

  const resolveApplePayAssociationFilePath = (): string | null => {
    const candidates = [
      path.join(__dirname, 'public', '.well-known', APPLE_PAY_DOMAIN_FILE_NAME),
      path.join(__dirname, 'dist', '.well-known', APPLE_PAY_DOMAIN_FILE_NAME),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  };

  app.get('/.well-known/apple-developer-merchantid-domain-association', (_req, res) => {
    const filePath = resolveApplePayAssociationFilePath();
    if (!filePath) {
      return res.status(404).type('text/plain').send('Apple Pay domain association file not found.');
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(filePath);
  });

  app.get('/api/payments/square/config', async (_req, res) => {
    const cfg = getSquareEnvConfig();
    const applePayDomainVerifiedHosted = Boolean(resolveApplePayAssociationFilePath());
    if (!cfg.configured) {
      return res.json({
        configured: false,
        applicationId: null,
        locationId: null,
        environment: 'unconfigured',
        locationName: null,
        applePayEnabled: false,
        applePayDomainVerificationUrl: APPLE_PAY_VERIFICATION_URL,
        applePayDomainFileHosted: applePayDomainVerifiedHosted,
      });
    }
    try {
      const loc = await resolveSquareLocation();
      return res.json({
        configured: Boolean(loc?.locationId),
        applicationId: loc?.locationId ? cfg.applicationId : null,
        locationId: loc?.locationId || null,
        environment: cfg.environment,
        locationName: loc?.locationName || null,
        applePayEnabled: Boolean(loc?.locationId && applePayDomainVerifiedHosted),
        applePayDomainVerificationUrl: APPLE_PAY_VERIFICATION_URL,
        applePayDomainFileHosted: applePayDomainVerifiedHosted,
      });
    } catch {
      return res.json({
        configured: false,
        applicationId: null,
        locationId: null,
        environment: cfg.environment,
        locationName: null,
        applePayEnabled: false,
        applePayDomainVerificationUrl: APPLE_PAY_VERIFICATION_URL,
        applePayDomainFileHosted: applePayDomainVerifiedHosted,
      });
    }
  });

  app.post('/api/admin/payments/square/register-apple-pay-domain', async (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const cfg = getSquareEnvConfig();
    if (!cfg.configured) {
      return res.status(400).json({
        error:
          'Add SQUARE_ACCESS_TOKEN, SQUARE_APPLICATION_ID, and SQUARE_ENVIRONMENT=production in Settings → Secrets first.',
      });
    }

    const requestedDomain = String((req.body as { domainName?: unknown })?.domainName || APPLE_PAY_PRIMARY_DOMAIN)
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    const allowedDomains = new Set([APPLE_PAY_PRIMARY_DOMAIN]);
    for (const candidateUrl of [
      readAppSetting('website_url') || DEFAULT_PUBLIC_APP_URL,
      (process.env.APP_URL || '').trim(),
    ]) {
      if (!candidateUrl || candidateUrl === 'MY_APP_URL') continue;
      try {
        const parsed = new URL(candidateUrl);
        if (parsed.hostname) allowedDomains.add(parsed.hostname.toLowerCase());
      } catch {
        // ignore invalid URL
      }
    }
    if (!requestedDomain || !allowedDomains.has(requestedDomain)) {
      return res.status(400).json({
        error: `Domain must match your configured live domain (${APPLE_PAY_PRIMARY_DOMAIN}).`,
      });
    }

    try {
      const sqRes = await fetch(`${cfg.apiBaseUrl}/v2/apple-pay/domains`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.accessToken}`,
          'Square-Version': SQUARE_API_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ domain_name: requestedDomain }),
      });
      const sqJson = (await sqRes.json().catch(() => ({}))) as {
        status?: string;
        errors?: Array<{ detail?: string; code?: string }>;
      };
      if (!sqRes.ok) {
        const msg =
          sqJson.errors?.[0]?.detail || `Square Apple Pay domain registration failed (${sqRes.status}).`;
        return res.status(502).json({ error: msg, domainName: requestedDomain });
      }
      return res.json({
        ok: true,
        domainName: requestedDomain,
        status: sqJson.status || 'VERIFIED',
        verificationUrl: `https://${requestedDomain}/.well-known/${APPLE_PAY_DOMAIN_FILE_NAME}`,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to reach Square Apple Pay API.',
      });
    }
  });

  app.get('/api/admin/payments/square/status', async (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const cfg = getSquareEnvConfig();
    if (!cfg.configured) {
      return res.json({
        ok: true,
        configured: false,
        environment: cfg.environment,
        hasAccessToken: cfg.hasAccessToken,
        hasApplicationId: cfg.hasApplicationId,
        hasExplicitLocationId: Boolean(cfg.explicitLocationId),
        location: null,
        error: null,
      });
    }

    try {
      const loc = await resolveSquareLocation(true);
      if (!loc) {
        return res.json({
          ok: false,
          configured: false,
          environment: cfg.environment,
          hasAccessToken: cfg.hasAccessToken,
          hasApplicationId: cfg.hasApplicationId,
          hasExplicitLocationId: Boolean(cfg.explicitLocationId),
          location: null,
          error: 'No active Square location found for this Access Token.',
        });
      }
      return res.json({
        ok: true,
        configured: true,
        environment: cfg.environment,
        hasAccessToken: true,
        hasApplicationId: true,
        hasExplicitLocationId: Boolean(cfg.explicitLocationId),
        location: loc,
        error: null,
      });
    } catch (err) {
      return res.json({
        ok: false,
        configured: false,
        environment: cfg.environment,
        hasAccessToken: cfg.hasAccessToken,
        hasApplicationId: cfg.hasApplicationId,
        hasExplicitLocationId: Boolean(cfg.explicitLocationId),
        location: null,
        error: err instanceof Error ? err.message : 'Unable to reach Square API.',
      });
    }
  });

  // ---- MAIN ADMIN LAUNCH READINESS, SANDBOX/LIVE TOGGLE & DATABASE BACKUP ----
  app.get('/api/admin/launch-readiness', async (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

    const sqCfg = getSquareEnvConfig();
    let resolvedLoc: { locationId: string; locationName: string } | null = null;
    if (sqCfg.configured) {
      try {
        const loc = await resolveSquareLocation();
        if (loc) {
          resolvedLoc = { locationId: loc.locationId, locationName: loc.locationName };
        }
      } catch {
        resolvedLoc = null;
      }
    }

    const rawAppUrl = (process.env.APP_URL || '').trim();
    const envAppUrlConfigured = Boolean(rawAppUrl && rawAppUrl !== 'MY_APP_URL');
    const savedWebsiteRow = db
      .prepare("SELECT value FROM app_settings WHERE key = 'website_url'")
      .get() as { value?: string } | undefined;
    const savedWebsiteUrl = String(savedWebsiteRow?.value || '').trim();
    const publicDomain = savedWebsiteUrl || DEFAULT_PUBLIC_APP_URL;
    const hostingOrigin = envAppUrlConfigured ? rawAppUrl : resolveRequestHostOrigin(req);
    const appUrlConfigured = Boolean(publicDomain || envAppUrlConfigured);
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
        `SELECT d.userId, d.name, d.employmentStatus, d.isApproved,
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
    const blocksCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM blocked_addresses').get() as { cnt: number }
    ).cnt;
    const settlementsCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM settlements').get() as { cnt: number }
    ).cnt;
    const chatsCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM chat_messages').get() as { cnt: number }
    ).cnt;

    const allUserRows = db
      .prepare('SELECT id, name, role FROM users ORDER BY createdAt ASC')
      .all() as Array<{ id: string; name: string; role: string }>;
    const allDriverRows = db
      .prepare('SELECT userId, name FROM drivers ORDER BY name ASC')
      .all() as Array<{ userId: string; name: string }>;
    const driverIdSet = new Set(allDriverRows.map((d) => String(d.userId)));

    const isProtectedFounderAccount = (id: string, name: string): boolean => {
      const normName = String(name || '')
        .trim()
        .toLowerCase();
      return (
        id === 'admin-2' ||
        id === 'admin-1' ||
        id === admin.id ||
        normName === 'jack hardy' ||
        normName === 'mandi bonnette'
      );
    };

    const protectedAccounts = allUserRows
      .filter((u) => isProtectedFounderAccount(String(u.id), String(u.name)))
      .map((u) => ({
        id: String(u.id),
        name: String(u.name),
        role: (u.role === 'admin' || u.role === 'co_admin' || u.role === 'driver'
          ? u.role
          : 'rider') as UserRole,
        hasDriverProfile: driverIdSet.has(String(u.id)),
      }));
    const protectedIdSet = new Set(protectedAccounts.map((a) => a.id));

    return res.json({
      ok: true,
      sandboxMode: false,
      square: {
        configured: Boolean(sqCfg.configured && resolvedLoc?.locationId),
        environment: sqCfg.environment,
        hasAccessToken: sqCfg.hasAccessToken,
        hasApplicationId: sqCfg.hasApplicationId,
        locationId: resolvedLoc?.locationId || sqCfg.explicitLocationId || null,
        locationName: resolvedLoc?.locationName || null,
        payoutMode: 'manual',
      },
      appUrl: {
        configured: appUrlConfigured,
        value: publicDomain,
        suggestedOrigin,
        publicDomain,
        hostingOrigin,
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
      // Auto-clean & Sandbox cleanup are permanently deactivated — zero removable accounts/activity
      sandboxCleanup: {
        protectedAccounts,
        removableRidersCount: 0,
        removableDriversCount: 0,
        removableOtherUsersCount: 0,
        removableRidesCount: 0,
        removableBlocksCount: 0,
        removableSettlementsCount: 0,
        removableChatsCount: 0,
      },
    });
  });

  // Sandbox cleanup and auto-clean are permanently deactivated.
  // Profiles and trip records are NEVER bulk-erased on reboot or from the Admin Portal.
  app.post('/api/admin/cleanup-sandbox-accounts', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    return res.status(403).json({
      error:
        'Sandbox cleanup and auto-clean are permanently deactivated. Saved profiles and trip records are never bulk-erased.',
    });
  });

  // Sandbox Mode is permanently deactivated — Live Mode is always active.
  app.post('/api/admin/settings/sandbox-mode', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    const { sandboxMode } = req.body || {};
    if (sandboxMode === true) {
      return res.status(403).json({
        error: 'Sandbox Mode is permanently deactivated. Live Mode is always active.',
      });
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO app_settings (key, value, updatedAt)
       VALUES ('sandbox_mode', '0', ?)
       ON CONFLICT(key) DO UPDATE SET value = '0', updatedAt = excluded.updatedAt`
    ).run(now);
    flushDatabaseToDisk();
    return res.json({ ok: true, sandboxMode: false });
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

  // Full Admin Only: Non-Destructive Restore of Missing Profiles from an Exported JSON Backup
  // NEVER overwrites or deletes any existing user, driver, or rider account.
  app.post('/api/admin/backup/restore', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const payload = (req.body?.data || req.body || {}) as Record<string, unknown>;
    const rawUsers = Array.isArray(payload.users) ? payload.users : [];
    const rawDrivers = Array.isArray(payload.drivers) ? payload.drivers : [];

    if (rawUsers.length === 0 && rawDrivers.length === 0) {
      return res.status(400).json({
        error: 'Backup file does not contain any users or drivers to restore.',
      });
    }

    let restoredUsers = 0;
    let restoredDrivers = 0;
    const now = new Date().toISOString();

    for (const raw of rawUsers.slice(0, 1000)) {
      if (!raw || typeof raw !== 'object') continue;
      const u = raw as Record<string, unknown>;
      const uid = typeof u.id === 'string' ? u.id.trim() : '';
      const name = typeof u.name === 'string' ? u.name.trim() : '';
      const phone = typeof u.phone === 'string' ? u.phone.trim() : '';
      const rawBackupEmail = typeof u.email === 'string' ? u.email.trim() : '';
      const normPhone = normalizePhoneDigits(phone);
      if (!uid || !/^[a-zA-Z0-9_\-]+$/.test(uid) || uid === 'admin-2' || !name) continue;
      if (isLegacySandboxRiderRecord(uid, rawBackupEmail, phone)) continue;

      const existingById = db.prepare('SELECT id FROM users WHERE id = ?').get(uid) as
        | { id: string }
        | undefined;
      if (existingById) continue;

      const roleRaw = typeof u.role === 'string' ? u.role : 'rider';
      const role: UserRole =
        roleRaw === 'admin' || roleRaw === 'co_admin' || roleRaw === 'driver' ? roleRaw : 'rider';

      if (normPhone.length >= 7) {
        const sameRoleUsers = db
          .prepare('SELECT id, phone FROM users WHERE role = ?')
          .all(role) as Array<{ id: string; phone: string }>;
        if (sameRoleUsers.some((row) => normalizePhoneDigits(row.phone) === normPhone)) continue;
      }

      const email =
        typeof u.email === 'string' && u.email.trim()
          ? u.email.trim().toLowerCase().slice(0, 160)
          : `${normPhone || uid}@247ridesmansfield.com`;
      const adminTitle =
        typeof u.adminTitle === 'string' && u.adminTitle.trim() ? u.adminTitle.trim().slice(0, 80) : null;
      const homeAddress = typeof u.homeAddress === 'string' ? u.homeAddress.trim().slice(0, 240) : '';
      const billingAddress =
        typeof u.billingAddress === 'string' && u.billingAddress.trim()
          ? u.billingAddress.trim().slice(0, 240)
          : homeAddress;
      const isVip = u.isVip === true || u.isVip === 1 || u.seniorDiscount === 1 || u.militaryDiscount === 1 ? 1 : 0;

      db.prepare(`
        INSERT INTO users (
          id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress, billingAddress,
          cardLast4, cardBrand, cardAuthorized, isVip, seniorDiscount, militaryDiscount, preferredDriverId,
          isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee,
          passwordHash, mustChangePassword, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, 0, 0, NULL, ?, ?, ?, ?, ?, NULL, 0, ?)
      `).run(
        uid,
        name.slice(0, 120),
        phone.slice(0, 40),
        email,
        role,
        adminTitle,
        u.isAlsoDriver ? 1 : 0,
        homeAddress,
        billingAddress,
        isVip,
        u.isBlocked ? 1 : 0,
        Number(u.unpaidBalance) || 0,
        u.isBanned ? 1 : 0,
        typeof u.referredByName === 'string' && u.referredByName.trim() ? u.referredByName.trim().slice(0, 120) : null,
        typeof u.referredByEmployee === 'string' && u.referredByEmployee.trim()
          ? u.referredByEmployee.trim().slice(0, 120)
          : null,
        typeof u.createdAt === 'string' && u.createdAt.trim() ? u.createdAt.trim() : now
      );
      restoredUsers += 1;
    }

    for (const raw of rawDrivers.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      const d = raw as Record<string, unknown>;
      const userId = typeof d.userId === 'string' ? d.userId.trim() : '';
      const name = typeof d.name === 'string' ? d.name.trim() : '';
      if (!userId || !/^[a-zA-Z0-9_\-]+$/.test(userId) || userId === 'admin-2' || !name) continue;

      const existingDriver = db.prepare('SELECT userId FROM drivers WHERE userId = ?').get(userId) as
        | { userId: string }
        | undefined;
      if (existingDriver) continue;

      const parentUser = db.prepare('SELECT id FROM users WHERE id = ?').get(userId) as
        | { id: string }
        | undefined;
      if (!parentUser) continue;

      const empStatus =
        typeof d.employmentStatus === 'string' && d.employmentStatus.trim()
          ? d.employmentStatus.trim()
          : 'active';
      const isApproved = d.isApproved === 0 || d.isApproved === false ? 0 : 1;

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
          ?, ?, ?, ?,
          'verified', ?, ?,
          'verified', ?, ?,
          'verified', ?, ?
        )
      `).run(
        userId,
        name.slice(0, 120),
        typeof d.phone === 'string' ? d.phone.trim().slice(0, 40) : '',
        d.isAdminDriver ? 1 : 0,
        typeof d.adminTitle === 'string' && d.adminTitle.trim() ? d.adminTitle.trim().slice(0, 80) : null,
        typeof d.vehicleMake === 'string' && d.vehicleMake.trim() ? d.vehicleMake.trim().slice(0, 60) : 'Sedan',
        typeof d.vehicleModel === 'string' && d.vehicleModel.trim() ? d.vehicleModel.trim().slice(0, 60) : 'Standard',
        Number(d.vehicleYear) || 2024,
        typeof d.vehicleColor === 'string' && d.vehicleColor.trim() ? d.vehicleColor.trim().slice(0, 40) : 'Silver',
        typeof d.licensePlate === 'string' ? d.licensePlate.trim().toUpperCase().slice(0, 32) : '',
        isApproved,
        d.regularRidesApproved === 0 || d.regularRidesApproved === false ? 0 : 1,
        d.vipRidesApproved ? 1 : 0,
        d.vipOnly ? 1 : 0,
        admin.name,
        now,
        typeof d.driverLicenseNumber === 'string' && d.driverLicenseNumber.trim() ? d.driverLicenseNumber.trim() : null,
        typeof d.driverDob === 'string' && d.driverDob.trim() ? d.driverDob.trim() : null,
        typeof d.insuranceCompanyName === 'string' && d.insuranceCompanyName.trim()
          ? d.insuranceCompanyName.trim()
          : null,
        typeof d.insurancePolicyNumber === 'string' && d.insurancePolicyNumber.trim()
          ? d.insurancePolicyNumber.trim()
          : null,
        typeof d.insuranceCoverageStart === 'string' && d.insuranceCoverageStart.trim()
          ? d.insuranceCoverageStart.trim()
          : null,
        empStatus,
        'Restored from Admin JSON Backup',
        admin.name,
        now,
        d.blockedFromAllApps ? 1 : 0,
        d.subcontractorAcknowledged === 0 || d.subcontractorAcknowledged === false ? 0 : 1,
        typeof d.licenseExpiry === 'string' && d.licenseExpiry.trim() ? d.licenseExpiry.trim() : null,
        typeof d.licenseFileName === 'string' && d.licenseFileName.trim() ? d.licenseFileName.trim() : null,
        typeof d.insuranceExpiry === 'string' && d.insuranceExpiry.trim() ? d.insuranceExpiry.trim() : null,
        typeof d.insuranceFileName === 'string' && d.insuranceFileName.trim() ? d.insuranceFileName.trim() : null,
        typeof d.registrationExpiry === 'string' && d.registrationExpiry.trim() ? d.registrationExpiry.trim() : null,
        typeof d.registrationFileName === 'string' && d.registrationFileName.trim()
          ? d.registrationFileName.trim()
          : null
      );
      restoredDrivers += 1;
    }

    if (restoredUsers > 0 || restoredDrivers > 0) {
      flushDatabaseToDisk();
      logAdminActivity({
        admin,
        category: 'security_auth',
        action: 'Restored Profiles From JSON Backup',
        targetType: 'system',
        targetId: 'backup_restore',
        targetName: 'JSON Backup Restore',
        summary: `${admin.name} restored ${restoredUsers} missing account(s) and ${restoredDrivers} missing driver profile(s) from a JSON backup snapshot without overwriting existing records.`,
      });
      broadcastUpdate('admin:backup_restored');
    }

    return res.json({
      ok: true,
      restoredUsers,
      restoredDrivers,
    });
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
    let effectivePaymentProvider: 'card' | 'cash' | 'square' =
      payMethod === 'cash' ? 'cash' : 'card';
    let squarePaymentId: string | null = null;
    let squareReceiptUrl: string | null = null;

    if (payMethod === 'card') {
      const sqCfg = getSquareEnvConfig();
      const rawSourceId =
        typeof req.body?.squareSourceId === 'string'
          ? req.body.squareSourceId.trim()
          : '';
      const useSavedCard = req.body?.useSavedCard === true && !guestFlag && Boolean(riderRow);
      const rawCardAction = typeof req.body?.cardAction === 'string' ? req.body.cardAction : '';
      const shouldSaveOrReplaceCard =
        !guestFlag &&
        Boolean(riderRow) &&
        (rawCardAction === 'save_new' || rawCardAction === 'replace_saved');
      const providedCardMeta = sanitizeSavedCardMeta({
        cardLast4: req.body?.cardLast4,
        cardBrand: req.body?.cardBrand,
        cardExpMonth: req.body?.cardExpMonth,
        cardExpYear: req.body?.cardExpYear,
        cardBillingAddress: req.body?.cardBillingAddress,
      });

      if (useSavedCard && riderRow) {
        const savedLast4 = String(riderRow.cardLast4 || '').replace(/\D/g, '').slice(-4);
        const savedBrand = riderRow.cardBrand ? String(riderRow.cardBrand) : 'Debit / Credit';
        const savedSqCardId = riderRow.squareCardId ? String(riderRow.squareCardId).trim() : '';
        const savedSqCustomerId = riderRow.squareCustomerId
          ? String(riderRow.squareCustomerId).trim()
          : '';

        if (!Boolean(riderRow.cardAuthorized) || savedLast4.length !== 4) {
          return res.status(400).json({
            error: 'No saved card is on file for this account. Please enter a debit or credit card.',
          });
        }

        if (sqCfg.configured) {
          if (savedSqCardId && savedSqCustomerId) {
            try {
              const charged = await createSquareCardPayment({
                sourceId: savedSqCardId,
                customerId: savedSqCustomerId,
                isCardOnFile: true,
                amountDollars: quote.totalFare,
                kind: 'ride_fare',
                referenceId: rideId,
                note: `24/7 Rides Mansfield (Saved Card •••• ${savedLast4}): ${String(pickupAddress).slice(0, 60)} -> ${String(dropoffAddress).slice(0, 60)}`,
              });
              squarePaymentId = charged.paymentId;
              squareReceiptUrl = charged.receiptUrl;
              effectiveCardLast4 = charged.cardLast4 || savedLast4;
              effectiveCardBrand = charged.cardBrand || savedBrand;
              effectivePaymentProvider = 'square';
            } catch (err) {
              return res.status(400).json({
                error:
                  err instanceof Error
                    ? err.message
                    : 'Unable to charge your saved card via Square. Please enter a new card.',
              });
            }
          } else {
            return res.status(400).json({
              error:
                'To charge this card live via Square, please re-enter it once in the Square card form and choose Save Card.',
            });
          }
        } else {
          effectiveCardLast4 = savedLast4;
          effectiveCardBrand = savedBrand;
          effectivePaymentProvider = 'card';
        }
      } else if (sqCfg.configured) {
        if (!rawSourceId) {
          return res.status(400).json({
            error: 'Please enter your card details in the Square card form before booking your ride.',
          });
        }
        try {
          const charged = await createSquareCardPayment({
            sourceId: rawSourceId,
            amountDollars: quote.totalFare,
            kind: 'ride_fare',
            referenceId: rideId,
            note: `24/7 Rides Mansfield: ${String(pickupAddress).slice(0, 80)} -> ${String(dropoffAddress).slice(0, 80)}`,
          });
          squarePaymentId = charged.paymentId;
          squareReceiptUrl = charged.receiptUrl;
          effectiveCardLast4 = charged.cardLast4;
          effectiveCardBrand = charged.cardBrand;
          effectivePaymentProvider = 'square';

          if (shouldSaveOrReplaceCard && riderRow && charged.cardLast4) {
            const vaulted = await saveSquareCardOnFileForRider({
              riderId: String(riderRow.id),
              riderName: String(riderRow.name || 'Rider'),
              riderEmail: String(riderRow.email || ''),
              existingCustomerId: riderRow.squareCustomerId ? String(riderRow.squareCustomerId) : null,
              paymentId: charged.paymentId,
            });
            const billingToSave =
              (typeof req.body?.cardBillingAddress === 'string' && req.body.cardBillingAddress.trim()
                ? req.body.cardBillingAddress.trim().slice(0, 240)
                : String(riderRow.billingAddress || riderRow.homeAddress || ''));
            db.prepare(`
              UPDATE users
              SET cardLast4 = ?,
                  cardBrand = ?,
                  cardExpMonth = ?,
                  cardExpYear = ?,
                  cardBillingAddress = ?,
                  billingAddress = CASE WHEN ? != '' THEN ? ELSE billingAddress END,
                  squareCustomerId = ?,
                  squareCardId = ?,
                  cardAuthorized = 1
              WHERE id = ? AND role = 'rider'
            `).run(
              charged.cardLast4,
              charged.cardBrand || 'Debit / Credit',
              charged.expMonth,
              charged.expYear,
              billingToSave,
              billingToSave,
              billingToSave,
              vaulted ? vaulted.squareCustomerId : null,
              vaulted ? vaulted.squareCardId : null,
              String(riderRow.id)
            );
          }
        } catch (err) {
          return res.status(400).json({
            error: err instanceof Error ? err.message : 'Unable to process Square card payment.',
          });
        }
      } else {
        // Direct card checkout (masked last-4-only storage; NEVER stores raw PAN or CVV)
        if (!providedCardMeta) {
          return res.status(400).json({
            error: 'Please enter valid debit or credit card details before booking your card ride.',
          });
        }
        effectiveCardLast4 = providedCardMeta.cardLast4;
        effectiveCardBrand = providedCardMeta.cardBrand;
        effectivePaymentProvider = 'card';

        if (shouldSaveOrReplaceCard && riderRow) {
          const billingToSave =
            providedCardMeta.cardBillingAddress ||
            String(riderRow.billingAddress || riderRow.homeAddress || '');
          db.prepare(`
            UPDATE users
            SET cardLast4 = ?,
                cardBrand = ?,
                cardExpMonth = ?,
                cardExpYear = ?,
                cardBillingAddress = ?,
                billingAddress = CASE WHEN ? != '' THEN ? ELSE billingAddress END,
                cardAuthorized = 1
            WHERE id = ? AND role = 'rider'
          `).run(
            providedCardMeta.cardLast4,
            providedCardMeta.cardBrand,
            providedCardMeta.cardExpMonth,
            providedCardMeta.cardExpYear,
            billingToSave,
            billingToSave,
            billingToSave,
            String(riderRow.id)
          );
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
        squarePaymentId, squareReceiptUrl,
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
        ?, ?,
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
      squarePaymentId,
      squareReceiptUrl,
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
      // Authoritative Daily Driver Payout Formula:
      //   Credit Cards + Tips - Cash = Net (negative => Cash owed to Admins; positive => Owed to Driver)
      // - Credit Cards (dailyCreditEarned): Driver's credit card fare share EXCLUDING tips (so tips are never double-counted)
      // - Tips (dailyTips): 100% of all driver tips
      // - Cash (dailyCashCollected): Cash collected on standard cash rides ($0 on VIP cash rides since VIP is 100% Driver)
      const isVip = isVipRideRecord({ discountType: ride.discountType });
      const effectiveDriverShare = isVip ? ride.totalFare : ride.driverShare;
      const effectiveCompanyShare = isVip ? 0 : ride.companyShare;
      const effectiveBookingFee = isVip ? 0 : ride.bookingFee;
      const creditAdd =
        ride.paymentMethod === 'card'
          ? round2(Math.max(0, effectiveDriverShare - ride.tipAmount))
          : 0;
      const cashCollectedAdd =
        ride.paymentMethod === 'cash' ? (isVip ? 0 : round2(ride.totalFare)) : 0;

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

    const wasInMotion = ride.status === 'in_progress' || ride.status === 'at_stop';
    const hasArrived = wasInMotion || ride.status === 'arrived' || Boolean(ride.arrivedAt);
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

    const cancelReasonValue = wasInMotion ? 'rider_cancelled_in_motion' : 'rider_cancelled';
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE rides
      SET status = 'cancelled_rider', cancelReason = ?, cancelledBy = 'rider',
          completedAt = ?, cancelFee = ?, cancelDriverShare = ?, cancelCompanyShare = ?
      WHERE id = ?
    `).run(cancelReasonValue, now, calc.cancelFee, calc.driverShare, calc.companyShare, id);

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
        `Unpaid $${calc.cancelFee.toFixed(2)} ${wasInMotion ? 'in-motion 50%' : hasArrived ? '50% arrival' : minSinceAccepted >= 5 ? 'late (>5 min)' : 'post-accept (≤5 min)'} rider cancellation fee (${ride.paymentMethod} ride)`,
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
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        makeId('clog'),
        ride.id,
        ride.driverId,
        ride.driverName,
        ride.riderId,
        ride.riderName,
        ride.pickupAddress,
        cancelReasonValue,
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

    // If cancelled while vehicle is in motion, immediately alert the assigned driver to pull over safely and let the rider out
    if (wasInMotion && ride.driverId) {
      const alertPayload = JSON.stringify({
        type: 'ride:cancelled_in_motion',
        rideId: ride.id,
        driverId: ride.driverId,
        riderName: ride.riderName,
        cancelFee: calc.cancelFee,
        timestamp: now,
      });
      wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(alertPayload);
        }
      });
    }

    broadcastUpdate('ride:cancelled_rider');
    res.json({ ok: true, ...calc, wasInMotion, unpaidBlocked: shouldBlockUnpaid });
  });

  // ---- LIVE RIDER ROUTE / DESTINATION / MID-TRIP STOPS UPDATE (Allowed at all active ride stages; recalculates fare & fees + reroutes GPS immediately) ----
  app.patch('/api/rides/:id/route', (req, res) => {
    const { id } = req.params;
    const { dropoffAddress, dropoffLat, dropoffLng, stops } = req.body || {};

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    const activeStatuses = [
      'pending_admin_approval',
      'requested',
      'queued',
      'accepted',
      'arrived',
      'in_progress',
      'at_stop',
    ];
    if (!activeStatuses.includes(ride.status)) {
      return res.status(400).json({
        error: 'Destination and stops can only be updated while the ride is active.',
      });
    }

    // Enforce rider or full Admin ownership on registered accounts
    if (!ride.isGuest) {
      const riderSess = getRiderBearerSession(req);
      const bearerSess = getBearerSession(req);
      const adminSess = getAdminBearerSession(req);
      const adminUser = adminSess ? isAdminUser(adminSess.session.userId) : null;
      const isOwnerRider =
        (riderSess && riderSess.session.userId === ride.riderId) ||
        (bearerSess && bearerSess.session.userId === ride.riderId);
      const isAuthorizedFullAdmin = Boolean(adminUser && isFullAdminAccount(adminUser));
      if (!isOwnerRider && !isAuthorizedFullAdmin) {
        return res.status(403).json({
          error: 'Sign in to the rider account for this ride before changing destinations or stops.',
        });
      }
    }

    const cleanDropoff =
      typeof dropoffAddress === 'string' && dropoffAddress.trim()
        ? dropoffAddress.trim().slice(0, 240)
        : ride.dropoffAddress;
    if (!cleanDropoff) {
      return res.status(400).json({ error: 'A valid destination address is required.' });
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

    const resolvedDropoff = isValidCoord(dropoffLat, dropoffLng)
      ? { lat: Number(dropoffLat), lng: Number(dropoffLng) }
      : cleanDropoff === ride.dropoffAddress
        ? { lat: ride.dropoffLat, lng: ride.dropoffLng }
        : resolveAddressCoordinates(cleanDropoff);

    // Preserve already-visited stops (idx <= currentStopIndex) so stop history & wait fees are never lost,
    // while allowing adding, editing, or removing upcoming stops at any time!
    const lockedCount = ride.currentStopIndex >= 0 ? Math.min(ride.currentStopIndex + 1, ride.stops.length) : 0;
    const lockedStops = ride.stops.slice(0, lockedCount);

    const incomingStops: RideStop[] = [];
    if (Array.isArray(stops)) {
      const rawUpcoming = stops.slice(0, 6);
      for (const item of rawUpcoming) {
        const addr =
          typeof item === 'string'
            ? item.trim().slice(0, 240)
            : typeof item?.address === 'string'
              ? item.address.trim().slice(0, 240)
              : '';
        if (!addr) continue;
        // Skip duplicates of already-locked stops if client sent the full list
        const existingId = typeof item === 'object' && item && typeof item.id === 'string' ? item.id : null;
        if (existingId && lockedStops.some((ls) => ls.id === existingId)) {
          continue;
        }
        const matchedExisting = existingId
          ? ride.stops.find((s) => s.id === existingId)
          : undefined;
        const coords =
          typeof item === 'object' && item && isValidCoord(item.lat, item.lng)
            ? { lat: Number(item.lat), lng: Number(item.lng) }
            : matchedExisting && matchedExisting.address === addr
              ? { lat: matchedExisting.lat, lng: matchedExisting.lng }
              : resolveAddressCoordinates(addr);
        incomingStops.push({
          id: existingId || makeId('stop'),
          address: addr,
          lat: coords.lat,
          lng: coords.lng,
          arrivedAt: matchedExisting?.arrivedAt ?? null,
          departedAt: matchedExisting?.departedAt ?? null,
          waitMinutes: matchedExisting?.waitMinutes ?? 0,
          waitFee: matchedExisting?.waitFee ?? 0,
        });
      }
    } else {
      incomingStops.push(...ride.stops.slice(lockedCount));
    }

    const mergedStops: RideStop[] = [...lockedStops, ...incomingStops].slice(0, 6);

    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const quote = calculateRideQuote({
      pickupLat: ride.pickupLat,
      pickupLng: ride.pickupLng,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stops: mergedStops.map((s) => ({ lat: s.lat, lng: s.lng })),
      waitMinutes: ride.waitMinutes,
      seniorDiscount: ride.discountType === 'senior',
      militaryDiscount: ride.discountType === 'military',
      isVip,
      paymentMethod: ride.paymentMethod,
      tipPercent: ride.tipPercent && ride.tipPercent > 0 ? ride.tipPercent : undefined,
      customTipAmount:
        (!ride.tipPercent || ride.tipPercent === 0) && ride.tipAmount > 0
          ? ride.tipAmount
          : undefined,
    });

    const previousFare = ride.totalFare;
    const fareDelta = round2(quote.totalFare - previousFare);

    db.prepare(`
      UPDATE rides
      SET dropoffAddress = ?,
          dropoffLat = ?,
          dropoffLng = ?,
          dropoffDistanceFromMansfield = ?,
          stopsJson = ?,
          distanceMiles = ?,
          durationMinutes = ?,
          mileageRatePerMile = ?,
          baseMileageFee = ?,
          baseTimeFee = ?,
          outOfRangeFee = ?,
          bookingFee = ?,
          cardProcessingFee = ?,
          discountAmount = ?,
          tipAmount = ?,
          totalFare = ?,
          driverShare = ?,
          companyShare = ?
      WHERE id = ?
    `).run(
      cleanDropoff,
      resolvedDropoff.lat,
      resolvedDropoff.lng,
      quote.dropoffDistanceFromMansfield,
      JSON.stringify(mergedStops),
      quote.distanceMiles,
      quote.durationMinutes,
      quote.mileageRatePerMile,
      quote.baseMileageFee,
      quote.baseTimeFee,
      quote.outOfRangeFee,
      quote.bookingFee,
      quote.cardProcessingFee,
      quote.discountAmount,
      quote.tipAmount,
      quote.totalFare,
      quote.driverShare,
      quote.companyShare,
      id
    );

    const nowIso = new Date().toISOString();
    const routeEventPayload = JSON.stringify({
      type: 'ride:route_updated',
      rideId: ride.id,
      driverId: ride.driverId,
      riderName: ride.riderName,
      dropoffAddress: cleanDropoff,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stopsCount: mergedStops.length,
      previousFare,
      newTotalFare: quote.totalFare,
      fareDelta,
      timestamp: nowIso,
    });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(routeEventPayload);
      }
    });

    broadcastUpdate('ride:route_updated');
    res.json({
      ok: true,
      rideId: id,
      dropoffAddress: cleanDropoff,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stops: mergedStops,
      previousFare,
      totalFare: quote.totalFare,
      fareDelta,
      distanceMiles: quote.distanceMiles,
      durationMinutes: quote.durationMinutes,
      driverShare: quote.driverShare,
      companyShare: quote.companyShare,
    });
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
      const sqCfg = getSquareEnvConfig();
      const tipSourceId =
        typeof req.body?.squareSourceId === 'string'
          ? req.body.squareSourceId.trim()
          : '';
      if (sqCfg.configured && (ride.squarePaymentId || tipSourceId)) {
        if (!tipSourceId) {
          return res.status(400).json({
            error: 'Please enter your card details to charge the added tip via Square.',
          });
        }
        try {
          await createSquareCardPayment({
            sourceId: tipSourceId,
            amountDollars: tipDelta,
            kind: 'ride_tip',
            referenceId: id,
            note: `24/7 Rides Driver Tip (100% Driver) — Ride ${ride.receiptNumber || id}`,
          });
        } catch (err) {
          return res.status(400).json({
            error: err instanceof Error ? err.message : 'Unable to process Square tip payment.',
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

    // If ride already completed, credit 100% of the added tip into dailyTips (Credit Cards + Tips - Cash formula)
    if (ride.status === 'completed' && ride.driverId && tipDelta !== 0) {
      const isVip = isVipRideRecord({ discountType: ride.discountType });
      const paidByCard = ride.paymentMethod === 'card' || Boolean(req.body?.squareSourceId);
      const cashDelta = !paidByCard && !isVip ? tipDelta : 0;
      db.prepare(`
        UPDATE drivers
        SET dailyTips = dailyTips + ?,
            dailyCashCollected = dailyCashCollected + ?
        WHERE userId = ?
      `).run(tipDelta, cashDelta, ride.driverId);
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
      // Enforce 5-point vehicle safety & cleanliness checklist strictly ONCE per Mansfield, Ohio business day
      const recentChecklist = getDriverTodaySafetyChecklist(id, req, res);

      if (!recentChecklist) {
        return res.status(400).json({
          error:
            'Daily 5-Point Vehicle Safety & Cleanliness Inspection is required once each business day before switching your status to Available.',
          requiresSafetyChecklist: true,
          businessDate: getBusinessDateString(),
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

  // ---- DRIVER DAILY 5-POINT VEHICLE SAFETY & CLEANLINESS CHECKLIST (STRICTLY 1 TIME PER BUSINESS DAY) ----
  app.get('/api/drivers/:id/safety-checklist/today', (req, res) => {
    const { id } = req.params;
    if (!requireDriverSession(req, res, id)) return;
    const businessDate = getBusinessDateString();
    const row = getDriverTodaySafetyChecklist(id, req, res);

    if (!row) {
      return res.json({
        ok: true,
        businessDate,
        completedToday: false,
        validUntil: null,
        checklist: null,
      });
    }
    return res.json({
      ok: true,
      businessDate,
      completedToday: true,
      validUntil: `${businessDate} 23:59 EST`,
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

    const businessDate = getBusinessDateString();
    const nowIso = new Date().toISOString();

    // Enforce strict once-per-business-day rule BEFORE creating any new checklist record
    const existingToday = getDriverTodaySafetyChecklist(id, req, res);

    let checklist: DriverSafetyChecklistRecord;
    let alreadyCompleted = false;

    if (existingToday) {
      alreadyCompleted = true;
      checklist = {
        id: String(existingToday.id),
        driverId: String(existingToday.driverId),
        driverName: String(existingToday.driverName),
        vehicleSummary: String(existingToday.vehicleSummary),
        licensePlate: String(existingToday.licensePlate),
        businessDate: String(existingToday.businessDate),
        tiresAndBrakesOk: Boolean(existingToday.tiresAndBrakesOk),
        lightsAndSignalsOk: Boolean(existingToday.lightsAndSignalsOk),
        seatbeltsAndRestraintsOk: Boolean(existingToday.seatbeltsAndRestraintsOk),
        mirrorsAndWindshieldOk: Boolean(existingToday.mirrorsAndWindshieldOk),
        interiorCleanAndOdorFreeOk: Boolean(existingToday.interiorCleanAndOdorFreeOk),
        allPassed: true,
        notes: existingToday.notes ? String(existingToday.notes) : null,
        completedAt: String(existingToday.completedAt),
      };
    } else {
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
      const checklistId = makeId('safety');
      const vehicleSummary = `${String(driver.vehicleColor || '').trim()} ${String(
        driver.vehicleYear || ''
      ).trim()} ${String(driver.vehicleMake || '').trim()} ${String(
        driver.vehicleModel || ''
      ).trim()}`.trim();
      const licensePlate = String(driver.licensePlate || '').trim();
      const driverName = String(driver.name || '').trim();

      db.prepare(`
        INSERT OR REPLACE INTO driver_safety_checklists (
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
      flushDatabaseToDisk();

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

    setSignedDailySafetyCookie(req, res, id, checklist.businessDate, checklist.completedAt);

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
      validUntil: `${checklist.businessDate} 23:59 EST`,
      statusChangedToAvailable,
      checklist,
    });
  });

  // ---- ADMIN AUDIT ENDPOINT: DAILY 5-POINT VEHICLE SAFETY & CLEANLINESS CHECKLISTS ----
  app.get('/api/admin/safety-checklists', (req, res) => {
    const adminSession = requireFullAdminSession(req, res);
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
    const dailyTips = round2(Number(driver.dailyTips || 0));
    const cashCollected = round2(Number(driver.dailyCashCollected || 0));
    const netAmount = calculateDriverDailyNet(creditEarned, dailyTips, cashCollected);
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

  // ---- ADMIN ON-DEMAND DRIVER GPS LOCATE PING (Live Fleet — Allowed for Jack, Mandi, Gage & Alex) ----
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

  // ---- DRIVER SETTINGS (Full Admin Only: Drivers & Limited Admins cannot modify profile/onboarding settings) ----
  app.patch('/api/drivers/:id/nav-app', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const { defaultNavApp } = req.body || {};
    if (!['google_maps', 'apple_maps', 'waze'].includes(defaultNavApp)) {
      return res.status(400).json({ error: 'Invalid navigation app.' });
    }
    db.prepare('UPDATE drivers SET defaultNavApp = ? WHERE userId = ?').run(defaultNavApp, id);
    flushDatabaseToDisk();
    broadcastUpdate('driver:updated');
    res.json({ ok: true });
  });

  // ---- DRIVER COMPLIANCE DOCUMENTS (Full Admin Only: License, Insurance, Registration can ONLY be changed by a Full Admin) ----
  app.post('/api/drivers/:id/documents', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const { docType, fileName, expiryDate } = req.body || {};
    if (!['license', 'insurance', 'registration'].includes(docType) || !fileName || !expiryDate) {
      return res.status(400).json({ error: 'Document type, file name, and expiry date required.' });
    }
    const daysLeft = computeDaysUntilIsoDate(String(expiryDate));
    if (daysLeft === null) {
      return res.status(400).json({ error: 'Please provide a valid expiration date (YYYY-MM-DD).' });
    }

    const nextStatus = daysLeft <= 0 ? 'expired' : 'verified';

    if (docType === 'license') {
      db.prepare('UPDATE drivers SET licenseDocStatus = ?, licenseFileName = ?, licenseExpiry = ? WHERE userId = ?').run(
        nextStatus,
        String(fileName).trim(),
        String(expiryDate).trim(),
        id
      );
    } else if (docType === 'insurance') {
      db.prepare('UPDATE drivers SET insuranceDocStatus = ?, insuranceFileName = ?, insuranceExpiry = ? WHERE userId = ?').run(
        nextStatus,
        String(fileName).trim(),
        String(expiryDate).trim(),
        id
      );
    } else {
      db.prepare('UPDATE drivers SET registrationDocStatus = ?, registrationFileName = ?, registrationExpiry = ? WHERE userId = ?').run(
        nextStatus,
        String(fileName).trim(),
        String(expiryDate).trim(),
        id
      );
    }

    evaluateAndEnforceDriverDocuments(id);
    broadcastUpdate('driver:docs_updated');
    res.json({
      ok: true,
      status: nextStatus,
      message: 'Driver compliance document updated by Admin.',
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

  // End, Close & Permanently Delete Supervisor Chat (Jack Hardy & Mandi Bonnette ONLY)
  app.post('/api/admin/chat-sessions/:threadKey/close', (req, res) => {
    const { threadKey } = req.params;
    const admin = requireSupervisorChatSession(req, res);
    if (!admin) return;

    const cleanThreadKey = String(threadKey || '').trim();
    if (!cleanThreadKey) {
      return res.status(400).json({ error: 'Chat thread key is required.' });
    }

    const nowIso = new Date().toISOString();
    let deletedMessages = 0;
    const closeTx = db.transaction(() => {
      const msgResult = db
        .prepare('DELETE FROM chat_messages WHERE threadKey = ?')
        .run(cleanThreadKey);
      deletedMessages = Number(msgResult.changes || 0);
      db.prepare('DELETE FROM chat_sessions WHERE threadKey = ?').run(cleanThreadKey);

      // As soon as this Supervisor becomes available, route the oldest queued chat straight to their masked line!
      promoteQueuedChatsForAvailableSupervisors(nowIso);
    });

    closeTx();
    broadcastUpdate('chat:closed');
    res.json({ ok: true, deletedThreadKey: cleanThreadKey, deletedMessages });
  });

  // Toggle Admin / Co-Admin ALSO Online as Driver (Full Admins Only)
  app.post('/api/admin/toggle-driver-mode', (req, res) => {
    const { enabled } = req.body || {};
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const active = Boolean(enabled);
    let requiresSafetyChecklist = false;
    db.prepare('UPDATE users SET isAlsoDriver = ? WHERE id = ?').run(active ? 1 : 0, admin.id);
    if (active) {
      const recentChecklist = getDriverTodaySafetyChecklist(admin.id, req, res);
      if (recentChecklist) {
        const nextPos = getNextQueuePosition();
        db.prepare(
          "UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?"
        ).run(nextPos, admin.id);
      } else {
        requiresSafetyChecklist = true;
        db.prepare(
          "UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ?"
        ).run(admin.id);
      }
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
        ? requiresSafetyChecklist
          ? `${admin.name} enabled Driver Mode — Daily 5-Point Inspection required before going online.`
          : `${admin.name} went online as an active driver in the Mansfield dispatch queue.`
        : `${admin.name} switched off Driver Mode (remained active in Admin Portal).`,
      metadata: { isAlsoDriver: active, requiresSafetyChecklist },
    });
    broadcastUpdate('admin:driver_mode');
    res.json({ ok: true, isAlsoDriver: active, requiresSafetyChecklist });
  });

  // Approve / Decline Flagged Guest Ride via Admin Live Chat (Full Admins Only)
  app.post('/api/admin/rides/:id/guest-decision', (req, res) => {
    const { id } = req.params;
    const { approve, reason } = req.body || {};
    const admin = requireFullAdminSession(req, res);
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

    const isMainAdmin = isFullAdminAccount(admin);
    const rideCreatedMs = Date.parse(String(rideRow.createdAt || ''));
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
    if (Number.isFinite(rideCreatedMs) && Date.now() - rideCreatedMs > ninetyDaysMs && !isMainAdmin) {
      return res.status(403).json({
        error:
          'Full Admin Only: Transactions older than 90 days are archived on the backend and can only be researched or refunded by a Full Admin (Jack or Mandi).',
      });
    }

    const refundAmt = round2(Math.max(0, Number(amount || 0)));
    if (refundAmt <= 0) {
      return res.status(400).json({ error: 'Refund amount must be greater than $0.00.' });
    }
    const existingRefunded = round2(Math.max(0, Number(rideRow.refundAmount || 0)));
    const maxChargeable =
      String(rideRow.status || '').startsWith('cancelled_') && Number(rideRow.cancelFee || 0) > 0
        ? round2(Number(rideRow.cancelFee || 0))
        : round2(Number(rideRow.totalFare || 0));
    const remainingRefundable =
      maxChargeable > 0 ? round2(Math.max(0, maxChargeable - existingRefunded)) : null;
    if (remainingRefundable !== null && refundAmt > remainingRefundable + 0.001) {
      return res.status(400).json({
        error: `Refund amount ($${refundAmt.toFixed(2)}) exceeds the remaining refundable balance ($${remainingRefundable.toFixed(2)}) on this ride.`,
      });
    }
    const nextTotalRefunded = round2(existingRefunded + refundAmt);
    if (
      isLimitedChatRefundAdmin(admin) &&
      (refundAmt > LIMITED_ADMIN_MAX_REFUND_DOLLARS ||
        nextTotalRefunded > LIMITED_ADMIN_MAX_REFUND_DOLLARS)
    ) {
      return res.status(403).json({
        error: `Admin Only Access: Admin Only accounts can only approve refunds up to $${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)} total per ride. Contact Mandi or Jack for refunds over $${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)}.`,
      });
    }

    const nowIso = new Date().toISOString();
    const cleanReason = String(reason || 'Admin Instant Refund').trim();

    const refundReceiptNumber = nextUniqueReceiptNumber(
      rideRow.driverId ? String(rideRow.driverId) : null,
      null,
      '247RIDES'
    );

    let squareRefundId: string | null = null;
    const sqCfg = getSquareEnvConfig();
    const rideSquarePaymentId = rideRow.squarePaymentId ? String(rideRow.squarePaymentId) : null;
    if (sqCfg.configured && rideSquarePaymentId) {
      try {
        const sqRefund = await createSquareRefund({
          paymentId: rideSquarePaymentId,
          amountDollars: refundAmt,
          reason: `${cleanReason} (${refundReceiptNumber})`,
        });
        squareRefundId = sqRefund.refundId;
      } catch (err) {
        return res.status(502).json({
          error: `Square refund failed: ${err instanceof Error ? err.message : 'Unable to refund via Square'}`,
        });
      }
    }

    const note = `${cleanReason} [Receipt ${refundReceiptNumber}]${squareRefundId ? ` [Square ${squareRefundId}]` : ''} — Approved & Recorded by ${admin.name}`;
    db.prepare(`
      UPDATE rides
      SET refundAmount = ?,
          refundReason = ?,
          refundStatus = 'approved_sent',
          refundApprovedBy = ?,
          refundIssuedAt = ?,
          refundReceiptNumber = ?,
          squareRefundId = COALESCE(?, squareRefundId)
      WHERE id = ?
    `).run(nextTotalRefunded, note, admin.name, nowIso, refundReceiptNumber, squareRefundId, id);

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
      summary: `Approved & recorded $${refundAmt.toFixed(2)} refund (total refunded $${nextTotalRefunded.toFixed(2)}) to ${String(rideRow.riderName || 'customer')} [Receipt ${refundReceiptNumber}] on ride ${id} (original total $${round2(Number(rideRow.totalFare || 0)).toFixed(2)}).`,
      reason: cleanReason,
      metadata: {
        refundAmount: refundAmt,
        cumulativeRefundAmount: nextTotalRefunded,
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
    `).run(nextTotalRefunded, admin.name, refundReceiptNumber, id);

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

    const isMainAdmin = isFullAdminAccount(admin);
    const rawRange = String(req.query.range || '90d').trim().toLowerCase();
    if (rawRange !== '90d' && rawRange !== '12m') {
      return res.status(400).json({ error: "Invalid range parameter. Expected '90d' or '12m'." });
    }
    const range: AdminTransactionRange = rawRange;

    if (range === '12m' && !isMainAdmin) {
      return res.status(403).json({
        error:
          'Full Admin Only: Transactions older than 90 days are stored on the backend archive and can only be accessed by a Full Admin (Jack or Mandi).',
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
        const paymentTxnId: string | null = r.squarePaymentId
          ? String(r.squarePaymentId)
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
            r.squareRefundId ? String(r.squareRefundId) : null,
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
          null,
          sId,
          null,
          'driver_payout',
          occurred,
          String(s.businessDate || occurred.slice(0, 10)),
          s.payoutMethod === 'cash_pickup' || s.payoutMethod === 'cash_paid_to_admin'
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
      const paymentTxnId: string | null = r.squarePaymentId
        ? String(r.squarePaymentId)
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
            paymentTxnId: r.squareRefundId ? String(r.squareRefundId) : null,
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
        paymentTxnId: null,
        referenceId: sId,
        rideId: null,
        type: 'driver_payout',
        occurredAt: occurred,
        businessDate: String(s.businessDate || occurred.slice(0, 10)),
        paymentMethod:
          s.payoutMethod === 'cash_pickup' || s.payoutMethod === 'cash_paid_to_admin'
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

  // Full Admin Only Fare Adjustment
  app.post('/api/admin/rides/:id/adjust-fare', (req, res) => {
    const { id } = req.params;
    const { newTotalFare, note } = req.body || {};
    const admin = requireFullAdminSession(req, res);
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

  // Manual Driver Queue Override (Authorized Admins — Jack, Mandi, Gage & Alex)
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

  // Mark Settlement Paid & Unlock Driver (Full Admins Only — Requires Explicit Admin Approval)
  app.post('/api/admin/settlements/:id/mark-paid', (req, res) => {
    const { id } = req.params;
    const { adminApproved, approvalNote } = req.body || {};
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    if (adminApproved !== true) {
      return res.status(400).json({
        error:
          'Admin approval is required: please confirm that the full credit payout has been transferred or full cash owed has been collected before marking this driver paid.',
      });
    }

    const settlement = db.prepare('SELECT * FROM settlements WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!settlement) return res.status(404).json({ error: 'Settlement not found.' });
    if (String(settlement.status || '') === 'paid') {
      return res.status(400).json({
        error: 'This settlement has already been approved and marked paid out fully.',
      });
    }

    const settleNet = round2(Number(settlement.netAmount || 0));
    const isCashOwedSettlement =
      settleNet < 0 || String(settlement.payoutMethod || '') === 'cash_paid_to_admin';
    if (isCashOwedSettlement) {
      if (!canApproveCashOwedCheckout(admin)) {
        return res.status(403).json({
          error:
            'Restricted Access: Only Jack Hardy or Mandi Bonnette may approve and check out Cash Owed balances.',
        });
      }
    } else if (!canApproveDriverPayoutCheckout(admin)) {
      return res.status(403).json({
        error:
          'Restricted to Jack Hardy: Only Jack Hardy may approve and mark paid for driver payouts. Mandi Bonnette may only check out Cash Owed balances.',
      });
    }

    const cleanNote =
      typeof approvalNote === 'string' ? approvalNote.trim().slice(0, 180) : '';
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
      action: 'Driver Checkout Approved & Marked Paid',
      targetType: 'settlement',
      targetId: id,
      targetName: String(settlement.driverName || settlement.driverId),
      summary: `Admin ${admin.name} approved Driver Checkout for ${String(settlement.driverName || settlement.driverId)} (settlement ${id}, net $${round2(Number(settlement.netAmount || 0)).toFixed(2)}, method ${String(settlement.payoutMethod || '')})${cleanNote ? ` — Note: ${cleanNote}` : ''}.`,
      metadata: {
        adminApproved: true,
        approvedByAdminId: admin.id,
        approvedByAdminName: admin.name,
        approvalNote: cleanNote || null,
        netAmount: round2(Number(settlement.netAmount || 0)),
        payoutMethod: String(settlement.payoutMethod || ''),
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('settlement:paid');
    res.json({ ok: true });
  });

  // Direct Driver Checkout Mark Paid & Unlock (Formula: Credit Cards + Tips - Cash — Requires Explicit Admin Approval)
  app.post('/api/admin/drivers/:id/reconcile', async (req, res) => {
    const { id } = req.params;
    const { payoutMethod, adminApproved, approvalNote } = req.body || {};
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    if (adminApproved !== true) {
      return res.status(400).json({
        error:
          'Admin approval is required: please confirm that the full credit payout has been transferred or full cash owed has been collected within the daily total calculations before marking this driver paid.',
      });
    }

    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });

    const now = new Date().toISOString();
    const credit = round2(Number(driver.dailyCreditEarned || 0));
    const dailyTips = round2(Number(driver.dailyTips || 0));
    const cash = round2(Number(driver.dailyCashCollected || 0));
    // Authoritative Driver Payout Formula: Credit Cards + Tips - Cash
    // Negative = Cash owed to Admins; Positive = Owed to Driver for Admin Payout
    const net = calculateDriverDailyNet(credit, dailyTips, cash);
    const isLocked = String(driver.status || '') === 'locked_cash_owed';

    if (net === 0 && !isLocked) {
      return res.status(400).json({
        error: 'This driver already has a $0.00 settled balance.',
      });
    }

    const isCashOwedCheckout = net < 0 || (net === 0 && isLocked);
    if (isCashOwedCheckout) {
      if (!canApproveCashOwedCheckout(admin)) {
        return res.status(403).json({
          error:
            'Restricted Access: Only Jack Hardy or Mandi Bonnette may approve and check out Cash Owed balances.',
        });
      }
    } else if (!canApproveDriverPayoutCheckout(admin)) {
      return res.status(403).json({
        error:
          'Restricted to Jack Hardy: Only Jack Hardy may approve and mark paid for driver payouts. Mandi Bonnette may only check out Cash Owed balances.',
      });
    }

    const wantsCash = payoutMethod === 'cash_pickup' && net > 0;
    const atmFee = wantsCash ? CASH_PAYOUT_ATM_FEE : 0;
    const finalNet = wantsCash ? round2(Math.max(0, net - atmFee)) : net;
    const cleanNote =
      typeof approvalNote === 'string' ? approvalNote.trim().slice(0, 180) : '';

    const resolvedMethod: SettlementRecord['payoutMethod'] =
      net < 0 || (net === 0 && isLocked)
        ? 'cash_paid_to_admin'
        : wantsCash
          ? 'cash_pickup'
          : 'direct_settlement';

    const settlementId = makeId('settle');
    const baseLabel =
      resolvedMethod === 'cash_pickup'
        ? 'Admin Approved Cash Payout (-$5 ATM)'
        : resolvedMethod === 'cash_paid_to_admin'
          ? 'Admin Approved Full Cash Collected'
          : 'Admin Approved Credit / Transfer Paid in Full';
    const payoutDestinationLabel: string = cleanNote
      ? `${baseLabel} · ${cleanNote}`
      : baseLabel;

    const reconcileReceiptNumber = nextUniqueReceiptNumber(
      id,
      String(driver.licensePlate || ''),
      '247RIDES'
    );
    db.prepare(`
      INSERT INTO settlements (
        id, receiptNumber, driverId, driverName, businessDate, type, creditEarned, cashCollected,
        netAmount, payoutMethod, atmFee, status,
        payoutDestinationLabel, selfCheckout, markedPaidByAdminId, markedPaidAt, createdAt
      ) VALUES (?, ?, ?, ?, ?, 'end_of_day', ?, ?, ?, ?, ?, 'paid', ?, 0, ?, ?, ?)
    `).run(
      settlementId,
      reconcileReceiptNumber,
      id,
      String(driver.name),
      getBusinessDateString(),
      round2(credit + dailyTips),
      cash,
      finalNet,
      resolvedMethod,
      atmFee,
      payoutDestinationLabel,
      admin.id,
      now,
      now
    );

    // Also close any pending settlements for this driver
    db.prepare(
      "UPDATE settlements SET status = 'paid', markedPaidByAdminId = ?, markedPaidAt = ? WHERE driverId = ? AND status = 'pending'"
    ).run(admin.id, now, id);

    const nextStatus = isLocked ? 'available' : String(driver.status);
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
      action: 'Driver Checkout Approved & Paid Out Fully',
      targetType: 'driver',
      targetId: id,
      targetName: String(driver.name),
      summary: `Admin ${admin.name} approved Driver Checkout for ${String(driver.name)}: Credit Cards $${credit.toFixed(2)} + Tips $${dailyTips.toFixed(2)} - Cash $${cash.toFixed(2)} = Net $${finalNet.toFixed(2)} (${payoutDestinationLabel}).`,
      metadata: {
        adminApproved: true,
        approvedByAdminId: admin.id,
        approvedByAdminName: admin.name,
        approvalNote: cleanNote || null,
        creditEarned: credit,
        dailyTips,
        cashCollected: cash,
        netAmount: finalNet,
        atmFee,
        payoutMethod: resolvedMethod,
        payoutDestinationLabel,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('driver:reconciled');
    res.json({ ok: true, receiptNumber: reconcileReceiptNumber, netAmount: finalNet });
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

  // Authorized Admins: Unblock Rider via "Settled Account" or "Override with Reason"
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

  // Authorized Admins: VIP Check Mark Box Toggle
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

    flushDatabaseToDisk();
    broadcastUpdate('rider:discounts');
    res.json({ ok: true, isVip: nextVip });
  });

  // Authorized Admins: Privileged Rider Profile Editor (Card details locked & untouched)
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
    const nextPhoneDigits = normalizePhoneDigits(nextPhone);
    if (nextPhoneDigits.length < 7) {
      return res.status(400).json({ error: 'Please enter a valid telephone number (with or without dashes).' });
    }
    const otherRiders = db
      .prepare("SELECT id, name, phone FROM users WHERE role = 'rider' AND id != ?")
      .all(id) as Array<{ id: string; name: string; phone: string }>;
    const dupRider = otherRiders.find((r) => normalizePhoneDigits(r.phone) === nextPhoneDigits);
    if (dupRider) {
      return res.status(409).json({
        error: `Another rider (${dupRider.name}) already uses telephone number ${nextPhone}.`,
      });
    }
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
    const nextReferredBy =
      typeof body.referredByName === 'string'
        ? body.referredByName.trim().slice(0, 120) || null
        : (existing.referredByName as string | null) ?? null;

    const nextVip =
      typeof body.isVip === 'boolean'
        ? body.isVip
        : Boolean(existing.isVip || existing.seniorDiscount || existing.militaryDiscount);

    // Strictly do NOT modify payment method or credit card columns
    db.prepare(`
      UPDATE users
      SET name = ?, phone = ?, email = ?, homeAddress = ?, billingAddress = ?,
          referredByName = ?, referredByEmployee = ?,
          isVip = ?, seniorDiscount = 0, militaryDiscount = 0
      WHERE id = ? AND role = 'rider'
    `).run(
      nextName,
      nextPhone,
      nextEmail,
      nextHome,
      nextBilling,
      nextReferredBy,
      nextReferredBy,
      nextVip ? 1 : 0,
      id
    );

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Admin Updated Rider Profile',
      targetType: 'rider',
      targetId: id,
      targetName: nextName,
      summary: `Updated rider profile for ${nextName} (VIP: ${nextVip ? 'YES' : 'NO'}; payment details untouched).`,
      metadata: {
        isVip: nextVip,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('user:updated');
    res.json({
      ok: true,
      isVip: nextVip,
    });
  });

  // Full Admin Only: Permanently Delete a Rider Account (only when an Admin explicitly opens and deletes the account)
  app.delete('/api/admin/riders/:id', (req, res) => {
    const { id } = req.params;
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const existing = db
      .prepare("SELECT id, name, email, phone, role FROM users WHERE id = ? AND role = 'rider'")
      .get(id) as
      | { id: string; name: string; email?: string | null; phone?: string | null; role: string }
      | undefined;

    if (!existing) {
      return res.status(404).json({ error: 'Rider account not found (or cannot delete non-rider account).' });
    }

    const normName = String(existing.name || '')
      .trim()
      .toLowerCase();
    if (
      existing.id === 'admin-2' ||
      existing.id === 'admin-1' ||
      normName === 'jack hardy' ||
      normName === 'mandi bonnette'
    ) {
      return res.status(403).json({
        error: 'Protected supervisor accounts (Jack Hardy & Mandi Bonnette) cannot be deleted.',
      });
    }

    const deleteTx = db.transaction(() => {
      db.prepare('DELETE FROM password_reset_requests WHERE driverId = ?').run(existing.id);
      db.prepare('DELETE FROM blocked_addresses WHERE riderId = ?').run(existing.id);
      db.prepare('DELETE FROM chat_messages WHERE threadKey = ? OR threadKey = ? OR senderId = ?').run(
        existing.id,
        `pwreset-${existing.id}`,
        existing.id
      );
      db.prepare('DELETE FROM chat_sessions WHERE customerId = ? OR threadKey = ? OR threadKey = ?').run(
        existing.id,
        existing.id,
        `pwreset-${existing.id}`
      );
      db.prepare('DELETE FROM persistent_sessions WHERE userId = ?').run(existing.id);

      // Anonymize all historical financial records with an opaque non-identifying archive token
      // so ZERO personal information (name, phone, email, address, card digits, photo) remains on the server
      // while 100% of accounting/financial totals remain intact.
      const anonToken = crypto.createHash('sha256').update(`${existing.id}:${Date.now()}`).digest('hex').slice(0, 12);
      const archivedRiderId = `deleted-${anonToken}`;

      db.prepare(
        "DELETE FROM rides WHERE riderId = ? AND status IN ('requested', 'pending_admin_approval')"
      ).run(existing.id);
      db.prepare(`
        UPDATE rides
        SET riderId = ?,
            riderName = 'Deleted Rider',
            riderPhone = 'Removed',
            pickupAddress = 'Address Removed (Deleted Account)',
            dropoffAddress = 'Address Removed (Deleted Account)',
            stopsJson = '[]',
            cardLast4 = NULL,
            cardBrand = NULL
        WHERE riderId = ?
      `).run(archivedRiderId, existing.id);

      db.prepare(`
        UPDATE cancellation_logs
        SET riderId = ?,
            riderName = 'Deleted Rider',
            pickupAddress = 'Address Removed (Deleted Account)'
        WHERE riderId = ?
      `).run(archivedRiderId, existing.id);

      db.prepare(`
        UPDATE archived_transactions
        SET riderId = ?,
            riderName = 'Deleted Rider',
            routeSummary = 'Route Removed (Deleted Account)',
            notes = NULL
        WHERE riderId = ?
      `).run(archivedRiderId, existing.id);

      db.prepare(`
        UPDATE admin_activity_logs
        SET targetId = ?,
            targetName = 'Deleted Rider',
            summary = 'Archived audit entry (rider personal information permanently removed)',
            metadataJson = '{}'
        WHERE targetType = 'rider' AND targetId = ?
      `).run(archivedRiderId, existing.id);

      db.prepare("DELETE FROM users WHERE id = ? AND role = 'rider'").run(existing.id);
    });

    deleteTx();
    revokeRiderSessionsForUser(existing.id);

    logAdminActivity({
      admin,
      category: 'security_auth',
      action: 'Deleted Rider Account (PII Scrubbed)',
      targetType: 'rider',
      targetId: 'deleted-rider',
      targetName: 'Deleted Rider',
      summary: `${admin.name} permanently deleted a rider account and scrubbed all personal information (financial audit totals preserved).`,
    });

    flushDatabaseToDisk();
    broadcastUpdate('rider:deleted');
    return res.json({
      ok: true,
      deletedRiderId: existing.id,
      deletedRiderName: existing.name,
    });
  });

  // Full Admin Only: Reset Rider Forgotten Password AFTER verifying last 4 digits of last accepted payment
  app.post('/api/admin/riders/:id/reset-password', (req, res) => {
    const { id } = req.params;
    const admin = requireFullAdminSession(req, res);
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

    flushDatabaseToDisk();
    broadcastUpdate('user:updated');
    res.json({
      ok: true,
      name: nextName,
      email: nextEmail,
      homeAddress: nextHome,
      passwordUpdated,
    });
  });

  // Full Admin Only: Update Driver Onboarding 2-Checkmark Queue Permissions
  app.post('/api/admin/drivers/:id/queue-permissions', (req, res) => {
    const { id } = req.params;
    const admin = requireFullAdminSession(req, res);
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
    const isMandiAccount = isAdminAccount && isMandiAdmin({ name: cleanName, role: 'co_admin' });
    const isLimitedAccount =
      isAdminAccount &&
      !isMandiAccount &&
      isLimitedChatRefundAdmin({
        name: cleanName,
        role: 'co_admin',
        isAlsoDriver: cleanClassification === 'driver_and_admin',
        staffClassification: cleanClassification,
      });
    const userRole: UserRole = isMandiAccount
      ? 'admin'
      : isAdminAccount
        ? 'co_admin'
        : 'driver';
    const adminTitle = isMandiAccount
      ? cleanClassification === 'driver_and_admin'
        ? 'Full Admin & Driver'
        : 'Full Admin'
      : isLimitedAccount
        ? 'Admin Only (Live Fleet, Riders & ≤$25 Refunds)'
        : cleanClassification === 'admin_only'
          ? 'Admin Only (Live Fleet, Riders & ≤$25 Refunds)'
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

      flushDatabaseToDisk();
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

    flushDatabaseToDisk();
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
    const isMandiAccount = isAdminAccount && isMandiAdmin({ id, name: cleanName, role: 'co_admin' });
    const isLimitedAccount =
      isAdminAccount &&
      !isJack &&
      !isMandiAccount &&
      isLimitedChatRefundAdmin({
        id,
        name: cleanName,
        role: 'co_admin',
        isAlsoDriver: cleanClassification === 'driver_and_admin',
        staffClassification: cleanClassification,
      });
    const nextUserRole: UserRole =
      isJack || isMandiAccount ? 'admin' : isAdminAccount ? 'co_admin' : 'driver';
    const nextAdminTitle = isJack
      ? String(existingUser.adminTitle || 'Supervisor')
      : isMandiAccount
        ? cleanClassification === 'driver_and_admin'
          ? 'Full Admin & Driver'
          : 'Full Admin'
        : isLimitedAccount || cleanClassification === 'admin_only'
          ? 'Admin Only (Live Fleet, Riders & ≤$25 Refunds)'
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

    flushDatabaseToDisk();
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

  // Full Admin Only: Explicitly Delete a Single Staff Member (Driver or Admin) ONLY when pulled up and removed by a Full Admin
  app.delete('/api/admin/staff/:id', (req, res) => {
    const { id } = req.params;
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const actorIsJack =
      admin.id === 'admin-2' ||
      String(admin.name || '')
        .trim()
        .toLowerCase() === 'jack hardy';

    if (id === 'admin-2') {
      return res.status(403).json({
        error: "Jack Hardy's Main Admin account is permanently protected and cannot be deleted manually.",
      });
    }

    const existingUser = db
      .prepare(
        "SELECT id, name, phone, email, role FROM users WHERE id = ? AND role IN ('driver', 'admin', 'co_admin')"
      )
      .get(id) as
      | { id: string; name: string; phone?: string | null; email?: string | null; role: string }
      | undefined;

    if (!existingUser) {
      return res.status(404).json({ error: 'Staff account not found.' });
    }

    const normTargetName = String(existingUser.name || '')
      .trim()
      .toLowerCase();

    // Jack Hardy can NEVER be deleted manually by anyone
    if (normTargetName === 'jack hardy' || existingUser.id === 'admin-2') {
      return res.status(403).json({
        error: "Jack Hardy's Main Admin account is permanently protected and cannot be deleted manually.",
      });
    }

    // Mandi Bonnette can ONLY be deleted by Jack Hardy
    const targetIsMandi =
      existingUser.id === 'admin-1' ||
      isMandiAdmin({ name: existingUser.name, role: existingUser.role });
    if (targetIsMandi && !actorIsJack) {
      return res.status(403).json({
        error: "Mandi Bonnette's account can only be deleted by Main Admin Jack Hardy.",
      });
    }

    if (id === admin.id) {
      return res.status(403).json({
        error: 'You cannot delete the Admin account you are currently logged into.',
      });
    }

    const deleteStaffTx = db.transaction(() => {
      db.prepare('DELETE FROM driver_doc_reminders WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM driver_status_logs WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM driver_safety_checklists WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM password_reset_requests WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM persistent_sessions WHERE userId = ?').run(id);
      db.prepare('UPDATE rides SET driverId = NULL WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM drivers WHERE userId = ?').run(id);
      db.prepare("DELETE FROM users WHERE id = ? AND role IN ('driver', 'admin', 'co_admin')").run(id);
    });
    deleteStaffTx();
    revokeAdminSessionsForUser(id);
    revokeSessionsForUser(id);
    normalizeQueueOrdering();

    logAdminActivity({
      admin,
      category: 'onboarding_docs',
      action: 'Deleted Staff Account (Admin Explicit Removal)',
      targetType: existingUser.role === 'driver' ? 'driver' : 'admin',
      targetId: existingUser.id,
      targetName: existingUser.name,
      summary: `${admin.name} explicitly deleted ${existingUser.role === 'driver' ? 'driver' : 'admin'} account ${existingUser.name} (${existingUser.phone || existingUser.id}).`,
    });

    flushDatabaseToDisk();
    broadcastUpdate('driver:updated');
    return res.json({
      ok: true,
      deletedId: existingUser.id,
      deletedName: existingUser.name,
    });
  });

  // Full Admin Only: Restore Missing Onboarded Staff from Cloud Firestore Backup (after container restart or app republish)
  // NEVER overwrites or deletes any existing account already present in the database.
  app.post('/api/admin/staff/sync-from-cloud', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      return res.json({ ok: true, restoredCount: 0, restoredIds: [] });
    }

    const restoredIds: string[] = [];
    const now = new Date().toISOString();

    for (const raw of rawRecords.slice(0, 250)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const staffId = typeof rec.staffId === 'string' ? rec.staffId.trim() : '';
      const cleanName = typeof rec.name === 'string' ? rec.name.trim() : '';
      const cleanPhone = typeof rec.phone === 'string' ? rec.phone.trim() : '';
      const normPhone = normalizePhoneDigits(cleanPhone);

      if (!staffId || !/^[a-zA-Z0-9_\-]+$/.test(staffId) || staffId === 'admin-2') continue;
      if (!cleanName || normPhone.length < 7) continue;

      // Never overwrite an existing record by ID or phone
      const existingById = db.prepare('SELECT id FROM users WHERE id = ?').get(staffId) as
        | { id: string }
        | undefined;
      if (existingById) continue;

      const existingStaff = db
        .prepare("SELECT id, phone FROM users WHERE role IN ('driver', 'admin', 'co_admin')")
        .all() as Array<{ id: string; phone: string }>;
      if (existingStaff.some((s) => normalizePhoneDigits(s.phone) === normPhone)) continue;

      const cleanClassification: 'driver_only' | 'admin_only' | 'driver_and_admin' =
        rec.classification === 'admin_only' || rec.classification === 'driver_and_admin'
          ? rec.classification
          : 'driver_only';
      const needsDriverRecord = cleanClassification !== 'admin_only';
      const isAdminAccount =
        cleanClassification === 'admin_only' || cleanClassification === 'driver_and_admin';
      const isMandiAccount = isAdminAccount && isMandiAdmin({ name: cleanName, role: 'co_admin' });
      const isLimitedAccount =
        isAdminAccount &&
        !isMandiAccount &&
        isLimitedChatRefundAdmin({
          name: cleanName,
          role: 'co_admin',
          isAlsoDriver: cleanClassification === 'driver_and_admin',
          staffClassification: cleanClassification,
        });

      const userRole: UserRole = isMandiAccount
        ? 'admin'
        : isAdminAccount
          ? 'co_admin'
          : 'driver';
      const adminTitle =
        typeof rec.adminTitle === 'string' && rec.adminTitle.trim()
          ? rec.adminTitle.trim().slice(0, 80)
          : isMandiAccount
            ? cleanClassification === 'driver_and_admin'
              ? 'Full Admin & Driver'
              : 'Full Admin'
            : isLimitedAccount || cleanClassification === 'admin_only'
              ? 'Admin Only (Live Fleet, Riders & ≤$25 Refunds)'
              : cleanClassification === 'driver_and_admin'
                ? 'Driver & Admin'
                : null;
      const cleanEmail =
        typeof rec.email === 'string' && rec.email.trim()
          ? rec.email.trim().toLowerCase()
          : `${normPhone}@247ridesmansfield.com`;
      const isAlsoDriver = cleanClassification === 'driver_and_admin' ? 1 : 0;
      const isBanned = rec.isBanned === true ? 1 : 0;

      db.prepare(`
        INSERT INTO users (
          id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress,
          cardLast4, cardBrand, seniorDiscount, militaryDiscount, preferredDriverId,
          isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee,
          passwordHash, mustChangePassword, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '', NULL, NULL, 0, 0, NULL, ?, 0, ?, NULL, NULL, NULL, 0, ?)
      `).run(staffId, cleanName, cleanPhone, cleanEmail, userRole, adminTitle, isAlsoDriver, isBanned, isBanned, now);

      if (needsDriverRecord) {
        const empStatusRaw = typeof rec.employmentStatus === 'string' ? rec.employmentStatus.trim() : 'active';
        const allowedEmpStatuses = new Set([
          'active',
          'new_hire',
          'temp_driver',
          'suspended',
          'terminated',
          'voluntary_quit',
          'voluntary_termination',
          'rehireable_termination',
        ]);
        const empStatus = allowedEmpStatuses.has(empStatusRaw) ? empStatusRaw : 'active';
        const isActiveEmp = empStatus === 'active' && isBanned === 0;
        const vipOnlyFlag = rec.vipOnly === true ? 1 : 0;
        const isAutoVipPhone = normPhone === '6145124390' || normPhone === '8636143476';
        const regularFlag = vipOnlyFlag === 1 ? 0 : rec.regularRidesApproved === false ? 0 : 1;
        const vipFlag = vipOnlyFlag === 1 || rec.vipRidesApproved === true || isAutoVipPhone ? 1 : 0;
        const cleanDlNum = typeof rec.driverLicenseNumber === 'string' ? rec.driverLicenseNumber.trim() : '';
        const cleanDob = typeof rec.driverDob === 'string' ? rec.driverDob.trim() : '';
        const cleanLicExp = typeof rec.licenseExpiry === 'string' ? rec.licenseExpiry.trim() : '';
        const cleanInsName = typeof rec.insuranceCompanyName === 'string' ? rec.insuranceCompanyName.trim() : '';
        const cleanInsPolicy = typeof rec.insurancePolicyNumber === 'string' ? rec.insurancePolicyNumber.trim() : '';
        const cleanInsStart = typeof rec.insuranceCoverageStart === 'string' ? rec.insuranceCoverageStart.trim() : '';
        const cleanInsExp = typeof rec.insuranceExpiry === 'string' ? rec.insuranceExpiry.trim() : '';
        const cleanRegExp = typeof rec.registrationExpiry === 'string' ? rec.registrationExpiry.trim() : '';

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
            ?, ?, ?, ?,
            'verified', ?, ?,
            'verified', ?, ?,
            'verified', ?, ?
          )
        `).run(
          staffId,
          cleanName,
          cleanPhone,
          cleanClassification === 'driver_and_admin' ? 1 : 0,
          adminTitle,
          typeof rec.vehicleMake === 'string' && rec.vehicleMake.trim() ? rec.vehicleMake.trim() : 'Sedan',
          typeof rec.vehicleModel === 'string' && rec.vehicleModel.trim() ? rec.vehicleModel.trim() : 'Standard',
          Number(rec.vehicleYear) || 2024,
          typeof rec.vehicleColor === 'string' && rec.vehicleColor.trim() ? rec.vehicleColor.trim() : 'Silver',
          typeof rec.licensePlate === 'string' ? rec.licensePlate.trim().toUpperCase() : '',
          isActiveEmp ? 1 : 0,
          regularFlag,
          vipFlag,
          vipOnlyFlag,
          admin.name,
          now,
          cleanDlNum || null,
          cleanDob || null,
          cleanInsName || null,
          cleanInsPolicy || null,
          cleanInsStart || null,
          empStatus,
          'Restored automatically from permanent Admin Cloud Backup',
          admin.name,
          now,
          isActiveEmp ? 0 : 1,
          rec.subcontractorAcknowledged === false ? 0 : 1,
          cleanLicExp || null,
          cleanDlNum ? `DL_${cleanDlNum}_Verified.pdf` : null,
          cleanInsExp || null,
          cleanInsName && cleanInsPolicy ? `${cleanInsName}_${cleanInsPolicy}.pdf` : null,
          cleanRegExp || null,
          cleanRegExp ? 'AdminOnly_Registration_Verified.pdf' : null
        );

        evaluateAndEnforceDriverDocuments(staffId);
      }

      restoredIds.push(staffId);
    }

    if (restoredIds.length > 0) {
      flushDatabaseToDisk();
      broadcastUpdate('driver:onboarded');
    }

    return res.json({
      ok: true,
      restoredCount: restoredIds.length,
      restoredIds,
    });
  });

  // Full Admin Only: Restore Missing Rider Profiles from Cloud Firestore Backup (after container restart or app republish)
  // NEVER overwrites or deletes any existing rider account already present in the database.
  app.post('/api/admin/riders/sync-from-cloud', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      return res.json({ ok: true, restoredCount: 0, restoredIds: [] });
    }

    const restoredIds: string[] = [];
    const now = new Date().toISOString();

    for (const raw of rawRecords.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const riderId = typeof rec.riderId === 'string' ? rec.riderId.trim() : '';
      const cleanName = typeof rec.name === 'string' ? rec.name.trim().slice(0, 120) : '';
      const cleanPhone = typeof rec.phone === 'string' ? rec.phone.trim().slice(0, 40) : '';
      const rawCloudEmail = typeof rec.email === 'string' ? rec.email.trim() : '';
      const normPhone = normalizePhoneDigits(cleanPhone);

      if (!riderId || !/^[a-zA-Z0-9_\-]+$/.test(riderId) || riderId === 'admin-2') continue;
      if (isLegacySandboxRiderRecord(riderId, rawCloudEmail, cleanPhone)) continue;
      if (!cleanName || normPhone.length < 7) continue;

      // Never overwrite an existing account by ID or rider phone
      const existingById = db.prepare('SELECT id FROM users WHERE id = ?').get(riderId) as
        | { id: string }
        | undefined;
      if (existingById) continue;

      const existingRiders = db
        .prepare("SELECT id, phone FROM users WHERE role = 'rider'")
        .all() as Array<{ id: string; phone: string }>;
      if (existingRiders.some((r) => normalizePhoneDigits(r.phone) === normPhone)) continue;

      const cleanEmail =
        typeof rec.email === 'string' && rec.email.trim()
          ? rec.email.trim().toLowerCase().slice(0, 160)
          : `${normPhone}@riders.247ridesmansfield.com`;
      const cleanHome = typeof rec.homeAddress === 'string' ? rec.homeAddress.trim().slice(0, 240) : '';
      const cleanBilling =
        typeof rec.billingAddress === 'string' && rec.billingAddress.trim()
          ? rec.billingAddress.trim().slice(0, 240)
          : cleanHome;
      const isVip = rec.isVip === true || rec.seniorDiscount === true || rec.militaryDiscount === true ? 1 : 0;
      const isBlocked = rec.isBlocked === true ? 1 : 0;
      const isBanned = rec.isBanned === true ? 1 : 0;
      const unpaidBalance = Math.max(0, Math.min(10000, Number(rec.unpaidBalance) || 0));
      const cleanRefName =
        typeof rec.referredByName === 'string' && rec.referredByName.trim()
          ? rec.referredByName.trim().slice(0, 120)
          : null;
      const cleanRefEmp =
        typeof rec.referredByEmployee === 'string' && rec.referredByEmployee.trim()
          ? rec.referredByEmployee.trim().slice(0, 120)
          : cleanRefName;

      db.prepare(`
        INSERT INTO users (
          id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress, billingAddress,
          cardLast4, cardBrand, cardAuthorized, passwordHash, mustChangePassword,
          idType, idDob, idExpirationDate, idVerified, idRedactedImage,
          isVip, seniorDiscount, militaryDiscount, preferredDriverId,
          isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee, createdAt
        ) VALUES (?, ?, ?, ?, 'rider', NULL, 0, ?, ?, NULL, NULL, 0, NULL, 0, NULL, NULL, NULL, 0, NULL, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?)
      `).run(
        riderId,
        cleanName,
        cleanPhone,
        cleanEmail,
        cleanHome,
        cleanBilling,
        isVip,
        isBlocked,
        unpaidBalance,
        isBanned,
        cleanRefName,
        cleanRefEmp,
        now
      );

      restoredIds.push(riderId);
    }

    if (restoredIds.length > 0) {
      flushDatabaseToDisk();
      broadcastUpdate('user:created');
    }

    return res.json({
      ok: true,
      restoredCount: restoredIds.length,
      restoredIds,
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

    flushDatabaseToDisk();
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

  // Full Admin Only (Jack or Mandi): Authorize a Driver Forgotten Password Reset -> resets to Driver247
  app.post('/api/admin/drivers/:id/set-temp-password', (req, res) => {
    const { id } = req.params;
    const {
      tempPassword,
      inPersonConfirmed,
      generateTempPassword,
      sendToSupportChat,
      useStandardReset,
    } = req.body || {};
    const admin = requireFullAdminSession(req, res);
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
      const token = createDriverSession(admin.id, admin.role, false, res, req);
      driverSession = {
        token,
        driverId: admin.id,
        driverName: admin.name,
        mustChangePassword: false,
      };
      const recentChecklist = getDriverTodaySafetyChecklist(admin.id, req, res);
      if (recentChecklist) {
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
      clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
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
    const admin = requireFullAdminSession(req, res);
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
      clearPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, req);
    }
    const token = createDriverSession(admin.id, admin.role, false, res, req);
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
    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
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
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Enforce 5-Point Vehicle Inspection once per Mansfield, Ohio business day:
  // Any driver marked 'available' whose last passing 5-point inspection is from a previous business day
  // is automatically moved to 'offline' at midnight Eastern Time (never interrupting an active 'on_ride' trip).
  const enforceDailyInspectionForOnlineDrivers = () => {
    try {
      const todayBusinessDate = getBusinessDateString();
      const staleOnlineDrivers = db
        .prepare(
          `SELECT d.userId
           FROM drivers d
           WHERE d.status = 'available'
             AND NOT EXISTS (
               SELECT 1 FROM driver_safety_checklists c
               WHERE c.driverId = d.userId AND c.allPassed = 1 AND c.businessDate = ?
             )`
        )
        .all(todayBusinessDate) as Array<{ userId: string }>;
      if (staleOnlineDrivers.length > 0) {
        const setOffline = db.prepare(
          "UPDATE drivers SET status = 'offline', queuePosition = 99 WHERE userId = ? AND status = 'available'"
        );
        for (const row of staleOnlineDrivers) {
          setOffline.run(row.userId);
        }
        normalizeQueueOrdering();
        broadcastUpdate('driver:daily_inspection_required');
      }
    } catch {
      // Non-fatal background check
    }
  };

  enforceDailyInspectionForOnlineDrivers();

  // Background watcher: enforce daily 5-point inspection on new business day + alert drivers at T-30 min for scheduled rides
  const notifiedScheduledDispatchIds = new Set<string>();
  setInterval(() => {
    enforceDailyInspectionForOnlineDrivers();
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
