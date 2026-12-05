/**
 * The roster as a calendar, the way Google Calendar shows a week: days across
 * the top, hours down the side, each shift a block at its real time, coloured
 * by worker. Overlapping shifts sit side by side, a red line marks now.
 *
 * - Click or drag down an empty slot: create a shift for that time.
 * - Drag a shift: move it to another time or day (same worker).
 * - Drag its bottom edge: change when it ends.
 * - Click it: open the shift.
 *
 * Moving and stretching go through the roster board's own checks (clashes,
 * leave, the worker being told), so this view only says where things land.
 * RosterSidebar is the panel beside it: a month to jump around in and the
 * team, each with a colour and a tick to show or hide their shifts.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { addDays, addMonths, endOfMonth, endOfWeek, format, isSameMonth, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CoordinatorShiftRecord, WorkerStats } from "@/services/coordinatorService";
import { appLocalDateKey, appMinutesOfDay, appTodayKey } from "@/lib/datetime";
import { clock, isOpenShift, visibleRange, type CalendarView } from "./rosterShared";
import { layoutBlocks, snapMinutes, SNAP, swallowNextClick, useFillHeight } from "./RosterCalendar";
import { ShiftHoverCard } from "./ShiftHoverCard";

const DAY = 24 * 60;
const GUTTER = 56;
const HEAD = 56;
const MOVE_THRESHOLD = 4;
const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";

/** Distinct, readable colours, one per worker (by id, so two Sams differ). */
const WORKER_COLOURS = ["#7C3AED", "#0EA5E9", "#16A34A", "#DB2777", "#EA580C", "#0D9488", "#4F46E5", "#CA8A04", "#9333EA", "#2563EB"];
export const OPEN_SHIFT_COLOUR = "#DC2626";

export function workerColour(id?: string | null): string {
  if (!id) return OPEN_SHIFT_COLOUR;
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return WORKER_COLOURS[hash % WORKER_COLOURS.length];
}

function colourOf(shift: CoordinatorShiftRecord) {
  return isOpenShift(shift) ? OPEN_SHIFT_COLOUR : workerColour(shift.worker_id);
}

