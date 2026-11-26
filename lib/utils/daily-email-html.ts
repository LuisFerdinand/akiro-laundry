// lib/utils/daily-email-html.ts
//
// The daily summary email's HTML. Pure (no DB, no env) so it can be previewed and
// tested on its own — lib/actions/daily-email.ts feeds it a DayReport.
//
// Built for phones first. The old layout was a 7-column table with a 520px
// minimum width, which mail apps either squashed or made you scroll sideways.
// Now every order is its own stacked card (number + customer + total on top,
// services below, badges + received at the bottom) in an email-safe nested-table
// layout: no horizontal scroll, no reliance on media queries, and the same markup
// reads fine on a desktop client.

import { formatUSD } from "@/lib/utils/order-form";
import type { RevenueMethod, RevenueSummary } from "@/lib/utils/revenue";

// ─── Types ────────────────────────────────────────────────────────────────────

/** An order placed on the day, with what has been received against it so far. */
export interface PlacedOrder {
  orderNumber:   string;
  customerName:  string;
  status:        string;
  paymentStatus: string;
  total:         number;
  received:      number;
  items:         { serviceName: string; quantity: string }[];
}

/** A payment received on the day for an order placed on an earlier day. */
export interface EarlierPayment {
  orderNumber:  string;
  customerName: string;
  placedOn:     string;
  kind:         "paid" | "dp";
  amount:       number;
}

