/* eslint-disable react-hooks/immutability */
// components/admin/DashboardClient.tsx
"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import type { DateRange } from "react-day-picker";
import { useMeasuredWidth } from "@/lib/hooks/use-measured-width";
import {
  ArrowUpRight, TrendingUp, TrendingDown, ShoppingBag, Users,
  Wallet, Clock, Waves, PackageCheck,
  CreditCard, AlertCircle, Star, Crown, Flame,
  Instagram, Music2, Facebook, UserPlus, Activity, ExternalLink,
} from "lucide-react";
import { formatUSD, ORDER_STATUS_LABELS } from "@/lib/utils/order-form";
import type {
  FullDashboardStats,
  DailyRevenuePoint,
  MonthlyRevenuePoint,
  TrendGranularity,
  TrendSeriesPoint,
} from "@/lib/actions/dashboard-stats";
import { getRevenueTrendSeries } from "@/lib/actions/dashboard-stats";
import {
  REVENUE_BASIS_OPTIONS,
  type RevenueBasis, type RevenueFigures, type RevenueMethod,
} from "@/lib/utils/revenue";
import { BusyHourChart } from "@/components/admin/BusyHourChart";
import { SegmentedControl } from "@/components/admin/SegmentedControl";
import { DateRangePicker } from "@/components/admin/DateRangePicker";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Props {
  stats:  FullDashboardStats;
  social: { tiktokHandle: string; instagramHandle: string; facebookHandle: string };
}

// ─── Bar Charts ───────────────────────────────────────────────────────────────

/** Which of a bucket's three figures a chart draws. */
type ChartKey = keyof RevenueFigures;

const fmtMetric = (key: ChartKey, v: number) => (key === "orders" ? `${v} orders` : formatUSD(v));

const METHOD_LABEL: Record<RevenueMethod, string> = {
  cash: "Cash", transfer: "Transfer", qris: "QRIS", other: "Other",
};

