/**
 * Shell for the practice coordinator (role practice_admin). It looks like the
 * rest of CareCliQ (HubLayout: purple accent line, the CareCliQ mark or the
 * organisation's own logo, organisation name, purple "you are here" pills,
 * Day/Night switch, account menu), but is its own component on purpose: the
 * staff shells load incident counts, Quill, search across people and
 * calendars, none of which this role may reach. Everything it calls is on
 * the practice coordinator's allowed list in core/security.py.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Bell, CalendarClock, CalendarDays, ChevronDown, Inbox, LogOut, Moon, Sun, UserPlus, UserRound, Users } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import { RoleSwitchList } from "@/components/layout/RoleSwitcher";
import { SectionInfo } from "@/components/ui/section-info";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { apiFetch } from "@/lib/api-fetch";
import { getAppointmentsSetup, listInbox } from "@/services/officeService";
import { getOrganizationBranding, type OrganizationBranding } from "@/services/organizationBrandingService";

const NAV = [
  { href: "/office", label: "Today", icon: Sun },
  { href: "/office/appointments", label: "Appointments", icon: CalendarClock },
  { href: "/office/roster", label: "Roster", icon: CalendarDays },
  { href: "/office/participants", label: "Participants", icon: UserRound },
  { href: "/office/onboarding", label: "Onboarding", icon: UserPlus },
  { href: "/office/team", label: "Team", icon: Users },
  { href: "/office/inbox", label: "Inbox", icon: Inbox },
] as const;

/** Whether the practice has support workers on shifts. True until the
 *  director turns it off, so nothing disappears while it loads. */
export function useUsesSupportWorkers(enabled = true) {
  const setup = useOrgQuery(["appointments", "setup"], { queryFn: getAppointmentsSetup, enabled, staleTime: 5 * 60_000 });
  return setup.data?.uses_support_workers !== false;
}

const DEFAULT_ROLE_NAME = "Practice coordinator";

export function useInboxUnread() {
  const inbox = useOrgQuery(["office", "inbox"], { queryFn: listInbox, staleTime: 30_000, refetchInterval: 60_000 });
  return (inbox.data ?? []).filter((n) => !n.read_at && !n.is_read).length;
}

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

function isActive(location: string, href: string) {
  return href === "/office" ? location === "/office" : location.startsWith(href);
}

/** The organisation's name and branding, for the header. */
function useOrganisation(enabled: boolean) {
  const org = useOrgQuery(["office", "org-name"], {
    queryFn: async () => {
      const res = await apiFetch("/api/hub/org");
      return res.ok ? ((await res.json()) as { organization_name?: string | null }) : { organization_name: null };
    },
    enabled,
    staleTime: 10 * 60_000,
  });
  const branding = useOrgQuery<OrganizationBranding | null>(["office", "branding"], {
    queryFn: () => getOrganizationBranding().catch(() => null),
    enabled,
    staleTime: 10 * 60_000,
  });
  return {
    name: branding.data?.display_name || org.data?.organization_name || null,
    logoUrl: branding.data?.logo_url || null,
    loaded: !enabled || !branding.isLoading,
  };
}

