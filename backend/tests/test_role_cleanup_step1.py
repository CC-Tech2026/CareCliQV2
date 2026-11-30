"""Step 1 of the practice_admin plan (docs/roles/practice_admin_plan.md):
the stray "admin" role filters are gone, account-deletion alerts reach the
managing director, and the legacy "allied_health" role stays locked out.
"""
from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi import HTTPException

from backend.app.api import chatbox
from backend.app.core import access
from backend.app.services import notification_service, privacy_service

ORG_A = "00000000-0000-4000-8000-00000000000a"
ORG_B = "00000000-0000-4000-8000-00000000000b"


class _FakeQuery:
    """Records the filters a query chain applied and returns canned rows."""

    def __init__(self, db: "_FakeDB", table: str):
        self.db = db
        self.table = table
        self.filters: dict = {}
        self.payload = None
        self.op = "select"

    def select(self, *_a, **_k):
        return self

    def eq(self, col, val):
        self.filters[col] = val
        return self

    def in_(self, col, vals):
        self.filters[f"{col}__in"] = list(vals)
        return self

    def limit(self, n):
        self.filters["_limit"] = n
        return self

    def insert(self, payload):
        self.op, self.payload = "insert", payload
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def execute(self):
        self.db.log.append(self)
        if self.op == "insert":
            row = {"id": "req-1", **(self.payload or {})}
            return type("R", (), {"data": [row]})()
        if self.op == "select":
            return type("R", (), {"data": self.db.rows_for(self)})()
        return type("R", (), {"data": []})()


class _FakeDB:
    def __init__(self, members: list[dict]):
        self.members = members
        self.log: list[_FakeQuery] = []

    def table(self, name):
        return _FakeQuery(self, name)

    def rows_for(self, q: _FakeQuery) -> list[dict]:
        rows = [m for m in self.members if m["table"] == q.table]
        for col, val in q.filters.items():
            if col == "_limit":
                continue
            if col.endswith("__in"):
                rows = [r for r in rows if r.get(col[:-4]) in val]
            else:
                rows = [r for r in rows if r.get(col) == val]
        return rows[: q.filters.get("_limit", len(rows))]


def _staff(table: str, uid_key: str):
    return [
        {"table": table, uid_key: "coord-1", "role": "support_coordinator", "organization_id": ORG_A, "is_active": True},
        {"table": table, uid_key: "md-1", "role": "managing_director", "organization_id": ORG_A, "is_active": True},
        {"table": table, uid_key: "worker-1", "role": "support_worker", "organization_id": ORG_A, "is_active": True},
        {"table": table, uid_key: "coord-old", "role": "support_coordinator", "organization_id": ORG_A, "is_active": False},
        {"table": table, uid_key: "coord-b", "role": "support_coordinator", "organization_id": ORG_B, "is_active": True},
    ]


# ── Account-deletion alerts ──────────────────────────────────────────────


def _alerted_user_ids(db: _FakeDB) -> set[str]:
    return {q.payload["user_id"] for q in db.log if q.table == "alerts" and q.op == "insert"}


def test_deletion_request_alerts_coordinator_and_managing_director():
    db = _FakeDB(_staff("organization_members", "user_id"))
    with patch.object(privacy_service, "get_supabase_admin", return_value=db):
        result = privacy_service.request_account_deletion("worker-1", ORG_A, "DELETE MY ACCOUNT")

    assert result["success"] is True
    assert _alerted_user_ids(db) == {"coord-1", "md-1"}


def test_deletion_request_never_alerts_workers_inactive_staff_or_other_orgs():
    db = _FakeDB(_staff("organization_members", "user_id"))
    with patch.object(privacy_service, "get_supabase_admin", return_value=db):
        privacy_service.request_account_deletion("worker-1", ORG_A, "DELETE MY ACCOUNT")

    alerted = _alerted_user_ids(db)
    assert "worker-1" not in alerted
    assert "coord-old" not in alerted
    assert "coord-b" not in alerted


def test_deletion_alert_roles_have_no_legacy_values():
    assert privacy_service.DELETION_ALERT_ROLES == ["support_coordinator", "managing_director"]


# ── Office-staff notification lookup (users table) ───────────────────────


def test_org_coordinator_lookup_returns_same_people_without_admin_filter():
    db = _FakeDB(_staff("users", "id"))
    with patch.object(notification_service, "get_supabase_admin", return_value=db):
        ids = notification_service._org_coordinator_user_ids(ORG_A)

    # Same set as before the cleanup: "admin" could never match users.role.
    assert set(ids) == {"coord-1", "md-1", "coord-old"}
    lookup = next(q for q in db.log if q.table == "users")
    assert "admin" not in lookup.filters["role__in"]


def test_no_admin_role_filter_left_in_backend_queries():
    import pathlib
    import re

    app_dir = pathlib.Path(access.__file__).resolve().parents[1]
    pattern = re.compile(r"\.in_\(\s*\"role\"\s*,\s*\[[^\]]*\"(admin|coordinator)\"")
    offenders = [
        str(p.relative_to(app_dir))
        for p in app_dir.rglob("*.py")
        if pattern.search(p.read_text(encoding="utf-8"))
    ]
    assert offenders == []


# ── allied_health stays locked out ───────────────────────────────────────


ALLIED = {"sub": "ah-1", "role": "allied_health", "organization_id": ORG_A}


def test_allied_health_is_not_a_valid_role():
    assert "allied_health" not in access.VALID_ROLES


def test_allied_health_has_no_org_wide_or_coordinator_access():
    assert access.has_org_wide_access(ALLIED) is False
    assert access.is_coordinator_role(ALLIED) is False
    assert access.is_managing_director(ALLIED) is False
    assert access.is_support_worker(ALLIED) is False


def test_allied_health_cannot_read_even_an_assigned_participant_or_session():
    participant = {"id": "p1", "organization_id": ORG_A, "allied_health_id": "ah-1"}
    session = {"id": "s1", "organization_id": ORG_A, "patient_id": "p1", "allied_health_id": "ah-1", "created_by": "ah-1"}
    assert access.can_access_participant(participant, ALLIED) is False
    assert access.can_access_session(session, ALLIED, participant) is False


def test_allied_health_cannot_use_quill():
    with pytest.raises(HTTPException) as exc:
        chatbox._require_quill_access(ALLIED)
    assert exc.value.status_code == 403


@pytest.mark.parametrize("role", ["admin", "coordinator"])
def test_legacy_role_strings_are_denied_like_any_unknown_role(role):
    user = {"sub": "x-1", "role": role, "organization_id": ORG_A}
    assert access.has_org_wide_access(user) is False
    assert access.can_access_participant({"id": "p1", "organization_id": ORG_A}, user) is False
