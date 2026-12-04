export interface PasswordValidationResult {
  valid: boolean;
  minLength: boolean;
  maxLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasNumber: boolean;
  hasSpecial: boolean;
  strengthLabel: 'Weak' | 'Good' | 'Strong';
  errors: string[];
}

/**
 * Enforces 24/7 Rides Driver & Admin Password Policy:
 * - Required: At least 8 and up to 16 characters
 * - Required: At least one uppercase letter (A-Z)
 * - Required: At least one lowercase letter (a-z)
 * - Required: At least one number (0-9)
 * - Encouraged: Special characters (!@#$%^&*...)
 */
export function validatePasswordStrength(password: string): PasswordValidationResult {
  const pwd = typeof password === 'string' ? password : '';
  const minLength = pwd.length >= 8;
  const maxLength = pwd.length <= 16;
  const hasUpper = /[A-Z]/.test(pwd);
  const hasLower = /[a-z]/.test(pwd);
  const hasNumber = /[0-9]/.test(pwd);
  const hasSpecial = /[^A-Za-z0-9]/.test(pwd);

  const errors: string[] = [];
  if (!minLength || !maxLength) errors.push('Must be at least 8 and up to 16 characters long.');
  if (!hasUpper) errors.push('Must include at least one uppercase letter (A-Z).');
  if (!hasLower) errors.push('Must include at least one lowercase letter (a-z).');
  if (!hasNumber) errors.push('Must include at least one number (0-9).');

  const valid = minLength && maxLength && hasUpper && hasLower && hasNumber;
  const strengthLabel: 'Weak' | 'Good' | 'Strong' = !valid
    ? 'Weak'
    : hasSpecial && pwd.length >= 10
      ? 'Strong'
      : hasSpecial
        ? 'Strong'
        : 'Good';

  return {
    valid,
    minLength,
    maxLength,
    hasUpper,
    hasLower,
    hasNumber,
    hasSpecial,
    strengthLabel,
    errors,
  };
}

/**
 * Normalizes a phone number string to its last 10 US digits for flexible phone login matching.
 */
export function normalizePhoneDigits(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Matches a stored phone number against a search query regardless of dashes, spaces, or parentheses.
 */
export function matchesPhoneSearch(storedPhone: string | null | undefined, query: string): boolean {
  const rawPhone = String(storedPhone || '');
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (rawPhone.toLowerCase().includes(q)) return true;
  const qDigits = q.replace(/\D/g, '');
  if (qDigits.length >= 3) {
    const pDigits = rawPhone.replace(/\D/g, '');
    if (pDigits.includes(qDigits)) return true;
  }
  return false;
}

/**
 * Generates a secure temporary default password meeting all complexity requirements
 * (uppercase, lowercase, numbers, special character, 12 chars) for Admin onboarding/resets.
 */
export function generateTemporaryPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const specials = '!@#$%&*?';
  const all = upper + lower + digits + specials;

  const pick = (pool: string) => {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return pool[buf[0] % pool.length];
    }
    return pool[Math.floor(Math.random() * pool.length)];
  };

  const chars = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(specials),
    pick(all),
    pick(all),
    pick(all),
    pick(all),
    pick(all),
  ];

  // Shuffle deterministically with crypto if available
  for (let i = chars.length - 1; i > 0; i--) {
    let j = Math.floor(Math.random() * (i + 1));
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      j = buf[0] % (i + 1);
    }
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}
