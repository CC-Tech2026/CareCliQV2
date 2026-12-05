/**
 * Coordinator action feed.
 *
 * Turns credential alerts, open incidents, flagged shift notes and workers who
 * need support into one list of ActionItems. The dashboard shows them as a
 * board (a column per kind) or as a ranked list; both read useCoordinatorActions
 * so the two views always agree.
 */
import { useMemo } from "react";
import { Link } from "wouter";
import { format } from "date-fns";
import { displayDate } from "@/lib/datetime";
import { ArrowRight, Flag } from "lucide-react";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import {
  getCoordinatorFlaggedSessions,
  getCoordinatorCredentialAlerts,
  type FlaggedSession,
  type CredentialAlert,
} from "@/services/coordinatorService";
import type { CoordinatorDashboard } from "@/services/dashboardService";
import { shiftNoteTitle, type ShiftNoteLike } from "@/lib/shift-note-title";
import { scoreBand, BAND_COLOR, type ScoreBand } from "@/components/charts/figures";

export type Severity = "critical" | "high" | "medium" | "low";
export type ActionGroup = "notes" | "credentials" | "incidents" | "workers";

export const SEV_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export const GROUPS: Array<{ id: ActionGroup; label: string; href: string }> = [
  { id: "notes", label: "Shift notes to review", href: "/coordinator/verification" },
  { id: "credentials", label: "Credentials", href: "/team" },
  { id: "incidents", label: "Open incidents", href: "/incidents" },
  { id: "workers", label: "Workers to support", href: "/team" },
];

export interface ActionItem {
  id: string;
  group: ActionGroup;
  severity: Severity;
  /** Short tag shown on the card, e.g. the credential type. */
  tag: string;
  title: string;
  detail: string;
  /** Person the item is about (avatar initials). */
  person?: string;
  /** Date shown in the card footer. */
  date?: string | null;
  meter?: { pct: number; label: string; band: ScoreBand };
  actionLabel: string;
  actionUrl: string;
}

export function shortDate(v?: string | null) {
  if (!v) return "";
  try {
    return format(displayDate(v), "d MMM");
  } catch {
    return "";
  }
}

function daysLeft(expiry?: string | null) {
  if (!expiry) return null;
  return Math.ceil((new Date(expiry).getTime() - Date.now()) / 86_400_000);
}

