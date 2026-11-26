// lib/actions/daily-email.ts
"use server";

import { db } from "@/lib/db";
import { customers, dailyEmailLog, orderItems, orders, servicePricing } from "@/lib/db/schema";
import { eq, inArray } from "drizzle-orm";
import { startOfDayBiz, endOfDayBiz, formatBiz, isoDayBiz } from "@/lib/utils/business-time";
import { collectedAmount, moneyInByMethod, sumMoneyIn, summarizeRevenue } from "@/lib/utils/revenue";
import { fetchMoneyIn, fetchRevenueRows } from "@/lib/db/queries/revenue.queries";
import { formatUSD } from "@/lib/utils/order-form";
import {
  buildDailyEmailHtml,
  type DayReport, type EarlierPayment, type PlacedOrder,
} from "@/lib/utils/daily-email-html";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface EmailRecipient {
  email: string;
  name?: string;
}

export interface DailySummaryEmailResult {
  success: boolean;
  error?: string;
  recipientCount?: number;
  orderCount?: number;
}

// ─── Email Recipients Config ──────────────────────────────────────────────────
// Priority order:
// 1. EMAIL_RECIPIENTS env var (JSON array)
// 2. EMAIL_TO env var (single address)
// 3. Hardcoded fallback below

const HARDCODED_RECIPIENTS: EmailRecipient[] = [
  { email: "akirolaundry@gmail.com", name: "Akiro Laundry" },
];

function getRecipients(): EmailRecipient[] {
  try {
    const raw = process.env.EMAIL_RECIPIENTS;
    if (raw) return JSON.parse(raw) as EmailRecipient[];
  } catch {
    // ignore parse errors
  }
  const single = process.env.EMAIL_TO;
  if (single) return [{ email: single }];

  // Hardcoded fallback — always receives the daily summary if no env var is set
  return HARDCODED_RECIPIENTS;
}

// ─── Core: build the day's report ─────────────────────────────────────────────

async function buildDayReport(targetDate?: Date): Promise<DayReport> {
  const day   = targetDate ?? new Date();
  const start = startOfDayBiz(day);
  const end   = endOfDayBiz(day);

  // One shared definition of revenue (lib/utils/revenue.ts) — the same payments
  // and maths as the dashboard, so today's "Money In" here equals today's there.
  const rows   = await fetchRevenueRows(start, end);
  const events = await fetchMoneyIn(start, end, rows);
  const placedSummary = summarizeRevenue(rows, start, end).placed;

  const placedRows = rows
    .filter((o) => o.createdAt >= start && o.createdAt <= end)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const placedIds = new Set(placedRows.map((o) => o.id));

  // Payments that arrived today for orders placed on an earlier day (or whose
  // order has since been deleted). Today's own orders show what they received
  // in their card instead.
  const earlierEvents = events.filter((e) => e.orderId == null || !placedIds.has(e.orderId));

  const earlierOrderIds = [...new Set(earlierEvents.map((e) => e.orderId).filter((id): id is number => id != null))];
  const earlierOrders = earlierOrderIds.length === 0 ? [] : await db
    .select({ id: orders.id, customerId: orders.customerId, createdAt: orders.createdAt })
    .from(orders)
    .where(inArray(orders.id, earlierOrderIds));
  const earlierOrderById = new Map(earlierOrders.map((o) => [o.id, o]));

  const customerIds = [...new Set([
    ...placedRows.map((o) => o.customerId),
    ...earlierOrders.map((o) => o.customerId),
  ])];
  const nameById = new Map<number, string>();
  if (customerIds.length > 0) {
    const names = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(inArray(customers.id, customerIds));
    for (const c of names) nameById.set(c.id, c.name);
  }

  const itemsByOrder = new Map<number, { serviceName: string; quantity: string }[]>();
  if (placedRows.length > 0) {
    const allItems = await db
      .select({ item: orderItems, serviceName: servicePricing.name })
      .from(orderItems)
      .leftJoin(servicePricing, eq(orderItems.servicePricingId, servicePricing.id))
      .where(inArray(orderItems.orderId, placedRows.map((o) => o.id)));

    for (const row of allItems) {
      const list = itemsByOrder.get(row.item.orderId) ?? [];
      list.push({
        serviceName: row.serviceName ?? "—",
        quantity: row.item.weightKg
          ? `${row.item.weightKg} kg`
          : row.item.quantity
            ? `${row.item.quantity} pcs`
            : "",
      });
      itemsByOrder.set(row.item.orderId, list);
    }
  }

  const placed: PlacedOrder[] = placedRows.map((o) => ({
    orderNumber:   o.orderNumber,
    customerName:  nameById.get(o.customerId) ?? "Unknown",
    status:        o.status,
    paymentStatus: o.paymentStatus,
    total:         parseFloat(o.totalPrice ?? "0"),
    received:      collectedAmount(o),
    items:         itemsByOrder.get(o.id) ?? [],
  }));

  const earlierPayments: EarlierPayment[] = earlierEvents.map((e) => {
    const order = e.orderId != null ? earlierOrderById.get(e.orderId) : undefined;
    return {
      orderNumber:  e.orderNumber ?? "—",
      customerName: order ? (nameById.get(order.customerId) ?? "Unknown") : "Deleted order",
      placedOn:     order ? formatBiz(order.createdAt, { month: "short", day: "numeric" }) : "—",
      kind:         e.partial ? "dp" : "paid",
      amount:       e.amount,
    };
  });

  return {
    moneyIn: {
      total:    sumMoneyIn(events, start, end),
      payments: events.length,
      byMethod: moneyInByMethod(events, start, end),
    },
    placed: placedSummary,
    orders: placed,
    earlierPayments,
  };
}

