import { Lock } from "lucide-react";
import { Redirect, useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import type { UserRole } from "@/contexts/AuthContext";
import { isVoluntaryLogoutInProgress, saveAuthRestoreContext, signInPathFor } from "@/lib/auth-session";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import { useMyAccessGrants } from "@/hooks/useMyAccessGrants";
import { TemporaryAccessBanner } from "@/components/TemporaryAccessBanner";

interface ProtectedRouteProps {
  children: React.ReactNode;

  /**
   * Only users with one of these roles
   * can access the route.
   */
  allowedRoles?: UserRole[];

  /**
   * Optional redirect path instead
   * of showing restricted message.
   */
  redirectTo?: string;

  /**
   * Delegated-access escape hatch: a coordinator without an allowed role can
   * still reach this route while they hold a live grant for this capability
   * (see access_grant_service.py's CAPABILITIES catalog for valid values).
   * Ignored for roles that already satisfy allowedRoles. Requires
   * capabilityLabel for the "you have temporary access" banner.
   */
  requiredCapability?: string;
  capabilityLabel?: string;
}

const ROLE_LABEL_KEYS: Record<UserRole, string> = {
  support_coordinator: "protected.role.supportCoordinator",
  support_worker: "protected.role.supportWorker",
  managing_director: "protected.role.managingDirector",
  super_admin: "protected.role.superAdmin",
  participant: "protected.role.participant",
  practice_admin: "protected.role.practiceAdmin",
};

/**
 * Route protection layer
 *
 * Handles:
 * - Authentication
 * - Role-based access
 * - Restricted access UX
 */
export function ProtectedRoute({
  children,
  allowedRoles,
  redirectTo,
  requiredCapability,
  capabilityLabel,
}: ProtectedRouteProps) {
  const { isAuthenticated, user } = useAuth();
  const [location] = useLocation();
  const { translate, translateParams } = useAccessibility();
  // Called unconditionally (rules of hooks) even though it's only needed
  // past the early-return checks below; useMyAccessGrants no-ops for MDs and
  // for anyone before allowedRoles is even evaluated is harmless (it's just
  // an org-scoped query keyed off the current user).
  const { isLoading: grantsLoading, hasCapability, grantFor } = useMyAccessGrants();

  /**
   * Not logged in
   */
  if (!isAuthenticated || !user) {
    if (!isVoluntaryLogoutInProgress()) {
      saveAuthRestoreContext(`${location}${window.location.search || ""}`);
    }
    return <Redirect to={signInPathFor(location)} />;
  }

  if (user.email_verified === false && location !== "/verify-email") {
    return <Redirect to="/verify-email" />;
  }

  /**
   * Deactivated account lockdown.
   *
   * A deactivated worker can still log in (their account isn't deleted),
   * but the portal is locked down: everything redirects to
   * /account-deactivated except the one page (if any) that resolves a
   * self-fixable reason. "manual" (and any reason not listed below) has no
   * self-service path at all - only the admin can reactivate that account.
   */
  const DEACTIVATED_ALLOWED_PATHS: Record<string, string[]> = {
    credentials: ["/worker-onboarding"],
    training: ["/worker/training"],
    credentials_training: ["/worker-onboarding", "/worker/training"],
  };
  const isDeactivated = user.role === "support_worker" && user.is_active === false;
  if (isDeactivated) {
    const allowedPaths = ["/account-deactivated", ...(DEACTIVATED_ALLOWED_PATHS[user.deactivation_reason ?? ""] ?? [])];
    const isAllowedWhileDeactivated = allowedPaths.some((p) => location === p || location.startsWith(p + "/"));
    if (!isAllowedWhileDeactivated) {
      return <Redirect to="/account-deactivated" />;
    }
  }

  const profileGatePaths = ["/verify-email", "/profile-completion", "/worker-onboarding", "/worker/profile", "/settings"];
  const isProfileGatePath = profileGatePaths.some((path) => location === path || location.startsWith(path + "/"));
  const needsRoleProfile =
    user.role === "support_worker" &&
    (user.profile_completed === false || user.role_specific_profile_completed === false);

  if (needsRoleProfile && !isProfileGatePath) {
    return <Redirect to="/profile-completion" />;
  }

  if (user.role === "support_worker" && user.onboarding_completed === false && location === "/dashboard") {
    return <Redirect to="/worker-onboarding" />;
  }

  /**
   * Role restriction
   */
  const hasRequiredRole = !allowedRoles || allowedRoles.includes(user.role);

  if (!hasRequiredRole && requiredCapability) {
    // Give the grants query a chance to resolve before deciding — otherwise
    // a coordinator with a live grant would flash the restricted-access page
    // on every load while it's fetching.
    if (grantsLoading) return null;
    const grant = grantFor(requiredCapability);
    if (grant) {
      return (
        <>
          <TemporaryAccessBanner grant={grant} label={capabilityLabel ?? requiredCapability} />
          {children}
        </>
      );
    }
  }

  if (!hasRequiredRole) {
    /**
     * Optional redirect
     */
    if (redirectTo) {
      return <Redirect to={redirectTo} />;
    }

    /**
     * Restricted access UI
     */
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-cc-surface p-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-gray-100">
            <Lock size={28} className="text-gray-500" />
          </div>

          <h1 className="text-2xl font-bold text-gray-900">
            {translate("protected.title")}
          </h1>

          <p className="mt-3 text-sm leading-6 text-gray-500">
            {translateParams("protected.description", {
              role: translate(ROLE_LABEL_KEYS[user.role]),
            })}
          </p>

          <div className="mt-6 rounded-xl bg-amber-50 border border-amber-100 p-4 text-left">
            <h2 className="text-sm font-semibold text-amber-900">
              {translate("protected.whyTitle")}
            </h2>

            <p className="mt-2 text-sm text-amber-800 leading-6">
              {translate("protected.whyDescription")}
            </p>
          </div>

          <button
            onClick={() => window.history.back()}
            className="mt-6 inline-flex items-center justify-center rounded-xl bg-black px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
          >
            {translate("protected.goBack")}
          </button>
        </div>
      </div>
    );
  }

  /**
   * Allowed
   */
  return <>{children}</>;
}
