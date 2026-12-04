import {
  CCQ_REAUTH_TOKEN_KEY,
  CCQ_REMEMBER_DEVICE_KEY,
  CCQ_SUPABASE_SESSION_KEY,
  CCQ_TOKEN_KEY,
  CCQ_USER_KEY,
  migrateLegacyCareScribeStorageKeys,
} from "@/lib/storage-keys";

migrateLegacyCareScribeStorageKeys();

const TOKEN_KEY = CCQ_TOKEN_KEY;
const USER_KEY = CCQ_USER_KEY;
const SUPABASE_SESSION_KEY = CCQ_SUPABASE_SESSION_KEY;
const REAUTH_TOKEN_KEY = CCQ_REAUTH_TOKEN_KEY;
const REMEMBER_DEVICE_KEY = CCQ_REMEMBER_DEVICE_KEY;
const RESTORE_CONTEXT_KEY = "ccq_auth_restore_context";

export type AuthRestoreContext = {
  path: string;
  userId?: string;
  savedAt: number;
};

export type StoredSupabaseSession = {
  access_token: string;
  refresh_token: string;
  expires_at: number | null;
};

export function readStoredSupabaseSession(): StoredSupabaseSession | null {
  try {
    const raw =
      localStorage.getItem(SUPABASE_SESSION_KEY) ??
      sessionStorage.getItem(SUPABASE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSupabaseSession;
    if (!parsed?.access_token || !parsed?.refresh_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function persistSupabaseSession(
  session: StoredSupabaseSession,
  rememberDevice: boolean,
): void {
  try {
    const raw = JSON.stringify(session);
    if (rememberDevice) {
      localStorage.setItem(SUPABASE_SESSION_KEY, raw);
      sessionStorage.removeItem(SUPABASE_SESSION_KEY);
    } else {
      sessionStorage.setItem(SUPABASE_SESSION_KEY, raw);
      localStorage.removeItem(SUPABASE_SESSION_KEY);
    }
  } catch {
    /* noop */
  }
}

export function clearSupabaseSessionStorage(): void {
  try {
    localStorage.removeItem(SUPABASE_SESSION_KEY);
    sessionStorage.removeItem(SUPABASE_SESSION_KEY);
  } catch {
    /* noop */
  }
}

export function getRememberDevicePreference(): boolean {
  try {
    const stored = localStorage.getItem(REMEMBER_DEVICE_KEY);
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {
    /* noop */
  }
  return false;
}

export function setRememberDevicePreference(value: boolean): void {
  try {
    localStorage.setItem(REMEMBER_DEVICE_KEY, String(value));
  } catch {
    /* noop */
  }
}

/**
 * Stored in place of the token when the API keeps the sign-in in an httpOnly
 * cookie (core/session_cookie.py): the page can tell it's signed in, but
 * there's no token here for a script to steal.
 */
export const COOKIE_SESSION = "cookie";

/** The stored token to send as a bearer header, or null (cookie sign-in, or none). */
export function bearerToken(token?: string | null): string | null {
  const value = token === undefined ? readStoredSession().token : token;
  return value && value !== COOKIE_SESSION ? value : null;
}

/** The sign-in from an API response: its token, or the cookie marker when
 *  the API kept the token in an httpOnly cookie. Null when it isn't a sign-in. */
export function sessionTokenFrom(data: { access_token?: string | null; session?: string | null } | null | undefined): string | null {
  if (!data) return null;
  if (data.access_token) return data.access_token;
  return data.session === "cookie" ? COOKIE_SESSION : null;
}

/** An Authorization header for this sign-in, or none for a cookie sign-in. */
export function bearerHeader(token: string | null | undefined): Record<string, string> {
  const value = bearerToken(token ?? null);
  return value ? { Authorization: `Bearer ${value}` } : {};
}

export function readStoredSession(): { token: string | null; userJson: string | null } {
  try {
    const localToken = localStorage.getItem(TOKEN_KEY);
    const localUser = localStorage.getItem(USER_KEY);
    if (localToken && localUser) {
      return { token: localToken, userJson: localUser };
    }
    const sessionToken = sessionStorage.getItem(TOKEN_KEY);
    const sessionUser = sessionStorage.getItem(USER_KEY);
    if (sessionToken && sessionUser) {
      return { token: sessionToken, userJson: sessionUser };
    }
  } catch {
    /* noop */
  }
  return { token: null, userJson: null };
}

export function persistAuthSession(token: string, userJson: string, rememberDevice: boolean): void {
  try {
    if (rememberDevice) {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, userJson);
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    } else {
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem(USER_KEY, userJson);
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    }
    setRememberDevicePreference(rememberDevice);
  } catch {
    /* noop */
  }
}

export function clearAuthSessionStorage(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(REAUTH_TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    clearSupabaseSessionStorage();
  } catch {
    /* noop */
  }
}

export function updateStoredUserJson(userJson: string): void {
  try {
    if (localStorage.getItem(TOKEN_KEY)) {
      localStorage.setItem(USER_KEY, userJson);
      return;
    }
    if (sessionStorage.getItem(TOKEN_KEY)) {
      sessionStorage.setItem(USER_KEY, userJson);
    }
  } catch {
    /* noop */
  }
}

export function saveAuthRestoreContext(path: string, userId?: string): void {
  try {
    const payload: AuthRestoreContext = {
      path,
      userId,
      savedAt: Date.now(),
    };
    sessionStorage.setItem(RESTORE_CONTEXT_KEY, JSON.stringify(payload));
  } catch {
    /* noop */
  }
}

export function loadAuthRestoreContext(): AuthRestoreContext | null {
  try {
    const raw = sessionStorage.getItem(RESTORE_CONTEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthRestoreContext;
    if (!parsed?.path) return null;
    const maxAgeMs = 24 * 60 * 60 * 1000;
    if (Date.now() - (parsed.savedAt || 0) > maxAgeMs) {
      sessionStorage.removeItem(RESTORE_CONTEXT_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearAuthRestoreContext(): void {
  try {
    sessionStorage.removeItem(RESTORE_CONTEXT_KEY);
  } catch {
    /* noop */
  }
}

/**
 * A deliberate "Sign out" click should always land back on the default page
 * (/hub), not silently replay whatever workspace page the user was last on.
 * This flag suppresses ProtectedRoute's restore-context capture during the
 * brief render where isAuthenticated flips to false as part of that logout,
 * so it doesn't immediately re-save the context we just cleared. Only
 * involuntary sign-outs (401, idle timeout) should leave a restore context
 * behind for the next login to replay.
 */
let voluntaryLogoutInProgress = false;

export function beginVoluntaryLogout(): void {
  voluntaryLogoutInProgress = true;
  clearAuthRestoreContext();
}

export function isVoluntaryLogoutInProgress(): boolean {
  return voluntaryLogoutInProgress;
}

export function endVoluntaryLogout(): void {
  voluntaryLogoutInProgress = false;
}

/** Where a freshly-logged-in user lands absent a restore context — each
 * portal (Super Admin, Participants) has its own home outside the staff
 * app's /hub, everyone else lands in /hub. */
export function defaultHomePathForRole(role: string): string {
  if (role === "super_admin") return "/admin/dashboard";
  if (role === "participant") return "/participant-portal";
  if (role === "practice_admin") return "/office";
  return "/hub";
}

/** Participants Portal pages and sign-in live under these prefixes. */
const PORTAL_PATH_PREFIXES = ["/participant-portal", "/portal/"];

export function isPortalPath(path: string): boolean {
  return PORTAL_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isSignInPath(path: string): boolean {
  return path.startsWith("/login") || path.startsWith("/portal/login");
}

/** Which sign-in page to send someone to — participants (or anyone on a
 * portal page) get the Participants Portal sign-in, everyone else the staff one. */
export function signInPathFor(currentPath: string, role?: string | null): string {
  return role === "participant" || isPortalPath(currentPath) ? "/portal/login" : "/login";
}

export function resolvePostLoginPath(userId: string, defaultPath = "/hub"): string {
  const restore = loadAuthRestoreContext();
  clearAuthRestoreContext();
  if (!restore?.path || isSignInPath(restore.path)) {
    return defaultPath;
  }
  // Never restore a participant into a staff page, or staff into the portal.
  if (isPortalPath(defaultPath) !== isPortalPath(restore.path)) {
    return defaultPath;
  }
  if (restore.userId && restore.userId !== userId) {
    return defaultPath;
  }
  return restore.path;
}

export function captureCurrentRestoreContext(userId?: string): void {
  if (typeof window === "undefined") return;
  const path = `${window.location.pathname}${window.location.search}`;
  if (isSignInPath(path)) return;
  saveAuthRestoreContext(path, userId);
}