/** "first_aid" -> "First aid", "wwcc" -> "WWCC", "Compliance Review Required" -> "Compliance review required". */
export function plainLabel(raw?: string | null) {
  const t = String(raw ?? "").replace(/_/g, " ").trim();
  if (!t) return "";
  if (!t.includes(" ") && t.length <= 5) return t.toUpperCase();
  const lower = t.toLowerCase().replace(/ndis/g, "NDIS").replace(/wwcc/g, "WWCC").replace(/cpr/g, "CPR");
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function scoreMeter(score: number | null | undefined, label = "Note score") {
  if (score == null) return undefined;
  const pct = Math.max(0, Math.min(100, Math.round(score)));
  return { pct, label, band: scoreBand(pct) };
}

function fromCredentials(alerts: CredentialAlert[]): ActionItem[] {
  return alerts.slice(0, 12).map((a, i) => {
    const d = daysLeft(a.expiry_date);
    const expired = d !== null && d <= 0;
    const sev: Severity = expired ? "critical" : d !== null && d <= 7 ? "high" : "medium";
    const credType = plainLabel(a.credential_type || a.title) || "Credential";
    // How much of the 30-day warning window is left.
    const left = d === null ? null : Math.max(0, Math.min(30, d));
    return {
      id: `cred-${a.credential_id ?? i}`,
      group: "credentials",
      severity: sev,
      tag: credType,
      title: a.full_name || "Team member",
      detail: expired
        ? `${credType} expired. They can't be rostered until it is renewed.`
        : `${credType} expires in ${d} day${d !== 1 ? "s" : ""}.`,
      person: a.full_name,
      date: a.expiry_date,
      meter:
        left === null
          ? undefined
          : {
              pct: Math.round((left / 30) * 100),
              label: expired ? "Expired" : `${d} of 30 days left`,
              band: expired ? "critical" : d! <= 7 ? "warning" : "good",
            },
      actionLabel: "Renew",
      actionUrl: a.user_id ? `/team?workerId=${a.user_id}&tab=credentials` : "/team",
    };
  });
}

function fromIncidents(incidents: Array<Record<string, unknown>>): ActionItem[] {
  return incidents
    .filter((inc) => {
      const s = String(inc.status ?? "");
      return s === "open" || s === "pending";
    })
    .slice(0, 8)
    .map((inc, i) => {
      const id = String(inc.id ?? i);
      const title = String(inc.title ?? inc.type ?? "Incident report");
      const participant = String(inc.participant_name ?? inc.participant ?? "");
      const critical = String(inc.severity ?? "") === "critical";
      const reported = String(inc.created_at ?? inc.incident_date ?? inc.date ?? "");
      return {
        id: `inc-${id}`,
        group: "incidents" as const,
        severity: (critical ? "critical" : "high") as Severity,
        tag: critical ? "Reportable" : "Incident",
        title,
        detail: participant ? `${participant}. Needs your review before it can close.` : "Needs your review before it can close.",
        person: participant || undefined,
        date: reported || null,
        actionLabel: "Review",
        actionUrl: inc.id ? `/incidents/${id}` : "/incidents",
      };
    });
}

function fromFlagged(sessions: FlaggedSession[]): ActionItem[] {
  return sessions.slice(0, 8).map((s) => {
    const cs = s.compliance_score;
    return {
      id: `flag-${s.id}`,
      group: "notes" as const,
      severity: (cs != null && cs < 60 ? "critical" : "high") as Severity,
      tag: plainLabel(s.session_type) || "Shift",
      title: shiftNoteTitle(s as ShiftNoteLike),
      detail: s.review_note ? s.review_note : "Note scored below the 85 target.",
      person: s.participant_name,
      date: s.session_date,
      meter: scoreMeter(cs),
      actionLabel: "Review",
      actionUrl: `/sessions/${s.id}`,
    };
  });
}

function fromMissingNotes(sessions: FlaggedSession[]): ActionItem[] {
  // Flagged shifts with no scored note yet.
  const noNote = sessions.filter((s) => !s.compliance_score && s.status !== "in_progress");
  return noNote.slice(0, 5).map((s) => ({
    id: `docr-${s.id}`,
    group: "notes" as const,
    severity: "medium" as Severity,
    tag: "No note",
    title: `${s.participant_name || "Shift"}: note not submitted`,
    detail: "The worker hasn't written a shift note yet.",
    person: s.participant_name,
    date: s.session_date,
    actionLabel: "Open shift",
    actionUrl: `/sessions/${s.id}`,
  }));
}

function fromWorkers(workers: CoordinatorDashboard["workers_needing_attention"]): ActionItem[] {
  return workers.slice(0, 8).map((w) => {
    const score = w.compliance_score ?? null;
    return {
      id: `worker-${w.id}`,
      group: "workers" as const,
      severity: (score != null && score < 60 ? "high" : "medium") as Severity,
      tag: plainLabel(w.reason) || "Compliance review",
      title: w.full_name,
      detail:
        w.sessions != null
          ? `${w.sessions} shift${w.sessions === 1 ? "" : "s"} recently. Average note score below target.`
          : "Average note score below target.",
      person: w.full_name,
      meter: scoreMeter(score, "Average note score"),
      actionLabel: "Open profile",
      actionUrl: "/team",
    };
  });
}

export function useCoordinatorActions(data: CoordinatorDashboard) {
  const { data: flaggedSessions = [] } = useOrgQuery(["coordinator-flagged-sessions"], {
    queryFn: getCoordinatorFlaggedSessions,
    staleTime: 60_000,
  });
  const { data: credentialData } = useOrgQuery(["coordinator-credential-alerts"], {
    queryFn: getCoordinatorCredentialAlerts,
    staleTime: 5 * 60_000,
  });

  return useMemo<ActionItem[]>(() => {
    const all = [
      ...fromCredentials(credentialData?.alerts ?? (data.credential_alerts as CredentialAlert[]) ?? []),
      ...fromIncidents(data.incident_alerts ?? []),
      ...fromFlagged(flaggedSessions.filter((s) => s.compliance_score != null && s.compliance_score < 85)),
      ...fromMissingNotes(flaggedSessions),
      ...fromWorkers(data.workers_needing_attention ?? []),
    ];
    return all.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]);
  }, [data, flaggedSessions, credentialData]);
}

export function initials(name?: string | null) {
  return (name || "?")
    .split(" ")
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

/** "Urgent" marker for critical items, as on a project board. */
export function UrgentTag() {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold" style={{ color: "var(--viz-critical-text)" }}>
      <Flag size={11} strokeWidth={2.5} />
      Urgent
    </span>
  );
}

/** Thin meter: a figure as a bar in its band colour. */
export function MiniMeter({ pct, band }: { pct: number; band: ScoreBand }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-cc-soft">
      <span className="block h-full rounded-full" style={{ width: `${Math.max(3, pct)}%`, background: BAND_COLOR[band] }} />
    </span>
  );
}

/** List view: every item as one ruled row, most urgent first. */
export function ActionQueue({ items }: { items: ActionItem[] }) {
  return (
    <ul className="divide-y divide-cc-border overflow-hidden rounded-xl border border-cc-border bg-cc-surface">
      {items.map((item) => {
        const group = GROUPS.find((g) => g.id === item.group);
        return (
          <li key={item.id}>
            <Link
              href={item.actionUrl}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-cc-soft/60 md:grid-cols-[minmax(0,1fr)_170px_140px_110px]"
            >
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-cc-text">{item.title}</span>
                    {item.severity === "critical" && <UrgentTag />}
                  </span>
                  <span className="block truncate text-xs text-cc-muted">{item.detail}</span>
                </span>
                <span className="hidden truncate text-xs text-cc-muted md:block">{group?.label}</span>
                <span className="hidden md:block">
                  {item.meter ? (
                    <span className="flex items-center gap-2">
                      <MiniMeter pct={item.meter.pct} band={item.meter.band} />
                      <span className="w-9 shrink-0 text-right text-xs font-semibold tabular-nums text-cc-text">
                        {item.group === "credentials" ? "" : `${item.meter.pct}%`}
                      </span>
                    </span>
                  ) : (
                    <span className="text-xs text-cc-muted">{shortDate(item.date)}</span>
                  )}
                </span>
                <span className="inline-flex items-center justify-end gap-1 text-xs font-semibold text-cc-text">
                  {item.actionLabel} <ArrowRight size={12} />
                </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
