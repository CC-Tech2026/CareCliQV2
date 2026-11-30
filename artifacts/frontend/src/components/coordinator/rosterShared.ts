/** Shared by the roster grid and its tests: who a shift suits, and the
 *  little date helpers that question needs. */
import { getDay, parseISO, startOfWeek, format } from "date-fns";
import { appLocalDateKey, appMinutesOfDay } from "@/lib/datetime";
import type { BlackoutDate, CoordinatorShiftRecord, WorkerAvailability } from "@/services/coordinatorService";

export const UNASSIGNED_PLACEHOLDER_ID = "00000000-0000-0000-0000-000000000000";
/** Drop target id for the open shifts row or column (dropping there takes the worker off). */
export const OPEN_ROW_ID = "__open_shifts__";

export type AvailabilityMap = Record<string, WorkerAvailability & { blackout_dates?: BlackoutDate[] }>;

export function isOpenShift(shift: { worker_id?: string | null }) {
  return !shift.worker_id || shift.worker_id === UNASSIGNED_PLACEHOLDER_ID;
}

/** ISO weekday (1 = Monday … 7 = Sunday) — the numbering worker
 * availability is saved in (WorkerAvailabilityPanel, the matching and
 * capacity services). This used to be 0 = Monday, which shifted every
 * worker's availability by a day: Mondays showed as unavailable (no way to
 * add a shift, and any shift already there hidden) and Saturdays as open. */
export function isoWeekday(date: Date): number {
  const d = getDay(date);
  return d === 0 ? 7 : d;
}

export function isBlackout(dayKey: string, blackouts: BlackoutDate[] = []): boolean {
  return blackouts.some((b) => dayKey >= b.start_date.slice(0, 10) && dayKey <= b.end_date.slice(0, 10));
}

/** 6am, 9:30am, 12pm */
export function clock(min: number) {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
}

function toMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  return Number.isNaN(h) ? null : h * 60 + (m || 0);
}

/**
 * A worker's usual day: on leave, not a day they work, or free between their
 * usual hours. "unknown" when they haven't set any availability, which
 * doesn't restrict anything.
 */
export function dayAvailability(
  avail: (WorkerAvailability & { blackout_dates?: BlackoutDate[] | null }) | null | undefined,
  dayKey: string,
): { state: "leave" | "off" | "free" | "unknown"; start?: number; end?: number; text: string } {
  if (!avail) return { state: "unknown", text: "No usual hours set" };
  if (isBlackout(dayKey, avail.blackout_dates ?? [])) return { state: "leave", text: "On leave" };
  const days = Array.isArray(avail.available_days) ? avail.available_days.map(Number) : [];
  if (days.length && !days.includes(isoWeekday(parseISO(dayKey)))) return { state: "off", text: "Not working" };
  const start = toMinutes(avail.day_start_time);
  const end = toMinutes(avail.day_end_time);
  if (start == null || end == null) return { state: "free", text: "Any time" };
  return { state: "free", start, end, text: `${clock(start)}–${clock(end)}` };
}

function span(shift: CoordinatorShiftRecord) {
  const start = new Date(shift.scheduled_start!).getTime();
  const end = shift.scheduled_end ? new Date(shift.scheduled_end).getTime() : start + 3_600_000;
  return { start, end };
}

export type Fit = { tone: "good" | "warn" | "bad"; label: string };

/**
 * How well a worker suits a shift, for the badge shown while it's dragged:
 * on leave or already busy then is a clash; not their usual day, outside
 * their usual hours or over their weekly hours is a caution; otherwise free.
 * The real check still runs when the shift is dropped.
 */