function Bars<T extends RevenueFigures>({
  data, labelOf, valueKey, color, height,
}: {
  data:     T[];
  labelOf:  (d: T) => string;
  valueKey: ChartKey;
  color:    string;
  height:   number;
}) {
  const max     = Math.max(...data.map((d) => d[valueKey]), 1);
  const lastIdx = data.length - 1;

  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: "5px", height }}>
      {data.map((d, i) => {
        const val    = d[valueKey];
        const pct    = (val / max) * 100;
        const isLast = i === lastIdx;
        return (
          <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", height: "100%" }}>
            <div style={{ flex: 1, width: "100%", display: "flex", alignItems: "flex-end" }}>
              <div
                title={`${labelOf(d)}: ${fmtMetric(valueKey, val)}${valueKey === "orders" ? "" : ` · ${d.orders} orders`}`}
                style={{
                  width: "100%", minHeight: "3px",
                  height: `${Math.max(pct, 3)}%`,
                  borderRadius: "4px 4px 0 0",
                  background: isLast ? color : `${color}66`,
                  boxShadow: isLast ? `0 2px 8px ${color}44` : "none",
                  cursor: "default",
                }}
              />
            </div>
            <span style={{ fontSize: "9px", fontWeight: 600, color: isLast ? "#475569" : "#94a3b8", whiteSpace: "nowrap" }}>
              {labelOf(d)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function DailyBarChart({
  data, valueKey, color, height = 110,
}: { data: DailyRevenuePoint[]; valueKey: ChartKey; color: string; height?: number }) {
  return <Bars data={data} labelOf={(d) => d.date} valueKey={valueKey} color={color} height={height} />;
}

function MonthlyBarChart({
  data, valueKey, color, height = 110,
}: { data: MonthlyRevenuePoint[]; valueKey: ChartKey; color: string; height?: number }) {
  return <Bars data={data} labelOf={(d) => d.month} valueKey={valueKey} color={color} height={height} />;
}

/** "Cash $12.00 · QRIS $4.00" — what a money-in total is made of. */
function MethodLine({ label, methods }: { label: string; methods: { method: RevenueMethod; amount: number }[] }) {
  return (
    <p style={{ marginTop: "10px", fontSize: "10.5px", color: "#94a3b8", lineHeight: 1.5 }}>
      {label}:{" "}
      {methods.length === 0
        ? "nothing received yet"
        : methods.map((m, i) => (
            <span key={m.method}>
              {i > 0 && " · "}{METHOD_LABEL[m.method]}{" "}
              <b style={{ color: "#475569" }}>{formatUSD(m.amount)}</b>
            </span>
          ))}
    </p>
  );
}

// ─── Trend chart (revenue / orders · daily / weekly / monthly) ────────────────

interface TrendPoint { label: string; revenue: number; orders: number }

function niceTrendMax(n: number): number {
  if (n <= 1) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(n)));
  const r = n / mag;
  const nice = r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10;
  return nice * mag;
}

function TrendChart({
  data, metric, color, revenueLabel,
}: { data: TrendPoint[]; metric: "revenue" | "orders"; color: string; revenueLabel: string }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [wrapRef, W] = useMeasuredWidth(720);

  const H = 248;
  const padTop = 18, padBottom = 30, padLeft = 52, padRight = 18;
  const innerW = Math.max(W - padLeft - padRight, 10);
  const innerH = H - padTop - padBottom;

  const values  = data.map((d) => d[metric]);
  const rawMax  = Math.max(...values, 0);
  const axisMax = niceTrendMax(rawMax);
  const avg     = values.reduce((s, v) => s + v, 0) / (values.length || 1);
  const fmtVal  = (v: number) =>
    metric === "revenue"
      ? v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `$${Math.round(v)}`
      : `${Math.round(v)}`;

  const step = data.length > 1 ? innerW / (data.length - 1) : 0;
  const xAt  = (i: number) => (data.length > 1 ? padLeft + i * step : padLeft + innerW / 2);
  const yAt  = (v: number) => padTop + innerH - (v / axisMax) * innerH;

  const points = data.map((d, i) => ({
    x: xAt(i), y: yAt(d[metric]),
    label: d.label, revenue: d.revenue, orders: d.orders,
  }));

  // smooth cubic-bezier curve through the points
  const linePath = points.reduce((acc, p, i, arr) => {
    if (i === 0) return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    const prev = arr[i - 1];
    const midX = ((prev.x + p.x) / 2).toFixed(1);
    return `${acc} C ${midX} ${prev.y.toFixed(1)}, ${midX} ${p.y.toFixed(1)}, ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  }, "");
  const baseY = padTop + innerH;
  const areaPath = points.length
    ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baseY} L ${points[0].x.toFixed(1)} ${baseY} Z`
    : "";

  const avgY    = yAt(avg);
  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const last    = points[points.length - 1];
  const gradId  = `trendFill-${metric}`;
  const yTicks  = [0, 0.25, 0.5, 0.75, 1].map((f) => f * axisMax);

  // Thin x labels so they never collide / wrap.
  const maxLabels = Math.max(2, Math.floor(innerW / 68));
  const labelStride = Math.ceil(data.length / maxLabels);

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    let nearest = 0, nd = Infinity;
    points.forEach((p, i) => { const d = Math.abs(p.x - relX); if (d < nd) { nd = d; nearest = i; } });
    setHoverIdx(nearest);
  };

  return (
    <div ref={wrapRef} style={{ position: "relative", width: "100%" }}>
      <svg
        width={W} height={H}
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverIdx(null)}
        style={{ display: "block", cursor: "crosshair" }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* horizontal grid + y-axis value labels */}
        {yTicks.map((v, i) => {
          const y = yAt(v);
          return (
            <g key={i}>
              <line x1={padLeft} y1={y} x2={W - padRight} y2={y} stroke="#eef2f6" strokeWidth="1" />
              <text x={padLeft - 10} y={y + 3.5} textAnchor="end" fontSize="10.5" fontWeight="600" fill="#94a3b8">
                {fmtVal(v)}
              </text>
            </g>
          );
        })}

        {/* average reference line */}
        {avg > 0 && (
          <>
            <line x1={padLeft} y1={avgY} x2={W - padRight} y2={avgY} stroke="#cbd5e1" strokeWidth="1.3" strokeDasharray="4 4" />
            <text x={W - padRight} y={avgY - 6} textAnchor="end" fontSize="10.5" fontWeight="700" fill="#94a3b8">
              avg {metric === "revenue" ? formatUSD(avg) : Math.round(avg)}
            </text>
          </>
        )}

        {/* area + line */}
        {areaPath && <path d={areaPath} fill={`url(#${gradId})`} stroke="none" />}
        {linePath && <path d={linePath} fill="none" stroke={color} strokeWidth="2.75" strokeLinecap="round" strokeLinejoin="round" />}

        {/* hover guide */}
        {hovered && (
          <line x1={hovered.x} y1={padTop} x2={hovered.x} y2={baseY} stroke={color} strokeWidth="1" strokeDasharray="3 3" opacity="0.4" />
        )}

        {/* live pulse on latest point */}
        {last && (
          <circle cx={last.x} cy={last.y} r="7" fill={color} opacity="0.28">
            <animate attributeName="r" values="5;12;5" dur="2.4s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.3;0;0.3" dur="2.4s" repeatCount="indefinite" />
          </circle>
        )}

        {/* points */}
        {points.map((p, i) => {
          const emphasised = hoverIdx === i || i === points.length - 1;
          return (
            <circle
              key={i} cx={p.x} cy={p.y}
              r={hoverIdx === i ? 5.5 : emphasised ? 4 : 3}
              fill={emphasised ? color : "white"}
              stroke={color} strokeWidth="2.25"
              style={{ transition: "r 0.12s ease" }}
            />
          );
        })}

        {/* x-axis labels (thinned) */}
        {points.map((p, i) => {
          if (i % labelStride !== 0 && i !== points.length - 1) return null;
          const anchor = i === 0 ? "start" : i === points.length - 1 ? "end" : "middle";
          return (
            <text
              key={i} x={p.x} y={H - 9}
              textAnchor={anchor as "start" | "middle" | "end"}
              fontSize="10.5" fontWeight="600"
              fill={hoverIdx === i ? "#334155" : "#94a3b8"}
            >
              {p.label}
            </text>
          );
        })}
      </svg>

      {hovered && (
        <div
          style={{
            position: "absolute",
            left: `${Math.min(Math.max(hovered.x, 70), W - 70)}px`,
            top: `${Math.max(hovered.y - 14, 4)}px`,
            transform: "translate(-50%, -100%)",
            background: "#0f172a",
            color: "white",
            borderRadius: "10px",
            padding: "8px 12px",
            fontSize: "11.5px",
            lineHeight: 1.55,
            whiteSpace: "nowrap",
            pointerEvents: "none",
            boxShadow: "0 10px 24px rgba(15,23,42,0.28)",
            zIndex: 5,
          }}
        >
          <div style={{ fontWeight: 800, marginBottom: "3px" }}>{hovered.label}</div>
          <div style={{ color: "#cbd5e1" }}>{revenueLabel} <span style={{ color: "white", fontWeight: 700 }}>{formatUSD(hovered.revenue)}</span></div>
          <div style={{ color: "#cbd5e1" }}>Orders <span style={{ color: "white", fontWeight: 700 }}>{hovered.orders}</span></div>
        </div>
      )}
    </div>
  );
}

// ─── Sparkline ────────────────────────────────────────────────────────────────

function Sparkline({ values, color }: { values: number[]; color: string }) {
  const max  = Math.max(...values, 1);
  const W    = 80;
  const H    = 28;
  const step = values.length > 1 ? W / (values.length - 1) : W;

  const pts = values.map((v, i) => {
    const x = i * step;
    const y = H - (v / max) * (H - 4) - 2;
    return `${x},${y}`;
  }).join(" ");

  const fillPts = `0,${H} ${pts} ${W},${H}`;
  const lastX   = (values.length - 1) * step;
  const lastY   = H - (values[values.length - 1] / max) * (H - 4) - 2;

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ overflow: "visible" }}>
      <polygon points={fillPts} fill={`${color}22`} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={lastX} cy={lastY} r="3" fill={color} />
    </svg>
  );
}

