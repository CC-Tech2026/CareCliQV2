"""Step 3 of docs/roles/practice_admin_plan.md: the practice coordinator
(practice_admin) is denied by default at sign-in level, and gets intake,
service agreements and billing periods only while the organisation's switch
is on, without the Meet & Greet conversation or clinical records. Existing
roles keep exactly what they had.
"""
from __future__ import annotations

import asyncio
import re
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from backend.app.core import security
from backend.app.services import practice_admin_settings as pas

ORG_A = "00000000-0000-4000-8000-00000000000a"

PADMIN = {"sub": "pa-1", "role": "practice_admin", "organization_id": ORG_A}
COORD = {"sub": "co-1", "role": "support_coordinator", "organization_id": ORG_A}
MD = {"sub": "md-1", "role": "managing_director", "organization_id": ORG_A}
WORKER = {"sub": "sw-1", "role": "support_worker", "organization_id": ORG_A}


@pytest.fixture(autouse=True)
def _clear_switch_cache():
    pas.forget()
    yield
    pas.forget()


def _switch(on: bool):
    return patch.object(pas, "is_enabled", return_value=on)


def _run(coro):
    return asyncio.run(coro)


# ── Deny by default at the door ──────────────────────────────────────────


def _concrete(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "x-1", path)


def _app_paths() -> set[str]:
    from backend.app.main import app

    return {getattr(r, "path", "") for r in app.routes if getattr(r, "path", "").startswith("/api/")}


# Every real route a practice_admin can reach once the switch is on. A new
# route under these prefixes fails this test until someone checks that it
# guards itself with the access.can_* helpers, then adds it here.
EXPECTED_WORK_ROUTES = {
    "/api/participant-intakes",
    "/api/participant-intakes/public/{org_id}",
    "/api/participant-intakes/{intake_id}",
    "/api/participant-intakes/{intake_id}/meet-greet/recording",
    "/api/participant-intakes/{intake_id}/meet-greet/summary",
    "/api/participant-intakes/{intake_id}/meet-greet/summary/lines/{line_id}",
    "/api/participant-intakes/by-participant/{participant_id}/meet-greet-summary",
    "/api/participant-intakes/{intake_id}/service-agreements",
    "/api/participant-intakes/{intake_id}/service-agreements/drafts",
    "/api/participants/{participant_id}/service-agreements",
    "/api/participants/{participant_id}/service-agreements/drafts",
    "/api/service-agreements/{service_agreement_id}/supports",
    "/api/service-agreements/{agreement_id}",
    "/api/service-agreements/{agreement_id}/send",
    "/api/service-agreements/{agreement_id}/sign",
    "/api/service-agreements/{agreement_id}/esign",
    "/api/service-agreements/{agreement_id}/document",
    "/api/participants/{participant_id}/billing-periods",
    "/api/participants/{participant_id}/billing-periods/current",
    # Scheduling
    "/api/assignments",
    "/api/assignments/my-participants",
    "/api/assignments/workers",
    "/api/assignments/{assignment_id}",
    "/api/coordinator/available-workers",
    "/api/coordinator/shift-series",
    "/api/coordinator/shift-series/{series_id}",
    "/api/coordinator/shift-series/{series_id}/end",
    "/api/coordinator/shifts",
    "/api/coordinator/shifts/bulk",
    "/api/coordinator/shifts/overdue-unassigned",
    "/api/coordinator/shifts/unassigned",
    "/api/coordinator/shifts/{shift_id}/assign",
    "/api/coordinator/shifts/{shift_id}/cancel",
    "/api/coordinator/shifts/{shift_id}/offer",
    "/api/coordinator/shifts/{shift_id}/reassign",
    "/api/coordinator/shifts/{shift_id}/schedule",
    "/api/coordinator/shifts/{shift_id}/unassign",
    "/api/coordinator/workers/availability",
    "/api/coordinator/workers/{worker_id}/availability",
    "/api/coordinator/workers/{worker_id}/clients",
    "/api/coordinator/workers/{worker_id}/conflicts",
    # Participant details for office work
    "/api/office/participants",
    "/api/office/participants/{participant_id}",
    "/api/office/participants/{participant_id}/documents",
    "/api/office/participants/{participant_id}/documents/{document_id}/link",
    "/api/office/participants/{participant_id}/session-notes",
    "/api/office/due-dates",
    "/api/platform-billing/access",
    "/api/hub/org",
    "/api/appointments",
    "/api/appointments/setup",
    "/api/appointments/{appointment_id}",
    "/api/invitations/create",
    "/api/invitations/list",
    "/api/invitations/members",
    "/api/invitations/revoke/{invite_id}",
    "/api/invitations/{invite_id}/link",
    "/api/organization/branding",
    "/api/me/access-grants",
    # Their own inbox
    "/api/worker/notifications",
    "/api/worker/notifications/read-all",
    "/api/worker/notifications/push-token",
    "/api/worker/notifications/{notification_id}/read",
    "/api/worker/notifications/{notification_id}/dismiss",
}


