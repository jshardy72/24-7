import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Pencil,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import type {
  AdminTransactionRange,
  AdminTransactionRecord,
  AdminTransactionType,
  AdminTransactionsResponse,
} from '../shared/types';

interface SquareLivePaymentItem {
  paymentId: string;
  createdAt: string;
  status: string;
  amountDollars: number;
  tipDollars: number;
  totalDollars: number;
  refundedDollars: number;
  cardBrand: string;
  cardLast4: string;
  cardholderName: string;
  riderName: string;
  buyerEmail: string;
  buyerPhone: string;
  note: string;
  referenceId: string;
  receiptNumber: string;
  receiptUrl: string | null;
  matchedInApp: boolean;
  matchedRideId: string | null;
  matchedRideStatus: string | null;
}

interface AdminTransactionsPanelProps {
  authToken: string;
  isMainAdmin: boolean;
  businessDate?: string;
  maxRefundAmount?: number | null;
  range: AdminTransactionRange;
  onChangeRange: (nextRange: AdminTransactionRange) => void;
  onRefundIssued: () => Promise<void>;
  onEditRide?: (rideId: string) => void;
  existingRideIds?: Set<string>;
}

type TypeFilter = 'all' | AdminTransactionType;

function formatDateTime(iso: string): { date: string; time: string } {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return { date: iso, time: '' };
  }
  return {
    date: dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
    time: dt.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}

function formatMoney(val: number): string {
  return `$${val.toFixed(2)}`;
}

function formatTypeLabel(type: AdminTransactionType): string {
  if (type === 'ride_payment') return 'Ride Charge';
  if (type === 'refund') return 'Refund';
  return 'Driver Payout';
}

