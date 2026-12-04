export const LIMITED_ADMIN_MAX_REFUND_DOLLARS = 25;

export interface AdminIdentityLike {
  id?: string | null;
  name?: string | null;
  role?: string | null;
  adminTitle?: string | null;
  isAlsoDriver?: boolean | number | null;
  staffClassification?: string | null;
}

/**
 * Main Admin Jack Hardy (admin-2).
 */
export function isJackAdmin(user?: AdminIdentityLike | null): boolean {
  if (!user) return false;
  if (user.role !== 'admin' && user.role !== 'co_admin') return false;
  if (user.id === 'admin-2') return true;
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
 * Anyone labeled as Admin Only (including Gage, Alex, and any onboarded Admin Only account)
 * is strictly limited to:
 *  1) Live Fleet (including Drivers Available & Queue Moving override controls)
 *  2) Riders
 *  3) Transactions (refunds up to $25.00 only)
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
    return `Admin Only · Live Fleet, Riders & Refunds ≤ $${LIMITED_ADMIN_MAX_REFUND_DOLLARS.toFixed(2)}`;
  }
  if (isFullAdminAccount(user)) {
    return 'Full Admin · All Admin Responsibilities';
  }
  return 'Supervisor';
}
