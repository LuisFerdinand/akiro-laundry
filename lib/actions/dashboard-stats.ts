// lib/actions/dashboard-stats.ts
"use server";

import { db } from "@/lib/db";
import {
  orders,
  customers,
  orderItems,
  servicePricing,
  cashRegister,
} from "@/lib/db/schema";
import { desc, gte, inArray, sql } from "drizzle-orm";
import {
  startOfDayBiz,
  endOfDayBiz,
  startOfMonthBiz,
  subDaysBiz,
  subMonthsBiz,
  hourBiz,
  formatBiz,
} from "@/lib/utils/business-time";
import {
  collectedAmount, moneyInByMethod, outstandingAmount, revenueFigures, sumMoneyIn,
  type RevenueFigures, type RevenueMethod,
} from "@/lib/utils/revenue";
import { fetchMoneyIn, fetchRevenueRows } from "@/lib/db/queries/revenue.queries";

// ─── Types ────────────────────────────────────────────────────────────────────

// Every bucket carries all three figures (see lib/utils/revenue.ts): money in,
// order value and the order count. The dashboard picks which one to draw.
export interface DailyRevenuePoint   extends RevenueFigures { date:  string }
export interface WeeklyRevenuePoint  extends RevenueFigures { week:  string }
export interface MonthlyRevenuePoint extends RevenueFigures { month: string }

/** Totals for the four windows the stat cards use. */
export interface PeriodTotals {
  today:     number;
  thisWeek:  number;
  thisMonth: number;
  lastMonth: number;
}

export interface MethodTotal { method: RevenueMethod; amount: number; count: number }

export interface BusyHourPoint { hour: number; avgOrders: number; totalOrders: number }

export interface BusyHoursByPeriod {
  month:     BusyHourPoint[];
  sixMonths: BusyHourPoint[];
  allTime:   BusyHourPoint[];
}

export interface PaymentBreakdown {
  paid:        number;
  /** Orders not yet fully paid — "unpaid" + "partial" (DP received). */
  unpaid:      number;
  /** Subset of `unpaid` that has a partial (DP) payment on file. */
  partial:     number;
  /** Money received in the period, DPs included (same figure as "Money in"). */
  received:    number;
  /** Outstanding balance still owed across unpaid + partial orders. */
  unpaidValue: number;
}

