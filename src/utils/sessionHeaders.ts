/**
 * Shared client request headers for Driver & Admin persistent session endpoints.
 * Lets the server distinguish an embedded cross-site preview iframe (which needs
 * SameSite=None; Partitioned cookies) from top-level mobile PWAs & browsers
 * (which stay reliably signed in with native first-party SameSite=Lax cookies).
 *
 * Also persists and forwards the server-signed Daily 5-Point Vehicle Inspection
 * receipt (`X-Daily-Safety-Token`) so drivers are NEVER re-prompted for the
 * 5-point inspection more than once per Mansfield, Ohio business day (00:00–23:59 ET),
 * even across breaks, log-offs, app closes, cookie blocks, or container restarts.
 */

const DAILY_SAFETY_TOKEN_STORAGE_KEY = '247rides_daily_safety_token_v1';
const DAILY_SAFETY_META_STORAGE_KEY = '247rides_daily_safety_meta_v1';

interface LocalDailySafetyMetaEntry {
  businessDate: string;
  completedAt: string;
}

type LocalDailySafetyMetaMap = Record<string, LocalDailySafetyMetaEntry>;

function readLocalDailySafetyMeta(): LocalDailySafetyMetaMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DAILY_SAFETY_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as LocalDailySafetyMetaMap;
  } catch {
    return {};
  }
}

export function readStoredDailySafetyToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(DAILY_SAFETY_TOKEN_STORAGE_KEY);
    return raw && raw.includes('.') ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveDailySafetyReceipt(
  token?: string | null,
  meta?: { driverId: string; businessDate: string; completedAt: string }
): void {
  if (typeof window === 'undefined') return;
  try {
    if (token && token.includes('.')) {
      window.localStorage.setItem(DAILY_SAFETY_TOKEN_STORAGE_KEY, token.trim());
    }
    if (meta && meta.driverId && meta.businessDate) {
      const current = readLocalDailySafetyMeta();
      current[meta.driverId] = {
        businessDate: meta.businessDate,
        completedAt: meta.completedAt || new Date().toISOString(),
      };
      window.localStorage.setItem(DAILY_SAFETY_META_STORAGE_KEY, JSON.stringify(current));
    }
  } catch {
    // Ignore localStorage quota/private-mode errors
  }
}

export function captureDailySafetyTokenFromResponse(res: Response): void {
  try {
    const headerToken = res.headers.get('X-Daily-Safety-Token');
    if (headerToken && headerToken.includes('.')) {
      saveDailySafetyReceipt(headerToken);
    }
  } catch {
    // Ignore header read failures
  }
}

export function hasLocalDailySafetyReceiptForToday(
  driverId: string,
  businessDate: string
): boolean {
  if (!driverId || !businessDate) return false;
  const meta = readLocalDailySafetyMeta()[driverId];
  return Boolean(meta && meta.businessDate === businessDate);
}

export function getSessionRequestHeaders(
  extraHeaders?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  try {
    if (typeof window !== 'undefined' && window.self !== window.top) {
      headers['X-Embedded-Frame'] = '1';
    }
  } catch {
    // Accessing window.top throws SecurityError only inside a cross-origin iframe
    headers['X-Embedded-Frame'] = '1';
  }
  const safetyToken = readStoredDailySafetyToken();
  if (safetyToken && !headers['X-Daily-Safety-Token']) {
    headers['X-Daily-Safety-Token'] = safetyToken;
  }
  return headers;
}
