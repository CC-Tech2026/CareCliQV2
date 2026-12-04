"""FastAPI router for participant (patient) endpoints."""

from __future__ import annotations

import logging

from datetime import date, datetime
from typing import Optional, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Query, status
from pydantic import BaseModel, Field

from ..core.errors import internal_error_detail
from ..core.access import has_org_wide_access
from ..core.security import get_current_user
from ..api.security import require_recent_reauth
from ..schemas.participant import (
    NDISPlanCreate,
    ParticipantCreate,
    ParticipantUpdate,
    PlanBudgetCategoryUpsert,
)
from ..schemas.progress import ParticipantProgressResponse
from ..services import funding_service, participant_service, progress_service

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/participants",
    tags=["participants"],
)


# ============================================================================
# Helpers
# ============================================================================


async def _require_participant_access(
    participant_id: str,
    current_user: dict,
):
    """
    Ensures:
    - participant exists
    - current user has access
    """

    participant = await participant_service.get_participant_by_id(
        participant_id,
        current_user,
    )

    if not participant:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Participant not found",
        )

    return participant


# ============================================================================
# Participant CRUD
# ============================================================================


# What a list of participants may carry. Lists show names and status, so
# they get only those fields: anything else (health, behaviour, risk, history,
# contacts, map coordinates, and any column added later) stays out of the
# browser until someone opens a participant they're allowed to see. An
# allowlist, so a new column is never sent by default.
LIST_FIELDS = frozenset({
    "id", "full_name", "preferred_name", "ndis_number", "organization_id", "branch_id",
    "assigned_worker_id", "allied_health_id", "care_coordinator_id", "clinician_id",
    "owner_user_id", "created_by", "user_id", "created_at", "updated_at", "profile_photo_url",
    "primary_disability", "service_category", "risk_level",
    "plan_status", "plan_start_date", "plan_end_date", "plan_management_type",
    "total_budget", "total_used", "upcoming_review_date", "portal_review_date",
    # Added by the list's own enrichment (plan fields above are overwritten from ndis_plans).
    "goals",
})
# Contact details the office needs to find someone, book a meeting or send an
# invoice. Coordinators and directors only; support workers get what a shift
# needs from their shift details instead.
OFFICE_LIST_FIELDS = frozenset({
    "date_of_birth", "email", "phone", "address", "case_manager_name", "case_manager_email",
})
# Coordinator and director only (GET /{id}/restricted-clinical enforces the
# same rule); never part of a participant record sent to anyone else.
RESTRICTED_CLINICAL_FIELDS = (
    "restricted_behavioural_notes", "behaviour_support_plan", "medications", "medical_alerts",
)


def list_view(row: dict, current_user: dict) -> dict:
    allowed = LIST_FIELDS | (OFFICE_LIST_FIELDS if has_org_wide_access(current_user) else frozenset())
    return {k: v for k, v in row.items() if k in allowed}


# Office administration a support worker doesn't need to support someone:
# funding, plan management, case manager, past addresses, exact map
# coordinates (the clock-in check runs on the server), portal follow-up and
# bookkeeping. Care and safety details (allergies, routines, behaviour and
# communication guidance, emergency contacts, GP, today's address and access
# notes) stay. Behaviour notes for a shift come through the worker's own
# shift and client endpoints, on purpose.
WORKER_HIDDEN_FIELDS = frozenset({
    "address_history", "latitude", "longitude",
    "case_manager_name", "case_manager_email", "case_manager_phone",
    "total_budget", "total_used", "ndis_plan_id", "plan_management_type",
    "portal_not_using_note", "portal_not_using_reason", "portal_not_using_recorded_at",
    "portal_not_using_recorded_by", "portal_review_date",
    "external_pseudonym", "pii_encrypted", "disposal_date", "is_purged",
    "briefing_content_version", "owner_user_id", "created_by",
})


