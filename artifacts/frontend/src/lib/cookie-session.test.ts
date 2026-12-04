import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  COOKIE_SESSION,
  bearerHeader,
  bearerToken,
  persistAuthSession,
  readStoredSession,
  sessionTokenFrom,
} from "./auth-session";
import { apiFetch } from "./api-fetch";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

it("reads a sign-in from either response shape", () => {
  expect(sessionTokenFrom({ access_token: "jwt" })).toBe("jwt");
  expect(sessionTokenFrom({ session: "cookie" })).toBe(COOKIE_SESSION);
  expect(sessionTokenFrom({})).toBeNull();
  expect(sessionTokenFrom(null)).toBeNull();
});

it("never sends the cookie marker as a bearer token", () => {
  expect(bearerToken(COOKIE_SESSION)).toBeNull();
  expect(bearerHeader(COOKIE_SESSION)).toEqual({});
  expect(bearerHeader("jwt")).toEqual({ Authorization: "Bearer jwt" });
  expect(bearerHeader(null)).toEqual({});
});

it("keeps no token in storage with cookie sign-in", () => {
  persistAuthSession(COOKIE_SESSION, JSON.stringify({ id: "u1" }), true);
  expect(readStoredSession().token).toBe(COOKIE_SESSION);
  const everything = JSON.stringify({ ...localStorage, ...sessionStorage });
  expect(everything).not.toMatch(/eyJ/); // no JWT anywhere
});

function captureFetch() {
  const calls: { init: RequestInit; headers: Headers }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    calls.push({ init: init ?? {}, headers: new Headers(init?.headers) });
    return new Response("{}", { status: 200 });
  });
  return calls;
}

it("cookie sign-in: requests carry cookies and the web header, no Authorization", async () => {
  persistAuthSession(COOKIE_SESSION, JSON.stringify({ id: "u1" }), true);
  const calls = captureFetch();
  await apiFetch("/api/anything", { method: "POST" });
  expect(calls[0].init.credentials).toBe("include");
  expect(calls[0].headers.get("x-ccq-client")).toBe("web");
  expect(calls[0].headers.get("authorization")).toBeNull();
});

it("bearer sign-in still sends the token", async () => {
  persistAuthSession("real.jwt.token", JSON.stringify({ id: "u1" }), false);
  const calls = captureFetch();
  await apiFetch("/api/anything");
  expect(calls[0].headers.get("authorization")).toBe("Bearer real.jwt.token");
  expect(calls[0].headers.get("x-ccq-client")).toBe("web");
});
