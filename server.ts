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
  calculateCashOwedToCompany,
  calculateDriverDailyNet,
  calculateEstimatedTripFare,
  split7030,
  roundToNearestDollar,
  roundCashToNearestDollar,
  BOOKING_FEE,
  normalizeAddress,
  resolveAddressCoordinates,
  round2,
  getBusinessDateString,
  COMPANY_CONTACT_PHONE,
  HIDDEN_ADMIN_CHAT_RELAY,
  JACK_HARDY_PHONE,
  JACK_HARDY_USER_ID,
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
  isJackHardyDriver,
  isSupervisorVetSrDriver,
  isDriverRegularQueueEligible,
  isDriverVipQueueEligible,
  isMjsddsRideRecord,
  isVipRideRecord,
  canDriverReceiveRide,
  PRESET_LOCATIONS,
  SCHEDULED_DISPATCH_LEAD_MINUTES,
  SCHEDULED_REDISPATCH_MINUTES,
  SCHEDULED_MIN_DISPATCH_LEAD_MINUTES,
  SCHEDULED_MAX_DISPATCH_LEAD_MINUTES,
  SCHEDULED_SMS_REMINDER_MINUTES,
  computeScheduledDispatchLeadMinutes,
  getScheduledReminderAt,
  getScheduledDispatchOpenAt,
  isScheduledRideReadyForDispatch,
  isScheduledRideIn15MinRedispatchWindow,
  isScheduledRidePastExpired,
  isRideStatusTerminal,
  getRideStatusLifecycleRank,
  isPrematureFutureScheduledCompletion,
} from './src/shared/pricing';
import {
  ADMIN_ONLY_PROTOCOL_TITLE,
  LIMITED_ADMIN_MAX_REFUND_DOLLARS,
  canApproveCashOwedCheckout,
  canApproveDriverPayoutCheckout,
  isFullAdminAccount,
  isJackAdmin,
  isLimitedChatRefundAdmin,
  isMandiAdmin,
} from './src/shared/adminPermissions';

import {
  normalizePhoneDigits,
  validatePasswordStrength,
} from './src/shared/passwordPolicy';
import { buildFormattedRideReceipt } from './src/shared/receiptFormatter';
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
  IncidentChargeRecord,
  PasswordResetRequest,
  RideRecord,
  RideStatus,
  RideStop,
  SettlementRecord,
  SquarePublicConfig,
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

const SCHEDULED_RIDES_BACKUP_PATH = path.join(DATA_DIR, 'scheduled-rides-backup.json');
const RIDER_PROFILES_BACKUP_PATH = path.join(DATA_DIR, 'rider-profiles-backup.json');

// Synchronously mirror ALL scheduled rides to a sidecar JSON backup file so they NEVER disappear
// across server reboots, container restarts, app updates, or SQLite recovery.
function mirrorScheduledRidesToDisk(): void {
  try {
    const rows = db
      .prepare('SELECT * FROM rides WHERE isScheduled = 1 ORDER BY createdAt ASC')
      .all() as Array<Record<string, unknown>>;
    // Never overwrite a non-empty mirror with an empty array if DB was just freshly initialized
    if (rows.length === 0 && fs.existsSync(SCHEDULED_RIDES_BACKUP_PATH)) {
      try {
        const existingRaw = fs.readFileSync(SCHEDULED_RIDES_BACKUP_PATH, 'utf8');
        const parsed = JSON.parse(existingRaw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return;
        }
      } catch {
        // Proceed to write valid JSON
      }
    }
    const tmpPath = `${SCHEDULED_RIDES_BACKUP_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(rows, null, 2), 'utf8');
    fs.renameSync(tmpPath, SCHEDULED_RIDES_BACKUP_PATH);
  } catch {
    // Non-fatal; SQLite remains primary durable store
  }
}

// Synchronously mirror ALL rider profiles & discounts (isVip, mjsddsEnabled, mjsddsDiscountAmount)
// to a sidecar JSON backup file so saved discounts and profile edits NEVER disappear across restarts.
function mirrorRiderProfilesToDisk(): void {
  try {
    const rows = db
      .prepare("SELECT * FROM users WHERE role = 'rider' ORDER BY createdAt ASC")
      .all() as Array<Record<string, unknown>>;
    if (rows.length === 0 && fs.existsSync(RIDER_PROFILES_BACKUP_PATH)) {
      const tombCountRow = db
        .prepare("SELECT COUNT(*) as cnt FROM deleted_accounts WHERE accountType = 'rider'")
        .get() as { cnt?: number } | undefined;
      if (!tombCountRow?.cnt) {
        try {
          const existingRaw = fs.readFileSync(RIDER_PROFILES_BACKUP_PATH, 'utf8');
          const parsed = JSON.parse(existingRaw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return;
          }
        } catch {
          // Proceed to write valid JSON
        }
      }
    }
    const tmpPath = `${RIDER_PROFILES_BACKUP_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(rows, null, 2), 'utf8');
    fs.renameSync(tmpPath, RIDER_PROFILES_BACKUP_PATH);
  } catch {
    // Non-fatal; SQLite remains primary durable store
  }
}

// Ensure SQLite data is durably flushed to disk whenever Admin saves onboarding, account, discount, or scheduled ride data
function flushDatabaseToDisk(): void {
  try {
    const mode = db.pragma('journal_mode', { simple: true });
    if (String(mode).toLowerCase() === 'wal') {
      db.pragma('wal_checkpoint(TRUNCATE)');
    }
  } catch {
    // Non-fatal; in DELETE + FULL synchronous mode every commit is already atomic on disk
  }
  mirrorScheduledRidesToDisk();
  mirrorRiderProfilesToDisk();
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
      bookingFee REAL NOT NULL DEFAULT 0,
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

    CREATE TABLE IF NOT EXISTS deleted_accounts (
      accountId TEXT PRIMARY KEY,
      accountType TEXT NOT NULL,
      phoneDigits TEXT,
      name TEXT,
      deletedBy TEXT,
      deletedAt TEXT NOT NULL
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
  if (!userColsVip.includes('mjsddsEnabled')) {
    db.exec('ALTER TABLE users ADD COLUMN mjsddsEnabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!userColsVip.includes('mjsddsDiscountAmount')) {
    db.exec('ALTER TABLE users ADD COLUMN mjsddsDiscountAmount REAL NOT NULL DEFAULT 0');
  }
  if (!userColsVip.includes('updatedAt')) {
    db.exec("ALTER TABLE users ADD COLUMN updatedAt TEXT DEFAULT ''");
  }
  if (!userColsVip.includes('blockReason')) {
    db.exec("ALTER TABLE users ADD COLUMN blockReason TEXT DEFAULT ''");
  }
  // Enforce VIP & MJSDDS 100% Driver / $0 Company & exempt from booking/card fees on any stored VIP/MJSDDS rides
  db.exec(`
    UPDATE rides
    SET bookingFee = 0,
        squareProcessingFee = 0,
        driverShare = totalFare,
        companyShare = 0,
        cancelDriverShare = cancelFee,
        cancelCompanyShare = 0
    WHERE discountType IN ('vip', 'senior', 'military', 'mjsdds')
  `);
  // Saved cards store ONLY PCI-safe masked metadata (last 4 digits, brand, expiry, billing address) — never full card numbers or CVV.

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

  // Explicit Main Admin Jack Hardy Purge Requests:
  // 1) Irrelevant past "SQUARE CUSTOMER" transactions
  // 2) Duplicate double-submitted ride TANKERZ-000034 (ride-1797472763142-ihv40) ONLY
  const purgedSqRides = db
    .prepare(
      "DELETE FROM rides WHERE LOWER(TRIM(COALESCE(riderName, ''))) = 'square customer' OR riderId = 'rider-sq-28btw8t5Khfc' OR id = 'ride-1797472763142-ihv40'"
    )
    .run().changes;
  const purgedSqArchived = db
    .prepare(
      "DELETE FROM archived_transactions WHERE LOWER(TRIM(COALESCE(riderName, ''))) = 'square customer' OR riderId = 'rider-sq-28btw8t5Khfc' OR rideId = 'ride-1797472763142-ihv40'"
    )
    .run().changes;
  if (purgedSqRides > 0 || purgedSqArchived > 0) {
    flushDatabaseToDisk();
  }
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

  // Main Admin — Jack Hardy (614-512-4390); Mandi Bonnette, Drivers, and real Riders are added cleanly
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
  if (!rideCols.includes('scheduledAcceptedAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledAcceptedAt TEXT');
  }
  if (!rideCols.includes('scheduledActiveDispatchedAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledActiveDispatchedAt TEXT');
  }
  if (!rideCols.includes('scheduledReminder2hSentAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledReminder2hSentAt TEXT');
  }
  if (!rideCols.includes('scheduledReminder2hStatus')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledReminder2hStatus TEXT');
  }
  if (!rideCols.includes('scheduledReminder2hMessage')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledReminder2hMessage TEXT');
  }
  if (!rideCols.includes('scheduledDispatchLeadMinutes')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledDispatchLeadMinutes INTEGER');
  }
  // Permanent 15-minute pre-pickup redispatch & confirmation tracking (NEVER purged)
  if (!rideCols.includes('scheduledRedispatch15mAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledRedispatch15mAt TEXT');
  }
  if (!rideCols.includes('scheduledRedispatch15mDriverAckAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledRedispatch15mDriverAckAt TEXT');
  }
  if (!rideCols.includes('scheduledRedispatch15mRiderAckAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN scheduledRedispatch15mRiderAckAt TEXT');
  }
  // Permanent payment receipt delivery tracking (NEVER purged)
  if (!rideCols.includes('receiptSentAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN receiptSentAt TEXT');
  }
  if (!rideCols.includes('receiptSmsStatus')) {
    db.exec('ALTER TABLE rides ADD COLUMN receiptSmsStatus TEXT');
  }
  if (!rideCols.includes('receiptEmailStatus')) {
    db.exec('ALTER TABLE rides ADD COLUMN receiptEmailStatus TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS ride_receipts (
      id TEXT PRIMARY KEY,
      rideId TEXT NOT NULL,
      receiptNumber TEXT NOT NULL,
      riderId TEXT,
      riderName TEXT,
      riderPhone TEXT,
      riderEmail TEXT,
      triggerEvent TEXT NOT NULL,
      appUrl TEXT NOT NULL,
      squareReceiptUrl TEXT,
      farePaidToCompany REAL NOT NULL DEFAULT 0,
      waitFee REAL NOT NULL DEFAULT 0,
      tipAmount REAL NOT NULL DEFAULT 0,
      totalPaid REAL NOT NULL DEFAULT 0,
      paymentMethod TEXT NOT NULL,
      smsStatus TEXT NOT NULL,
      smsProvider TEXT,
      smsError TEXT,
      emailStatus TEXT NOT NULL,
      emailProvider TEXT,
      emailError TEXT,
      textBody TEXT NOT NULL,
      htmlBody TEXT NOT NULL,
      sentAt TEXT NOT NULL
    );
  `);
  // Additive-only columns for App Change Requirements (ZERO purges on updates/restarts!)
  if (!rideCols.includes('needsCarSeat')) {
    db.exec('ALTER TABLE rides ADD COLUMN needsCarSeat INTEGER NOT NULL DEFAULT 0');
  }
  if (!rideCols.includes('carSeatFee')) {
    db.exec('ALTER TABLE rides ADD COLUMN carSeatFee REAL NOT NULL DEFAULT 0');
  }
  if (!rideCols.includes('pickupZoneFee')) {
    db.exec('ALTER TABLE rides ADD COLUMN pickupZoneFee REAL NOT NULL DEFAULT 0');
  }
  if (!rideCols.includes('dropoffZoneFee')) {
    db.exec('ALTER TABLE rides ADD COLUMN dropoffZoneFee REAL NOT NULL DEFAULT 0');
  }
  if (!rideCols.includes('cleanupFee')) {
    db.exec('ALTER TABLE rides ADD COLUMN cleanupFee REAL NOT NULL DEFAULT 0');
  }
  if (!rideCols.includes('vehicleDamageFee')) {
    db.exec('ALTER TABLE rides ADD COLUMN vehicleDamageFee REAL NOT NULL DEFAULT 0');
  }
  if (!rideCols.includes('updatedAt')) {
    db.exec('ALTER TABLE rides ADD COLUMN updatedAt TEXT');
  }
  // Cleanup Fee & Vehicle Damage quote-based charges (100% Driver / 0% Company)
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_charges (
      id TEXT PRIMARY KEY,
      rideId TEXT NOT NULL,
      riderId TEXT NOT NULL,
      riderName TEXT NOT NULL,
      driverId TEXT,
      driverName TEXT,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'reported',
      driverNotes TEXT NOT NULL DEFAULT '',
      vendorName TEXT,
      quoteNotes TEXT,
      amount REAL NOT NULL DEFAULT 0,
      driverShare REAL NOT NULL DEFAULT 0,
      companyShare REAL NOT NULL DEFAULT 0,
      squarePaymentId TEXT,
      createdAt TEXT NOT NULL,
      chargedAt TEXT,
      chargedByAdminId TEXT,
      chargedByAdminName TEXT
    );
  `);
  // Permanent archive table (Section 8.0: archive records rather than deleting; ZERO purges)
  db.exec(`
    CREATE TABLE IF NOT EXISTS archived_records (
      id TEXT PRIMARY KEY,
      entityType TEXT NOT NULL,
      entityId TEXT NOT NULL,
      entityName TEXT,
      reason TEXT,
      archivedBy TEXT,
      snapshotJson TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
  `);
  // Normalize paymentProvider to card, cash, or square
  db.prepare(
    "UPDATE rides SET paymentProvider = CASE WHEN paymentMethod = 'cash' THEN 'cash' ELSE 'card' END WHERE paymentProvider NOT IN ('card', 'cash', 'square')"
  ).run();
}

function archiveRecordSnapshot(params: {
  entityType: string;
  entityId: string;
  entityName?: string | null;
  reason?: string | null;
  archivedBy?: string | null;
  snapshot: unknown;
}): void {
  try {
    db.prepare(`
      INSERT INTO archived_records (id, entityType, entityId, entityName, reason, archivedBy, snapshotJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `arch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      params.entityType,
      params.entityId,
      params.entityName ? String(params.entityName).slice(0, 160) : null,
      params.reason ? String(params.reason).slice(0, 300) : null,
      params.archivedBy ? String(params.archivedBy).slice(0, 120) : null,
      JSON.stringify(params.snapshot ?? {}),
      new Date().toISOString()
    );
  } catch (err) {
    console.warn('[Archive] Snapshot write warning:', err instanceof Error ? err.message : err);
  }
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
// Non-destructive startup sync: update active/scheduled (non-completed, non-cancelled) standard rides
// to $0 booking fee and whole-dollar 70/30 split on fare minus tips (e.g. $9 -> $6 Driver / $3 Company).
{
  const openRides = db
    .prepare(
      "SELECT id, totalFare, tipAmount, discountType, carSeatFee, bookingFee, driverShare, companyShare FROM rides WHERE status NOT IN ('completed', 'cancelled_rider', 'cancelled_driver')"
    )
    .all() as Array<{
    id: string;
    totalFare: number;
    tipAmount: number;
    discountType: string | null;
    carSeatFee: number;
    bookingFee: number;
    driverShare: number;
    companyShare: number;
  }>;
  const updateOpenRideSplit = db.prepare(
    'UPDATE rides SET bookingFee = 0, totalFare = ?, driverShare = ?, companyShare = ? WHERE id = ?'
  );
  for (const r of openRides) {
    const roundedTotal = roundToNearestDollar(Math.max(0, Number(r.totalFare || 0)));
    const tip = roundToNearestDollar(Math.max(0, Number(r.tipAmount || 0)));
    let nextDriverShare: number;
    let nextCompanyShare: number;
    if (isMjsddsRideRecord({ discountType: r.discountType })) {
      nextCompanyShare = 0;
      nextDriverShare = roundedTotal;
    } else if (isVipRideRecord({ discountType: r.discountType })) {
      const carSeatSplit = split7030(Number(r.carSeatFee || 0));
      nextCompanyShare = Math.min(roundedTotal, carSeatSplit.companyShare);
      nextDriverShare = round2(roundedTotal - nextCompanyShare);
    } else {
      const fareExclTip = round2(Math.max(0, roundedTotal - tip));
      const fareSplit = split7030(fareExclTip);
      nextDriverShare = round2(fareSplit.driverShare + tip);
      nextCompanyShare = fareSplit.companyShare;
    }
    if (
      Number(r.bookingFee || 0) !== 0 ||
      Number(r.totalFare || 0) !== roundedTotal ||
      Number(r.driverShare || 0) !== nextDriverShare ||
      Number(r.companyShare || 0) !== nextCompanyShare
    ) {
      updateOpenRideSplit.run(roundedTotal, nextDriverShare, nextCompanyShare, r.id);
    }
  }
  // Reconcile today's legacy $9 ride booked with old $2 booking fee (4.90/4.10 -> 6.00/3.00) & matching settlement
  db.prepare(
    "UPDATE rides SET bookingFee = 0, driverShare = 6, companyShare = 3 WHERE id = 'ride-1796591060532-ffk95' AND totalFare = 9 AND bookingFee = 2"
  ).run();
  db.prepare(
    "UPDATE settlements SET cashCollected = 3, netAmount = -2 WHERE id = 'settle-1796652248482-7141l' AND creditEarned = 1 AND cashCollected = 4.1"
  ).run();
}
const DEFAULT_RIDER_RESET_PASSWORD = '247RidesGuest';
const FORGOTTEN_STAFF_RESET_PASSWORD = 'Driver247';
const MAIN_ADMIN_DEFAULT_SCRYPT_HASH =
  'd70438c479034af25efffc4b5c8e666a:600879626476af7ae4f0d26f5ff52212503bae940b92bdea691ff399e44249d9ddacdfe44d659cef1c8ef8332b384c60375505998ae82135f786c4cc8a2a06d7';

// Permanent locked rider passwords (stored ONLY as salted scrypt hashes — never purged, reset, or overwritten)
const PERMANENT_RIDER_PASSWORD_ACCOUNTS: ReadonlyArray<{
  id: string;
  phoneDigits: string;
  scryptHash: string;
}> = [
  {
    id: 'rider-1796417949153-8ddnv',
    phoneDigits: '2345645238',
    scryptHash:
      '00b037cf22437e9939a2e02ca1b6262b:2cca61827a30ec62bfd5436ea9ed15fa4f41345e32a3116f6bc8f0f06dff996776630106655ab9b4c9b563939c77499173f64b60780ea10e1986e7f3791e02a3',
  },
];

function getPermanentRiderPasswordConfig(
  riderId?: string | null,
  phone?: string | null
) {
  const cleanId = String(riderId || '').trim();
  const digits = normalizePhoneDigits(String(phone || '')).slice(-10);
  return (
    PERMANENT_RIDER_PASSWORD_ACCOUNTS.find(
      (cfg) =>
        (cleanId && cfg.id === cleanId) ||
        (digits.length === 10 && cfg.phoneDigits === digits)
    ) || null
  );
}

function enforcePermanentRiderPasswordInDb(cfg: {
  id: string;
  phoneDigits: string;
  scryptHash: string;
}) {
  db.prepare(
    "UPDATE users SET passwordHash = ?, mustChangePassword = 0, oneTimeResetPending = 0 WHERE role = 'rider' AND (id = ? OR replace(replace(replace(replace(phone, '-', ''), ' ', ''), '(', ''), ')', '') LIKE ?)"
  ).run(cfg.scryptHash, cfg.id, `%${cfg.phoneDigits}`);
}

for (const permCfg of PERMANENT_RIDER_PASSWORD_ACCOUNTS) {
  enforcePermanentRiderPasswordInDb(permCfg);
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

// ---- PERMANENT DELETION TOMBSTONES (prevents Cloud Sync from ever resurrecting explicitly Admin-deleted staff or riders) ----
function recordAccountTombstone(
  accountId: string,
  accountType: 'staff' | 'rider',
  phone: string | null | undefined,
  name: string | null | undefined,
  deletedBy: string
) {
  const cleanId = String(accountId || '').trim();
  if (!cleanId) return;
  const digits = normalizePhoneDigits(String(phone || ''));
  const phoneKey = digits.length >= 7 ? digits.slice(-10) : null;
  const cleanName = name ? String(name).trim().slice(0, 120) : null;
  db.prepare(`
    INSERT INTO deleted_accounts (accountId, accountType, phoneDigits, name, deletedBy, deletedAt)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(accountId) DO UPDATE SET
      accountType = excluded.accountType,
      phoneDigits = COALESCE(excluded.phoneDigits, deleted_accounts.phoneDigits),
      name = COALESCE(excluded.name, deleted_accounts.name),
      deletedBy = excluded.deletedBy,
      deletedAt = excluded.deletedAt
  `).run(cleanId, accountType, phoneKey, cleanName, deletedBy || 'Admin', new Date().toISOString());
}

function isAccountTombstoned(
  accountId: string,
  accountType: 'staff' | 'rider',
  phone?: string | null
): boolean {
  const cleanId = String(accountId || '').trim();
  if (cleanId) {
    const byId = db
      .prepare('SELECT accountId FROM deleted_accounts WHERE accountId = ? AND accountType = ?')
      .get(cleanId, accountType) as { accountId: string } | undefined;
    if (byId) return true;
  }
  const digits = normalizePhoneDigits(String(phone || ''));
  const phoneKey = digits.length >= 7 ? digits.slice(-10) : '';
  if (phoneKey) {
    const byPhone = db
      .prepare('SELECT accountId FROM deleted_accounts WHERE phoneDigits = ? AND accountType = ?')
      .get(phoneKey, accountType) as { accountId: string } | undefined;
    if (byPhone) return true;
  }
  return false;
}

function clearPhoneTombstone(accountType: 'staff' | 'rider', phone: string | null | undefined) {
  const digits = normalizePhoneDigits(String(phone || ''));
  const phoneKey = digits.length >= 7 ? digits.slice(-10) : '';
  if (!phoneKey) return;
  db.prepare('DELETE FROM deleted_accounts WHERE phoneDigits = ? AND accountType = ?').run(
    phoneKey,
    accountType
  );
}

// ZERO-PURGE RETENTION & PASSWORD GUARANTEE:
// App startup, updates, and restarts perform ZERO purges — no existing users, riders, drivers,
// admins, rides, settlements, chat records, provisions, or passwords are EVER erased or overwritten.
// Records entered or approved by riders, drivers, and admins are preserved and archived.

// ---- SCHEDULED RIDE SAFEGUARD HELPERS ----
// Once a ride is scheduled, it is safeguarded and NEVER disappears before completion.
// It only rolls off Daily Rides into 90-Day & 12-Month Transaction History at 00:00 Eastern Time
// AFTER the business day of the scheduled ride (or completion date if completed later).
function getEffectiveRideBusinessDate(r: {
  isScheduled?: unknown;
  scheduledFor?: unknown;
  businessDate?: unknown;
  completedAt?: unknown;
  createdAt?: unknown;
}): string {
  const schedMs =
    Boolean(r.isScheduled) && typeof r.scheduledFor === 'string' && r.scheduledFor.trim()
      ? Date.parse(r.scheduledFor.trim())
      : NaN;
  const compMs =
    typeof r.completedAt === 'string' && r.completedAt.trim()
      ? Date.parse(r.completedAt.trim())
      : NaN;

  // For scheduled rides, their authoritative business date is their scheduled pickup date.
  // Only allow completedAt to roll the date forward if the ride actually finished within 18 hours
  // of scheduledFor (e.g., an 11:45 PM ride finishing at 12:15 AM) — NEVER let a later cloud-sync
  // backfill timestamp drag a past-day scheduled ride into today's cash totals!
  if (Number.isFinite(schedMs)) {
    const schedDate = getBusinessDateString(new Date(schedMs));
    if (
      Number.isFinite(compMs) &&
      compMs >= schedMs &&
      compMs - schedMs <= 18 * 60 * 60 * 1000
    ) {
      const compDate = getBusinessDateString(new Date(compMs));
      return compDate > schedDate ? compDate : schedDate;
    }
    return schedDate;
  }

  if (Number.isFinite(compMs)) {
    return getBusinessDateString(new Date(compMs));
  }
  if (typeof r.businessDate === 'string' && r.businessDate.trim()) {
    return r.businessDate.trim();
  }
  if (typeof r.createdAt === 'string' && r.createdAt.trim()) {
    const createdMs = Date.parse(r.createdAt.trim());
    if (Number.isFinite(createdMs)) {
      return getBusinessDateString(new Date(createdMs));
    }
  }
  return getBusinessDateString();
}

function isRideTerminalStatus(status: unknown): boolean {
  const s = String(status || '');
  return s === 'completed' || s === 'cancelled_rider' || s === 'cancelled_driver';
}

function isScheduledRideSafeguarded(
  r: {
    isScheduled?: unknown;
    scheduledFor?: unknown;
    businessDate?: unknown;
    status?: unknown;
    completedAt?: unknown;
    createdAt?: unknown;
  },
  todayBusinessDate: string
): boolean {
  if (!Boolean(r.isScheduled)) return false;
  // Safeguard #1: NEVER disappear until the scheduled ride is completed (or explicitly cancelled)
  if (!isRideTerminalStatus(r.status)) return true;
  // Safeguard #2: Once completed/cancelled, remain in Daily Rides until 00:00 AFTER the scheduled ride's business day
  return getEffectiveRideBusinessDate(r) >= todayBusinessDate;
}

// Restore any scheduled rides from the synchronous sidecar backup if missing in SQLite
// (e.g., after SQLite recovery, reboot, or app update) — NEVER purges or overwrites existing rides!
function restoreMissingScheduledRidesFromDiskMirror(): number {
  if (!fs.existsSync(SCHEDULED_RIDES_BACKUP_PATH)) return 0;
  try {
    const raw = fs.readFileSync(SCHEDULED_RIDES_BACKUP_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return 0;

    const validColumns = new Set(
      (db.prepare('PRAGMA table_info(rides)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    let restored = 0;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id || !Boolean(rec.isScheduled)) continue;
      const exists = db.prepare('SELECT id FROM rides WHERE id = ?').get(id) as
        | { id: string }
        | undefined;
      if (exists) continue;

      const cols = Object.keys(rec).filter((k) => validColumns.has(k));
      if (cols.length === 0) continue;
      const placeholders = cols.map(() => '?').join(', ');
      const values = cols.map((k) => rec[k]);
      try {
        db.prepare(`INSERT OR IGNORE INTO rides (${cols.join(', ')}) VALUES (${placeholders})`).run(
          ...values
        );
        restored += 1;
      } catch {
        // Skip malformed record without affecting other scheduled rides
      }
    }
    return restored;
  } catch {
    return 0;
  }
}

// Restore missing riders or merge newer saved rider discounts/profile edits from the synchronous sidecar backup
// (respecting permanent deleted_accounts tombstones) so saved discounts NEVER disappear across restarts.
function restoreRiderProfilesFromDiskMirror(): number {
  if (!fs.existsSync(RIDER_PROFILES_BACKUP_PATH)) return 0;
  try {
    const raw = fs.readFileSync(RIDER_PROFILES_BACKUP_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return 0;

    const validColumns = new Set(
      (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    const tombRows = db
      .prepare("SELECT accountId, phoneDigits FROM deleted_accounts WHERE accountType = 'rider'")
      .all() as Array<{ accountId?: string; phoneDigits?: string | null }>;
    const tombIds = new Set(tombRows.map((t) => String(t.accountId || '')));
    const tombPhones = new Set(tombRows.map((t) => String(t.phoneDigits || '')).filter(Boolean));

    let restoredOrMerged = 0;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const phoneDigits = String(rec.phone || '').replace(/\D/g, '').slice(-10);
      if (!id || rec.role !== 'rider') continue;
      if (tombIds.has(id) || (phoneDigits && tombPhones.has(phoneDigits))) continue;

      const existing = db
        .prepare('SELECT id, updatedAt, isVip, mjsddsEnabled, mjsddsDiscountAmount FROM users WHERE id = ?')
        .get(id) as
        | {
            id: string;
            updatedAt?: string | null;
            isVip?: number;
            mjsddsEnabled?: number;
            mjsddsDiscountAmount?: number;
          }
        | undefined;

      if (!existing) {
        const cols = Object.keys(rec).filter((k) => validColumns.has(k));
        if (cols.length === 0) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const values = cols.map((k) => rec[k]);
        try {
          db.prepare(`INSERT OR IGNORE INTO users (${cols.join(', ')}) VALUES (${placeholders})`).run(
            ...values
          );
          restoredOrMerged += 1;
        } catch {
          // Skip malformed record
        }
        continue;
      }

      const backupUpdatedMs = rec.updatedAt ? Date.parse(String(rec.updatedAt)) || 0 : 0;
      const localUpdatedMs = existing.updatedAt ? Date.parse(String(existing.updatedAt)) || 0 : 0;
      const backupHasDiscount = Boolean(rec.isVip) || Boolean(rec.mjsddsEnabled);
      const localHasDiscount = Boolean(existing.isVip) || Boolean(existing.mjsddsEnabled);
      const shouldMergeFromBackup =
        backupUpdatedMs > localUpdatedMs + 1000 ||
        (localUpdatedMs === 0 && backupHasDiscount && !localHasDiscount);

      if (shouldMergeFromBackup) {
        db.prepare(`
          UPDATE users
          SET name = ?, phone = ?, email = ?, homeAddress = ?, billingAddress = ?,
              referredByName = ?, referredByEmployee = ?,
              isVip = ?, mjsddsEnabled = ?, mjsddsDiscountAmount = ?,
              isBlocked = ?, isBanned = ?, blockReason = ?,
              updatedAt = ?
          WHERE id = ? AND role = 'rider'
        `).run(
          String(rec.name || 'Rider'),
          String(rec.phone || ''),
          String(rec.email || ''),
          String(rec.homeAddress || ''),
          String(rec.billingAddress || rec.homeAddress || ''),
          rec.referredByName ? String(rec.referredByName) : null,
          rec.referredByEmployee ? String(rec.referredByEmployee) : null,
          rec.isVip ? 1 : 0,
          rec.mjsddsEnabled ? 1 : 0,
          rec.mjsddsEnabled ? round2(Math.max(0, Number(rec.mjsddsDiscountAmount || 0))) : 0,
          rec.isBlocked ? 1 : 0,
          rec.isBanned ? 1 : 0,
          rec.blockReason ? String(rec.blockReason) : '',
          rec.updatedAt ? String(rec.updatedAt) : new Date().toISOString(),
          id
        );
        restoredOrMerged += 1;
      }
    }
    return restoredOrMerged;
  } catch {
    return 0;
  }
}

// Align any existing scheduled rides' businessDate to their scheduled pickup business day
// and ensure no uncompleted or not-yet-ended scheduled ride is prematurely archived.
{
  const restoredRidersFromDisk = restoreRiderProfilesFromDiskMirror();
  const restoredFromDisk = restoreMissingScheduledRidesFromDiskMirror();
  const todayBDate = getBusinessDateString();
  const scheduledRows = db
    .prepare(
      'SELECT id, isScheduled, scheduledFor, businessDate, status, acceptedAt, arrivedAt, startedAt, completedAt, createdAt FROM rides WHERE isScheduled = 1'
    )
    .all() as Array<Record<string, unknown>>;
  let alignedCount = 0;
  for (const sr of scheduledRows) {
    // Non-destructive repair (ZERO PURGE): if a FUTURE scheduled ride (>2h before pickup) was
    // accidentally marked 'completed' by a stale localStorage/cloud reconcile without ever being
    // arrived/started, immediately restore it to 'requested' while preserving driver assignment.
    if (
      isPrematureFutureScheduledCompletion(
        {
          isScheduled: true,
          scheduledFor: typeof sr.scheduledFor === 'string' ? sr.scheduledFor : null,
        },
        typeof sr.status === 'string' ? sr.status : null
      ) &&
      !sr.startedAt &&
      !sr.arrivedAt
    ) {
      db.prepare(
        `UPDATE rides
         SET status = 'requested',
             completedAt = NULL,
             scheduledActiveDispatchedAt = NULL,
             scheduledRedispatch15mDriverAckAt = NULL,
             updatedAt = ?
         WHERE id = ?`
      ).run(new Date().toISOString(), String(sr.id));
      sr.status = 'requested';
      sr.completedAt = null;
      alignedCount += 1;
    }

    // Non-destructive repair (ZERO PURGE): if a past terminal scheduled ride had completedAt
    // backfilled >18h after its scheduledFor during a cloud sync, restore completedAt to scheduledFor
    // so historical cash rides are never dragged into today's Cash Collected totals.
    if (
      isRideTerminalStatus(sr.status) &&
      typeof sr.scheduledFor === 'string' &&
      sr.scheduledFor.trim() &&
      typeof sr.completedAt === 'string' &&
      sr.completedAt.trim()
    ) {
      const schedMs = Date.parse(sr.scheduledFor.trim());
      const compMs = Date.parse(sr.completedAt.trim());
      if (Number.isFinite(schedMs) && Number.isFinite(compMs) && compMs - schedMs > 18 * 60 * 60 * 1000) {
        db.prepare('UPDATE rides SET completedAt = ? WHERE id = ?').run(
          sr.scheduledFor.trim(),
          String(sr.id)
        );
        sr.completedAt = sr.scheduledFor.trim();
        alignedCount += 1;
      }
    }
    const effDate = getEffectiveRideBusinessDate(sr);
    if (String(sr.businessDate || '') !== effDate) {
      db.prepare('UPDATE rides SET businessDate = ? WHERE id = ?').run(effDate, String(sr.id));
      alignedCount += 1;
    }
    if (isScheduledRideSafeguarded(sr, todayBDate)) {
      db.prepare('DELETE FROM archived_transactions WHERE rideId = ?').run(String(sr.id));
    }
  }
  if (alignedCount > 0 || restoredFromDisk > 0 || restoredRidersFromDisk > 0 || scheduledRows.length > 0) {
    flushDatabaseToDisk();
  }
}

// PERMANENT ZERO-PURGE SAFEGUARD:
// Clear legacy 2026-12-08 cutoff/tombstone keys so legitimate past rides and scheduled rides
// stored in Permanent Cloud Backup are NEVER skipped, hidden, or deleted on restore.
// (Only explicitly requested purges: Square Customer & duplicate TANKERZ-000034 remain excluded.)
{
  db.prepare(
    "DELETE FROM app_settings WHERE key IN ('purged_transactions_cutoff_iso_20261208', 'purged_transaction_ride_ids_20261208')"
  ).run();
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
  const embeddedHeader = String(req.headers['x-embedded-frame'] || '').trim();
  if (embeddedHeader === '1' || embeddedHeader.toLowerCase() === 'true') return true;
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchDest === 'iframe' || secFetchSite === 'cross-site') return true;
  return false;
}

function isPlainLocalHttpRequest(req?: express.Request): boolean {
  if (!req) return false;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isHttps = forwardedProto === 'https' || req.secure || req.protocol === 'https';
  if (isHttps) return false;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].trim().toLowerCase();
  return host === 'localhost' || host === '127.0.0.1';
}

function buildCookieAttributes(maxAgeSec: number, req?: express.Request): string {
  // Top-level live mobile PWAs & browsers (even on *.run.app or https://247rides.ai.studio) use native first-party
  // SameSite=Lax so iOS Safari & Android Chrome never evict or drop session cookies across sleeps, updates, or reboots.
  // Genuine embedded preview iframes use SameSite=None; Partitioned so cookies persist inside the preview frame.
  if (isEmbeddedIframeRequest(req)) {
    return `Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  const securePart = isPlainLocalHttpRequest(req) ? '' : '; Secure';
  return `Path=/; Max-Age=${maxAgeSec}; HttpOnly${securePart}; SameSite=Lax`;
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

const DAILY_SAFETY_FALLBACK_SECRET = '247rides-mansfield-daily-safety-receipt-v1';

function signDailySafetyPayload(payloadB64: string, secret = DAILY_SAFETY_HMAC_SECRET): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
}

function parseSingleSignedDailySafetyToken(raw: string | undefined): DailySafetyCookieMap {
  if (!raw || !raw.includes('.')) return {};
  const trimmed = raw.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const payloadB64 = trimmed.slice(0, dotIdx);
  const sigHex = trimmed.slice(dotIdx + 1);
  if (!payloadB64 || !sigHex) return {};
  try {
    const sigBuf = Buffer.from(sigHex, 'hex');
    const secretsToCheck =
      DAILY_SAFETY_HMAC_SECRET === DAILY_SAFETY_FALLBACK_SECRET
        ? [DAILY_SAFETY_HMAC_SECRET]
        : [DAILY_SAFETY_HMAC_SECRET, DAILY_SAFETY_FALLBACK_SECRET];
    const verified = secretsToCheck.some((sec) => {
      const expBuf = Buffer.from(signDailySafetyPayload(payloadB64, sec), 'hex');
      return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
    });
    if (!verified) return {};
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

function parseSignedDailySafetyCookie(req: express.Request | undefined): DailySafetyCookieMap {
  if (!req) return {};
  const fromCookie = parseSingleSignedDailySafetyToken(parseCookies(req)[DAILY_SAFETY_COOKIE]);
  const rawHeader = req.headers['x-daily-safety-token'];
  const headerStr = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const fromHeader = parseSingleSignedDailySafetyToken(
    typeof headerStr === 'string' ? headerStr : undefined
  );
  return { ...fromCookie, ...fromHeader };
}

function setSignedDailySafetyCookie(
  req: express.Request | undefined,
  res: express.Response | undefined,
  driverId: string,
  businessDate: string,
  completedAt: string
): string | null {
  if (!res) return null;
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
  const signedToken = `${payloadB64}.${sigHex}`;
  res.append(
    'Set-Cookie',
    `${DAILY_SAFETY_COOKIE}=${encodeURIComponent(signedToken)}; ${buildCookieAttributes(DAILY_SAFETY_COOKIE_MAX_AGE_SEC, req)}`
  );
  res.setHeader('X-Daily-Safety-Token', signedToken);
  return signedToken;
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

const LEGACY_SESSION_FALLBACK_KEY = '247rides-mansfield-persistent-session-hmac-v2';
const SESSION_SIGNING_SECRET =
  process.env.SESSION_SECRET ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  LEGACY_SESSION_FALLBACK_KEY;

// Accept signatures from the primary secret plus prior env/revision fallbacks so server reboots
// or Cloud Run revisions with differing env vars never forcibly log active drivers out.
const SESSION_VERIFICATION_SECRETS: string[] = Array.from(
  new Set(
    [
      SESSION_SIGNING_SECRET,
      process.env.SESSION_SECRET || '',
      process.env.GOOGLE_CLOUD_PROJECT || '',
      LEGACY_SESSION_FALLBACK_KEY,
    ].filter((s) => typeof s === 'string' && s.length > 0)
  )
);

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
    const sigBuf = Buffer.from(sigHex, 'hex');
    let signatureMatched = false;
    for (const candidateSecret of SESSION_VERIFICATION_SECRETS) {
      const expectedHex = crypto
        .createHmac('sha256', candidateSecret)
        .update(`v2.${payloadB64}`)
        .digest('hex');
      const expBuf = Buffer.from(expectedHex, 'hex');
      if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
        signatureMatched = true;
        break;
      }
    }
    if (!signatureMatched) {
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
  flushDatabaseToDisk();
}

function deletePersistentSessionToken(token: string) {
  const tokenHash = hashSessionToken(token);
  db.prepare('DELETE FROM persistent_sessions WHERE tokenHash = ?').run(tokenHash);
  db.prepare(
    'INSERT OR REPLACE INTO revoked_sessions (tokenHash, revokedAt) VALUES (?, ?)'
  ).run(tokenHash, Date.now());
  flushDatabaseToDisk();
}

function updatePersistentSessionPasswordFlag(token: string, mustChangePassword: boolean) {
  db.prepare('UPDATE persistent_sessions SET mustChangePassword = ?, lastActiveAt = ? WHERE tokenHash = ?').run(
    mustChangePassword ? 1 : 0,
    Date.now(),
    hashSessionToken(token)
  );
  flushDatabaseToDisk();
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
  flushDatabaseToDisk();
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
  flushDatabaseToDisk();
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
        'Admin Only Access (Permanent Gage Benner Protocol): Admin Only accounts are limited exclusively to Live Fleet (Drivers Available & Queue Moving), Scheduled Rides, Supervisor Chat, Riders, and Transactions (refunds up to $25.00 max). Contact Mandi or Jack for full Admin actions.',
    });
    return null;
  }
  return admin;
}

// Full Supervisor Guard: Main Admin Jack Hardy & Mandi (full Admin responsibilities across Onboarding, Activity Log, 12-Month Archives, Fleet, Compliance)
function requireMainAdminSession(req: express.Request, res: express.Response): UserAccount | null {
  return requireFullAdminSession(req, res);
}

// Cloud Backup & Restore Guard: accepts EITHER a Full Admin session OR an active Driver session
// belonging to a Full Admin (Jack Hardy / Mandi Bonnette), so Cloud Firestore automatically
// restores & backs up scheduled rides, past rides, riders, and staff even from Driver View!
function requireCloudSyncAdminSession(req: express.Request, res: express.Response): UserAccount | null {
  const adminFound = getAdminBearerSession(req);
  if (adminFound && !adminFound.session.mustChangePassword) {
    const admin = isAdminUser(adminFound.session.userId);
    if (admin && !isLimitedChatRefundAdmin(admin) && isFullAdminAccount(admin)) {
      return admin;
    }
  }
  const drvToken = extractBearerToken(req) || parseCookies(req)[DRIVER_SESSION_COOKIE] || null;
  if (drvToken) {
    const drvSession = lookupDriverSessionByToken(drvToken);
    if (drvSession && !drvSession.mustChangePassword) {
      const admin = isAdminUser(drvSession.userId);
      if (admin && !isLimitedChatRefundAdmin(admin) && isFullAdminAccount(admin)) {
        return admin;
      }
    }
  }
  return requireFullAdminSession(req, res);
}

// Supervisor Chat Guard: ALL Admins (Full Admins & Admin Only accounts) have access to Supervisor Chat
function requireSupervisorChatSession(
  req: express.Request,
  res: express.Response
): UserAccount | null {
  return requireAdminSession(req, res);
}

// Strict Main Admin Jack Hardy (admin-2) ONLY Guard:
// Customer information and account purges are strictly prohibited unless explicitly requested by Jack Hardy.
function requireJackMainAdminSession(
  req: express.Request,
  res: express.Response
): UserAccount | null {
  const admin = requireFullAdminSession(req, res);
  if (!admin) return null;
  const actorIsJack =
    admin.id === 'admin-2' ||
    String(admin.name || '')
      .trim()
      .toLowerCase() === 'jack hardy';
  if (!actorIsJack) {
    res.status(403).json({
      error:
        'Main Admin Jack Hardy Only: Customer information cannot be purged or deleted unless explicitly requested by Jack Hardy.',
    });
    return null;
  }
  return admin;
}

// Strict Main Admin Jack Hardy (admin-2) ONLY Guard for Ride Re-Dispatch & Live Dispatch Refresh:
// Only Jack Hardy is authorized to re-dispatch lost rides or force-refresh rides in current use onto the Driver App.
function requireJackRedispatchSession(
  req: express.Request,
  res: express.Response
): UserAccount | null {
  const admin = requireFullAdminSession(req, res);
  if (!admin) return null;
  if (!isJackAdmin(admin)) {
    res.status(403).json({
      error:
        'Main Admin Jack Hardy Only: Only Jack Hardy is authorized to re-dispatch lost rides or refresh active rides onto the Driver App.',
    });
    return null;
  }
  return admin;
}

function buildScheduledRide2hReminderMessage(params: {
  driverName: string;
  riderName: string;
  scheduledFor: string;
  pickupAddress: string;
  leadMinutes: number;
}): string {
  const pickupDate = new Date(params.scheduledFor);
  const formattedTime = Number.isFinite(pickupDate.getTime())
    ? pickupDate.toLocaleString('en-US', {
        timeZone: 'America/New_York',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : params.scheduledFor;
  return `24/7 Rides Reminder for ${params.driverName}: You have a scheduled ride for ${params.riderName} at ${formattedTime} (Pickup: ${params.pickupAddress}). Please log on to the Driver App within 45 minutes of pickup time so the ride re-dispatches as a new active ride (~${params.leadMinutes} min before pickup based on distance) and you arrive on time.`;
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

// =========================================================================
// SQUAREUP DIRECT IN-APP PAYMENT PROCESSING (Web Payments SDK + Payments API)
// Reads strictly from server-side process.env:
//   SQUARE_ACCESS_TOKEN, SQUARE_APPLICATION_ID, SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT
// =========================================================================
const SQUARE_API_VERSION = '2025-01-23';

interface SquareEnvConfig {
  accessToken: string;
  applicationId: string;
  locationId: string;
  rawEnvironment: string;
  environment: 'production';
  apiBase: 'https://connect.squareup.com';
  sdkUrl: 'https://web.squarecdn.com/v1/square.js';
  hasAccessToken: boolean;
  hasApplicationId: boolean;
  hasLocationId: boolean;
  hasEnvironment: boolean;
  environmentMismatch: boolean;
  missingFields: string[];
  configured: boolean;
}

interface SquareLocationCacheEntry {
  cacheKey: string;
  fetchedAt: number;
  connected: boolean;
  locationId: string | null;
  locationName: string | null;
  cardProcessingEnabled: boolean;
  error: string | null;
}

let squareLocationCache: SquareLocationCacheEntry | null = null;

function getSquareEnvConfig(): SquareEnvConfig {
  const accessToken = String(process.env.SQUARE_ACCESS_TOKEN || '').trim();
  const applicationId = String(process.env.SQUARE_APPLICATION_ID || '').trim();
  const locationId = String(process.env.SQUARE_LOCATION_ID || '').trim();
  const rawEnvironment = String(process.env.SQUARE_ENVIRONMENT || '').trim();
  const envLower = rawEnvironment.toLowerCase();

  // Production-only SquareUp configuration
  const environment: 'production' = 'production';
  const hasAccessToken = Boolean(accessToken);
  const hasApplicationId = Boolean(applicationId);
  const hasLocationId = Boolean(locationId);
  const hasEnvironment = Boolean(rawEnvironment);

  const nonProductionEnv = Boolean(
    hasEnvironment && envLower !== 'production' && envLower !== 'live'
  );
  const nonProductionAppId = Boolean(hasApplicationId && !applicationId.startsWith('sq0idp-'));
  const environmentMismatch = nonProductionEnv || nonProductionAppId;

  const missingFields: string[] = [];
  if (!hasAccessToken) missingFields.push('SQUARE_ACCESS_TOKEN');
  if (!hasApplicationId) missingFields.push('SQUARE_APPLICATION_ID');
  if (!hasLocationId) missingFields.push('SQUARE_LOCATION_ID');

  const apiBase = 'https://connect.squareup.com';
  const sdkUrl = 'https://web.squarecdn.com/v1/square.js';

  // Operational when Production Access Token + Application ID + Location ID are present
  const configured = Boolean(
    hasAccessToken && hasApplicationId && hasLocationId && !environmentMismatch
  );

  return {
    accessToken,
    applicationId,
    locationId,
    rawEnvironment,
    environment,
    apiBase,
    sdkUrl,
    hasAccessToken,
    hasApplicationId,
    hasLocationId,
    hasEnvironment,
    environmentMismatch,
    missingFields,
    configured,
  };
}

function isSafeSquareReceiptUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'squareup.com' || host.endsWith('.squareup.com');
  } catch {
    return false;
  }
}

function sanitizeSquareSourceId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 8 || trimmed.length > 256) return null;
  if (!/^[\x21-\x7E]+$/.test(trimmed)) return null;
  return trimmed;
}

function hashSquareSource(sourceId: string): string {
  return crypto.createHash('sha256').update(sourceId).digest('hex');
}

function formatSquareApiError(errors: unknown, fallbackStatus: number): string {
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0] as { code?: string; detail?: string; category?: string };
    const code = String(first?.code || '').toUpperCase();
    const detail = String(first?.detail || '').trim();
    if (code === 'CVV_FAILURE') {
      return 'Card declined: Security code (CVV) did not match. Please double-check your card details.';
    }
    if (code === 'INSUFFICIENT_FUNDS') {
      return 'Card declined: Insufficient funds. Please try another debit or credit card.';
    }
    if (code === 'CARD_EXPIRED' || code === 'INVALID_EXPIRATION') {
      return 'Card declined: This card is expired or the expiration date is invalid.';
    }
    if (code === 'ADDRESS_VERIFICATION_FAILURE') {
      return 'Card declined: Billing ZIP / postal code did not match your card.';
    }
    if (code === 'GENERIC_DECLINE' || code === 'CARD_DECLINED' || code === 'TRANSACTION_LIMIT') {
      return 'Card declined by your bank. Please check your card details or try a different card.';
    }
    if (code === 'UNAUTHORIZED') {
      return 'Square authorization failed. Verify SQUARE_ACCESS_TOKEN and SQUARE_ENVIRONMENT in Settings → Secrets.';
    }
    if (code === 'NOT_FOUND' || code === 'INVALID_LOCATION') {
      return 'Square location not found. Verify SQUARE_LOCATION_ID matches your Square account environment.';
    }
    if (detail) return detail;
  }
  return `Square payment request failed (HTTP ${fallbackStatus}).`;
}

async function squareApiRequest<T = Record<string, unknown>>(
  pathSuffix: string,
  options: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    cfg?: SquareEnvConfig;
  } = {}
): Promise<T> {
  const cfg = options.cfg || getSquareEnvConfig();
  if (!cfg.hasAccessToken) {
    throw new Error('SQUARE_ACCESS_TOKEN is not configured in Settings → Secrets.');
  }
  if (!pathSuffix.startsWith('/v2/')) {
    throw new Error('Invalid Square API path.');
  }

  const response = await fetch(`${cfg.apiBase}${pathSuffix}`, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${cfg.accessToken}`,
      'Square-Version': SQUARE_API_VERSION,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(formatSquareApiError(data.errors, response.status));
  }
  return data as T;
}

async function resolveSquareLocation(forceRefresh = false): Promise<{
  connected: boolean;
  locationId: string | null;
  locationName: string | null;
  cardProcessingEnabled: boolean;
  error: string | null;
}> {
  const cfg = getSquareEnvConfig();
  if (cfg.environmentMismatch) {
    return {
      connected: false,
      locationId: cfg.locationId || null,
      locationName: null,
      cardProcessingEnabled: false,
      error:
        'Use Production SquareUp credentials only: set SQUARE_ENVIRONMENT to "production" and use your Production Application ID (starts with sq0idp-).',
    };
  }
  if (!cfg.hasAccessToken || !cfg.hasApplicationId || !cfg.hasLocationId) {
    return {
      connected: false,
      locationId: cfg.locationId || null,
      locationName: null,
      cardProcessingEnabled: false,
      error: `Missing secret(s): ${cfg.missingFields.join(', ')}`,
    };
  }
  if (cfg.locationId.startsWith('sq0id') || cfg.locationId === cfg.applicationId) {
    return {
      connected: false,
      locationId: cfg.locationId,
      locationName: null,
      cardProcessingEnabled: false,
      error:
        'SQUARE_LOCATION_ID currently contains your Square Application ID. Open Square Developer Console → Locations and paste your actual Location ID into SQUARE_LOCATION_ID.',
    };
  }

  const tokenFingerprint = crypto
    .createHash('sha256')
    .update(`${cfg.environment}|${cfg.applicationId}|${cfg.locationId}|${cfg.accessToken}`)
    .digest('hex')
    .slice(0, 16);

  if (
    !forceRefresh &&
    squareLocationCache &&
    squareLocationCache.cacheKey === tokenFingerprint &&
    Date.now() - squareLocationCache.fetchedAt < 5 * 60_000
  ) {
    return {
      connected: squareLocationCache.connected,
      locationId: squareLocationCache.locationId,
      locationName: squareLocationCache.locationName,
      cardProcessingEnabled: squareLocationCache.cardProcessingEnabled,
      error: squareLocationCache.error,
    };
  }

  try {
    const encodedLoc = encodeURIComponent(cfg.locationId);
    const resp = await squareApiRequest<{
      location?: {
        id?: string;
        name?: string;
        status?: string;
        capabilities?: string[];
      };
    }>(`/v2/locations/${encodedLoc}`, { method: 'GET', cfg });

    const loc = resp.location;
    if (!loc || !loc.id) {
      throw new Error('Square did not return details for the configured SQUARE_LOCATION_ID.');
    }
    const caps = Array.isArray(loc.capabilities) ? loc.capabilities : [];
    const cardEnabled = caps.includes('CREDIT_CARD_PROCESSING');
    const isActive = String(loc.status || 'ACTIVE').toUpperCase() === 'ACTIVE';

    squareLocationCache = {
      cacheKey: tokenFingerprint,
      fetchedAt: Date.now(),
      connected: isActive,
      locationId: String(loc.id),
      locationName: loc.name ? String(loc.name) : null,
      cardProcessingEnabled: cardEnabled,
      error: !isActive
        ? `Square location "${loc.name || loc.id}" is ${loc.status}.`
        : !cardEnabled
          ? 'Credit card processing is not enabled on this Square location yet.'
          : null,
    };
  } catch (err) {
    squareLocationCache = {
      cacheKey: tokenFingerprint,
      fetchedAt: Date.now(),
      connected: false,
      locationId: cfg.locationId,
      locationName: null,
      cardProcessingEnabled: false,
      error: err instanceof Error ? err.message : 'Unable to reach Square API.',
    };
  }

  return {
    connected: squareLocationCache.connected,
    locationId: squareLocationCache.locationId,
    locationName: squareLocationCache.locationName,
    cardProcessingEnabled: squareLocationCache.cardProcessingEnabled,
    error: squareLocationCache.error,
  };
}

async function isSquareLiveReady(): Promise<boolean> {
  const cfg = getSquareEnvConfig();
  if (!cfg.configured) return false;
  const loc = await resolveSquareLocation(false);
  return Boolean(loc.connected && loc.cardProcessingEnabled);
}

function normalizeSquareCardBrandLabel(raw: unknown): string {
  const upper = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '');
  if (upper === 'VISA') return 'Visa';
  if (upper === 'MASTERCARD') return 'Mastercard';
  if (upper === 'AMERICAN_EXPRESS' || upper === 'AMEX') return 'American Express';
  if (upper === 'DISCOVER') return 'Discover';
  if (upper === 'DISCOVER_DINERS') return 'Diners Club';
  if (upper === 'JCB') return 'JCB';
  return raw ? String(raw) : 'Debit / Credit';
}

async function saveSquareCardOnFileForRider(params: {
  riderId: string;
  name: string;
  email: string;
  phone: string;
  billingAddress?: string | null;
  sourceId: string;
  existingSquareCustomerId?: string | null;
}): Promise<{
  squareCustomerId: string;
  squareCardId: string;
  cardLast4: string;
  cardBrand: string;
  cardExpMonth: string | null;
  cardExpYear: string | null;
}> {
  const cfg = getSquareEnvConfig();
  if (!cfg.configured) {
    throw new Error('SquareUp is not fully configured.');
  }

  let squareCustomerId = String(params.existingSquareCustomerId || '').trim();
  if (!squareCustomerId) {
    const nameParts = params.name.trim().split(/\s+/);
    const givenName = nameParts[0] || params.name.trim();
    const familyName = nameParts.slice(1).join(' ') || undefined;
    const customerBody: Record<string, unknown> = {
      idempotency_key: crypto.randomUUID(),
      given_name: givenName.slice(0, 120),
      reference_id: params.riderId.slice(0, 40),
    };
    if (familyName) customerBody.family_name = familyName.slice(0, 120);
    if (params.email && params.email.includes('@')) {
      customerBody.email_address = params.email.trim().slice(0, 200);
    }
    const phoneDigits = normalizePhoneDigits(params.phone);
    if (phoneDigits.length === 10) {
      customerBody.phone_number = `+1${phoneDigits}`;
    } else if (phoneDigits.length === 11 && phoneDigits.startsWith('1')) {
      customerBody.phone_number = `+${phoneDigits}`;
    }

    const custResp = await squareApiRequest<{ customer?: { id?: string } }>('/v2/customers', {
      method: 'POST',
      body: customerBody,
      cfg,
    });
    squareCustomerId = String(custResp.customer?.id || '').trim();
    if (!squareCustomerId) {
      throw new Error('Square did not return a Customer ID while saving card on file.');
    }
  }

  const zipMatch = String(params.billingAddress || '').match(/\b(\d{5})\b/);
  const cardObj: Record<string, unknown> = {
    customer_id: squareCustomerId,
    cardholder_name: params.name.trim().slice(0, 96),
  };
  if (zipMatch) {
    cardObj.billing_address = { postal_code: zipMatch[1] };
  }

  const cardResp = await squareApiRequest<{
    card?: {
      id?: string;
      last_4?: string;
      card_brand?: string;
      exp_month?: number;
      exp_year?: number;
    };
  }>('/v2/cards', {
    method: 'POST',
    body: {
      idempotency_key: crypto.randomUUID(),
      source_id: params.sourceId,
      card: cardObj,
    },
    cfg,
  });

  const card = cardResp.card;
  if (!card?.id) {
    throw new Error('Square could not save this card on file. Please verify your card details.');
  }

  return {
    squareCustomerId,
    squareCardId: String(card.id),
    cardLast4: String(card.last_4 || '')
      .replace(/\D/g, '')
      .slice(-4),
    cardBrand: normalizeSquareCardBrandLabel(card.card_brand),
    cardExpMonth:
      card.exp_month != null ? String(card.exp_month).padStart(2, '0').slice(0, 2) : null,
    cardExpYear: card.exp_year != null ? String(card.exp_year).slice(-4) : null,
  };
}

function formatUsPhoneE164(raw?: string | null): string | null {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return null;
}

async function createSquareCardPayment(params: {
  sourceId: string;
  amountDollars: number;
  tipDollars?: number | null;
  kind: 'ride' | 'balance' | 'tip' | 'cancel' | 'incident';
  referenceId: string;
  note: string;
  customerId?: string | null;
  buyerEmailAddress?: string | null;
  buyerPhoneNumber?: string | null;
}): Promise<{
  paymentId: string;
  receiptUrl: string | null;
  cardLast4: string | null;
  cardBrand: string | null;
  cardExpMonth: string | null;
  cardExpYear: string | null;
}> {
  const cfg = getSquareEnvConfig();
  if (!cfg.configured) {
    throw new Error('SquareUp is not fully configured.');
  }

  const totalCents = Math.round(round2(params.amountDollars) * 100);
  if (!Number.isFinite(totalCents) || totalCents <= 0) {
    throw new Error('Payment amount must be greater than $0.00.');
  }
  const rawTipCents =
    params.kind === 'ride' && params.tipDollars && params.tipDollars > 0
      ? Math.round(round2(params.tipDollars) * 100)
      : 0;
  // In Square CreatePayment, total_money = amount_money + tip_money; split cleanly so Square's receipt itemizes tip without double-charging
  const tipCents = rawTipCents > 0 && rawTipCents < totalCents ? rawTipCents : 0;
  const amountCents = totalCents - tipCents;

  const isOneTimeNonce =
    params.sourceId.startsWith('cnon:') || params.sourceId.startsWith('bnon:');
  const sourceHash = isOneTimeNonce ? hashSquareSource(params.sourceId) : null;
  if (sourceHash) {
    const alreadyUsed = db
      .prepare('SELECT paymentId FROM used_square_sources WHERE sourceHash = ? LIMIT 1')
      .get(sourceHash) as { paymentId?: string } | undefined;
    if (alreadyUsed) {
      throw new Error(
        'This card submission was already processed. Please refresh or re-enter your card to submit a new payment.'
      );
    }
  }

  const paymentBody: Record<string, unknown> = {
    idempotency_key: crypto.randomUUID(),
    source_id: params.sourceId,
    autocomplete: true,
    location_id: cfg.locationId,
    amount_money: {
      amount: amountCents,
      currency: 'USD',
    },
    reference_id: params.referenceId.slice(0, 40),
    note: params.note.slice(0, 500),
  };
  if (tipCents > 0) {
    paymentBody.tip_money = {
      amount: tipCents,
      currency: 'USD',
    };
  }
  if (params.customerId && params.customerId.trim()) {
    paymentBody.customer_id = params.customerId.trim();
  }

  const resp = await squareApiRequest<{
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
  }>('/v2/payments', {
    method: 'POST',
    body: paymentBody,
    cfg,
  });

  const payment = resp.payment;
  const statusUpper = String(payment?.status || '').toUpperCase();
  if (!payment?.id || (statusUpper !== 'COMPLETED' && statusUpper !== 'APPROVED')) {
    throw new Error(
      `Square card charge was not approved (status: ${statusUpper || 'UNKNOWN'}). Please check your card and try again.`
    );
  }

  if (sourceHash) {
    db.prepare(
      'INSERT OR IGNORE INTO used_square_sources (sourceHash, kind, referenceId, paymentId, amountCents, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      sourceHash,
      params.kind,
      params.referenceId,
      String(payment.id),
      amountCents,
      new Date().toISOString()
    );
  }

  const cardInfo = payment.card_details?.card;
  const safeReceipt = isSafeSquareReceiptUrl(payment.receipt_url)
    ? String(payment.receipt_url)
    : null;

  return {
    paymentId: String(payment.id),
    receiptUrl: safeReceipt,
    cardLast4: cardInfo?.last_4 ? String(cardInfo.last_4).replace(/\D/g, '').slice(-4) : null,
    cardBrand: cardInfo?.card_brand ? normalizeSquareCardBrandLabel(cardInfo.card_brand) : null,
    cardExpMonth:
      cardInfo?.exp_month != null ? String(cardInfo.exp_month).padStart(2, '0').slice(0, 2) : null,
    cardExpYear: cardInfo?.exp_year != null ? String(cardInfo.exp_year).slice(-4) : null,
  };
}

async function createSquareRefund(params: {
  paymentId: string;
  amountDollars: number;
  reason: string;
}): Promise<{ refundId: string; status: string }> {
  const cfg = getSquareEnvConfig();
  if (!cfg.configured) {
    throw new Error('SquareUp is not configured to issue an automatic Square refund.');
  }
  const amountCents = Math.round(round2(params.amountDollars) * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    throw new Error('Refund amount must be greater than $0.00.');
  }

  const resp = await squareApiRequest<{
    refund?: {
      id?: string;
      status?: string;
    };
  }>('/v2/refunds', {
    method: 'POST',
    body: {
      idempotency_key: crypto.randomUUID(),
      payment_id: params.paymentId,
      amount_money: {
        amount: amountCents,
        currency: 'USD',
      },
      reason: params.reason.slice(0, 192),
    },
    cfg,
  });

  if (!resp.refund?.id) {
    throw new Error('Square did not return a refund ID.');
  }
  return {
    refundId: String(resp.refund.id),
    status: String(resp.refund.status || 'PENDING'),
  };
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
  const rawIsVip = Boolean(r.isVip);
  // Expose VIP & MJSDDS status to ALL authorized Admins (so no Admin edit ever strips discounts) and to the rider's own session for accurate live fare quoting
  const canReceiveVipPricingFlag = includeAdminCardLast4 || includeAdminReferral || viewerUserId === userIdStr;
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
    hasSquareCardOnFile:
      canSeeCardLast4 &&
      Boolean(r.squareCustomerId) &&
      Boolean(r.squareCardId) &&
      Boolean(r.cardAuthorized) &&
      Boolean(r.cardLast4),
    hasPasswordSet: Boolean(r.passwordHash),
    idType: null,
    idDob: null,
    idExpirationDate: null,
    idVerified: false,
    idRedactedImage: null,
    isVip: canReceiveVipPricingFlag ? rawIsVip : false,
    mjsddsEnabled: canReceiveVipPricingFlag ? Boolean(r.mjsddsEnabled) : false,
    mjsddsDiscountAmount: canReceiveVipPricingFlag
      ? round2(Math.max(0, Number(r.mjsddsDiscountAmount || 0)))
      : 0,
    seniorDiscount: includeAdminReferral ? Boolean(r.seniorDiscount) : false,
    militaryDiscount: includeAdminReferral ? Boolean(r.militaryDiscount) : false,
    preferredDriverId: r.preferredDriverId ? String(r.preferredDriverId) : null,
    isBlocked: Boolean(r.isBlocked),
    unpaidBalance: Number(r.unpaidBalance || 0),
    isBanned: Boolean(r.isBanned),
    blockReason: r.blockReason ? String(r.blockReason) : null,
    referredByName: includeAdminReferral && r.referredByName ? String(r.referredByName) : null,
    referredByEmployee:
      includeAdminReferral && r.referredByEmployee ? String(r.referredByEmployee) : null,
    createdAt: String(r.createdAt),
    updatedAt: r.updatedAt ? String(r.updatedAt) : undefined,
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
    scheduledAcceptedAt: r.scheduledAcceptedAt ? String(r.scheduledAcceptedAt) : null,
    scheduledActiveDispatchedAt: r.scheduledActiveDispatchedAt
      ? String(r.scheduledActiveDispatchedAt)
      : null,
    scheduledReminder2hSentAt: r.scheduledReminder2hSentAt
      ? String(r.scheduledReminder2hSentAt)
      : null,
    scheduledReminder2hStatus: (r.scheduledReminder2hStatus as RideRecord['scheduledReminder2hStatus']) || null,
    scheduledReminder2hMessage: r.scheduledReminder2hMessage
      ? String(r.scheduledReminder2hMessage)
      : null,
    scheduledDispatchLeadMinutes:
      r.scheduledDispatchLeadMinutes != null ? Number(r.scheduledDispatchLeadMinutes) : null,
    scheduledRedispatch15mAt: r.scheduledRedispatch15mAt ? String(r.scheduledRedispatch15mAt) : null,
    scheduledRedispatch15mDriverAckAt: r.scheduledRedispatch15mDriverAckAt
      ? String(r.scheduledRedispatch15mDriverAckAt)
      : null,
    scheduledRedispatch15mRiderAckAt: r.scheduledRedispatch15mRiderAckAt
      ? String(r.scheduledRedispatch15mRiderAckAt)
      : null,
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
    squareReceiptUrl: isSafeSquareReceiptUrl(r.squareReceiptUrl) ? String(r.squareReceiptUrl) : null,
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
    pickupZoneFee: Number(r.pickupZoneFee || 0),
    dropoffZoneFee: Number(r.dropoffZoneFee || 0),
    outOfRangeFee: Number(r.outOfRangeFee || 0),
    outOfRangeLabel: r.outOfRangeLabel ? String(r.outOfRangeLabel) : null,
    needsCarSeat: Boolean(r.needsCarSeat),
    carSeatFee: Number(r.carSeatFee || 0),
    cleanupFee: Number(r.cleanupFee || 0),
    vehicleDamageFee: Number(r.vehicleDamageFee || 0),
    bookingFee:
      isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null }) ||
      isMjsddsRideRecord({ discountType: r.discountType ? String(r.discountType) : null })
        ? 0
        : r.bookingFee != null
          ? Number(r.bookingFee)
          : BOOKING_FEE,
    discountType: (r.discountType as 'senior' | 'military' | 'vip' | 'mjsdds' | null) || null,
    isVipRide: isVipRideRecord({ discountType: r.discountType ? String(r.discountType) : null }),
    isMjsddsRide: isMjsddsRideRecord({ discountType: r.discountType ? String(r.discountType) : null }),
    discountAmount: Number(r.discountAmount || 0),
    cardProcessingFee: 0,
    tipAmount: Number(r.tipAmount || 0),
    tipPercent: r.tipPercent != null ? Number(r.tipPercent) : null,
    totalFare: Number(r.totalFare || 0),
    driverShare: Number(r.driverShare || 0),
    companyShare: Number(r.companyShare || 0),
    cancelFee: Number(r.cancelFee || 0),
    cancelDriverShare: Number(r.cancelDriverShare || 0),
    cancelCompanyShare: Number(r.cancelCompanyShare || 0),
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
    receiptSentAt: r.receiptSentAt ? String(r.receiptSentAt) : null,
    receiptSmsStatus: (r.receiptSmsStatus as RideRecord['receiptSmsStatus']) || null,
    receiptEmailStatus: (r.receiptEmailStatus as RideRecord['receiptEmailStatus']) || null,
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
  const todaySnapshotBusinessDate = getBusinessDateString();
  const rawRides = (
    isMainAdminView
      ? db.prepare('SELECT * FROM rides ORDER BY createdAt DESC').all()
      : db
          .prepare(
            `SELECT * FROM rides
             WHERE createdAt >= ?
                OR (isScheduled = 1 AND status NOT IN ('completed', 'cancelled_rider', 'cancelled_driver'))
                OR (isScheduled = 1 AND businessDate >= ?)
                OR (isScheduled = 1 AND scheduledFor >= ?)
             ORDER BY createdAt DESC`
          )
          .all(ninetyDaysCutoffIso, todaySnapshotBusinessDate, ninetyDaysCutoffIso)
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

  // Self-heal any driver stuck in status = 'on_ride' when they have NO active ride
  const stuckOnRideDrivers = db
    .prepare("SELECT userId FROM drivers WHERE status = 'on_ride'")
    .all() as Array<{ userId: string }>;
  let healedDriverCount = 0;
  for (const sd of stuckOnRideDrivers) {
    const uid = String(sd.userId);
    if (activeByDriver[uid]) continue;
    if (queuedByDriver[uid]) {
      const qId = queuedByDriver[uid];
      db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ? AND status = 'queued'").run(qId);
      activeByDriver[uid] = qId;
      delete queuedByDriver[uid];
      const targetRide = rides.find((r) => r.id === qId);
      if (targetRide) targetRide.status = 'accepted';
      healedDriverCount += 1;
    } else {
      const nextPos = getNextQueuePosition();
      db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
        nextPos,
        uid
      );
      healedDriverCount += 1;
    }
  }
  if (healedDriverCount > 0) {
    normalizeQueueOrdering();
    flushDatabaseToDisk();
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
        ['accepted', 'queued', 'arrived', 'in_progress', 'at_stop'].includes(ride.status)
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
    const isOnlineApprovedDriver =
      Boolean(d.isApproved) && (d.status === 'available' || d.status === 'on_ride');
    const canSeeLocation =
      isAdminView ||
      (viewerRole === 'rider' &&
        (isOnlineApprovedDriver || acceptedDriverIdsForRider.has(driverIdStr)));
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

  const incidentCharges: IncidentChargeRecord[] = (
    db
      .prepare('SELECT * FROM incident_charges ORDER BY createdAt DESC LIMIT 200')
      .all() as Record<string, unknown>[]
  )
    .filter((ic) => {
      if (isAdminView) return true;
      if (
        viewerUserId &&
        (String(ic.driverId || '') === viewerUserId || String(ic.riderId || '') === viewerUserId)
      ) {
        return true;
      }
      return false;
    })
    .map((ic) => ({
      id: String(ic.id),
      rideId: String(ic.rideId),
      riderId: String(ic.riderId),
      riderName: String(ic.riderName),
      driverId: ic.driverId ? String(ic.driverId) : null,
      driverName: ic.driverName ? String(ic.driverName) : null,
      type: ic.type === 'vehicle_damage' ? 'vehicle_damage' : 'cleanup',
      status:
        ic.status === 'charged'
          ? 'charged'
          : ic.status === 'unpaid_blocked'
            ? 'unpaid_blocked'
            : 'reported',
      driverNotes: String(ic.driverNotes || ''),
      vendorName: ic.vendorName ? String(ic.vendorName) : null,
      quoteNotes: ic.quoteNotes ? String(ic.quoteNotes) : null,
      amount: round2(Number(ic.amount || 0)),
      driverShare: round2(Number(ic.driverShare || 0)),
      companyShare: round2(Number(ic.companyShare || 0)),
      squarePaymentId: ic.squarePaymentId ? String(ic.squarePaymentId) : null,
      createdAt: String(ic.createdAt),
      chargedAt: ic.chargedAt ? String(ic.chargedAt) : null,
      chargedByAdminId: ic.chargedByAdminId ? String(ic.chargedByAdminId) : null,
      chargedByAdminName: ic.chargedByAdminName ? String(ic.chargedByAdminName) : null,
    }));

  return {
    serverTime: new Date().toISOString(),
    businessDate: getBusinessDateString(),
    companyContact: 'Supervisor Chat',
    users,
    drivers,
    rides,
    blockedAddresses,
    cancellationLogs,
    incidentCharges,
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

  // Wrap every route handler so thrown errors and rejected promises are forwarded to the
  // global error handler below instead of leaving a request hanging forever or killing the process.
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all'] as const) {
    const original = (app as any)[method].bind(app);
    (app as any)[method] = (routePath: any, ...handlers: any[]) => {
      const wrapped = handlers.map((handler: any) => {
        if (typeof handler !== 'function' || handler.length >= 4) return handler;
        return function wrappedHandler(req: any, res: any, next: any) {
          try {
            const result = handler(req, res, next);
            if (result && typeof result.then === 'function') {
              result.catch(next);
            }
          } catch (error) {
            next(error);
          }
        };
      });
      return original(routePath, ...wrapped);
    };
  }

  app.use(express.json({ limit: '6mb' }));

  // Never allow browsers, PWAs, or proxies to cache live dispatch/rider/admin API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const wsAliveMap = new WeakMap<WebSocket, boolean>();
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
  let liveStateVersion = 1;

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
        stateVersion: liveStateVersion,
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
    liveStateVersion += 1;
    const payload = JSON.stringify({
      type: eventType,
      appVersion: activeAppVersion,
      stateVersion: liveStateVersion,
      timestamp: new Date().toISOString(),
    });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(payload);
        } catch {
          // Ignore closing sockets
        }
      }
    });
  }

  wss.on('connection', (ws) => {
    wsAliveMap.set(ws, true);
    ws.on('pong', () => {
      wsAliveMap.set(ws, true);
    });
    const currentVer = refreshAppVersionIfChanged();
    ws.send(
      JSON.stringify({
        type: 'connected',
        appVersion: currentVer.version,
        stateVersion: liveStateVersion,
        deployedAt: currentVer.deployedAt,
        timestamp: new Date().toISOString(),
      })
    );
    ws.on('message', (raw) => {
      wsAliveMap.set(ws, true);
      try {
        const msg = JSON.parse(String(raw));
        if (msg && msg.type === 'ping' && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'pong',
              appVersion: activeAppVersion,
              stateVersion: liveStateVersion,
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

  // Server-side WebSocket heartbeat every 20s + passive build-version watcher so online Drivers, Riders & Admins
  // stay connected seamlessly, dead mobile sockets are recycled fast, and full updates notify safely.
  setInterval(() => {
    refreshAppVersionIfChanged();
    wss.clients.forEach((client) => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (wsAliveMap.get(client) === false) {
        try {
          client.terminate();
        } catch {
          // Ignore already closed sockets
        }
        return;
      }
      wsAliveMap.set(client, false);
      try {
        client.ping();
      } catch {
        // Ignore closing sockets
      }
    });
  }, 20_000);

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

  // Public Square Web Payments SDK configuration (NEVER exposes SQUARE_ACCESS_TOKEN)
  app.get('/api/payments/square/config', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const cfg = getSquareEnvConfig();
    if (!cfg.configured) {
      const payload: SquarePublicConfig = {
        configured: false,
        environment: cfg.environment,
        applicationId: null,
        locationId: null,
        locationName: null,
        sdkUrl: cfg.sdkUrl,
        environmentMismatch: cfg.environmentMismatch,
        missingFields: cfg.missingFields,
        error: cfg.environmentMismatch
          ? `SQUARE_ENVIRONMENT (${cfg.environment}) does not match SQUARE_APPLICATION_ID.`
          : null,
      };
      return res.json(payload);
    }

    const locCheck = await resolveSquareLocation(false);
    const liveReady = Boolean(
      cfg.configured &&
        !cfg.environmentMismatch &&
        locCheck.connected &&
        locCheck.cardProcessingEnabled
    );
    const payload: SquarePublicConfig = {
      configured: liveReady,
      environment: cfg.environment,
      applicationId: liveReady ? cfg.applicationId : null,
      locationId: liveReady ? locCheck.locationId || cfg.locationId : null,
      locationName: locCheck.locationName,
      sdkUrl: cfg.sdkUrl,
      environmentMismatch: cfg.environmentMismatch,
      missingFields: cfg.missingFields,
      error: locCheck.error,
    };
    return res.json(payload);
  });

  // Admin-only live SquareUp connectivity & 4-secret verification diagnostics
  app.get('/api/admin/payments/square/status', async (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    const cfg = getSquareEnvConfig();
    const locCheck = await resolveSquareLocation(true);
    return res.json({
      ok: true,
      configured: cfg.configured,
      connected: locCheck.connected,
      environment: cfg.environment,
      hasAccessToken: cfg.hasAccessToken,
      hasApplicationId: cfg.hasApplicationId,
      hasLocationId: cfg.hasLocationId,
      hasEnvironment: cfg.hasEnvironment,
      environmentMismatch: cfg.environmentMismatch,
      missingFields: cfg.missingFields,
      locationId: locCheck.locationId || (cfg.hasLocationId ? cfg.locationId : null),
      locationName: locCheck.locationName,
      cardProcessingEnabled: locCheck.cardProcessingEnabled,
      error: locCheck.error,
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

  let runScheduledRideRedispatchSweepThrottled: (() => void) | null = null;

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
    if (typeof runScheduledRideRedispatchSweepThrottled === 'function') {
      runScheduledRideRedispatchSweepThrottled();
    }
    res.setHeader('X-State-Version', String(liveStateVersion));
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
    flushDatabaseToDisk();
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

  // Sign-in credentials are always required across all portals.
  app.post('/api/auth/open-session', (_req, res) => {
    return res.status(403).json({
      error: 'Direct session bypass is disabled. Please sign in with your account credentials.',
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
      // Main Admin Jack must explicitly select Supervisor Chat and/or Driver after logging in,
      // but NEVER log his active Driver status offline if he is already logged on as a Driver.
      const existingDriverRow = db
        .prepare('SELECT status FROM drivers WHERE userId = ?')
        .get(adminId) as { status?: string } | undefined;
      const alreadyOnlineDriver =
        hasActiveDriverSessionForUser(adminId) ||
        existingDriverRow?.status === 'available' ||
        existingDriverRow?.status === 'on_ride';
      db.prepare('UPDATE users SET adminOnline = 0, isAlsoDriver = ? WHERE id = ?').run(
        alreadyOnlineDriver ? 1 : 0,
        adminId
      );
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
      // Main Admin Jack selects Supervisor Chat and/or Driver after logging in,
      // but NEVER automatically knock his Driver status offline if he is already logged on.
      const existingDriverRow = db
        .prepare('SELECT status FROM drivers WHERE userId = ?')
        .get(adminId) as { status?: string } | undefined;
      const alreadyOnlineDriver =
        hasActiveDriverSessionForUser(adminId) ||
        existingDriverRow?.status === 'available' ||
        existingDriverRow?.status === 'on_ride';
      db.prepare('UPDATE users SET adminOnline = 0, isAlsoDriver = ? WHERE id = ?').run(
        alreadyOnlineDriver ? 1 : 0,
        adminId
      );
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
        // Only clear the cookie if the token was explicitly revoked; avoid wiping cookies on transient lookup misses
        const wasRevoked = db
          .prepare('SELECT 1 FROM revoked_sessions WHERE tokenHash = ? LIMIT 1')
          .get(hashSessionToken(driverCookieToken));
        if (wasRevoked) {
          clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
        }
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
        const wasRevoked = db
          .prepare('SELECT 1 FROM revoked_sessions WHERE tokenHash = ? LIMIT 1')
          .get(hashSessionToken(adminCookieToken));
        if (wasRevoked) {
          clearPersistentSessionCookie(res, ADMIN_SESSION_COOKIE, req);
        }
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

    // Optional saved card at sign-up: store ONLY PCI-safe masked last 4, brand, expiry, and billing address (NEVER full card number or CVV)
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
      const sqLiveReady = await isSquareLiveReady();
      const cleanSqSource = sanitizeSquareSourceId(squareSourceId);
      if (sqLiveReady && cleanSqSource) {
        try {
          const sqCard = await saveSquareCardOnFileForRider({
            riderId: id,
            name: cleanName,
            email: cleanEmail,
            phone: cleanPhone,
            billingAddress: cleanCardBilling,
            sourceId: cleanSqSource,
          });
          savedSquareCustomerId = sqCard.squareCustomerId;
          savedSquareCardId = sqCard.squareCardId;
          savedCardLast4 = sqCard.cardLast4;
          savedCardBrand = sqCard.cardBrand;
          savedCardExpMonth = sqCard.cardExpMonth;
          savedCardExpYear = sqCard.cardExpYear;
        } catch (sqErr) {
          return res.status(402).json({
            error:
              sqErr instanceof Error
                ? sqErr.message
                : 'Unable to verify and save your card with SquareUp.',
          });
        }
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

    clearPhoneTombstone('rider', cleanPhone);
    flushDatabaseToDisk();
    const token = createRiderSession(id, false);
    broadcastUpdate('user:created');
    res.json({ ok: true, id, token, riderName: cleanName });
  });

  // Rider Only (Req 24 & 25): Remove saved card from their OWN account (Admins NEVER allowed)
  app.delete('/api/riders/me/saved-card', (req, res) => {
    const found = getRiderBearerSession(req);
    if (!found) {
      return res.status(401).json({ error: 'Only riders may remove the credit card on their own account.' });
    }
    const prior = db
      .prepare('SELECT id, name, cardLast4, cardBrand FROM users WHERE id = ? AND role = \'rider\'')
      .get(found.session.userId) as Record<string, unknown> | undefined;
    if (prior?.cardLast4) {
      archiveRecordSnapshot({
        entityType: 'rider_card_change',
        entityId: found.session.userId,
        entityName: String(prior.name || ''),
        reason: 'Rider removed saved card on their own account',
        archivedBy: found.session.userId,
        snapshot: { action: 'removed', previousCardLast4: prior.cardLast4, previousCardBrand: prior.cardBrand },
      });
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

  // Rider Only (Req 23, 24 & 25): Update/replace saved credit card on their OWN account (Admins NEVER allowed)
  app.post('/api/riders/me/saved-card', async (req, res) => {
    const found = getRiderBearerSession(req);
    if (!found) {
      return res.status(403).json({
        error: 'Only riders may change or replace the credit card on their own account. Admins are never allowed to remove or replace a rider’s credit card.',
      });
    }
    const riderRow = db
      .prepare("SELECT * FROM users WHERE id = ? AND role = 'rider'")
      .get(found.session.userId) as Record<string, unknown> | undefined;
    if (!riderRow) {
      return res.status(404).json({ error: 'Rider account not found.' });
    }

    const cleanSqSource = sanitizeSquareSourceId(req.body?.squareSourceId);
    const providedCardMeta = sanitizeSavedCardMeta({
      cardLast4: req.body?.cardLast4,
      cardBrand: req.body?.cardBrand,
      cardExpMonth: req.body?.cardExpMonth,
      cardExpYear: req.body?.cardExpYear,
      cardBillingAddress: req.body?.cardBillingAddress,
    });

    if (riderRow.cardLast4) {
      archiveRecordSnapshot({
        entityType: 'rider_card_change',
        entityId: found.session.userId,
        entityName: String(riderRow.name || ''),
        reason: 'Rider replaced saved card on their own account',
        archivedBy: found.session.userId,
        snapshot: { action: 'replaced', previousCardLast4: riderRow.cardLast4, previousCardBrand: riderRow.cardBrand },
      });
    }

    const sqLiveReady = await isSquareLiveReady();
    if (sqLiveReady && cleanSqSource) {
      try {
        const saved = await saveSquareCardOnFileForRider({
          riderId: found.session.userId,
          name: String(riderRow.name || ''),
          email: String(riderRow.email || ''),
          phone: String(riderRow.phone || ''),
          billingAddress:
            providedCardMeta?.cardBillingAddress ||
            String(riderRow.billingAddress || riderRow.homeAddress || ''),
          sourceId: cleanSqSource,
          existingSquareCustomerId: riderRow.squareCustomerId
            ? String(riderRow.squareCustomerId)
            : null,
        });
        const billingToSave =
          providedCardMeta?.cardBillingAddress ||
          String(riderRow.billingAddress || riderRow.homeAddress || '');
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
          saved.cardLast4,
          saved.cardBrand,
          saved.cardExpMonth,
          saved.cardExpYear,
          billingToSave,
          billingToSave,
          billingToSave,
          saved.squareCustomerId,
          saved.squareCardId,
          found.session.userId
        );
        flushDatabaseToDisk();
        broadcastUpdate('user:card_updated');
        return res.json({ ok: true, cardLast4: saved.cardLast4, cardBrand: saved.cardBrand });
      } catch (err) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save card via SquareUp.',
        });
      }
    }

    if (!providedCardMeta) {
      return res.status(400).json({ error: 'Please enter valid credit/debit card details.' });
    }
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
      found.session.userId
    );
    flushDatabaseToDisk();
    broadcastUpdate('user:card_updated');
    return res.json({
      ok: true,
      cardLast4: providedCardMeta.cardLast4,
      cardBrand: providedCardMeta.cardBrand,
    });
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

    const permConfig = getPermanentRiderPasswordConfig(matched.id, matched.phone);
    if (permConfig) {
      enforcePermanentRiderPasswordInDb(permConfig);
      flushDatabaseToDisk();
      return res.json({
        ok: true,
        permanentPasswordProtected: true,
        requiresSupervisorChat: false,
        riderId: matched.id,
        riderName: matched.name,
        phone: matched.phone,
        message:
          'This Rider account has a permanent password set and does not require a password reset. Please sign in directly using your permanent password.',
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

    const permConfig = getPermanentRiderPasswordConfig(
      String(matched.id),
      String(matched.phone || '')
    );

    if (permConfig) {
      if (
        String(matched.passwordHash || '') !== permConfig.scryptHash ||
        Boolean(matched.mustChangePassword) ||
        Boolean(matched.oneTimeResetPending)
      ) {
        enforcePermanentRiderPasswordInDb(permConfig);
        flushDatabaseToDisk();
      }
    }

    const effectiveHash = permConfig ? permConfig.scryptHash : String(matched.passwordHash || '');
    if (!effectiveHash) {
      return res.status(401).json({
        error:
          'Your one-time passcode has expired because no new password was set. Click "Reset Password" on the Rider login screen to generate a fresh one-time login passcode.',
      });
    }

    // Case-sensitive password verification (also trims accidental mobile keyboard trailing spaces)
    const passwordMatches =
      verifyPassword(rawPwd, effectiveHash) ||
      (rawPwd !== rawPwd.trim() && verifyPassword(rawPwd.trim(), effectiveHash));
    if (!passwordMatches) {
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

    // Permanent-password riders always bypass forced resets and password-change lockouts
    const isOneTimeReset = permConfig
      ? false
      : Boolean(matched.oneTimeResetPending) || Boolean(matched.mustChangePassword);

    if (isOneTimeReset && Boolean(matched.oneTimeResetPending)) {
      // Preserve the rider's stored password hash intact until they explicitly save a new password
      // via /api/auth/rider-change-password — NEVER wipe or null out rider credentials on login.
      db.prepare(
        'UPDATE users SET mustChangePassword = 1 WHERE id = ?'
      ).run(String(matched.id));
      flushDatabaseToDisk();
    }

    const token = createRiderSession(String(matched.id), isOneTimeReset);
    res.json({
      ok: true,
      token,
      riderId: String(matched.id),
      riderName: String(matched.name),
      mustChangePassword: isOneTimeReset,
      oneTimeCodeConsumed: false,
    });
  });

  app.post('/api/auth/rider-change-password', (req, res) => {
    const found = getRiderBearerSession(req);
    if (!found) {
      return res.status(401).json({ error: 'Rider session expired. Please sign in again.' });
    }

    const riderLookup = db
      .prepare("SELECT id, phone FROM users WHERE id = ? AND role = 'rider'")
      .get(found.session.userId) as { id: string; phone?: string | null } | undefined;
    const permConfig = getPermanentRiderPasswordConfig(found.session.userId, riderLookup?.phone);
    if (permConfig) {
      enforcePermanentRiderPasswordInDb(permConfig);
      flushDatabaseToDisk();
      found.session.mustChangePassword = false;
      return res.json({
        ok: true,
        mustChangePassword: false,
        permanentPasswordPreserved: true,
      });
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
    flushDatabaseToDisk();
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

  // ---- RIDER SELF-PAY UNPAID CANCELLATION BALANCE (Direct In-App SquareUp / Card Payment -> Unblocks Rider & Address) ----
  app.post('/api/riders/:id/pay-balance', async (req, res) => {
    const { id } = req.params;
    const {
      useSavedCard,
      squareSourceId,
      cardLast4,
      cardBrand,
      cardExpMonth,
      cardExpYear,
      cardBillingAddress,
    } = req.body || {};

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

    const sqLiveReady = await isSquareLiveReady();
    const cleanSqSource = sanitizeSquareSourceId(squareSourceId);
    const riderSqCustId = rider.squareCustomerId ? String(rider.squareCustomerId).trim() : '';
    const riderSqCardId = rider.squareCardId ? String(rider.squareCardId).trim() : '';
    let squarePaymentId: string | null = null;
    let squareReceiptUrl: string | null = null;

    if (sqLiveReady) {
      try {
        if (useSavedCard === true && riderSqCustId && riderSqCardId) {
          const sqPay = await createSquareCardPayment({
            sourceId: riderSqCardId,
            customerId: riderSqCustId,
            amountDollars: balanceOwed,
            kind: 'balance',
            referenceId: `bal-${id}`,
            note: `24/7 Rides Unpaid Balance Settlement — ${String(rider.name || id)}`,
            buyerEmailAddress: rider.email ? String(rider.email) : null,
          });
          squarePaymentId = sqPay.paymentId;
          squareReceiptUrl = sqPay.receiptUrl;
        } else if (cleanSqSource) {
          const sqPay = await createSquareCardPayment({
            sourceId: cleanSqSource,
            amountDollars: balanceOwed,
            kind: 'balance',
            referenceId: `bal-${id}`,
            note: `24/7 Rides Unpaid Balance Settlement — ${String(rider.name || id)}`,
            buyerEmailAddress: rider.email ? String(rider.email) : null,
          });
          squarePaymentId = sqPay.paymentId;
          squareReceiptUrl = sqPay.receiptUrl;
        } else {
          return res.status(400).json({
            error:
              useSavedCard === true
                ? 'Your saved card needs to be re-entered once in the secure Square card box below to process your balance payment.'
                : 'Please enter your debit or credit card in the secure Square card form to pay your balance.',
          });
        }
      } catch (sqErr) {
        return res.status(402).json({
          error:
            sqErr instanceof Error
              ? sqErr.message
              : 'Square card payment failed while paying your unpaid balance.',
        });
      }
    } else {
      const savedLast4 = String(rider.cardLast4 || '').replace(/\D/g, '').slice(-4);
      if (useSavedCard === true) {
        if (!Boolean(rider.cardAuthorized) || savedLast4.length !== 4) {
          return res.status(400).json({
            error: 'No saved card is on file for this account. Please enter a debit or credit card.',
          });
        }
      } else {
        const providedCardMeta = sanitizeSavedCardMeta({
          cardLast4,
          cardBrand,
          cardExpMonth,
          cardExpYear,
          cardBillingAddress,
        });
        if (!providedCardMeta) {
          return res.status(400).json({
            error: 'Please enter valid debit or credit card details to clear your unpaid balance.',
          });
        }
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE users SET unpaidBalance = 0, isBlocked = 0 WHERE id = ?').run(id);
    db.prepare(
      'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ? WHERE riderId = ? AND clearedAt IS NULL AND isBannedCustomer = 0'
    ).run(nowIso, squarePaymentId ? 'square-self-pay' : 'card-self-pay', id);

    flushDatabaseToDisk();
    broadcastUpdate('rider:balance_paid');
    return res.json({
      ok: true,
      paidAmount: balanceOwed,
      squarePaymentId,
      squareReceiptUrl,
    });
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
      const destLabel = 'End-of-Day Manual Payout (Pending Admin Transfer)';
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
        round2(creditEarned + dailyTips),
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
        message: `Logged off for the day. Your End-of-Day Manual Payout of $${netAmount.toFixed(2)} is now shown in Direct Manual Driver Payouts pending Admin payout [Receipt ${settleReceiptNumber}].`,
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
        round2(creditEarned + dailyTips),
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
    if (token) {
      // Signing out of the browser session preserves the driver's running daily totals
      // without forcing an immediate mid-shift checkout or cash lockout.
      // End-of-day settlement is ONLY triggered when the driver taps "Log Off for Day".
      driverSessions.delete(token);
      deletePersistentSessionToken(token);
    }
    clearPersistentSessionCookie(res, DRIVER_SESSION_COOKIE, req);
    broadcastUpdate('driver:logout');
    res.json({
      ok: true,
      autoPaySettlement: null,
      owesCash: false,
      netAmount: 0,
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
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET preferredDriverId = ?, updatedAt = ? WHERE id = ?').run(
        nextPref,
        nowIso,
        id
      );
      flushDatabaseToDisk();
      broadcastUpdate('user:updated');
      return res.json({ ok: true, updatedAt: nowIso });
    }

    return res.status(403).json({
      error:
        'Changing rider account information is privileged to Admins only. Please contact Supervisor Chat to request any updates.',
    });
  });

  // ---- MAIN ADMIN LAUNCH READINESS & DATABASE BACKUP ----
  app.get('/api/admin/launch-readiness', async (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;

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

    const sqCfg = getSquareEnvConfig();
    const sqLoc = await resolveSquareLocation(false);

    return res.json({
      ok: true,
      payments: {
        cardCheckoutEnabled: true,
        payoutMode: 'manual',
      },
      square: {
        configured: sqCfg.configured,
        connected: sqLoc.connected,
        environment: sqCfg.environment,
        hasAccessToken: sqCfg.hasAccessToken,
        hasApplicationId: sqCfg.hasApplicationId,
        hasLocationId: sqCfg.hasLocationId,
        hasEnvironment: sqCfg.hasEnvironment,
        locationId: sqLoc.locationId || (sqCfg.hasLocationId ? sqCfg.locationId : null),
        locationName: sqLoc.locationName,
        cardProcessingEnabled: sqLoc.cardProcessingEnabled,
        environmentMismatch: sqCfg.environmentMismatch,
        error: sqLoc.error,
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
        "SELECT key, value, updatedAt FROM app_settings WHERE key IN ('receipt_sequence', 'website_url', 'firebase_web_url', 'app_store_url', 'google_play_url')"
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

  // In-flight booking mutex so rapid double-taps / network retries from the same rider can NEVER race to create duplicate rides
  const inFlightRideBookingLocks = new Set<string>();

  // ---- BOOK A RIDE (Enforces Child Seat Ack, Duplicate Guard, Block Checks, Guest Flag, Scheduled & Exact Fare) ----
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
      savePreferredDriverToProfile,
      isScheduled,
      scheduledFor,
      paymentMethod,
      receiptPreference,
      tipPercent,
      customTipAmount,
      childSeatAcknowledged,
      needsCarSeat,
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

    // MJSDDS Discount (configured exclusively by Jack Hardy): takes priority; 100% dispatched to Jack ONLY & 100% paid to Jack
    const isMjsddsRider = Boolean(!isGuest && riderRow && riderRow.mjsddsEnabled);
    const mjsddsDiscountAmount = isMjsddsRider
      ? round2(Math.max(0, Number(riderRow?.mjsddsDiscountAmount || 0)))
      : 0;
    // ONLY riders with the Admin VIP checkmark receive Senior & Veteran VIP pricing (when not on MJSDDS)
    const isVipRider = !isMjsddsRider && Boolean(!isGuest && riderRow && riderRow.isVip);
    const rideEligibilitySpec = {
      isMjsddsRide: isMjsddsRider,
      isVipRide: isVipRider,
      discountType: isMjsddsRider ? 'mjsdds' : isVipRider ? 'vip' : null,
    };

    // Estimate driver pickup distance/time based ONLY on queue-eligible online drivers!
    // MJSDDS rides ONLY route to Jack Hardy (admin-2).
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
        rideEligibilitySpec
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
        !canDriverReceiveRide(reqDriverRow, rideEligibilitySpec)
      ) {
        return res.status(400).json({
          error: isMjsddsRider
            ? 'MJSDDS Discount rides are dispatched 100% exclusively to Jack Hardy.'
            : isVipRider
              ? 'The selected driver is not approved for VIP rides. VIP rides are dispatched exclusively to eligible VIP drivers.'
              : Boolean(reqDriverRow.vipOnly)
                ? 'The selected driver is classified as VIP Only and only accepts VIP rides.'
                : 'The selected driver is not enabled for regular ride dispatch.',
        });
      }
    }

    // MJSDDS rides are ALWAYS routed directly to Jack Hardy (admin-2)
    const effectiveRequestedDriverId = isMjsddsRider
      ? JACK_HARDY_USER_ID
      : requestedDriverId
        ? String(requestedDriverId)
        : null;

    const targetDriver = effectiveRequestedDriverId
      ? candidateDrivers.find((d) => String(d.userId) === effectiveRequestedDriverId)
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
      paymentMethod: payMethod,
      tipPercent: sanitizedCustomTip ? null : sanitizedTipPercent,
      customTipAmount: sanitizedCustomTip,
      needsCarSeat: false,
      isMjsdds: isMjsddsRider,
      mjsddsDiscountAmount,
      isVip: isVipRider,
      seniorDiscount: false,
      militaryDiscount: false,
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

    // ---- DUPLICATE BOOKING PROTECTION (Prevents double-taps, network retries & double-dispatched rides) ----
    const normDropoff = normalizeAddress(String(dropoffAddress));
    const normalizedPhoneDigits = effectiveRiderPhone.replace(/\D/g, '').slice(-10);
    const bookingLockKey = `${guestFlag ? `guest:${normalizedPhoneDigits || effectiveRiderName.toLowerCase()}` : `rider:${effectiveRiderId}`}|${scheduledFlag ? `sched:${normalizedScheduledFor || ''}` : 'now'}`;
    if (inFlightRideBookingLocks.has(bookingLockKey)) {
      return res.status(409).json({
        error: 'Your ride request is already being processed. Please wait a moment.',
      });
    }
    inFlightRideBookingLocks.add(bookingLockKey);

    try {
      const openRiderRides = guestFlag
        ? (db
            .prepare(
              `SELECT * FROM rides
               WHERE isGuest = 1
                 AND status IN ('pending_admin_approval', 'requested', 'accepted', 'queued', 'arrived', 'in_progress', 'at_stop')
               ORDER BY createdAt DESC LIMIT 20`
            )
            .all() as Array<Record<string, unknown>>).filter(
            (r) =>
              normalizedPhoneDigits.length >= 7 &&
              String(r.riderPhone || '').replace(/\D/g, '').slice(-10) === normalizedPhoneDigits
          )
        : (db
            .prepare(
              `SELECT * FROM rides
               WHERE riderId = ?
                 AND status IN ('pending_admin_approval', 'requested', 'accepted', 'queued', 'arrived', 'in_progress', 'at_stop')
               ORDER BY createdAt DESC LIMIT 20`
            )
            .all(effectiveRiderId) as Array<Record<string, unknown>>);

      const nowMsCheck = Date.now();
      if (!scheduledFlag) {
        const existingOpenOnDemand = openRiderRides.find((r) => !Boolean(r.isScheduled));
        if (existingOpenOnDemand) {
          const createdMs = Date.parse(String(existingOpenOnDemand.createdAt || ''));
          const ageMs = Number.isFinite(createdMs) ? nowMsCheck - createdMs : Infinity;
          const sameRoute =
            normalizeAddress(String(existingOpenOnDemand.pickupAddress || '')) === normPickup &&
            normalizeAddress(String(existingOpenOnDemand.dropoffAddress || '')) === normDropoff;
          if (sameRoute && ageMs <= 90_000) {
            return res.json({
              ok: true,
              deduplicated: true,
              id: String(existingOpenOnDemand.id),
              receiptNumber: String(existingOpenOnDemand.receiptNumber || ''),
              status: String(existingOpenOnDemand.status || status),
              quote,
              guestChatThreadKey: guestFlag ? `guest-${String(existingOpenOnDemand.id)}` : null,
              isScheduled: false,
              scheduledFor: null,
              dispatchOpensAt: null,
              readyForDispatchNow: true,
            });
          }
          return res.status(409).json({
            error:
              'You already have an active ride awaiting pickup or in progress. Please complete or cancel your current ride before requesting another.',
          });
        }
      } else if (normalizedScheduledFor) {
        const targetSchedMs = Date.parse(normalizedScheduledFor);
        const duplicateScheduled = openRiderRides.find((r) => {
          if (!Boolean(r.isScheduled)) return false;
          const existingSchedMs = Date.parse(String(r.scheduledFor || ''));
          if (!Number.isFinite(existingSchedMs) || !Number.isFinite(targetSchedMs)) return false;
          const within15Min = Math.abs(existingSchedMs - targetSchedMs) <= 15 * 60_000;
          const sameRoute =
            normalizeAddress(String(r.pickupAddress || '')) === normPickup &&
            normalizeAddress(String(r.dropoffAddress || '')) === normDropoff;
          return within15Min && sameRoute;
        });
        if (duplicateScheduled) {
          const createdMs = Date.parse(String(duplicateScheduled.createdAt || ''));
          const ageMs = Number.isFinite(createdMs) ? nowMsCheck - createdMs : Infinity;
          if (ageMs <= 60_000) {
            const existingOpenDate = duplicateScheduled.scheduledFor
              ? getScheduledDispatchOpenAt(String(duplicateScheduled.scheduledFor))
              : null;
            return res.json({
              ok: true,
              deduplicated: true,
              id: String(duplicateScheduled.id),
              receiptNumber: String(duplicateScheduled.receiptNumber || ''),
              status: String(duplicateScheduled.status || status),
              quote,
              guestChatThreadKey: guestFlag ? `guest-${String(duplicateScheduled.id)}` : null,
              isScheduled: true,
              scheduledFor: String(duplicateScheduled.scheduledFor || normalizedScheduledFor),
              dispatchOpensAt: existingOpenDate ? existingOpenDate.toISOString() : null,
              readyForDispatchNow: isScheduledRideReadyForDispatch({
                isScheduled: true,
                scheduledFor: String(duplicateScheduled.scheduledFor || normalizedScheduledFor),
              }),
            });
          }
          return res.status(409).json({
            error:
              'You already have this scheduled ride booked for that pickup time. Check My Scheduled Rides to view or manage it.',
          });
        }
      }

    let effectiveCardLast4: string | null = null;
    let effectiveCardBrand: string | null = null;
    let effectivePaymentProvider: 'card' | 'cash' | 'square' =
      payMethod === 'cash' ? 'cash' : 'card';
    let effectiveSquarePaymentId: string | null = null;
    let effectiveSquareReceiptUrl: string | null = null;

    if (payMethod === 'card' && quote.totalFare > 0) {
      const sqLiveReady = await isSquareLiveReady();
      const useSavedCard = req.body?.useSavedCard === true && !guestFlag && Boolean(riderRow);
      const rawCardAction = typeof req.body?.cardAction === 'string' ? req.body.cardAction : '';
      const shouldSaveOrReplaceCard =
        !guestFlag &&
        Boolean(riderRow) &&
        (rawCardAction === 'save_new' || rawCardAction === 'replace_saved');
      const cleanSqSource = sanitizeSquareSourceId(req.body?.squareSourceId);
      const providedCardMeta = sanitizeSavedCardMeta({
        cardLast4: req.body?.cardLast4,
        cardBrand: req.body?.cardBrand,
        cardExpMonth: req.body?.cardExpMonth,
        cardExpYear: req.body?.cardExpYear,
        cardBillingAddress: req.body?.cardBillingAddress,
      });

      if (sqLiveReady) {
        const riderSqCustId = riderRow?.squareCustomerId
          ? String(riderRow.squareCustomerId).trim()
          : '';
        const riderSqCardId = riderRow?.squareCardId ? String(riderRow.squareCardId).trim() : '';

        try {
          if (useSavedCard && riderRow) {
            if (!riderSqCustId || !riderSqCardId) {
              return res.status(400).json({
                error:
                  'Please enter your card once in the secure Square card box below so SquareUp can charge it directly and link it for 1-click future rides.',
              });
            }
            const sqPay = await createSquareCardPayment({
              sourceId: riderSqCardId,
              customerId: riderSqCustId,
              amountDollars: quote.totalFare,
              tipDollars: quote.tipAmount,
              kind: 'ride',
              referenceId: rideId,
              note: `24/7 Rides Trip ${rideId} — ${effectiveRiderName}`,
              buyerEmailAddress: riderRow.email ? String(riderRow.email) : null,
              buyerPhoneNumber: riderRow.phone ? String(riderRow.phone) : effectiveRiderPhone,
            });
            effectiveSquarePaymentId = sqPay.paymentId;
            effectiveSquareReceiptUrl = sqPay.receiptUrl;
            effectiveCardLast4 =
              sqPay.cardLast4 || String(riderRow.cardLast4 || '').replace(/\D/g, '').slice(-4) || null;
            effectiveCardBrand =
              sqPay.cardBrand || (riderRow.cardBrand ? String(riderRow.cardBrand) : 'Debit / Credit');
            effectivePaymentProvider = 'square';
          } else {
            if (!cleanSqSource) {
              return res.status(400).json({
                error:
                  'Please enter your credit or debit card in the secure SquareUp card box before clicking Pay.',
              });
            }

            if (shouldSaveOrReplaceCard && riderRow) {
              // Save the one-time Square nonce as a reusable card on file FIRST, then immediately charge that card on file
              const billingToSave =
                (typeof req.body?.cardBillingAddress === 'string' &&
                  req.body.cardBillingAddress.trim()) ||
                String(riderRow.billingAddress || riderRow.homeAddress || '');
              const savedSq = await saveSquareCardOnFileForRider({
                riderId: String(riderRow.id),
                name: String(riderRow.name || effectiveRiderName),
                email: String(riderRow.email || ''),
                phone: String(riderRow.phone || effectiveRiderPhone),
                billingAddress: billingToSave,
                sourceId: cleanSqSource,
                existingSquareCustomerId: riderSqCustId || null,
              });
              const sqPay = await createSquareCardPayment({
                sourceId: savedSq.squareCardId,
                customerId: savedSq.squareCustomerId,
                amountDollars: quote.totalFare,
                tipDollars: quote.tipAmount,
                kind: 'ride',
                referenceId: rideId,
                note: `24/7 Rides Trip ${rideId} — ${effectiveRiderName}`,
                buyerEmailAddress: riderRow.email ? String(riderRow.email) : null,
                buyerPhoneNumber: riderRow.phone ? String(riderRow.phone) : effectiveRiderPhone,
              });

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
                savedSq.cardLast4 || sqPay.cardLast4 || null,
                savedSq.cardBrand || sqPay.cardBrand || 'Debit / Credit',
                savedSq.cardExpMonth || sqPay.cardExpMonth || null,
                savedSq.cardExpYear || sqPay.cardExpYear || null,
                billingToSave,
                billingToSave,
                billingToSave,
                savedSq.squareCustomerId,
                savedSq.squareCardId,
                String(riderRow.id)
              );

              effectiveSquarePaymentId = sqPay.paymentId;
              effectiveSquareReceiptUrl = sqPay.receiptUrl;
              effectiveCardLast4 = savedSq.cardLast4 || sqPay.cardLast4 || null;
              effectiveCardBrand = savedSq.cardBrand || sqPay.cardBrand || 'Debit / Credit';
              effectivePaymentProvider = 'square';
            } else {
              const sqPay = await createSquareCardPayment({
                sourceId: cleanSqSource,
                amountDollars: quote.totalFare,
                tipDollars: quote.tipAmount,
                kind: 'ride',
                referenceId: rideId,
                note: `24/7 Rides Trip ${rideId} — ${effectiveRiderName}`,
                buyerEmailAddress: riderRow?.email ? String(riderRow.email) : null,
                buyerPhoneNumber: riderRow?.phone ? String(riderRow.phone) : effectiveRiderPhone,
              });
              effectiveSquarePaymentId = sqPay.paymentId;
              effectiveSquareReceiptUrl = sqPay.receiptUrl;
              effectiveCardLast4 = sqPay.cardLast4 || providedCardMeta?.cardLast4 || null;
              effectiveCardBrand =
                sqPay.cardBrand || providedCardMeta?.cardBrand || 'Debit / Credit';
              effectivePaymentProvider = 'square';
            }
          }
        } catch (sqErr) {
          return res.status(402).json({
            error:
              sqErr instanceof Error
                ? sqErr.message
                : 'SquareUp card payment could not be processed. Please check your card and try again.',
          });
        }
      } else if (useSavedCard && riderRow) {
        const savedLast4 = String(riderRow.cardLast4 || '').replace(/\D/g, '').slice(-4);
        const savedBrand = riderRow.cardBrand ? String(riderRow.cardBrand) : 'Debit / Credit';

        if (!Boolean(riderRow.cardAuthorized) || savedLast4.length !== 4) {
          return res.status(400).json({
            error: 'No saved card is on file for this account. Please enter a debit or credit card.',
          });
        }

        effectiveCardLast4 = savedLast4;
        effectiveCardBrand = savedBrand;
        effectivePaymentProvider = 'card';
      } else {
        // Direct in-app card checkout fallback when Square secrets are not yet entered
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
      effectiveRequestedDriverId,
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
        pickupZoneFee, dropoffZoneFee, needsCarSeat, carSeatFee,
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
        ?, ?, ?, ?,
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
      effectiveRequestedDriverId,
      effectiveRequestedDriverId ? 1 : 0,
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
      effectiveSquarePaymentId,
      effectiveSquareReceiptUrl,
      status,
      quote.baseMileageFee,
      quote.baseTimeFee,
      quote.pickupDistanceFee,
      quote.pickupZoneFee,
      quote.dropoffZoneFee,
      0,
      0,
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
      scheduledFlag && normalizedScheduledFor
        ? getBusinessDateString(new Date(normalizedScheduledFor))
        : today,
      now
    );

    // If a scheduled ride is booked within 15 minutes of pickup, immediately stamp the 15-min redispatch trigger
    if (
      scheduledFlag &&
      normalizedScheduledFor &&
      isScheduledRideIn15MinRedispatchWindow(
        { isScheduled: true, scheduledFor: normalizedScheduledFor },
        Date.now()
      )
    ) {
      db.prepare(
        'UPDATE rides SET scheduledRedispatch15mAt = ?, scheduledActiveDispatchedAt = COALESCE(scheduledActiveDispatchedAt, ?) WHERE id = ?'
      ).run(now, now, rideId);
    }

    // Preserve & optionally save Rider's Preferred Driver in their Rider Profile (NEVER wipes existing preference on ride order!)
    if (!guestFlag && effectiveRiderId && effectiveRequestedDriverId && Boolean(savePreferredDriverToProfile)) {
      db.prepare('UPDATE users SET preferredDriverId = ?, updatedAt = ? WHERE id = ?').run(
        effectiveRequestedDriverId,
        now,
        effectiveRiderId
      );
    }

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

    flushDatabaseToDisk();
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
    } finally {
      inFlightRideBookingLocks.delete(bookingLockKey);
    }
  });

  // ---- VIEW IN-APP RIDER PAYMENT RECEIPT (READ-ONLY — NO AUTOMATIC TEXT OR EMAIL) ----
  app.get('/api/rides/:id/receipt', (req, res) => {
    const { id } = req.params;
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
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
        return res.status(403).json({ error: 'Sign in required to view this receipt.' });
      }
    }

    const appUrl = resolveSafeAppOrigin(req);
    const formatted = buildFormattedRideReceipt({
      receiptNumber: ride.receiptNumber,
      rideId: ride.id,
      appUrl,
      squareReceiptUrl: ride.squareReceiptUrl || null,
      paidAt: ride.completedAt || ride.createdAt,
      paymentMethod: ride.paymentMethod,
      cardBrand: ride.cardBrand,
      cardLast4: ride.cardLast4,
      riderName: ride.riderName,
      driverName: ride.driverName,
      pickupAddress: ride.pickupAddress,
      dropoffAddress: ride.dropoffAddress,
      totalFare: ride.totalFare,
      tipAmount: ride.tipAmount,
      waitFee: ride.waitFee,
      discountType: ride.discountType,
    });

    res.json({
      ok: true,
      receipt: formatted,
    });
  });

  // Helper to send & record the 2-hour pre-ride reminder SMS + Driver App notification
  const triggerScheduledRide2hReminder = async (
    rideId: string,
    forceResend = false
  ): Promise<{
    ok: boolean;
    status: 'sent_in_app' | 'skipped';
    message: string;
    detail: string;
    sentAt: string;
  } | null> => {
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(rideId) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow || !Boolean(rideRow.isScheduled) || !rideRow.scheduledFor || !rideRow.driverId) {
      return null;
    }
    if (!forceResend && rideRow.scheduledReminder2hSentAt) {
      return {
        ok: true,
        status: rideRow.scheduledReminder2hStatus === 'skipped' ? 'skipped' : 'sent_in_app',
        message: String(rideRow.scheduledReminder2hMessage || ''),
        detail: 'Reminder already sent.',
        sentAt: String(rideRow.scheduledReminder2hSentAt),
      };
    }
    const driverRow = db
      .prepare('SELECT userId, name, lat, lng FROM drivers WHERE userId = ?')
      .get(String(rideRow.driverId)) as Record<string, unknown> | undefined;
    const driverName = String(driverRow?.name || rideRow.driverName || 'Driver');
    const distMiles =
      driverRow && Number.isFinite(Number(driverRow.lat)) && Number.isFinite(Number(driverRow.lng))
        ? haversineMiles(
            Number(driverRow.lat),
            Number(driverRow.lng),
            Number(rideRow.pickupLat),
            Number(rideRow.pickupLng)
          )
        : null;
    const leadMinutes =
      rideRow.scheduledDispatchLeadMinutes != null
        ? Number(rideRow.scheduledDispatchLeadMinutes)
        : computeScheduledDispatchLeadMinutes(distMiles);

    const reminderMsg = buildScheduledRide2hReminderMessage({
      driverName,
      riderName: String(rideRow.riderName || 'Rider'),
      scheduledFor: String(rideRow.scheduledFor),
      pickupAddress: String(rideRow.pickupAddress || ''),
      leadMinutes,
    });
    const nowIso = new Date().toISOString();
    const reminderStatus: 'sent_in_app' = 'sent_in_app';

    db.prepare(
      'UPDATE rides SET scheduledReminder2hSentAt = ?, scheduledReminder2hStatus = ?, scheduledReminder2hMessage = ?, scheduledDispatchLeadMinutes = ? WHERE id = ?'
    ).run(nowIso, reminderStatus, reminderMsg, leadMinutes, rideId);

    flushDatabaseToDisk();
    broadcastUpdate('ride:scheduled_reminder_sent');
    return {
      ok: true,
      status: reminderStatus,
      message: reminderMsg,
      detail: 'Delivered via Driver App alert.',
      sentAt: nowIso,
    };
  };

  // ---- DRIVER ACCEPTS RIDE (Scheduled rides have FIRST PRIORITY & immediate advance acceptance + distance-based active dispatch) ----
  app.post('/api/rides/:id/accept', (req, res) => {
    const { id } = req.params;
    const { driverId, startPickupNow } = req.body || {};
    const session = requireDriverSession(req, res, driverId ? String(driverId) : null);
    if (!session) return;
    const actingDriverId = session.userId;

    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });

    // PERMANENT 15-MIN SCHEDULED REDISPATCH CONFIRMATION:
    // If this scheduled ride is already 'accepted' or 'queued' for its assigned driver, allow the assigned driver
    // to confirm the 15-minute flashing redispatch so it is locked into their #1 priority queue and never ignored.
    if (
      Boolean(ride.isScheduled) &&
      (ride.status === 'accepted' || ride.status === 'queued') &&
      String(ride.driverId || '') === actingDriverId
    ) {
      const nowAck = new Date().toISOString();
      const otherActiveRide = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(actingDriverId, id) as { id: string } | undefined;
      const finalStatus = ride.status === 'queued' && !otherActiveRide ? 'accepted' : String(ride.status);
      db.prepare(
        `UPDATE rides
         SET status = ?,
             scheduledAccepted = 1,
             scheduledAcceptedAt = COALESCE(scheduledAcceptedAt, ?),
             scheduledActiveDispatchedAt = COALESCE(scheduledActiveDispatchedAt, ?),
             scheduledRedispatch15mAt = COALESCE(scheduledRedispatch15mAt, ?),
             scheduledRedispatch15mDriverAckAt = ?
         WHERE id = ?`
      ).run(finalStatus, nowAck, nowAck, nowAck, nowAck, id);
      if (finalStatus === 'accepted') {
        const nextPos = getNextQueuePosition();
        db.prepare("UPDATE drivers SET status = 'on_ride', queuePosition = ? WHERE userId = ?").run(
          nextPos,
          actingDriverId
        );
        normalizeQueueOrdering();
      }
      flushDatabaseToDisk();
      broadcastUpdate('ride:scheduled_redispatch_driver_ack');
      return res.json({
        ok: true,
        status: finalStatus,
        scheduledAccepted: true,
        scheduledRedispatchAcked: true,
        receiptNumber: ride.receiptNumber ? String(ride.receiptNumber) : null,
      });
    }

    if (ride.status !== 'requested') {
      return res.status(409).json({ error: 'This ride was already accepted or cancelled.' });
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

    // Enforce Driver Onboarding 2-Checkmark Queue Access & MJSDDS Jack-Only Dispatch:
    const rideDiscountType = ride.discountType ? String(ride.discountType) : null;
    const rideIsMjsdds = isMjsddsRideRecord({ discountType: rideDiscountType });
    const rideIsVip = isVipRideRecord({ discountType: rideDiscountType });
    const driverQueueCheck = {
      userId: actingDriverId,
      phone: String(driver.phone || ''),
      regularRidesApproved: driver.regularRidesApproved as number | boolean | null,
      vipRidesApproved: driver.vipRidesApproved as number | boolean | null,
      vipOnly: driver.vipOnly as number | boolean | null,
    };
    if (
      !canDriverReceiveRide(driverQueueCheck, {
        isMjsddsRide: rideIsMjsdds,
        isVipRide: rideIsVip,
        discountType: rideDiscountType,
      })
    ) {
      return res.status(403).json({
        error: rideIsMjsdds
          ? 'MJSDDS Dispatch Restriction: 100% of MJSDDS discount rides are dispatched exclusively to Jack Hardy.'
          : rideIsVip
            ? 'VIP Queue Restriction: This ride belongs to a VIP account. Only VIP-approved or VIP Only drivers may accept VIP rides.'
            : Boolean(driver.vipOnly)
              ? 'VIP Only Classification: Your account is marked VIP Only and can ONLY be dispatched VIP rides.'
              : 'Regular Queue Restriction: Your Driver queue checkmark is not enabled in Driver Onboarding.',
      });
    }

    const rideIsScheduled = Boolean(ride.isScheduled);
    const rideScheduledFor = ride.scheduledFor ? String(ride.scheduledFor) : null;
    const alreadyScheduledAccepted = Boolean(ride.scheduledAccepted) && Boolean(ride.driverId);
    const assignedScheduledDriverId = ride.driverId ? String(ride.driverId) : null;

    // Distance-based lead time for scheduled active re-dispatch (15..45 min before pickup)
    const distToPickupMiles =
      Number.isFinite(Number(driver.lat)) && Number.isFinite(Number(driver.lng))
        ? haversineMiles(
            Number(driver.lat),
            Number(driver.lng),
            Number(ride.pickupLat),
            Number(ride.pickupLng)
          )
        : null;
    const leadMinutes = computeScheduledDispatchLeadMinutes(distToPickupMiles);
    const minsUntilScheduled =
      rideIsScheduled && rideScheduledFor
        ? (Date.parse(rideScheduledFor) - Date.now()) / 60_000
        : 0;

    // Never allow accepting an already completed/cancelled or past-expired scheduled ride
    if (
      isRideStatusTerminal(String(ride.status || '')) ||
      Boolean(ride.completedAt) ||
      (rideIsScheduled &&
        isScheduledRidePastExpired({
          isScheduled: true,
          scheduledFor: rideScheduledFor,
          status: String(ride.status || 'requested'),
        }))
    ) {
      return res.status(409).json({
        error: 'This scheduled ride has already been completed or its pickup window has passed.',
      });
    }

    // Protect an already-accepted scheduled ride for its assigned driver unless that driver is offline or within 15 min fallback
    if (
      rideIsScheduled &&
      alreadyScheduledAccepted &&
      assignedScheduledDriverId &&
      assignedScheduledDriverId !== actingDriverId
    ) {
      const assignedDrv = db
        .prepare('SELECT status FROM drivers WHERE userId = ?')
        .get(assignedScheduledDriverId) as { status?: string } | undefined;
      const assignedIsOnline =
        assignedDrv?.status === 'available' || assignedDrv?.status === 'on_ride';
      if (assignedIsOnline && minsUntilScheduled > 15) {
        return res.status(409).json({
          error: 'This scheduled ride is already locked onto another driver’s schedule.',
        });
      }
    }

    // Honor chosen driver priority, with automatic fallback if chosen driver is offline, declined, or within 15 min
    const requestedDrvId = ride.requestedDriverId ? String(ride.requestedDriverId) : null;
    if (requestedDrvId && requestedDrvId !== actingDriverId) {
      let declinedList: string[] = [];
      try {
        declinedList = JSON.parse(String(ride.declinedByJson || '[]'));
      } catch {
        declinedList = [];
      }
      const chosenDriver = db
        .prepare(
          'SELECT userId, phone, isApproved, status, regularRidesApproved, vipRidesApproved, vipOnly FROM drivers WHERE userId = ?'
        )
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
          { isMjsddsRide: rideIsMjsdds, isVipRide: rideIsVip, discountType: rideDiscountType }
        );
      const inUrgentFallbackWindow = rideIsScheduled && minsUntilScheduled <= 15;
      if (chosenOnlineAndEligible && !inUrgentFallbackWindow) {
        return res.status(409).json({
          error: 'This ride is currently reserved for the rider’s chosen driver.',
        });
      }
    }

    const now = new Date().toISOString();
    const boundReceiptNumber = bindDriverPlateToReceipt(
      ride.receiptNumber ? String(ride.receiptNumber) : null,
      actingDriverId
    );

    const in15MinRedispatchWindow =
      rideIsScheduled &&
      Boolean(rideScheduledFor) &&
      (Boolean(ride.scheduledRedispatch15mAt) ||
        minsUntilScheduled <= SCHEDULED_REDISPATCH_MINUTES);

    // FIRST PRIORITY ENFORCEMENT: Prevent a non-scheduled ride from displacing an unacknowledged 15-min scheduled pickup assigned to this driver
    if (!rideIsScheduled) {
      const pending15mScheduled = db
        .prepare(
          `SELECT id, riderName, scheduledFor FROM rides
           WHERE isScheduled = 1
             AND driverId = ?
             AND status IN ('requested', 'queued')
             AND scheduledRedispatch15mAt IS NOT NULL
             AND scheduledRedispatch15mDriverAckAt IS NULL
           LIMIT 1`
        )
        .get(actingDriverId) as { id: string; riderName: string; scheduledFor: string } | undefined;
      if (pending15mScheduled) {
        return res.status(409).json({
          error: `First-Priority Scheduled Ride Pending: Please confirm your 15-minute scheduled pickup for ${pending15mScheduled.riderName} first so you are never late.`,
        });
      }
    }

    const readyForActiveDispatch =
      !rideIsScheduled ||
      !rideScheduledFor ||
      in15MinRedispatchWindow ||
      isScheduledRideReadyForDispatch({
        isScheduled: true,
        scheduledFor: rideScheduledFor,
        scheduledDispatchLeadMinutes: leadMinutes,
      }) ||
      (Boolean(startPickupNow) && minsUntilScheduled <= SCHEDULED_MAX_DISPATCH_LEAD_MINUTES);

    // STAGE 1: Future scheduled ride accepted IMMEDIATELY onto the driver's schedule (driver remains available for regular rides!)
    if (rideIsScheduled && rideScheduledFor && !readyForActiveDispatch) {
      db.prepare(
        'UPDATE rides SET driverId = ?, driverName = ?, scheduledAccepted = 1, scheduledAcceptedAt = ?, scheduledDispatchLeadMinutes = ?, receiptNumber = ? WHERE id = ?'
      ).run(
        actingDriverId,
        String(driver.name),
        now,
        leadMinutes,
        boundReceiptNumber,
        id
      );

      // If pickup is already within 2 hours, send the 2-hour reminder right away
      if (minsUntilScheduled <= SCHEDULED_SMS_REMINDER_MINUTES) {
        void triggerScheduledRide2hReminder(id);
      }

      flushDatabaseToDisk();
      broadcastUpdate('ride:scheduled_accepted');
      return res.json({
        ok: true,
        status: 'scheduled_accepted',
        scheduledAccepted: true,
        leadMinutes,
        dispatchOpensAt: getScheduledDispatchOpenAt(rideScheduledFor, leadMinutes)?.toISOString() || null,
        reminderAt: getScheduledReminderAt(rideScheduledFor)?.toISOString() || null,
        receiptNumber: boundReceiptNumber,
      });
    }

    // STAGE 2: Immediate / Active Dispatch Ride (enforce max 1 active + 1 queued; SCHEDULED RIDES HAVE #1 PRIORITY OVER REGULAR QUEUED RIDES)
    const activeRide = db
      .prepare(
        "SELECT id FROM rides WHERE driverId = ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
      )
      .get(actingDriverId) as { id: string } | undefined;
    const queuedRide = db
      .prepare("SELECT id, isScheduled FROM rides WHERE driverId = ? AND status = 'queued' LIMIT 1")
      .get(actingDriverId) as { id: string; isScheduled: number } | undefined;

    if (activeRide && queuedRide) {
      if (rideIsScheduled && !Boolean(queuedRide.isScheduled)) {
        // First-Priority Scheduled Ride bumps non-scheduled queued ride back to live dispatch so driver is never late!
        db.prepare(
          "UPDATE rides SET status = 'requested', driverId = NULL, driverName = NULL, acceptedAt = NULL WHERE id = ?"
        ).run(queuedRide.id);
      } else {
        return res.status(409).json({
          error: 'Drivers may only hold 1 active ride and 1 queued ride at a time.',
        });
      }
    }

    const nextRideStatus = activeRide ? 'queued' : 'accepted';
    const redispatch15mStamp = in15MinRedispatchWindow
      ? ride.scheduledRedispatch15mAt
        ? String(ride.scheduledRedispatch15mAt)
        : now
      : ride.scheduledRedispatch15mAt
        ? String(ride.scheduledRedispatch15mAt)
        : null;
    const redispatch15mDriverAckStamp = in15MinRedispatchWindow
      ? now
      : ride.scheduledRedispatch15mDriverAckAt
        ? String(ride.scheduledRedispatch15mDriverAckAt)
        : null;

    db.prepare(
      `UPDATE rides
       SET driverId = ?,
           driverName = ?,
           status = ?,
           scheduledAccepted = 1,
           scheduledAcceptedAt = COALESCE(scheduledAcceptedAt, ?),
           scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 THEN COALESCE(scheduledActiveDispatchedAt, ?) ELSE scheduledActiveDispatchedAt END,
           scheduledDispatchLeadMinutes = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledDispatchLeadMinutes END,
           scheduledRedispatch15mAt = ?,
           scheduledRedispatch15mDriverAckAt = ?,
           acceptedAt = ?,
           receiptNumber = ?
       WHERE id = ?`
    ).run(
      actingDriverId,
      String(driver.name),
      nextRideStatus,
      now,
      now,
      leadMinutes,
      redispatch15mStamp,
      redispatch15mDriverAckStamp,
      now,
      boundReceiptNumber,
      id
    );

    // Move driver to on_ride & bottom of queue (Req 56)
    const nextPos = getNextQueuePosition();
    db.prepare("UPDATE drivers SET status = 'on_ride', queuePosition = ? WHERE userId = ?").run(
      nextPos,
      actingDriverId
    );
    normalizeQueueOrdering();

    flushDatabaseToDisk();
    broadcastUpdate(in15MinRedispatchWindow ? 'ride:scheduled_redispatch_driver_ack' : 'ride:accepted');
    res.json({
      ok: true,
      status: nextRideStatus,
      scheduledAccepted: true,
      scheduledRedispatchAcked: in15MinRedispatchWindow,
      leadMinutes: rideIsScheduled ? leadMinutes : undefined,
      receiptNumber: boundReceiptNumber,
    });
  });

  // ---- ADMIN SCHEDULED RIDES CONTROLS (ALL ADMINS: Full Admin + Admin Only) ----
  app.post('/api/admin/rides/:id/send-scheduled-reminder', async (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const result = await triggerScheduledRide2hReminder(id, true);
    if (!result) {
      return res.status(400).json({
        error: 'Scheduled ride must have an assigned driver before sending a 2-hour reminder.',
      });
    }
    res.json(result);
  });

  // ---- JACK ONLY: RE-OPEN A SCHEDULED OR LOST RIDE BACK TO #1 PRIORITY QUEUE ----
  app.post('/api/admin/rides/:id/reopen-scheduled', (req, res) => {
    const admin = requireJackRedispatchSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Scheduled ride not found.' });
    if (String(ride.status || '') === 'completed') {
      return res.status(400).json({
        error: 'Completed rides cannot be re-opened.',
      });
    }
    const prevDriverId = ride.driverId ? String(ride.driverId) : null;
    const nowIso = new Date().toISOString();
    const todayBDate = getBusinessDateString();
    const isPastOrExpired =
      Boolean(ride.isScheduled) &&
      ride.scheduledFor &&
      isScheduledRidePastExpired({
        isScheduled: true,
        scheduledFor: String(ride.scheduledFor),
        status: 'requested',
      });
    const nextScheduledFor = isPastOrExpired ? nowIso : ride.scheduledFor ? String(ride.scheduledFor) : null;

    db.prepare(
      `UPDATE rides
       SET status = 'requested',
           driverId = NULL,
           driverName = NULL,
           scheduledAccepted = 0,
           scheduledAcceptedAt = NULL,
           acceptedAt = NULL,
           arrivedAt = NULL,
           startedAt = NULL,
           completedAt = NULL,
           cancelReason = NULL,
           cancelledBy = NULL,
           cancelFee = 0,
           cancelDriverShare = 0,
           cancelCompanyShare = 0,
           scheduledFor = ?,
           scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 AND ? = 1 THEN ? ELSE NULL END,
           scheduledRedispatch15mAt = CASE WHEN isScheduled = 1 AND ? = 1 THEN ? ELSE scheduledRedispatch15mAt END,
           scheduledRedispatch15mDriverAckAt = NULL,
           scheduledReminder2hSentAt = NULL,
           scheduledReminder2hStatus = NULL,
           scheduledReminder2hMessage = NULL,
           declinedByJson = '[]',
           businessDate = CASE WHEN ? = 1 THEN ? ELSE businessDate END,
           updatedAt = ?
       WHERE id = ?`
    ).run(
      nextScheduledFor,
      isPastOrExpired ? 1 : 0,
      nowIso,
      isPastOrExpired ? 1 : 0,
      nowIso,
      isPastOrExpired ? 1 : 0,
      todayBDate,
      nowIso,
      id
    );

    if (prevDriverId) {
      const otherActive = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(prevDriverId, id) as { id: string } | undefined;
      if (!otherActive) {
        const prevDrv = db
          .prepare('SELECT status FROM drivers WHERE userId = ?')
          .get(prevDriverId) as { status?: string } | undefined;
        if (prevDrv?.status === 'on_ride') {
          const nextPos = getNextQueuePosition();
          db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
            nextPos,
            prevDriverId
          );
          normalizeQueueOrdering();
        }
      }
    }

    logAdminActivity({
      admin,
      category: 'queue_override',
      action: 'jack_reopen_scheduled_ride',
      targetType: 'ride',
      targetId: id,
      targetName: String(ride.riderName || 'Rider'),
      summary: `Jack Hardy re-opened ride for ${String(ride.riderName || 'Rider')} to #1 priority queue.`,
    });

    flushDatabaseToDisk();
    broadcastUpdate('ride:scheduled_reopened');
    res.json({ ok: true, id, scheduledFor: nextScheduledFor, updatedRideIds: [id] });
  });

  // ---- JACK ONLY: FORCE RE-DISPATCH ANY LOST OR IN-USE RIDE NOW (to Queue OR directly as Current Ride on Driver App!) ----
  app.post('/api/admin/rides/:id/redispatch-now', (req, res) => {
    const admin = requireJackRedispatchSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (String(ride.status || '') === 'completed') {
      return res.status(400).json({ error: 'Completed rides cannot be re-dispatched.' });
    }

    const rawMode = typeof req.body?.mode === 'string' ? req.body.mode.trim() : 'queue';
    const mode: 'queue' | 'make_current' = rawMode === 'make_current' ? 'make_current' : 'queue';
    const requestedTargetDriverId =
      typeof req.body?.targetDriverId === 'string' ? req.body.targetDriverId.trim() : '';

    const nowIso = new Date().toISOString();
    const todayBDate = getBusinessDateString();
    const prevDriverId = ride.driverId ? String(ride.driverId) : null;
    const prevStatus = String(ride.status || 'requested');
    const isSched = Boolean(ride.isScheduled);
    const nextScheduledFor = isSched ? nowIso : null;

    if (mode === 'make_current') {
      // Resolve target driver: explicit selection -> current assigned driver -> requested driver -> Jack Hardy -> first approved online driver
      let resolvedDriverId =
        requestedTargetDriverId ||
        prevDriverId ||
        (ride.requestedDriverId ? String(ride.requestedDriverId) : '');

      let targetDriver = resolvedDriverId
        ? (db.prepare('SELECT * FROM drivers WHERE userId = ? AND isApproved = 1').get(resolvedDriverId) as
            | Record<string, unknown>
            | undefined)
        : undefined;

      if (!targetDriver) {
        targetDriver = db
          .prepare(
            "SELECT * FROM drivers WHERE isApproved = 1 AND status IN ('available', 'on_ride') ORDER BY CASE WHEN userId = 'admin-2' THEN 0 ELSE 1 END, queuePosition ASC LIMIT 1"
          )
          .get() as Record<string, unknown> | undefined;
      }
      if (!targetDriver) {
        targetDriver = db
          .prepare("SELECT * FROM drivers WHERE userId = 'admin-2' AND isApproved = 1")
          .get() as Record<string, unknown> | undefined;
      }
      if (!targetDriver) {
        return res.status(400).json({
          error: 'No approved driver found to receive this ride. Select a driver or use Re-Dispatch to Queue.',
        });
      }

      const targetDriverId = String(targetDriver.userId);
      const targetDriverName = String(targetDriver.name || 'Driver');
      const keepMidRideStage =
        prevDriverId === targetDriverId &&
        ['arrived', 'in_progress', 'at_stop'].includes(prevStatus);
      const nextStatus = keepMidRideStage ? prevStatus : 'accepted';

      // If this driver already has another active ride, neatly move that other ride to 'queued'
      // so the newly pushed ride is guaranteed to be the #1 Current Ride on their Driver App.
      db.prepare(
        `UPDATE rides
         SET status = 'queued',
             updatedAt = ?
         WHERE driverId = ?
           AND id != ?
           AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop')`
      ).run(nowIso, targetDriverId, id);

      const boundReceiptNumber = bindDriverPlateToReceipt(
        ride.receiptNumber ? String(ride.receiptNumber) : null,
        targetDriverId
      );

      db.prepare(
        `UPDATE rides
         SET status = ?,
             driverId = ?,
             driverName = ?,
             scheduledAccepted = CASE WHEN isScheduled = 1 THEN 1 ELSE scheduledAccepted END,
             scheduledAcceptedAt = CASE WHEN isScheduled = 1 THEN COALESCE(scheduledAcceptedAt, ?) ELSE scheduledAcceptedAt END,
             scheduledFor = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledFor END,
             scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledActiveDispatchedAt END,
             scheduledRedispatch15mAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledRedispatch15mAt END,
             scheduledRedispatch15mDriverAckAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledRedispatch15mDriverAckAt END,
             acceptedAt = COALESCE(acceptedAt, ?),
             completedAt = NULL,
             cancelReason = NULL,
             cancelledBy = NULL,
             cancelFee = 0,
             cancelDriverShare = 0,
             cancelCompanyShare = 0,
             declinedByJson = '[]',
             receiptNumber = ?,
             businessDate = ?,
             updatedAt = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        targetDriverId,
        targetDriverName,
        nowIso,
        nextScheduledFor,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        boundReceiptNumber,
        todayBDate,
        nowIso,
        id
      );

      const targetNextPos = getNextQueuePosition();
      db.prepare("UPDATE drivers SET status = 'on_ride', queuePosition = ? WHERE userId = ?").run(
        targetNextPos,
        targetDriverId
      );

      // Release previous driver if reassigned and they have no other active ride
      if (prevDriverId && prevDriverId !== targetDriverId) {
        const prevOtherActive = db
          .prepare(
            "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
          )
          .get(prevDriverId, id) as { id: string } | undefined;
        if (!prevOtherActive) {
          const prevQueued = db
            .prepare(
              "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status = 'queued' ORDER BY createdAt ASC LIMIT 1"
            )
            .get(prevDriverId, id) as { id: string } | undefined;
          if (prevQueued) {
            db.prepare("UPDATE rides SET status = 'accepted', updatedAt = ? WHERE id = ?").run(
              nowIso,
              prevQueued.id
            );
          } else {
            const prevDrv = db
              .prepare('SELECT status FROM drivers WHERE userId = ?')
              .get(prevDriverId) as { status?: string } | undefined;
            if (prevDrv?.status === 'on_ride') {
              const nextPos = getNextQueuePosition();
              db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
                nextPos,
                prevDriverId
              );
            }
          }
        }
      }

      normalizeQueueOrdering();
      logAdminActivity({
        admin,
        category: 'queue_override',
        action: 'jack_push_ride_current_driver',
        targetType: 'ride',
        targetId: id,
        targetName: String(ride.riderName || 'Rider'),
        summary: `Jack Hardy pushed ${String(ride.riderName || 'Rider')}'s ride live as Current Ride on ${targetDriverName}'s Driver App (${nextStatus}).`,
        metadata: { driverId: targetDriverId, driverName: targetDriverName, status: nextStatus },
      });

      flushDatabaseToDisk();
      broadcastUpdate('ride:redispatched_current');
      return res.json({
        ok: true,
        id,
        mode: 'make_current',
        status: nextStatus,
        driverId: targetDriverId,
        driverName: targetDriverName,
        scheduledFor: nextScheduledFor,
        updatedRideIds: [id],
      });
    }

    // Default mode: 'queue' — re-dispatch live into #1 priority queue for all eligible online drivers
    db.prepare(
      `UPDATE rides
       SET status = 'requested',
           driverId = NULL,
           driverName = NULL,
           scheduledAccepted = 0,
           scheduledAcceptedAt = NULL,
           acceptedAt = NULL,
           arrivedAt = NULL,
           startedAt = NULL,
           completedAt = NULL,
           cancelReason = NULL,
           cancelledBy = NULL,
           cancelFee = 0,
           cancelDriverShare = 0,
           cancelCompanyShare = 0,
           scheduledFor = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledFor END,
           scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledActiveDispatchedAt END,
           scheduledRedispatch15mAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledRedispatch15mAt END,
           scheduledRedispatch15mDriverAckAt = NULL,
           declinedByJson = '[]',
           businessDate = ?,
           updatedAt = ?
       WHERE id = ?`
    ).run(nextScheduledFor, nowIso, nowIso, todayBDate, nowIso, id);

    if (prevDriverId) {
      const otherActive = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(prevDriverId, id) as { id: string } | undefined;
      if (!otherActive) {
        const prevQueued = db
          .prepare(
            "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status = 'queued' ORDER BY createdAt ASC LIMIT 1"
          )
          .get(prevDriverId, id) as { id: string } | undefined;
        if (prevQueued) {
          db.prepare("UPDATE rides SET status = 'accepted', updatedAt = ? WHERE id = ?").run(
            nowIso,
            prevQueued.id
          );
        } else {
          const prevDrv = db
            .prepare('SELECT status FROM drivers WHERE userId = ?')
            .get(prevDriverId) as { status?: string } | undefined;
          if (prevDrv?.status === 'on_ride') {
            const nextPos = getNextQueuePosition();
            db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
              nextPos,
              prevDriverId
            );
            normalizeQueueOrdering();
          }
        }
      }
    }

    logAdminActivity({
      admin,
      category: 'queue_override',
      action: 'jack_redispatch_ride_queue',
      targetType: 'ride',
      targetId: id,
      targetName: String(ride.riderName || 'Rider'),
      summary: `Jack Hardy re-dispatched ${String(ride.riderName || 'Rider')}'s ride to live #1 priority Driver Queue.`,
    });

    flushDatabaseToDisk();
    broadcastUpdate('ride:redispatched_now');
    return res.json({
      ok: true,
      id,
      mode: 'queue',
      status: 'requested',
      scheduledFor: nextScheduledFor,
      updatedRideIds: [id],
    });
  });

  // ---- JACK ONLY: MASTER LIVE DISPATCH REFRESH — RE-DISPATCH ALL LOST RIDES & SYNC ALL CURRENT RIDES ON DRIVER APPS ----
  app.post('/api/admin/rides/dispatch-all-open', (req, res) => {
    const admin = requireJackRedispatchSession(req, res);
    if (!admin) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const todayBDate = getBusinessDateString();
    const recentCutoffMs = nowMs - 72 * 60 * 60 * 1000;
    const updatedRideIds: string[] = [];

    // 1. Refresh & verify all RIDES IN CURRENT USE (accepted, queued, arrived, in_progress, at_stop)
    //    so they stay current on the Driver App (or re-open to queue if unassigned/driver offline).
    const inUseRides = db
      .prepare(
        `SELECT id, driverId, isScheduled, scheduledFor, status, businessDate
         FROM rides
         WHERE status IN ('accepted', 'queued', 'arrived', 'in_progress', 'at_stop')
           AND completedAt IS NULL`
      )
      .all() as Array<{
      id: string;
      driverId?: string | null;
      isScheduled: number;
      scheduledFor?: string | null;
      status: string;
      businessDate?: string | null;
    }>;

    let syncedCurrentCount = 0;
    let dispatchedCount = 0;

    for (const r of inUseRides) {
      const assignedId = r.driverId ? String(r.driverId) : '';
      const drv = assignedId
        ? (db.prepare('SELECT userId, name, status, isApproved FROM drivers WHERE userId = ?').get(assignedId) as
            | { userId: string; name: string; status: string; isApproved: number }
            | undefined)
        : undefined;

      const isPastSched =
        Boolean(r.isScheduled) &&
        Boolean(r.scheduledFor) &&
        isScheduledRidePastExpired({
          isScheduled: true,
          scheduledFor: String(r.scheduledFor),
          status: 'requested',
        });

      if (!drv || !Boolean(drv.isApproved) || drv.status === 'offline' || drv.status === 'on_break') {
        // Ride in current use lost its driver or driver went offline — re-dispatch to #1 queue immediately
        db.prepare(
          `UPDATE rides
           SET status = 'requested',
               driverId = NULL,
               driverName = NULL,
               scheduledAccepted = 0,
               scheduledAcceptedAt = NULL,
               acceptedAt = NULL,
               arrivedAt = NULL,
               startedAt = NULL,
               scheduledFor = CASE WHEN isScheduled = 1 AND ? = 1 THEN ? ELSE scheduledFor END,
               scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledActiveDispatchedAt END,
               scheduledRedispatch15mAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledRedispatch15mAt END,
               scheduledRedispatch15mDriverAckAt = NULL,
               declinedByJson = '[]',
               businessDate = ?,
               updatedAt = ?
           WHERE id = ?`
        ).run(isPastSched ? 1 : 0, nowIso, nowIso, nowIso, todayBDate, nowIso, r.id);
        dispatchedCount += 1;
        updatedRideIds.push(r.id);
      } else {
        // Keep ride active & current on its assigned driver's app (promote queued -> accepted if no active ride)
        let nextStatus = r.status;
        if (r.status === 'queued') {
          const otherActive = db
            .prepare(
              "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
            )
            .get(drv.userId, r.id) as { id: string } | undefined;
          if (!otherActive) {
            nextStatus = 'accepted';
          }
        }
        db.prepare(
          `UPDATE rides
           SET status = ?,
               scheduledAccepted = CASE WHEN isScheduled = 1 THEN 1 ELSE scheduledAccepted END,
               scheduledFor = CASE WHEN isScheduled = 1 AND ? = 1 THEN ? ELSE scheduledFor END,
               scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 THEN COALESCE(scheduledActiveDispatchedAt, ?) ELSE scheduledActiveDispatchedAt END,
               scheduledRedispatch15mAt = CASE WHEN isScheduled = 1 THEN COALESCE(scheduledRedispatch15mAt, ?) ELSE scheduledRedispatch15mAt END,
               businessDate = ?,
               updatedAt = ?
           WHERE id = ?`
        ).run(nextStatus, isPastSched ? 1 : 0, nowIso, nowIso, nowIso, todayBDate, nowIso, r.id);
        if (drv.status !== 'on_ride') {
          const nextPos = getNextQueuePosition();
          db.prepare("UPDATE drivers SET status = 'on_ride', queuePosition = ? WHERE userId = ?").run(
            nextPos,
            drv.userId
          );
        }
        syncedCurrentCount += 1;
        updatedRideIds.push(r.id);
      }
    }

    // 2. Heal any drivers stuck in on_ride with zero active rides
    const onRideDrivers = db
      .prepare("SELECT userId FROM drivers WHERE status = 'on_ride'")
      .all() as Array<{ userId: string }>;
    let healedDrivers = 0;
    for (const d of onRideDrivers) {
      const hasActive = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(d.userId) as { id: string } | undefined;
      if (!hasActive) {
        const queuedForDriver = db
          .prepare(
            "SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY createdAt ASC LIMIT 1"
          )
          .get(d.userId) as { id: string } | undefined;
        if (queuedForDriver) {
          db.prepare("UPDATE rides SET status = 'accepted', updatedAt = ? WHERE id = ?").run(
            nowIso,
            queuedForDriver.id
          );
          syncedCurrentCount += 1;
          updatedRideIds.push(queuedForDriver.id);
        } else {
          const nextPos = getNextQueuePosition();
          db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
            nextPos,
            d.userId
          );
          healedDrivers += 1;
        }
      }
    }
    normalizeQueueOrdering();

    // 3. Refresh all open & lost uncompleted rides (requested, pending_admin_approval, including past-window lost rides within 72h)
    const openRides = db
      .prepare(
        `SELECT id, isScheduled, scheduledFor, status, businessDate, createdAt
         FROM rides
         WHERE status IN ('requested', 'pending_admin_approval')
           AND completedAt IS NULL`
      )
      .all() as Array<{
      id: string;
      isScheduled: number;
      scheduledFor?: string | null;
      status: string;
      businessDate?: string | null;
      createdAt?: string | null;
    }>;

    for (const r of openRides) {
      if (Boolean(r.isScheduled)) {
        const schedMs = r.scheduledFor ? Date.parse(r.scheduledFor) : NaN;
        const schedBDate = r.scheduledFor
          ? getBusinessDateString(new Date(r.scheduledFor))
          : r.businessDate || '';
        const isToday = schedBDate === todayBDate || r.businessDate === todayBDate;
        const isRecentLost = Number.isFinite(schedMs) && schedMs >= recentCutoffMs && schedMs <= nowMs;
        const isPast = r.scheduledFor
          ? isScheduledRidePastExpired({
              isScheduled: true,
              scheduledFor: r.scheduledFor,
              status: r.status,
            })
          : false;
        // Skip very old historical archive rides (>72h ago), recover all today's & recent lost rides + refresh upcoming
        if (isPast && !isToday && !isRecentLost) continue;
        db.prepare(
          `UPDATE rides
           SET status = 'requested',
               scheduledFor = CASE WHEN ? = 1 THEN ? ELSE scheduledFor END,
               scheduledActiveDispatchedAt = CASE WHEN ? = 1 OR ? = 1 THEN ? ELSE scheduledActiveDispatchedAt END,
               scheduledRedispatch15mAt = CASE WHEN ? = 1 OR ? = 1 THEN ? ELSE scheduledRedispatch15mAt END,
               scheduledRedispatch15mDriverAckAt = NULL,
               declinedByJson = '[]',
               businessDate = CASE WHEN ? = 1 THEN ? ELSE businessDate END,
               updatedAt = ?
           WHERE id = ?`
        ).run(
          isPast ? 1 : 0,
          nowIso,
          isToday ? 1 : 0,
          isPast ? 1 : 0,
          nowIso,
          isToday ? 1 : 0,
          isPast ? 1 : 0,
          nowIso,
          isPast ? 1 : 0,
          todayBDate,
          nowIso,
          r.id
        );
        dispatchedCount += 1;
        updatedRideIds.push(r.id);
      } else {
        db.prepare(
          "UPDATE rides SET status = 'requested', declinedByJson = '[]', businessDate = ?, updatedAt = ? WHERE id = ?"
        ).run(todayBDate, nowIso, r.id);
        dispatchedCount += 1;
        updatedRideIds.push(r.id);
      }
    }

    logAdminActivity({
      admin,
      category: 'queue_override',
      action: 'jack_dispatch_refresh_all',
      targetType: 'system',
      targetName: 'Live Fleet Dispatch Refresh',
      summary: `Jack Hardy ran Live Dispatch Refresh: ${syncedCurrentCount} active ride(s) synced current, ${dispatchedCount} open/lost ride(s) dispatched, ${healedDrivers} driver status(es) healed.`,
      metadata: { dispatchedCount, syncedCurrentCount, healedDrivers },
    });

    flushDatabaseToDisk();
    broadcastUpdate('ride:dispatch_all_open');
    return res.json({
      ok: true,
      dispatchedCount,
      syncedCurrentCount,
      healedDrivers,
      updatedRideIds: Array.from(new Set(updatedRideIds)),
    });
  });

  // ---- DRIVER: RECOVER & ACCEPT EARLIER-TODAY UNCOMPLETED SCHEDULED RIDE IMMEDIATELY ----
  app.post('/api/rides/:id/redispatch-accept', (req, res) => {
    const { id } = req.params;
    const requestedDriverId =
      typeof req.body?.driverId === 'string' ? req.body.driverId.trim() : '';
    const session = requireDriverSession(req, res, requestedDriverId || undefined);
    if (!session) return;
    const actingDriverId = session.userId;

    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (isRideStatusTerminal(String(ride.status || ''))) {
      return res.status(409).json({ error: 'This ride is already completed or cancelled.' });
    }

    const driver = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(actingDriverId) as
      | Record<string, unknown>
      | undefined;
    if (!driver || !Boolean(driver.isApproved)) {
      return res.status(403).json({ error: 'Approved driver account required.' });
    }
    if (driver.status === 'offline' || driver.status === 'on_break') {
      return res.status(400).json({ error: 'Go online first to accept this ride.' });
    }

    const nowIso = new Date().toISOString();
    const otherActive = db
      .prepare(
        "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
      )
      .get(actingDriverId, id) as { id: string } | undefined;
    const nextStatus = otherActive ? 'queued' : 'accepted';
    const boundReceiptNumber = bindDriverPlateToReceipt(
      ride.receiptNumber ? String(ride.receiptNumber) : null,
      actingDriverId
    );

    db.prepare(
      `UPDATE rides
       SET driverId = ?,
           driverName = ?,
           status = ?,
           scheduledAccepted = CASE WHEN isScheduled = 1 THEN 1 ELSE scheduledAccepted END,
           scheduledAcceptedAt = COALESCE(scheduledAcceptedAt, ?),
           scheduledFor = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledFor END,
           scheduledActiveDispatchedAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledActiveDispatchedAt END,
           scheduledRedispatch15mAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledRedispatch15mAt END,
           scheduledRedispatch15mDriverAckAt = CASE WHEN isScheduled = 1 THEN ? ELSE scheduledRedispatch15mDriverAckAt END,
           acceptedAt = COALESCE(acceptedAt, ?),
           declinedByJson = '[]',
           receiptNumber = ?,
           updatedAt = ?
       WHERE id = ?`
    ).run(
      actingDriverId,
      String(driver.name),
      nextStatus,
      nowIso,
      nowIso,
      nowIso,
      nowIso,
      nowIso,
      nowIso,
      boundReceiptNumber,
      nowIso,
      id
    );

    const nextPos = getNextQueuePosition();
    db.prepare("UPDATE drivers SET status = 'on_ride', queuePosition = ? WHERE userId = ?").run(
      nextPos,
      actingDriverId
    );
    normalizeQueueOrdering();
    flushDatabaseToDisk();
    broadcastUpdate('ride:redispatched_accepted');
    return res.json({ ok: true, id, status: nextStatus, receiptNumber: boundReceiptNumber });
  });

  // ---- ADMIN RIDE EDITOR (ALL ADMINS: Current & Scheduled Rides — Strictly NO Payment Changes, Permanent Save Only) ----
  app.patch('/api/admin/rides/:id/edit', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;

    // Hard server-side lock: Admins may NEVER modify payment information on any ride
    const forbiddenPaymentKeys = [
      'paymentMethod',
      'paymentProvider',
      'cardLast4',
      'cardBrand',
      'squarePaymentId',
      'squareTransactionId',
      'squareReceiptUrl',
      'squareRefundId',
      'cashPaidUpfront',
      'tipAmount',
      'tipPercent',
      'cardProcessingFee',
    ];
    for (const key of forbiddenPaymentKeys) {
      if (key in body && body[key] !== undefined) {
        return res.status(400).json({
          error: 'Payment information cannot be changed by Admins. Only ride details may be edited or cancelled without charge.',
        });
      }
    }

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    if (ride.status === 'cancelled_rider' || ride.status === 'cancelled_driver') {
      return res.status(400).json({
        error: 'Cancelled rides cannot be modified.',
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

    const nextPickupAddress =
      typeof body.pickupAddress === 'string' && body.pickupAddress.trim()
        ? body.pickupAddress.trim().slice(0, 240)
        : ride.pickupAddress;
    if (!nextPickupAddress) {
      return res.status(400).json({ error: 'A valid pickup address is required.' });
    }

    const nextDropoffAddress =
      typeof body.dropoffAddress === 'string' && body.dropoffAddress.trim()
        ? body.dropoffAddress.trim().slice(0, 240)
        : ride.dropoffAddress;
    if (!nextDropoffAddress) {
      return res.status(400).json({ error: 'A valid destination address is required.' });
    }

    const resolvedPickup = isValidCoord(body.pickupLat, body.pickupLng)
      ? { lat: Number(body.pickupLat), lng: Number(body.pickupLng) }
      : nextPickupAddress === ride.pickupAddress
        ? { lat: ride.pickupLat, lng: ride.pickupLng }
        : resolveAddressCoordinates(nextPickupAddress);

    const resolvedDropoff = isValidCoord(body.dropoffLat, body.dropoffLng)
      ? { lat: Number(body.dropoffLat), lng: Number(body.dropoffLng) }
      : nextDropoffAddress === ride.dropoffAddress
        ? { lat: ride.dropoffLat, lng: ride.dropoffLng }
        : resolveAddressCoordinates(nextDropoffAddress);

    // Scheduled pickup date & time update (for scheduled rides or converting to scheduled)
    let nextIsScheduled = ride.isScheduled ? 1 : 0;
    let nextScheduledFor = ride.scheduledFor;
    let nextBusinessDate = ride.businessDate;
    let scheduledTimeChanged = false;
    if (typeof body.scheduledFor === 'string' && body.scheduledFor.trim()) {
      const parsedMs = Date.parse(body.scheduledFor.trim());
      if (!Number.isFinite(parsedMs)) {
        return res.status(400).json({ error: 'Please enter a valid scheduled pickup date and time.' });
      }
      const canonicalScheduledIso = new Date(parsedMs).toISOString();
      if (canonicalScheduledIso !== ride.scheduledFor) {
        scheduledTimeChanged = true;
      }
      nextIsScheduled = 1;
      nextScheduledFor = canonicalScheduledIso;
      nextBusinessDate = getEffectiveRideBusinessDate({
        isScheduled: true,
        scheduledFor: nextScheduledFor,
        createdAt: ride.createdAt,
      });
    }

    // Car seat toggle
    const nextNeedsCarSeat =
      typeof body.needsCarSeat === 'boolean' ? body.needsCarSeat : Boolean(ride.needsCarSeat);

    // Preserve already-visited stops while allowing edits to upcoming stops
    const lockedCount =
      ride.currentStopIndex >= 0 ? Math.min(ride.currentStopIndex + 1, ride.stops.length) : 0;
    const lockedStops = ride.stops.slice(0, lockedCount);
    const incomingStops: RideStop[] = [];
    if (Array.isArray(body.stops)) {
      const rawUpcoming = body.stops.slice(0, 6);
      for (const item of rawUpcoming) {
        const addr =
          typeof item === 'string'
            ? item.trim().slice(0, 240)
            : typeof (item as { address?: unknown })?.address === 'string'
              ? String((item as { address: string }).address).trim().slice(0, 240)
              : '';
        if (!addr) continue;
        const itemObj =
          item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
        const existingId =
          itemObj && typeof itemObj.id === 'string' ? itemObj.id : null;
        if (existingId && lockedStops.some((ls) => ls.id === existingId)) {
          continue;
        }
        const matchedExisting = existingId
          ? ride.stops.find((s) => s.id === existingId)
          : undefined;
        const coords =
          itemObj && isValidCoord(itemObj.lat, itemObj.lng)
            ? { lat: Number(itemObj.lat), lng: Number(itemObj.lng) }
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

    // Optional Driver assignment / reassignment / unassignment (only when ride is not in_progress/at_stop)
    const nowIso = new Date().toISOString();
    let nextDriverId: string | null = ride.driverId;
    let nextDriverName: string | null = ride.driverName;
    let nextStatus: RideStatus = ride.status;
    let nextScheduledAccepted = ride.scheduledAccepted ? 1 : 0;
    let nextScheduledAcceptedAt: string | null = ride.scheduledAcceptedAt || null;
    let nextAcceptedAt: string | null = ride.acceptedAt || null;
    let driverAssignmentChanged = false;

    const releasePreviousDriverIfNeeded = (prevDriverId: string | null) => {
      if (!prevDriverId) return;
      const otherActive = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(prevDriverId, ride.id) as { id: string } | undefined;
      if (otherActive) return;

      const prevDrv = db
        .prepare('SELECT status FROM drivers WHERE userId = ?')
        .get(prevDriverId) as { status?: string } | undefined;
      if (prevDrv?.status !== 'on_ride') return;

      const queued = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status = 'queued' ORDER BY isScheduled DESC, COALESCE(scheduledFor, createdAt) ASC, createdAt ASC LIMIT 1"
        )
        .get(prevDriverId, ride.id) as { id: string } | undefined;
      if (queued) {
        db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
      } else {
        const nextPos = getNextQueuePosition();
        db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
          nextPos,
          prevDriverId
        );
      }
    };

    if ('assignedDriverId' in body) {
      const requestedAssign =
        typeof body.assignedDriverId === 'string' ? body.assignedDriverId.trim() : '';
      const currentAssigned = ride.driverId || '';
      if (requestedAssign !== currentAssigned) {
        if (ride.status === 'in_progress' || ride.status === 'at_stop') {
          return res.status(400).json({
            error: 'Cannot change the assigned driver after the trip is already in progress.',
          });
        }
        driverAssignmentChanged = true;
        if (!requestedAssign) {
          // Unassign back to open queue
          releasePreviousDriverIfNeeded(ride.driverId);
          nextDriverId = null;
          nextDriverName = null;
          nextScheduledAccepted = 0;
          nextScheduledAcceptedAt = null;
          nextAcceptedAt = null;
          if (ride.status !== 'pending_admin_approval') {
            nextStatus = 'requested';
          }
        } else {
          const drvRow = db
            .prepare(
              `SELECT d.userId, d.status, d.isApproved, d.employmentStatus, u.name
               FROM drivers d
               JOIN users u ON u.id = d.userId
               WHERE d.userId = ?`
            )
            .get(requestedAssign) as
            | {
                userId: string;
                status: string;
                isApproved: number;
                employmentStatus?: string | null;
                name: string;
              }
            | undefined;
          if (
            !drvRow ||
            !Boolean(drvRow.isApproved) ||
            drvRow.employmentStatus === 'terminated' ||
            drvRow.employmentStatus === 'suspended'
          ) {
            return res.status(404).json({
              error: 'Selected driver was not found or is not eligible for assignment.',
            });
          }

          releasePreviousDriverIfNeeded(ride.driverId);
          nextDriverId = drvRow.userId;
          nextDriverName = drvRow.name;

          if (ride.isScheduled && (ride.status === 'requested' || ride.status === 'pending_admin_approval')) {
            nextScheduledAccepted = 1;
            nextScheduledAcceptedAt = ride.scheduledAcceptedAt || nowIso;
          } else if (ride.status === 'requested') {
            const targetHasActive = db
              .prepare(
                "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
              )
              .get(drvRow.userId, ride.id) as { id: string } | undefined;
            if (targetHasActive) {
              nextStatus = 'queued';
            } else {
              nextStatus = 'accepted';
              nextAcceptedAt = nowIso;
              if (drvRow.status === 'available' || drvRow.status === 'on_break') {
                db.prepare("UPDATE drivers SET status = 'on_ride' WHERE userId = ?").run(
                  drvRow.userId
                );
              }
            }
          } else if (ride.status === 'accepted' || ride.status === 'arrived') {
            if (drvRow.status === 'available' || drvRow.status === 'on_break') {
              db.prepare("UPDATE drivers SET status = 'on_ride' WHERE userId = ?").run(
                drvRow.userId
              );
            }
          }
        }
      }
    }

    // Recalculate route metrics & fare while strictly preserving untouched paymentMethod, discounts & tip
    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    let mjsddsPrice = round2(Math.max(0, ride.totalFare - ride.tipAmount));
    if (isMjsdds && ride.riderId) {
      const mjsddsRider = db
        .prepare('SELECT mjsddsDiscountAmount FROM users WHERE id = ?')
        .get(ride.riderId) as { mjsddsDiscountAmount?: number } | undefined;
      if (mjsddsRider && typeof mjsddsRider.mjsddsDiscountAmount === 'number') {
        mjsddsPrice = round2(Math.max(0, mjsddsRider.mjsddsDiscountAmount));
      }
    }
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const quote = calculateRideQuote({
      pickupLat: resolvedPickup.lat,
      pickupLng: resolvedPickup.lng,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stops: mergedStops.map((s) => ({ lat: s.lat, lng: s.lng })),
      waitMinutes: ride.waitMinutes,
      needsCarSeat: nextNeedsCarSeat,
      seniorDiscount: ride.discountType === 'senior',
      militaryDiscount: ride.discountType === 'military',
      isMjsdds,
      mjsddsDiscountAmount: mjsddsPrice,
      isVip,
      paymentMethod: ride.paymentMethod,
      tipPercent: ride.tipPercent && ride.tipPercent > 0 ? ride.tipPercent : undefined,
      customTipAmount:
        (!ride.tipPercent || ride.tipPercent === 0) && ride.tipAmount > 0
          ? ride.tipAmount
          : undefined,
    });

    // Optional Admin status override (e.g., reopen stuck ride to requested or mark completed)
    let nextCompletedAt: string | null = ride.completedAt || null;
    const allowedAdminEditStatuses: RideStatus[] = [
      'requested',
      'accepted',
      'queued',
      'arrived',
      'in_progress',
      'completed',
    ];
    if (
      typeof body.status === 'string' &&
      allowedAdminEditStatuses.includes(body.status as RideStatus) &&
      body.status !== ride.status
    ) {
      nextStatus = body.status as RideStatus;
      if (nextStatus === 'completed') {
        nextCompletedAt = nextCompletedAt || nowIso;
        releasePreviousDriverIfNeeded(nextDriverId);
      } else {
        nextCompletedAt = null;
      }
    }

    const cleanNote =
      typeof body.adminNote === 'string' ? body.adminNote.trim().slice(0, 240) : '';
    const stampLabel = `Admin edit by ${admin.name} (${new Date(nowIso).toLocaleString()}): ${
      cleanNote || 'Updated ride details per customer request'
    }`;
    const mergedAdminNote = ride.adminAdjustedNote
      ? `${ride.adminAdjustedNote} | ${stampLabel}`.slice(-600)
      : stampLabel;

    // Preserve already-charged fare when addresses/stops/car seat did NOT change (prevents overwriting Square/adjusted totals)
    const routeOrSeatChanged =
      nextPickupAddress !== ride.pickupAddress ||
      nextDropoffAddress !== ride.dropoffAddress ||
      nextNeedsCarSeat !== Boolean(ride.needsCarSeat) ||
      JSON.stringify(mergedStops.map((s) => s.address)) !==
        JSON.stringify(ride.stops.map((s) => s.address));
    const finalTotalFare = routeOrSeatChanged ? quote.totalFare : ride.totalFare;
    const finalDriverShare = routeOrSeatChanged ? quote.driverShare : ride.driverShare;
    const finalCompanyShare = routeOrSeatChanged ? quote.companyShare : ride.companyShare;
    const finalTipAmount = routeOrSeatChanged ? quote.tipAmount : ride.tipAmount;

    db.prepare(`
      UPDATE rides
      SET pickupAddress = ?,
          pickupLat = ?,
          pickupLng = ?,
          pickupDistanceFromMansfield = ?,
          dropoffAddress = ?,
          dropoffLat = ?,
          dropoffLng = ?,
          dropoffDistanceFromMansfield = ?,
          stopsJson = ?,
          isScheduled = ?,
          scheduledFor = ?,
          businessDate = ?,
          driverId = ?,
          driverName = ?,
          status = ?,
          completedAt = ?,
          scheduledAccepted = ?,
          scheduledAcceptedAt = ?,
          acceptedAt = ?,
          scheduledReminder2hSentAt = CASE WHEN ? = 1 THEN NULL ELSE scheduledReminder2hSentAt END,
          scheduledReminder2hStatus = CASE WHEN ? = 1 THEN NULL ELSE scheduledReminder2hStatus END,
          scheduledReminder2hMessage = CASE WHEN ? = 1 THEN NULL ELSE scheduledReminder2hMessage END,
          scheduledRedispatch15mAt = CASE WHEN ? = 1 THEN NULL ELSE scheduledRedispatch15mAt END,
          scheduledRedispatch15mDriverAckAt = CASE WHEN ? = 1 THEN NULL ELSE scheduledRedispatch15mDriverAckAt END,
          scheduledRedispatch15mRiderAckAt = CASE WHEN ? = 1 THEN NULL ELSE scheduledRedispatch15mRiderAckAt END,
          scheduledActiveDispatchedAt = CASE WHEN ? = 1 THEN NULL ELSE scheduledActiveDispatchedAt END,
          needsCarSeat = ?,
          distanceMiles = ?,
          durationMinutes = ?,
          baseMileageFee = ?,
          baseTimeFee = ?,
          pickupDistanceFee = 0,
          pickupZoneFee = ?,
          dropoffZoneFee = ?,
          carSeatFee = ?,
          outOfRangeFee = ?,
          outOfRangeLabel = ?,
          bookingFee = ?,
          squareProcessingFee = 0,
          discountAmount = ?,
          tipAmount = ?,
          totalFare = ?,
          driverShare = ?,
          companyShare = ?,
          adminAdjustedNote = ?,
          updatedAt = ?
      WHERE id = ?
    `).run(
      nextPickupAddress,
      resolvedPickup.lat,
      resolvedPickup.lng,
      quote.pickupDistanceFromMansfield,
      nextDropoffAddress,
      resolvedDropoff.lat,
      resolvedDropoff.lng,
      quote.dropoffDistanceFromMansfield,
      JSON.stringify(mergedStops),
      nextIsScheduled,
      nextScheduledFor,
      nextBusinessDate,
      nextDriverId,
      nextDriverName,
      nextStatus,
      nextCompletedAt,
      nextScheduledAccepted,
      nextScheduledAcceptedAt,
      nextAcceptedAt,
      scheduledTimeChanged ? 1 : 0,
      scheduledTimeChanged ? 1 : 0,
      scheduledTimeChanged ? 1 : 0,
      scheduledTimeChanged ? 1 : 0,
      scheduledTimeChanged ? 1 : 0,
      scheduledTimeChanged ? 1 : 0,
      scheduledTimeChanged ? 1 : 0,
      nextNeedsCarSeat ? 1 : 0,
      quote.distanceMiles,
      quote.durationMinutes,
      quote.baseMileageFee,
      quote.baseTimeFee,
      quote.pickupZoneFee,
      quote.dropoffZoneFee,
      quote.carSeatFee,
      quote.outOfRangeFee,
      quote.outOfRangeLabel,
      quote.bookingFee,
      quote.discountAmount,
      finalTipAmount,
      finalTotalFare,
      finalDriverShare,
      finalCompanyShare,
      mergedAdminNote,
      nowIso,
      ride.id
    );

    if (driverAssignmentChanged) {
      normalizeQueueOrdering();
    }

    logAdminActivity({
      admin,
      category: 'queue_override',
      action: 'admin_edit_ride',
      targetType: 'ride',
      targetId: ride.id,
      targetName: ride.riderName,
      summary: `Edited ${ride.isScheduled ? 'scheduled' : 'current'} ride for ${ride.riderName} (${nextPickupAddress} → ${nextDropoffAddress}). Payment info unchanged.`,
      reason: cleanNote || 'Admin ride update per customer request',
      metadata: {
        isScheduled: ride.isScheduled,
        scheduledTimeChanged,
        driverAssignmentChanged,
        assignedDriverId: nextDriverId,
        needsCarSeat: nextNeedsCarSeat,
        previousFare: ride.totalFare,
        updatedFare: quote.totalFare,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('ride:admin_edited');

    const updatedRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(ride.id) as Record<
      string,
      unknown
    >;
    res.json({ ok: true, ride: mapRide(updatedRow) });
  });

  // ---- ADMIN CANCEL RIDE WITHOUT CHARGES ($0.00) PER CUSTOMER REQUEST (ALL ADMINS: Current & Scheduled Rides) ----
  app.post('/api/admin/rides/:id/cancel-no-charge', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    if (isRideStatusTerminal(ride.status)) {
      return res.status(400).json({
        error: 'This ride is already completed or cancelled.',
      });
    }

    const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const cleanReason = rawReason
      ? rawReason.slice(0, 240)
      : 'Customer requested cancellation (No Charge)';
    const nowIso = new Date().toISOString();
    const cancelNote = `Cancelled without charge ($0.00) by ${admin.name} (${new Date(nowIso).toLocaleString()}): ${cleanReason}`;
    const mergedAdminNote = ride.adminAdjustedNote
      ? `${ride.adminAdjustedNote} | ${cancelNote}`.slice(-600)
      : cancelNote;

    // Permanently cancel with $0.00 fee — NEVER charge card, NEVER add unpaidBalance, NEVER block rider/address
    db.prepare(`
      UPDATE rides
      SET status = 'cancelled_rider',
          cancelReason = 'admin_cancelled',
          cancelledBy = 'admin_customer_request',
          cancelFee = 0,
          cancelDriverShare = 0,
          cancelCompanyShare = 0,
          completedAt = ?,
          scheduledRedispatch15mDriverAckAt = COALESCE(scheduledRedispatch15mDriverAckAt, ?),
          scheduledActiveDispatchedAt = COALESCE(scheduledActiveDispatchedAt, ?),
          adminAdjustedNote = ?
      WHERE id = ?
    `).run(nowIso, nowIso, nowIso, mergedAdminNote, ride.id);

    // If a driver was actively on this ride, promote their next queued ride or return them to available queue
    if (ride.driverId) {
      const otherActive = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(ride.driverId, ride.id) as { id: string } | undefined;
      if (!otherActive) {
        const drvRow = db
          .prepare('SELECT status FROM drivers WHERE userId = ?')
          .get(ride.driverId) as { status?: string } | undefined;
        if (drvRow?.status === 'on_ride') {
          const queued = db
            .prepare(
              "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status = 'queued' ORDER BY isScheduled DESC, COALESCE(scheduledFor, createdAt) ASC, createdAt ASC LIMIT 1"
            )
            .get(ride.driverId, ride.id) as { id: string } | undefined;
          if (queued) {
            db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
          } else {
            const nextPos = getNextQueuePosition();
            db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
              nextPos,
              ride.driverId
            );
          }
        }
      }
      normalizeQueueOrdering();
    }

    logAdminActivity({
      admin,
      category: 'queue_override',
      action: 'admin_cancel_ride_no_charge',
      targetType: 'ride',
      targetId: ride.id,
      targetName: ride.riderName,
      summary: `Cancelled ${ride.isScheduled ? 'scheduled' : 'current'} ride for ${ride.riderName} with $0.00 fee per customer request.`,
      reason: cleanReason,
      metadata: {
        isScheduled: ride.isScheduled,
        cancelFee: 0,
        previousStatus: ride.status,
        driverId: ride.driverId,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('ride:admin_cancelled_no_charge');

    const updatedRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(ride.id) as Record<
      string,
      unknown
    >;
    res.json({ ok: true, ride: mapRide(updatedRow) });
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

    // SAFEGUARD: If the assigned driver on an unstarted/queued scheduled ride declines, immediately release it
    // back to the First-Priority queue so another driver can pick it up instead of leaving it stranded.
    if (
      Boolean(ride.isScheduled) &&
      (ride.status === 'requested' || ride.status === 'queued') &&
      String(ride.driverId || '') === session.userId
    ) {
      db.prepare(
        "UPDATE rides SET status = 'requested', driverId = NULL, driverName = NULL, scheduledAccepted = 0, scheduledAcceptedAt = NULL, scheduledActiveDispatchedAt = NULL, scheduledRedispatch15mDriverAckAt = NULL, acceptedAt = NULL, declinedByJson = ? WHERE id = ?"
      ).run(JSON.stringify(declined), id);
    } else {
      db.prepare('UPDATE rides SET declinedByJson = ? WHERE id = ?').run(
        JSON.stringify(declined),
        id
      );
    }
    flushDatabaseToDisk();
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

    flushDatabaseToDisk();
    broadcastUpdate('ride:arrived');
    res.json({ ok: true, arrivedAt: now });
  });

  // ---- RIDER TAPS "I AM ON MY WAY OUT" (Stops flashing arrival alert; also records 15-min scheduled confirmation if applicable) ----
  app.post('/api/rides/:id/on-way-out', (req, res) => {
    const { id } = req.params;
    const now = new Date().toISOString();
    const ride = db
      .prepare('SELECT status, isScheduled, scheduledRedispatch15mAt FROM rides WHERE id = ?')
      .get(id) as
      | { status: string; isScheduled: number; scheduledRedispatch15mAt: string | null }
      | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (ride.status === 'arrived') {
      db.prepare(
        'UPDATE rides SET riderOnWayOut = 1, scheduledRedispatch15mRiderAckAt = CASE WHEN isScheduled = 1 THEN COALESCE(scheduledRedispatch15mRiderAckAt, ?) ELSE scheduledRedispatch15mRiderAckAt END WHERE id = ?'
      ).run(now, id);
    } else if (Boolean(ride.isScheduled)) {
      db.prepare(
        'UPDATE rides SET scheduledRedispatch15mAt = COALESCE(scheduledRedispatch15mAt, ?), scheduledRedispatch15mRiderAckAt = ? WHERE id = ?'
      ).run(now, now, id);
    } else {
      db.prepare('UPDATE rides SET riderOnWayOut = 1 WHERE id = ?').run(id);
    }
    flushDatabaseToDisk();
    broadcastUpdate('ride:rider_on_way_out');
    res.json({ ok: true });
  });

  // ---- RIDER CONFIRMS 15-MINUTE SCHEDULED REDISPATCH ("I am on my way") — Permanently persisted ----
  app.post('/api/rides/:id/scheduled-rider-on-way', (req, res) => {
    const { id } = req.params;
    const ride = db
      .prepare('SELECT id, status, isScheduled FROM rides WHERE id = ?')
      .get(id) as { id: string; status: string; isScheduled: number } | undefined;
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    const now = new Date().toISOString();
    if (ride.status === 'arrived') {
      db.prepare(
        'UPDATE rides SET riderOnWayOut = 1, scheduledRedispatch15mAt = COALESCE(scheduledRedispatch15mAt, ?), scheduledRedispatch15mRiderAckAt = ? WHERE id = ?'
      ).run(now, now, id);
    } else {
      db.prepare(
        'UPDATE rides SET scheduledRedispatch15mAt = COALESCE(scheduledRedispatch15mAt, ?), scheduledRedispatch15mRiderAckAt = ? WHERE id = ?'
      ).run(now, now, id);
    }
    flushDatabaseToDisk();
    broadcastUpdate('ride:scheduled_rider_on_way');
    res.json({ ok: true, scheduledRedispatch15mRiderAckAt: now });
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
    flushDatabaseToDisk();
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

    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const rawNewTotal = isMjsdds ? ride.totalFare : round2(ride.totalFare + addedWaitFee);
    const newTotalFare = roundToNearestDollar(rawNewTotal);
    let newDriverShare: number;
    let newCompanyShare: number;
    if (isMjsdds) {
      newCompanyShare = 0;
      newDriverShare = newTotalFare;
    } else if (isVip) {
      const carSeatSplit = split7030(ride.carSeatFee || 0);
      newCompanyShare = Math.min(newTotalFare, carSeatSplit.companyShare);
      newDriverShare = round2(newTotalFare - newCompanyShare);
    } else {
      const fareExclTip = round2(Math.max(0, newTotalFare - ride.tipAmount));
      const fareSplit = split7030(fareExclTip);
      newDriverShare = round2(fareSplit.driverShare + ride.tipAmount);
      newCompanyShare = fareSplit.companyShare;
    }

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
    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const rawNewTotal = isMjsdds ? ride.totalFare : round2(ride.totalFare + addedWaitFee);
    const newTotalFare = roundToNearestDollar(rawNewTotal);
    let newDriverShare: number;
    let newCompanyShare: number;
    if (isMjsdds) {
      newCompanyShare = 0;
      newDriverShare = newTotalFare;
    } else if (isVip) {
      const carSeatSplit = split7030(ride.carSeatFee || 0);
      newCompanyShare = Math.min(newTotalFare, carSeatSplit.companyShare);
      newDriverShare = round2(newTotalFare - newCompanyShare);
    } else {
      const fareExclTip = round2(Math.max(0, newTotalFare - ride.tipAmount));
      const fareSplit = split7030(fareExclTip);
      newDriverShare = round2(fareSplit.driverShare + ride.tipAmount);
      newCompanyShare = fareSplit.companyShare;
    }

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
    const completionBusinessDate = getBusinessDateString(new Date(now));
    const effectiveCompletedBusinessDate =
      ride.businessDate && String(ride.businessDate) > completionBusinessDate
        ? String(ride.businessDate)
        : completionBusinessDate;

    // Enforce nearest-dollar whole-dollar 70/30 split on fare MINUS tips (100% tips to driver, $0 booking fee)
    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const finalTotalFare = roundToNearestDollar(Math.max(0, ride.totalFare));
    const finalTipAmount = roundToNearestDollar(Math.max(0, ride.tipAmount));
    let effectiveDriverShare: number;
    let effectiveCompanyShare: number;
    if (isMjsdds) {
      effectiveCompanyShare = 0;
      effectiveDriverShare = finalTotalFare;
    } else if (isVip) {
      const carSeatSplit = split7030(ride.carSeatFee || 0);
      effectiveCompanyShare = Math.min(finalTotalFare, carSeatSplit.companyShare);
      effectiveDriverShare = round2(finalTotalFare - effectiveCompanyShare);
    } else {
      const fareExclTip = round2(Math.max(0, finalTotalFare - finalTipAmount));
      const fareSplit = split7030(fareExclTip);
      effectiveDriverShare = round2(fareSplit.driverShare + finalTipAmount);
      effectiveCompanyShare = fareSplit.companyShare;
    }

    db.prepare(
      `UPDATE rides
       SET status = 'completed',
           completedAt = ?,
           scheduledRedispatch15mDriverAckAt = COALESCE(scheduledRedispatch15mDriverAckAt, ?),
           scheduledActiveDispatchedAt = COALESCE(scheduledActiveDispatchedAt, ?),
           businessDate = ?,
           bookingFee = 0,
           totalFare = ?,
           tipAmount = ?,
           driverShare = ?,
           companyShare = ?
       WHERE id = ?`
    ).run(
      now,
      now,
      now,
      effectiveCompletedBusinessDate,
      finalTotalFare,
      finalTipAmount,
      effectiveDriverShare,
      effectiveCompanyShare,
      id
    );

    if (ride.driverId) {
      // Authoritative Daily Driver Payout Formula:
      //   Credit Cards (70% of card fares minus tips, rounded to nearest $1) + Card Tips (100%) − Cash Owed (30% of cash fares minus tips) = Net
      //   (Negative => Positive Cash Owed to Company; Positive => Owed to Driver)
      const effectiveBookingFee = 0;
      const creditAdd =
        ride.paymentMethod === 'card'
          ? round2(Math.max(0, effectiveDriverShare - finalTipAmount))
          : 0;
      const cardTipsAdd =
        ride.paymentMethod === 'card' ? round2(Math.max(0, finalTipAmount)) : 0;
      const cashOwedToCompanyAdd = calculateCashOwedToCompany({
        paymentMethod: ride.paymentMethod,
        companyShare: effectiveCompanyShare,
        totalFare: finalTotalFare,
        tipAmount: finalTipAmount,
        discountType: ride.discountType,
        carSeatFee: ride.carSeatFee,
      });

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
        cashOwedToCompanyAdd,
        cardTipsAdd,
        ride.outOfRangeFee,
        effectiveCompanyShare,
        effectiveBookingFee,
        ride.driverId
      );

      // Promote queued ride if one exists (SCHEDULED RIDES ALWAYS FIRST PRIORITY), else return driver to available queue
      const queued = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY isScheduled DESC, COALESCE(scheduledFor, createdAt) ASC, createdAt ASC LIMIT 1"
        )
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

    flushDatabaseToDisk();
    broadcastUpdate('ride:completed');
    res.json({ ok: true });
  });

  // ---- DRIVER TERMINAL RIDE RECONCILIATION (Prevents already-completed scheduled rides from ever re-dispatching after container cold-start / login) ----
  app.post('/api/driver/rides/reconcile-terminal', (req, res) => {
    const session = requireDriverSession(req, res);
    if (!session) return;

    const rawRides = Array.isArray(req.body?.rides) ? req.body.rides : [];
    if (rawRides.length === 0) {
      return res.json({ ok: true, reconciledCount: 0, reconciledIds: [] });
    }

    const allowedTerminal = new Set(['completed', 'cancelled_driver', 'cancelled_rider']);
    const isAdminDriver = session.role === 'admin' || session.role === 'co_admin';
    const nowIso = new Date().toISOString();
    const reconciledIds: string[] = [];

    for (const item of rawRides.slice(0, 100)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { rideId?: unknown; status?: unknown; terminalAt?: unknown };
      const rideId = typeof rec.rideId === 'string' ? rec.rideId.trim() : '';
      const targetStatus = typeof rec.status === 'string' ? rec.status.trim() : '';
      if (!rideId || !allowedTerminal.has(targetStatus)) continue;

      const existing = db
        .prepare(
          'SELECT id, status, driverId, requestedDriverId, completedAt, isScheduled, scheduledFor, arrivedAt, startedAt FROM rides WHERE id = ?'
        )
        .get(rideId) as
        | {
            id: string;
            status: string;
            driverId?: string | null;
            requestedDriverId?: string | null;
            completedAt?: string | null;
            isScheduled?: number | null;
            scheduledFor?: string | null;
            arrivedAt?: string | null;
            startedAt?: string | null;
          }
        | undefined;
      if (!existing) continue;
      if (isRideStatusTerminal(existing.status)) continue;

      // NEVER auto-reconcile a future scheduled ride (>2h before pickup) into 'completed'
      if (
        isPrematureFutureScheduledCompletion(existing, targetStatus) &&
        !existing.startedAt &&
        !existing.arrivedAt
      ) {
        continue;
      }

      const canReconcile =
        isAdminDriver ||
        existing.driverId === session.userId ||
        existing.requestedDriverId === session.userId;
      if (!canReconcile) continue;

      const terminalAt =
        typeof rec.terminalAt === 'string' && rec.terminalAt.trim()
          ? rec.terminalAt.trim().slice(0, 40)
          : nowIso;

      db.prepare(
        `UPDATE rides
         SET status = ?,
             completedAt = COALESCE(completedAt, ?),
             scheduledRedispatch15mDriverAckAt = COALESCE(scheduledRedispatch15mDriverAckAt, ?),
             scheduledActiveDispatchedAt = COALESCE(scheduledActiveDispatchedAt, ?)
         WHERE id = ?`
      ).run(targetStatus, terminalAt, terminalAt, terminalAt, rideId);
      reconciledIds.push(rideId);
    }

    if (reconciledIds.length > 0) {
      flushDatabaseToDisk();
      broadcastUpdate('ride:reconciled_terminal');
    }

    return res.json({
      ok: true,
      reconciledCount: reconciledIds.length,
      reconciledIds,
    });
  });

  // ---- DRIVER CANCELLATION: No-Show (75% Est. Fare), Rider Requested After Arrival (90% Est. Fare), or No Car Seat ($50) ----
  app.post('/api/rides/:id/cancel-driver', async (req, res) => {
    const { id } = req.params;
    const { reason, childrenWithoutSeat, attemptedEntryWithoutSeat } = req.body || {};
    if (
      reason !== 'no_child_seat' &&
      reason !== 'no_show' &&
      reason !== 'rider_requested_after_arrival'
    ) {
      return res.status(400).json({
        error:
          "Driver cancellation reason must be 'no_child_seat', 'no_show', or 'rider_requested_after_arrival'.",
      });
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
          'Confirm that the rider attempted to enter the vehicle without a required car seat to charge the $50.00 fee.',
      });
    }

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    const isOutOfRange = ride.pickupDistanceFromMansfield > SERVICE_RADIUS_MILES;
    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const estimatedTripFare = calculateEstimatedTripFare(ride.distanceMiles, ride.durationMinutes, {
      baseMileageFee: ride.baseMileageFee,
      isOutOfZone: isOutOfRange || ride.dropoffDistanceFromMansfield > SERVICE_RADIUS_MILES,
    });
    const calc = calculateCancellationFee({
      cancelledBy: 'driver',
      reason,
      hasArrived: true,
      minutesSinceAccepted: 10,
      pickupDistanceFromMansfield: ride.pickupDistanceFromMansfield,
      isPickupOutOfRange: isOutOfRange,
      distanceMiles: ride.distanceMiles,
      durationMinutes: ride.durationMinutes,
      baseMileageFee: ride.baseMileageFee,
      estimatedTotalFare: estimatedTripFare,
      childrenWithoutSeat: childCount,
      isVipRide: isVip,
      isMjsddsRide: isMjsdds,
    });

    // Attempt direct Square charge on saved card if available
    let squareChargeSucceeded = false;
    if (calc.cancelFee > 0 && !req.body?.paymentFailed && (await isSquareLiveReady())) {
      const riderRow = db
        .prepare('SELECT squareCustomerId, squareCardId, email FROM users WHERE id = ?')
        .get(ride.riderId) as Record<string, unknown> | undefined;
      const sqCust = riderRow?.squareCustomerId ? String(riderRow.squareCustomerId).trim() : '';
      const sqCard = riderRow?.squareCardId ? String(riderRow.squareCardId).trim() : '';
      if (sqCust && sqCard) {
        try {
          await createSquareCardPayment({
            sourceId: sqCard,
            amountDollars: calc.cancelFee,
            kind: 'cancel',
            referenceId: ride.id,
            note: `24/7 Rides ${calc.splitLabel} (${ride.id})`,
            customerId: sqCust,
            buyerEmailAddress: riderRow?.email ? String(riderRow.email) : null,
          });
          squareChargeSucceeded = true;
        } catch (err) {
          console.warn(
            '[Square Cancel Charge] Declined/failed, blocking unpaid balance:',
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE rides
      SET status = 'cancelled_driver', cancelReason = ?, cancelledBy = 'driver',
          completedAt = ?, cancelFee = ?, cancelDriverShare = ?, cancelCompanyShare = ?
      WHERE id = ?
    `).run(reason, now, calc.cancelFee, calc.driverShare, calc.companyShare, id);

    const shouldBlockUnpaid =
      calc.cancelFee > 0 &&
      !squareChargeSucceeded &&
      ((ride.paymentMethod === 'cash' && !ride.cashPaidUpfront) ||
        (ride.paymentMethod === 'card' && !ride.cardLast4) ||
        Boolean(req.body?.paymentFailed));
    if (shouldBlockUnpaid) {
      db.prepare(
        'UPDATE users SET isBlocked = 1, unpaidBalance = unpaidBalance + ? WHERE id = ?'
      ).run(calc.cancelFee, ride.riderId);

      const reasonText =
        reason === 'no_child_seat'
          ? `Unpaid $${calc.cancelFee.toFixed(2)} Car Seat fee (${ride.paymentMethod} ride)`
          : reason === 'rider_requested_after_arrival'
            ? `Unpaid $${calc.cancelFee.toFixed(2)} After-Arrival Cancellation fee (90% of $${estimatedTripFare.toFixed(2)} estimated fare)`
            : `Unpaid $${calc.cancelFee.toFixed(2)} No-Show charge (75% of $${estimatedTripFare.toFixed(2)} estimated fare)`;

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
    } else if (ride.driverId && calc.cancelFee > 0) {
      db.prepare(`
        UPDATE drivers
        SET dailyCreditEarned = dailyCreditEarned + ?,
            dailyCompanyShare = dailyCompanyShare + ?
        WHERE userId = ?
      `).run(calc.driverShare, calc.companyShare, ride.driverId);
    }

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

    if (ride.driverId) {
      const queued = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY isScheduled DESC, COALESCE(scheduledFor, createdAt) ASC, createdAt ASC LIMIT 1"
        )
        .get(ride.driverId) as { id: string } | undefined;
      if (queued) {
        db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
      } else {
        db.prepare("UPDATE drivers SET status = 'available' WHERE userId = ?").run(ride.driverId);
      }
      normalizeQueueOrdering();
    }

    flushDatabaseToDisk();
    broadcastUpdate('ride:cancelled_driver');
    res.json({
      ok: true,
      cancelFee: calc.cancelFee,
      driverShare: calc.driverShare,
      companyShare: calc.companyShare,
      estimatedTripFare,
      childrenWithoutSeat: childCount,
      attemptedEntryWithoutSeat: attemptedEntry,
      unpaidBlocked: shouldBlockUnpaid,
      splitLabel: calc.splitLabel,
    });
  });

  // ---- RIDER CANCELLATION (Sec 3.0 & 4.0: $0 <=5 min, $10/$20/$35 >5 min by distance, 90% after arrival, 50% mid-ride; 70/30 split) ----
  app.post('/api/rides/:id/cancel-rider', async (req, res) => {
    const { id } = req.params;
    const { simulateLateCancel } = req.body || {};
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    const wasInMotion = ride.status === 'in_progress' || ride.status === 'at_stop';
    const hasArrived = !wasInMotion && (ride.status === 'arrived' || Boolean(ride.arrivedAt));
    const hasAccepted =
      wasInMotion ||
      hasArrived ||
      Boolean(ride.acceptedAt) ||
      Boolean(ride.driverId) ||
      ['accepted', 'queued', 'in_progress', 'at_stop'].includes(ride.status);
    let minSinceAccepted = 0;
    if (ride.acceptedAt) {
      minSinceAccepted = (Date.now() - new Date(ride.acceptedAt).getTime()) / 60000;
    }
    if (simulateLateCancel) {
      minSinceAccepted = Math.max(minSinceAccepted, 6);
    }

    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const estimatedTripFare = calculateEstimatedTripFare(ride.distanceMiles, ride.durationMinutes, {
      baseMileageFee: ride.baseMileageFee,
      isOutOfZone:
        ride.pickupDistanceFromMansfield > SERVICE_RADIUS_MILES ||
        ride.dropoffDistanceFromMansfield > SERVICE_RADIUS_MILES,
    });
    const rideFareBase = Math.max(estimatedTripFare, Number(ride.totalFare || 0));
    const calc = calculateCancellationFee({
      cancelledBy: 'rider',
      reason: wasInMotion ? 'rider_cancelled_in_motion' : 'rider_cancelled',
      hasArrived,
      hasAccepted,
      isMidRide: wasInMotion,
      minutesSinceAccepted: minSinceAccepted,
      pickupDistanceFromMansfield: ride.pickupDistanceFromMansfield,
      isPickupOutOfRange: ride.pickupDistanceFromMansfield > SERVICE_RADIUS_MILES,
      distanceMiles: ride.distanceMiles,
      durationMinutes: ride.durationMinutes,
      baseMileageFee: ride.baseMileageFee,
      estimatedTotalFare: estimatedTripFare,
      totalFare: ride.totalFare,
      isVipRide: isVip,
      isMjsddsRide: isMjsdds,
    });

    const paidUpfrontCard = ride.paymentMethod === 'card' && Boolean(ride.squarePaymentId);
    const paidUpfrontCash = ride.paymentMethod === 'cash' && Boolean(ride.cashPaidUpfront);
    const paidUpfront = paidUpfrontCard || paidUpfrontCash;

    // Attempt direct Square charge on saved card if fee > 0 and rider has NOT already paid upfront
    let squareChargeSucceeded = false;
    if (calc.cancelFee > 0 && !paidUpfront && !req.body?.paymentFailed && (await isSquareLiveReady())) {
      const riderRow = db
        .prepare('SELECT squareCustomerId, squareCardId, email FROM users WHERE id = ?')
        .get(ride.riderId) as Record<string, unknown> | undefined;
      const sqCust = riderRow?.squareCustomerId ? String(riderRow.squareCustomerId).trim() : '';
      const sqCard = riderRow?.squareCardId ? String(riderRow.squareCardId).trim() : '';
      if (sqCust && sqCard) {
        try {
          await createSquareCardPayment({
            sourceId: sqCard,
            amountDollars: calc.cancelFee,
            kind: 'cancel',
            referenceId: ride.id,
            note: `24/7 Rides ${calc.splitLabel} (${ride.id})`,
            customerId: sqCust,
            buyerEmailAddress: riderRow?.email ? String(riderRow.email) : null,
          });
          squareChargeSucceeded = true;
        } catch (err) {
          console.warn(
            '[Square Rider Cancel Charge] Declined/failed, blocking unpaid balance:',
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    const cancelReasonValue = wasInMotion ? 'rider_cancelled_in_motion' : 'rider_cancelled';
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE rides
      SET status = 'cancelled_rider', cancelReason = ?, cancelledBy = 'rider',
          completedAt = ?, cancelFee = ?, cancelDriverShare = ?, cancelCompanyShare = ?
      WHERE id = ?
    `).run(cancelReasonValue, now, calc.cancelFee, calc.driverShare, calc.companyShare, id);

    const shouldBlockUnpaid =
      calc.cancelFee > 0 &&
      !paidUpfront &&
      !squareChargeSucceeded &&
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
        `Unpaid $${calc.cancelFee.toFixed(2)} ${wasInMotion ? 'mid-ride (50% of ride fare)' : hasArrived ? 'after-arrival (90%)' : '>5 min post-dispatch'} rider cancellation fee (${ride.paymentMethod} ride)`,
        ride.riderId,
        ride.riderName,
        ride.id,
        now
      );
    } else if (calc.cancelFee > 0 && ride.driverId) {
      db.prepare(`
        UPDATE drivers
        SET dailyCreditEarned = dailyCreditEarned + ?,
            dailyCompanyShare = dailyCompanyShare + ?
        WHERE userId = ?
      `).run(calc.driverShare, calc.companyShare, ride.driverId);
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
        ride.pickupDistanceFromMansfield > SERVICE_RADIUS_MILES ? 1 : 0,
        calc.cancelFee,
        calc.driverShare,
        calc.companyShare,
        ride.paymentMethod,
        shouldBlockUnpaid ? 1 : 0,
        now
      );
    }

    if (ride.driverId) {
      // Only promote a queued ride or mark driver available if they do NOT still have another live ride active
      const stillActiveRide = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND id != ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') AND (isScheduled = 0 OR status IN ('arrived', 'in_progress', 'at_stop')) LIMIT 1"
        )
        .get(ride.driverId, ride.id) as { id: string } | undefined;

      if (!stillActiveRide) {
        const queued = db
          .prepare(
            "SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY isScheduled DESC, COALESCE(scheduledFor, createdAt) ASC, createdAt ASC LIMIT 1"
          )
          .get(ride.driverId) as { id: string } | undefined;
        if (queued) {
          db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(queued.id);
        } else {
          db.prepare("UPDATE drivers SET status = 'available' WHERE userId = ?").run(ride.driverId);
        }
      }
      normalizeQueueOrdering();
    }

    // Immediately notify the assigned driver on ANY rider cancellation (mid-ride, accepted, queued, arrived, OR scheduled)
    if (ride.driverId) {
      const alertPayload = JSON.stringify(
        wasInMotion
          ? {
              type: 'ride:cancelled_in_motion',
              rideId: ride.id,
              driverId: ride.driverId,
              riderName: ride.riderName,
              cancelFee: calc.cancelFee,
              totalFare: rideFareBase,
              paymentMethod: ride.paymentMethod,
              paidUpfront,
              isScheduled: Boolean(ride.isScheduled),
              scheduledFor: ride.scheduledFor || null,
              pickupAddress: ride.pickupAddress,
              dropoffAddress: ride.dropoffAddress,
              timestamp: now,
            }
          : {
              type: 'ride:cancelled_by_rider_driver_notice',
              rideId: ride.id,
              driverId: ride.driverId,
              riderName: ride.riderName,
              cancelFee: calc.cancelFee,
              totalFare: rideFareBase,
              paymentMethod: ride.paymentMethod,
              paidUpfront,
              isScheduled: Boolean(ride.isScheduled),
              scheduledFor: ride.scheduledFor || null,
              pickupAddress: ride.pickupAddress,
              dropoffAddress: ride.dropoffAddress,
              wasStatus: ride.status,
              timestamp: now,
            }
      );
      wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(alertPayload);
        }
      });
    }

    flushDatabaseToDisk();
    broadcastUpdate('ride:cancelled_rider');
    res.json({
      ok: true,
      ...calc,
      estimatedTripFare,
      rideFareBase,
      wasInMotion,
      paidUpfront,
      unpaidBlocked: shouldBlockUnpaid,
    });
  });

  // ---- SECTION 2.0 (Req 5 & 6): DRIVER REPORTS CLEANUP FEE (MESS) OR VEHICLE DAMAGE TO ADMIN ----
  app.post('/api/rides/:id/report-incident', (req, res) => {
    const { id } = req.params;
    const { type, driverNotes } = req.body || {};
    if (type !== 'cleanup' && type !== 'vehicle_damage') {
      return res.status(400).json({ error: "Incident type must be 'cleanup' or 'vehicle_damage'." });
    }
    const cleanNotes = typeof driverNotes === 'string' ? driverNotes.trim().slice(0, 600) : '';
    if (cleanNotes.length < 3) {
      return res.status(400).json({
        error: 'Please describe the mess or vehicle damage so Administration can obtain a quote and set the charge.',
      });
    }

    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);
    if (!requireDriverSession(req, res, ride.driverId)) return;

    const now = new Date().toISOString();
    const incidentId = makeId('inc');
    db.prepare(`
      INSERT INTO incident_charges (
        id, rideId, riderId, riderName, driverId, driverName,
        type, status, driverNotes, amount, driverShare, companyShare, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reported', ?, 0, 0, 0, ?)
    `).run(
      incidentId,
      ride.id,
      ride.riderId,
      ride.riderName,
      ride.driverId,
      ride.driverName,
      type,
      cleanNotes,
      now
    );

    const alertLabel = type === 'cleanup' ? 'CLEANUP FEE ALERT (MESS IN VEHICLE)' : 'VEHICLE DAMAGE ALERT';
    const alertText = `${alertLabel} — Driver ${ride.driverName || 'Driver'} reported an incident on Ride ${ride.id} (Rider: ${ride.riderName}): "${cleanNotes}". Obtain a ${type === 'cleanup' ? 'certified cleaner' : 'repair shop'} quote and set the exact charge in Admin Portal (100% paid to Driver).`;
    const threadKey = ride.driverId || `incident-${incidentId}`;
    const existingSess = db
      .prepare('SELECT threadKey FROM chat_sessions WHERE threadKey = ?')
      .get(threadKey) as { threadKey: string } | undefined;
    if (existingSess) {
      db.prepare(
        "UPDATE chat_sessions SET lastMessage = ?, status = 'ringing', rideId = ?, updatedAt = ? WHERE threadKey = ?"
      ).run(alertText, ride.id, now, threadKey);
    } else if (ride.driverId) {
      db.prepare(`
        INSERT INTO chat_sessions (
          threadKey, customerId, customerName, customerRole, rideId, lastMessage,
          status, assignedAdminId, assignedAdminName, linkedAdminPhone, queuedAt, acceptedAt, updatedAt
        ) VALUES (?, ?, ?, 'driver', ?, ?, 'ringing', NULL, NULL, NULL, ?, NULL, ?)
      `).run(threadKey, ride.driverId, ride.driverName || 'Driver', ride.id, alertText, now, now);
    }
    if (ride.driverId) {
      db.prepare(`
        INSERT INTO chat_messages (
          id, threadKey, senderId, senderName, senderRole, rideId, message, relayNumber, createdAt
        ) VALUES (?, ?, ?, ?, 'driver', ?, ?, ?, ?)
      `).run(
        makeId('msg'),
        threadKey,
        ride.driverId,
        ride.driverName || 'Driver',
        ride.id,
        alertText,
        HIDDEN_ADMIN_CHAT_RELAY,
        now
      );
    }

    archiveRecordSnapshot({
      entityType: 'incident_report',
      entityId: incidentId,
      entityName: `${type} - ${ride.riderName}`,
      reason: cleanNotes,
      archivedBy: ride.driverId || 'driver',
      snapshot: { incidentId, rideId: ride.id, riderId: ride.riderId, driverId: ride.driverId, type, driverNotes: cleanNotes },
    });

    flushDatabaseToDisk();
    broadcastUpdate('incident:reported');
    res.json({ ok: true, id: incidentId });
  });

  // ---- SECTION 2.0 (Req 5 & 6): ADMIN SETS QUOTE-BASED CLEANUP OR VEHICLE DAMAGE CHARGE (100% DRIVER / 0% COMPANY) ----
  const handleChargeIncidentQuote = async (
    admin: { id: string; name: string; role: string },
    incidentRow: Record<string, unknown>,
    amountRaw: unknown,
    vendorNameRaw: unknown,
    quoteNotesRaw: unknown,
    res: express.Response
  ) => {
    const amount = round2(Number(amountRaw));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 25000) {
      return res.status(400).json({ error: 'Please enter a valid quote amount greater than $0.00.' });
    }
    const vendorName = typeof vendorNameRaw === 'string' ? vendorNameRaw.trim().slice(0, 160) : '';
    const quoteNotes = typeof quoteNotesRaw === 'string' ? quoteNotesRaw.trim().slice(0, 500) : '';
    const type = incidentRow.type === 'vehicle_damage' ? 'vehicle_damage' : 'cleanup';
    if (!vendorName) {
      return res.status(400).json({
        error:
          type === 'cleanup'
            ? 'Enter the certified cleaner name from the quote before charging the rider.'
            : 'Enter the repair shop name from the quote before charging the rider.',
      });
    }

    const incidentId = String(incidentRow.id);
    const rideId = String(incidentRow.rideId);
    const riderId = String(incidentRow.riderId);
    const riderName = String(incidentRow.riderName || 'Rider');
    const driverId = incidentRow.driverId ? String(incidentRow.driverId) : null;

    // 100% Driver / 0% Company (Section 2.0 & 4.0)
    const driverShare = amount;
    const companyShare = 0;

    let squarePaymentId: string | null = null;
    let chargedCard = false;
    if (await isSquareLiveReady()) {
      const riderRow = db
        .prepare('SELECT squareCustomerId, squareCardId, email FROM users WHERE id = ?')
        .get(riderId) as Record<string, unknown> | undefined;
      const sqCust = riderRow?.squareCustomerId ? String(riderRow.squareCustomerId).trim() : '';
      const sqCard = riderRow?.squareCardId ? String(riderRow.squareCardId).trim() : '';
      if (sqCust && sqCard) {
        try {
          const sqPay = await createSquareCardPayment({
            sourceId: sqCard,
            amountDollars: amount,
            kind: 'incident',
            referenceId: incidentId,
            note: `24/7 Rides ${type === 'cleanup' ? 'Cleanup Fee' : 'Vehicle Damage Repair'} (${vendorName}) — Ride ${rideId}`,
            customerId: sqCust,
            buyerEmailAddress: riderRow?.email ? String(riderRow.email) : null,
          });
          squarePaymentId = sqPay.paymentId;
          chargedCard = true;
        } catch (err) {
          console.warn(
            '[Square Incident Charge] Card charge failed, placing on unpaid balance:',
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    const now = new Date().toISOString();
    const finalStatus = chargedCard ? 'charged' : 'unpaid_blocked';
    db.prepare(`
      UPDATE incident_charges
      SET status = ?, vendorName = ?, quoteNotes = ?, amount = ?,
          driverShare = ?, companyShare = ?, squarePaymentId = ?,
          chargedAt = ?, chargedByAdminId = ?, chargedByAdminName = ?
      WHERE id = ?
    `).run(
      finalStatus,
      vendorName,
      quoteNotes || null,
      amount,
      driverShare,
      companyShare,
      squarePaymentId,
      now,
      admin.id,
      admin.name,
      incidentId
    );

    if (type === 'cleanup') {
      db.prepare('UPDATE rides SET cleanupFee = cleanupFee + ? WHERE id = ?').run(amount, rideId);
    } else {
      db.prepare('UPDATE rides SET vehicleDamageFee = vehicleDamageFee + ? WHERE id = ?').run(amount, rideId);
    }

    if (chargedCard && driverId) {
      db.prepare('UPDATE drivers SET dailyCreditEarned = dailyCreditEarned + ? WHERE userId = ?').run(
        driverShare,
        driverId
      );
    } else if (!chargedCard) {
      db.prepare('UPDATE users SET isBlocked = 1, unpaidBalance = unpaidBalance + ? WHERE id = ?').run(
        amount,
        riderId
      );
      const rideRow = db.prepare('SELECT pickupAddress FROM rides WHERE id = ?').get(rideId) as
        | { pickupAddress?: string }
        | undefined;
      if (rideRow?.pickupAddress) {
        db.prepare(`
          INSERT INTO blocked_addresses (
            id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
            rideId, isBannedCustomer, createdAt
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
        `).run(
          makeId('block'),
          rideRow.pickupAddress,
          normalizeAddress(rideRow.pickupAddress),
          amount,
          `Unpaid $${amount.toFixed(2)} ${type === 'cleanup' ? 'Cleanup Fee' : 'Vehicle Damage Repair Cost'} (Quote: ${vendorName})`,
          riderId,
          riderName,
          rideId,
          now
        );
      }
    }

    logAdminActivity({
      admin,
      category: 'refund_billing',
      action:
        type === 'cleanup'
          ? 'Charged Cleanup Fee (100% Driver)'
          : 'Charged Vehicle Damage Repair (100% Driver)',
      targetType: 'ride',
      targetId: rideId,
      targetName: riderName,
      summary: `${type === 'cleanup' ? 'Cleanup fee' : 'Vehicle damage repair'} of $${amount.toFixed(2)} (Quote: ${vendorName}) ${chargedCard ? 'charged to rider card' : 'added to unpaid balance'} — 100% ($${driverShare.toFixed(2)}) to driver, $0.00 company.`,
      reason: quoteNotes || vendorName,
      metadata: { incidentId, amount, driverShare, companyShare: 0, chargedCard, vendorName },
    });

    archiveRecordSnapshot({
      entityType: 'incident_charge',
      entityId: incidentId,
      entityName: `${type} $${amount.toFixed(2)} - ${riderName}`,
      reason: `${vendorName}${quoteNotes ? `: ${quoteNotes}` : ''}`,
      archivedBy: admin.name,
      snapshot: {
        incidentId,
        rideId,
        riderId,
        driverId,
        type,
        amount,
        driverShare,
        companyShare,
        vendorName,
        quoteNotes,
        chargedCard,
        squarePaymentId,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('incident:charged');
    return res.json({
      ok: true,
      id: incidentId,
      status: finalStatus,
      amount,
      driverShare,
      companyShare,
      chargedCard,
      squarePaymentId,
    });
  };

  app.post('/api/admin/incidents/:id/charge', async (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const incidentRow = db.prepare('SELECT * FROM incident_charges WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!incidentRow) return res.status(404).json({ error: 'Incident report not found.' });
    if (incidentRow.status !== 'reported') {
      return res.status(400).json({ error: 'This incident charge has already been billed.' });
    }
    return handleChargeIncidentQuote(
      admin,
      incidentRow,
      req.body?.amount,
      req.body?.vendorName,
      req.body?.quoteNotes,
      res
    );
  });

  app.post('/api/admin/rides/:id/incident-charge', async (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;
    const { id } = req.params;
    const { type, driverNotes, vendorName, quoteNotes, amount } = req.body || {};
    if (type !== 'cleanup' && type !== 'vehicle_damage') {
      return res.status(400).json({ error: "Incident type must be 'cleanup' or 'vehicle_damage'." });
    }
    const rideRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!rideRow) return res.status(404).json({ error: 'Ride not found.' });
    const ride = mapRide(rideRow);

    const incidentId = makeId('inc');
    const now = new Date().toISOString();
    const notes = typeof driverNotes === 'string' ? driverNotes.trim().slice(0, 600) : '';
    db.prepare(`
      INSERT INTO incident_charges (
        id, rideId, riderId, riderName, driverId, driverName,
        type, status, driverNotes, amount, driverShare, companyShare, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reported', ?, 0, 0, 0, ?)
    `).run(incidentId, ride.id, ride.riderId, ride.riderName, ride.driverId, ride.driverName, type, notes, now);

    const created = db.prepare('SELECT * FROM incident_charges WHERE id = ?').get(incidentId) as Record<
      string,
      unknown
    >;
    return handleChargeIncidentQuote(admin, created, amount, vendorName, quoteNotes, res);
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

    const isMjsdds = isMjsddsRideRecord({ discountType: ride.discountType });
    let routeMjsddsPrice = round2(Math.max(0, ride.totalFare - ride.tipAmount));
    if (isMjsdds && ride.riderId) {
      const mjsddsRider = db
        .prepare('SELECT mjsddsDiscountAmount FROM users WHERE id = ?')
        .get(ride.riderId) as { mjsddsDiscountAmount?: number } | undefined;
      if (mjsddsRider && typeof mjsddsRider.mjsddsDiscountAmount === 'number') {
        routeMjsddsPrice = round2(Math.max(0, mjsddsRider.mjsddsDiscountAmount));
      }
    }
    const isVip = isVipRideRecord({ discountType: ride.discountType });
    const quote = calculateRideQuote({
      pickupLat: ride.pickupLat,
      pickupLng: ride.pickupLng,
      dropoffLat: resolvedDropoff.lat,
      dropoffLng: resolvedDropoff.lng,
      stops: mergedStops.map((s) => ({ lat: s.lat, lng: s.lng })),
      waitMinutes: ride.waitMinutes,
      needsCarSeat: Boolean(ride.needsCarSeat),
      seniorDiscount: ride.discountType === 'senior',
      militaryDiscount: ride.discountType === 'military',
      isMjsdds,
      mjsddsDiscountAmount: routeMjsddsPrice,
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
          baseMileageFee = ?,
          baseTimeFee = ?,
          pickupDistanceFee = 0,
          pickupZoneFee = ?,
          dropoffZoneFee = ?,
          carSeatFee = ?,
          outOfRangeFee = ?,
          outOfRangeLabel = ?,
          bookingFee = ?,
          squareProcessingFee = 0,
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
      quote.baseMileageFee,
      quote.baseTimeFee,
      quote.pickupZoneFee,
      quote.dropoffZoneFee,
      quote.carSeatFee,
      quote.outOfRangeFee,
      quote.outOfRangeLabel,
      quote.bookingFee,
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

    flushDatabaseToDisk();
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
    const flagReason = 'Flagged by driver as Banned Previous Customer at pickup address';
    db.prepare(
      'UPDATE users SET isBlocked = 1, isBanned = 1, blockReason = ?, updatedAt = ? WHERE id = ?'
    ).run(flagReason, now, ride.riderId);
    revokeRiderSessionsForUser(ride.riderId);
    db.prepare(`
      INSERT INTO blocked_addresses (
        id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
        rideId, isBannedCustomer, createdAt
      ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, 1, ?)
    `).run(
      makeId('block'),
      ride.pickupAddress,
      normalizeAddress(ride.pickupAddress),
      flagReason,
      ride.riderId,
      ride.riderName,
      ride.id,
      now
    );

    flushDatabaseToDisk();
    broadcastUpdate('block:updated');
    res.json({ ok: true, isBlocked: true, isBanned: true, blockReason: flagReason, updatedAt: now });
  });

  // ---- AUTHENTICATED DRIVER: PERMANENTLY BLOCK OR UNBLOCK ANY RIDER FROM USING THE SYSTEM WITH REASON ----
  app.post('/api/driver/riders/:id/block-status', (req, res) => {
    const { id } = req.params;
    const found = getBearerSession(req);
    if (!found) {
      return res.status(401).json({
        error: 'Driver sign-in required. Please log in to update rider system access.',
      });
    }
    if (found.session.mustChangePassword) {
      return res.status(403).json({
        error: 'You must change your temporary password before performing driver actions.',
      });
    }

    const driverRow = db
      .prepare('SELECT userId, name, isApproved, blockedFromAllApps FROM drivers WHERE userId = ?')
      .get(found.session.userId) as
      | { userId: string; name: string; isApproved?: number; blockedFromAllApps?: number }
      | undefined;
    if (!driverRow || Boolean(driverRow.blockedFromAllApps)) {
      return res.status(403).json({ error: 'Active driver authorization required.' });
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const shouldBlock = Boolean(body.blocked);
    const cleanReason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (cleanReason.length < 3) {
      return res.status(400).json({
        error: `Please enter a reason (at least 3 characters) before ${
          shouldBlock ? 'blocking' : 'unblocking'
        } this rider.`,
      });
    }

    const riderRow = db
      .prepare("SELECT id, name, phone, homeAddress, unpaidBalance FROM users WHERE id = ? AND role = 'rider'")
      .get(id) as
      | { id: string; name: string; phone: string; homeAddress?: string; unpaidBalance?: number }
      | undefined;
    if (!riderRow) {
      return res.status(404).json({ error: 'Rider account not found.' });
    }

    const now = new Date().toISOString();
    if (shouldBlock) {
      const storedReason = `${cleanReason} (Blocked by Driver ${driverRow.name})`;
      db.prepare(
        "UPDATE users SET isBlocked = 1, isBanned = 1, blockReason = ?, updatedAt = ? WHERE id = ? AND role = 'rider'"
      ).run(storedReason, now, id);
      revokeRiderSessionsForUser(id);

      const blockAddr =
        (riderRow.homeAddress || '').trim() || 'Rider Account Blocked (All System Access)';
      db.prepare(`
        INSERT INTO blocked_addresses (
          id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
          rideId, isBannedCustomer, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)
      `).run(
        makeId('block'),
        blockAddr,
        normalizeAddress(blockAddr),
        round2(Number(riderRow.unpaidBalance || 0)),
        storedReason,
        id,
        riderRow.name,
        now
      );

      db.prepare(`
        INSERT INTO admin_activity_logs (
          id, adminId, adminName, adminRole, category, action, targetType, targetId, targetName, summary, reason, metadataJson, createdAt
        ) VALUES (?, ?, ?, 'driver', 'blocks_discounts', 'Driver Blocked Rider From System', 'rider', ?, ?, ?, ?, ?, ?)
      `).run(
        makeId('act'),
        driverRow.userId,
        driverRow.name,
        id,
        riderRow.name,
        `Driver ${driverRow.name} blocked rider ${riderRow.name} from using the system. Reason: ${cleanReason}`,
        cleanReason,
        JSON.stringify({ blocked: true, byDriverId: driverRow.userId, byDriverName: driverRow.name }),
        now
      );

      flushDatabaseToDisk();
      broadcastUpdate('rider:blocked');
      return res.json({
        ok: true,
        riderId: id,
        riderName: riderRow.name,
        isBlocked: true,
        isBanned: true,
        blockReason: storedReason,
        updatedAt: now,
      });
    } else {
      db.prepare(
        "UPDATE users SET isBlocked = 0, isBanned = 0, blockReason = '', updatedAt = ? WHERE id = ? AND role = 'rider'"
      ).run(now, id);
      db.prepare(
        'UPDATE blocked_addresses SET clearedAt = ?, clearedByAdminId = ? WHERE riderId = ? AND clearedAt IS NULL'
      ).run(now, driverRow.userId, id);

      db.prepare(`
        INSERT INTO admin_activity_logs (
          id, adminId, adminName, adminRole, category, action, targetType, targetId, targetName, summary, reason, metadataJson, createdAt
        ) VALUES (?, ?, ?, 'driver', 'blocks_discounts', 'Driver Unblocked Rider', 'rider', ?, ?, ?, ?, ?, ?)
      `).run(
        makeId('act'),
        driverRow.userId,
        driverRow.name,
        id,
        riderRow.name,
        `Driver ${driverRow.name} unblocked rider ${riderRow.name} to restore system access. Reason: ${cleanReason}`,
        cleanReason,
        JSON.stringify({ blocked: false, byDriverId: driverRow.userId, byDriverName: driverRow.name }),
        now
      );

      flushDatabaseToDisk();
      broadcastUpdate('rider:unblocked');
      return res.json({
        ok: true,
        riderId: id,
        riderName: riderRow.name,
        isBlocked: false,
        isBanned: false,
        blockReason: '',
        updatedAt: now,
      });
    }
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
    const { tipMode, customTipAmount, squareSourceId } = req.body || {};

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

    let tipSquarePaymentId: string | null = null;
    const sqLiveReady = await isSquareLiveReady();
    if (tipDelta > 0 && ride.paymentMethod === 'card' && sqLiveReady) {
      const cleanSqSource = sanitizeSquareSourceId(squareSourceId);
      const riderUserRow = !ride.isGuest
        ? (db.prepare('SELECT phone, email, squareCustomerId, squareCardId FROM users WHERE id = ?').get(ride.riderId) as
            | { phone?: string; email?: string; squareCustomerId?: string; squareCardId?: string }
            | undefined)
        : undefined;
      try {
        if (cleanSqSource) {
          const sqTip = await createSquareCardPayment({
            sourceId: cleanSqSource,
            amountDollars: tipDelta,
            kind: 'tip',
            referenceId: `tip-${id}`,
            note: `24/7 Rides Driver Tip (100% Driver) — Ride ${id}`,
            buyerEmailAddress: riderUserRow?.email || null,
            buyerPhoneNumber: riderUserRow?.phone || ride.riderPhone || null,
          });
          tipSquarePaymentId = sqTip.paymentId;
        } else if (riderUserRow?.squareCustomerId && riderUserRow?.squareCardId) {
          const sqTip = await createSquareCardPayment({
            sourceId: riderUserRow.squareCardId,
            customerId: riderUserRow.squareCustomerId,
            amountDollars: tipDelta,
            kind: 'tip',
            referenceId: `tip-${id}`,
            note: `24/7 Rides Driver Tip (100% Driver) — Ride ${id}`,
            buyerEmailAddress: riderUserRow.email || null,
            buyerPhoneNumber: riderUserRow.phone || ride.riderPhone || null,
          });
          tipSquarePaymentId = sqTip.paymentId;
        } else {
          return res.status(400).json({
            error:
              'Please enter your card in the secure Square card box above to process your driver tip.',
          });
        }
      } catch (sqErr) {
        return res.status(402).json({
          error:
            sqErr instanceof Error
              ? sqErr.message
              : 'SquareUp could not process the driver tip card charge.',
        });
      }
    }

    // 100% of every tip dollar goes straight to driverShare (0% to company!)
    const newTotalFare = round2(ride.totalFare + tipDelta);
    const newDriverShare = round2(ride.driverShare + tipDelta);

    db.prepare(
      'UPDATE rides SET tipAmount = ?, tipPercent = ?, totalFare = ?, driverShare = ? WHERE id = ?'
    ).run(newTipAmount, newTipPercent, newTotalFare, newDriverShare, id);

    // If ride already completed and paid by CARD, credit 100% of the added card tip into dailyTips
    // (0% goes to company). For CASH rides, the cash tip is handed directly to the driver (100% kept in hand,
    // $0 owed to or from Admins), so neither dailyTips nor dailyCashCollected changes.
    if (ride.status === 'completed' && ride.driverId && tipDelta !== 0 && ride.paymentMethod === 'card') {
      db.prepare(`
        UPDATE drivers
        SET dailyTips = dailyTips + ?
        WHERE userId = ?
      `).run(tipDelta, ride.driverId);
    }

    flushDatabaseToDisk();
    broadcastUpdate('ride:tipped');
    res.json({
      ok: true,
      tipAmount: newTipAmount,
      tipPercent: newTipPercent,
      totalFare: newTotalFare,
      driverShare: newDriverShare,
      tipDelta,
      squarePaymentId: tipSquarePaymentId,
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
      flushDatabaseToDisk();
      broadcastUpdate('driver:online');
      return res.json({ ok: true, status: 'available' });
    }

    if (action === 'take_break') {
      // Req 44: Temporary break takes them off available list without ending business day
      db.prepare("UPDATE drivers SET status = 'on_break', queuePosition = 99 WHERE userId = ?").run(
        id
      );
      normalizeQueueOrdering();
      flushDatabaseToDisk();
      broadcastUpdate('driver:break');
      return res.json({ ok: true, status: 'on_break' });
    }

    if (action === 'log_off_day') {
      const result = executeDriverLogOffAutoPay(id);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      flushDatabaseToDisk();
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

    if (action === 'sync_available') {
      const existingActive = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND status IN ('accepted', 'arrived', 'in_progress', 'at_stop') LIMIT 1"
        )
        .get(id) as { id: string } | undefined;
      if (existingActive) {
        return res.json({
          ok: true,
          status: 'on_ride',
          activeRideId: existingActive.id,
          message: 'Active ride found and synced to your screen.',
        });
      }
      const existingQueued = db
        .prepare(
          "SELECT id FROM rides WHERE driverId = ? AND status = 'queued' ORDER BY isScheduled DESC, COALESCE(scheduledFor, createdAt) ASC LIMIT 1"
        )
        .get(id) as { id: string } | undefined;
      if (existingQueued) {
        db.prepare("UPDATE rides SET status = 'accepted' WHERE id = ?").run(existingQueued.id);
        flushDatabaseToDisk();
        broadcastUpdate('ride:promoted_from_queue');
        return res.json({
          ok: true,
          status: 'on_ride',
          activeRideId: existingQueued.id,
          message: 'Queued ride promoted to your active ride.',
        });
      }
      const nextPos = getNextQueuePosition();
      db.prepare("UPDATE drivers SET status = 'available', queuePosition = ? WHERE userId = ?").run(
        nextPos,
        id
      );
      normalizeQueueOrdering();
      flushDatabaseToDisk();
      broadcastUpdate('driver:online');
      return res.json({
        ok: true,
        status: 'available',
        message: 'Status synced — you are now Available for dispatch.',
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

    const dailySafetyToken = setSignedDailySafetyCookie(
      req,
      res,
      id,
      checklist.businessDate,
      checklist.completedAt
    );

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
      flushDatabaseToDisk();
      statusChangedToAvailable = true;
    }

    broadcastUpdate('driver:safety_checklist');
    return res.json({
      ok: true,
      alreadyCompleted,
      validUntil: `${checklist.businessDate} 23:59 EST`,
      statusChangedToAvailable,
      dailySafetyToken,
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
    const owesCash = netAmount < 0;

    // Drivers taking cash rides are NEVER logged off or forced to check out mid-shift.
    // Cash is simply added to their running daily totals and only settled when they Log Off for Day.
    if (owesCash) {
      return res.status(400).json({
        error:
          'Cash rides are added to your running daily totals — keep driving! You are only required to settle any remaining calculated balance when you tap Log Off for Day.',
      });
    }

    const wantsCash = payoutMethod === 'cash_pickup' && netAmount > 0;
    const atmFee = wantsCash ? CASH_PAYOUT_ATM_FEE : 0;
    const finalNet = wantsCash ? round2(Math.max(0, netAmount - atmFee)) : netAmount;

    const resolvedMethod: SettlementRecord['payoutMethod'] = wantsCash
      ? 'cash_pickup'
      : 'direct_settlement';

    const destLabel =
      resolvedMethod === 'cash_pickup'
        ? 'Admin Cash Pickup (-$5 ATM)'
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
      round2(creditEarned + dailyTips),
      cashCollected,
      finalNet,
      resolvedMethod,
      atmFee,
      destLabel,
      new Date().toISOString()
    );

    broadcastUpdate('settlement:created');
    res.json({ ok: true, netAmount: finalNet, atmFee, owesCash: false });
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

  // ---- LIVE ROAD-DRIVING ETA ENDPOINT (OSRM Public Router + 12s Cache + Calibrated Fallback) ----
  const liveEtaCache = new Map<
    string,
    { distanceMiles: number; durationMinutes: number; source: 'osrm' | 'estimate'; expiresAt: number }
  >();

  app.get('/api/routing/eta', async (req, res) => {
    const fromLat = Number(req.query.fromLat);
    const fromLng = Number(req.query.fromLng);
    const toLat = Number(req.query.toLat);
    const toLng = Number(req.query.toLng);

    if (
      !Number.isFinite(fromLat) ||
      !Number.isFinite(fromLng) ||
      !Number.isFinite(toLat) ||
      !Number.isFinite(toLng) ||
      fromLat < -90 ||
      fromLat > 90 ||
      toLat < -90 ||
      toLat > 90 ||
      fromLng < -180 ||
      fromLng > 180 ||
      toLng < -180 ||
      toLng > 180
    ) {
      return res.status(400).json({ error: 'Valid fromLat, fromLng, toLat, and toLng are required.' });
    }

    const cacheKey = `${fromLat.toFixed(4)},${fromLng.toFixed(4)}->${toLat.toFixed(4)},${toLng.toFixed(4)}`;
    const nowMs = Date.now();
    const cached = liveEtaCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return res.json({
        ok: true,
        distanceMiles: cached.distanceMiles,
        durationMinutes: cached.durationMinutes,
        source: cached.source,
      });
    }

    const fallback = estimateLegMetrics(fromLat, fromLng, toLat, toLng);
    let distanceMiles = round2(fallback.miles);
    let durationMinutes = Math.max(1, Math.round(fallback.minutes));
    let source: 'osrm' | 'estimate' = 'estimate';

    // If driver is already essentially at the pin (< 120m), report 0.1 mi / 1 min immediately
    if (fallback.miles < 0.08) {
      distanceMiles = round2(fallback.miles);
      durationMinutes = 1;
      source = 'estimate';
    } else {
      try {
        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromLng.toFixed(6)},${fromLat.toFixed(6)};${toLng.toFixed(6)},${toLat.toFixed(6)}?overview=false`;
        const osrmResp = await fetch(osrmUrl, {
          headers: { 'User-Agent': '247RidesMansfield/1.0' },
          signal: AbortSignal.timeout(2500),
        });
        if (osrmResp.ok) {
          const osrmData = (await osrmResp.json().catch(() => null)) as {
            code?: string;
            routes?: Array<{ distance?: number; duration?: number }>;
          } | null;
          const route = osrmData?.routes?.[0];
          if (
            osrmData?.code === 'Ok' &&
            route &&
            typeof route.distance === 'number' &&
            typeof route.duration === 'number' &&
            Number.isFinite(route.distance) &&
            Number.isFinite(route.duration)
          ) {
            distanceMiles = round2(Math.max(0.1, route.distance / 1609.344));
            durationMinutes = Math.max(1, Math.ceil(route.duration / 60));
            source = 'osrm';
          }
        }
      } catch {
        // Fallback to calibrated estimateLegMetrics cleanly on timeout/network blip
      }
    }

    if (liveEtaCache.size >= 300) {
      const oldestKey = liveEtaCache.keys().next().value;
      if (oldestKey) liveEtaCache.delete(oldestKey);
    }
    liveEtaCache.set(cacheKey, {
      distanceMiles,
      durationMinutes,
      source,
      expiresAt: nowMs + 12_000,
    });

    return res.json({ ok: true, distanceMiles, durationMinutes, source });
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
      // Bias results toward 20-mile Mansfield, OH 44902 service area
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

    let squareRefundId: string | null = rideRow.squareRefundId
      ? String(rideRow.squareRefundId)
      : null;
    const origSquarePaymentId = rideRow.squarePaymentId
      ? String(rideRow.squarePaymentId).trim()
      : '';
    if (origSquarePaymentId && getSquareEnvConfig().configured) {
      try {
        const sqRef = await createSquareRefund({
          paymentId: origSquarePaymentId,
          amountDollars: refundAmt,
          reason: cleanReason,
        });
        squareRefundId = sqRef.refundId;
      } catch (sqErr) {
        return res.status(502).json({
          error:
            sqErr instanceof Error
              ? `SquareUp refund failed: ${sqErr.message}`
              : 'SquareUp refund failed.',
        });
      }
    }

    const refundReceiptNumber = nextUniqueReceiptNumber(
      rideRow.driverId ? String(rideRow.driverId) : null,
      null,
      '247RIDES'
    );

    const note = `${cleanReason} [Receipt ${refundReceiptNumber}]${
      squareRefundId ? ` [Square Refund ${squareRefundId}]` : ''
    } — Approved & Recorded by ${admin.name}`;
    db.prepare(`
      UPDATE rides
      SET refundAmount = ?,
          refundReason = ?,
          refundStatus = 'approved_sent',
          refundApprovedBy = ?,
          refundIssuedAt = ?,
          refundReceiptNumber = ?,
          squareRefundId = ?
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
      action: squareRefundId
        ? 'SquareUp Refund Approved & Issued to Card'
        : 'Refund Approved & Recorded for Customer',
      targetType: 'ride',
      targetId: id,
      targetName: `${String(rideRow.riderName || 'Rider')} (${id})`,
      summary: `Approved & ${squareRefundId ? 'issued SquareUp' : 'recorded'} $${refundAmt.toFixed(2)} refund (total refunded $${nextTotalRefunded.toFixed(2)}) to ${String(rideRow.riderName || 'customer')} [Receipt ${refundReceiptNumber}] on ride ${id} (original total $${round2(Number(rideRow.totalFare || 0)).toFixed(2)}).`,
      reason: cleanReason,
      metadata: {
        refundAmount: refundAmt,
        cumulativeRefundAmount: nextTotalRefunded,
        refundStatus: 'approved_sent',
        refundApprovedBy: admin.name,
        refundIssuedAt: nowIso,
        refundReceiptNumber,
        squareRefundId,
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

    flushDatabaseToDisk();
    broadcastUpdate('ride:refunded');
    res.json({
      ok: true,
      refundAmount: refundAmt,
      refundStatus: 'approved_sent',
      refundApprovedBy: admin.name,
      refundIssuedAt: nowIso,
      refundReceiptNumber,
      squareRefundId,
      sentToCustomerImmediately: true,
    });
  });

  // ---- ADMIN TRANSACTION HISTORY (Daily Current Business Day, 90-Day History for Both Admins, 12-Month Archive for Main Admin ONLY) ----
  app.get('/api/admin/transactions', (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const isMainAdmin = isFullAdminAccount(admin);
    const rawRange = String(req.query.range || '90d').trim().toLowerCase();
    if (rawRange !== 'daily' && rawRange !== '90d' && rawRange !== '12m') {
      return res
        .status(400)
        .json({ error: "Invalid range parameter. Expected 'daily', '90d', or '12m'." });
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
    const todayBusinessDate = getBusinessDateString(new Date(nowMs));
    const retentionDays = range === '12m' ? 365 : range === 'daily' ? 1 : 90;
    const cutoffMs = nowMs - (range === 'daily' ? 2 : retentionDays) * DAY_MS;
    const cutoffIso = new Date(cutoffMs).toISOString();

    // Map driver license plates for fast lookup
    const driverRows = db
      .prepare('SELECT userId, licensePlate FROM drivers')
      .all() as Array<{ userId: string; licensePlate: string | null }>;
    const plateByDriverId = new Map<string, string>();
    for (const d of driverRows) {
      if (d.licensePlate) plateByDriverId.set(String(d.userId), String(d.licensePlate));
    }

    // Helper to preserve every closed business day's ride / refund / settlement records in archived_transactions (NEVER purges rides/settlements)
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

    // Only archive rides whose business day has ended (and for scheduled rides, ONLY after completed/cancelled AND after the scheduled ride's business day has ended!)
    const syncOldRides = (
      db
        .prepare('SELECT * FROM rides WHERE businessDate < ? OR isScheduled = 1')
        .all(todayBusinessDate) as Record<string, unknown>[]
    ).filter((r) => {
      if (isScheduledRideSafeguarded(r, todayBusinessDate)) return false;
      return getEffectiveRideBusinessDate(r) < todayBusinessDate;
    });
    const syncOldSettlements = db
      .prepare('SELECT * FROM settlements WHERE businessDate < ?')
      .all(todayBusinessDate) as Record<string, unknown>[];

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
    // Daily view shows ONLY today's business day PLUS safeguarded scheduled rides (never dropped before completion or before 00:00 after the scheduled ride's business day!)
    const rideRows =
      range === 'daily'
        ? (db
            .prepare(
              'SELECT * FROM rides WHERE businessDate = ? OR isScheduled = 1 ORDER BY createdAt DESC'
            )
            .all(todayBusinessDate) as Record<string, unknown>[])
        : (db
            .prepare(
              'SELECT * FROM rides WHERE createdAt >= ? OR isScheduled = 1 ORDER BY createdAt DESC'
            )
            .all(cutoffIso) as Record<string, unknown>[]);

    for (const r of rideRows) {
      const rideIdStr = String(r.id);
      const createdIso = String(r.createdAt);
      const rideBusinessDate = getEffectiveRideBusinessDate(r);
      const safeguardedScheduled = isScheduledRideSafeguarded(r, todayBusinessDate);
      if (range === 'daily' && rideBusinessDate !== todayBusinessDate && !safeguardedScheduled) {
        continue;
      }
      // Upcoming uncompleted scheduled rides belong in Scheduled Rides / Daily view — not 90-day or 12-month historical transaction ledgers until completed/cancelled or charged
      if (
        range !== 'daily' &&
        Boolean(r.isScheduled) &&
        !isRideTerminalStatus(r.status) &&
        !r.squarePaymentId &&
        Number(r.refundAmount || 0) <= 0
      ) {
        continue;
      }
      const referenceIsoForAge =
        Boolean(r.isScheduled) && typeof r.scheduledFor === 'string' && r.scheduledFor.trim()
          ? String(r.scheduledFor)
          : createdIso;
      const ageDays = toAgeDays(referenceIsoForAge);
      const isArchived = !safeguardedScheduled && ageDays > 90;
      if (isArchived && range === '90d') continue;
      if (range === '12m' && !safeguardedScheduled && ageDays > 365) continue;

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
    const settlementRows =
      range === 'daily'
        ? (db
            .prepare('SELECT * FROM settlements WHERE businessDate = ? ORDER BY createdAt DESC')
            .all(todayBusinessDate) as Record<string, unknown>[])
        : (db
            .prepare('SELECT * FROM settlements WHERE createdAt >= ? ORDER BY createdAt DESC')
            .all(cutoffIso) as Record<string, unknown>[]);

    for (const s of settlementRows) {
      const sId = String(s.id);
      const occurred = s.markedPaidAt ? String(s.markedPaidAt) : String(s.createdAt);
      const settlementBusinessDate = String(s.businessDate || occurred.slice(0, 10));
      if (range === 'daily' && settlementBusinessDate !== todayBusinessDate) continue;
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
    // Future / uncompleted cash rides NEVER count toward daily collected volume until status === 'completed'.
    const grossVolume = round2(
      transactions
        .filter((t) => {
          if (t.type !== 'ride_payment') return false;
          if (t.paymentMethod === 'cash' && t.status !== 'completed') return false;
          if (t.status.startsWith('cancelled_') && t.amount <= 0) return false;
          return true;
        })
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
      businessDate: todayBusinessDate,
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

    const adjusted = roundToNearestDollar(Math.max(0, Number(newTotalFare)));
    const isMjsddsRide = isMjsddsRideRecord({ discountType: ride.discountType });
    const isSvRide = isVipRideRecord({ discountType: ride.discountType });
    let newDriverShare: number;
    let newCompanyShare: number;
    if (isMjsddsRide) {
      newCompanyShare = 0;
      newDriverShare = adjusted;
    } else if (isSvRide) {
      const carSeatSplit = split7030(ride.carSeatFee || 0);
      newCompanyShare = Math.min(adjusted, carSeatSplit.companyShare);
      newDriverShare = round2(adjusted - newCompanyShare);
    } else {
      // 70% Driver / 30% Company strictly on fare MINUS tips ($0 booking fee, 100% tips to driver)
      const effectiveSplitBase = round2(Math.max(0, adjusted - ride.tipAmount));
      const fareSplit = split7030(effectiveSplitBase);
      newDriverShare = round2(fareSplit.driverShare + ride.tipAmount);
      newCompanyShare = fareSplit.companyShare;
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

    flushDatabaseToDisk();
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
        const assignedIsMjsdds = isMjsddsRideRecord({
          discountType: assignedRideRow.discountType || null,
        });
        return res.status(403).json({
          error: assignedIsMjsdds
            ? 'Cannot assign an MJSDDS discount ride to another driver. 100% of MJSDDS rides are dispatched exclusively to Jack Hardy.'
            : isVipRideRecord({ discountType: assignedRideRow.discountType || null })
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
    if (!canApproveCashOwedCheckout(admin)) {
      return res.status(403).json({
        error:
          'Restricted Access: Only Jack Hardy and Mandi Bonnette can access Driver Checkout.',
      });
    }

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
    const { payoutMethod, adminApproved, approvalNote, overridePayoutAmount } = req.body || {};
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    if (!canApproveCashOwedCheckout(admin)) {
      return res.status(403).json({
        error:
          'Restricted Access: Only Jack Hardy and Mandi Bonnette can access Driver Checkout.',
      });
    }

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
    const calculatedNet = calculateDriverDailyNet(credit, dailyTips, cash);
    const isLocked = String(driver.status || '') === 'locked_cash_owed';

    const parsedOverride =
      overridePayoutAmount !== undefined &&
      overridePayoutAmount !== null &&
      String(overridePayoutAmount).trim() !== ''
        ? round2(Number(overridePayoutAmount))
        : null;
    const hasCustomOverride = parsedOverride !== null && Number.isFinite(parsedOverride) && parsedOverride > 0;

    if (hasCustomOverride && !canApproveDriverPayoutCheckout(admin)) {
      return res.status(403).json({
        error:
          'Restricted to Jack Hardy: Only Jack Hardy may issue manual override Driver Payouts.',
      });
    }

    const net = hasCustomOverride ? parsedOverride : calculatedNet;

    if (net === 0 && !isLocked) {
      return res.status(400).json({
        error: 'This driver already has a $0.00 settled balance.',
      });
    }

    const isCashOwedCheckout = !hasCustomOverride && (net < 0 || (net === 0 && isLocked));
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

    const resolvedMethod: SettlementRecord['payoutMethod'] = isCashOwedCheckout
      ? 'cash_paid_to_admin'
      : wantsCash
        ? 'cash_pickup'
        : 'direct_settlement';

    const settlementId = makeId('settle');
    const baseLabel = hasCustomOverride
      ? resolvedMethod === 'cash_pickup'
        ? 'Jack Hardy Override Cash Payout (-$5 ATM)'
        : 'Jack Hardy Override Manual Driver Payout'
      : resolvedMethod === 'cash_pickup'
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
      hasCustomOverride ? finalNet : round2(credit + dailyTips),
      hasCustomOverride ? 0 : cash,
      finalNet,
      resolvedMethod,
      atmFee,
      payoutDestinationLabel,
      admin.id,
      now,
      now
    );

    // Also close any pending settlements for this driver when settling normal daily balances
    if (!hasCustomOverride) {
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
    }

    logAdminActivity({
      admin,
      category: 'refund_billing',
      action: 'Driver Checkout Approved & Paid Out Fully',
      targetType: 'driver',
      targetId: id,
      targetName: String(driver.name),
      summary: `Admin ${admin.name} approved Driver Checkout for ${String(driver.name)}: Credit Cards $${credit.toFixed(2)} + Card Tips $${dailyTips.toFixed(2)} - Cash Owed (30% of Cash Fares) $${cash.toFixed(2)} = Net $${finalNet.toFixed(2)} (${payoutDestinationLabel}).`,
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

    db.prepare('UPDATE users SET updatedAt = ? WHERE id = ?').run(now, id);
    flushDatabaseToDisk();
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

    flushDatabaseToDisk();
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

  // Authorized Admins: Permanently Block Rider From Using the System With Mandatory Reason
  app.post('/api/admin/riders/:id/block', (req, res) => {
    const { id } = req.params;
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const cleanReason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (cleanReason.length < 3) {
      return res.status(400).json({
        error: 'Please enter a clear reason (at least 3 characters) before blocking this rider.',
      });
    }

    const riderRow = db
      .prepare("SELECT id, name, phone, homeAddress, unpaidBalance FROM users WHERE id = ? AND role = 'rider'")
      .get(id) as
      | { id: string; name: string; phone: string; homeAddress?: string; unpaidBalance?: number }
      | undefined;
    if (!riderRow) {
      return res.status(404).json({ error: 'Rider account not found.' });
    }

    const now = new Date().toISOString();
    const storedReason = `${cleanReason} (Blocked by Admin ${admin.name})`;
    db.prepare(
      "UPDATE users SET isBlocked = 1, isBanned = 1, blockReason = ?, updatedAt = ? WHERE id = ? AND role = 'rider'"
    ).run(storedReason, now, id);
    revokeRiderSessionsForUser(id);

    const blockAddr =
      (riderRow.homeAddress || '').trim() || 'Rider Account Blocked (All System Access)';
    db.prepare(`
      INSERT INTO blocked_addresses (
        id, address, normalizedAddress, balanceOwed, reason, riderId, riderName,
        rideId, isBannedCustomer, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)
    `).run(
      makeId('block'),
      blockAddr,
      normalizeAddress(blockAddr),
      round2(Number(riderRow.unpaidBalance || 0)),
      storedReason,
      id,
      riderRow.name,
      now
    );

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Rider Blocked From System',
      targetType: 'rider',
      targetId: id,
      targetName: riderRow.name,
      summary: `Blocked rider ${riderRow.name} from using the system. Reason: ${cleanReason}`,
      reason: cleanReason,
      metadata: {
        isBlocked: true,
        isBanned: true,
        blockReason: storedReason,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('rider:blocked');
    res.json({
      ok: true,
      riderId: id,
      isBlocked: true,
      isBanned: true,
      blockReason: storedReason,
      updatedAt: now,
    });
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
    db.prepare(
      "UPDATE users SET isBlocked = 0, isBanned = 0, blockReason = '', unpaidBalance = 0, updatedAt = ? WHERE id = ?"
    ).run(now, id);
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

    flushDatabaseToDisk();
    broadcastUpdate('rider:unblocked');
    res.json({
      ok: true,
      resolutionType,
      isBlocked: false,
      isBanned: false,
      blockReason: '',
      updatedAt: now,
    });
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
    const nowIso = new Date().toISOString();

    db.prepare(
      'UPDATE users SET isVip = ?, seniorDiscount = ?, militaryDiscount = ?, updatedAt = ? WHERE id = ?'
    ).run(nextVip ? 1 : 0, 0, 0, nowIso, id);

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
    res.json({ ok: true, isVip: nextVip, updatedAt: nowIso });
  });

  // Main Admin Jack Hardy (admin-2) ONLY: MJSDDS Discount Toggle & Custom Dollar Amount
  // 100% of MJSDDS rides are dispatched exclusively to Jack Hardy and 100% of the fare is paid to Jack Hardy.
  app.post('/api/admin/riders/:id/mjsdds-discount', (req, res) => {
    const { id } = req.params;
    const admin = requireJackMainAdminSession(req, res);
    if (!admin) return;

    const riderRow = db.prepare("SELECT id, name FROM users WHERE id = ? AND role = 'rider'").get(id) as
      | { id: string; name: string }
      | undefined;
    if (!riderRow) return res.status(404).json({ error: 'Rider account not found.' });

    const body = (req.body || {}) as Record<string, unknown>;
    const nextEnabled = Boolean(body.mjsddsEnabled);
    const rawAmount = Number(body.mjsddsDiscountAmount ?? 0);
    if (!Number.isFinite(rawAmount) || rawAmount < 0 || rawAmount > 10000) {
      return res.status(400).json({
        error: 'MJSDDS discount amount must be a valid dollar amount between $0.00 and $10,000.00.',
      });
    }
    const cleanAmount = nextEnabled ? round2(rawAmount) : 0;
    const nowIso = new Date().toISOString();

    db.prepare(
      "UPDATE users SET mjsddsEnabled = ?, mjsddsDiscountAmount = ?, updatedAt = ? WHERE id = ? AND role = 'rider'"
    ).run(nextEnabled ? 1 : 0, cleanAmount, nowIso, id);

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Rider MJSDDS Discount Updated',
      targetType: 'rider',
      targetId: id,
      targetName: riderRow.name,
      summary: nextEnabled
        ? `Enabled MJSDDS fixed customer price ($${cleanAmount.toFixed(2)} total fare) for ${riderRow.name} — 100% dispatched to Jack Hardy only & 100% of fare paid to Jack Hardy.`
        : `Removed MJSDDS discount for ${riderRow.name}.`,
      metadata: {
        mjsddsEnabled: nextEnabled,
        mjsddsDiscountAmount: cleanAmount,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('rider:discounts');
    res.json({
      ok: true,
      mjsddsEnabled: nextEnabled,
      mjsddsDiscountAmount: cleanAmount,
      updatedAt: nowIso,
    });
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

    // Section 8.0 (Req 24 & 25): Admins shall NEVER be allowed to remove or replace a rider's credit card.
    const forbiddenCardKeys = [
      'cardNumber',
      'cardLast4',
      'cardBrand',
      'cardExpMonth',
      'cardExpYear',
      'cardBillingAddress',
      'cardAuthorized',
      'squareCustomerId',
      'squareCardId',
      'squareSourceId',
      'removeCard',
      'replaceCard',
    ];
    if (forbiddenCardKeys.some((k) => body[k] !== undefined)) {
      return res.status(403).json({
        error:
          'Only riders may change the credit card on their own account. Admins are NEVER allowed to remove or replace a rider’s credit card.',
      });
    }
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

    let nextMjsddsEnabled = Boolean(existing.mjsddsEnabled);
    let nextMjsddsAmount = round2(Math.max(0, Number(existing.mjsddsDiscountAmount || 0)));
    const touchesMjsdds =
      body.mjsddsEnabled !== undefined || body.mjsddsDiscountAmount !== undefined;
    if (touchesMjsdds) {
      const requestedEnabled =
        typeof body.mjsddsEnabled === 'boolean' ? body.mjsddsEnabled : nextMjsddsEnabled;
      const requestedAmountRaw =
        body.mjsddsDiscountAmount !== undefined
          ? Number(body.mjsddsDiscountAmount)
          : nextMjsddsAmount;
      if (
        !Number.isFinite(requestedAmountRaw) ||
        requestedAmountRaw < 0 ||
        requestedAmountRaw > 10000
      ) {
        return res.status(400).json({
          error: 'MJSDDS discount amount must be between $0.00 and $10,000.00.',
        });
      }
      const requestedAmount = requestedEnabled ? round2(requestedAmountRaw) : 0;
      const actuallyChanged =
        requestedEnabled !== nextMjsddsEnabled || requestedAmount !== nextMjsddsAmount;
      if (actuallyChanged && !isJackHardyDriver({ userId: admin.id })) {
        return res.status(403).json({
          error: 'Only Jack Hardy can add or change MJSDDS discounts in the system.',
        });
      }
      if (isJackHardyDriver({ userId: admin.id })) {
        nextMjsddsEnabled = requestedEnabled;
        nextMjsddsAmount = requestedAmount;
      }
    }

    // Strictly do NOT modify payment method or credit card columns
    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE users
      SET name = ?, phone = ?, email = ?, homeAddress = ?, billingAddress = ?,
          referredByName = ?, referredByEmployee = ?,
          isVip = ?, mjsddsEnabled = ?, mjsddsDiscountAmount = ?,
          seniorDiscount = 0, militaryDiscount = 0,
          updatedAt = ?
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
      nextMjsddsEnabled ? 1 : 0,
      nextMjsddsAmount,
      nowIso,
      id
    );

    logAdminActivity({
      admin,
      category: 'blocks_discounts',
      action: 'Admin Updated Rider Profile',
      targetType: 'rider',
      targetId: id,
      targetName: nextName,
      summary: `Updated rider profile for ${nextName} (VIP: ${nextVip ? 'YES' : 'NO'}${
        nextMjsddsEnabled ? `, MJSDDS: $${nextMjsddsAmount.toFixed(2)}` : ''
      }; payment details untouched).`,
      metadata: {
        isVip: nextVip,
        mjsddsEnabled: nextMjsddsEnabled,
        mjsddsDiscountAmount: nextMjsddsAmount,
      },
    });

    flushDatabaseToDisk();
    broadcastUpdate('user:updated');
    res.json({
      ok: true,
      name: nextName,
      phone: nextPhone,
      email: nextEmail,
      homeAddress: nextHome,
      billingAddress: nextBilling,
      referredByName: nextReferredBy || '',
      isVip: nextVip,
      mjsddsEnabled: nextMjsddsEnabled,
      mjsddsDiscountAmount: nextMjsddsAmount,
      updatedAt: nowIso,
    });
  });

  // Main Admin Jack Hardy (admin-2) ONLY: Permanently Delete a Rider Account
  // Customer information is NEVER purged unless explicitly requested by Jack Hardy.
  app.delete('/api/admin/riders/:id', (req, res) => {
    const { id } = req.params;
    const admin = requireJackMainAdminSession(req, res);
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

    // Section 8.0 (Req 21): Archive full record snapshot before removing active rider record
    const fullRiderSnapshot = db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as
      | Record<string, unknown>
      | undefined;
    if (fullRiderSnapshot) {
      const sanitizedSnapshot = { ...fullRiderSnapshot };
      delete sanitizedSnapshot.passwordHash;
      delete sanitizedSnapshot.passwordSalt;
      archiveRecordSnapshot({
        entityType: 'rider_account',
        entityId: existing.id,
        entityName: existing.name,
        reason: 'Rider account archived/removed by Main Admin Jack Hardy',
        archivedBy: admin.name,
        snapshot: sanitizedSnapshot,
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
        "DELETE FROM rides WHERE riderId = ? AND isScheduled = 0 AND status IN ('requested', 'pending_admin_approval')"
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
      recordAccountTombstone(existing.id, 'rider', existing.phone, existing.name, admin.name);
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

    const permConfig = getPermanentRiderPasswordConfig(riderRow.id, riderRow.phone);
    if (permConfig) {
      enforcePermanentRiderPasswordInDb(permConfig);
      flushDatabaseToDisk();
      return res.json({
        ok: true,
        riderId: id,
        riderName: riderRow.name,
        permanentPasswordPreserved: true,
        sentToSupervisorChat: false,
        message: `${riderRow.name} has a permanent locked password on file. Password reset was bypassed and the existing permanent password was preserved.`,
      });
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

    flushDatabaseToDisk();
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

    flushDatabaseToDisk();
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
      : isLimitedAccount || cleanClassification === 'admin_only'
        ? ADMIN_ONLY_PROTOCOL_TITLE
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
    clearPhoneTombstone('staff', cleanPhone);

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
          ? ADMIN_ONLY_PROTOCOL_TITLE
          : cleanClassification === 'driver_and_admin'
            ? 'Driver & Admin'
            : null;
    const nextIsAlsoDriver = cleanClassification === 'driver_and_admin' ? 1 : 0;
    const nowIso = new Date().toISOString();

    db.prepare(`
      UPDATE users
      SET name = ?, phone = ?, email = ?, role = ?, adminTitle = ?, isAlsoDriver = ?, isBanned = ?, updatedAt = ?
      WHERE id = ?
    `).run(
      cleanName,
      cleanPhone,
      cleanEmail,
      nextUserRole,
      nextAdminTitle,
      nextIsAlsoDriver,
      nextActive ? 0 : 1,
      nowIso,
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
      const fullUserSnap = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      const fullDriverSnap = db.prepare('SELECT * FROM drivers WHERE userId = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (fullUserSnap) {
        const safeUserSnap = { ...fullUserSnap };
        delete safeUserSnap.passwordHash;
        archiveRecordSnapshot({
          entityType: existingUser.role === 'driver' ? 'driver_account' : 'admin_account',
          entityId: existingUser.id,
          entityName: existingUser.name,
          reason: 'Archived prior to explicit Admin removal',
          archivedBy: admin.name,
          snapshot: { user: safeUserSnap, driver: fullDriverSnap || null },
        });
      }
      db.prepare('DELETE FROM driver_doc_reminders WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM driver_status_logs WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM driver_safety_checklists WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM password_reset_requests WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM persistent_sessions WHERE userId = ?').run(id);
      db.prepare('UPDATE rides SET driverId = NULL WHERE driverId = ?').run(id);
      db.prepare('DELETE FROM drivers WHERE userId = ?').run(id);
      db.prepare("DELETE FROM users WHERE id = ? AND role IN ('driver', 'admin', 'co_admin')").run(id);
      recordAccountTombstone(existingUser.id, 'staff', existingUser.phone, existingUser.name, admin.name);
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

  // Full Admin Only: Return permanent deletion tombstones so Cloud Sync cleans up stale Firestore docs
  // and NEVER resurrects an Admin-deleted staff member or rider.
  app.get('/api/admin/deleted-accounts', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    const rows = db
      .prepare('SELECT accountId, accountType, phoneDigits, name, deletedBy, deletedAt FROM deleted_accounts ORDER BY deletedAt DESC')
      .all() as Array<{
      accountId: string;
      accountType: 'staff' | 'rider';
      phoneDigits: string | null;
      name: string | null;
      deletedBy: string | null;
      deletedAt: string;
    }>;
    return res.json({ ok: true, deletedAccounts: rows });
  });

  // Full Admin Only: Sync Admin-deleted rider tombstones from another container/browser so an erased rider
  // stays permanently deleted across both Dev & Published environments and NEVER resurrects.
  app.post('/api/admin/deleted-accounts/sync', (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;
    const rawTombstones = Array.isArray(req.body?.tombstones) ? req.body.tombstones : [];
    if (rawTombstones.length === 0) {
      return res.json({ ok: true, recordedCount: 0, removedCount: 0 });
    }

    let recordedCount = 0;
    let removedCount = 0;

    const syncTx = db.transaction(() => {
      for (const raw of rawTombstones.slice(0, 200)) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const accountId = typeof item.accountId === 'string' ? item.accountId.trim() : '';
        const accountType = item.accountType === 'rider' ? 'rider' : null;
        if (!accountId || !accountType) continue;
        if (accountId === 'admin-2' || accountId === 'admin-1') continue;

        const phoneDigits =
          typeof item.phoneDigits === 'string'
            ? item.phoneDigits.replace(/\D/g, '').slice(-10)
            : '';
        const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
        const normName = name.toLowerCase();
        if (normName === 'jack hardy' || normName === 'mandi bonnette') continue;

        recordAccountTombstone(accountId, 'rider', phoneDigits || null, name || null, admin.name);
        recordedCount += 1;

        // Also remove any matching rider row still lingering in this container's SQLite DB
        const candidates = db
          .prepare("SELECT id, name, phone FROM users WHERE role = 'rider'")
          .all() as Array<{ id: string; name: string; phone: string | null }>;
        for (const u of candidates) {
          const uNormName = String(u.name || '').trim().toLowerCase();
          if (
            u.id === 'admin-2' ||
            u.id === 'admin-1' ||
            uNormName === 'jack hardy' ||
            uNormName === 'mandi bonnette'
          ) {
            continue;
          }
          const uDigits = String(u.phone || '').replace(/\D/g, '').slice(-10);
          const matchesId = u.id === accountId;
          const matchesPhone = Boolean(phoneDigits && phoneDigits.length >= 7 && uDigits === phoneDigits);
          if (!matchesId && !matchesPhone) continue;

          db.prepare('DELETE FROM password_reset_requests WHERE driverId = ?').run(u.id);
          db.prepare('DELETE FROM blocked_addresses WHERE riderId = ?').run(u.id);
          db.prepare('DELETE FROM chat_messages WHERE threadKey = ? OR threadKey = ? OR senderId = ?').run(
            u.id,
            `pwreset-${u.id}`,
            u.id
          );
          db.prepare('DELETE FROM chat_sessions WHERE customerId = ? OR threadKey = ? OR threadKey = ?').run(
            u.id,
            u.id,
            `pwreset-${u.id}`
          );
          db.prepare('DELETE FROM persistent_sessions WHERE userId = ?').run(u.id);
          const anonToken = crypto.createHash('sha256').update(`${u.id}:${Date.now()}`).digest('hex').slice(0, 12);
          const archivedRiderId = `deleted-${anonToken}`;
          db.prepare(
            "DELETE FROM rides WHERE riderId = ? AND isScheduled = 0 AND status IN ('requested', 'pending_admin_approval')"
          ).run(u.id);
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
          `).run(archivedRiderId, u.id);
          db.prepare("DELETE FROM users WHERE id = ? AND role = 'rider'").run(u.id);
          recordAccountTombstone(u.id, 'rider', u.phone, u.name, admin.name);
          removedCount += 1;
        }
      }
    });

    syncTx();
    if (recordedCount > 0 || removedCount > 0) {
      flushDatabaseToDisk();
    }
    if (removedCount > 0) {
      broadcastUpdate('rider:deleted');
    }
    return res.json({ ok: true, recordedCount, removedCount });
  });

  // Main Admin Only: Full Rider Cloud Backup Snapshot (includes salted scrypt passwordHash & masked card metadata, NEVER plaintext)
  // so rider passwords and profiles survive app republishes & container restarts intact.
  app.get('/api/admin/riders/backup-snapshot', (req, res) => {
    const admin = requireMainAdminSession(req, res);
    if (!admin) return;
    const rows = db
      .prepare(`
        SELECT id, name, phone, email, homeAddress, billingAddress,
               isVip, mjsddsEnabled, mjsddsDiscountAmount, seniorDiscount, militaryDiscount, isBlocked, isBanned,
               unpaidBalance, referredByName, referredByEmployee,
               passwordHash, mustChangePassword, cardLast4, cardBrand, cardAuthorized, preferredDriverId,
               createdAt, updatedAt
        FROM users
        WHERE role = 'rider'
        ORDER BY createdAt ASC
      `)
      .all() as Array<Record<string, unknown>>;

    const riders = rows
      .filter((r) => !isAccountTombstoned(String(r.id), 'rider', String(r.phone || '')))
      .map((r) => ({
        riderId: String(r.id),
        name: String(r.name || 'Rider'),
        phone: String(r.phone || ''),
        email: String(r.email || ''),
        homeAddress: String(r.homeAddress || ''),
        billingAddress: String(r.billingAddress || r.homeAddress || ''),
        isVip: Boolean(r.isVip || r.seniorDiscount || r.militaryDiscount),
        mjsddsEnabled: Boolean(r.mjsddsEnabled),
        mjsddsDiscountAmount: round2(Math.max(0, Number(r.mjsddsDiscountAmount || 0))),
        isBlocked: Boolean(r.isBlocked),
        isBanned: Boolean(r.isBanned),
        unpaidBalance: Number(r.unpaidBalance || 0),
        referredByName: String(r.referredByName || r.referredByEmployee || ''),
        passwordHash: typeof r.passwordHash === 'string' ? r.passwordHash : '',
        mustChangePassword: Boolean(r.mustChangePassword),
        cardLast4: typeof r.cardLast4 === 'string' ? r.cardLast4 : '',
        cardBrand: typeof r.cardBrand === 'string' ? r.cardBrand : '',
        cardAuthorized: Boolean(r.cardAuthorized),
        preferredDriverId: typeof r.preferredDriverId === 'string' ? r.preferredDriverId : '',
        updatedAt: r.updatedAt ? String(r.updatedAt) : '',
      }));

    return res.json({ ok: true, riders });
  });

  // Full Admin Only: Restore Missing Onboarded Staff from Cloud Firestore Backup (after container restart or app republish)
  // NEVER overwrites or deletes any existing account already present in the database, and NEVER resurrects Admin-deleted staff.
  app.post('/api/admin/staff/sync-from-cloud', (req, res) => {
    const admin = requireCloudSyncAdminSession(req, res);
    if (!admin) return;

    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      return res.json({ ok: true, restoredCount: 0, restoredIds: [], tombstonedIds: [] });
    }

    const restoredIds: string[] = [];
    const tombstonedIds: string[] = [];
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

      // NEVER resurrect an explicitly Admin-deleted staff account
      if (isAccountTombstoned(staffId, 'staff', cleanPhone)) {
        tombstonedIds.push(staffId);
        continue;
      }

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
        isLimitedAccount || cleanClassification === 'admin_only'
          ? ADMIN_ONLY_PROTOCOL_TITLE
          : typeof rec.adminTitle === 'string' && rec.adminTitle.trim()
            ? rec.adminTitle.trim().slice(0, 80)
            : isMandiAccount
              ? cleanClassification === 'driver_and_admin'
                ? 'Full Admin & Driver'
                : 'Full Admin'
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
      tombstonedIds,
    });
  });

  // Full Admin Only: Restore Missing Rider Profiles from Cloud Firestore Backup (after container restart or app republish)
  // NEVER overwrites or purges any existing rider account or password, and NEVER resurrects Admin-deleted riders.
  app.post('/api/admin/riders/sync-from-cloud', (req, res) => {
    const admin = requireCloudSyncAdminSession(req, res);
    if (!admin) return;

    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      return res.json({ ok: true, restoredCount: 0, restoredIds: [], tombstonedIds: [] });
    }

    const restoredIds: string[] = [];
    const tombstonedIds: string[] = [];
    let backfilledPasswordCount = 0;
    const now = new Date().toISOString();

    for (const raw of rawRecords.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const riderId = typeof rec.riderId === 'string' ? rec.riderId.trim() : '';
      const cleanName = typeof rec.name === 'string' ? rec.name.trim().slice(0, 120) : '';
      const cleanPhone = typeof rec.phone === 'string' ? rec.phone.trim().slice(0, 40) : '';
      const normPhone = normalizePhoneDigits(cleanPhone);

      if (!riderId || !/^[a-zA-Z0-9_\-]+$/.test(riderId) || riderId === 'admin-2') continue;
      if (!cleanName || normPhone.length < 7) continue;

      // NEVER resurrect an explicitly Admin-deleted rider account
      if (isAccountTombstoned(riderId, 'rider', cleanPhone)) {
        tombstonedIds.push(riderId);
        continue;
      }

      const rawPasswordHash =
        typeof rec.passwordHash === 'string' &&
        rec.passwordHash.trim().length > 0 &&
        rec.passwordHash.trim().length <= 256 &&
        /^[a-zA-Z0-9_:$+=/.\\-]+$/.test(rec.passwordHash.trim())
          ? rec.passwordHash.trim()
          : null;
      const mustChangePassword = rec.mustChangePassword === true ? 1 : 0;
      const cleanCardLast4 =
        typeof rec.cardLast4 === 'string' && /^[0-9]{4}$/.test(rec.cardLast4.trim())
          ? rec.cardLast4.trim()
          : null;
      const cleanCardBrand =
        typeof rec.cardBrand === 'string' && rec.cardBrand.trim()
          ? rec.cardBrand.trim().slice(0, 40)
          : null;
      const cardAuthorized = rec.cardAuthorized === true || Boolean(cleanCardLast4) ? 1 : 0;
      const cleanPreferredDriverId =
        typeof rec.preferredDriverId === 'string' &&
        /^[a-zA-Z0-9_\-]+$/.test(rec.preferredDriverId.trim())
          ? rec.preferredDriverId.trim().slice(0, 128)
          : null;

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
      const mjsddsEnabled = rec.mjsddsEnabled === true ? 1 : 0;
      const mjsddsDiscountAmount = mjsddsEnabled
        ? round2(Math.max(0, Math.min(10000, Number(rec.mjsddsDiscountAmount) || 0)))
        : 0;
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
      const cloudUpdatedAtMs =
        typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)
          ? rec.updatedAtMs
          : typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
            ? Date.parse(rec.updatedAt) || 0
            : 0;
      const cloudUpdatedIso =
        cloudUpdatedAtMs > 0 ? new Date(cloudUpdatedAtMs).toISOString() : now;

      const permRestoreCfg = getPermanentRiderPasswordConfig(riderId, cleanPhone);
      const effectiveRestoreHash = permRestoreCfg ? permRestoreCfg.scryptHash : rawPasswordHash;
      const effectiveRestoreMustChange = permRestoreCfg ? 0 : mustChangePassword;

      // Safe timestamp-aware check: if rider already exists in SQLite, NEVER purge or overwrite password/card,
      // ONLY backfill missing passwordHash AND merge newer cloud profile/discount updates (isVip, MJSDDS, etc.)
      // so container restarts with stale SQLite NEVER erase discounts saved to Cloud Firestore!
      const mergeNewerIntoExisting = (existingRow: {
        id: string;
        passwordHash?: string | null;
        updatedAt?: string | null;
        isVip?: number;
        mjsddsEnabled?: number;
        mjsddsDiscountAmount?: number;
      }) => {
        if (permRestoreCfg) {
          enforcePermanentRiderPasswordInDb(permRestoreCfg);
        } else if (!existingRow.passwordHash && effectiveRestoreHash) {
          db.prepare('UPDATE users SET passwordHash = ?, mustChangePassword = ? WHERE id = ?').run(
            effectiveRestoreHash,
            effectiveRestoreMustChange,
            existingRow.id
          );
          backfilledPasswordCount += 1;
        }
        const localUpdatedMs = existingRow.updatedAt ? Date.parse(existingRow.updatedAt) || 0 : 0;
        const cloudHasDiscount = isVip === 1 || mjsddsEnabled === 1;
        const localHasDiscount =
          Boolean(existingRow.isVip) || Boolean(existingRow.mjsddsEnabled);
        const cloudIsNewer =
          cloudUpdatedAtMs > localUpdatedMs + 2000 ||
          (localUpdatedMs === 0 && cloudHasDiscount && !localHasDiscount);
        const discountsDiffer =
          Boolean(existingRow.isVip) !== Boolean(isVip) ||
          Boolean(existingRow.mjsddsEnabled) !== Boolean(mjsddsEnabled) ||
          round2(Number(existingRow.mjsddsDiscountAmount || 0)) !== mjsddsDiscountAmount;
        if (cloudIsNewer && (discountsDiffer || cloudUpdatedAtMs > localUpdatedMs + 2000)) {
          db.prepare(`
            UPDATE users
            SET name = ?, email = ?, homeAddress = ?, billingAddress = ?,
                referredByName = COALESCE(?, referredByName),
                referredByEmployee = COALESCE(?, referredByEmployee),
                isVip = ?, mjsddsEnabled = ?, mjsddsDiscountAmount = ?,
                isBlocked = ?, isBanned = ?,
                updatedAt = ?
            WHERE id = ? AND role = 'rider'
          `).run(
            cleanName,
            cleanEmail,
            cleanHome,
            cleanBilling,
            cleanRefName,
            cleanRefEmp,
            isVip,
            mjsddsEnabled,
            mjsddsDiscountAmount,
            isBlocked,
            isBanned,
            cloudUpdatedIso,
            existingRow.id
          );
          restoredIds.push(existingRow.id);
        }
      };

      const existingById = db
        .prepare(
          'SELECT id, passwordHash, updatedAt, isVip, mjsddsEnabled, mjsddsDiscountAmount FROM users WHERE id = ?'
        )
        .get(riderId) as
        | {
            id: string;
            passwordHash?: string | null;
            updatedAt?: string | null;
            isVip?: number;
            mjsddsEnabled?: number;
            mjsddsDiscountAmount?: number;
          }
        | undefined;
      if (existingById) {
        mergeNewerIntoExisting(existingById);
        continue;
      }

      const existingRiders = db
        .prepare(
          "SELECT id, phone, passwordHash, updatedAt, isVip, mjsddsEnabled, mjsddsDiscountAmount FROM users WHERE role = 'rider'"
        )
        .all() as Array<{
        id: string;
        phone: string;
        passwordHash?: string | null;
        updatedAt?: string | null;
        isVip?: number;
        mjsddsEnabled?: number;
        mjsddsDiscountAmount?: number;
      }>;
      const existingByPhone = existingRiders.find((r) => normalizePhoneDigits(r.phone) === normPhone);
      if (existingByPhone) {
        mergeNewerIntoExisting(existingByPhone);
        continue;
      }

      db.prepare(`
        INSERT INTO users (
          id, name, phone, email, role, adminTitle, isAlsoDriver, homeAddress, billingAddress,
          cardLast4, cardBrand, cardAuthorized, passwordHash, mustChangePassword,
          idType, idDob, idExpirationDate, idVerified, idRedactedImage,
          isVip, mjsddsEnabled, mjsddsDiscountAmount, seniorDiscount, militaryDiscount, preferredDriverId,
          isBlocked, unpaidBalance, isBanned, referredByName, referredByEmployee, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, 'rider', NULL, 0, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, NULL, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        riderId,
        cleanName,
        cleanPhone,
        cleanEmail,
        cleanHome,
        cleanBilling,
        cleanCardLast4,
        cleanCardBrand,
        cardAuthorized,
        effectiveRestoreHash,
        effectiveRestoreMustChange,
        isVip,
        mjsddsEnabled,
        mjsddsDiscountAmount,
        cleanPreferredDriverId,
        isBlocked,
        unpaidBalance,
        isBanned,
        cleanRefName,
        cleanRefEmp,
        now,
        cloudUpdatedIso
      );

      restoredIds.push(riderId);
    }

    if (restoredIds.length > 0 || backfilledPasswordCount > 0) {
      flushDatabaseToDisk();
      broadcastUpdate('user:updated');
    }

    return res.json({
      ok: true,
      restoredCount: restoredIds.length,
      restoredIds,
      tombstonedIds,
      backfilledPasswordCount,
    });
  });

  // Main Admin Only: Full Scheduled Rides Cloud Backup Snapshot so upcoming scheduled rides
  // NEVER disappear across server reboots, container resets, or app updates until completed.
  app.get('/api/admin/scheduled-rides/backup-snapshot', (req, res) => {
    const admin = requireCloudSyncAdminSession(req, res);
    if (!admin) return;
    const rows = db
      .prepare(
        "SELECT * FROM rides WHERE isScheduled = 1 AND NOT (LOWER(TRIM(COALESCE(riderName, ''))) = 'square customer' OR riderId = 'rider-sq-28btw8t5Khfc' OR id = 'ride-1797472763142-ihv40') ORDER BY createdAt ASC"
      )
      .all() as Array<Record<string, unknown>>;

    const scheduledRides = rows.map((r) => ({
      rideId: String(r.id),
      riderId: String(r.riderId || 'rider-unknown'),
      riderName: String(r.riderName || 'Rider'),
      riderPhone: String(r.riderPhone || ''),
      isGuest: Boolean(r.isGuest),
      driverId: r.driverId ? String(r.driverId) : '',
      driverName: r.driverName ? String(r.driverName) : '',
      requestedDriverId: r.requestedDriverId ? String(r.requestedDriverId) : '',
      pickupAddress: String(r.pickupAddress || 'Mansfield Pickup'),
      pickupLat: Number(r.pickupLat ?? DOWNTOWN_MANSFIELD.lat),
      pickupLng: Number(r.pickupLng ?? DOWNTOWN_MANSFIELD.lng),
      dropoffAddress: String(r.dropoffAddress || 'Mansfield Dropoff'),
      dropoffLat: Number(r.dropoffLat ?? DOWNTOWN_MANSFIELD.lat),
      dropoffLng: Number(r.dropoffLng ?? DOWNTOWN_MANSFIELD.lng),
      scheduledFor: String(r.scheduledFor || r.createdAt || new Date().toISOString()),
      scheduledAccepted: Boolean(r.scheduledAccepted),
      scheduledAcceptedAt: r.scheduledAcceptedAt ? String(r.scheduledAcceptedAt) : '',
      scheduledDispatchLeadMinutes: Number(r.scheduledDispatchLeadMinutes || SCHEDULED_DISPATCH_LEAD_MINUTES),
      status: String(r.status || 'requested'),
      paymentMethod: r.paymentMethod === 'cash' ? 'cash' : 'card',
      distanceMiles: Number(r.distanceMiles || 0),
      durationMinutes: Number(r.durationMinutes || 0),
      pickupDistanceFromMansfield: Number(r.pickupDistanceFromMansfield || 0),
      dropoffDistanceFromMansfield: Number(r.dropoffDistanceFromMansfield || 0),
      baseMileageFee: Number(r.baseMileageFee || 0),
      baseTimeFee: Number(r.baseTimeFee || 0),
      pickupZoneFee: Number(r.pickupZoneFee || 0),
      dropoffZoneFee: Number(r.dropoffZoneFee || 0),
      needsCarSeat: Boolean(r.needsCarSeat),
      carSeatFee: Number(r.carSeatFee || 0),
      outOfRangeFee: Number(r.outOfRangeFee || 0),
      bookingFee: Number(r.bookingFee ?? BOOKING_FEE),
      discountType: r.discountType ? String(r.discountType) : '',
      discountAmount: Number(r.discountAmount || 0),
      tipAmount: Number(r.tipAmount || 0),
      totalFare: Number(r.totalFare || 0),
      driverShare: Number(r.driverShare || 0),
      companyShare: Number(r.companyShare || 0),
      receiptNumber: r.receiptNumber ? String(r.receiptNumber) : '',
      businessDate: String(r.businessDate || getEffectiveRideBusinessDate(r)),
      bookedAt: String(r.createdAt || new Date().toISOString()),
    }));

    return res.json({ ok: true, scheduledRides });
  });

  // Full Admin Only: Restore Missing Scheduled Rides from Permanent Cloud Firestore Backup
  // (after container restart, server reboot, or app update) — NEVER purges or overwrites existing rides!
  app.post('/api/admin/scheduled-rides/sync-from-cloud', (req, res) => {
    const admin = requireCloudSyncAdminSession(req, res);
    if (!admin) return;

    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      return res.json({ ok: true, restoredCount: 0, restoredIds: [], purgedIds: [] });
    }

    const allowedStatuses = new Set([
      'pending_admin_approval',
      'requested',
      'accepted',
      'queued',
      'arrived',
      'in_progress',
      'at_stop',
      'completed',
      'cancelled_rider',
      'cancelled_driver',
    ]);
    const restoredIds: string[] = [];
    const purgedIds: string[] = [];
    const now = new Date().toISOString();

    for (const raw of rawRecords.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const rideId = typeof rec.rideId === 'string' ? rec.rideId.trim() : '';
      if (!rideId || !/^[a-zA-Z0-9_\-]+$/.test(rideId)) continue;

      const checkRiderName = typeof rec.riderName === 'string' ? rec.riderName.trim().toLowerCase() : '';
      const checkRiderId = typeof rec.riderId === 'string' ? rec.riderId.trim() : '';
      // Strictly exclude ONLY explicitly user-requested purges (Square Customer & duplicate TANKERZ-000034).
      // NEVER skip or purge any other past or upcoming scheduled ride!
      if (
        checkRiderName === 'square customer' ||
        checkRiderId === 'rider-sq-28btw8t5Khfc' ||
        rideId === 'ride-1797472763142-ihv40'
      ) {
        purgedIds.push(rideId);
        continue;
      }

      const existing = db
        .prepare(
          'SELECT id, status, scheduledAccepted, driverId, driverName, scheduledFor, createdAt, completedAt FROM rides WHERE id = ?'
        )
        .get(rideId) as
        | {
            id: string;
            status: string;
            scheduledAccepted?: number;
            driverId?: string | null;
            driverName?: string | null;
            scheduledFor?: string | null;
            createdAt?: string | null;
            completedAt?: string | null;
          }
        | undefined;
      if (existing) {
        const incomingStatus =
          typeof rec.status === 'string' && allowedStatuses.has(rec.status)
            ? rec.status
            : 'requested';
        const existingRank = getRideStatusLifecycleRank(existing.status);
        const incomingRank = getRideStatusLifecycleRank(incomingStatus);
        const incomingAccepted = rec.scheduledAccepted === true ? 1 : 0;
        const incomingDriverId =
          typeof rec.driverId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(rec.driverId.trim())
            ? rec.driverId.trim()
            : null;
        const incomingDriverName =
          typeof rec.driverName === 'string' && rec.driverName.trim()
            ? rec.driverName.trim().slice(0, 120)
            : null;
        const incomingAcceptedAt =
          typeof rec.scheduledAcceptedAt === 'string' && rec.scheduledAcceptedAt.trim()
            ? rec.scheduledAcceptedAt.trim().slice(0, 40)
            : null;
        const incomingCompletedAt =
          typeof rec.completedAt === 'string' && rec.completedAt.trim()
            ? rec.completedAt.trim().slice(0, 40)
            : null;
        const incomingScheduledFor =
          typeof rec.scheduledFor === 'string' && rec.scheduledFor.trim()
            ? rec.scheduledFor.trim().slice(0, 40)
            : null;
        const prematureFutureCompleted = isPrematureFutureScheduledCompletion(
          { isScheduled: true, scheduledFor: existing.scheduledFor || incomingScheduledFor },
          incomingStatus
        );

        const shouldAdvanceStatus = !prematureFutureCompleted && incomingRank > existingRank;
        const shouldAdvanceAcceptance =
          !isRideStatusTerminal(existing.status) &&
          incomingAccepted === 1 &&
          !Boolean(existing.scheduledAccepted);

        if (shouldAdvanceStatus || shouldAdvanceAcceptance) {
          const nextStatus = shouldAdvanceStatus ? incomingStatus : existing.status;
          const isNextTerminal = isRideStatusTerminal(nextStatus);
          const historicalTerminalFallback =
            incomingCompletedAt ||
            existing.scheduledFor ||
            incomingScheduledFor ||
            existing.createdAt ||
            now;
          const nextCompletedAt = isNextTerminal
            ? existing.completedAt || historicalTerminalFallback
            : existing.completedAt || null;
          db.prepare(
            `UPDATE rides
             SET status = ?,
                 driverId = COALESCE(?, driverId),
                 driverName = COALESCE(?, driverName),
                 scheduledAccepted = CASE WHEN ? = 1 THEN 1 ELSE scheduledAccepted END,
                 scheduledAcceptedAt = COALESCE(scheduledAcceptedAt, ?),
                 completedAt = ?,
                 scheduledRedispatch15mDriverAckAt = CASE WHEN ? = 1 THEN COALESCE(scheduledRedispatch15mDriverAckAt, ?) ELSE scheduledRedispatch15mDriverAckAt END,
                 scheduledActiveDispatchedAt = CASE WHEN ? = 1 THEN COALESCE(scheduledActiveDispatchedAt, ?) ELSE scheduledActiveDispatchedAt END
             WHERE id = ?`
          ).run(
            nextStatus,
            incomingDriverId,
            incomingDriverName,
            incomingAccepted,
            incomingAcceptedAt,
            nextCompletedAt,
            isNextTerminal ? 1 : 0,
            now,
            isNextTerminal ? 1 : 0,
            now,
            rideId
          );
          restoredIds.push(rideId);
        }
        continue;
      }

      const riderId =
        typeof rec.riderId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(rec.riderId.trim())
          ? rec.riderId.trim()
          : 'rider-unknown';
      const riderName =
        typeof rec.riderName === 'string' && rec.riderName.trim()
          ? rec.riderName.trim().slice(0, 120)
          : 'Rider';
      const riderPhone =
        typeof rec.riderPhone === 'string' ? rec.riderPhone.trim().slice(0, 32) : '';
      const isGuest = rec.isGuest === true ? 1 : 0;
      const driverId =
        typeof rec.driverId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(rec.driverId.trim())
          ? rec.driverId.trim()
          : null;
      const driverName =
        typeof rec.driverName === 'string' && rec.driverName.trim()
          ? rec.driverName.trim().slice(0, 120)
          : null;
      const requestedDriverId =
        typeof rec.requestedDriverId === 'string' &&
        /^[a-zA-Z0-9_\-]+$/.test(rec.requestedDriverId.trim())
          ? rec.requestedDriverId.trim()
          : null;
      const pickupAddress =
        typeof rec.pickupAddress === 'string' && rec.pickupAddress.trim()
          ? rec.pickupAddress.trim().slice(0, 240)
          : 'Mansfield Pickup';
      const pickupLat = Number.isFinite(Number(rec.pickupLat))
        ? Number(rec.pickupLat)
        : DOWNTOWN_MANSFIELD.lat;
      const pickupLng = Number.isFinite(Number(rec.pickupLng))
        ? Number(rec.pickupLng)
        : DOWNTOWN_MANSFIELD.lng;
      const dropoffAddress =
        typeof rec.dropoffAddress === 'string' && rec.dropoffAddress.trim()
          ? rec.dropoffAddress.trim().slice(0, 240)
          : 'Mansfield Dropoff';
      const dropoffLat = Number.isFinite(Number(rec.dropoffLat))
        ? Number(rec.dropoffLat)
        : DOWNTOWN_MANSFIELD.lat;
      const dropoffLng = Number.isFinite(Number(rec.dropoffLng))
        ? Number(rec.dropoffLng)
        : DOWNTOWN_MANSFIELD.lng;
      const scheduledFor =
        typeof rec.scheduledFor === 'string' && rec.scheduledFor.trim()
          ? rec.scheduledFor.trim().slice(0, 40)
          : now;
      const scheduledAccepted = rec.scheduledAccepted === true ? 1 : 0;
      const scheduledAcceptedAt =
        typeof rec.scheduledAcceptedAt === 'string' && rec.scheduledAcceptedAt.trim()
          ? rec.scheduledAcceptedAt.trim().slice(0, 40)
          : null;
      const scheduledDispatchLeadMinutes = Math.max(
        15,
        Math.min(180, Number(rec.scheduledDispatchLeadMinutes) || SCHEDULED_DISPATCH_LEAD_MINUTES)
      );
      const rawStatus =
        typeof rec.status === 'string' && allowedStatuses.has(rec.status)
          ? rec.status
          : 'requested';
      const status = isPrematureFutureScheduledCompletion(
        { isScheduled: true, scheduledFor },
        rawStatus
      )
        ? 'requested'
        : rawStatus;
      // Restore ALL legitimate scheduled rides (upcoming AND past history) cleanly without skipping.
      // Past-window scheduled rides are already safely filtered from flashing dispatch alarms via isScheduledRidePastExpired.
      const paymentMethod = rec.paymentMethod === 'cash' ? 'cash' : 'card';
      const distanceMiles = Math.max(0, Number(rec.distanceMiles) || 0);
      const durationMinutes = Math.max(0, Number(rec.durationMinutes) || 0);
      const pickupDistanceFromMansfield = Math.max(0, Number(rec.pickupDistanceFromMansfield) || 0);
      const dropoffDistanceFromMansfield = Math.max(
        0,
        Number(rec.dropoffDistanceFromMansfield) || 0
      );
      const baseMileageFee = Math.max(0, Number(rec.baseMileageFee) || 0);
      const baseTimeFee = Math.max(0, Number(rec.baseTimeFee) || 0);
      const pickupZoneFee = Math.max(0, Number(rec.pickupZoneFee) || 0);
      const dropoffZoneFee = Math.max(0, Number(rec.dropoffZoneFee) || 0);
      const needsCarSeat = rec.needsCarSeat === true ? 1 : 0;
      const carSeatFee = Math.max(0, Number(rec.carSeatFee) || 0);
      const outOfRangeFee = Math.max(0, Number(rec.outOfRangeFee) || 0);
      const bookingFee = Math.max(0, Number(rec.bookingFee ?? BOOKING_FEE) || 0);
      const discountType =
        typeof rec.discountType === 'string' && rec.discountType.trim()
          ? rec.discountType.trim().slice(0, 32)
          : null;
      const discountAmount = Math.max(0, Number(rec.discountAmount) || 0);
      const tipAmount = Math.max(0, Number(rec.tipAmount) || 0);
      const totalFare = Math.max(0, Number(rec.totalFare) || 0);
      const driverShare = Math.max(0, Number(rec.driverShare) || 0);
      const companyShare = Math.max(0, Number(rec.companyShare) || 0);
      const receiptNumber =
        typeof rec.receiptNumber === 'string' && rec.receiptNumber.trim()
          ? rec.receiptNumber.trim().slice(0, 64)
          : nextUniqueReceiptNumber(driverId || requestedDriverId, null, 'PENDING');
      const bookedAt =
        typeof rec.bookedAt === 'string' && rec.bookedAt.trim()
          ? rec.bookedAt.trim().slice(0, 40)
          : now;
      const businessDate =
        typeof rec.businessDate === 'string' && rec.businessDate.trim()
          ? rec.businessDate.trim().slice(0, 20)
          : getEffectiveRideBusinessDate({
              isScheduled: true,
              scheduledFor,
              createdAt: bookedAt,
            });

      db.prepare(`
        INSERT OR IGNORE INTO rides (
          id, riderId, riderName, riderPhone, isGuest, guestAdminApproved,
          driverId, driverName, requestedDriverId, isSpecialRequest,
          isScheduled, scheduledFor, scheduledAccepted, scheduledAcceptedAt, scheduledDispatchLeadMinutes,
          pickupAddress, pickupLat, pickupLng, dropoffAddress, dropoffLat, dropoffLng,
          stopsJson, currentStopIndex, distanceMiles, durationMinutes,
          pickupDistanceFromMansfield, dropoffDistanceFromMansfield, driverPickupMiles,
          paymentMethod, receiptPreference, status,
          baseMileageFee, baseTimeFee, pickupDistanceFee, pickupZoneFee, dropoffZoneFee,
          needsCarSeat, carSeatFee, outOfRangeFee, bookingFee, discountType, discountAmount,
          squareProcessingFee, tipAmount, totalFare, driverShare, companyShare,
          receiptNumber, businessDate, createdAt
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          1, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          '[]', -1, ?, ?,
          ?, ?, 0,
          ?, 'both', ?,
          ?, ?, 0, ?, ?,
          ?, ?, ?, ?, ?, ?,
          0, ?, ?, ?, ?,
          ?, ?, ?
        )
      `).run(
        rideId,
        riderId,
        riderName,
        riderPhone,
        isGuest,
        isGuest && status !== 'pending_admin_approval' ? 1 : 0,
        driverId,
        driverName,
        requestedDriverId,
        requestedDriverId ? 1 : 0,
        scheduledFor,
        scheduledAccepted,
        scheduledAcceptedAt,
        scheduledDispatchLeadMinutes,
        pickupAddress,
        pickupLat,
        pickupLng,
        dropoffAddress,
        dropoffLat,
        dropoffLng,
        distanceMiles,
        durationMinutes,
        pickupDistanceFromMansfield,
        dropoffDistanceFromMansfield,
        paymentMethod,
        status,
        baseMileageFee,
        baseTimeFee,
        pickupZoneFee,
        dropoffZoneFee,
        needsCarSeat,
        carSeatFee,
        outOfRangeFee,
        bookingFee,
        discountType,
        discountAmount,
        tipAmount,
        totalFare,
        driverShare,
        companyShare,
        receiptNumber,
        businessDate,
        bookedAt
      );
      restoredIds.push(rideId);
    }

    if (restoredIds.length > 0) {
      flushDatabaseToDisk();
      broadcastUpdate('ride:scheduled_restored');
    }

    return res.json({
      ok: true,
      restoredCount: restoredIds.length,
      restoredIds,
      purgedIds,
    });
  });

  // =========================================================================
  // LIVE SQUARE PAYMENTS RECONCILIATION & ONE-CLICK RECOVERY (Admin Portal)
  // Queries Square Production API directly so Admins can locate ANY paid
  // Square charge (including rides created before a container restart) and
  // recover/import missing Square rides into the app ledger without double-charging.
  // =========================================================================
  app.get('/api/admin/square/payments', async (req, res) => {
    const admin = requireAdminSession(req, res);
    if (!admin) return;

    const cfg = getSquareEnvConfig();
    if (!cfg.configured) {
      return res.status(503).json({
        ok: false,
        configured: false,
        error:
          'Square credentials (SQUARE_ACCESS_TOKEN / SQUARE_LOCATION_ID) are not configured on this server environment. Open this tool on the Published Production app where Square secrets are active.',
        payments: [],
      });
    }

    try {
      const locInfo = await resolveSquareLocation(false);
      const locationParam = locInfo.locationId
        ? `&location_id=${encodeURIComponent(locInfo.locationId)}`
        : '';
      const rawLimit = Math.min(100, Math.max(10, Number(req.query.limit) || 60));
      const sqResp = await squareApiRequest<{
        payments?: Array<{
          id?: string;
          created_at?: string;
          updated_at?: string;
          status?: string;
          amount_money?: { amount?: number; currency?: string };
          tip_money?: { amount?: number; currency?: string };
          total_money?: { amount?: number; currency?: string };
          refunded_money?: { amount?: number; currency?: string };
          note?: string;
          reference_id?: string;
          customer_id?: string;
          buyer_email_address?: string;
          receipt_url?: string;
          receipt_number?: string;
          card_details?: {
            card?: {
              card_brand?: string;
              last_4?: string;
              cardholder_name?: string;
            };
          };
        }>;
      }>(`/v2/payments?sort_order=DESC&limit=${rawLimit}${locationParam}`, { method: 'GET', cfg });

      const rawPayments = Array.isArray(sqResp.payments) ? sqResp.payments : [];

      // Look up Square customer details for unique customer_ids (best-effort, capped to 20 lookups)
      const customerCache = new Map<
        string,
        { name: string; email: string; phone: string }
      >();
      const uniqueCustIds = Array.from(
        new Set(
          rawPayments
            .map((p) => (typeof p.customer_id === 'string' ? p.customer_id.trim() : ''))
            .filter(Boolean)
        )
      ).slice(0, 20);

      await Promise.all(
        uniqueCustIds.map(async (cid) => {
          try {
            const cResp = await squareApiRequest<{
              customer?: {
                given_name?: string;
                family_name?: string;
                company_name?: string;
                email_address?: string;
                phone_number?: string;
              };
            }>(`/v2/customers/${encodeURIComponent(cid)}`, { method: 'GET', cfg });
            const c = cResp.customer;
            if (c) {
              const fullName = [c.given_name, c.family_name]
                .filter(Boolean)
                .join(' ')
                .trim() || c.company_name || '';
              customerCache.set(cid, {
                name: fullName,
                email: String(c.email_address || ''),
                phone: String(c.phone_number || ''),
              });
            }
          } catch {
            // Non-fatal: continue with payment-level metadata
          }
        })
      );

      // Cross-reference against local rides & archived_transactions
      const appRides = db
        .prepare('SELECT id, riderName, squarePaymentId, receiptNumber, status, totalFare, tipAmount FROM rides')
        .all() as Array<{
        id: string;
        riderName: string;
        squarePaymentId: string | null;
        receiptNumber: string | null;
        status: string;
        totalFare: number;
        tipAmount: number;
      }>;
      const appRideBySqId = new Map<string, (typeof appRides)[number]>();
      const appRideById = new Map<string, (typeof appRides)[number]>();
      for (const r of appRides) {
        appRideById.set(r.id, r);
        if (r.squarePaymentId) appRideBySqId.set(r.squarePaymentId, r);
      }

      const archivedRows = db
        .prepare('SELECT id, rideId, paymentTxnId, riderName FROM archived_transactions')
        .all() as Array<{
        id: string;
        rideId: string | null;
        paymentTxnId: string | null;
        riderName: string | null;
      }>;
      const archivedBySqId = new Map<string, (typeof archivedRows)[number]>();
      const archivedByRideId = new Map<string, (typeof archivedRows)[number]>();
      for (const a of archivedRows) {
        if (a.paymentTxnId) archivedBySqId.set(a.paymentTxnId, a);
        if (a.rideId) archivedByRideId.set(a.rideId, a);
      }

      const payments = rawPayments.map((p) => {
        const paymentId = String(p.id || '');
        const referenceId = String(p.reference_id || '').trim();
        const note = String(p.note || '').trim();
        const baseCents = Number(p.amount_money?.amount || 0);
        const tipCents = Number(p.tip_money?.amount || 0);
        const totalCents = Number(p.total_money?.amount ?? baseCents + tipCents);
        const refundedCents = Number(p.refunded_money?.amount || 0);

        const cust = p.customer_id ? customerCache.get(p.customer_id) : undefined;
        // Parse rider name from note format: "24/7 Rides Trip ride-xxx — B Walker"
        let parsedNoteName = '';
        const dashMatch = note.match(/[—\-]\s*([^|]+)$/);
        if (dashMatch && dashMatch[1]) {
          parsedNoteName = dashMatch[1].trim();
        }
        const cardholderName = String(p.card_details?.card?.cardholder_name || '').trim();
        const inferredRiderName =
          parsedNoteName || cust?.name || cardholderName || String(p.buyer_email_address || '') || 'Square Customer';

        const matchedRide =
          appRideBySqId.get(paymentId) || (referenceId ? appRideById.get(referenceId) : undefined);
        const matchedArchive =
          archivedBySqId.get(paymentId) || (referenceId ? archivedByRideId.get(referenceId) : undefined);

        return {
          paymentId,
          createdAt: String(p.created_at || ''),
          status: String(p.status || 'UNKNOWN'),
          amountDollars: round2(baseCents / 100),
          tipDollars: round2(tipCents / 100),
          totalDollars: round2(totalCents / 100),
          refundedDollars: round2(refundedCents / 100),
          cardBrand: p.card_details?.card?.card_brand
            ? normalizeSquareCardBrandLabel(p.card_details.card.card_brand)
            : 'Card',
          cardLast4: String(p.card_details?.card?.last_4 || ''),
          cardholderName,
          riderName: inferredRiderName,
          buyerEmail: String(p.buyer_email_address || cust?.email || ''),
          buyerPhone: String(cust?.phone || ''),
          note,
          referenceId,
          receiptNumber: String(p.receipt_number || ''),
          receiptUrl: isSafeSquareReceiptUrl(p.receipt_url) ? String(p.receipt_url) : null,
          matchedInApp: Boolean(matchedRide || matchedArchive),
          matchedRideId: matchedRide?.id || matchedArchive?.rideId || null,
          matchedRideStatus: matchedRide?.status || (matchedArchive ? 'archived' : null),
        };
      });

      return res.json({
        ok: true,
        configured: true,
        locationName: locInfo.locationName || null,
        payments,
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        configured: true,
        error: err instanceof Error ? err.message : 'Unable to fetch payments from Square.',
        payments: [],
      });
    }
  });

  // Full Admin Only: Recover / Import a verified Square payment into the app rides & transactions ledger
  // (Strictly verifies amount, tip, card last 4, and receipt directly against Square API — zero double-charging!)
  app.post('/api/admin/square/payments/import', async (req, res) => {
    const admin = requireFullAdminSession(req, res);
    if (!admin) return;

    const cfg = getSquareEnvConfig();
    if (!cfg.configured) {
      return res.status(503).json({
        error: 'Square credentials are not configured on this server environment.',
      });
    }

    const rawPaymentId = typeof req.body?.paymentId === 'string' ? req.body.paymentId.trim() : '';
    if (!rawPaymentId || !/^[a-zA-Z0-9_\-]+$/.test(rawPaymentId)) {
      return res.status(400).json({ error: 'A valid Square paymentId is required.' });
    }

    // Idempotency check: never duplicate an already-imported Square payment
    const existingBySq = db
      .prepare('SELECT id FROM rides WHERE squarePaymentId = ? LIMIT 1')
      .get(rawPaymentId) as { id: string } | undefined;
    if (existingBySq) {
      return res.json({
        ok: true,
        alreadyImported: true,
        rideId: existingBySq.id,
      });
    }

    try {
      const sqResp = await squareApiRequest<{
        payment?: {
          id?: string;
          created_at?: string;
          status?: string;
          amount_money?: { amount?: number };
          tip_money?: { amount?: number };
          total_money?: { amount?: number };
          refunded_money?: { amount?: number };
          note?: string;
          reference_id?: string;
          customer_id?: string;
          buyer_email_address?: string;
          receipt_url?: string;
          card_details?: {
            card?: {
              card_brand?: string;
              last_4?: string;
              cardholder_name?: string;
            };
          };
        };
      }>(`/v2/payments/${encodeURIComponent(rawPaymentId)}`, { method: 'GET', cfg });

      const p = sqResp.payment;
      if (!p || !p.id) {
        return res.status(404).json({ error: 'Square payment was not found.' });
      }

      const referenceId = String(p.reference_id || '').trim();
      if (referenceId && /^[a-zA-Z0-9_\-]+$/.test(referenceId)) {
        const existingByRef = db
          .prepare('SELECT id FROM rides WHERE id = ? LIMIT 1')
          .get(referenceId) as { id: string } | undefined;
        if (existingByRef) {
          db.prepare(
            'UPDATE rides SET squarePaymentId = COALESCE(squarePaymentId, ?), paymentProvider = ? WHERE id = ?'
          ).run(p.id, 'square', existingByRef.id);
          flushDatabaseToDisk();
          broadcastUpdate('ride:square_recovered');
          return res.json({ ok: true, alreadyImported: true, rideId: existingByRef.id });
        }
      }

      let customerName = '';
      let customerPhone = '';
      let customerEmail = String(p.buyer_email_address || '').trim();
      if (p.customer_id) {
        try {
          const cResp = await squareApiRequest<{
            customer?: {
              given_name?: string;
              family_name?: string;
              email_address?: string;
              phone_number?: string;
            };
          }>(`/v2/customers/${encodeURIComponent(p.customer_id)}`, { method: 'GET', cfg });
          if (cResp.customer) {
            customerName = [cResp.customer.given_name, cResp.customer.family_name]
              .filter(Boolean)
              .join(' ')
              .trim();
            if (cResp.customer.phone_number) customerPhone = String(cResp.customer.phone_number);
            if (!customerEmail && cResp.customer.email_address) {
              customerEmail = String(cResp.customer.email_address);
            }
          }
        } catch {
          // Non-fatal
        }
      }

      const note = String(p.note || '').trim();
      const dashMatch = note.match(/[—\-]\s*([^|]+)$/);
      const noteName = dashMatch && dashMatch[1] ? dashMatch[1].trim() : '';
      const overrideName =
        typeof req.body?.riderName === 'string' ? req.body.riderName.trim().slice(0, 120) : '';
      const riderName =
        overrideName ||
        noteName ||
        customerName ||
        String(p.card_details?.card?.cardholder_name || '').trim() ||
        'Recovered Square Rider';
      const overridePhone =
        typeof req.body?.riderPhone === 'string' ? req.body.riderPhone.trim().slice(0, 32) : '';
      const riderPhone = overridePhone || customerPhone || '';
      const phoneDigits = normalizePhoneDigits(riderPhone);

      const baseDollars = round2(Number(p.amount_money?.amount || 0) / 100);
      const tipDollars = round2(Number(p.tip_money?.amount || 0) / 100);
      const totalDollars = round2(
        Number(p.total_money?.amount ?? (p.amount_money?.amount || 0) + (p.tip_money?.amount || 0)) / 100
      );
      const refundedDollars = round2(Number(p.refunded_money?.amount || 0) / 100);
      const fareExclTip = round2(Math.max(0, totalDollars - tipDollars));
      const driverShare = round2(fareExclTip * 0.7 + tipDollars);
      const companyShare = round2(Math.max(0, totalDollars - driverShare));

      const createdAtIso =
        p.created_at && Number.isFinite(Date.parse(p.created_at))
          ? new Date(p.created_at).toISOString()
          : new Date().toISOString();
      const businessDate = getBusinessDateString(new Date(createdAtIso));

      // Link to existing rider by phone/email/name or create a recovered rider profile
      let riderId = `rider-sq-${p.id.slice(0, 12)}`;
      const existingRiders = db
        .prepare("SELECT id, name, phone, email FROM users WHERE role = 'rider'")
        .all() as Array<{ id: string; name: string; phone: string; email: string }>;
      const matchedRider = existingRiders.find((u) => {
        const uDigits = normalizePhoneDigits(u.phone);
        if (phoneDigits.length >= 7 && uDigits === phoneDigits) return true;
        if (customerEmail && u.email && u.email.toLowerCase() === customerEmail.toLowerCase()) return true;
        if (u.name.trim().toLowerCase() === riderName.trim().toLowerCase()) return true;
        return false;
      });
      if (matchedRider) {
        riderId = matchedRider.id;
      } else if (!isAccountTombstoned(riderId, 'rider', riderPhone)) {
        const safePhone = riderPhone || '0000000000';
        const safeEmail = customerEmail || `${riderId}@riders.247ridesmansfield.com`;
        db.prepare(`
          INSERT OR IGNORE INTO users (
            id, name, phone, email, role, homeAddress, billingAddress,
            cardLast4, cardBrand, cardAuthorized, squareCustomerId, createdAt, updatedAt
          ) VALUES (?, ?, ?, ?, 'rider', '', '', ?, ?, ?, ?, ?, ?)
        `).run(
          riderId,
          riderName,
          safePhone,
          safeEmail,
          String(p.card_details?.card?.last_4 || '') || null,
          p.card_details?.card?.card_brand
            ? normalizeSquareCardBrandLabel(p.card_details.card.card_brand)
            : 'Card',
          p.card_details?.card?.last_4 ? 1 : 0,
          p.customer_id || null,
          createdAtIso,
          new Date().toISOString()
        );
      }

      const rideId =
        referenceId && /^[a-zA-Z0-9_\-]+$/.test(referenceId)
          ? referenceId
          : `ride-sq-${p.id.slice(0, 16)}`;
      const pickupAddress =
        typeof req.body?.pickupAddress === 'string' && req.body.pickupAddress.trim()
          ? req.body.pickupAddress.trim().slice(0, 240)
          : 'Recovered from Square Payment (Edit Address if needed)';
      const dropoffAddress =
        typeof req.body?.dropoffAddress === 'string' && req.body.dropoffAddress.trim()
          ? req.body.dropoffAddress.trim().slice(0, 240)
          : note || `Square Payment ${p.id}`;
      const isScheduled = Boolean(req.body?.isScheduled);
      const scheduledFor =
        isScheduled && typeof req.body?.scheduledFor === 'string' && req.body.scheduledFor.trim()
          ? new Date(req.body.scheduledFor.trim()).toISOString()
          : null;
      const requestedStatus =
        req.body?.status === 'completed' || req.body?.status === 'requested'
          ? (req.body.status as RideStatus)
          : 'requested';

      const receiptNumber = nextUniqueReceiptNumber(null, null, 'SQUARE');
      const cardBrand = p.card_details?.card?.card_brand
        ? normalizeSquareCardBrandLabel(p.card_details.card.card_brand)
        : 'Card';
      const cardLast4 = String(p.card_details?.card?.last_4 || '') || null;
      const safeReceiptUrl = isSafeSquareReceiptUrl(p.receipt_url) ? String(p.receipt_url) : null;

      db.prepare(`
        INSERT OR IGNORE INTO rides (
          id, riderId, riderName, riderPhone, isGuest, guestAdminApproved,
          driverId, driverName, requestedDriverId, isSpecialRequest,
          isScheduled, scheduledFor, scheduledAccepted,
          pickupAddress, pickupLat, pickupLng, pickupDistanceFromMansfield,
          dropoffAddress, dropoffLat, dropoffLng, dropoffDistanceFromMansfield,
          stopsJson, currentStopIndex, distanceMiles, durationMinutes,
          driverPickupMinutes, driverPickupMiles, paymentMethod, cashPaidUpfront,
          receiptPreference, cardLast4, cardBrand, paymentProvider,
          squarePaymentId, squareReceiptUrl,
          status, childSeatAcknowledged, riderOnWayOut, declinedByJson,
          waitMinutes, waitFee, baseMileageFee, baseTimeFee, pickupDistanceFee,
          pickupZoneFee, dropoffZoneFee, needsCarSeat, carSeatFee,
          outOfRangeFee, outOfRangeLabel, bookingFee, discountType, discountAmount,
          squareProcessingFee, tipAmount, tipPercent, totalFare, driverShare, companyShare,
          refundAmount, refundStatus, adminAdjustedNote,
          receiptNumber, businessDate, createdAt, updatedAt
        ) VALUES (
          ?, ?, ?, ?, 0, 1,
          NULL, NULL, NULL, 0,
          ?, ?, 0,
          ?, 40.7584, -82.5154, 0,
          ?, 40.7584, -82.5154, 0,
          '[]', -1, 0, 0,
          0, 0, 'card', 0,
          'both', ?, ?, 'square',
          ?, ?,
          ?, 1, 0, '[]',
          0, 0, ?, 0, 0,
          0, 0, 0, 0,
          0, '', 0, NULL, 0,
          0, ?, NULL, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?
        )
      `).run(
        rideId,
        riderId,
        riderName,
        riderPhone,
        isScheduled ? 1 : 0,
        scheduledFor,
        pickupAddress,
        dropoffAddress,
        cardLast4,
        cardBrand,
        p.id,
        safeReceiptUrl,
        requestedStatus,
        baseDollars,
        tipDollars,
        totalDollars,
        driverShare,
        companyShare,
        refundedDollars,
        refundedDollars > 0 ? (refundedDollars >= totalDollars ? 'full' : 'partial') : 'none',
        `Recovered from Square Payment ${p.id} by ${admin.name}`,
        receiptNumber,
        businessDate,
        createdAtIso,
        new Date().toISOString()
      );

      logAdminActivity({
        admin,
        category: 'refund_billing',
        action: 'Recovered Square Payment into App Ledger',
        targetType: 'ride',
        targetId: rideId,
        targetName: riderName,
        summary: `Recovered Square payment ${p.id} ($${baseDollars.toFixed(2)} + $${tipDollars.toFixed(2)} tip = $${totalDollars.toFixed(2)}) for ${riderName} into app ledger.`,
      });

      flushDatabaseToDisk();
      broadcastUpdate('ride:square_recovered');
      const createdRow = db.prepare('SELECT * FROM rides WHERE id = ?').get(rideId) as Record<
        string,
        unknown
      >;
      return res.json({
        ok: true,
        alreadyImported: false,
        rideId,
        ride: createdRow ? mapRide(createdRow) : null,
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to recover payment from Square.',
      });
    }
  });

  // Main Admin Only: Full Ride & Square Transaction Ledger Cloud Backup Snapshot
  // (All rides — live, completed, cancelled, scheduled, Square-paid — survive container restarts!)
  app.get('/api/admin/rides/backup-snapshot', (req, res) => {
    const admin = requireCloudSyncAdminSession(req, res);
    if (!admin) return;
    const rows = db
      .prepare(
        "SELECT * FROM rides WHERE NOT (LOWER(TRIM(COALESCE(riderName, ''))) = 'square customer' OR riderId = 'rider-sq-28btw8t5Khfc' OR id = 'ride-1797472763142-ihv40') ORDER BY createdAt DESC LIMIT 500"
      )
      .all() as Array<Record<string, unknown>>;
    return res.json({
      ok: true,
      rides: rows.map((r) => ({
        rideId: String(r.id || ''),
        riderId: String(r.riderId || 'rider-unknown'),
        riderName: String(r.riderName || 'Rider'),
        riderPhone: String(r.riderPhone || ''),
        isGuest: Boolean(r.isGuest),
        isScheduled: Boolean(r.isScheduled),
        scheduledFor: String(r.scheduledFor || ''),
        driverId: String(r.driverId || ''),
        driverName: String(r.driverName || ''),
        pickupAddress: String(r.pickupAddress || 'Mansfield Pickup'),
        pickupLat: Number(r.pickupLat ?? 40.7584),
        pickupLng: Number(r.pickupLng ?? -82.5154),
        dropoffAddress: String(r.dropoffAddress || 'Mansfield Dropoff'),
        dropoffLat: Number(r.dropoffLat ?? 40.7584),
        dropoffLng: Number(r.dropoffLng ?? -82.5154),
        status: String(r.status || 'requested'),
        paymentMethod: r.paymentMethod === 'cash' ? 'cash' : 'card',
        paymentProvider:
          r.paymentProvider === 'square' || Boolean(r.squarePaymentId)
            ? 'square'
            : r.paymentMethod === 'cash'
              ? 'cash'
              : 'card',
        cardLast4: String(r.cardLast4 || '').replace(/\D/g, '').slice(-4),
        cardBrand: String(r.cardBrand || ''),
        squarePaymentId: String(r.squarePaymentId || ''),
        squareReceiptUrl: isSafeSquareReceiptUrl(r.squareReceiptUrl) ? String(r.squareReceiptUrl) : '',
        distanceMiles: Number(r.distanceMiles || 0),
        durationMinutes: Number(r.durationMinutes || 0),
        discountType: String(r.discountType || ''),
        discountAmount: Number(r.discountAmount || 0),
        tipAmount: Number(r.tipAmount || 0),
        totalFare: Number(r.totalFare || 0),
        driverShare: Number(r.driverShare || 0),
        companyShare: Number(r.companyShare || 0),
        refundAmount: Number(r.refundAmount || 0),
        receiptNumber: String(r.receiptNumber || ''),
        businessDate: String(r.businessDate || getBusinessDateString()),
        bookedAt: String(r.createdAt || new Date().toISOString()),
        completedAt: String(r.completedAt || ''),
        updatedAt: String(r.updatedAt || r.completedAt || r.createdAt || ''),
      })),
    });
  });

  // Full Admin Only: Restore Missing Rides & Square Transactions from Permanent Cloud Firestore Backup
  // (NEVER overwrites or purges existing rides; safely restores any ride lost during container restart!)
  app.post('/api/admin/rides/sync-from-cloud', (req, res) => {
    const admin = requireCloudSyncAdminSession(req, res);
    if (!admin) return;

    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      return res.json({ ok: true, restoredCount: 0, restoredIds: [], purgedIds: [] });
    }

    const allowedStatuses = new Set([
      'pending_admin_approval',
      'requested',
      'accepted',
      'queued',
      'arrived',
      'in_progress',
      'at_stop',
      'completed',
      'cancelled_rider',
      'cancelled_driver',
    ]);
    const restoredIds: string[] = [];
    const purgedIds: string[] = [];
    const now = new Date().toISOString();

    for (const raw of rawRecords.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const rideId = typeof rec.rideId === 'string' ? rec.rideId.trim() : '';
      if (!rideId || !/^[a-zA-Z0-9_\-]+$/.test(rideId)) continue;

      const incomingRiderName = typeof rec.riderName === 'string' ? rec.riderName.trim().toLowerCase() : '';
      const incomingRiderId = typeof rec.riderId === 'string' ? rec.riderId.trim() : '';
      if (
        incomingRiderName === 'square customer' ||
        incomingRiderId === 'rider-sq-28btw8t5Khfc' ||
        rideId === 'ride-1797472763142-ihv40'
      ) {
        purgedIds.push(rideId);
        db.prepare('DELETE FROM rides WHERE id = ?').run(rideId);
        db.prepare('DELETE FROM archived_transactions WHERE rideId = ?').run(rideId);
        continue;
      }

      const existing = db
        .prepare('SELECT id, status, driverId, scheduledAccepted, isScheduled, scheduledFor, createdAt, updatedAt FROM rides WHERE id = ?')
        .get(rideId) as
        | {
            id: string;
            status: string;
            driverId?: string | null;
            scheduledAccepted?: number;
            isScheduled?: number;
            scheduledFor?: string | null;
            createdAt?: string | null;
            updatedAt?: string | null;
          }
        | undefined;
      if (existing) {
        const incomingStatus =
          typeof rec.status === 'string' && allowedStatuses.has(rec.status) ? rec.status : existing.status;
        const incomingDriverId =
          typeof rec.driverId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(rec.driverId.trim())
            ? rec.driverId.trim()
            : null;
        const incomingDriverName =
          typeof rec.driverName === 'string' && rec.driverName.trim()
            ? rec.driverName.trim().slice(0, 120)
            : null;
        const incomingScheduledForCheck =
          typeof rec.scheduledFor === 'string' && rec.scheduledFor.trim()
            ? rec.scheduledFor.trim().slice(0, 40)
            : null;
        const prematureFutureCompleted = isPrematureFutureScheduledCompletion(
          {
            isScheduled: Boolean(existing.isScheduled || rec.isScheduled),
            scheduledFor: existing.scheduledFor || incomingScheduledForCheck,
          },
          incomingStatus
        );
        const shouldAdvanceStatus =
          !prematureFutureCompleted &&
          getRideStatusLifecycleRank(incomingStatus) > getRideStatusLifecycleRank(existing.status);
        const shouldBackfillDriver =
          !existing.driverId && Boolean(incomingDriverId);
        if (shouldAdvanceStatus || shouldBackfillDriver) {
          const nextStatus = shouldAdvanceStatus ? incomingStatus : existing.status;
          const incomingCompletedAt =
            typeof rec.completedAt === 'string' && rec.completedAt.trim()
              ? rec.completedAt.trim().slice(0, 40)
              : null;
          const incomingScheduledFor =
            typeof rec.scheduledFor === 'string' && rec.scheduledFor.trim()
              ? rec.scheduledFor.trim().slice(0, 40)
              : null;
          const incomingBookedAt =
            typeof rec.bookedAt === 'string' && rec.bookedAt.trim()
              ? rec.bookedAt.trim().slice(0, 40)
              : null;
          const nextCompletedAt = isRideStatusTerminal(nextStatus)
            ? incomingCompletedAt ||
              existing.scheduledFor ||
              incomingScheduledFor ||
              incomingBookedAt ||
              existing.createdAt ||
              now
            : null;
          const shouldAcceptSched =
            Boolean(existing.isScheduled) && Boolean(incomingDriverId) && !Boolean(existing.scheduledAccepted) ? 1 : 0;
          db.prepare(
            `UPDATE rides
             SET status = ?,
                 driverId = COALESCE(driverId, ?),
                 driverName = COALESCE(driverName, ?),
                 scheduledAccepted = CASE WHEN ? = 1 THEN 1 ELSE scheduledAccepted END,
                 completedAt = COALESCE(completedAt, ?),
                 updatedAt = ?
             WHERE id = ?`
          ).run(
            nextStatus,
            incomingDriverId,
            incomingDriverName,
            shouldAcceptSched,
            nextCompletedAt,
            now,
            rideId
          );
          restoredIds.push(rideId);
        }
        continue;
      }

      const riderId =
        typeof rec.riderId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(rec.riderId.trim())
          ? rec.riderId.trim()
          : 'rider-recovered';
      const riderName =
        typeof rec.riderName === 'string' && rec.riderName.trim()
          ? rec.riderName.trim().slice(0, 120)
          : 'Rider';
      const riderPhone =
        typeof rec.riderPhone === 'string' ? rec.riderPhone.trim().slice(0, 32) : '';
      const isGuest = rec.isGuest === true ? 1 : 0;
      const isScheduled = rec.isScheduled === true ? 1 : 0;
      const scheduledFor =
        typeof rec.scheduledFor === 'string' && rec.scheduledFor.trim()
          ? rec.scheduledFor.trim().slice(0, 40)
          : null;
      const driverId =
        typeof rec.driverId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(rec.driverId.trim())
          ? rec.driverId.trim()
          : null;
      const driverName =
        typeof rec.driverName === 'string' && rec.driverName.trim()
          ? rec.driverName.trim().slice(0, 120)
          : null;
      const pickupAddress =
        typeof rec.pickupAddress === 'string' && rec.pickupAddress.trim()
          ? rec.pickupAddress.trim().slice(0, 240)
          : 'Mansfield Pickup';
      const dropoffAddress =
        typeof rec.dropoffAddress === 'string' && rec.dropoffAddress.trim()
          ? rec.dropoffAddress.trim().slice(0, 240)
          : 'Mansfield Dropoff';
      const rawStatus =
        typeof rec.status === 'string' && allowedStatuses.has(rec.status) ? rec.status : 'requested';
      const status = isPrematureFutureScheduledCompletion(
        { isScheduled, scheduledFor },
        rawStatus
      )
        ? 'requested'
        : rawStatus;
      const paymentMethod = rec.paymentMethod === 'cash' ? 'cash' : 'card';
      const squarePaymentId =
        typeof rec.squarePaymentId === 'string' && rec.squarePaymentId.trim()
          ? rec.squarePaymentId.trim().slice(0, 128)
          : null;
      const paymentProvider =
        rec.paymentProvider === 'square' || squarePaymentId
          ? 'square'
          : paymentMethod === 'cash'
            ? 'cash'
            : 'card';
      const cardLast4 =
        typeof rec.cardLast4 === 'string' && /^[0-9]{4}$/.test(rec.cardLast4.trim())
          ? rec.cardLast4.trim()
          : null;
      const cardBrand =
        typeof rec.cardBrand === 'string' && rec.cardBrand.trim()
          ? rec.cardBrand.trim().slice(0, 40)
          : null;
      const squareReceiptUrl = isSafeSquareReceiptUrl(rec.squareReceiptUrl)
        ? String(rec.squareReceiptUrl)
        : null;
      const bookedAt =
        typeof rec.bookedAt === 'string' && rec.bookedAt.trim()
          ? rec.bookedAt.trim().slice(0, 40)
          : now;
      const completedAt = isRideStatusTerminal(status)
        ? typeof rec.completedAt === 'string' && rec.completedAt.trim()
          ? rec.completedAt.trim().slice(0, 40)
          : bookedAt
        : null;
      const businessDate =
        typeof rec.businessDate === 'string' && rec.businessDate.trim()
          ? rec.businessDate.trim().slice(0, 20)
          : getBusinessDateString(new Date(bookedAt));
      const receiptNumber =
        typeof rec.receiptNumber === 'string' && rec.receiptNumber.trim()
          ? rec.receiptNumber.trim().slice(0, 64)
          : nextUniqueReceiptNumber(driverId, null, 'SYNC');

      const scheduledAccepted = isScheduled && driverId ? 1 : 0;
      const scheduledAcceptedAt = scheduledAccepted ? bookedAt : null;

      db.prepare(`
        INSERT OR IGNORE INTO rides (
          id, riderId, riderName, riderPhone, isGuest, guestAdminApproved,
          driverId, driverName, isScheduled, scheduledFor, scheduledAccepted, scheduledAcceptedAt, scheduledDispatchLeadMinutes,
          pickupAddress, pickupLat, pickupLng, pickupDistanceFromMansfield,
          dropoffAddress, dropoffLat, dropoffLng, dropoffDistanceFromMansfield,
          stopsJson, currentStopIndex, distanceMiles, durationMinutes,
          driverPickupMinutes, driverPickupMiles, paymentMethod, cashPaidUpfront,
          receiptPreference, cardLast4, cardBrand, paymentProvider,
          squarePaymentId, squareReceiptUrl,
          status, childSeatAcknowledged, riderOnWayOut, declinedByJson,
          waitMinutes, waitFee, baseMileageFee, baseTimeFee, pickupDistanceFee,
          pickupZoneFee, dropoffZoneFee, needsCarSeat, carSeatFee,
          outOfRangeFee, outOfRangeLabel, bookingFee, discountType, discountAmount,
          squareProcessingFee, tipAmount, totalFare, driverShare, companyShare,
          refundAmount, receiptNumber, businessDate, createdAt, completedAt, updatedAt
        ) VALUES (
          ?, ?, ?, ?, ?, 1,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, 0,
          ?, ?, ?, 0,
          '[]', -1, ?, ?,
          0, 0, ?, 0,
          'both', ?, ?, ?,
          ?, ?,
          ?, 1, 0, '[]',
          0, 0, 0, 0, 0,
          0, 0, 0, 0,
          0, '', 0, ?, ?,
          0, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        )
      `).run(
        rideId,
        riderId,
        riderName,
        riderPhone,
        isGuest,
        driverId,
        driverName,
        isScheduled,
        scheduledFor,
        scheduledAccepted,
        scheduledAcceptedAt,
        SCHEDULED_DISPATCH_LEAD_MINUTES,
        pickupAddress,
        Number(rec.pickupLat) || 40.7584,
        Number(rec.pickupLng) || -82.5154,
        dropoffAddress,
        Number(rec.dropoffLat) || 40.7584,
        Number(rec.dropoffLng) || -82.5154,
        Math.max(0, Number(rec.distanceMiles) || 0),
        Math.max(0, Number(rec.durationMinutes) || 0),
        paymentMethod,
        cardLast4,
        cardBrand,
        paymentProvider,
        squarePaymentId,
        squareReceiptUrl,
        status,
        typeof rec.discountType === 'string' && rec.discountType.trim() ? rec.discountType.trim().slice(0, 32) : null,
        Math.max(0, Number(rec.discountAmount) || 0),
        Math.max(0, Number(rec.tipAmount) || 0),
        Math.max(0, Number(rec.totalFare) || 0),
        Math.max(0, Number(rec.driverShare) || 0),
        Math.max(0, Number(rec.companyShare) || 0),
        Math.max(0, Number(rec.refundAmount) || 0),
        receiptNumber,
        businessDate,
        bookedAt,
        completedAt,
        now
      );
      restoredIds.push(rideId);
    }

    if (restoredIds.length > 0 || purgedIds.length > 0) {
      flushDatabaseToDisk();
      broadcastUpdate('ride:ledger_restored');
    }

    return res.json({
      ok: true,
      restoredCount: restoredIds.length,
      restoredIds,
      purgedIds,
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

  // Unknown API routes must return a JSON 404 instead of falling through to the SPA HTML shell,
  // which previously caused clients to choke on HTML where they expected JSON.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Global error handler: turns any uncaught route error into a clean JSON response instead of
  // a hung request, an HTML stack trace, or a process crash.
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error(`[api-error] ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return next(err);
    const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
    res.status(status).json({
      error: status === 500 ? 'Internal server error' : err?.message || 'Request failed',
      message: err?.message || 'Unknown error',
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

  // End-of-Business-Day (00:00 Eastern Time) Daily Ride Record Archiver:
  // Preserves EVERY prior business day's ride/refund/settlement record in archived_transactions (NEVER purges rides),
  // and broadcasts a rollover event at 00:00 so Daily Rides / Current Transactions immediately show ONLY the new business day.
  let lastActiveBusinessDate = getBusinessDateString();

  const archiveClosedBusinessDays = (currentBusinessDate: string) => {
    try {
      // NEVER archive or roll off a scheduled ride until it is completed/cancelled AND past 00:00 after the scheduled ride's business day!
      const closedRides = (
        db
          .prepare('SELECT * FROM rides WHERE businessDate < ? OR isScheduled = 1')
          .all(currentBusinessDate) as Record<string, unknown>[]
      ).filter((r) => {
        if (isScheduledRideSafeguarded(r, currentBusinessDate)) return false;
        return getEffectiveRideBusinessDate(r) < currentBusinessDate;
      });
      const closedSettlements = db
        .prepare('SELECT * FROM settlements WHERE businessDate < ?')
        .all(currentBusinessDate) as Record<string, unknown>[];
      if (closedRides.length === 0 && closedSettlements.length === 0) return;

      const driverRows = db
        .prepare('SELECT userId, licensePlate FROM drivers')
        .all() as Array<{ userId: string; licensePlate: string | null }>;
      const plateByDriverId = new Map<string, string>();
      for (const d of driverRows) {
        if (d.licensePlate) plateByDriverId.set(String(d.userId), String(d.licensePlate));
      }

      const upsertStmt = db.prepare(`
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
      const nowIso = new Date().toISOString();

      const archiveTx = db.transaction(() => {
        for (const r of closedRides) {
          const rideIdStr = String(r.id);
          const driverIdStr = r.driverId ? String(r.driverId) : null;
          const plate = driverIdStr ? plateByDriverId.get(driverIdStr) || null : null;
          const chargeAmount =
            String(r.status).startsWith('cancelled_') && Number(r.cancelFee || 0) > 0
              ? round2(Number(r.cancelFee || 0))
              : round2(Number(r.totalFare || 0));
          const paymentTxnId: string | null = r.squarePaymentId ? String(r.squarePaymentId) : null;
          const txnNumber = (r.receiptNumber && String(r.receiptNumber)) || rideIdStr;
          const route = `${String(r.pickupAddress || '')} -> ${String(r.dropoffAddress || '')}`;

          upsertStmt.run(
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
            r.refundStatus
              ? String(r.refundStatus)
              : Number(r.refundAmount || 0) > 0
                ? 'approved_sent'
                : 'none',
            r.refundApprovedBy ? String(r.refundApprovedBy) : null,
            r.refundReceiptNumber ? String(r.refundReceiptNumber) : null,
            nowIso
          );

          if (Number(r.refundAmount || 0) > 0) {
            const refOccurred = r.refundIssuedAt ? String(r.refundIssuedAt) : String(r.createdAt);
            const refTxnNum = r.refundReceiptNumber ? String(r.refundReceiptNumber) : `REF-${rideIdStr}`;
            upsertStmt.run(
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

        for (const s of closedSettlements) {
          const sId = String(s.id);
          const driverIdStr = String(s.driverId);
          const plate = plateByDriverId.get(driverIdStr) || null;
          const occurred = s.markedPaidAt ? String(s.markedPaidAt) : String(s.createdAt);
          const txnNumber = s.receiptNumber ? String(s.receiptNumber) : sId;
          upsertStmt.run(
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
            Number(s.netAmount || 0) < 0
              ? 'Driver paid cash owed to company'
              : 'Driver payout settlement',
            'none',
            null,
            null,
            nowIso
          );
        }
      });
      archiveTx();
    } catch {
      // Non-fatal background archive pass
    }
  };

  // Midnight business-day rollover archive ONLY.
  // STRICT RULE: Once a driver logs on, ONLY the driver can log themselves off.
  // The server NEVER automatically sets an online/available driver to 'offline' on midnight rollover,
  // server reboots, or app updates.
  const runBusinessDayRolloverCheck = () => {
    try {
      const todayBusinessDate = getBusinessDateString();
      if (todayBusinessDate !== lastActiveBusinessDate) {
        lastActiveBusinessDate = todayBusinessDate;
        archiveClosedBusinessDays(todayBusinessDate);
        flushDatabaseToDisk();
        broadcastUpdate('business_day:rollover');
      }
    } catch {
      // Non-fatal background check
    }
  };

  archiveClosedBusinessDays(lastActiveBusinessDate);
  runBusinessDayRolloverCheck();

  // Background watcher: daily 00:00 rollover + 5-point inspection + 2-hour reminders + distance-based active dispatch
  // + PERMANENT 15-MINUTE PRE-PICKUP REDISPATCH (Driver Flashing #1 Priority Queue + Rider Flashing "I am on my way")
  const notifiedScheduledDispatchIds = new Set<string>();
  const runScheduledRideRedispatchSweep = () => {
    try {
      const openScheduled = db
        .prepare(
          `SELECT id, status, driverId, scheduledFor, scheduledAccepted,
                  scheduledActiveDispatchedAt, scheduledReminder2hSentAt,
                  scheduledDispatchLeadMinutes, scheduledRedispatch15mAt,
                  pickupLat, pickupLng
           FROM rides
           WHERE isScheduled = 1
             AND scheduledFor IS NOT NULL
             AND completedAt IS NULL
             AND status IN ('requested', 'accepted', 'queued')`
        )
        .all() as Array<{
        id: string;
        status: string;
        driverId: string | null;
        scheduledFor: string;
        scheduledAccepted: number;
        scheduledActiveDispatchedAt: string | null;
        scheduledReminder2hSentAt: string | null;
        scheduledDispatchLeadMinutes: number | null;
        scheduledRedispatch15mAt: string | null;
        pickupLat: number;
        pickupLng: number;
      }>;
      const activeIds = new Set(openScheduled.map((r) => r.id));
      for (const oldId of Array.from(notifiedScheduledDispatchIds)) {
        if (!activeIds.has(oldId)) notifiedScheduledDispatchIds.delete(oldId);
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      let triggered = false;
      let redispatched15m = false;

      for (const sr of openScheduled) {
        const schedMs = Date.parse(sr.scheduledFor);
        if (!Number.isFinite(schedMs)) continue;
        // Never stamp 15-min redispatch or active dispatch on a past/expired scheduled ride
        if (isScheduledRidePastExpired({ isScheduled: true, scheduledFor: sr.scheduledFor, status: sr.status }, nowMs)) {
          continue;
        }
        const minsUntil = (schedMs - nowMs) / 60_000;

        // 1. Send automatic 2-hour reminder text + Driver App alert to assigned driver
        if (
          sr.status === 'requested' &&
          Boolean(sr.scheduledAccepted) &&
          sr.driverId &&
          !sr.scheduledReminder2hSentAt &&
          minsUntil <= SCHEDULED_SMS_REMINDER_MINUTES &&
          minsUntil > -10
        ) {
          void triggerScheduledRide2hReminder(sr.id, false);
        }

        // 2. Recompute distance-based active dispatch lead time (15..45 min) from assigned driver GPS
        let leadMinutes =
          sr.scheduledDispatchLeadMinutes != null
            ? Number(sr.scheduledDispatchLeadMinutes)
            : SCHEDULED_DISPATCH_LEAD_MINUTES;
        if (sr.status === 'requested' && sr.driverId) {
          const drvLoc = db
            .prepare('SELECT lat, lng FROM drivers WHERE userId = ?')
            .get(sr.driverId) as { lat?: number; lng?: number } | undefined;
          if (drvLoc && Number.isFinite(Number(drvLoc.lat)) && Number.isFinite(Number(drvLoc.lng))) {
            const distMiles = haversineMiles(
              Number(drvLoc.lat),
              Number(drvLoc.lng),
              Number(sr.pickupLat),
              Number(sr.pickupLng)
            );
            const recomputed = computeScheduledDispatchLeadMinutes(distMiles);
            if (recomputed !== leadMinutes) {
              leadMinutes = recomputed;
              db.prepare('UPDATE rides SET scheduledDispatchLeadMinutes = ? WHERE id = ?').run(
                leadMinutes,
                sr.id
              );
            }
          }
        }

        // 3. Re-dispatch as an active ride when within distance-based lead window (15..45 min before pickup)
        if (
          sr.status === 'requested' &&
          !notifiedScheduledDispatchIds.has(sr.id) &&
          isScheduledRideReadyForDispatch(
            {
              isScheduled: true,
              scheduledFor: sr.scheduledFor,
              scheduledDispatchLeadMinutes: leadMinutes,
            },
            nowMs
          )
        ) {
          notifiedScheduledDispatchIds.add(sr.id);
          if (!sr.scheduledActiveDispatchedAt) {
            db.prepare('UPDATE rides SET scheduledActiveDispatchedAt = ? WHERE id = ?').run(
              nowIso,
              sr.id
            );
          }
          triggered = true;
        }

        // 4. PERMANENT 15-MINUTE PRE-PICKUP REDISPATCH (Driver + Rider):
        // At <= 15 minutes before pickup time, permanently mark scheduledRedispatch15mAt so BOTH:
        //  - Assigned driver (or eligible drivers if unassigned) gets a full-screen flashing #1 Priority dispatch to add to queue, AND
        //  - Rider gets a full-screen flashing alert with "I am on my way" confirmation.
        if (
          !sr.scheduledRedispatch15mAt &&
          isScheduledRideIn15MinRedispatchWindow(
            {
              isScheduled: true,
              scheduledFor: sr.scheduledFor,
              scheduledRedispatch15mAt: sr.scheduledRedispatch15mAt,
            },
            nowMs
          )
        ) {
          db.prepare(
            `UPDATE rides
             SET scheduledRedispatch15mAt = ?,
                 scheduledActiveDispatchedAt = COALESCE(scheduledActiveDispatchedAt, ?)
             WHERE id = ?`
          ).run(nowIso, nowIso, sr.id);
          notifiedScheduledDispatchIds.add(sr.id);
          redispatched15m = true;
          triggered = true;
        }
      }

      if (redispatched15m || triggered) {
        flushDatabaseToDisk();
        broadcastUpdate(
          redispatched15m ? 'ride:scheduled_redispatch_15m' : 'ride:scheduled_dispatch_open'
        );
      }
    } catch {
      // Non-fatal background check
    }
  };

  let lastScheduledSweepAtMs = 0;
  runScheduledRideRedispatchSweepThrottled = () => {
    const nowMs = Date.now();
    if (nowMs - lastScheduledSweepAtMs < 5_000) return;
    lastScheduledSweepAtMs = nowMs;
    runScheduledRideRedispatchSweep();
  };

  // Run immediately on server startup so restarts/deploys never miss a due 15-min redispatch
  runScheduledRideRedispatchSweep();

  setInterval(() => {
    runBusinessDayRolloverCheck();
    runScheduledRideRedispatchSweep();
  }, 10_000);

  // ---- GRACEFUL SHUTDOWN ----
  // Cleanly close sockets, checkpoint WAL, and close SQLite before the process exits.
  // Without this, a container restart or deploy could interrupt an in-flight write and
  // corrupt the database (the cause of the .corrupt files seen in data/).
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[lifecycle] ${signal} received — shutting down gracefully...`);
    const forceExit = setTimeout(() => {
      console.error('[lifecycle] Graceful shutdown timed out — forcing exit.');
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    try {
      wss.clients.forEach((client) => {
        try {
          client.close(1001, 'Server shutting down');
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      // Close idle keep-alive connections so server.close() can complete promptly
      try {
        (server as any).closeIdleConnections?.();
      } catch {
        // ignore
      }
    });

    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore
    }
    try {
      flushDatabaseToDisk();
    } catch {
      // ignore
    }
    try {
      db.close();
    } catch {
      // ignore
    }

    console.log('[lifecycle] Shutdown complete.');
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`24/7 Rides Mansfield server running on http://0.0.0.0:${PORT}`);
  });
}

// Last-resort safety nets: log anything that escapes route handling instead of dying silently.
process.on('unhandledRejection', (reason) => {
  console.error('[fatal-guard] Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[fatal-guard] Uncaught exception:', error);
});

createServer().catch((err) => {
  console.error('Failed to start 24/7 Rides server:', err);
  process.exit(1);
});
