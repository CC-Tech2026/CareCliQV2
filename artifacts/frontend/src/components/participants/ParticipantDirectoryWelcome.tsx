import { useMemo } from "react";
import { format } from "date-fns";
import { AlertTriangle, ArrowRight, CheckCircle2 } from "lucide-react";
import { BAND_COLOR, BAND_TEXT, type ScoreBand } from "@/components/charts/figures";

interface DirectoryParticipant {
  id: string;
  full_name: string;
  preferred_name?: string | null;
  plan_status?: string;
  ndis_number?: string | null;
  plan_start_date?: string | null;
  plan_end_date?: string | null;
  total_budget?: number | string | null;
  total_used?: number | string | null;
  risk_level?: string | null;
  profile_photo_url?: string | null;
}

const DAY = 86_400_000;
const SOON_DAYS = 90;
const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

function toTime(v?: string | null) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}

function initials(name: string) {
  return name.split(" ").map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
}

type PlanRow = {
  p: DirectoryParticipant;
  start: number | null;
  end: number | null;
  daysLeft: number | null;
  band: ScoreBand;
  note: string;
  budget: number;
  used: number;
};

function planRow(p: DirectoryParticipant, now: number): PlanRow {
  const start = toTime(p.plan_start_date);
  const end = toTime(p.plan_end_date);
  const daysLeft = end == null ? null : Math.ceil((end - now) / DAY);
  let band: ScoreBand = "good";
  let note = "No plan dates";
  if (daysLeft != null) {
    if (daysLeft < 0) {
      band = "critical";
      note = `Plan ended ${format(end!, "d MMM yyyy")}`;
    } else if (daysLeft <= SOON_DAYS) {
      band = "warning";
      note = `Ends in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;
    } else {
      note = `Ends ${format(end!, "d MMM yyyy")}`;
    }
  } else if (p.plan_status === "review" || p.plan_status === "expired") {
    band = "warning";
    note = p.plan_status === "review" ? "Plan in review" : "Plan expired";
  }
  return { p, start, end, daysLeft, band, note, budget: Number(p.total_budget) || 0, used: Number(p.total_used) || 0 };
}

export function ParticipantDirectoryWelcome({ participants, onSelect, loading, error, onRetry }: {
  participants: DirectoryParticipant[]; onSelect: (id: string) => void; loading: boolean; error: boolean; onRetry: () => void;
}) {
  const now = useMemo(() => Date.now(), [participants]);
  const rows = useMemo(() => {
    const order: Record<ScoreBand, number> = { critical: 0, warning: 1, good: 2 };
    return participants
      .map((p) => planRow(p, now))
      .sort((a, b) => order[a.band] - order[b.band] || (a.end ?? Infinity) - (b.end ?? Infinity) || a.p.full_name.localeCompare(b.p.full_name));
  }, [participants, now]);

  if (loading) return <div role="status" className="p-8 text-sm text-cc-muted">Loading participant directory…</div>;
  if (error) return <div role="alert" className="p-8"><h2 className="text-lg font-semibold text-cc-text">Participant records couldn’t be loaded</h2><p className="mt-2 text-sm text-cc-muted">Try loading the directory again.</p><button onClick={onRetry} className="mt-4 min-h-11 md:min-h-9 rounded-lg border border-cc-border px-4 text-sm font-semibold">Try again</button></div>;

  const ended = rows.filter((r) => r.daysLeft != null && r.daysLeft < 0).length;
  const soon = rows.filter((r) => r.band === "warning").length;
  const highRisk = participants.filter((p) => /high|extreme|critical/i.test(p.risk_level ?? "")).length;
  const budget = rows.reduce((s, r) => s + r.budget, 0);
  const used = rows.reduce((s, r) => s + r.used, 0);
  const usedPct = budget > 0 ? Math.round((used / budget) * 100) : null;

  // Shared time axis for the plan bars: earliest start to latest end, today inside it.
  const starts = rows.map((r) => r.start).filter((t): t is number => t != null);
  const ends = rows.map((r) => r.end).filter((t): t is number => t != null);
  const axisStart = Math.min(now - 30 * DAY, ...starts);
  const axisEnd = Math.max(now + 30 * DAY, ...ends);
  const span = Math.max(axisEnd - axisStart, DAY);
  const pos = (t: number) => `${((t - axisStart) / span) * 100}%`;

  const summary = [
    `${participants.length} participant${participants.length === 1 ? "" : "s"}`,
    ended > 0 ? `${ended} plan${ended === 1 ? "" : "s"} ended` : null,
    soon > 0 ? `${soon} ending within ${SOON_DAYS} days` : null,
  ].filter(Boolean).join(" · ");

  const figures: Array<{ label: string; value: string; note: string; tone?: ScoreBand; meter?: number }> = [
    { label: "Participants", value: String(participants.length), note: `${participants.filter((p) => p.plan_status === "active").length} with an active plan` },
    { label: "Funding used", value: usedPct == null ? "N/A" : `${usedPct}%`, note: budget > 0 ? `${money.format(used)} of ${money.format(budget)}` : "No budgets recorded", meter: usedPct ?? undefined },
    { label: "Plans to renew", value: String(ended + soon), note: ended > 0 ? `${ended} already ended` : soon > 0 ? `Within ${SOON_DAYS} days` : "None due", tone: ended > 0 ? "critical" : soon > 0 ? "warning" : undefined },
    { label: "Higher risk", value: String(highRisk), note: highRisk > 0 ? "Risk level high" : "No high-risk flags", tone: highRisk > 0 ? "warning" : undefined },
  ];

  return (
    <div className="space-y-5 overflow-y-auto p-5 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold tracking-tight text-cc-text" style={{ fontFamily: "var(--app-font-display)" }}>Your caseload</h1>
        <p className="mt-1 text-sm text-cc-muted">{summary}. Choose someone on the left, or a plan below, to open their record.</p>
      </header>

      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-cc-border bg-cc-border xl:grid-cols-4">
        {figures.map((f) => (
          <li key={f.label} className="bg-cc-surface px-4 py-3.5">
            <p className="text-xs font-medium text-cc-muted">{f.label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-cc-text">{f.value}</p>
            <p className="mt-0.5 truncate text-xs" style={{ color: f.tone ? BAND_TEXT[f.tone] : "var(--cc-muted)" }}>{f.note}</p>
            {f.meter != null && (
              <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-cc-soft" aria-hidden>
                <span className="block h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, f.meter))}%`, background: "var(--viz-1)" }} />
              </span>
            )}
          </li>
        ))}
      </ul>

      <section aria-labelledby="plan-timeline" className="overflow-hidden rounded-xl border border-cc-border bg-cc-surface">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-cc-border px-4 py-3">
          <div>
            <h2 id="plan-timeline" className="text-base font-semibold text-cc-text" style={{ fontFamily: "var(--app-font-display)" }}>NDIS plans</h2>
            <p className="text-xs text-cc-muted">Each plan from start to end. Ended and ending plans first.</p>
          </div>
          <ul className="flex items-center gap-3 text-xs text-cc-muted" aria-label="Key">
            <li className="flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: "var(--viz-1)" }} />Current</li>
            <li className="flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: BAND_COLOR.warning }} />Ends within {SOON_DAYS} days</li>
            <li className="flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: BAND_COLOR.critical }} />Ended</li>
          </ul>
        </div>

        {rows.length === 0 ? (
          <p className="p-5 text-sm leading-6 text-cc-muted">Your directory is empty. Use Add in the participant list to create the first record.</p>
        ) : (
          <>
            {/* Axis labels, aligned with the bar column. */}
            <div className="hidden grid-cols-[minmax(0,200px)_minmax(0,1fr)_150px] gap-4 px-4 pt-2.5 text-[11px] text-cc-muted md:grid">
              <span />
              <span className="relative h-4">
                <span className="absolute left-0">{format(axisStart, "MMM yyyy")}</span>
                <span className="absolute -translate-x-1/2 font-semibold text-cc-text" style={{ left: pos(now) }}>Today</span>
                <span className="absolute right-0">{format(axisEnd, "MMM yyyy")}</span>
              </span>
              <span />
            </div>
            <ul className="divide-y divide-cc-border">
              {rows.map((r) => {
                const usedOfBudget = r.budget > 0 ? Math.round((r.used / r.budget) * 100) : null;
                const barColor = r.band === "good" ? "var(--viz-1)" : BAND_COLOR[r.band];
                return (
                  <li key={r.p.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(r.p.id)}
                      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-cc-soft/60 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-plum md:grid-cols-[minmax(0,200px)_minmax(0,1fr)_150px]"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        {r.p.profile_photo_url ? (
                          <img src={r.p.profile_photo_url} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" />
                        ) : (
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-cc-soft text-[11px] font-semibold text-cc-text">{initials(r.p.full_name)}</span>
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-cc-text">{r.p.full_name}</span>
                          <span className="block truncate text-xs text-cc-muted">{r.p.ndis_number ? `NDIS ${r.p.ndis_number}` : "No NDIS number"}</span>
                        </span>
                      </span>

                      {/* Plan bar on the shared axis (tablet and up). */}
                      <span className="relative col-span-2 hidden h-6 md:col-span-1 md:block" aria-hidden>
                        <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-cc-border" />
                        {r.start != null && r.end != null && (
                          <span
                            className="absolute top-1/2 h-2.5 -translate-y-1/2 rounded-full"
                            style={{ left: pos(r.start), width: `calc(${pos(r.end)} - ${pos(r.start)})`, background: barColor, opacity: r.band === "good" ? 0.85 : 1 }}
                          />
                        )}
                        <span className="absolute -top-0.5 bottom-[-2px] w-px bg-cc-text/70" style={{ left: pos(now) }} />
                      </span>

                      <span className="text-right">
                        <span className="flex items-center justify-end gap-1 text-xs font-semibold" style={{ color: r.band === "good" ? "var(--cc-text)" : BAND_TEXT[r.band] }}>
                          {r.band === "critical" ? <AlertTriangle size={12} /> : r.band === "good" && r.end != null ? <CheckCircle2 size={12} className="text-cc-muted" /> : null}
                          {r.note}
                        </span>
                        <span className="mt-0.5 flex items-center justify-end gap-1 text-xs text-cc-muted">
                          {usedOfBudget != null ? `${usedOfBudget}% of ${money.format(r.budget)} used` : "No budget recorded"}
                          <ArrowRight size={12} className="shrink-0" />
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
