import { Link, useLocation } from "wouter";
import { CalendarCheck2, CalendarClock, Inbox as InboxIcon, Plus, UserPlus, Users } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { hasWorker, listDueDates, listShifts, type DueItem, type OfficeShift } from "@/services/officeService";
import { listParticipantIntakes } from "@/services/participantIntakeService";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { Avatar, Chip, Empty, Loading, Panel, Rows, daysUntil, type Tone } from "@/components/office/OfficeKit";
import { addDays, dayKey, dueWhen, fmtDate, fmtDay, fmtTime, todayKey } from "./format";

const KIND_LABEL: Record<string, string> = { plan_end: "Plan ends", review: "Plan review", bsp_review: "BSP review" };

function dueTone(days: number): Tone {
  if (days < 0) return "red";
  if (days <= 7) return "amber";
  return "neutral";
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** One plain sentence: what needs the coordinator today. */
function briefing(unassigned: number, referrals: number, overdue: number) {
  const parts: string[] = [];
  if (unassigned) parts.push(`${plural(unassigned, "shift", "shifts")} this week ${unassigned === 1 ? "needs" : "need"} a worker`);
  if (referrals) parts.push(`${plural(referrals, "referral is", "referrals are")} waiting`);
  if (overdue) parts.push(`${plural(overdue, "plan date has", "plan dates have")} passed`);
  if (parts.length === 0) return "Nothing needs you right now.";
  const last = parts.pop()!;
  const text = parts.length ? `${parts.join(", ")} and ${last}` : last;
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

function shortDay(value: string, tz?: string) {
  return new Date(value).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: tz });
}

function ShiftRow({ s, tz, showDay }: { s: OfficeShift; tz?: string; showDay?: boolean }) {
  const assigned = hasWorker(s);
  return (
    <li>
      <Link
        href={`/office/roster?shift=${encodeURIComponent(s.id)}`}
        className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--cc-soft)]"
      >
        <div className="w-[92px] shrink-0 text-[12px] leading-tight tabular-nums" style={{ color: "var(--cc-muted)" }}>
          {showDay && <div className="font-semibold" style={{ color: "var(--cc-text)" }}>{shortDay(s.scheduled_start, tz)}</div>}
          {fmtTime(s.scheduled_start, tz)}
          {!showDay && s.scheduled_end ? ` to ${fmtTime(s.scheduled_end, tz)}` : ""}
        </div>
        <Avatar name={s.participant_name} size={30} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold">{s.participant_name}</div>
          <div className="truncate text-[12px]" style={{ color: "var(--cc-muted)" }}>
            {assigned ? `With ${s.worker_name}` : "No worker yet"}
          </div>
        </div>
        {!assigned ? (
          <Chip tone="amber">Needs a worker</Chip>
        ) : s.cannot_attend_reason ? (
          <Chip tone="amber">Can't make it</Chip>
        ) : s.status === "in_progress" ? (
          <Chip tone="sky">On now</Chip>
        ) : s.status === "completed" ? (
          <Chip tone="green">Done</Chip>
        ) : null}
      </Link>
    </li>
  );
}

function DueRow({ item, today }: { item: DueItem; today: string }) {
  const days = daysUntil(item.due_date, today) ?? item.days_left;
  return (
    <li>
      <Link
        href={`/office/participants?id=${encodeURIComponent(item.participant_id)}`}
        className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--cc-soft)]"
      >
        <Avatar name={item.participant_name} size={30} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold">{item.participant_name}</div>
          <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>
            {KIND_LABEL[item.kind] ?? item.label} · {fmtDate(item.due_date)}
          </div>
        </div>
        <Chip tone={dueTone(days)}>{dueWhen(days)}</Chip>
      </Link>
    </li>
  );
}