export interface FullDashboardStats {
  /** Revenue read both ways — see RevenueBasis in lib/utils/revenue.ts. */
  revenue: {
    moneyIn:    PeriodTotals;
    orderValue: PeriodTotals;
  };
  /** Money in split by payment method, for reconciling with Daily Cash. */
  moneyInByMethod: {
    today:     MethodTotal[];
    thisMonth: MethodTotal[];
  };
  orderCounts: {
    today:     number;
    thisWeek:  number;
    thisMonth: number;
    lastMonth: number;
  };
  /** Every order ever placed, by status. */
  statusBreakdown: {
    pending:    number;
    processing: number;
    done:       number;
    picked_up:  number;
  };
  paymentBreakdown: PaymentBreakdown;
  paymentBreakdownByPeriod: {
    daily:   PaymentBreakdown;
    weekly:  PaymentBreakdown;
    monthly: PaymentBreakdown;
  };
  dailyRevenue:   DailyRevenuePoint[];
  weeklyRevenue:  WeeklyRevenuePoint[];
  monthlyRevenue: MonthlyRevenuePoint[];
  busyHoursByPeriod: BusyHoursByPeriod;
  /** By money received over the last 6 months (DPs included). */
  topCustomers: {
    id:          number;
    name:        string;
    totalSpent:  number;
    totalOrders: number;
  }[];
  /** By lines ordered over the last 6 months; `totalRevenue` is their order value. */
  topServices: {
    id:           number;
    name:         string;
    category:     string;
    totalOrders:  number;
    totalRevenue: number;
  }[];
  cashBalance:          number;
  newCustomersThisMonth: number;
  /** Order value ÷ orders placed this month. */
  avgOrderValue:        number;
  recentOrders: {
    id:            number;
    orderNumber:   string;
    customerName:  string;
    totalPrice:    string;
    paymentStatus: string;
    status:        string;
    createdAt:     Date;
  }[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const startOfDay   = startOfDayBiz;
const startOfMonth = startOfMonthBiz;
const subDays      = subDaysBiz;
const subMonths    = subMonthsBiz;
function fmt(d: Date) {
  return formatBiz(d, { month: "short", day: "numeric" });
}
function fmtMonth(d: Date) {
  return formatBiz(d, { month: "short", year: "2-digit" });
}
function fmtWeek(d: Date) {
  return formatBiz(d, { month: "short", day: "numeric" });
}

// ─── Custom-range revenue / orders trend ─────────────────────────────────────

export type TrendGranularity = "daily" | "weekly" | "monthly";

export interface TrendSeriesPoint extends RevenueFigures { label: string }

/** Bucket caps so the trend line stays legible whatever range is picked. */
const TREND_CAPS: Record<TrendGranularity, number> = { daily: 31, weekly: 26, monthly: 24 };

export async function getRevenueTrendSeries(
  fromISO: string,
  toISO: string,
  granularity: TrendGranularity,
): Promise<TrendSeriesPoint[]> {
  const parse = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  let from = startOfDayBiz(parse(fromISO));
  const to = endOfDayBiz(parse(toISO));
  if (from > to) from = startOfDayBiz(parse(toISO));

  // Build buckets (each as [start, end]) oldest-first, trimmed to the cap.
  const buckets: { label: string; start: Date; end: Date }[] = [];

  const pushDay = (dayStart: Date) => {
    const end = endOfDayBiz(dayStart);
    buckets.push({
      label: formatBiz(dayStart, { month: "short", day: "numeric" }),
      start: dayStart,
      end:   end > to ? to : end,
    });
  };

  if (granularity === "daily") {
    let cursor = startOfDayBiz(from);
    const span = Math.round((endOfDayBiz(to).getTime() - cursor.getTime()) / 86_400_000) + 1;
    if (span > TREND_CAPS.daily) cursor = startOfDayBiz(subDaysBiz(to, TREND_CAPS.daily - 1));
    while (cursor <= to) { pushDay(cursor); cursor = startOfDayBiz(subDaysBiz(cursor, -1)); }
  } else if (granularity === "weekly") {
    // Week windows anchored to `to`, walking backwards.
    const weeks: { start: Date; end: Date }[] = [];
    let weekEnd = endOfDayBiz(to);
    while (weekEnd.getTime() > from.getTime() && weeks.length < TREND_CAPS.weekly) {
      const weekStart = startOfDayBiz(subDaysBiz(weekEnd, 6));
      weeks.unshift({ start: weekStart, end: weekEnd });
      weekEnd = new Date(weekStart.getTime() - 1);
    }
    for (const w of weeks) {
      buckets.push({ label: formatBiz(w.start, { month: "short", day: "numeric" }), start: w.start, end: w.end });
    }
  } else {
    // monthly
    let m = startOfMonthBiz(from);
    const limit = startOfMonthBiz(to);
    const months: Date[] = [];
    while (m <= limit) { months.push(m); m = subMonthsBiz(m, -1); }
    const trimmed = months.slice(-TREND_CAPS.monthly);
    trimmed.forEach((mStart, i) => {
      const next = i < trimmed.length - 1 ? trimmed[i + 1] : subMonthsBiz(mStart, -1);
      const mEnd = new Date(next.getTime() - 1);
      buckets.push({
        label: formatBiz(mStart, { month: "short", year: "2-digit" }),
        start: mStart,
        end:   mEnd > to ? to : mEnd,
      });
    });
  }

  if (buckets.length === 0) return [];

  // Orders placed or paid in the window feed both readings; the money-in events
  // reuse the same rows, so this is two small queries rather than three.
  const windowStart = buckets[0].start;
  const rows   = await fetchRevenueRows(windowStart, to);
  const events = await fetchMoneyIn(windowStart, to, rows);

  return buckets.map((b) => ({ label: b.label, ...revenueFigures(events, rows, b.start, b.end) }));
}

// ─── Main function ────────────────────────────────────────────────────────────

export async function getFullDashboardStats(): Promise<FullDashboardStats> {
  const now         = new Date();
  const todayStart  = startOfDay(now);
  const weekStart   = subDays(todayStart, 6);        // last 7 days incl. today
  const monthStart  = startOfMonth(now);
  const lastMonthS  = subMonths(now, 1);
  const lastMonthE  = new Date(monthStart.getTime() - 1);
  const sixMonthsAgo = subMonths(now, 5);

  // ── 1. Fetch what the stats are built from ──────────────────────────────────
  // • allOrders  — orders placed in the last 6 months (counts, order value, status)
  // • events     — every payment received since then, including payments made now
  //                on older orders (see fetchMoneyIn)
  const [allOrders, events] = await Promise.all([
    db
      .select({
        id:            orders.id,
        customerId:    orders.customerId,
        totalPrice:    orders.totalPrice,
        paymentStatus: orders.paymentStatus,
        amountPaid:    orders.amountPaid,
        status:        orders.status,
        orderNumber:   orders.orderNumber,
        paidAt:        orders.paidAt,
        createdAt:     orders.createdAt,
      })
      .from(orders)
      .where(gte(orders.createdAt, sixMonthsAgo))
      .orderBy(desc(orders.createdAt)),
    fetchMoneyIn(sixMonthsAgo),
  ]);

  // ── 2. Derived slices ────────────────────────────────────────────────────────

  const inRange    = (d: Date, from: Date, to?: Date) => d >= from && (!to || d <= to);
  // Outstanding balance still owed — full price when untouched, remainder when a
  // DP (partial payment) has already been applied (shared with the ledgers).
  const outstanding = outstandingAmount;
  const paidDate  = (o: { paidAt: Date | null; createdAt: Date }) =>
    new Date(o.paidAt ?? o.createdAt);

  const paidOrders   = allOrders.filter((o) => o.paymentStatus === "paid");
  // "Unpaid" bucket = anything not fully paid yet — plain unpaid + partial (DP).
  const unpaidOrders = allOrders.filter((o) => o.paymentStatus !== "paid");

  // Both readings of revenue, plus the order count, for any window — one
  // definition shared with the employee dashboard, cash register, email and
  // marketing (lib/utils/revenue.ts).
  const figures = (from: Date, to?: Date) => revenueFigures(events, allOrders, from, to);
  const moneyIn = (from: Date, to?: Date) => sumMoneyIn(events, from, to);

  // ── 3. Status / payment breakdown ───────────────────────────────────────────

  // Every order ever placed (the 6-month window above would under-count).
  const statusBreakdown = { pending: 0, processing: 0, done: 0, picked_up: 0 };
  const statusRows = await db
    .select({ status: orders.status, n: sql<number>`count(*)::int` })
    .from(orders)
    .groupBy(orders.status);
  for (const r of statusRows) {
    if (r.status in statusBreakdown) {
      (statusBreakdown as Record<string, number>)[r.status] = Number(r.n);
    }
  }

  const paymentBreakdown = {
    paid:        paidOrders.length,
    unpaid:      unpaidOrders.length,
    partial:     unpaidOrders.filter((o) => o.paymentStatus === "partial").length,
    received:    moneyIn(sixMonthsAgo),
    unpaidValue: unpaidOrders.reduce((s, o) => s + outstanding(o), 0),
  };

  // Paid orders are bucketed by paid date, unpaid by createdAt (they have no
  // paidAt yet); money received is whatever actually came in during the window.
  const paymentBreakdownFor = (from: Date, to?: Date): PaymentBreakdown => {
    const paidIn   = paidOrders.filter((o) => inRange(paidDate(o), from, to));
    const unpaidIn = unpaidOrders.filter((o) => inRange(new Date(o.createdAt), from, to));
    return {
      paid:        paidIn.length,
      unpaid:      unpaidIn.length,
      partial:     unpaidIn.filter((o) => o.paymentStatus === "partial").length,
      received:    moneyIn(from, to),
      unpaidValue: unpaidIn.reduce((s, o) => s + outstanding(o), 0),
    };
  };

  const paymentBreakdownByPeriod = {
    daily:   paymentBreakdownFor(todayStart),
    weekly:  paymentBreakdownFor(weekStart),
    monthly: paymentBreakdownFor(monthStart),
  };

  // ── 4. Daily — last 7 days ──────────────────────────────────────────────────

  const dailyRevenue: DailyRevenuePoint[] = Array.from({ length: 7 }, (_, i) => {
    const day = subDays(todayStart, 6 - i);
    return { date: fmt(day), ...figures(day, endOfDayBiz(day)) };
  });

  // ── 4b. Weekly — last 8 weeks ───────────────────────────────────────────────

  const weeklyRevenue: WeeklyRevenuePoint[] = Array.from({ length: 8 }, (_, i) => {
    const weeksAgo = 7 - i;
    const wStart = subDays(todayStart, weeksAgo * 7 + 6);
    const wEnd   = endOfDayBiz(subDays(todayStart, weeksAgo * 7));
    return { week: fmtWeek(wStart), ...figures(wStart, wEnd) };
  });

  // ── 5. Monthly — last 6 months ──────────────────────────────────────────────

  const monthlyRevenue: MonthlyRevenuePoint[] = Array.from({ length: 6 }, (_, i) => {
    const mStart = subMonths(now, 5 - i);
    const mEnd   = i < 5
      ? new Date(subMonths(now, 5 - i - 1).getTime() - 1)
      : now;
    return { month: fmtMonth(mStart), ...figures(mStart, mEnd) };
  });

  // ── 5c. Busy hours — total (and average) orders per hour-of-day, clamped to
  // store hours. Orders logged outside 8AM–8PM (e.g. backdated entries) count
  // against the nearest edge hour rather than being dropped.

  const storeOpenHour  = 8;  // 8 AM — kept in sync with BusyHourChart's default range
  const storeCloseHour = 20; // 8 PM
  const dayMs = 24 * 60 * 60 * 1000;

  const computeBusyHours = (rows: { createdAt: Date }[], daySpan: number): BusyHourPoint[] => {
    const hourCounts = new Map<number, number>();
    for (let h = storeOpenHour; h <= storeCloseHour; h++) hourCounts.set(h, 0);
    for (const o of rows) {
      const rawHour = hourBiz(new Date(o.createdAt));
      const hour = Math.min(storeCloseHour, Math.max(storeOpenHour, rawHour));
      hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
    }
    return Array.from({ length: storeCloseHour - storeOpenHour + 1 }, (_, i) => {
      const hour  = storeOpenHour + i;
      const total = hourCounts.get(hour) ?? 0;
      return { hour, totalOrders: total, avgOrders: Math.round((total / daySpan) * 100) / 100 };
    });
  };

  // Denominator: calendar days spanned by each window, so the average
  // reflects "per day the shop was open" rather than just raw totals.
  const sixMonthDaySpan = Math.max(1, Math.round((now.getTime() - sixMonthsAgo.getTime()) / dayMs));
  const busyHoursSixMonths = computeBusyHours(allOrders, sixMonthDaySpan);

  const pastMonthStart = subDays(todayStart, 29); // rolling 30-day window
  const pastMonthDaySpan = Math.max(1, Math.round((now.getTime() - pastMonthStart.getTime()) / dayMs));
  const busyHoursMonth = computeBusyHours(
    allOrders.filter((o) => inRange(new Date(o.createdAt), pastMonthStart)),
    pastMonthDaySpan,
  );

  // All-time needs its own query since `allOrders` is capped to the last 6 months.
  const allTimeOrderDates = await db
    .select({ createdAt: orders.createdAt })
    .from(orders);
  const earliestOrderDate = allTimeOrderDates.reduce(
    (min, o) => (o.createdAt < min ? o.createdAt : min),
    now,
  );
  const allTimeDaySpan = Math.max(1, Math.round((now.getTime() - earliestOrderDate.getTime()) / dayMs));
  const busyHoursAllTime = computeBusyHours(allTimeOrderDates, allTimeDaySpan);

  const busyHoursByPeriod: BusyHoursByPeriod = {
    month:     busyHoursMonth,
    sixMonths: busyHoursSixMonths,
    allTime:   busyHoursAllTime,
  };

  // ── 6. Top customers (by money received, DPs included) ──────────────────────

  const spendByCustomer = new Map<number, { spent: number; orders: number }>();
  for (const o of allOrders) {
    const received = collectedAmount(o);
    if (received <= 0) continue;
    const cur = spendByCustomer.get(o.customerId) ?? { spent: 0, orders: 0 };
    spendByCustomer.set(o.customerId, {
      spent:  cur.spent + received,
      orders: cur.orders + 1,
    });
  }

  let topCustomers: FullDashboardStats["topCustomers"] = [];
  if (spendByCustomer.size > 0) {
    const topIds = [...spendByCustomer.entries()]
      .sort((a, b) => b[1].spent - a[1].spent)
      .slice(0, 3)
      .map(([id]) => id);

    const custRows = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(inArray(customers.id, topIds));

    topCustomers = topIds
      .map((id) => {
        const c   = custRows.find((r) => r.id === id);
        const s   = spendByCustomer.get(id)!;
        return c
          ? { id, name: c.name, totalSpent: s.spent, totalOrders: s.orders }
          : null;
      })
      .filter(Boolean) as FullDashboardStats["topCustomers"];
  }

  // ── 7. Top services (by order_items count) ───────────────────────────────────

  let topServices: FullDashboardStats["topServices"] = [];
  const orderIds = allOrders.map((o) => o.id);
  if (orderIds.length > 0) {
    const itemRows = await db
      .select({
        servicePricingId: orderItems.servicePricingId,
        subtotal:         orderItems.subtotal,
      })
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds));

    const byService = new Map<number, { count: number; revenue: number }>();
    for (const r of itemRows) {
      const cur = byService.get(r.servicePricingId) ?? { count: 0, revenue: 0 };
      byService.set(r.servicePricingId, {
        count:   cur.count + 1,
        revenue: cur.revenue + parseFloat(r.subtotal ?? "0"),
      });
    }

    const topSvcIds = [...byService.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 3)
      .map(([id]) => id);

    if (topSvcIds.length > 0) {
      const svcRows = await db
        .select({
          id:       servicePricing.id,
          name:     servicePricing.name,
          category: servicePricing.category,
        })
        .from(servicePricing)
        .where(inArray(servicePricing.id, topSvcIds));

      topServices = topSvcIds
        .map((id) => {
          const s = svcRows.find((r) => r.id === id);
          const d = byService.get(id)!;
          return s
            ? { id, name: s.name, category: s.category, totalOrders: d.count, totalRevenue: d.revenue }
            : null;
        })
        .filter(Boolean) as FullDashboardStats["topServices"];
    }
  }