// ─── Donut chart ──────────────────────────────────────────────────────────────

function DonutChart({ segments }: { segments: { value: number; color: string; label: string }[] }) {
  const total  = segments.reduce((s, seg) => s + seg.value, 0) || 1;
  const R = 38; const cx = 48; const cy = 48; const stroke = 12;
  let offset   = -90;

  const arcs = segments.map((seg) => {
    const deg    = (seg.value / total) * 360;
    const rad    = (offset * Math.PI) / 180;
    const endRad = ((offset + deg) * Math.PI) / 180;
    const x1 = cx + R * Math.cos(rad);   const y1 = cy + R * Math.sin(rad);
    const x2 = cx + R * Math.cos(endRad); const y2 = cy + R * Math.sin(endRad);
    const path = `M ${x1} ${y1} A ${R} ${R} 0 ${deg > 180 ? 1 : 0} 1 ${x2} ${y2}`;
    offset += deg;
    return { ...seg, path };
  });

  return (
    <svg width={96} height={96} viewBox="0 0 96 96">
      <circle cx={cx} cy={cy} r={R} fill="none" stroke="#f1f5f9" strokeWidth={stroke} />
      {arcs.map((arc, i) =>
        arc.value > 0 ? (
          <path key={i} d={arc.path} fill="none" stroke={arc.color} strokeWidth={stroke} strokeLinecap="butt" />
        ) : null
      )}
      <text x={cx} y={cy - 5} textAnchor="middle" fontSize="11" fontWeight="800" fill="#0f172a">{total}</text>
      <text x={cx} y={cy + 8}  textAnchor="middle" fontSize="7.5"            fill="#94a3b8">orders</text>
    </svg>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function Card({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ background: "white", borderRadius: "14px", border: "1.5px solid #e2e8f0", boxShadow: "0 1px 6px rgba(0,0,0,0.04)", padding: "18px 20px", ...style }}>
      {children}
    </div>
  );
}

function SectionHeader({ title, sub, href }: { title: string; sub?: string; href?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
      <div>
        <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "14px", color: "#0f172a" }}>{title}</p>
        {sub && <p style={{ fontSize: "10px", color: "#94a3b8", marginTop: "1px" }}>{sub}</p>}
      </div>
      {href && (
        <Link href={href} style={{ fontSize: "11px", fontWeight: 700, color: "#1a7fba", textDecoration: "none", background: "#edf7fd", padding: "4px 12px", borderRadius: "999px", border: "1px solid #b6def5", display: "flex", alignItems: "center", gap: "4px" }}>
          View all <ArrowUpRight size={10} />
        </Link>
      )}
    </div>
  );
}

function StatCard({
  label, value, sub, icon: Icon, color, bg, border, sparkValues, trend,
}: {
  label: string; value: string; sub: string;
  icon: React.ElementType; color: string; bg: string; border: string;
  sparkValues?: number[]; trend?: number;
}) {
  const trendUp = (trend ?? 0) >= 0;
  return (
    <div style={{ background: "white", borderRadius: "14px", border: "1.5px solid #e2e8f0", padding: "18px 20px", boxShadow: "0 1px 6px rgba(0,0,0,0.04)", display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ width: 38, height: 38, borderRadius: "10px", background: bg, border: `1.5px solid ${border}`, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Icon size={17} style={{ color }} />
        </div>
        {sparkValues && <Sparkline values={sparkValues} color={color} />}
      </div>
      <div>
        <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "22px", color: "#0f172a", letterSpacing: "-0.02em", lineHeight: 1 }}>{value}</p>
        <p style={{ fontSize: "12px", fontWeight: 700, color: "#334155", marginTop: "4px" }}>{label}</p>
        <p style={{ fontSize: "10px", color: "#94a3b8", marginTop: "2px" }}>{sub}</p>
      </div>
      {trend !== undefined && (
        <span style={{ fontSize: "10px", fontWeight: 700, color: trendUp ? "#16a34a" : "#dc2626" }}>
          {trendUp ? "▲" : "▼"} {Math.abs(trend).toFixed(0)}% vs last month
        </span>
      )}
    </div>
  );
}

// ─── Social profile card ──────────────────────────────────────────────────────

