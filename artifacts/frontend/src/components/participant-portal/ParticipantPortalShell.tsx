import { Link, Redirect, useLocation } from "wouter";
import { ArrowLeftRight, CalendarDays, ChevronDown, FileText, FlaskConical, LayoutGrid, LogOut, Loader2, Receipt, Settings, Target, UserRound } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useViewingParticipant } from "@/components/participant-portal/ParticipantPortalContext";
import { usePortalDocumentTitle } from "@/components/participant-portal/PortalAuthLayout";
import { ProfileAvatar, displayName } from "@/components/participant-portal/ProfileAvatar";
import { isPortalDemoOn, setPortalDemo, turnPortalDemoOff } from "@/lib/portal-demo-data";

const BG = "var(--cc-bg)";
const PLUM = "var(--cc-plum)";
const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";

export const PORTAL_HOME = "/participant-portal";
export const PORTAL_SETTINGS = "/participant-portal/settings";

export const PORTAL_PROFILE = "/participant-portal/profile";

// `short` is the phone label, where the tabs share one row. `phone: false`
// keeps an item out of the phone tab bar (it is in the account menu there).
const TABS = [
  { href: PORTAL_HOME, label: "Home", short: "Home", icon: LayoutGrid, phone: true, match: (p: string) => p === PORTAL_HOME },
  { href: "/participant-portal/schedule", label: "Support schedule", short: "Schedule", icon: CalendarDays, phone: true, match: (p: string) => p.startsWith("/participant-portal/schedule") },
  { href: "/participant-portal/plan", label: "Plan & goals", short: "Plan", icon: Target, phone: true, match: (p: string) => p.startsWith("/participant-portal/plan") },
  { href: "/participant-portal/invoices", label: "Invoices", short: "Invoices", icon: Receipt, phone: true, match: (p: string) => p.startsWith("/participant-portal/invoices") },
  { href: "/participant-portal/documents", label: "Documents", short: "Documents", icon: FileText, phone: true, match: (p: string) => p.startsWith("/participant-portal/documents") },
  { href: PORTAL_PROFILE, label: "My details", short: "Details", icon: UserRound, phone: false, match: (p: string) => p.startsWith(PORTAL_PROFILE) },
] as const;

// The sidebar sits on CareCliQ deep purple, as in the staff portals.
const SIDEBAR_BG = "var(--cc-sidebar-bg)";
const SIDE_TEXT = "rgba(255,255,255,0.86)";
const SIDE_MUTED = "rgba(205,193,250,0.62)";
const SIDE_LINE = "rgba(255,255,255,0.08)";
const NAV_ACTIVE_BG = "rgba(167,139,250,0.20)";
const NAV_ACTIVE_MARK = "#A78BFA";
const NAV_ACTIVE_ICON = "#D8CCFF";
const NAV_PURPLE = "#7C3AED";

function SideLink({ href, label, icon: Icon, active }: { href: string; label: string; icon: typeof LayoutGrid; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`relative flex h-10 items-center gap-3 rounded-lg px-3 text-[13px] transition-colors ${active ? "" : "hover:bg-white/[0.06]"}`}
      style={{ background: active ? NAV_ACTIVE_BG : undefined, color: active ? "#fff" : SIDE_TEXT, fontWeight: active ? 600 : 500 }}
    >
      {active && <span aria-hidden className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full" style={{ background: NAV_ACTIVE_MARK }} />}
      <Icon size={17} strokeWidth={active ? 2.1 : 1.8} style={{ color: active ? NAV_ACTIVE_ICON : SIDE_MUTED }} />
      <span className="truncate">{label}</span>
    </Link>
  );
}

function Wordmark({ size = 22, onDark = false }: { size?: number; onDark?: boolean }) {
  return (
    <span className="select-none font-extrabold leading-none tracking-[-0.03em]" style={{ fontFamily: "var(--app-font-display)", fontSize: size }}>
      <span style={{ color: onDark ? "rgba(255,255,255,0.92)" : TEXT }}>Care</span>
      <span style={{ color: PLUM }}>CliQ</span>
    </span>
  );
}

