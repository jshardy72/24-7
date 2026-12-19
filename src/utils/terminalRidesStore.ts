export type TerminalRideStatus = 'completed' | 'cancelled_driver' | 'cancelled_rider';

export interface LocalTerminalRideEntry {
  status: TerminalRideStatus;
  terminalAt: string;
}

const STORAGE_KEY = 'rides247_terminal_rides_v1';
export const TERMINAL_RIDES_UPDATED_EVENT = 'rides247:terminal-rides-updated';
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

function isValidTerminalStatus(value: unknown): value is TerminalRideStatus {
  return value === 'completed' || value === 'cancelled_driver' || value === 'cancelled_rider';
}

export function readLocalTerminalRides(): Record<string, LocalTerminalRideEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const nowMs = Date.now();
    const result: Record<string, LocalTerminalRideEntry> = {};
    for (const [rideId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!rideId || !entry || typeof entry !== 'object') continue;
      const rec = entry as { status?: unknown; terminalAt?: unknown };
      if (!isValidTerminalStatus(rec.status)) continue;
      const terminalAt =
        typeof rec.terminalAt === 'string' && rec.terminalAt.trim()
          ? rec.terminalAt.trim()
          : new Date().toISOString();
      const tsMs = Date.parse(terminalAt);
      if (Number.isFinite(tsMs) && nowMs - tsMs > RETENTION_MS) continue;
      result[rideId] = { status: rec.status, terminalAt };
    }
    return result;
  } catch {
    return {};
  }
}

function writeLocalTerminalRides(map: Record<string, LocalTerminalRideEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(TERMINAL_RIDES_UPDATED_EVENT));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function recordLocalTerminalRide(
  rideId: string,
  status: TerminalRideStatus,
  terminalAt?: string | null
): void {
  const cleanId = String(rideId || '').trim();
  if (!cleanId || !isValidTerminalStatus(status)) return;
  const current = readLocalTerminalRides();
  const nextTerminalAt =
    typeof terminalAt === 'string' && terminalAt.trim()
      ? terminalAt.trim()
      : current[cleanId]?.terminalAt || new Date().toISOString();
  if (current[cleanId]?.status === status) return;
  current[cleanId] = { status, terminalAt: nextTerminalAt };
  writeLocalTerminalRides(current);
}

export function recordLocalTerminalRidesBatch(
  entries: Array<{ rideId: string; status: string; terminalAt?: string | null }>
): boolean {
  if (!entries || entries.length === 0) return false;
  const current = readLocalTerminalRides();
  let changed = false;
  const nowIso = new Date().toISOString();
  for (const item of entries) {
    const cleanId = String(item.rideId || '').trim();
    if (!cleanId || !isValidTerminalStatus(item.status)) continue;
    if (current[cleanId]?.status === item.status) continue;
    current[cleanId] = {
      status: item.status,
      terminalAt:
        typeof item.terminalAt === 'string' && item.terminalAt.trim()
          ? item.terminalAt.trim()
          : current[cleanId]?.terminalAt || nowIso,
    };
    changed = true;
  }
  if (changed) {
    writeLocalTerminalRides(current);
  }
  return changed;
}

export function removeLocalTerminalRide(rideId: string): void {
  const cleanId = String(rideId || '').trim();
  if (!cleanId) return;
  const current = readLocalTerminalRides();
  if (!(cleanId in current)) return;
  delete current[cleanId];
  writeLocalTerminalRides(current);
}

export function removeLocalTerminalRidesBatch(rideIds: string[]): void {
  if (!rideIds || rideIds.length === 0) return;
  const current = readLocalTerminalRides();
  let changed = false;
  for (const id of rideIds) {
    const cleanId = String(id || '').trim();
    if (cleanId && cleanId in current) {
      delete current[cleanId];
      changed = true;
    }
  }
  if (changed) {
    writeLocalTerminalRides(current);
  }
}

