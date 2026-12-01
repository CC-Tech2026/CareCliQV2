import { useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, Search } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { Avatar, Chip, Empty, Panel, Rows, daysUntil } from "@/components/office/OfficeKit";
import {
  createParticipantIntake,
  listParticipantIntakes,
  updateParticipantIntake,
  type EnquirySource,
  type IntakeStatus,
  type ParticipantIntake,
} from "@/services/participantIntakeService";
import { dayKey, fmtDate, todayKey } from "./format";

// The stages a practice coordinator moves people through. Activation
// (making them a participant) is done by a coordinator or the director.
const STAGES: { status: IntakeStatus; label: string }[] = [
  { status: "enquiry", label: "Enquiry" },
  { status: "screening", label: "Screening" },
  { status: "meet_greet", label: "Meet & Greet" },
  { status: "awaiting_signatures", label: "Agreement out for signing" },
  { status: "signed", label: "Signed, ready to start" },
];
const CLOSED: { status: IntakeStatus; label: string; reason: "decline_reason" | "withdrawn_reason" }[] = [
  { status: "declined", label: "Declined", reason: "decline_reason" },
  { status: "withdrawn", label: "Withdrawn", reason: "withdrawn_reason" },
];
const SOURCES: { value: EnquirySource; label: string }[] = [
  { value: "phone_call", label: "Phone call" },
  { value: "email", label: "Email" },
  { value: "coordinator_referral", label: "Support coordinator" },
  { value: "online_form", label: "Online form" },
];

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("participant-intakes") });
}