export interface DayReport {
  /** Money received on the day — the same figure as the dashboard's "Money in". */
  moneyIn: {
    total:    number;
    payments: number;
    byMethod: { method: RevenueMethod; amount: number; count: number }[];
  };
  /** Everything placed on the day, read "by order". */
  placed:          RevenueSummary["placed"];
  orders:          PlacedOrder[];
  earlierPayments: EarlierPayment[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const METHOD_LABEL: Record<RevenueMethod, string> = {
  cash: "Cash", transfer: "Transfer", qris: "QRIS", other: "Other",
};

/** Customer names and service names are user input — never drop them in raw. */
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const badge = (label: string, bg: string, color: string) =>
  `<span style="display:inline-block;background:${bg};color:${color};padding:3px 8px;border-radius:5px;font-size:11px;font-weight:700;line-height:1.3;white-space:nowrap;">${label}</span>`;

const STATUS_BADGE: Record<string, [string, string, string]> = {
  pending:    ["#fef3c7", "#92400e", "Pending"],
  processing: ["#dbeafe", "#1e3a5f", "Processing"],
  done:       ["#d1fae5", "#065f46", "Done"],
  picked_up:  ["#f3f4f6", "#374151", "Picked Up"],
};

function statusBadge(status: string) {
  const [bg, color, label] = STATUS_BADGE[status] ?? ["#f3f4f6", "#374151", esc(status)];
  return badge(label, bg, color);
}

function payBadge(status: string) {
  if (status === "paid")    return badge("Paid",        "#d1fae5", "#065f46");
  if (status === "partial") return badge("Partial (DP)", "#fef3c7", "#92400e");
  return                           badge("Unpaid",      "#fee2e2", "#991b1b");
}

/** One stat tile — two sit side by side on every screen width. */
const stat = (label: string, value: string, color: string, edges: { right: boolean; bottom: boolean }) => `
        <td width="50%" valign="top" style="padding:16px 14px;text-align:center;${edges.right ? "border-right:1px solid #eef2f6;" : ""}${edges.bottom ? "border-bottom:1px solid #eef2f6;" : ""}">
          <div style="font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.05em;">${label}</div>
          <div style="margin-top:5px;font-size:22px;line-height:1.2;font-weight:800;color:${color};">${value}</div>
        </td>`;

const sectionTitle = (text: string, count?: number) => `
      <div style="margin:0 0 12px;font-size:13px;font-weight:800;color:#475569;text-transform:uppercase;letter-spacing:.05em;">${text}${count != null ? ` <span style="color:#94a3b8;font-weight:700;">· ${count}</span>` : ""}</div>`;

/** A bordered card; `inner` goes in a padded cell. */
const card = (inner: string) => `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;margin:0 0 10px;border:1px solid #e2e8f0;border-radius:10px;background:#ffffff;">
        <tr><td style="padding:12px 14px;">${inner}</td></tr>
      </table>`;

/** Left block + right-aligned amount, side by side; the left block wraps, the amount never does. */
const splitRow = (left: string, right: string) => `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          <tr>
            <td valign="top" style="padding:0;">${left}</td>
            <td valign="top" align="right" style="padding:0 0 0 12px;white-space:nowrap;">${right}</td>
          </tr>
        </table>`;

const amountBlock = (label: string, value: string, color: string) =>
  `<div style="font-size:10px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.04em;">${label}</div>
   <div style="margin-top:1px;font-size:15px;font-weight:800;color:${color};">${value}</div>`;

// ─── Cards ────────────────────────────────────────────────────────────────────

function orderCard(o: PlacedOrder) {
  const services = o.items.length === 0
    ? ""
    : `<div style="margin-top:8px;font-size:12px;line-height:1.5;color:#64748b;">${
        o.items.map((i) => esc(i.serviceName) + (i.quantity ? ` (${esc(i.quantity)})` : "")).join(", ")
      }</div>`;

  const head = splitRow(
    `<div style="font-family:Menlo,Consolas,monospace;font-size:12px;font-weight:700;color:#1a7fba;">${esc(o.orderNumber)}</div>
     <div style="margin-top:2px;font-size:15px;font-weight:700;line-height:1.3;color:#1e293b;">${esc(o.customerName)}</div>`,
    amountBlock("Total", formatUSD(o.total), "#1e293b"),
  );

  const foot = splitRow(
    `${statusBadge(o.status)}&nbsp;${payBadge(o.paymentStatus)}`,
    amountBlock("Received", formatUSD(o.received), o.received > 0 ? "#16a34a" : "#cbd5e1"),
  );

  return card(`${head}${services}
        <div style="margin-top:10px;padding-top:10px;border-top:1px solid #f1f5f9;">${foot}</div>`);
}

function earlierCard(p: EarlierPayment) {
  const head = splitRow(
    `<div style="font-family:Menlo,Consolas,monospace;font-size:12px;font-weight:700;color:#1a7fba;">${esc(p.orderNumber)}</div>
     <div style="margin-top:2px;font-size:15px;font-weight:700;line-height:1.3;color:#1e293b;">${esc(p.customerName)}</div>`,
    amountBlock("Received", formatUSD(p.amount), "#16a34a"),
  );
  return card(`${head}
        <div style="margin-top:8px;font-size:12px;color:#64748b;">${payBadge(p.kind === "paid" ? "paid" : "partial")}&nbsp; Placed ${esc(p.placedOn)}</div>`);
}

// ─── The email ────────────────────────────────────────────────────────────────

export function buildDailyEmailHtml(params: { date: string; report: DayReport }): string {
  const { date, report } = params;
  const { moneyIn, placed, orders, earlierPayments } = report;

  const methodLine = moneyIn.byMethod.length === 0
    ? "No payments received today."
    : moneyIn.byMethod
        .map((m) => `${METHOD_LABEL[m.method]} <b style="color:#1e293b;">${formatUSD(m.amount)}</b>`)
        .join(" &nbsp;·&nbsp; ");

  const orderSection = orders.length === 0
    ? `<p style="margin:0;padding:24px 0;text-align:center;font-size:14px;color:#94a3b8;">No orders today.</p>`
    : orders.map(orderCard).join("");

  const earlierSection = earlierPayments.length === 0 ? "" : `
    <tr><td style="padding:4px 18px 8px;">
      ${sectionTitle("Payments On Earlier Orders", earlierPayments.length)}
      ${earlierPayments.map(earlierCard).join("")}
    </td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>Daily Order Summary</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:${FONT};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f1f5f9;">
<tr><td align="center" style="padding:16px 8px;">
  <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="border-collapse:separate;width:100%;max-width:640px;background:#ffffff;border-radius:12px;overflow:hidden;">

    <!-- Header -->
    <tr><td bgcolor="#1a7fba" style="background-color:#1a7fba;background-image:linear-gradient(135deg,#1a7fba,#2496d6);padding:22px 20px;">
      <div style="font-size:19px;font-weight:800;line-height:1.3;color:#ffffff;">📋 Daily Order Summary</div>
      <div style="margin-top:4px;font-size:14px;color:#dbeefa;">${esc(date)}</div>
    </td></tr>

    <!-- Stats: two per row, on every screen -->
    <tr><td style="padding:0;border-bottom:1px solid #eef2f6;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        <tr>${stat("Money In", formatUSD(moneyIn.total), "#16a34a", { right: true, bottom: true })}${stat("Orders Placed", String(placed.orders), "#1e293b", { right: false, bottom: true })}
        </tr>
        <tr>${stat("Order Value", formatUSD(placed.value), "#1a7fba", { right: true, bottom: false })}${stat("Still Owed", formatUSD(placed.outstanding), "#dc2626", { right: false, bottom: false })}
        </tr>
      </table>
    </td></tr>

    <!-- How to read the numbers -->
    <tr><td style="padding:12px 20px;background:#f8fafc;border-bottom:1px solid #eef2f6;font-size:12px;line-height:1.65;color:#64748b;">
      <b style="color:#475569;">Money In</b> is what was received today (${moneyIn.payments} payment${moneyIn.payments === 1 ? "" : "s"}, DPs and balances on earlier orders included) — the same figure as the dashboard.
      <b style="color:#475569;">Order Value</b> is everything placed today, and <b style="color:#475569;">Still Owed</b> is what is unpaid on those orders.
      <div style="margin-top:6px;">Received by method: ${methodLine}</div>
    </td></tr>

    <!-- Orders placed today -->
    <tr><td style="padding:20px 18px 8px;">
      ${sectionTitle("Orders Placed Today", orders.length)}
      ${orderSection}
    </td></tr>
${earlierSection}
    <!-- Footer -->
    <tr><td style="padding:14px 20px;text-align:center;background:#f8fafc;border-top:1px solid #eef2f6;font-size:12px;color:#94a3b8;">
      This is an automated daily summary from your Laundry POS system.
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`;
}