function PortalMessage({ title, body }: { title: string; body: string }) {
  return (
    <div className="mx-auto max-w-xl py-10 text-center">
      <h1 className="text-xl font-black" style={{ color: TEXT }}>{title}</h1>
      <p className="mt-2 text-[13px] font-medium" style={{ color: MUTED }}>{body}</p>
    </div>
  );
}

/**
 * The Participants Portal layout, built like the staff portals: the deep
 * purple sidebar on tablets and desktops, a slim top bar with the page title
 * and account menu, and a tab bar on phones. The participant's full profile
 * is its own page (My details).
 */
export function ParticipantPortalShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const [location, navigate] = useLocation();
  usePortalDocumentTitle();
  const { participants, loadError, participantId, current } = useViewingParticipant();
  const currentIndex = participants && current ? participants.indexOf(current) : 0;
  const canSwitch = (participants?.length ?? 0) > 1;
  const switchHref = `/participant-portal/choose?next=${encodeURIComponent(location)}`;
  const signOut = () => { logout(); navigate("/portal/login"); };

  let content: React.ReactNode;
  if (participants === null) {
    content = (
      <div className="flex justify-center py-16">
        <Loader2 className="animate-spin" size={28} style={{ color: PLUM }} />
      </div>
    );
  } else if (loadError) {
    content = <PortalMessage title="Something went wrong" body={loadError} />;
  } else if (participants.length === 0) {
    content = (
      <PortalMessage
        title="No portal access"
        body="Your account doesn't currently have access to anyone's information. Please contact your care provider."
      />
    );
  } else if (!participantId) {
    // Several people and none chosen yet — the full-screen profile picker.
    return <Redirect to={switchHref} replace />;
  } else {
    content = children;
  }

  const accountMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex items-center gap-2 rounded-full py-1 pl-1 pr-2 outline-none transition-colors hover:bg-cc-soft focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
        aria-label={current ? `Account menu. Viewing ${displayName(current)}'s portal` : "Account menu"}
      >
        {current ? (
          <ProfileAvatar participant={current} index={currentIndex} size={32} className="!rounded-full" />
        ) : (
          <span className="h-8 w-8 rounded-full bg-cc-soft" />
        )}
        <span className="hidden max-w-[160px] text-left sm:block">
          <span className="block truncate text-[13px] font-semibold leading-tight text-cc-text">
            {current ? displayName(current) : user?.full_name}
          </span>
          {/* No email here: it's on show in a shared room; the open menu has it. */}
          {current && current.relationship !== "self" && (
            <span className="block truncate text-[11px] leading-tight text-cc-muted">Signed in as {user?.full_name ?? "your family"}</span>
          )}
        </span>
        <ChevronDown size={14} className="text-cc-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block text-[13px] font-semibold">{user?.full_name || "Participant"}</span>
          <span className="block truncate text-[11px] opacity-70">{user?.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {participantId && (
          <DropdownMenuItem onSelect={() => navigate(PORTAL_PROFILE)} className="gap-2">
            <UserRound size={14} /> My details
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => navigate(PORTAL_SETTINGS)} className="gap-2">
          <Settings size={14} /> Settings
        </DropdownMenuItem>
        {canSwitch && (
          <DropdownMenuItem onSelect={() => navigate(switchHref)} className="gap-2">
            <ArrowLeftRight size={14} /> Switch profile
          </DropdownMenuItem>
        )}
        {import.meta.env.DEV && (
          <DropdownMenuItem
            onSelect={() => {
              setPortalDemo(!isPortalDemoOn());
              // Drop any ?demo= in the URL so it can't override the switch.
              window.location.replace(window.location.pathname);
            }}
            className="gap-2"
          >
            <FlaskConical size={14} /> {isPortalDemoOn() ? "Hide demo data" : "Show demo data"}
            <span className="ml-auto text-[10px] font-bold opacity-60">DEV</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={signOut} className="gap-2">
          <LogOut size={14} /> Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="flex min-h-screen" style={{ background: BG }}>
      {/* Laptops and desktops: the deep purple sidebar the staff portals use. Phones and tablets use the tab bar. */}
      <aside
        className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col lg:flex"
        style={{ background: SIDEBAR_BG }}
        aria-label="Portal menu"
      >
        <div className="flex h-14 shrink-0 items-center px-5" style={{ borderBottom: `1px solid ${SIDE_LINE}` }}>
          <Link href={PORTAL_HOME} aria-label="Home"><Wordmark onDark /></Link>
        </div>
        <nav aria-label="Portal sections" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3">
          {participantId &&
            TABS.map((tab) => (
              <SideLink key={tab.href} href={tab.href} label={tab.label} icon={tab.icon} active={tab.match(location)} />
            ))}
          <div className="!mt-4 space-y-0.5 pt-3" style={{ borderTop: `1px solid ${SIDE_LINE}` }}>
            <SideLink href={PORTAL_SETTINGS} label="Settings" icon={Settings} active={location.startsWith(PORTAL_SETTINGS)} />
            {canSwitch && <SideLink href={switchHref} label="Switch profile" icon={ArrowLeftRight} active={false} />}
          </div>
        </nav>
        <div className="flex shrink-0 items-center gap-2.5 px-4 py-3" style={{ borderTop: `1px solid ${SIDE_LINE}` }}>
          {current ? (
            <ProfileAvatar participant={current} index={currentIndex} size={32} className="!rounded-full" />
          ) : (
            <span className="grid h-8 w-8 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: NAV_PURPLE }}>
              {(user?.full_name || "?").slice(0, 1)}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-white">{user?.full_name || "Participant"}</span>
            <span className="block truncate text-[11px]" style={{ color: SIDE_MUTED }}>
              {current && current.relationship !== "self" ? `Viewing ${displayName(current)}` : "Participant"}
            </span>
          </span>
          <button
            type="button"
            onClick={signOut}
            aria-label="Log out"
            title="Log out"
            className="grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-white/[0.08]"
            style={{ color: SIDE_MUTED }}
          >
            <LogOut size={16} />
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar: page title (logo on phones) and the account menu. */}
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b border-cc-border bg-cc-surface px-4 lg:px-6">
          <Link href={PORTAL_HOME} aria-label="Home" className="lg:hidden"><Wordmark size={19} /></Link>
          <span className="hidden rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] lg:inline-block" style={{ borderColor: "var(--cc-brand-purple-ring)", background: "var(--cc-brand-purple-soft)", color: NAV_PURPLE }}>
            Participant portal
          </span>
          <div className="ml-auto flex items-center gap-2">
            {isPortalDemoOn() && (
              <button
                onClick={() => { turnPortalDemoOff(); window.location.replace(window.location.pathname); }}
                title="Made-up example data for design work (dev only). Click to turn off."
                className="rounded-full px-3 py-1 text-[11px] font-bold"
                style={{ background: "#FBF2E6", color: "#9A5B0A", border: "1px dashed #9A5B0A" }}
              >
                Demo data · turn off
              </button>
            )}
            {accountMenu}
          </div>
        </header>

        {/* Phones: room at the bottom so the tab bar never covers content. */}
        <main className={`w-full flex-1 px-4 py-5 sm:px-6 lg:py-6 ${participantId ? "pb-28 lg:pb-8" : ""}`}>
          <div className="mx-auto w-full max-w-[1180px]">{content}</div>
        </main>
      </div>

      {participantId && (
        <nav
          aria-label="Portal sections"
          className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-cc-border bg-cc-surface lg:hidden"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          {TABS.filter((t) => t.phone).map((tab) => {
            const active = tab.match(location);
            const Icon = tab.icon;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className="relative flex min-h-16 flex-col items-center justify-center gap-1 text-[11px] font-semibold outline-none focus-visible:bg-cc-soft"
                style={{ color: active ? NAV_PURPLE : MUTED }}
              >
                {active && <span className="absolute inset-x-4 top-0 h-[3px] rounded-b-full" style={{ background: NAV_PURPLE }} />}
                <Icon size={21} strokeWidth={active ? 2.3 : 1.9} />
                {tab.short}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
