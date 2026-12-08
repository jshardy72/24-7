export const RECEIPT_TAGLINE = 'The RideShare that cares!!';
export const RECEIPT_APPRECIATION =
  'Thank you for choosing 24/7 Rides. We appreciate your business.';

export interface ReceiptLineItem {
  label: string;
  amount: number;
  isTotal?: boolean;
}

export interface BuildReceiptInput {
  receiptNumber?: string | null;
  rideId: string;
  appUrl: string;
  squareReceiptUrl?: string | null;
  paidAt?: string | null;
  paymentMethod: 'card' | 'cash';
  cardBrand?: string | null;
  cardLast4?: string | null;
  riderName?: string | null;
  driverName?: string | null;
  pickupAddress?: string | null;
  dropoffAddress?: string | null;
  totalFare: number;
  tipAmount: number;
  waitFee?: number;
  discountType?: string | null;
}

export interface FormattedRideReceipt {
  receiptNumber: string;
  appUrl: string;
  squareReceiptUrl: string | null;
  paidAtIso: string;
  paidAtFormatted: string;
  paymentLabel: string;
  riderName: string;
  driverName: string;
  pickupAddress: string;
  dropoffAddress: string;
  farePaidToCompany: number;
  waitFee: number;
  tipAmount: number;
  totalPaid: number;
  lines: ReceiptLineItem[];
  tagline: string;
  appreciation: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}

function roundMoney(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(0, n) * 100) / 100;
}

export function formatMoney(amount: number): string {
  return `$${roundMoney(amount).toFixed(2)}`;
}

export function escapeReceiptHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeReceiptUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Fallback below
  }
  return 'https://247rides.ai.studio';
}

function sanitizeOptionalSquareReceiptUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase().endsWith('squareup.com')) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function centerLine(text: string, width = 42): string {
  const clean = text.trim();
  if (clean.length >= width) return clean;
  const padLeft = Math.floor((width - clean.length) / 2);
  return `${' '.repeat(padLeft)}${clean}`;
}

/**
 * Formats a left-aligned charge name and right-aligned dollar amount
 * connected by leading periods (e.g. "Amount Paid to 24/7 Rides ...... $20.00").
 */
export function formatDotLeaderLine(
  label: string,
  amountStr: string,
  width = 42
): string {
  const cleanLabel = label.trim();
  const cleanAmount = amountStr.trim();
  const minDots = 3;
  const available = width - cleanLabel.length - cleanAmount.length - 2;
  const dotCount = Math.max(minDots, available);
  return `${cleanLabel} ${'.'.repeat(dotCount)} ${cleanAmount}`;
}

