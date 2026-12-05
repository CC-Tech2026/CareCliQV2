/**
 * RosterBoard — unified drag-and-drop weekly roster.
 * Replaces the separate "week" (click-only) and "schedule" (hourly DnD) views
 * with a single day-grained worker × day grid: click OR drag to assign,
 * drag a card between workers/days (same day only) to reassign, availability
 * shading shows where a coordinator can safely drop a shift.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { format, addDays, isToday, parseISO, differenceInMinutes, eachDayOfInterval, getDay } from "date-fns";
import {
  AlertTriangle, ChevronRight, Clock3, GripVertical,
  Loader2, Minus, Plus, User2, Users, XCircle, MinusCircle, CalendarPlus, Repeat,
} from "lucide-react";
import {
  assignExistingShift,
  getWorkerConflicts,
  rescheduleShift,
  unassignShift,
  type CoordinatorShiftRecord,
  type WorkerStats,
  type ConflictItem,
  type BlackoutDate,
} from "@/services/coordinatorService";
import { useAuth } from "@/contexts/AuthContext";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import { useToast } from "@/hooks/use-toast";
import { UnassignedShiftPanel } from "@/components/coordinator/UnassignedShiftPanel";
import { ConflictModal, type PendingDrop } from "@/components/coordinator/ConflictModal";
import { ZoneLabel } from "@/components/branches/ZoneLabel";
import { PersonPreview } from "./PersonPreview";
import { PersonPhoto } from "@/components/ui/person-photo";
import { matchesPerson, rosterLabels, workerSearchText } from "@/lib/person-identity";
import { ShiftHoverCard, shiftLiveStatus } from "./ShiftHoverCard";
import { TimeGridCalendar } from "./TimeGridCalendar";
import {
  FIT_COLORS,
  OPEN_ROW_ID,
  UNASSIGNED_PLACEHOLDER_ID,
  isOpenShift,
  workerFit,
  type AvailabilityMap,
  type Fit,
} from "./rosterShared";
import { CALENDAR_LEGEND, RosterCalendar, snapMinutes, swallowNextClick, useFillHeight } from "./RosterCalendar";
import { DEFAULT_CALENDAR_VIEW, type CalendarView } from "./rosterShared";
import { appLocalDateKey, appMinutesOfDay, datetimeLocalValueToUtcIso, displayDate, formatAppTime, zonedDate } from "@/lib/datetime";
import { clock, shiftTone, UNAVAILABLE_FILL } from "./rosterShared";

const PLUM   = "var(--cc-plum)";
const CORAL  = "var(--cc-coral)";
const TEXT   = "var(--cc-text)";
const MUTED  = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const SOFT   = "var(--cc-soft)";
/** Above this many staff the board starts on who's rostered, not everyone,
 *  and the rostering page lays a week out by person rather than by hour. */
export const BIG_TEAM = 15;
const SHOW_EVERYONE_KEY = "carecliq.roster.showEveryone";

function statusColors(status?: string | null) {
  const tone = shiftTone(status, status === "unassigned");
  return { bg: tone.bg, color: tone.fg, border: tone.accent };
}

/** Deterministic avatar colour per worker. Keyed on their id, not their name,
 *  so two people called Sam Nguyen don't look the same. */
const AVATAR_PALETTE = [
  { bg: "#F3E8FF", fg: "#7C3AED" },
  { bg: "#FCE3EB", fg: "#DB2777" },
  { bg: "#DBEAFE", fg: "#1D4ED8" },
  { bg: "#DCFCE7", fg: "#15803D" },
  { bg: "#FEF3C7", fg: "#B45309" },
  { bg: "#E0F2FE", fg: "#0369A1" },
];
function avatarColor(key: string) {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}
function initials(name: string) {
  return name.split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase();
}
function parseStart(s: CoordinatorShiftRecord): Date | null {
  if (!s.scheduled_start) return null;
  try { return parseISO(s.scheduled_start); } catch { return null; }
}
/** ISO weekday (1 = Monday … 7 = Sunday) — the numbering worker
 * availability is saved in (WorkerAvailabilityPanel, the matching and
 * capacity services). This used to be 0 = Monday, which shifted every
 * worker's availability by a day: Mondays showed as unavailable (no way to
 * add a shift, and any shift already there hidden) and Saturdays as open. */
export function isoWeekday(date: Date): number {
  const js = getDay(date); // 0=Sun..6=Sat
  return js === 0 ? 7 : js;
}
function isBlackout(date: Date, blackouts: BlackoutDate[] = []): boolean {
  const key = format(date, "yyyy-MM-dd");
  return blackouts.some((b) => b.start_date <= key && key <= b.end_date);
}