export function workerFit({
  shift,
  avail,
  workerShifts,
}: {
  shift: CoordinatorShiftRecord;
  avail?: (WorkerAvailability & { blackout_dates?: BlackoutDate[] | null }) | null;
  /** The worker's other shifts on screen. */
  workerShifts: CoordinatorShiftRecord[];
}): Fit {
  if (!shift.scheduled_start) return { tone: "good", label: "Free" };
  const tz = shift.timezone;
  const dayKey = appLocalDateKey(shift.scheduled_start, tz);
  const { start, end } = span(shift);

  if (avail && isBlackout(dayKey, avail.blackout_dates ?? [])) return { tone: "bad", label: "On leave" };

  const clash = workerShifts.find((o) => {
    if (o.id === shift.id || !o.scheduled_start || o.status === "cancelled") return false;
    const other = span(o);
    return other.start < end && other.end > start;
  });
  if (clash) {
    const from = appMinutesOfDay(clash.scheduled_start!, clash.timezone);
    const to = clash.scheduled_end ? appMinutesOfDay(clash.scheduled_end, clash.timezone) : from + 60;
    return { tone: "bad", label: `Busy ${clock(from)}–${clock(to)}` };
  }

  if (avail) {
    const days = Array.isArray(avail.available_days) ? avail.available_days.map(Number) : [];
    if (days.length && !days.includes(isoWeekday(parseISO(dayKey)))) return { tone: "warn", label: "Not their day" };
    const usualStart = toMinutes(avail.day_start_time);
    const usualEnd = toMinutes(avail.day_end_time);
    const startMin = appMinutesOfDay(shift.scheduled_start, tz);
    const endMin = startMin + (end - start) / 60_000;
    if (usualStart != null && usualEnd != null && (startMin < usualStart || endMin > usualEnd)) {
      return { tone: "warn", label: `Outside ${clock(usualStart)}–${clock(usualEnd)}` };
    }
    if (avail.max_hours_per_week) {
      // Hours already rostered in the shift's Monday-to-Sunday week.
      const weekStart = format(startOfWeek(parseISO(dayKey), { weekStartsOn: 1 }), "yyyy-MM-dd");
      const weekEnd = format(new Date(parseISO(weekStart).getTime() + 6 * 86_400_000), "yyyy-MM-dd");
      const booked = workerShifts.reduce((sum, o) => {
        if (o.id === shift.id || !o.scheduled_start || o.status === "cancelled") return sum;
        const key = appLocalDateKey(o.scheduled_start, o.timezone);
        if (key < weekStart || key > weekEnd) return sum;
        const s = span(o);
        return sum + (s.end - s.start) / 3_600_000;
      }, 0);
      if (booked + (end - start) / 3_600_000 > avail.max_hours_per_week) {
        return { tone: "warn", label: `Over ${avail.max_hours_per_week}h` };
      }
    }
  }
  return { tone: "good", label: "Free" };
}

export const FIT_COLORS: Record<Fit["tone"], { bg: string; fg: string; border: string }> = {
  good: { bg: "var(--cc-status-success-bg)", fg: "var(--cc-status-success)", border: "#86EFAC" },
  warn: { bg: "var(--cc-status-warning-bg)", fg: "var(--cc-status-warning)", border: "#FCD34D" },
  bad: { bg: "var(--cc-status-danger-bg)", fg: "var(--cc-danger-text)", border: "#FCA5A5" },
};

/** How the hour calendar is laid out, chosen on the roster page itself and
 *  kept on this device. Staff are always the lanes; time runs down the side
 *  (a column per person) or across the top (a row per person). */
export type CalendarOrientation = "down" | "across";
export type LaneSize = "narrow" | "normal" | "wide";
export interface CalendarView {
  orientation: CalendarOrientation;
  /** Pixels per hour: the zoom. */
  hourPx: number;
  laneSize: LaneSize;
  /** First and last hour shown (0-24). A shift outside them stretches the range. */
  startHour: number;
  endHour: number;
}
export const ZOOM_STEPS = [32, 44, 60, 80, 104];
export const DEFAULT_CALENDAR_VIEW: CalendarView = {
  orientation: "down",
  hourPx: 60,
  laneSize: "normal",
  startHour: 6,
  endHour: 22,
};
/** A lane's width (time down) or height (time across), in pixels. */
export const LANE_PX: Record<CalendarOrientation, Record<LaneSize, number>> = {
  down: { narrow: 96, normal: 132, wide: 196 },
  across: { narrow: 40, normal: 56, wide: 80 },
};
const CALENDAR_VIEW_KEY = "carecliq.roster.calendarView";

