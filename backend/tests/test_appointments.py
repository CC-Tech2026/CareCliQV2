"""Appointments (migration 281): who can book, who counts as a practitioner,
clashes, and that everything stays inside the caller's organisation.
"""
from __future__ import annotations

import asyncio
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from backend.app.api import appointments as appt
from backend.app.core import security

ORG = "00000000-0000-4000-8000-00000000000a"
OTHER = "00000000-0000-4000-8000-00000000000b"
COORD = {"sub": "co-1", "role": "support_coordinator", "organization_id": ORG}
MD = {"sub": "md-1", "role": "managing_director", "organization_id": ORG}
PADMIN = {"sub": "pa-1", "role": "practice_admin", "organization_id": ORG}
WORKER = {"sub": "sw-1", "role": "support_worker", "organization_id": ORG}


def _run(coro):
    return asyncio.run(coro)


class _Q:
    """Enough of the PostgREST builder for these endpoints."""

    def __init__(self, store, name):
        self.store, self.name, self.f, self.op, self.payload = store, name, [], "select", None

    def select(self, *_a, **_k):
        return self

    def eq(self, k, v):
        self.f.append(lambda r, k=k, v=v: str(r.get(k)) == str(v))
        return self

    def in_(self, k, vs):
        vs = {str(v) for v in vs}
        self.f.append(lambda r, k=k: str(r.get(k)) in vs)
        return self

    def lt(self, k, v):
        self.f.append(lambda r, k=k, v=v: str(r.get(k)) < v)
        return self

    def gt(self, k, v):
        self.f.append(lambda r, k=k, v=v: str(r.get(k)) > v)
        return self

    def gte(self, k, v):
        self.f.append(lambda r, k=k, v=v: str(r.get(k)) >= v)
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, *_a):
        return self

    def insert(self, row):
        self.op, self.payload = "insert", row
        return self

    def update(self, values):
        self.op, self.payload = "update", values
        return self

    def execute(self):
        rows = self.store.setdefault(self.name, [])
        if self.op == "insert":
            row = {"id": str(uuid.uuid4()), "status": "booked", **self.payload}
            rows.append(row)
            return MagicMock(data=[row])
        hit = [r for r in rows if all(f(r) for f in self.f)]
        if self.op == "update":
            for r in hit:
                r.update(self.payload)
        return MagicMock(data=[dict(r) for r in hit])


def _db(**tables):
    store = {k: [dict(r) for r in v] for k, v in tables.items()}
    client = MagicMock()
    client.table.side_effect = lambda name: _Q(store, name)
    return client, store


BASE = dict(
    organization_members=[
        {"user_id": "co-1", "organization_id": ORG, "role": "support_coordinator", "is_active": "true", "sees_clients": None, "discipline": "PBS"},
        {"user_id": "md-1", "organization_id": ORG, "role": "managing_director", "is_active": "true", "sees_clients": True, "discipline": "Psychology"},
        {"user_id": "md-2", "organization_id": ORG, "role": "support_coordinator", "is_active": "true", "sees_clients": False, "discipline": None},
        {"user_id": "sw-1", "organization_id": ORG, "role": "support_worker", "is_active": "true", "sees_clients": None, "discipline": None},
        {"user_id": "x-1", "organization_id": OTHER, "role": "support_coordinator", "is_active": "true", "sees_clients": None, "discipline": None},
    ],
    users=[
        {"id": "co-1", "full_name": "Alex Coord"},
        {"id": "md-1", "full_name": "Morgan Director"},
        {"id": "md-2", "full_name": "Office Only"},
        {"id": "sw-1", "full_name": "Sam Worker"},
        {"id": "x-1", "full_name": "Other Org"},
    ],
    participants=[
        {"id": "p-1", "organization_id": ORG, "full_name": "Liam Carter", "is_purged": False},
        {"id": "p-x", "organization_id": OTHER, "full_name": "Not Ours", "is_purged": False},
        {"id": "p-gone", "organization_id": ORG, "full_name": "Purged", "is_purged": True},
    ],
    appointments=[],
)


def _book(user, store_db, **over):
    body = {
        "participant_id": "p-1",
        "practitioner_id": "co-1",
        "starts_at": "2026-12-03T09:00:00+10:30",
        "ends_at": "2026-12-03T09:50:00+10:30",
        **over,
    }
    with patch.object(appt, "get_supabase_admin", return_value=store_db), \
         patch.object(appt.audit_service, "log_action", new=AsyncMock(return_value=True)):
        return _run(appt.book_appointment(appt.AppointmentIn(**body), user))


# ── Practitioners ────────────────────────────────────────────────────────


def test_practitioners_are_coordinators_by_default_plus_anyone_ticked():
    client, _ = _db(**BASE)
    with patch.object(appt, "get_supabase_admin", return_value=client):
        people = appt.practitioners(ORG)
    ids = {p["id"] for p in people}
    assert ids == {"co-1", "md-1"}  # md-2 unticked, sw-1 not by default, x-1 other org
    assert {p["id"]: p["discipline"] for p in people}["md-1"] == "Psychology"


# ── Booking ──────────────────────────────────────────────────────────────


def test_book_stores_utc_and_names_the_client():
    client, store = _db(**BASE)
    out = _book(COORD, client)
    assert out["client_display_name"] == "Liam Carter"
    assert out["practitioner_name"] == "Alex Coord"
    saved = store["appointments"][0]
    assert saved["organization_id"] == ORG and saved["starts_at"].startswith("2026-12-02T22:30:00")


