/**
 * Appointments: clients seeing a practitioner, booked by the office.
 * Day view has a column per practitioner on a time grid; clicking an empty
 * slot books with that person at that time. Week view lists each day.
 * Backend: backend/app/api/appointments.py (migration 281).
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Plus, UserRoundCog, Users, Video } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { Avatar, Chip, Empty, FilterChips, Loading, type Tone } from "@/components/office/OfficeKit";
import {
  AppointmentClash,
  DELIVERY_LABEL,
  FUNDING_LABEL,
  SERVICE_LABEL,
  STATUS_LABEL,
  bookAppointment,
  changeAppointment,
  getAppointmentsSetup,
  listAppointments,
  listOfficeParticipants,
  type Appointment,
  type AppointmentChange,
  type AppointmentInput,
  type DeliveryMode,
  type FundingSource,
  type OrganizationService,
  type Practitioner,
  type ServiceType,
} from "@/services/officeService";
import { addDays, dayKey, fmtDate, fmtDay, fmtTime, inputDay, inputTime, localIso, todayKey, weekStart } from "./format";

const DAY_START = 7; // 7 am
const DAY_END = 19; // 7 pm
const HOUR_PX = 56;
const LENGTHS = [30, 45, 50, 60, 90, 120, 180];

/** Colour by who pays, so the day reads at a glance. */
const FUNDING_TONE: Record<FundingSource, { bg: string; fg: string }> = {
  ndis: { bg: "var(--cc-brand-purple-soft)", fg: "var(--cc-brand-purple)" },
  medicare: { bg: "var(--cc-sky-tint)", fg: "var(--cc-sky)" },
  private: { bg: "var(--cc-amber-tint)", fg: "var(--cc-amber)" },
  organisation: { bg: "var(--cc-status-success-bg)", fg: "var(--cc-status-success)" },
};
const NO_FUNDING = { bg: "var(--cc-soft)", fg: "var(--cc-text)" };

function toneOf(a: Appointment) {
  return a.funding_source ? FUNDING_TONE[a.funding_source] : NO_FUNDING;
}

function statusTone(status: Appointment["status"]): Tone {
  if (status === "cancelled") return "neutral";
  if (status === "did_not_attend") return "red";
  if (status === "completed") return "green";
  if (status === "confirmed") return "sky";
  return "neutral";
}

