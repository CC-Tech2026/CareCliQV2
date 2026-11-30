"""Step 2 of docs/roles/practice_admin_plan.md: the practice_admin role
exists, gets nothing while its organisation's switch is off, never gets
clinical or org-wide access through the old helpers, and the new office
helpers give every existing role exactly what has_org_wide_access() does.
"""
from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from backend.app.api import chatbox
from backend.app.core import access
from backend.app.services import practice_admin_settings as pas

ORG_A = "00000000-0000-4000-8000-00000000000a"
ORG_B = "00000000-0000-4000-8000-00000000000b"

PADMIN = {"sub": "pa-1", "role": "practice_admin", "organization_id": ORG_A}
OFFICE_HELPERS = (
    access.can_manage_intake,
    access.can_schedule,
    access.can_manage_billing,
    access.can_view_compliance_dates,
)
EXISTING_ROLES = (
    "managing_director", "support_coordinator", "support_worker",
    "super_admin", "participant", "allied_health", "admin", None,
)


@pytest.fixture(autouse=True)
def _clear_switch_cache():
    pas.forget()
    yield
    pas.forget()


def _switch(on: bool):
    return patch.object(pas, "is_enabled", return_value=on)


# ── The role itself ──────────────────────────────────────────────────────


def test_practice_admin_is_valid_but_not_a_coordinator_or_director():
    assert "practice_admin" in access.VALID_ROLES
    assert "practice_admin" not in access.COORDINATOR_ROLES
    assert "practice_admin" not in access.EXECUTIVE_ROLES
    assert access.is_practice_admin(PADMIN) is True
    assert access.is_coordinator_role(PADMIN) is False
    assert access.is_managing_director(PADMIN) is False
    assert access.is_support_worker(PADMIN) is False


@pytest.mark.parametrize("on", [True, False])
def test_practice_admin_never_gets_org_wide_or_record_access_from_old_helpers(on):
    participant = {"id": "p1", "organization_id": ORG_A, "created_by": "pa-1", "owner_user_id": "pa-1"}
    session = {"id": "s1", "organization_id": ORG_A, "patient_id": "p1", "created_by": "pa-1", "user_id": "pa-1"}
    with _switch(on):
        assert access.has_org_wide_access(PADMIN) is False
        assert access.can_access_participant(participant, PADMIN) is False
        assert access.can_access_session(session, PADMIN, participant) is False


@pytest.mark.parametrize("on", [True, False])
def test_practice_admin_cannot_use_quill(on):
    with _switch(on), pytest.raises(HTTPException) as exc:
        chatbox._require_quill_access(PADMIN)
    assert exc.value.status_code == 403


# ── The org switch ───────────────────────────────────────────────────────


def test_switch_off_means_no_office_access():
    with _switch(False):
        assert access.practice_admin_active(PADMIN) is False
        for helper in OFFICE_HELPERS:
            assert helper(PADMIN) is False, helper.__name__


def test_switch_on_gives_office_access():
    with _switch(True):
        assert access.practice_admin_active(PADMIN) is True
        for helper in OFFICE_HELPERS:
            assert helper(PADMIN) is True, helper.__name__


def test_switch_is_read_for_the_users_own_organisation():
    with patch.object(pas, "is_enabled", side_effect=lambda org: org == ORG_B) as enabled:
        assert access.practice_admin_active(PADMIN) is False
    enabled.assert_called_once_with(ORG_A)


# ── Clinical view needs the director's grant ─────────────────────────────


def test_clinical_view_needs_switch_and_grant():
    db = MagicMock()
    with _switch(True), patch.object(access, "has_active_grant", return_value=False):
        assert access.can_view_clinical(PADMIN, db) is False
    with _switch(True), patch.object(access, "has_active_grant", return_value=True) as grant:
        assert access.can_view_clinical(PADMIN, db) is True
    grant.assert_called_once_with(PADMIN, "clinical_view", db)
    with _switch(False), patch.object(access, "has_active_grant", return_value=True):
        assert access.can_view_clinical(PADMIN, db) is False


# ── Nothing changes for existing roles ───────────────────────────────────


