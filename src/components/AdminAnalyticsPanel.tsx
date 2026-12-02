import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowDown, ArrowUp, BarChart3, RotateCcw } from 'lucide-react';
import type {
  CancellationLog,
  DriverProfile,
  RideRecord,
  SettlementRecord,
} from '../shared/types';

interface AdminAnalyticsPanelProps {
  rides: RideRecord[];
  drivers: DriverProfile[];
  settlements: SettlementRecord[];
  cancellationLogs: CancellationLog[];
  businessDate: string;
}

type RideScopeFilter = 'all' | 'completed' | 'card' | 'cash';
type DriverChartMetric = 'rides_earnings' | 'fare_tips';
type DriverSortKey =
  | 'completedRides'
  | 'completionRate'
  | 'avgFare'
  | 'totalRevenue'
  | 'driverEarnings'
  | 'totalTips'
  | 'ratingAvg';

interface DailyVolumePoint {
  dateKey: string;
  dateLabel: string;
  totalRides: number;
  completedRides: number;
  activeRides: number;
  cancelledRides: number;
  avgFare: number;
  totalRevenue: number;
}

interface DriverMetricRow {
  driverId: string;
  name: string;
  shortName: string;
  licensePlate: string;
  status: string;
  assignedRides: number;
  completedRides: number;
  cancelledRides: number;
  completionRate: number;
  avgFare: number;
  totalRevenue: number;
  driverEarnings: number;
  totalTips: number;
  totalMiles: number;
  ratingAvg: number;
  ratingCount: number;
  settledPayouts: number;
}

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!year || !month || !day) return isoDate;
  const d = new Date(year, month - 1, day);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatMoney(value: number): string {
  return `$${value.toFixed(2)}`;
}

interface CustomTooltipPayloadEntry {
  name?: string;
  value?: number;
  color?: string;
  dataKey?: string;
  payload?: DailyVolumePoint | DriverMetricRow;
}

interface CustomTooltipProps {
  active?: boolean;
  label?: string;
  payload?: CustomTooltipPayloadEntry[];
}