def test_only_reviewed_routes_open_to_practice_admin():
    opened = {p for p in _app_paths() if security.practice_admin_work_path(_concrete(p))}
    # Public sign-agreement routes may share a prefix; only flag unexpected ones.
    assert opened - EXPECTED_WORK_ROUTES == set(), opened - EXPECTED_WORK_ROUTES


@pytest.mark.parametrize("path", [
    "/api/participants",
    "/api/participants/x-1",
    "/api/sessions/x-1",
    "/api/incidents",
    "/api/medications/x-1",
    "/api/compliance/report",
    "/api/chatbox/message",
    "/api/payroll-export/xero",
    # Sending invitations opened 2026-12-02 (practitioners and office staff only);
    # changing anyone's role or removing them stays closed.
    "/api/invitations/members/x-1/role",
    "/api/invitations/members/x-1",
    "/api/invitations/members/x-1/extra-roles",
    "/api/organization/practice-admin",
    "/api/participants/x-1/documents",
    "/api/coordinator/team",
    "/api/coordinator/shifts/x-1/briefing",
    "/api/coordinator/shifts/x-1/detail",
    "/api/coordinator/shifts/x-1/pay-preview",
    "/api/coordinator/shifts/pay-estimate",
    "/api/coordinator/shifts/live",
    "/api/coordinator/pay-ledger/x-1",
    "/api/coordinator/flagged-sessions",
    "/api/coordinator/workers/x-1/shift-history",
    "/api/coordinator/rp-flags",
])
def test_clinical_and_director_paths_stay_closed_even_with_switch_on(path):
    with _switch(True):
        assert _run(security.practice_admin_may_call(path, PADMIN)) is False


def test_work_paths_need_the_switch():
    path = "/api/participants/x-1/service-agreements"
    with _switch(True):
        assert _run(security.practice_admin_may_call(path, PADMIN)) is True
    with _switch(False):
        assert _run(security.practice_admin_may_call(path, PADMIN)) is False


def test_account_paths_work_with_switch_off():
    with _switch(False):
        for path in ("/api/auth/me", "/api/auth/logout", "/api/users/me/change-password"):
            assert _run(security.practice_admin_may_call(path, PADMIN)) is True


def _gate_client():
    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient

    from backend.app.core.security import get_current_user, get_optional_user

    app = FastAPI()

    @app.get("/api/participant-intakes")
    async def intakes(user: dict = Depends(get_current_user)):
        return {"ok": True}

    @app.get("/api/sessions/s-1")
    async def session(user: dict = Depends(get_current_user)):
        return {"ok": True}

    @app.get("/api/public-thing")
    async def optional(user=Depends(get_optional_user)):
        return {"user": bool(user)}

    return TestClient(app)


def _token(role):
    return {"Authorization": f"Bearer {security.create_access_token({'sub': 'u-x', 'role': role, 'organization_id': ORG_A})}"}


def test_gate_end_to_end():
    client = _gate_client()
    with _switch(True):
        assert client.get("/api/participant-intakes", headers=_token("practice_admin")).status_code == 200
        assert client.get("/api/sessions/s-1", headers=_token("practice_admin")).status_code == 403
        assert client.get("/api/public-thing", headers=_token("practice_admin")).json() == {"user": False}
    with _switch(False):
        assert client.get("/api/participant-intakes", headers=_token("practice_admin")).status_code == 403
    # Other roles never consult the switch.
    with patch.object(pas, "is_enabled", side_effect=AssertionError("not for this role")):
        for role in ("support_coordinator", "managing_director", "support_worker"):
            assert client.get("/api/sessions/s-1", headers=_token(role)).status_code == 200


# ── Intake board ─────────────────────────────────────────────────────────


