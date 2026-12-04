import { useState, type ComponentType, type CSSProperties } from "react";
import { Search } from "lucide-react";

type NavigationItem<T extends string> = {
  id: T;
  label: string;
  description?: string;
  icon: ComponentType<{ className?: string; style?: CSSProperties }>;
};
export function resolveSettingsSection<T extends string>(search: string, allowed: readonly T[], fallback: T): T {
  const params = new URLSearchParams(search);
  const requested = params.get("section") || (params.has("billing") ? "billing" : fallback);
  return allowed.includes(requested as T) ? requested as T : fallback;
}

const GROUPS = [
  { title: "My account", ids: ["account", "security", "privacy", "accessibility"] },
  { title: "Practice setup", ids: ["provider", "branches", "services", "branding", "delegatedAccess"] },
  { title: "Plan & integrations", ids: ["billing", "integrations"] },
  { title: "Work preferences", ids: ["defaults", "compliance", "notifications"] },
  { title: "Help & feedback", ids: ["bugReport", "improvementFeedback"] },
];
export function SettingsNavigation<T extends string>({
  items,
  active,
  onChange,
}: {
  items: NavigationItem<T>[];
  active: T;
  onChange: (id: T) => void;
}) {
  const [search, setSearch] = useState("");
  const groups = GROUPS.map((group) => ({
    ...group,
    items: items.filter((item) => group.ids.includes(item.id)),
  })).filter((group) => group.items.length);
  return (
    <nav
      aria-label="Settings sections"
      className="w-full min-w-0 space-y-4 lg:sticky lg:top-4 lg:w-60 lg:shrink-0 lg:self-start"
    >
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-cc-muted" />
          <input
            aria-label="Find a setting"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find a setting"
            className="h-10 md:h-8 w-full rounded-lg border border-cc-border bg-cc-surface pl-9 pr-3 text-sm text-cc-text transition focus-visible:border-[var(--cc-brand-purple)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cc-brand-purple-ring)]"
          />
        </div>
      <div
        className="rounded-xl border border-cc-border p-3 lg:hidden"
        style={{ background: "var(--cc-surface)" }}
      >
        <label
          htmlFor="settings-section-picker"
          className="mb-1.5 block text-xs font-medium text-cc-muted"
        >
          Settings section
        </label>
        <select
          id="settings-section-picker"
          value={active}
          onChange={(e) => onChange(e.target.value as T)}
          className="h-11 md:h-9 w-full min-w-0 rounded-lg border border-cc-border bg-transparent px-3 text-sm font-medium text-cc-text"
        >
          {groups.map((group) => (
            <optgroup key={group.title} label={group.title}>
              {group.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <div
        className={(search.trim() ? "block " : "hidden lg:block ") + "max-h-[calc(100dvh-180px)] space-y-5 overflow-y-auto"}
      >
        {groups.map((group) => {
          const visible = group.items.filter((item) =>
            (item.label + " " + (item.description ?? "")).toLowerCase().includes(search.trim().toLowerCase()),
          );
          if (!visible.length) return null;
          return (
            <div key={group.title}>
              <p className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-cc-muted">
                {group.title}
              </p>
              <div className="space-y-0.5">
                {visible.map(({ id, label, description, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-current={active === id ? "page" : undefined}
                    onClick={() => onChange(id)}
                    className={"group relative flex min-h-10 md:min-h-8 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--cc-brand-purple)] " + (active === id ? "font-semibold" : "font-medium hover:bg-cc-soft")}
                    style={{
                      // CareCliQ Purple marks where you are, as in the app's sidebar.
                      background: active === id ? "var(--cc-brand-purple-soft)" : undefined,
                      color: active === id ? "var(--cc-brand-purple)" : "var(--cc-text)",
                    }}
                  >
                    {active === id && (
                      <span aria-hidden className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full" style={{ background: "var(--cc-brand-purple)" }} />
                    )}
                    <Icon className="h-4 w-4 shrink-0" style={{ color: active === id ? "var(--cc-brand-purple)" : "var(--cc-muted)" }} />
                    <span className="min-w-0 break-words"><span className="block">{label}</span>{description && search.trim() && <span className="mt-0.5 block text-xs font-normal leading-relaxed text-cc-muted">{description}</span>}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        {!items.some((item) =>
          (item.label + " " + (item.description ?? "")).toLowerCase().includes(search.trim().toLowerCase()),
        ) && (
          <div className="px-3 text-sm text-cc-muted" role="status">
            No matching sections.
            <button
              type="button"
              onClick={() => setSearch("")}
              className="mt-2 block min-h-11 md:min-h-9 font-medium text-cc-plum"
            >
              Clear search
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}
