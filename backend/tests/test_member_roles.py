"""Several roles for one person (migration 280). The office roles nest (a
director can do everything a coordinator can, a coordinator everything a
practice coordinator can), so the only pairs allowed are support work plus
one office role. The person works as one role at a time; sign-in always
opens the main role; switching issues a token for another role they hold on
the same sign-in, so every per-role check still sees one role.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from backend.app.api import auth
from backend.app.core import security
from backend.app.core.security import create_access_token, decode_access_token
from backend.app.services import member_roles as mr

ORG = "00000000-0000-4000-8000-00000000000a"


def _request():
    """A plain web request (no cookies, cookie sign-in off)."""
    from unittest.mock import MagicMock

    req = MagicMock()
    req.headers = {}
    req.cookies = {}
    return req


def _run(coro):
    return asyncio.run(coro)


def _row(role, extras=()):
    return {"id": "m-1", "user_id": "u-1", "role": role, "extra_roles": list(extras)}


# ── Which pairs ──────────────────────────────────────────────────────────


def test_held_roles_main_first():
    assert mr.held_roles(_row("support_coordinator", ["support_worker"])) == ["support_coordinator", "support_worker"]
    assert mr.held_roles(None) == []


@pytest.mark.parametrize("bad", ["managing_director", "participant", "super_admin", "admin"])
def test_never_an_extra_role(bad):
    with pytest.raises(ValueError):
        mr.validate_extra_roles("support_worker", [bad], mr.EXTRA_ROLE_CHOICES)


@pytest.mark.parametrize("main,extra", [
    ("managing_director", "support_coordinator"),  # the director already does all of it
    ("managing_director", "practice_admin"),
    ("support_coordinator", "practice_admin"),
    ("practice_admin", "support_coordinator"),  # make coordinator the main role instead
])
def test_office_roles_dont_stack(main, extra):
    with pytest.raises(ValueError):
        mr.validate_extra_roles(main, [extra], mr.EXTRA_ROLE_CHOICES)


@pytest.mark.parametrize("main,extra", [
    ("managing_director", "support_worker"),
    ("support_coordinator", "support_worker"),
    ("practice_admin", "support_worker"),
    ("support_worker", "support_coordinator"),
    ("support_worker", "practice_admin"),
])
def test_support_work_plus_an_office_role(main, extra):
    assert mr.validate_extra_roles(main, [extra], mr.EXTRA_ROLE_CHOICES) == [extra]


def test_support_worker_takes_one_office_role():
    with pytest.raises(ValueError):
        mr.validate_extra_roles("support_worker", ["support_coordinator", "practice_admin"], mr.EXTRA_ROLE_CHOICES)


def test_practice_coordinator_needs_the_switch():
    with pytest.raises(ValueError):
        mr.validate_extra_roles("support_worker", ["practice_admin"], ("support_worker", "support_coordinator"))


def test_participants_hold_one_role():
    with pytest.raises(ValueError):
        mr.validate_extra_roles("participant", ["support_worker"], mr.EXTRA_ROLE_CHOICES)


def test_leftover_pairs_are_ignored():
    # Saved before the rule, or left over from a changed main role.
    assert mr._usable("managing_director", ["support_coordinator", "practice_admin"]) == []
    assert mr._usable("managing_director", ["support_worker"]) == ["support_worker"]
    assert mr._usable("support_worker", ["support_coordinator", "practice_admin"]) == ["support_coordinator"]


def test_sign_in_opens_the_main_role():
    src = (Path(__file__).resolve().parents[1] / "app" / "api" / "auth.py").read_text(encoding="utf-8")
    assert "sign_in_role" not in src and "last_role" not in src


def test_migration_280_constraints():
    sql = (Path(__file__).resolve().parents[1] / "supabase" / "migrations" / "280_member_extra_roles.sql").read_text()
    assert "ADD COLUMN IF NOT EXISTS extra_roles" in sql
    assert "'managing_director'" not in sql.split("organization_members_extra_roles_check CHECK")[1].split(";")[0]
    assert "NOT (role = ANY (extra_roles))" in sql
    assert "last_role" not in sql


# ── Switching ────────────────────────────────────────────────────────────


def _current(role="support_coordinator", minutes=30):
    token = create_access_token(
        {"sub": "u-1", "email": "a@example.com", "role": role, "account_type": "small_provider",
         "organization_id": ORG, "jti": "jti-1"},
        expires_delta=timedelta(minutes=minutes),
    )
    return decode_access_token(token)


def _switch(role, row, can=True, current=None):
    body = auth.SwitchRoleRequest(role=role)
    with patch.object(mr, "membership", return_value=row), \
         patch.object(mr, "can_work_as", return_value=can), \
         patch("backend.app.services.audit_service.log_action", new=AsyncMock(return_value=True)), \
         patch.object(auth, "get_me", new=AsyncMock(side_effect=lambda cu: {"user": {"role": cu["role"]}})):
        return _run(auth.switch_role(body, _request(), current or _current()))


def test_switch_issues_a_token_for_the_new_role_on_the_same_sign_in():
    current = _current(minutes=30)
    result = _switch("support_worker", _row("support_coordinator", ["support_worker"]), current=current)
    claims = decode_access_token(result["access_token"])
    assert claims["role"] == "support_worker"
    assert claims["jti"] == "jti-1"
    assert claims["sub"] == "u-1" and claims["organization_id"] == ORG
    # Same expiry, give or take the second it took: switching never extends a sign-in.
    assert abs(claims["exp"] - current["exp"]) <= 2
    assert result["user"]["role"] == "support_worker"


def test_cannot_switch_to_a_role_you_dont_hold():
    with pytest.raises(HTTPException) as e:
        _switch("managing_director", _row("support_coordinator", ["support_worker"]))
    assert e.value.status_code == 403


def test_cannot_switch_into_a_switched_off_role():
    with pytest.raises(HTTPException) as e:
        _switch("practice_admin", _row("support_worker", ["practice_admin"]), can=False, current=_current("support_worker"))
    assert e.value.status_code == 409


def test_only_a_finished_sign_in_can_switch():
    for extra in ({"reauth": True}, {"type": "mfa_challenge"}, {"jti": None}):
        current = {**_current(), **extra}
        with pytest.raises(HTTPException) as e:
            _switch("support_worker", _row("support_coordinator", ["support_worker"]), current=current)
        assert e.value.status_code == 401


def test_practice_coordinator_can_reach_the_switch_with_its_switch_off():
    with patch("backend.app.services.practice_admin_settings.is_enabled", return_value=False):
        assert _run(security.practice_admin_may_call("/api/auth/switch-role", {"organization_id": ORG}))


# ── /me reports the role being worked as ─────────────────────────────────


def _me(token_role, row):
    profile = {"role": row["role"], "organization_id": ORG, "full_name": "Alex"}
    with patch.object(auth, "_get_user_profile", new=AsyncMock(return_value=profile)), \
         patch.object(mr, "membership", return_value=row), \
         patch.object(auth, "member_branch_id", return_value=None):
        return _run(auth.get_me({"sub": "u-1", "role": token_role, "organization_id": ORG}))["user"]


def test_me_uses_the_token_role_while_held():
    user = _me("support_worker", _row("support_coordinator", ["support_worker"]))
    assert user["role"] == "support_worker"
    assert user["roles"] == ["support_coordinator", "support_worker"]
    assert user["primary_role"] == "support_coordinator"


def test_me_falls_back_to_the_main_role_once_taken_away():
    user = _me("support_worker", _row("support_coordinator", []))
    assert user["role"] == "support_coordinator"
    assert user["roles"] == ["support_coordinator"]


def test_director_with_old_coordinator_extra_has_no_switch():
    with patch.object(mr, "membership", return_value={**_row("managing_director"), "extra_roles": mr._usable("managing_director", ["support_coordinator"])}):
        assert auth._roles_fields("u-1", ORG, "managing_director")["roles"] == ["managing_director"]
