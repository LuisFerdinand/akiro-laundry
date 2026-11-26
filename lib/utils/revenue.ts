// lib/utils/revenue.ts
//
// THE revenue definition for the whole app. Every screen, email, export and
// ledger that totals up money from orders goes through the helpers below, so the
// same period always yields the same figure wherever it is shown.
//
// There are two ways to read "revenue", and the dashboard lets you switch:
//
//   MONEY IN    (RevenueBasis "money_in") — money RECEIVED, on the day it arrived.
//               Same idea as the Daily Cash page. Built from MoneyEvents:
//                 • cash payments    → the cash ledger, to the minute, net of change
//                                      (identical to Daily Cash's order income)
//                 • transfer / QRIS  → never touch the ledger, so they come from the
//                                      order itself (see revenueEvent below)
//               A DP counts the day it was received; the balance counts the day it
//               was settled — nothing is counted twice.
//
//   ORDER VALUE (RevenueBasis "order_value") — every order on the day it was PLACED
//               at its full price, paid or not (Daily Cash's "Order date" view).
//
// "Orders" (the count of orders placed) sits next to both.
//
// Order-field helpers (revenueEvent / collectedAmount / outstandingAmount /
// balanceAsOf / summarizeRevenue) work from the order row alone. They date a DP
// by createdAt and a settled order by paidAt, which is the best an order row can
// do — they remain the source for receivables, Buku Besar and the "placed" side
// of summarizeRevenue.

export interface RevenueOrder {
  totalPrice:     string | null;
  paymentStatus:  string;
  amountPaid?:    string | null;
  paymentMethod?: string | null;
  paidAt:         Date | null;
  createdAt:      Date;
}

/** The fields the amount-only helpers need. */
export type PaymentFields = Pick<RevenueOrder, "totalPrice" | "paymentStatus" | "amountPaid">;

