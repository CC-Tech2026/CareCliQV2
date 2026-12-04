import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { jsonFetch } from "@/services/http";
import {
  COOKIE_SESSION,
  persistSupabaseSession,
  readStoredSession,
  readStoredSupabaseSession,
  type StoredSupabaseSession,
} from "@/lib/auth-session";
import { getRememberDevicePreference } from "@/lib/auth-session";

/**
 * The browser's Supabase connection is only used for live updates.
 *
 * Two ways it's signed in:
 * - Bearer sign-in (mobile-style, and servers with cookie sign-in off): the
 *   access + refresh tokens come back from sign-in and are kept in storage.
 * - Cookie sign-in (core/session_cookie.py): the refresh token stays in an
 *   httpOnly cookie on the API. The page only ever holds the 1-hour access
 *   token, in memory, and asks the API for a fresh one before it runs out.
 */
let client: SupabaseClient | null = null;
let appliedSessionFingerprint: string | null = null;
/** Cookie sign-in: the current access token, never written to storage. */
let memorySession: { access_token: string; expires_at: number | null } | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function sessionFingerprint(session: StoredSupabaseSession | { access_token: string; refresh_token?: string }): string {
  return `${session.access_token}:${session.refresh_token ?? ""}`;
}

function cookieSignIn(): boolean {
  return readStoredSession().token === COOKIE_SESSION;
}

export function clearAppliedSupabaseSession(): void {
  appliedSessionFingerprint = null;
  memorySession = null;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

function supabaseUrl(): string | undefined {
  const value = import.meta.env.SUPABASE_URL;
  return value?.trim() || undefined;
}

function supabaseAnonKey(): string | undefined {
  const value = import.meta.env.SUPABASE_ANON_KEY;
  return value?.trim() || undefined;
}

export function isSupabaseRealtimeConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseAnonKey());
}

export function getSupabaseClient(): SupabaseClient | null {
  const url = supabaseUrl();
  const key = supabaseAnonKey();
  if (!url || !key) return null;
  if (!client) {
    client = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      realtime: {
        params: { eventsPerSecond: 10 },
      },
    });
  }
  return client;
}

/** The current Supabase access token (either sign-in), for the two-factor endpoints. */
export function currentSupabaseAccessToken(): string | null {
  return memorySession?.access_token ?? readStoredSupabaseSession()?.access_token ?? null;
}

function scheduleCookieRefresh(expiresAt: number | null): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  if (!expiresAt) return;
  // Five minutes before it runs out (at least 30 seconds from now).
  const wait = Math.max(30_000, expiresAt * 1000 - Date.now() - 5 * 60_000);
  refreshTimer = setTimeout(() => {
    if (cookieSignIn()) void refreshSupabaseSessionViaApi();
  }, wait);
}

export async function applySupabaseSession(
  session: { access_token: string; refresh_token?: string; expires_at?: number | null },
): Promise<boolean> {
  const sb = getSupabaseClient();
  if (!sb) return false;
  const fingerprint = sessionFingerprint(session);
  if (appliedSessionFingerprint === fingerprint) return true;
  if (!session.refresh_token) {
    // Cookie sign-in: only the access token is here; live updates use it directly.
    memorySession = { access_token: session.access_token, expires_at: session.expires_at ?? null };
    await sb.realtime.setAuth(session.access_token);
    appliedSessionFingerprint = fingerprint;
    scheduleCookieRefresh(session.expires_at ?? null);
    return true;
  }
  const { error } = await sb.auth.setSession({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  });
  if (!error) appliedSessionFingerprint = fingerprint;
  return !error;
}

async function refreshSupabaseSessionViaApi(refreshToken?: string): Promise<boolean> {
  try {
    const data = await jsonFetch<{ supabase_session?: StoredSupabaseSession }>("/api/auth/supabase-refresh", {
      method: "POST",
      // Cookie sign-in sends nothing: the API reads its httpOnly cookie.
      body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
    });
    if (!data.supabase_session) return false;
    if (data.supabase_session.refresh_token) {
      persistSupabaseSession(data.supabase_session, getRememberDevicePreference());
    }
    return applySupabaseSession(data.supabase_session);
  } catch {
    return false;
  }
}

export async function restoreSupabaseSession(): Promise<boolean> {
  if (cookieSignIn()) {
    const expiresMs = memorySession?.expires_at ? memorySession.expires_at * 1000 : null;
    if (memorySession && (!expiresMs || expiresMs > Date.now() + 60_000)) {
      return applySupabaseSession(memorySession);
    }
    return refreshSupabaseSessionViaApi();
  }

  const stored = readStoredSupabaseSession();
  if (!stored) return false;

  const expiresMs = stored.expires_at ? stored.expires_at * 1000 : null;
  if (expiresMs && expiresMs < Date.now() + 60_000) {
    return refreshSupabaseSessionViaApi(stored.refresh_token);
  }
  return applySupabaseSession(stored);
}

export async function storeAndApplySupabaseSession(
  session: { access_token: string; refresh_token?: string; expires_at?: number | null },
  rememberDevice: boolean,
): Promise<boolean> {
  // Only a full session (bearer sign-in) is kept in storage; with cookie
  // sign-in there's no refresh token here, and the access token stays in memory.
  if (session.refresh_token) {
    persistSupabaseSession(session as StoredSupabaseSession, rememberDevice);
  }
  return applySupabaseSession(session);
}
