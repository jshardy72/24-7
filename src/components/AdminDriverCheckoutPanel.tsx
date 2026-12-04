import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  DollarSign,
  Lock,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import type { DriverProfile, SettlementRecord, UserAccount } from '../shared/types';
import { CASH_PAYOUT_ATM_FEE, calculateDriverDailyNet } from '../shared/pricing';
import {
  canApproveCashOwedCheckout,
  canApproveDriverPayoutCheckout,
  isJackAdmin,
  isMandiAdmin,
} from '../shared/adminPermissions';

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

type CheckoutApprovalTarget =
  | {
      kind: 'driver';
      driver: DriverProfile;
      credit: number;
      tips: number;
      cash: number;
      net: number;
      isCashOwed: boolean;
    }
  | {
      kind: 'settlement';
      settlement: SettlementRecord;
      isCashOwed: boolean;
    };

export const AdminDriverCheckoutPanel: React.FC<AdminDriverCheckoutPanelProps> = ({
  activeAdmin,
  businessDate,
  drivers,
  settlements,
  callAdminApi,
}) => {
  const canPayDrivers = canApproveDriverPayoutCheckout(activeAdmin);
  const canCheckoutCashOwed = canApproveCashOwedCheckout(activeAdmin);
  const viewerIsJack = isJackAdmin(activeAdmin);
  const viewerIsMandi = isMandiAdmin(activeAdmin);

  const [approvalTarget, setApprovalTarget] = useState<CheckoutApprovalTarget | null>(null);
  const [selectedPayoutMethod, setSelectedPayoutMethod] = useState<
    'direct_settlement' | 'cash_pickup' | 'cash_paid_to_admin'
  >('direct_settlement');
  const [approvalChecked, setApprovalChecked] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const driverRows = useMemo(() => {
    return drivers.map((d) => {
      const net = calculateDriverDailyNet(
        d.dailyCreditEarned,
        d.dailyTips,
        d.dailyCashCollected
      );
      const isLocked = d.status === 'locked_cash_owed';
      const isCashOwed = net < 0 || (net === 0 && isLocked);
      const needsCheckout = net !== 0 || isLocked;
      return { driver: d, net, isLocked, isCashOwed, needsCheckout };
    });
  }, [drivers]);

  const summary = useMemo(() => {
    let pendingCount = 0;
    let totalOwedDrivers = 0;
    let totalCashOwedAdmins = 0;
    let totalCredit = 0;
    let totalTips = 0;
    let totalCash = 0;
    for (const row of driverRows) {
      totalCredit += row.driver.dailyCreditEarned;
      totalTips += row.driver.dailyTips;
      totalCash += row.driver.dailyCashCollected;
      if (row.needsCheckout) pendingCount += 1;
      if (row.net > 0) totalOwedDrivers += row.net;
      if (row.net < 0) totalCashOwedAdmins += Math.abs(row.net);
    }
    const pendingSettlements = settlements.filter((s) => s.status === 'pending').length;
    return {
      pendingCount,
      totalOwedDrivers,
      totalCashOwedAdmins,
      totalCredit,
      totalTips,
      totalCash,
      totalNet: calculateDriverDailyNet(totalCredit, totalTips, totalCash),
      pendingSettlements,
    };
  }, [driverRows, settlements]);

  const openDriverApproval = (
    driver: DriverProfile,
    net: number,
    isCashOwed: boolean
  ) => {
    setApprovalTarget({
      kind: 'driver',
      driver,
      credit: driver.dailyCreditEarned,
      tips: driver.dailyTips,
      cash: driver.dailyCashCollected,
      net,
      isCashOwed,
    });
    setSelectedPayoutMethod(isCashOwed ? 'cash_paid_to_admin' : 'direct_settlement');
    setApprovalChecked(false);
    setApprovalNote('');
  };

  const openSettlementApproval = (settlement: SettlementRecord) => {
    const isCashOwed =
      settlement.netAmount < 0 || settlement.payoutMethod === 'cash_paid_to_admin';
    setApprovalTarget({
      kind: 'settlement',
      settlement,
      isCashOwed,
    });
    setSelectedPayoutMethod(settlement.payoutMethod);
    setApprovalChecked(false);
    setApprovalNote('');
  };

  const closeApprovalModal = () => {
    if (submitting) return;
    setApprovalTarget(null);
    setApprovalChecked(false);
    setApprovalNote('');
  };

  const handleConfirmCheckoutApproval = async () => {
    if (!approvalTarget || !approvalChecked) return;
    setSubmitting(true);
    try {
      if (approvalTarget.kind === 'driver') {
        const { driver, net, isCashOwed } = approvalTarget;
        const method = isCashOwed ? 'cash_paid_to_admin' : selectedPayoutMethod;
        const cashOutAmount = Math.max(0, net - CASH_PAYOUT_ATM_FEE);
        const msg = isCashOwed
          ? `Approved Driver Checkout: collected $${Math.abs(net).toFixed(2)} cash owed from ${driver.name} and marked paid out fully.`
          : method === 'cash_pickup'
            ? `Approved Driver Checkout: paid ${driver.name} $${cashOutAmount.toFixed(2)} cash payout (+ $${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM fee) in full.`
            : `Approved Driver Checkout: transferred full $${net.toFixed(2)} payout to ${driver.name} and marked paid out fully.`;
        const result = await callAdminApi(
          `/api/admin/drivers/${driver.userId}/reconcile`,
          {
            payoutMethod: method,
            adminApproved: true,
            approvalNote: approvalNote.trim() || undefined,
          },
          msg
        );
        if (!result.ok) return;
      } else {
        const { settlement } = approvalTarget;
        const result = await callAdminApi(
          `/api/admin/settlements/${settlement.id}/mark-paid`,
          {
            adminApproved: true,
            approvalNote: approvalNote.trim() || undefined,
          },
          `Approved Driver Checkout and marked settlement paid out fully for ${settlement.driverName}.`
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
      {/* Header & Role Permission Notice */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-blue-700" />
              Driver Checkout ({businessDate})
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              Every Driver Checkout must be explicitly approved to confirm the driver is{' '}
              <strong>paid out fully</strong> once credit is transferred or cash owed is collected
              within the daily calculation formula:{' '}
              <strong className="font-mono text-slate-900">
                Credit Cards (+) + Tips (+) − Cash (−) = Net
              </strong>
              .
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs space-y-1 max-w-sm">
            <div className="font-extrabold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
              Checkout Authorization Rules
            </div>
            <div className="text-[11px] text-slate-700 leading-snug">
              <strong>Jack Hardy:</strong> Approved to mark paid for{' '}
              <strong>all drivers</strong> (credit payouts &amp; cash owed).
            </div>
            <div className="text-[11px] text-slate-700 leading-snug">
              <strong>Mandi Bonnette:</strong> Approved for{' '}
              <strong>Cash Owed checkouts only</strong>.
            </div>
            <div className="pt-0.5 text-[11px] font-bold text-blue-800">
              Signed in as: {activeAdmin.name}{' '}
              {viewerIsJack
                ? '(All Checkouts Enabled)'
                : viewerIsMandi
                  ? '(Cash Owed Checkouts Only)'
                  : '(View Only)'}
            </div>
          </div>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold text-slate-500">Drivers Pending Checkout</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {summary.pendingCount}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Out of {drivers.length} active drivers
          </div>
        </div>
        <div className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4">
          <div className="text-xs font-semibold text-blue-900">
            Owed to Drivers (Jack Only)
          </div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-blue-700 tabular-nums">
            +${summary.totalOwedDrivers.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-blue-800">
            Credit cards + tips exceeding cash collected
          </div>
        </div>
        <div className="rounded-2xl border border-red-200 bg-red-50/50 p-4">
          <div className="text-xs font-semibold text-red-900">
            Cash Owed to Admins (Jack &amp; Mandi)
          </div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-red-700 tabular-nums">
            -${summary.totalCashOwedAdmins.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-red-800">
            Cash collected exceeding card earnings &amp; tips
          </div>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4">
          <div className="text-xs font-semibold text-amber-950">Pending Settlement Requests</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-amber-800 tabular-nums">
            {summary.pendingSettlements}
          </div>
          <div className="mt-0.5 text-[11px] text-amber-900">
            Awaiting checkout approval below
          </div>
        </div>
      </div>

      {/* Main Driver Checkout Table */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Driver Checkout Approval Queue ({businessDate})
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Verify the exact calculation before approving and marking each driver paid out fully.
            </p>
          </div>
          <span className="font-mono text-[11px] font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
            Credit Cards + Tips − Cash = Net
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Driver</th>
                <th className="px-4 py-3 font-semibold text-right">Credit Cards (+)</th>
                <th className="px-4 py-3 font-semibold text-right">Tips (+)</th>
                <th className="px-4 py-3 font-semibold text-right">Cash (−)</th>
                <th className="px-4 py-3 font-semibold text-right">Net Calculation</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Driver Checkout Approval</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {driverRows.map(({ driver: d, net, isLocked, isCashOwed, needsCheckout }) => {
                const viewerAllowed = isCashOwed ? canCheckoutCashOwed : canPayDrivers;
                return (
                  <tr
                    key={d.userId}
                    className={
                      isLocked
                        ? 'bg-red-50/50'
                        : needsCheckout
                          ? 'hover:bg-slate-50'
                          : 'bg-white'
                    }
                  >
                    <td className="px-4 py-3 font-bold text-slate-900">
                      <div>{d.name}</div>
                      <div className="text-[11px] font-normal text-slate-500">
                        Out-of-Zone: ${d.dailyOutOfRangeFees.toFixed(2)}
                      </div>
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
                    <td
                      className={`px-4 py-3 text-right font-mono font-extrabold tabular-nums ${
                        net > 0
                          ? 'text-blue-700'
                          : net < 0
                            ? 'text-red-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {net > 0
                        ? `+$${net.toFixed(2)} (Owed to Driver)`
                        : net < 0
                          ? `-$${Math.abs(net).toFixed(2)} (Cash Owed to Admins)`
                          : '$0.00 Paid Out'}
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
                      {!needsCheckout ? (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Paid Out Fully
                        </span>
                      ) : viewerAllowed ? (
                        <button
                          type="button"
                          onClick={() => openDriverApproval(d, net, isCashOwed)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold text-white cursor-pointer ${
                            isCashOwed
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-blue-700 hover:bg-blue-800'
                          }`}
                        >
                          {isCashOwed ? (
                            <>
                              <Unlock className="h-3.5 w-3.5" />
                              Checkout Cash Owed (${Math.abs(net).toFixed(2)})
                            </>
                          ) : (
                            <>
                              <DollarSign className="h-3.5 w-3.5" />
                              Approve &amp; Mark Paid (${net.toFixed(2)})
                            </>
                          )}
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">
                          <Lock className="h-3 w-3" />
                          {isCashOwed ? 'Jack or Mandi Only' : 'Jack Hardy Only'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t-2 border-slate-300 bg-slate-100/90 font-mono text-xs font-extrabold tabular-nums">
              <tr>
                <td className="px-4 py-3 font-sans text-slate-900 uppercase tracking-wide">
                  Checkout Totals ({drivers.length} Drivers)
                </td>
                <td className="px-4 py-3 text-right text-emerald-800">
                  +${summary.totalCredit.toFixed(2)}
                </td>
                <td className="px-4 py-3 text-right text-emerald-800">
                  +${summary.totalTips.toFixed(2)}
                </td>
                <td className="px-4 py-3 text-right text-amber-800">
                  -${summary.totalCash.toFixed(2)}
                </td>
                <td
                  className={`px-4 py-3 text-right ${
                    summary.totalNet > 0
                      ? 'text-blue-800'
                      : summary.totalNet < 0
                        ? 'text-red-800'
                        : 'text-emerald-800'
                  }`}
                >
                  {summary.totalNet > 0
                    ? `+$${summary.totalNet.toFixed(2)} (Owed to Drivers)`
                    : summary.totalNet < 0
                      ? `-$${Math.abs(summary.totalNet).toFixed(2)} (Cash Owed to Admins)`
                      : '$0.00 Balanced'}
                </td>
                <td
                  colSpan={2}
                  className="px-4 py-3 text-right font-sans text-[11px] font-semibold text-slate-600"
                >
                  Approval required for all payouts
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Settlement Requests & Paid Out Audit Log */}
      {settlements.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-sm font-extrabold text-slate-900">
              Driver Checkout Requests &amp; Paid-Out Audit
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Pending driver checkout requests require Admin approval here before marking fully paid.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Driver / Date</th>
                  <th className="px-4 py-2.5 font-semibold">Checkout Method &amp; Receipt</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Net Amount</th>
                  <th className="px-4 py-2.5 font-semibold text-right">ATM Fee</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Approval</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settlements.map((s) => {
                  const isCashOwed =
                    s.netAmount < 0 || s.payoutMethod === 'cash_paid_to_admin';
                  const allowed = isCashOwed ? canCheckoutCashOwed : canPayDrivers;
                  return (
                    <tr key={s.id}>
                      <td className="px-4 py-2.5 font-bold text-slate-900">
                        {s.driverName}{' '}
                        <span className="font-mono font-normal text-slate-500">
                          · {s.businessDate}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        <div className="font-semibold">
                          {s.payoutDestinationLabel ||
                            `${s.type.replace(/_/g, ' ')} · ${s.payoutMethod.replace(/_/g, ' ')}`}
                        </div>
                        {s.receiptNumber && (
                          <div className="font-mono text-[11px] font-extrabold text-slate-900">
                            Receipt #: {s.receiptNumber}
                          </div>
                        )}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono font-bold tabular-nums ${
                          s.netAmount < 0 ? 'text-red-700' : 'text-blue-700'
                        }`}
                      >
                        {s.netAmount < 0
                          ? `Owes $${Math.abs(s.netAmount).toFixed(2)}`
                          : `$${s.netAmount.toFixed(2)}`}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        ${s.atmFee.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 font-bold uppercase">
                        <span
                          className={
                            s.status === 'paid' ? 'text-emerald-700' : 'text-amber-700'
                          }
                        >
                          {s.status === 'paid' ? 'PAID OUT FULLY' : 'PENDING APPROVAL'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {s.status === 'pending' ? (
                          allowed ? (
                            <button
                              type="button"
                              onClick={() => openSettlementApproval(s)}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              {isCashOwed ? 'Approve Cash Owed' : 'Approve & Mark Paid'}
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">
                              <Lock className="h-3 w-3" />
                              {isCashOwed ? 'Jack or Mandi Only' : 'Jack Hardy Only'}
                            </span>
                          )
                        ) : (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Approved
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Mandatory Admin Approval Confirmation Modal */}
      {approvalTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-blue-700" />
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Driver Checkout — Admin Approval Required
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Approving Admin: <strong>{activeAdmin.name}</strong>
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
                <>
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
                        <span>Driver Tips — 100% (+)</span>
                        <span>+${approvalTarget.tips.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-amber-800">
                        <span>Cash Collected (−)</span>
                        <span>-${approvalTarget.cash.toFixed(2)}</span>
                      </div>
                      <div className="border-t border-slate-300 pt-1.5 flex justify-between text-sm font-extrabold">
                        <span className="font-sans text-slate-900">
                          Net (Cards + Tips − Cash)
                        </span>
                        <span
                          className={
                            approvalTarget.isCashOwed ? 'text-red-700' : 'text-blue-700'
                          }
                        >
                          {approvalTarget.isCashOwed
                            ? `-$${Math.abs(approvalTarget.net).toFixed(2)} Cash Owed`
                            : `+$${approvalTarget.net.toFixed(2)} Owed to Driver`}
                        </span>
                      </div>
                    </div>
                  </div>

                  {!approvalTarget.isCashOwed && (
                    <div className="space-y-2">
                      <div className="font-bold text-slate-800">
                        Select Verified Payout Method
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedPayoutMethod('direct_settlement')}
                          className={`rounded-xl border p-3 text-left cursor-pointer transition ${
                            selectedPayoutMethod === 'direct_settlement'
                              ? 'border-blue-600 bg-blue-50 text-blue-950'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="font-extrabold">Credit / Transfer Paid in Full</div>
                          <div className="font-mono text-sm font-extrabold text-blue-700 mt-0.5">
                            ${approvalTarget.net.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5">
                            No ATM fee · full transfer
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedPayoutMethod('cash_pickup')}
                          className={`rounded-xl border p-3 text-left cursor-pointer transition ${
                            selectedPayoutMethod === 'cash_pickup'
                              ? 'border-amber-600 bg-amber-50 text-amber-950'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="font-extrabold">Cash Payout (−$5.00 ATM Fee)</div>
                          <div className="font-mono text-sm font-extrabold text-amber-800 mt-0.5">
                            ${Math.max(0, approvalTarget.net - CASH_PAYOUT_ATM_FEE).toFixed(2)}
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5">
                            ${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM fee deducted
                          </div>
                        </button>
                      </div>
                    </div>
                  )}
                </>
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
                    <span className="text-slate-900">Calculated Net Settlement</span>
                    <span
                      className={`font-mono ${
                        approvalTarget.isCashOwed ? 'text-red-700' : 'text-blue-700'
                      }`}
                    >
                      {approvalTarget.settlement.netAmount < 0
                        ? `-$${Math.abs(approvalTarget.settlement.netAmount).toFixed(2)} Cash Owed`
                        : `+$${approvalTarget.settlement.netAmount.toFixed(2)} Owed to Driver`}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Transfer / Cash Verification Note (Optional)
                </label>
                <input
                  type="text"
                  value={approvalNote}
                  onChange={(e) => setApprovalNote(e.target.value)}
                  maxLength={180}
                  placeholder={
                    approvalTarget.isCashOwed
                      ? 'e.g., Full cash verified and handed to Admin'
                      : 'e.g., Transfer sent via Venmo / Zelle / Cash App ref #'
                  }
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
                  {approvalTarget.kind === 'driver' ? (
                    approvalTarget.isCashOwed ? (
                      <>
                        I approve this Driver Checkout and confirm that the{' '}
                        <strong>
                          full cash balance of ${Math.abs(approvalTarget.net).toFixed(2)}
                        </strong>{' '}
                        (Credit Cards + Tips − Cash) has been collected in full from{' '}
                        <strong>{approvalTarget.driver.name}</strong>.
                      </>
                    ) : (
                      <>
                        I approve this Driver Checkout and confirm that the{' '}
                        <strong>
                          full payout of $
                          {(selectedPayoutMethod === 'cash_pickup'
                            ? Math.max(0, approvalTarget.net - CASH_PAYOUT_ATM_FEE)
                            : approvalTarget.net
                          ).toFixed(2)}
                        </strong>{' '}
                        (Credit Cards + Tips − Cash
                        {selectedPayoutMethod === 'cash_pickup'
                          ? ` minus $${CASH_PAYOUT_ATM_FEE.toFixed(2)} ATM fee`
                          : ''}
                        ) has been transferred / paid out in full to{' '}
                        <strong>{approvalTarget.driver.name}</strong>.
                      </>
                    )
                  ) : approvalTarget.isCashOwed ? (
                    <>
                      I approve this Driver Checkout and confirm that the{' '}
                      <strong>
                        full cash owed of $
                        {Math.abs(approvalTarget.settlement.netAmount).toFixed(2)}
                      </strong>{' '}
                      has been collected in full from{' '}
                      <strong>{approvalTarget.settlement.driverName}</strong>.
                    </>
                  ) : (
                    <>
                      I approve this Driver Checkout and confirm that the{' '}
                      <strong>
                        full payout of ${approvalTarget.settlement.netAmount.toFixed(2)}
                      </strong>{' '}
                      has been transferred / paid out in full to{' '}
                      <strong>{approvalTarget.settlement.driverName}</strong>.
                    </>
                  )}
                </span>
              </label>

              {!approvalChecked && (
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  Check the approval box above before marking this driver paid out fully.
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
                onClick={() => void handleConfirmCheckoutApproval()}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {submitting ? 'Approving…' : 'Approve & Mark Paid Out Fully'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
