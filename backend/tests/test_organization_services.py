"""Each provider's own services (migration 282): only the director changes
the list, it stays inside the organisation, and booking an appointment for a
service saves the service and its name.
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from backend.app.api import appointments as appt
from backend.app.api import organization_services as svc
from backend.tests.test_appointments import BASE, COORD, MD, ORG, OTHER, PADMIN, WORKER, _Q

MIGRATION = Path(__file__).resolve().parents[1] / "supabase" / "migrations" / "282_organization_services.sql"


class _BoolQ(_Q):
    """PostgREST compares booleans as text; match 'true' to True like it does."""

    def eq(self, k, v):
        self.f.append(lambda r, k=k, v=v: str(r.get(k)).lower() == str(v).lower())
        return self

    def execute(self):
        if self.op == "insert" and isinstance(self.payload, list):
            rows = self.store.setdefault(self.name, [])
            made = [{"id": f"new-{len(rows) + i}", "is_active": True, **r} for i, r in enumerate(self.payload)]
            rows.extend(made)
            return MagicMock(data=made)
        return super().execute()


def _db(**tables):
    store = {k: [dict(r) for r in v] for k, v in tables.items()}
    client = MagicMock()
    client.table.side_effect = lambda name: _BoolQ(store, name)
    return client, store


def _run(coro):
    return asyncio.run(coro)


SERVICES = [
    {"id": "s-1", "organization_id": ORG, "name": "Psychotherapy", "kind": "session", "default_minutes": 60,
     "delivery_mode": None, "funding_source": "ndis", "ndis_item_number": None, "medicare_item_number": None,
     "price_cents": None, "is_active": True, "sort_order": 1},
    {"id": "s-old", "organization_id": ORG, "name": "Old service", "kind": "other", "default_minutes": 30,
     "is_active": False, "sort_order": 2},
    {"id": "s-x", "organization_id": OTHER, "name": "Theirs", "kind": "session", "default_minutes": 60,
     "is_active": True, "sort_order": 1},
]


def _patched(client):
    return (
        patch.object(svc, "get_supabase_admin", return_value=client),
        patch.object(appt, "get_supabase_admin", return_value=client),
        patch.object(svc.audit_service, "log_action", new=AsyncMock(return_value=True)),
        patch.object(appt.audit_service, "log_action", new=AsyncMock(return_value=True)),
    )


def _with(client, fn):
    a, b, c, d = _patched(client)
    with a, b, c, d:
        return fn()


def test_migration_is_rerunnable_and_api_only():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS public.organization_services" in sql
    assert "ADD COLUMN IF NOT EXISTS service_id" in sql
    assert "ADD COLUMN IF NOT EXISTS service_name" in sql
    assert "REVOKE ALL ON public.organization_services FROM anon, authenticated" in sql
    assert "REFERENCES public.organizations" not in sql


@pytest.mark.parametrize("user", [COORD, PADMIN, WORKER])
def test_only_the_director_manages_the_list(user):
    client, _ = _db(organization_services=SERVICES)
    with pytest.raises(HTTPException) as e:
        _with(client, lambda: _run(svc.list_services(user)))
    assert e.value.status_code == 403
    with pytest.raises(HTTPException):
        _with(client, lambda: _run(svc.add_service(svc.ServiceIn(name="Counselling"), user)))


def test_director_sees_only_their_own_services_with_suggestions():
    client, _ = _db(organization_services=SERVICES)
    out = _with(client, lambda: _run(svc.list_services(MD)))
    assert {s["id"] for s in out["services"]} == {"s-1", "s-old"}
    assert out["suggestions"]


def test_adding_a_duplicate_name_is_refused_but_archived_names_can_return():
    client, store = _db(organization_services=SERVICES)
    with pytest.raises(HTTPException) as e:
        _with(client, lambda: _run(svc.add_service(svc.ServiceIn(name="  psychotherapy "), MD)))
    assert e.value.status_code == 409
    made = _with(client, lambda: _run(svc.add_service(svc.ServiceIn(name="Old service", default_minutes=45), MD)))
    assert made["organization_id"] == ORG and made["default_minutes"] == 45
    assert made["sort_order"] == 3


def test_bulk_add_skips_names_already_listed():
    client, store = _db(organization_services=SERVICES)
    body = svc.BulkIn(services=[svc.ServiceIn(name="Psychotherapy"), svc.ServiceIn(name="Counselling", kind="counselling")])
    out = _with(client, lambda: _run(svc.add_services(body, MD)))
    assert [r["name"] for r in out["added"]] == ["Counselling"]


def test_archiving_and_editing_stay_inside_the_organisation():
    client, store = _db(organization_services=SERVICES)
    with pytest.raises(HTTPException) as e:
        _with(client, lambda: _run(svc.change_service("s-x", svc.ServiceChange(is_active=False), MD)))
    assert e.value.status_code == 404
    _with(client, lambda: _run(svc.change_service("s-1", svc.ServiceChange(is_active=False), MD)))
    assert next(s for s in store["organization_services"] if s["id"] == "s-1")["is_active"] is False


def test_setup_lists_only_active_services_of_the_callers_organisation():
    client, _ = _db(**BASE, organizations=[], organization_services=SERVICES)
    with patch.object(appt.practice_admin_settings, "uses_support_workers", return_value=False):
        out = _with(client, lambda: _run(appt.appointments_setup(COORD)))
    assert [s["id"] for s in out["services"]] == ["s-1"]


def _book(user, client, **over):
    body = {
        "participant_id": "p-1",
        "practitioner_id": "co-1",
        "starts_at": "2026-12-03T09:00:00+10:30",
        "ends_at": "2026-12-03T10:00:00+10:30",
        **over,
    }
    return _with(client, lambda: _run(appt.book_appointment(appt.AppointmentIn(**body), user)))


def test_booking_a_service_saves_it_and_its_name():
    client, store = _db(**BASE, organization_services=SERVICES)
    made = _book(COORD, client, service_id="s-1")
    assert made["service_id"] == "s-1"
    assert made["service_name"] == "Psychotherapy"
    assert made["service_type"] == "session"


@pytest.mark.parametrize("service_id", ["s-x", "s-old", "nope"])
def test_booking_another_providers_or_archived_service_is_refused(service_id):
    client, store = _db(**BASE, organization_services=SERVICES)
    with pytest.raises(HTTPException) as e:
        _book(COORD, client, service_id=service_id)
    assert e.value.status_code == 422
    assert store["appointments"] == []


def test_booking_without_a_service_still_uses_the_built_in_types():
    client, store = _db(**BASE, organization_services=[])
    made = _book(COORD, client, service_type="counselling")
    assert made["service_type"] == "counselling"
    assert "service_id" not in made or made["service_id"] is None
