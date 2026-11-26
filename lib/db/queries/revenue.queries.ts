// lib/db/queries/revenue.queries.ts
//
// The queries that feed lib/utils/revenue.ts. Pages, emails and ledgers fetch
// their rows here instead of hand-rolling their own order selects.

import { db } from "@/lib/db";
import { cashRegisterTransactions, orders } from "@/lib/db/schema";
import { and, asc, gte, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import {
  collectedAmount, revenueEvent, round2,
  type MoneyEvent, type RevenueMethod, type RevenueOrder,
} from "@/lib/utils/revenue";
import { netChangeOut } from "@/lib/utils/cash-netting";

export interface RevenueRow extends RevenueOrder {
  id:          number;
  orderNumber: string;
  customerId:  number;
  status:      string;
}

/**
 * Orders placed OR paid inside [from, to] (to optional = open-ended). A partial
 * order's DP is dated by createdAt, a settled one by paidAt, so both columns are
 * matched; revenueEvent()/summarizeRevenue() then decide what counts where.
 */
export async function fetchRevenueRows(from: Date, to?: Date): Promise<RevenueRow[]> {
  const inRange = (col: typeof orders.createdAt | typeof orders.paidAt) =>
    to ? and(gte(col, from), lte(col, to)) : gte(col, from);

  const rows = await db
    .select({
      id:            orders.id,
      orderNumber:   orders.orderNumber,
      customerId:    orders.customerId,
      status:        orders.status,
      totalPrice:    orders.totalPrice,
      paymentStatus: orders.paymentStatus,
      paymentMethod: orders.paymentMethod,
      amountPaid:    orders.amountPaid,
      paidAt:        orders.paidAt,
      createdAt:     orders.createdAt,
    })
    .from(orders)
    .where(or(inRange(orders.createdAt), inRange(orders.paidAt)));

  return rows;
}

const methodOf = (m: string | null | undefined): RevenueMethod =>
  m === "cash" || m === "transfer" || m === "qris" ? m : "other";

/**
 * Every payment received in [from, to] (to optional = open-ended), oldest first.
 *
 * Cash is read from the cash ledger — each payment_in at the minute it was taken,
 * net of the change handed back — which is exactly what the Daily Cash page adds
 * up, deleted orders included. The ledger only ever sees cash, so whatever an
 * order has collected beyond its ledger payments (a transfer or QRIS payment, or
 * a cash order that predates the ledger) is added from the order itself, dated by
 * revenueEvent(). A payment is therefore counted once, on the day it arrived.
 *
 * Pass `rows` (from fetchRevenueRows with the same window) to skip refetching.
 */
export async function fetchMoneyIn(
  from: Date,
  to?: Date,
  rows?: RevenueRow[],
): Promise<MoneyEvent[]> {
  const inLedgerWindow = to
    ? and(gte(cashRegisterTransactions.createdAt, from), lte(cashRegisterTransactions.createdAt, to))
    : gte(cashRegisterTransactions.createdAt, from);

  const [ledger, orderRows] = await Promise.all([
    db
      .select({
        id:           cashRegisterTransactions.id,
        type:         cashRegisterTransactions.type,
        orderId:      cashRegisterTransactions.orderId,
        description:  cashRegisterTransactions.description,
        amount:       cashRegisterTransactions.amount,
        balanceAfter: cashRegisterTransactions.balanceAfter,
        createdAt:    cashRegisterTransactions.createdAt,
      })
      .from(cashRegisterTransactions)
      .where(and(inArray(cashRegisterTransactions.type, ["payment_in", "change_out"]), inLedgerWindow))
      .orderBy(asc(cashRegisterTransactions.createdAt), asc(cashRegisterTransactions.id)),
    rows ?? fetchRevenueRows(from, to),
  ]);

  const events: MoneyEvent[] = [];

  // ── Cash: the ledger, net of change ──
  for (const t of netChangeOut(ledger)) {
    if (t.type !== "payment_in") continue;
    const amount = parseFloat(t.amount);
    if (!(amount > 0)) continue;
    events.push({
      date:        t.createdAt,
      amount,
      method:      "cash",
      orderId:     t.orderId,
      orderNumber: t.description.match(/for order (\S+)/)?.[1] ?? null,
      partial:     t.description.startsWith("Partial payment"),
    });
  }

  // ── Everything the ledger did not see (transfer / QRIS / pre-ledger cash) ──
  // What each order has already had booked in the ledger, over all time.
  const ledgerTotals = orderRows.length === 0 ? [] : await db
    .select({
      orderId: cashRegisterTransactions.orderId,
      type:    cashRegisterTransactions.type,
      total:   sql<string>`sum(${cashRegisterTransactions.amount})`,
    })
    .from(cashRegisterTransactions)
    .where(and(
      inArray(cashRegisterTransactions.type, ["payment_in", "change_out"]),
      isNotNull(cashRegisterTransactions.orderId),
    ))
    .groupBy(cashRegisterTransactions.orderId, cashRegisterTransactions.type);

  const ledgerNet = new Map<number, number>();
  for (const r of ledgerTotals) {
    const sign = r.type === "payment_in" ? 1 : -1;
    ledgerNet.set(r.orderId!, (ledgerNet.get(r.orderId!) ?? 0) + sign * parseFloat(r.total));
  }

  for (const o of orderRows) {
    const ev = revenueEvent(o);
    if (!ev || ev.date < from || (to && ev.date > to)) continue;
    const residual = round2(collectedAmount(o) - (ledgerNet.get(o.id) ?? 0));
    if (residual <= 0) continue; // fully covered by the ledger (or over-covered)
    events.push({
      date:        ev.date,
      amount:      residual,
      method:      methodOf(o.paymentMethod),
      orderId:     o.id,
      orderNumber: o.orderNumber,
      partial:     o.paymentStatus === "partial",
    });
  }

  return events.sort((a, b) => a.date.getTime() - b.date.getTime());
}