@pytest.mark.parametrize("role", EXISTING_ROLES)
@pytest.mark.parametrize("on", [True, False])
def test_new_helpers_equal_has_org_wide_access_for_every_other_role(role, on):
    user = {"sub": "u-1", "role": role, "organization_id": ORG_A}
    with _switch(on), patch.object(access, "has_active_grant", return_value=True):
        expected = access.has_org_wide_access(user)
        for helper in OFFICE_HELPERS:
            assert helper(user) is expected, (helper.__name__, role)
        assert access.can_view_clinical(user, MagicMock()) is expected
        assert access.practice_admin_active(user) is False


def test_switch_is_never_looked_up_for_other_roles():
    with patch.object(pas, "is_enabled") as enabled:
        for role in EXISTING_ROLES:
            user = {"sub": "u-1", "role": role, "organization_id": ORG_A}
            for helper in OFFICE_HELPERS:
                helper(user)
    enabled.assert_not_called()


# ── Switch lookup ────────────────────────────────────────────────────────


def _db_returning(rows=None, error=None):
    db = MagicMock()
    execute = db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute
    if error:
        execute.side_effect = error
    else:
        execute.return_value.data = rows
    return db


@pytest.mark.parametrize(
    "rows,error,expected",
    [
        ([{"practice_admin_enabled": True}], None, True),
        ([{"practice_admin_enabled": False}], None, False),
        ([{}], None, False),
        ([], None, False),
        (None, RuntimeError("column organizations.practice_admin_enabled does not exist"), False),
    ],
)
def test_is_enabled_fails_closed(rows, error, expected):
    db = _db_returning(rows, error)
    with patch("backend.app.services.supabase_client.get_supabase_admin", return_value=db):
        assert pas.is_enabled(ORG_A) is expected


def test_is_enabled_without_an_organisation_is_off():
    assert pas.is_enabled(None) is False
    assert pas.is_enabled("") is False


def test_is_enabled_is_cached_until_forgotten():
    db = _db_returning([{"practice_admin_enabled": True}])
    with patch("backend.app.services.supabase_client.get_supabase_admin", return_value=db):
        assert pas.is_enabled(ORG_A) is True
        assert pas.is_enabled(ORG_A) is True
        assert db.table.call_count == 1
        pas.forget(ORG_A)
        assert pas.is_enabled(ORG_A) is True
        assert db.table.call_count == 2


# ── Role labels ──────────────────────────────────────────────────────────


def test_role_label_defaults_and_custom_names():
    assert pas.role_label("practice_admin") == "Practice coordinator"
    assert pas.role_label("practice_admin", {"practice_admin": "Client Services Officer"}) == "Client Services Officer"
    assert pas.role_label("practice_admin", {"practice_admin": "   "}) == "Practice coordinator"
    assert pas.role_label("support_coordinator", {"practice_admin": "X"}) == "Support coordinator"
    assert pas.role_label("something_new") == "Something new"
    assert pas.role_label("practice_admin", "not a dict") == "Practice coordinator"


def test_clean_role_labels():
    assert pas.clean_role_labels({"practice_admin": "  Client   Services Officer "}) == {
        "practice_admin": "Client Services Officer"
    }
    assert pas.clean_role_labels({"practice_admin": "", "support_worker": None}) == {}
    with pytest.raises(ValueError):
        pas.clean_role_labels({"super_admin": "Boss"})
    with pytest.raises(ValueError):
        pas.clean_role_labels({"practice_admin": "x" * 41})
    with pytest.raises(ValueError):
        pas.clean_role_labels({"practice_admin": "<b>Admin</b>"})
    with pytest.raises(ValueError):
        pas.clean_role_labels(["practice_admin"])


# ── Migration 278 keeps every existing value ─────────────────────────────


def _allowed(sql: str, constraint: str) -> set[str]:
    block = sql.split(f"ADD CONSTRAINT {constraint}", 1)[1].split(";", 1)[0]
    return set(re.findall(r"'([a-z_]+)'", block))


def test_migration_278_only_adds_practice_admin():
    migrations = Path(access.__file__).resolve().parents[2] / "supabase" / "migrations"
    new = (migrations / "278_practice_admin_role.sql").read_text(encoding="utf-8")
    old = (migrations / "277_remove_allied_health_role.sql").read_text(encoding="utf-8")
    for constraint in ("users_role_check", "organization_members_role_check", "invitations_role_check"):
        assert _allowed(new, constraint) == _allowed(old, constraint) | {"practice_admin"}, constraint
    assert "DROP COLUMN" not in new.upper()
