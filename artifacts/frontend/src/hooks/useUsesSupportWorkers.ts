import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { getAppointmentsSetup } from "@/services/officeService";

/** Roles that read the organisation's setup (can_schedule on the server). */
const SETUP_ROLES = new Set(["managing_director", "support_coordinator", "practice_admin"]);

/**
 * Whether this provider has support workers on rostered shifts
 * (organizations.uses_support_workers, set by the director in Settings >
 * Services). A practice where clients only see practitioners at
 * appointments turns it off, and the roster, shift checks, travel claims,
 * payroll and worker matching leave the office menus.
 *
 * True until the answer arrives and for anyone who can't read it, so nothing
 * disappears while it loads and a provider with workers never loses a menu.
 */
export function useUsesSupportWorkers(enabled = true): boolean {
  const { user } = useAuth();
  const allowed = enabled && SETUP_ROLES.has(user?.role ?? "");
  const setup = useOrgQuery(["appointments", "setup"], {
    queryFn: getAppointmentsSetup,
    enabled: allowed,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return !allowed || setup.data?.uses_support_workers !== false;
}