const DailyChartTooltip: React.FC<CustomTooltipProps> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload as DailyVolumePoint | undefined;
  if (!point) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-sm">
      <div className="font-extrabold text-slate-900">
        {point.dateLabel}{' '}
        <span className="font-mono text-[11px] font-medium text-slate-500">({point.dateKey})</span>
      </div>
      <div className="mt-2 space-y-1 border-t border-slate-100 pt-2">
        <div className="flex items-center justify-between gap-6">
          <span className="text-slate-600">Total Ride Volume</span>
          <span className="font-mono font-bold text-slate-900 tabular-nums">
            {point.totalRides}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-slate-600">Completed</span>
          <span className="font-mono font-semibold text-slate-900 tabular-nums">
            {point.completedRides}
          </span>
        </div>
        {point.activeRides > 0 && (
          <div className="flex items-center justify-between gap-6">
            <span className="text-blue-700">Active / Pending</span>
            <span className="font-mono font-semibold text-blue-700 tabular-nums">
              {point.activeRides}
            </span>
          </div>
        )}
        {point.cancelledRides > 0 && (
          <div className="flex items-center justify-between gap-6">
            <span className="text-red-700">Cancelled</span>
            <span className="font-mono font-semibold text-red-700 tabular-nums">
              {point.cancelledRides}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-6 border-t border-slate-100 pt-1">
          <span className="font-semibold text-emerald-700">Average Fare</span>
          <span className="font-mono font-extrabold text-emerald-700 tabular-nums">
            {formatMoney(point.avgFare)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-slate-600">Gross Revenue</span>
          <span className="font-mono font-semibold text-slate-900 tabular-nums">
            {formatMoney(point.totalRevenue)}
          </span>
        </div>
      </div>
    </div>
  );
};

const DriverChartTooltip: React.FC<CustomTooltipProps> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as DriverMetricRow | undefined;
  if (!row) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-sm">
      <div className="font-extrabold text-slate-900">{row.name}</div>
      <div className="font-mono text-[11px] text-slate-500">Plate: {row.licensePlate || '—'}</div>
      <div className="mt-2 space-y-1 border-t border-slate-100 pt-2">
        <div className="flex items-center justify-between gap-6">
          <span className="text-slate-600">Completed Rides</span>
          <span className="font-mono font-bold text-slate-900 tabular-nums">
            {row.completedRides}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-slate-600">Completion Rate</span>
          <span className="font-mono font-semibold text-slate-900 tabular-nums">
            {row.completionRate.toFixed(1)}%
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-slate-600">Average Fare</span>
          <span className="font-mono font-semibold text-blue-700 tabular-nums">
            {formatMoney(row.avgFare)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-emerald-700 font-semibold">Driver Earnings</span>
          <span className="font-mono font-extrabold text-emerald-700 tabular-nums">
            {formatMoney(row.driverEarnings)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-amber-700">Tips (100% Driver)</span>
          <span className="font-mono font-semibold text-amber-700 tabular-nums">
            {formatMoney(row.totalTips)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6 border-t border-slate-100 pt-1">
          <span className="text-slate-600">Driver Rating</span>
          <span className="font-mono font-bold text-slate-900 tabular-nums">
            {row.ratingAvg > 0 ? `${row.ratingAvg.toFixed(2)} / 5.0` : 'Unrated'}
          </span>
        </div>
      </div>
    </div>
  );
};

export const AdminAnalyticsPanel: React.FC<AdminAnalyticsPanelProps> = ({
  rides,
  drivers,
  settlements,
  cancellationLogs,
  businessDate,
}) => {
  const [rideScope, setRideScope] = useState<RideScopeFilter>('all');
  const [driverChartMetric, setDriverChartMetric] = useState<DriverChartMetric>('rides_earnings');
  const [sortKey, setSortKey] = useState<DriverSortKey>('completedRides');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');

  const filteredRides = useMemo(() => {
    return rides.filter((ride) => {
      if (rideScope === 'completed') return ride.status === 'completed';
      if (rideScope === 'card') return ride.paymentMethod === 'card';
      if (rideScope === 'cash') return ride.paymentMethod === 'cash';
      return true;
    });
  }, [rides, rideScope]);

  const dailySeries = useMemo<DailyVolumePoint[]>(() => {
    const map = new Map<
      string,
      {
        totalRides: number;
        completedRides: number;
        activeRides: number;
        cancelledRides: number;
        fareSum: number;
        fareCount: number;
        totalRevenue: number;
      }
    >();

    for (const ride of filteredRides) {
      const dateKey = ride.businessDate || ride.createdAt.slice(0, 10) || businessDate;
      const entry = map.get(dateKey) || {
        totalRides: 0,
        completedRides: 0,
        activeRides: 0,
        cancelledRides: 0,
        fareSum: 0,
        fareCount: 0,
        totalRevenue: 0,
      };

      entry.totalRides += 1;
      const isCancelled =
        ride.status === 'cancelled_rider' || ride.status === 'cancelled_driver';
      const isCompleted = ride.status === 'completed';

      if (isCompleted) {
        entry.completedRides += 1;
      } else if (isCancelled) {
        entry.cancelledRides += 1;
      } else {
        entry.activeRides += 1;
      }

      const netFare = Math.max(0, (ride.totalFare || 0) - (ride.refundAmount || 0));
      if (!isCancelled && ride.totalFare > 0) {
        entry.fareSum += ride.totalFare;
        entry.fareCount += 1;
      }
      if (isCompleted) {
        entry.totalRevenue += netFare;
      } else if (isCancelled && ride.cancelFee > 0) {
        entry.totalRevenue += Math.max(0, ride.cancelFee - (ride.refundAmount || 0));
      }

      map.set(dateKey, entry);
    }

    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dateKey, d]) => ({
        dateKey,
        dateLabel: formatShortDate(dateKey),
        totalRides: d.totalRides,
        completedRides: d.completedRides,
        activeRides: d.activeRides,
        cancelledRides: d.cancelledRides,
        avgFare: d.fareCount > 0 ? Number((d.fareSum / d.fareCount).toFixed(2)) : 0,
        totalRevenue: Number(d.totalRevenue.toFixed(2)),
      }));
  }, [filteredRides, businessDate]);

  const summaryStats = useMemo(() => {
    const totalRides = filteredRides.length;
    const completed = filteredRides.filter((r) => r.status === 'completed');
    const cancelled = filteredRides.filter(
      (r) => r.status === 'cancelled_rider' || r.status === 'cancelled_driver'
    );
    const active = totalRides - completed.length - cancelled.length;

    const pricedRides = filteredRides.filter(
      (r) => r.status !== 'cancelled_rider' && r.status !== 'cancelled_driver' && r.totalFare > 0
    );
    const avgFare =
      pricedRides.length > 0
        ? pricedRides.reduce((sum, r) => sum + r.totalFare, 0) / pricedRides.length
        : 0;
    const avgMiles =
      pricedRides.length > 0
        ? pricedRides.reduce((sum, r) => sum + (r.distanceMiles || 0), 0) / pricedRides.length
        : 0;

    const finalizedCount = completed.length + cancelled.length;
    const completionRate = finalizedCount > 0 ? (completed.length / finalizedCount) * 100 : 0;

    const ratedDrivers = drivers.filter((d) => d.ratingCount > 0 && d.ratingAvg > 0);
    const weightedRatingSum = ratedDrivers.reduce((sum, d) => sum + d.ratingAvg * d.ratingCount, 0);
    const totalRatingsCount = ratedDrivers.reduce((sum, d) => sum + d.ratingCount, 0);
    const fleetRating = totalRatingsCount > 0 ? weightedRatingSum / totalRatingsCount : 0;

    const totalTips = filteredRides.reduce((sum, r) => sum + (r.tipAmount || 0), 0);
    const totalNetRevenue = completed.reduce(
      (sum, r) => sum + Math.max(0, (r.totalFare || 0) - (r.refundAmount || 0)),
      0
    );

    return {
      totalRides,
      completedCount: completed.length,
      activeCount: active,
      cancelledCount: cancelled.length,
      avgFare,
      avgMiles,
      completionRate,
      fleetRating,
      totalRatingsCount,
      totalTips,
      totalNetRevenue,
    };
  }, [filteredRides, drivers]);

  const driverMetrics = useMemo<DriverMetricRow[]>(() => {
    const settlementTotals = new Map<string, number>();
    for (const s of settlements) {
      if (s.status === 'paid' && s.netAmount > 0) {
        settlementTotals.set(s.driverId, (settlementTotals.get(s.driverId) || 0) + s.netAmount);
      }
    }

    const rows: DriverMetricRow[] = drivers.map((driver) => {
      const driverRides = filteredRides.filter((r) => r.driverId === driver.userId);
      const completed = driverRides.filter((r) => r.status === 'completed');
      const cancelled = driverRides.filter(
        (r) => r.status === 'cancelled_rider' || r.status === 'cancelled_driver'
      );

      const finalized = completed.length + cancelled.length;
      const completionRate = finalized > 0 ? (completed.length / finalized) * 100 : 0;

      const totalRevenue = completed.reduce(
        (sum, r) => sum + Math.max(0, (r.totalFare || 0) - (r.refundAmount || 0)),
        0
      );
      const avgFare =
        completed.length > 0
          ? completed.reduce((sum, r) => sum + (r.totalFare || 0), 0) / completed.length
          : 0;
      const driverEarnings =
        completed.reduce((sum, r) => sum + (r.driverShare || 0), 0) +
        cancelled.reduce((sum, r) => sum + (r.cancelDriverShare || 0), 0);
      const totalTips = driverRides.reduce((sum, r) => sum + (r.tipAmount || 0), 0);
      const totalMiles = completed.reduce((sum, r) => sum + (r.distanceMiles || 0), 0);

      const firstToken = driver.name.split(' ')[0] || driver.name;
      const lastInitial = driver.name.split(' ')[1]?.[0];
      const shortName = lastInitial ? `${firstToken} ${lastInitial}.` : firstToken;

      return {
        driverId: driver.userId,
        name: driver.name,
        shortName,
        licensePlate: driver.licensePlate || '—',
        status: driver.status,
        assignedRides: driverRides.length,
        completedRides: completed.length,
        cancelledRides: cancelled.length,
        completionRate: Number(completionRate.toFixed(1)),
        avgFare: Number(avgFare.toFixed(2)),
        totalRevenue: Number(totalRevenue.toFixed(2)),
        driverEarnings: Number(driverEarnings.toFixed(2)),
        totalTips: Number(totalTips.toFixed(2)),
        totalMiles: Number(totalMiles.toFixed(1)),
        ratingAvg: Number((driver.ratingAvg || 0).toFixed(2)),
        ratingCount: driver.ratingCount || 0,
        settledPayouts: Number((settlementTotals.get(driver.userId) || 0).toFixed(2)),
      };
    });

    return rows.sort((a, b) => {
      const diff = a[sortKey] - b[sortKey];
      if (diff !== 0) return sortDir === 'desc' ? -diff : diff;
      return b.driverEarnings - a.driverEarnings;
    });
  }, [drivers, filteredRides, settlements, sortKey, sortDir]);

  const toggleSort = (key: DriverSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const renderSortIcon = (key: DriverSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'desc' ? (
      <ArrowDown className="inline h-3 w-3 ml-1" />
    ) : (
      <ArrowUp className="inline h-3 w-3 ml-1" />
    );
  };

  return (
    <div className="space-y-5">
      {/* Header & Interactive Scope Controls */}
      <div className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-slate-700" />
            <h2 className="text-base font-extrabold tracking-tight text-slate-900">
              Operations Analytics
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Live daily ride volume, average fare trends, and per-driver performance across{' '}
            <span className="font-mono font-semibold text-slate-700 tabular-nums">
              {dailySeries.length}
            </span>{' '}
            recorded business day{dailySeries.length === 1 ? '' : 's'} (current day:{' '}
            <span className="font-mono font-semibold text-slate-700 tabular-nums">
              {businessDate}
            </span>
            ).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100/80 p-1">
          {(
            [
              { id: 'all', label: 'All Rides' },
              { id: 'completed', label: 'Completed' },
              { id: 'card', label: 'Card' },
              { id: 'cash', label: 'Cash' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRideScope(opt.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-bold whitespace-nowrap transition-colors ${
                rideScope === opt.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Single-Elevation KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Total Ride Volume</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {summaryStats.totalRides}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            {summaryStats.completedCount} done · {summaryStats.activeCount} active ·{' '}
            {summaryStats.cancelledCount} cancelled
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Average Fare Price</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-emerald-700 tabular-nums">
            {formatMoney(summaryStats.avgFare)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            Avg {summaryStats.avgMiles.toFixed(1)} mi · Net rev{' '}
            {formatMoney(summaryStats.totalNetRevenue)}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Completion Rate</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {summaryStats.completionRate.toFixed(1)}%
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            {cancellationLogs.length} logged cancel incident
            {cancellationLogs.length === 1 ? '' : 's'}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-xs font-semibold text-slate-500">Fleet Avg Rating</div>
          <div className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {summaryStats.fleetRating > 0 ? `${summaryStats.fleetRating.toFixed(2)} / 5.0` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            {summaryStats.totalRatingsCount} ratings · {formatMoney(summaryStats.totalTips)} driver
            tips
          </div>
        </div>
      </div>

      {/* Chart 1: Daily Ride Volume & Average Fare Price */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">
              Daily Ride Volume &amp; Average Fare Price
            </h3>
            <p className="text-[11px] text-slate-500">
              Bars show daily ride volume by status (left axis); green line tracks daily average
              fare in USD (right axis).
            </p>
          </div>
          <span className="font-mono text-[11px] font-semibold text-slate-500 tabular-nums">
            {filteredRides.length} ride{filteredRides.length === 1 ? '' : 's'} in view
          </span>
        </div>

        <div className="p-5">
          {dailySeries.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <p className="text-sm font-bold text-slate-700">
                No rides match the selected filter yet.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Daily ride volume and average fare trends will populate automatically as rides are
                booked.
              </p>
              {rideScope !== 'all' && (
                <button
                  type="button"
                  onClick={() => setRideScope('all')}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset to All Rides
                </button>
              )}
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={dailySeries}
                  margin={{ top: 10, right: 16, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="dateLabel"
                    tick={{ fill: '#475569', fontSize: 12 }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="volume"
                    allowDecimals={false}
                    tick={{ fill: '#475569', fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                    label={{
                      value: 'Rides',
                      angle: -90,
                      position: 'insideLeft',
                      fill: '#64748B',
                      fontSize: 11,
                    }}
                  />
                  <YAxis
                    yAxisId="fare"
                    orientation="right"
                    tickFormatter={(v: number) => `$${v}`}
                    tick={{ fill: '#15803D', fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                    label={{
                      value: 'Avg Fare ($)',
                      angle: 90,
                      position: 'insideRight',
                      fill: '#15803D',
                      fontSize: 11,
                    }}
                  />
                  <Tooltip content={<DailyChartTooltip />} />
                  <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                  <Bar
                    yAxisId="volume"
                    dataKey="completedRides"
                    name="Completed Rides"
                    stackId="vol"
                    fill="#0F172A"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={44}
                  />
                  <Bar
                    yAxisId="volume"
                    dataKey="activeRides"
                    name="Active / Pending"
                    stackId="vol"
                    fill="#2563EB"
                    maxBarSize={44}
                  />
                  <Bar
                    yAxisId="volume"
                    dataKey="cancelledRides"
                    name="Cancelled"
                    stackId="vol"
                    fill="#DC2626"
                    maxBarSize={44}
                  />
                  <Line
                    yAxisId="fare"
                    type="monotone"
                    dataKey="avgFare"
                    name="Average Fare ($)"
                    stroke="#16A34A"
                    strokeWidth={2.5}
                    dot={{ r: 4, fill: '#16A34A', strokeWidth: 2, stroke: '#FFFFFF' }}
                    activeDot={{ r: 6 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Chart 2: Driver Performance Metrics */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">Driver Performance Metrics</h3>
            <p className="text-[11px] text-slate-500">
              Compare individual driver completed ride counts, earnings, average fare, and 100%
              driver tips.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100/80 p-1">
            <button
              type="button"
              onClick={() => setDriverChartMetric('rides_earnings')}
              className={`rounded-md px-3 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                driverChartMetric === 'rides_earnings'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Rides &amp; Earnings
            </button>
            <button
              type="button"
              onClick={() => setDriverChartMetric('fare_tips')}
              className={`rounded-md px-3 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                driverChartMetric === 'fare_tips'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Avg Fare &amp; Tips
            </button>
          </div>
        </div>

        <div className="p-5">
          {driverMetrics.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No drivers found in the fleet yet.
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={driverMetrics}
                  margin={{ top: 10, right: 16, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="shortName"
                    tick={{ fill: '#475569', fontSize: 12 }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                  />
                  {driverChartMetric === 'rides_earnings' ? (
                    <>
                      <YAxis
                        yAxisId="left"
                        allowDecimals={false}
                        tick={{ fill: '#0F172A', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        tickFormatter={(v: number) => `$${v}`}
                        tick={{ fill: '#15803D', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip content={<DriverChartTooltip />} />
                      <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                      <Bar
                        yAxisId="left"
                        dataKey="completedRides"
                        name="Completed Rides"
                        fill="#0F172A"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={36}
                      />
                      <Bar
                        yAxisId="right"
                        dataKey="driverEarnings"
                        name="Driver Earnings ($)"
                        fill="#16A34A"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={36}
                      />
                    </>
                  ) : (
                    <>
                      <YAxis
                        yAxisId="money"
                        tickFormatter={(v: number) => `$${v}`}
                        tick={{ fill: '#475569', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip content={<DriverChartTooltip />} />
                      <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                      <Bar
                        yAxisId="money"
                        dataKey="avgFare"
                        name="Average Fare ($)"
                        fill="#2563EB"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={36}
                      />
                      <Bar
                        yAxisId="money"
                        dataKey="totalTips"
                        name="Driver Tips ($)"
                        fill="#D97706"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={36}
                      />
                    </>
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* High-Density Driver Performance Breakdown Table */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900">
            Driver Performance Ledger ({driverMetrics.length} driver
            {driverMetrics.length === 1 ? '' : 's'})
          </h3>
          <span className="text-[11px] font-semibold text-slate-500">
            Click any metric column header to sort
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-bold whitespace-nowrap">Driver &amp; Plate</th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('completedRides')}
                    className="hover:text-slate-900"
                  >
                    Completed{renderSortIcon('completedRides')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('completionRate')}
                    className="hover:text-slate-900"
                  >
                    Completion %{renderSortIcon('completionRate')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('avgFare')}
                    className="hover:text-slate-900"
                  >
                    Avg Fare{renderSortIcon('avgFare')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('totalRevenue')}
                    className="hover:text-slate-900"
                  >
                    Gross Revenue{renderSortIcon('totalRevenue')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('driverEarnings')}
                    className="hover:text-slate-900"
                  >
                    Driver Earnings{renderSortIcon('driverEarnings')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('totalTips')}
                    className="hover:text-slate-900"
                  >
                    Tips (100%){renderSortIcon('totalTips')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('ratingAvg')}
                    className="hover:text-slate-900"
                  >
                    Avg Rating{renderSortIcon('ratingAvg')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {driverMetrics.map((row) => (
                <tr key={row.driverId} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <div className="font-bold text-slate-900">{row.name}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {row.licensePlate} · {row.totalMiles.toFixed(1)} mi
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                    {row.completedRides}
                    {row.cancelledRides > 0 && (
                      <span className="ml-1 text-[11px] font-normal text-red-600">
                        ({row.cancelledRides} cxl)
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                    {row.completedRides + row.cancelledRides > 0
                      ? `${row.completionRate.toFixed(1)}%`
                      : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-900 tabular-nums">
                    {row.completedRides > 0 ? formatMoney(row.avgFare) : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-900 tabular-nums">
                    {formatMoney(row.totalRevenue)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-700 tabular-nums">
                    {formatMoney(row.driverEarnings)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-amber-700 tabular-nums">
                    {formatMoney(row.totalTips)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                    {row.ratingAvg > 0
                      ? `${row.ratingAvg.toFixed(2)} (${row.ratingCount})`
                      : 'Unrated'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