// ─── Send via Resend ──────────────────────────────────────────────────────────

async function sendViaResend(params: {
  to: string[];
  subject: string;
  html: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY not set");

  const from = process.env.EMAIL_FROM ?? "Laundry POS <no-reply@yourdomain.com>";

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to: params.to, subject: params.subject, html: params.html }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Resend API error ${res.status}: ${body}`);
  }
}

// ─── Send via SMTP ────────────────────────────────────────────────────────────

async function sendViaSMTP(params: {
  to: string[];
  subject: string;
  html: string;
}): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodemailer = require("nodemailer");

  const transporter = nodemailer.createTransport({
    host:   process.env.SMTP_HOST ?? "smtp.gmail.com",
    port:   parseInt(process.env.SMTP_PORT ?? "587"),
    secure: process.env.SMTP_SECURE === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  await transporter.sendMail({
    from:    process.env.EMAIL_FROM ?? process.env.SMTP_USER,
    to:      params.to.join(", "),
    subject: params.subject,
    html:    params.html,
  });
}

// ─── Dispatcher ───────────────────────────────────────────────────────────────

async function sendEmail(params: { to: string[]; subject: string; html: string }): Promise<void> {
  const provider = process.env.EMAIL_PROVIDER ?? "resend";
  if (provider === "smtp") {
    await sendViaSMTP(params);
  } else {
    await sendViaResend(params);
  }
}

// ─── Public Actions ───────────────────────────────────────────────────────────

/**
 * Send the daily summary for today (or a custom date).
 * Uses customRecipients if provided, otherwise falls back to env vars → hardcoded list.
 */
export async function sendDailySummaryEmail(
  targetDate?: Date,
  customRecipients?: EmailRecipient[],
): Promise<DailySummaryEmailResult> {
  try {
    const recipients = customRecipients && customRecipients.length > 0
      ? customRecipients
      : getRecipients();

    if (recipients.length === 0) {
      return { success: false, error: "No email recipients configured." };
    }

    const day    = targetDate ?? new Date();
    const report = await buildDayReport(day);

    const dateStr = formatBiz(day, {
      weekday: "long", year: "numeric", month: "long", day: "numeric",
    });

    await sendEmail({
      to:      recipients.map((r) => r.email),
      subject: `Daily Order Summary – ${dateStr} (${report.placed.orders} orders · ${formatUSD(report.moneyIn.total)} received)`,
      html:    buildDailyEmailHtml({ date: dateStr, report }),
    });

    return { success: true, recipientCount: recipients.length, orderCount: report.placed.orders };
  } catch (err) {
    console.error("[sendDailySummaryEmail]", err);
    return { success: false, error: err instanceof Error ? err.message : "Unknown error" };
  }
}

/**
 * The cron entry point: send today's summary at most ONCE per business day.
 *
 * The day is claimed by inserting into `daily_email_log` (primary key = day), so
 * a second deployment, a cron retry or a double-fire skips the send. If sending
 * fails the claim is released so a retry can still deliver the email.
 * Manual "Send now" from the settings page deliberately bypasses this guard.
 */
export async function sendScheduledDailySummary(): Promise<
  DailySummaryEmailResult & { skipped?: boolean }
> {
  const today = new Date();
  const day   = isoDayBiz(today);

  let claimed: { day: string }[];
  try {
    claimed = await db
      .insert(dailyEmailLog)
      .values({ day })
      .onConflictDoNothing()
      .returning({ day: dailyEmailLog.day });
  } catch (err) {
    // Table missing (migration 0008 not applied yet) or DB down: fail loudly
    // rather than silently sending unguarded duplicates.
    console.error("[sendScheduledDailySummary] could not claim the day", err);
    return { success: false, error: err instanceof Error ? err.message : "Could not claim the day" };
  }

  if (claimed.length === 0) {
    return { success: true, skipped: true };
  }

  const result = await sendDailySummaryEmail(today);
  if (!result.success) {
    await db.delete(dailyEmailLog).where(eq(dailyEmailLog.day, day)).catch(() => {});
  }
  return result;
}

/**
 * Send a test email using REAL today's data.
 * If no recipients passed, falls back to env vars then hardcoded list —
 * so you don't need to fill in the form on the settings page.
 */
export async function sendTestEmail(
  recipients?: EmailRecipient[],
): Promise<DailySummaryEmailResult> {
  try {
    const targets = recipients && recipients.length > 0
      ? recipients
      : getRecipients();

    if (targets.length === 0) {
      return { success: false, error: "No recipients configured." };
    }

    const today  = new Date();
    const report = await buildDayReport(today);

    const dateStr = formatBiz(today, {
      weekday: "long", year: "numeric", month: "long", day: "numeric",
    });

    await sendEmail({
      to:      targets.map((r) => r.email),
      subject: `[TEST] Daily Order Summary – ${dateStr} (${report.placed.orders} orders · ${formatUSD(report.moneyIn.total)} received)`,
      html:    buildDailyEmailHtml({ date: `[TEST] ${dateStr}`, report }),
    });

    return { success: true, recipientCount: targets.length, orderCount: report.placed.orders };
  } catch (err) {
    console.error("[sendTestEmail]", err);
    return { success: false, error: err instanceof Error ? err.message : "Unknown error" };
  }
}
