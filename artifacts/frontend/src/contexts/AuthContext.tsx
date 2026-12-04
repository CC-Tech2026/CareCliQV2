import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import { setAuthTokenGetter, setOrgIdGetter, customFetch } from "@workspace/api-client-react";
import { getDeviceId } from "@/lib/device-id";
import { apiFetch } from "@/lib/api-fetch";
import { queryClient, setQueryOrgId } from "@/lib/query-client";
import {
  beginVoluntaryLogout,
  bearerToken,
  captureCurrentRestoreContext,
  COOKIE_SESSION,
  clearAuthSessionStorage,
  endVoluntaryLogout,
  getRememberDevicePreference,
  persistAuthSession,
  readStoredSession,
  type StoredSupabaseSession,
  updateStoredUserJson,
  signInPathFor,
} from "@/lib/auth-session";
import { clearPresentedNotifications } from "@/lib/worker-notification-presenter";
import { releaseDeviceNotificationsOnSignOut } from "@/lib/web-push";
import { clearAppliedSupabaseSession, storeAndApplySupabaseSession } from "@/lib/supabase";
import { CCQ_REAUTH_TOKEN_KEY, CCQ_UNAUTHORIZED_EVENT } from "@/lib/storage-keys";
import { clearCachedSettings } from "@/lib/use-settings";
import { clearSignature } from "@/lib/signature-store";
import { clearAllSessionNoteStorage } from "@/lib/session-notes-storage";
import { TIMEZONE_CHANGED_EVENT, installTimezoneSync, setAppTimezone } from "@/lib/datetime";
import { deleteTaskEvidenceDb } from "@/lib/task-evidence-storage";
import { deleteShiftOfflineDb } from "@/lib/shift-offline-queue";

/** Every on-device cache that isn't already covered by queryClient.clear() or
 * clearAuthSessionStorage() — settings/signature caches keyed by a single fixed
 * localStorage key shared by every user of the device, plus the offline-sync
 * IndexedDB stores and session-note drafts, none of which are namespaced by user
 * or org. Without this, a different account logging in on the same device could
 * still see — and offline-sync could still resubmit under the new session — the
 * previous user's cached data. */
function clearDeviceLocalCaches(): void {
  clearCachedSettings();
  clearSignature();
  clearAllSessionNoteStorage();
  void deleteTaskEvidenceDb();
  void deleteShiftOfflineDb();
}

export type UserRole =
  | "support_coordinator"
  | "support_worker"
  | "managing_director"
  | "super_admin"
  | "participant"
  // Practice coordinator: office staff in a PBS practice (bookings, intake,
  // agreements, billing; never clinical). Only works while the organisation
  // has the role switched on (practice_admin_enabled).
  | "practice_admin";
export type AccountType = "independent_worker" | "small_provider";

export type DeactivationReason = "credentials" | "training" | "credentials_training" | "manual";

export interface AuthUser {
  id: string;
  email: string;
  full_name?: string;
  role: UserRole;
  account_type: AccountType;
  onboarding_complete: boolean;
  email_verified?: boolean;
  profile_completed?: boolean;
  onboarding_completed?: boolean;
  role_specific_profile_completed?: boolean;
  profile_photo_url?: string | null;
  organizationId?: string;
  /** Office the user works from; times and "today" follow its zone. */
  branchId?: string;
  timezone?: string;
  is_active?: boolean;
  deactivation_reason?: DeactivationReason | null;
  deactivation_note?: string | null;
  /** practice_admin only: whether the organisation has the role switched on. */
  practice_admin_enabled?: boolean;
  /** practice_admin only: what this organisation calls the role. */
  role_label?: string | null;
  /** Every role this person holds here, main role first. More than one
   *  means they can switch ("Working as"); `role` is the one in use. */
  roles?: UserRole[];
  primary_role?: UserRole;
  /** What this organisation calls each held role, when renamed. */
  role_names?: Partial<Record<UserRole, string>>;
}

export type LoginResult =
  | { status: "authenticated"; user: AuthUser }
  | { status: "mfa_required"; challengeToken: string; method: string; native?: boolean; factorId?: string };