def record_view(row: dict, current_user: dict) -> dict:
    """A participant record for whoever asked: the whole record for a
    coordinator or director; for anyone else, without the restricted clinical
    fields and the office administration above."""
    if not isinstance(row, dict) or has_org_wide_access(current_user):
        return row
    hidden = set(RESTRICTED_CLINICAL_FIELDS) | WORKER_HIDDEN_FIELDS
    return {k: v for k, v in row.items() if k not in hidden and not k.startswith("_")}


@router.get("")
async def list_participants(
    current_user: dict = Depends(get_current_user),
):
    """
    Returns participants visible to current user.

    Coordinator:
        - all organization participants

    Support worker:
        - assigned participants only

    Each as a short list entry (list_view), not the whole record.
    """

    rows = await participant_service.get_all_participants(current_user)
    return [list_view(r, current_user) for r in rows if isinstance(r, dict)]


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
)
async def create_participant(
    body: ParticipantCreate,
    current_user: dict = Depends(get_current_user),
):
    """
    Closed: new participants join through participant onboarding, which
    won't make them active until their service agreement is signed. Add
    them as an onboarding enquiry (POST /participant-intakes) instead.
    """

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can create participants",
        )
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=(
            "New participants join through onboarding, so their service agreement is signed before "
            "they're active. Add them as an onboarding enquiry instead."
        ),
    )


@router.get("/dashboard-stats")
async def dashboard_stats(
    current_user: dict = Depends(get_current_user),
):
    """
    Dashboard statistics scoped to visible participants.
    """

    return await participant_service.get_dashboard_stats(current_user)


@router.get("/{participant_id}")
async def get_participant(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Retrieve single participant. Restricted clinical fields only for a
    coordinator or director (record_view).
    """

    participant = await _require_participant_access(
        participant_id,
        current_user,
    )
    return record_view(participant, current_user)


@router.get("/{participant_id}/progress", response_model=ParticipantProgressResponse)
async def get_participant_progress(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Per-goal progress trajectories and plan renewal readiness (CARECLIQV2-76)."""
    from ..core.access import is_support_worker

    if is_support_worker(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Support workers cannot access participant progress trajectories",
        )

    await _require_participant_access(participant_id, current_user)
    return await progress_service.get_participant_progress(participant_id, current_user)


@router.put("/{participant_id}")
async def replace_participant(
    participant_id: str,
    body: ParticipantUpdate,
    current_user: dict = Depends(get_current_user),
):
    """
    Full replacement update.
    """

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can update participant records",
        )

    await _require_participant_access(
        participant_id,
        current_user,
    )

    updated = await participant_service.update_participant(
        participant_id,
        body,
        current_user,
    )

    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Participant not found",
        )

    return updated


@router.patch("/{participant_id}")
async def update_participant(
    participant_id: str,
    body: ParticipantUpdate,
    current_user: dict = Depends(get_current_user),
):
    """
    Partial update.
    """

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can update participant records",
        )

    await _require_participant_access(
        participant_id,
        current_user,
    )

    updated = await participant_service.update_participant(
        participant_id,
        body,
        current_user,
    )

    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Participant not found",
        )

    return updated


@router.delete(
    "/{participant_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_participant(
    participant_id: str,
    request: Request,
    current_user: dict = Depends(get_current_user),
):
    """
    Delete participant.

    Usually support coordinator only.
    """

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can delete participants",
        )

    require_recent_reauth(request, current_user)

    await _require_participant_access(
        participant_id,
        current_user,
    )

    deleted = await participant_service.delete_participant(
        participant_id,
        current_user,
    )

    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Participant not found",
        )

    return None


# ============================================================================
# NDIS Plans
# ============================================================================


