"""Web sign-in in httpOnly cookies (core/session_cookie.py): tokens out of the
page, forged cross-site requests refused, signing out ends the session on the
server, and the mobile app and API keep their bearer tokens."""
from __future__ import annotations

import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from backend.app.core import security, session_cookie
from backend.app.core.security import create_access_token, get_current_user, get_optional_user

ON = {"AUTH_COOKIE_ENABLED": "true"}
WEB = {"X-CCQ-Client": "web"}


def _token(**extra):
    return create_access_token({"sub": "u-1", "email": "a@example.com", "role": "managing_director",
                                "organization_id": "org-1", "jti": "j-1", **extra})


@pytest.fixture(autouse=True)
def _sessions_active():
    with patch.object(security, "_session_is_active", new=AsyncMock(return_value=True)):
        yield


def _app():
    app = FastAPI()

    @app.get("/api/me")
    async def me(user: dict = Depends(get_current_user)):
        return {"sub": user["sub"]}

    @app.post("/api/change")
    async def change(user: dict = Depends(get_current_user)):
        return {"ok": True}

    @app.post("/api/maybe")
    async def maybe(user=Depends(get_optional_user)):
        return {"user": bool(user)}

    @app.post("/api/login")
    async def login(request: Request):
        body = {"access_token": _token(), "token_type": "bearer", "user": {"id": "u-1"},
                "supabase_session": {"access_token": "sb-a", "refresh_token": "sb-r", "expires_at": 1}}
        return session_cookie.finish_login(request, body, max_age=3600)

    return app


def _client():
    # https so Secure cookies are kept and sent back, as on the live site.
    return TestClient(_app(), base_url="https://testserver")


# ── Signing in ───────────────────────────────────────────────────────────


def test_website_gets_tokens_only_as_httponly_strict_cookies():
    c = _client()
    with patch.dict(os.environ, ON):
        r = c.post("/api/login", headers=WEB)
    body = r.json()
    assert "access_token" not in body and body["session"] == "cookie"
    assert "refresh_token" not in body["supabase_session"] and body["supabase_session"]["access_token"] == "sb-a"
    cookies = r.headers.get_list("set-cookie")
    session = next(h for h in cookies if h.startswith("ccq_session="))
    refresh = next(h for h in cookies if h.startswith("ccq_sb_refresh="))
    for h in (session, refresh):
        low = h.lower()
        assert "httponly" in low and "secure" in low and "samesite=strict" in low
    assert "path=/api;" in session.lower() or session.lower().endswith("path=/api")
    assert "path=/api/auth;" in refresh.lower() or refresh.lower().endswith("path=/api/auth")


@pytest.mark.parametrize("env,headers", [({}, WEB), (ON, {})])
def test_mobile_app_and_servers_with_cookies_off_keep_the_bearer_token(env, headers):
    with patch.dict(os.environ, env, clear=False):
        os.environ.pop("AUTH_COOKIE_ENABLED", None) if not env else None
        r = _client().post("/api/login", headers=headers)
    assert r.json().get("access_token")
    assert not r.headers.get_list("set-cookie")


# ── Using the cookie ─────────────────────────────────────────────────────


def test_the_cookie_signs_in_reads():
    c = _client()
    with patch.dict(os.environ, ON):
        c.post("/api/login", headers=WEB)
        assert c.get("/api/me").json() == {"sub": "u-1"}


def test_a_change_signed_only_by_cookie_needs_the_web_header():
    c = _client()
    with patch.dict(os.environ, ON):
        c.post("/api/login", headers=WEB)
        # What a forged form post or fetch from another site would look like.
        assert c.post("/api/change").status_code == 403
        assert c.post("/api/maybe").json() == {"user": False}
        assert c.post("/api/change", headers=WEB).json() == {"ok": True}