interface AuthContextType {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** `portal` names the sign-in page used; the backend refuses an account that belongs at the other one. */
  login: (
    identifier: string,
    password: string,
    rememberDevice?: boolean,
    portal?: "staff" | "participant",
  ) => Promise<LoginResult>;
  completeMfaLogin: (challengeToken: string, code: string, trustDevice?: boolean) => Promise<AuthUser>;
  /** NEW Supabase-native TOTP step-up (see /auth/login/mfa-native). Kept
   * separate from completeMfaLogin, which drives the OLD pyotp flow's
   * /auth/login/mfa endpoint. */
  completeMfaLoginNative: (challengeToken: string, factorId: string, code: string, trustDevice?: boolean) => Promise<AuthUser>;
  logout: () => void;
  updateUser: (updates: Partial<AuthUser>) => void;
  updateToken: (newToken: string) => Promise<void>;
  /** Work as another role this person holds. Resolves with the updated user. */
  switchRole: (role: UserRole) => Promise<AuthUser>;
}


let _currentToken: string | null = null;
let _currentOrgId: string | null = null;

function readStoredOrgId(): string | null {
  try {
    const { userJson } = readStoredSession();
    if (!userJson) return null;
    const parsed = JSON.parse(userJson) as AuthUser;
    return parsed.organizationId ?? null;
  } catch {
    return null;
  }
}

setAuthTokenGetter(() => bearerToken(_currentToken ?? readStoredSession().token));
setOrgIdGetter(() => _currentOrgId ?? readStoredOrgId());
// Every API response says which zone this person is on now (see datetime.ts).
installTimezoneSync();

const AuthContext = createContext<AuthContextType | null>(null);

function parseStoredUser(raw: string | null): AuthUser | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

function mapAuthUser(data: { user: Record<string, unknown> }): AuthUser {
  const user = data.user;
  return {
    id: String(user.id),
    email: String(user.email),
    full_name: String(user.full_name || ""),
    role: (user.role as UserRole) || "support_worker",
    account_type: (user.account_type as AccountType) || "independent_worker",
    onboarding_complete: Boolean(user.onboarding_complete ?? true),
    organizationId: user.organization_id ? String(user.organization_id) : undefined,
    branchId: user.branch_id ? String(user.branch_id) : undefined,
    timezone: typeof user.timezone === "string" && user.timezone ? user.timezone : undefined,
    email_verified: Boolean(user.email_verified ?? false),
    profile_completed: Boolean(user.profile_completed ?? user.onboarding_complete ?? false),
    onboarding_completed: Boolean(user.onboarding_completed ?? user.onboarding_complete ?? false),
    role_specific_profile_completed: Boolean(
      user.role_specific_profile_completed ?? user.onboarding_complete ?? false,
    ),
    profile_photo_url: (user.profile_photo_url as string | null | undefined) ?? null,
    is_active: user.is_active === false ? false : true,
    deactivation_reason: (user.deactivation_reason as DeactivationReason | null | undefined) ?? null,
    deactivation_note: (user.deactivation_note as string | null | undefined) ?? null,
    practice_admin_enabled: user.practice_admin_enabled === true,
    role_label: typeof user.role_label === "string" ? user.role_label : null,
    roles: Array.isArray(user.roles) ? (user.roles as UserRole[]) : undefined,
    primary_role: typeof user.primary_role === "string" ? (user.primary_role as UserRole) : undefined,
    role_names:
      user.role_names && typeof user.role_names === "object"
        ? (user.role_names as Partial<Record<UserRole, string>>)
        : undefined,
  };
}

function authRequestHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-Device-Id": getDeviceId(),
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const initialSession = readStoredSession();
  const initialUser = parseStoredUser(initialSession.userJson);

  const [token, setToken] = useState<string | null>(() => {
    _currentToken = initialSession.token;
    return initialSession.token;
  });
  const [user, setUser] = useState<AuthUser | null>(() => {
    _currentOrgId = initialUser?.organizationId ?? null;
    setQueryOrgId(_currentOrgId);
    setAppTimezone(initialUser?.timezone);
    return initialUser;
  });
  const [isLoading, setIsLoading] = useState(false);

  const persistSession = useCallback((newToken: string, newUser: AuthUser, rememberDevice: boolean) => {
    _currentToken = newToken;
    _currentOrgId = newUser.organizationId ?? null;
    setQueryOrgId(_currentOrgId);
    setAppTimezone(newUser.timezone);
    persistAuthSession(newToken, JSON.stringify(newUser), rememberDevice);
    setToken(newToken);
    setUser(newUser);
  }, []);

  const clearSession = useCallback(() => {
    _currentToken = null;
    _currentOrgId = null;
    setQueryOrgId(null);
    setAppTimezone(null);
    clearAppliedSupabaseSession();
    clearPresentedNotifications();
    clearAuthSessionStorage();
    clearDeviceLocalCaches();
    queryClient.clear();
    setToken(null);
    setUser(null);
  }, []);

  const finalizeLogin = useCallback((
    data: {
      access_token?: string;
      /** "cookie": the API kept the sign-in in an httpOnly cookie (no token here). */
      session?: string;
      user: Record<string, unknown>;
      supabase_session?: StoredSupabaseSession;
    },
    rememberDevice: boolean,
  ): AuthUser => {
    endVoluntaryLogout();
    const sessionToken = data.access_token || (data.session === "cookie" ? COOKIE_SESSION : null);
    if (!sessionToken) throw new Error("Sign-in didn't complete. Try again.");
    const authUser = mapAuthUser(data);
    // super_admin is CareCliQ's own vendor-side role — deliberately not
    // scoped to any organization (see access.py's SUPER_ADMIN_ROLES), so
    // it's the one legitimate exception to "every user belongs to an org".
    if (!authUser.organizationId && authUser.role !== "super_admin") {
      throw new Error("Organisation not found. Contact your administrator.");
    }
    persistSession(sessionToken, authUser, rememberDevice);
    if (data.supabase_session) {
      void storeAndApplySupabaseSession(data.supabase_session, rememberDevice);
    }
    return authUser;
  }, [persistSession]);

  const login = useCallback(async (
    identifier: string,
    password: string,
    rememberDevice = getRememberDevicePreference(),
    portal?: "staff" | "participant",
  ): Promise<LoginResult> => {
    setIsLoading(true);
    try {
      const deviceId = getDeviceId();
      const data = await customFetch<{
        mfa_required?: boolean;
        mfa_challenge_token?: string;
        mfa_method?: string;
        mfa_native?: boolean;
        mfa_factor_id?: string;
        access_token?: string;
        session?: string;
        user?: Record<string, unknown>;
        supabase_session?: StoredSupabaseSession;
      }>("/api/auth/login", {
        method: "POST",
        headers: authRequestHeaders(),
        body: JSON.stringify({
          identifier,
          password,
          remember_device: rememberDevice,
          device_id: deviceId,
          portal,
        }),
      });

      if (data.mfa_required && data.mfa_challenge_token) {
        return {
          status: "mfa_required",
          challengeToken: data.mfa_challenge_token,
          method: data.mfa_method || "totp",
          native: Boolean(data.mfa_native),
          factorId: data.mfa_factor_id,
        };
      }

      if (!(data.access_token || data.session === "cookie") || !data.user) {
        throw new Error("Incorrect email or password");
      }

      const authUser = finalizeLogin(
        {
          access_token: data.access_token,
          session: data.session,
          user: data.user,
          supabase_session: data.supabase_session,
        },
        rememberDevice,
      );
      return { status: "authenticated", user: authUser };
    } finally {
      setIsLoading(false);
    }
  }, [finalizeLogin]);

  const completeMfaLogin = useCallback(async (
    challengeToken: string,
    code: string,
    trustDevice = false,
  ): Promise<AuthUser> => {
    setIsLoading(true);
    try {
      const rememberDevice = getRememberDevicePreference();
      const deviceId = getDeviceId();
      const data = await customFetch<{
        access_token?: string;
        session?: string;
        user: Record<string, unknown>;
        supabase_session?: StoredSupabaseSession;
      }>(
        "/api/auth/login/mfa",
        {
          method: "POST",
          headers: authRequestHeaders(),
          body: JSON.stringify({
            mfa_challenge_token: challengeToken,
            code,
            trust_device: trustDevice,
            device_id: deviceId,
          }),
        },
      );
      return finalizeLogin(data, rememberDevice);
    } finally {
      setIsLoading(false);
    }
  }, [finalizeLogin]);

  const completeMfaLoginNative = useCallback(async (
    challengeToken: string,
    factorId: string,
    code: string,
    trustDevice = false,
  ): Promise<AuthUser> => {
    setIsLoading(true);
    try {
      const rememberDevice = getRememberDevicePreference();
      const deviceId = getDeviceId();
      const data = await customFetch<{
        access_token?: string;
        session?: string;
        user: Record<string, unknown>;
        supabase_session?: StoredSupabaseSession;
      }>(
        "/api/auth/login/mfa-native",
        {
          method: "POST",
          headers: authRequestHeaders(),
          body: JSON.stringify({
            mfa_challenge_token: challengeToken,
            factor_id: factorId,
            code,
            trust_device: trustDevice,
            device_id: deviceId,
          }),
        },
      );
      return finalizeLogin(data, rememberDevice);
    } finally {
      setIsLoading(false);
    }
  }, [finalizeLogin]);

  const logout = useCallback(() => {
    beginVoluntaryLogout();
    void releaseDeviceNotificationsOnSignOut();
    // Read before clearSession() empties it: the server needs this sign-in's
    // token (or its cookie, sent automatically) to end the session for good.
    const signedInWith = bearerToken(_currentToken ?? readStoredSession().token);
    customFetch("/api/auth/logout", {
      method: "POST",
      headers: signedInWith ? { Authorization: `Bearer ${signedInWith}` } : undefined,
    }).catch(() => {});
    clearSession();
  }, [clearSession]);

  const updateUser = useCallback((updates: Partial<AuthUser>) => {
    setUser((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, ...updates };
      updateStoredUserJson(JSON.stringify(updated));
      return updated;
    });
  }, []);

  // The business location or this person's branch changed: keep the new
  // zone with their profile (so a reload starts on it) and redraw every
  // screen, so no time is left showing in the old zone.
  useEffect(() => {
    const onZoneChanged = (event: Event) => {
      const zone = (event as CustomEvent<string>).detail;
      setUser((prev) => {
        if (!prev || prev.timezone === zone) return prev;
        const updated = { ...prev, timezone: zone };
        updateStoredUserJson(JSON.stringify(updated));
        return updated;
      });
      void queryClient.invalidateQueries();
    };
    window.addEventListener(TIMEZONE_CHANGED_EVENT, onZoneChanged);
    return () => window.removeEventListener(TIMEZONE_CHANGED_EVENT, onZoneChanged);
  }, []);

  const updateToken = useCallback(async (newToken: string): Promise<void> => {
    _currentToken = newToken;
    const rememberDevice = getRememberDevicePreference();
    if (rememberDevice) {
      persistAuthSession(newToken, JSON.stringify(user), true);
    } else if (user) {
      persistAuthSession(newToken, JSON.stringify(user), false);
    }
    setToken(newToken);
    try {
      const bearer = bearerToken(newToken);
      const res = await apiFetch("/api/auth/me", {
        headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
      });
      if (res.ok) {
        const data = await res.json();
        const fresh = mapAuthUser({ user: data.user });
        _currentOrgId = fresh.organizationId ?? null;
        setAppTimezone(fresh.timezone);
        persistAuthSession(newToken, JSON.stringify(fresh), rememberDevice);
        setUser(fresh);
      }
    } catch {
      // Non-critical: token stored, user profile refresh failed
    }
  }, [user]);

  const switchRole = useCallback(async (role: UserRole): Promise<AuthUser> => {
    const res = await apiFetch("/api/auth/switch-role", {
      method: "POST",
      headers: {
        ...authRequestHeaders(),
        ...(bearerToken(_currentToken) ? { Authorization: `Bearer ${bearerToken(_currentToken)}` } : {}),
      },
      body: JSON.stringify({ role }),
    });
    const data = await res.json().catch(() => ({}));
    const switchedToken = data.access_token || (data.session === "cookie" ? COOKIE_SESSION : null);
    if (!res.ok || !switchedToken || !data.user) {
      throw new Error(typeof data.detail === "string" ? data.detail : "Couldn't switch role. Try again.");
    }
    const fresh = mapAuthUser({ user: data.user });
    // Another role sees other things: nothing cached for the old one stays.
    queryClient.clear();
    clearCachedSettings();
    persistSession(switchedToken, fresh, getRememberDevicePreference());
    return fresh;
  }, [persistSession]);

  useEffect(() => {
    const handleUnauthorized = () => {
      captureCurrentRestoreContext(user?.id);
      clearSession();
      const signInPath = signInPathFor(window.location.pathname, user?.role);
      if (!window.location.pathname.startsWith(signInPath)) {
        window.location.assign(signInPath);
      }
    };
    window.addEventListener(CCQ_UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(CCQ_UNAUTHORIZED_EVENT, handleUnauthorized);
  }, [clearSession, user?.id, user?.role]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        isAuthenticated: !!token && !!user,
        login,
        completeMfaLogin,
        completeMfaLoginNative,
        logout,
        updateUser,
        updateToken,
        switchRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
