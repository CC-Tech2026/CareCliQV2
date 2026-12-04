"""What participant data reaches the browser (api/participants.py).

Lists carry names and status only (plus contact details for the office);
nothing clinical, behavioural, risk, history or location. A single record never
carries the restricted clinical fields for anyone but a coordinator or
director, the same rule GET /{id}/restricted-clinical enforces.
"""
from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from backend.app.api import participants as api

ORG = "org-1"
COORD = {"sub": "co", "role": "support_coordinator", "organization_id": ORG}
MD = {"sub": "md", "role": "managing_director", "organization_id": ORG}
WORKER = {"sub": "sw", "role": "support_worker", "organization_id": ORG}

FULL = {
    "id": "p1", "full_name": "Liam Carter", "preferred_name": "Liam", "ndis_number": "430000000",
    "organization_id": ORG, "plan_status": "active", "risk_level": "low", "goals": [{"id": "g"}],
    "date_of_birth": "2000-05-14", "phone": "0412", "email": "l@example.com", "address": "1 St",
    "case_manager_name": "Cam", "case_manager_email": "cam@example.com",
    "restricted_behavioural_notes": "restricted", "behaviour_support_plan": "bsp", "medications": "meds",
    "medical_alerts": "alert", "allergies": "nuts", "risk_management_plan": "plan", "risk_triggers": "t",
    "background_summary": "bg", "previous_visit_notes": "n", "worker_notes": "w", "gp_name": "Dr",
    "emergency_contact_number": "000", "address_history": [{"address": "old"}], "latitude": -34.9,
    "longitude": 138.6, "biological_sex": "f", "brand_new_column_added_later": "secret",
    "_assignment_user_ids": ["sw"],
}
NEVER_IN_A_LIST = (
    "restricted_behavioural_notes", "behaviour_support_plan", "medications", "medical_alerts", "allergies",
    "risk_management_plan", "risk_triggers", "background_summary", "previous_visit_notes", "worker_notes",
    "gp_name", "emergency_contact_number", "address_history", "latitude", "longitude", "biological_sex",
    "brand_new_column_added_later", "_assignment_user_ids",
)
CONTACT = ("date_of_birth", "phone", "email", "address", "case_manager_name", "case_manager_email")


def _list(user):
    with patch.object(api.participant_service, "get_all_participants", new=AsyncMock(return_value=[dict(FULL)])):
        return asyncio.run(api.list_participants(user))


@pytest.mark.parametrize("user", [COORD, MD, WORKER])
def test_lists_never_carry_clinical_history_location_or_new_columns(user):
    row = _list(user)[0]
    assert row["full_name"] == "Liam Carter" and row["ndis_number"] == "430000000" and row["goals"]
    assert not [k for k in NEVER_IN_A_LIST if k in row]


def test_contact_details_are_in_lists_for_the_office_only():
    for user in (COORD, MD):
        assert all(k in _list(user)[0] for k in CONTACT)
    worker_row = _list(WORKER)[0]
    assert not [k for k in CONTACT if k in worker_row]


def _record(user):
    with patch.object(api, "_require_participant_access", new=AsyncMock(return_value=dict(FULL))):
        return asyncio.run(api.get_participant("p1", user))


def test_a_support_worker_never_gets_the_restricted_clinical_fields():
    rec = _record(WORKER)
    assert not [k for k in api.RESTRICTED_CLINICAL_FIELDS if k in rec]
    assert not [k for k in rec if k.startswith("_")]
    assert rec["full_name"] == "Liam Carter"


@pytest.mark.parametrize("user", [COORD, MD])
def test_coordinators_and_directors_still_get_the_full_record(user):
    rec = _record(user)
    assert all(rec[k] for k in api.RESTRICTED_CLINICAL_FIELDS)


def test_a_support_workers_record_keeps_care_details_but_not_office_administration():
    full = {**FULL, "total_budget": 50000, "case_manager_phone": "1", "portal_review_date": "x",
            "daily_routine": "breakfast 8am", "communication_guidance": "short sentences"}
    with patch.object(api, "_require_participant_access", new=AsyncMock(return_value=full)):
        rec = asyncio.run(api.get_participant("p1", WORKER))
    for k in ("address_history", "latitude", "longitude", "total_budget", "case_manager_phone", "portal_review_date"):
        assert k not in rec, k
    for k in ("allergies", "daily_routine", "communication_guidance", "emergency_contact_number", "gp_name", "address", "phone"):
        assert k in rec, k
