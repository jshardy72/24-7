import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Lock,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import type { DriverProfile, SettlementRecord, UserAccount } from '../shared/types';
import { calculateDriverDailyNet } from '../shared/pricing';
import { canApproveCashOwedCheckout } from '../shared/adminPermissions';

interface AdminDriverCheckoutPanelProps {
  activeAdmin: UserAccount;
  businessDate: string;
  drivers: DriverProfile[];
  settlements: SettlementRecord[];
  callAdminApi: (
    url: string,
    body: Record<string, unknown>,
    successMsg: string
  ) => Promise<{ ok: boolean; data?: unknown }>;
}

type CashCheckoutTarget =
  | {
      kind: 'driver';
      driver: DriverProfile;
      credit: number;
      tips: number;
      cash: number;
      net: number;
      amountOwed: number;
    }
  | {
      kind: 'settlement';
      settlement: SettlementRecord;
      amountOwed: number;
    };

export const AdminDriverCheckoutPanel: React.FC<AdminDriverCheckoutPanelProps> = ({
  activeAdmin,
  businessDate,
  drivers,
  settlements,
  callAdminApi,
}) => {
  const canAccessCashCheckout = canApproveCashOwedCheckout(activeAdmin);

  const [approvalTarget, setApprovalTarget] = useState<CashCheckoutTarget | null>(null);
  const [approvalChecked, setApprovalChecked] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const cashOwedRows = useMemo(() => {
    return drivers
      .map((d) => {
        const net = calculateDriverDailyNet(
          d.dailyCreditEarned,
          d.dailyTips,
          d.dailyCashCollected
        );
        const isLocked = d.status === 'locked_cash_owed';
        const isCashOwed = net < 0 || isLocked;
        const amountOwed = net < 0 ? Math.abs(net) : 0;
        return { driver: d, net, isLocked, isCashOwed, amountOwed };
      })
      .filter((row) => row.isCashOwed)
      .sort((a, b) => Number(b.isLocked) - Number(a.isLocked) || b.amountOwed - a.amountOwed);
  }, [drivers]);

  const cashOwedSettlements = useMemo(() => {
    return settlements.filter((s) => {
      const isCashOwed = s.netAmount < 0 || s.payoutMethod === 'cash_paid_to_admin';
      if (!isCashOwed) return false;
      return s.businessDate === businessDate || s.status === 'pending';
    });
  }, [settlements, businessDate]);

  const summary = useMemo(() => {
    let totalCashOwed = 0;
    let lockedCount = 0;
    let totalCredit = 0;
    let totalTips = 0;
    let totalCash30 = 0;
    for (const row of cashOwedRows) {
      totalCashOwed += row.amountOwed;
      if (row.isLocked) lockedCount += 1;
      totalCredit += row.driver.dailyCreditEarned;
      totalTips += row.driver.dailyTips;
      totalCash30 += row.driver.dailyCashCollected;
    }
    const pendingCashRequests = cashOwedSettlements.filter((s) => s.status === 'pending').length;
    return {
      owingDriversCount: cashOwedRows.length,
      totalCashOwed: Math.round(totalCashOwed * 100) / 100,
      lockedCount,
      pendingCashRequests,
      totalCredit: Math.round(totalCredit * 100) / 100,
      totalTips: Math.round(totalTips * 100) / 100,
      totalCash30: Math.round(totalCash30 * 100) / 100,
    };
  }, [cashOwedRows, cashOwedSettlements]);

  if (!canAccessCashCheckout) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center space-y-2">
        <Lock className="h-8 w-8 mx-auto text-red-600" />
        <h2 className="text-base font-extrabold text-red-950">
          Restricted Access — Jack Hardy &amp; Mandi Bonnette Only
        </h2>
        <p className="text-xs text-red-800 max-w-md mx-auto">
          Driver Checkout is strictly for collecting cash owed from drivers and is accessible only
          by Jack Hardy and Mandi Bonnette.
        </p>
      </div>
    );
  }

  const openDriverCashCollection = (
    driver: DriverProfile,
    net: number,
    amountOwed: number
  ) => {
    setApprovalTarget({
      kind: 'driver',
      driver,
      credit: driver.dailyCreditEarned,
      tips: driver.dailyTips,
      cash: driver.dailyCashCollected,
      net,
      amountOwed,
    });
    setApprovalChecked(false);
    setApprovalNote('');
  };

  const openSettlementCashCollection = (settlement: SettlementRecord) => {
    setApprovalTarget({
      kind: 'settlement',
      settlement,
      amountOwed: Math.abs(settlement.netAmount),
    });
    setApprovalChecked(false);
    setApprovalNote('');
  };

  const closeApprovalModal = () => {
    if (submitting) return;
    setApprovalTarget(null);
    setApprovalChecked(false);
    setApprovalNote('');
  };

  const handleConfirmCashCollection = async () => {
    if (!approvalTarget || !approvalChecked) return;
    setSubmitting(true);
    try {
      if (approvalTarget.kind === 'driver') {
        const { driver, amountOwed } = approvalTarget;
        const result = await callAdminApi(
          `/api/admin/drivers/${driver.userId}/reconcile`,
          {
            payoutMethod: 'cash_paid_to_admin',
            adminApproved: true,
            approvalNote: approvalNote.trim() || undefined,
          },
          `Collected $${amountOwed.toFixed(2)} cash owed from ${driver.name} and cleared balance.`
        );
        if (!result.ok) return;
      } else {
        const { settlement, amountOwed } = approvalTarget;
        const result = await callAdminApi(
          `/api/admin/settlements/${settlement.id}/mark-paid`,
          {
            adminApproved: true,
            approvalNote: approvalNote.trim() || undefined,
          },
          `Confirmed $${amountOwed.toFixed(2)} cash owed collected from ${settlement.driverName}.`
        );
        if (!result.ok) return;
      }
      setApprovalTarget(null);
      setApprovalChecked(false);
      setApprovalNote('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Strict Jack/Mandi Access Notice */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-red-700" />
              Driver Checkout — Cash Owed Collection ({businessDate})
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              Use this checkout strictly to collect cash owed to the company from drivers whose 30%
              company cash fare share exceeds their card earnings and card tips (
              <strong className="font-mono text-slate-900">
                Credit Cards + Card Tips − 30% Cash Owed &lt; $0
              </strong>
              ). Confirming cash collection clears the driver&apos;s cash owed balance and unlocks
              their account.
            </p>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs space-y-1">
            <div className="font-extrabold text-emerald-950 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
              Authorized Access Only
            </div>
            <div className="text-[11px] text-emerald-900">
              Restricted to <strong>Jack Hardy</strong> &amp; <strong>Mandi Bonnette</strong>
            </div>
            <div className="text-[11px] font-bold text-slate-700">
              Signed in as: {activeAdmin.name}
            </div>
          </div>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-red-200 bg-red-50/50 p-4">
          <div className="text-xs font-semibold text-red-900">Drivers Owing Cash</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-red-700 tabular-nums">
            {summary.owingDriversCount}
          </div>
          <div className="mt-0.5 text-[11px] text-red-800">
            Out of {drivers.length} active drivers
          </div>
        </div>
        <div className="rounded-2xl border border-red-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-600">Total Cash Owed to Collect</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-red-700 tabular-nums">
            ${summary.totalCashOwed.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Cash due from drivers to company
          </div>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4">
          <div className="text-xs font-semibold text-amber-950">Locked for Cash Owed</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-amber-800 tabular-nums">
            {summary.lockedCount}
          </div>
          <div className="mt-0.5 text-[11px] text-amber-900">
            Unlock automatically once paid
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-600">Pending Cash Checkouts</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {summary.pendingCashRequests}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Submitted cash-owed settlements
          </div>
        </div>
      </div>

      {/* Main Cash Owed Collection Table */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Drivers Owing Cash ({businessDate})
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Only drivers who currently owe cash to the company appear here for collection.
            </p>
          </div>
          <span className="font-mono text-[11px] font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
            Credit Cards + Card Tips − 30% Cash Owed = Balance
          </span>
        </div>

        {cashOwedRows.length === 0 ? (
          <div className="px-5 py-10 text-center space-y-1.5">
            <CheckCircle2 className="h-8 w-8 mx-auto text-emerald-600" />
            <div className="text-sm font-extrabold text-slate-900">
              No drivers currently owe cash to the company
            </div>
            <p className="text-xs text-slate-500">
              All drivers are caught up on cash owed balances for {businessDate}.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-semibold">Driver</th>
                  <th className="px-4 py-3 font-semibold text-right">Credit Cards (+)</th>
                  <th className="px-4 py-3 font-semibold text-right">Card Tips (+)</th>
                  <th className="px-4 py-3 font-semibold text-right">Cash Owed — 30% (−)</th>
                  <th className="px-4 py-3 font-semibold text-right">Cash Needed to Collect</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold text-right">Collect Cash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cashOwedRows.map(({ driver: d, net, isLocked, amountOwed }) => (
                  <tr key={d.userId} className={isLocked ? 'bg-red-50/50' : 'hover:bg-slate-50'}>
                    <td className="px-4 py-3 font-bold text-slate-900">
                      <div>{d.name}</div>
                      {d.phone && (
                        <div className="text-[11px] font-normal text-slate-500">{d.phone}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                      +${d.dailyCreditEarned.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                      +${d.dailyTips.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-amber-700 tabular-nums">
                      -${d.dailyCashCollected.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-extrabold text-red-700 tabular-nums">
                      ${amountOwed.toFixed(2)} Owed
                    </td>
                    <td className="px-4 py-3 font-bold">
                      {isLocked ? (
                        <span className="inline-flex items-center gap-1 text-red-700">
                          <Lock className="h-3.5 w-3.5" /> LOCKED (Cash Owed)
                        </span>
                      ) : (
                        <span className="text-slate-600 uppercase">
                          {d.status.replace(/_/g, ' ')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openDriverCashCollection(d, net, amountOwed)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <Unlock className="h-3.5 w-3.5" />
                        Collect Cash (${amountOwed.toFixed(2)})
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-300 bg-slate-100/90 font-mono text-xs font-extrabold tabular-nums">
                <tr>
                  <td className="px-4 py-3 font-sans text-slate-900 uppercase tracking-wide">
                    Total Cash to Collect ({cashOwedRows.length} Driver
                    {cashOwedRows.length === 1 ? '' : 's'})
                  </td>
                  <td className="px-4 py-3 text-right text-emerald-800">
                    +${summary.totalCredit.toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-right text-emerald-800">
                    +${summary.totalTips.toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-right text-amber-800">
                    -${summary.totalCash30.toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-right text-red-800">
                    ${summary.totalCashOwed.toFixed(2)} Owed
                  </td>
                  <td
                    colSpan={2}
                    className="px-4 py-3 text-right font-sans text-[11px] font-semibold text-slate-600"
                  >
                    Jack Hardy &amp; Mandi Bonnette Only
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Cash Owed Collection Requests & Collected Audit (Current Business Day + Pending Only) */}
      {cashOwedSettlements.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-sm font-extrabold text-slate-900">
              Cash Owed Checkouts &amp; Collected Audit ({businessDate})
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Shows pending cash-owed checkouts and cash collected today.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Driver / Date</th>
                  <th className="px-4 py-2.5 font-semibold">Notes &amp; Receipt</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Cash Owed</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cashOwedSettlements.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-2.5 font-bold text-slate-900">
                      {s.driverName}{' '}
                      <span className="font-mono font-normal text-slate-500">
                        · {s.businessDate}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <div className="font-semibold">
                        {s.payoutDestinationLabel || 'Cash Owed Paid to Admin'}
                      </div>
                      {s.receiptNumber && (
                        <div className="font-mono text-[11px] font-extrabold text-slate-900">
                          Receipt #: {s.receiptNumber}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold text-red-700 tabular-nums">
                      ${Math.abs(s.netAmount).toFixed(2)}
                    </td>
                    <td className="px-4 py-2.5 font-bold uppercase">
                      <span
                        className={s.status === 'paid' ? 'text-emerald-700' : 'text-amber-700'}
                      >
                        {s.status === 'paid' ? 'CASH COLLECTED' : 'PENDING COLLECTION'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {s.status === 'pending' ? (
                        <button
                          type="button"
                          onClick={() => openSettlementCashCollection(s)}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                        >
                          Confirm Cash Collected
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Collected
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Mandatory Cash Collection Confirmation Modal */}
      {approvalTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-emerald-700" />
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Confirm Cash Owed Collection
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Collecting Admin: <strong>{activeAdmin.name}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeApprovalModal}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {approvalTarget.kind === 'driver' ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between font-bold text-slate-900">
                    <span>Driver</span>
                    <span>{approvalTarget.driver.name}</span>
                  </div>
                  <div className="border-t border-slate-200 pt-2 space-y-1 font-mono tabular-nums">
                    <div className="flex justify-between text-emerald-700">
                      <span>Credit Cards Earned (+)</span>
                      <span>+${approvalTarget.credit.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-emerald-700">
                      <span>Card Tips — 100% (+)</span>
                      <span>+${approvalTarget.tips.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-amber-800">
                      <span>Cash Owed to Co. — 30% (−)</span>
                      <span>-${approvalTarget.cash.toFixed(2)}</span>
                    </div>
                    <div className="border-t border-slate-300 pt-1.5 flex justify-between text-sm font-extrabold">
                      <span className="font-sans text-slate-900">Cash Owed to Collect</span>
                      <span className="text-red-700">
                        ${approvalTarget.amountOwed.toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between font-bold text-slate-900">
                    <span>Driver</span>
                    <span>{approvalTarget.settlement.driverName}</span>
                  </div>
                  <div className="flex items-center justify-between text-slate-700">
                    <span>Business Date</span>
                    <span className="font-mono">{approvalTarget.settlement.businessDate}</span>
                  </div>
                  {approvalTarget.settlement.receiptNumber && (
                    <div className="flex items-center justify-between text-slate-700">
                      <span>Receipt #</span>
                      <span className="font-mono font-bold">
                        {approvalTarget.settlement.receiptNumber}
                      </span>
                    </div>
                  )}
                  <div className="border-t border-slate-200 pt-2 flex items-center justify-between text-sm font-extrabold">
                    <span className="text-slate-900">Cash Owed to Collect</span>
                    <span className="font-mono text-red-700">
                      ${approvalTarget.amountOwed.toFixed(2)}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Cash Collection Note (Optional)
                </label>
                <input
                  type="text"
                  value={approvalNote}
                  onChange={(e) => setApprovalNote(e.target.value)}
                  maxLength={180}
                  placeholder="e.g., Full cash verified and handed to Admin"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 outline-none focus:border-blue-600"
                />
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={approvalChecked}
                  onChange={(e) => setApprovalChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-500 text-blue-700 focus:ring-blue-600"
                />
                <span className="text-xs font-semibold text-amber-950 leading-relaxed">
                  I confirm that the{' '}
                  <strong>full cash owed of ${approvalTarget.amountOwed.toFixed(2)}</strong> has
                  been collected in full from{' '}
                  <strong>
                    {approvalTarget.kind === 'driver'
                      ? approvalTarget.driver.name
                      : approvalTarget.settlement.driverName}
                  </strong>{' '}
                  and approve clearing their cash owed balance.
                </span>
              </label>

              {!approvalChecked && (
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  Check the confirmation box above before marking cash collected.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={submitting}
                onClick={closeApprovalModal}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!approvalChecked || submitting}
                onClick={() => void handleConfirmCashCollection()}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {submitting ? 'Confirming…' : 'Confirm Cash Collected'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
