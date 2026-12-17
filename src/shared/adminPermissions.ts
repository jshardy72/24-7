export const LIMITED_ADMIN_MAX_REFUND_DOLLARS = 25;

export const ADMIN_ONLY_PROTOCOL_TITLE =
  'Admin Only (Live Fleet, Scheduled Rides, Chat, Riders & ≤$25 Refunds)';

export const ADMIN_ONLY_ALLOWED_CATEGORIES = [
  'Live Fleet (Drivers Available & Queue Moving)',
  'Scheduled Rides',
  'Supervisor Chat',
  'Riders',
  `Transactions (Refunds up to $${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)} max)`,
] as const;

export interface AdminIdentityLike {
  id?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  role?: string | null;
  adminTitle?: string | null;
  isAlsoDriver?: boolean | number | null;
  staffClassification?: string | null;
}

/**
 * Main Admin / Owner Jack Hardy (admin-2) — Master Owner Override:
 * Has unrestricted access to everything across the Admin Portal, overriding normal parameters
 * (including Driver Payouts, Cash Owed Collection, all tabs, unlimited refunds, overrides, and deletions).
 */
export function isJackAdmin(user?: AdminIdentityLike | null): boolean {
  if (!user) return false;
  if (user.role !== 'admin' && user.role !== 'co_admin') return false;
  if (user.id === 'admin-2') return true;
  const email = String(user.email || '').trim().toLowerCase();
  if (email === 'jshardy72@outlook.com' || email === 'jack.hardy@247ridesmansfield.com') {
    return true;
  }
  const digits = String(user.phone || '').replace(/\D/g, '').slice(-10);
  if (digits === '6145124390') return true;
  const name = String(user.name || '').trim();
  return /\bjack\b/i.test(name);
}

/**
 * Mandi (e.g., Mandi Bonnette) has full Admin responsibilities alongside Main Admin Jack Hardy.
 */
export function isMandiAdmin(user?: AdminIdentityLike | null): boolean {
  if (!user) return false;
  if (user.role !== 'admin' && user.role !== 'co_admin') return false;
  if (user.id === 'admin-1') return true;
  const name = String(user.name || '').trim();
  return /\bmandi\b/i.test(name);
}

/**
 * Permanent Admin-Only Protocol (Gage Benner Standard):
 * EVERY onboarded Admin-Only account (including Gage Benner and ALL future Admin-Only hires)
 * is permanently limited exclusively to these 5 categories:
 *  1) Live Fleet (Drivers Available & Queue Moving override controls)
 *  2) Scheduled Rides (view all scheduled rides & trigger reminders)
 *  3) Supervisor Chat
 *  4) Riders (view/support — no sensitive account deletions/bans/VIP overrides)
 *  5) Transactions (refunds up to $25.00 max)
 * Admin-Only accounts never have access to Onboarding, Driver Checkout, Daily Totals, Payouts,
 * Analytics, Admin Management, or Full Admin settings.
 */
export function isLimitedChatRefundAdmin(user?: AdminIdentityLike | null): boolean {
  if (!user) return false;
  if (user.role !== 'admin' && user.role !== 'co_admin') return false;
  if (isJackAdmin(user) || isMandiAdmin(user)) return false;

  if (user.staffClassification === 'admin_only') return true;
  if (user.isAlsoDriver === false || user.isAlsoDriver === 0) return true;

  const name = String(user.name || '').trim();
  const title = String(user.adminTitle || '').trim();
  if (/\b(gage|alex)\b/i.test(name)) return true;
  if (
    /admin\s*only/i.test(title) ||
    /limited\s+admin/i.test(title) ||
    /operations\s+admin/i.test(title) ||
    /chat\s*(&|and)\s*refund/i.test(title)
  ) {
    return true;
  }
  return user.role === 'co_admin' && !Boolean(user.isAlsoDriver);
}

/**
 * Full Admin accounts (Main Admin Jack Hardy, Mandi Bonnette, and any non-Admin-Only full Admin)
 * receive full Admin Portal responsibilities (Onboarding, Driver Checkout, Admins, Riders,
 * Daily Total, Transactions + 12-Month Archive, Analytics, Activity Log, Drivers, Live Fleet,
 * Supervisor Chat, Launch Center).
 */
export function isFullAdminAccount(user?: AdminIdentityLike | null): boolean {
  if (!user) return false;
  if (user.role !== 'admin' && user.role !== 'co_admin') return false;
  if (isLimitedChatRefundAdmin(user)) return false;
  if (isJackAdmin(user) || isMandiAdmin(user)) return true;
  return user.role === 'admin';
}

/**
 * Driver Checkout Permissions:
 * - ONLY Jack Hardy may approve & mark paid for drivers owed a payout (all paid drivers).
 * - ONLY Jack Hardy or Mandi Bonnette may approve & check out Cash Owed balances.
 */
export function canApproveDriverPayoutCheckout(user?: AdminIdentityLike | null): boolean {
  return isJackAdmin(user);
}

export function canApproveCashOwedCheckout(user?: AdminIdentityLike | null): boolean {
  return isJackAdmin(user) || isMandiAdmin(user);
}

export function getMaxRefundAmountForAdmin(user?: AdminIdentityLike | null): number | null {
  return isLimitedChatRefundAdmin(user) ? LIMITED_ADMIN_MAX_REFUND_DOLLARS : null;
}

export function getAdminPermissionSummary(user?: AdminIdentityLike | null): string {
  if (!user) return 'Admin';
  if (isLimitedChatRefundAdmin(user)) {
    return `Admin Only · Live Fleet, Scheduled Rides, Supervisor Chat, Riders & Refunds ≤ $${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)}`;
  }
  if (isFullAdminAccount(user)) {
    return 'Full Admin · All Admin Responsibilities';
  }
  return 'Supervisor';
}
