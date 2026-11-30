import { Link } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { hasWorker, listDueDates, listShifts, type DueItem } from "@/services/officeService";
import { listParticipantIntakes } from "@/services/participantIntakeService";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { addDays, dueWhen, fmtDate, fmtDay, fmtTime, todayKey } from "./format";

const KIND_TONE: Record<string, string> = {
  plan_end: "var(--cc-plum)",
  review: "var(--cc-sky, #0369A1)",
  bsp_review: "var(--cc-coral, #7C3AED)",
};

function Section({ title, count, children, link }: { title: string; count?: number; children: React.ReactNode; link?: { href: string; label: string } }) {
  return (
    <section className="rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: "var(--cc-border)" }}>
        <h2 className="text-[14px] font-black">
          {title}
          {count !== undefined && <span className="ml-2 font-semibold tabular-nums" style={{ color: "var(--cc-muted)" }}>{count}</span>}
        </h2>
        {link && <Link href={link.href} className="text-[12px] font-semibold" style={{ color: "var(--cc-plum)" }}>{link.label}</Link>}
      </div>
      <div className="divide-y" style={{ borderColor: "var(--cc-border)" }}>{children}</div>
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-4 py-5 text-[13px]" style={{ color: "var(--cc-muted)" }}>{text}</p>;
}

function DueRow({ item }: { item: DueItem }) {
  const overdue = item.days_left < 0;
  return (
    <Link
      href={`/office/participants?id=${encodeURIComponent(item.participant_id)}`}
      className="flex items-center gap-3 px-4 py-2.5 hover:bg-black/[0.02]"
    >
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: KIND_TONE[item.kind] }} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold">{item.participant_name}</div>
        <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>{item.label} · {fmtDate(item.due_date)}</div>
      </div>
      <span
        className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold"
        style={{ background: overdue ? "#FDEEF2" : "var(--cc-soft)", color: overdue ? "#9F1239" : "var(--cc-text)" }}
      >
        {dueWhen(item.days_left)}
      </span>
    </Link>
  );
}

export default function OfficeTodayPage() {
  const { user } = useAuth();
  const tz = user?.timezone;
  const today = todayKey(tz);
  const due = useOrgQuery(["office", "due-dates", 30], { queryFn: () => listDueDates(30) });
  const intakes = useOrgQuery(["participant-intakes", "office"], { queryFn: listParticipantIntakes });
  const shifts = useOrgQuery(["office", "shifts", today, "7d"], { queryFn: () => listShifts(today, addDays(today, 7)) });

  const newReferrals = (intakes.data ?? []).filter((i) => i.status === "enquiry" || i.status === "screening");
  const unassigned = (shifts.data ?? [])
    .filter((s) => s.status !== "cancelled" && !hasWorker(s))
    .sort((a, b) => a.scheduled_start.localeCompare(b.scheduled_start));
  const cannotAttend = (shifts.data ?? []).filter((s) => s.cannot_attend_reason && s.status !== "cancelled");

  return (
    <OfficeLayout>
      <OfficePageTitle
        title={`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}${user?.full_name ? `, ${user.full_name.split(" ")[0]}` : ""}`}
        subtitle={fmtDay(new Date().toISOString(), tz)}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Shifts needing a worker" count={unassigned.length} link={{ href: "/office/roster", label: "Open roster" }}>
          {shifts.isLoading ? <Empty text="Loading shifts…" /> : unassigned.length === 0 ? (
            <Empty text="Every shift in the next 7 days has a worker." />
          ) : (
            unassigned.slice(0, 8).map((s) => (
              <Link key={s.id} href={`/office/roster?shift=${encodeURIComponent(s.id)}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-black/[0.02]">
                <div className="w-28 shrink-0 text-[12px] tabular-nums" style={{ color: "var(--cc-muted)" }}>
                  {fmtDate(s.scheduled_start, tz).replace(/ \d{4}$/, "")} {fmtTime(s.scheduled_start, tz)}
                </div>
                <div className="min-w-0 flex-1 truncate text-[13px] font-semibold">{s.participant_name}</div>
              </Link>
            ))
          )}
          {cannotAttend.length > 0 && (
            <p className="px-4 py-2.5 text-[12px] font-semibold" style={{ color: "#B45309" }}>
              {cannotAttend.length} worker{cannotAttend.length === 1 ? " has" : "s have"} said they can't make a shift this week.
            </p>
          )}
        </Section>

        <Section title="Due in the next 30 days" count={due.data?.length} >
          {due.isLoading ? <Empty text="Loading due dates…" /> : due.isError ? <Empty text="Due dates couldn't be loaded." /> : (due.data ?? []).length === 0 ? (
            <Empty text="No plan ends, reviews or BSP reviews in the next 30 days." />
          ) : (
            (due.data ?? []).slice(0, 10).map((item) => <DueRow key={`${item.kind}-${item.participant_id}-${item.due_date}`} item={item} />)
          )}
        </Section>

        <Section title="New referrals" count={newReferrals.length} link={{ href: "/office/onboarding", label: "Open board" }}>
          {intakes.isLoading ? <Empty text="Loading referrals…" /> : newReferrals.length === 0 ? (
            <Empty text="No new referrals waiting." />
          ) : (
            newReferrals.slice(0, 8).map((i) => (
              <Link key={i.id} href={`/office/onboarding?intake=${encodeURIComponent(i.id)}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-black/[0.02]">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold">{i.full_name}</div>
                  <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>
                    {i.status === "enquiry" ? "Enquiry" : "Screening"} · received {fmtDate(i.created_at, tz)}
                  </div>
                </div>
              </Link>
            ))
          )}
        </Section>
      </div>
    </OfficeLayout>
  );
}