def test_board_access():
    from backend.app.api import participant_intake as api

    with _switch(True):
        assert api._require_board(PADMIN) == ORG_A
        assert api._require_board(MD) == ORG_A
        with pytest.raises(HTTPException):
            api._require_board(COORD)
    with _switch(False):
        with pytest.raises(HTTPException):
            api._require_board(PADMIN)


def test_meet_greet_conversation_hidden_from_practice_admin_only():
    from backend.app.api import participant_intake as api

    row = {"id": "i-1", "full_name": "A", "meet_greet_summary": {"x": 1},
           "meet_greet_recording_path": "p", "meet_greet_recording_url": "u", "meet_greet_notes": "n"}
    with _switch(True):
        shown = api._for_viewer(row, PADMIN)
        assert not set(api._CONVERSATION_FIELDS) & set(shown)
        assert shown["meet_greet_notes"] == "n"
        assert api._for_viewer(row, MD) == row


def test_practice_admin_cannot_write_the_summary():
    from backend.app.api import participant_intake as api

    with _switch(True), patch.object(api.svc, "update_intake", new=AsyncMock()) as upd:
        with pytest.raises(HTTPException) as exc:
            _run(api.update_intake("i-1", {"meet_greet_summary": {}}, PADMIN))
        assert exc.value.status_code == 403
        upd.assert_not_called()


def test_meet_greet_recording_and_summary_stay_with_the_director():
    from backend.app.api import participant_intake as api

    with _switch(True):
        with pytest.raises(HTTPException):
            _run(api.summarise_meet_greet("i-1", PADMIN))
        with pytest.raises(HTTPException):
            _run(api.participant_meet_greet_summary("p-1", PADMIN))


# ── Service agreements and billing ───────────────────────────────────────


def test_service_agreement_gates():
    from backend.app.api import service_agreements as api

    with _switch(True), patch.object(api.participant_intake_service, "get_intake", return_value={}):
        assert api._org_access(PADMIN) == ORG_A
        assert api._require_intake("i-1", PADMIN) == ORG_A
        assert api._org_access(COORD) == ORG_A
        with pytest.raises(HTTPException):
            api._require_intake("i-1", COORD)  # unchanged: intakes are the director's
        with pytest.raises(HTTPException):
            api._org_access(WORKER)
    with _switch(False):
        with pytest.raises(HTTPException):
            api._org_access(PADMIN)


def test_office_lookup_is_org_scoped_for_practice_admin():
    from backend.app.services import participant_service as ps

    query = MagicMock()
    query.select.return_value = query
    query.eq.return_value = query
    query.limit.return_value = query
    query.execute.return_value = MagicMock(data=[{"id": "p-1", "organization_id": ORG_A}])
    client = MagicMock()
    client.table.return_value = query
    with _switch(True), patch.object(ps, "get_supabase_admin", return_value=client), \
            patch.object(ps, "log_participant_read", new=AsyncMock()), \
            patch.object(ps, "get_participant_by_id", new=AsyncMock()) as full:
        assert _run(ps.get_participant_for_office("p-1", PADMIN))["id"] == "p-1"
        full.assert_not_called()
        query.eq.assert_any_call("organization_id", ORG_A)
        _run(ps.get_participant_for_office("p-1", COORD))
        full.assert_awaited_once_with("p-1", COORD)


def test_billing_gate():
    from backend.app.api import billing_periods as api

    with _switch(False), patch.object(api.participant_service, "get_participant_for_office", new=AsyncMock()):
        with pytest.raises(HTTPException):
            _run(api._require_coordinator_participant("p-1", PADMIN))
    with _switch(True), patch.object(
        api.participant_service, "get_participant_for_office", new=AsyncMock(return_value={"id": "p-1"})
    ):
        assert _run(api._require_coordinator_participant("p-1", PADMIN)) == {"id": "p-1"}


# ── Scheduling ───────────────────────────────────────────────────────────


def test_scheduler_gate():
    from backend.app.api import coordinator as api

    with _switch(True):
        for user in (PADMIN, COORD, MD):
            assert api._require_scheduler(user) == ORG_A
        with pytest.raises(HTTPException):
            api._require_scheduler(WORKER)
        # Everything else in coordinator.py stays coordinator/director only.
        with pytest.raises(HTTPException):
            api._require_coordinator(PADMIN)
        with pytest.raises(HTTPException):
            api._require_org_read(PADMIN)
    with _switch(False):
        with pytest.raises(HTTPException):
            api._require_scheduler(PADMIN)