function IntakePanel({ intake, onDone }: { intake: ParticipantIntake; onDone: () => void }) {
  const { toast } = useToast();
  const invalidate = useInvalidate();
  const [next, setNext] = useState<IntakeStatus | "">("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState(intake.meet_greet_notes ?? "");
  const closing = CLOSED.find((c) => c.status === next);
  const fail = (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" });

  const move = useMutation({
    mutationFn: () =>
      updateParticipantIntake(intake.id, {
        status: next as IntakeStatus,
        ...(closing ? { [closing.reason]: reason.trim() } : {}),
      }),
    onSuccess: () => { toast({ title: "Moved" }); void invalidate(); onDone(); },
    onError: fail,
  });
  const advance = useMutation({
    mutationFn: () => updateParticipantIntake(intake.id, { status: STAGES[STAGES.findIndex((s) => s.status === intake.status) + 1].status }),
    onSuccess: () => { toast({ title: "Moved to the next stage" }); void invalidate(); onDone(); },
    onError: fail,
  });
  const saveNotes = useMutation({
    mutationFn: () => updateParticipantIntake(intake.id, { meet_greet_notes: notes }),
    onSuccess: () => { toast({ title: "Notes saved" }); void invalidate(); },
    onError: fail,
  });

  const current = [...STAGES, ...CLOSED].find((s) => s.status === intake.status)?.label ?? intake.status;
  const stageIndex = STAGES.findIndex((s) => s.status === intake.status);
  const nextStage = stageIndex >= 0 && stageIndex < STAGES.length - 1 ? STAGES[stageIndex + 1] : null;
  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3">
          <Avatar name={intake.full_name} size={40} />
          {intake.full_name}
        </SheetTitle>
        <SheetDescription>{current} · received {fmtDate(intake.created_at)}</SheetDescription>
      </SheetHeader>
      <div className="mt-5 space-y-6">
        {stageIndex >= 0 && (
          <ol className="flex items-center gap-1" aria-label="Stages">
            {STAGES.map((st, idx) => {
              const done = idx < stageIndex;
              const here = idx === stageIndex;
              return (
                <li key={st.status} className="flex min-w-0 flex-1 flex-col gap-1">
                  <span
                    className="h-1.5 rounded-full"
                    style={{ background: done || here ? "var(--cc-brand-purple)" : "var(--cc-soft)", opacity: done ? 0.45 : 1 }}
                  />
                  <span
                    className="truncate text-[10.5px] font-semibold"
                    style={{ color: here ? "var(--cc-brand-purple)" : "var(--cc-muted)" }}
                    aria-current={here ? "step" : undefined}
                  >
                    {done && <Check size={10} className="mr-0.5 inline" aria-hidden />}
                    {st.label}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {nextStage && (
          <Button className="w-full" loading={advance.isPending} onClick={() => advance.mutate()}>
            Move to {nextStage.label}
          </Button>
        )}
        <dl className="grid grid-cols-2 gap-3 text-[13px]">
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Phone</dt><dd>{intake.phone || <span style={{ color: "var(--cc-muted)" }}>Not given</span>}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Email</dt><dd className="break-words">{intake.email || <span style={{ color: "var(--cc-muted)" }}>Not given</span>}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>NDIS number</dt><dd>{intake.ndis_number || <span style={{ color: "var(--cc-muted)" }}>Not given</span>}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Hours a week</dt><dd>{intake.service_hours_required ?? <span style={{ color: "var(--cc-muted)" }}>Not given</span>}</dd></div>
          {intake.next_meeting && (
            <div className="col-span-2"><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Meeting</dt><dd>{intake.next_meeting.title}, {fmtDate(intake.next_meeting.event_date)}{intake.next_meeting.start_time ? ` at ${intake.next_meeting.start_time.slice(0, 5)}` : ""}</dd></div>
          )}
        </dl>

        {intake.status !== "active" && !CLOSED.some((c) => c.status === intake.status) && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-black">{nextStage ? "Or move to another stage" : "Move to"}</h3>
            <select
              id="intake-next"
              aria-label="Next stage"
              className="h-9 w-full rounded-md border bg-transparent px-3 text-sm"
              style={{ borderColor: "var(--cc-border)" }}
              value={next}
              onChange={(e) => setNext(e.target.value as IntakeStatus)}
            >
              <option value="">Choose a stage</option>
              {STAGES.filter((s) => s.status !== intake.status).map((s) => <option key={s.status} value={s.status}>{s.label}</option>)}
              {CLOSED.map((s) => <option key={s.status} value={s.status}>{s.label}</option>)}
            </select>
            {closing && (
              <div className="space-y-1">
                <Label htmlFor="intake-reason">Reason</Label>
                <Input id="intake-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why it's closing" />
              </div>
            )}
            <Button disabled={!next || (!!closing && !reason.trim())} loading={move.isPending} onClick={() => move.mutate()}>Move</Button>
            {intake.status === "signed" && (
              <p className="text-[12px]" style={{ color: "var(--cc-muted)" }}>A coordinator or the director makes them an active participant.</p>
            )}
          </section>
        )}

        <section className="space-y-2">
          <Label htmlFor="intake-notes" className="text-[13px] font-black">Meet &amp; Greet notes</Label>
          <Textarea id="intake-notes" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
          <Button size="sm" variant="outline" loading={saveNotes.isPending} disabled={notes === (intake.meet_greet_notes ?? "")} onClick={() => saveNotes.mutate()}>
            Save notes
          </Button>
        </section>
      </div>
    </SheetContent>
  );
}

function NewEnquiryPanel({ onDone }: { onDone: () => void }) {
  const { toast } = useToast();
  const invalidate = useInvalidate();
  const [form, setForm] = useState({ full_name: "", date_of_birth: "", phone: "", email: "", ndis_number: "", source: "phone_call" as EnquirySource, notes: "" });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const create = useMutation({
    mutationFn: () =>
      createParticipantIntake({
        full_name: form.full_name.trim(),
        phone: form.phone.trim() || undefined,
        email: form.email.trim() || undefined,
        ndis_number: form.ndis_number.trim() || undefined,
        source: form.source,
        web_intake: {
          submitted_at: new Date().toISOString(),
          date_of_birth: form.date_of_birth,
          referral_source: form.source,
          ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        },
      }),
    onSuccess: () => { toast({ title: "Enquiry added" }); void invalidate(); onDone(); },
    onError: (e: Error) => toast({ title: "Not added", description: e.message, variant: "destructive" }),
  });

  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle>New enquiry</SheetTitle>
        <SheetDescription>Someone asking about support. A name and date of birth are enough to start.</SheetDescription>
      </SheetHeader>
      <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); if (form.full_name.trim() && form.date_of_birth) create.mutate(); }}>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label htmlFor="enq-name">Name</Label><Input id="enq-name" value={form.full_name} onChange={set("full_name")} required /></div>
          <div className="space-y-1"><Label htmlFor="enq-dob">Date of birth</Label><Input id="enq-dob" type="date" value={form.date_of_birth} onChange={set("date_of_birth")} required /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label htmlFor="enq-phone">Phone</Label><Input id="enq-phone" type="tel" value={form.phone} onChange={set("phone")} /></div>
          <div className="space-y-1"><Label htmlFor="enq-email">Email</Label><Input id="enq-email" type="email" value={form.email} onChange={set("email")} /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label htmlFor="enq-ndis">NDIS number</Label><Input id="enq-ndis" value={form.ndis_number} onChange={set("ndis_number")} /></div>
          <div className="space-y-1">
            <Label htmlFor="enq-source">How they reached us</Label>
            <select id="enq-source" className="h-9 w-full rounded-md border bg-transparent px-3 text-sm" style={{ borderColor: "var(--cc-border)" }} value={form.source} onChange={set("source")}>
              {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
        </div>
        <div className="space-y-1"><Label htmlFor="enq-notes">Notes</Label><Textarea id="enq-notes" rows={3} value={form.notes} onChange={set("notes")} /></div>
        <Button type="submit" disabled={!form.full_name.trim() || !form.date_of_birth} loading={create.isPending}>Add enquiry</Button>
      </form>
    </SheetContent>
  );
}

const SOURCE_LABEL: Record<string, string> = Object.fromEntries(SOURCES.map((s) => [s.value, s.label]));

function waitingDays(createdAt: string, today: string, tz?: string) {
  return Math.max(0, -(daysUntil(dayKey(createdAt, tz), today) ?? 0));
}

function IntakeCard({ intake, today, tz, onOpen }: { intake: ParticipantIntake; today: string; tz?: string; onOpen: () => void }) {
  const early = intake.status === "enquiry" || intake.status === "screening";
  const days = waitingDays(intake.created_at, today, tz);
  const source = SOURCE_LABEL[intake.source] ?? null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full rounded-xl border px-3 py-2.5 text-left transition-colors hover:border-[var(--cc-brand-purple)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cc-plum)]"
      style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}
    >
      <div className="flex items-center gap-2.5">
        <Avatar name={intake.full_name} size={28} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold">{intake.full_name}</div>
          <div className="truncate text-[11.5px]" style={{ color: "var(--cc-muted)" }}>
            {source ? `${source} · ` : ""}
            {fmtDate(intake.created_at, tz).replace(/ \d{4}$/, "")}
          </div>
        </div>
      </div>
      {(early || intake.next_meeting) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {early && <Chip tone={days > 7 ? "amber" : "neutral"}>{days === 0 ? "New today" : `Waiting ${days} day${days === 1 ? "" : "s"}`}</Chip>}
          {intake.next_meeting && (
            <Chip tone="purple">
              Meeting {fmtDate(intake.next_meeting.event_date).replace(/ \d{4}$/, "")}
            </Chip>
          )}
        </div>
      )}
    </button>
  );
}