export function OfficeLayout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const [location] = useLocation();
  const { setThemeMode } = useAccessibility();
  const enabled = user?.practice_admin_enabled === true;
  const unread = useInboxUnread();
  const roleName = user?.role_label || DEFAULT_ROLE_NAME;
  const displayName = user?.full_name || user?.email || "You";
  const org = useOrganisation(enabled);
  const usesSupportWorkers = useUsesSupportWorkers(enabled);
  const [logoFailed, setLogoFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  // The <html> "dark" class is what paints the page, so the switch follows
  // it (also catches a change made in Settings), as HubLayout does.
  const [isDark, setIsDark] = useState(() => typeof document !== "undefined" && document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const navLinks = (compact: boolean) =>
    NAV.filter((item) => item.href !== "/office/roster" || usesSupportWorkers).map(({ href, label, icon: Icon }) => {
      const active = isActive(location, href);
      return (
        <Link
          key={href}
          href={href}
          aria-current={active ? "page" : undefined}
          className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full font-semibold transition-colors ${
            compact ? "min-h-9 px-3 text-[13px]" : "min-h-8 px-3.5 text-sm"
          } ${active ? "" : "hover:bg-[var(--cc-soft)] hover:text-[var(--cc-text)]"}`}
          style={{
            background: active ? "var(--cc-brand-purple-soft)" : undefined,
            color: active ? "var(--cc-brand-purple)" : "var(--cc-muted)",
          }}
        >
          <Icon size={15} strokeWidth={active ? 2.2 : 1.8} aria-hidden />
          {label}
          {href === "/office/inbox" && unread > 0 && (
            <span
              className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold tabular-nums"
              style={{ background: "var(--cc-plum)", color: "#fff" }}
            >
              {unread}
            </span>
          )}
        </Link>
      );
    });

  return (
    <div className="min-h-screen font-sans antialiased" style={{ background: "var(--cc-bg)", color: "var(--cc-text)" }}>
      <a href="#office-main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-cc-surface focus:p-3">
        Skip to page content
      </a>
      <header className="sticky top-0 z-40 border-b border-[var(--cc-border)] bg-[var(--cc-surface)]">
        {/* The CareCliQ Purple line every signed-in shell carries. */}
        <div className="h-[3px] w-full" style={{ background: "#7C3AED" }} />
        <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between gap-3 px-phi-4 sm:px-phi-5 md:h-14">
          <Link
            href="/office"
            aria-label={`${org.name ?? "CareCliQ"}: Today`}
            className="flex min-w-0 shrink-0 items-center gap-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--cc-plum)]"
          >
            {!org.loaded ? (
              <div className="h-9 w-9 shrink-0 rounded-lg" style={{ background: "var(--cc-soft)" }} />
            ) : org.logoUrl && !logoFailed ? (
              <img
                src={org.logoUrl}
                alt={org.name ?? ""}
                onError={() => setLogoFailed(true)}
                className="h-9 max-w-[80px] object-contain sm:max-w-[120px]"
              />
            ) : (
              <span className="flex items-center gap-2">
                <img src="/carecliq-mark.png" alt="" className="h-9 w-9 shrink-0" draggable={false} />
                <span className="hidden text-[21px] font-bold leading-none tracking-tight sm:inline" style={{ fontFamily: "var(--app-font-display)" }}>
                  <span style={{ color: "var(--cc-plum)" }}>Care</span>
                  <span style={{ color: "var(--cc-brand-purple)" }}>CliQ</span>
                </span>
              </span>
            )}
            {org.name && (
              <>
                <span className="hidden h-6 w-px bg-[var(--cc-border)] 2xl:block" />
                <span className="hidden max-w-[220px] truncate text-sm font-semibold tracking-tight 2xl:block" title={org.name}>
                  {org.name}
                </span>
              </>
            )}
          </Link>

          {enabled && (
            <nav aria-label="Office" className="mx-3 hidden min-w-0 flex-1 items-center justify-center gap-0.5 lg:flex">
              {navLinks(false)}
            </nav>
          )}

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1" ref={menuRef}>
            {enabled && (
              <Link
                href="/office/inbox"
                aria-label={unread > 0 ? `Inbox, ${unread} unread` : "Inbox"}
                title="Inbox"
                className="relative flex h-11 w-11 items-center justify-center rounded-full text-[var(--cc-muted)] transition-colors hover:bg-[var(--cc-soft)] hover:text-[var(--cc-text)]"
              >
                <Bell size={18} />
                {unread > 0 && (
                  <span
                    className="absolute right-1.5 top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums"
                    style={{ background: "var(--cc-brand-purple)", color: "#fff" }}
                  >
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </Link>
            )}

            <div className="mx-1 hidden h-9 items-center gap-0.5 rounded-full p-0.5 xl:inline-flex" style={{ background: "var(--cc-soft)" }} role="group" aria-label="Theme">
              {([
                { mode: "light", Icon: Sun, label: "Day theme" },
                { mode: "dark", Icon: Moon, label: "Night theme" },
              ] as const).map(({ mode, Icon, label }) => {
                const selected = (mode === "dark") === isDark;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setThemeMode(mode)}
                    aria-pressed={selected}
                    aria-label={label}
                    title={label}
                    className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                      selected ? "bg-[var(--cc-surface)] text-[var(--cc-brand-purple)] shadow-sm" : "text-[var(--cc-muted)] hover:text-[var(--cc-text)]"
                    }`}
                  >
                    <Icon size={16} aria-hidden />
                  </button>
                );
              })}
            </div>

            <div className="mx-1.5 hidden h-6 w-px bg-[var(--cc-border)] sm:block" />

            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Account menu"
              aria-expanded={menuOpen}
              className={`flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full py-1 pl-1 pr-2 transition-colors hover:bg-[var(--cc-soft)] ${menuOpen ? "bg-[var(--cc-soft)]" : ""}`}
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full text-xs font-bold text-white" style={{ background: "#7C3AED" }}>
                {user?.profile_photo_url ? <img src={user.profile_photo_url} alt="" className="h-full w-full object-cover" /> : initialsOf(displayName)}
              </span>
              <span className="hidden max-w-40 text-left leading-tight xl:block">
                <span className="block truncate text-sm font-semibold">{displayName}</span>
                <span className="block truncate text-[11px]" style={{ color: "var(--cc-muted)" }}>{roleName}</span>
              </span>
              <ChevronDown size={16} className={`text-[var(--cc-muted)] transition-transform duration-200 ${menuOpen ? "rotate-180" : ""}`} />
            </button>

            {menuOpen && (
              <div className="absolute right-4 top-14 z-50 w-64 rounded-2xl border border-[var(--cc-border)] bg-[var(--cc-surface)] p-1.5 shadow-2xl animate-in fade-in slide-in-from-top-2 duration-150">
                <div className="border-b border-[var(--cc-border)] px-3 py-2">
                  <p className="text-sm font-semibold">{displayName}</p>
                  <p className="truncate text-xs text-[var(--cc-muted)]">{user?.email}</p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-medium">
                    {org.name && <span className="truncate">{org.name}</span>}
                    <span className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold" style={{ background: "var(--cc-brand-purple-soft)", color: "var(--cc-brand-purple)" }}>
                      {roleName}
                    </span>
                  </p>
                </div>
                <RoleSwitchList onDone={() => setMenuOpen(false)} className="border-b border-[var(--cc-border)] py-1" />
                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      logout();
                    }}
                    className="flex min-h-10 w-full items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium transition-colors hover:bg-[var(--cc-status-danger-bg)] md:min-h-8"
                    style={{ color: "var(--cc-status-danger)" }}
                  >
                    <LogOut size={15} />
                    <span>Sign out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Below the large breakpoint the menu is its own scrolling row. */}
        {enabled && (
          <nav aria-label="Office" className="flex items-center gap-1 overflow-x-auto border-t border-[var(--cc-border)] px-phi-4 py-1.5 sm:px-phi-5 lg:hidden">
            {navLinks(true)}
          </nav>
        )}
      </header>

      <main id="office-main" className="mx-auto max-w-[1600px] px-phi-4 py-phi-5 sm:px-phi-5 lg:px-phi-6">
        {enabled ? children : <SwitchedOff roleName={roleName} />}
      </main>
    </div>
  );
}