def test_staff_personal_details_hidden_from_practice_admin():
    from backend.app.api import coordinator as api

    worker = {"id": "w-1", "full_name": "W", "phone": "1", "email": "e",
              "address": "a", "date_of_birth": "d", "emergency_contact": "x", "suburb": "s"}
    with _switch(True):
        shown = api._staff_for_viewer(worker, PADMIN)
        assert not set(api._STAFF_PRIVATE_FIELDS) & set(shown)
        assert shown["phone"] == "1" and shown["full_name"] == "W"
        assert api._staff_for_viewer(worker, COORD) == worker


def test_allocations_open_to_practice_admin_and_org_checked():
    from backend.app.api import assignments as api

    with _switch(True):
        api._require_coordinator(PADMIN)
        with pytest.raises(HTTPException):
            api._require_coordinator(WORKER)

    empty = MagicMock()
    empty.select.return_value = empty
    empty.eq.return_value = empty
    empty.limit.return_value = empty
    empty.execute.return_value = MagicMock(data=[])
    client = MagicMock()
    client.table.return_value = empty
    with pytest.raises(HTTPException) as exc:
        api._require_same_org(client, ORG_A, "p-other-org", "w-1")
    assert exc.value.status_code == 404


def test_shift_series_uses_the_scheduler_gate():
    from backend.app.api import shift_series

    assert shift_series._require_scheduler.__name__ == "_require_scheduler"


# ── Invitations and settings ─────────────────────────────────────────────


def test_practice_admin_offered_only_when_switched_on():
    from backend.app.api import invitations

    with _switch(True):
        assert "practice_admin" in invitations.invite_roles_for(ORG_A)
    with _switch(False):
        assert invitations.invite_roles_for(ORG_A) == invitations.VALID_INVITE_ROLES
    assert invitations._INVITE_ROLE_TO_ACCOUNT_TYPE["practice_admin"] == "small_provider"


def test_only_the_director_changes_the_setting():
    from backend.app.api import practice_admin_settings as api

    body = api.PracticeAdminSettingsBody(enabled=True)
    with patch.object(pas, "save_settings") as save:
        with pytest.raises(HTTPException) as exc:
            _run(api.change_practice_admin_setting(body, COORD))
        assert exc.value.status_code == 403
        save.assert_not_called()
    with pytest.raises(HTTPException):
        _run(api.practice_admin_setting(PADMIN))


def test_bad_label_is_a_422():
    from backend.app.api import practice_admin_settings as api

    body = api.PracticeAdminSettingsBody(role_labels={"practice_admin": "x" * 41})
    with patch.object(pas, "get_settings", return_value={}):
        with pytest.raises(HTTPException) as exc:
            _run(api.change_practice_admin_setting(body, MD))
    assert exc.value.status_code == 422


def test_saving_clears_the_cached_switch():
    client = MagicMock()
    with patch("backend.app.services.supabase_client.get_supabase_admin", return_value=client), \
            patch.object(pas, "get_settings", return_value={}), \
            patch.object(pas, "forget") as forget:
        pas.save_settings(ORG_A, enabled=False)
    forget.assert_called_once_with(ORG_A)


# ── Allocations stay inside the organisation (every role) ────────────────


class _FakeTable:
    def __init__(self, rows):
        self._rows, self._filters, self.updated = rows, [], None

    def select(self, *_a, **_k):
        return self

    def eq(self, key, value):
        self._filters.append((key, value))
        return self

    def limit(self, *_a):
        return self

    def update(self, values):
        self.updated = values
        return self

    def upsert(self, values, **_k):
        self.updated = values
        return self

    def insert(self, values):
        self.updated = values
        return self

    def delete(self):
        self.updated = "deleted"
        return self

    def execute(self):
        data = [r for r in self._rows if all(str(r.get(k)) == str(v) for k, v in self._filters)]
        self._filters = []
        return MagicMock(data=data)


def _fake_db(**tables):
    made = {name: _FakeTable(rows) for name, rows in tables.items()}
    client = MagicMock()
    client.table.side_effect = lambda name: made.setdefault(name, _FakeTable([]))
    return client, made


