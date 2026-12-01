import { useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { Avatar, Chip, Empty, FilterChips, Loading } from "@/components/office/OfficeKit";
import {
  assignShift,
  cancelShift,
  createShift,
  hasWorker,
  listAvailableWorkers,
  listOfficeParticipants,
  listShifts,
  rescheduleShift,
  unassignShift,
  type AvailableWorker,
  type OfficeShift,
} from "@/services/officeService";
import { addDays, dayKey, fmtDate, fmtDay, fmtTime, inputDay, inputTime, localIso, todayKey, weekStart } from "./format";

const STATUS_STYLE: Record<string, { label: string; bg: string; fg: string }> = {
  unassigned: { label: "Needs a worker", bg: "var(--cc-amber-tint)", fg: "var(--cc-amber)" },
  cancelled: { label: "Cancelled", bg: "var(--cc-soft)", fg: "var(--cc-muted)" },
  completed: { label: "Done", bg: "var(--cc-status-success-bg)", fg: "var(--cc-status-success)" },
  in_progress: { label: "On now", bg: "var(--cc-sky-tint)", fg: "var(--cc-sky)" },
};

function statusOf(s: OfficeShift) {
  if (s.status === "cancelled") return STATUS_STYLE.cancelled;
  if (!hasWorker(s)) return STATUS_STYLE.unassigned;
  return STATUS_STYLE[s.status] ?? null;
}

function useInvalidateOffice() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("office") });
}

