/**
 * The roster as a calendar with a lane for every worker (open shifts first),
 * each shift a solid block as long as it runs. Time runs down the side (a
 * column per worker under each day) or across the top (a row per worker, the
 * days side by side), chosen on the roster page. Grey is time the worker
 * doesn't usually work.
 *
 * - Drag a block to another worker on the same day to give it to them, or onto
 *   Open shifts to take its worker off. While dragging, each worker on that day
 *   says whether they're free for it, and their lane shows where it'd sit.
 * - Drag along its own lane to change the time; drag its end to stretch it.
 * - Click an empty time in a lane (or a lane's + button) to add a shift.
 *
 * Rendered inside RosterBoard's DndContext, so drops go through the board's
 * conflict checks.
 */
import {
  Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject,
} from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { format, parseISO } from "date-fns";
import { CalendarPlus, Moon, Plus, Repeat } from "lucide-react";
import { appLocalDateKey, appMinutesOfDay } from "@/lib/datetime";
import type { CoordinatorShiftRecord, WorkerStats } from "@/services/coordinatorService";
import { PersonPhoto } from "@/components/ui/person-photo";
import { ShiftHoverCard, shiftLiveStatus } from "./ShiftHoverCard";
import {
  DEFAULT_CALENDAR_VIEW,
  FIT_COLORS,
  LANE_PX,
  OPEN_ROW_ID,
  clock,
  dayAvailability,
  isOpenShift,
  shiftTone,
  SHIFT_LEGEND,
  UNAVAILABLE_FILL,
  visibleRange,
  type AvailabilityMap,
  type CalendarView,
  type Fit,
} from "./rosterShared";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const DAY = 24 * 60;
/** Time down: the hours gutter on the left. */
const GUTTER_PX = 60;
/** Time down: the day heading, then the worker headings under it. */
const DAY_HEAD_PX = 64;
const COL_HEAD_PX = 64;
/** Time across: the names column, the day heading row and the hours row. */
const NAME_COL_PX = 200;
const ACROSS_DAY_HEAD_PX = 36;
const ACROSS_HOURS_PX = 26;
/** Clicking an empty time picks the half hour under the pointer. */
const PICK = 30;
/** Moving or stretching a shift goes in quarter hours. */
export const SNAP = 15;

export function snapMinutes(minutes: number) {
  return Math.round(minutes / SNAP) * SNAP;
}

/** After a drag ends, the browser still sends a click to whatever is under
 *  the pointer; without this it would open "add a shift" on that lane. */
export function swallowNextClick() {
  const stop = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener("click", stop, { capture: true });
  window.setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}

/** Makes a scrolling board run to the bottom of the window, whatever sits
 *  above it, and follow the window as it's resized. */
export function useFillHeight(ref: RefObject<HTMLElement | null>, gap = 16, min = 360) {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      setHeight(Math.max(min, window.innerHeight - top - gap));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref, gap, min]);
  return height;
}

export const CALENDAR_LEGEND = [
  ...SHIFT_LEGEND,
  { color: UNAVAILABLE_FILL, label: "Not usually working" },
];

const UNAVAILABLE = UNAVAILABLE_FILL;

/** Where things sit along the time axis, worked out once per render. */
interface Geometry {
  across: boolean;
  minPx: number;
  hourPx: number;
  /** First and last minute shown. */
  from: number;
  to: number;
  /** A lane's height when time runs across. */
  laneThickness: number;
}

const at = (g: Geometry, minute: number) => (minute - g.from) * g.minPx;

/** Hour lines, with a fainter half hour between, along the time axis. */
function hourLines(g: Geometry) {
  const dir = g.across ? "to right" : "to bottom";
  const h = g.hourPx;
  return [
    `repeating-linear-gradient(${dir}, ${BORDER} 0 1px, transparent 1px ${h}px)`,
    `repeating-linear-gradient(${dir}, transparent 0 ${h / 2}px, color-mix(in srgb, ${BORDER} 45%, transparent) ${h / 2}px ${h / 2 + 1}px, transparent ${h / 2 + 1}px ${h}px)`,
  ].join(", ");
}

/** A span of minutes as a box along the time axis, full width across it. */
function spanStyle(g: Geometry, start: number, end: number, inset = 0): CSSProperties {
  const a = Math.max(start, g.from);
  const b = Math.min(end, g.to);
  const pos = at(g, a) + inset;
  const size = Math.max(0, (b - a) * g.minPx - inset * 2);
  return g.across ? { left: pos, width: size } : { top: pos, height: size };
}

interface Placed {
  shift: CoordinatorShiftRecord;
  start: number;
  end: number;
  lane: number;
  lanes: number;
}