function hhmm(minute: number) {
  const m = Math.max(0, Math.min(DAY - 1, minute));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

type Ghost =
  | { kind: "create"; day: number; a: number; b: number }
  | { kind: "move"; shiftId: string; day: number; start: number; end: number }
  | { kind: "resize"; shiftId: string; day: number; start: number; end: number };

export function TimeGridCalendar({
  dayKeys, shifts, view, hiddenWorkers, showOpen, allowCreate, newShiftId,
  canEditTimes, onSelect, onMove, onResize, onCreate, onOpenDay,
}: {
  dayKeys: string[];
  shifts: CoordinatorShiftRecord[];
  view: CalendarView;
  /** Workers whose shifts are hidden from the calendar. */
  hiddenWorkers: Set<string>;
  showOpen: boolean;
  allowCreate: boolean;
  newShiftId?: string | null;
  canEditTimes: (shift: CoordinatorShiftRecord) => boolean;
  onSelect: (shift: CoordinatorShiftRecord) => void;
  /** New day and start (minutes from midnight), same length. */
  onMove: (shift: CoordinatorShiftRecord, dayKey: string, startMinute: number) => void;
  /** New end, minutes from midnight on its day (1440 is the midnight after). */
  onResize: (shift: CoordinatorShiftRecord, dayKey: string, endMinute: number) => void;
  /** A slot was clicked (end null: the usual length) or dragged over. */
  onCreate: (dayKey: string, start: string, end: string | null) => void;
  onOpenDay?: (dayKey: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<Array<HTMLDivElement | null>>([]);
  const height = useFillHeight(scrollRef, 16, 420);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // Each day's blocks, on the participant's clock. An overnight shift shows
  // on its first day, to midnight.
  const perDay = useMemo(() => {
    const index = new Map(dayKeys.map((k, i) => [k, i]));
    const days: Array<Array<{ shift: CoordinatorShiftRecord; start: number; end: number }>> = dayKeys.map(() => []);
    for (const shift of shifts) {
      if (!shift.scheduled_start) continue;
      if (isOpenShift(shift) ? !showOpen : hiddenWorkers.has(shift.worker_id ?? "")) continue;
      const key = appLocalDateKey(shift.scheduled_start, shift.timezone);
      const i = index.get(key);
      if (i === undefined) continue;
      const start = appMinutesOfDay(shift.scheduled_start, shift.timezone);
      let end = shift.scheduled_end ? appMinutesOfDay(shift.scheduled_end, shift.timezone) : start + 60;
      if (shift.scheduled_end && appLocalDateKey(shift.scheduled_end, shift.timezone) !== key) end = DAY;
      if (end <= start) end = Math.min(DAY, start + 30);
      days[i].push({ shift, start, end });
    }
    return days.map((items) => layoutBlocks(items));
  }, [dayKeys, shifts, hiddenWorkers, showOpen]);

  const range = useMemo(() => visibleRange(view, perDay.flat()), [view, perDay]);
  const minPx = view.hourPx / 60;
  const y = (minute: number) => (minute - range.start) * minPx;
  const bodyHeight = (range.end - range.start) * minPx;
  const todayKey = appTodayKey();
  const nowMin = appMinutesOfDay(new Date(nowTick).toISOString());

  // Open at the working day (or now, if today is on screen), not at midnight.
  const scrolledFor = useRef("");
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const key = `${dayKeys[0]}:${view.hourPx}`;
    if (!el || scrolledFor.current === key) return;
    scrolledFor.current = key;
    const target = dayKeys.includes(todayKey) ? nowMin - 90 : 8 * 60;
    el.scrollTop = Math.max(0, y(Math.max(range.start, target)));
  });

  const dayAt = (clientX: number) => {
    const i = columnRefs.current.findIndex((c) => {
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return clientX >= r.left && clientX < r.right;
    });
    return i;
  };
  const minuteAt = (clientY: number, dayIndex: number) => {
    const col = columnRefs.current[dayIndex];
    if (!col) return range.start;
    const r = col.getBoundingClientRect();
    return Math.max(range.start, Math.min(range.end, range.start + snapMinutes((clientY - r.top) / minPx)));
  };

  // Dragging down an empty slot. A click without a drag uses the usual length.
  const startCreate = (e: ReactPointerEvent<HTMLDivElement>, day: number) => {
    if (!allowCreate || e.button !== 0 || e.target !== e.currentTarget) return;
    e.preventDefault();
    const raw = minuteAt(e.clientY, day);
    const a = Math.min(raw, range.end - SNAP);
    let b = a + SNAP;
    let dragged = false;
    setGhost({ kind: "create", day, a, b });
    const move = (ev: PointerEvent) => {
      const m = minuteAt(ev.clientY, day);
      if (Math.abs(m - a) >= SNAP) dragged = true;
      b = m === a ? a + SNAP : m;
      setGhost({ kind: "create", day, a, b });
    };
    const finish = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc);
      setGhost(null);
      if (cancelled) return;
      const from = Math.min(a, b);
      const to = Math.max(a, b);
      onCreate(dayKeys[day], hhmm(from), dragged ? hhmm(Math.min(to, DAY - 1)) : null);
    };
    const up = () => finish(false);
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") finish(true); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
  };

  // Dragging a shift: across to another day, up or down to another time.
  const startMove = (e: ReactPointerEvent<HTMLDivElement>, shift: CoordinatorShiftRecord, day: number, start: number, end: number) => {
    if (e.button !== 0) return;
    const editable = canEditTimes(shift);
    const ox = e.clientX;
    const oy = e.clientY;
    const length = end - start;
    let moved = false;
    let target = { day, start };
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - ox, ev.clientY - oy) < MOVE_THRESHOLD) return;
      moved = true;
      if (!editable) return;
      const d = dayAt(ev.clientX);
      const nextDay = d === -1 ? target.day : d;
      const nextStart = Math.max(0, Math.min(DAY - length, start + snapMinutes((ev.clientY - oy) / minPx)));
      target = { day: nextDay, start: nextStart };
      setGhost({ kind: "move", shiftId: shift.id, day: nextDay, start: nextStart, end: nextStart + length });
    };
    const finish = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc);
      setGhost(null);
      if (!moved) { if (!cancelled) onSelect(shift); return; }
      swallowNextClick();
      if (cancelled || !editable) return;
      if (target.day !== day || target.start !== start) onMove(shift, dayKeys[target.day], target.start);
    };
    const up = () => finish(false);
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") finish(true); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
  };

  const startResize = (e: ReactPointerEvent<HTMLSpanElement>, shift: CoordinatorShiftRecord, day: number, start: number, end: number) => {
    e.stopPropagation();
    e.preventDefault();
    const oy = e.clientY;
    let latest = end;
    const move = (ev: PointerEvent) => {
      latest = Math.min(DAY, Math.max(start + SNAP, end + snapMinutes((ev.clientY - oy) / minPx)));
      setGhost({ kind: "resize", shiftId: shift.id, day, start, end: latest });
    };
    const finish = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc);
      setGhost(null);
      swallowNextClick();
      if (!cancelled && latest !== end) onResize(shift, dayKeys[day], latest);
    };
    const up = () => finish(false);
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") finish(true); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
  };

  const hours = Array.from({ length: (range.end - range.start) / 60 }, (_, i) => range.start + i * 60);
  const columns = `${GUTTER}px repeat(${dayKeys.length}, minmax(${dayKeys.length > 7 ? 64 : 96}px, 1fr))`;
  const gridLines = [
    `repeating-linear-gradient(to bottom, ${BORDER} 0 1px, transparent 1px ${view.hourPx}px)`,
    `repeating-linear-gradient(to bottom, transparent 0 ${view.hourPx / 2}px, color-mix(in srgb, ${BORDER} 45%, transparent) ${view.hourPx / 2}px ${view.hourPx / 2 + 1}px, transparent ${view.hourPx / 2 + 1}px ${view.hourPx}px)`,
  ].join(", ");

  return (
    <div className="overflow-hidden rounded-xl border bg-cc-surface" style={{ borderColor: BORDER }}>
      <div ref={scrollRef} className="relative overflow-auto" style={{ height: height ?? 560 }} role="region" aria-label="Shift calendar">
        {/* Day headings, pinned while the hours scroll. */}
        <div className="sticky top-0 z-20 grid border-b bg-cc-surface" style={{ gridTemplateColumns: columns, borderColor: BORDER, height: HEAD }}>
          <div aria-hidden />

          {dayKeys.map((key) => {
            const d = parseISO(key);
            const today = key === todayKey;
            return (
              <button
                key={key}
                type="button"
                disabled={!onOpenDay || dayKeys.length === 1}
                onClick={() => onOpenDay?.(key)}
                title={onOpenDay && dayKeys.length > 1 ? "See this day on its own" : undefined}
                className="flex flex-col items-center justify-center gap-0.5 border-l transition-colors enabled:hover:bg-cc-soft focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-plum disabled:cursor-default"
                style={{ borderColor: BORDER }}
              >
                <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: today ? "var(--cc-brand-purple)" : MUTED }}>{format(d, "EEE")}</span>
                <span
                  className="flex h-8 min-w-8 items-center justify-center rounded-full px-1 text-[18px] font-semibold tabular-nums"
                  style={today ? { background: "var(--cc-brand-purple)", color: "#fff" } : { color: TEXT }}
                >
                  {format(d, "d")}
                </span>
              </button>
            );
          })}
        </div>

        <div className="grid" style={{ gridTemplateColumns: columns, height: bodyHeight }}>
          {/* Hour labels. */}
          <div className="relative">
            {hours.map((h) => (
              <span key={h} className="absolute right-2 -translate-y-1/2 text-[11px] tabular-nums" style={{ top: y(h), color: MUTED }}>
                {h === range.start ? "" : clock(h)}
              </span>
            ))}
          </div>

          {dayKeys.map((key, day) => {
            const weekend = [0, 6].includes(parseISO(key).getDay());
            const blocks = perDay[day];
            return (
              <div
                key={key}
                ref={(el) => { columnRefs.current[day] = el; }}
                className="relative border-l"
                style={{
                  borderColor: BORDER,
                  backgroundImage: gridLines,
                  backgroundColor: weekend ? "color-mix(in srgb, var(--cc-text) 2.5%, transparent)" : undefined,
                  cursor: allowCreate ? "cell" : undefined,
                  touchAction: "pan-y",
                }}
                aria-label={`${format(parseISO(key), "EEEE d MMMM")}${allowCreate ? ". Click or drag to add a shift." : ""}`}
                onPointerDown={(e) => startCreate(e, day)}
              >
                {blocks.map((b) => {
                  const g = ghost && ghost.kind !== "create" && ghost.shiftId === b.shift.id ? ghost : null;
                  if (g?.kind === "move" && g.day !== day) return null;
                  const start = g ? g.start : b.start;
                  const end = g ? g.end : b.end;
                  const lifted = !!g;
                  return (
                    <ShiftBlock
                      key={b.shift.id}
                      shift={b.shift}
                      style={{
                        top: y(start) + 1,
                        height: Math.max(20, (end - start) * minPx - 2),
                        left: lifted ? 2 : `calc(${(b.lane / b.lanes) * 100}% + 2px)`,
                        width: lifted ? "calc(100% - 6px)" : `calc(${100 / b.lanes}% - 5px)`,
                        zIndex: lifted ? 15 : 2,
                      }}
                      start={start}
                      end={end}
                      lifted={lifted}
                      fresh={b.shift.id === newShiftId}
                      editable={canEditTimes(b.shift)}
                      onPointerDown={(e) => startMove(e, b.shift, day, b.start, b.end)}
                      onResizeStart={(e) => startResize(e, b.shift, day, b.start, b.end)}
                      onOpen={() => onSelect(b.shift)}
                    />
                  );
                })}

                {/* A shift being dragged in from another day. */}
                {ghost?.kind === "move" && ghost.day === day && !blocks.some((b) => b.shift.id === ghost.shiftId) && (() => {
                  const shift = shifts.find((s) => s.id === ghost.shiftId);
                  return shift ? (
                    <ShiftBlock
                      shift={shift}
                      style={{ top: y(ghost.start) + 1, height: Math.max(20, (ghost.end - ghost.start) * minPx - 2), left: 2, width: "calc(100% - 6px)", zIndex: 15 }}
                      start={ghost.start}
                      end={ghost.end}
                      lifted
                      editable
                    />
                  ) : null;
                })()}

                {/* The slot being created. */}
                {ghost?.kind === "create" && ghost.day === day && (
                  <div
                    className="pointer-events-none absolute left-1 right-1 z-10 rounded-md border-2 border-dashed px-2 py-1 text-[11px] font-semibold"
                    style={{
                      top: y(Math.min(ghost.a, ghost.b)),
                      height: Math.max(18, Math.abs(ghost.b - ghost.a) * minPx),
                      borderColor: "var(--cc-brand-purple)",
                      background: "color-mix(in srgb, var(--cc-brand-purple) 10%, transparent)",
                      color: "var(--cc-brand-purple)",
                    }}
                  >
                    {clock(Math.min(ghost.a, ghost.b))} – {clock(Math.max(ghost.a, ghost.b))}
                  </div>
                )}

                {/* Now. */}
                {key === todayKey && nowMin >= range.start && nowMin <= range.end && (
                  <div className="pointer-events-none absolute left-0 right-0 z-10" style={{ top: y(nowMin) }} aria-hidden>
                    <span className="absolute -left-1.5 -top-1.5 h-3 w-3 rounded-full" style={{ background: "#EA4335" }} />
                    <span className="block h-0.5" style={{ background: "#EA4335" }} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ShiftBlock({
  shift, style, start, end, lifted, fresh = false, editable, onPointerDown, onResizeStart, onOpen,
}: {
  shift: CoordinatorShiftRecord;
  style: CSSProperties;
  start: number;
  end: number;
  lifted: boolean;
  fresh?: boolean;
  editable: boolean;
  onPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeStart?: (e: ReactPointerEvent<HTMLSpanElement>) => void;
  onOpen?: () => void;
}) {
  const colour = colourOf(shift);
  const open = isOpenShift(shift);
  const cancelled = shift.status === "cancelled";
  const short = (end - start) < 50;
  const who = open ? "Open shift" : shift.worker_name ?? "Worker";
  return (
    <ShiftHoverCard shift={shift} disabled={lifted}>
      <div
        role="button"
        tabIndex={0}
        aria-label={`${shift.participant_name ?? "Shift"}, ${clock(start)} to ${clock(end % DAY)}, ${who}`}
        onPointerDown={(e) => { e.stopPropagation(); onPointerDown?.(e); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen?.(); } }}
        className="group absolute overflow-hidden rounded-md text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cc-plum"
        style={{
          ...style,
          background: `color-mix(in srgb, ${colour} ${open ? 10 : 16}%, var(--cc-surface))`,
          borderLeft: `3px solid ${colour}`,
          outline: open ? `1px dashed ${colour}` : undefined,
          color: `color-mix(in srgb, ${colour} 70%, var(--cc-text))`,
          boxShadow: lifted ? "0 10px 24px rgba(26,26,46,0.28)" : fresh ? `0 0 0 2px ${colour}` : undefined,
          opacity: cancelled ? 0.55 : 1,
          cursor: editable ? (lifted ? "grabbing" : "grab") : "pointer",
          touchAction: "none",
        }}
      >
        <div className={`px-1.5 ${short ? "flex items-center gap-1.5 py-0.5" : "py-1"} text-[11.5px] leading-tight`}>
          <p className={`truncate font-semibold ${cancelled ? "line-through" : ""}`} style={{ color: TEXT }}>
            {shift.participant_name ?? "Shift"}
          </p>
          <p className="truncate tabular-nums">{clock(start)} – {clock(end % DAY)}</p>
          {!short && <p className="truncate">{who}</p>}
        </div>
        {editable && onResizeStart && (
          <span
            onPointerDown={onResizeStart}
            aria-hidden
            className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize opacity-0 transition-opacity group-hover:opacity-100"
            style={{ background: `linear-gradient(transparent, color-mix(in srgb, ${colour} 35%, transparent))` }}
          />
        )}
      </div>
    </ShiftHoverCard>
  );
}

/** Beside the calendar: a month to jump to any day, and the team. */
export function RosterSidebar({
  selected, onPick, workers, hiddenWorkers, onToggleWorker, onShowOnly, showOpen, onToggleOpen, openCount,
}: {
  selected: Date;
  onPick: (day: Date) => void;
  workers: WorkerStats[];
  hiddenWorkers: Set<string>;
  onToggleWorker: (id: string) => void;
  /** Show just this person (or everyone, with null). */
  onShowOnly: (id: string | null) => void;
  showOpen: boolean;
  onToggleOpen: () => void;
  openCount: number;
}) {
  const [month, setMonth] = useState(() => startOfMonth(selected));
  useEffect(() => { setMonth(startOfMonth(selected)); }, [selected]);
  const [query, setQuery] = useState("");
  const days = useMemo(() => {
    const out: Date[] = [];
    for (let d = startOfWeek(month, { weekStartsOn: 1 }); d <= endOfWeek(endOfMonth(month), { weekStartsOn: 1 }); d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);
  const todayKey = appTodayKey();
  const selectedKey = format(selected, "yyyy-MM-dd");
  const people = [...workers]
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
    .filter((w) => !query.trim() || w.full_name.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = workers.filter((w) => !hiddenWorkers.has(w.id)).length;

  return (
    <aside className="space-y-5" aria-label="Pick a day and who to show">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <p className="text-sm font-semibold" style={{ color: TEXT }}>{format(month, "MMMM yyyy")}</p>
          <div className="flex">
            <button type="button" aria-label="Previous month" onClick={() => setMonth((m) => addMonths(m, -1))} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-cc-soft"><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" aria-label="Next month" onClick={() => setMonth((m) => addMonths(m, 1))} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-cc-soft"><ChevronRight className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="grid grid-cols-7 text-center text-[10.5px]" style={{ color: MUTED }}>
          {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} className="py-1">{d}</span>)}
        </div>
        <div className="grid grid-cols-7 text-center">
          {days.map((d) => {
            const key = format(d, "yyyy-MM-dd");
            const isToday = key === todayKey;
            const isSelected = key === selectedKey;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onPick(d)}
                aria-label={format(d, "EEEE d MMMM yyyy")}
                aria-current={isSelected ? "date" : undefined}
                className="mx-auto flex h-8 w-8 items-center justify-center rounded-full text-[12px] tabular-nums transition-colors hover:bg-cc-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-cc-plum"
                style={
                  isToday
                    ? { background: "var(--cc-brand-purple)", color: "#fff", fontWeight: 600 }
                    : isSelected
                      ? { background: "var(--cc-brand-purple-soft)", color: "var(--cc-brand-purple)", fontWeight: 600 }
                      : { color: isSameMonth(d, month) ? TEXT : MUTED }
                }
              >
                {format(d, "d")}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <p className="text-sm font-semibold" style={{ color: TEXT }}>Team</p>
          <button type="button" className="text-xs font-medium hover:underline" style={{ color: "var(--cc-brand-purple)" }} onClick={() => onShowOnly(null)}>
            {shown === workers.length ? `All ${workers.length}` : `Show all (${shown}/${workers.length})`}
          </button>
        </div>
        {workers.length > 8 && (
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find someone"
            aria-label="Find someone on the team"
            className="mb-2 h-9 w-full rounded-md border border-cc-border bg-cc-surface px-2.5 text-sm text-cc-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-cc-plum"
          />
        )}
        <ul className="max-h-[46vh] space-y-0.5 overflow-y-auto pr-1">
          <li>
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-cc-soft">
              <input type="checkbox" checked={showOpen} onChange={onToggleOpen} className="h-4 w-4 shrink-0" style={{ accentColor: OPEN_SHIFT_COLOUR }} />
              <span className="min-w-0 flex-1 truncate" style={{ color: TEXT }}>Open shifts</span>
              {openCount > 0 && <span className="text-xs font-semibold" style={{ color: OPEN_SHIFT_COLOUR }}>{openCount}</span>}
            </label>
          </li>
          {people.map((w) => (
            <li key={w.id} className="group flex items-center">
              <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-cc-soft">
                <input
                  type="checkbox"
                  checked={!hiddenWorkers.has(w.id)}
                  onChange={() => onToggleWorker(w.id)}
                  className="h-4 w-4 shrink-0"
                  style={{ accentColor: workerColour(w.id) }}
                />
                <span className="min-w-0 flex-1 truncate" style={{ color: TEXT }}>{w.full_name}</span>
              </label>
              <button
                type="button"
                onClick={() => onShowOnly(w.id)}
                className="shrink-0 rounded px-1.5 py-1 text-[11px] font-medium opacity-0 transition-opacity hover:bg-cc-soft focus-visible:opacity-100 group-hover:opacity-100"
                style={{ color: MUTED }}
                aria-label={`Show only ${w.full_name}`}
              >
                Only
              </button>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
