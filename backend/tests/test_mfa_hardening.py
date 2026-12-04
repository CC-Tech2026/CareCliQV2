"""Two-factor sign-in hardening: a limit on wrong codes, no code reuse, and
authenticator secrets encrypted at rest (old plain ones still work and get
encrypted on use).
"""
from __future__ import annotations

import asyncio
import base64
import os
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pyotp
import pytest
from fastapi import HTTPException

from backend.app.services import device_security_service as dss

KEY = base64.b64encode(b"k" * 32).decode()


@pytest.fixture(autouse=True)
def _clean_state():
    dss._mfa_failures.clear()
    dss._mfa_last_step.clear()
    yield
    dss._mfa_failures.clear()
    dss._mfa_last_step.clear()


class _Users:
    """A users table with one row, enough for the MFA helpers."""

    def __init__(self, row):
        self.row = row
        self.updates = []

    def table(self, name):
        q = MagicMock()
        parent = self

        def select(*_a, **_k):
            return q

        def update(values):
            parent.updates.append((name, values))
            if name == "users":
                parent.row.update(values)
            return q

        q.select.side_effect = select
        q.update.side_effect = update
        q.eq.return_value = q
        q.is_.return_value = q
        q.delete.return_value = q
        q.insert.return_value = q
        q.maybe_single.return_value = q
        q.limit.return_value = q
        q.execute.side_effect = lambda: SimpleNamespace(data=dict(parent.row) if name == "users" else [])
        return q


def _with_db(row):
    db = _Users(row)
    return db, patch.object(dss, "_admin", return_value=db)


# ── Wrong-code limit ─────────────────────────────────────────────────────


def test_five_wrong_codes_lock_the_code_step():
    for _ in range(dss.MFA_MAX_FAILURES):
        dss.mfa_attempt_allowed("u-1")
        dss.record_mfa_result("u-1", False)
    with pytest.raises(dss.MfaLocked) as locked:
        dss.mfa_attempt_allowed("u-1")
    assert 0 < locked.value.retry_after <= dss.MFA_LOCK_SECONDS
    # Another account isn't affected.
    dss.mfa_attempt_allowed("u-2")


def test_a_right_code_clears_earlier_wrong_ones():
    for _ in range(dss.MFA_MAX_FAILURES - 1):
        dss.record_mfa_result("u-1", False)
    dss.record_mfa_result("u-1", True)
    dss.record_mfa_result("u-1", False)
    dss.mfa_attempt_allowed("u-1")


def test_login_mfa_endpoint_refuses_even_the_right_code_once_locked():
    from backend.app.api import auth

    secret = pyotp.random_base32()
    for _ in range(dss.MFA_MAX_FAILURES):
        dss.record_mfa_result("u-1", False)
    body = auth.MfaLoginRequest(mfa_challenge_token="t", code=pyotp.TOTP(secret).now())
    with patch.object(auth, "decode_access_token", return_value={"type": "mfa_challenge", "sub": "u-1"}), \
         patch.object(dss, "verify_mfa_login", return_value=True) as verify:
        with pytest.raises(HTTPException) as e:
            asyncio.run(auth.login_mfa(body, MagicMock(headers={}), MagicMock()))
    assert e.value.status_code == 429
    assert "Retry-After" in e.value.headers
    verify.assert_not_called()


def test_login_mfa_endpoint_counts_wrong_codes():
    from backend.app.api import auth

    body = auth.MfaLoginRequest(mfa_challenge_token="t", code="000000")
    with patch.object(auth, "decode_access_token", return_value={"type": "mfa_challenge", "sub": "u-9"}), \
         patch.object(dss, "verify_mfa_login", return_value=False):
        for _ in range(dss.MFA_MAX_FAILURES):
            with pytest.raises(HTTPException) as e:
                asyncio.run(auth.login_mfa(body, MagicMock(headers={}), MagicMock()))
            assert e.value.status_code == 401
        with pytest.raises(HTTPException) as e:
            asyncio.run(auth.login_mfa(body, MagicMock(headers={}), MagicMock()))
    assert e.value.status_code == 429