/** Shifts that overlap sit side by side and share the lane. */
export function layoutBlocks(items: Array<{ shift: CoordinatorShiftRecord; start: number; end: number }>): Placed[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Placed[] = [];
  let group: Placed[] = [];
  let groupEnd = -1;
  const close = () => {
    const lanes = group.reduce((n, b) => Math.max(n, b.lane + 1), 1);
    group.forEach((b) => { b.lanes = lanes; });
    group = [];
  };
  for (const item of sorted) {
    if (item.start >= groupEnd && group.length) close();
    const laneEnds: number[] = [];
    group.forEach((b) => { laneEnds[b.lane] = Math.max(laneEnds[b.lane] ?? 0, b.end); });
    let lane = laneEnds.findIndex((end) => end === undefined || end <= item.start);
    if (lane === -1) lane = laneEnds.length;
    const block = { ...item, lane, lanes: 1 };
    group.push(block);
    out.push(block);
    groupEnd = Math.max(groupEnd, item.end);
  }
  if (group.length) close();
  return out;
}

function hoursText(minutes: number) {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)}h`;
}

function humanise(value?: string | null) {
  if (!value) return "";
  const s = value.replace(/_/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type ColumnLabel = { full: string; detail: string | null };

function minutesOf(shift: CoordinatorShiftRecord) {
  const start = appMinutesOfDay(shift.scheduled_start!, shift.timezone);
  const length = shift.scheduled_end
    ? Math.max(15, (new Date(shift.scheduled_end).getTime() - new Date(shift.scheduled_start!).getTime()) / 60_000)
    : 60;
  // An overnight shift stops at midnight here; the hover card has its end.
  return { start, end: Math.min(DAY, start + length) };
}

function ShiftBlock({
  block, geo, onSelect, highlighted, dragging, editable, onResize, onResizingChange,
}: {
  /** Tells the lane a stretch is under way, so it hides its "add a shift" hint. */
  onResizingChange: (resizing: boolean) => void;
  block: Placed;
  geo: Geometry;
  onSelect: () => void;
  highlighted: boolean;
  /** Any shift is being dragged. */
  dragging: boolean;
  /** Its times can still change: moved along its lane, or stretched. */
  editable: boolean;
  /** The new end, in minutes from midnight (1440 is midnight after). */
  onResize: (endMinute: number) => void;
}) {
  const { shift } = block;
  const { attributes, listeners, setNodeRef, isDragging, transform } = useDraggable({ id: shift.id, data: { shift } });
  const [resizeEnd, setResizeEnd] = useState<number | null>(null);
  const open = isOpenShift(shift);
  const live = shiftLiveStatus(shift);
  const tone = shiftTone(shift.status, open);
  const color = tone.fg;
  const end = resizeEnd ?? block.end;
  // Along its lane moves it in quarter hours, within the day. A shift whose
  // times can't change only moves to another worker.
  const along = transform ? (geo.across ? transform.x : transform.y) : 0;
  const shiftBy = editable && transform
    ? Math.max(-block.start, Math.min(DAY - end, snapMinutes(along / geo.minPx)))
    : 0;
  const length = (end - block.start) * geo.minPx;
  const times = `${clock(block.start + shiftBy)} – ${clock((end + shiftBy) % DAY)}`;
  // Room inside the block for a second and third line.
  const thickness = geo.across ? geo.laneThickness / block.lanes - 6 : length;

  const startResize = (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.stopPropagation();
    e.preventDefault();
    const origin = geo.across ? e.clientX : e.clientY;
    let latest = block.end;
    onResizingChange(true);
    const move = (ev: PointerEvent) => {
      const moved = (geo.across ? ev.clientX : ev.clientY) - origin;
      latest = Math.min(DAY, Math.max(block.start + SNAP, block.end + snapMinutes(moved / geo.minPx)));
      setResizeEnd(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      swallowNextClick();
      setResizeEnd(null);
      onResizingChange(false);
      if (latest !== block.end) onResize(latest);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const detail = open ? "Needs a worker" : shift.is_sleepover ? "Sleepover" : humanise(shift.duty_type || shift.shift_type);
  const cross = { start: `calc(${(block.lane / block.lanes) * 100}% + 3px)`, size: `calc(${100 / block.lanes}% - 6px)` };
  const position: CSSProperties = geo.across
    ? { left: at(geo, block.start) + 1, width: Math.max(22, length - 2), top: cross.start, height: cross.size }
    : { top: at(geo, block.start) + 1, height: Math.max(22, length - 2), left: cross.start, width: cross.size };
  const moving = transform
    ? geo.across
      ? `translate3d(${shiftBy * geo.minPx}px, ${transform.y}px, 0)`
      : `translate3d(${transform.x}px, ${shiftBy * geo.minPx}px, 0)`
    : undefined;
  const oneLine = geo.across && thickness < 34;
  return (
    <ShiftHoverCard shift={shift} disabled={dragging || resizeEnd != null}>
      <div
        ref={setNodeRef}
        {...listeners}
        {...attributes}
        onClick={(e) => { e.stopPropagation(); onSelect(); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSelect(); } else listeners?.onKeyDown?.(e); }}
        aria-label={`${shift.participant_name || "Participant"}, ${open ? "open shift" : shift.worker_name || "worker"}, ${times}`}
        className={`group/block absolute cursor-grab select-none overflow-hidden rounded-md transition-shadow hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-plum ${oneLine ? "flex items-center px-2" : "px-2 py-1"} ${highlighted ? "outline-dashed outline-2 outline-offset-2 outline-[#E8457A]" : ""}`}
        style={{
          ...position,
          background: tone.bg,
          color: tone.fg,
          borderLeft: `3px solid ${tone.accent}`,
          opacity: live === "cancelled" ? 0.6 : 1,
          transform: moving,
          zIndex: isDragging || resizeEnd != null ? 25 : 2,
          boxShadow: isDragging || resizeEnd != null ? "0 10px 24px rgba(26,26,46,0.28)" : undefined,
        }}
      >
        <span className="flex min-w-0 items-center gap-1 truncate text-[12px] font-bold leading-tight" style={{ textDecoration: live === "cancelled" ? "line-through" : undefined }}>
          {shift.series_id && <Repeat size={11} aria-label="Regular schedule" className="shrink-0" />}
          <span className="truncate">{shift.participant_name || "Participant"}</span>
          {oneLine && length >= 150 && <span className="shrink-0 font-medium opacity-90 tabular-nums">· {times}</span>}
        </span>
        {!oneLine && (geo.across ? length >= 70 : thickness >= 38) && (
          <span className="block truncate text-[11px] leading-snug opacity-95 tabular-nums">{times}</span>
        )}
        {!oneLine && thickness >= 56 && detail && (
          <span className="mt-0.5 flex items-center gap-1 truncate text-[11px] leading-snug opacity-90">
            {shift.is_sleepover && <Moon size={11} className="shrink-0" />}
            {detail}
          </span>
        )}
        {resizeEnd != null && (
          <span
            className={`absolute rounded bg-cc-surface px-1.5 text-[11px] font-semibold tabular-nums ${geo.across ? "right-3.5 top-1/2 -translate-y-1/2" : "bottom-3.5 left-2"}`}
            style={{ color }}
          >
            Ends {clock(resizeEnd % DAY)}
          </span>
        )}
        {editable && (
          <span
            role="presentation"
            title="Drag to change when it ends"
            onPointerDown={startResize}
            onClick={(e) => e.stopPropagation()}
            className={`absolute flex items-center justify-center opacity-0 transition-opacity group-hover/block:opacity-100 ${geo.across ? "inset-y-0 right-0 w-2.5 cursor-ew-resize" : "inset-x-0 bottom-0 h-2.5 cursor-ns-resize"}`}
          >
            <span className={`rounded-full bg-current opacity-50 ${geo.across ? "h-5 w-0.5" : "h-0.5 w-6"}`} />
          </span>
        )}
      </div>
    </ShiftHoverCard>
  );
}

interface ColumnSpec {
  /** OPEN_ROW_ID or the worker's id. */
  id: string;
  dayKey: string;
  kind: "open" | "worker";
  worker?: WorkerStats;
  /** The first lane of its day, which gets the heavier divider (time down). */
  firstOfDay: boolean;
  blocks: Placed[];
  /** Grey spans: before and after usual hours, or the whole day. */
  greyed: Array<{ start: number; end: number }>;
  /** Shown on a fully greyed day: "Not working", "On leave". */
  dayNote?: { text: string; leave: boolean };
}

function CalendarLane({
  column, geo, nowMin, canCreate, dropDisabled, fit, landing, own = false, newShiftId, onCreate, onSelect, dragging, canEditTimes, onResize, dayEdge,
}: {
  geo: Geometry;
  dragging: boolean;
  canEditTimes: (shift: CoordinatorShiftRecord) => boolean;
  onResize: (shift: CoordinatorShiftRecord, endMinute: number) => void;
  column: ColumnSpec;
  nowMin: number | null;
  canCreate: boolean;
  dropDisabled: boolean;
  fit?: Fit;
  /** While dragging over this lane: where the shift would sit. */
  landing?: { start: number; end: number } | null;
  /** The dragged shift is already in this lane (moving it along). */
  own?: boolean;
  newShiftId?: string | null;
  onCreate: (time: string) => void;
  onSelect: (shift: CoordinatorShiftRecord) => void;
  /** Time across: this lane starts a new day after another. */
  dayEdge?: boolean;
}) {
  const { isOver, setNodeRef } = useDroppable({
    id: `${column.id}|${column.dayKey}`,
    data: { workerId: column.id, dayIso: column.dayKey },
    disabled: dropDisabled,
  });
  const [hover, setHover] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);

  const minuteAt = (e: ReactMouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const offset = geo.across ? e.clientX - box.left : e.clientY - box.top;
    const minute = geo.from + Math.floor(offset / geo.minPx / PICK) * PICK;
    return Math.min(geo.to - PICK, Math.max(geo.from, minute));
  };
  const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
  const length = (geo.to - geo.from) * geo.minPx;

  // Moving a shift along its own lane doesn't light the lane up.
  const over = isOver && !dropDisabled && !own;
  const roomForText = geo.across ? PICK * geo.minPx >= 40 : PICK * geo.minPx >= 20;
  return (
    <div
      ref={setNodeRef}
      className="relative"
      style={{
        ...(geo.across
          ? { width: length, height: geo.laneThickness, borderTop: `1px solid ${BORDER}`, borderLeft: dayEdge ? "2px solid var(--cc-muted)" : undefined }
          : { height: length, borderLeft: column.firstOfDay ? "2px solid var(--cc-muted)" : `1px solid ${BORDER}` }),
        background: over ? (fit ? FIT_COLORS[fit.tone].bg : "var(--cc-plum-soft)") : undefined,
        boxShadow: over && fit ? `inset 0 0 0 2px ${FIT_COLORS[fit.tone].border}` : undefined,
        cursor: canCreate ? "pointer" : undefined,
      }}
      onMouseMove={canCreate ? (e) => setHover(minuteAt(e)) : undefined}
      onMouseLeave={() => setHover(null)}
      onClick={canCreate ? (e) => onCreate(hhmm(minuteAt(e))) : undefined}
    >
      {!over && column.greyed.map((g, i) => (
        <div
          key={i}
          aria-hidden
          className={`pointer-events-none absolute ${geo.across ? "inset-y-0" : "inset-x-0"}`}
          style={{ ...spanStyle(geo, g.start, g.end), background: UNAVAILABLE }}
        />
      ))}
      <div aria-hidden className="pointer-events-none absolute inset-0" style={{ backgroundImage: hourLines(geo) }} />
      {column.dayNote && (
        <div
          aria-hidden
          className={`pointer-events-none z-[1] flex ${geo.across ? "absolute inset-y-0 left-2 items-center" : "sticky justify-center px-1 pt-3"}`}
          style={geo.across ? undefined : { top: DAY_HEAD_PX + COL_HEAD_PX }}
        >
          <span
            className="truncate rounded-md px-2 py-1 text-[11px] font-semibold"
            style={column.dayNote.leave ? { background: "#4B5563", color: "#FFFFFF" } : { color: MUTED }}
          >
            {column.dayNote.text}
          </span>
        </div>
      )}
      {nowMin != null && nowMin >= geo.from && nowMin <= geo.to && (
        <span
          aria-hidden
          className={`pointer-events-none absolute z-[3] ${geo.across ? "inset-y-0 w-0.5" : "inset-x-0 h-0.5"}`}
          style={{ [geo.across ? "left" : "top"]: at(geo, nowMin), background: "#7C3AED" }}
        />
      )}
      {hover != null && !resizing && (
        <span
          aria-hidden
          className={`pointer-events-none absolute z-[1] flex items-center gap-1 overflow-hidden whitespace-nowrap rounded-md border border-dashed px-1.5 text-[11px] font-semibold ${geo.across ? "inset-y-1" : "inset-x-1"}`}
          style={{ ...spanStyle(geo, hover, hover + PICK, 1), borderColor: "var(--cc-text)", color: TEXT, background: "var(--cc-surface)" }}
        >
          <Plus size={11} className="shrink-0" /> {roomForText ? clock(hover) : null}
        </span>
      )}
      {over && landing && (
        <div
          aria-hidden
          className={`pointer-events-none absolute z-[4] rounded-md border-2 border-dashed ${geo.across ? "inset-y-1" : "inset-x-1"}`}
          style={{
            ...spanStyle(geo, landing.start, Math.max(landing.end, landing.start + 22 / geo.minPx), 1),
            borderColor: fit ? FIT_COLORS[fit.tone].fg : "#7C3AED",
            background: fit ? FIT_COLORS[fit.tone].bg : "var(--cc-plum-soft)",
            opacity: 0.9,
          }}
        />
      )}
      {column.blocks.map((block) => (
        <ShiftBlock
          key={block.shift.id}
          block={block}
          geo={geo}
          onSelect={() => onSelect(block.shift)}
          highlighted={newShiftId === block.shift.id}
          dragging={dragging}
          editable={canEditTimes(block.shift)}
          onResize={(endMinute) => onResize(block.shift, endMinute)}
          onResizingChange={setResizing}
        />
      ))}
    </div>
  );
}

export function RosterCalendar({
  dayKeys, workers, labels, shifts, availMap, allowCreate, newShiftId, activeShift, fits, onCreateAt, onSelect, onOpenDay,
  canEditTimes, onResize, view = DEFAULT_CALENDAR_VIEW,
}: {
  /** Each worker's heading, from rosterLabels over the whole team:
   *  their full name, and a staff ID or suburb for shared names. */
  labels?: Map<string, ColumnLabel>;
  /** Whether a shift's times can still change (it hasn't started, isn't done or cancelled). */
  canEditTimes: (shift: CoordinatorShiftRecord) => boolean;
  /** Its end was dragged: the shift's day and the new end in minutes (1440 = midnight after). */
  onResize: (shift: CoordinatorShiftRecord, dayKey: string, endMinute: number) => void;
  /** yyyy-MM-dd for each day on screen: one, seven or fourteen. */
  dayKeys: string[];
  workers: WorkerStats[];
  shifts: CoordinatorShiftRecord[];
  availMap: AvailabilityMap;
  allowCreate: boolean;
  newShiftId?: string | null;
  /** The shift being dragged, if any. */
  activeShift: CoordinatorShiftRecord | null;
  /** While dragging: how each worker suits it. */
  fits: Map<string, Fit>;
  /** A worker (null for an open shift), the day, and "HH:MM". */
  onCreateAt: (worker: WorkerStats | null, dateKey: string, time: string) => void;
  onSelect: (shift: CoordinatorShiftRecord) => void;
  /** Several days: a day's heading opens it on its own. */
  onOpenDay?: (dateKey: string) => void;
  /** Which way time runs, the zoom, lane size and hours shown. */
  view?: CalendarView;
}) {
  const oneDay = dayKeys.length === 1;
  const across = view.orientation === "across";

  // The "now" line moves once a minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const todayKey = appLocalDateKey(now.toISOString());
  const nowMin = appMinutesOfDay(now.toISOString());

  const placed = useMemo(() => {
    const keys = new Set(dayKeys);
    return shifts
      .filter((s) => s.scheduled_start && keys.has(appLocalDateKey(s.scheduled_start, s.timezone)))
      .map((s) => ({ shift: s, day: appLocalDateKey(s.scheduled_start!, s.timezone), ...minutesOf(s) }));
  }, [shifts, dayKeys]);

  const range = useMemo(() => visibleRange(view, placed), [view, placed]);
  const scroller = useRef<HTMLDivElement>(null);
  const [boardWidth, setBoardWidth] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setBoardWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // One day with time across fills the width: the zoom is the least an hour gets.
  const hourPx = across && oneDay && boardWidth
    ? Math.max(view.hourPx, (boardWidth - NAME_COL_PX - 2) / ((range.end - range.start) / 60))
    : view.hourPx;
  const geo: Geometry = {
    across,
    hourPx,
    minPx: hourPx / 60,
    from: range.start,
    to: range.end,
    laneThickness: LANE_PX.across[view.laneSize],
  };
  const timeLength = (range.end - range.start) * geo.minPx;
  const hours = Array.from({ length: (range.end - range.start) / 60 + 1 }, (_, i) => range.start / 60 + i);

  const days = useMemo(
    () =>
      dayKeys.map((dayKey) => {
        const today = placed.filter((p) => p.day === dayKey);
        const open: ColumnSpec = {
          id: OPEN_ROW_ID,
          dayKey,
          kind: "open",
          firstOfDay: true,
          blocks: layoutBlocks(today.filter((p) => isOpenShift(p.shift))),
          greyed: [],
        };
        const people = workers.map((w): ColumnSpec => {
          const usual = dayAvailability(availMap[w.id], dayKey);
          const wholeDay = usual.state === "leave" || usual.state === "off";
          return {
            id: w.id,
            dayKey,
            kind: "worker",
            worker: w,
            firstOfDay: false,
            blocks: layoutBlocks(today.filter((p) => p.shift.worker_id === w.id)),
            greyed: wholeDay
              ? [{ start: 0, end: DAY }]
              : usual.start != null && usual.end != null
                ? [{ start: 0, end: usual.start }, { start: usual.end, end: DAY }]
                : [],
            // A day off already says "Off" by their name; leave keeps its dark tag.
            dayNote: usual.state === "leave" ? { text: oneDay ? usual.text : "Leave", leave: true } : undefined,
          };
        });
        return { dayKey, columns: [open, ...people] };
      }),
    [dayKeys, placed, workers, availMap, oneDay],
  );
  const columns = days.flatMap((d) => d.columns);

  // Open on the first busy hour, and on today when it's on screen.
  const fillHeight = useFillHeight(scroller);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const earliest = placed.reduce((m, p) => Math.min(m, p.start), Math.max(range.start, 6 * 60));
    const intoDay = Math.max(0, at(geo, Math.floor(earliest / 60) * 60) - 8);
    const todayIndex = dayKeys.indexOf(todayKey);
    if (across) {
      el.scrollTop = 0;
      el.scrollLeft = (todayIndex > 0 ? todayIndex * timeLength : 0) + intoDay;
    } else {
      el.scrollTop = intoDay;
      const todayHead = el.querySelector<HTMLElement>(`[data-day-head="${todayKey}"]`);
      // Measured against the calendar itself (offsetLeft counts from the page,
      // so the sidebar's width pushed today too far left, under the hours).
      el.scrollLeft = !oneDay && todayHead
        ? Math.max(0, todayHead.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft - GUTTER_PX)
        : 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKeys[0], dayKeys.length, across, view.hourPx, range.start]);

  const draggingDay = activeShift?.scheduled_start ? appLocalDateKey(activeShift.scheduled_start, activeShift.timezone) : null;
  const landing = useMemo(() => (activeShift?.scheduled_start ? minutesOf(activeShift) : null), [activeShift]);

  /** The lane for one worker (or open shifts) on one day, wired for drag and add. */
  const lane = (c: ColumnSpec, dayKey: string, dayEdge = false) => {
    const otherDay = draggingDay != null && draggingDay !== dayKey;
    // The dragged shift's own lane: the same worker, or open shifts.
    const sameLane = activeShift != null && (c.kind === "open" ? isOpenShift(activeShift) : activeShift.worker_id === c.id);
    return (
      <CalendarLane
        key={`${c.id}|${dayKey}`}
        geo={geo}
        column={c}
        dayEdge={dayEdge}
        nowMin={dayKey === todayKey ? nowMin : null}
        canCreate={allowCreate && dayKey >= todayKey && activeShift == null}
        // On its own day a shift moves to another worker or along its lane;
        // to another day it moves in its own lane (from today on).
        dropDisabled={otherDay && !(sameLane && dayKey >= todayKey && canEditTimes(activeShift!))}
        fit={c.kind === "worker" && !otherDay ? fits.get(c.id) : undefined}
        landing={c.kind === "worker" && c.id !== activeShift?.worker_id ? landing : null}
        own={sameLane && !otherDay}
        newShiftId={newShiftId}
        dragging={activeShift != null}
        canEditTimes={canEditTimes}
        onResize={(shift, endMinute) => onResize(shift, dayKey, endMinute)}
        onCreate={(time) => onCreateAt(c.kind === "open" ? null : c.worker!, dayKey, time)}
        onSelect={onSelect}
      />
    );
  };

  /** Who a lane is: name, a line under it, and while dragging, whether they're free. */
  const laneHeading = (c: ColumnSpec, dayKey: string, compact: boolean) => {
    const fit = c.kind === "worker" && draggingDay === dayKey ? fits.get(c.id) : undefined;
    const minutes = c.blocks.reduce((n, b) => n + (b.end - b.start), 0);
    const usual = c.worker ? dayAvailability(availMap[c.worker.id], dayKey) : null;
    const label = c.worker ? labels?.get(c.worker.id) ?? { full: c.worker.full_name, detail: null } : null;
    const name = c.kind === "open" ? (oneDay || across ? "Open shifts" : "Open") : label!.full;
    const subline = c.kind === "open"
      ? c.blocks.length ? `${c.blocks.length} to fill` : oneDay ? "None to fill" : ""
      : [
          // Tells two people with the same name apart before anything else.
          label?.detail ?? null,
          oneDay || !across
            ? usual?.state === "free" && usual.start != null ? usual.text : usual?.state === "leave" ? "On leave" : usual?.state === "off" ? "Off" : null
            : null,
          (oneDay || across) && minutes ? `${hoursText(minutes)} rostered` : null,
        ].filter(Boolean).join(" · ");
    const canCreateHere = allowCreate && dayKey >= todayKey;
    const d = parseISO(dayKey);
    const addLabel = c.kind === "open"
      ? `Add an open shift on ${format(d, "EEEE d MMMM")}`
      : `Add a shift for ${c.worker!.full_name} on ${format(d, "EEEE d MMMM")}`;
    const showPhoto = oneDay || (across && geo.laneThickness >= 48);
    return (
      <>
        {showPhoto && (c.kind === "open" ? (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: "var(--cc-status-danger-bg)", color: "var(--cc-danger-text)" }} aria-hidden>
            <CalendarPlus size={15} />
          </span>
        ) : (
          <PersonPhoto name={c.worker!.full_name} photoUrl={c.worker!.profile_photo_url} size={geo.across && geo.laneThickness < 56 ? 28 : 32} />
        ))}
        <div className="min-w-0 flex-1">
          {/* The whole name, wrapping to a second line in a narrow column
              rather than cut to "Sam N" (three people in a big team). */}
          <p
            className={`${compact ? "line-clamp-2 break-words" : "truncate"} text-[12.5px] font-semibold leading-tight`}
            style={{ color: TEXT }}
            title={label ? [label.full, label.detail].filter(Boolean).join(" · ") : undefined}
          >
            {name}
          </p>
          {fit ? (
            <span
              className="mt-0.5 inline-block max-w-full truncate rounded px-1.5 text-[10.5px] font-semibold leading-[18px]"
              style={{ background: FIT_COLORS[fit.tone].bg, color: FIT_COLORS[fit.tone].fg, boxShadow: `inset 0 0 0 1px ${FIT_COLORS[fit.tone].border}` }}
            >
              {fit.label}
            </span>
          ) : subline && !(across && geo.laneThickness < 44) ? (
            <p className="truncate text-[11px] leading-snug" style={{ color: c.kind === "open" && c.blocks.length ? "var(--cc-danger-text)" : MUTED }}>{subline}</p>
          ) : null}
        </div>
        {canCreateHere && (
          <button
            type="button"
            aria-label={addLabel}
            title={addLabel}
            onClick={() => onCreateAt(c.kind === "open" ? null : c.worker!, dayKey, "09:00")}
            className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full transition-opacity hover:bg-cc-soft focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cc-plum [@media(hover:hover)]:opacity-0 group-hover/head:opacity-100"
            style={{ color: MUTED }}
          >
            <Plus size={13} />
          </button>
        )}
      </>
    );
  };

  const dayHeading = (dayKey: string, inline: boolean) => {
    const d = parseISO(dayKey);
    const isToday = dayKey === todayKey;
    const body = inline ? (
      <span className="text-[13px] font-semibold" style={{ color: isToday ? "#7C3AED" : TEXT }}>
        {format(d, "EEEE")} <span className="tabular-nums">{format(d, "d MMM")}</span>
      </span>
    ) : (
      <>
        <span className="block text-[13px] font-semibold" style={{ color: isToday ? "#7C3AED" : TEXT }}>{format(d, "EEEE")}</span>
        <span className="block text-[22px] font-bold leading-tight tabular-nums" style={{ color: isToday ? "#7C3AED" : TEXT }}>{format(d, "d")}</span>
      </>
    );
    return onOpenDay && !oneDay ? (
      <button
        type="button"
        onClick={() => onOpenDay(dayKey)}
        aria-label={`Open ${format(d, "EEEE d MMMM")} as a day calendar`}
        title="See just this day"
        className="rounded-lg px-3 py-0.5 transition-colors hover:bg-cc-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-cc-plum"
      >
        {body}
      </button>
    ) : (
      <div className="px-1">{body}</div>
    );
  };

  const regionStyle: CSSProperties = { borderColor: BORDER, maxHeight: fillHeight ?? undefined };

  if (across) {
    // Time across the top: a row per worker (open shifts first), each day's
    // hours side by side, names fixed on the left.
    const rows = days[0]?.columns ?? [];
    const gridColumns = `${NAME_COL_PX}px repeat(${dayKeys.length}, ${timeLength}px)`;
    return (
      <div ref={scroller} role="region" aria-label="Roster calendar" className="isolate overflow-auto rounded-xl border bg-cc-surface" style={regionStyle}>
        <div className="grid" style={{ gridTemplateColumns: gridColumns, width: "max-content", minWidth: "100%" }}>
          {/* Day headings, then the hours under each. */}
          <div className="sticky left-0 top-0 z-50 border-b bg-cc-surface" style={{ height: ACROSS_DAY_HEAD_PX, borderColor: BORDER }} />
          {dayKeys.map((dayKey, i) => {
            const open = days[i].columns[0].blocks.length;
            return (
              <div
                key={dayKey}
                data-day-head={dayKey}
                className="sticky top-0 z-40 flex items-center border-b"
                style={{
                  height: ACROSS_DAY_HEAD_PX,
                  borderColor: BORDER,
                  borderLeft: i > 0 ? "2px solid var(--cc-muted)" : undefined,
                  background: dayKey === todayKey ? "var(--cc-today-header)" : "var(--cc-grid-header)",
                }}
              >
                <div className="sticky flex items-center gap-2" style={{ left: NAME_COL_PX + 4 }}>
                  {dayHeading(dayKey, true)}
                  {open > 0 && (
                    <span className="rounded-full px-1.5 text-[10.5px] font-semibold" style={{ background: "var(--cc-status-danger-bg)", color: "var(--cc-danger-text)" }}>
                      {open} open
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          <div className="sticky left-0 z-50 border-b bg-cc-surface" style={{ top: ACROSS_DAY_HEAD_PX, height: ACROSS_HOURS_PX, borderColor: BORDER }} />
          {dayKeys.map((dayKey, i) => (
            <div
              key={`hours-${dayKey}`}
              className="sticky z-30 border-b bg-cc-surface"
              style={{ top: ACROSS_DAY_HEAD_PX, height: ACROSS_HOURS_PX, borderColor: BORDER, borderLeft: i > 0 ? "2px solid var(--cc-muted)" : undefined }}
              aria-hidden
            >
              {hours.slice(0, -1).map((h) => (
                <span
                  key={h}
                  className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap pl-1 text-[11px] font-medium tabular-nums"
                  style={{ left: (h * 60 - range.start) * geo.minPx, color: MUTED }}
                >
                  {geo.hourPx >= 44 || h % 2 === 0 ? clock(h * 60) : ""}
                </span>
              ))}
            </div>
          ))}

          {rows.map((row, r) => (
            <Fragment key={row.id}>
              <div
                className="group/head sticky left-0 z-20 flex min-w-0 items-center gap-2 bg-cc-surface px-2.5"
                style={{
                  height: geo.laneThickness,
                  borderTop: `1px solid ${BORDER}`,
                  borderRight: `1px solid ${BORDER}`,
                  borderBottom: r === 0 ? `2px solid ${BORDER}` : undefined,
                }}
              >
                {laneHeading(
                  {
                    ...row,
                    // Hours rostered over every day on screen, by the name.
                    blocks: days.flatMap((d) => d.columns[r].blocks),
                  },
                  dayKeys.find((k) => k >= todayKey) ?? dayKeys[0],
                  false,
                )}
              </div>
              {days.map((d, i) => (
                <div key={`${row.id}|${d.dayKey}`} style={{ borderBottom: r === 0 ? `2px solid ${BORDER}` : undefined }}>
                  {lane(d.columns[r], d.dayKey, i > 0)}
                </div>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
    );
  }

  // Time down the side: each day's heading over a column per worker.
  const laneWidth = LANE_PX.down[view.laneSize];
  const colWidth = oneDay ? `minmax(${laneWidth}px, 1fr)` : `${dayKeys.length > 7 ? Math.round(laneWidth * 0.8) : laneWidth}px`;
  const gridColumns = `${GUTTER_PX}px repeat(${columns.length}, ${colWidth})`;

  return (
    // `isolate` keeps the sticky headings' stacking inside the calendar, so the
    // page's own menus (profile, notifications) open over it, not under it.
    <div ref={scroller} role="region" aria-label="Roster calendar" className="isolate overflow-auto rounded-xl border bg-cc-surface" style={regionStyle}>
      <div className="grid" style={{ gridTemplateColumns: gridColumns, width: "max-content", minWidth: "100%" }}>
        {/* Day headings, each over its own columns. */}
        <div className="sticky left-0 top-0 z-50 border-b bg-cc-surface" style={{ height: DAY_HEAD_PX, borderColor: BORDER }} />
        {days.map(({ dayKey, columns: dayColumns }) => {
          const isToday = dayKey === todayKey;
          const open = dayColumns[0].blocks.length;
          return (
            <div
              key={dayKey}
              data-day-head={dayKey}
              className={`sticky top-0 z-40 flex items-center border-b px-2 ${oneDay ? "justify-center" : ""}`}
              style={{
                gridColumn: `span ${dayColumns.length}`,
                height: DAY_HEAD_PX,
                borderColor: BORDER,
                borderLeft: "2px solid var(--cc-muted)",
                background: isToday ? "var(--cc-today-header)" : "var(--cc-grid-header)",
              }}
            >
              {/* A day with many people is thousands of pixels wide, so its
                  name keeps to the left edge while you scroll across it. */}
              <div className="sticky text-center" style={{ left: GUTTER_PX + 8 }}>
                {dayHeading(dayKey, false)}
              </div>
              {open > 0 && (
                <span className="absolute right-2 top-2 rounded-full px-1.5 text-[10.5px] font-semibold" style={{ background: "var(--cc-status-danger-bg)", color: "var(--cc-danger-text)" }}>
                  {open} open
                </span>
              )}
            </div>
          );
        })}

        {/* Who each column is: their usual hours, or while dragging, whether they're free. */}
        <div className="sticky left-0 z-50 border-b bg-cc-surface" style={{ top: DAY_HEAD_PX, height: COL_HEAD_PX, borderColor: BORDER }} />
        {columns.map((c) => (
          <div
            key={`${c.id}|${c.dayKey}`}
            className={`group/head sticky z-30 flex min-w-0 items-center gap-2 border-b bg-cc-surface ${oneDay ? "px-2.5" : "justify-center px-1.5 text-center"}`}
            style={{ top: DAY_HEAD_PX, height: COL_HEAD_PX, borderColor: BORDER, borderLeft: c.firstOfDay ? "2px solid var(--cc-muted)" : `1px solid ${BORDER}` }}
          >
            {laneHeading(c, c.dayKey, !oneDay)}
          </div>
        ))}

        {/* Hours down the side, then the columns. */}
        <div className="sticky left-0 z-20 bg-cc-surface" style={{ height: timeLength }}>
          {hours.map((h) => (
            <span
              key={h}
              aria-hidden
              className="absolute right-2.5 -translate-y-1/2 whitespace-nowrap text-[11.5px] font-medium tabular-nums"
              style={{ top: (h * 60 - range.start) * geo.minPx, color: MUTED, display: h * 60 === range.start ? "none" : undefined }}
            >
              {geo.hourPx >= 40 || h % 2 === 0 ? clock((h * 60) % DAY) : ""}
            </span>
          ))}
        </div>
        {days.map(({ dayKey, columns: dayColumns }) => (
          <Fragment key={dayKey}>
            {dayColumns.map((c) => lane(c, dayKey))}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