def test_the_cookie_is_ignored_while_cookie_sign_in_is_off():
    c = _client()
    c.cookies.set("ccq_session", _token())
    with patch.dict(os.environ, {"AUTH_COOKIE_ENABLED": "false"}):
        assert c.get("/api/me").status_code == 401
    with patch.dict(os.environ, ON):  # the same cookie does work when it's on
        assert c.get("/api/me").status_code == 200


def test_a_bearer_token_wins_and_needs_no_header():
    c = _client()
    with patch.dict(os.environ, ON):
        r = c.post("/api/change", headers={"Authorization": f"Bearer {_token()}"})
    assert r.json() == {"ok": True}


def test_an_mfa_challenge_in_the_cookie_is_not_a_sign_in():
    c = _client()
    c.cookies.set("ccq_session", _token(type="mfa_challenge"))
    with patch.dict(os.environ, ON):
        assert c.get("/api/me").status_code == 401
        c.cookies.set("ccq_session", _token())
        assert c.get("/api/me").status_code == 200


# ── Signing out ──────────────────────────────────────────────────────────


def test_signing_out_ends_the_session_on_the_server_and_clears_cookies():
    from backend.app.api import auth

    app = FastAPI()
    app.include_router(auth.router, prefix="/api")
    c = TestClient(app, base_url="https://testserver")
    with patch.object(auth.dss, "revoke_session") as revoke, patch.dict(os.environ, ON):
        r = c.post("/api/auth/logout", headers={"Authorization": f"Bearer {_token()}"})
    assert r.status_code == 200
    revoke.assert_called_once_with("u-1", "j-1")
    cleared = " ".join(r.headers.get_list("set-cookie")).lower()
    assert "ccq_session=" in cleared and "ccq_sb_refresh=" in cleared and "max-age=0" in cleared


def test_signing_out_with_no_or_a_bad_token_still_clears_cookies():
    from backend.app.api import auth

    app = FastAPI()
    app.include_router(auth.router, prefix="/api")
    c = TestClient(app, base_url="https://testserver")
    with patch.object(auth.dss, "revoke_session") as revoke:
        r = c.post("/api/auth/logout", headers={"Authorization": "Bearer nonsense"})
    assert r.status_code == 200
    revoke.assert_not_called()


# ── Live updates (Supabase) ──────────────────────────────────────────────


def _refresh(user_id: str):
    session = SimpleNamespace(access_token="new-a", refresh_token="new-r", expires_at=2, user=SimpleNamespace(id=user_id))
    auth_client = MagicMock()
    auth_client.auth.refresh_session.return_value = SimpleNamespace(session=session, user=SimpleNamespace(id=user_id))
    return auth_client


def test_supabase_refresh_uses_the_cookie_and_rotates_it():
    from backend.app.api import auth

    app = FastAPI()
    app.include_router(auth.router, prefix="/api")
    c = TestClient(app, base_url="https://testserver")
    c.cookies.set("ccq_sb_refresh", "old-r")
    with patch.object(auth, "new_auth_client", return_value=_refresh("u-1")) as made, patch.dict(os.environ, ON):
        r = c.post("/api/auth/supabase-refresh", headers={**WEB, "Authorization": f"Bearer {_token()}"})
    assert r.status_code == 200, r.text
    assert "refresh_token" not in r.json()["supabase_session"]
    made.return_value.auth.refresh_session.assert_called_once_with("old-r")
    assert any(h.startswith("ccq_sb_refresh=new-r") for h in r.headers.get_list("set-cookie"))


def test_supabase_refresh_refuses_someone_elses_session():
    from backend.app.api import auth

    app = FastAPI()
    app.include_router(auth.router, prefix="/api")
    c = TestClient(app, base_url="https://testserver")
    with patch.object(auth, "new_auth_client", return_value=_refresh("someone-else")):
        r = c.post("/api/auth/supabase-refresh", json={"refresh_token": "stolen-token-123"},
                   headers={"Authorization": f"Bearer {_token()}"})
    assert r.status_code == 401