export const AdminTransactionsPanel: React.FC<AdminTransactionsPanelProps> = ({
  authToken,
  isMainAdmin,
  businessDate,
  maxRefundAmount = null,
  range,
  onChangeRange,
  onRefundIssued,
  onEditRide,
  existingRideIds,
}) => {
  const effectiveRange: AdminTransactionRange = !isMainAdmin && range === '12m' ? '90d' : range;

  const [data, setData] = useState<AdminTransactionsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');

  // Inline Research & Refund drawer state
  const [expandedTxnId, setExpandedTxnId] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState<string>('');
  const [refundReason, setRefundReason] = useState<string>('');
  const [refundBusy, setRefundBusy] = useState<boolean>(false);

  // Live Square Payments Lookup & Recovery state
  const [squarePanelOpen, setSquarePanelOpen] = useState<boolean>(false);
  const [squareLoading, setSquareLoading] = useState<boolean>(false);
  const [squareError, setSquareError] = useState<string | null>(null);
  const [squareLocationName, setSquareLocationName] = useState<string | null>(null);
  const [squarePayments, setSquarePayments] = useState<SquareLivePaymentItem[]>([]);
  const [squareSearch, setSquareSearch] = useState<string>('');
  const [importingPaymentId, setImportingPaymentId] = useState<string | null>(null);

  const loadSquarePayments = useCallback(async () => {
    setSquarePanelOpen(true);
    setSquareLoading(true);
    setSquareError(null);
    try {
      const res = await fetch('/api/admin/square/payments?limit=80', {
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        locationName?: string | null;
        payments?: SquareLivePaymentItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || 'Unable to query live Square payments.');
      }
      setSquareLocationName(json.locationName || null);
      setSquarePayments(Array.isArray(json.payments) ? json.payments : []);
    } catch (err) {
      setSquareError(err instanceof Error ? err.message : 'Unable to query Square payments.');
    } finally {
      setSquareLoading(false);
    }
  }, [authToken]);

  const handleImportSquarePayment = async (p: SquareLivePaymentItem) => {
    setImportingPaymentId(p.paymentId);
    setSquareError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/admin/square/payments/import', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          paymentId: p.paymentId,
          riderName: p.riderName,
          riderPhone: p.buyerPhone,
          status: 'requested',
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        alreadyImported?: boolean;
        rideId?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || 'Unable to recover Square payment into app ledger.');
      }
      setNotice(
        json.alreadyImported
          ? `Square payment for ${p.riderName} ($${p.totalDollars.toFixed(2)}) is already linked to Ride ${json.rideId}.`
          : `Recovered Square payment for ${p.riderName} ($${p.amountDollars.toFixed(2)} + $${p.tipDollars.toFixed(2)} tip = $${p.totalDollars.toFixed(2)}) into App Ledger as Ride ${json.rideId}. No duplicate charge was made — click Edit Ride to update addresses or assign a driver.`
      );
      await Promise.all([loadTransactions(), loadSquarePayments(), onRefundIssued()]);
    } catch (err) {
      setSquareError(
        err instanceof Error ? err.message : 'Unable to recover Square payment into app ledger.'
      );
    } finally {
      setImportingPaymentId(null);
    }
  };

  const filteredSquarePayments = useMemo(() => {
    const q = squareSearch.trim().toLowerCase();
    if (!q) return squarePayments;
    return squarePayments.filter((p) => {
      const hay = [
        p.riderName,
        p.cardholderName,
        p.buyerEmail,
        p.buyerPhone,
        p.note,
        p.referenceId,
        p.paymentId,
        p.cardLast4,
        p.cardBrand,
        p.amountDollars.toFixed(2),
        p.tipDollars.toFixed(2),
        p.totalDollars.toFixed(2),
        p.createdAt,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [squarePayments, squareSearch]);

  const loadTransactions = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setErrorMsg(null);
      }
      try {
        const params = new URLSearchParams({ range: effectiveRange });
        const res = await fetch(`/api/admin/transactions?${params.toString()}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${authToken}` },
        });
        const json = (await res.json()) as AdminTransactionsResponse & { error?: string };
        if (!res.ok) {
          throw new Error(json.error || 'Unable to load transaction history.');
        }
        setData(json);
      } catch (err) {
        if (!silent) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load transactions.');
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [authToken, effectiveRange]
  );

  useEffect(() => {
    void loadTransactions(false);
  }, [loadTransactions, businessDate]);

  // Keep Transactions ledger live automatically whenever any ride, payment, tip, refund, or payout changes
  useEffect(() => {
    let debounceTimer: number | null = null;
    const scheduleSilentRefresh = () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void loadTransactions(true);
      }, 450);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        scheduleSilentRefresh();
      }
    };
    window.addEventListener('rides247:live_update', scheduleSilentRefresh);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', scheduleSilentRefresh);
    return () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      window.removeEventListener('rides247:live_update', scheduleSilentRefresh);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', scheduleSilentRefresh);
    };
  }, [loadTransactions]);

  const filteredTransactions = useMemo(() => {
    const list = data?.transactions || [];
    const q = searchQuery.trim().toLowerCase();

    const matched = list.filter((t) => {
      if (typeFilter !== 'all' && t.type !== typeFilter) return false;
      if (!q) return true;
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
      return haystack.includes(q);
    });

    return [...matched].sort((a, b) =>
      sortDir === 'desc'
        ? b.occurredAt.localeCompare(a.occurredAt)
        : a.occurredAt.localeCompare(b.occurredAt)
    );
  }, [data, searchQuery, typeFilter, sortDir]);

  const openResearchDrawer = (txn: AdminTransactionRecord) => {
    if (expandedTxnId === txn.id) {
      setExpandedTxnId(null);
      return;
    }
    setExpandedTxnId(txn.id);
    const defaultRefund = txn.remainingRefundable > 0 ? txn.remainingRefundable : txn.amount;
    const remainingAllowedByCap =
      maxRefundAmount !== null ? Math.max(0, maxRefundAmount - txn.refundedAmount) : defaultRefund;
    const cappedDefault =
      maxRefundAmount !== null ? Math.min(defaultRefund, remainingAllowedByCap) : defaultRefund;
    setRefundAmount(cappedDefault.toFixed(2));
    setRefundReason('');
    setNotice(null);
    setErrorMsg(null);
  };

  const handleSubmitRefund = async (txn: AdminTransactionRecord) => {
    if (!txn.rideId) return;
    const amt = Number(refundAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Enter a valid refund amount greater than $0.00.');
      return;
    }
    if (
      maxRefundAmount !== null &&
      (amt > maxRefundAmount || txn.refundedAmount + amt > maxRefundAmount + 0.001)
    ) {
      setErrorMsg(
        `Limited Refund Authorization: Maximum refund allowed is $${maxRefundAmount.toFixed(2)} total per ride. Contact Mandi or Jack for refunds over $${maxRefundAmount.toFixed(2)}.`
      );
      return;
    }
    setRefundBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/rides/${encodeURIComponent(txn.rideId)}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          amount: amt,
          reason: refundReason.trim() || `Admin researched transaction ${txn.transactionNumber}`,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        refundReceiptNumber?: string;
        refundAmount?: number;
      };
      if (!res.ok) {
        throw new Error(json.error || 'Refund request failed.');
      }
      setNotice(
        `Refund of $${Number(json.refundAmount ?? amt).toFixed(2)} approved & sent immediately (Refund Receipt: ${json.refundReceiptNumber || 'Issued'}).`
      );
      setExpandedTxnId(null);
      setRefundReason('');
      await Promise.all([loadTransactions(), onRefundIssued()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to issue refund.');
    } finally {
      setRefundBusy(false);
    }
  };

  const summary = data?.summary || { grossVolume: 0, totalRefunded: 0, totalPayouts: 0 };

  return (
    <div className="space-y-5">
      {/* Header with Daily Rides (Today), 90-Day Transactions (both admins) & ALL Transactions 12-Month (Main Admin only) */}
      <div className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-slate-700" />
            <h2 className="text-base font-extrabold tracking-tight text-slate-900">
              {effectiveRange === 'daily'
                ? `Daily Rides & Current Transactions — ${data?.businessDate || businessDate || 'Today'} (00:00–23:59)`
                : effectiveRange === '12m'
                  ? 'ALL Transactions History — Up to 12 Months (Main Admin Archive)'
                  : '90-Day Transactions History'}
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {effectiveRange === 'daily'
              ? "Shows ONLY the current business day at hand plus safeguarded scheduled rides. Scheduled rides never disappear before completion and move to 90-Day & 12-Month Transaction History at 00:00 after the scheduled ride's business day (never purged)."
              : effectiveRange === '12m'
                ? 'Includes all preserved daily ride records & settlements up to 12 months (Main Admin only; never purged).'
                : 'Preserved daily ride records, refunds & settlements from the past 90 days (older records move to the 12-month archive for Main Admin).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onChangeRange('daily')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
              effectiveRange === 'daily'
                ? 'border-emerald-700 bg-emerald-700 text-white'
                : 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
            }`}
          >
            <Receipt className="h-3.5 w-3.5" />
            Daily Rides (Today)
          </button>

          <button
            type="button"
            onClick={() => onChangeRange('90d')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
              effectiveRange === '90d'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            90-Day Transactions
          </button>

          {isMainAdmin && (
            <button
              type="button"
              onClick={() => onChangeRange('12m')}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                effectiveRange === '12m'
                  ? 'border-blue-700 bg-blue-700 text-white'
                  : 'border-blue-300 bg-blue-50 text-blue-900 hover:bg-blue-100'
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              ALL Transactions (12 Months)
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadTransactions()}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {maxRefundAmount !== null && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-950 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
          Limited Refund Authorization: You may approve refunds of ${maxRefundAmount.toFixed(2)} and under only. Contact Mandi or Jack for refunds over ${maxRefundAmount.toFixed(2)}.
        </div>
      )}

      {/* Live Square Payments Lookup & One-Click Recovery */}
      <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-indigo-700" />
              <h3 className="text-sm font-extrabold text-slate-900">
                Live Square Payments Lookup &amp; Missing Ride Recovery
              </h3>
              {squareLocationName && (
                <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-extrabold text-indigo-900">
                  {squareLocationName}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Search real payments directly from Square (e.g. a rider name like &ldquo;Walker&rdquo;,
              card last 4, or dollar amount) and recover any missing ride into the app ledger with
              one click without charging the customer again.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadSquarePayments()}
              disabled={squareLoading}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-indigo-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-indigo-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${squareLoading ? 'animate-spin' : ''}`} />
              {squareLoading
                ? 'Checking Square...'
                : squarePanelOpen
                  ? 'Refresh Square Payments'
                  : 'Check Live Square Payments'}
            </button>
            {squarePanelOpen && (
              <button
                type="button"
                onClick={() => setSquarePanelOpen(false)}
                className="inline-flex min-h-[38px] items-center rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Hide
              </button>
            )}
          </div>
        </div>

        {squarePanelOpen && (
          <div className="space-y-3 pt-1">
            {squareError && (
              <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-900 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {squareError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={squareSearch}
                  onChange={(e) => setSquareSearch(e.target.value)}
                  placeholder="Filter Square payments by rider name (e.g. Walker), amount (31.00), tip (5.00), card last 4..."
                  className="w-full rounded-xl border border-indigo-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                />
              </div>
              <span className="font-mono text-[11px] font-bold text-slate-600">
                {filteredSquarePayments.length} of {squarePayments.length} Square payments
              </span>
            </div>

            {squareLoading && squarePayments.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs font-semibold text-slate-500">
                Loading recent payments directly from Square Production...
              </div>
            ) : filteredSquarePayments.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-600">
                {squarePayments.length === 0
                  ? 'No Square payments returned yet.'
                  : 'No Square payments match your search filter.'}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3.5 py-2.5 font-bold whitespace-nowrap">Date &amp; Time</th>
                      <th className="px-3.5 py-2.5 font-bold">Rider / Note</th>
                      <th className="px-3.5 py-2.5 font-bold whitespace-nowrap">Card</th>
                      <th className="px-3.5 py-2.5 font-bold text-right whitespace-nowrap">
                        Fare + Tip = Total
                      </th>
                      <th className="px-3.5 py-2.5 font-bold text-right whitespace-nowrap">
                        App Ledger Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSquarePayments.map((p) => {
                      const dt = formatDateTime(p.createdAt);
                      return (
                        <tr key={p.paymentId} className="hover:bg-slate-50/80 align-top">
                          <td className="px-3.5 py-2.5 whitespace-nowrap font-mono tabular-nums">
                            <div className="font-bold text-slate-900">{dt.date}</div>
                            <div className="text-[11px] text-slate-500">{dt.time}</div>
                            <div className="text-[10px] text-slate-400">{p.status}</div>
                          </td>
                          <td className="px-3.5 py-2.5 min-w-[210px]">
                            <div className="font-extrabold text-slate-900">{p.riderName}</div>
                            {p.note && <div className="text-[11px] text-slate-600">{p.note}</div>}
                            <div className="font-mono text-[10px] text-slate-400">
                              Sq ID: {p.paymentId}
                              {p.referenceId ? ` · Ref: ${p.referenceId}` : ''}
                            </div>
                            {p.buyerEmail && (
                              <div className="text-[10px] text-slate-500">{p.buyerEmail}</div>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap font-mono text-[11px] text-slate-700">
                            {p.cardBrand}
                            {p.cardLast4 ? ` •••• ${p.cardLast4}` : ''}
                            {p.receiptUrl && (
                              <div className="mt-1">
                                <a
                                  href={p.receiptUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                                >
                                  Square Receipt <ExternalLink className="h-2.5 w-2.5" />
                                </a>
                              </div>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-right whitespace-nowrap font-mono tabular-nums">
                            <div className="font-extrabold text-slate-900">
                              {formatMoney(p.totalDollars)}
                            </div>
                            <div className="text-[11px] text-slate-600">
                              Fare {formatMoney(p.amountDollars)}
                              {p.tipDollars > 0 ? ` + Tip ${formatMoney(p.tipDollars)}` : ''}
                            </div>
                            {p.refundedDollars > 0 && (
                              <div className="text-[10px] font-bold text-emerald-700">
                                Refunded {formatMoney(p.refundedDollars)}
                              </div>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                            {p.matchedInApp ? (
                              <div className="flex flex-col items-end gap-1">
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                  <CheckCircle2 className="h-3 w-3" />
                                  In App ({p.matchedRideId})
                                </span>
                                {onEditRide &&
                                  p.matchedRideId &&
                                  (!existingRideIds || existingRideIds.has(p.matchedRideId)) && (
                                    <button
                                      type="button"
                                      onClick={() => onEditRide(p.matchedRideId!)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2 py-1 text-[10px] font-bold text-indigo-900 hover:bg-indigo-100 cursor-pointer"
                                    >
                                      <Pencil className="h-2.5 w-2.5" />
                                      Edit Ride
                                    </button>
                                  )}
                              </div>
                            ) : (
                              <div className="flex flex-col items-end gap-1">
                                <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-950">
                                  Missing in App
                                </span>
                                {isMainAdmin && (
                                  <button
                                    type="button"
                                    disabled={importingPaymentId !== null}
                                    onClick={() => void handleImportSquarePayment(p)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                                  >
                                    <Download className="h-3 w-3" />
                                    {importingPaymentId === p.paymentId
                                      ? 'Recovering...'
                                      : 'Recover into App'}
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Feedback Banners */}
      {errorMsg && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {errorMsg}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      {/* Single-Elevation Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Transactions in Window</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {data?.totalCount ?? 0}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
            {effectiveRange === 'daily'
              ? `Current business day (${data?.businessDate || businessDate || 'Today'}) · resets at 00:00`
              : effectiveRange === '12m'
                ? `${data?.archivedCount ?? 0} from >90d backend archive`
                : 'Past 90 days preserved ledger'}
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Ride Charges Volume</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {formatMoney(summary.grossVolume)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Card &amp; cash ride transactions</div>
        </div>
        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Approved Refunds Sent</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-emerald-700 tabular-nums">
            {formatMoney(summary.totalRefunded)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Instant customer refunds</div>
        </div>
        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Driver Payouts Settled</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {formatMoney(summary.totalPayouts)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Debit, ACH &amp; reconciled cash</div>
        </div>
      </div>

      {/* Search & Filter Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[260px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Transaction #, Receipt #, Rider, Driver, Plate, or Date..."
            className="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100/80 p-1">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'ride_payment', label: 'Ride Charges' },
                { id: 'refund', label: 'Refunds' },
                { id: 'driver_payout', label: 'Driver Payouts' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTypeFilter(opt.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                  typeFilter === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            {sortDir === 'desc' ? (
              <>
                <ArrowDown className="h-3.5 w-3.5" />
                Newest First
              </>
            ) : (
              <>
                <ArrowUp className="h-3.5 w-3.5" />
                Oldest First
              </>
            )}
          </button>

          {(searchQuery || typeFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setTypeFilter('all');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Transactions Ledger Table */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900">
            Transaction Ledger ({filteredTransactions.length} matching)
          </h3>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums">
            {effectiveRange === 'daily'
              ? `Current Business Day (${data?.businessDate || businessDate || 'Today'} · 00:00–23:59)`
              : `Showing up to ${effectiveRange === '12m' ? '12 months (365 days)' : '90 days'}`}{' '}
            · Sorted by date &amp; time
          </span>
        </div>

        {loading && !data ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-10 rounded-lg bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : filteredTransactions.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-bold text-slate-700">
              {effectiveRange === 'daily' && !searchQuery && typeFilter === 'all'
                ? `No current transactions recorded yet for business day ${data?.businessDate || businessDate || 'today'} (00:00–23:59).`
                : 'No transactions match this filter.'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {effectiveRange === 'daily'
                ? 'Previous business days roll off at 00:00 Eastern Time and remain preserved in 90-Day & 12-Month Transaction History.'
                : 'Try clearing your search filter or switching date windows.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-bold whitespace-nowrap">Date &amp; Time</th>
                  <th className="px-4 py-3 font-bold whitespace-nowrap">Transaction #</th>
                  <th className="px-4 py-3 font-bold whitespace-nowrap">Type</th>
                  <th className="px-4 py-3 font-bold">Rider / Driver &amp; Details</th>
                  <th className="px-4 py-3 font-bold whitespace-nowrap">Method</th>
                  <th className="px-4 py-3 font-bold text-right whitespace-nowrap">Amount</th>
                  <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                    Research &amp; Refund
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransactions.map((txn) => {
                  const dt = formatDateTime(txn.occurredAt);
                  const isExpanded = expandedTxnId === txn.id;

                  return (
                    <React.Fragment key={txn.id}>
                      <tr className="hover:bg-slate-50/70 align-top">
                        <td className="px-4 py-3 whitespace-nowrap font-mono tabular-nums">
                          <div className="font-bold text-slate-900">{dt.date}</div>
                          <div className="text-[11px] text-slate-500">{dt.time}</div>
                          {txn.isArchivedAfter90Days && (
                            <div className="mt-0.5 text-[10px] font-bold text-blue-700">
                              Backend Archive ({txn.ageDays}d ago)
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap font-mono tabular-nums">
                          <div className="font-extrabold text-slate-900">
                            {txn.transactionNumber}
                          </div>
                          {txn.paymentTxnId && txn.paymentTxnId !== txn.transactionNumber && (
                            <div className="text-[11px] text-slate-600">{txn.paymentTxnId}</div>
                          )}
                          <div className="text-[10px] text-slate-400">Ref: {txn.referenceId}</div>
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap">
                          <div
                            className={`font-bold ${
                              txn.type === 'refund'
                                ? 'text-emerald-700'
                                : txn.type === 'driver_payout'
                                ? 'text-blue-700'
                                : 'text-slate-900'
                            }`}
                          >
                            {formatTypeLabel(txn.type)}
                          </div>
                          <div className="text-[11px] text-slate-500 capitalize">
                            {txn.status.replace(/_/g, ' ')}
                          </div>
                        </td>

                        <td className="px-4 py-3 min-w-[240px]">
                          <div className="font-bold text-slate-900">
                            {txn.riderName ? `Rider: ${txn.riderName}` : ''}
                            {txn.riderName && txn.driverName ? ' · ' : ''}
                            {txn.driverName ? `Driver: ${txn.driverName}` : ''}
                            {!txn.riderName && !txn.driverName ? 'System Transaction' : ''}
                          </div>
                          {txn.routeSummary && (
                            <div className="mt-0.5 text-[11px] text-slate-600 line-clamp-2">
                              {txn.routeSummary}
                            </div>
                          )}
                          {txn.notes && (
                            <div className="mt-0.5 text-[11px] text-slate-500">{txn.notes}</div>
                          )}
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap font-mono text-[11px] font-semibold text-slate-700 uppercase">
                          {txn.paymentMethod.replace(/_/g, ' ')}
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap font-mono tabular-nums">
                          <div
                            className={`font-extrabold ${
                              txn.type === 'refund' ? 'text-emerald-700' : 'text-slate-900'
                            }`}
                          >
                            {txn.type === 'refund' ? '-' : ''}
                            {formatMoney(txn.amount)}
                          </div>
                          {txn.type === 'ride_payment' && txn.refundedAmount > 0 && (
                            <div className="text-[11px] font-bold text-emerald-700">
                              Refunded {formatMoney(txn.refundedAmount)}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {onEditRide &&
                              txn.rideId &&
                              (!existingRideIds || existingRideIds.has(txn.rideId)) &&
                              txn.status !== 'cancelled_rider' &&
                              txn.status !== 'cancelled_driver' && (
                                <button
                                  type="button"
                                  onClick={() => onEditRide(txn.rideId!)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-bold text-indigo-900 hover:bg-indigo-100 cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                  Edit Ride
                                </button>
                              )}
                            {txn.canRefund && txn.rideId ? (
                              <button
                                type="button"
                                onClick={() => openResearchDrawer(txn)}
                                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer transition-colors ${
                                  isExpanded
                                    ? 'border-slate-900 bg-slate-900 text-white'
                                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                                }`}
                              >
                                {isExpanded ? 'Close' : 'Research / Refund'}
                              </button>
                            ) : txn.type === 'refund' && txn.refundApprovedBy ? (
                              <span className="text-[11px] font-semibold text-emerald-700">
                                Approved by {txn.refundApprovedBy}
                              </span>
                            ) : (
                              !txn.rideId && <span className="text-[11px] text-slate-400">—</span>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isExpanded && txn.rideId && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={7} className="px-5 py-4 border-t border-slate-200">
                            <div className="flex flex-wrap items-start justify-between gap-4">
                              <div className="space-y-1 text-xs max-w-xl">
                                <div className="font-extrabold text-slate-900">
                                  Transaction Research — {txn.transactionNumber}
                                </div>
                                <div className="font-mono text-[11px] text-slate-600 tabular-nums">
                                  Date/Time: {dt.date} {dt.time} · Ride ID: {txn.rideId}
                                  {txn.paymentTxnId ? ` · Payment ID: ${txn.paymentTxnId}` : ''}
                                  {txn.licensePlate ? ` · Plate: ${txn.licensePlate}` : ''}
                                </div>
                                <div className="text-[11px] text-slate-700">
                                  Original Charge:{' '}
                                  <span className="font-mono font-bold tabular-nums">
                                    {formatMoney(txn.amount)}
                                  </span>{' '}
                                  · Already Refunded:{' '}
                                  <span className="font-mono font-bold text-emerald-700 tabular-nums">
                                    {formatMoney(txn.refundedAmount)}
                                  </span>{' '}
                                  · Remaining:{' '}
                                  <span className="font-mono font-bold tabular-nums">
                                    {formatMoney(txn.remainingRefundable)}
                                  </span>
                                </div>
                                {txn.refundReceiptNumber && (
                                  <div className="font-mono text-[11px] text-emerald-700">
                                    Latest Refund Receipt: {txn.refundReceiptNumber} (Approved by{' '}
                                    {txn.refundApprovedBy || 'Admin'})
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap items-end gap-2">
                                <div>
                                  <label className="block text-[11px] font-bold text-slate-600">
                                    Refund Amount ($){maxRefundAmount !== null ? ` (Max $${maxRefundAmount.toFixed(2)})` : ''}
                                  </label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    max={maxRefundAmount ?? undefined}
                                    value={refundAmount}
                                    onChange={(e) => setRefundAmount(e.target.value)}
                                    className="mt-1 w-28 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900 tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[11px] font-bold text-slate-600">
                                    Refund Reason / Research Note
                                  </label>
                                  <input
                                    type="text"
                                    value={refundReason}
                                    onChange={(e) => setRefundReason(e.target.value)}
                                    placeholder="e.g., Customer overcharged / verified by txn #"
                                    className="mt-1 w-64 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                                  />
                                </div>
                                <button
                                  type="button"
                                  disabled={refundBusy}
                                  onClick={() => void handleSubmitRefund(txn)}
                                  className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                >
                                  {refundBusy ? 'Sending...' : 'Approve & Send Refund Now'}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
