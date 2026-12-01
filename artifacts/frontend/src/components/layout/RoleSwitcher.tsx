/**
 * "Working as": for someone who holds more than one role in their
 * organisation (a director who is also a practitioner, a practitioner who
 * also covers the front desk). They work as one role at a time; switching
 * gets a sign-in for that role and opens its home page. Renders nothing for
 * people with one role. Backend: POST /api/auth/switch-role.
 */
import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { useAuth, type AuthUser, type UserRole } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { defaultHomePathForRole } from "@/lib/auth-session";

const DEFAULT_NAMES: Record<string, string> = {
  managing_director: "Managing director",
  support_coordinator: "Support coordinator",
  practice_admin: "Practice coordinator",
  support_worker: "Support worker",
};

const WHAT_IT_COVERS: Record<string, string> = {
  managing_director: "The whole organisation, team and settings",
  support_coordinator: "Your participants, notes and schedule",
  practice_admin: "Referrals, bookings and billing details",
  support_worker: "Your shifts and notes",
};

/** What this organisation calls a role. */
export function roleName(user: AuthUser | null | undefined, role: string | undefined): string {
  if (!role) return "";
  return (
    user?.role_names?.[role as UserRole] ||
    (role === "practice_admin" && user?.role === "practice_admin" ? user.role_label : null) ||
    DEFAULT_NAMES[role] ||
    role.replace(/_/g, " ")
  );
}

export function useHasSeveralRoles(): boolean {
  const { user } = useAuth();
  return (user?.roles?.length ?? 0) > 1;
}

/** The list of roles, for any account menu. `onDone` closes the menu. */
export function RoleSwitchList({ onDone, className = "" }: { onDone?: () => void; className?: string }) {
  const { user, switchRole } = useAuth();
  const { toast } = useToast();
  const [pending, setPending] = useState<UserRole | null>(null);
  const roles = user?.roles ?? [];
  if (roles.length < 2) return null;

  async function choose(role: UserRole) {
    if (role === user?.role || pending) return;
    setPending(role);
    try {
      const fresh = await switchRole(role);
      onDone?.();
      // A full load, so every page and menu starts clean for the new role.
      window.location.assign(defaultHomePathForRole(fresh.role));
    } catch (err) {
      toast({
        title: "Couldn't switch role",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "destructive",
      });
      setPending(null);
    }
  }

  return (
    <div className={className} role="group" aria-label="Working as">
      <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>
        Working as
      </p>
      {roles.map((role) => {
        const current = role === user?.role;
        return (
          <button
            key={role}
            type="button"
            onClick={() => void choose(role)}
            disabled={!!pending}
            aria-current={current ? "true" : undefined}
            className="flex w-full items-start gap-2 rounded-xl px-3 py-2 text-left transition-colors hover:bg-[var(--cc-soft)] disabled:cursor-wait"
            style={{ background: current ? "var(--cc-soft)" : undefined }}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold" style={{ color: "var(--cc-text)" }}>{roleName(user, role)}</span>
              <span className="block text-xs" style={{ color: "var(--cc-muted)" }}>{WHAT_IT_COVERS[role] ?? ""}</span>
            </span>
            <span className="mt-0.5 shrink-0" aria-hidden>
              {pending === role ? (
                <Loader2 size={15} className="animate-spin" />
              ) : current ? (
                <Check size={15} style={{ color: "var(--cc-plum)" }} />
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
