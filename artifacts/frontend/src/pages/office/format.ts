/** Date and time formatting for the office pages, in the user's office zone. */

export function fmtDate(value?: string | null, tz?: string) {
  if (!value) return "N/A";
  const d = value.length <= 10 ? new Date(`${value}T12:00:00`) : new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: value.length <= 10 ? undefined : tz });
}

export function fmtTime(value?: string | null, tz?: string) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: tz });
}

export function fmtDay(value: string, tz?: string) {
  const d = new Date(value);
  return d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", timeZone: tz });
}

/** yyyy-mm-dd of a timestamp in the given zone. */
export function dayKey(value: string, tz?: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz }).format(new Date(value));
  return parts;
}

export function todayKey(tz?: string) {
  return dayKey(new Date().toISOString(), tz);
}

export function addDays(key: string, days: number) {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week holding `key`. */
export function weekStart(key: string) {
  const d = new Date(`${key}T12:00:00Z`);
  const shift = (d.getUTCDay() + 6) % 7;
  return addDays(key, -shift);
}

/** "2026-12-03" + "09:30" as an ISO string, read as local time in the browser. */
export function localIso(day: string, time: string) {
  return new Date(`${day}T${time}:00`).toISOString();
}

export function inputTime(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function inputDay(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function dueWhen(days: number) {
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} overdue`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

export const PLAN_MANAGEMENT_LABEL: Record<string, string> = {
  ndia_managed: "NDIA managed",
  agency_managed: "NDIA managed",
  plan_managed: "Plan managed",
  self_managed: "Self managed",
};

/** Plan management in words; the database holds both "self-managed" and "self_managed". */
export function planLabel(value?: string | null) {
  if (!value) return null;
  const key = value.trim().toLowerCase().replace(/[-\s]+/g, "_");
  return PLAN_MANAGEMENT_LABEL[key] ?? value.replace(/[_-]+/g, " ");
}
