import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { RideRecord } from '../shared/types';
import { round2 } from '../shared/pricing';

interface DriverWeeklyEarningsChartProps {
  driverId: string;
  businessDate: string;
  rides: RideRecord[];
}

interface DayEarningsPoint {
  dateKey: string;
  dayShort: string;
  dayLabel: string;
  fullDateLabel: string;
  isToday: boolean;
  cardFares: number;
  cashFares: number;
  tips: number;
  cancelFees: number;
  totalEarned: number;
  cashOwed30: number;
  rideCount: number;
}

function parseBusinessDateUtc(dateStr: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!match) {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0));
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0));
}

function formatDateKeyUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysUtc(d: Date, deltaDays: number): Date {
  const next = new Date(d.getTime());
  next.setUTCDate(next.getUTCDate() + deltaDays);
  return next;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatMoney(value: number): string {
  return `$${value.toFixed(2)}`;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: DayEarningsPoint }>;
}

const WeeklyEarningsTooltip: React.FC<CustomTooltipProps> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-3 shadow-md text-xs text-slate-800 min-w-[210px]">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-2 mb-2">
        <span className="font-bold text-slate-900">{point.fullDateLabel}</span>
        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
          {point.rideCount} {point.rideCount === 1 ? 'trip' : 'trips'}
        </span>
      </div>
      <div className="space-y-1.5 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="font-sans text-slate-600">Card Fares (70%)</span>
          <span className="font-semibold text-emerald-700">{formatMoney(point.cardFares)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="font-sans text-slate-600">Cash Fares (70%)</span>
          <span className="font-semibold text-blue-700">{formatMoney(point.cashFares)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="font-sans text-slate-600">Tips (100%)</span>
          <span className="font-semibold text-amber-700">{formatMoney(point.tips)}</span>
        </div>
        {point.cancelFees > 0 && (
          <div className="flex items-center justify-between gap-4">
            <span className="font-sans text-slate-600">Cancel Fee Share</span>
            <span className="font-semibold text-teal-700">{formatMoney(point.cancelFees)}</span>
          </div>
        )}
        <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-1.5 mt-1.5 text-slate-900 font-bold">
          <span className="font-sans">Total Take-Home</span>
          <span>{formatMoney(point.totalEarned)}</span>
        </div>
        {point.cashOwed30 > 0 && (
          <div className="flex items-center justify-between gap-4 text-[11px] text-slate-500 pt-0.5">
            <span className="font-sans">Company Cash Share (30%)</span>
            <span>-{formatMoney(point.cashOwed30)}</span>
          </div>
        )}
      </div>
    </div>
  );
};