OTHER_ORG = "00000000-0000-4000-8000-00000000000b"
DB = dict(
    participants=[{"id": "p-a", "organization_id": ORG_A}, {"id": "p-b", "organization_id": OTHER_ORG}],
    users=[{"id": "w-a", "organization_id": ORG_A}, {"id": "w-b", "organization_id": OTHER_ORG}],
    organization_members=[],
    practitioner_allocations=[
        {"id": "al-a", "organization_id": ORG_A, "patient_id": "p-a"},
        {"id": "al-b", "organization_id": OTHER_ORG, "patient_id": "p-b"},
        {"id": "al-legacy", "organization_id": None, "patient_id": "p-a"},
        {"id": "al-legacy-b", "organization_id": None, "patient_id": "p-b"},
    ],
)


@pytest.mark.parametrize("participant,worker", [("p-b", "w-a"), ("p-a", "w-b")])
def test_coordinator_cannot_allocate_across_organisations(participant, worker):
    from backend.app.api import assignments as api

    client, made = _fake_db(**DB)
    body = api.AssignmentCreate(participant_id=participant, worker_user_id=worker)
    with patch.object(api, "get_supabase_admin", return_value=client), \
            patch.object(api._ms, "practitioner_allocations_table_missing", False):
        with pytest.raises(HTTPException) as exc:
            _run(api.create_assignment(body, COORD))
    assert exc.value.status_code == 404
    assert made["practitioner_allocations"].updated is None


@pytest.mark.parametrize("assignment_id,allowed", [
    ("al-a", True), ("al-legacy", True), ("al-b", False), ("al-legacy-b", False), ("missing", False),
])
def test_removing_an_allocation_checks_the_organisation(assignment_id, allowed):
    from backend.app.api import assignments as api

    client, made = _fake_db(**DB)
    with patch.object(api, "get_supabase_admin", return_value=client):
        if allowed:
            _run(api.delete_assignment(assignment_id, MD))
            assert made["practitioner_allocations"].updated == {"is_active": False}
        else:
            with pytest.raises(HTTPException):
                _run(api.delete_assignment(assignment_id, MD))
            assert made["practitioner_allocations"].updated is None


def test_assign_client_route_checks_the_organisation():
    from backend.app.api import coordinator as api

    client, made = _fake_db(**DB)
    with patch.object(api, "get_supabase_admin", return_value=client):
        with pytest.raises(HTTPException):
            _run(api.assign_worker_to_client("w-a", api.AssignClientBody(patient_id="p-b"), COORD))
        with pytest.raises(HTTPException):
            _run(api.unassign_worker_from_client("w-a", "p-b", COORD))
    assert made["practitioner_allocations"].updated is None


# ── Participant details for office work ──────────────────────────────────

CLINICAL_KEYS = {
    "primary_disability", "allergies", "communication_preferences", "risk_level", "risk_triggers",
    "risk_management_plan", "restricted_behavioural_notes", "behaviour_support_plan", "medications",
    "medical_alerts", "current_conditions", "behavioural_notes", "background_summary", "worker_notes",
    "previous_visit_notes", "gp_name", "gp_phone", "gp_practice", "goals", "sensory_preferences",
    "communication_guidance", "daily_routine", "likes_dislikes", "biological_sex", "emergency_contact",
    "next_of_kin", "total_budget", "used_budget", "is_purged", "pii_encrypted",
}


def test_office_columns_hold_nothing_clinical():
    from backend.app.api import office_participants as api

    assert not CLINICAL_KEYS & set(api.OFFICE_COLUMNS)
    full_row = {k: "x" for k in (*api.OFFICE_COLUMNS, *CLINICAL_KEYS)}
    assert set(api._only_office(full_row)) == set(api.OFFICE_COLUMNS)


def test_office_edit_only_touches_contact_fields():
    from backend.app.api import office_participants as api

    allowed = set(api.OfficeParticipantUpdate.model_fields)
    assert allowed <= set(api.OFFICE_COLUMNS)
    assert not allowed & {"plan_start_date", "plan_end_date", "ndis_number", "address", "full_name",
                          "plan_management_type", "organization_id", *CLINICAL_KEYS}
    body = api.OfficeParticipantUpdate.model_validate({"phone": "1", "medications": "x"})
    assert body.model_dump(exclude_unset=True) == {"phone": "1"}


