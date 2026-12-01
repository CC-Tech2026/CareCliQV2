"""Participants for office work: the details a practice coordinator
(practice_admin) needs for intake, scheduling and billing, and nothing
clinical (docs/roles/practice_admin_plan.md, "participant admin projection").

The participant record also holds diagnoses, medications, behaviour support
and risk details, GP details and worker notes. Rather than stripping those
from the full record, these endpoints select only OFFICE_COLUMNS, so a column
added to the table later stays out until someone adds it here.

Coordinators and the director can use these too, but they have the full
participant pages already.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from ..core.access import (
    can_manage_intake,
    can_view_clinical,
    can_view_compliance_dates,
    get_user_id,
    get_user_organization_id,
)
from ..core.security import get_current_user
from ..services import audit_service
from ..services.access_log_service import log_participant_read
from ..services.supabase_client import get_supabase_admin

router = APIRouter(prefix="/office/participants", tags=["office-participants"])
due_router = APIRouter(prefix="/office/due-dates", tags=["office-participants"])

OFFICE_COLUMNS = (
    "id",
    "organization_id",
    "branch_id",
    "full_name",
    "preferred_name",
    "ndis_number",
    "date_of_birth",
    "email",
    "phone",
    "address",
    "plan_status",
    "plan_start_date",
    "plan_end_date",
    "plan_management_type",
    "service_category",
    "upcoming_review_date",
    "preferred_schedule",
    "case_manager_name",
    "case_manager_phone",
    "case_manager_email",
    "care_coordinator_id",
    "assigned_worker_id",
    "created_at",
)
# is_purged is read to drop de-identified records, never returned.
_SELECT = ", ".join((*OFFICE_COLUMNS, "is_purged"))


class OfficeParticipantUpdate(BaseModel):
    """Contact and scheduling details only. Plan dates, funding and the
    address (which moves upcoming shifts) stay on the coordinator pages."""

    preferred_name: Optional[str] = Field(default=None, max_length=120)
    email: Optional[str] = Field(default=None, max_length=254)
    phone: Optional[str] = Field(default=None, max_length=40)
    preferred_schedule: Optional[str] = Field(default=None, max_length=1000)
    case_manager_name: Optional[str] = Field(default=None, max_length=200)
    case_manager_phone: Optional[str] = Field(default=None, max_length=40)
    case_manager_email: Optional[str] = Field(default=None, max_length=254)


def _org(user: dict) -> str:
    if not can_manage_intake(user):
        raise HTTPException(status_code=403, detail="Office access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organization membership required.")
    return str(org_id)


def _one(org_id: str, participant_id: str) -> dict:
    rows = (
        get_supabase_admin()
        .table("participants")
        .select(_SELECT)
        .eq("id", participant_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    rows = [r for r in rows if r.get("is_purged") is not True]
    if not rows:
        raise HTTPException(status_code=404, detail="Participant not found.")
    return _only_office(rows[0])


def _only_office(row: dict) -> dict:
    """Belt and braces: whatever the query returned, only office columns leave."""
    return {k: row.get(k) for k in OFFICE_COLUMNS}


@router.get("")
async def list_office_participants(
    search: Optional[str] = Query(default=None, max_length=100),
    limit: int = Query(default=500, ge=1, le=2000),
    current_user: dict = Depends(get_current_user),
):
    org_id = _org(current_user)
    query = (
        get_supabase_admin()
        .table("participants")
        .select(_SELECT)
        .eq("organization_id", org_id)
        .order("full_name")
        .limit(limit)
    )
    term = (search or "").strip().replace(",", " ").replace("%", "")
    if term:
        query = query.or_(f"full_name.ilike.%{term}%,preferred_name.ilike.%{term}%,ndis_number.ilike.%{term}%")
    return [_only_office(r) for r in (query.execute().data or []) if r.get("is_purged") is not True]


@router.get("/{participant_id}")
async def get_office_participant(participant_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _org(current_user)
    row = _one(org_id, participant_id)
    await log_participant_read(
        participant_id,
        user_id=get_user_id(current_user),
        organization_id=org_id,
        purpose="Office details",
    )
    return row


@router.patch("/{participant_id}")
async def update_office_participant(
    participant_id: str,
    body: OfficeParticipantUpdate,
    current_user: dict = Depends(get_current_user),
):
    org_id = _org(current_user)
    _one(org_id, participant_id)  # 404 when not this organisation's
    changes = {k: (v.strip() if isinstance(v, str) else v) for k, v in body.model_dump(exclude_unset=True).items()}
    if not changes:
        raise HTTPException(status_code=422, detail="Nothing to change.")
    (
        get_supabase_admin()
        .table("participants")
        .update(changes)
        .eq("id", participant_id)
        .eq("organization_id", org_id)
        .execute()
    )
    try:
        await audit_service.log_action(
            action_type="participant.office_details_updated",
            entity_type="participant", entity_id=participant_id,
            user_id=str(get_user_id(current_user)), organization_id=org_id,
            details={"fields": sorted(changes)},
        )
    except Exception:
        pass
    return _one(org_id, participant_id)


@due_router.get("")
async def office_due_dates(
    days: int = Query(default=30, ge=1, le=180),
    current_user: dict = Depends(get_current_user),
):
    """Plan ends, participant reviews and behaviour support plan reviews due
    within `days`, plus anything overdue. Dates and names only."""
    from ..core.timezone import app_today
    from ..services.practice_admin_alerts import due_dates

    if not can_view_compliance_dates(current_user):
        raise HTTPException(status_code=403, detail="Office access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organization membership required.")
    return due_dates(str(org_id), today=app_today(), window_days=days)


# ── Documents and session notes ─────────────────────────────────────────
#
# Office documents (the NDIS plan, consent) are open to the office. Clinical
# documents and session notes need clinical access: coordinators and the
# director have it; a practice coordinator only with the director's
# time-limited "clinical_view" grant (access.can_view_clinical). Never,
# even with the grant: behaviour support plans and risk assessments (they set
# out restrictive practices), medication documents, and any session note
# flagged for restrictive practice.

DOCUMENTS_BUCKET = "participant-documents"
OFFICE_DOCUMENTS = {"ndis_plan": "NDIS plan", "consent": "Consent form"}
CLINICAL_DOCUMENTS = {
    "gp_letter": "GP letter",
    "clinical_assessment": "Clinical assessment report",
    "therapy_report": "Therapy report",
    "hospital_discharge": "Hospital discharge summary",
}
# Columns of a session a reader with clinical access sees. Not the voice
# transcript, audio, photos, body map, AI analysis or compliance fields.
NOTE_COLUMNS = (
    "id", "session_date", "started_at", "session_type", "duration_minutes", "status",
    "display_notes", "notes", "outcomes", "participant_response", "progress_toward_goals",
    "goal_progress_notes", "worker_id", "support_worker_id",
)
_RP_FLAGS = ("restrictive_practice_detected", "rp_incident_linked")


def _clinical_ok(user: dict) -> bool:
    return can_view_clinical(user, get_supabase_admin())


def _participant_in_org(org_id: str, participant_id: str) -> None:
    _one(org_id, participant_id)


@router.get("/{participant_id}/documents")
async def office_documents(participant_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _org(current_user)
    _participant_in_org(org_id, participant_id)
    clinical = _clinical_ok(current_user)
    allowed = {**OFFICE_DOCUMENTS, **(CLINICAL_DOCUMENTS if clinical else {})}
    rows = (
        get_supabase_admin()
        .table("participant_documents")
        .select("id, category, title, document_date, file_name, uploaded_at, archived_at")
        .eq("participant_id", participant_id)
        .eq("organization_id", org_id)
        .in_("category", sorted(allowed))
        .execute()
        .data
        or []
    )
    docs = [
        {
            "id": r["id"],
            "group": "office" if r.get("category") in OFFICE_DOCUMENTS else "clinical",
            "category_label": allowed.get(r.get("category") or "", "Document"),
            "title": r.get("title") or r.get("file_name"),
            "document_date": r.get("document_date"),
            "uploaded_at": r.get("uploaded_at"),
        }
        for r in rows
        if not r.get("archived_at")
    ]
    docs.sort(key=lambda d: str(d.get("document_date") or d.get("uploaded_at") or ""), reverse=True)
    return {"documents": docs, "clinical_access": clinical}


@router.get("/{participant_id}/documents/{document_id}/link")
async def office_document_link(participant_id: str, document_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _org(current_user)
    _participant_in_org(org_id, participant_id)
    allowed = {**OFFICE_DOCUMENTS, **(CLINICAL_DOCUMENTS if _clinical_ok(current_user) else {})}
    rows = (
        get_supabase_admin()
        .table("participant_documents")
        .select("id, category, file_path, file_name, archived_at")
        .eq("id", document_id)
        .eq("participant_id", participant_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    row = rows[0] if rows else None
    if not row or row.get("archived_at") or row.get("category") not in allowed:
        raise HTTPException(status_code=404, detail="Document not found.")
    try:
        signed = get_supabase_admin().storage.from_(DOCUMENTS_BUCKET).create_signed_url(row["file_path"], 600)
        url = signed.get("signedURL") or signed.get("signedUrl") or signed.get("signed_url")
    except Exception:
        url = None
    if not url:
        raise HTTPException(status_code=502, detail="The document couldn't be opened.")
    try:
        await audit_service.log_action(
            action_type="participant.document_viewed", entity_type="participant", entity_id=participant_id,
            user_id=str(get_user_id(current_user)), organization_id=org_id,
            details={"document_id": document_id, "file_name": row.get("file_name"), "via": "office"},
        )
    except Exception:
        pass
    return {"url": url, "file_name": row.get("file_name")}


@router.get("/{participant_id}/session-notes")
async def office_session_notes(
    participant_id: str,
    limit: int = Query(default=30, ge=1, le=100),
    current_user: dict = Depends(get_current_user),
):
    org_id = _org(current_user)
    if not _clinical_ok(current_user):
        raise HTTPException(status_code=403, detail="Session notes need clinical access from your managing director.")
    _participant_in_org(org_id, participant_id)
    db = get_supabase_admin()
    rows = (
        db.table("sessions")
        .select(", ".join((*NOTE_COLUMNS, *_RP_FLAGS)))
        .eq("patient_id", participant_id)
        .eq("organization_id", org_id)
        .order("session_date", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )
    worker_ids = {str(r.get("worker_id") or r.get("support_worker_id")) for r in rows if r.get("worker_id") or r.get("support_worker_id")}
    names: dict[str, str] = {}
    if worker_ids:
        for u in db.table("users").select("id, full_name").in_("id", sorted(worker_ids)).eq("organization_id", org_id).execute().data or []:
            names[str(u["id"])] = u.get("full_name") or "Worker"
    notes = []
    for r in rows:
        withheld = any(r.get(flag) for flag in _RP_FLAGS)
        wid = str(r.get("worker_id") or r.get("support_worker_id") or "")
        item = {
            "id": r["id"],
            "session_date": r.get("session_date") or r.get("started_at"),
            "session_type": r.get("session_type"),
            "duration_minutes": r.get("duration_minutes"),
            "worker_name": names.get(wid),
            "withheld": withheld,
        }
        if not withheld:
            item.update({
                "note": r.get("display_notes") or r.get("notes"),
                "outcomes": r.get("outcomes"),
                "participant_response": r.get("participant_response"),
                "progress_toward_goals": r.get("progress_toward_goals") or r.get("goal_progress_notes"),
            })
        notes.append(item)
    await log_participant_read(
        participant_id, user_id=get_user_id(current_user), organization_id=org_id,
        purpose="Session notes (office, clinical access)",
    )
    return {"notes": notes}