@router.get("/{participant_id}/plan")
async def get_participant_plan(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Return active NDIS plan.
    """

    await _require_participant_access(
        participant_id,
        current_user,
    )

    plan = await funding_service.get_plan_for_participant(
        participant_id,
    )

    if not plan:
        return {
            "has_plan": False,
        }

    return plan


@router.get("/{participant_id}/plans")
async def get_all_participant_plans(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Return all participant plans.
    """

    await _require_participant_access(
        participant_id,
        current_user,
    )

    return await funding_service.get_all_plans_for_participant(
        participant_id,
    )


@router.post(
    "/{participant_id}/plan",
    status_code=status.HTTP_201_CREATED,
)
async def create_participant_plan(
    participant_id: str,
    body: NDISPlanCreate,
    current_user: dict = Depends(get_current_user),
):
    """
    Create or update participant NDIS plan.
    """

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can create or update NDIS plans",
        )

    await _require_participant_access(
        participant_id,
        current_user,
    )

    plan_data = {
        "plan_number": body.plan_number,
        "plan_start": str(body.plan_start),
        "plan_end": str(body.plan_end),
        "total_funding": body.total_funding,
    }
    if body.status:
        plan_data["status"] = body.status

    try:
        plan = await funding_service.create_or_update_plan(
            participant_id,
            plan_data,
        )

        return await funding_service.get_budget_summary(
            participant_id,
        )

    except Exception as exc:
        logger.exception(
            "create_participant_plan(%s) failed",
            participant_id,
        )

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


# ============================================================================
# Budgets
# ============================================================================


@router.get("/{participant_id}/budget-summary")
async def get_budget_summary(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Budget totals + usage summary.
    """

    await _require_participant_access(
        participant_id,
        current_user,
    )

    return await funding_service.get_budget_summary(
        participant_id,
    )


@router.get("/{participant_id}/plan/budget-categories")
async def get_plan_budget_categories(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Fundable categories available for this participant's organization.

    Sourced from the org's loaded NDIS pricing schedule when one exists;
    falls back to the 3 legacy broad buckets otherwise.
    """

    participant = await _require_participant_access(
        participant_id,
        current_user,
    )

    org_id = participant.get("organization_id")
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Participant has no organization",
        )

    return await funding_service.list_available_categories(org_id)


@router.post("/{participant_id}/plan/budgets", status_code=status.HTTP_201_CREATED)
async def upsert_plan_budget_category(
    participant_id: str,
    body: PlanBudgetCategoryUpsert,
    current_user: dict = Depends(get_current_user),
):
    """
    Add or update a funded category and its allocated amount on the
    participant's NDIS plan. Part of the "Set Up NDIS Plan" flow.
    """

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can edit plan budgets",
        )

    participant = await _require_participant_access(
        participant_id,
        current_user,
    )

    org_id = participant.get("organization_id")
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Participant has no organization",
        )

    available = await funding_service.list_available_categories(org_id)
    matched = next((c for c in available if c["category"] == body.category), None)
    if not matched:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"'{body.category}' is not a fundable category for this organization",
        )

    plan = await funding_service.get_latest_plan_for_participant(participant_id)
    if not plan or not plan.get("id"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Set up the participant's NDIS plan before adding category budgets",
        )

    await funding_service.upsert_plan_budget(
        plan["id"],
        body.category,
        body.allocated_amount,
        category_group=matched["category_group"],
        category_name=matched["category_name"],
    )

    return await funding_service.get_budget_summary(participant_id)


@router.delete("/{participant_id}/plan/budgets/{category}")
async def delete_plan_budget_category(
    participant_id: str,
    category: str,
    current_user: dict = Depends(get_current_user),
):
    """Remove a funded category from the participant's NDIS plan."""

    if not has_org_wide_access(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators can edit plan budgets",
        )

    await _require_participant_access(
        participant_id,
        current_user,
    )

    plan = await funding_service.get_latest_plan_for_participant(participant_id)
    if not plan or not plan.get("id"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Participant has no NDIS plan",
        )

    await funding_service.delete_plan_budget(plan["id"], category)

    return await funding_service.get_budget_summary(participant_id)