def test_office_participant_is_org_scoped_and_hides_purged():
    from backend.app.api import office_participants as api

    client, _ = _fake_db(participants=[
        {"id": "p-a", "organization_id": ORG_A, "full_name": "A", "medications": "secret"},
        {"id": "p-b", "organization_id": OTHER_ORG, "full_name": "B"},
        {"id": "p-gone", "organization_id": ORG_A, "full_name": "C", "is_purged": True},
    ])
    with _switch(True), patch.object(api, "get_supabase_admin", return_value=client),             patch.object(api, "log_participant_read", new=AsyncMock()):
        row = _run(api.get_office_participant("p-a", PADMIN))
        assert row["full_name"] == "A" and "medications" not in row
        for pid in ("p-b", "p-gone"):
            with pytest.raises(HTTPException) as exc:
                _run(api.get_office_participant(pid, PADMIN))
            assert exc.value.status_code == 404
    with _switch(False):
        with pytest.raises(HTTPException):
            _run(api.get_office_participant("p-a", PADMIN))
    with pytest.raises(HTTPException):
        _run(api.get_office_participant("p-a", WORKER))


# ── Alerts and due dates ─────────────────────────────────────────────────

from datetime import date as _date


def _alerts_db():
    return _fake_db(
        organizations=[{"organization_id": ORG_A, "practice_admin_enabled": True}],
        users=[
            {"id": "pa-1", "organization_id": ORG_A, "role": "practice_admin", "is_active": True},
            {"id": "pa-2", "organization_id": ORG_A, "role": "practice_admin", "is_active": False},
            {"id": "co-1", "organization_id": ORG_A, "role": "support_coordinator", "is_active": True},
        ],
        participants=[
            {"id": "p-1", "organization_id": ORG_A, "full_name": "Ann", "plan_end_date": "2026-12-20",
             "upcoming_review_date": "2027-03-01", "plan_status": "active"},
            {"id": "p-2", "organization_id": ORG_A, "full_name": "Ben", "plan_end_date": "2027-06-30",
             "upcoming_review_date": "2026-12-05", "plan_status": "active"},
            {"id": "p-3", "organization_id": ORG_A, "full_name": "Gone", "plan_end_date": "2026-12-02",
             "is_purged": True},
        ],
        participant_documents=[
            {"participant_id": "p-2", "organization_id": ORG_A, "category": "behaviour_support_plan",
             "document_date": "2025-12-10", "archived_at": None},
            {"participant_id": "p-2", "organization_id": ORG_A, "category": "behaviour_support_plan",
             "document_date": "2025-06-01", "archived_at": None},
            {"participant_id": "p-1", "organization_id": ORG_A, "category": "behaviour_support_plan",
             "document_date": "2025-11-01", "archived_at": "2026-01-01"},
        ],
        invoices=[
            {"id": "inv-1", "organization_id": ORG_A, "invoice_number": "INV-1", "status": "issued",
             "xero_sync_error": "Contact missing"},
            {"id": "inv-2", "organization_id": ORG_A, "invoice_number": "INV-2", "status": "cancelled",
             "xero_sync_error": "x"},
            {"id": "inv-3", "organization_id": ORG_A, "invoice_number": "INV-3", "status": "issued",
             "pdf_generation_failed": True, "pdf_generation_error": "boom", "auto_email_error": "bounced"},
        ],
    )


TODAY = _date(2026, 12, 1)


def test_due_dates_are_dates_only_and_use_the_newest_bsp():
    from backend.app.services import practice_admin_alerts as pa

    client, _ = _alerts_db()
    with patch.object(pa, "get_supabase_admin", return_value=client):
        items = pa.due_dates(ORG_A, today=TODAY)
    got = {(i["kind"], i["participant_id"], i["due_date"]) for i in items}
    assert got == {
        ("plan_end", "p-1", "2026-12-20"),
        ("review", "p-2", "2026-12-05"),
        # newest BSP 2025-12-10 + 365 days; the archived one for p-1 is ignored
        ("bsp_review", "p-2", "2026-12-10"),
    }
    assert set(items[0]) == {"kind", "participant_id", "participant_name", "due_date", "days_left", "label"}


def test_invoice_problems():
    from backend.app.services import practice_admin_alerts as pa

    client, _ = _alerts_db()
    with patch.object(pa, "get_supabase_admin", return_value=client):
        problems = pa.invoice_problems(ORG_A)
    assert {(p["invoice_id"], p["problem"]) for p in problems} == {
        ("inv-1", "xero"), ("inv-3", "pdf"), ("inv-3", "email"),
    }