export default function OfficeOnboardingPage() {
  const { user } = useAuth();
  const tz = user?.timezone;
  const today = todayKey(tz);
  const [, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const openId = params.get("intake");
  const creating = params.get("new") === "1";
  const [term, setTerm] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const intakes = useOrgQuery(["participant-intakes", "office"], { queryFn: listParticipantIntakes });
  const all = intakes.data ?? [];
  const q = term.trim().toLowerCase();
  const matches = (i: ParticipantIntake) => !q || [i.full_name, i.phone, i.email, i.ndis_number].some((v) => (v ?? "").toLowerCase().includes(q));
  const selected = all.find((i) => i.id === openId) ?? null;
  const close = () => navigate("/office/onboarding");
  const open = (id: string) => navigate(`/office/onboarding?intake=${encodeURIComponent(id)}`);
  const closed = all.filter((i) => CLOSED.some((c) => c.status === i.status) && matches(i));
  const inProgress = all.filter((i) => STAGES.some((s) => s.status === i.status)).length;

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Onboarding"
        info="Referrals from first contact to a signed service agreement. Open someone to move them to the next stage. A coordinator or the director makes them an active participant once they've signed."
        subtitle={intakes.isLoading ? undefined : `${inProgress} in progress`}
        action={<Button onClick={() => navigate("/office/onboarding?new=1")}><Plus /> New enquiry</Button>}
      />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--cc-muted)" }} />
          <Input id="office-intake-search" aria-label="Search referrals" placeholder="Name, phone or NDIS number" className="pl-9" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        {all.some((i) => CLOSED.some((c) => c.status === i.status)) && (
          <button
            type="button"
            aria-pressed={showClosed}
            onClick={() => setShowClosed((v) => !v)}
            className="min-h-8 rounded-full px-3 text-[12.5px] font-semibold hover:bg-[var(--cc-soft)]"
            style={{ color: "var(--cc-muted)" }}
          >
            {showClosed ? "Hide" : "Show"} declined and withdrawn
          </button>
        )}
      </div>

      {intakes.isError && <p className="mb-3 text-[13px]">The board couldn't be loaded. Refresh the page to try again.</p>}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {STAGES.map((stage) => {
          const items = all.filter((i) => i.status === stage.status && matches(i)).sort((a, b) => a.created_at.localeCompare(b.created_at));
          return (
            <section key={stage.status} className="flex min-w-0 flex-col rounded-2xl p-2" style={{ background: "var(--cc-soft)" }} aria-label={stage.label}>
              <h2 className="flex items-center justify-between gap-2 px-1.5 pb-2 pt-1 text-[12.5px] font-black">
                <span className="truncate">{stage.label}</span>
                <span className="rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums" style={{ background: "var(--cc-surface)", color: "var(--cc-muted)" }}>
                  {items.length}
                </span>
              </h2>
              <div className="flex min-h-[120px] flex-1 flex-col gap-1.5">
                {intakes.isLoading ? (
                  <div className="h-16 animate-pulse rounded-xl" style={{ background: "var(--cc-surface)" }} />
                ) : items.length === 0 ? (
                  <p className="flex flex-1 items-center justify-center rounded-xl border border-dashed px-2 py-4 text-center text-[12px]" style={{ borderColor: "var(--cc-border)", color: "var(--cc-muted)" }}>
                    {q ? "No match" : "No one at this stage"}
                  </p>
                ) : (
                  items.map((i) => <IntakeCard key={i.id} intake={i} today={today} tz={tz} onOpen={() => open(i.id)} />)
                )}
              </div>
            </section>
          );
        })}
      </div>

      {showClosed && (
        <div className="mt-4">
          <Panel title="Declined and withdrawn" count={closed.length}>
            {closed.length === 0 ? (
              <Empty compact title="No one here" />
            ) : (
              <Rows>
                {closed.map((i) => {
                  const c = CLOSED.find((x) => x.status === i.status);
                  const why = c ? (i[c.reason] as string | undefined) : undefined;
                  return (
                    <li key={i.id}>
                      <button type="button" onClick={() => open(i.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--cc-soft)]">
                        <Avatar name={i.full_name} size={28} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold">{i.full_name}</div>
                          <div className="truncate text-[12px]" style={{ color: "var(--cc-muted)" }}>{why || "No reason recorded"}</div>
                        </div>
                        <Chip>{c?.label ?? i.status}</Chip>
                      </button>
                    </li>
                  );
                })}
              </Rows>
            )}
          </Panel>
        </div>
      )}

      <Sheet open={!!selected || creating} onOpenChange={(o) => { if (!o) close(); }}>
        {selected && <IntakePanel key={selected.id} intake={selected} onDone={close} />}
        {creating && <NewEnquiryPanel onDone={close} />}
      </Sheet>
    </OfficeLayout>
  );
}