/** Minutes past midnight of a timestamp in the office's zone. */
function minutesOfDay(iso: string, tz?: string) {
  const parts = new Intl.DateTimeFormat("en-AU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

function lengthOf(a: { starts_at: string; ends_at: string }) {
  return Math.round((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60000);
}

function hh(n: number) {
  return String(n).padStart(2, "0");
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("appointments") });
}

/** Two to four mutually exclusive choices as one row of buttons. */
function Segmented<T extends string>({ id, value, onChange, options }: { id: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div id={id} role="radiogroup" className="flex overflow-hidden rounded-lg border" style={{ borderColor: "var(--cc-border)" }}>
      {options.map(([v, label], i) => {
        const on = v === value;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(v)}
            className={`min-h-9 flex-1 px-2 text-[12.5px] font-semibold transition-colors ${i > 0 ? "border-l" : ""}`}
            style={{ borderColor: "var(--cc-border)", background: on ? "var(--cc-cta)" : "transparent", color: on ? "#fff" : "var(--cc-text)" }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function selectClass() {
  return "h-9 w-full rounded-md border bg-transparent px-3 text-sm";
}

// ── Booking ──────────────────────────────────────────────────────────────

function BookPanel({
  practitioners,
  defaults,
  onDone,
  audience,
  services,
}: {
  practitioners: Practitioner[];
  defaults: { day: string; time?: string; practitionerId?: string };
  onDone: () => void;
  audience: "office" | "provider";
  services: OrganizationService[];
}) {
  const { toast } = useToast();
  const invalidate = useInvalidate();
  const participants = useOrgQuery(["office", "participants"], { queryFn: () => listOfficeParticipants() });
  const [who, setWho] = useState<"participant" | "other">("participant");
  const [participantId, setParticipantId] = useState("");
  const [clientName, setClientName] = useState("");
  const [practitionerId, setPractitionerId] = useState(defaults.practitionerId ?? (practitioners.length === 1 ? practitioners[0].id : ""));
  const [service, setService] = useState<ServiceType>("session");
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const [day, setDay] = useState(defaults.day);
  const [from, setFrom] = useState(defaults.time ?? "09:00");
  const [minutes, setMinutes] = useState(50);
  const [where, setWhere] = useState<DeliveryMode>("clinic");
  const [paidBy, setPaidBy] = useState<FundingSource>("ndis");
  const [link, setLink] = useState("");
  const [notes, setNotes] = useState("");
  const [clash, setClash] = useState<string | null>(null);
  const selectedService = services.find((item) => item.id === serviceId);

  useEffect(() => {
    if (!selectedService) return;
    setService(selectedService.kind);
    setMinutes(selectedService.default_minutes);
    if (selectedService.delivery_mode) setWhere(selectedService.delivery_mode);
    if (selectedService.funding_source) setPaidBy(selectedService.funding_source);
  }, [serviceId]);

  const start = day && from ? localIso(day, from) : "";
  const end = start ? new Date(Date.parse(start) + minutes * 60000).toISOString() : "";
  const ready = !!practitionerId && !!start && (who === "participant" ? !!participantId : !!clientName.trim());

  const book = useMutation({
    mutationFn: (allowClash: boolean) => {
      const body: AppointmentInput = {
        participant_id: who === "participant" ? participantId : null,
        client_name: who === "other" ? clientName.trim() : null,
        practitioner_id: practitionerId,
        starts_at: start,
        ends_at: end,
        service_type: service,
        ...(selectedService ? { service_id: selectedService.id } : {}),
        delivery_mode: where,
        funding_source: paidBy,
        office_notes: notes.trim() || null,
        telehealth_link: where === "telehealth" ? link.trim() || null : null,
        allow_clash: allowClash,
      };
      return bookAppointment(body);
    },
    onSuccess: (a) => {
      toast({ title: audience === "provider" ? "Client service booked" : "Appointment booked", description: `${a.client_display_name} with ${a.practitioner_name ?? "the practitioner"}, ${fmtDay(a.starts_at)} at ${fmtTime(a.starts_at)}.` });
      void invalidate();
      onDone();
    },
    onError: (e: Error) => {
      if (e instanceof AppointmentClash) setClash(e.message);
      else toast({ title: "Not booked", description: e.message, variant: "destructive" });
    },
  });

  return (
    <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden sm:max-w-lg">
      <SheetHeader className="shrink-0">
        <SheetTitle>{audience === "provider" ? "Book a client service" : "Book a service"}</SheetTitle>
        <SheetDescription>Choose the service, client and time. Use the calendar icon for meetings.</SheetDescription>
      </SheetHeader>
      <form
        id="appt-book-form"
        className="mt-3 flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) {
            setClash(null);
            book.mutate(false);
          }
        }}
      >
        <div className="min-h-0 flex-1 space-y-0 overflow-y-auto pr-1">
        <section className="space-y-2.5 border-b py-4 first:pt-1 last:border-0" style={{ borderColor: "var(--cc-border)" }}>
          <div><h3 className="text-sm font-bold text-cc-text">Client and service</h3><p className="mt-0.5 text-xs text-cc-muted">Choose what support the client will receive and who will provide it.</p></div>
        <div className="space-y-1.5">
          <Label htmlFor="appt-who">Client</Label>
          <Segmented
            id="appt-who"
            value={who}
            onChange={(v) => {
              setWho(v);
              setPaidBy(v === "participant" ? "ndis" : "private");
            }}
            options={[["participant", "A participant"], ["other", "Someone else"]]}
          />
          {who === "participant" ? (
            <select id="appt-participant" aria-label="Participant" className={selectClass()} style={{ borderColor: "var(--cc-border)" }} value={participantId} onChange={(e) => setParticipantId(e.target.value)}>
              <option value="">Choose a participant</option>
              {(participants.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.preferred_name || p.full_name}</option>)}
            </select>
          ) : (
            <Input id="appt-client-name" aria-label="Client's name" placeholder="Client name" value={clientName} onChange={(e) => setClientName(e.target.value)} maxLength={160} />
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="appt-service">Service</Label>
            {audience === "provider" && services.length === 0 ? (
              <div className={`${selectClass()} flex items-center text-sm text-cc-text`} style={{ borderColor: "var(--cc-border)" }}>Support service</div>
            ) : (
              <select id="appt-service" className={selectClass()} style={{ borderColor: "var(--cc-border)" }} value={selectedService ? serviceId : service} onChange={(e) => {
                if (services.length) setServiceId(e.target.value);
                else setService(e.target.value as ServiceType);
              }}>
                {services.length ? services.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : (Object.keys(SERVICE_LABEL) as ServiceType[]).map((k) => <option key={k} value={k}>{k === "session" ? "Support service" : SERVICE_LABEL[k]}</option>)}
              </select>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="appt-with">With</Label>
            <select id="appt-with" className={selectClass()} style={{ borderColor: "var(--cc-border)" }} value={practitionerId} onChange={(e) => { setPractitionerId(e.target.value); setClash(null); }} required>
              <option value="">Choose who</option>
              {practitioners.map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.discipline ? `, ${p.discipline}` : ""}</option>)}
            </select>
          </div>
        </div>

        </section>

        <section className="space-y-2.5 border-b py-4" style={{ borderColor: "var(--cc-border)" }}>
          <div><h3 className="text-sm font-bold text-cc-text">Time and delivery</h3><p className="mt-0.5 text-xs text-cc-muted">Set when the service will take place.</p></div>
        <div className="grid grid-cols-2 gap-2">
          <div className="col-span-2 space-y-1"><Label htmlFor="appt-day">Day</Label><Input id="appt-day" type="date" value={day} onChange={(e) => { setDay(e.target.value); setClash(null); }} required /></div>
          <div className="space-y-1"><Label htmlFor="appt-from">Start</Label><Input id="appt-from" type="time" step={300} value={from} onChange={(e) => { setFrom(e.target.value); setClash(null); }} required /></div>
          <div className="space-y-1">
            <Label htmlFor="appt-length">Duration</Label>
            <select id="appt-length" className={selectClass()} style={{ borderColor: "var(--cc-border)" }} value={minutes} onChange={(e) => { setMinutes(Number(e.target.value)); setClash(null); }}>
              {LENGTHS.map((m) => <option key={m} value={m}>{m < 60 || m % 60 ? `${m} min` : `${m / 60} hour${m === 60 ? "" : "s"}`}</option>)}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="appt-where">Where</Label>
          <Segmented<DeliveryMode> id="appt-where" value={where} onChange={setWhere} options={(Object.keys(DELIVERY_LABEL) as DeliveryMode[]).map((k): [DeliveryMode, string] => [k, DELIVERY_LABEL[k]])} />
          {where === "telehealth" && (
            <Input id="appt-link" aria-label="Video link" placeholder="Video link (optional)" value={link} onChange={(e) => setLink(e.target.value)} maxLength={500} />
          )}
        </div>

        </section>

        <section className="space-y-2.5 py-4">
          <div><h3 className="text-sm font-bold text-cc-text">Payment and notes</h3><p className="mt-0.5 text-xs text-cc-muted">Add the funding source and practical details for the office.</p></div>
        <div className="space-y-1.5">
          <Label htmlFor="appt-paid">Paid by</Label>
          <Segmented<FundingSource> id="appt-paid" value={paidBy} onChange={setPaidBy} options={(Object.keys(FUNDING_LABEL) as FundingSource[]).map((k): [FundingSource, string] => [k, FUNDING_LABEL[k]])} />
        </div>

        <div className="space-y-1">
          <Label htmlFor="appt-notes">Office notes</Label>
          <Textarea id="appt-notes" rows={2} placeholder="Interpreter, parking, which room. Not clinical notes." value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        </div>
        </section>
        </div>

        {clash && (
          <div className="rounded-xl p-3 text-[13px]" style={{ background: "var(--cc-amber-tint)", color: "var(--cc-amber)" }} role="alert">
            <p className="font-semibold">{clash}</p>
            <div className="mt-2 flex gap-2">
              <Button type="button" size="sm" loading={book.isPending} onClick={() => book.mutate(true)}>Book anyway</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setClash(null)}>Pick another time</Button>
            </div>
          </div>
        )}
      </form>
      <div className="-mx-6 -mb-6 shrink-0 border-t border-cc-border bg-cc-surface px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3">
        {!clash ? (
          <>
        <Button type="submit" form="appt-book-form" className="w-full" disabled={!ready} loading={book.isPending}>{audience === "provider" ? "Book client service" : "Book appointment"}</Button>
            {!ready && <p className="mt-2 text-center text-xs text-cc-muted">{who === "participant" ? "Choose a participant and practitioner to continue." : "Enter a client name and choose a practitioner to continue."}</p>}
          </>
        ) : (
          <p className="text-center text-xs text-cc-muted">Resolve the time clash above to continue.</p>
        )}
      </div>
    </SheetContent>
  );
}

// ── One appointment ──────────────────────────────────────────────────────

function AppointmentPanel({ appt, practitioners, tz, onDone }: { appt: Appointment; practitioners: Practitioner[]; tz?: string; onDone: () => void }) {
  const { toast } = useToast();
  const invalidate = useInvalidate();
  const [moving, setMoving] = useState(false);
  const [day, setDay] = useState(inputDay(appt.starts_at));
  const [from, setFrom] = useState(inputTime(appt.starts_at));
  const [minutes, setMinutes] = useState(lengthOf(appt));
  const [practitionerId, setPractitionerId] = useState(appt.practitioner_id);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [clash, setClash] = useState<string | null>(null);
  const closed = appt.status === "cancelled";

  const change = useMutation({
    mutationFn: ({ body }: { body: AppointmentChange; done: string }) => changeAppointment(appt.id, body),
    onSuccess: (_a, { done }) => {
      toast({ title: done });
      void invalidate();
      onDone();
    },
    onError: (e: Error) => {
      if (e instanceof AppointmentClash) setClash(e.message);
      else toast({ title: "That didn't work", description: e.message, variant: "destructive" });
    },
  });

  const moveBody = (allow: boolean): AppointmentChange => {
    const start = localIso(day, from);
    return {
      starts_at: start,
      ends_at: new Date(Date.parse(start) + minutes * 60000).toISOString(),
      practitioner_id: practitionerId,
      allow_clash: allow,
    };
  };

  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3">
          <Avatar name={appt.client_display_name} size={40} />
          {appt.client_display_name}
        </SheetTitle>
        <SheetDescription>
          {fmtDay(appt.starts_at, tz)}, {fmtTime(appt.starts_at, tz)} to {fmtTime(appt.ends_at, tz)}
        </SheetDescription>
      </SheetHeader>

      <div className="mt-5 space-y-6">
        <div className="flex flex-wrap gap-1.5">
          <Chip tone={statusTone(appt.status)}>{STATUS_LABEL[appt.status]}</Chip>
          <Chip>{appt.service_name || SERVICE_LABEL[appt.service_type]}</Chip>
          <Chip>{DELIVERY_LABEL[appt.delivery_mode]}</Chip>
          {appt.funding_source && <Chip tone="purple">{FUNDING_LABEL[appt.funding_source]}</Chip>}
        </div>

        <section className="flex items-center gap-3">
          <Avatar name={appt.practitioner_name} size={32} />
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>With</div>
            <div className="text-[13px] font-semibold">{appt.practitioner_name ?? "Practitioner"}</div>
          </div>
        </section>

        {appt.telehealth_link && (
          <a href={appt.telehealth_link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[13px] font-semibold hover:underline" style={{ color: "var(--cc-plum)" }}>
            <Video size={15} /> Open the video link
          </a>
        )}
        {appt.office_notes && (
          <section>
            <div className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>Office notes</div>
            <p className="mt-0.5 whitespace-pre-wrap text-[13px]">{appt.office_notes}</p>
          </section>
        )}
        {appt.status === "cancelled" && appt.cancellation_reason && (
          <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>Cancelled: {appt.cancellation_reason}</p>
        )}

        {!closed && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-black">How did it go?</h3>
            <div className="flex flex-wrap gap-2">
              {appt.status === "booked" && (
                <Button size="sm" variant="outline" loading={change.isPending} onClick={() => change.mutate({ body: { status: "confirmed" }, done: "Marked as confirmed" })}>Confirmed with client</Button>
              )}
              <Button size="sm" variant="outline" disabled={appt.status === "completed"} onClick={() => change.mutate({ body: { status: "completed" }, done: "Marked as attended" })}>Attended</Button>
              <Button size="sm" variant="outline" disabled={appt.status === "did_not_attend"} onClick={() => change.mutate({ body: { status: "did_not_attend" }, done: "Marked as did not attend" })}>Did not attend</Button>
            </div>
          </section>
        )}

        {!closed && (
          <section className="space-y-2">
            {!moving ? (
              <Button size="sm" variant="outline" onClick={() => setMoving(true)}>Move or change who</Button>
            ) : (
              <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); setClash(null); change.mutate({ body: moveBody(false), done: "Appointment moved" }); }}>
                <h3 className="text-[13px] font-black">Move</h3>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-3 space-y-1 sm:col-span-1"><Label htmlFor="move-day">Day</Label><Input id="move-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} required /></div>
                  <div className="space-y-1"><Label htmlFor="move-from">Start</Label><Input id="move-from" type="time" step={300} value={from} onChange={(e) => setFrom(e.target.value)} required /></div>
                  <div className="space-y-1">
                    <Label htmlFor="move-length">Length</Label>
                    <select id="move-length" className={selectClass()} style={{ borderColor: "var(--cc-border)" }} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                      {[...new Set([...LENGTHS, minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} min</option>)}
                    </select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="move-with">With</Label>
                  <select id="move-with" className={selectClass()} style={{ borderColor: "var(--cc-border)" }} value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
                    {practitioners.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                  </select>
                </div>
                {clash ? (
                  <div className="rounded-xl p-3 text-[13px]" style={{ background: "var(--cc-amber-tint)", color: "var(--cc-amber)" }} role="alert">
                    <p className="font-semibold">{clash}</p>
                    <Button type="button" size="sm" className="mt-2" onClick={() => change.mutate({ body: moveBody(true), done: "Appointment moved" })}>Move anyway</Button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" loading={change.isPending}>Save</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setMoving(false)}>Keep it</Button>
                  </div>
                )}
              </form>
            )}
          </section>
        )}

        {!closed && (
          <section>
            {cancelling ? (
              <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: "var(--cc-border)" }}>
                <Label htmlFor="cancel-reason">Why is it cancelled?</Label>
                <Input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: client unwell, rebooked for next week" maxLength={500} />
                <div className="flex gap-2">
                  <Button size="sm" variant="destructive" disabled={!reason.trim()} loading={change.isPending} onClick={() => change.mutate({ body: { status: "cancelled", cancellation_reason: reason.trim() }, done: "Appointment cancelled" })}>
                    Cancel appointment
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setCancelling(false)}>Keep it</Button>
                </div>
              </div>
            ) : (
              <Button variant="ghost" className="px-0 text-[13px]" style={{ color: "var(--cc-status-danger)" }} onClick={() => setCancelling(true)}>Cancel this appointment</Button>
            )}
          </section>
        )}
      </div>
    </SheetContent>
  );
}