export function buildFormattedRideReceipt(
  input: BuildReceiptInput
): FormattedRideReceipt {
  const appUrl = sanitizeReceiptUrl(input.appUrl || 'https://247rides.ai.studio');
  const squareReceiptUrl = sanitizeOptionalSquareReceiptUrl(input.squareReceiptUrl);
  const receiptNumber =
    (input.receiptNumber && String(input.receiptNumber).trim()) || input.rideId;
  const paidAtIso =
    input.paidAt && Number.isFinite(Date.parse(input.paidAt))
      ? new Date(input.paidAt).toISOString()
      : new Date().toISOString();
  const paidAtFormatted = new Date(paidAtIso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  const totalPaid = roundMoney(input.totalFare);
  const tipAmount = roundMoney(input.tipAmount);
  const waitFee = roundMoney(input.waitFee || 0);
  const farePaidToCompany = roundMoney(
    Math.max(0, totalPaid - tipAmount - waitFee)
  );

  const paymentLabel =
    input.paymentMethod === 'cash'
      ? 'Cash'
      : input.cardLast4
        ? `${input.cardBrand || 'Card'} ending in ${input.cardLast4}`
        : 'Credit / Debit Card';

  const riderName = (input.riderName || 'Valued Rider').trim();
  const driverName = (input.driverName || '24/7 Rides Driver').trim();
  const pickupAddress = (input.pickupAddress || '').trim();
  const dropoffAddress = (input.dropoffAddress || '').trim();

  const lines: ReceiptLineItem[] = [
    {
      label: 'Amount Paid to 24/7 Rides',
      amount: farePaidToCompany,
    },
  ];
  if (waitFee > 0) {
    lines.push({
      label: 'Wait Time Fee',
      amount: waitFee,
    });
  }
  lines.push({
    label: 'Tip Amount',
    amount: tipAmount,
  });
  lines.push({
    label: 'Total Paid',
    amount: totalPaid,
    isTotal: true,
  });

  const WIDTH = 42;
  const chargeLinesText = lines
    .filter((l) => !l.isTotal)
    .map((l) => formatDotLeaderLine(l.label, formatMoney(l.amount), WIDTH));
  const totalLineObj = lines.find((l) => l.isTotal)!;
  const totalLineText = formatDotLeaderLine(
    totalLineObj.label,
    formatMoney(totalLineObj.amount),
    WIDTH
  );

  const textLines: string[] = [
    centerLine('24/7 RIDES', WIDTH),
    centerLine('Payment Receipt', WIDTH),
    centerLine(`Receipt #${receiptNumber}`, WIDTH),
    centerLine(`${paidAtFormatted} · ${paymentLabel}`, WIDTH),
    centerLine(appUrl, WIDTH),
    '',
    ...chargeLinesText,
    '-'.repeat(WIDTH),
    totalLineText,
    '',
  ];
  if (squareReceiptUrl) {
    textLines.push(centerLine('Official Square Receipt:', WIDTH));
    textLines.push(centerLine(squareReceiptUrl, WIDTH));
    textLines.push('');
  }
  textLines.push(
    centerLine(RECEIPT_TAGLINE, WIDTH),
    centerLine('Thank you for choosing 24/7 Rides.', WIDTH),
    centerLine('We appreciate your business.', WIDTH)
  );
  const textBody = textLines.join('\n');

  const safeReceiptNo = escapeReceiptHtml(receiptNumber);
  const safePaidAt = escapeReceiptHtml(paidAtFormatted);
  const safePaymentLabel = escapeReceiptHtml(paymentLabel);
  const safeAppUrl = escapeReceiptHtml(appUrl);
  const safeSquareReceiptUrl = squareReceiptUrl ? escapeReceiptHtml(squareReceiptUrl) : null;
  const safeRiderName = escapeReceiptHtml(riderName);
  const safeRoute =
    pickupAddress && dropoffAddress
      ? `${escapeReceiptHtml(pickupAddress)} &rarr; ${escapeReceiptHtml(dropoffAddress)}`
      : '';

  const htmlRows = lines
    .map((item) => {
      const isTotal = Boolean(item.isTotal);
      const rowPadding = isTotal ? '12px 0 4px 0' : '6px 0';
      const borderTop = isTotal ? 'border-top: 1px solid #cbd5e1;' : '';
      const fontWeight = isTotal ? '800' : '600';
      const fontSize = isTotal ? '16px' : '14px';
      const textColor = isTotal ? '#0f172a' : '#1e293b';

      return `
        <tr>
          <td style="padding: ${rowPadding}; ${borderTop} text-align: left; white-space: nowrap; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: ${fontSize}; font-weight: ${fontWeight}; color: ${textColor};">
            ${escapeReceiptHtml(item.label)}
          </td>
          <td style="padding: ${rowPadding}; ${borderTop} width: 100%; vertical-align: bottom;">
            <div style="border-bottom: 2px dotted #64748b; margin: 0 8px 4px 8px; height: 1px; line-height: 1px;">&nbsp;</div>
          </td>
          <td style="padding: ${rowPadding}; ${borderTop} text-align: right; white-space: nowrap; font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; font-size: ${fontSize}; font-weight: ${fontWeight}; color: ${textColor};">
            ${escapeReceiptHtml(formatMoney(item.amount))}
          </td>
        </tr>`;
    })
    .join('');

  const htmlBody = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>24/7 Rides Receipt #${safeReceiptNo}</title>
  </head>
  <body style="margin: 0; padding: 24px 12px; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a;">
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width: 520px; margin: 0 auto; background-color: #ffffff; border: 1px solid #cbd5e1; border-radius: 16px; overflow: hidden;">
      <tr>
        <td style="padding: 28px 24px 16px 24px; text-align: center; border-bottom: 1px dashed #cbd5e1;">
          <div style="font-size: 22px; font-weight: 800; letter-spacing: 0.04em; color: #1d4ed8;">24/7 RIDES</div>
          <div style="margin-top: 4px; font-size: 15px; font-weight: 700; color: #0f172a;">Payment Receipt</div>
          <div style="margin-top: 6px; font-size: 12px; color: #475569;">
            Receipt #${safeReceiptNo} &middot; ${safePaidAt}
          </div>
          <div style="margin-top: 2px; font-size: 12px; color: #475569;">
            Rider: ${safeRiderName} &middot; Paid via ${safePaymentLabel}
          </div>
          ${
            safeRoute
              ? `<div style="margin-top: 6px; font-size: 12px; color: #64748b;">${safeRoute}</div>`
              : ''
          }
          <div style="margin-top: 12px;">
            <a href="${safeAppUrl}" style="display: inline-block; padding: 8px 16px; background-color: #1d4ed8; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 12px; font-weight: 700;">Open 24/7 Rides App</a>
          </div>
          <div style="margin-top: 6px; font-size: 11px;">
            <a href="${safeAppUrl}" style="color: #1d4ed8; text-decoration: underline;">${safeAppUrl}</a>
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding: 20px 24px;">
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse: collapse;">
            ${htmlRows}
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding: 18px 24px 28px 24px; text-align: center; border-top: 1px dashed #cbd5e1; background-color: #f8fafc;">
          ${
            safeSquareReceiptUrl
              ? `<div style="margin-bottom: 14px;">
                  <a href="${safeSquareReceiptUrl}" style="display: inline-block; padding: 8px 14px; background-color: #0f172a; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 12px; font-weight: 700;">View Official Square Receipt</a>
                </div>`
              : ''
          }
          <div style="font-size: 16px; font-weight: 800; color: #1d4ed8;">${escapeReceiptHtml(RECEIPT_TAGLINE)}</div>
          <div style="margin-top: 6px; font-size: 13px; font-weight: 600; color: #334155;">${escapeReceiptHtml(RECEIPT_APPRECIATION)}</div>
          <div style="margin-top: 10px; font-size: 12px;">
            <a href="${safeAppUrl}" style="color: #1d4ed8; text-decoration: underline; font-weight: 600;">${safeAppUrl}</a>
          </div>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    receiptNumber,
    appUrl,
    squareReceiptUrl,
    paidAtIso,
    paidAtFormatted,
    paymentLabel,
    riderName,
    driverName,
    pickupAddress,
    dropoffAddress,
    farePaidToCompany,
    waitFee,
    tipAmount,
    totalPaid,
    lines,
    tagline: RECEIPT_TAGLINE,
    appreciation: RECEIPT_APPRECIATION,
    subject: `24/7 Rides Receipt #${receiptNumber} — ${formatMoney(totalPaid)} Paid`,
    textBody,
    htmlBody,
  };
}
