"""Who can invite whom (decided 2026-12-02): the director any role and a
second director; a practice coordinator practitioners and office staff;
someone with the director's staff-invitations grant the usual roles; and
CareCliQ staff anyone, from the admin console.
"""
from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import BackgroundTasks, HTTPException

from backend.app.api import admin, invitations as inv
from backend.app.core import security

ORG = "00000000-0000-4000-8000-00000000000a"
MD = {"sub": "md-1", "role": "managing_director", "organization_id": ORG}
PADMIN = {"sub": "pa-1", "role": "practice_admin", "organization_id": ORG}
COORD = {"sub": "co-1", "role": "support_coordinator", "organization_id": ORG}
WORKER = {"sub": "sw-1", "role": "support_worker", "organization_id": ORG}
SUPER = {"sub": "sa-1", "role": "super_admin"}
BASE = ("support_worker", "support_coordinator", "practice_admin")


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def _org_roles():
    with patch.object(inv, "invite_roles_for", return_value=BASE), \
         patch.object(inv, "get_supabase_admin", return_value=MagicMock()):
        yield


def _grant(on: bool):
    return patch.object(inv, "has_active_grant", return_value=on)


def _office_on(on: bool):
    return patch("backend.app.core.access.practice_admin_active", return_value=on)


# ── The rule ─────────────────────────────────────────────────────────────


def test_director_can_invite_everyone_and_another_director():
    with _grant(False):
        assert inv.roles_user_can_invite(MD) == (*BASE, "managing_director")


def test_practice_coordinator_invites_practitioners_and_office_staff_only():
    with _grant(False), _office_on(True):
        assert inv.roles_user_can_invite(PADMIN) == ("support_coordinator", "practice_admin")
    with _grant(False), _office_on(False):
        assert inv.roles_user_can_invite(PADMIN) == ()


def test_grant_holder_never_invites_a_director():
    with _grant(True):
        assert "managing_director" not in inv.roles_user_can_invite(COORD)
    with _grant(False):
        assert inv.roles_user_can_invite(COORD) == ()
        assert inv.roles_user_can_invite(WORKER) == ()


# ── Creating ─────────────────────────────────────────────────────────────


def _create(user, role):
    body = inv.InviteCreateRequest(email="New.Person@Example.com", role=role)
    issued = {"id": "inv-1", "email": "new.person@example.com", "role": role}
    with patch.object(inv, "require_recent_reauth"), \
         patch.object(inv, "issue_invitation", return_value=issued) as issue, \
         patch.object(inv.audit_service, "log_action", new=AsyncMock(return_value=True)) as audit:
        out = _run(inv.create_invite(body, BackgroundTasks(), MagicMock(), user))
    return out, issue, audit


@pytest.mark.parametrize("role", ["support_worker", "managing_director"])
def test_practice_coordinator_refused_outside_their_roles(role):
    with _grant(False), _office_on(True):
        with pytest.raises(HTTPException) as e:
            _create(PADMIN, role)
    assert e.value.status_code == 403


def test_practice_coordinator_invites_a_practitioner():
    with _grant(False), _office_on(True):
        out, issue, _ = _create(PADMIN, "support_coordinator")
    assert out["id"] == "inv-1"
    assert issue.call_args.kwargs["invited_by"] == "pa-1"


def test_director_invites_a_second_director_and_it_is_audited():
    with _grant(False):
        _, issue, audit = _create(MD, "managing_director")
    assert issue.call_args.kwargs["role"] == "managing_director"
    assert audit.call_args.kwargs["action_type"] == "invitation.director_invited"


def test_grant_holder_cannot_invite_a_director():
    with _grant(True):
        with pytest.raises(HTTPException) as e:
            _create(COORD, "managing_director")
    assert e.value.status_code == 403


def test_nobody_else_invites():
    with _grant(False):
        with pytest.raises(HTTPException) as e:
            _create(WORKER, "support_worker")
    assert e.value.status_code == 403


def test_practice_coordinator_cannot_cancel_a_support_worker_invite():
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = [{"role": "support_worker"}]
    with _grant(False), _office_on(True), patch.object(inv, "get_supabase_admin", return_value=db), \
         patch.object(inv, "require_recent_reauth"):
        with pytest.raises(HTTPException) as e:
            _run(inv.revoke_invite("inv-9", MagicMock(), PADMIN))
    assert e.value.status_code == 403


def test_gate_opens_invitations_to_the_practice_coordinator():
    with patch("backend.app.services.practice_admin_settings.is_enabled", return_value=True):
        for path in ("/api/invitations/create", "/api/invitations/list", "/api/invitations/members",
                     "/api/invitations/revoke/x", "/api/invitations/x/link"):
            assert _run(security.practice_admin_may_call(path, PADMIN)), path
        # Changing anyone's role or removing them stays closed.
        for path in ("/api/invitations/members/x/role", "/api/invitations/members/x"):
            assert not _run(security.practice_admin_may_call(path, PADMIN)), path
    with patch("backend.app.services.practice_admin_settings.is_enabled", return_value=False):
        assert _run(security.practice_admin_may_call("/api/security/reauthenticate", PADMIN))


# ── CareCliQ admin console ───────────────────────────────────────────────


def _admin_db(existing_user=False):
    db = MagicMock()
    users = MagicMock()
    users.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [{"id": "u"}] if existing_user else []
    db.table.side_effect = lambda name: users if name == "users" else MagicMock()
    return db


def _admin_invite(user, role="managing_director", status="active", existing_user=False):
    body = admin.AdminInviteBody(email="Co.Owner@Example.com", role=role, reason="Practice asked to add a co-owner")
    with patch.object(admin, "_require_org", return_value={"organization_id": ORG, "status": status}), \
         patch.object(admin, "get_supabase_admin", return_value=_admin_db(existing_user)), \
         patch.object(inv, "issue_invitation", return_value={"id": "inv-2", "email": "co.owner@example.com", "role": role, "token": "secret", "expires_at": "x"}) as issue, \
         patch.object(admin, "_log_admin", new=AsyncMock()) as log:
        out = _run(admin.invite_into_organization(ORG, body, BackgroundTasks(), user))
    return out, issue, log


def test_admin_console_invites_a_second_director_without_exposing_the_link():
    out, issue, log = _admin_invite(SUPER)
    assert issue.call_args.kwargs["invited_by"] is None
    assert issue.call_args.kwargs["org_id"] == ORG
    assert "token" not in out
    assert log.call_args.args[0] == "invitation.sent"


def test_admin_console_is_super_admin_only():
    with pytest.raises(HTTPException) as e:
        _admin_invite(MD)
    assert e.value.status_code == 403


@pytest.mark.parametrize("kwargs", [{"status": "suspended"}, {"existing_user": True}])
def test_admin_console_refuses(kwargs):
    with pytest.raises(HTTPException) as e:
        _admin_invite(SUPER, **kwargs)
    assert e.value.status_code == 409