// ── Views ────────────────────────────────────────────────────────────────

function DayGrid({
  day,
  practitioners,
  appointments,
  tz,
  onOpen,
  onBook,
  canBook,
}: {
  day: string;
  practitioners: Practitioner[];
  appointments: Appointment[];
  tz?: string;
  onOpen: (id: string) => void;
  onBook: (practitionerId: string, time: string) => void;
  canBook: boolean;
}) {
  const hours = Array.from({ length: DAY_END - DAY_START }, (_, i) => DAY_START + i);
  const height = (DAY_END - DAY_START) * HOUR_PX;
  const nowMin = dayKey(new Date().toISOString(), tz) === day ? minutesOfDay(new Date().toISOString(), tz) : null;
  return (
    <div className="overflow-x-auto rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
      <div className="grid" style={{ gridTemplateColumns: `64px repeat(${practitioners.length}, minmax(190px, 1fr))`, minWidth: 64 + practitioners.length * 190 }}>
        <div className="sticky left-0 z-10 border-b" style={{ background: "var(--cc-soft)", borderColor: "var(--cc-border)" }} />
        {practitioners.map((p) => (
          <div key={p.id} className="flex min-h-[64px] items-center gap-2.5 border-b border-l px-3 py-2.5" style={{ borderColor: "var(--cc-border)", background: "var(--cc-soft)" }}>
            <Avatar name={p.full_name} size={34} />
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold">{p.full_name}</div>
              <div className="truncate text-[11.5px]" style={{ color: "var(--cc-muted)" }}>{p.discipline || "Practitioner"}</div>
            </div>
          </div>
        ))}

        <div className="sticky left-0 z-10" style={{ background: "var(--cc-surface)", height }}>
          {hours.map((h) => (
            <div key={h} className="pr-2 text-right text-[11px] tabular-nums" style={{ height: HOUR_PX, color: "var(--cc-muted)", transform: h === DAY_START ? "translateY(3px)" : "translateY(-6px)" }}>
              {h === 12 ? "12 pm" : h > 12 ? `${h - 12} pm` : `${h} am`}
            </div>
          ))}
        </div>

        {practitioners.map((p) => {
          const mine = appointments.filter((a) => a.practitioner_id === p.id);
          return (
            <div
              key={p.id}
              className="relative border-l"
              style={{ height, borderColor: "var(--cc-border)" }}
            >
              {hours.map((h) => (
                <div key={h} aria-hidden className="pointer-events-none absolute left-0 right-0 border-t" style={{ top: (h - DAY_START) * HOUR_PX, borderColor: "var(--cc-border)" }} />
              ))}
              {canBook &&
                hours.flatMap((h) =>
                  [0, 30].map((m) => (
                    <button
                      key={`${h}:${m}`}
                      type="button"
                      aria-label={`Book with ${p.full_name} at ${h > 12 ? h - 12 : h}:${hh(m)} ${h >= 12 ? "pm" : "am"}`}
                      onClick={() => onBook(p.id, `${hh(h)}:${hh(m)}`)}
                      className="absolute left-0 right-0 opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                      style={{ top: (h - DAY_START) * HOUR_PX + (m / 60) * HOUR_PX, height: HOUR_PX / 2 }}
                    >
                      <span className="mx-1 flex h-full items-center justify-center rounded-lg border border-dashed text-[11px] font-semibold" style={{ borderColor: "var(--cc-brand-purple)", color: "var(--cc-brand-purple)" }}>
                        <Plus size={12} /> {h > 12 ? h - 12 : h}:{hh(m)}
                      </span>
                    </button>
                  )),
                )}
              {mine.map((a) => {
                const top = ((minutesOfDay(a.starts_at, tz) - DAY_START * 60) / 60) * HOUR_PX;
                const h = Math.max(24, (lengthOf(a) / 60) * HOUR_PX - 2);
                const t = toneOf(a);
                const cancelled = a.status === "cancelled";
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onOpen(a.id)}
                    className="absolute left-1 right-1 z-[1] overflow-hidden rounded-lg text-left text-[11.5px] leading-tight transition-shadow hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cc-plum)]"
                    style={{
                      top: Math.max(0, top),
                      height: h,
                      // The tints are see-through; a solid card under them keeps the hour lines out.
                      background: "var(--cc-surface)",
                      color: cancelled ? "var(--cc-muted)" : t.fg,
                      border: a.status === "did_not_attend" ? "1.5px solid var(--cc-status-danger)" : "1px solid var(--cc-border)",
                    }}
                  >
                    <span aria-hidden className="absolute inset-0" style={{ background: cancelled ? "var(--cc-soft)" : t.bg }} />
                    <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: cancelled ? "var(--cc-muted)" : t.fg }} />
                    <span className="relative block px-2.5 py-1.5 pl-3">
                    <div className={`truncate text-[12px] font-bold ${cancelled ? "line-through" : ""}`}>{a.client_display_name}</div>
                    <div className="truncate">
                      {fmtTime(a.starts_at, tz)} · {a.service_name || SERVICE_LABEL[a.service_type]}
                    </div>
                    {h > 52 && (
                      <div className="truncate opacity-80">
                        {DELIVERY_LABEL[a.delivery_mode]}
                        {a.status !== "booked" ? ` · ${STATUS_LABEL[a.status]}` : ""}
                      </div>
                    )}
                    </span>
                  </button>
                );
              })}
              {nowMin !== null && nowMin >= DAY_START * 60 && nowMin <= DAY_END * 60 && (
                <div className="pointer-events-none absolute left-0 right-0 z-[2] h-0.5" style={{ top: ((nowMin - DAY_START * 60) / 60) * HOUR_PX, background: "var(--cc-plum)" }} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekList({ week, appointments, tz, onOpen, today }: { week: string; appointments: Appointment[]; tz?: string; onOpen: (id: string) => void; today: string }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-7">
      {days.map((key) => {
        const list = appointments.filter((a) => dayKey(a.starts_at, tz) === key);
        const isToday = key === today;
        return (
          <section key={key} className="min-w-0 overflow-hidden rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
            <h2 className="flex min-h-12 items-center justify-between border-b px-3 py-2 text-[12.5px] font-black" style={{ borderColor: "var(--cc-border)", background: isToday ? "var(--cc-brand-purple-soft)" : "var(--cc-soft)", color: isToday ? "var(--cc-brand-purple)" : undefined }}>
              {new Date(`${key}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}
              {list.length > 0 && <span className="text-[11px] font-bold tabular-nums">{list.length}</span>}
            </h2>
            {list.length === 0 ? (
              <p className="px-3 py-3 text-[12px]" style={{ color: "var(--cc-muted)" }}>Nothing booked</p>
            ) : (
              <ul className="space-y-1.5 p-2">
                {list.map((a) => {
                  const t = toneOf(a);
                  const cancelled = a.status === "cancelled";
                  return (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => onOpen(a.id)}
                        className="relative w-full overflow-hidden rounded-xl border px-2.5 py-2 pl-3 text-left text-[12px] leading-tight transition-shadow hover:shadow-sm"
                        style={{ background: cancelled ? "var(--cc-soft)" : t.bg, borderColor: "var(--cc-border)", color: cancelled ? "var(--cc-muted)" : t.fg }}
                      >
                        <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: cancelled ? "var(--cc-muted)" : t.fg }} />
                        <div className="font-semibold tabular-nums">{fmtTime(a.starts_at, tz)}</div>
                        <div className={`truncate font-bold ${cancelled ? "line-through" : ""}`}>{a.client_display_name}</div>
                        <div className="truncate opacity-80">
                          {a.practitioner_name}
                          {a.status !== "booked" ? ` · ${STATUS_LABEL[a.status]}` : ""}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <Chip tone={statusTone(a.status)}>{STATUS_LABEL[a.status]}</Chip>
                          <span className="truncate text-[10.5px] opacity-75">{a.service_name || SERVICE_LABEL[a.service_type]}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

// ── Whose columns show ───────────────────────────────────────────────────

/** People hidden from the calendar, remembered in this browser. */
function useHiddenPractitioners(orgId?: string) {
  const key = `ccq-appointments-hidden:${orgId ?? ""}`;
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(hidden));
    } catch {
      // Private window: the choice just isn't remembered.
    }
  }, [key, hidden]);
  return [hidden, setHidden] as const;
}

function PeoplePicker({ practitioners, hidden, onChange }: { practitioners: Practitioner[]; hidden: string[]; onChange: (h: string[]) => void }) {
  const shownCount = practitioners.filter((p) => !hidden.includes(p.id)).length;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold hover:bg-[var(--cc-soft)]"
          style={{ borderColor: "var(--cc-border)", background: "var(--cc-surface)" }}
        >
          <Users size={14} aria-hidden />
          {shownCount === practitioners.length ? "All practitioners" : `${shownCount} of ${practitioners.length} practitioners`}
          <ChevronDown size={13} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <div className="mb-1 flex items-center justify-between px-1.5">
          <span className="text-[11px] font-black uppercase tracking-[0.12em]" style={{ color: "var(--cc-muted)" }}>Show on the calendar</span>
          <button type="button" className="text-[12px] font-semibold hover:underline" style={{ color: "var(--cc-plum)" }} onClick={() => onChange([])}>
            Show all
          </button>
        </div>
        <ul className="max-h-72 overflow-y-auto">
          {practitioners.map((p) => {
            const on = !hidden.includes(p.id);
            const id = `show-${p.id}`;
            return (
              <li key={p.id}>
                <label htmlFor={id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-[var(--cc-soft)]">
                  <input
                    id={id}
                    type="checkbox"
                    checked={on}
                    onChange={(e) => onChange(e.target.checked ? hidden.filter((h) => h !== p.id) : [...hidden, p.id])}
                    className="h-3.5 w-3.5 accent-[var(--cc-navy,#1E2A4A)]"
                  />
                  <Avatar name={p.full_name} size={24} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold">{p.full_name}</span>
                    {p.discipline && <span className="block truncate text-[11.5px]" style={{ color: "var(--cc-muted)" }}>{p.discipline}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────

type View = "day" | "week";

type Scope = "mine" | "all";

/**
 * The calendar itself, without a page shell, so the office, practitioners
 * and the director share one page. `personal` opens on the signed-in
 * practitioner's own appointments, with Everyone one click away.
 */
export function AppointmentsWorkspace({ basePath, personal = false, audience = "office" }: { basePath: string; personal?: boolean; audience?: "office" | "provider" }) {
  const { user } = useAuth();
  const tz = user?.timezone;
  const today = todayKey(tz);
  const [, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const openId = params.get("appointment");
  const booking = params.get("book") === "1";
  const [view, setView] = useState<View>("day");
  const requestedDay = params.get("day");
  const [day, setDay] = useState(() => requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : today);
  const [showCancelled, setShowCancelled] = useState(false);
  const [bookDefaults, setBookDefaults] = useState<{ day: string; time?: string; practitionerId?: string }>({ day: today });
  const week = weekStart(day);
  const rangeStart = view === "day" ? day : week;
  const rangeEnd = view === "day" ? addDays(day, 1) : addDays(week, 7);

  const setup = useOrgQuery(["appointments", "setup"], { queryFn: getAppointmentsSetup });
  // A day either side, so the office's zone never drops an early or late one.
  const appts = useOrgQuery(["appointments", rangeStart, rangeEnd], { queryFn: () => listAppointments(addDays(rangeStart, -1), addDays(rangeEnd, 1)) });
  const practitioners = setup.data?.practitioners ?? [];
  const [hidden, setHidden] = useHiddenPractitioners(user?.organizationId);
  const me = practitioners.find((p) => p.id === user?.id) ?? null;
  const [scopeChoice, setScopeChoice] = useState<Scope | null>(null);
  const scope: Scope = me ? scopeChoice ?? (personal ? "mine" : "all") : "all";
  const visible = scope === "mine" && me ? [me] : practitioners.filter((p) => !hidden.includes(p.id));
  const visibleIds = new Set(visible.map((p) => p.id));

  const inRange = useMemo(
    () => (appts.data ?? []).filter((a) => { const k = dayKey(a.starts_at, tz); return k >= rangeStart && k < rangeEnd; }),
    [appts.data, rangeStart, rangeEnd, tz],
  );
  const mineOrPicked = inRange.filter((a) => visibleIds.has(a.practitioner_id));
  const shown = showCancelled ? mineOrPicked : mineOrPicked.filter((a) => a.status !== "cancelled");
  const cancelledCount = mineOrPicked.filter((a) => a.status === "cancelled").length;
  const selected = (appts.data ?? []).find((a) => a.id === openId) ?? null;
  const close = () => navigate(basePath);
  const open = (id: string) => navigate(`${basePath}?appointment=${encodeURIComponent(id)}`);
  const startBooking = (d: { day: string; time?: string; practitionerId?: string }) => {
    setBookDefaults(d);
    navigate(`${basePath}?book=1&day=${encodeURIComponent(d.day)}`);
  };
  useEffect(() => {
    if (requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay)) setDay(requestedDay);
  }, [requestedDay]);
  const step = (n: number) => setDay(addDays(day, view === "day" ? n : n * 7));
  const isCurrent = view === "day" ? day === today : week === weekStart(today);
  const heading = view === "day" ? fmtDay(`${day}T12:00:00Z`) : `${fmtDate(week).replace(/ \d{4}$/, "")} to ${fmtDate(addDays(week, 6))}`;
  const pageTitle = audience === "provider" ? "Client services" : "Appointments";
  const bookingLabel = audience === "provider" ? "Book client service" : "Book service";

  return (
    <>
      <OfficePageTitle
        eyebrow={audience === "provider" ? "Your services · Practice calendar" : "InterHealth · Practice calendar"}
        title={pageTitle}
        info={
          scope === "mine"
            ? audience === "provider"
              ? "Services where a client is booked to receive support from you. Use the calendar icon for participant or team meetings."
              : "Your client sessions, assessments and supervision. Select an appointment to update its status or details."
            : audience === "provider"
              ? "Schedule a client to receive one of your services. Use the calendar icon for participant or team meetings."
              : "Schedule client sessions, assessments and supervision with a practitioner. Select an appointment to update it, or choose an open time to book."
        }
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {heading}
            {!appts.isLoading && <Chip>{shown.length} {shown.length === 1 ? "appointment" : "appointments"}</Chip>}
          </span>
        }
        action={<Button disabled={practitioners.length === 0} onClick={() => startBooking({ day: day < today ? today : day })}><Plus /> {bookingLabel}</Button>}
      />

      <div className="mb-4 rounded-2xl border p-3 sm:p-4" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" className="h-10 w-10 rounded-xl" aria-label={view === "day" ? "Previous day" : "Previous week"} onClick={() => step(-1)}><ChevronLeft /></Button>
            <div className="min-w-[170px]">
              <div className="text-[11px] font-bold uppercase tracking-[0.12em]" style={{ color: "var(--cc-muted)" }}>{view === "day" ? "Day view" : "Week view"}</div>
              <div className="text-sm font-bold" style={{ color: "var(--cc-text)" }}>{heading}</div>
            </div>
            <Button variant="outline" size="icon" className="h-10 w-10 rounded-xl" aria-label={view === "day" ? "Next day" : "Next week"} onClick={() => step(1)}><ChevronRight /></Button>
            <Button variant="outline" className="h-10 rounded-xl" disabled={isCurrent} onClick={() => setDay(today)}>{view === "day" ? "Today" : "This week"}</Button>
          </div>
          <Input type="date" aria-label="Go to a date" className="h-10 w-full rounded-xl sm:w-[165px]" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: "var(--cc-border)" }}>
          <div className="flex flex-wrap items-center gap-3">
            <FilterChips<View> label="Calendar view" value={view} onChange={setView} options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]} />
            {me && <FilterChips<Scope> label="Whose appointments" value={scope} onChange={setScopeChoice} options={[{ value: "mine", label: "Mine" }, { value: "all", label: "Everyone" }]} />}
            {scope === "all" && practitioners.length > 1 && <PeoplePicker practitioners={practitioners} hidden={hidden} onChange={setHidden} />}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {cancelledCount > 0 && (
              <button type="button" aria-pressed={showCancelled} onClick={() => setShowCancelled((v) => !v)} className="min-h-8 rounded-full px-2 text-xs font-semibold hover:bg-[var(--cc-soft)]" style={{ color: "var(--cc-muted)" }}>
                {showCancelled ? "Hide" : "Show"} cancelled ({cancelledCount})
              </button>
            )}
            <span className="inline-flex items-center gap-2 text-xs" style={{ color: "var(--cc-muted)" }}>
              <span className="flex -space-x-1" aria-hidden>
                {(Object.keys(FUNDING_LABEL) as FundingSource[]).map((k) => <span key={k} className="h-3 w-3 rounded-full border-2" style={{ background: FUNDING_TONE[k].bg, borderColor: "var(--cc-surface)" }} />)}
              </span>
              Colour shows funding
            </span>
          </div>
        </div>
      </div>

      {setup.isLoading ? (
        <Loading text="Loading the calendar" />
      ) : setup.isError ? (
        <Empty title="Appointments couldn't be loaded" text="Refresh the page to try again." />
      ) : practitioners.length === 0 ? (
        <div className="rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
          <Empty
            icon={UserRoundCog}
            title={audience === "provider" ? "Client sessions aren't set up for you yet" : "No one takes appointments yet"}
            text={audience === "provider" ? "This calendar is for booking clients into your services. Ask your administrator to enable client appointments for your role." : "Support coordinators take appointments automatically. Anyone else, the director included, is added on the Team page under Members and roles by ticking Sees clients."}
          />
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
          <Empty icon={Users} title="Everyone is hidden" text="Choose who to show from the practitioners list above." action={<Button variant="outline" onClick={() => setHidden([])}>Show everyone</Button>} />
        </div>
      ) : appts.isError ? (
        <Empty title="Appointments couldn't be loaded" text="Refresh the page to try again." />
      ) : view === "day" ? (
        <DayGrid
          day={day}
          practitioners={visible}
          appointments={shown}
          tz={tz}
          onOpen={open}
          canBook={day >= today}
          onBook={(practitionerId, time) => startBooking({ day, time, practitionerId })}
        />
      ) : (
        <WeekList week={week} appointments={shown} tz={tz} onOpen={open} today={today} />
      )}

      {!setup.isLoading && practitioners.length > 0 && view === "day" && shown.length === 0 && !appts.isLoading && (
        <p className="mt-3 flex items-center gap-2 text-[12.5px]" style={{ color: "var(--cc-muted)" }}>
          <CalendarDays size={14} /> Nothing booked {day === today ? "today" : "this day"}. Click a time in {scope === "mine" ? "your" : "someone's"} column to book.
        </p>
      )}

      <Sheet open={!!selected || booking} onOpenChange={(o) => { if (!o) close(); }}>
        {selected && <AppointmentPanel key={selected.id} appt={selected} practitioners={practitioners} tz={tz} onDone={close} />}
        {booking && !selected && (
          <BookPanel
            key={`${bookDefaults.day}-${bookDefaults.time}-${bookDefaults.practitionerId}`}
            practitioners={practitioners}
            services={setup.data?.services ?? []}
            defaults={{ ...bookDefaults, practitionerId: bookDefaults.practitionerId ?? (scope === "mine" ? me?.id : undefined) }}
            onDone={close}
            audience={audience}
          />
        )}
      </Sheet>
    </>
  );
}

export function OfficeAppointmentsPage({ basePath = "/office/appointments", personal = false, shell = true }: { basePath?: string; personal?: boolean; shell?: boolean } = {}) {
  const workspace = <AppointmentsWorkspace basePath={basePath} personal={personal} />;
  if (!shell) return workspace;
  return (
    <OfficeLayout>
      {workspace}
    </OfficeLayout>
  );
}

export default OfficeAppointmentsPage;