function WorkerPicker({
  start, end, participantId, onPick, busy,
}: { start: string; end: string; participantId?: string | null; onPick: (w: AvailableWorker) => void; busy?: boolean }) {
  const workers = useOrgQuery(["office", "available-workers", start, end, participantId ?? ""], {
    queryFn: () => listAvailableWorkers(start, end, participantId),
    enabled: !!start && !!end,
  });
  if (workers.isLoading) return <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>Checking who's free…</p>;
  if (workers.isError) return <p className="text-[13px]">Workers couldn't be loaded.</p>;
  const list = workers.data ?? [];
  if (list.length === 0) return <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>No workers found.</p>;
  return (
    <ul className="max-h-72 divide-y overflow-y-auto rounded-xl border" style={{ borderColor: "var(--cc-border)" }}>
      {list.map((w) => {
        const issues = [...(w.conflicts ?? []), ...(w.skill_warnings ?? [])].map((i) => i.message).filter(Boolean);
        const tone = w.availability_status === "available" ? "#166534" : w.availability_status === "warning" ? "#B45309" : "#9F1239";
        return (
          <li key={w.id} className="flex items-center gap-3 px-3 py-2.5">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: tone }} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold">{w.full_name || w.email}</div>
              <div className="truncate text-[12px]" style={{ color: "var(--cc-muted)" }}>
                {issues[0] ?? (w.availability_status === "available" ? "Free" : w.availability_status)}
              </div>
            </div>
            <Button size="sm" variant={w.availability_status === "available" ? "default" : "outline"} disabled={busy} onClick={() => onPick(w)}>
              Choose
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function ShiftPanel({ shift, tz, onDone }: { shift: OfficeShift; tz?: string; onDone: () => void }) {
  const { toast } = useToast();
  const invalidate = useInvalidateOffice();
  const [day, setDay] = useState(inputDay(shift.scheduled_start));
  const [from, setFrom] = useState(inputTime(shift.scheduled_start));
  const [to, setTo] = useState(inputTime(shift.scheduled_end));
  const [picking, setPicking] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const fail = (e: Error) => toast({ title: "That didn't work", description: e.message, variant: "destructive" });
  const ok = (title: string) => { toast({ title }); void invalidate(); onDone(); };

  const reschedule = useMutation({ mutationFn: () => rescheduleShift(shift.id, localIso(day, from), localIso(day, to)), onSuccess: () => ok("Shift moved"), onError: fail });
  const assign = useMutation({
    mutationFn: (w: AvailableWorker) => assignShift(shift.id, w.id, w.availability_status !== "available"),
    onSuccess: () => ok("Worker assigned"),
    onError: fail,
  });
  const unassign = useMutation({ mutationFn: () => unassignShift(shift.id), onSuccess: () => ok("Worker taken off the shift"), onError: fail });
  const cancel = useMutation({ mutationFn: () => cancelShift(shift.id), onSuccess: () => ok("Shift cancelled"), onError: fail });
  const closed = shift.status === "cancelled" || shift.status === "completed";

  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3">
          <Avatar name={shift.participant_name} size={40} />
          {shift.participant_name}
        </SheetTitle>
        <SheetDescription>
          {fmtDay(shift.scheduled_start, tz)}, {fmtTime(shift.scheduled_start, tz)} to {fmtTime(shift.scheduled_end, tz)}
        </SheetDescription>
      </SheetHeader>
      <div className="mt-5 space-y-6">
        <section>
          <h3 className="mb-2 text-[13px] font-black">Worker</h3>
          {hasWorker(shift) ? (
            <div className="flex items-center gap-2.5">
              <Avatar name={shift.worker_name} size={30} />
              <span className="text-[13px] font-semibold">{shift.worker_name}</span>
            </div>
          ) : (
            <Chip tone="amber">No worker yet</Chip>
          )}
          {shift.cannot_attend_reason && (
            <p className="mt-1 text-[12px]" style={{ color: "#B45309" }}>They can't make it: {shift.cannot_attend_reason}</p>
          )}
          {!closed && (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setPicking((v) => !v)}>{hasWorker(shift) ? "Change worker" : "Find a worker"}</Button>
              {hasWorker(shift) && <Button size="sm" variant="outline" loading={unassign.isPending} onClick={() => unassign.mutate()}>Take off shift</Button>}
            </div>
          )}
          {picking && (
            <div className="mt-3">
              <WorkerPicker
                start={shift.scheduled_start}
                end={shift.scheduled_end || shift.scheduled_start}
                participantId={shift.participant_id}
                busy={assign.isPending}
                onPick={(w) => assign.mutate(w)}
              />
            </div>
          )}
        </section>

        {!closed && (
          <section>
            <h3 className="mb-2 text-[13px] font-black">Time</h3>
            <form className="grid grid-cols-3 gap-2" onSubmit={(e) => { e.preventDefault(); reschedule.mutate(); }}>
              <div className="col-span-3 space-y-1 sm:col-span-1"><Label htmlFor="shift-day">Day</Label><Input id="shift-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} required /></div>
              <div className="space-y-1"><Label htmlFor="shift-from">From</Label><Input id="shift-from" type="time" value={from} onChange={(e) => setFrom(e.target.value)} required /></div>
              <div className="space-y-1"><Label htmlFor="shift-to">To</Label><Input id="shift-to" type="time" value={to} onChange={(e) => setTo(e.target.value)} required /></div>
              <div className="col-span-3"><Button type="submit" variant="outline" loading={reschedule.isPending}>Move shift</Button></div>
            </form>
          </section>
        )}

        {!closed && (
          <section>
            {confirmCancel ? (
              <div className="rounded-xl border p-3" style={{ borderColor: "var(--cc-border)" }}>
                <p className="text-[13px]">Cancel this shift? {hasWorker(shift) ? "The worker is told straight away." : ""}</p>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="destructive" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel shift</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>Keep it</Button>
                </div>
              </div>
            ) : (
              <Button variant="ghost" className="px-0 text-[13px]" style={{ color: "#9F1239" }} onClick={() => setConfirmCancel(true)}>Cancel this shift</Button>
            )}
          </section>
        )}
      </div>
    </SheetContent>
  );
}

function NewShiftPanel({ defaultDay, onDone }: { defaultDay: string; onDone: () => void }) {
  const { toast } = useToast();
  const invalidate = useInvalidateOffice();
  const participants = useOrgQuery(["office", "participants"], { queryFn: () => listOfficeParticipants() });
  const [participantId, setParticipantId] = useState("");
  const [day, setDay] = useState(defaultDay);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("11:00");
  const [worker, setWorker] = useState<AvailableWorker | null>(null);
  const ready = !!participantId && !!day && !!from && !!to && from < to;
  const start = ready ? localIso(day, from) : "";
  const end = ready ? localIso(day, to) : "";

  const create = useMutation({
    mutationFn: () => createShift({ participant_id: participantId, scheduled_start: start, scheduled_end: end, worker_id: worker?.id }),
    onSuccess: () => { toast({ title: worker ? "Shift booked" : "Shift added without a worker" }); void invalidate(); onDone(); },
    onError: (e: Error) => toast({ title: "Not booked", description: e.message, variant: "destructive" }),
  });

  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle>New shift</SheetTitle>
        <SheetDescription>Choose who it's for and when, then a worker, or leave it open.</SheetDescription>
      </SheetHeader>
      <form className="mt-5 space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) create.mutate(); }}>
        <div className="space-y-1">
          <Label htmlFor="new-shift-participant">Participant</Label>
          <select
            id="new-shift-participant"
            className="h-9 w-full rounded-md border bg-transparent px-3 text-sm"
            style={{ borderColor: "var(--cc-border)" }}
            value={participantId}
            onChange={(e) => { setParticipantId(e.target.value); setWorker(null); }}
            required
          >
            <option value="">Choose a participant</option>
            {(participants.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.preferred_name || p.full_name}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-3 space-y-1 sm:col-span-1"><Label htmlFor="new-shift-day">Day</Label><Input id="new-shift-day" type="date" value={day} onChange={(e) => { setDay(e.target.value); setWorker(null); }} required /></div>
          <div className="space-y-1"><Label htmlFor="new-shift-from">From</Label><Input id="new-shift-from" type="time" value={from} onChange={(e) => { setFrom(e.target.value); setWorker(null); }} required /></div>
          <div className="space-y-1"><Label htmlFor="new-shift-to">To</Label><Input id="new-shift-to" type="time" value={to} onChange={(e) => { setTo(e.target.value); setWorker(null); }} required /></div>
        </div>
        {from >= to && <p className="text-[12px]" style={{ color: "#9F1239" }}>The end time needs to be after the start.</p>}

        <div className="space-y-2">
          <Label>Worker</Label>
          {worker ? (
            <div className="flex items-center justify-between rounded-xl border px-3 py-2" style={{ borderColor: "var(--cc-border)" }}>
              <span className="text-[13px] font-semibold">{worker.full_name || worker.email}</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => setWorker(null)}>Change</Button>
            </div>
          ) : ready ? (
            <WorkerPicker start={start} end={end} participantId={participantId} onPick={setWorker} />
          ) : (
            <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>Pick a participant and time to see who's free.</p>
          )}
        </div>

        <Button type="submit" disabled={!ready} loading={create.isPending}>
          {worker ? "Book shift" : "Add without a worker"}
        </Button>
      </form>
    </SheetContent>
  );
}

type RosterFilter = "all" | "open";

function ShiftCard({ s, tz, onOpen }: { s: OfficeShift; tz?: string; onOpen: () => void }) {
  const cancelled = s.status === "cancelled";
  const open = !cancelled && !hasWorker(s);
  const st = statusOf(s);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full rounded-xl border px-2.5 py-2 text-left transition-colors hover:border-[var(--cc-brand-purple)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cc-plum)]"
      style={{
        background: open ? "var(--cc-amber-tint)" : "var(--cc-surface)",
        borderColor: open ? "transparent" : "var(--cc-border)",
        opacity: cancelled ? 0.55 : 1,
      }}
    >
      <div className="text-[11.5px] font-semibold tabular-nums" style={{ color: "var(--cc-muted)" }}>
        {fmtTime(s.scheduled_start, tz)}
        {s.scheduled_end ? ` to ${fmtTime(s.scheduled_end, tz)}` : ""}
      </div>
      <div className={`truncate text-[13px] font-semibold ${cancelled ? "line-through" : ""}`}>{s.participant_name}</div>
      <div className="truncate text-[12px]" style={{ color: open ? "var(--cc-amber)" : "var(--cc-muted)", fontWeight: open ? 600 : 400 }}>
        {cancelled ? "Cancelled" : open ? "Needs a worker" : s.worker_name}
      </div>
      {st && !open && !cancelled && (
        <span className="mt-1 inline-block rounded-full px-1.5 py-px text-[10px] font-bold" style={{ background: st.bg, color: st.fg }}>
          {st.label}
        </span>
      )}
      {s.cannot_attend_reason && !cancelled && (
        <div className="mt-1 text-[11px] font-semibold" style={{ color: "var(--cc-amber)" }}>Worker can't make it</div>
      )}
    </button>
  );
}