// ── Draggable shift chip (unassigned tray + assigned cells) ──────────────────
function ShiftCard({
  shift, dimmed = false, onClick, colorBy = "status",
}: { shift: CoordinatorShiftRecord; dimmed?: boolean; onClick?: () => void; colorBy?: "status" | "worker" }) {
  const { translate } = useAccessibility();
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: shift.id,
    data: { shift },
  });
  const clrs = statusColors(shift.status);
  const start = parseStart(shift);
  const end = shift.scheduled_end ? parseISO(shift.scheduled_end) : null;

  if (colorBy === "worker") {
    // One colour per worker so a row reads as that person's week; status is
    // a dot (on shift / not clocked in) and the hover card has the detail.
    const tint = avatarColor(shift.worker_id || shift.worker_name || "Worker");
    const live = shiftLiveStatus(shift);
    const dot = live === "on_shift" ? "var(--cc-status-success)" : live === "late" ? "var(--cc-status-danger)" : null;
    return (
      <ShiftHoverCard shift={shift}>
        <div
          ref={setNodeRef}
          style={{
            transform: CSS.Translate.toString(transform),
            opacity: isDragging ? 0.25 : dimmed || live === "cancelled" ? 0.5 : 1,
            background: tint.bg,
            boxShadow: live === "on_shift" ? `inset 0 0 0 1.5px ${tint.fg}` : undefined,
            cursor: onClick ? "pointer" : "grab",
          }}
          {...listeners}
          {...attributes}
          onClick={onClick}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); onClick?.(); } else { listeners?.onKeyDown?.(event); } }}
          className="select-none rounded-lg px-2.5 py-2 transition-shadow hover:shadow-md"
        >
          <p
            className="flex items-center gap-1.5 text-[11.5px] font-bold leading-tight"
            style={{ color: "#1A1A2E", textDecoration: live === "cancelled" ? "line-through" : undefined }}
          >
            {dot && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot }} />}
            {start ? `${formatAppTime(shift.scheduled_start!, shift.timezone)}${end ? ` – ${formatAppTime(shift.scheduled_end!, shift.timezone)}` : ""}` : ""}
            {start && <ZoneLabel tz={shift.timezone} at={shift.scheduled_start!} />}
          </p>
          <p className="mt-0.5 flex items-center gap-1 truncate text-[11px]" style={{ color: tint.fg }}>
            {shift.series_id && <Repeat size={10} aria-label="Regular schedule" className="shrink-0" />}
            {shift.is_shadow_shift && <Users size={10} aria-label="Shadow shift" className="shrink-0" />}
            <span className="truncate">{shift.participant_name || translate("common.participant")}</span>
          </p>
        </div>
      </ShiftHoverCard>
    );
  }

  return (
    <ShiftHoverCard shift={shift}>
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        opacity: isDragging ? 0.25 : dimmed ? 0.5 : 1,
        borderLeftColor: clrs.border,
        background: clrs.bg,
        cursor: onClick ? "pointer" : "grab",
      }}
      {...listeners}
      {...attributes}
      onClick={onClick}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); onClick?.(); } else { listeners?.onKeyDown?.(event); } }}
      className="group flex items-start gap-1 rounded-md border-l-[3px] px-2 py-1.5 select-none transition-shadow hover:shadow-sm"
    >
      <GripVertical size={10} className="mt-0.5 shrink-0 opacity-40 group-hover:opacity-80" style={{ color: clrs.color }} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1 truncate text-[10.5px] font-black leading-tight" style={{ color: clrs.color }}>
          {shift.series_id && <Repeat size={10} aria-label="Regular schedule" className="shrink-0" />}
          {shift.is_shadow_shift && (
            <span
              className="inline-flex shrink-0"
              title={shift.shadow_of_worker_name ? `Shadowing ${shift.shadow_of_worker_name}` : "Shadow shift"}
            >
              <Users size={10} aria-label="Shadow shift" />
            </span>
          )}
          <span className="truncate">{shift.participant_name || translate("common.participant")}</span>
        </p>
        {start && (
          <p className="truncate text-[9.5px] font-medium opacity-80" style={{ color: clrs.color }}>
            {formatAppTime(shift.scheduled_start!, shift.timezone)}{end ? `–${formatAppTime(shift.scheduled_end!, shift.timezone)}` : ""}
            <ZoneLabel tz={shift.timezone} at={shift.scheduled_start!} className="ml-1" />
          </p>
        )}
      </div>
    </div>
    </ShiftHoverCard>
  );
}

function ShiftDragClone({ shift }: { shift: CoordinatorShiftRecord }) {
  const { translate } = useAccessibility();
  const clrs = statusColors(shift.status);
  const start = parseStart(shift);
  const end = shift.scheduled_end ? parseISO(shift.scheduled_end) : null;
  return (
    <div
      className="w-48 rotate-2 rounded-xl border-2 shadow-2xl px-3 py-2.5"
      style={{ borderColor: clrs.border, background: clrs.bg, cursor: "grabbing" }}
    >
      <p className="text-[12px] font-black" style={{ color: clrs.color }}>
        {shift.participant_name || translate("common.participant")}
      </p>
      {start && (
        <p className="text-[11px] font-medium opacity-80" style={{ color: clrs.color }}>
          {format(zonedDate(shift.scheduled_start!, shift.timezone), "EEE d MMM")}, {formatAppTime(shift.scheduled_start!, shift.timezone)}{end ? ` – ${formatAppTime(shift.scheduled_end!, shift.timezone)}` : ""}
          <ZoneLabel tz={shift.timezone} at={shift.scheduled_start!} className="ml-1" />
        </p>
      )}
    </div>
  );
}

// ── Droppable worker × day cell ───────────────────────────────────────────────
function DayCell({
  workerId, dayIso, disabled, cellBg, children, style, minWidth = 132, fit,
}: {
  minWidth?: number;
  /** While a shift is dragged: how this worker suits it, which colours the drop. */
  fit?: Fit;
  workerId: string;
  dayIso: string;
  disabled: boolean;
  cellBg: string;
  children?: React.ReactNode;
  style?: React.CSSProperties;
}) {
  const { isOver, setNodeRef } = useDroppable({
    id: `${workerId}|${dayIso}`,
    data: { workerId, dayIso },
    disabled,
  });
  return (
    <td
      ref={setNodeRef}
      className="px-1.5 py-1.5 align-top transition-colors"
      style={{
        background: isOver && !disabled ? (fit ? FIT_COLORS[fit.tone].bg : "var(--cc-plum-soft)") : cellBg,
        boxShadow: isOver && !disabled && fit ? `inset 0 0 0 2px ${FIT_COLORS[fit.tone].border}` : undefined,
        opacity: disabled ? 0.4 : 1,
        minWidth,
        minHeight: 56,
        ...style,
      }}
    >
      {children}
    </td>
  );
}

// ── Unassign confirmation modal ───────────────────────────────────────────────
// (ConflictModal + PendingDrop now live in ./ConflictModal.tsx — shared with
// UnassignedShiftPanel so every assign-a-worker entry point confirms the same way.)