def test_alerts_go_to_active_practice_coordinators_only_and_once_per_key():
    from backend.app.services import practice_admin_alerts as pa

    client, _ = _alerts_db()
    sent = []

    async def fake_notify(**kw):
        sent.append((kw["user_id"], kw["reference_key"]))

    with _switch(True), patch.object(pa, "get_supabase_admin", return_value=client),             patch("backend.app.services.notification_service.notify_worker", new=fake_notify):
        _run(pa.run_practice_admin_alert_pass(TODAY))
        first = list(sent)
        _run(pa.run_practice_admin_alert_pass(TODAY))
    assert {u for u, _ in first} == {"pa-1"}
    assert len(first) == 6  # 3 due dates + 3 invoice problems
    assert sent[len(first):] == first  # same keys again; notify_worker sends a key once


def test_no_alerts_when_switched_off():
    from backend.app.services import practice_admin_alerts as pa

    client, _ = _alerts_db()
    with _switch(False), patch.object(pa, "get_supabase_admin", return_value=client):
        assert pa.practice_admin_user_ids(ORG_A) == []


def test_new_referral_alert_skips_whoever_added_it():
    from backend.app.services import practice_admin_alerts as pa

    client, _ = _alerts_db()
    client2, _ = _fake_db(users=[
        {"id": "pa-1", "organization_id": ORG_A, "role": "practice_admin", "is_active": True},
        {"id": "pa-3", "organization_id": ORG_A, "role": "practice_admin", "is_active": True},
    ])
    sent = []

    async def fake_notify(**kw):
        sent.append(kw["user_id"])

    with _switch(True), patch.object(pa, "get_supabase_admin", return_value=client2),             patch("backend.app.services.notification_service.notify_worker", new=fake_notify):
        _run(pa.notify_new_referral(ORG_A, {"id": "i-1", "full_name": "Cal"}, added_by="pa-1"))
    assert sent == ["pa-3"]


def test_referral_still_saved_when_the_alert_fails():
    from backend.app.api import participant_intake as api

    with patch("backend.app.services.practice_admin_alerts.notify_new_referral",
               new=AsyncMock(side_effect=RuntimeError("smtp down"))):
        _run(api._tell_practice_coordinators(ORG_A, {"id": "i-1"}, None))  # no exception


def test_due_dates_endpoint_gate():
    from backend.app.api import office_participants as api

    with _switch(True), patch("backend.app.services.practice_admin_alerts.due_dates", return_value=[]):
        assert _run(api.office_due_dates(30, PADMIN)) == []
        assert _run(api.office_due_dates(30, COORD)) == []
        with pytest.raises(HTTPException):
            _run(api.office_due_dates(30, WORKER))
    with _switch(False):
        with pytest.raises(HTTPException):
            _run(api.office_due_dates(30, PADMIN))


# ── Temporary clinical access (clinical_view grant) ──────────────────────


def test_clinical_view_goes_only_to_practice_coordinators():
    from backend.app.services import access_grant_service as ags

    assert "clinical_view" in ags.CAPABILITIES
    assert ags.grantee_role_for("clinical_view") == "practice_admin"
    assert ags.grantee_role_for("financial_overview") == "support_coordinator"


def test_migration_279_keeps_every_capability():
    from pathlib import Path
    from backend.app.services import access_grant_service as ags

    sql = (Path(__file__).resolve().parents[1] / "supabase" / "migrations" / "279_access_grants_clinical_view.sql").read_text(encoding="utf-8")
    for capability in ags.CAPABILITIES:
        assert f"'{capability}'" in sql, capability


def test_never_documents_stay_out_even_with_the_grant():
    from backend.app.api import office_participants as api

    never = {"behaviour_support_plan", "risk_assessment", "other"}
    assert not never & (set(api.OFFICE_DOCUMENTS) | set(api.CLINICAL_DOCUMENTS))
    assert not {"transcription", "audio_url", "photo_urls", "body_markers", "ai_summary",
                "restrictive_practice_types", "compliance_notes"} & set(api.NOTE_COLUMNS)


