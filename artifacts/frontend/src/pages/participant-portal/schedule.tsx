import { appZone } from "@/lib/datetime";
import { useEffect, useState } from "react";
import { AlertTriangle, CalendarDays, User } from "lucide-react";
import { ParticipantPortalShell } from "@/components/participant-portal/ParticipantPortalShell";
import { useViewingParticipant } from "@/components/participant-portal/ParticipantPortalContext";
import { listMyShifts, type ParticipantShift } from "@/services/participantPortalService";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const SURFACE = "var(--cc-surface)";
const AMBER = "#9A5B0A";
const AMBER_SOFT = "#FBF2E6";

const STATUS: Record<ParticipantShift["status"], { label: string; dot: string }> = {
  scheduled: { label: "Booked", dot: "var(--cc-brand-purple)" },
  in_progress: { label: "Happening now", dot: "var(--viz-good)" },
  completed: { label: "Done", dot: "var(--viz-good)" },
  cancelled: { label: "Cancelled", dot: "var(--cc-muted)" },
};

function dayParts(value: string) {
  const opts = { timeZone: appZone() } as const;
  const d = new Date(value);
  return {
    weekday: d.toLocaleDateString("en-AU", { ...opts, weekday: "short" }),
    day: d.toLocaleDateString("en-AU", { ...opts, day: "numeric" }),
    month: d.toLocaleDateString("en-AU", { ...opts, month: "short" }),
  };
}

function hoursBetween(start: string, end: string) {
  const mins = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000);
  if (mins <= 0) return "";
  const h = Math.floor(mins / 60), m = mins % 60;
  return [h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
}

function formatDay(value: string) {
  return new Date(value).toLocaleDateString("en-AU", { timeZone: appZone(), weekday: "long", day: "numeric", month: "long" });
}

function formatTime(value: string) {
  return new Date(value).toLocaleTimeString("en-AU", { timeZone: appZone(), hour: "numeric", minute: "2-digit" });
}

const startOf = (s: ParticipantShift) => new Date(s.scheduled_start).getTime();

export default function ParticipantSchedulePage() {
  const { participantId } = useViewingParticipant();
  const [shifts, setShifts] = useState<ParticipantShift[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!participantId) return;
    let cancelled = false;
    setShifts(null);
    setLoadError(null);
    listMyShifts(participantId)
      .then((data) => { if (!cancelled) setShifts(data); })
      .catch((e) => {
        if (cancelled) return;
        setLoadError(e instanceof Error ? e.message : "Could not load your schedule.");
        setShifts([]);
      });
    return () => { cancelled = true; };
  }, [participantId]);

  const now = Date.now();
  // A visit stays "upcoming" until it ends, so one that's under way isn't
  // filed as past. Soonest first for what's coming up; most recent first for what's done.
  const isAhead = (s: ParticipantShift) => s.status === "in_progress" || new Date(s.scheduled_end).getTime() >= now;
  const upcoming = (shifts ?? []).filter(isAhead).sort((a, b) => startOf(a) - startOf(b));
  const past = (shifts ?? []).filter((s) => !isAhead(s)).sort((a, b) => startOf(b) - startOf(a));

  return (
    <ParticipantPortalShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>Support schedule</h1>
          <p className="mt-1 text-sm" style={{ color: MUTED }}>When your support team is coming, and the visits that have already happened.</p>
        </div>

        {loadError && (
          <div className="flex items-center gap-2 rounded-xl border p-4" style={{ borderColor: AMBER, background: AMBER_SOFT }}>
            <AlertTriangle size={15} style={{ color: AMBER }} className="shrink-0" />
            <p className="text-[13px] font-bold" style={{ color: AMBER }}>Couldn't load your schedule: {loadError}</p>
          </div>
        )}

        <ShiftSection title="Upcoming" shifts={upcoming} loading={shifts === null} emptyLabel="No upcoming support scheduled yet." />
        <ShiftSection title="Past" shifts={past} loading={shifts === null} emptyLabel="Completed support sessions will appear here." />
      </div>
    </ParticipantPortalShell>
  );
}

function ShiftSection({ title, shifts, loading, emptyLabel }: { title: string; shifts: ParticipantShift[]; loading: boolean; emptyLabel: string }) {
  return (
    <section className="space-y-2.5">
      <h2 className="flex items-baseline gap-2 text-base font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>
        {title}
        {!loading && shifts.length > 0 && <span className="text-sm font-normal" style={{ color: MUTED }}>{shifts.length}</span>}
      </h2>
      <ul className="divide-y divide-[var(--cc-border)] overflow-hidden rounded-xl border" style={{ borderColor: BORDER, background: SURFACE }}>
        {loading ? (
          <li className="p-5">
            <div className="h-10 animate-pulse rounded-lg" style={{ background: "var(--cc-soft)" }} />
          </li>
        ) : shifts.length === 0 ? (
          <li className="flex items-center justify-center gap-2 p-6 text-center text-sm" style={{ color: MUTED }}>
            <CalendarDays size={16} /> {emptyLabel}
          </li>
        ) : (
          shifts.map((shift) => {
            const cancelled = shift.status === "cancelled";
            const ended = new Date(shift.scheduled_end).getTime() < Date.now();
            // Past its end time but nobody has marked it done yet.
            const status = shift.status === "scheduled" && ended ? { label: "Not updated yet", dot: "var(--viz-warning)" } : STATUS[shift.status];
            const d = dayParts(shift.scheduled_start);
            const length = hoursBetween(shift.scheduled_start, shift.scheduled_end);
            return (
              <li key={shift.id} className="grid grid-cols-[52px_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[52px_minmax(0,1fr)_auto] sm:px-5">
                <span
                  className="flex flex-col items-center rounded-lg border py-1 leading-tight"
                  style={{ borderColor: BORDER, opacity: cancelled ? 0.6 : 1 }}
                  aria-label={formatDay(shift.scheduled_start)}
                >
                  <span className="text-[11px] font-medium" style={{ color: MUTED }}>{d.weekday}</span>
                  <span className="text-base font-semibold tabular-nums" style={{ color: TEXT }}>{d.day}</span>
                  <span className="text-[11px]" style={{ color: MUTED }}>{d.month}</span>
                </span>
                <span className="min-w-0">
                  <span className={`block text-sm font-semibold ${cancelled ? "line-through" : ""}`} style={{ color: TEXT }}>
                    {formatTime(shift.scheduled_start)} to {formatTime(shift.scheduled_end)}
                    {length && <span className="font-normal" style={{ color: MUTED }}> · {length}</span>}
                  </span>
                  {shift.worker_name && (
                    <span className="mt-0.5 flex items-center gap-1.5 truncate text-[13px]" style={{ color: MUTED }}>
                      <User size={13} className="shrink-0" /> {shift.worker_name}
                    </span>
                  )}
                  <span className="mt-1 inline-flex items-center gap-1.5 text-xs sm:hidden" style={{ color: MUTED }}>
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: status.dot }} />
                    {status.label}
                  </span>
                </span>
                <span className="hidden items-center gap-1.5 text-xs font-medium sm:inline-flex" style={{ color: TEXT }}>
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: status.dot }} />
                  {status.label}
                </span>
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}