@router.get("/{participant_id}/budget-usage")
async def get_budget_usage(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Detailed budget usage history.
    """

    await _require_participant_access(
        participant_id,
        current_user,
    )

    return await funding_service.get_budget_usage_history(
        participant_id,
    )


# ============================================================================
# Compliance History
# ============================================================================


@router.get("/{participant_id}/compliance-history")
async def get_compliance_history(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Compliance audit history for participant sessions.
    """

    from ..services.funding_service import (
        get_compliance_audit_logs,
    )
    from ..services.session_service import (
        get_sessions_by_participant,
    )

    await _require_participant_access(
        participant_id,
        current_user,
    )

    sessions = await get_sessions_by_participant(
        participant_id,
        current_user,
    )

    history = []

    for session in sessions[:20]:
        logs = await get_compliance_audit_logs(
            session["id"],
        )

        if not logs:
            continue

        history.append(
            {
                "session_id": session["id"],
                "session_date": session.get("session_date"),
                "session_type": session.get("session_type"),
                "latest_audit": logs[0],
            }
        )

    return history


@router.get("/{participant_id}/compliance-breakdown")
async def get_compliance_breakdown(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Compliance is not one blended number — this breaks it into the categories that
    actually drive it (session documentation, medications, incidents, plan/budget), reusing
    the same signals the org-wide Compliance Centre already computes per participant
    (see compliance_centre_participants in api/compliance.py), scoped to a single one."""
    from ..core.access import get_user_organization_id
    from ..services.supabase_client import get_supabase_admin

    await _require_participant_access(participant_id, current_user)
    org_id = str(get_user_organization_id(current_user) or "")
    supabase = get_supabase_admin()

    # Session documentation
    from ..services.session_service import get_sessions_by_participant
    sessions = await get_sessions_by_participant(participant_id, current_user)
    scored = [float(s["compliance_score"]) for s in sessions if s.get("compliance_score") is not None]
    avg_score = round(sum(scored) / len(scored), 1) if scored else None
    notes_text = f"all {len(scored)} progress notes" if len(scored) != 1 else "its 1 progress note"
    if avg_score is None:
        sessions_status, sessions_detail = "none", "No progress notes have a quality score yet."
    elif avg_score >= 85:
        sessions_status, sessions_detail = "good", f"Average quality {avg_score}% across {notes_text}."
    elif avg_score >= 60:
        sessions_status, sessions_detail = "attention", f"Average quality {avg_score}% across {notes_text}. Below 85% needs review."
    else:
        sessions_status, sessions_detail = "critical", f"Average quality {avg_score}% across {notes_text}. Below 60% needs action."

    # Medications
    from ..services import medication_service
    medications = medication_service.list_medications(participant_id, str(org_id))
    pending = [m for m in medications if m.get("status") == "pending_verification"]
    if pending:
        med_status, med_detail = "attention", f"{len(pending)} medication{'s' if len(pending) != 1 else ''} waiting to be verified."
    elif not medications:
        med_status, med_detail = "none", "No medications on file."
    else:
        med_status, med_detail = "good", f"{len(medications)} medication{'s' if len(medications) != 1 else ''} on file, all verified."

    # Incidents
    try:
        inc_resp = (
            supabase.table("incidents")
            .select("id", count="exact")
            .eq("organization_id", org_id)
            .eq("participant_id", participant_id)
            .eq("ndis_reportable", True)
            .in_("status", ["reported", "under_investigation"])
            .execute()
        )
        open_reportable = inc_resp.count or 0
    except Exception:
        open_reportable = 0
    if open_reportable:
        incidents_status, incidents_detail = "attention", f"{open_reportable} open NDIS-reportable incident(s)."
    else:
        incidents_status, incidents_detail = "good", "No open NDIS-reportable incidents."

    # Plan & budget
    plan_issues: list[str] = []
    try:
        plan_resp = (
            supabase.table("ndis_plans")
            .select("agreement_status")
            .eq("organization_id", org_id)
            .eq("patient_id", participant_id)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        plan_rows = plan_resp.data or []
        agreement_status = plan_rows[0].get("agreement_status") if plan_rows else None
    except Exception:
        agreement_status = None
    if agreement_status and agreement_status != "signed":
        plan_issues.append("service agreement not signed")
    try:
        budget = await funding_service.get_budget_summary(participant_id)
        overspent = [b["category_label"] for b in budget.get("budgets", []) if b.get("overspent")]
        if overspent:
            plan_issues.append(f"{len(overspent)} budget category(ies) overspent")
    except Exception:
        pass
    if plan_issues:
        plan_status, plan_detail = "attention", "; ".join(plan_issues).capitalize() + "."
    else:
        plan_status, plan_detail = "good", "Agreement signed, no budget categories overspent."

    categories = [
        {"key": "sessions", "label": "Session Documentation", "status": sessions_status, "detail": sessions_detail, "score": avg_score},
        {"key": "medications", "label": "Medications", "status": med_status, "detail": med_detail},
        {"key": "incidents", "label": "Incidents", "status": incidents_status, "detail": incidents_detail},
        {"key": "plan", "label": "Plan & Budget", "status": plan_status, "detail": plan_detail},
    ]
    return {"overall_score": avg_score, "categories": categories}


# ── Restricted Clinical (Coordinator-only) ────────────────────────────────────

@router.get("/{participant_id}/restricted-clinical")
async def get_restricted_clinical(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Full medical history + restricted behavioural notes — Support Coordinator only."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    participant = await _require_participant_access(participant_id, current_user)
    return {
        "restricted_behavioural_notes": participant.get("restricted_behavioural_notes"),
        "behaviour_support_plan": participant.get("behaviour_support_plan"),
        "medications": participant.get("medications"),
        "medical_alerts": participant.get("medical_alerts"),
    }


class RestrictedClinicalUpdate(BaseModel):
    restricted_behavioural_notes: Optional[str] = None
    behaviour_support_plan: Optional[str] = None
    medications: Optional[str] = None
    medical_alerts: Optional[str] = None


@router.patch("/{participant_id}/restricted-clinical")
async def update_restricted_clinical(
    participant_id: str,
    body: RestrictedClinicalUpdate,
    current_user: dict = Depends(get_current_user),
):
    """Update restricted clinical fields — Support Coordinator only."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..services.supabase_client import get_supabase_admin
    supabase = get_supabase_admin()
    update_data = {k: v for k, v in body.model_dump().items() if v is not None}
    if not update_data:
        raise HTTPException(status_code=422, detail="No fields to update.")
    try:
        result = supabase.table("participants").update(update_data).eq("id", participant_id).execute()
        return result.data[0] if result.data else update_data
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Update failed", e))



class ParticipantRecordsExport(BaseModel):
    sections: list[Literal["details", "plan", "support", "allergies", "goals", "contacts"]] = Field(default_factory=list, max_length=6)
    invoice_ids: list[str] = Field(default_factory=list, max_length=25)
    format: Literal["pdf", "zip"] = "zip"
    # Period export: every linked invoice created in the period (instead of
    # hand-picked invoice_ids) and/or a shift history summary for the period.
    all_invoices: bool = False
    invoice_status: Optional[Literal["draft", "finalized", "issued", "sent", "paid", "overdue", "void", "cancelled"]] = None
    include_shifts: bool = False
    date_from: Optional[date] = None
    date_to: Optional[date] = None
    # Documents on file: imported GP letters, assessments and medication
    # paperwork, copied into the ZIP as they were received.
    include_documents: bool = False


@router.get("/{participant_id}/invoices")
async def participant_invoices(
    participant_id: str,
    page: int = Query(default=1, ge=1),
    search: str = Query(default="", max_length=100),
    invoice_status: Optional[Literal["draft", "finalized", "issued", "sent", "paid", "overdue", "void", "cancelled"]] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    current_user: dict = Depends(get_current_user),
):
    from ..services import billing_service, participant_records_service
    billing_service._require_billing_role(current_user)
    await _require_participant_access(participant_id, current_user)
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="The end date must be on or after the start date.")
    query = participant_records_service.invoice_query(current_user, participant_id)
    if invoice_status:
        query = query.eq("status", invoice_status)
    if search.strip():
        term = search.strip().replace("%", "").replace("_", "")
        query = query.ilike("invoice_number", f"%{term}%")
    if date_from:
        query = query.gte("created_at", f"{date_from.isoformat()}T00:00:00Z")
    if date_to:
        from datetime import timedelta
        query = query.lt("created_at", f"{(date_to + timedelta(days=1)).isoformat()}T00:00:00Z")
    rows = query.order("created_at", desc=True).order("id").range((page - 1) * 25, page * 25).execute().data or []
    return {"invoices": rows[:25], "has_more": len(rows) > 25}


@router.get("/{participant_id}/invoices/summary")
async def participant_invoice_summary(
    participant_id: str,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    current_user: dict = Depends(get_current_user),
):
    from ..services import billing_service, participant_records_service
    billing_service._require_billing_role(current_user)
    await _require_participant_access(participant_id, current_user)
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="The end date must be on or after the start date.")
    return participant_records_service.invoice_summary(current_user, participant_id, date_from, date_to)