const num = (v: string | null | undefined) => {
  const n = parseFloat(v ?? "0");
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Money this order has brought in, and the date it should be booked on. */
export function revenueEvent(o: RevenueOrder): { amount: number; date: Date } | null {
  if (o.paymentStatus === "paid") {
    return { amount: num(o.totalPrice), date: new Date(o.paidAt ?? o.createdAt) };
  }
  if (o.paymentStatus === "partial") {
    const amount = num(o.amountPaid);
    return amount > 0 ? { amount, date: new Date(o.createdAt) } : null;
  }
  return null;
}

/** Money received against this order so far, whatever the date. */
export function collectedAmount(o: PaymentFields): number {
  if (o.paymentStatus === "paid")    return num(o.totalPrice);
  if (o.paymentStatus === "partial") return num(o.amountPaid);
  return 0;
}

/** What the customer still owes on this order (0 once it is paid). */
export function outstandingAmount(o: PaymentFields): number {
  if (o.paymentStatus === "paid") return 0;
  return Math.max(0, round2(num(o.totalPrice) - collectedAmount(o)));
}

/**
 * What the customer owed on this order at the end of `asOf`, replaying the order
 * through the same events revenueEvent() books. Summed over every order this is
 * the "Piutang Usaha" balance on that date.
 */
export function balanceAsOf(o: RevenueOrder, asOf: Date): number {
  if (new Date(o.createdAt) > asOf) return 0;
  const ev        = revenueEvent(o);
  const collected = ev && ev.date <= asOf ? ev.amount : 0;
  return Math.max(0, round2(num(o.totalPrice) - collected));
}

// ─── Summary for a window ─────────────────────────────────────────────────────

export type RevenueMethod = "cash" | "transfer" | "qris" | "other";
const METHOD_ORDER: RevenueMethod[] = ["cash", "transfer", "qris", "other"];

const methodOf = (m: string | null | undefined): RevenueMethod =>
  m === "cash" || m === "transfer" || m === "qris" ? m : "other";

export interface RevenueSummary {
  /** Money received in the window — the figure every page calls "revenue". */
  revenue:  number;
  /** How many receipts that is (orders paid in full + DPs taken). */
  payments: number;
  /** Revenue split by the method of the order's latest payment. */
  byMethod: { method: RevenueMethod; amount: number; count: number }[];
  /** The same orders seen "by order": everything PLACED in the window. */
  placed: {
    orders:      number;
    value:       number;
    /** Received so far against those orders (on any day). */
    collected:   number;
    outstanding: number;
  };
}

export function summarizeRevenue(rows: RevenueOrder[], from: Date, to?: Date): RevenueSummary {
  const inWindow = (d: Date) => d >= from && (!to || d <= to);

  let revenue = 0, payments = 0;
  const methods = new Map<RevenueMethod, { amount: number; count: number }>();
  const placed  = { orders: 0, value: 0, collected: 0, outstanding: 0 };

  for (const o of rows) {
    const ev = revenueEvent(o);
    if (ev && inWindow(ev.date)) {
      revenue += ev.amount;
      payments++;
      const key = methodOf(o.paymentMethod);
      const cur = methods.get(key) ?? { amount: 0, count: 0 };
      cur.amount += ev.amount;
      cur.count++;
      methods.set(key, cur);
    }
    if (inWindow(new Date(o.createdAt))) {
      placed.orders++;
      placed.value       += num(o.totalPrice);
      placed.collected   += collectedAmount(o);
      placed.outstanding += outstandingAmount(o);
    }
  }

  return {
    revenue:  round2(revenue),
    payments,
    byMethod: METHOD_ORDER.filter((m) => methods.has(m)).map((m) => ({
      method: m, amount: round2(methods.get(m)!.amount), count: methods.get(m)!.count,
    })),
    placed: {
      orders:      placed.orders,
      value:       round2(placed.value),
      collected:   round2(placed.collected),
      outstanding: round2(placed.outstanding),
    },
  };
}

// ─── Money in (what the dashboards, employee view, email and marketing show) ──

export type RevenueBasis = "money_in" | "order_value";

export const REVENUE_BASIS_OPTIONS: { value: RevenueBasis; label: string; hint: string }[] = [
  {
    value: "money_in",
    label: "Money in",
    hint:  "Payments counted on the day they were received (DPs included) — like Daily Cash.",
  },
  {
    value: "order_value",
    label: "Order value",
    hint:  "Every order at its full price on the day it was placed, paid or not.",
  },
];

/** One payment received: how much, when, and by which method. */
export interface MoneyEvent {
  date:        Date;
  amount:      number;
  method:      RevenueMethod;
  /** Null when the order was deleted afterwards (its ledger rows stay). */
  orderId:     number | null;
  orderNumber: string | null;
  /** A DP — the order still owed money after this payment. */
  partial:     boolean;
}

const inWindow = (d: Date, from: Date, to?: Date) => d >= from && (!to || d <= to);

/** Money received in [from, to] (to optional = open-ended). */
export function sumMoneyIn(events: MoneyEvent[], from: Date, to?: Date): number {
  let total = 0;
  for (const e of events) if (inWindow(e.date, from, to)) total += e.amount;
  return round2(total);
}

/** Money received in [from, to], split by payment method (empty methods omitted). */
export function moneyInByMethod(
  events: MoneyEvent[], from: Date, to?: Date,
): { method: RevenueMethod; amount: number; count: number }[] {
  const by = new Map<RevenueMethod, { amount: number; count: number }>();
  for (const e of events) {
    if (!inWindow(e.date, from, to)) continue;
    const cur = by.get(e.method) ?? { amount: 0, count: 0 };
    cur.amount += e.amount;
    cur.count++;
    by.set(e.method, cur);
  }
  return METHOD_ORDER.filter((m) => by.has(m)).map((m) => ({
    method: m, amount: round2(by.get(m)!.amount), count: by.get(m)!.count,
  }));
}

/** Full value of the orders placed in [from, to], plus how many there were. */
export function sumOrderValue(
  rows: Pick<RevenueOrder, "totalPrice" | "createdAt">[], from: Date, to?: Date,
): { value: number; orders: number } {
  let value = 0, orders = 0;
  for (const o of rows) {
    if (!inWindow(new Date(o.createdAt), from, to)) continue;
    value += num(o.totalPrice);
    orders++;
  }
  return { value: round2(value), orders };
}

/** The same window, read both ways — what every revenue chart bucket is made of. */
export interface RevenueFigures {
  moneyIn:    number;
  orderValue: number;
  orders:     number;
}

export function revenueFigures(
  events: MoneyEvent[],
  rows: Pick<RevenueOrder, "totalPrice" | "createdAt">[],
  from: Date,
  to?: Date,
): RevenueFigures {
  const placed = sumOrderValue(rows, from, to);
  return { moneyIn: sumMoneyIn(events, from, to), orderValue: placed.value, orders: placed.orders };
}