def _docs_db():
    return _fake_db(
        participants=[{"id": "p-a", "organization_id": ORG_A, "full_name": "A"}],
        participant_documents=[
            {"id": "d-plan", "participant_id": "p-a", "organization_id": ORG_A, "category": "ndis_plan", "title": "Plan"},
            {"id": "d-gp", "participant_id": "p-a", "organization_id": ORG_A, "category": "gp_letter", "title": "GP"},
            {"id": "d-bsp", "participant_id": "p-a", "organization_id": ORG_A, "category": "behaviour_support_plan", "title": "BSP"},
        ],
    )


def _with_in(client):
    """_FakeTable has no in_(); filter in Python for these tests."""
    import types

    orig = client.table.side_effect

    def table(name):
        t = orig(name)
        if not hasattr(t, "_in_patched"):
            def in_(self, key, values):
                self._rows = [r for r in self._rows if r.get(key) in set(values)]
                return self
            t.in_ = types.MethodType(in_, t)
            t._in_patched = True
        return t

    client.table.side_effect = table
    return client


@pytest.mark.parametrize("granted,expected", [(False, {"d-plan"}), (True, {"d-plan", "d-gp"})])
def test_documents_by_access(granted, expected):
    from backend.app.api import office_participants as api

    client, _ = _docs_db()
    _with_in(client)
    with _switch(True), patch.object(api, "get_supabase_admin", return_value=client),             patch("backend.app.core.access.has_active_grant", return_value=granted):
        out = _run(api.office_documents("p-a", PADMIN))
    assert {d["id"] for d in out["documents"]} == expected
    assert out["clinical_access"] is granted


def test_clinical_document_link_refused_without_the_grant():
    from backend.app.api import office_participants as api

    client, _ = _docs_db()
    with _switch(True), patch.object(api, "get_supabase_admin", return_value=client),             patch("backend.app.core.access.has_active_grant", return_value=False):
        with pytest.raises(HTTPException) as exc:
            _run(api.office_document_link("p-a", "d-gp", PADMIN))
        assert exc.value.status_code == 404
    with _switch(True), patch.object(api, "get_supabase_admin", return_value=client),             patch("backend.app.core.access.has_active_grant", return_value=True):
        with pytest.raises(HTTPException):
            _run(api.office_document_link("p-a", "d-bsp", PADMIN))  # never, even with the grant


def test_session_notes_need_the_grant_and_hold_back_restrictive_practice():
    from backend.app.api import office_participants as api

    client, _ = _fake_db(
        participants=[{"id": "p-a", "organization_id": ORG_A, "full_name": "A"}],
        sessions=[
            {"id": "s-1", "patient_id": "p-a", "organization_id": ORG_A, "session_date": "2026-11-30",
             "notes": "Went to the shops.", "worker_id": "w-1"},
            {"id": "s-2", "patient_id": "p-a", "organization_id": ORG_A, "session_date": "2026-11-29",
             "notes": "Secret RP detail", "restrictive_practice_detected": True, "worker_id": "w-1"},
        ],
        users=[{"id": "w-1", "organization_id": ORG_A, "full_name": "Wendy"}],
    )
    _with_in(client)
    client.table("sessions").order = lambda *a, **k: client.table("sessions")
    with _switch(True), patch.object(api, "get_supabase_admin", return_value=client),             patch.object(api, "log_participant_read", new=AsyncMock()):
        with patch("backend.app.core.access.has_active_grant", return_value=False):
            with pytest.raises(HTTPException) as exc:
                _run(api.office_session_notes("p-a", 30, PADMIN))
            assert exc.value.status_code == 403
        with patch("backend.app.core.access.has_active_grant", return_value=True):
            notes = {n["id"]: n for n in _run(api.office_session_notes("p-a", 30, PADMIN))["notes"]}
    assert notes["s-1"]["note"] == "Went to the shops." and notes["s-1"]["worker_name"] == "Wendy"
    assert notes["s-2"]["withheld"] is True and "note" not in notes["s-2"]


def test_practice_coordinator_reads_branding_but_cannot_change_it():
    from backend.app.api import organization_branding

    with patch.object(organization_branding, "has_active_grant", return_value=False):
        with pytest.raises(HTTPException) as e:
            organization_branding._require_md(PADMIN)
    assert e.value.status_code == 403
    with _switch(True):
        assert asyncio.run(security.practice_admin_may_call("/api/organization/branding", PADMIN))
        assert not asyncio.run(security.practice_admin_may_call("/api/organization/branding/logo", PADMIN))