@router.post("/{participant_id}/records-export")
async def export_participant_records(participant_id: str, body: ParticipantRecordsExport, current_user: dict = Depends(get_current_user)):
    from fastapi.responses import Response
    from ..services import billing_service, participant_records_service
    from ..services.participant_profile_export_service import ParticipantProfileExportError
    # Profile and shift history are coordinator records; invoices are only
    # checked (MD or invoicing grant) inside export_records when requested.
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    try:
        filename, content, media_type = await participant_records_service.export_records(
            current_user,
            participant_id,
            body.sections,
            body.invoice_ids,
            body.format,
            all_invoices=body.all_invoices,
            invoice_status=body.invoice_status,
            include_shifts=body.include_shifts,
            date_from=body.date_from,
            date_to=body.date_to,
            include_documents=body.include_documents,
        )
    except ParticipantProfileExportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception:
        logger.exception("Participant records export failed")
        raise HTTPException(status_code=502, detail="The export could not be prepared. No files were downloaded. Try again or check the invoice PDFs.")
    return Response(content=content, media_type=media_type, headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"})


@router.get("/{participant_id}/export")
async def export_participant_profile(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Coordinator/MD export of a participant's full profile as a branded PDF."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)

    from fastapi.responses import Response

    from ..core.access import get_user_organization_id
    from ..services.participant_profile_export_service import (
        ParticipantProfileExportError,
        render_participant_profile_pdf,
    )

    org_id = str(get_user_organization_id(current_user) or "")
    try:
        filename, pdf_bytes = await render_participant_profile_pdf(org_id, participant_id)
    except ParticipantProfileExportError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ── Shift context (Coordinator authoring — CARECLIQV2-295) ─────────────────────

class AllergyItem(BaseModel):
    id: Optional[str] = None
    allergen: str
    severity: str = "mild"
    notes: Optional[str] = None


class BehaviouralNoteItem(BaseModel):
    title: str = "Behavioural note"
    body: str


class ShiftContextUpdate(BaseModel):
    preferred_name: Optional[str] = None
    case_manager_name: Optional[str] = None
    case_manager_phone: Optional[str] = None
    # Structured reference to the participant's care coordinator (an
    # internal support_coordinator/managing_director account) — distinct
    # from case_manager_* above, which is the free-text NDIS plan-management
    # billing contact and stays untouched by this field.
    care_coordinator_id: Optional[str] = None
    gp_name: Optional[str] = None
    gp_phone: Optional[str] = None
    gp_practice: Optional[str] = None
    emergency_contact: Optional[dict] = None
    next_of_kin: Optional[dict] = None
    likes_dislikes: Optional[str] = None
    sensory_preferences: Optional[str] = None
    cultural_preferences: Optional[str] = None
    communication_preferences: Optional[str] = None
    communication_guidance: Optional[str] = None
    preferred_activities: Optional[list[str]] = None
    previous_visit_notes: Optional[str] = None
    current_conditions: Optional[str] = None
    behavioural_notes: Optional[list[BehaviouralNoteItem]] = None
    allergies: Optional[list[AllergyItem]] = None
    background_summary: Optional[str] = None
    briefing_alerts: Optional[list[str]] = None


@router.get("/{participant_id}/shift-context")
async def get_shift_context(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Coordinator view of participant shift-context fields."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..core.access import get_user_organization_id
    from ..services import briefing_service
    from ..services.shift_service import _fetch_participant_context
    from ..services.supabase_client import get_supabase_admin

    org_id = str(get_user_organization_id(current_user) or "")
    ctx = _fetch_participant_context(participant_id, org_id)
    if not ctx:
        raise HTTPException(status_code=404, detail="Participant not found")
    try:
        supabase = get_supabase_admin()
        patient_resp = (
            supabase.table("participants")
            .select("background_summary, background_summary_updated_at")
            .eq("id", participant_id)
            .limit(1)
            .execute()
        )
        patient_row = (patient_resp.data or [{}])[0]
        ctx["background_summary"] = patient_row.get("background_summary")
        ctx["background_summary_updated_at"] = patient_row.get("background_summary_updated_at")
        ctx["briefing_alerts"] = [
            row.get("alert_text") or ""
            for row in briefing_service.list_participant_briefing_alerts(participant_id, org_id)
        ]
    except Exception:
        ctx.setdefault("briefing_alerts", [])
    return ctx


@router.patch("/{participant_id}/shift-context")
async def update_shift_context(
    participant_id: str,
    body: ShiftContextUpdate,
    current_user: dict = Depends(get_current_user),
):
    """Update participant shift-context fields — coordinator only."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..core.access import get_user_organization_id
    from ..services.supabase_client import get_supabase_admin

    supabase = get_supabase_admin()
    org_id = str(get_user_organization_id(current_user) or "")
    now = datetime.utcnow().isoformat() + "Z"

    if body.care_coordinator_id:
        coordinator = (
            supabase.table("users")
            .select("id, role")
            .eq("id", body.care_coordinator_id)
            .eq("organization_id", org_id)
            .maybe_single()
            .execute()
        )
        if not coordinator or not coordinator.data or coordinator.data.get("role") not in (
            "support_coordinator",
            "managing_director",
        ):
            raise HTTPException(
                status_code=422,
                detail="care_coordinator_id must be an existing coordinator or managing director in this organization.",
            )

    patient_fields = {
        k: v
        for k, v in {
            "preferred_name": body.preferred_name,
            "case_manager_name": body.case_manager_name,
            "case_manager_phone": body.case_manager_phone,
            "care_coordinator_id": body.care_coordinator_id,
            "gp_name": body.gp_name,
            "gp_phone": body.gp_phone,
            "gp_practice": body.gp_practice,
            "emergency_contact": body.emergency_contact,
            "next_of_kin": body.next_of_kin,
            "likes_dislikes": body.likes_dislikes,
            "sensory_preferences": body.sensory_preferences,
            "cultural_preferences": body.cultural_preferences,
            "communication_preferences": body.communication_preferences,
            "communication_guidance": body.communication_guidance,
            "preferred_activities": body.preferred_activities,
            "current_conditions": body.current_conditions,
            "behavioural_notes": (
                [n.model_dump() for n in body.behavioural_notes]
                if body.behavioural_notes is not None
                else None
            ),
        }.items()
        if v is not None
    }
    if body.previous_visit_notes is not None:
        patient_fields["previous_visit_notes"] = body.previous_visit_notes
        patient_fields["previous_visit_notes_updated_at"] = now

    if body.background_summary is not None:
        from ..services import briefing_service

        try:
            briefing_service.update_participant_background_summary(
                participant_id, org_id, body.background_summary
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    if body.briefing_alerts is not None:
        from ..services import briefing_service

        try:
            briefing_service.save_participant_briefing_alerts(
                participant_id, org_id, body.briefing_alerts
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    if patient_fields:
        try:
            supabase.table("participants").update(patient_fields).eq("id", participant_id).execute()
        except Exception as e:
            raise HTTPException(status_code=500, detail=internal_error_detail("Update failed", e)) from e

    if body.allergies is not None:
        try:
            supabase.table("participant_allergies").delete().eq(
                "participant_id", participant_id
            ).eq("organization_id", org_id).execute()
            for item in body.allergies:
                supabase.table("participant_allergies").insert({
                    "participant_id": participant_id,
                    "organization_id": org_id,
                    "allergen": item.allergen,
                    "severity": item.severity,
                    "notes": item.notes,
                    "updated_at": now,
                }).execute()
        except Exception as e:
            raise HTTPException(status_code=500, detail=internal_error_detail("Allergy update failed", e)) from e

    from ..services import briefing_service
    from ..services.shift_service import _fetch_participant_context

    ctx = _fetch_participant_context(participant_id, org_id)
    try:
        patient_resp = (
            supabase.table("participants")
            .select("background_summary, background_summary_updated_at")
            .eq("id", participant_id)
            .limit(1)
            .execute()
        )
        patient_row = (patient_resp.data or [{}])[0]
        ctx["background_summary"] = patient_row.get("background_summary")
        ctx["background_summary_updated_at"] = patient_row.get("background_summary_updated_at")
        ctx["briefing_alerts"] = [
            row.get("alert_text") or ""
            for row in briefing_service.list_participant_briefing_alerts(participant_id, org_id)
        ]
    except Exception:
        ctx.setdefault("briefing_alerts", [])
    return ctx


# ── Safety protocols (coordinator authoring) ───────────────────────────────────

from ..schemas.safety_protocol import SafetyProtocolUpdate
from ..services import safety_protocol_service


@router.get("/{participant_id}/safety-protocol")
async def get_safety_protocol(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..core.access import get_user_organization_id

    org_id = str(get_user_organization_id(current_user) or "")
    return safety_protocol_service.get_protocol(participant_id, org_id)


@router.put("/{participant_id}/safety-protocol")
async def update_safety_protocol(
    participant_id: str,
    body: SafetyProtocolUpdate,
    current_user: dict = Depends(get_current_user),
):
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..core.access import get_user_organization_id

    org_id = str(get_user_organization_id(current_user) or "")
    try:
        return safety_protocol_service.upsert_protocol(
            participant_id,
            org_id,
            body,
            updated_by=current_user.get("sub"),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


class CheckInCodeCreate(BaseModel):
    label: str = "Primary location"
    latitude: Optional[float] = None
    longitude: Optional[float] = None


@router.get("/{participant_id}/check-in-codes")
async def list_check_in_codes(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """List active QR check-in codes for a participant (CARECLIQV2-200)."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..core.access import get_user_organization_id
    from ..services.check_in_service import list_participant_check_in_codes

    org_id = str(get_user_organization_id(current_user) or "")
    return list_participant_check_in_codes(participant_id, org_id)


@router.post("/{participant_id}/check-in-codes", status_code=status.HTTP_201_CREATED)
async def create_check_in_code(
    participant_id: str,
    body: CheckInCodeCreate,
    current_user: dict = Depends(get_current_user),
):
    """Generate a QR check-in code for a participant location (CARECLIQV2-200)."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator access required.")
    await _require_participant_access(participant_id, current_user)
    from ..core.access import get_user_id, get_user_organization_id
    from ..services.check_in_service import create_participant_check_in_code

    org_id = str(get_user_organization_id(current_user) or "")
    try:
        return create_participant_check_in_code(
            participant_id,
            org_id,
            label=body.label,
            latitude=body.latitude,
            longitude=body.longitude,
            created_by=get_user_id(current_user),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
