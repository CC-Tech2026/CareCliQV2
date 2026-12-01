/**
 * Small shared pieces for the practice coordinator's pages, so the five pages
 * read as one product: a panel with a header row, status chips, initials
 * avatars, filter chips and empty states. Colours come from the CareCliQ
 * tokens; semantic tones (amber, green, red) only where they mean something.
 */
import type { LucideIcon } from "lucide-react";
import { Link } from "wouter";

export type Tone = "neutral" | "amber" | "red" | "green" | "sky" | "purple";

const TONES: Record<Tone, { bg: string; fg: string }> = {
  neutral: { bg: "var(--cc-soft)", fg: "var(--cc-text)" },
  amber: { bg: "var(--cc-amber-tint, #FFFBEB)", fg: "var(--cc-amber, #B45309)" },
  red: { bg: "var(--cc-status-danger-bg, #FDEEF2)", fg: "var(--cc-status-danger, #9F1239)" },
  green: { bg: "var(--cc-status-success-bg, #ECF7EF)", fg: "var(--cc-status-success, #166534)" },
  sky: { bg: "var(--cc-sky-tint, #F0F9FF)", fg: "var(--cc-sky, #0369A1)" },
  purple: { bg: "var(--cc-brand-purple-soft)", fg: "var(--cc-brand-purple)" },
};

export function Chip({ tone = "neutral", children, className = "" }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  const t = TONES[tone];
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${className}`}
      style={{ background: t.bg, color: t.fg }}
    >
      {children}
    </span>
  );
}

export function toneColor(tone: Tone) {
  return TONES[tone].fg;
}

/** A white panel with a title row: count, optional link or action. */
export function Panel({
  title,
  count,
  link,
  action,
  children,
  className = "",
}: {
  title: string;
  count?: number;
  link?: { href: string; label: string };
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 overflow-hidden rounded-2xl border ${className}`} style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: "var(--cc-border)" }}>
        <h2 className="flex items-center gap-2 text-[14px] font-black" style={{ fontFamily: "var(--app-font-display)" }}>
          {title}
          {count !== undefined && count > 0 && <Chip>{count}</Chip>}
        </h2>
        {link ? (
          <Link href={link.href} className="text-[12px] font-semibold hover:underline" style={{ color: "var(--cc-plum)" }}>
            {link.label}
          </Link>
        ) : (
          action
        )}
      </div>
      {children}
    </section>
  );
}

/** Rows inside a panel. */
export function Rows({ children }: { children: React.ReactNode }) {
  return <ul className="divide-y divide-[var(--cc-border)]">{children}</ul>;
}

export function initialsOf(name?: string | null) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

/** Initials in a soft circle. Hue picked from the name, so the same person
 *  always gets the same colour and two people side by side differ. */
const AVATAR_HUES = [
  { bg: "var(--cc-brand-purple-soft)", fg: "var(--cc-brand-purple)" },
  { bg: "var(--cc-sky-tint, #F0F9FF)", fg: "var(--cc-sky, #0369A1)" },
  { bg: "var(--cc-amber-tint, #FFFBEB)", fg: "var(--cc-amber, #B45309)" },
  { bg: "var(--cc-status-success-bg, #ECF7EF)", fg: "var(--cc-status-success, #166534)" },
  { bg: "var(--cc-plum-soft, #FDEEF4)", fg: "var(--cc-plum)" },
];

export function Avatar({ name, size = 32 }: { name?: string | null; size?: number }) {
  const key = (name ?? "").split("").reduce((n, c) => n + c.charCodeAt(0), 0);
  const hue = AVATAR_HUES[key % AVATAR_HUES.length];
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-bold"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: hue.bg, color: hue.fg }}
    >
      {initialsOf(name)}
    </span>
  );
}

/** One-choice filter row ("All", "Needs a worker", ...). */
export function FilterChips<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold transition-colors ${on ? "" : "hover:bg-[var(--cc-soft)]"}`}
            style={{
              borderColor: on ? "transparent" : "var(--cc-border)",
              background: on ? "var(--cc-brand-purple-soft)" : "var(--cc-surface)",
              color: on ? "var(--cc-brand-purple)" : "var(--cc-text)",
            }}
          >
            {o.label}
            {o.count !== undefined && (
              <span className="tabular-nums" style={{ color: on ? "var(--cc-brand-purple)" : "var(--cc-muted)" }}>
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Empty state inside a panel or page: an icon in a soft circle, one line
 *  saying what's here, one saying what will appear or what to do. */
export function Empty({
  icon: Icon,
  title,
  text,
  action,
  compact = false,
}: {
  icon?: LucideIcon;
  title: string;
  text?: string;
  action?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center text-center ${compact ? "px-4 py-5" : "px-6 py-10"}`}>
      {Icon && (
        <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full" style={{ background: "var(--cc-soft)", color: "var(--cc-muted)" }}>
          <Icon size={18} aria-hidden />
        </span>
      )}
      <p className="text-[13px] font-semibold" style={{ color: "var(--cc-text)" }}>{title}</p>
      {text && <p className="mt-0.5 max-w-sm text-[12.5px]" style={{ color: "var(--cc-muted)" }}>{text}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Loading({ text = "Loading" }: { text?: string }) {
  return (
    <p className="px-4 py-5 text-[13px]" style={{ color: "var(--cc-muted)" }} role="status">
      {text}…
    </p>
  );
}

/** Days from today (yyyy-mm-dd keys, office zone) to a date. Negative is past. */
export function daysUntil(dateKey: string | null | undefined, todayKey: string): number | null {
  if (!dateKey) return null;
  const a = Date.parse(`${dateKey.slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${todayKey}T12:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((a - b) / 86_400_000);
}