function SwitchedOff({ roleName }: { roleName: string }) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border p-6" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
      <h1 className="text-lg font-black" style={{ fontFamily: "var(--app-font-display)" }}>Your access isn't switched on yet</h1>
      <p className="mt-2 text-[14px] leading-relaxed" style={{ color: "var(--cc-muted)" }}>
        You're set up as a {roleName.toLowerCase()}, but your organisation hasn't turned this role on. Ask your
        managing director to switch it on in Settings, then sign out and back in.
      </p>
    </div>
  );
}

/** Page top in the CareCliQ pattern: a small muted label, then the title in
 *  the display face. */
export function OfficePageTitle({
  title,
  subtitle,
  eyebrow,
  info,
  action,
}: {
  title: string;
  subtitle?: React.ReactNode;
  eyebrow?: string;
  /** What the page is for, behind the (i) beside the title. */
  info?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow && (
          <p className="mb-1 text-[11px] font-black uppercase tracking-[0.2em]" style={{ color: "var(--cc-muted)" }}>
            {eyebrow}
          </p>
        )}
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-black tracking-tight" style={{ fontFamily: "var(--app-font-display)", color: "var(--cc-text)" }}>
            {title}
          </h1>
          {info && <SectionInfo text={info} />}
        </div>
        {subtitle && <div className="mt-0.5 text-[13px]" style={{ color: "var(--cc-muted)" }}>{subtitle}</div>}
      </div>
      {action}
    </div>
  );
}
