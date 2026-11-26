// lib/utils/cash-netting.ts
//
// A cash sale books two ledger rows: `payment_in` for the full amount the
// customer handed over and `change_out` for the change returned. Everything that
// reports money received — Daily Cash, Buku Kecil/Besar and the dashboard's
// "money in" — nets the pair back down to the real payment through this one
// function, so they can never disagree about how much a cash sale was worth.

export interface NettableTx {
  id:           number;
  type:         string;
  orderId:      number | null;
  description:  string;
  amount:       string;
  balanceAfter: string;
  /** Change subtracted from this payment_in by netChangeOut(), if any. */
  changeNetted?: number;
}

/**
 * Deleting an order detaches its ledger rows (orderId → null), so rows are paired
 * by order id when present and otherwise by the order number in the description.
 */
export function orderKey(t: Pick<NettableTx, "orderId" | "description">): string | null {
  if (t.orderId != null) return `id:${t.orderId}`;
  const no = t.description.match(/for order (\S+)/)?.[1];
  return no ? `no:${no}` : null;
}

/**
 * Drops each `change_out` row and subtracts its amount from the sibling
 * `payment_in` that precedes it, both from the amount and from the running
 * balance. Expects the rows oldest first.
 *
 * An order paid in instalments (DP, then the balance) has several `payment_in`
 * rows but only the one that overpaid has a `change_out`. Each `change_out` is
 * written right after the `payment_in` it belongs to, so it is paired with the
 * closest preceding `payment_in` of the same order — NOT every payment of that
 * order. (Matching by orderId alone subtracted the final payment's change from
 * the DP row as well, making part of the DP vanish from the books.)
 *
 * Legacy rows still work: an order with a lone `payment_in` (already equal to the
 * revenue, no `change_out`) is left untouched. A `change_out` whose `payment_in`
 * falls outside the fetched period stays as a real "Change Given" outflow.
 */
export function netChangeOut<T extends NettableTx>(txs: T[]): T[] {
  const lastPaymentByOrder = new Map<string, number>(); // order key → payment_in tx id
  const changeByPayment    = new Map<number, number>(); // payment_in tx id → change
  const absorbed           = new Set<number>();         // change_out tx ids netted away

  for (const t of txs) {
    const key = orderKey(t);
    if (key == null) continue;
    if (t.type === "payment_in") {
      lastPaymentByOrder.set(key, t.id);
    } else if (t.type === "change_out") {
      const payId = lastPaymentByOrder.get(key);
      if (payId == null) continue;
      changeByPayment.set(payId, (changeByPayment.get(payId) ?? 0) + parseFloat(t.amount));
      absorbed.add(t.id);
    }
  }
  if (absorbed.size === 0) return txs;

  return txs
    .filter((t) => !absorbed.has(t.id))
    .map((t) => {
      const chg = t.type === "payment_in" ? changeByPayment.get(t.id) : undefined;
      if (!chg) return t;
      return {
        ...t,
        amount:       (parseFloat(t.amount) - chg).toFixed(2),
        balanceAfter: (parseFloat(t.balanceAfter) - chg).toFixed(2),
        changeNetted: chg,
      };
    });
}