export function loadCalendarView(): CalendarView {
  try {
    const saved = JSON.parse(localStorage.getItem(CALENDAR_VIEW_KEY) ?? "null") as Partial<CalendarView> | null;
    if (!saved || typeof saved !== "object") return DEFAULT_CALENDAR_VIEW;
    const v = { ...DEFAULT_CALENDAR_VIEW, ...saved };
    const hour = (n: unknown, fallback: number) => (typeof n === "number" && n >= 0 && n <= 24 ? Math.round(n) : fallback);
    return {
      orientation: v.orientation === "across" ? "across" : "down",
      hourPx: ZOOM_STEPS.includes(v.hourPx) ? v.hourPx : DEFAULT_CALENDAR_VIEW.hourPx,
      laneSize: v.laneSize === "narrow" || v.laneSize === "wide" ? v.laneSize : "normal",
      startHour: hour(v.startHour, 6),
      endHour: Math.max(hour(v.startHour, 6) + 1, hour(v.endHour, 22)),
    };
  } catch {
    return DEFAULT_CALENDAR_VIEW;
  }
}

export function saveCalendarView(view: CalendarView) {
  try { localStorage.setItem(CALENDAR_VIEW_KEY, JSON.stringify(view)); } catch { /* private window */ }
}

/** The minutes the calendar shows: the chosen hours, stretched to whole hours
 *  around any shift that starts earlier or ends later, so nothing is hidden. */
export function visibleRange(view: Pick<CalendarView, "startHour" | "endHour">, blocks: Array<{ start: number; end: number }>) {
  let start = view.startHour * 60;
  let end = view.endHour * 60;
  for (const b of blocks) {
    start = Math.min(start, Math.floor(b.start / 60) * 60);
    end = Math.max(end, Math.ceil(b.end / 60) * 60);
  }
  start = Math.max(0, start);
  end = Math.min(24 * 60, Math.max(end, start + 60));
  return { start, end };
}

/** One colour per shift state, shared by the calendar and the day boxes.
 *  Shifts are light tints with a coloured edge and dark text (not solid
 *  blocks), mixed with the surface so they sit right in light and dark. */
const SHIFT_ACCENTS: Record<string, string> = {
  unassigned: "#DC2626",
  scheduled: "#7C3AED",
  offered: "#7C3AED",
  in_progress: "#2563EB",
  clocked_in: "#2563EB",
  completed: "#16A34A",
  cancelled: "#94A3B8",
};
export function shiftTone(status?: string | null, open = false) {
  const accent = open ? SHIFT_ACCENTS.unassigned : SHIFT_ACCENTS[status ?? ""] ?? SHIFT_ACCENTS.scheduled;
  return {
    accent,
    bg: `color-mix(in srgb, ${accent} 13%, var(--cc-surface))`,
    fg: `color-mix(in srgb, ${accent} 72%, var(--cc-text))`,
  };
}
export const SHIFT_LEGEND = [
  { color: SHIFT_ACCENTS.unassigned, label: "Open shift" },
  { color: SHIFT_ACCENTS.scheduled, label: "Rostered" },
  { color: SHIFT_ACCENTS.in_progress, label: "On shift" },
  { color: SHIFT_ACCENTS.completed, label: "Done" },
];
/** Time someone doesn't usually work: faint hatching, so it reads as
 *  "not their hours" without hiding the grid or competing with shifts. */
export const UNAVAILABLE_FILL =
  "repeating-linear-gradient(135deg, color-mix(in srgb, var(--cc-text) 3%, transparent) 0 6px, color-mix(in srgb, var(--cc-text) 7%, transparent) 6px 7px)";
