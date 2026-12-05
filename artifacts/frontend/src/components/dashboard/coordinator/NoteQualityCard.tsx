/**
 * Shift note quality for the coordinator's team: the average note score per
 * week (one line, the 85 target marked), or the most common issues found in
 * notes. Data: /api/dashboard/compliance-trend (90 days by ISO week).
 */
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { format } from "date-fns";
import { ArrowDownRight, ArrowRight, ArrowUpRight, CheckCircle2 } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiFetch } from "@/lib/api-fetch";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { COMPLIANCE_TREND_KEY } from "@/lib/query-keys";
import { AXIS_PROPS, GRID_PROPS, SERIES, TOOLTIP_PROPS, lineProps, referenceProps } from "@/components/charts/figures";
import type { CoordinatorDashboard } from "@/services/dashboardService";

type TrendPoint = { week: string; avg_score: number | null; session_count: number };

const TARGET = 85;

/** Monday of an ISO week key like "2026-W45". */
function isoWeekMonday(key: string): Date | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(year, 0, 4);
  const day = (jan4.getDay() + 6) % 7; // 0 = Monday
  const monday = new Date(year, 0, 4 - day);
  monday.setDate(monday.getDate() + (week - 1) * 7);
  return monday;
}

function TrendView({ points }: { points: TrendPoint[] }) {
  const chartData = useMemo(
    () =>
      points.slice(-12).map((p) => {
        const monday = isoWeekMonday(p.week);
        return {
          label: monday ? format(monday, "d MMM") : p.week,
          score: p.avg_score == null ? null : Math.round(p.avg_score),
          shifts: p.session_count,
        };
      }),
    [points],
  );

  const scored = chartData.filter((d) => d.score != null);
  const latest = scored.at(-1);
  const previous = scored.at(-2);
  const change = latest && previous ? latest.score! - previous.score! : null;

  if (scored.length === 0) {
    return (
      <div className="flex h-[240px] flex-col items-center justify-center text-center">
        <p className="text-sm font-semibold text-cc-text">No scored shift notes yet</p>
        <p className="mt-1 max-w-xs text-xs text-cc-muted">Once workers submit notes, their weekly average shows here.</p>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <span className="text-3xl font-semibold tabular-nums tracking-tight text-cc-text">{latest!.score}%</span>
        {change != null && change !== 0 && (
          <span
            className="mb-1 inline-flex items-center gap-0.5 text-xs font-semibold"
            style={{ color: change > 0 ? "var(--viz-good-text)" : "var(--viz-critical-text)" }}
          >
            {change > 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
            {Math.abs(change)} pts {change > 0 ? "up" : "down"} on the week before
          </span>
        )}
        <span className="mb-1 text-xs text-cc-muted">
          Week of {latest!.label} · {latest!.shifts} shift{latest!.shifts === 1 ? "" : "s"}
        </span>
      </div>

      <div className="mt-3 h-[220px]" role="img" aria-label={`Average note score by week. Latest ${latest!.score} percent against a target of ${TARGET}.`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis dataKey="label" {...AXIS_PROPS} interval="preserveStartEnd" minTickGap={24} />
            <YAxis {...AXIS_PROPS} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} />
            <Tooltip
              {...TOOLTIP_PROPS}
              labelFormatter={(l) => `Week of ${l}`}
              formatter={(value: number, _name, entry) => [`${value}% across ${entry.payload.shifts} shifts`, "Note score"]}
            />
            <ReferenceLine y={TARGET} {...referenceProps(`Target ${TARGET}`)} />
            <Area
              type="linear"
              dataKey="score"
              connectNulls
              {...lineProps(SERIES[0])}
              fill={SERIES[0]}
              fillOpacity={0.08}
              dot={{ r: 3, fill: SERIES[0], stroke: "var(--cc-surface)", strokeWidth: 1.5 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}

function IssuesView({ issues }: { issues: CoordinatorDashboard["common_issues"] }) {
  if (issues.length === 0) {
    return (
      <div className="flex h-[280px] flex-col items-center justify-center gap-2 text-center">
        <CheckCircle2 size={18} style={{ color: "var(--viz-good)" }} />
        <p className="text-sm text-cc-muted">No recurring issues in your team's notes.</p>
      </div>
    );
  }
  const max = Math.max(...issues.map((i) => i.count), 1);
  return (
    <ul className="min-h-[280px] space-y-3 pt-1">
      {issues.slice(0, 8).map((issue) => (
        <li key={issue.issue} className="grid grid-cols-[minmax(0,180px)_1fr_36px] items-center gap-3">
          <span className="truncate text-sm text-cc-text" title={issue.issue}>{issue.issue}</span>
          <span className="block h-2 overflow-hidden rounded-full bg-cc-soft">
            <span className="block h-full rounded-full" style={{ width: `${Math.max(4, (issue.count / max) * 100)}%`, background: SERIES[0] }} />
          </span>
          <span className="text-right text-xs font-semibold tabular-nums text-cc-text">{issue.count}</span>
        </li>
      ))}
    </ul>
  );
}

export function NoteQualityCard({ issues }: { issues: CoordinatorDashboard["common_issues"] }) {
  const [tab, setTab] = useState<"trend" | "issues">("trend");
  const trendQuery = useOrgQuery<{ trend?: TrendPoint[] }>(COMPLIANCE_TREND_KEY, {
    queryFn: async () => {
      const response = await apiFetch("/api/dashboard/compliance-trend");
      if (!response.ok) throw new Error("Could not load the note trend");
      return response.json();
    },
    retry: false,
  });

  return (
    <section className="flex flex-col rounded-xl border border-cc-border bg-cc-surface p-5" aria-labelledby="note-quality">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="note-quality" className="text-base font-semibold text-cc-text" style={{ fontFamily: "var(--app-font-display)" }}>
            Shift note quality
          </h2>
          <p className="text-xs text-cc-muted">
            {tab === "trend" ? "Average note score per week, last 12 weeks" : "What notes most often miss"}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div role="tablist" aria-label="Chart" className="inline-flex rounded-lg border border-cc-border p-0.5">
            {([
              { id: "trend", label: "Weekly score" },
              { id: "issues", label: "Common issues" },
            ] as const).map(({ id, label }) => (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`h-7 rounded-md px-2.5 text-xs font-semibold transition-colors ${
                  tab === id ? "bg-cc-soft text-cc-text" : "text-cc-muted hover:text-cc-text"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <Link href="/compliance" className="hidden items-center gap-1 text-xs font-semibold text-cc-muted hover:text-cc-text sm:inline-flex">
            Report <ArrowRight size={12} />
          </Link>
        </div>
      </header>

      {tab === "issues" ? (
        <IssuesView issues={issues} />
      ) : trendQuery.isLoading ? (
        <div className="h-[280px] animate-pulse rounded-lg bg-cc-soft/60" />
      ) : trendQuery.isError ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-cc-muted">The trend couldn't load. Refresh to try again.</div>
      ) : (
        <TrendView points={trendQuery.data?.trend ?? []} />
      )}
    </section>
  );
}