function UnassignModal({
  shift, workerName, onConfirm, onCancel, confirming, warning,
}: {
  shift: CoordinatorShiftRecord; workerName: string; onConfirm: () => void; onCancel: () => void; confirming: boolean; warning?: string;
}) {
  const { translate, translateParams } = useAccessibility();
  const start = parseStart(shift);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-2xl border bg-white shadow-2xl" style={{ borderColor: BORDER }}>
        <div className="px-5 pt-5 pb-4" style={{ borderBottom: `1px solid ${BORDER}` }}>
          <h2 className="text-[15px] font-black" style={{ color: TEXT }}>{translate("coordinator.dnd.removeWorker")}</h2>
          <p className="mt-0.5 text-[12px]" style={{ color: MUTED }}>
            {translateParams("coordinator.dnd.removeWorkerDesc", {
              worker: workerName,
              shift: shift.participant_name || translate("coordinator.dnd.thisShift"),
              date: start && shift.scheduled_start ? ` on ${format(zonedDate(shift.scheduled_start, shift.timezone), "d MMM")}` : "",
            })}
          </p>
        </div>
        {warning && (
          <div className="mx-5 my-3 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
            <AlertTriangle size={12} className="text-amber-600" />
            <p className="text-[11px] font-medium text-amber-800">{warning}</p>
          </div>
        )}
        <div className="flex justify-end gap-2 px-5 py-4">
          <button onClick={onCancel} className="rounded-full px-4 py-1.5 text-[12px] font-bold" style={{ background: SOFT, color: MUTED }}>
            {translate("common.cancel")}
          </button>
          <button
            onClick={onConfirm}
            disabled={confirming}
            className="rounded-full px-4 py-1.5 text-[12px] font-bold text-white"
            style={{ background: CORAL, opacity: confirming ? 0.65 : 1 }}
          >
            {confirming ? translate("coordinator.dnd.removing") : translate("coordinator.dnd.removeWorkerBtn")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main board ─────────────────────────────────────────────────────────────
interface RosterBoardProps {
  newShiftId?: string | null;
  weekStart: Date;
  shifts: CoordinatorShiftRecord[];
  workers: WorkerStats[];
  availMap: AvailabilityMap;
  loadingAvail: boolean;
  onCellClick: (worker: WorkerStats, dateKey: string) => void;
  /** Adds an open (unassigned) shift on a day, from the open shifts row. */
  onOpenShiftCreate?: (dateKey: string) => void;
  onRefresh: () => void;
  /** "worker" gives each worker's shifts their own colour (Master Schedule). */
  colorBy?: "status" | "worker";
  /** False hides the "+" add-shift buttons, for viewers who can't create shifts. */
  allowCreate?: boolean;
  /** Seven days from weekStart, fourteen, or one day as a calendar. */
  view?: "week" | "fortnight" | "day";
  /** The day view's day, yyyy-MM-dd. */
  dayKey?: string;
  /** Day view: add a shift at a time, for a worker or (null) as an open shift.
   *  The calendar layout also passes an end time when a slot was dragged over. */
  onCreateAt?: (worker: WorkerStats | null, dateKey: string, time: string, endTime?: string) => void;
  /** Week and fortnight: a day's heading opens that day on its own. */
  onOpenDay?: (dateKey: string) => void;
  /** "time": a calendar like Google Calendar (days across, hours down, shifts
   *  coloured by worker) for every view. "calendar": a column per worker, hours
   *  down. "grid": a row per worker. */
  layout?: "time" | "calendar" | "grid";
  /** The calendar layout: workers whose shifts are hidden, and whether open shifts show. */
  hiddenWorkers?: Set<string>;
  showOpenShifts?: boolean;
  /** A shift from a regular schedule: change the schedule from its day. */
  onChangeSeries?: (shift: CoordinatorShiftRecord) => void;
  /** The hour calendar's direction, zoom, lane size and hours shown. */
  calendarView?: CalendarView;
  /** The page shows its own legend, search and who's-on-the-board switch. */
  hideLegend?: boolean;
  /** Find a worker on the board, when the page holds the search box. */
  peopleQuery?: string;
  /** Big team: everyone, or only who's rostered, when the page holds the switch. */
  showEveryone?: boolean;
  /** "Show everyone" from the board's no-one-matches note, when the page holds those. */
  onShowEveryoneReset?: () => void;
}

export function RosterBoard({
  newShiftId, weekStart, shifts, workers, availMap, loadingAvail, onCellClick, onOpenShiftCreate, onRefresh,
  colorBy = "status", allowCreate = true, view = "week", dayKey, onCreateAt, onOpenDay, layout = "grid",
  onChangeSeries, calendarView = DEFAULT_CALENDAR_VIEW, hideLegend = false,
  peopleQuery: peopleQueryProp, showEveryone: showEveryoneProp, onShowEveryoneReset,
  hiddenWorkers, showOpenShifts = true,
}: RosterBoardProps) {
  const { translate, translateParams } = useAccessibility();
  const { toast } = useToast();
  const { user } = useAuth();
  const orgId = user?.organizationId ?? "__";
  const qc = useQueryClient();

  const [activeShift, setActiveShift] = useState<CoordinatorShiftRecord | null>(null);
  const [pendingDrop, setPendingDrop] = useState<PendingDrop | null>(null);
  const [checkingConflicts, setCheckingConflicts] = useState(false);
  const [pendingUnassign, setPendingUnassign] = useState<{ shift: CoordinatorShiftRecord; workerName: string; warning?: string } | null>(null);
  const [detailShift, setDetailShift] = useState<CoordinatorShiftRecord | null>(null);

  // Deep-link from a coordinator notification (worker cancelled / offer queue
  // exhausted) — opens the reassignment panel for that shift once it's loaded,
  // then strips the param so it doesn't reopen on refetch or reload.
  const openedFromQueryRef = useRef(false);
  useEffect(() => {
    if (openedFromQueryRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const openId = params.get("openShift");
    if (!openId) return;
    const match = shifts.find((s) => s.id === openId);
    if (!match) return;
    openedFromQueryRef.current = true;
    setDetailShift(match);
    params.delete("openShift");
    const next = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${next ? `?${next}` : ""}`);
  }, [shifts]);

  const dayCount = view === "fortnight" ? 14 : 7;
  const days = eachDayOfInterval({ start: weekStart, end: addDays(weekStart, dayCount - 1) });
  const colWidth = view === "fortnight" ? 96 : 132;
  const calendar = view === "day" ? !!dayKey : layout === "calendar";

  const byWorkerDay = useMemo(() => {
    const map = new Map<string, CoordinatorShiftRecord[]>();
    for (const s of shifts) {
      const d = parseStart(s);
      if (!d || !s.worker_id || s.worker_id === UNASSIGNED_PLACEHOLDER_ID) continue;
      // Column = the shift's own local day (its participant's branch)
      const key = `${s.worker_id}|${appLocalDateKey(s.scheduled_start!, s.timezone)}`;
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return map;
  }, [shifts]);

  const unassigned = useMemo(
    () => shifts.filter((s) => !s.worker_id || s.worker_id === UNASSIGNED_PLACEHOLDER_ID).sort((a, b) => (a.scheduled_start ?? "").localeCompare(b.scheduled_start ?? "")),
    [shifts]
  );

  const openByDay = useMemo(() => {
    const map = new Map<string, CoordinatorShiftRecord[]>();
    for (const s of unassigned) {
      if (!s.scheduled_start) continue;
      const key = appLocalDateKey(s.scheduled_start, s.timezone);
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return map;
  }, [unassigned]);
  const weekKeys = days.map((d) => format(d, "yyyy-MM-dd"));
  const openThisWeek = weekKeys.reduce((n, key) => n + (openByDay.get(key)?.length ?? 0), 0);
  const openOtherWeeks = unassigned.length - openThisWeek;

  // Labels worked out over the whole team: full names, and a staff ID or
  // suburb for two people with the same name.
  const labels = useMemo(() => rosterLabels(workers), [workers]);
  const gridRef = useRef<HTMLDivElement>(null);
  const gridHeight = useFillHeight(gridRef);

  // With a big team the board would be a column (or row) for everyone every
  // day, so by default it shows who's rostered in this period, with a switch
  // to everyone; finding someone by name, staff ID or suburb always works.
  const bigTeam = workers.length > BIG_TEAM;
  const [peopleQueryState, setPeopleQuery] = useState("");
  const peopleQuery = peopleQueryProp ?? peopleQueryState;
  const [showEveryoneState, setShowEveryoneState] = useState(() => {
    try { return localStorage.getItem(SHOW_EVERYONE_KEY) === "1"; } catch { return false; }
  });
  const showEveryone = showEveryoneProp ?? showEveryoneState;
  const setShowEveryone = (next: boolean) => {
    setShowEveryoneState(next);
    try { localStorage.setItem(SHOW_EVERYONE_KEY, next ? "1" : "0"); } catch { /* private mode */ }
  };
  const rosteredIds = useMemo(() => {
    const keys = new Set(view === "day" && dayKey ? [dayKey] : days.map((d) => format(d, "yyyy-MM-dd")));
    const ids = new Set<string>();
    for (const s of shifts) {
      if (s.worker_id && s.scheduled_start && keys.has(appLocalDateKey(s.scheduled_start, s.timezone))) ids.add(s.worker_id);
    }
    return ids;
  }, [shifts, days, view, dayKey]);
  // Support workers first: they're who gets rostered. Office staff (who can
  // still pick up a shift) follow, so the rows a rosterer needs lead the board.
  // Alphabetical within each, so two people with the same name sit together.
  const rosterRows = useMemo(() => {
    const rank = (w: WorkerStats) => ((w.role ?? "support_worker") === "support_worker" ? 0 : 1);
    const sorted = [...workers].sort((a, b) => rank(a) - rank(b) || a.full_name.localeCompare(b.full_name));
    if (peopleQuery.trim()) return sorted.filter((w) => matchesPerson(peopleQuery, [workerSearchText(w)]));
    if (bigTeam && !showEveryone) return sorted.filter((w) => rosteredIds.has(w.id));
    return sorted;
  }, [workers, peopleQuery, bigTeam, showEveryone, rosteredIds]);
  const weekHoursByWorker = useMemo(() => {
    const totals = new Map<string, number>();
    for (const s of shifts) {
      if (!s.worker_id || s.worker_id === UNASSIGNED_PLACEHOLDER_ID) continue;
      const start = parseStart(s);
      const end = s.scheduled_end ? parseISO(s.scheduled_end) : null;
      if (!start || !end) continue;
      const hrs = (end.getTime() - start.getTime()) / 3_600_000;
      totals.set(s.worker_id, (totals.get(s.worker_id) ?? 0) + Math.max(hrs, 0));
    }
    return totals;
  }, [shifts]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const assignMut = useMutation({
    mutationFn: ({ shiftId, workerId, confirm }: { shiftId: string; workerId: string; confirm: boolean }) =>
      assignExistingShift(shiftId, { worker_id: workerId, confirm_conflicts: confirm }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [orgId, "coordinator"] });
      toast({ title: translate("coordinator.dnd.shiftAssigned"), description: translate("coordinator.dnd.workerNotified") });
      setPendingDrop(null);
      onRefresh();
    },
    onError: (err: Error) => {
      toast({ title: translate("coordinator.dnd.assignmentFailed"), description: err.message, variant: "destructive" });
      setPendingDrop(null);
    },
  });

  const unassignMut = useMutation({
    mutationFn: (shiftId: string) => unassignShift(shiftId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [orgId, "coordinator"] });
      toast({ title: translate("coordinator.dnd.workerRemoved"), description: translate("coordinator.dnd.shiftUnassigned") });
      setPendingUnassign(null);
      onRefresh();
    },
    onError: (err: Error) => {
      toast({ title: translate("coordinator.dnd.unassignFailed"), description: err.message, variant: "destructive" });
      setPendingUnassign(null);
    },
  });

  /** Times can change until the shift starts, and not once it's done or cancelled. */
  const canEditTimes = useCallback((shift: CoordinatorShiftRecord) => {
    if (!allowCreate) return false;
    if (!["scheduled", "unassigned", "offered"].includes(shift.status ?? "scheduled")) return false;
    return !!shift.scheduled_start && new Date(shift.scheduled_start).getTime() > Date.now();
  }, [allowCreate]);

  // Moves or stretches a shift. A clash for its worker (another shift then,
  // leave) stops it; softer warnings (overtime, outside their hours) go
  // through and are said in the confirmation.
  const retimeShift = useCallback(async (shift: CoordinatorShiftRecord, start: string, end: string) => {
    const newDay = appLocalDateKey(start, shift.timezone);
    const movedDay = !!shift.scheduled_start && newDay !== appLocalDateKey(shift.scheduled_start, shift.timezone);
    const label = `${movedDay ? `${format(displayDate(newDay), "EEE d MMM")}, ` : ""}${clock(appMinutesOfDay(start, shift.timezone))} to ${clock(appMinutesOfDay(end, shift.timezone))}`;
    let warning: string | undefined;
    try {
      if (!isOpenShift(shift)) {
        const check = await getWorkerConflicts(shift.worker_id!, start, end, { participantId: shift.participant_id, excludeShiftId: shift.id });
        const hard = check.conflicts.find((c) => c.severity === "error");
        if (hard) {
          toast({ title: "Couldn't change the time", description: hard.message, variant: "destructive" });
          return;
        }
        warning = [...check.conflicts, ...check.skill_warnings][0]?.message;
      }
      await rescheduleShift(shift.id, { scheduled_start: start, scheduled_end: end });
      qc.invalidateQueries({ queryKey: [orgId, "coordinator"] });
      toast({
        title: `${shift.participant_name ?? "Shift"} now ${label}`,
        description: warning ?? (isOpenShift(shift) ? undefined : `${shift.worker_name ?? "The worker"} has been told.`),
      });
      onRefresh();
    } catch (err) {
      toast({ title: "Couldn't change the time", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    }
  }, [qc, orgId, toast, onRefresh]);

  // Moves a shift to a day and start time (minutes from midnight), keeping its
  // length. Worked out on the participant's clock, so a move across a daylight
  // saving change still starts at the time it was dropped on.
  const moveShiftTo = useCallback((shift: CoordinatorShiftRecord, dayKey: string, startMinute: number) => {
    if (!shift.scheduled_start || !shift.scheduled_end) return;
    const length = new Date(shift.scheduled_end).getTime() - new Date(shift.scheduled_start).getTime();
    const hhmm = `${String(Math.floor(startMinute / 60)).padStart(2, "0")}:${String(startMinute % 60).padStart(2, "0")}`;
    const start = datetimeLocalValueToUtcIso(`${dayKey}T${hhmm}`, shift.timezone);
    if (new Date(start).getTime() <= Date.now()) {
      toast({ title: "Couldn't move the shift", description: "That time has already passed.", variant: "destructive" });
      return;
    }
    void retimeShift(shift, start, new Date(new Date(start).getTime() + length).toISOString());
  }, [retimeShift, toast]);

  const resizeShift = useCallback((shift: CoordinatorShiftRecord, dayKey: string, endMinute: number) => {
    if (!shift.scheduled_start) return;
    const endDay = endMinute >= 24 * 60 ? format(addDays(parseISO(dayKey), 1), "yyyy-MM-dd") : dayKey;
    const m = endMinute % (24 * 60);
    const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    void retimeShift(shift, shift.scheduled_start, datetimeLocalValueToUtcIso(`${endDay}T${hhmm}`, shift.timezone));
  }, [retimeShift]);

  const handleDragStart = useCallback(({ active }: DragStartEvent) => {
    const shift = active.data.current?.shift as CoordinatorShiftRecord | undefined;
    if (shift) setActiveShift(shift);
  }, []);

  const handleDragEnd = useCallback(async ({ active, over, delta }: DragEndEvent) => {
    setActiveShift(null);
    if (calendar) swallowNextClick();
    if (!over || !active.data.current?.shift) return;
    const shift = active.data.current.shift as CoordinatorShiftRecord;
    const { workerId, dayIso } = over.data.current as { workerId: string; dayIso: string };
    // Calendar: dropped in its own column (the same worker, or open shifts),
    // on its own day or another, is a new time. Up or down changes the time.
    if (calendar && shift.scheduled_start && shift.scheduled_end) {
      const ownColumn = workerId === OPEN_ROW_ID ? isOpenShift(shift) : shift.worker_id === workerId;
      const fromDay = appLocalDateKey(shift.scheduled_start, shift.timezone);
      if (ownColumn) {
        const length = (new Date(shift.scheduled_end).getTime() - new Date(shift.scheduled_start).getTime()) / 60_000;
        const from = appMinutesOfDay(shift.scheduled_start, shift.timezone);
        const to = Math.max(0, Math.min(24 * 60 - Math.min(length, 24 * 60), from + snapMinutes((calendarView.orientation === "across" ? delta.x : delta.y) / (calendarView.hourPx / 60))));
        if ((to !== from || dayIso !== fromDay) && canEditTimes(shift)) moveShiftTo(shift, dayIso, to);
        return;
      }
      // Another worker takes it only on its own day.
      if (dayIso !== fromDay) return;
    }
    if (workerId === OPEN_ROW_ID) {
      if (shift.worker_id && shift.worker_id !== UNASSIGNED_PLACEHOLDER_ID) handleUnassignClick(shift);
      return;
    }
    if (!workerId || shift.worker_id === workerId) return;

    const worker = workers.find((w) => w.id === workerId);
    const workerName = worker?.full_name ?? translate("common.worker");
    if (!shift.scheduled_start || !shift.scheduled_end) {
      assignMut.mutate({ shiftId: shift.id, workerId, confirm: false });
      return;
    }

    setCheckingConflicts(true);
    try {
      const result = await getWorkerConflicts(workerId, shift.scheduled_start, shift.scheduled_end, {
        participantId: shift.participant_id,
        excludeShiftId: shift.id,
      });
      setCheckingConflicts(false);
      const allIssues = [...result.conflicts, ...result.skill_warnings];
      if (allIssues.length > 0) {
        setPendingDrop({ shift, workerId, workerName, conflicts: result.conflicts, skillWarnings: result.skill_warnings });
      } else {
        assignMut.mutate({ shiftId: shift.id, workerId, confirm: false });
      }
    } catch {
      setCheckingConflicts(false);
      assignMut.mutate({ shiftId: shift.id, workerId, confirm: true });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers, assignMut, translate, calendar, canEditTimes, moveShiftTo, calendarView]);

  function handleUnassignClick(shift: CoordinatorShiftRecord) {
    const worker = workers.find((w) => w.id === shift.worker_id);
    const workerName = worker?.full_name ?? translate("common.worker");
    const start = parseStart(shift);
    const minsUntil = start ? differenceInMinutes(start, new Date()) : Infinity;
    const warning = minsUntil < 1440 && minsUntil > 0
      ? (minsUntil < 60 ? translateParams("coordinator.dnd.shiftStartsInMins", { mins: String(minsUntil) }) : translateParams("coordinator.dnd.shiftStartsInHours", { hours: String(Math.round(minsUntil / 60)) }))
      : undefined;
    setPendingUnassign({ shift, workerName, warning });
  }

  const activeDayIso = activeShift?.scheduled_start ? appLocalDateKey(activeShift.scheduled_start, activeShift.timezone) : null;

  // While a shift is dragged: how each worker suits it, shown on their row.
  const shiftsByWorker = useMemo(() => {
    const map = new Map<string, CoordinatorShiftRecord[]>();
    for (const s of shifts) {
      if (!s.worker_id || s.worker_id === UNASSIGNED_PLACEHOLDER_ID) continue;
      map.set(s.worker_id, [...(map.get(s.worker_id) ?? []), s]);
    }
    return map;
  }, [shifts]);
  const fits = useMemo(() => {
    const map = new Map<string, Fit>();
    if (!activeShift) return map;
    for (const w of workers) {
      if (w.id === activeShift.worker_id) continue;
      map.set(w.id, workerFit({ shift: activeShift, avail: availMap[w.id], workerShifts: shiftsByWorker.get(w.id) ?? [] }));
    }
    return map;
  }, [activeShift, workers, availMap, shiftsByWorker]);

  return (
    <div className="space-y-3">
      {checkingConflicts && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/10">
          <div className="flex items-center gap-2 rounded-xl bg-white px-4 py-3 shadow-xl">
            <Loader2 size={14} className="animate-spin" style={{ color: PLUM }} />
            <span className="text-[12px] font-bold" style={{ color: TEXT }}>{translate("coordinator.dnd.checkingConflicts")}</span>
          </div>
        </div>
      )}
      {pendingDrop && (
        <ConflictModal
          pending={pendingDrop}
          onConfirm={() => assignMut.mutate({ shiftId: pendingDrop.shift.id, workerId: pendingDrop.workerId, confirm: true })}
          onCancel={() => setPendingDrop(null)}
          confirming={assignMut.isPending}
        />
      )}
      {pendingUnassign && (
        <UnassignModal
          shift={pendingUnassign.shift}
          workerName={pendingUnassign.workerName}
          warning={pendingUnassign.warning}
          onConfirm={() => unassignMut.mutate(pendingUnassign.shift.id)}
          onCancel={() => setPendingUnassign(null)}
          confirming={unassignMut.isPending}
        />
      )}

      {/* Legend — a lightweight caption, not a competing card: no border/box,
          solid dots instead of bordered swatches, and no persistent "click or
          drag to assign" instructional copy (that's onboarding-style text
          that just becomes noise once a coordinator already knows the UI). */}
      {!hideLegend && <div className="flex flex-wrap items-center gap-3 px-1">
        {(calendar ? CALENDAR_LEGEND : [
          { color: "#86EFAC", label: translate("coordinator.rostering.legend.available") },
          { color: "#F3A8C4", label: translate("coordinator.rostering.legend.assigned") },
          { color: "#FCD34D", label: translate("coordinator.rostering.legend.onLeave") },
          { color: "#CBD5E1", label: translate("coordinator.rostering.legend.notRostered") },
        ]).map((l) => (
          <div key={l.label} className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ background: l.color }} />
            <span className="text-[10.5px] font-medium" style={{ color: MUTED }}>{l.label}</span>
          </div>
        ))}
        {loadingAvail && <Loader2 size={11} className="animate-spin" style={{ color: MUTED }} />}
        {workers.length > 1 && (
          <div className="ml-auto flex w-full flex-wrap items-center gap-2 sm:w-auto">
            {bigTeam && (
              <div className="flex overflow-hidden rounded-full border text-[12px] font-medium" role="group" aria-label="Who's on the board" style={{ borderColor: BORDER }}>
                {([false, true] as const).map((everyone) => (
                  <button
                    key={String(everyone)}
                    type="button"
                    aria-pressed={showEveryone === everyone}
                    onClick={() => setShowEveryone(everyone)}
                    className="h-8 px-3 transition-colors"
                    style={showEveryone === everyone ? { background: "var(--cc-cta)", color: "white" } : { color: MUTED }}
                  >
                    {everyone ? `Everyone (${workers.length})` : `Rostered (${rosteredIds.size})`}
                  </button>
                ))}
              </div>
            )}
            <input
              type="search"
              value={peopleQuery}
              onChange={(e) => setPeopleQuery(e.target.value)}
              placeholder="Find a worker"
              aria-label="Find a worker by name, staff ID or suburb"
              title="Name, staff ID, suburb, phone or email"
              className="h-8 min-w-0 flex-1 rounded-full border bg-cc-surface px-3 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-cc-plum sm:w-48 sm:flex-none"
              style={{ borderColor: BORDER }}
            />
          </div>
        )}
      </div>}
      {layout !== "time" && workers.length > 1 && rosterRows.length === 0 && (
        <p className="rounded-xl border border-dashed px-4 py-3 text-[13px]" style={{ borderColor: BORDER, color: MUTED }}>
          {peopleQuery.trim()
            ? `No one matches "${peopleQuery.trim()}".`
            : "No one is rostered in this period yet."}{" "}
          <button
            type="button"
            className="font-semibold underline-offset-2 hover:underline"
            style={{ color: TEXT }}
            onClick={() => { setPeopleQuery(""); setShowEveryone(true); onShowEveryoneReset?.(); }}
          >
            Show everyone ({workers.length})
          </button>
        </p>
      )}

      {layout === "time" ? (
        <TimeGridCalendar
          dayKeys={view === "day" && dayKey ? [dayKey] : weekKeys}
          shifts={shifts}
          view={calendarView}
          hiddenWorkers={hiddenWorkers ?? new Set()}
          showOpen={showOpenShifts}
          allowCreate={allowCreate && !!onCreateAt}
          newShiftId={newShiftId}
          canEditTimes={canEditTimes}
          onSelect={setDetailShift}
          onMove={moveShiftTo}
          onResize={resizeShift}
          onCreate={(date, time, end) => onCreateAt?.(null, date, time, end ?? undefined)}
          onOpenDay={onOpenDay}
        />
      ) : (
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        {calendar ? (
          <RosterCalendar
            dayKeys={view === "day" && dayKey ? [dayKey] : weekKeys}
            onOpenDay={onOpenDay}
            workers={rosterRows}
            labels={labels}
            shifts={shifts}
            availMap={availMap}
            allowCreate={allowCreate && !!onCreateAt}
            newShiftId={newShiftId}
            activeShift={activeShift}
            fits={fits}
            onCreateAt={(worker, date, time) => onCreateAt?.(worker, date, time)}
            onSelect={setDetailShift}
            canEditTimes={canEditTimes}
            onResize={resizeShift}
            view={calendarView}
          />
        ) : (
        /* Worker × day grid: a row per person, so a team of 100 scrolls down
           with each name on the left and the days staying along the top. */
        <div ref={gridRef} role="region" aria-label="Roster by person" className="isolate overflow-auto rounded-xl border bg-cc-surface" style={{ borderColor: BORDER, maxHeight: gridHeight ?? undefined }}>
          <table className="w-full border-separate border-spacing-0">
            <thead>
              <tr>
                <th
                  className="sticky left-0 top-0 z-30 bg-cc-surface px-3 py-2 text-left text-[10px] font-black uppercase tracking-widest min-w-[176px]"
                  style={{ color: MUTED, borderBottom: `1px solid ${BORDER}` }}
                >
                  {translate("coordinator.rostering.worker")}
                </th>
                {days.map((d) => (
                  <th
                    key={d.toISOString()}
                    className="sticky top-0 z-20 px-1.5 py-1.5 text-center"
                    style={{ minWidth: colWidth, borderBottom: `1px solid ${BORDER}`, background: isToday(d) ? "var(--cc-today-header)" : "var(--cc-grid-header)" }}
                  >
                    <button
                      type="button"
                      disabled={!onOpenDay}
                      onClick={() => onOpenDay?.(format(d, "yyyy-MM-dd"))}
                      aria-label={onOpenDay ? `Open ${format(d, "EEEE d MMMM")} as a day calendar` : undefined}
                      title={onOpenDay ? "See this day hour by hour" : undefined}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg py-0.5 transition-colors enabled:hover:bg-cc-soft disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-cc-plum"
                    >
                      <span className="text-[10px] font-black uppercase tracking-wider" style={{ color: isToday(d) ? PLUM : MUTED }}>
                        {format(d, "EEE")}
                      </span>
                      <span
                        className="flex h-6 w-6 items-center justify-center rounded-full text-[13px] font-black"
                        style={{ background: isToday(d) ? "var(--cc-text)" : "transparent", color: isToday(d) ? "var(--cc-bg)" : TEXT }}
                      >
                        {format(d, "d")}
                      </span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(allowCreate || unassigned.length > 0) && (
                <tr>
                  <td className="sticky left-0 z-10 bg-cc-surface px-3 py-1.5" style={{ borderBottom: `2px solid ${BORDER}` }}>
                    <div className="flex items-center gap-2.5">
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                        style={{ background: "var(--cc-status-danger-bg)", color: "var(--cc-danger-text)" }}
                        aria-hidden="true"
                      >
                        <CalendarPlus size={16} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[12px] font-bold leading-tight" style={{ color: TEXT }}>Open shifts</p>
                        <p className="mt-0.5 text-[10px] font-medium" style={{ color: openThisWeek ? "var(--cc-danger-text)" : MUTED }}>
                          {openThisWeek ? `${openThisWeek} to fill` : "None to fill"}
                          {openOtherWeeks > 0 && <span style={{ color: MUTED }}> · {openOtherWeeks} in other weeks</span>}
                        </p>
                      </div>
                    </div>
                  </td>
                  {days.map((d) => {
                    const dayKey = format(d, "yyyy-MM-dd");
                    const dayOpen = openByDay.get(dayKey) ?? [];
                    const canCreateHere = allowCreate && !!onOpenShiftCreate && dayKey >= appLocalDateKey(new Date().toISOString());
                    // While dragging, only an assigned shift from this day can be
                    // dropped here (to take its worker off).
                    const dropDisabled =
                      activeShift != null &&
                      (activeDayIso !== dayKey || !activeShift.worker_id || activeShift.worker_id === UNASSIGNED_PLACEHOLDER_ID);
                    return (
                      <DayCell
                        key={d.toISOString()}
                        minWidth={colWidth}
                        workerId={OPEN_ROW_ID}
                        dayIso={dayKey}
                        disabled={dropDisabled}
                        cellBg={isToday(d) ? "var(--cc-today-col)" : "var(--cc-surface)"}
                        style={{ borderBottom: `2px solid ${BORDER}` }}
                      >
                        <div className="space-y-1">
                          {dayOpen.map((s) => (
                            <div key={s.id} className={"rounded-lg " + (newShiftId === s.id ? "outline-dashed outline-2 outline-offset-2 outline-[#E8457A] animate-in fade-in zoom-in-95 duration-500" : "")}>
                              <ShiftCard shift={s} colorBy={colorBy} onClick={() => setDetailShift(s)} />
                            </div>
                          ))}
                          {canCreateHere && (
                            <button
                              type="button"
                              aria-label={`Add an open shift on ${format(d, "EEEE d MMMM")}`}
                              onClick={() => onOpenShiftCreate!(dayKey)}
                              className={`group/open flex w-full items-center justify-center rounded-lg border-[1.5px] border-dashed border-transparent text-xs font-semibold transition-colors hover:border-cc-border hover:bg-cc-soft focus-visible:border-cc-plum focus-visible:outline-none ${dayOpen.length ? "h-7" : "min-h-10"}`}
                              style={{ color: MUTED }}
                            >
                              {/* Shown on hover and keyboard focus so the row stays calm; always shown on touch screens. */}
                              <span className="flex items-center gap-1 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/open:opacity-100 group-focus-visible/open:opacity-100">
                                <Plus size={13} /> Open shift
                              </span>
                            </button>
                          )}
                          {!canCreateHere && !dayOpen.length && <div className="h-10" />}
                        </div>
                      </DayCell>
                    );
                  })}
                </tr>
              )}
              {rosterRows.map((worker) => {
                const avail = availMap[worker.id];
                const avatar = avatarColor(worker.id);
                const weekHrs = weekHoursByWorker.get(worker.id) ?? 0;
                const maxHrs = avail?.max_hours_per_week;
                // A fortnight is measured against two weeks of the weekly cap.
                const capHrs = maxHrs != null ? maxHrs * (dayCount / 7) : null;
                const overCap = capHrs != null && weekHrs > capHrs;
                return (
                  <tr key={worker.id}>
                    <td className="sticky left-0 z-10 bg-cc-surface px-3 py-1.5" style={{ borderBottom: `1px solid ${BORDER}` }}>
                      <div className="flex items-center gap-2.5">
                        {worker.profile_photo_url ? (
                          <PersonPhoto name={worker.full_name} photoUrl={worker.profile_photo_url} size={30} />
                        ) : (
                          <div
                            className="h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-[11px] font-black shadow-sm"
                            style={{ background: avatar.bg, color: avatar.fg }}
                          >
                            {initials(worker.full_name)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <PersonPreview id={worker.id} name={worker.full_name} kind="worker" worker={worker} scheduledHours={weekHrs} maxHours={maxHrs} className="truncate text-[12px] font-bold leading-tight text-cc-text" />
                          {/* Someone else has this exact name: their staff ID or
                              suburb, on its own line straight under the name. */}
                          {labels.get(worker.id)?.detail && (
                            <p className="mt-0.5 truncate text-[10.5px] font-medium" style={{ color: TEXT }}>
                              {labels.get(worker.id)?.detail}
                            </p>
                          )}
                          <div className="flex items-center gap-2 mt-0.5 whitespace-nowrap">
                            {worker.avg_compliance != null && (
                              <span className="text-[10px] font-semibold" style={{ color: worker.avg_compliance >= 85 ? "#16A34A" : worker.avg_compliance >= 60 ? "#D97706" : "#DC2626" }}>
                                {worker.avg_compliance.toFixed(0)}%
                              </span>
                            )}
                            <span className="text-[10px] font-medium" style={{ color: overCap ? CORAL : MUTED }}>
                              {weekHrs.toFixed(1)}h{capHrs != null ? ` / ${capHrs}h` : ""}
                            </span>
                          </div>
                        </div>
                      </div>
                    </td>
                    {days.map((d) => {
                      const dayKey = format(d, "yyyy-MM-dd");
                      const dayShifts = byWorkerDay.get(`${worker.id}|${dayKey}`) ?? [];
                      const onBlackout = avail ? isBlackout(d, avail.blackout_dates ?? []) : false;
                      // No availability recorded (or no days listed) = don't restrict.
                      const days = Array.isArray(avail?.available_days) ? avail!.available_days : null;
                      const isWorkDay = days && days.length > 0 ? days.map(Number).includes(isoWeekday(d)) : true;
                      const hasShift = dayShifts.length > 0;

                      let cellBg = "var(--cc-bg)";
                      let cellState: "available" | "assigned" | "blackout" | "unavailable" | "loading" = "available";
                      // A rostered shift always shows, even on a day off or leave —
                      // hiding it hid a real conflict.
                      if (hasShift) { cellState = "assigned"; cellBg = onBlackout ? "var(--cc-amber-tint)" : isToday(d) ? "var(--cc-today-col)" : "var(--cc-surface)"; }
                      else if (!avail && loadingAvail) cellState = "loading";
                      else if (onBlackout) { cellState = "blackout"; cellBg = "var(--cc-amber-tint)"; }
                      else if (!isWorkDay) { cellState = "unavailable"; cellBg = UNAVAILABLE_FILL; }
                      else { cellState = "available"; cellBg = isToday(d) ? "var(--cc-today-col)" : "var(--cc-surface)"; }
                      // Read-only boards don't need "free slot" green; keep today's column visible instead.
                      if (!allowCreate && (cellState === "available" || cellState === "assigned")) {
                        cellBg = isToday(d) ? "rgba(232,69,122,0.05)" : "var(--cc-bg)";
                      }

                      const dropDisabled = activeDayIso != null && activeDayIso !== dayKey;
                      // Past days can't take a new shift from the grid.
                      const canCreateHere = allowCreate && dayKey >= appLocalDateKey(new Date().toISOString());
                      const assignLabel = translateParams("coordinator.rostering.assignShiftTo", { worker: worker.full_name, date: format(d, "d MMM") });

                      return (
                        <DayCell key={d.toISOString()} minWidth={colWidth} workerId={worker.id} dayIso={dayKey} disabled={dropDisabled} cellBg={cellBg} fit={activeDayIso === dayKey ? fits.get(worker.id) : undefined}>
                          {activeDayIso === dayKey && fits.get(worker.id) && (() => {
                            const fit = fits.get(worker.id)!;
                            return (
                              <div
                                className="mb-1 flex items-center justify-center rounded-md px-1.5 py-1 text-[11px] font-semibold"
                                style={{ background: FIT_COLORS[fit.tone].bg, color: FIT_COLORS[fit.tone].fg, boxShadow: `inset 0 0 0 1px ${FIT_COLORS[fit.tone].border}` }}
                              >
                                {fit.label}
                              </div>
                            );
                          })()}
                          {cellState === "loading" && (
                            <div className="flex h-10 items-center justify-center">
                              <div className="h-1.5 w-1.5 rounded-full animate-pulse" style={{ background: BORDER }} />
                            </div>
                          )}
                          {cellState === "blackout" && (
                            <div className="flex flex-col items-center justify-center h-10 gap-0.5">
                              <XCircle size={13} className="text-amber-500" />
                              <span className="text-[9px] font-bold text-amber-700">{translate("coordinator.rostering.onLeave")}</span>
                            </div>
                          )}
                          {cellState === "unavailable" && !canCreateHere && (
                            <div className="min-h-10"><span className="sr-only">{translate("schedule.unavailable")}</span></div>
                          )}
                          {cellState === "unavailable" && canCreateHere && (
                            // Outside the worker's usual days — still possible to roster
                            // (they may have agreed to it); the shift form checks conflicts.
                            <button type="button"
                              aria-label={`${assignLabel} (outside usual availability)`}
                              onClick={() => onCellClick(worker, dayKey)}
                              className="group/unavail flex min-h-10 w-full items-center justify-center rounded-lg border border-dashed border-transparent text-xs text-cc-muted hover:border-cc-plum hover:text-cc-plum focus-visible:border-cc-plum focus-visible:outline-2 focus-visible:outline-cc-plum"
                              title="Not one of their usual days">
                              <span className="transition-opacity [@media(hover:hover)]:opacity-0 group-hover/unavail:opacity-100">{translate("schedule.unavailable")}</span>
                            </button>
                          )}
                          {cellState === "available" && !canCreateHere && <div className="h-10" />}
                          {cellState === "available" && canCreateHere && (
                            <button type="button"
                              aria-label={assignLabel}
                              onClick={() => onCellClick(worker, dayKey)}
                              className="group/assign flex min-h-10 w-full items-center justify-center rounded-lg border-[1.5px] border-dashed border-transparent text-xs font-semibold text-[#E8457A] transition-colors hover:border-[#E8457A] hover:bg-[#E8457A]/5 focus-visible:border-[#E8457A] focus-visible:outline-none">
                              {/* Shown on hover (and keyboard focus) so the grid stays calm; always shown on touch screens. */}
                              <span className="flex items-center gap-1 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/assign:opacity-100 group-focus-visible/assign:opacity-100">
                                <Plus size={14} /> {translate("schedule.assign")}
                              </span>
                            </button>
                          )}
                          {cellState === "assigned" && (
                            <div className="space-y-1">
                              {dayShifts.map((s) => (
                                <div key={s.id} className={"relative group/card rounded-lg " + (newShiftId === s.id ? "outline-dashed outline-2 outline-offset-2 outline-[#E8457A] animate-in fade-in zoom-in-95 duration-500" : "")}>
                                  <ShiftCard shift={s} colorBy={colorBy} onClick={() => setDetailShift(s)} />
                                  <button
                                    onClick={() => handleUnassignClick(s)}
                                    className="absolute -right-1 -top-1 hidden h-4 w-4 items-center justify-center rounded-full border bg-white shadow group-hover/card:flex"
                                    style={{ borderColor: BORDER, color: MUTED }}
                                    title={translate("coordinator.dnd.removeWorker")}
                                    aria-label={translate("coordinator.dnd.removeWorker")}
                                  >
                                    <Minus size={9} />
                                  </button>
                                </div>
                              ))}
                              {allowCreate && <button
                                type="button"
                                title={translateParams("coordinator.rostering.addAnotherShift", { worker: worker.full_name, date: format(d, "d MMM") })}
                                onClick={() => onCellClick(worker, dayKey)}
                                className="flex h-5 w-full items-center justify-center rounded border border-dashed border-violet-200 hover:border-violet-400 hover:bg-violet-50 transition-all opacity-0 hover:opacity-100 focus:opacity-100"
                              >
                                <Plus size={9} style={{ color: PLUM }} />
                              </button>}
                            </div>
                          )}
                        </DayCell>
                      );
                    })}
                  </tr>
                );
              })}
              {workers.length === 0 && (
                <tr>
                  <td colSpan={dayCount + 1} className="py-16 text-center text-[13px]" style={{ color: MUTED }}>
                    {translate("coordinator.rostering.noShiftsWeek")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}

        <DragOverlay dropAnimation={null}>
          {/* In the calendar the block itself moves. */}
          {activeShift && !calendar ? <ShiftDragClone shift={activeShift} /> : null}
        </DragOverlay>
      </DndContext>
      )}

      <UnassignedShiftPanel
        shift={detailShift}
        open={!!detailShift}
        onOpenChange={(open) => { if (!open) setDetailShift(null); }}
        workers={workers}
        onAssigned={onRefresh}
        onChangeSeries={onChangeSeries ? (shift) => { setDetailShift(null); onChangeSeries(shift); } : undefined}
      />
    </div>
  );
}
