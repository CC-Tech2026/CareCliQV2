import { useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import {
  createParticipantIntake,
  listParticipantIntakes,
  updateParticipantIntake,
  type EnquirySource,
  type IntakeStatus,
  type ParticipantIntake,
} from "@/services/participantIntakeService";
import { fmtDate } from "./format";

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
  const saveNotes = useMutation({
    mutationFn: () => updateParticipantIntake(intake.id, { meet_greet_notes: notes }),
    onSuccess: () => { toast({ title: "Notes saved" }); void invalidate(); },
    onError: fail,
  });

  const current = [...STAGES, ...CLOSED].find((s) => s.status === intake.status)?.label ?? intake.status;
  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle>{intake.full_name}</SheetTitle>
        <SheetDescription>{current} · received {fmtDate(intake.created_at)}</SheetDescription>
      </SheetHeader>
      <div className="mt-5 space-y-6">
        <dl className="grid grid-cols-2 gap-3 text-[13px]">
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Phone</dt><dd>{intake.phone || "—"}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Email</dt><dd className="break-words">{intake.email || "—"}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>NDIS number</dt><dd>{intake.ndis_number || "—"}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Hours a week</dt><dd>{intake.service_hours_required ?? "—"}</dd></div>
          {intake.next_meeting && (
            <div className="col-span-2"><dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Meeting</dt><dd>{intake.next_meeting.title}, {fmtDate(intake.next_meeting.event_date)}{intake.next_meeting.start_time ? ` at ${intake.next_meeting.start_time.slice(0, 5)}` : ""}</dd></div>
          )}
        </dl>

        {intake.status !== "active" && !CLOSED.some((c) => c.status === intake.status) && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-black">Move to</h3>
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

export default function OfficeOnboardingPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const openId = params.get("intake");
  const creating = params.get("new") === "1";
  const intakes = useOrgQuery(["participant-intakes", "office"], { queryFn: listParticipantIntakes });
  const all = intakes.data ?? [];
  const selected = all.find((i) => i.id === openId) ?? null;
  const close = () => navigate("/office/onboarding");

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Onboarding"
        subtitle="Referrals from first contact to a signed agreement."
        action={<Button onClick={() => navigate("/office/onboarding?new=1")}><Plus /> New enquiry</Button>}
      />
      {intakes.isError && <p className="mb-3 text-[13px]">The board couldn't be loaded.</p>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        {STAGES.map((stage) => {
          const items = all.filter((i) => i.status === stage.status);
          return (
            <section key={stage.status} className="min-w-0 rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
              <h2 className="flex items-center justify-between border-b px-3 py-2.5 text-[13px] font-black" style={{ borderColor: "var(--cc-border)" }}>
                {stage.label}
                <span className="font-semibold tabular-nums" style={{ color: "var(--cc-muted)" }}>{items.length}</span>
              </h2>
              {intakes.isLoading ? (
                <p className="px-3 py-3 text-[12px]" style={{ color: "var(--cc-muted)" }}>Loading…</p>
              ) : items.length === 0 ? (
                <p className="px-3 py-3 text-[12px]" style={{ color: "var(--cc-muted)" }}>No one here.</p>
              ) : (
                <ul className="divide-y" style={{ borderColor: "var(--cc-border)" }}>
                  {items.map((i) => (
                    <li key={i.id}>
                      <button type="button" onClick={() => navigate(`/office/onboarding?intake=${encodeURIComponent(i.id)}`)} className="w-full px-3 py-2.5 text-left hover:bg-black/[0.02]">
                        <div className="truncate text-[13px] font-semibold">{i.full_name}</div>
                        <div className="text-[11px]" style={{ color: "var(--cc-muted)" }}>Received {fmtDate(i.created_at, user?.timezone)}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      <Sheet open={!!selected || creating} onOpenChange={(o) => { if (!o) close(); }}>
        {selected && <IntakePanel key={selected.id} intake={selected} onDone={close} />}
        {creating && <NewEnquiryPanel onDone={close} />}
      </Sheet>
    </OfficeLayout>
  );
}
