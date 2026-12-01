"""A sign-in token is only one from a finished sign-in. The MFA challenge
tokens login returns after the password step must not work as a sign-in,
or a password alone gets past the second factor for five minutes.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest
from fastapi import HTTPException

from backend.app.core import security
from backend.app.core.security import create_access_token

ORG = "00000000-0000-4000-8000-00000000000a"


def _run(coro):
    return asyncio.run(coro)


@pytest.mark.parametrize("kind", ["mfa_challenge", "mfa_challenge_native"])
def test_mfa_challenge_token_is_refused_everywhere(kind):
    from fastapi.security import HTTPAuthorizationCredentials
    from starlette.requests import Request

    token = create_access_token(
        {"sub": "u-1", "email": "a@example.com", "role": "managing_director", "organization_id": ORG, "type": kind},
        expires_delta=timedelta(minutes=5),
    )
    creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    request = Request({"type": "http", "path": "/api/participants", "headers": [], "method": "GET"})
    with pytest.raises(HTTPException) as e:
        _run(security.get_current_user(request, creds))
    assert e.value.status_code == 401
    assert _run(security.get_optional_user(request, creds)) is None


def test_normal_sign_in_token_still_works():
    from fastapi.security import HTTPAuthorizationCredentials
    from starlette.requests import Request

    token = create_access_token({"sub": "u-1", "role": "managing_director", "organization_id": ORG})
    creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    request = Request({"type": "http", "path": "/api/participants", "headers": [], "method": "GET"})
    assert _run(security.get_current_user(request, creds))["sub"] == "u-1"