  // ── 8. Cash register balance ──────────────────────────────────────────────────

  const cashRows  = await db.select({ balance: cashRegister.balance }).from(cashRegister).limit(1);
  const cashBalance = cashRows[0] ? parseFloat(cashRows[0].balance) : 0;

  // ── 9. New customers this month ───────────────────────────────────────────────

  const newCustRows = await db
    .select({ id: customers.id })
    .from(customers)
    .where(gte(customers.createdAt, monthStart));
  const newCustomersThisMonth = newCustRows.length;

  // ── 10. Average order value (everything placed this month) ───────────────────

  const monthFigures  = figures(monthStart);
  const avgOrderValue = monthFigures.orders > 0 ? monthFigures.orderValue / monthFigures.orders : 0;

  // ── 11. Recent orders (last 10, with customer name) ───────────────────────────

  const recentRaw = allOrders.slice(0, 10);
  const recentCustIds = [...new Set(recentRaw.map((o) => o.customerId))];

  const custNameMap = new Map<number, string>();
  if (recentCustIds.length > 0) {
    const names = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(inArray(customers.id, recentCustIds));
    for (const c of names) custNameMap.set(c.id, c.name);
  }

  const recentOrders = recentRaw.map((o) => ({
    id:            o.id,
    orderNumber:   o.orderNumber,
    customerName:  custNameMap.get(o.customerId) ?? "Unknown",
    totalPrice:    o.totalPrice,
    paymentStatus: o.paymentStatus,
    status:        o.status,
    createdAt:     o.createdAt,
  }));

