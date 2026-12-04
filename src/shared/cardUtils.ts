export const CARD_PRIVACY_REMINDER =
  'Your payment information is NEVER sold and CANNOT be seen by staff or drivers. After first use, your full card number is permanently masked and ONLY the last 4 digits can be seen by you or by Admins for security purposes.';

export type DetectedCardBrand =
  | 'Visa'
  | 'Mastercard'
  | 'American Express'
  | 'Discover'
  | 'Debit / Credit';

export function detectCardBrand(rawNumber: string): DetectedCardBrand {
  const digits = rawNumber.replace(/\D/g, '');
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'American Express';
  if (/^(6011|65|64[4-9])/.test(digits)) return 'Discover';
  return 'Debit / Credit';
}

/**
 * Formats a card number cleanly in visible groups while the rider is actively typing it in.
 */
export function formatCardNumberVisible(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 19);
  if (/^3[47]/.test(digits)) {
    // Amex 4-6-5 grouping
    const p1 = digits.slice(0, 4);
    const p2 = digits.slice(4, 10);
    const p3 = digits.slice(10, 15);
    return [p1, p2, p3].filter(Boolean).join(' ');
  }
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

export function formatCardExpiryInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}/${digits.slice(2)}`;
}

export function luhnCheck(digitsOnly: string): boolean {
  if (digitsOnly.length < 13 || digitsOnly.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let digit = Number.parseInt(digitsOnly[i], 10);
    if (!Number.isFinite(digit)) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function formatMaskedCardLabel(
  cardLast4: string | null | undefined,
  cardBrand?: string | null
): string {
  const clean4 = String(cardLast4 || '').replace(/\D/g, '').slice(-4);
  if (clean4.length !== 4) return 'No card saved';
  const brand = cardBrand && cardBrand.trim() ? cardBrand.trim() : 'Card';
  return `${brand} •••• •••• •••• ${clean4}`;
}

export interface CardValidationInput {
  cardNumber: string;
  expiry: string;
  cvv: string;
  billingAddress: string;
}

export interface CardValidationResult {
  valid: boolean;
  error?: string;
  last4?: string;
  brand?: DetectedCardBrand;
  expMonth?: string;
  expYear?: string;
  billingAddress?: string;
}

export function validateCardEntry(input: CardValidationInput): CardValidationResult {
  const digits = input.cardNumber.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) {
    return { valid: false, error: 'Please enter a valid 13–19 digit debit or credit card number.' };
  }
  if (!luhnCheck(digits)) {
    return { valid: false, error: 'Please check your card number — the number entered is not valid.' };
  }

  const expDigits = input.expiry.replace(/\D/g, '');
  if (expDigits.length !== 4) {
    return { valid: false, error: 'Please enter the card expiration date as MM/YY.' };
  }
  const mm = Number.parseInt(expDigits.slice(0, 2), 10);
  const yy = Number.parseInt(expDigits.slice(2, 4), 10);
  if (!Number.isFinite(mm) || mm < 1 || mm > 12 || !Number.isFinite(yy)) {
    return { valid: false, error: 'Please enter a valid expiration month (01–12) and year (MM/YY).' };
  }
  const now = new Date();
  const fullYear = 2000 + yy;
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  if (fullYear < curYear || (fullYear === curYear && mm < curMonth)) {
    return { valid: false, error: 'This card is expired. Please enter a current debit or credit card.' };
  }

  const cvvDigits = input.cvv.replace(/\D/g, '');
  const brand = detectCardBrand(digits);
  const expectedCvvMin = brand === 'American Express' ? 4 : 3;
  if (cvvDigits.length < expectedCvvMin || cvvDigits.length > 4) {
    return {
      valid: false,
      error:
        brand === 'American Express'
          ? 'Please enter the 4-digit security code (CID) for American Express.'
          : 'Please enter the 3- or 4-digit CVV security code.',
    };
  }

  const cleanBilling = input.billingAddress.trim();
  if (cleanBilling.length < 5) {
    return { valid: false, error: 'Please enter the billing address associated with this card.' };
  }

  return {
    valid: true,
    last4: digits.slice(-4),
    brand,
    expMonth: String(mm).padStart(2, '0'),
    expYear: String(fullYear),
    billingAddress: cleanBilling.slice(0, 240),
  };
}