export default function OfficeTodayPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const tz = user?.timezone;
  const today = todayKey(tz);
  const due = useOrgQuery(["office", "due-dates", 30], { queryFn: () => listDueDates(30) });
  const intakes = useOrgQuery(["participant-intakes", "office"], { queryFn: listParticipantIntakes });
  const shifts = useOrgQuery(["office", "shifts", today, "7d"], { queryFn: () => listShifts(today, addDays(today, 7)) });

  const live = (shifts.data ?? []).filter((s) => s.status !== "cancelled");
  const todays = live.filter((s) => dayKey(s.scheduled_start, tz) === today).sort((a, b) => a.scheduled_start.localeCompare(b.scheduled_start));
  const unassigned = live
    .filter((s) => !hasWorker(s) && dayKey(s.scheduled_start, tz) !== today)
    .sort((a, b) => a.scheduled_start.localeCompare(b.scheduled_start));
  const cannotAttend = live.filter((s) => s.cannot_attend_reason);
  const unassignedAll = live.filter((s) => !hasWorker(s)).length;
  const waiting = (intakes.data ?? [])
    .filter((i) => i.status === "enquiry" || i.status === "screening")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const dueItems = [...(due.data ?? [])].sort((a, b) => a.days_left - b.days_left);
  const overdue = dueItems.filter((d) => d.days_left < 0).length;
  const hour = new Date().getHours();
  const greeting = `Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}${user?.full_name ? `, ${user.full_name.split(" ")[0]}` : ""}`;
  const loaded = !shifts.isLoading && !intakes.isLoading && !due.isLoading;

  return (
    <OfficeLayout>
      <OfficePageTitle
        eyebrow={fmtDay(new Date().toISOString(), tz)}
        title={greeting}
        subtitle={loaded ? briefing(unassignedAll, waiting.length, overdue) : undefined}
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => navigate("/office/roster?new=1")}><Plus /> Book a shift</Button>
            <Button onClick={() => navigate("/office/onboarding?new=1")}><UserPlus /> New enquiry</Button>
          </div>
        }
      />

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="min-w-0 space-y-4 lg:col-span-3">
          <Panel title="Today" count={todays.length} link={{ href: "/office/roster", label: "Open roster" }}>
            {shifts.isLoading ? <Loading text="Loading today's shifts" /> : shifts.isError ? (
              <Empty compact title="Shifts couldn't be loaded" text="Refresh the page to try again." />
            ) : todays.length === 0 ? (
              <Empty compact icon={CalendarCheck2} title="Nothing booked today" text="Shifts booked for today show here, with who's working." />
            ) : (
              <Rows>{todays.map((s) => <ShiftRow key={s.id} s={s} tz={tz} />)}</Rows>
            )}
          </Panel>

          <Panel title="Needs a worker this week" count={unassigned.length} link={{ href: "/office/roster", label: "Open roster" }}>
            {shifts.isLoading ? <Loading /> : unassigned.length === 0 ? (
              <Empty compact icon={Users} title="Every shift has a worker" text="For the next seven days." />
            ) : (
              <Rows>{unassigned.slice(0, 8).map((s) => <ShiftRow key={s.id} s={s} tz={tz} showDay />)}</Rows>
            )}
            {cannotAttend.length > 0 && (
              <p className="border-t px-4 py-2.5 text-[12px] font-semibold" style={{ borderColor: "var(--cc-border)", color: "var(--cc-amber)" }}>
                {plural(cannotAttend.length, "worker has", "workers have")} said they can't make a shift this week.
              </p>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Panel title="Referrals waiting" count={waiting.length} link={{ href: "/office/onboarding", label: "Open board" }}>
            {intakes.isLoading ? <Loading /> : waiting.length === 0 ? (
              <Empty compact icon={InboxIcon} title="No one waiting" text="New enquiries and people in screening show here." />
            ) : (
              <Rows>
                {waiting.slice(0, 6).map((i) => {
                  const days = -(daysUntil(dayKey(i.created_at, tz), today) ?? 0);
                  return (
                    <li key={i.id}>
                      <Link
                        href={`/office/onboarding?intake=${encodeURIComponent(i.id)}`}
                        className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--cc-soft)]"
                      >
                        <Avatar name={i.full_name} size={30} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold">{i.full_name}</div>
                          <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>{i.status === "enquiry" ? "Enquiry" : "Screening"}</div>
                        </div>
                        <Chip tone={days > 7 ? "amber" : "neutral"}>{days <= 0 ? "Today" : `Waiting ${days} day${days === 1 ? "" : "s"}`}</Chip>
                      </Link>
                    </li>
                  );
                })}
              </Rows>
            )}
          </Panel>

          <Panel title="Plans and reviews" count={dueItems.length}>
            {due.isLoading ? <Loading /> : due.isError ? (
              <Empty compact title="Dates couldn't be loaded" />
            ) : dueItems.length === 0 ? (
              <Empty compact icon={CalendarClock} title="Nothing due in the next 30 days" text="Plan ends, plan reviews and BSP reviews show here." />
            ) : (
              <Rows>{dueItems.slice(0, 8).map((d) => <DueRow key={`${d.kind}-${d.participant_id}-${d.due_date}`} item={d} today={today} />)}</Rows>
            )}
          </Panel>
        </div>
      </div>
    </OfficeLayout>
  );
}
