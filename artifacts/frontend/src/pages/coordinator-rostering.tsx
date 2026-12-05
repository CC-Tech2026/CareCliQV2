import { PageHeader } from "@/components/layout/PageKit";
import { PersonPreview } from "@/components/coordinator/PersonPreview";
import { Link } from "wouter";
import { useMemo, useState, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  format, isSameDay, parseISO, startOfMonth, endOfMonth,
  addMonths, subMonths, startOfWeek, endOfWeek,
  eachDayOfInterval, isToday, isSameMonth, addDays, differenceInCalendarDays,
} from "date-fns";
import {
  CalendarDays, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, Clock3, Loader2,
  Plus, Users2, User2, AlertCircle, AlertTriangle, LayoutGrid, Settings2,
  Activity, Search, RefreshCw, ClipboardCheck, CalendarPlus, Repeat, CalendarOff,
  Columns3, Rows3, ZoomIn, ZoomOut, SlidersHorizontal, ListFilter, MoreHorizontal, Maximize2, Minimize2,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { useGetParticipants } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { SectionInfo } from "@/components/ui/section-info";
import { StatCard, StatCardGroup } from "@/components/ui/stat-card";
import { detailIfShared, matchesPerson, sharedNames, workerDetail, workerSearchText } from "@/lib/person-identity";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { SidePanel } from "@/components/layout/SidePanel";
import {
  getCoordinatorWorkerStats,
  listCoordinatorShifts,
  getTeamAvailability,
  getWorkerAvailability,
  getOverdueUnassignedShifts,
  getShiftDetail,
  type CoordinatorShiftRecord,
  type WorkerStats,
  type WorkerAvailability,
  type BlackoutDate,
  type OverdueUnassignedShift,
} from "@/services/coordinatorService";
import { ShiftAssignmentModal } from "@/components/coordinator/ShiftAssignmentModal";
import { BIG_TEAM, RosterBoard } from "@/components/coordinator/RosterBoard";
import { RosterSidebar } from "@/components/coordinator/TimeGridCalendar";
import { CALENDAR_LEGEND } from "@/components/coordinator/RosterCalendar";
import {
  DEFAULT_CALENDAR_VIEW, ZOOM_STEPS, clock, loadCalendarView, saveCalendarView,
  type CalendarView, type LaneSize,
} from "@/components/coordinator/rosterShared";
import { BulkShiftModal }         from "@/components/coordinator/BulkShiftModal";
import { RegularSchedulesPanel }  from "@/components/coordinator/RegularSchedulesPanel";
import { LeaveCoverPanel, useLeaveClashes } from "@/components/coordinator/LeaveCoverPanel";
import { OpenShiftsPanel }        from "@/components/coordinator/OpenShiftsPanel";
import { UnassignedShiftPanel }   from "@/components/coordinator/UnassignedShiftPanel";
import { WorkerAvailabilityPanel } from "@/components/coordinator/WorkerAvailabilityPanel";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import { useAuth } from "@/contexts/AuthContext";
import { appLocalDateKey, appNow, appTodayKey, isOtherBranchZone, zoneAbbreviation, zonedDate } from "@/lib/datetime";
import CoordinatorLivePage from "./coordinator-live";
import CoordinatorMonitorPage from "./coordinator-monitor";

type ScheduleTab = "roster" | "live";
const SCHEDULE_TABS: { id: ScheduleTab; label: string; icon: typeof CalendarDays }[] = [
  { id: "roster", label: "Roster",       icon: CalendarDays },
  { id: "live",   label: "Live Monitor", icon: Activity },
];

const PLUM   = "var(--cc-plum)";
const CORAL  = "var(--cc-coral)";
const TEXT   = "var(--cc-text)";
const MUTED  = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const SOFT   = "var(--cc-soft)";

// "roster" is the week grid (the original view's name, kept for links).
type ViewMode = "day" | "roster" | "fortnight" | "month";
const VIEW_LABELS: Record<ViewMode, string> = { day: "Day", roster: "Week", fortnight: "Fortnight", month: "Month" };
// The view each person last used, on this device only.
const VIEW_STORAGE_KEY = "carecliq.roster.view";
// "time": a calendar like Google Calendar (days across, hours down, shifts
// coloured by worker), which everyone starts on whatever the team's size.
// "calendar": by hour, a column per worker each day. "grid": a row per worker.
type BoardLayout = "time" | "calendar" | "grid";
const LAYOUT_STORAGE_KEY = "carecliq.roster.layout";
const LAYOUTS: { value: BoardLayout; label: string; title: string }[] = [
  { value: "time", label: "Calendar", title: "Days across, hours down, every shift at its time, coloured by worker" },
  { value: "calendar", label: "By hour", title: "The hours down the side, and a column for each worker every day" },
  { value: "grid", label: "By person", title: "A row for each worker and a column for each day, for a big team" },
];

const STATUS_CFG: Record<string, { labelKey: string; bg: string; color: string }> = {
  scheduled:   { labelKey: "coordinator.rostering.status.scheduled", bg: "#FCE3EB", color: "#E8457A" },
  in_progress: { labelKey: "coordinator.rostering.status.active",    bg: "#DBEAFE", color: "#1D4ED8" },
  clocked_in:  { labelKey: "coordinator.rostering.status.active",    bg: "#DBEAFE", color: "#1D4ED8" },
  completed:   { labelKey: "coordinator.rostering.status.completed", bg: "#DCFCE7", color: "#166534" },
  cancelled:   { labelKey: "coordinator.rostering.status.cancelled", bg: "#F1F5F9", color: "#64748B" },
};

function statusCfg(s: string | null | undefined, translate: (key: string) => string) {
  const cfg = STATUS_CFG[s ?? ""] ?? STATUS_CFG.scheduled;
  return { ...cfg, label: translate(cfg.labelKey) };
}

/** The shift's start on its own clock (its participant's branch), for
 * placing it on a day and showing its time. Not for arithmetic. */
function parseStart(s: CoordinatorShiftRecord): Date | null {
  if (!s.scheduled_start) return null;
  try { return zonedDate(s.scheduled_start, s.timezone); } catch { return null; }
}

function ShiftChip({ shift }: { shift: CoordinatorShiftRecord }) {
  const { translate, translateParams } = useAccessibility();
  const cfg = statusCfg(shift.status, translate);
  const d   = parseStart(shift);
  const participant = shift.participant_name || translate("common.participant");
  const worker = shift.worker_name || translate("common.worker");
  const timeSuffix = d ? ` @ ${format(d, "HH:mm")}` : "";
  return (
    <div
      className="truncate rounded px-1.5 py-0.5 text-[10px] font-bold leading-tight cursor-default"
      style={{ background: cfg.bg, color: cfg.color }}
      title={translateParams("coordinator.rostering.shiftChipTitle", { participant, worker, time: timeSuffix })}
    >
      {shift.participant_name?.split(" ")[0] || "N/A"}
      {d ? ` ${format(d, "HH:mm")}` : ""}
    </div>
  );
}

export function MonthGrid({
  month, shifts, selectedDay, onSelectDay,
}: {
  month: Date;
  shifts: CoordinatorShiftRecord[];
  selectedDay: Date;
  onSelectDay: (d: Date) => void;
}) {
  const { translate, translateParams } = useAccessibility();
  const dayLabels = [
    translate("coordinator.rostering.day.mon"),
    translate("coordinator.rostering.day.tue"),
    translate("coordinator.rostering.day.wed"),
    translate("coordinator.rostering.day.thu"),
    translate("coordinator.rostering.day.fri"),
    translate("coordinator.rostering.day.sat"),
    translate("coordinator.rostering.day.sun"),
  ];
  const gridStart = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
  const gridEnd   = endOfWeek(endOfMonth(month),     { weekStartsOn: 1 });
  const days      = eachDayOfInterval({ start: gridStart, end: gridEnd });

  const shiftsByDay = useMemo(() => {
    const map = new Map<string, CoordinatorShiftRecord[]>();
    for (const s of shifts) {
      const d = parseStart(s);
      if (!d) continue;
      const key = format(d, "yyyy-MM-dd");
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return map;
  }, [shifts]);

  return (
    <div className="rounded-2xl border bg-white overflow-hidden" style={{ borderColor: BORDER }}>
      <div className="grid grid-cols-7" style={{ borderBottom: `1px solid ${BORDER}`, background: SOFT }}>
        {dayLabels.map((d) => (
          <div key={d} className="py-2.5 text-center text-[10px] font-black uppercase tracking-widest" style={{ color: MUTED }}>
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day) => {
          const key       = format(day, "yyyy-MM-dd");
          const dayShifts = (shiftsByDay.get(key) ?? []).sort((a, b) =>
            (a.scheduled_start ?? "").localeCompare(b.scheduled_start ?? "")
          );
          const isSelected = isSameDay(day, selectedDay);
          const today      = isToday(day);
          const inMonth    = isSameMonth(day, month);
          return (
            <div
              key={key}
              onClick={() => onSelectDay(day)}
              className="min-h-[76px] cursor-pointer p-1.5 transition-colors hover:bg-[#F8F6FE]"
              style={{
                borderBottom: `1px solid ${BORDER}`,
                borderRight:  `1px solid ${BORDER}`,
                background:   isSelected ? "#F0ECFF" : "var(--cc-bg)",
                opacity:      inMonth ? 1 : 0.38,
              }}
            >
              <div className="mb-1 flex items-center justify-between">
                <span
                  className="flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-black"
                  style={{
                    background: today ? "var(--cc-text)" : "transparent",
                    color: today ? "white" : isSelected ? PLUM : inMonth ? TEXT : MUTED,
                  }}
                >
                  {format(day, "d")}
                </span>
                {dayShifts.length > 0 && (
                  <span className="rounded-full px-1.5 py-0.5 text-[9px] font-black" style={{ background: SOFT, color: PLUM }}>
                    {dayShifts.length}
                  </span>
                )}
              </div>
              <div className="space-y-0.5">
                {dayShifts.slice(0, 2).map((s) => <ShiftChip key={s.id} shift={s} />)}
                {dayShifts.length > 2 && (
                  <p className="pl-1 text-[10px] font-bold" style={{ color: PLUM }}>
                    {translateParams("coordinator.rostering.moreShifts", { count: String(dayShifts.length - 2) })}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

type AvailabilityMap = Record<string, WorkerAvailability & { blackout_dates?: BlackoutDate[] }>;


function DayPanel({
  day, shifts, workers, onAssign,
}: {
  day: Date;
  shifts: CoordinatorShiftRecord[];
  workers: WorkerStats[];
  onAssign: () => void;
}) {
  const { translate } = useAccessibility();
  const dayShifts = useMemo(
    () =>
      shifts
        .filter((s) => { const d = parseStart(s); return !!d && isSameDay(d, day); })
        .sort((a, b) => (a.scheduled_start ?? "").localeCompare(b.scheduled_start ?? "")),
    [shifts, day]
  );
  // Two workers with the same name: their staff ID or suburb after it.
  const shared = useMemo(() => sharedNames(workers.map((w) => w.full_name)), [workers]);

  return (
    <div className="flex flex-col rounded-2xl border bg-white" style={{ borderColor: BORDER }}>
      <div className="flex items-center justify-between px-4 py-3.5" style={{ borderBottom: `1px solid ${BORDER}` }}>
        <div>
          <p className="text-[10px] font-black uppercase tracking-widest" style={{ color: MUTED }}>{format(day, "EEEE")}</p>
          <p className="text-xl font-black" style={{ color: isToday(day) ? PLUM : TEXT }}>{format(day, "d MMMM yyyy")}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full px-2.5 py-1 text-[11px] font-black" style={{ background: SOFT, color: PLUM }}>
            {dayShifts.length} {dayShifts.length === 1 ? translate("coordinator.rostering.shift") : translate("coordinator.rostering.shifts")}
          </span>
          <Button
            size="sm"
            onClick={onAssign}
            className="flex items-center gap-1.5 rounded-full text-white text-xs"
            style={{ background: "var(--cc-cta)" }}
          >
            <Plus size={12} /> {translate("coordinator.rostering.assign")}
          </Button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto max-h-[max(560px,calc(100dvh-22rem))]">
        {dayShifts.length === 0 ? (
          <div className="px-3 py-14 text-center">
            <CalendarDays className="mx-auto mb-2" size={22} style={{ color: MUTED }} />
            <p className="text-[13px] font-bold" style={{ color: TEXT }}>{translate("coordinator.rostering.noShiftsDay")}</p>
            <p className="mt-1 text-[11px]" style={{ color: MUTED }}>{translate("coordinator.rostering.noShiftsDayHint")}</p>
          </div>
        ) : (
          <ul className="divide-y divide-cc-border">
          {dayShifts.map((shift) => {
            const cfg   = statusCfg(shift.status, translate);
            const start = parseStart(shift);
            const end   = shift.scheduled_end ? zonedDate(shift.scheduled_end, shift.timezone) : null;
            // Length from the real instants, so a daylight-saving night counts right.
            const durMs = shift.scheduled_start && shift.scheduled_end
              ? new Date(shift.scheduled_end).getTime() - new Date(shift.scheduled_start).getTime()
              : null;
            const durH  = durMs != null ? (durMs / 3600000).toFixed(1) : null;
            return (
              <li key={shift.id} className="px-4 py-3" style={{ boxShadow: `inset 3px 0 0 ${cfg.color}` }}>
                <div className="flex items-center justify-between mb-2 gap-2">
                  <span className="rounded-full px-2.5 py-0.5 text-[10px] font-black uppercase" style={{ background: cfg.bg, color: cfg.color }}>
                    {cfg.label}
                  </span>
                  <span className="flex items-center gap-1 text-[11px]" style={{ color: MUTED }}>
                    <Clock3 size={11} />
                    {start ? format(start, "h:mm a") : "N/A"}
                    {end ? ` – ${format(end, "h:mm a")}` : ""}
                    {shift.scheduled_start && isOtherBranchZone(shift.timezone) ? ` ${zoneAbbreviation(shift.scheduled_start, shift.timezone)}` : ""}
                    {durH ? ` · ${durH}h` : ""}
                  </span>
                </div>
                <PersonPreview id={shift.participant_id} name={shift.participant_name || translate("common.participant")} kind="participant" className="text-[14px] font-semibold text-cc-text" />
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className="flex items-center gap-1 text-[11px]" style={{ color: MUTED }}>
                    <PersonPreview id={shift.worker_id} name={shift.worker_name || workers.find((w) => w.id === shift.worker_id)?.full_name || translate("common.worker")} kind="worker" worker={workers.find(w => w.id === shift.worker_id)} />
                  </span>
                  {(() => {
                    const w = workers.find((x) => x.id === shift.worker_id);
                    const detail = w ? detailIfShared(w, shared) : null;
                    return detail ? <span className="text-[11px]" style={{ color: MUTED }}>{detail}</span> : null;
                  })()}
                  {shift.shift_type && (
                    <span className="rounded px-1.5 py-0.5 text-[9px] font-black uppercase" style={{ background: SOFT, color: MUTED }}>
                      {shift.shift_type.replace(/_/g, " ")}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
          </ul>
        )}
      </div>
    </div>
  );
}

// Overdue unassigned shifts silently fall out of view once a coordinator
// navigates the week/month-scoped roster board away from wherever the shift
// was scheduled - there's no other alert, escalation, or KPI for this
// anywhere in the app (confirmed gap, Aug 2026). Surfaced via a stat card in
// the page's existing stat strip (only rendered when count > 0), not a
// standing banner - see overdueUnassignedShifts below.

export default function CoordinatorRosteringPage() {
  const { translate, translateParams } = useAccessibility();
  const { user: currentUser } = useAuth();
  const directorView = currentUser?.role === "managing_director";
  const queryClient = useQueryClient();
  const liveOrgId = currentUser?.organizationId ?? "__no_org__";
  const [newShiftId, setNewShiftId] = useState<string | null>(null);
  useEffect(() => {
    if (!newShiftId) return;
    const timer = setTimeout(() => setNewShiftId(null), 5000);
    return () => clearTimeout(timer);
  }, [newShiftId]);
  const [liveSearch, setLiveSearch] = useState("");
  const [pageTab,      setPageTab]      = useState<ScheduleTab>("roster");
  const [viewMode,     setViewModeState] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem(VIEW_STORAGE_KEY);
      return saved && saved in VIEW_LABELS ? (saved as ViewMode) : "roster";
    } catch {
      return "roster";
    }
  });
  const setViewMode = (mode: ViewMode) => {
    setViewModeState(mode);
    try { localStorage.setItem(VIEW_STORAGE_KEY, mode); } catch { /* private window */ }
  };
  // Null until someone picks one: then it follows the team's size.
  const [savedLayout, setSavedLayout] = useState<BoardLayout | null>(() => {
    try {
      const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
      return saved === "time" || saved === "calendar" || saved === "grid" ? saved : null;
    } catch {
      return null;
    }
  });
  const chooseLayout = (layout: BoardLayout) => {
    setSavedLayout(layout);
    try { localStorage.setItem(LAYOUT_STORAGE_KEY, layout); } catch { /* private window */ }
  };
  // Direction, zoom, lane size and hours shown: chosen on this page, kept on this device.
  const [calendarView, setCalendarViewState] = useState<CalendarView>(() => loadCalendarView());
  const setCalendarView = (patch: Partial<CalendarView>) => {
    setCalendarViewState((current) => {
      const next = { ...current, ...patch };
      if (next.endHour <= next.startHour) next.endHour = Math.min(24, next.startHour + 1);
      saveCalendarView(next);
      return next;
    });
  };
  const zoomIndex = Math.max(0, ZOOM_STEPS.indexOf(calendarView.hourPx));
  const [peopleQuery, setPeopleQuery] = useState("");
  // The calendar layout: people whose shifts are hidden, and the open shifts.
  const [hiddenWorkers, setHiddenWorkersState] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("carecliq.roster.hiddenWorkers") ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  });
  const setHiddenWorkers = (next: Set<string>) => {
    setHiddenWorkersState(next);
    try { localStorage.setItem("carecliq.roster.hiddenWorkers", JSON.stringify([...next])); } catch { /* private window */ }
  };
  const [showOpenShifts, setShowOpenShiftsState] = useState(() => {
    try { return localStorage.getItem("carecliq.roster.showOpenShifts") !== "0"; } catch { return true; }
  });
  const setShowOpenShifts = (next: boolean) => {
    setShowOpenShiftsState(next);
    try { localStorage.setItem("carecliq.roster.showOpenShifts", next ? "1" : "0"); } catch { /* private window */ }
  };
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => {
    // The board sizes itself to the window: measure again in the new layout.
    window.dispatchEvent(new Event("resize"));
    if (!fullScreen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[role=dialog][data-state=open], [data-radix-popper-content-wrapper]")) setFullScreen(false); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, [fullScreen]);
  const [showEveryone, setShowEveryoneState] = useState(() => {
    try { return localStorage.getItem("carecliq.roster.showEveryone") === "1"; } catch { return false; }
  });
  const setShowEveryone = (next: boolean) => {
    setShowEveryoneState(next);
    try { localStorage.setItem("carecliq.roster.showEveryone", next ? "1" : "0"); } catch { /* private window */ }
  };
  // Today in the business location, not wherever this computer is.
  const [currentMonth, setCurrentMonth] = useState(() => appNow());
  const [weekStart,    setWeekStart]    = useState(() => startOfWeek(appNow(), { weekStartsOn: 1 }));
  const [selectedDay,  setSelectedDay]  = useState(() => appNow());
  const [statusFilter, setStatusFilter] = useState("all");
  const [workerFilter, setWorkerFilter] = useState("all");
  const [assignOpen,   setAssignOpen]   = useState(false);
  const [bulkOpen,     setBulkOpen]     = useState(false);
  const [seriesOpen,   setSeriesOpen]   = useState(false);
  const [leaveOpen,    setLeaveOpen]    = useState(false);
  // Opened from a shift: straight to changing its schedule from its day.
  const [seriesFocus,  setSeriesFocus]  = useState<{ seriesId: string; fromDate?: string } | null>(null);
  const [openListOpen, setOpenListOpen] = useState(false);
  const [findWorkerFor, setFindWorkerFor] = useState<CoordinatorShiftRecord | null>(null);
  const [availWorker,  setAvailWorker]  = useState<WorkerStats | null>(null);
  const [availSearch,  setAvailSearch]  = useState("");
  const [teamPanelOpen, setTeamPanelOpen] = useState(false);
  const [assignTarget, setAssignTarget] = useState<{ worker: WorkerStats | null; date: string; time?: string; endTime?: string } | null>(null);
  const [availMap,     setAvailMap]     = useState<AvailabilityMap>({});
  const [loadingAvail, setLoadingAvail] = useState(false);

  const participantsQuery = useGetParticipants();
  const participantList   = (participantsQuery.data as Array<{ id: string; full_name: string }> | undefined) ?? [];

  const selectedDayKey = format(selectedDay, "yyyy-MM-dd");
  const rangeStart = viewMode === "month"
    ? format(startOfMonth(currentMonth), "yyyy-MM-dd")
    : viewMode === "day" ? selectedDayKey : format(weekStart, "yyyy-MM-dd");
  const rangeEnd = viewMode === "month"
    ? format(endOfMonth(currentMonth), "yyyy-MM-dd")
    : viewMode === "day" ? selectedDayKey : format(addDays(weekStart, viewMode === "fortnight" ? 13 : 6), "yyyy-MM-dd");
  // The API filters by UTC midnight, which is mid-morning in Australia, so ask
  // for a day either side and keep the shifts whose local day is in range.
  const queryStart = format(addDays(parseISO(rangeStart), -1), "yyyy-MM-dd");
  const queryEnd = format(addDays(parseISO(rangeEnd), 1), "yyyy-MM-dd");

  const workersQuery = useOrgQuery(["coordinator", "worker-stats"], {
    queryFn: getCoordinatorWorkerStats,
    staleTime: 60_000,
  });

  const shiftsQuery = useOrgQuery(
    ["coordinator", "roster-shifts", queryStart, queryEnd, workerFilter, statusFilter],
    {
      queryFn: () =>
        listCoordinatorShifts({
          start_date: `${queryStart}T00:00:00Z`,
          end_date:   `${queryEnd}T23:59:59Z`,
          worker_id:  workerFilter === "all" ? undefined : workerFilter,
          status:     statusFilter === "all" ? undefined : statusFilter,
          limit: 2000,
        }),
    }
  );

  // Independent of rangeStart/rangeEnd on purpose - shiftsQuery above only
  // covers the currently-viewed week/month, so an unassigned shift whose
  // time has passed silently falls out of view once the coordinator moves
  // on. This stays visible regardless of what's currently shown.
  // Every open shift from the last fortnight to three months ahead, whatever
  // week is on screen: the "Open shifts" list and its count.
  const openShiftsQuery = useOrgQuery(["coordinator", "open-shifts"], {
    queryFn: () =>
      listCoordinatorShifts({
        start_date: `${format(addDays(appNow(), -14), "yyyy-MM-dd")}T00:00:00Z`,
        end_date: `${format(addDays(appNow(), 91), "yyyy-MM-dd")}T23:59:59Z`,
        status: "unassigned",
        limit: 1000,
      }),
    staleTime: 30_000,
  });
  const openShifts = (openShiftsQuery.data ?? []).filter(
    (s) => !s.worker_id || s.worker_id === "00000000-0000-0000-0000-000000000000",
  );

  const overdueUnassignedQuery = useOrgQuery(
    ["coordinator", "overdue-unassigned-shifts"],
    { queryFn: getOverdueUnassignedShifts, refetchInterval: 5 * 60_000 }
  );

  const workers = workersQuery.data ?? [];
  // Shifts rostered to someone on a day of their leave (coordinators and
  // directors alike: both roster).
  const leaveQuery = useLeaveClashes();
  const leaveClashCount = leaveQuery.data?.shifts?.length ?? 0;
  const sharedWorkerNames = sharedNames(workers.map((w) => w.full_name));
  const workersByName = [...workers].sort((a, b) => a.full_name.localeCompare(b.full_name));
  // Picking one worker narrows the board to their row too, not only their shifts.
  const boardWorkers = workerFilter === "all" ? workers : workers.filter((w) => w.id === workerFilter);
  // Opens as the calendar (like Google Calendar) until someone picks another layout.
  const boardLayout: BoardLayout = savedLayout ?? "time";
  const timeGrid = boardLayout === "time";
  // Staff in rows: a week or fortnight is a box per day, a day is the hours
  // across. Staff in columns: the hours down the side.
  const staffRows = boardLayout === "grid";
  const boardCalendarView: CalendarView = { ...calendarView, orientation: staffRows ? "across" : "down" };
  // The hour calendar is on screen (zoom and hours shown apply to it).
  const hourBoard = viewMode !== "month" && (viewMode === "day" || !staffRows);
  const shifts  = (shiftsQuery.data ?? []).filter((s) => {
    if (!s.scheduled_start) return true;
    const key = appLocalDateKey(s.scheduled_start, s.timezone);
    return key >= rangeStart && key <= rangeEnd;
  });
  const overdueUnassignedShifts = overdueUnassignedQuery.data ?? [];
  const activeFilterCount = (workerFilter !== "all" ? 1 : 0) + (statusFilter !== "all" ? 1 : 0) + (peopleQuery.trim() ? 1 : 0);

  // Availability for everyone on the roster in one request. An API from
  // before that endpoint gets one request per worker, six at a time, rather
  // than one after another (minutes, with 100 staff).
  useEffect(() => {
    if (workers.length === 0) return;
    let cancelled = false;
    setLoadingAvail(true);
    (async () => {
      const map: AvailabilityMap = {};
      try {
        const team = await getTeamAvailability();
        for (const [id, data] of Object.entries(team.workers)) {
          map[id] = { ...data.availability, blackout_dates: data.blackout_dates };
        }
      } catch {
        const queue = [...workers];
        await Promise.all(
          Array.from({ length: Math.min(6, queue.length) }, async () => {
            for (let w = queue.shift(); w && !cancelled; w = queue.shift()) {
              try {
                const data = await getWorkerAvailability(w.id);
                map[w.id] = { ...data.availability, blackout_dates: data.blackout_dates };
              } catch { /* skip unavailable */ }
            }
          }),
        );
      }
      if (!cancelled) { setAvailMap(map); setLoadingAvail(false); }
    })();
    return () => { cancelled = true; };
  }, [workers]);

  const todayKey       = appLocalDateKey(new Date().toISOString());
  const shiftsToday    = shifts.filter((s) => s.scheduled_start && appLocalDateKey(s.scheduled_start, s.timezone) === todayKey);
  const activeShifts   = shifts.filter((s) => s.status === "in_progress" || s.status === "clocked_in");
  const scheduledCount = shifts.filter((s) => s.status === "scheduled").length;

  const step = viewMode === "fortnight" ? 14 : 7;
  const jumpTo = (day: Date) => {
    setSelectedDay(day);
    setWeekStart(startOfWeek(day, { weekStartsOn: 1 }));
    setCurrentMonth(day);
  };
  const handlePrev = () => {
    if (viewMode === "month") setCurrentMonth((m) => subMonths(m, 1));
    else if (viewMode === "day") setSelectedDay((d) => addDays(d, -1));
    else setWeekStart((w) => addDays(w, -step));
  };
  const handleNext = () => {
    if (viewMode === "month") setCurrentMonth((m) => addMonths(m, 1));
    else if (viewMode === "day") setSelectedDay((d) => addDays(d, 1));
    else setWeekStart((w) => addDays(w, step));
  };
  // Switching views keeps the same stretch of time: a day inside the week on
  // screen, the week of the day on screen.
  const switchView = (mode: ViewMode) => {
    if (mode === "day" && (viewMode === "roster" || viewMode === "fortnight")) {
      const weekEnd = addDays(weekStart, step - 1);
      if (selectedDay < weekStart || selectedDay > addDays(weekEnd, 1)) setSelectedDay(weekStart);
    }
    if ((mode === "roster" || mode === "fortnight") && viewMode === "day") {
      setWeekStart(startOfWeek(selectedDay, { weekStartsOn: 1 }));
    }
    setViewMode(mode);
  };
  const openDay = (dateKey: string) => {
    setSelectedDay(parseISO(dateKey));
    setViewMode("day");
  };
  const handleToday = () => {
    const now = appNow();
    setCurrentMonth(now);
    setWeekStart(startOfWeek(now, { weekStartsOn: 1 }));
    setSelectedDay(now);
  };

  // Keyboard shortcuts, as in Google Calendar: T today, D/W/M the views,
  // arrows back and forward, C a new shift. Never while typing or with a
  // panel or dialog open.
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => undefined);
  shortcuts.current = (e: KeyboardEvent) => {
    if (pageTab !== "roster" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], [role='listbox']")) return;
    if (document.querySelector("[role='dialog'][data-state='open'], [role='alertdialog']")) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const act: Record<string, () => void> = {
      t: handleToday,
      d: () => switchView("day"),
      w: () => switchView("roster"),
      m: () => switchView("month"),
      ArrowLeft: handlePrev,
      ArrowRight: handleNext,
      c: () => { setAssignTarget(null); setAssignOpen(true); },
    };
    const run = act[key];
    if (!run) return;
    e.preventDefault();
    run();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcuts.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ?openShift= (from a notification): RosterBoard opens the shift only once
  // it's in the loaded week, so jump to that shift's week first. Otherwise
  // anything outside this week (yesterday's overdue notes, next week's
  // reassignment) silently didn't open.
  useEffect(() => {
    const shiftId = new URLSearchParams(window.location.search).get("openShift");
    if (!shiftId) return;
    let cancelled = false;
    getShiftDetail(shiftId)
      .then((shift) => {
        if (cancelled || !shift?.scheduled_start) return;
        const target = zonedDate(shift.scheduled_start, shift.timezone);
        setPageTab("roster");
        setViewMode("roster");
        setCurrentMonth(target);
        setWeekStart(startOfWeek(target, { weekStartsOn: 1 }));
        setSelectedDay(target);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const showShiftOnRoster = (shift: CoordinatorShiftRecord) => {
    if (!shift.scheduled_start) return;
    const target = zonedDate(shift.scheduled_start, shift.timezone);
    setOpenListOpen(false);
    setPageTab("roster");
    setViewMode("roster");
    setCurrentMonth(target);
    setWeekStart(startOfWeek(target, { weekStartsOn: 1 }));
    setSelectedDay(target);
  };

  const handleJumpToOverdueShift = (shift: OverdueUnassignedShift) => {
    setPageTab("roster");
    setViewMode("roster");
    const target = parseISO(shift.scheduled_start);
    setCurrentMonth(target);
    setWeekStart(startOfWeek(target, { weekStartsOn: 1 }));
    setSelectedDay(target);
  };

  // A shift from a regular schedule: change the schedule from that shift's day.
  const changeSeriesFrom = (shift: CoordinatorShiftRecord) => {
    if (!shift.series_id) return;
    setSeriesFocus({
      seriesId: shift.series_id,
      fromDate: shift.scheduled_start ? appLocalDateKey(shift.scheduled_start, shift.timezone) : undefined,
    });
    setSeriesOpen(true);
  };

  const assignWorker   = workers.find((w) => w.id === workerFilter) ?? null;
  const periodLabel    = viewMode === "month"
    ? format(currentMonth, "MMMM yyyy")
    : viewMode === "day"
    ? format(selectedDay, "EEEE d MMMM yyyy")
    : `${format(weekStart, "d MMM")} to ${format(addDays(weekStart, step - 1), "d MMM yyyy")}`;

  const rosterLoading = shiftsQuery.isLoading || workersQuery.isLoading;
  const rosterError = shiftsQuery.isError || workersQuery.isError;
  const pendingValue = <span aria-label={translate("common.loading")} className="inline-block h-5 w-8 animate-pulse rounded bg-muted" />;

  return (
    <div className="min-w-0 space-y-4 pb-12">
      {pageTab === "roster" && <h1 className="sr-only">Roster</h1>}

      <div className="min-w-0 space-y-4">
        {!directorView && <nav aria-label={translate("nav.schedule")} className="grid grid-cols-3 items-stretch gap-1 border-b border-cc-border sm:flex">
          {SCHEDULE_TABS.map((tab) => {
            const active = pageTab === tab.id;
            const Icon = tab.icon;
            return (
              <button key={tab.id} type="button" aria-pressed={active} onClick={() => setPageTab(tab.id)}
                className={"inline-flex min-h-10 md:min-h-8 min-w-0 items-center justify-center gap-2 border-b-2 px-2 text-xs font-semibold sm:px-3 sm:text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] " + (active ? "border-cc-plum text-cc-plum" : "border-transparent text-muted-foreground hover:bg-muted/50")}>
                <Icon size={16} aria-hidden="true" className="hidden shrink-0 sm:block" />
                {tab.label}
              </button>
            );
          })}
          <Link href="/coordinator/verification" className="inline-flex min-h-10 md:min-h-8 min-w-0 items-center justify-center gap-2 border-b-2 border-transparent px-2 text-xs font-semibold text-muted-foreground sm:px-3 sm:text-sm hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]">
            <ClipboardCheck size={16} aria-hidden="true" className="hidden shrink-0 sm:block" />
            {translate("schedule.verification")}
          </Link>
        </nav>}
        <div className="flex min-w-0 flex-col gap-3">

      {pageTab === "live" && <CoordinatorLivePage embedded />}

      {pageTab === "roster" && (
      <>
      {/* Flat inline stat strip, not a repeated card grid */}
      <details className="order-last border-t border-cc-border pt-3"><summary className="cursor-pointer text-xs font-medium text-cc-muted">Roster summary</summary>
      <StatCardGroup fill className="grid grid-cols-2 gap-3 sm:flex [&>div]:min-w-0">
        <StatCard label={translate("coordinator.rostering.today")} value={shiftsQuery.isLoading ? pendingValue : shiftsQuery.isError ? "?" : shiftsToday.length} icon={<CalendarDays size={16} />} />
        <StatCard label={translate("coordinator.rostering.activeNow")} value={shiftsQuery.isLoading ? pendingValue : shiftsQuery.isError ? "?" : activeShifts.length} tone="info" icon={<Activity size={16} />} onClick={() => setPageTab("live")} />
        <StatCard label={translate("coordinator.rostering.upcoming")} value={shiftsQuery.isLoading ? pendingValue : shiftsQuery.isError ? "?" : scheduledCount} tone="brand" icon={<Clock3 size={16} />} />
        <StatCard
          label={translate("coordinator.rostering.teamMembers")}
          value={workersQuery.isLoading ? pendingValue : workersQuery.isError ? "?" : workers.length}
          icon={<Users2 size={16} />}
          href="/team"
        />
        {/* Only appears when something needs attention - an unassigned shift
            whose start time has already passed, possibly outside the week/
            month currently in view. Was previously a standing red banner
            pinned above the page; folded into this existing stat strip
            instead so it doesn't compete for space when there's nothing to
            flag, and stays proportionate (a number, not a list) when there is. */}
        {overdueUnassignedShifts.length > 0 && (
          <StatCard
            label={translate("coordinator.rostering.overdueUnassigned")}
            value={overdueUnassignedShifts.length}
            tone="danger"
            icon={<AlertTriangle size={16} />}
            onClick={() => handleJumpToOverdueShift(overdueUnassignedShifts[0])}
          />
        )}
      </StatCardGroup>
      </details>

      {/* Full screen: the toolbar and board cover the window, Esc closes. */}
      <div
        className={fullScreen ? "fixed inset-0 z-[45] flex flex-col gap-2 overflow-hidden bg-[var(--cc-bg)] p-3" : "contents"}
        role={fullScreen ? "dialog" : undefined}
        aria-modal={fullScreen ? true : undefined}
        aria-label={fullScreen ? "Roster, full screen" : undefined}
      >
      {/* One row: where you are in time, how the board is laid out, and the
          actions. Filters, view settings and the less used tools sit behind
          their own buttons so the board starts high on the page. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <button
            onClick={handleToday}
            className="h-8 rounded-lg border bg-cc-surface px-3 text-sm font-medium transition-colors hover:bg-cc-soft"
            style={{ borderColor: BORDER, color: TEXT }}
          >
            {translate("coordinator.rostering.todayBtn")}
          </button>
          <button
            title={translate("coordinator.rostering.previousPeriod")}
            aria-label={translate("coordinator.rostering.previousPeriod")}
            onClick={handlePrev}
            className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-cc-soft"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            title={translate("coordinator.rostering.nextPeriod")}
            aria-label={translate("coordinator.rostering.nextPeriod")}
            onClick={handleNext}
            className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-cc-soft"
          >
            <ChevronRight size={16} />
          </button>
          <span className="ml-1 min-w-0 text-[15px] font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>{periodLabel}</span>
          {shiftsQuery.isLoading && <Loader2 className="ml-1 h-4 w-4 animate-spin" style={{ color: MUTED }} />}
        </div>

        <div className="flex items-center gap-0.5 rounded-lg p-0.5" style={{ background: SOFT }} role="group" aria-label="Period">
          {(["day", "roster", "fortnight", "month"] as ViewMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => switchView(mode)}
              aria-pressed={viewMode === mode}
              className="h-7 rounded-md px-3 text-[13px] font-medium transition-colors"
              style={viewMode === mode ? { background: "var(--cc-surface)", color: TEXT, boxShadow: "0 1px 2px rgba(0,0,0,0.08)" } : { color: MUTED }}
            >
              {VIEW_LABELS[mode]}
            </button>
          ))}
        </div>

        {viewMode !== "month" && (
          <div className="flex items-center gap-0.5 rounded-lg p-0.5" style={{ background: SOFT }} role="group" aria-label="Lay out the roster">
            {([
              { layout: "time" as BoardLayout, icon: CalendarDays, label: "Calendar", title: "Like Google Calendar: days across, hours down, shifts coloured by worker" },
              { layout: "calendar" as BoardLayout, icon: Columns3, label: "Staff in columns", title: "A column for each person, the hours down the side" },
              { layout: "grid" as BoardLayout, icon: Rows3, label: "Staff in rows", title: viewMode === "day" ? "A row for each person, the hours across the top" : "A row for each person and a box for each day" },
            ]).map(({ layout, icon: Icon, label, title }) => {
              const active = boardLayout === layout;
              return (
                <button
                  key={label}
                  type="button"
                  title={title}
                  aria-label={label}
                  aria-pressed={active}
                  onClick={() => chooseLayout(layout)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors"
                  style={active ? { background: "var(--cc-surface)", color: TEXT, boxShadow: "0 1px 2px rgba(0,0,0,0.08)" } : { color: MUTED }}
                >
                  <Icon size={14} aria-hidden="true" /> <span className="hidden lg:inline">{label}</span>
                </button>
              );
            })}
          </div>
        )}

        {hourBoard && (
          <div className="flex items-center rounded-lg border" style={{ borderColor: BORDER }} role="group" aria-label="Zoom">
            <button
              type="button"
              title="Zoom out"
              aria-label="Zoom out"
              disabled={zoomIndex === 0}
              onClick={() => setCalendarView({ hourPx: ZOOM_STEPS[zoomIndex - 1] })}
              className="flex h-8 w-8 items-center justify-center rounded-l-lg transition-colors hover:bg-cc-soft disabled:opacity-40"
            >
              <ZoomOut size={15} />
            </button>
            <button
              type="button"
              title="Zoom in"
              aria-label="Zoom in"
              disabled={zoomIndex === ZOOM_STEPS.length - 1}
              onClick={() => setCalendarView({ hourPx: ZOOM_STEPS[zoomIndex + 1] })}
              className="flex h-8 w-8 items-center justify-center rounded-r-lg border-l transition-colors hover:bg-cc-soft disabled:opacity-40"
              style={{ borderColor: BORDER }}
            >
              <ZoomIn size={15} />
            </button>
          </div>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFullScreen((v) => !v)}
            title={fullScreen ? "Leave full screen (Esc)" : "Full screen"}
            aria-label={fullScreen ? "Leave full screen" : "Full screen"}
            aria-pressed={fullScreen}
            className="flex h-8 w-8 items-center justify-center rounded-lg border bg-cc-surface transition-colors hover:bg-cc-soft"
            style={{ borderColor: BORDER, color: TEXT }}
          >
            {fullScreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          {viewMode !== "month" && (
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-cc-surface px-3 text-sm font-medium transition-colors hover:bg-cc-soft" style={{ borderColor: BORDER, color: TEXT }}>
                  <SlidersHorizontal size={14} /> View
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 space-y-4 p-4">
                {hourBoard && (<>
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold" style={{ color: TEXT }}>Hours shown</p>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="First hour shown"
                      value={calendarView.startHour}
                      onChange={(e) => setCalendarView({ startHour: Number(e.target.value) })}
                      className="h-8 flex-1 rounded-lg border bg-cc-surface px-2 text-sm"
                      style={{ borderColor: BORDER }}
                    >
                      {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{clock(h * 60)}</option>)}
                    </select>
                    <span className="text-xs" style={{ color: MUTED }}>to</span>
                    <select
                      aria-label="Last hour shown"
                      value={calendarView.endHour}
                      onChange={(e) => setCalendarView({ endHour: Number(e.target.value) })}
                      className="h-8 flex-1 rounded-lg border bg-cc-surface px-2 text-sm"
                      style={{ borderColor: BORDER }}
                    >
                      {Array.from({ length: 24 }, (_, i) => i + 1).filter((h) => h > calendarView.startHour).map((h) => (
                        <option key={h} value={h}>{h === 24 ? "Midnight" : clock(h * 60)}</option>
                      ))}
                    </select>
                  </div>
                  <p className="text-[11px]" style={{ color: MUTED }}>A shift outside these hours still shows: the board stretches to fit it.</p>
                </div>
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold" style={{ color: TEXT }}>{boardCalendarView.orientation === "across" ? "Row height" : "Column width"}</p>
                  <div className="flex gap-0.5 rounded-lg p-0.5" style={{ background: SOFT }} role="group" aria-label="Lane size">
                    {(["narrow", "normal", "wide"] as LaneSize[]).map((size) => (
                      <button
                        key={size}
                        type="button"
                        aria-pressed={calendarView.laneSize === size}
                        onClick={() => setCalendarView({ laneSize: size })}
                        className="h-7 flex-1 rounded-md text-[13px] font-medium"
                        style={calendarView.laneSize === size ? { background: "var(--cc-surface)", color: TEXT, boxShadow: "0 1px 2px rgba(0,0,0,0.08)" } : { color: MUTED }}
                      >
                        {size === "narrow" ? (boardCalendarView.orientation === "across" ? "Short" : "Narrow") : size === "wide" ? (boardCalendarView.orientation === "across" ? "Tall" : "Wide") : "Normal"}
                      </button>
                    ))}
                  </div>
                </div>
                </>)}
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold" style={{ color: TEXT }}>Colours</p>
                  <ul className="grid grid-cols-2 gap-x-3 gap-y-1">
                    {CALENDAR_LEGEND.map((l) => (
                      <li key={l.label} className="flex items-center gap-1.5 text-[12px]" style={{ color: MUTED }}>
                        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: l.color }} aria-hidden="true" /> {l.label}
                      </li>
                    ))}
                  </ul>
                </div>
                {hourBoard && <button
                  type="button"
                  onClick={() => setCalendarView({ ...DEFAULT_CALENDAR_VIEW })}
                  className="text-xs font-semibold underline-offset-4 hover:underline"
                  style={{ color: PLUM }}
                >
                  Reset size and hours
                </button>}
              </PopoverContent>
            </Popover>
          )}

          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-cc-surface px-3 text-sm font-medium transition-colors hover:bg-cc-soft" style={{ borderColor: BORDER, color: TEXT }}>
                <ListFilter size={14} /> Filter
                {activeFilterCount > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white" style={{ background: "var(--cc-cta)" }}>{activeFilterCount}</span>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-3 p-4">
              <label className="block space-y-1">
                <span className="text-xs font-semibold" style={{ color: TEXT }}>Find someone on the board</span>
                <input
                  type="search"
                  value={peopleQuery}
                  onChange={(e) => setPeopleQuery(e.target.value)}
                  placeholder="Name, staff ID or suburb"
                  className="h-9 w-full rounded-lg border bg-cc-surface px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-cc-plum"
                  style={{ borderColor: BORDER }}
                />
              </label>
              <div className="space-y-1">
                <span className="text-xs font-semibold" style={{ color: TEXT }}>One worker's shifts</span>
                <div className="[&_button[role=combobox]]:h-9 [&_button[role=combobox]]:rounded-lg [&_button[role=combobox]]:px-3">
                    <SearchableSelect
                      value={workerFilter}
                      onValueChange={setWorkerFilter}
                      placeholder={translate("coordinator.rostering.allWorkers")}
                      searchPlaceholder="Name, staff ID or suburb"
                      emptyText={translate("common.noResults")}
                      options={[
                        { value: "all", label: translate("coordinator.rostering.allWorkers"), keywords: "all everyone" },
                        ...workersByName.map((w) => ({ value: w.id, label: w.full_name, keywords: workerSearchText(w) })),
                      ]}
                      renderTrigger={(selected) => {
                        const w = workers.find((x) => x.id === selected?.value);
                        const detail = w ? detailIfShared(w, sharedWorkerNames) : null;
                        return selected ? (detail ? `${selected.label} · ${detail}` : selected.label) : translate("coordinator.rostering.allWorkers");
                      }}
                      renderOption={(option) => {
                        const w = workers.find((x) => x.id === option.value);
                        const detail = w ? workerDetail(w) : null;
                        return (
                          <span className="min-w-0">
                            <span className="block truncate">{option.label}</span>
                            {detail && <span className="block truncate text-[11px] text-cc-muted">{detail}</span>}
                          </span>
                        );
                      }}
                    />
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-xs font-semibold" style={{ color: TEXT }}>Status</span>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="h-9 w-full rounded-lg bg-cc-surface px-3 text-sm" style={{ borderColor: BORDER }}>
                    <SelectValue placeholder={translate("coordinator.rostering.allStatuses")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{translate("coordinator.rostering.allStatuses")}</SelectItem>
                    <SelectItem value="scheduled">{translate("coordinator.rostering.status.scheduled")}</SelectItem>
                    <SelectItem value="in_progress">{translate("coordinator.rostering.status.active")}</SelectItem>
                    <SelectItem value="completed">{translate("coordinator.rostering.status.completed")}</SelectItem>
                    <SelectItem value="cancelled">{translate("coordinator.rostering.status.cancelled")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {workers.length > BIG_TEAM && (
                <div className="space-y-1">
                  <span className="text-xs font-semibold" style={{ color: TEXT }}>On the board</span>
                  <div className="flex gap-0.5 rounded-lg p-0.5" style={{ background: SOFT }} role="group" aria-label="Who's on the board">
                    {([false, true] as const).map((everyone) => (
                      <button
                        key={String(everyone)}
                        type="button"
                        aria-pressed={showEveryone === everyone}
                        onClick={() => setShowEveryone(everyone)}
                        className="h-7 flex-1 rounded-md text-[13px] font-medium"
                        style={showEveryone === everyone ? { background: "var(--cc-surface)", color: TEXT, boxShadow: "0 1px 2px rgba(0,0,0,0.08)" } : { color: MUTED }}
                      >
                        {everyone ? `Everyone (${workers.length})` : "Rostered only"}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => { setPeopleQuery(""); setWorkerFilter("all"); setStatusFilter("all"); }}
                  className="text-xs font-semibold underline-offset-4 hover:underline"
                  style={{ color: PLUM }}
                >
                  Clear filters
                </button>
              )}
            </PopoverContent>
          </Popover>

          <button
            type="button"
            onClick={() => setOpenListOpen(true)}
            aria-label={`Open shifts, ${openShifts.length} without a worker`}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-cc-surface px-3 text-sm font-medium transition-colors hover:bg-cc-soft"
            style={{ borderColor: BORDER, color: TEXT }}
          >
            <CalendarPlus size={14} /> Open shifts
            {openShifts.length > 0 && (
              <span
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold"
                style={{ background: "var(--cc-status-danger-bg)", color: "var(--cc-danger-text)" }}
              >
                {openShifts.length}
              </span>
            )}
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={leaveClashCount > 0 ? `More roster tools, ${leaveClashCount} leave clashes` : "More roster tools"}
                title="More roster tools"
                className="relative flex h-8 w-8 items-center justify-center rounded-lg border bg-cc-surface transition-colors hover:bg-cc-soft"
                style={{ borderColor: BORDER, color: TEXT }}
              >
                <MoreHorizontal size={16} />
                {leaveClashCount > 0 && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full" style={{ background: "var(--cc-danger-text)" }} aria-hidden="true" />}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {leaveClashCount > 0 && (
                <DropdownMenuItem onSelect={() => setLeaveOpen(true)} className="gap-2">
                  <CalendarOff size={14} /> Leave clashes
                  <span className="ml-auto text-xs font-bold" style={{ color: "var(--cc-danger-text)" }}>{leaveClashCount}</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setTeamPanelOpen(true)} className="gap-2">
                <Users2 size={14} /> {translate("coordinator.rostering.team")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSeriesOpen(true)} className="gap-2">
                <Repeat size={14} /> Regular schedules
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            type="button"
            onClick={() => setAssignOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-sm font-semibold text-white transition hover:opacity-90"
            style={{ background: "var(--cc-cta)" }}
          >
            <Plus size={15} /> {translate("coordinator.rostering.createShift")}
          </button>
        </div>
      </div>

      {rosterError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          <AlertCircle size={15} className="shrink-0" />
          {translate("coordinator.rostering.loadError")}
          <Button variant="outline" size="sm" onClick={() => { void shiftsQuery.refetch(); void workersQuery.refetch(); }}>{translate("common.retry")}</Button>
        </div>
      )}

      {rosterLoading && !rosterError && <div role="status" className="flex min-h-48 items-center justify-center gap-2 rounded-xl border border-cc-border bg-cc-surface text-sm text-muted-foreground"><Loader2 size={18} className="animate-spin" />{translate("common.loading")}</div>}

      {!rosterLoading && !rosterError && viewMode === "month" && (
        <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
          <MonthGrid month={currentMonth} shifts={shifts} selectedDay={selectedDay} onSelectDay={setSelectedDay} />
          <DayPanel day={selectedDay} shifts={shifts} workers={workers} onAssign={() => setAssignOpen(true)} />
        </div>
      )}

      {!rosterLoading && !rosterError && viewMode !== "month" && (
        <div className={timeGrid ? "grid items-start gap-4 lg:grid-cols-[232px_minmax(0,1fr)]" : "contents"}>
        {timeGrid && (
          <div className="hidden lg:block">
            <RosterSidebar
              selected={viewMode === "day" ? selectedDay : weekStart}
              onPick={jumpTo}
              workers={workers}
              hiddenWorkers={hiddenWorkers}
              onToggleWorker={(id) => {
                const next = new Set(hiddenWorkers);
                if (next.has(id)) next.delete(id); else next.add(id);
                setHiddenWorkers(next);
              }}
              onShowOnly={(id) => setHiddenWorkers(id ? new Set(workers.map((w) => w.id).filter((w) => w !== id)) : new Set())}
              showOpen={showOpenShifts}
              onToggleOpen={() => setShowOpenShifts(!showOpenShifts)}
              openCount={openShifts.length}
            />
          </div>
        )}
        <RosterBoard
          view={viewMode === "fortnight" ? "fortnight" : viewMode === "day" ? "day" : "week"}
          layout={boardLayout}
          dayKey={selectedDayKey}
          onOpenDay={openDay}
          onCreateAt={(worker, date, time, endTime) => {
            setAssignTarget({ worker, date, time, endTime });
            setAssignOpen(true);
          }}
          newShiftId={newShiftId}
          weekStart={weekStart}
          shifts={shifts}
          workers={boardWorkers}
          availMap={availMap}
          loadingAvail={loadingAvail}
          onCellClick={(worker, date) => {
            setAssignTarget({ worker, date });
            setAssignOpen(true);
          }}
          onOpenShiftCreate={(date) => {
            setAssignTarget({ worker: null, date });
            setAssignOpen(true);
          }}
          onRefresh={() => shiftsQuery.refetch?.()}
          onChangeSeries={changeSeriesFrom}
          calendarView={boardCalendarView}
          hideLegend
          peopleQuery={peopleQuery}
          showEveryone={showEveryone}
          onShowEveryoneReset={() => { setPeopleQuery(""); setShowEveryone(true); }}
          hiddenWorkers={hiddenWorkers}
          showOpenShifts={showOpenShifts}
        />
        </div>
      )}
      </div>

      {/* -- Team availability & skills side panel --------------------------- */}
      <SidePanel
        open={teamPanelOpen}
        onOpenChange={(open) => { setTeamPanelOpen(open); if (!open) { setAvailWorker(null); setAvailSearch(""); } }}
        icon={CalendarDays}
        title={translate("coordinator.rostering.workerAvailability")}
        description={translate("coordinator.rostering.teamPanelDesc")}
      >
          <div>
            {availWorker ? (
              <div className="space-y-3">
                <button
                  onClick={() => setAvailWorker(null)}
                  className="inline-flex items-center gap-1.5 text-[12px] font-bold"
                  style={{ color: PLUM }}
                >
                  <ChevronLeft size={14} /> {translate("coordinator.rostering.allWorkers")}
                </button>
                <WorkerAvailabilityPanel worker={availWorker} onClose={() => setAvailWorker(null)} />
              </div>
            ) : (
              <div className="space-y-3">
                <input
                  type="search"
                  value={availSearch}
                  onChange={(e) => setAvailSearch(e.target.value)}
                  placeholder="Find by name, staff ID or suburb"
                  aria-label="Find a worker"
                  className="h-10 md:h-8 w-full rounded-xl border bg-cc-surface px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-cc-plum"
                  style={{ borderColor: BORDER }}
                />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {workersByName.filter((w) => matchesPerson(availSearch, [workerSearchText(w)])).map((w) => (
                  <button
                    key={w.id}
                    onClick={() => setAvailWorker(w)}
                    className="flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors hover:bg-[#ECECEC]"
                    style={{ borderColor: BORDER, background: "var(--cc-bg)" }}
                  >
                    <div
                      className="h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-[10px] font-black text-white"
                      style={{ background: "var(--cc-cta)" }}
                    >
                      {w.full_name.split(" ").map((p: string) => p[0]).join("").slice(0, 2)}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-bold" style={{ color: TEXT }}>{w.full_name}</p>
                      <p className="truncate text-[11px]" style={{ color: MUTED }}>
                        {workerDetail(w) ?? (
                          <span className="inline-flex items-center gap-1"><Settings2 size={10} /> {translate("common.settings")}</span>
                        )}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
                {availSearch.trim() && !workersByName.some((w) => matchesPerson(availSearch, [workerSearchText(w)])) && (
                  <p className="py-6 text-center text-sm" style={{ color: MUTED }}>{translate("common.noResults")}</p>
                )}
              </div>
            )}
          </div>
      </SidePanel>

      <ShiftAssignmentModal
        onAssigned={setNewShiftId}
        open={assignOpen}
        onOpenChange={(open) => { setAssignOpen(open); if (!open) setAssignTarget(null); }}
        worker={assignTarget ? null : assignWorker}
        initialWorkerId={assignTarget?.worker?.id}
        workers={workers}
        initialDate={assignTarget?.date}
        initialTime={assignTarget?.time}
        initialEndTime={assignTarget?.endTime}
      />

      {/* -- Every open shift, across weeks ---------------------------------- */}
      <OpenShiftsPanel
        open={openListOpen}
        onOpenChange={setOpenListOpen}
        shifts={openShifts}
        loading={openShiftsQuery.isLoading}
        onShowOnRoster={showShiftOnRoster}
        onFindWorker={(shift) => { setOpenListOpen(false); setFindWorkerFor(shift); }}
        onAddOpenShift={() => {
          setOpenListOpen(false);
          setAssignTarget({ worker: null, date: appTodayKey() });
          setAssignOpen(true);
        }}
      />
      <UnassignedShiftPanel
        shift={findWorkerFor}
        open={!!findWorkerFor}
        onOpenChange={(open) => { if (!open) setFindWorkerFor(null); }}
        workers={workers}
        onAssigned={() => { shiftsQuery.refetch?.(); openShiftsQuery.refetch?.(); }}
        onChangeSeries={(shift) => { setFindWorkerFor(null); changeSeriesFrom(shift); }}
      />

      {/* -- Shifts rostered to someone on leave ---------------------------- */}
      <LeaveCoverPanel
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        workers={workers}
        onFindCover={(shift) => { setLeaveOpen(false); setFindWorkerFor(shift); }}
      />

      {/* -- Regular schedules, and the form for a new one ------------------ */}
      <RegularSchedulesPanel
        open={seriesOpen}
        onOpenChange={(open) => { setSeriesOpen(open); if (!open) setSeriesFocus(null); }}
        workers={workers}
        focus={seriesFocus}
        onNew={() => setBulkOpen(true)}
      />
      <BulkShiftModal
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        participants={participantList}
        workers={workers}
      />
      </>
      )}
      </div>
      </div>
    </div>
  );
}
