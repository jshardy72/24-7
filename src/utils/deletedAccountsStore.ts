// Persistent client-side registry of Admin-deleted rider/staff tombstones.
// Prevents a stale browser tab, offline delete, or cross-container sync from EVER
// re-uploading or resurrecting an account that an Admin explicitly erased.

const STORAGE_KEY = '247rides_deleted_accounts_tombstones_v1';
export const DELETED_ACCOUNTS_UPDATED_EVENT = '247rides:deleted-accounts-updated';

export interface LocalDeletedAccountEntry {
  accountId: string;
  accountType: 'rider' | 'staff';
  phoneDigits: string;
  name: string;
  deletedAt: string;
}

function normalizePhone10(phone?: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.slice(-10);
}

export function readLocalDeletedAccounts(): LocalDeletedAccountEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LocalDeletedAccountEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.accountId === 'string' &&
        item.accountId.trim().length > 0 &&
        (item.accountType === 'rider' || item.accountType === 'staff')
    );
  } catch {
    return [];
  }
}

export function recordLocalDeletedAccount(params: {
  accountId: string;
  accountType: 'rider' | 'staff';
  phone?: string | null;
  name?: string | null;
  deletedAt?: string | null;
}): void {
  if (typeof window === 'undefined') return;
  const cleanId = String(params.accountId || '').trim();
  if (!cleanId) return;
  const phoneDigits = normalizePhone10(params.phone);
  const existing = readLocalDeletedAccounts();
  const filtered = existing.filter(
    (entry) =>
      !(
        entry.accountType === params.accountType &&
        (entry.accountId === cleanId || (phoneDigits && entry.phoneDigits === phoneDigits))
      )
  );
  filtered.unshift({
    accountId: cleanId,
    accountType: params.accountType,
    phoneDigits,
    name: String(params.name || '').trim().slice(0, 120),
    deletedAt: params.deletedAt || new Date().toISOString(),
  });
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered.slice(0, 300)));
    window.dispatchEvent(new Event(DELETED_ACCOUNTS_UPDATED_EVENT));
  } catch {
    // Ignore storage quota errors
  }
}

export function mergeServerDeletedAccountsToLocal(
  rows: Array<{
    accountId: string;
    accountType: 'rider' | 'staff';
    phoneDigits?: string | null;
    name?: string | null;
    deletedAt?: string | null;
  }>
): void {
  if (typeof window === 'undefined' || rows.length === 0) return;
  const existing = readLocalDeletedAccounts();
  const byKey = new Map<string, LocalDeletedAccountEntry>();
  for (const e of existing) {
    byKey.set(`${e.accountType}:${e.accountId}`, e);
  }
  let changed = false;
  for (const r of rows) {
    const cleanId = String(r.accountId || '').trim();
    if (!cleanId || (r.accountType !== 'rider' && r.accountType !== 'staff')) continue;
    const key = `${r.accountType}:${cleanId}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        accountId: cleanId,
        accountType: r.accountType,
        phoneDigits: normalizePhone10(r.phoneDigits),
        name: String(r.name || '').trim().slice(0, 120),
        deletedAt: r.deletedAt || new Date().toISOString(),
      });
      changed = true;
    }
  }
  if (!changed) return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Array.from(byKey.values()).slice(0, 300))
    );
    window.dispatchEvent(new Event(DELETED_ACCOUNTS_UPDATED_EVENT));
  } catch {
    // Ignore storage quota errors
  }
}