export const DriverWeeklyEarningsChart: React.FC<DriverWeeklyEarningsChartProps> = ({
  driverId,
  businessDate,
  rides,
}) => {
  const [weekOffset, setWeekOffset] = useState(0); // 0 = rolling last 7 days ending today, -1 = prior 7 days, etc.
  const [chartMode, setChartMode] = useState<'breakdown' | 'trend'>('breakdown');

  const { days, rangeLabel, totals, bestDay, hasCancelFees } = useMemo(() => {
    const baseDate = parseBusinessDateUtc(businessDate);
    const endDate = addDaysUtc(baseDate, weekOffset * 7);
    const startDate = addDaysUtc(endDate, -6);
    const todayKey = formatDateKeyUtc(baseDate);

    const buckets = new Map<string, DayEarningsPoint>();
    const orderedKeys: string[] = [];

    for (let i = 0; i < 7; i += 1) {
      const d = addDaysUtc(startDate, i);
      const key = formatDateKeyUtc(d);
      const wd = WEEKDAY_SHORT[d.getUTCDay()];
      const mon = MONTH_SHORT[d.getUTCMonth()];
      const dom = d.getUTCDate();
      orderedKeys.push(key);
      buckets.set(key, {
        dateKey: key,
        dayShort: wd,
        dayLabel: `${wd} ${dom}`,
        fullDateLabel: `${wd}, ${mon} ${dom}`,
        isToday: key === todayKey,
        cardFares: 0,
        cashFares: 0,
        tips: 0,
        cancelFees: 0,
        totalEarned: 0,
        cashOwed30: 0,
        rideCount: 0,
      });
    }

    for (const r of rides) {
      if (r.driverId !== driverId) continue;
      const isCompleted = r.status === 'completed';
      const isPaidCancel =
        (r.status === 'cancelled_rider' || r.status === 'cancelled_driver') &&
        Number(r.cancelDriverShare || 0) > 0;
      if (!isCompleted && !isPaidCancel) continue;

      const rideDateKey =
        r.businessDate && /^\d{4}-\d{2}-\d{2}$/.test(r.businessDate)
          ? r.businessDate
          : (r.completedAt || r.createdAt || '').slice(0, 10);

      const bucket = buckets.get(rideDateKey);
      if (!bucket) continue;

      if (isCompleted) {
        const tip = Math.max(0, Number(r.tipAmount || 0));
        const driverFareShare = Math.max(0, round2(Number(r.driverShare || 0) - tip));
        if (r.paymentMethod === 'card') {
          bucket.cardFares = round2(bucket.cardFares + driverFareShare);
        } else {
          bucket.cashFares = round2(bucket.cashFares + driverFareShare);
          bucket.cashOwed30 = round2(bucket.cashOwed30 + Math.max(0, Number(r.companyShare || 0)));
        }
        bucket.tips = round2(bucket.tips + tip);
        bucket.totalEarned = round2(bucket.totalEarned + Number(r.driverShare || 0));
        bucket.rideCount += 1;
      } else if (isPaidCancel) {
        const cShare = Math.max(0, Number(r.cancelDriverShare || 0));
        bucket.cancelFees = round2(bucket.cancelFees + cShare);
        bucket.totalEarned = round2(bucket.totalEarned + cShare);
        bucket.rideCount += 1;
      }
    }

    const dayList = orderedKeys.map((k) => buckets.get(k)!);
    const summary = dayList.reduce(
      (acc, d) => ({
        totalEarned: round2(acc.totalEarned + d.totalEarned),
        cardFares: round2(acc.cardFares + d.cardFares),
        cashFares: round2(acc.cashFares + d.cashFares),
        tips: round2(acc.tips + d.tips),
        cancelFees: round2(acc.cancelFees + d.cancelFees),
        rideCount: acc.rideCount + d.rideCount,
        activeDays: acc.activeDays + (d.totalEarned > 0 ? 1 : 0),
      }),
      {
        totalEarned: 0,
        cardFares: 0,
        cashFares: 0,
        tips: 0,
        cancelFees: 0,
        rideCount: 0,
        activeDays: 0,
      }
    );

    const peak = dayList.reduce<DayEarningsPoint | null>(
      (best, cur) => (cur.totalEarned > (best?.totalEarned ?? 0) ? cur : best),
      null
    );

    const startLabel = `${MONTH_SHORT[startDate.getUTCMonth()]} ${startDate.getUTCDate()}`;
    const endLabel = `${MONTH_SHORT[endDate.getUTCMonth()]} ${endDate.getUTCDate()}`;

    return {
      days: dayList,
      rangeLabel: `${startLabel} – ${endLabel}`,
      totals: summary,
      bestDay: peak,
      hasCancelFees: summary.cancelFees > 0,
    };
  }, [driverId, businessDate, rides, weekOffset]);

  const dailyAverage = totals.activeDays > 0 ? round2(totals.totalEarned / totals.activeDays) : 0;

  return (
    <section
      aria-label="Weekly Earnings Breakdown"
      className="rounded-2xl border border-slate-200 bg-white overflow-hidden"
    >
      {/* Header Row: Title + Range Controls + Mode Switcher */}
      <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900">
            Weekly Earnings Breakdown
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <span>{rangeLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {totals.rideCount} {totals.rideCount === 1 ? 'trip' : 'trips'}
            </span>
            {bestDay && bestDay.totalEarned > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Best day {bestDay.dayShort} (
                  <span className="font-mono tabular-nums text-slate-700 font-semibold">
                    {formatMoney(bestDay.totalEarned)}
                  </span>
                  )
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Week Pagination Controls */}
          <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w - 1)}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-white hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              aria-label="Previous 7 days"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={weekOffset === 0}
              onClick={() => setWeekOffset(0)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                weekOffset === 0
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:bg-white hover:text-slate-900 cursor-pointer'
              }`}
            >
              Last 7 Days
            </button>
            <button
              type="button"
              disabled={weekOffset >= 0}
              onClick={() => setWeekOffset((w) => Math.min(0, w + 1))}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-white hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
              aria-label="Next 7 days"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Chart Type Segmented Control */}
          <div
            className="inline-flex items-center rounded-lg bg-slate-100 p-0.5"
            role="tablist"
            aria-label="Chart display mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={chartMode === 'breakdown'}
              onClick={() => setChartMode('breakdown')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                chartMode === 'breakdown'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Breakdown
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={chartMode === 'trend'}
              onClick={() => setChartMode('trend')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                chartMode === 'trend'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Daily Trend
            </button>
          </div>
        </div>
      </div>

      {/* 4-Column Tabular KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/70">
        <div className="px-4 py-3">
          <div className="text-[11px] font-semibold text-slate-500">7-Day Take-Home</div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-slate-900 tabular-nums">
            {formatMoney(totals.totalEarned)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
            Avg {formatMoney(dailyAverage)} / active day
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-semibold text-slate-500">Card Fares (70%)</div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-emerald-700 tabular-nums">
            {formatMoney(totals.cardFares)}
          </div>
          <div className="text-[11px] text-slate-500">Direct card share</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-semibold text-slate-500">Cash Fares (70%)</div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-blue-700 tabular-nums">
            {formatMoney(totals.cashFares)}
          </div>
          <div className="text-[11px] text-slate-500">Retained from cash</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-semibold text-slate-500">Tips Earned (100%)</div>
          <div className="mt-0.5 font-mono text-lg font-extrabold text-amber-700 tabular-nums">
            {formatMoney(totals.tips)}
          </div>
          <div className="text-[11px] text-slate-500">
            {hasCancelFees
              ? `+ ${formatMoney(totals.cancelFees)} cancel fees`
              : 'Card & cash tips'}
          </div>
        </div>
      </div>

      {/* Main Chart Viewport */}
      <div className="px-4 sm:px-5 pt-4 pb-5">
        {totals.totalEarned === 0 ? (
          <div className="py-10 text-center space-y-2.5">
            <div className="text-sm font-bold text-slate-900">
              No completed earnings recorded for {rangeLabel}
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Completed trips and paid cancellation shares appear automatically in your daily
              breakdown as soon as rides finish.
            </p>
            {weekOffset !== 0 && (
              <button
                type="button"
                onClick={() => setWeekOffset(0)}
                className="inline-flex items-center rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Return to Last 7 Days
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                {chartMode === 'breakdown' ? (
                  <BarChart
                    data={days}
                    margin={{ top: 10, right: 8, left: -8, bottom: 4 }}
                    barCategoryGap="24%"
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                    <XAxis
                      dataKey="dayLabel"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 11, fill: '#475569', fontWeight: 600 }}
                      dy={6}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      tickFormatter={(v: number) => `$${v}`}
                      width={52}
                    />
                    <Tooltip
                      content={<WeeklyEarningsTooltip />}
                      cursor={{ fill: 'rgba(15, 23, 42, 0.04)' }}
                    />
                    <Bar
                      dataKey="cardFares"
                      name="Card Fares (70%)"
                      stackId="earnings"
                      fill="#059669"
                      radius={[0, 0, 0, 0]}
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="cashFares"
                      name="Cash Fares (70%)"
                      stackId="earnings"
                      fill="#2563EB"
                      radius={[0, 0, 0, 0]}
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="tips"
                      name="Tips (100%)"
                      stackId="earnings"
                      fill="#D97706"
                      radius={hasCancelFees ? [0, 0, 0, 0] : [5, 5, 0, 0]}
                      maxBarSize={44}
                    />
                    {hasCancelFees && (
                      <Bar
                        dataKey="cancelFees"
                        name="Cancel Fees"
                        stackId="earnings"
                        fill="#0D9488"
                        radius={[5, 5, 0, 0]}
                        maxBarSize={44}
                      />
                    )}
                  </BarChart>
                ) : (
                  <AreaChart
                    data={days}
                    margin={{ top: 10, right: 12, left: -8, bottom: 4 }}
                  >
                    <defs>
                      <linearGradient id="driverWeeklyTakeHomeGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#059669" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#059669" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                    <XAxis
                      dataKey="dayLabel"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 11, fill: '#475569', fontWeight: 600 }}
                      dy={6}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      tickFormatter={(v: number) => `$${v}`}
                      width={52}
                    />
                    <Tooltip content={<WeeklyEarningsTooltip />} />
                    <Area
                      type="monotone"
                      dataKey="totalEarned"
                      name="Daily Take-Home"
                      stroke="#059669"
                      strokeWidth={2.5}
                      fill="url(#driverWeeklyTakeHomeGrad)"
                      activeDot={{ r: 5, fill: '#059669', stroke: '#FFFFFF', strokeWidth: 2 }}
                    />
                  </AreaChart>
                )}
              </ResponsiveContainer>
            </div>

            {/* Clean Unboxed Legend Bar */}
            <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {chartMode === 'breakdown' ? (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 inline-block" />
                      Card Fares (70%)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-blue-600 inline-block" />
                      Cash Fares (70%)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-amber-600 inline-block" />
                      Tips (100%)
                    </span>
                    {hasCancelFees && (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-teal-600 inline-block" />
                        Cancel Fees
                      </span>
                    )}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 inline-block" />
                    Daily Take-Home (Fares + Tips{hasCancelFees ? ' + Cancel Fees' : ''})
                  </span>
                )}
              </div>
              <span className="text-slate-500">Tap or hover any day for full breakdown</span>
            </div>
          </>
        )}
      </div>
    </section>
  );
};
