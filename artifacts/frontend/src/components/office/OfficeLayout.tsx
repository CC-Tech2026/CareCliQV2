/**
 * Shell for the practice coordinator (role practice_admin). A lean layout on
 * purpose: the staff shell (AppLayout) loads incident counts, access grants,
 * Quill and billing banners, none of which this role may reach.
 */
import { Link, useLocation } from "wouter";
import { useState } from "react";
import { CalendarDays, ChevronDown, Inbox, LogOut, Sun, UserRound, UserPlus } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { RoleSwitchList, useHasSeveralRoles } from "@/components/layout/RoleSwitcher";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { listInbox } from "@/services/officeService";
import { CareCliQLogoSm } from "@/components/CareCliQLogo";

const NAV = [
  { href: "/office", label: "Today", icon: Sun },
  { href: "/office/participants", label: "Participants", icon: UserRound },
  { href: "/office/roster", label: "Roster", icon: CalendarDays },
  { href: "/office/onboarding", label: "Onboarding", icon: UserPlus },
  { href: "/office/inbox", label: "Inbox", icon: Inbox },
] as const;

export function useInboxUnread() {
  const inbox = useOrgQuery(["office", "inbox"], { queryFn: listInbox, staleTime: 30_000, refetchInterval: 60_000 });
  return (inbox.data ?? []).filter((n) => !n.read_at && !n.is_read).length;
}

export function OfficeLayout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const [location] = useLocation();
  const enabled = user?.practice_admin_enabled === true;
  const unread = useInboxUnread();
  const roleName = user?.role_label || "Practice coordinator";
  const several = useHasSeveralRoles();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="min-h-screen" style={{ background: "var(--cc-bg)", color: "var(--cc-text)" }}>
      <header className="sticky top-0 z-30 border-b" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-2.5">
          <Link href="/office" className="flex items-center gap-2 shrink-0" aria-label="Today">
            <CareCliQLogoSm />
          </Link>
          <nav aria-label="Office" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {enabled &&
              NAV.map(({ href, label, icon: Icon }) => {
                const active = href === "/office" ? location === "/office" : location.startsWith(href);
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className="relative flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-semibold transition-colors"
                    style={{
                      background: active ? "var(--cc-active-bg)" : "transparent",
                      color: active ? "var(--cc-text)" : "var(--cc-muted)",
                    }}
                  >
                    <Icon size={15} strokeWidth={active ? 2.2 : 1.8} />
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
              })}
          </nav>
          {several ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-label="Working as"
                className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-right hover:bg-[var(--cc-soft)]"
              >
                <span className="hidden sm:block">
                  <span className="block text-[12px] font-semibold leading-tight">{user?.full_name || user?.email}</span>
                  <span className="block text-[11px] leading-tight" style={{ color: "var(--cc-muted)" }}>Working as {roleName}</span>
                </span>
                <ChevronDown size={15} style={{ color: "var(--cc-muted)" }} />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-11 z-50 w-64 rounded-2xl border p-1.5 shadow-2xl" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
                  <RoleSwitchList onDone={() => setMenuOpen(false)} />
                </div>
              )}
            </div>
          ) : (
            <div className="hidden text-right sm:block">
              <div className="text-[12px] font-semibold leading-tight">{user?.full_name || user?.email}</div>
              <div className="text-[11px] leading-tight" style={{ color: "var(--cc-muted)" }}>{roleName}</div>
            </div>
          )}
          <button
            type="button"
            onClick={logout}
            className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 text-[12px] font-semibold"
            style={{ color: "var(--cc-muted)" }}
          >
            <LogOut size={15} /> <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        {enabled ? children : <SwitchedOff roleName={roleName} />}
      </main>
    </div>
  );
}

function SwitchedOff({ roleName }: { roleName: string }) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border p-6" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
      <h1 className="text-lg font-black">Your access isn't switched on yet</h1>
      <p className="mt-2 text-[14px] leading-relaxed" style={{ color: "var(--cc-muted)" }}>
        You're set up as a {roleName.toLowerCase()}, but your organisation hasn't turned this role on. Ask your
        managing director to switch it on in Settings, then sign out and back in.
      </p>
    </div>
  );
}

export function OfficePageTitle({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-black" style={{ fontFamily: "var(--app-font-display)" }}>{title}</h1>
        {subtitle && <p className="mt-0.5 text-[13px]" style={{ color: "var(--cc-muted)" }}>{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