  // ── Return ────────────────────────────────────────────────────────────────────

  return {
    revenue: {
      moneyIn: {
        today:     moneyIn(todayStart),
        thisWeek:  moneyIn(weekStart),
        thisMonth: moneyIn(monthStart),
        lastMonth: moneyIn(lastMonthS, lastMonthE),
      },
      orderValue: {
        today:     figures(todayStart).orderValue,
        thisWeek:  figures(weekStart).orderValue,
        thisMonth: monthFigures.orderValue,
        lastMonth: figures(lastMonthS, lastMonthE).orderValue,
      },
    },
    moneyInByMethod: {
      today:     moneyInByMethod(events, todayStart),
      thisMonth: moneyInByMethod(events, monthStart),
    },
    orderCounts: {
      today:     figures(todayStart).orders,
      thisWeek:  figures(weekStart).orders,
      thisMonth: monthFigures.orders,
      lastMonth: figures(lastMonthS, lastMonthE).orders,
    },
    statusBreakdown,
    paymentBreakdown,
    paymentBreakdownByPeriod,
    dailyRevenue,
    weeklyRevenue,
    monthlyRevenue,
    busyHoursByPeriod,
    topCustomers,
    topServices,
    cashBalance,
    newCustomersThisMonth,
    avgOrderValue,
    recentOrders,
  };
}