export default function OfficeRosterPage() {
  const { user } = useAuth();
  const tz = user?.timezone;
  const [, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const openShift = params.get("shift");
  const creating = params.get("new") === "1";
  const newDay = params.get("day");
  const today = todayKey(tz);
  const [week, setWeek] = useState(weekStart(today));
  const [filter, setFilter] = useState<RosterFilter>("all");
  const [showCancelled, setShowCancelled] = useState(false);
  const weekEnd = addDays(week, 6);
  const shifts = useOrgQuery(["office", "shifts", week], { queryFn: () => listShifts(addDays(week, -1), addDays(week, 8)) });

  const inWeek = useMemo(() => {
    const keys = new Set(Array.from({ length: 7 }, (_, i) => addDays(week, i)));
    return (shifts.data ?? []).filter((s) => keys.has(dayKey(s.scheduled_start, tz)));
  }, [shifts.data, week, tz]);
  const needWorker = inWeek.filter((s) => s.status !== "cancelled" && !hasWorker(s)).length;
  const cancelledCount = inWeek.filter((s) => s.status === "cancelled").length;
  const shown = inWeek.filter(
    (s) => (showCancelled || s.status !== "cancelled") && (filter === "all" || (s.status !== "cancelled" && !hasWorker(s))),
  );

  const days = useMemo(() => {
    const byDay = new Map<string, OfficeShift[]>();
    for (let i = 0; i < 7; i++) byDay.set(addDays(week, i), []);
    for (const s of shown) byDay.get(dayKey(s.scheduled_start, tz))?.push(s);
    for (const list of byDay.values()) list.sort((a, b) => a.scheduled_start.localeCompare(b.scheduled_start));
    return [...byDay.entries()];
  }, [shown, week, tz]);

  const selected = (shifts.data ?? []).find((s) => s.id === openShift) ?? null;
  const close = () => navigate("/office/roster");
  const openOne = (id: string) => navigate(`/office/roster?shift=${encodeURIComponent(id)}`);
  const addOn = (key: string) => navigate(`/office/roster?new=1&day=${key}`);
  const isThisWeek = week === weekStart(today);

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Roster"
        info="Every shift in your organisation, one week at a time. Open a shift to find a worker, move it or cancel it."
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {fmtDate(week).replace(/ \d{4}$/, "")} to {fmtDate(weekEnd)}
            {needWorker > 0 && <Chip tone="amber">{needWorker} need{needWorker === 1 ? "s" : ""} a worker</Chip>}
          </span>
        }
        action={<Button onClick={() => navigate("/office/roster?new=1")}><Plus /> New shift</Button>}
      />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <FilterChips<RosterFilter>
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All shifts", count: inWeek.length - cancelledCount },
              { value: "open", label: "Needs a worker", count: needWorker },
            ]}
          />
          {cancelledCount > 0 && (
            <button
              type="button"
              aria-pressed={showCancelled}
              onClick={() => setShowCancelled((v) => !v)}
              className="min-h-8 rounded-full px-3 text-[12.5px] font-semibold hover:bg-[var(--cc-soft)]"
              style={{ color: "var(--cc-muted)" }}
            >
              {showCancelled ? "Hide" : "Show"} cancelled ({cancelledCount})
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="icon" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft /></Button>
          <Button variant="outline" disabled={isThisWeek} onClick={() => setWeek(weekStart(today))}>This week</Button>
          <Button variant="outline" size="icon" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight /></Button>
        </div>
      </div>

      {shifts.isError && <p className="mb-3 text-[13px]">The roster couldn't be loaded. Refresh the page to try again.</p>}

      {/* Large screens: the week as seven columns. */}
      <div className="hidden overflow-hidden rounded-2xl border lg:grid lg:grid-cols-7" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        {days.map(([key, list], i) => {
          const isToday = key === today;
          const d = new Date(`${key}T12:00:00Z`);
          return (
            <section key={key} className={`group flex min-w-0 flex-col ${i > 0 ? "border-l" : ""}`} style={{ borderColor: "var(--cc-border)" }} aria-label={fmtDay(`${key}T12:00:00Z`)}>
              <header
                className="flex items-baseline justify-between gap-1 border-b px-3 py-2"
                style={{ borderColor: "var(--cc-border)", background: isToday ? "var(--cc-brand-purple-soft)" : undefined }}
              >
                <span className="text-[11px] font-bold uppercase tracking-[0.1em]" style={{ color: isToday ? "var(--cc-brand-purple)" : "var(--cc-muted)" }}>
                  {d.toLocaleDateString("en-AU", { weekday: "short", timeZone: "UTC" })}
                </span>
                <span className="text-[18px] font-black tabular-nums" style={{ fontFamily: "var(--app-font-display)", color: isToday ? "var(--cc-brand-purple)" : "var(--cc-text)" }}>
                  {d.getUTCDate()}
                </span>
              </header>
              <div className="flex min-h-[260px] flex-1 flex-col gap-1.5 p-2" style={{ background: key < today ? "var(--cc-bg)" : undefined }}>
                {shifts.isLoading ? (
                  <div className="h-14 animate-pulse rounded-xl" style={{ background: "var(--cc-soft)" }} />
                ) : (
                  list.map((s) => <ShiftCard key={s.id} s={s} tz={tz} onOpen={() => openOne(s.id)} />)
                )}
                {key >= today && !shifts.isLoading && (
                  <button
                    type="button"
                    onClick={() => addOn(key)}
                    className={`mt-auto flex min-h-8 items-center justify-center gap-1 rounded-xl border border-dashed text-[12px] font-semibold transition-opacity hover:bg-[var(--cc-soft)] ${list.length ? "opacity-0 focus:opacity-100 group-hover:opacity-100" : "opacity-70"}`}
                    style={{ borderColor: "var(--cc-border)", color: "var(--cc-muted)" }}
                    aria-label={`Add a shift on ${fmtDay(`${key}T12:00:00Z`)}`}
                  >
                    <Plus size={13} /> Add
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Smaller screens: only the days that have shifts. */}
      <div className="space-y-3 lg:hidden">
        {shifts.isLoading ? (
          <Loading text="Loading the week" />
        ) : days.every(([, list]) => list.length === 0) ? (
          <div className="rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
            <Empty
              icon={CalendarDays}
              title={filter === "open" ? "Every shift this week has a worker" : "No shifts this week"}
              action={<Button variant="outline" onClick={() => navigate("/office/roster?new=1")}><Plus /> New shift</Button>}
            />
          </div>
        ) : (
          days
            .filter(([, list]) => list.length > 0)
            .map(([key, list]) => (
              <section key={key} className="overflow-hidden rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
                <h2 className="flex items-center gap-2 border-b px-4 py-2.5 text-[13px] font-black" style={{ borderColor: "var(--cc-border)" }}>
                  {fmtDay(`${key}T12:00:00Z`)}
                  {key === today && <Chip tone="purple">Today</Chip>}
                </h2>
                <div className="space-y-1.5 p-2">
                  {list.map((s) => <ShiftCard key={s.id} s={s} tz={tz} onOpen={() => openOne(s.id)} />)}
                </div>
              </section>
            ))
        )}
      </div>

      <Sheet open={!!selected || creating} onOpenChange={(o) => { if (!o) close(); }}>
        {selected && <ShiftPanel key={selected.id} shift={selected} tz={tz} onDone={close} />}
        {creating && <NewShiftPanel key={newDay ?? "new"} defaultDay={newDay && newDay >= today ? newDay : today > week ? today : week} onDone={close} />}
      </Sheet>
    </OfficeLayout>
  );
}
