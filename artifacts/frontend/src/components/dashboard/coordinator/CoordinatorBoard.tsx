/**
 * "Needs attention" for the coordinator: a board with one column per kind of
 * work (shift notes, credentials, incidents, workers), or the same items as a
 * ranked list. One toolbar row: view switch, search, urgent-only filter.
 */
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowUpRight, CalendarDays, CheckCircle2, Columns3, Flag, List, Search } from "lucide-react";
import type { CoordinatorDashboard } from "@/services/dashboardService";
import {
  ActionQueue,
  GROUPS,
  MiniMeter,
  UrgentTag,
  initials,
  shortDate,
  useCoordinatorActions,
  type ActionItem,
} from "./ActionQueue";

const PER_COLUMN = 4;

function BoardCard({ item }: { item: ActionItem }) {
  return (
    <Link
      href={item.actionUrl}
      className="group block rounded-xl border border-cc-border bg-cc-surface p-3.5 transition-colors hover:border-cc-muted/40"
    >
      <div className="flex items-center gap-2">
        <span className="max-w-[70%] truncate rounded-md bg-cc-soft px-1.5 py-0.5 text-[11px] font-medium text-cc-muted">
          {item.tag}
        </span>
        {item.severity === "critical" && <UrgentTag />}
      </div>

      <p className="mt-2 line-clamp-1 text-sm font-semibold text-cc-text">{item.title}</p>
      <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-cc-muted">{item.detail}</p>

      {item.meter && (
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="text-cc-muted">{item.meter.label}</span>
            {item.group !== "credentials" && (
              <span className="font-semibold tabular-nums text-cc-text">{item.meter.pct}%</span>
            )}
          </div>
          <MiniMeter pct={item.meter.pct} band={item.meter.band} />
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-cc-border pt-2.5">
        <span className="flex min-w-0 items-center gap-1.5">
          {item.person ? (
            <>
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-cc-text text-[10px] font-semibold text-cc-surface">
                {initials(item.person)}
              </span>
              {item.person !== item.title && <span className="truncate text-xs text-cc-muted">{item.person}</span>}
            </>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {item.date && shortDate(item.date) && (
            <span className="inline-flex items-center gap-1 rounded-md border border-cc-border px-1.5 py-0.5 text-[11px] font-medium text-cc-muted">
              <CalendarDays size={11} />
              {shortDate(item.date)}
            </span>
          )}
          <span className="text-xs font-semibold text-cc-text opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            {item.actionLabel}
          </span>
        </span>
      </div>
    </Link>
  );
}

function BoardColumn({ group, items }: { group: (typeof GROUPS)[number]; items: ActionItem[] }) {
  const urgent = items.some((i) => i.severity === "critical");
  const extra = items.length - PER_COLUMN;
  return (
    <section className="flex w-[290px] shrink-0 snap-start flex-col rounded-2xl bg-cc-soft/70 p-2 xl:w-auto" aria-label={group.label}>
      <header className="flex items-center justify-between px-1.5 pb-2 pt-1">
        <span className="flex items-center gap-2">
          <span
            aria-hidden
            className="h-2 w-2 rounded-full"
            style={{ background: items.length === 0 ? "var(--viz-good)" : urgent ? "var(--viz-critical)" : "var(--cc-text)" }}
          />
          <h3 className="text-[13px] font-semibold text-cc-text">{group.label}</h3>
          <span className="rounded-md bg-cc-surface px-1.5 text-[11px] font-semibold tabular-nums text-cc-muted">{items.length}</span>
        </span>
        <Link href={group.href} aria-label={`Open ${group.label}`} className="rounded-md p-1 text-cc-muted hover:bg-cc-surface hover:text-cc-text">
          <ArrowUpRight size={14} />
        </Link>
      </header>

      <div className="flex flex-col gap-2">
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-cc-border px-3 py-5 text-center">
            <CheckCircle2 size={16} style={{ color: "var(--viz-good)" }} />
            <p className="mt-1.5 text-xs text-cc-muted">Nothing waiting</p>
          </div>
        ) : (
          items.slice(0, PER_COLUMN).map((item) => <BoardCard key={item.id} item={item} />)
        )}
        {extra > 0 && (
          <Link
            href={group.href}
            className="rounded-xl border border-dashed border-cc-border py-2 text-center text-xs font-medium text-cc-muted hover:bg-cc-surface hover:text-cc-text"
          >
            {extra} more
          </Link>
        )}
      </div>
    </section>
  );
}

export function CoordinatorBoard({ data }: { data: CoordinatorDashboard }) {
  const items = useCoordinatorActions(data);
  const [view, setView] = useState<"board" | "list">("board");
  const [query, setQuery] = useState("");
  const [urgentOnly, setUrgentOnly] = useState(false);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => {
      if (urgentOnly && i.severity !== "critical") return false;
      if (!q) return true;
      return [i.title, i.detail, i.tag, i.person].some((v) => v?.toLowerCase().includes(q));
    });
  }, [items, query, urgentOnly]);

  const urgentCount = items.filter((i) => i.severity === "critical").length;

  return (
    <section aria-labelledby="needs-attention" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="needs-attention" className="mr-2 text-base font-semibold text-cc-text" style={{ fontFamily: "var(--app-font-display)" }}>
          Needs attention
          <span className="ml-2 text-sm font-normal text-cc-muted">{items.length}</span>
        </h2>

        <div role="tablist" aria-label="View" className="inline-flex rounded-lg border border-cc-border bg-cc-surface p-0.5">
          {([
            { id: "board", label: "Board", icon: Columns3 },
            { id: "list", label: "List", icon: List },
          ] as const).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
                view === id ? "bg-cc-soft text-cc-text" : "text-cc-muted hover:text-cc-text"
              }`}
            >
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>

        <label className="relative ml-auto min-w-[180px] flex-1 sm:max-w-[260px] sm:flex-none">
          <span className="sr-only">Search items</span>
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-cc-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people or items"
            className="h-11 w-full rounded-lg border border-cc-border bg-cc-surface pl-8 pr-3 text-sm text-cc-text placeholder:text-cc-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-cc-plum/40 md:h-8 md:text-xs"
          />
        </label>

        <button
          type="button"
          aria-pressed={urgentOnly}
          onClick={() => setUrgentOnly((v) => !v)}
          disabled={urgentCount === 0 && !urgentOnly}
          className={`inline-flex h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:opacity-50 md:h-8 ${
            urgentOnly ? "border-cc-text bg-cc-text text-cc-surface" : "border-cc-border bg-cc-surface text-cc-text hover:bg-cc-soft/60"
          }`}
        >
          <Flag size={12} /> Urgent only
          <span className="tabular-nums opacity-70">{urgentCount}</span>
        </button>
      </div>

      {items.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-cc-border bg-cc-surface px-4 py-4">
          <CheckCircle2 size={18} style={{ color: "var(--viz-good)" }} />
          <p className="text-sm text-cc-text">
            All clear. No flagged notes, expiring credentials, open incidents or workers needing support.
          </p>
        </div>
      ) : view === "board" ? (
        <div className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-1 xl:grid xl:grid-cols-4 xl:overflow-visible">
          {GROUPS.map((g) => (
            <BoardColumn key={g.id} group={g} items={shown.filter((i) => i.group === g.id)} />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-cc-border bg-cc-surface px-4 py-6 text-center text-sm text-cc-muted">
          Nothing matches that search.
        </p>
      ) : (
        <ActionQueue items={shown} />
      )}
    </section>
  );
}