def test_native_login_step_is_limited_too():
    from backend.app.api import auth_mfa

    for _ in range(dss.MFA_MAX_FAILURES):
        dss.record_mfa_result("u-1", False)
    body = auth_mfa.LoginMfaNativeRequest(mfa_challenge_token="t", factor_id="f", code="123456")
    payload = {"type": "mfa_challenge_native", "sub": "u-1", "supabase_access": "a", "supabase_refresh": "r"}
    with patch.object(auth_mfa, "decode_access_token", return_value=payload), \
         patch.object(auth_mfa.native_mfa, "challenge_and_verify_login") as verify:
        with pytest.raises(HTTPException) as e:
            asyncio.run(auth_mfa.login_mfa_native(body, MagicMock(headers={}), MagicMock()))
    assert e.value.status_code == 429
    verify.assert_not_called()


# ── No code reuse ────────────────────────────────────────────────────────


def test_the_same_code_cannot_sign_in_twice():
    secret = pyotp.random_base32()
    code = pyotp.TOTP(secret).now()
    _, patched = _with_db({"mfa_enabled": True, "mfa_method": "totp", "mfa_totp_secret": secret})
    with patched, patch.object(dss, "get_mfa_settings", return_value={"mfa_enabled": True, "mfa_method": "totp"}), \
         patch.object(dss, "_consume_recovery_code", return_value=False), \
         patch.dict(os.environ, {"PII_ENCRYPTION_KEY": ""}):
        assert dss.verify_mfa_login("u-1", code) is True
        assert dss.verify_mfa_login("u-1", code) is False


def test_wrong_and_malformed_codes_are_refused():
    secret = pyotp.random_base32()
    assert dss.verify_totp_code(secret, "12345") is False
    assert dss.verify_totp_code(secret, "abcdef") is False
    assert dss.verify_totp_code("", "123456") is False


# ── Secrets encrypted at rest ────────────────────────────────────────────


def test_enrolment_stores_the_secret_encrypted():
    row = {"mfa_pending_secret": None}
    db, patched = _with_db(row)
    with patched, patch.dict(os.environ, {"PII_ENCRYPTION_KEY": KEY}):
        started = dss.start_totp_enrollment("u-1", "a@example.com")
        assert row["mfa_pending_secret"].startswith("enc:") or row["mfa_pending_secret"] != started["secret"]
        assert started["secret"] not in row["mfa_pending_secret"]
        with patch.object(dss, "_generate_recovery_codes", return_value=["X"]):
            dss.complete_totp_enrollment("u-1", pyotp.TOTP(started["secret"]).now())
    assert row["mfa_totp_secret"] != started["secret"]
    assert started["secret"] not in row["mfa_totp_secret"]
    assert row["mfa_pending_secret"] is None and row["mfa_enabled"] is True


def test_an_old_plain_secret_still_works_and_is_encrypted_on_use():
    secret = pyotp.random_base32()
    row = {"mfa_enabled": True, "mfa_method": "totp", "mfa_totp_secret": secret}
    db, patched = _with_db(row)
    with patched, patch.object(dss, "get_mfa_settings", return_value={"mfa_enabled": True, "mfa_method": "totp"}), \
         patch.dict(os.environ, {"PII_ENCRYPTION_KEY": KEY}):
        assert dss.verify_mfa_login("u-1", pyotp.TOTP(secret).now()) is True
        assert row["mfa_totp_secret"] != secret
        assert dss._open_secret(row["mfa_totp_secret"]) == secret


def test_without_a_usable_key_secrets_are_stored_as_before():
    with patch.dict(os.environ, {"PII_ENCRYPTION_KEY": ""}):
        assert dss._seal_secret("ABC") == "ABC"
