import React, { useEffect, useState } from 'react';
import { Copy, ExternalLink, Printer, X } from 'lucide-react';
import type { RideRecord } from '../shared/types';
import {
  buildFormattedRideReceipt,
  formatMoney,
  type FormattedRideReceipt,
} from '../shared/receiptFormatter';

interface ReceiptCardModalProps {
  ride: RideRecord | null;
  authToken?: string | null;
  onClose: () => void;
  onReceiptSent?: () => Promise<void> | void;
}

const DOT_FILLER = '.'.repeat(140);

export const ReceiptCardModal: React.FC<ReceiptCardModalProps> = ({
  ride,
  authToken,
  onClose,
}) => {
  const [serverReceipt, setServerReceipt] = useState<FormattedRideReceipt | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!ride) return;
    let cancelled = false;
    setCopied(false);

    const loadReceipt = async () => {
      try {
        const headers: Record<string, string> = {};
        if (authToken) headers.Authorization = `Bearer ${authToken}`;
        const res = await fetch(`/api/rides/${ride.id}/receipt`, {
          credentials: 'same-origin',
          headers,
        });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        if (data?.receipt) {
          setServerReceipt(data.receipt);
        }
      } catch {
        // Fallback to local formatted receipt
      }
    };

    void loadReceipt();
    return () => {
      cancelled = true;
    };
  }, [ride?.id, ride?.totalFare, ride?.tipAmount, authToken]);

  if (!ride) return null;

  const fallbackAppUrl =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://247rides.ai.studio';

  const receipt =
    serverReceipt ||
    buildFormattedRideReceipt({
      receiptNumber: ride.receiptNumber,
      rideId: ride.id,
      appUrl: fallbackAppUrl,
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

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(receipt.textBody);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard unavailable on this device
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm overflow-y-auto">
      <div className="w-full max-w-md rounded-2xl border-2 border-slate-300 bg-white shadow-2xl overflow-hidden my-auto">
        {/* Top Modal Controls */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-700">
            Official Payment Receipt
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 cursor-pointer"
            aria-label="Close receipt"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Printed Receipt Body */}
        <div className="p-6 space-y-5">
          {/* CENTERED HEADER */}
          <div className="text-center space-y-1 border-b border-dashed border-slate-300 pb-4">
            <div className="text-xl font-extrabold tracking-wide text-blue-700">24/7 RIDES</div>
            <div className="text-sm font-bold text-slate-900">Payment Receipt</div>
            <div className="text-xs text-slate-600">
              Receipt #{receipt.receiptNumber} · {receipt.paidAtFormatted}
            </div>
            <div className="text-xs text-slate-600">
              {receipt.riderName} · Paid via {receipt.paymentLabel}
            </div>
            <div className="pt-1">
              <a
                href={receipt.appUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-bold text-blue-700 underline hover:text-blue-900"
              >
                {receipt.appUrl}
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          {/* LEFT-ALIGNED PRICING + PERIOD LEADERS + RIGHT-ALIGNED DOLLAR AMOUNTS */}
          <div className="space-y-2.5 text-sm">
            {receipt.lines.map((line) => (
              <div
                key={line.label}
                className={`flex items-baseline gap-1 ${
                  line.isTotal
                    ? 'border-t border-slate-300 pt-3 text-base font-extrabold text-slate-950'
                    : 'font-semibold text-slate-800'
                }`}
              >
                <span className="shrink-0 text-left">{line.label}</span>
                <span
                  aria-hidden="true"
                  className="flex-1 overflow-hidden whitespace-nowrap text-slate-400 tracking-[0.18em] px-1 select-none font-mono text-xs"
                >
                  {DOT_FILLER}
                </span>
                <span className="shrink-0 text-right font-mono tabular-nums">
                  {formatMoney(line.amount)}
                </span>
              </div>
            ))}
          </div>

          {/* CENTERED FOOTER PHRASES */}
          <div className="text-center space-y-1.5 border-t border-dashed border-slate-300 pt-4">
            {receipt.squareReceiptUrl && (
              <div className="pb-2">
                <a
                  href={receipt.squareReceiptUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
                >
                  Official Square Receipt on File
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            )}
            <div className="text-base font-extrabold text-blue-700">{receipt.tagline}</div>
            <div className="text-xs font-semibold text-slate-700">{receipt.appreciation}</div>
            <div className="pt-1">
              <a
                href={receipt.appUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-blue-700 underline hover:text-blue-900"
              >
                {receipt.appUrl}
              </a>
            </div>
          </div>

          {/* In-App Receipt Actions */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleCopyText()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              {copied ? 'Copied!' : 'Copy Receipt'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / Save PDF
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