function SocialProfileCard({
  platform, handle, profileUrl, color, gradientFrom, gradientTo, Icon, description,
}: {
  platform:     string;
  handle:       string;
  profileUrl:   string;
  color:        string;
  gradientFrom: string;
  gradientTo:   string;
  Icon:         React.ElementType;
  description:  string;
}) {
  return (
    <a
      href={profileUrl}
      target="_blank"
      rel="noopener noreferrer"
      style={{ textDecoration: "none", display: "block" }}
    >
      <div style={{
        borderRadius: "14px", overflow: "hidden",
        border: `1.5px solid ${color}33`,
        boxShadow: `0 4px 20px ${color}14`,
        transition: "transform 0.15s, box-shadow 0.15s",
        cursor: "pointer",
      }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLDivElement).style.transform = "translateY(-2px)";
          (e.currentTarget as HTMLDivElement).style.boxShadow = `0 8px 28px ${color}28`;
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLDivElement).style.transform = "translateY(0)";
          (e.currentTarget as HTMLDivElement).style.boxShadow = `0 4px 20px ${color}14`;
        }}
      >
        {/* Gradient header */}
        <div style={{
          background: `linear-gradient(135deg, ${gradientFrom}, ${gradientTo})`,
          padding: "20px 22px 16px",
          position: "relative", overflow: "hidden",
        }}>
          {/* Decorative circles */}
          <div style={{ position: "absolute", top: -20, right: -20, width: 90, height: 90, borderRadius: "50%", background: "rgba(255,255,255,0.08)", pointerEvents: "none" }} />
          <div style={{ position: "absolute", bottom: -30, right: 30, width: 70, height: 70, borderRadius: "50%", background: "rgba(255,255,255,0.05)", pointerEvents: "none" }} />

          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {/* Platform icon circle */}
            <div style={{
              width: 48, height: 48, borderRadius: "14px",
              background: "rgba(255,255,255,0.18)",
              border: "1.5px solid rgba(255,255,255,0.3)",
              display: "flex", alignItems: "center", justifyContent: "center",
              flexShrink: 0,
            }}>
              <Icon size={22} style={{ color: "white" }} />
            </div>
            <div>
              <p style={{ fontSize: "11px", fontWeight: 700, color: "rgba(255,255,255,0.65)", textTransform: "uppercase", letterSpacing: "0.1em" }}>{platform}</p>
              <p style={{ fontSize: "18px", fontWeight: 800, color: "white", marginTop: "1px", fontFamily: "Sora, sans-serif" }}>{handle}</p>
            </div>
            <div style={{ marginLeft: "auto" }}>
              <div style={{ width: 30, height: 30, borderRadius: "50%", background: "rgba(255,255,255,0.15)", border: "1.5px solid rgba(255,255,255,0.25)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <ExternalLink size={13} style={{ color: "white" }} />
              </div>
            </div>
          </div>
        </div>

        {/* Body */}
        <div style={{ background: "white", padding: "14px 22px" }}>
          <p style={{ fontSize: "12px", color: "#64748b", lineHeight: 1.6 }}>{description}</p>
          <div style={{ marginTop: "12px", display: "flex", alignItems: "center", gap: "6px" }}>
            <div style={{ width: 6, height: 6, borderRadius: "50%", background: color }} />
            <span style={{ fontSize: "11px", fontWeight: 700, color }}>Open {platform} profile →</span>
          </div>
        </div>
      </div>
    </a>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

const STATUS_CONFIG: Record<string, { color: string; bg: string; border: string; Icon: React.ElementType }> = {
  pending:    { color: "#d97706", bg: "#fffbeb", border: "#fcd34d", Icon: Clock        },
  processing: { color: "#1a7fba", bg: "#edf7fd", border: "#b6def5", Icon: Waves        },
  done:       { color: "#16a34a", bg: "#f0fdf4", border: "#86efac", Icon: PackageCheck },
  picked_up:  { color: "#64748b", bg: "#f8fafc", border: "#e2e8f0", Icon: ShoppingBag  },
};

export function DashboardClient({ stats, social }: Props) {
  const {
    revenue, moneyInByMethod, orderCounts, dailyRevenue, weeklyRevenue, monthlyRevenue, busyHoursByPeriod,
    statusBreakdown, paymentBreakdown, paymentBreakdownByPeriod,
    topCustomers, topServices,
    cashBalance, newCustomersThisMonth, avgOrderValue, recentOrders,
  } = stats;

  // Every revenue figure on this page is read one of two ways (see RevenueBasis):
  // money in = payments on the day received, order value = orders on the day placed.
  const [basis, setBasis] = useState<RevenueBasis>("money_in");
  const [trendMetric, setTrendMetric] = useState<"revenue" | "orders">("revenue");
  const [trendPeriod, setTrendPeriod] = useState<TrendGranularity>("daily");
  const [paymentPeriod, setPaymentPeriod] = useState<"daily" | "weekly" | "monthly" | "all">("all");

  // Custom date-range override for the performance-trend chart.
  const [trendRange, setTrendRange] = useState<DateRange | undefined>(undefined);
  const [customTrend, setCustomTrend] = useState<TrendSeriesPoint[] | null>(null);
  const [trendLoading, startTrend] = useTransition();

  const toLocalISO = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${dd}`;
  };

  const handleTrendRange = (r: DateRange | undefined) => {
    setTrendRange(r);
    if (!r?.from || !r?.to) { setCustomTrend(null); return; }
    startTrend(async () => {
      setCustomTrend(await getRevenueTrendSeries(toLocalISO(r.from!), toLocalISO(r.to!), trendPeriod));
    });
  };

  const handleTrendPeriod = (p: TrendGranularity) => {
    setTrendPeriod(p);
    if (trendRange?.from && trendRange?.to) {
      startTrend(async () => {
        setCustomTrend(await getRevenueTrendSeries(toLocalISO(trendRange.from!), toLocalISO(trendRange.to!), p));
      });
    }
  };

  const activePaymentBreakdown =
    paymentPeriod === "all" ? paymentBreakdown : paymentBreakdownByPeriod[paymentPeriod];
  const paymentPeriodSub =
    paymentPeriod === "daily"   ? "Today"
    : paymentPeriod === "weekly"  ? "Last 7 days"
    : paymentPeriod === "monthly" ? "This month"
    : "Last 6 months";

  const isCustomTrend = !!(trendRange?.from && trendRange?.to);

  const basisKey     = basis === "money_in" ? "moneyIn" : "orderValue";
  const basisOption  = REVENUE_BASIS_OPTIONS.find((o) => o.value === basis)!;
  const totals       = revenue[basisKey];
  const pick         = (d: RevenueFigures) => d[basisKey];

  const trendData: TrendPoint[] = customTrend
    ? customTrend.map((d) => ({ label: d.label, revenue: pick(d), orders: d.orders }))
    : trendPeriod === "daily"
      ? dailyRevenue.map((d) => ({ label: d.date, revenue: pick(d), orders: d.orders }))
      : trendPeriod === "weekly"
        ? weeklyRevenue.map((d) => ({ label: d.week, revenue: pick(d), orders: d.orders }))
        : monthlyRevenue.map((d) => ({ label: d.month, revenue: pick(d), orders: d.orders }));

  const trendValues  = trendData.map((d) => d[trendMetric]);
  const trendAvg     = trendValues.reduce((s, v) => s + v, 0) / (trendValues.length || 1);
  const trendLatest  = trendValues[trendValues.length - 1] ?? 0;
  const trendVsAvg   = trendAvg > 0 ? ((trendLatest - trendAvg) / trendAvg) * 100 : 0;
  const trendColor   = trendMetric === "revenue" ? "#16a34a" : "#1a7fba";
  const periodLabel  = trendPeriod === "daily" ? "day" : trendPeriod === "weekly" ? "week" : "month";

  const revenueTrend = totals.lastMonth > 0
    ? ((totals.thisMonth - totals.lastMonth) / totals.lastMonth) * 100
    : 0;
  const orderTrend = orderCounts.lastMonth > 0
    ? ((orderCounts.thisMonth - orderCounts.lastMonth) / orderCounts.lastMonth) * 100
    : 0;

  const sparkRevenue = dailyRevenue.map(pick);
  const sparkOrders  = dailyRevenue.map((d) => d.orders);

  const donutSegments = [
    { value: statusBreakdown.pending,    color: "#f59e0b", label: "Pending"    },
    { value: statusBreakdown.processing, color: "#1a7fba", label: "Processing" },
    { value: statusBreakdown.done,       color: "#16a34a", label: "Done"       },
    { value: statusBreakdown.picked_up,  color: "#94a3b8", label: "Picked Up"  },
  ];

  const totalOrdersAll = Object.values(statusBreakdown).reduce((s, v) => s + v, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>

      {/* ── Header ── */}
      <div className="ad-wrap" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "12px" }}>
        <div>
          <h1 style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "26px", color: "#0f172a", letterSpacing: "-0.02em", marginBottom: "4px" }}>Dashboard</h1>
          <p style={{ fontSize: "13px", color: "#94a3b8" }}>
            {new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
          </p>
        </div>
        {/* Cash register pill */}
        <div className="ad-full" style={{ background: "linear-gradient(135deg,#0c1e35,#0f3460)", borderRadius: "12px", padding: "12px 20px", display: "flex", alignItems: "center", gap: "12px", boxShadow: "0 4px 16px rgba(12,30,53,0.2)" }}>
          <Wallet size={16} style={{ color: "rgba(255,255,255,0.5)" }} />
          <div>
            <p style={{ fontSize: "9px", fontWeight: 800, color: "rgba(255,255,255,0.45)", textTransform: "uppercase", letterSpacing: "0.1em" }}>Cash Register</p>
            <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "18px", color: "white", lineHeight: 1, marginTop: "2px" }}>{formatUSD(cashBalance)}</p>
          </div>
          <Link href="/admin/cash-register" style={{ fontSize: "10px", fontWeight: 700, color: "#2496d6", textDecoration: "none", background: "rgba(36,150,214,0.15)", padding: "4px 10px", borderRadius: "6px", border: "1px solid rgba(36,150,214,0.25)", whiteSpace: "nowrap" }}>
            Manage →
          </Link>
        </div>
      </div>

      {/* ── Revenue basis ── */}
      <div style={{ display: "flex", alignItems: "center", gap: "10px 14px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "11px", fontWeight: 800, color: "#64748b", textTransform: "uppercase", letterSpacing: "0.08em" }}>Revenue by</span>
        <SegmentedControl options={REVENUE_BASIS_OPTIONS} value={basis} onChange={setBasis} />
        <span style={{ fontSize: "11.5px", color: "#94a3b8", flex: "1 1 260px" }}>{basisOption.hint}</span>
      </div>

      {/* ── Stat cards ── */}
      <div className="ad-cols-4" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "14px" }}>
        <StatCard label={`This Month · ${basisOption.label}`} value={formatUSD(totals.thisMonth)} sub={`${formatUSD(totals.today)} today`} icon={TrendingUp} color="#16a34a" bg="linear-gradient(135deg,#f0fdf4,#dcfce7)" border="#86efac" sparkValues={sparkRevenue} trend={revenueTrend} />
        <StatCard label="Orders This Month"  value={orderCounts.thisMonth.toString()} sub={`${orderCounts.today} today · ${orderCounts.thisWeek} this week`} icon={ShoppingBag} color="#1a7fba" bg="linear-gradient(135deg,#edf7fd,#c8e9f8)" border="#b6def5" sparkValues={sparkOrders} trend={orderTrend} />
        <StatCard label="New Customers"      value={newCustomersThisMonth.toString()} sub="joined this month" icon={UserPlus} color="#7c3aed" bg="linear-gradient(135deg,#f5f3ff,#ede9fe)" border="#c4b5fd" />
        <StatCard label="Avg Order Value"    value={formatUSD(avgOrderValue)} sub={`across ${orderCounts.thisMonth} orders this month`} icon={Activity} color="#d97706" bg="linear-gradient(135deg,#fffbeb,#fef3c7)" border="#fcd34d" />
      </div>

      {/* ── Performance trend ── */}
      <Card style={{ padding: "22px 24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "16px", marginBottom: "18px" }}>
          <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
            <div style={{ width: 38, height: 38, borderRadius: "10px", background: `${trendColor}18`, border: `1.5px solid ${trendColor}40`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Activity size={17} style={{ color: trendColor }} />
            </div>
            <div>
              <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "15px", color: "#0f172a" }}>
                {trendMetric === "revenue" ? basisOption.label : "Orders"} Trend
              </p>
              <p style={{ fontSize: "11px", color: "#94a3b8", marginTop: "1px" }}>
                {isCustomTrend
                  ? `Custom range${trendLoading ? " · loading…" : ""}`
                  : `${trendPeriod === "daily" ? "Last 7 days" : trendPeriod === "weekly" ? "Last 8 weeks" : "Last 6 months"} · hover to inspect`}
              </p>
            </div>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            <SegmentedControl
              options={[{ value: "revenue" as const, label: basisOption.label }, { value: "orders" as const, label: "Orders" }]}
              value={trendMetric}
              onChange={setTrendMetric}
            />
            <SegmentedControl
              options={[{ value: "daily" as const, label: "Daily" }, { value: "weekly" as const, label: "Weekly" }, { value: "monthly" as const, label: "Monthly" }]}
              value={trendPeriod}
              onChange={handleTrendPeriod}
            />
            <DateRangePicker
              value={trendRange}
              onChange={handleTrendRange}
              maxDays={trendPeriod === "daily" ? 31 : trendPeriod === "weekly" ? 182 : 730}
              align="right"
              size="sm"
            />
            {isCustomTrend && (
              <button
                onClick={() => handleTrendRange(undefined)}
                style={{
                  padding: "6px 10px", borderRadius: "8px", border: "1.5px solid #e2e8f0",
                  background: "white", color: "#64748b", fontSize: "11px", fontWeight: 700, cursor: "pointer",
                }}
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {trendData.length === 0 ? (
          <div style={{ height: 220, display: "flex", alignItems: "center", justifyContent: "center", color: "#94a3b8", fontSize: "12px", fontWeight: 600 }}>
            {trendLoading ? "Loading…" : "No data in this range"}
          </div>
        ) : (
          <TrendChart data={trendData} metric={trendMetric} color={trendColor} revenueLabel={basisOption.label} />
        )}

        <div style={{ display: "flex", justifyContent: "space-between", marginTop: "14px", paddingTop: "14px", borderTop: "1px solid #f1f5f9" }}>
          <div>
            <p style={{ fontSize: "10px", color: "#94a3b8" }}>Average per {periodLabel}</p>
            <p style={{ fontSize: "17px", fontWeight: 800, color: "#0f172a", fontFamily: "Sora, sans-serif" }}>
              {trendMetric === "revenue" ? formatUSD(trendAvg) : `${trendAvg.toFixed(1)} orders`}
            </p>
          </div>
          <div style={{ textAlign: "right" }}>
            <p style={{ fontSize: "10px", color: "#94a3b8" }}>Latest {periodLabel}</p>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", justifyContent: "flex-end" }}>
              <p style={{ fontSize: "17px", fontWeight: 800, color: trendColor, fontFamily: "Sora, sans-serif" }}>
                {trendMetric === "revenue" ? formatUSD(trendLatest) : `${trendLatest} orders`}
              </p>
              <span style={{ display: "flex", alignItems: "center", gap: "2px", fontSize: "10px", fontWeight: 700, color: trendVsAvg >= 0 ? "#16a34a" : "#dc2626" }}>
                {trendVsAvg >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                {Math.abs(trendVsAvg).toFixed(0)}%
              </span>
            </div>
          </div>
        </div>
      </Card>

      {/* ── Revenue charts ── */}
      <div className="ad-cols-2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
        <Card>
          <SectionHeader title={`${basisOption.label} — Last 7 Days`} sub={basis === "money_in" ? "Money received" : "Orders placed, at full price"} />
          <DailyBarChart data={dailyRevenue} valueKey={basisKey} color="#1a7fba" height={110} />
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #f1f5f9" }}>
            <div>
              <p style={{ fontSize: "10px", color: "#94a3b8" }}>Last 7 days</p>
              <p style={{ fontSize: "16px", fontWeight: 800, color: "#0f172a", fontFamily: "Sora, sans-serif" }}>{formatUSD(totals.thisWeek)}</p>
            </div>
            <div style={{ textAlign: "right" }}>
              <p style={{ fontSize: "10px", color: "#94a3b8" }}>Today</p>
              <p style={{ fontSize: "16px", fontWeight: 800, color: "#1a7fba", fontFamily: "Sora, sans-serif" }}>{formatUSD(totals.today)}</p>
            </div>
          </div>
          {basis === "money_in" && <MethodLine label="Today by method" methods={moneyInByMethod.today} />}
        </Card>

        <Card>
          <SectionHeader title={`${basisOption.label} — Last 6 Months`} sub="Monthly breakdown" />
          <MonthlyBarChart data={monthlyRevenue} valueKey={basisKey} color="#16a34a" height={110} />
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #f1f5f9" }}>
            <div>
              <p style={{ fontSize: "10px", color: "#94a3b8" }}>This month</p>
              <p style={{ fontSize: "16px", fontWeight: 800, color: "#0f172a", fontFamily: "Sora, sans-serif" }}>{formatUSD(totals.thisMonth)}</p>
            </div>
            <div style={{ textAlign: "right" }}>
              <p style={{ fontSize: "10px", color: "#94a3b8" }}>Last month</p>
              <p style={{ fontSize: "16px", fontWeight: 800, color: "#64748b", fontFamily: "Sora, sans-serif" }}>{formatUSD(totals.lastMonth)}</p>
            </div>
          </div>
          {basis === "money_in" && <MethodLine label="This month by method" methods={moneyInByMethod.thisMonth} />}
        </Card>
      </div>

      {/* ── Busy hours ── */}
      <Card>
        <SectionHeader title="Busiest Hours" sub="Total orders per hour, store hours 8 AM–8 PM" />
        <BusyHourChart dataByPeriod={busyHoursByPeriod} color="#7c3aed" height={130} />
      </Card>

      {/* ── Status + payment + volume ── */}
      <div className="ad-cols-3" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "16px" }}>

        <Card>
          <SectionHeader title="Order Status" sub="All-time breakdown" />
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            <DonutChart segments={donutSegments} />
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "6px" }}>
              {donutSegments.map((seg) => (
                <div key={seg.label} style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <div style={{ width: 8, height: 8, borderRadius: "50%", background: seg.color, flexShrink: 0 }} />
                    <span style={{ fontSize: "11px", color: "#64748b" }}>{seg.label}</span>
                  </div>
                  <span style={{ fontSize: "12px", fontWeight: 800, color: "#0f172a" }}>{seg.value}</span>
                </div>
              ))}
            </div>
          </div>
        </Card>

        <Card>
          <SectionHeader title="Payment Status" sub={paymentPeriodSub} />
          <div style={{ marginBottom: "12px" }}>
            <SegmentedControl
              options={[
                { value: "daily"   as const, label: "Day" },
                { value: "weekly"  as const, label: "Week" },
                { value: "monthly" as const, label: "Month" },
                { value: "all"     as const, label: "All" },
              ]}
              value={paymentPeriod}
              onChange={setPaymentPeriod}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ padding: "12px 14px", background: "#f0fdf4", borderRadius: "10px", border: "1.5px solid #86efac" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <CreditCard size={13} style={{ color: "#16a34a" }} />
                  <span style={{ fontSize: "11px", fontWeight: 700, color: "#16a34a" }}>Paid</span>
                </div>
                <span style={{ fontSize: "11px", fontWeight: 800, color: "#16a34a" }}>{activePaymentBreakdown.paid} orders</span>
              </div>
              <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "18px", color: "#14532d" }}>{formatUSD(activePaymentBreakdown.received)}</p>
              <p style={{ fontSize: "9.5px", color: "#16a34a", opacity: 0.75, marginTop: "2px" }}>money received, DPs included</p>
            </div>
            <div style={{ padding: "12px 14px", background: "#fffbeb", borderRadius: "10px", border: "1.5px solid #fcd34d" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <AlertCircle size={13} style={{ color: "#d97706" }} />
                  <span style={{ fontSize: "11px", fontWeight: 700, color: "#d97706" }}>Unpaid</span>
                </div>
                <span style={{ fontSize: "11px", fontWeight: 800, color: "#d97706" }}>{activePaymentBreakdown.unpaid} orders</span>
              </div>
              <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "18px", color: "#92400e" }}>{formatUSD(activePaymentBreakdown.unpaidValue)}</p>
              <p style={{ fontSize: "9.5px", color: "#d97706", opacity: 0.8, marginTop: "2px" }}>still owed on these orders</p>
            </div>
          </div>
        </Card>

        <Card>
          <SectionHeader title="Order Volume" sub="Count per month" />
          <MonthlyBarChart data={monthlyRevenue} valueKey="orders" color="#7c3aed" height={110} />
          <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #f1f5f9", display: "flex", justifyContent: "space-between" }}>
            <div>
              <p style={{ fontSize: "10px", color: "#94a3b8" }}>This month</p>
              <p style={{ fontSize: "16px", fontWeight: 800, color: "#0f172a", fontFamily: "Sora, sans-serif" }}>{orderCounts.thisMonth}</p>
            </div>
            <div style={{ textAlign: "right" }}>
              <p style={{ fontSize: "10px", color: "#94a3b8" }}>All time</p>
              <p style={{ fontSize: "16px", fontWeight: 800, color: "#7c3aed", fontFamily: "Sora, sans-serif" }}>{totalOrdersAll}</p>
            </div>
          </div>
        </Card>
      </div>

      {/* ── Top customers + services ── */}
      <div className="ad-cols-2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
        <Card>
          <SectionHeader title="Top Customers" sub="By money received · last 6 months" href="/admin/customers?sort=top_spender" />
          {topCustomers.length === 0 ? (
            <p style={{ fontSize: "12px", color: "#94a3b8", textAlign: "center", padding: "20px 0" }}>No paid orders yet</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {topCustomers.map((c, i) => {
                const RANK = [
                  { bg: "linear-gradient(135deg,#f59e0b,#fbbf24)", icon: <Crown size={11} style={{ color: "white" }} /> },
                  { bg: "linear-gradient(135deg,#94a3b8,#cbd5e1)", icon: <Users size={10} style={{ color: "white" }} /> },
                  { bg: "linear-gradient(135deg,#cd7c3f,#e8a06b)", icon: <Users size={10} style={{ color: "white" }} /> },
                ];
                const rc = RANK[i];
                const pct = topCustomers[0].totalSpent > 0 ? (c.totalSpent / topCustomers[0].totalSpent) * 100 : 0;
                return (
                  <Link key={c.id} href={`/admin/customers/${c.id}`} style={{ textDecoration: "none" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 10px", borderRadius: "8px", transition: "background 0.1s" }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = "#f8fafc"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                    >
                      <div style={{ width: 26, height: 26, borderRadius: "50%", background: rc.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{rc.icon}</div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "3px" }}>
                          <span style={{ fontSize: "12px", fontWeight: 700, color: "#1e293b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
                          <span style={{ fontSize: "12px", fontWeight: 800, color: "#d97706", flexShrink: 0, marginLeft: "8px" }}>{formatUSD(c.totalSpent)}</span>
                        </div>
                        <div style={{ height: 3, background: "#f1f5f9", borderRadius: "999px", overflow: "hidden" }}>
                          <div style={{ height: "100%", width: `${pct}%`, borderRadius: "999px", background: "linear-gradient(90deg,#f59e0b,#fbbf24)" }} />
                        </div>
                        <p style={{ fontSize: "9px", color: "#94a3b8", marginTop: "2px" }}>{c.totalOrders} orders</p>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </Card>

        <Card>
          <SectionHeader title="Top Services" sub="By order count" href="/admin/services" />
          {topServices.length === 0 ? (
            <p style={{ fontSize: "12px", color: "#94a3b8", textAlign: "center", padding: "20px 0" }}>No orders yet</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {topServices.map((s, i) => {
                const icons  = [<Flame key={0} size={13} style={{ color: "white" }} />, <Star key={1} size={11} style={{ color: "white" }} />, <ShoppingBag key={2} size={11} style={{ color: "white" }} />];
                const bgs    = ["linear-gradient(135deg,#f59e0b,#fbbf24)", "linear-gradient(135deg,#1a7fba,#2496d6)", "linear-gradient(135deg,#94a3b8,#cbd5e1)"];
                const bars   = ["#f59e0b", "#1a7fba", "#94a3b8"];
                const pct    = topServices[0].totalOrders > 0 ? (s.totalOrders / topServices[0].totalOrders) * 100 : 0;
                return (
                  <div key={s.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 10px", borderRadius: "8px" }}>
                    <div style={{ width: 26, height: 26, borderRadius: "8px", background: bgs[i], display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{icons[i]}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "3px" }}>
                        <span style={{ fontSize: "12px", fontWeight: 700, color: "#1e293b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</span>
                        <span style={{ fontSize: "12px", fontWeight: 800, color: bars[i], flexShrink: 0, marginLeft: "8px" }}>{s.totalOrders} orders</span>
                      </div>
                      <div style={{ height: 3, background: "#f1f5f9", borderRadius: "999px", overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${pct}%`, borderRadius: "999px", background: bars[i] }} />
                      </div>
                      <p style={{ fontSize: "9px", color: "#94a3b8", marginTop: "2px" }}>{formatUSD(s.totalRevenue)} ordered · {s.category}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* ── Recent orders ── */}
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid #f1f5f9" }}>
          <SectionHeader title="Recent Orders" sub={`Last ${recentOrders.length} orders`} href="/admin/orders" />
        </div>
        <div className="ad-desktop-only" style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f8fafc" }}>
                {["Order #", "Customer", "Total", "Payment", "Status", "Date", ""].map((h) => (
                  <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: "10px", fontWeight: 800, color: "#94a3b8", textTransform: "uppercase", letterSpacing: "0.08em", borderBottom: "1px solid #e2e8f0", whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {recentOrders.map((o, i) => {
                const sc        = STATUS_CONFIG[o.status];
                const isPaid    = o.paymentStatus === "paid";
                const isPartial = o.paymentStatus === "partial";
                return (
                  <tr key={o.id}
                    style={{ background: i % 2 === 0 ? "white" : "#fafafa", transition: "background 0.1s" }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = "#f0f9ff"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = i % 2 === 0 ? "white" : "#fafafa"; }}
                  >
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <span style={{ fontSize: "12px", fontWeight: 700, color: "#1a7fba", fontFamily: "monospace" }}>{o.orderNumber}</span>
                    </td>
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <span style={{ fontSize: "13px", fontWeight: 600, color: "#1e293b" }}>{o.customerName}</span>
                    </td>
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <span style={{ fontSize: "13px", fontWeight: 700, color: "#0f172a" }}>{formatUSD(parseFloat(o.totalPrice))}</span>
                    </td>
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <span style={{
                        fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px",
                        color:      isPaid ? "#16a34a" : isPartial ? "#b45309" : "#d97706",
                        background: isPaid ? "#f0fdf4" : isPartial ? "#fffbeb" : "#fff7ed",
                        border: `1px solid ${isPaid ? "#86efac" : isPartial ? "#fcd34d" : "#fed7aa"}`,
                      }}>
                        {isPaid ? "Paid" : isPartial ? "Partial" : "Unpaid"}
                      </span>
                    </td>
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <span style={{ fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px", color: sc.color, background: sc.bg, border: `1px solid ${sc.border}`, display: "inline-flex", alignItems: "center", gap: "3px" }}>
                        <sc.Icon size={9} />{ORDER_STATUS_LABELS[o.status] ?? o.status}
                      </span>
                    </td>
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                        {new Date(o.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      </span>
                    </td>
                    <td style={{ padding: "12px 16px", borderBottom: "1px solid #f1f5f9" }}>
                      <Link href={`/admin/orders/${o.id}`} style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "11px", fontWeight: 700, color: "#1a7fba", textDecoration: "none", background: "#edf7fd", padding: "4px 10px", borderRadius: "6px", border: "1px solid #b6def5" }}>
                        View <ArrowUpRight size={10} />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="ad-mobile-only">
          {recentOrders.map((o) => {
            const sc        = STATUS_CONFIG[o.status];
            const isPaid    = o.paymentStatus === "paid";
            const isPartial = o.paymentStatus === "partial";
            return (
              <Link key={o.id} href={`/admin/orders/${o.id}`} style={{ display: "block", padding: "13px 16px", borderBottom: "1px solid #f1f5f9", color: "inherit", textDecoration: "none" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <span style={{ fontSize: "12px", fontWeight: 800, color: "#1a7fba", fontFamily: "monospace" }}>{o.orderNumber}</span>
                  <span style={{ fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px", color: sc.color, background: sc.bg, border: `1px solid ${sc.border}`, display: "inline-flex", alignItems: "center", gap: "3px" }}>
                    <sc.Icon size={9} />{ORDER_STATUS_LABELS[o.status] ?? o.status}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginTop: "6px" }}>
                  <div style={{ minWidth: 0 }}>
                    <p style={{ fontSize: "14px", fontWeight: 700, color: "#1e293b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{o.customerName}</p>
                    <p style={{ fontSize: "11px", color: "#94a3b8" }}>{new Date(o.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</p>
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <p style={{ fontSize: "15px", fontWeight: 800, color: "#0f172a", fontFamily: "Sora, sans-serif" }}>{formatUSD(parseFloat(o.totalPrice))}</p>
                    <span style={{
                      fontSize: "10px", fontWeight: 700, padding: "2px 7px", borderRadius: "999px",
                      color:      isPaid ? "#16a34a" : isPartial ? "#b45309" : "#d97706",
                      background: isPaid ? "#f0fdf4" : isPartial ? "#fffbeb" : "#fff7ed",
                      border: `1px solid ${isPaid ? "#86efac" : isPartial ? "#fcd34d" : "#fed7aa"}`,
                    }}>
                      {isPaid ? "Paid" : isPartial ? "Partial" : "Unpaid"}
                    </span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </Card>

      {/* ── Social media profiles ── */}
      <div>
        <div style={{ marginBottom: "14px" }}>
          <p style={{ fontFamily: "Sora, sans-serif", fontWeight: 800, fontSize: "14px", color: "#0f172a" }}>Social Media</p>
          <p style={{ fontSize: "10px", color: "#94a3b8", marginTop: "1px" }}>Our brand presence — click to open profiles</p>
        </div>
        <div className="ad-cols-3" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "16px" }}>
          <SocialProfileCard
            platform="TikTok"
            handle={social.tiktokHandle}
            profileUrl={`https://www.tiktok.com/@${social.tiktokHandle.replace("@", "")}`}
            color="#010101"
            gradientFrom="#010101"
            gradientTo="#2d2d2d"
            Icon={Music2}
            description="Watch our latest laundry tips, behind-the-scenes content, and promotions on TikTok."
          />
          <SocialProfileCard
            platform="Instagram"
            handle={social.instagramHandle}
            profileUrl={`https://www.instagram.com/${social.instagramHandle.replace("@", "")}`}
            color="#e1306c"
            gradientFrom="#f09433"
            gradientTo="#e1306c"
            Icon={Instagram}
            description="Follow us on Instagram for promos, customer stories, and daily updates from our laundry."
          />
          <SocialProfileCard
            platform="Facebook"
            handle={social.facebookHandle}
            profileUrl={`https://www.facebook.com/${social.facebookHandle.replace("@", "")}`}
            color="#1877f2"
            gradientFrom="#1877f2"
            gradientTo="#0d5bcf"
            Icon={Facebook}
            description="Like our page on Facebook for announcements, reviews, and community updates."
          />
        </div>
      </div>

    </div>
  );
}