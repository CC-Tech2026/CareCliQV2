"""Web sign-in held in httpOnly cookies instead of browser storage.

A script injected into the page can read localStorage, so a stolen sign-in
token could be used from anywhere. With cookies on, the website never sees its
tokens:

- ccq_session: the CareCliQ sign-in token (httpOnly, Secure, SameSite=Strict,
  path /api). Sent with every API call from the CareCliQ site.
- ccq_sb_refresh: the long-lived Supabase refresh token, path /api/auth
  only (refreshing it, and the two-factor endpoints that need it). The
  browser keeps just the 1-hour Supabase
  access token in memory, for live updates.

Forged requests: a request signed in by cookie that changes anything must also
carry `X-CCQ-Client: web`. Browsers only let another site send a custom header
after a CORS check, which the API refuses for anything but its own website, and
SameSite=Strict keeps the cookie off other sites' requests anyway.

Opt-in per server (AUTH_COOKIE_ENABLED=true), and only for callers that ask
(`X-CCQ-Client: web`): the mobile app and the public API keep their bearer
tokens. A bearer token, when sent, always wins over the cookie.
"""

from __future__ import annotations

import os
from typing import Any, Optional

from fastapi import Request
from fastapi.responses import JSONResponse

SESSION_COOKIE = "ccq_session"
SB_REFRESH_COOKIE = "ccq_sb_refresh"
CLIENT_HEADER = "x-ccq-client"
SESSION_PATH = "/api"
SB_REFRESH_PATH = "/api/auth"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def enabled() -> bool:
    return os.environ.get("AUTH_COOKIE_ENABLED", "false").strip().lower() == "true"


def _secure() -> bool:
    # Only a local http development server should ever turn this off.
    return os.environ.get("AUTH_COOKIE_SECURE", "true").strip().lower() != "false"


def is_web_client(request: Request) -> bool:
    return request.headers.get(CLIENT_HEADER, "").strip().lower() == "web"


def wants_cookie(request: Request) -> bool:
    return enabled() and is_web_client(request)


def request_token(request: Request, bearer: Optional[str] = None) -> tuple[Optional[str], Optional[str]]:
    """The sign-in token and where it came from ("bearer" or "cookie")."""
    if bearer:
        return bearer, "bearer"
    if not bearer:
        header = request.headers.get("authorization", "")
        if header[:7].lower() == "bearer ":
            token = header[7:].strip()
            if token:
                return token, "bearer"
    if enabled():
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            return token, "cookie"
    return None, None


def cookie_request_allowed(request: Request) -> bool:
    """A cookie-signed request may change things only with the web client header."""
    return request.method.upper() in SAFE_METHODS or is_web_client(request)


def _set(response: Any, name: str, value: str, *, path: str, max_age: Optional[int]) -> None:
    response.set_cookie(
        key=name,
        value=value,
        max_age=max_age,
        path=path,
        secure=_secure(),
        httponly=True,
        samesite="strict",
    )


def clear_cookies(response: Any) -> None:
    for name, path in ((SESSION_COOKIE, SESSION_PATH), (SB_REFRESH_COOKIE, SB_REFRESH_PATH)):
        response.delete_cookie(key=name, path=path, secure=_secure(), httponly=True, samesite="strict")


def finish_login(request: Request, body: dict, *, max_age: Optional[int]) -> Any:
    """The sign-in response. For the website with cookies on: the tokens go
    into cookies and out of the body. Everyone else gets the body unchanged.

    max_age None makes them session cookies (gone when the browser closes),
    matching "don't remember this device"."""
    if not wants_cookie(request) or not body.get("access_token"):
        return body
    out = {k: v for k, v in body.items() if k != "access_token"}
    out["session"] = "cookie"
    sb = out.get("supabase_session")
    refresh = None
    if isinstance(sb, dict) and sb.get("refresh_token"):
        refresh = sb["refresh_token"]
        out["supabase_session"] = {k: v for k, v in sb.items() if k != "refresh_token"}
    response = JSONResponse(out)
    _set(response, SESSION_COOKIE, body["access_token"], path=SESSION_PATH, max_age=max_age)
    if refresh:
        _set(response, SB_REFRESH_COOKIE, refresh, path=SB_REFRESH_PATH, max_age=max_age)
    return response


def supabase_refresh_response(
    request: Request, session_payload: dict, *, max_age: Optional[int], extra: Optional[dict] = None,
) -> Any:
    """A refreshed Supabase session: for the website with cookies on, the new
    refresh token goes back into its cookie and out of the body."""
    if not wants_cookie(request):
        return {**(extra or {}), "supabase_session": session_payload}
    out = {k: v for k, v in session_payload.items() if k != "refresh_token"}
    response = JSONResponse({**(extra or {}), "supabase_session": out})
    if session_payload.get("refresh_token"):
        _set(response, SB_REFRESH_COOKIE, session_payload["refresh_token"], path=SB_REFRESH_PATH, max_age=max_age)
    return response