def test_practice_coordinator_can_book_when_switched_on():
    client, _ = _db(**BASE)
    with patch.object(appt, "can_schedule", return_value=True):
        assert _book(PADMIN, client)["practitioner_id"] == "co-1"


def test_support_worker_cannot_book():
    client, _ = _db(**BASE)
    with pytest.raises(HTTPException) as e:
        _book(WORKER, client)
    assert e.value.status_code == 403


@pytest.mark.parametrize("over,code", [
    ({"practitioner_id": "md-2"}, 422),  # doesn't see clients
    ({"practitioner_id": "x-1"}, 422),  # another organisation
    ({"participant_id": "p-x"}, 404),  # another organisation's participant
    ({"participant_id": "p-gone"}, 404),  # de-identified
    ({"ends_at": "2026-12-03T08:00:00+10:30"}, 422),  # ends before it starts
    ({"starts_at": "2026-12-03T09:00:00"}, 422),  # no time zone
])
def test_bad_bookings_are_refused(over, code):
    client, _ = _db(**BASE)
    with pytest.raises(HTTPException) as e:
        _book(COORD, client, **over)
    assert e.value.status_code == code


def test_outside_client_by_name():
    client, store = _db(**BASE)
    out = _book(COORD, client, participant_id=None, client_name="  Jo Smith (OT, supervision) ", service_type="supervision", funding_source="private")
    assert out["client_display_name"] == "Jo Smith (OT, supervision)"
    assert store["appointments"][0]["participant_id"] is None


def test_needs_a_client():
    with pytest.raises(ValueError):
        appt.AppointmentIn(practitioner_id="co-1", starts_at="2026-12-03T09:00:00Z", ends_at="2026-12-03T10:00:00Z")


def test_clash_is_refused_unless_confirmed_and_cancelled_ones_dont_count():
    client, store = _db(**BASE)
    _book(COORD, client)
    with pytest.raises(HTTPException) as e:
        _book(COORD, client, starts_at="2026-12-03T09:30:00+10:30", ends_at="2026-12-03T10:30:00+10:30")
    assert e.value.status_code == 409 and e.value.detail["code"] == "clash"
    # Back to back is fine.
    _book(COORD, client, starts_at="2026-12-03T09:50:00+10:30", ends_at="2026-12-03T10:40:00+10:30")
    # Confirmed anyway.
    _book(COORD, client, starts_at="2026-12-03T09:30:00+10:30", ends_at="2026-12-03T10:00:00+10:30", allow_clash=True)
    for r in store["appointments"]:
        r["status"] = "cancelled"
    _book(COORD, client, starts_at="2026-12-03T09:30:00+10:30", ends_at="2026-12-03T10:00:00+10:30")


# ── Changing ─────────────────────────────────────────────────────────────


def _change(user, client, appointment_id, **body):
    with patch.object(appt, "get_supabase_admin", return_value=client), \
         patch.object(appt.audit_service, "log_action", new=AsyncMock(return_value=True)):
        return _run(appt.change_appointment(appointment_id, appt.AppointmentChange(**body), user))


def test_cancel_needs_a_reason():
    client, store = _db(**BASE)
    a = _book(COORD, client)
    with pytest.raises(HTTPException) as e:
        _change(COORD, client, a["id"], status="cancelled")
    assert e.value.status_code == 422
    out = _change(COORD, client, a["id"], status="cancelled", cancellation_reason="Client unwell")
    assert out["status"] == "cancelled"


def test_cannot_touch_another_organisations_appointment():
    client, store = _db(**BASE)
    a = _book(COORD, client)
    store["appointments"][0]["organization_id"] = OTHER
    with pytest.raises(HTTPException) as e:
        _change(COORD, client, a["id"], status="confirmed")
    assert e.value.status_code == 404


def test_moving_checks_clashes():
    client, _ = _db(**BASE)
    _book(COORD, client)
    b = _book(COORD, client, starts_at="2026-12-03T11:00:00+10:30", ends_at="2026-12-03T11:50:00+10:30")
    with pytest.raises(HTTPException) as e:
        _change(COORD, client, b["id"], starts_at="2026-12-03T09:10:00+10:30", ends_at="2026-12-03T10:00:00+10:30")
    assert e.value.status_code == 409
    moved = _change(MD, client, b["id"], practitioner_id="md-1", starts_at="2026-12-03T09:10:00+10:30", ends_at="2026-12-03T10:00:00+10:30")
    assert moved["practitioner_id"] == "md-1"


# ── Gate and migration ───────────────────────────────────────────────────


def test_gate_opens_appointments_to_the_practice_coordinator_only_when_on():
    with patch("backend.app.services.practice_admin_settings.is_enabled", return_value=True):
        assert _run(security.practice_admin_may_call("/api/appointments", PADMIN))
        assert _run(security.practice_admin_may_call("/api/appointments/abc", PADMIN))
    with patch("backend.app.services.practice_admin_settings.is_enabled", return_value=False):
        assert not _run(security.practice_admin_may_call("/api/appointments", PADMIN))


def test_migration_281():
    sql = (Path(__file__).resolve().parents[1] / "supabase" / "migrations" / "281_appointments.sql").read_text()
    assert "CREATE TABLE IF NOT EXISTS public.appointments" in sql
    assert "ENABLE ROW LEVEL SECURITY" in sql and "REVOKE ALL ON public.appointments FROM anon, authenticated" in sql
    assert "REFERENCES public.organizations" not in sql
    assert "ADD COLUMN IF NOT EXISTS sees_clients" in sql
    assert "uses_support_workers boolean NOT NULL DEFAULT true" in sql
