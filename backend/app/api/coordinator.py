from __future__ import annotations
from typing import Literal

import json
import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field
from postgrest.exceptions import APIError

logger = logging.getLogger(__name__)

from ..core.errors import internal_error_detail
from ..core.access import PARTICIPANT_ROLES, get_user_id, get_user_organization_id, is_coordinator_role, is_managing_director, get_coordinator_team_ids, has_org_wide_access, has_active_grant, can_schedule, practice_admin_active
from ..core.config import settings
from ..core.security import get_current_user
from ..core.timezone import parse_shift_datetime, participant_timezone, request_timezone
from ..services.compliance_engine import collect_budget_rule_alerts_from_sessions
from ..services.shift_verification_service import session_note_text
from ..services.pattern_detection_service import (
    dismiss_pattern,
    get_active_patterns,
    run_pattern_detection_for_org,
)
from ..services import participant_service, privacy_service, session_service, shift_service
from ..services.funding_service import (
    normalize_goal_support_category,
    require_active_plan_for_participant,
)
from ..services import roster_eligibility_service
from ..services import agreement_support_service, shift_task_service
from ..services.notification_service import (
    notify_certification_expiry,
    notify_coordinator_message,
    notify_conversation_message,
    _user_display_name,
    notify_feedback_received,
    notify_shift_cancelled,
    notify_shift_change,
    notify_worker,
)
from ..services import audit_service, conversation_service, shift_offer_service, worker_matching_service
from ..services import worker_buddy_service
from ..services import (
    compliance_evidence_service,
    schedule_request_service,
    shift_feedback_service,
    shift_signature_service,
    travel_expense_service,
)
from ..schemas.safety_protocol import OrgAcknowledgementContentUpdate
from ..services.credential_status import live_status
from ..services.supabase_client import get_supabase_admin, signed_storage_url
from ..services import webhook_service

# Mirrors users.py's PROFILE_PHOTOS_BUCKET/PROFILE_PHOTO_SIGNED_URL_SECONDS —
# kept as a local duplicate rather than imported from there: users.py pulls in
# api/security.py -> device_security_service.py -> pyotp transitively, which
# isolation-test CI installs a deliberately minimal, explicit dependency list
# for and doesn't include (this constant pair is the only thing coordinator.py
# actually needs from that module).
PROFILE_PHOTOS_BUCKET = "profile-photos"
PROFILE_PHOTO_SIGNED_URL_SECONDS = 60 * 60 * 24


router = APIRouter(prefix="/coordinator", tags=["coordinator"])

# Mirrors RosterBoard.tsx's UNASSIGNED_PLACEHOLDER_ID — shifts.worker_id is
# NOT NULL, so an unassigned shift gets this all-zeros UUID instead of a real
# worker id (see create_unassigned_shift below for where it's set).
UNASSIGNED_SHIFT_PLACEHOLDER_ID = "00000000-0000-0000-0000-000000000000"


async def _mark_audit_log_pending(table: str, row_id: str) -> None:
    """audit_service.log_action() returned False - the primary action already
    succeeded and must stay succeeded, but flag the record itself so a
    coordinator/admin can find it later without already knowing to look."""
    if not row_id:
        return
    try:
        get_supabase_admin().table(table).update({"audit_log_pending": True}).eq("id", row_id).execute()
    except Exception as exc:
        logger.warning(
            "Could not set audit_log_pending on %s/%s after a failed audit write: %s",
            table, row_id, exc,
        )


# The managing director holds every authority a coordinator has (rostering,
# shift offers, messaging workers, live monitoring, note approval, goal
# reviews), so coordinator actions accept both roles. Support workers and
# participants are still refused.
def _require_coordinator(user: dict) -> str:
    if not has_org_wide_access(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    return org_id


# Scheduling: the roster, booking and reassigning shifts, availability and
# who is allocated to whom. Coordinators and the director as before, plus the
# practice coordinator (practice_admin) organisation-wide where the practice
# has switched the role on (docs/roles/practice_admin_plan.md). Nothing here
# returns notes, briefings or clinical fields.
def _require_scheduler(user: dict) -> str:
    if not can_schedule(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    return org_id


# A practice coordinator books staff but doesn't get their personal details.
_STAFF_PRIVATE_FIELDS = (
    "address", "suburb", "emergency_contact", "date_of_birth",
    "employment_type", "classification_id", "last_login",
)


def _staff_for_viewer(worker: dict, user: dict) -> dict:
    if not practice_admin_active(user):
        return worker
    return {k: v for k, v in worker.items() if k not in _STAFF_PRIVATE_FIELDS}


# Same check as _require_coordinator; kept as its own name for the read and
# oversight endpoints (worker-profile tabs, NDIS goals/tasks, pay/SCHADS,
# Master Schedule assign/reassign) that were opened to the MD first.
def _require_org_read(user: dict) -> str:
    if not has_org_wide_access(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    return org_id


async def _ensure_participant_active_plan(participant_id: str) -> dict[str, Any]:
    try:
        return await require_active_plan_for_participant(participant_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


def _date_part(value: Any) -> str:
    return str(value or "")[:10]


def _score_status(score: Any) -> str:
    if score is None:
        return "draft"
    value = float(score)
    if value >= 85:
        return "compliant"
    if value >= 60:
        return "at_risk"
    return "non_compliant"


def _safe_json(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except Exception:
            return {}
    return value if value is not None else {}


def _session_payload(session: dict) -> dict:
    participant = session.get("participants") or {}
    return {
        "id": session.get("id"),
        "participant_id": session.get("participant_id") or session.get("patient_id"),
        "participant_name": participant.get("full_name") or session.get("participant_name"),
        "worker_id": session.get("worker_id") or session.get("support_worker_id") or session.get("owner_user_id"),
        "practitioner_id": session.get("practitioner_id") or session.get("allied_health_id"),
        "session_date": session.get("session_date"),
        "session_type": session.get("session_type"),
        "duration_minutes": session.get("duration_minutes"),
        "status": session.get("status"),
        "compliance_score": session.get("compliance_score"),
        "compliance_status": _score_status(session.get("compliance_score")),
        "translation_status": session.get("translation_status"),
        # Participant's branch zone — clients show session_date and any
        # review-flag timestamps in it.
        "timezone": str(participant_timezone(session, organization_id=session.get("organization_id"))),
    }


def _has_rp_flag(session: dict) -> bool:
    if session.get("restrictive_practice_detected") is True:
        return True
    flags = _safe_json(session.get("compliance_flags"))
    insights = _safe_json(session.get("ai_insights"))
    if isinstance(flags, dict) and flags.get("rp_flags"):
        return True
    if isinstance(insights, dict):
        if insights.get("rp_flags"):
            return True
        rules = insights.get("rules_result") or {}
        return isinstance(rules, dict) and bool(rules.get("rp_flags"))
    return False


def _rp_payload(session: dict) -> list[dict]:
    flags = _safe_json(session.get("compliance_flags"))
    insights = _safe_json(session.get("ai_insights"))
    candidates = []
    if isinstance(flags, dict):
        candidates.extend(flags.get("rp_flags") or [])
    if isinstance(insights, dict):
        candidates.extend(insights.get("rp_flags") or [])
        rules = insights.get("rules_result") or {}
        if isinstance(rules, dict):
            candidates.extend(rules.get("rp_flags") or [])
    if not candidates and session.get("restrictive_practice_detected"):
        candidates.append({"category": "restrictive_practice", "severity": "review"})
    return [
        {
            "session_id": session.get("id"),
            "participant_id": session.get("participant_id") or session.get("patient_id"),
            "participant_name": (session.get("participants") or {}).get("full_name"),
            "session_date": session.get("session_date"),
            "category": flag.get("category") if isinstance(flag, dict) else "restrictive_practice",
            "severity": flag.get("severity") if isinstance(flag, dict) else "review",
            "phrase": flag.get("phrase") if isinstance(flag, dict) else None,
            "suggestion": flag.get("suggestion") if isinstance(flag, dict) else None,
        }
        for flag in candidates
    ]


async def _team(org_id: str, coordinator_user: dict | None = None) -> list[dict]:
    supabase = get_supabase_admin()

    # Resolve coordinator-scoped member IDs before hitting organization_members.
    # get_coordinator_team_ids returns:
    #   - coordinator's linked workers (if any assigned via coordinator_id FK)
    #   - all org support_workers (global fallback when no one has coordinator_id set)
    #   - empty list (rollout started but this coordinator has no team yet)
    scoped_ids: set[str] | None = None
    if coordinator_user is not None:
        ids = get_coordinator_team_ids(coordinator_user, supabase)
        scoped_ids = set(ids)  # may be empty — that's intentional

    try:
        memberships = (
            supabase.table("organization_members")
            .select("user_id, role, is_active, joined_at, employee_id")
            .eq("organization_id", org_id)
            .execute()
        )
    except Exception:
        return await _team_fallback(org_id, coordinator_user=coordinator_user)

    # Participant-portal logins (participants and their family) are members of
    # the organisation too, but they aren't staff: keep them off the team,
    # the roster and staff counts.
    rows = [
        row for row in memberships.data or []
        if isinstance(row, dict) and str(row.get("role") or "") not in PARTICIPANT_ROLES
    ]
    if not rows:
        return await _team_fallback(org_id, coordinator_user=coordinator_user)

    # Apply coordinator team scoping to the membership rows when IDs are known.
    if scoped_ids is not None:
        rows = [r for r in rows if str(r.get("user_id") or "") in scoped_ids]

    user_ids = [row.get("user_id") for row in rows if row.get("user_id")]
    profiles_by_id: dict[str, dict] = {}
    if user_ids:
        try:
            profiles = (
                supabase.table("users")
                .select(
                    "id, email, full_name, role, is_active, last_login, organization_id, "
                    "preferred_contact_method, phone, address, suburb, emergency_contact, "
                    "date_of_birth, onboarding_completed, profile_summary, profile_experience_years, "
                    "coordinator_id, classification_id, employment_type, discipline, "
                    "ahpra_registration_number, professional_indemnity_confirmed, business_name, "
                    "profile_photo_path, preferred_language, account_type, profile_completed, "
                    "role_specific_profile_completed, matching_opt_in"
                )
                .in_("id", user_ids)
                .eq("organization_id", org_id)
                .execute()
            )
            profiles_by_id = {
                str(row.get("id")): row
                for row in profiles.data or []
                if isinstance(row, dict) and row.get("id")
            }
        except Exception:
            profiles_by_id = {}

    from ..services import worker_training_service as training
    from ..services import induction_service
    overdue_map = training.team_training_overdue_map(org_id)
    induction_map = induction_service.team_induction_incomplete_map(org_id)

    output = []
    for row in rows:
        profile = profiles_by_id.get(str(row.get("user_id")), {})
        if profile.get("role") in PARTICIPANT_ROLES:
            continue
        output.append({
            "id": row.get("user_id"),
            "full_name": profile.get("full_name") or profile.get("email") or "Team member",
            "email": profile.get("email"),
            "role": row.get("role") or profile.get("role"),
            "is_active": bool(row.get("is_active")),
            "joined_at": row.get("joined_at"),
            "last_login": profile.get("last_login"),
            "employee_id": row.get("employee_id"),
            "preferred_contact_method": profile.get("preferred_contact_method"),
            "phone": profile.get("phone"),
            "address": profile.get("address"),
            "suburb": profile.get("suburb"),
            "emergency_contact": profile.get("emergency_contact"),
            "date_of_birth": profile.get("date_of_birth"),
            "onboarding_completed": profile.get("onboarding_completed"),
            "profile_summary": profile.get("profile_summary"),
            "profile_experience_years": profile.get("profile_experience_years"),
            "training_overdue": overdue_map.get(str(row.get("user_id")), False),
            "induction_overdue": induction_map.get(str(row.get("user_id")), False),
            "classification_id": profile.get("classification_id"),
            "employment_type": profile.get("employment_type"),
            "discipline": profile.get("discipline"),
            "ahpra_registration_number": profile.get("ahpra_registration_number"),
            "professional_indemnity_confirmed": profile.get("professional_indemnity_confirmed"),
            "business_name": profile.get("business_name"),
            # profile-photos is a private bucket — never trust a stored URL,
            # always regenerate a fresh signed one from the path on read (see
            # the identical comment in users.py::_select_profile).
            "profile_photo_url": signed_storage_url(
                PROFILE_PHOTOS_BUCKET, profile.get("profile_photo_path"), PROFILE_PHOTO_SIGNED_URL_SECONDS
            ),
            "preferred_language": profile.get("preferred_language"),
            "account_type": profile.get("account_type"),
            "profile_completed": profile.get("profile_completed"),
            "role_specific_profile_completed": profile.get("role_specific_profile_completed"),
            "matching_opt_in": profile.get("matching_opt_in"),
        })
    return output


async def _team_fallback(org_id: str, coordinator_user: dict | None = None) -> list[dict]:
    supabase = get_supabase_admin()

    # When coordinator context is available, resolve their scoped team IDs.
    # get_coordinator_team_ids distinguishes three states:
    #   non-empty list  → coordinator's linked workers (filter to these)
    #   empty list      → rollout started but this coordinator has no team yet
    #                     (must return [] — do NOT fall through to org-wide query)
    #   None sentinel   → no coordinator context, return org-wide (no scoping)
    if coordinator_user is not None:
        member_ids = get_coordinator_team_ids(coordinator_user, supabase)
        if not member_ids:
            # Empty means either: rollout started and this coordinator has no
            # linked workers, or the helper encountered an error. Either way,
            # returning org-wide results would leak cross-team data.
            return []
        id_filter: list[str] | None = member_ids
    else:
        id_filter = None

    try:
        query = (
            supabase.table("users")
            .select(
                "id, email, full_name, role, is_active, last_login, organization_id, "
                "preferred_contact_method, phone, address, suburb, emergency_contact, date_of_birth, "
                "onboarding_completed, profile_summary, profile_experience_years, coordinator_id, "
                "classification_id, employment_type, discipline, ahpra_registration_number, "
                "professional_indemnity_confirmed, business_name, profile_photo_path, "
                "preferred_language, account_type, profile_completed, "
                "role_specific_profile_completed, matching_opt_in"
            )
            .eq("organization_id", org_id)
            .in_("role", ["support_worker", "support_coordinator"])
        )
        if id_filter is not None:
            query = query.in_("id", id_filter)
        profiles = query.execute()
    except Exception:
        return []

    from ..services import worker_training_service as training
    from ..services import induction_service
    overdue_map = training.team_training_overdue_map(org_id)
    induction_map = induction_service.team_induction_incomplete_map(org_id)

    output = []
    for row in profiles.data or []:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        output.append({
            "id": row.get("id"),
            "full_name": row.get("full_name") or row.get("email") or "Team member",
            "email": row.get("email"),
            "role": row.get("role"),
            "is_active": bool(row.get("is_active")),
            "joined_at": None,
            "last_login": row.get("last_login"),
            "phone": row.get("phone"),
            "address": row.get("address"),
            "suburb": row.get("suburb"),
            "emergency_contact": row.get("emergency_contact"),
            "date_of_birth": row.get("date_of_birth"),
            "onboarding_completed": row.get("onboarding_completed"),
            "profile_summary": row.get("profile_summary"),
            "profile_experience_years": row.get("profile_experience_years"),
            "training_overdue": overdue_map.get(str(row.get("id")), False),
            "induction_overdue": induction_map.get(str(row.get("id")), False),
            "classification_id": row.get("classification_id"),
            "employment_type": row.get("employment_type"),
            "discipline": row.get("discipline"),
            "ahpra_registration_number": row.get("ahpra_registration_number"),
            "professional_indemnity_confirmed": row.get("professional_indemnity_confirmed"),
            "business_name": row.get("business_name"),
            "profile_photo_url": signed_storage_url(
                PROFILE_PHOTOS_BUCKET, row.get("profile_photo_path"), PROFILE_PHOTO_SIGNED_URL_SECONDS
            ),
            "preferred_language": row.get("preferred_language"),
            "account_type": row.get("account_type"),
            "profile_completed": row.get("profile_completed"),
            "role_specific_profile_completed": row.get("role_specific_profile_completed"),
            "matching_opt_in": row.get("matching_opt_in"),
        })
    return output


@router.get("/team")
async def team(current_user: dict = Depends(get_current_user)):
    org_id = _require_coordinator(current_user)
    return await _team(org_id, coordinator_user=current_user)


@router.get("/workers/pipeline")
async def worker_pipeline_overview(current_user: dict = Depends(get_current_user)):
    """Read-only Worker Onboarding Pipeline board — Interview through Active.
    Reuses the Applicants Board, Hires, credentials, training, and induction
    data models; never writes anything. Coordinators and MD both get org-wide
    read access here, same as team.tsx."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    from ..services import worker_pipeline_service

    return worker_pipeline_service.get_pipeline_overview(org_id)


@router.get("/all-sessions")
async def all_sessions(limit: int = 500, current_user: dict = Depends(get_current_user)):
    _require_coordinator(current_user)
    sessions = await session_service.get_all_sessions(limit, current_user)
    return [_session_payload(session) for session in sessions]


@router.get("/compliance-overview")
async def compliance_overview(current_user: dict = Depends(get_current_user)):
    org_id = _require_coordinator(current_user)
    sessions = await session_service.get_compliance_report(current_user)
    scores = [float(s["compliance_score"]) for s in sessions if s.get("compliance_score") is not None]
    average = round(sum(scores) / len(scores), 1) if scores else 0
    return {
        "average_score": average,
        "total_sessions": len(sessions),
        "compliant": sum(1 for score in scores if score >= 85),
        "at_risk": sum(1 for score in scores if 60 <= score < 85),
        "non_compliant": sum(1 for score in scores if score < 60),
        "budget_warnings": collect_budget_rule_alerts_from_sessions(sessions),
        "ai_detected_patterns": get_active_patterns(org_id),
        "sessions": [_session_payload(session) for session in sessions],
    }


@router.get("/ai-detected-patterns")
async def list_ai_detected_patterns(current_user: dict = Depends(get_current_user)):
    org_id = _require_coordinator(current_user)
    return {"patterns": get_active_patterns(org_id)}


@router.post("/ai-detected-patterns/run")
async def run_ai_pattern_detection(current_user: dict = Depends(get_current_user)):
    """Manual trigger for QA / dev (weekly cron uses the same service)."""
    org_id = _require_coordinator(current_user)
    result = run_pattern_detection_for_org(org_id)
    return {
        **result,
        "patterns": get_active_patterns(org_id),
    }


@router.post("/ai-detected-patterns/{pattern_id}/dismiss")
async def dismiss_ai_detected_pattern(
    pattern_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    user_id = get_user_id(current_user)
    if not user_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="User id required")
    row = dismiss_pattern(pattern_id, org_id, str(user_id))
    if not row:
        raise HTTPException(status_code=404, detail="Pattern not found or already dismissed")
    return {"ok": True, "pattern": row}


@router.get("/rp-flags")
async def rp_flags(current_user: dict = Depends(get_current_user)):
    _require_coordinator(current_user)
    sessions = await session_service.get_all_sessions(1000, current_user)
    flags: list[dict] = []
    for session in sessions:
        if _has_rp_flag(session):
            flags.extend(_rp_payload(session))
    return flags


@router.get("/credential-alerts")
async def credential_alerts(current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()

    today = date.today()
    warn_date = (today + timedelta(days=60)).isoformat()

    try:
        result = (
            supabase.table("credentials")
            .select("id, user_id, credential_type, title, expiry_date, status")
            .eq("organization_id", org_id)
            # Excludes rejected/pending_review here (those were never approved,
            # so they're not "an expiring valid credential"); the date filter
            # then narrows to candidates, but the actual expiring/expired
            # classification below is computed live — nothing recomputes the
            # stored `status` column on a schedule, so a credential verified
            # "valid" long ago with a since-passed expiry_date would otherwise
            # never surface here at all.
            .not_.in_("status", ["rejected", "pending_review"])
            .lte("expiry_date", warn_date)
            .execute()
        )
        rows = [
            {**row, "status": live_status(row.get("expiry_date"), row.get("status"))}
            for row in (result.data or [])
        ]
        rows = [row for row in rows if row["status"] in ("expiring", "expired")]
    except Exception:
        rows = []

    user_ids = list({r["user_id"] for r in rows if r.get("user_id")})
    users_by_id: dict[str, dict] = {}
    if user_ids:
        try:
            profiles = (
                supabase.table("users")
                .select("id, full_name, email, role")
                .in_("id", user_ids)
                .eq("organization_id", org_id)
                .execute()
            )
            users_by_id = {
                str(p["id"]): p
                for p in (profiles.data or [])
                if p.get("id")
            }
        except Exception:
            pass

    alerts_out = []
    for row in rows:
        uid = str(row.get("user_id") or "")
        profile = users_by_id.get(uid, {})
        alerts_out.append({
            "credential_id": row.get("id"),
            "user_id": uid or None,
            "full_name": profile.get("full_name") or profile.get("email") or "Team member",
            "role": profile.get("role"),
            "credential_type": row.get("credential_type"),
            "title": row.get("title"),
            "expiry_date": row.get("expiry_date"),
            "status": row.get("status"),
        })

    # Count workers whose avg compliance < 60 — these need coaching / training.
    training_due_count = 0
    try:
        sessions_resp = supabase.table("sessions").select(
            "worker_id, support_worker_id, owner_user_id, compliance_score, organization_id"
        ).eq("organization_id", org_id).not_.is_("compliance_score", "null").execute()
        sessions_data = sessions_resp.data or []

        scores_by_worker: dict[str, list[float]] = {}
        for s in sessions_data:
            wid = str(
                s.get("worker_id") or s.get("support_worker_id") or s.get("owner_user_id") or ""
            )
            if not wid:
                continue
            try:
                scores_by_worker.setdefault(wid, []).append(float(s["compliance_score"]))
            except (ValueError, TypeError):
                pass

        training_due_count = sum(
            1 for scores in scores_by_worker.values()
            if scores and (sum(scores) / len(scores)) < 60
        )
    except Exception:
        training_due_count = 0

    return {
        "generated_at": today.isoformat(),
        "alerts": alerts_out,
        "training_due_count": training_due_count,
    }


# ── Worker Stats ──────────────────────────────────────────────────────────────

@router.get("/worker-stats")
async def worker_stats(current_user: dict = Depends(get_current_user)):
    """Per-worker aggregated stats: sessions, compliance, drafts, flagged.

    Coordinators get their own team-scoped list (unchanged). A managing
    director isn't anyone's assigned coordinator, so passing their own user
    through as coordinator_user would resolve to zero linked workers once
    coordinator_id rollout is complete - MD gets the unscoped org-wide list
    instead (coordinator_user=None skips the team-scoping filter entirely).
    """
    org_id = _require_org_read(current_user)
    members = await _team(org_id, coordinator_user=current_user if is_coordinator_role(current_user) else None)
    all_sessions = await session_service.get_sessions_for_dashboard(2000, current_user)

    week_ago = (datetime.now(timezone.utc) - timedelta(days=7)).date().isoformat()

    stats: dict[str, dict] = {}
    for m in members:
        stats[str(m["id"])] = {
            **m,
            "total_sessions": 0,
            "sessions_this_week": 0,
            "avg_compliance": None,
            "draft_count": 0,
            "flagged_count": 0,
            "_scores": [],
        }

    for session in all_sessions:
        wid = str(
            session.get("worker_id")
            or session.get("support_worker_id")
            or session.get("owner_user_id")
            or ""
        )
        if wid not in stats:
            continue
        stats[wid]["total_sessions"] += 1
        session_date = str(session.get("session_date") or "")[:10]
        if session_date >= week_ago:
            stats[wid]["sessions_this_week"] += 1
        if session.get("status") in ("draft", None) or not session.get("compliance_score"):
            stats[wid]["draft_count"] += 1
        if session.get("review_flag"):
            stats[wid]["flagged_count"] += 1
        if session.get("compliance_score") is not None:
            try:
                stats[wid]["_scores"].append(float(session["compliance_score"]))
            except (ValueError, TypeError):
                pass

    result = []
    for data in stats.values():
        scores = data.pop("_scores")
        data["avg_compliance"] = round(sum(scores) / len(scores), 1) if scores else None
        result.append(data)

    return result


# ── Flag Session for Review ───────────────────────────────────────────────────

class FlagReviewBody(BaseModel):
    flagged: bool = True
    review_note: Optional[str] = None


@router.patch("/sessions/{session_id}/flag-review")
async def flag_session_for_review(
    session_id: str,
    body: FlagReviewBody,
    current_user: dict = Depends(get_current_user),
):
    """Flag (or unflag) a session for worker correction."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    supabase = get_supabase_admin()
    coordinator_id = str(get_user_id(current_user) or "")

    update_data: dict[str, Any] = {
        "review_flag": body.flagged,
        "review_note": body.review_note if body.flagged else None,
        "review_requested_by": coordinator_id if body.flagged else None,
        "review_requested_at": datetime.now(timezone.utc).isoformat() if body.flagged else None,
    }

    def _do_update() -> None:
        supabase.table("sessions").update(update_data).eq("id", session_id).execute()

    try:
        existing = supabase.table("sessions").select(
            "id, patient_id, worker_id, support_worker_id, owner_user_id, organization_id, "
            "review_flag, review_note, review_requested_by, review_requested_at"
        ).eq("id", session_id).maybe_single().execute()
        session_row = existing.data if existing else None
    except Exception:
        session_row = None

    try:
        _do_update()
    except Exception as e:
        err = str(e)
        if "42703" in err or "updated_at" in err:
            try:
                existing = supabase.table("sessions").select("*").eq("id", session_id).execute()
                rows = existing.data or []
                if not rows:
                    raise HTTPException(status_code=404, detail="Session not found.")
                merged = {**rows[0], **update_data}
                supabase.table("sessions").delete().eq("id", session_id).execute()
                supabase.table("sessions").insert(merged).execute()
            except HTTPException:
                raise
            except Exception as e2:
                raise HTTPException(status_code=500, detail=f"Flag update failed: {e2}")
        else:
            raise HTTPException(status_code=500, detail=internal_error_detail("Flag update failed", e))

    if body.flagged and session_row:
        worker_id = str(
            session_row.get("worker_id")
            or session_row.get("support_worker_id")
            or session_row.get("owner_user_id")
            or ""
        )
        if worker_id:
            participant_id = str(session_row.get("participant_id") or session_row.get("patient_id") or "") or None
            await notify_feedback_received(
                worker_id=worker_id,
                org_id=org_id,
                session_id=session_id,
                review_note=body.review_note,
                participant_id=participant_id,
            )

    logged = await audit_service.log_action(
        action_type="session.flagged_for_review" if body.flagged else "session.review_cleared",
        entity_type="session",
        entity_id=session_id,
        user_id=coordinator_id or None,
        organization_id=org_id,
        before_state={
            "review_flag": (session_row or {}).get("review_flag"),
            "review_note": (session_row or {}).get("review_note"),
        },
        after_state={
            "review_flag": update_data.get("review_flag"),
            "review_note": update_data.get("review_note"),
            "review_requested_by": update_data.get("review_requested_by"),
        },
    )
    if not logged:
        await _mark_audit_log_pending("sessions", session_id)

    return {"session_id": session_id, "flagged": body.flagged}


@router.post("/sessions/{session_id}/approve")
async def approve_session(
    session_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Approve a flagged session — clears review_flag; org-scoped to coordinator's organisation."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    coordinator_id = str(get_user_id(current_user) or "")
    approved_at = datetime.now(timezone.utc).isoformat()

    # ── 1. Fetch and verify org ownership before mutating ────────────────────
    try:
        existing_resp = (
            supabase.table("sessions")
            .select("id, patient_id, session_date, session_type, status, "
                    "compliance_score, worker_id, support_worker_id, owner_user_id, organization_id, "
                    "review_flag, review_note, review_requested_by, review_requested_at")
            .eq("id", session_id)
            .execute()
        )
        existing_rows = existing_resp.data or []
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Session lookup failed", e))

    if not existing_rows:
        raise HTTPException(status_code=404, detail="Session not found.")

    session_row = existing_rows[0]
    session_org = str(session_row.get("organization_id") or "")
    if session_org != org_id:
        raise HTTPException(status_code=403, detail="Session does not belong to your organisation.")

    # ── 2. Write approval directly to the real columns ────────────────────────
    # approved_by/approved_at are real NOT NULL-capable columns as of
    # migration 171 — no more falling back to embedding identity/timestamp
    # as text inside review_note.
    update_payload: dict[str, Any] = {
        "review_flag": False,
        "review_requested_by": None,
        "review_requested_at": None,
        "review_note": None,
        "approved_by": coordinator_id,
        "approved_at": approved_at,
    }

    try:
        supabase.table("sessions").update(update_payload).eq("id", session_id).execute()
        persisted = {**session_row, **update_payload}
    except Exception as e:
        err = str(e)
        if "updated_at" in err:
            # updated_at trigger bug: the update is actually applied despite
            # the error; treat as success rather than corrupting data with a
            # delete+insert workaround.
            persisted = {**session_row, **update_payload}
        else:
            raise HTTPException(status_code=500, detail=internal_error_detail("Approve failed", e))

    logged = await audit_service.log_action(
        action_type="session.approved",
        entity_type="session",
        entity_id=session_id,
        user_id=coordinator_id or None,
        organization_id=org_id,
        before_state={
            "review_flag": session_row.get("review_flag"),
            "review_note": session_row.get("review_note"),
        },
        after_state={"approved_by": coordinator_id, "approved_at": approved_at},
    )
    if not logged:
        await _mark_audit_log_pending("sessions", session_id)

    # ── 3. Return the updated session payload ────────────────────────────────
    return {
        **_session_payload(persisted),
        "review_flag": False,
        "review_note": None,
        "approved_by": coordinator_id,
        "approved_at": approved_at,
    }


@router.get("/flagged-sessions")
async def flagged_sessions(current_user: dict = Depends(get_current_user)):
    """Return all sessions currently flagged for review in this organisation."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()

    try:
        result = supabase.table("sessions").select(
            "id, patient_id, session_date, session_type, status, "
            "compliance_score, review_flag, review_note, review_requested_by, "
            "review_requested_at, worker_id, support_worker_id, owner_user_id, organization_id"
        ).eq("review_flag", "true").execute()
        rows = [
            s for s in (result.data or [])
            if str(s.get("organization_id") or "") == org_id
        ]
    except Exception:
        rows = []

    return [
        {
            **_session_payload(s),
            "review_flag": True,
            "review_note": s.get("review_note"),
            "review_requested_by": s.get("review_requested_by"),
            "review_requested_at": s.get("review_requested_at"),
        }
        for s in rows
    ]


# ── Worker Activation / Deactivation ─────────────────────────────────────────
# Coordinators and MD both get account-management access here — this is org
# oversight (who can log in, password resets), not shift-delivery mutation,
# so it follows the same has_org_wide_access pattern as /workers/pipeline.

def _require_org_account_access(user: dict) -> str:
    if not has_org_wide_access(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    return org_id


DEACTIVATION_REASONS = ("credentials", "training", "credentials_training", "manual")

# Human copy for the worker-facing locked-account screen, mirrored on the
# frontend's account-deactivated page (kept here too so notification text and
# the audit trail read the same as what the worker actually sees).
_DEACTIVATION_REASON_LABELS = {
    "credentials": "your credentials are incomplete",
    "training": "your mandatory training is incomplete",
    "credentials_training": "your credentials and mandatory training are incomplete",
    "manual": None,
}


def _require_target_support_worker(supabase, worker_id: str, org_id: str) -> dict:
    """Account lifecycle actions (deactivate/activate/delete) only ever target
    a support_worker - a coordinator managing a fellow coordinator's or the
    MD's account isn't a case this feature covers, and allowing it would be a
    real privilege-escalation gap."""
    try:
        row = (
            supabase.table("users")
            .select("id, role, full_name, email")
            .eq("id", worker_id)
            .eq("organization_id", org_id)
            .maybe_single()
            .execute()
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Could not look up worker", e))
    target = row.data if row else None
    if not target:
        raise HTTPException(status_code=404, detail="Worker not found in this organization.")
    if target.get("role") != "support_worker":
        raise HTTPException(status_code=403, detail="Only support worker accounts can be managed here.")
    return target


class DeactivateWorkerBody(BaseModel):
    reason: str = "manual"  # one of DEACTIVATION_REASONS
    note: Optional[str] = None


@router.post("/workers/{worker_id}/deactivate")
async def deactivate_worker(
    worker_id: str, body: DeactivateWorkerBody, current_user: dict = Depends(get_current_user)
):
    """Reversible: is_active flips to False, but the worker can still log in
    to a locked-down portal (frontend gates on is_active + deactivation_reason
    - see ProtectedRoute.tsx). Distinct from delete-account below, which is a
    one-way request queued for removal. Coordinators and MD both have access
    here (has_org_wide_access) - only delete is MD-only."""
    org_id = _require_org_account_access(current_user)
    if body.reason not in DEACTIVATION_REASONS:
        raise HTTPException(status_code=422, detail=f"reason must be one of {DEACTIVATION_REASONS}")
    supabase = get_supabase_admin()
    target = _require_target_support_worker(supabase, worker_id, org_id)
    now = datetime.now(timezone.utc).isoformat()
    actor_id = get_user_id(current_user)
    try:
        supabase.table("users").update({
            "is_active": False,
            "deactivated_at": now,
            "deactivated_by": actor_id,
            "deactivation_reason": body.reason,
            "deactivation_note": body.note,
        }).eq("id", worker_id).eq("organization_id", org_id).execute()
        supabase.table("organization_members").update({"is_active": False}).eq("user_id", worker_id).eq("organization_id", org_id).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Deactivation failed", e))
    webhook_service.emit_worker(org_id, worker_id, "worker.deactivated")

    await audit_service.log_action(
        action_type="coordinator.worker.deactivated",
        entity_type="user",
        entity_id=worker_id,
        user_id=actor_id,
        organization_id=org_id,
        before_state={"is_active": True},
        after_state={"is_active": False, "deactivation_reason": body.reason},
        details={"note": body.note},
    )
    reason_label = _DEACTIVATION_REASON_LABELS.get(body.reason)
    message = (
        f"Your account has been deactivated because {reason_label}. Complete it to regain full access."
        if reason_label
        else "Your account has been deactivated. Contact your organisation admin for details."
    )
    try:
        await notify_worker(
            user_id=worker_id,
            org_id=org_id,
            event="account_deactivated",
            title="Your account has been deactivated",
            message=message,
            reference_key=f"account_deactivated:{worker_id}:{now}",
            severity="high",
            alert_type="account_deactivated",
        )
    except Exception:
        pass
    return {"worker_id": worker_id, "is_active": False, "deactivation_reason": body.reason}


@router.post("/workers/{worker_id}/activate")
async def activate_worker(worker_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_account_access(current_user)
    supabase = get_supabase_admin()
    target = _require_target_support_worker(supabase, worker_id, org_id)
    actor_id = get_user_id(current_user)
    try:
        supabase.table("users").update({
            "is_active": True,
            "deactivated_at": None,
            "deactivated_by": None,
            "deactivation_reason": None,
            "deactivation_note": None,
        }).eq("id", worker_id).eq("organization_id", org_id).execute()
        supabase.table("organization_members").update({"is_active": True}).eq("user_id", worker_id).eq("organization_id", org_id).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Activation failed", e))
    webhook_service.emit_worker(org_id, worker_id, "worker.updated")

    try:
        # Clear any onboarding_stage_reminders rows for this worker so the
        # 3-day/14-day escalation clock restarts cleanly if they stall again.
        # Without this, a worker reactivated before the resolution sweep next
        # runs keeps their already-escalated row (escalated_at set) — which
        # _upsert_stage_flags treats as "already tracked" (skips inserting a
        # fresh one) and _process_due_reminders permanently ignores (it only
        # considers escalated_at IS NULL) — silently disabling any future
        # reminder/escalation for that stage for this worker.
        supabase.table("onboarding_stage_reminders").delete().eq("worker_id", worker_id).eq(
            "organization_id", org_id
        ).execute()
    except Exception as exc:
        logger.warning("Failed to clear onboarding stage reminders for reactivated worker %s: %s", worker_id, exc)

    await audit_service.log_action(
        action_type="coordinator.worker.activated",
        entity_type="user",
        entity_id=worker_id,
        user_id=actor_id,
        organization_id=org_id,
        before_state={"is_active": False},
        after_state={"is_active": True},
    )
    try:
        await notify_worker(
            user_id=worker_id,
            org_id=org_id,
            event="account_reactivated",
            title="Your account has been reactivated",
            message="Your account is active again - you have full access to CareCliQ.",
            reference_key=f"account_reactivated:{worker_id}:{datetime.now(timezone.utc).isoformat()}",
            severity="medium",
            alert_type="account_reactivated",
        )
    except Exception:
        pass
    return {"worker_id": worker_id, "is_active": True}


@router.post("/workers/{worker_id}/delete-account")
async def delete_worker_account(worker_id: str, current_user: dict = Depends(get_current_user)):
    """MD-only - removing a staff member's account is a step up from
    deactivation (which both coordinators and MD can do), so it's gated to
    the managing director specifically. Queues the same pending deletion
    request record self-service deletion uses, for manual processing."""
    supabase = get_supabase_admin()
    if not is_managing_director(current_user) and not has_active_grant(current_user, "delete_staff_account", supabase):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    target = _require_target_support_worker(supabase, worker_id, org_id)
    result = privacy_service.request_worker_deletion_by_admin(worker_id, org_id)
    await audit_service.log_action(
        action_type="coordinator.worker.delete_requested",
        entity_type="user",
        entity_id=worker_id,
        user_id=get_user_id(current_user),
        organization_id=org_id,
        details={"email": target.get("email")},
    )
    return result


class AssignCoordinatorBody(BaseModel):
    coordinator_id: Optional[str] = None  # null to unassign, back to "unassigned"


@router.patch("/team/{worker_id}/assign-coordinator")
async def assign_coordinator(worker_id: str, body: AssignCoordinatorBody, current_user: dict = Depends(get_current_user)):
    """MD-only - sets which coordinator a support worker is scoped under for
    dashboard/session-review/credential-alert purposes (users.coordinator_id).
    Not gated to support_coordinator like most team-management endpoints: this
    is org structure, an MD decision, not day-to-day coordinator work."""
    supabase = get_supabase_admin()
    if not is_managing_director(current_user) and not has_active_grant(current_user, "reassign_coordinator", supabase):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")

    worker = (
        supabase.table("users")
        .select("id")
        .eq("id", worker_id)
        .eq("organization_id", org_id)
        .maybe_single()
        .execute()
    )
    if not worker or not worker.data:
        raise HTTPException(status_code=404, detail="Worker not found in this organization.")

    if body.coordinator_id:
        coordinator = (
            supabase.table("users")
            .select("id, role")
            .eq("id", body.coordinator_id)
            .eq("organization_id", org_id)
            .maybe_single()
            .execute()
        )
        if not coordinator or not coordinator.data or coordinator.data.get("role") != "support_coordinator":
            raise HTTPException(status_code=422, detail="coordinator_id must be an existing coordinator in this organization.")

    supabase.table("users").update({"coordinator_id": body.coordinator_id}).eq("id", worker_id).execute()
    return {"worker_id": worker_id, "coordinator_id": body.coordinator_id}


@router.get("/award-classifications")
async def list_award_classifications(current_user: dict = Depends(get_current_user)):
    """Currently-active SCHADS classifications a coordinator can assign to a
    worker. SACS only this phase (see award_streams / migration 158) - the
    default and only stream with rate data seeded so far."""
    _require_org_read(current_user)
    supabase = get_supabase_admin()
    result = (
        supabase.table("award_classifications")
        .select("id, level, pay_point, base_rate, casual_rate, stream_id")
        .is_("valid_to", "null")
        .order("level")
        .execute()
    )
    return result.data or []


@router.get("/organization/acknowledgement-content")
async def get_acknowledgement_content(current_user: dict = Depends(get_current_user)):
    """The standing per-shift worker acknowledgement (shown at every clock-in
    alongside the per-participant safety card, migration 161) - editable
    here by a coordinator/MD, same shape as the per-participant safety-card
    editor at PUT /participants/{id}/safety-protocol."""
    org_id = _require_coordinator(current_user)
    from ..services import safety_protocol_service

    return safety_protocol_service.get_org_acknowledgement_content(org_id)


@router.put("/organization/acknowledgement-content")
async def update_acknowledgement_content(
    body: OrgAcknowledgementContentUpdate, current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    from ..services import safety_protocol_service

    try:
        return safety_protocol_service.upsert_org_acknowledgement_content(
            org_id, body.body, updated_by=get_user_id(current_user),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class AssignClassificationBody(BaseModel):
    classification_id: Optional[str] = None  # null to clear
    employment_type: Optional[str] = None  # 'casual' | 'part_time' | 'full_time', null to clear
    written_agreement_12hr: Optional[bool] = None


@router.patch("/team/{worker_id}/assign-classification")
async def assign_classification(worker_id: str, body: AssignClassificationBody, current_user: dict = Depends(get_current_user)):
    """Coordinator or MD - sets a worker's SCHADS Award classification and
    employment type (users.classification_id / employment_type /
    written_agreement_12hr), the data the pay-calculation engine
    (schads_engine.py) needs to price their shifts. Set manually here, per
    the source reference doc's explicit guidance - never derived from a
    worker's qualifications, since classification reflects the duties
    actually performed, not the certificate on file."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()

    worker = (
        supabase.table("users")
        .select("id")
        .eq("id", worker_id)
        .eq("organization_id", org_id)
        .maybe_single()
        .execute()
    )
    if not worker or not worker.data:
        raise HTTPException(status_code=404, detail="Worker not found in this organization.")

    update: dict = {}
    if body.classification_id is not None or "classification_id" in body.model_fields_set:
        if body.classification_id:
            classification = (
                supabase.table("award_classifications")
                .select("id")
                .eq("id", body.classification_id)
                .maybe_single()
                .execute()
            )
            if not classification or not classification.data:
                raise HTTPException(status_code=422, detail="classification_id must be an existing award classification.")
        update["classification_id"] = body.classification_id
    if "employment_type" in body.model_fields_set:
        if body.employment_type and body.employment_type not in ("casual", "part_time", "full_time"):
            raise HTTPException(status_code=422, detail="employment_type must be casual, part_time, or full_time.")
        update["employment_type"] = body.employment_type
    if body.written_agreement_12hr is not None:
        update["written_agreement_12hr"] = body.written_agreement_12hr

    if update:
        supabase.table("users").update(update).eq("id", worker_id).execute()

    return {"worker_id": worker_id, **update}


@router.get("/team/unassigned")
async def list_unassigned_team(current_user: dict = Depends(get_current_user)):
    """Support workers in this org with no coordinator_id set - the "claim"
    view any coordinator can use once coordinator_id assignment has started
    rolling out, so a worker never silently drops out of every coordinator's
    view (see get_coordinator_team_ids's org-wide rollout fallback)."""
    org_id = _require_org_read(current_user)
    result = (
        get_supabase_admin()
        .table("users")
        .select("id, full_name, email")
        .eq("organization_id", org_id)
        .eq("role", "support_worker")
        .is_("coordinator_id", "null")
        .execute()
    )
    return result.data or []


class AssignBuddyBody(BaseModel):
    buddy_worker_id: Optional[str] = None  # null to clear


@router.get("/team/{worker_id}/buddy")
async def get_worker_buddy(worker_id: str, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    return worker_buddy_service.get_buddy(worker_id) or {}


@router.get("/team/{worker_id}/buddy-suggestions")
async def get_buddy_suggestions(worker_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    return worker_buddy_service.suggest_buddies(worker_id, org_id)


@router.post("/team/{worker_id}/buddy")
async def assign_worker_buddy(worker_id: str, body: AssignBuddyBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_coordinator(current_user)
    result = await worker_buddy_service.assign_buddy(
        new_worker_id=worker_id,
        buddy_worker_id=body.buddy_worker_id,
        organization_id=org_id,
        assigned_by_user_id=get_user_id(current_user),
    )
    return result or {"new_worker_id": worker_id, "buddy_worker_id": None}


def _send_recovery_email(email: str) -> None:
    from .auth import _supabase_auth_request
    from ..core.config import settings
    import urllib.parse

    redirect_to = f"{settings.frontend_base_url.rstrip('/')}/reset-password"
    encoded_redirect = urllib.parse.quote(redirect_to, safe="")
    _supabase_auth_request(
        f"recover?redirect_to={encoded_redirect}",
        {"email": email},
        method="POST",
    )


def _lookup_worker_email(supabase, worker_id: str, org_id: str) -> str:
    try:
        row = (
            supabase.table("users")
            .select("email")
            .eq("id", worker_id)
            .eq("organization_id", org_id)
            .limit(1)
            .execute()
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Could not look up worker", e))

    email = ((row.data or [None])[0] or {}).get("email")
    if not email:
        raise HTTPException(status_code=404, detail="Worker not found in this organization.")
    return email


@router.post("/workers/{worker_id}/send-password-reset")
async def send_worker_password_reset(worker_id: str, current_user: dict = Depends(get_current_user)):
    """Send the worker a real Supabase recovery email so they set their own new
    password. Deliberately does not accept or set a password directly here —
    an admin choosing a worker's login credential is a security posture this
    app doesn't take on."""
    org_id = _require_org_account_access(current_user)
    supabase = get_supabase_admin()
    email = _lookup_worker_email(supabase, worker_id, org_id)
    try:
        _send_recovery_email(email)
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Could not send reset email", e))

    return {"worker_id": worker_id, "email": email, "message": "Password reset email sent."}


# ── Worker ↔ Client Assignments ───────────────────────────────────────────────

class AssignClientBody(BaseModel):
    patient_id: str
    role: str = "support_worker"


@router.post("/workers/{worker_id}/assign-client")
async def assign_worker_to_client(
    worker_id: str,
    body: AssignClientBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    from .assignments import _require_same_org
    _require_same_org(supabase, org_id, body.patient_id, worker_id)
    try:
        existing = supabase.table("practitioner_allocations").select("id").eq("user_id", worker_id).eq("patient_id", body.patient_id).execute()
        if not (existing.data or []):
            supabase.table("practitioner_allocations").insert({
                "user_id": worker_id,
                "patient_id": body.patient_id,
                "allocated_role": body.role,
                "organization_id": org_id,
                "is_active": True,
            }).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Assignment failed", e))
    return {"worker_id": worker_id, "patient_id": body.patient_id, "role": body.role}


@router.delete("/workers/{worker_id}/assign-client/{patient_id}")
async def unassign_worker_from_client(
    worker_id: str,
    patient_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    from .assignments import _participant_in_org
    if not _participant_in_org(supabase, org_id, patient_id):
        raise HTTPException(status_code=404, detail="Participant not found.")
    try:
        supabase.table("practitioner_allocations").delete().eq("user_id", worker_id).eq("patient_id", patient_id).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=internal_error_detail("Unassignment failed", e))
    return {"worker_id": worker_id, "patient_id": patient_id, "unassigned": True}


# ── Worker Client Assignments List ────────────────────────────────────────────

class BulkRemindersBody(BaseModel):
    worker_ids: list[str]
    message: str = "Your credential is expiring soon. Please update it to remain compliant."


@router.post("/bulk-reminders")
async def bulk_reminders(
    body: BulkRemindersBody,
    current_user: dict = Depends(get_current_user),
):
    """Send certification expiry notifications to selected workers (respects notification prefs)."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    try:
        members = supabase.table("organization_members").select("user_id").eq("organization_id", org_id).execute()
        valid_ids: set[str] = {str(r["user_id"]) for r in (members.data or []) if r.get("user_id")}
    except Exception as lookup_err:
        raise HTTPException(status_code=500, detail=f"Could not validate worker membership: {lookup_err}")

    count = 0
    errors: list[str] = []
    for worker_id in body.worker_ids:
        if worker_id not in valid_ids:
            errors.append(f"worker {worker_id} not in organisation")
            continue
        try:
            await notify_certification_expiry(
                user_id=worker_id,
                org_id=org_id,
                credential_title="Credential compliance",
                expiry_date=date.today().isoformat(),
                status="expiring",
                credential_id=f"bulk:{worker_id}:{date.today().isoformat()}",
                custom_message=body.message,
            )
            count += 1
        except Exception as exc:
            errors.append(str(exc))

    return {"notifications_sent": count, "errors": errors}


class WorkerMessageBody(BaseModel):
    title: str = "Message from your coordinator"
    message: str


@router.post("/workers/{worker_id}/message")
async def send_worker_message(
    worker_id: str,
    body: WorkerMessageBody,
    current_user: dict = Depends(get_current_user),
):
    """Send a coordinator message to a worker (in-app + email per notification prefs)."""
    org_id = _require_coordinator(current_user)
    message = (body.message or "").strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message is required.")

    supabase = get_supabase_admin()
    try:
        member = (
            supabase.table("organization_members")
            .select("user_id")
            .eq("organization_id", org_id)
            .eq("user_id", worker_id)
            .maybe_single()
            .execute()
        )
        if not member or not member.data:
            raise HTTPException(status_code=404, detail="Worker not found in this organisation.")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Worker lookup failed", exc))

    sender_id = get_user_id(current_user)
    sender_name = _user_display_name(sender_id)
    result = await notify_coordinator_message(
        user_id=worker_id,
        org_id=org_id,
        title=(body.title or (f"Message from {sender_name}" if sender_name else "Message from your coordinator")).strip(),
        message=message,
        sender_id=sender_id,
    )
    return {"worker_id": worker_id, "delivered": result}


class ShiftScheduleUpdateBody(BaseModel):
    scheduled_start: Optional[str] = None
    scheduled_end: Optional[str] = None


@router.patch("/shifts/{shift_id}/schedule")
async def update_shift_schedule(
    shift_id: str,
    body: ShiftScheduleUpdateBody,
    current_user: dict = Depends(get_current_user),
):
    """Reschedule a shift and notify the assigned worker."""
    org_id = _require_scheduler(current_user)
    if not body.scheduled_start and not body.scheduled_end:
        raise HTTPException(status_code=422, detail="Provide scheduled_start and/or scheduled_end.")

    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found.")

    update_payload: dict[str, Any] = {"updated_at": datetime.now(timezone.utc).isoformat()}
    changes: list[str] = []
    old_values: dict[str, Any] = {}
    new_values: dict[str, Any] = {}
    if body.scheduled_start:
        old_values["scheduled_start"] = shift.get("scheduled_start")
        parsed_start = parse_shift_datetime(body.scheduled_start)
        update_payload["scheduled_start"] = parsed_start.isoformat()
        new_values["scheduled_start"] = parsed_start.isoformat()
        changes.append("start time updated")
    if body.scheduled_end:
        old_values["scheduled_end"] = shift.get("scheduled_end")
        parsed_end = parse_shift_datetime(body.scheduled_end)
        update_payload["scheduled_end"] = parsed_end.isoformat()
        new_values["scheduled_end"] = parsed_end.isoformat()
        changes.append("end time updated")

    try:
        result = (
            get_supabase_admin()
            .table("shifts")
            .update(update_payload)
            .eq("id", shift_id)
            .execute()
        )
        updated = (result.data or [None])[0] or {**shift, **update_payload}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Shift update failed", exc))

    summary = " and ".join(changes) if changes else "Schedule updated"
    await notify_shift_change(
        shift=updated,
        change_summary=summary.capitalize() + ".",
        old_values=old_values,
        new_values=new_values,
    )
    return {"shift_id": shift_id, "shift": updated}


class ShiftBriefingUpdateBody(BaseModel):
    special_instructions: Optional[str] = None


@router.patch("/shifts/{shift_id}/briefing")
async def update_shift_briefing(
    shift_id: str,
    body: ShiftBriefingUpdateBody,
    current_user: dict = Depends(get_current_user),
):
    """Update per-shift special instructions for pre-shift briefing (CARECLIQV2-267)."""
    org_id = _require_coordinator(current_user)
    from ..services import briefing_service

    try:
        updated = briefing_service.update_shift_special_instructions(
            shift_id,
            org_id,
            body.special_instructions,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"shift_id": shift_id, "shift": updated}


@router.patch("/shifts/{shift_id}/cancel")
async def cancel_shift(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Cancel a shift and notify the assigned worker (CARECLIQV2-261)."""
    org_id = _require_scheduler(current_user)
    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found.")
    if shift.get("status") == "cancelled":
        return {"shift_id": shift_id, "shift": shift}

    now = datetime.now(timezone.utc).isoformat()
    try:
        result = (
            get_supabase_admin()
            .table("shifts")
            .update({"status": "cancelled", "updated_at": now})
            .eq("id", shift_id)
            .execute()
        )
        updated = (result.data or [None])[0] or {**shift, "status": "cancelled", "updated_at": now}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Shift cancel failed", exc)) from exc

    try:
        from ..services import schads_engine

        schads_engine.calculate_cancellation_pay(shift, datetime.now(timezone.utc))
    except Exception as exc:
        logger.debug("SCHADS cancellation-pay calculation skipped for shift %s: %s", shift_id, exc)

    await notify_shift_cancelled(shift=updated)
    conversation_service.set_conversation_read_only_for_shift(shift_id)
    return {"shift_id": shift_id, "shift": updated}


# ── Shift Assignment (CARECLIQV2-300) ─────────────────────────────────────────

class AssignShiftBody(BaseModel):
    worker_id: str
    participant_id: str
    scheduled_start: str
    scheduled_end: Optional[str] = None
    duration_minutes: Optional[int] = None
    shift_type: str = "standard_support"
    duty_type: Optional[str] = None  # SCHADS duty type — 'disability_services' | 'general_sacs', drives minimum-engagement pricing
    is_sleepover: bool = False
    sleepover_start: Optional[str] = None
    sleepover_end: Optional[str] = None
    selected_task_ids: Optional[list[str]] = None
    # Shadow shift: worker_id is still the trainee actually doing the shift
    # (same credential/training/induction gates apply below) — this just
    # flags it as supervised and records who's supervising.
    is_shadow_shift: bool = False
    shadow_of_worker_id: Optional[str] = None
    # Care coordinator override — when omitted, defaults to the participant's
    # own care_coordinator_id (see _resolve_care_coordinator_id).
    care_coordinator_id: Optional[str] = None
    # NDIS item code the coordinator expects this shift to be billed under —
    # cross-checked (warn, not blocked) against whatever's actually chosen
    # in verify_shift().
    expected_price_item_code: Optional[str] = None
    # The service agreement line this shift delivers (step 3a). Sets the
    # expected item when that isn't given; warnings never block.
    service_agreement_support_id: Optional[str] = None


class CredentialStatus(BaseModel):
    valid: bool
    missing_credentials: list[str] = []
    warning: Optional[str] = None


@router.get("/workers/{worker_id}/credential-status")
async def worker_credential_status(
    worker_id: str,
    shift_type: str = Query(default="standard_support"),
    current_user: dict = Depends(get_current_user),
):
    """Return credential status for a worker/shift-type pair for pre-assignment UI checks."""
    org_id = _require_org_read(current_user)

    # Ensure worker belongs to coordinator's org
    supabase = get_supabase_admin()
    worker_resp = (
        supabase.table("users")
        .select("id")
        .eq("id", worker_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
    )
    if not worker_resp.data:
        raise HTTPException(status_code=404, detail="Worker not found in your organization")

    normalized = _normalize_shift_type(shift_type)
    status_payload = await _check_worker_credentials(worker_id, org_id, normalized)
    return {
        "worker_id": worker_id,
        "shift_type": normalized,
        "credential_status": status_payload,
    }


@router.get("/shifts")
async def coordinator_shifts(
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    worker_id: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    limit: int = Query(default=500, ge=1, le=2000),
    current_user: dict = Depends(get_current_user),
):
    """List organization shifts for coordinator roster/calendar management.
    Read-only — coordinators and MD both get org-wide read access here (MD's
    Master Schedule view), same pattern as /workers/pipeline. Shift mutation
    endpoints (assign/create/bulk) stay coordinator-only."""
    if not can_schedule(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization membership required.")
    supabase = get_supabase_admin()

    try:
        rows = _execute_shift_query_with_legacy_fallback(
            supabase=supabase,
            org_id=org_id,
            limit=limit,
            start_date=start_date,
            end_date=end_date,
            worker_id=worker_id,
            status_filter=status_filter,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Could not load shifts", exc))

    # care_coordinator_id is fetched as its own best-effort query rather than
    # folded into the main shifts select above: that select already has a
    # two-tier legacy fallback (see _execute_shift_query_with_legacy_fallback),
    # and bundling a third, newer column into the same all-or-nothing query
    # would force deployments that haven't run migration 201 yet back onto
    # the legacy tier, silently losing is_shadow_shift/shadow_of_worker_id too.
    shift_ids = [str(r.get("id")) for r in rows if r.get("id")]
    if shift_ids:
        try:
            cc_resp = (
                supabase.table("shifts")
                .select("id, care_coordinator_id")
                .in_("id", shift_ids)
                .execute()
            )
            care_coordinator_by_shift = {
                str(r.get("id")): r.get("care_coordinator_id")
                for r in (cc_resp.data or [])
                if isinstance(r, dict) and r.get("id")
            }
        except Exception:
            care_coordinator_by_shift = {}
        for row in rows:
            row["care_coordinator_id"] = care_coordinator_by_shift.get(str(row.get("id")))
        # Which regular schedule made the shift (migration 262), on its own for
        # the same reason: a database without it still lists every shift.
        try:
            series_resp = (
                supabase.table("shifts")
                .select("id, series_id")
                .in_("id", shift_ids)
                .not_.is_("series_id", "null")
                .execute()
            )
            series_by_shift = {
                str(r.get("id")): r.get("series_id")
                for r in (series_resp.data or [])
                if isinstance(r, dict) and r.get("id")
            }
        except Exception:
            series_by_shift = {}
        for row in rows:
            row["series_id"] = series_by_shift.get(str(row.get("id")))

    worker_ids = sorted({
        str(r.get(key))
        for r in rows
        for key in ("worker_id", "shadow_of_worker_id", "care_coordinator_id")
        if r.get(key)
    })
    participant_ids = sorted({str(r.get("participant_id")) for r in rows if r.get("participant_id")})

    workers_by_id: dict[str, dict] = {}
    participants_by_id: dict[str, dict] = {}

    if worker_ids:
        try:
            workers_resp = (
                supabase.table("users")
                .select("id, full_name, email")
                .in_("id", worker_ids)
                .eq("organization_id", org_id)
                .execute()
            )
            workers_by_id = {
                str(w.get("id")): w
                for w in (workers_resp.data or [])
                if isinstance(w, dict) and w.get("id")
            }
        except Exception:
            workers_by_id = {}

    if participant_ids:
        try:
            participants_resp = (
                supabase.table("participants")
                .select("id, full_name")
                .in_("id", participant_ids)
                .eq("organization_id", org_id)
                .execute()
            )
            participants_by_id = {
                str(p.get("id")): p
                for p in (participants_resp.data or [])
                if isinstance(p, dict) and p.get("id")
            }
        except Exception:
            participants_by_id = {}

    return [
        {
            **row,
            "worker_name": (workers_by_id.get(str(row.get("worker_id")), {}) or {}).get("full_name") or "Worker",
            "worker_email": (workers_by_id.get(str(row.get("worker_id")), {}) or {}).get("email"),
            "shadow_of_worker_name": (
                (workers_by_id.get(str(row.get("shadow_of_worker_id")), {}) or {}).get("full_name")
                if row.get("shadow_of_worker_id") else None
            ),
            "care_coordinator_name": (
                (workers_by_id.get(str(row.get("care_coordinator_id")), {}) or {}).get("full_name")
                if row.get("care_coordinator_id") else None
            ),
            "care_coordinator_email": (
                (workers_by_id.get(str(row.get("care_coordinator_id")), {}) or {}).get("email")
                if row.get("care_coordinator_id") else None
            ),
            "participant_name": row.get("participant_name")
            or (participants_by_id.get(str(row.get("participant_id")), {}) or {}).get("full_name")
            or "Participant",
            # Participant's branch zone; the roster labels it when it
            # differs from the coordinator's own branch.
            "timezone": str(participant_timezone(row, organization_id=org_id)),
        }
        for row in rows
    ]


class ShiftCredentialRequirementBody(BaseModel):
    shift_type: str
    required_credential_type: str
    minimum_status: str = "valid"


def _normalize_shift_type(value: str | None) -> str:
    return (value or "standard_support").strip().lower()


def _is_missing_schema_error(exc: Exception) -> bool:
    err = str(exc).lower()
    return (
        "does not exist" in err
        or "42703" in err
        or "pgrst" in err
        or "could not find" in err
    )


def _execute_shift_query_with_legacy_fallback(
    supabase,
    org_id: str,
    limit: int,
    start_date: Optional[str],
    end_date: Optional[str],
    worker_id: Optional[str],
    status_filter: Optional[str],
) -> list[dict[str, Any]]:
    full_columns = (
        "id, organization_id, worker_id, participant_id, session_id, shift_type, "
        "scheduled_start, scheduled_end, duration_minutes, status, participant_name, "
        "cannot_attend_reason, clocked_in_at, clocked_out_at, "
        "is_shadow_shift, shadow_of_worker_id, created_at, updated_at"
    )
    legacy_columns = (
        "id, organization_id, worker_id, participant_id, session_id, "
        "scheduled_start, scheduled_end, duration_minutes, status, participant_name, "
        "clocked_in_at, clocked_out_at, created_at, updated_at"
    )

    def _run(select_columns: str):
        query = (
            supabase.table("shifts")
            .select(select_columns)
            .eq("organization_id", org_id)
            .order("scheduled_start", desc=False)
            .limit(limit)
        )
        if start_date:
            query = query.gte("scheduled_start", start_date)
        if end_date:
            query = query.lte("scheduled_start", end_date)
        if worker_id:
            query = query.eq("worker_id", worker_id)
        if status_filter:
            query = query.eq("status", status_filter)
        return query.execute()

    try:
        result = _run(full_columns)
        return [r for r in (result.data or []) if isinstance(r, dict)]
    except Exception as exc:
        if not _is_missing_schema_error(exc):
            raise
        result = _run(legacy_columns)
        rows = [r for r in (result.data or []) if isinstance(r, dict)]
        for row in rows:
            row.setdefault("shift_type", "standard_support")
        return rows


def _insert_shift_with_legacy_fallback(supabase, payload: dict[str, Any]):
    try:
        return supabase.table("shifts").insert(payload).execute()
    except Exception as exc:
        if not _is_missing_schema_error(exc):
            raise

        # Legacy deployments may not yet have these columns on public.shifts.
        # Drop this older set first and retry before also giving up on the
        # newer care_coordinator_id column — a deployment missing
        # shift_type/created_by shouldn't lose care_coordinator_id too just
        # because both happened to go through the same fallback.
        fallback_payload = dict(payload)
        fallback_payload.pop("created_by", None)
        fallback_payload.pop("shift_type", None)
        fallback_payload.pop("is_shadow_shift", None)
        fallback_payload.pop("shadow_of_worker_id", None)
        fallback_payload.pop("expected_price_item_code", None)
        fallback_payload.pop("service_agreement_support_id", None)
        try:
            return supabase.table("shifts").insert(fallback_payload).execute()
        except Exception as exc2:
            if not _is_missing_schema_error(exc2):
                raise
            fallback_payload.pop("care_coordinator_id", None)
            return supabase.table("shifts").insert(fallback_payload).execute()


def _resolve_care_coordinator_id(
    supabase, participant_id: str, org_id: str, override: Optional[str] = None
) -> Optional[str]:
    """Care coordinator to snapshot onto a new shift: an explicit override if
    given and valid, else the participant's own care_coordinator_id."""
    if override:
        coordinator = (
            supabase.table("users")
            .select("id, role")
            .eq("id", override)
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
        return override
    try:
        participant = (
            supabase.table("participants")
            .select("care_coordinator_id")
            .eq("id", participant_id)
            .eq("organization_id", org_id)
            .maybe_single()
            .execute()
        )
        return (participant.data or {}).get("care_coordinator_id") if participant and participant.data else None
    except Exception:
        return None


async def _check_worker_credentials(
    worker_id: str,
    org_id: str,
    shift_type: str,
) -> CredentialStatus:
    """Credential status against the baseline requirements (NDIS worker
    screening) plus the org's matrix for this shift type — the same check
    ensure_worker_can_be_rostered applies when a shift is actually assigned."""
    service_status = await roster_eligibility_service.check_worker_credentials(
        worker_id, org_id, shift_type, supabase=get_supabase_admin(),
    )
    return CredentialStatus(
        valid=service_status.valid,
        missing_credentials=service_status.missing_credentials,
        warning=service_status.warning,
    )


async def _ensure_worker_can_be_rostered(worker_id: str, org_id: str, shift_type: str | None) -> CredentialStatus:
    """Every path that writes a worker onto a shift goes through this gate."""
    try:
        status = await roster_eligibility_service.ensure_worker_can_be_rostered(
            worker_id, org_id, shift_type, supabase=get_supabase_admin(),
        )
    except roster_eligibility_service.WorkerNotEligibleError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return CredentialStatus(
        valid=status.valid,
        missing_credentials=status.missing_credentials,
        warning=status.warning,
    )


@router.get("/shift-credential-requirements")
async def list_shift_credential_requirements(
    shift_type: Optional[str] = None,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()

    query = (
        supabase.table("shift_credential_requirements")
        .select("id, shift_type, required_credential_type, minimum_status, is_active, created_at, updated_at")
        .eq("organization_id", org_id)
        .order("shift_type")
        .order("required_credential_type")
    )
    if shift_type:
        query = query.eq("shift_type", _normalize_shift_type(shift_type))

    result = query.execute()
    return result.data or []


@router.post("/shift-credential-requirements", status_code=201)
async def create_shift_credential_requirement(
    body: ShiftCredentialRequirementBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()

    minimum_status = (body.minimum_status or "valid").strip().lower()
    if minimum_status != "valid":
        raise HTTPException(status_code=422, detail="minimum_status currently supports only 'valid'.")

    payload = {
        "organization_id": org_id,
        "shift_type": _normalize_shift_type(body.shift_type),
        "required_credential_type": body.required_credential_type.strip(),
        "minimum_status": minimum_status,
        "is_active": True,
        "created_by": get_user_id(current_user),
    }

    result = supabase.table("shift_credential_requirements").insert(payload).execute()
    return (result.data or [payload])[0]


@router.delete("/shift-credential-requirements/{requirement_id}", status_code=204)
async def delete_shift_credential_requirement(
    requirement_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()

    supabase.table("shift_credential_requirements").delete().eq("id", requirement_id).eq("organization_id", org_id).execute()
    return None


def _agreement_line_for_new_shift(
    supabase,
    *,
    line_id: Optional[str],
    participant_id: str,
    org_id: str,
    start: datetime,
    end: datetime,
    expected_code: Optional[str],
) -> tuple[dict[str, Any], list[str]]:
    """Fields to store for the agreement line a new shift delivers, and its
    rostering warnings (outside the agreement dates, unsigned, hours over).
    Refuses a line that isn't on this participant's agreement; the warnings
    never block. An organisation set to strict also refuses a shift on a
    day no signed agreement covers."""
    gate = agreement_support_service.rostering_gate(participant_id, org_id)
    if gate is not None:
        day = shift_task_service.local_shift_date(start, participant_id, org_id)
        if not agreement_support_service.covers_any(gate, day):
            raise HTTPException(
                status_code=409,
                detail=agreement_support_service.STRICT_BLOCK_MESSAGE.format(day=day.isoformat() if day else "that day"),
            )
    if not line_id:
        return {}, []
    line = agreement_support_service.resolve_line_for_shift(
        supabase, line_id=line_id, participant_id=participant_id, org_id=org_id,
    )
    fields: dict[str, Any] = {"service_agreement_support_id": str(line["id"])}
    if not expected_code:
        fields["expected_price_item_code"] = line["support_item_code"]
    warnings: list[str] = []
    try:
        local_date = shift_task_service.local_shift_date(start, participant_id, org_id)
        lines = agreement_support_service.list_participant_supports(
            participant_id, org_id, start=start, end=end, local_date=local_date,
        )
        match = next((l for l in lines if str(l["id"]) == str(line["id"])), None)
        warnings = (match or {}).get("warnings") or []
    except Exception as exc:
        logger.warning("Agreement warnings for participant %s failed: %s", participant_id, exc)
    return fields, warnings


@router.post("/shifts")
async def assign_shift(
    body: AssignShiftBody,
    current_user: dict = Depends(get_current_user),
):
    """Create and assign a new shift to a worker.
    
    CARECLIQV2-300: Shift Assignment Endpoint
    - Validates worker exists and belongs to organization
    - Validates participant exists and belongs to organization
    - Checks worker credentials (warns if expired/missing, blocks if all invalid)
    - Creates shift record with assigned worker
    """
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()
    
    # Validate required fields
    if not body.worker_id or not body.participant_id:
        raise HTTPException(
            status_code=422,
            detail="worker_id and participant_id are required"
        )
    if not body.scheduled_start:
        raise HTTPException(
            status_code=422,
            detail="scheduled_start is required"
        )
    
    # Verify worker exists and belongs to organization
    try:
        worker_resp = supabase.table("users").select(
            "id, full_name, email, role, is_active"
        ).eq("id", body.worker_id).eq("organization_id", org_id).execute()
        
        if not worker_resp.data:
            raise HTTPException(
                status_code=404,
                detail="Worker not found in your organization"
            )
        
        worker = worker_resp.data[0]
        if not worker.get("is_active"):
            raise HTTPException(
                status_code=400,
                detail="Cannot assign shift to inactive worker"
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=internal_error_detail("Worker lookup failed", exc)
        )

    if body.is_shadow_shift:
        if not body.shadow_of_worker_id:
            raise HTTPException(status_code=422, detail="shadow_of_worker_id is required for a shadow shift")
        if body.shadow_of_worker_id == body.worker_id:
            raise HTTPException(status_code=422, detail="A worker can't shadow themselves")
        try:
            shadow_resp = supabase.table("users").select("id, is_active").eq(
                "id", body.shadow_of_worker_id
            ).eq("organization_id", org_id).execute()
            if not shadow_resp.data:
                raise HTTPException(status_code=404, detail="Shadowed worker not found in your organization")
            if not shadow_resp.data[0].get("is_active"):
                raise HTTPException(status_code=400, detail="Cannot shadow an inactive worker")
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=500, detail=internal_error_detail("Shadowed worker lookup failed", exc))

    # Verify participant exists and belongs to organization
    try:
        participant_resp = supabase.table("participants").select(
            "id, full_name, ndis_number, address"
        ).eq("id", body.participant_id).eq("organization_id", org_id).execute()
        
        if not participant_resp.data:
            raise HTTPException(
                status_code=404,
                detail="Participant not found in your organization"
            )
        
        participant = participant_resp.data[0]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=internal_error_detail("Participant lookup failed", exc)
        )

    await _ensure_participant_active_plan(body.participant_id)
    
    # Hard gate: credentials, mandatory training and mandatory induction.
    shift_type = _normalize_shift_type(body.shift_type)
    cred_status = await _ensure_worker_can_be_rostered(body.worker_id, org_id, shift_type)

    # Parse timestamps and calculate duration if needed
    try:
        scheduled_start = parse_shift_datetime(body.scheduled_start)
        scheduled_end = (
            parse_shift_datetime(body.scheduled_end)
            if body.scheduled_end
            else (scheduled_start + timedelta(hours=4))
        )
        
        # Calculate duration in minutes if not provided and end time is provided
        duration_minutes = body.duration_minutes
        if duration_minutes is None and scheduled_end:
            duration_minutes = int((scheduled_end - scheduled_start).total_seconds() / 60)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"Invalid datetime format: {exc}"
        )
    
    # Create shift record
    try:
        shift_id = str(uuid.uuid4())
        now = datetime.now(timezone.utc).isoformat()
        care_coordinator_id = _resolve_care_coordinator_id(
            supabase, body.participant_id, org_id, body.care_coordinator_id
        )

        shift_payload = {
            "id": shift_id,
            "organization_id": org_id,
            "worker_id": body.worker_id,
            "participant_id": body.participant_id,
            "participant_name": participant.get("full_name"),
            "participant_address": participant.get("address"),
            "shift_type": shift_type,
            "duty_type": body.duty_type or "disability_services",
            "is_sleepover": bool(body.is_sleepover and body.sleepover_start and body.sleepover_end),
            "scheduled_start": scheduled_start.isoformat(),
            "scheduled_end": scheduled_end.isoformat(),
            "duration_minutes": duration_minutes,
            "status": "scheduled",
            "created_by": get_user_id(current_user),
            "created_at": now,
            "updated_at": now,
            "is_shadow_shift": body.is_shadow_shift,
            "shadow_of_worker_id": body.shadow_of_worker_id if body.is_shadow_shift else None,
            "care_coordinator_id": care_coordinator_id,
            "expected_price_item_code": body.expected_price_item_code,
        }
        agreement_fields, agreement_warnings = _agreement_line_for_new_shift(
            supabase, line_id=body.service_agreement_support_id, participant_id=body.participant_id,
            org_id=org_id, start=scheduled_start, end=scheduled_end, expected_code=body.expected_price_item_code,
        )
        shift_payload.update(agreement_fields)

        result = _insert_shift_with_legacy_fallback(supabase, shift_payload)
        
        if not result.data:
            raise HTTPException(
                status_code=500,
                detail="Failed to create shift"
            )
        
        shift = result.data[0]

        if shift_payload["is_sleepover"]:
            try:
                _derive_sleepover_segments(
                    supabase, shift_id, scheduled_start,
                    parse_shift_datetime(body.sleepover_start), parse_shift_datetime(body.sleepover_end),
                    scheduled_end,
                )
            except Exception as exc:
                logger.warning("Failed to derive sleepover segments for shift %s: %s", shift_id, exc)

        # Care-plan template tasks + the coordinator's ticked tasks — the same
        # rules for every way a shift is created (shift_task_service).
        task_result = shift_task_service.attach_tasks_to_new_shift(
            supabase, shift={**shift_payload, **shift}, org_id=org_id, selected_task_ids=body.selected_task_ids,
        )
        shift_tasks_warning = task_result["warning"]

        # Send notification to worker about new shift
        try:
            await notify_shift_change(
                shift=shift,
                change_summary=f"New shift assigned: {participant.get('full_name')} "
                              f"on {body.scheduled_start}"
            )
        except Exception as notify_exc:
            logger.warning(f"Failed to notify worker of new shift: {notify_exc}")
        
        return {
            "shift_id": shift_id,
            "shift": shift,
            "credential_status": cred_status,
            "message": "Shift assigned successfully",
            "tasks_linked": len(task_result["generated"]) + len(task_result["selected"]),
            "agreement_warnings": agreement_warnings,
            **({"warning": shift_tasks_warning} if shift_tasks_warning else {}),
        }
    
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=internal_error_detail("Shift creation failed", exc)
        )


@router.get("/workers/{worker_id}/clients")
async def get_worker_clients(worker_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()
    try:
        allocs = supabase.table("practitioner_allocations").select("patient_id, allocated_role").eq("user_id", worker_id).execute()
        patient_ids = [r["patient_id"] for r in (allocs.data or []) if r.get("patient_id")]
        if not patient_ids:
            return []
        patients = supabase.table("participants").select("id, full_name, ndis_number, plan_status").in_("id", patient_ids).eq("organization_id", org_id).execute()
        return patients.data or []
    except Exception:
        return []


# ══════════════════════════════════════════════════════════════════════════════
# CARECLIQV2-235 – Shift Assignment & Scheduling (conflict detection, DnD, bulk)
# ══════════════════════════════════════════════════════════════════════════════

def _parse_dt(value: str | None) -> datetime | None:
    """Parse ISO datetime string, returning None on failure."""
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return None


def _shifts_overlap(s1_start: datetime, s1_end: datetime, s2_start: datetime, s2_end: datetime) -> bool:
    """Return True if two time intervals overlap."""
    return s1_start < s2_end and s2_start < s1_end


def _detect_worker_conflicts(
    supabase,
    worker_id: str,
    org_id: str,
    shift_start: datetime,
    shift_end: datetime,
    exclude_shift_id: str | None = None,
    is_sleepover: bool = False,
    tz=None,
) -> list[dict]:
    """Return a list of conflict descriptions for a worker over a time window.
    ``tz`` is the branch zone the shift is worked in (availability slots are
    the worker's local day-of-week/time); defaults to the request zone.

    Checks:
    1. Existing shifts that overlap the window.
    2. Blackout dates that cover the window date.
    3. Weekly hours approaching/exceeding max.
    """
    conflicts: list[dict] = []

    # 1 — Overlapping shifts
    try:
        resp = (
            supabase.table("shifts")
            .select("id, scheduled_start, scheduled_end, participant_name, status")
            .eq("worker_id", worker_id)
            .not_.in_("status", ["cancelled", "completed"])
            .execute()
        )
        for row in (resp.data or []):
            if exclude_shift_id and row.get("id") == exclude_shift_id:
                continue
            rs = _parse_dt(row.get("scheduled_start"))
            re = _parse_dt(row.get("scheduled_end") or row.get("scheduled_start"))
            if rs and re and _shifts_overlap(shift_start, shift_end, rs, re):
                ts = rs.strftime("%I:%M %p").lstrip("0")
                te = re.strftime("%I:%M %p").lstrip("0")
                conflicts.append({
                    "type": "shift_overlap",
                    "severity": "error",
                    "message": f"Has shift {ts}–{te} ({row.get('participant_name', 'Participant')})",
                })
    except Exception:
        pass

    # 2 — Blackout dates
    try:
        day_str = shift_start.date().isoformat()
        bo_resp = (
            supabase.table("worker_blackout_dates")
            .select("start_date, end_date, reason")
            .eq("user_id", worker_id)
            .lte("start_date", day_str)
            .gte("end_date", day_str)
            .execute()
        )
        for row in (bo_resp.data or []):
            reason = row.get("reason") or "Blackout date"
            conflicts.append({
                "type": "blackout",
                "severity": "warning",
                "message": f"Off-schedule: {reason} ({row['start_date']} – {row['end_date']})",
            })
    except Exception:
        pass

    # 3 — Weekly hours check
    try:
        avail_resp = (
            supabase.table("worker_availability")
            .select("max_hours_per_week, available_days, day_start_time, day_end_time")
            .eq("user_id", worker_id)
            .limit(1)
            .execute()
        )
        if avail_resp.data:
            avail = avail_resp.data[0]
            max_hours = avail.get("max_hours_per_week") or 40
            week_start = (shift_start - timedelta(days=shift_start.weekday())).replace(
                hour=0, minute=0, second=0, microsecond=0
            )
            week_end = week_start + timedelta(days=7)
            week_shifts = (
                supabase.table("shifts")
                .select("scheduled_start, scheduled_end, duration_minutes")
                .eq("worker_id", worker_id)
                .gte("scheduled_start", week_start.isoformat())
                .lt("scheduled_start", week_end.isoformat())
                .not_.in_("status", ["cancelled"])
                .execute()
            )
            total_minutes = 0
            for row in (week_shifts.data or []):
                if row.get("duration_minutes"):
                    total_minutes += row["duration_minutes"]
                else:
                    rs = _parse_dt(row.get("scheduled_start"))
                    re = _parse_dt(row.get("scheduled_end"))
                    if rs and re:
                        total_minutes += int((re - rs).total_seconds() / 60)
            # Add the proposed shift
            proposed_minutes = int((shift_end - shift_start).total_seconds() / 60)
            total_minutes += proposed_minutes
            total_hours = total_minutes / 60
            if total_hours > max_hours:
                conflicts.append({
                    "type": "max_hours",
                    "severity": "warning",
                    "message": f"Will exceed max hours ({total_hours:.1f}h / {max_hours}h this week)",
                })
            elif total_hours > max_hours * 0.9:
                conflicts.append({
                    "type": "approaching_hours",
                    "severity": "info",
                    "message": f"Approaching max hours ({total_hours:.1f}h / {max_hours}h this week)",
                })
    except Exception:
        pass

    # 4 — Weekly availability-slot preference (worker_weekly_availability_slots) —
    # the one signal not covered above: a worker can mark a day/time-of-day as
    # unavailable or preferred independent of blackout dates and shift overlaps.
    try:
        slot_status = worker_matching_service.availability_status_for_shift(
            worker_id, shift_start.isoformat(), shift_end.isoformat(), tz=tz
        )
        if slot_status == "unavailable":
            conflicts.append({
                "type": "unavailable_slot",
                "severity": "warning",
                "message": "Not usually available then",
            })
    except Exception:
        pass

    # 5 — SCHADS rest-break violation (10h between shifts; the 8h sleepover
    # exception is Phase 2, once is_sleepover exists on shifts - see the
    # SCHADS Phase 1 plan).
    try:
        rest_conflict = _check_rest_break(supabase, worker_id, shift_start, exclude_shift_id)
        if rest_conflict:
            conflicts.append(rest_conflict)
    except Exception:
        pass

    # 6 — SCHADS overtime threshold (warns, doesn't block - crossing into
    # overtime is often intentional, not a scheduling mistake).
    try:
        overtime_conflict = _check_overtime_threshold(supabase, worker_id, shift_start, shift_end, exclude_shift_id)
        if overtime_conflict:
            conflicts.append(overtime_conflict)
    except Exception:
        pass

    # 7/8 — SCHADS classification / sleepover-agreement eligibility (warns,
    # doesn't block — matches every other signal in this flow, see
    # _schads_eligibility_batch's docstring).
    try:
        user_resp = (
            supabase.table("users")
            .select("classification_id, written_agreement_12hr")
            .eq("id", worker_id)
            .maybe_single()
            .execute()
        )
        user = user_resp.data if user_resp else None
        if user and not user.get("classification_id"):
            conflicts.append({
                "type": "no_schads_classification",
                "severity": "warning",
                "message": "No SCHADS classification set — pay can't be calculated for this worker yet",
            })
        if is_sleepover and user and not user.get("written_agreement_12hr"):
            conflicts.append({
                "type": "no_sleepover_agreement",
                "severity": "warning",
                "message": "No written 12-hour agreement on file — required for sleepover shifts",
            })
    except Exception:
        pass

    return conflicts


def _check_rest_break(supabase, worker_id: str, proposed_start: datetime, exclude_shift_id: str | None) -> dict | None:
    """SCHADS-01 - the Award requires a minimum 10h break between a worker's
    shifts (8h by agreement where a sleepover is involved - deferred, see
    above). Looks at the worker's most recent shift ending before the
    proposed start."""
    resp = (
        supabase.table("shifts")
        .select("id, scheduled_end, clocked_out_at")
        .eq("worker_id", worker_id)
        .not_.in_("status", ["cancelled"])
        .lt("scheduled_end", proposed_start.isoformat())
        .order("scheduled_end", desc=True)
        .limit(1)
        .execute()
    )
    rows = [r for r in (resp.data or []) if r.get("id") != exclude_shift_id]
    if not rows:
        return None
    prior_end = _parse_dt(rows[0].get("clocked_out_at") or rows[0].get("scheduled_end"))
    if not prior_end:
        return None
    gap_hours = (proposed_start - prior_end).total_seconds() / 3600
    if gap_hours < 10:
        return {
            "type": "rest_break_violation",
            "severity": "error",
            "message": f"Only {gap_hours:.1f}h since their last shift ended (SCHADS requires 10h)",
        }
    return None


def _check_overtime_threshold(supabase, worker_id: str, proposed_start: datetime, proposed_end: datetime, exclude_shift_id: str | None) -> dict | None:
    """SCHADS-03 - warns when a proposed shift would push a worker's ordinary
    hours for that calendar day past their 10h (or 12h, by written agreement)
    threshold."""
    worker_resp = (
        supabase.table("users")
        .select("written_agreement_12hr")
        .eq("id", worker_id)
        .maybe_single()
        .execute()
    )
    worker = worker_resp.data if worker_resp else None
    threshold = 12.0 if worker and worker.get("written_agreement_12hr") else 10.0

    day_start = proposed_start.replace(hour=0, minute=0, second=0, microsecond=0)
    day_end = day_start + timedelta(days=1)
    resp = (
        supabase.table("shifts")
        .select("id, scheduled_start, scheduled_end, duration_minutes")
        .eq("worker_id", worker_id)
        .not_.in_("status", ["cancelled"])
        .gte("scheduled_start", day_start.isoformat())
        .lt("scheduled_start", day_end.isoformat())
        .execute()
    )
    total_minutes = 0
    for row in (resp.data or []):
        if row.get("id") == exclude_shift_id:
            continue
        if row.get("duration_minutes"):
            total_minutes += row["duration_minutes"]
        else:
            rs = _parse_dt(row.get("scheduled_start"))
            re_ = _parse_dt(row.get("scheduled_end"))
            if rs and re_:
                total_minutes += int((re_ - rs).total_seconds() / 60)
    total_minutes += int((proposed_end - proposed_start).total_seconds() / 60)
    total_hours = total_minutes / 60

    if total_hours > threshold:
        return {
            "type": "overtime_threshold",
            "severity": "warning",
            "message": f"Will push them into overtime today ({total_hours:.1f}h / {threshold:.0f}h ordinary hours)",
        }
    return None


def _check_skill_match(
    supabase, worker_id: str, participant_id: str | None
) -> list[dict]:
    """Return list of missing-skill warnings for a worker/participant pair."""
    if not participant_id:
        return []
    warnings: list[dict] = []
    try:
        req_resp = (
            supabase.table("participant_required_skills")
            .select("skill, is_mandatory")
            .eq("participant_id", participant_id)
            .execute()
        )
        required = {r["skill"]: r.get("is_mandatory", True) for r in (req_resp.data or [])}
        if not required:
            return []
        skill_resp = (
            supabase.table("worker_skills")
            .select("skill, is_certified")
            .eq("user_id", worker_id)
            .execute()
        )
        worker_skills = {r["skill"] for r in (skill_resp.data or []) if r.get("is_certified")}
        for skill, mandatory in required.items():
            if skill not in worker_skills:
                warnings.append({
                    "type": "missing_skill",
                    "severity": "error" if mandatory else "warning",
                    "message": f"Missing required skill: {skill}",
                })
    except Exception:
        pass
    return warnings


def _conflicts_batch(
    supabase, worker_ids: list[str], org_id: str, shift_start: datetime, shift_end: datetime,
) -> dict[str, list[dict]]:
    """Batch form of _detect_worker_conflicts for many workers against one
    shift window - same three checks, but each hits Supabase once for the
    whole team instead of once per worker. Used by get_available_workers,
    whose per-worker loop calling _detect_worker_conflicts directly used to
    turn a team of a dozen workers into dozens of sequential round trips."""
    out: dict[str, list[dict]] = {wid: [] for wid in worker_ids}
    if not worker_ids:
        return out

    # 1 — Overlapping shifts
    try:
        resp = (
            supabase.table("shifts")
            .select("id, worker_id, scheduled_start, scheduled_end, participant_name, status")
            .in_("worker_id", worker_ids)
            .not_.in_("status", ["cancelled", "completed"])
            .execute()
        )
        for row in (resp.data or []):
            rs = _parse_dt(row.get("scheduled_start"))
            re = _parse_dt(row.get("scheduled_end") or row.get("scheduled_start"))
            if rs and re and _shifts_overlap(shift_start, shift_end, rs, re):
                ts = rs.strftime("%I:%M %p").lstrip("0")
                te = re.strftime("%I:%M %p").lstrip("0")
                out.setdefault(row["worker_id"], []).append({
                    "type": "shift_overlap",
                    "severity": "error",
                    "message": f"Has shift {ts}–{te} ({row.get('participant_name', 'Participant')})",
                })
    except Exception:
        pass

    # 2 — Blackout dates
    try:
        day_str = shift_start.date().isoformat()
        bo_resp = (
            supabase.table("worker_blackout_dates")
            .select("user_id, start_date, end_date, reason")
            .in_("user_id", worker_ids)
            .lte("start_date", day_str)
            .gte("end_date", day_str)
            .execute()
        )
        for row in (bo_resp.data or []):
            reason = row.get("reason") or "Blackout date"
            out.setdefault(row["user_id"], []).append({
                "type": "blackout",
                "severity": "warning",
                "message": f"Off-schedule: {reason} ({row['start_date']} – {row['end_date']})",
            })
    except Exception:
        pass

    # 3 — Weekly hours check
    try:
        avail_resp = (
            supabase.table("worker_availability")
            .select("user_id, max_hours_per_week")
            .in_("user_id", worker_ids)
            .execute()
        )
        # A worker with no row here gets no max-hours check at all, matching
        # _detect_worker_conflicts' original per-worker behaviour.
        max_hours_by_worker = {r["user_id"]: (r.get("max_hours_per_week") or 40) for r in (avail_resp.data or [])}

        week_start = (shift_start - timedelta(days=shift_start.weekday())).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        week_end = week_start + timedelta(days=7)
        week_resp = (
            supabase.table("shifts")
            .select("worker_id, scheduled_start, scheduled_end, duration_minutes")
            .in_("worker_id", worker_ids)
            .gte("scheduled_start", week_start.isoformat())
            .lt("scheduled_start", week_end.isoformat())
            .not_.in_("status", ["cancelled"])
            .execute()
        )
        minutes_by_worker: dict[str, int] = {}
        for row in (week_resp.data or []):
            wid = row.get("worker_id")
            if not wid:
                continue
            if row.get("duration_minutes"):
                minutes = row["duration_minutes"]
            else:
                rs = _parse_dt(row.get("scheduled_start"))
                re = _parse_dt(row.get("scheduled_end"))
                minutes = int((re - rs).total_seconds() / 60) if rs and re else 0
            minutes_by_worker[wid] = minutes_by_worker.get(wid, 0) + minutes

        proposed_minutes = int((shift_end - shift_start).total_seconds() / 60)
        for wid, max_hours in max_hours_by_worker.items():
            total_hours = (minutes_by_worker.get(wid, 0) + proposed_minutes) / 60
            if total_hours > max_hours:
                out.setdefault(wid, []).append({
                    "type": "max_hours",
                    "severity": "warning",
                    "message": f"Will exceed max hours ({total_hours:.1f}h / {max_hours}h this week)",
                })
            elif total_hours > max_hours * 0.9:
                out.setdefault(wid, []).append({
                    "type": "approaching_hours",
                    "severity": "info",
                    "message": f"Approaching max hours ({total_hours:.1f}h / {max_hours}h this week)",
                })
    except Exception:
        pass

    return out


def _schads_eligibility_batch(
    supabase, worker_ids: list[str], shift_start: datetime, shift_end: datetime, is_sleepover: bool,
) -> dict[str, list[dict]]:
    """Batch form of the SCHADS-aware checks used at drop-confirm time
    (_check_rest_break, _check_overtime_threshold) plus two new ones -
    missing classification and, for a sleepover shift, missing written
    12-hour agreement - so the ranked /available-workers picker reflects
    SCHADS eligibility instead of only surfacing it after a shift's already
    been dropped on someone. Same one-bulk-query-per-check idiom as
    _conflicts_batch, not a per-worker loop."""
    out: dict[str, list[dict]] = {wid: [] for wid in worker_ids}
    if not worker_ids:
        return out

    # Classification / employment-type / 12hr-agreement - one bulk query.
    users_by_id: dict[str, dict] = {}
    try:
        users_resp = (
            supabase.table("users")
            .select("id, classification_id, written_agreement_12hr")
            .in_("id", worker_ids)
            .execute()
        )
        users_by_id = {r["id"]: r for r in (users_resp.data or [])}
    except Exception:
        pass

    for wid in worker_ids:
        user = users_by_id.get(wid)
        if user and not user.get("classification_id"):
            out.setdefault(wid, []).append({
                "type": "no_schads_classification",
                "severity": "warning",
                "message": "No SCHADS classification set — pay can't be calculated for this worker yet",
            })
        if is_sleepover and user and not user.get("written_agreement_12hr"):
            out.setdefault(wid, []).append({
                "type": "no_sleepover_agreement",
                "severity": "warning",
                "message": "No written 12-hour agreement on file — required for sleepover shifts",
            })

    # Rest-break - most recent prior shift per worker, one bulk query.
    try:
        prior_resp = (
            supabase.table("shifts")
            .select("worker_id, scheduled_end, clocked_out_at")
            .in_("worker_id", worker_ids)
            .not_.in_("status", ["cancelled"])
            .lt("scheduled_end", shift_start.isoformat())
            .execute()
        )
        latest_prior_end: dict[str, datetime] = {}
        for row in (prior_resp.data or []):
            wid = row.get("worker_id")
            end = _parse_dt(row.get("clocked_out_at") or row.get("scheduled_end"))
            if wid and end and (wid not in latest_prior_end or end > latest_prior_end[wid]):
                latest_prior_end[wid] = end
        for wid, prior_end in latest_prior_end.items():
            gap_hours = (shift_start - prior_end).total_seconds() / 3600
            if gap_hours < 10:
                out.setdefault(wid, []).append({
                    "type": "rest_break_violation",
                    "severity": "error",
                    "message": f"Only {gap_hours:.1f}h since their last shift ended (SCHADS requires 10h)",
                })
    except Exception:
        pass

    # Overtime threshold - that calendar day's shifts across all workers, one bulk query.
    try:
        day_start = shift_start.replace(hour=0, minute=0, second=0, microsecond=0)
        day_end = day_start + timedelta(days=1)
        day_resp = (
            supabase.table("shifts")
            .select("worker_id, scheduled_start, scheduled_end, duration_minutes")
            .in_("worker_id", worker_ids)
            .not_.in_("status", ["cancelled"])
            .gte("scheduled_start", day_start.isoformat())
            .lt("scheduled_start", day_end.isoformat())
            .execute()
        )
        minutes_by_worker: dict[str, int] = {}
        for row in (day_resp.data or []):
            wid = row.get("worker_id")
            if not wid:
                continue
            if row.get("duration_minutes"):
                minutes = row["duration_minutes"]
            else:
                rs = _parse_dt(row.get("scheduled_start"))
                re_ = _parse_dt(row.get("scheduled_end"))
                minutes = int((re_ - rs).total_seconds() / 60) if rs and re_ else 0
            minutes_by_worker[wid] = minutes_by_worker.get(wid, 0) + minutes

        proposed_minutes = int((shift_end - shift_start).total_seconds() / 60)
        for wid in worker_ids:
            user = users_by_id.get(wid)
            threshold = 12.0 if user and user.get("written_agreement_12hr") else 10.0
            total_hours = (minutes_by_worker.get(wid, 0) + proposed_minutes) / 60
            if total_hours > threshold:
                out.setdefault(wid, []).append({
                    "type": "overtime_threshold",
                    "severity": "warning",
                    "message": f"Will push them into overtime today ({total_hours:.1f}h / {threshold:.0f}h ordinary hours)",
                })
    except Exception:
        pass

    return out


def _skill_warnings_batch(
    supabase, worker_ids: list[str], participant_id: str | None
) -> dict[str, list[dict]]:
    """Batch form of _check_skill_match - the participant's required skills
    are fetched once (not once per worker, as the original per-worker loop
    did - that query doesn't even vary by worker)."""
    out: dict[str, list[dict]] = {wid: [] for wid in worker_ids}
    if not participant_id or not worker_ids:
        return out
    try:
        req_resp = (
            supabase.table("participant_required_skills")
            .select("skill, is_mandatory")
            .eq("participant_id", participant_id)
            .execute()
        )
        required = {r["skill"]: r.get("is_mandatory", True) for r in (req_resp.data or [])}
        if not required:
            return out
        skill_resp = (
            supabase.table("worker_skills")
            .select("user_id, skill, is_certified")
            .in_("user_id", worker_ids)
            .execute()
        )
        certified_by_worker: dict[str, set[str]] = {}
        for r in (skill_resp.data or []):
            if r.get("is_certified"):
                certified_by_worker.setdefault(r["user_id"], set()).add(r["skill"])
        for wid in worker_ids:
            have = certified_by_worker.get(wid, set())
            for skill, mandatory in required.items():
                if skill not in have:
                    out[wid].append({
                        "type": "missing_skill",
                        "severity": "error" if mandatory else "warning",
                        "message": f"Missing required skill: {skill}",
                    })
    except Exception:
        pass
    return out


async def _send_worker_notification(
    supabase,
    user_id: str,
    org_id: str,
    notif_type: str,
    shift_id: str | None,
    title: str,
    body: str,
) -> None:
    """Insert a worker_notifications row (fire-and-forget)."""
    try:
        supabase.table("worker_notifications").insert({
            "user_id": user_id,
            "organization_id": org_id,
            "type": notif_type,
            "shift_id": shift_id,
            "title": title,
            "body": body,
        }).execute()
    except Exception as exc:
        logger.warning(f"Worker notification insert failed: {exc}")


# ── GET /workers/{id}/conflicts ───────────────────────────────────────────────

@router.get("/workers/{worker_id}/conflicts")
async def get_worker_conflicts(
    worker_id: str,
    shift_start: str = Query(..., description="ISO datetime"),
    shift_end: str = Query(..., description="ISO datetime"),
    participant_id: Optional[str] = Query(default=None),
    exclude_shift_id: Optional[str] = Query(default=None),
    is_sleepover: bool = Query(default=False),
    current_user: dict = Depends(get_current_user),
):
    """Return conflicts (overlapping shifts, blackout dates, hours) for a worker over a window.

    Also checks skill matching if participant_id is provided.
    Returns availability_status: 'available' | 'warning' | 'unavailable'.
    """
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    s_dt = _parse_dt(shift_start)
    e_dt = _parse_dt(shift_end)
    if not s_dt or not e_dt:
        raise HTTPException(status_code=422, detail="Invalid shift_start or shift_end")

    conflicts = _detect_worker_conflicts(supabase, worker_id, org_id, s_dt, e_dt, exclude_shift_id, is_sleepover=is_sleepover)
    skill_warnings = _check_skill_match(supabase, worker_id, participant_id)
    all_issues = conflicts + skill_warnings

    hard = [i for i in all_issues if i["severity"] == "error"]
    soft = [i for i in all_issues if i["severity"] in ("warning", "info")]
    if hard:
        availability_status = "unavailable"
    elif soft:
        availability_status = "warning"
    else:
        availability_status = "available"

    return {
        "worker_id": worker_id,
        "availability_status": availability_status,
        "conflicts": conflicts,
        "skill_warnings": skill_warnings,
    }


# ── GET /available-workers ────────────────────────────────────────────────────

@router.get("/available-workers")
async def get_available_workers(
    shift_start: str = Query(...),
    shift_end: str = Query(...),
    participant_id: Optional[str] = Query(default=None),
    is_sleepover: bool = Query(default=False),
    current_user: dict = Depends(get_current_user),
):
    """List all team workers with their availability status for a given shift window.

    Returns workers sorted by: available → warning → unavailable, then (Phase 2)
    by match score with the given participant, then preferred-availability, then name.
    """
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    s_dt = _parse_dt(shift_start)
    e_dt = _parse_dt(shift_end)
    if not s_dt or not e_dt:
        raise HTTPException(status_code=422, detail="Invalid shift_start or shift_end")

    # Fetch this coordinator's own team (falls back to org-wide per _team's own
    # rollout rules — see _team's docstring), matching worker_stats' scoping.
    team = await _team(org_id, coordinator_user=current_user if is_coordinator_role(current_user) else None)
    active_workers = [w for w in team if w.get("is_active", True)]
    worker_ids = [wid for wid in (w.get("id") or w.get("user_id") or "" for w in active_workers) if wid]

    # Batched up front: this loop used to hit Supabase several times PER
    # worker (conflicts, skill checks, preferred-availability each did their
    # own per-worker queries), which for a team of a dozen or so meant well
    # over a hundred sequential round trips and a multi-second load. Each of
    # these now does a small constant number of queries for the whole team.
    conflicts_by_worker = _conflicts_batch(supabase, worker_ids, org_id, s_dt, e_dt)
    schads_by_worker = _schads_eligibility_batch(supabase, worker_ids, s_dt, e_dt, is_sleepover)
    for wid, issues in schads_by_worker.items():
        if issues:
            conflicts_by_worker.setdefault(wid, []).extend(issues)
    skill_warnings_by_worker = _skill_warnings_batch(supabase, worker_ids, participant_id)
    try:
        preferred_by_worker = worker_matching_service.availability_statuses_for_shift_batch(
            worker_ids, s_dt.isoformat(), e_dt.isoformat(),
            tz=participant_timezone(participant_id, organization_id=org_id) if participant_id else None,
        )
    except Exception:
        preferred_by_worker = {}

    results = []
    for worker in active_workers:
        wid = worker.get("id") or worker.get("user_id") or ""
        if not wid:
            continue
        conflicts = conflicts_by_worker.get(wid, [])
        skill_warnings = skill_warnings_by_worker.get(wid, [])
        all_issues = conflicts + skill_warnings
        hard = any(i["severity"] == "error" for i in all_issues)
        soft = any(i["severity"] in ("warning", "info") for i in all_issues)
        status = "unavailable" if hard else ("warning" if soft else "available")
        results.append({
            **_staff_for_viewer(worker, current_user),
            "availability_status": status,
            "conflicts": conflicts,
            "skill_warnings": skill_warnings,
            "preferred_availability": preferred_by_worker.get(wid) == "preferred",
        })

    # Phase 2 (ranking): a soft fit score + explanatory reasons on top of the
    # hard filters above — never changes availability_status, purely a
    # suggestion the coordinator can ignore. Only computed when there's a
    # participant to score fit against.
    from ..services import worker_match_scoring_service

    match_by_worker = worker_match_scoring_service.score_candidates(worker_ids, participant_id, org_id)
    for w in results:
        wid = w.get("id") or w.get("user_id") or ""
        match = match_by_worker.get(wid)
        w["match_score"] = match["score"] if match else None
        w["match_reasons"] = match["reasons"] if match else []
        w["excluded"] = bool(match.get("excluded")) if match else False

    order = {"available": 0, "warning": 1, "unavailable": 2}
    results.sort(key=lambda w: (
        1 if w["excluded"] else 0,  # do-not-repeat sorts below even "unavailable" — never hidden, always last
        order.get(w["availability_status"], 3),
        -(w["match_score"] if w["match_score"] is not None else -1),
        0 if w["preferred_availability"] else 1,
        (w.get("full_name") or "").lower(),
    ))
    return results


# ── PUT /shifts/{id}/assign ───────────────────────────────────────────────────

class ShiftAssignBody(BaseModel):
    worker_id: str
    confirm_conflicts: bool = False
    is_shadow_shift: bool = False
    shadow_of_worker_id: Optional[str] = None


@router.put("/shifts/{shift_id}/assign")
async def assign_existing_shift(
    shift_id: str,
    body: ShiftAssignBody,
    current_user: dict = Depends(get_current_user),
):
    """Assign a worker to an existing (unassigned) shift.

    Returns 409 with conflict list if conflicts exist and confirm_conflicts=False.
    Returns 200 with updated shift + any conflicts on success.
    """
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    # Fetch shift
    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    s_dt = _parse_dt(shift.get("scheduled_start"))
    e_dt = _parse_dt(shift.get("scheduled_end") or shift.get("scheduled_start"))
    if not s_dt or not e_dt:
        raise HTTPException(status_code=422, detail="Shift has invalid times")

    # Verify worker exists in org
    worker_resp = (
        supabase.table("users")
        .select("id, full_name, is_active")
        .eq("id", body.worker_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
    )
    if not worker_resp.data:
        raise HTTPException(status_code=404, detail="Worker not found")
    worker = worker_resp.data[0]
    if not worker.get("is_active", True):
        raise HTTPException(status_code=400, detail="Worker is inactive")

    if body.is_shadow_shift:
        if not body.shadow_of_worker_id:
            raise HTTPException(status_code=422, detail="shadow_of_worker_id is required for a shadow shift")
        if body.shadow_of_worker_id == body.worker_id:
            raise HTTPException(status_code=422, detail="A worker can't shadow themselves")
        shadow_resp = (
            supabase.table("users")
            .select("id, is_active")
            .eq("id", body.shadow_of_worker_id)
            .eq("organization_id", org_id)
            .limit(1)
            .execute()
        )
        if not shadow_resp.data:
            raise HTTPException(status_code=404, detail="Shadowed worker not found in your organization")
        if not shadow_resp.data[0].get("is_active"):
            raise HTTPException(status_code=400, detail="Cannot shadow an inactive worker")

    # Same hard gate as shift creation — also covers PUT /reassign, which delegates here.
    await _ensure_worker_can_be_rostered(body.worker_id, org_id, shift.get("shift_type"))

    # Conflict detection
    participant_id = str(shift.get("participant_id") or "")
    conflicts = _detect_worker_conflicts(
        supabase, body.worker_id, org_id, s_dt, e_dt, exclude_shift_id=shift_id,
        is_sleepover=bool(shift.get("is_sleepover")),
    )
    skill_warnings = _check_skill_match(supabase, body.worker_id, participant_id or None)
    hard_conflicts = [c for c in conflicts if c["severity"] == "error"]

    if hard_conflicts and not body.confirm_conflicts:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Worker has scheduling conflicts",
                "conflicts": conflicts,
                "skill_warnings": skill_warnings,
            },
        )

    old_worker_id = shift.get("worker_id")

    # Assign
    try:
        now = datetime.now(timezone.utc).isoformat()
        update_payload = {
            "worker_id": body.worker_id,
            "status": "scheduled",
            "cannot_attend_reason": None,
            "updated_at": now,
            "is_shadow_shift": body.is_shadow_shift,
            "shadow_of_worker_id": body.shadow_of_worker_id if body.is_shadow_shift else None,
        }
        try:
            result = supabase.table("shifts").update(update_payload).eq("id", shift_id).execute()
        except Exception as exc:
            if not _is_missing_schema_error(exc):
                raise
            # Migration 151 not applied yet on this deployment — assign without the
            # shadow-shift fields rather than 500ing every shift assignment.
            update_payload.pop("is_shadow_shift", None)
            update_payload.pop("shadow_of_worker_id", None)
            result = supabase.table("shifts").update(update_payload).eq("id", shift_id).execute()
        updated = (result.data or [None])[0] or {**shift, "worker_id": body.worker_id, "status": "scheduled"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Shift update failed", exc))

    await audit_service.log_action(
        action_type="coordinator.shift.assigned",
        entity_type="shift",
        entity_id=shift_id,
        user_id=get_user_id(current_user),
        organization_id=org_id,
        before_state={
            "worker_id": old_worker_id if old_worker_id != UNASSIGNED_SHIFT_PLACEHOLDER_ID else None,
            "status": shift.get("status"),
        },
        after_state={"worker_id": body.worker_id, "status": "scheduled"},
        details={"scheduled_start": shift.get("scheduled_start"), "participant_id": participant_id or None},
    )

    # Notify new worker
    await _send_worker_notification(
        supabase, body.worker_id, org_id,
        "shift_assigned", shift_id,
        "Shift Assigned",
        f"You've been assigned to a shift on {s_dt.strftime('%d %b %Y at %I:%M %p')}",
    )

    # Notify old worker if reassignment - old_worker_id is the placeholder
    # UUID (not a real user) the first time a shift goes from unassigned to
    # assigned, which is the most common case; sending "you've been removed"
    # to that placeholder isn't just pointless, it fails a foreign-key
    # constraint against users and logs an error on every such assignment.
    if old_worker_id and old_worker_id != body.worker_id and old_worker_id != UNASSIGNED_SHIFT_PLACEHOLDER_ID:
        await _send_worker_notification(
            supabase, old_worker_id, org_id,
            "shift_unassigned", shift_id,
            "Shift Reassigned",
            f"You have been removed from the shift on {s_dt.strftime('%d %b %Y at %I:%M %p')}",
        )

    return {
        "shift_id": shift_id,
        "shift": updated,
        "conflicts": conflicts,
        "skill_warnings": skill_warnings,
        "assigned_at": now,
    }


# ── PUT /shifts/{id}/unassign ─────────────────────────────────────────────────

@router.put("/shifts/{shift_id}/unassign")
async def unassign_existing_shift(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Remove the assigned worker from a shift, returning it to 'unassigned' status."""
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    old_worker_id = shift.get("worker_id")
    if not old_worker_id or old_worker_id == UNASSIGNED_SHIFT_PLACEHOLDER_ID:
        raise HTTPException(status_code=400, detail="Shift has no assigned worker")

    # Block unassignment if shift starts within 2 hours
    s_dt = _parse_dt(shift.get("scheduled_start"))
    warning_msg: str | None = None
    if s_dt:
        mins_until = (s_dt - datetime.now(timezone.utc)).total_seconds() / 60
        if mins_until < 120:
            warning_msg = "Shift starts within 2 hours"

    try:
        now = datetime.now(timezone.utc).isoformat()
        result = (
            supabase.table("shifts")
            .update({"worker_id": None, "status": "unassigned", "cannot_attend_reason": None, "updated_at": now})
            .eq("id", shift_id)
            .execute()
        )
        updated = (result.data or [None])[0] or {**shift, "worker_id": None, "status": "unassigned"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Shift update failed", exc))

    await audit_service.log_action(
        action_type="coordinator.shift.unassigned",
        entity_type="shift",
        entity_id=shift_id,
        user_id=get_user_id(current_user),
        organization_id=org_id,
        before_state={"worker_id": old_worker_id, "status": shift.get("status")},
        after_state={"worker_id": None, "status": "unassigned"},
        details={"scheduled_start": shift.get("scheduled_start"), "started_within_2h": bool(warning_msg)},
    )

    await _send_worker_notification(
        supabase, old_worker_id, org_id,
        "shift_unassigned", shift_id,
        "Shift Unassigned",
        f"You have been removed from the shift on {s_dt.strftime('%d %b %Y at %I:%M %p') if s_dt else 'an upcoming date'}",
    )

    return {"shift_id": shift_id, "shift": updated, "warning": warning_msg}


@router.get("/shifts/{shift_id}/pay-preview")
async def shift_pay_preview(shift_id: str, current_user: dict = Depends(get_current_user)):
    """Dry-run the SCHADS pay-calculation pipeline (schads_engine.py) against
    a shift without writing to pay_transactions - lets a coordinator sanity-
    check what a shift will pay before (or after) it's marked completed.
    Returns an empty component list with a `reason` when the shift can't be
    priced yet (e.g. the worker has no classification set) rather than an
    error, since that's an expected, common state."""
    org_id = _require_org_read(current_user)
    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    from ..services import schads_engine

    result = schads_engine.calculate_shift_pay(shift, dry_run=True)
    return {
        "shift_id": shift_id,
        "components": result["components"],
        "total_cents": result["total_cents"],
        "reason": result["reason"],
        "is_sleepover": bool(shift.get("is_sleepover")),
        "emergency_flagged": bool(shift.get("emergency_flagged")),
        "emergency_note": shift.get("emergency_note"),
    }


_SCHADS_DAY_LABELS: dict[str, str] = {
    "base_pay": "Weekday",
    "penalty_saturday": "Saturday",
    "penalty_sunday": "Sunday",
    "penalty_public_holiday": "Public Holiday",
}


def _schads_day_types(components: list[dict]) -> list[str]:
    """Distinct day-type labels a shift was actually paid under, derived from
    calculate_shift_pay()'s own component breakdown — not re-derived. Only
    the day-classifying component types count; casual_loading, overtime_*,
    sleepover_allowance and minimum_engagement_topup are rate modifiers, not
    day classifications, and are excluded. A shift crossing midnight (or a
    sleepover's active-work segments) can legitimately span more than one."""
    seen: list[str] = []
    for c in components:
        label = _SCHADS_DAY_LABELS.get(c.get("component_type"))
        if label and label not in seen:
            seen.append(label)
    return seen


@router.get("/shifts/pay-estimate")
async def shift_pay_estimate(
    worker_id: str,
    scheduled_start: str,
    scheduled_end: str,
    duty_type: str = "disability_services",
    is_sleepover: bool = False,
    current_user: dict = Depends(get_current_user),
):
    """MD-only live SCHADS pay estimate for a shift that doesn't exist yet —
    lets the shift-creation form project a margin (NDIS billing minus worker
    pay) before the shift is saved. Deliberately separate from
    /shifts/{shift_id}/pay-preview above, which any coordinator can already
    call for a real shift (used by WorkerDetail.tsx) — that endpoint's
    permission level is unchanged; this one is new and MD-gated because
    worker pay rates are commercially sensitive.

    Sleepover shifts can't be estimated here: schads_engine prices those from
    real shift_segments rows, which only exist once the shift itself does —
    reason is returned rather than an error.
    """
    if not is_managing_director(current_user):
        raise HTTPException(status_code=403, detail="Managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organization membership required.")

    from ..services import schads_engine

    synthetic_shift = {
        # calculate_shift_pay requires a truthy id (used only to tag the
        # returned, never-persisted components on dry_run) — this value is
        # never written anywhere.
        "id": "preview",
        "worker_id": worker_id,
        "organization_id": org_id,
        "scheduled_start": scheduled_start,
        "scheduled_end": scheduled_end,
        "duty_type": duty_type,
        "is_sleepover": is_sleepover,
    }
    result = schads_engine.calculate_shift_pay(synthetic_shift, dry_run=True)
    return {
        "pay_cents": result["total_cents"],
        "reason": result["reason"],
        "day_types": _schads_day_types(result["components"]),
    }


@router.get("/shifts/{shift_id}/margin")
async def shift_margin(
    shift_id: str,
    price_item_code: str,
    current_user: dict = Depends(get_current_user),
):
    """MD-only: NDIS billed amount vs SCHADS worker pay for a real shift,
    given whichever price item the coordinator currently has selected in the
    verification screen. Same billed-amount math as verify_shift() (flat fee
    for unit "E", hours * rate otherwise) so the preview matches what
    verifying would actually charge. Nothing is written — this only reads."""
    if not is_managing_director(current_user):
        raise HTTPException(status_code=403, detail="Managing director access required.")
    org_id = get_user_organization_id(current_user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organization membership required.")

    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    from ..services import ndis_pricing_service, schads_engine
    from ..services.shift_verification_service import billable_minutes

    completion_date = (shift.get("clocked_out_at") or shift.get("scheduled_end") or "")[:10]
    # location_type intentionally omitted (defaults to "national") — this org
    # has no remote/very-remote participants; revisit if that ever changes.
    price = await ndis_pricing_service.resolve_price(price_item_code, org_id, as_of_date=completion_date or None)
    billed_cents = None
    if price:
        rate = float(price.get("effective_price") or 0)
        if str(price.get("unit") or "").upper() == "E":
            billed_cents = round(rate * 100)
        else:
            # Same minutes verify_shift() bills: worked, capped at scheduled.
            minutes = billable_minutes(shift)["billable_minutes"]
            if minutes:
                billed_cents = round((minutes / 60) * rate * 100)

    pay_result = schads_engine.calculate_shift_pay(shift, dry_run=True)
    pay_cents = pay_result["total_cents"]

    return {
        "shift_id": shift_id,
        "billed_cents": billed_cents,
        "billed_day_type": price.get("day_type") if price else None,
        "pay_cents": pay_cents,
        "pay_day_types": _schads_day_types(pay_result["components"]),
        "margin_cents": billed_cents - pay_cents if billed_cents is not None else None,
        "pay_reason": pay_result["reason"],
    }


@router.get("/pay-ledger/{worker_id}")
async def worker_pay_ledger(
    worker_id: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
    current_user: dict = Depends(get_current_user),
):
    """Paginated pay_transactions for a worker - the data behind a future pay
    ledger screen (not built this phase - see the SCHADS Phase 1 plan)."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()

    query = (
        supabase.table("pay_transactions")
        .select("id, shift_id, component_type, amount_cents, rate_used, hours_applied, calculation_run_id, created_at")
        .eq("organization_id", org_id)
        .eq("worker_id", worker_id)
        .order("created_at", desc=True)
        .range(offset, offset + limit - 1)
    )
    if start_date:
        query = query.gte("created_at", start_date)
    if end_date:
        query = query.lte("created_at", end_date)

    result = query.execute()
    rows = result.data or []
    return {
        "worker_id": worker_id,
        "transactions": rows,
        "total_cents": sum(r.get("amount_cents", 0) for r in rows),
    }


def _derive_sleepover_segments(
    supabase, shift_id: str, scheduled_start: datetime, sleepover_start: datetime,
    sleepover_end: datetime, scheduled_end: datetime,
) -> None:
    """(Re)builds the pre-work / sleepover-block / post-work shift_segments
    rows from a single sleepover window - the coordinator only picks the
    sleepover start/end, the three segments are derived, not entered by
    hand. Replaces any existing non-call_out segments for this shift so
    re-marking a sleepover with a different window doesn't leave stale rows."""
    supabase.table("shift_segments").delete().eq("shift_id", shift_id).neq("segment_type", "call_out").execute()

    rows = []
    if sleepover_start > scheduled_start:
        rows.append({"shift_id": shift_id, "segment_type": "active_work", "segment_start": scheduled_start.isoformat(), "segment_end": sleepover_start.isoformat()})
    rows.append({"shift_id": shift_id, "segment_type": "sleepover_block", "segment_start": sleepover_start.isoformat(), "segment_end": sleepover_end.isoformat()})
    if scheduled_end > sleepover_end:
        rows.append({"shift_id": shift_id, "segment_type": "active_work", "segment_start": sleepover_end.isoformat(), "segment_end": scheduled_end.isoformat()})

    if rows:
        supabase.table("shift_segments").insert(rows).execute()


class MarkSleepoverBody(BaseModel):
    sleepover_start: str
    sleepover_end: str


@router.patch("/shifts/{shift_id}/sleepover")
async def mark_shift_sleepover(shift_id: str, body: MarkSleepoverBody, current_user: dict = Depends(get_current_user)):
    """Flags a shift as a sleepover and derives its pre-work/sleepover-block/
    post-work segments from the sleepover window, per the verified Fair Work
    Full Bench decision [2025] FWCFB 292 (effective 1 June 2026) - see
    schads_engine.py's sleepover pricing path."""
    org_id = _require_coordinator(current_user)
    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    try:
        sleepover_start = parse_shift_datetime(body.sleepover_start)
        sleepover_end = parse_shift_datetime(body.sleepover_end)
        scheduled_start = parse_shift_datetime(shift["scheduled_start"])
        scheduled_end = parse_shift_datetime(shift["scheduled_end"])
    except (ValueError, KeyError) as exc:
        raise HTTPException(status_code=422, detail=f"Invalid datetime: {exc}")

    if not (scheduled_start <= sleepover_start < sleepover_end <= scheduled_end):
        raise HTTPException(status_code=422, detail="Sleepover window must fall within the shift's scheduled start/end.")

    supabase = get_supabase_admin()
    _derive_sleepover_segments(supabase, shift_id, scheduled_start, sleepover_start, sleepover_end, scheduled_end)
    result = supabase.table("shifts").update({"is_sleepover": True, "updated_at": datetime.now(timezone.utc).isoformat()}).eq("id", shift_id).execute()
    updated = (result.data or [None])[0] or {**shift, "is_sleepover": True}
    return {"shift_id": shift_id, "shift": updated}


class LogCallOutBody(BaseModel):
    start: str
    end: str
    note: Optional[str] = None


@router.post("/shifts/{shift_id}/call-out")
async def log_shift_call_out(shift_id: str, body: LogCallOutBody, current_user: dict = Depends(get_current_user)):
    """Logs one call-out (active work performed during a sleepover) - paid
    at overtime rates per FWCFB 292, priced the next time this shift's pay
    is (re)calculated."""
    org_id = _require_coordinator(current_user)
    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")
    if not shift.get("is_sleepover"):
        raise HTTPException(status_code=400, detail="Shift is not marked as a sleepover.")

    try:
        start = parse_shift_datetime(body.start)
        end = parse_shift_datetime(body.end)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid datetime: {exc}")
    if end <= start:
        raise HTTPException(status_code=422, detail="end must be after start.")

    supabase = get_supabase_admin()
    result = supabase.table("shift_segments").insert({
        "shift_id": shift_id, "segment_type": "call_out",
        "segment_start": start.isoformat(), "segment_end": end.isoformat(),
        "note": body.note,
    }).execute()
    return {"shift_id": shift_id, "segment": (result.data or [None])[0]}


# ── POST /shifts/{id}/offer ───────────────────────────────────────────────────

class SendShiftOfferBody(BaseModel):
    worker_id: str
    candidate_queue: list[str] = []


@router.post("/shifts/{shift_id}/offer")
async def send_shift_offer(
    shift_id: str,
    body: SendShiftOfferBody,
    current_user: dict = Depends(get_current_user),
):
    """Send a ranked shift offer instead of assigning directly — the worker
    must accept before the shift is assigned. `candidate_queue` is the rest
    of the ranked suggestion list (already computed client-side via
    get_available_workers), tried in order on decline or timeout."""
    org_id = _require_scheduler(current_user)
    try:
        offer = await shift_offer_service.send_offer(
            shift_id=shift_id,
            worker_id=body.worker_id,
            candidate_queue=body.candidate_queue,
            offered_by=get_user_id(current_user),
            org_id=org_id,
        )
    except shift_offer_service.ShiftOfferError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"shift_id": shift_id, "offer": offer}


# ── PUT /shifts/{id}/reassign ─────────────────────────────────────────────────

class ReassignShiftBody(BaseModel):
    new_worker_id: str
    confirm_conflicts: bool = False


@router.put("/shifts/{shift_id}/reassign")
async def reassign_shift(
    shift_id: str,
    body: ReassignShiftBody,
    current_user: dict = Depends(get_current_user),
):
    """Reassign a shift to a different worker. Same conflict checks as assign."""
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    # Reuse the assign endpoint logic. Built from the real ShiftAssignBody
    # (not an ad-hoc stand-in) so it always carries every field
    # assign_existing_shift reads — a hand-rolled subset here previously
    # missed is_shadow_shift/shadow_of_worker_id and 500'd on every call.
    return await assign_existing_shift(
        shift_id,
        ShiftAssignBody(worker_id=body.new_worker_id, confirm_conflicts=body.confirm_conflicts),
        current_user,
    )


# ── POST /shifts/bulk ─────────────────────────────────────────────────────────

class BulkShiftBody(BaseModel):
    participant_id: str
    days_of_week: list[int]           # 0=Mon … 6=Sun (Python weekday())
    start_time: str                   # "HH:MM" local time
    end_time: str                     # "HH:MM"
    start_date: str                   # "YYYY-MM-DD" first week start
    weeks: int = 4
    shift_type: str = "standard_support"
    worker_id: Optional[str] = None   # auto-assign if provided
    confirm_conflicts: bool = False
    # Applied to every occurrence generated by this bulk request — see
    # AssignShiftBody.expected_price_item_code.
    expected_price_item_code: Optional[str] = None
    # Linked to every occurrence, alongside the care-plan template tasks.
    selected_task_ids: Optional[list[str]] = None
    service_agreement_support_id: Optional[str] = None


@router.post("/shifts/bulk")
async def bulk_create_shifts(
    body: BulkShiftBody,
    current_user: dict = Depends(get_current_user),
):
    """Create recurring shifts (e.g. every Mon/Wed/Fri for 4 weeks).

    Returns a summary with created shifts and per-shift conflict info.
    """
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    if not body.days_of_week:
        raise HTTPException(status_code=422, detail="days_of_week must not be empty")
    if body.weeks < 1 or body.weeks > 26:
        raise HTTPException(status_code=422, detail="weeks must be between 1 and 26")

    # Resolve participant
    p_resp = (
        supabase.table("participants")
        .select("id, full_name, address")
        .eq("id", body.participant_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
    )
    if not p_resp.data:
        raise HTTPException(status_code=404, detail="Participant not found")
    participant = p_resp.data[0]

    try:
        first_day = date.fromisoformat(body.start_date)
        sh, sm = (int(x) for x in body.start_time.split(":"))
        eh, em = (int(x) for x in body.end_time.split(":"))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"Invalid date/time format: {exc}")

    if body.worker_id:
        await _ensure_worker_can_be_rostered(body.worker_id, org_id, body.shift_type)

    created: list[dict] = []
    skipped: list[dict] = []
    conflicts_summary: list[dict] = []
    # The coordinator types wall-clock times for the participant's office.
    bulk_tz = participant_timezone(body.participant_id, organization_id=org_id)
    agreement_fields: dict[str, Any] = {}
    if body.service_agreement_support_id:
        line = agreement_support_service.resolve_line_for_shift(
            supabase, line_id=body.service_agreement_support_id,
            participant_id=body.participant_id, org_id=org_id,
        )
        agreement_fields["service_agreement_support_id"] = str(line["id"])
        if not body.expected_price_item_code:
            agreement_fields["expected_price_item_code"] = line["support_item_code"]
    care_coordinator_id = _resolve_care_coordinator_id(supabase, body.participant_id, org_id)
    # Strict organisations: occurrences no signed agreement covers are skipped.
    agreement_gate = agreement_support_service.rostering_gate(body.participant_id, org_id)

    for week in range(body.weeks):
        for dow in sorted(set(body.days_of_week)):
            # Calculate the actual date for this occurrence
            days_ahead = (dow - first_day.weekday()) % 7
            shift_date = first_day + timedelta(days=week * 7 + days_ahead)
            shift_start_dt = datetime(
                shift_date.year, shift_date.month, shift_date.day, sh, sm,
                tzinfo=bulk_tz,
            ).astimezone(timezone.utc)
            shift_end_dt = datetime(
                shift_date.year, shift_date.month, shift_date.day, eh, em,
                tzinfo=bulk_tz,
            ).astimezone(timezone.utc)
            if shift_end_dt <= shift_start_dt:
                shift_end_dt += timedelta(days=1)

            if agreement_gate is not None and not agreement_support_service.covers_any(agreement_gate, shift_date):
                skipped.append({
                    "date": shift_date.isoformat(),
                    "reason": "No signed service agreement covers this day",
                    "conflicts": [],
                })
                continue

            conflicts: list[dict] = []
            if body.worker_id:
                conflicts = _detect_worker_conflicts(
                    supabase, body.worker_id, org_id, shift_start_dt, shift_end_dt, tz=bulk_tz
                )
                hard = any(c["severity"] == "error" for c in conflicts)
                if hard and not body.confirm_conflicts:
                    skipped.append({
                        "date": shift_date.isoformat(),
                        "reason": "Worker has conflicts",
                        "conflicts": conflicts,
                    })
                    continue

            shift_id = str(uuid.uuid4())
            now_iso = datetime.now(timezone.utc).isoformat()
            payload: dict[str, Any] = {
                "id": shift_id,
                "organization_id": org_id,
                "participant_id": body.participant_id,
                "participant_name": participant.get("full_name"),
                "participant_address": participant.get("address"),
                "shift_type": _normalize_shift_type(body.shift_type),
                "scheduled_start": shift_start_dt.isoformat(),
                "scheduled_end": shift_end_dt.isoformat(),
                "duration_minutes": int((shift_end_dt - shift_start_dt).total_seconds() / 60),
                "status": "scheduled" if body.worker_id else "unassigned",
                "created_by": get_user_id(current_user),
                "created_at": now_iso,
                "updated_at": now_iso,
                "care_coordinator_id": care_coordinator_id,
                "expected_price_item_code": body.expected_price_item_code,
            }
            if body.worker_id:
                payload["worker_id"] = body.worker_id
            payload.update(agreement_fields)

            try:
                result = _insert_shift_with_legacy_fallback(supabase, payload)
                inserted = (result.data or [None])[0] or payload
                created.append(inserted)
                # One at a time, so one-off/daily/weekly templates see the
                # occurrences already created in this batch.
                shift_task_service.attach_tasks_to_new_shift(
                    supabase, shift={**payload, **inserted}, org_id=org_id,
                    selected_task_ids=body.selected_task_ids,
                )
                conflicts_summary.append({
                    "shift_id": shift_id,
                    "date": shift_date.isoformat(),
                    "conflicts": conflicts,
                })
                if body.worker_id and conflicts:
                    pass  # Conflicts exist but were confirmed
            except Exception as exc:
                skipped.append({
                    "date": shift_date.isoformat(),
                    "reason": f"Insert failed: {exc}",
                    "conflicts": [],
                })

    agreement_warnings: list[str] = []
    if agreement_fields and created:
        # Checked once the whole series exists, so the hours count every
        # occurrence up to the agreement end.
        try:
            lines = agreement_support_service.list_participant_supports(body.participant_id, org_id)
            match = next((l for l in lines if str(l["id"]) == agreement_fields["service_agreement_support_id"]), None)
            if match:
                days = [
                    _parse_dt(c.get("scheduled_start")).astimezone(bulk_tz).date().isoformat()
                    for c in created if _parse_dt(c.get("scheduled_start"))
                ]
                outside = [
                    d for d in days
                    if (match.get("start_date") and d < str(match["start_date"])[:10])
                    or (match.get("end_date") and d > str(match["end_date"])[:10])
                ]
                if outside:
                    agreement_warnings.append(f"{len(outside)} of these shifts fall outside the agreement dates.")
                if match.get("agreement_status") == "pending_signature":
                    agreement_warnings.append("This agreement hasn't been signed yet.")
                if match.get("left_hours") is not None and match["left_hours"] < 0:
                    agreement_warnings.append(
                        f"With every booking up to the agreement end, this support is "
                        f"{abs(match['left_hours']):g}h over the {match['hours_allocated']:g}h agreed."
                    )
        except Exception as exc:
            logger.warning("Agreement warnings for bulk shifts failed: %s", exc)

    if body.worker_id and created:
        await _send_worker_notification(
            supabase, body.worker_id, org_id,
            "shift_assigned", None,
            "Recurring Shifts Assigned",
            f"{len(created)} new shifts assigned to you. Check your schedule.",
        )

    return {
        "created_count": len(created),
        "skipped_count": len(skipped),
        "total_requested": body.weeks * len(body.days_of_week),
        "shifts": created,
        "skipped": skipped,
        "conflicts_summary": conflicts_summary,
        "agreement_warnings": agreement_warnings,
    }


# ── POST /shifts (unassigned) — allow creating without worker ─────────────────
# (Existing POST /shifts endpoint updated to make worker_id optional via
#  the existing AssignShiftBody.worker_id — handled below via a separate route)

class CreateUnassignedShiftBody(BaseModel):
    participant_id: str
    scheduled_start: str
    scheduled_end: Optional[str] = None
    duration_minutes: Optional[int] = None
    shift_type: str = "standard_support"
    duty_type: Optional[str] = None  # SCHADS duty type — 'disability_services' | 'general_sacs'
    expected_price_item_code: Optional[str] = None
    # The create-shift form sends these for unassigned shifts too; they were
    # silently dropped, so a shift filled later had no tasks or sleepover.
    selected_task_ids: Optional[list[str]] = None
    is_sleepover: bool = False
    sleepover_start: Optional[str] = None
    sleepover_end: Optional[str] = None
    service_agreement_support_id: Optional[str] = None


@router.post("/shifts/unassigned")
async def create_unassigned_shift(
    body: CreateUnassignedShiftBody,
    current_user: dict = Depends(get_current_user),
):
    """Create a shift without an assigned worker (status = 'unassigned')."""
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()

    p_resp = (
        supabase.table("participants")
        .select("id, full_name, address")
        .eq("id", body.participant_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
    )
    if not p_resp.data:
        raise HTTPException(status_code=404, detail="Participant not found")
    participant = p_resp.data[0]

    await _ensure_participant_active_plan(body.participant_id)

    try:
        s_dt = parse_shift_datetime(body.scheduled_start)
        e_dt = (
            parse_shift_datetime(body.scheduled_end)
            if body.scheduled_end
            else s_dt + timedelta(hours=4)
        )
        duration = body.duration_minutes or int((e_dt - s_dt).total_seconds() / 60)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid datetime: {exc}")

    shift_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()
    payload = {
        "id": shift_id,
        "organization_id": org_id,
        "participant_id": body.participant_id,
        "participant_name": participant.get("full_name"),
        "participant_address": participant.get("address"),
        "worker_id": UNASSIGNED_SHIFT_PLACEHOLDER_ID,
        "shift_type": _normalize_shift_type(body.shift_type),
        "duty_type": body.duty_type or "disability_services",
        "scheduled_start": s_dt.isoformat(),
        "scheduled_end": e_dt.isoformat(),
        "duration_minutes": duration,
        "status": "unassigned",
        "created_by": get_user_id(current_user),
        "created_at": now_iso,
        "updated_at": now_iso,
        "care_coordinator_id": _resolve_care_coordinator_id(supabase, body.participant_id, org_id),
        "expected_price_item_code": body.expected_price_item_code,
        "is_sleepover": bool(body.is_sleepover and body.sleepover_start and body.sleepover_end),
    }
    agreement_fields, agreement_warnings = _agreement_line_for_new_shift(
        supabase, line_id=body.service_agreement_support_id, participant_id=body.participant_id,
        org_id=org_id, start=s_dt, end=e_dt, expected_code=body.expected_price_item_code,
    )
    payload.update(agreement_fields)
    result = _insert_shift_with_legacy_fallback(supabase, payload)
    shift = (result.data or [None])[0] or payload

    if payload["is_sleepover"]:
        try:
            _derive_sleepover_segments(
                supabase, shift_id, s_dt,
                parse_shift_datetime(body.sleepover_start), parse_shift_datetime(body.sleepover_end),
                e_dt,
            )
        except Exception as exc:
            logger.warning("Failed to derive sleepover segments for shift %s: %s", shift_id, exc)

    task_result = shift_task_service.attach_tasks_to_new_shift(
        supabase, shift={**payload, **shift}, org_id=org_id, selected_task_ids=body.selected_task_ids,
    )
    # Mark as unassigned in response for UI purposes
    if shift:
        shift["is_unassigned"] = True
    return {
        "shift_id": shift_id,
        "shift": shift,
        "tasks_linked": len(task_result["generated"]) + len(task_result["selected"]),
        "agreement_warnings": agreement_warnings,
        **({"warning": task_result["warning"]} if task_result["warning"] else {}),
    }


@router.get("/shifts/overdue-unassigned")
async def get_overdue_unassigned_shifts(current_user: dict = Depends(get_current_user)):
    """Unassigned shifts whose scheduled_start has already passed.

    The roster board's shift list is week/month-range-scoped (coordinator-
    rostering.tsx) - once a coordinator navigates away from the week an
    unassigned shift was in, it silently disappears from view with no
    escalation, notification, or KPI anywhere (confirmed gap, Aug 2026). This
    is a standalone, always-current list independent of whatever range the
    roster board happens to be showing, so a coordinator/MD can see these
    regardless of where they've navigated to.

    A shift only stays in this list for so long: unassigned_shift_expiry_service
    auto-cancels anything still sitting here 24h after its scheduled_start (see
    that module's docstring), so this list also doubles as the warning window
    before that safety net kicks in.
    """
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()
    now_iso = datetime.now(timezone.utc).isoformat()

    try:
        resp = (
            supabase.table("shifts")
            # shift_type is deliberately not selected here - it's absent on
            # this deployment's shifts table (see _insert_shift_with_legacy_
            # fallback, which already strips it on insert for the same
            # reason), and selecting it made this query 500 on every call,
            # silently swallowed below into an always-empty list - the
            # overdue-unassigned banner never showed anything as a result.
            .select("id, participant_id, participant_name, scheduled_start, scheduled_end, worker_id, status")
            .eq("organization_id", org_id)
            .lt("scheduled_start", now_iso)
            .not_.in_("status", ["cancelled", "completed"])
            .order("scheduled_start")
            .limit(200)
            .execute()
        )
        rows = resp.data or []
    except Exception as exc:
        logger.warning("get_overdue_unassigned_shifts query failed: %s", exc)
        rows = []

    return [r for r in rows if not r.get("worker_id") or r["worker_id"] == UNASSIGNED_SHIFT_PLACEHOLDER_ID]


# ── Worker notifications ──────────────────────────────────────────────────────

@router.get("/workers/{worker_id}/notifications")
async def get_worker_notifications(
    worker_id: str,
    unread_only: bool = Query(default=False),
    limit: int = Query(default=50, le=200),
    current_user: dict = Depends(get_current_user),
):
    """Get in-app notifications for a worker."""
    _require_coordinator(current_user)
    supabase = get_supabase_admin()
    try:
        q = (
            supabase.table("worker_notifications")
            .select("*")
            .eq("user_id", worker_id)
            .order("created_at", desc=True)
            .limit(limit)
        )
        if unread_only:
            q = q.is_("read_at", "null")
        resp = q.execute()
        return resp.data or []
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Notification fetch failed", exc))


@router.post("/workers/{worker_id}/notifications/read")
async def mark_notifications_read(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Mark all notifications as read for a worker."""
    _require_coordinator(current_user)
    supabase = get_supabase_admin()
    try:
        now = datetime.now(timezone.utc).isoformat()
        supabase.table("worker_notifications").update({"read_at": now}).eq("user_id", worker_id).is_("read_at", "null").execute()
        return {"ok": True}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Mark read failed", exc))


# ── Worker availability ───────────────────────────────────────────────────────

class WorkerAvailabilityBody(BaseModel):
    available_days: list[int] = [1, 2, 3, 4, 5]
    day_start_time: str = "08:00"
    day_end_time: str = "18:00"
    max_hours_per_week: int = 40
    blackout_dates: Optional[list[dict]] = None  # [{start_date, end_date, reason}]


_DEFAULT_AVAILABILITY = {
    "available_days": [1, 2, 3, 4, 5],
    "day_start_time": "08:00",
    "day_end_time": "18:00",
    "max_hours_per_week": 40,
}
# Ids per PostgREST in_() filter, to keep the request URL a sensible length.
_IN_CHUNK = 150


def _org_staff_ids(org_id: str) -> set[str]:
    """Everyone on the organisation's staff: its organisation_members rows
    (not participant-portal logins) and users whose organisation it is."""
    supabase = get_supabase_admin()
    ids: set[str] = set()
    try:
        for row in (
            supabase.table("organization_members").select("user_id, role").eq("organization_id", org_id).execute().data
            or []
        ):
            if isinstance(row, dict) and row.get("user_id") and str(row.get("role") or "") not in PARTICIPANT_ROLES:
                ids.add(str(row["user_id"]))
    except Exception:
        logger.warning("organization_members lookup failed for org %s", org_id, exc_info=True)
    try:
        for row in (
            supabase.table("users").select("id, role").eq("organization_id", org_id).execute().data or []
        ):
            if isinstance(row, dict) and row.get("id") and str(row.get("role") or "") not in PARTICIPANT_ROLES:
                ids.add(str(row["id"]))
    except Exception:
        logger.warning("users lookup failed for org %s", org_id, exc_info=True)
    return ids


def _require_worker_in_org(worker_id: str, org_id: str) -> None:
    """A coordinator can only read or change availability for their own
    organisation's staff. 404 rather than 403, so other organisations'
    worker ids can't be probed."""
    supabase = get_supabase_admin()
    try:
        member = (
            supabase.table("organization_members").select("user_id")
            .eq("organization_id", org_id).eq("user_id", worker_id).limit(1).execute().data
        )
        if member:
            return
    except Exception:
        pass
    try:
        user = supabase.table("users").select("id").eq("id", worker_id).eq("organization_id", org_id).limit(1).execute().data
    except Exception:
        user = None
    if not user:
        raise HTTPException(status_code=404, detail="Worker not found.")


@router.get("/workers/availability")
async def get_team_availability(current_user: dict = Depends(get_current_user)):
    """Availability and blackout dates for the whole staff in one go, for the
    roster, instead of one request per worker (slow with 50 to 100+ staff).
    Workers with nothing saved get the same defaults as the single lookup."""
    org_id = _require_scheduler(current_user)
    supabase = get_supabase_admin()
    ids = sorted(_org_staff_ids(org_id))
    availability: dict[str, dict] = {}
    blackouts: dict[str, list[dict]] = {}
    try:
        for start in range(0, len(ids), _IN_CHUNK):
            chunk = ids[start:start + _IN_CHUNK]
            for row in supabase.table("worker_availability").select("*").in_("user_id", chunk).execute().data or []:
                availability[str(row.get("user_id"))] = row
            for row in (
                supabase.table("worker_blackout_dates").select("id, user_id, start_date, end_date, reason")
                .in_("user_id", chunk).order("start_date").execute().data
                or []
            ):
                uid = str(row.pop("user_id", "") or "")
                blackouts.setdefault(uid, []).append(row)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Availability fetch failed", exc))
    return {
        "workers": {
            uid: {
                "availability": availability.get(uid) or {"user_id": uid, **_DEFAULT_AVAILABILITY},
                "blackout_dates": blackouts.get(uid, []),
            }
            for uid in ids
        }
    }


@router.get("/workers/{worker_id}/availability")
async def get_worker_availability(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Get availability settings and blackout dates for a worker."""
    org_id = _require_scheduler(current_user)
    _require_worker_in_org(worker_id, org_id)
    supabase = get_supabase_admin()
    try:
        avail = (
            supabase.table("worker_availability")
            .select("*")
            .eq("user_id", worker_id)
            .limit(1)
            .execute()
        )
        blackouts = (
            supabase.table("worker_blackout_dates")
            .select("id, start_date, end_date, reason")
            .eq("user_id", worker_id)
            .order("start_date")
            .execute()
        )
        default_avail = {"user_id": worker_id, **_DEFAULT_AVAILABILITY}
        return {
            "availability": (avail.data or [default_avail])[0],
            "blackout_dates": blackouts.data or [],
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Availability fetch failed", exc))


@router.put("/workers/{worker_id}/availability")
async def update_worker_availability(
    worker_id: str,
    body: WorkerAvailabilityBody,
    current_user: dict = Depends(get_current_user),
):
    """Upsert availability settings for a worker."""
    org_id = _require_org_read(current_user)
    _require_worker_in_org(worker_id, org_id)
    supabase = get_supabase_admin()
    try:
        now = datetime.now(timezone.utc).isoformat()
        payload = {
            "user_id": worker_id,
            "organization_id": org_id,
            "available_days": body.available_days,
            "day_start_time": body.day_start_time,
            "day_end_time": body.day_end_time,
            "max_hours_per_week": body.max_hours_per_week,
            "updated_at": now,
        }
        supabase.table("worker_availability").upsert(payload, on_conflict="user_id").execute()

        if body.blackout_dates is not None:
            # Replace blackouts
            supabase.table("worker_blackout_dates").delete().eq("user_id", worker_id).execute()
            for bd in body.blackout_dates:
                if bd.get("start_date") and bd.get("end_date"):
                    supabase.table("worker_blackout_dates").insert({
                        "user_id": worker_id,
                        "organization_id": org_id,
                        "start_date": bd["start_date"],
                        "end_date": bd["end_date"],
                        "reason": bd.get("reason"),
                    }).execute()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Availability update failed", exc))
    # Shifts still rostered to them on a day of their leave, so the coordinator
    # can cover them straight away rather than find out on the day.
    from ..services import leave_cover_service

    return {"ok": True, "leave_clashes": leave_cover_service.count_for_worker(supabase, org_id, worker_id)}


# ── Worker skills ─────────────────────────────────────────────────────────────

@router.get("/workers/{worker_id}/skills")
async def get_worker_skills(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Get certified skills for a worker."""
    _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        resp = (
            supabase.table("worker_skills")
            .select("id, skill, is_certified, certified_at, expires_at")
            .eq("user_id", worker_id)
            .order("skill")
            .execute()
        )
        return resp.data or []
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Skills fetch failed", exc))


class WorkerSkillBody(BaseModel):
    skill: str
    is_certified: bool = True
    certified_at: Optional[str] = None
    expires_at: Optional[str] = None


@router.post("/workers/{worker_id}/skills")
async def add_worker_skill(
    worker_id: str,
    body: WorkerSkillBody,
    current_user: dict = Depends(get_current_user),
):
    """Add or update a certified skill for a worker."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        payload: dict[str, Any] = {
            "user_id": worker_id,
            "organization_id": org_id,
            "skill": body.skill.strip(),
            "is_certified": body.is_certified,
        }
        if body.certified_at:
            payload["certified_at"] = body.certified_at
        if body.expires_at:
            payload["expires_at"] = body.expires_at
        resp = (
            supabase.table("worker_skills")
            .upsert(payload, on_conflict="user_id,skill")
            .execute()
        )
        return (resp.data or [payload])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Skill add failed", exc))


@router.delete("/workers/{worker_id}/skills/{skill}")
async def remove_worker_skill(
    worker_id: str,
    skill: str,
    current_user: dict = Depends(get_current_user),
):
    """Remove a skill from a worker."""
    _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        supabase.table("worker_skills").delete().eq("user_id", worker_id).eq("skill", skill).execute()
        return {"ok": True}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Skill delete failed", exc))


# ── Worker shift history & performance (read-only, coordinator/MD) ────────────
# Reuses the exact same worker_id/organization_id-scoped service functions the
# support worker's own self-service endpoints call (backend/app/api/worker_performance.py)
# rather than re-deriving the shift/compliance logic — this is a second, org-facing
# door onto the same data, not a new source of truth.

@router.get("/workers/{worker_id}/shift-history")
async def coordinator_worker_shift_history(
    worker_id: str,
    participant_id: list[str] | None = Query(default=None),
    date_from: Optional[date] = Query(default=None),
    date_to: Optional[date] = Query(default=None),
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_shift_history_service

    return worker_shift_history_service.list_completed_shifts(
        worker_id, org_id,
        participant_ids=participant_id, date_from=date_from, date_to=date_to,
    )


@router.get("/workers/{worker_id}/shift-history/{shift_id}")
async def coordinator_worker_shift_history_detail(
    worker_id: str,
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Full per-shift breakdown (tasks, flagged items, notes, evidence,
    signature) - the coordinator/MD-facing counterpart to the worker's own
    GET /worker/shift-history/{shift_id}, same underlying service call."""
    org_id = _require_org_read(current_user)
    from ..services import worker_shift_history_service

    detail = worker_shift_history_service.get_shift_history_detail(shift_id, worker_id, org_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Shift not found.")
    return detail


@router.get("/workers/{worker_id}/shift-history/{shift_id}/timeline")
async def worker_shift_event_timeline(
    worker_id: str,
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Chronological event log for a shift (clock-in through clock-out) -
    audit-trail view, see get_shift_event_timeline's docstring for exactly
    what's covered."""
    org_id = _require_org_read(current_user)
    from ..services import worker_shift_history_service

    timeline = worker_shift_history_service.get_shift_event_timeline(shift_id, worker_id, org_id)
    if timeline is None:
        raise HTTPException(status_code=404, detail="Shift not found.")
    return timeline


@router.get("/workers/{worker_id}/performance-dashboard")
async def coordinator_worker_performance_dashboard(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_performance_dashboard_service

    return worker_performance_dashboard_service.get_performance_dashboard(worker_id, org_id)


# ── Participant required skills ───────────────────────────────────────────────

@router.get("/participants/{participant_id}/required-skills")
async def get_participant_required_skills(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Get required skills for a participant."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    try:
        resp = (
            supabase.table("participant_required_skills")
            .select("id, skill, is_mandatory")
            .eq("participant_id", participant_id)
            .eq("organization_id", org_id)
            .order("skill")
            .execute()
        )
        return resp.data or []
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Required skills fetch failed", exc))


class RequiredSkillBody(BaseModel):
    skill: str
    is_mandatory: bool = True


@router.post("/participants/{participant_id}/required-skills")
async def add_participant_required_skill(
    participant_id: str,
    body: RequiredSkillBody,
    current_user: dict = Depends(get_current_user),
):
    """Add a required skill to a participant."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    try:
        payload = {
            "participant_id": participant_id,
            "organization_id": org_id,
            "skill": body.skill.strip(),
            "is_mandatory": body.is_mandatory,
        }
        resp = (
            supabase.table("participant_required_skills")
            .upsert(payload, on_conflict="participant_id,skill")
            .execute()
        )
        return (resp.data or [payload])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Required skill add failed", exc))


# ══════════════════════════════════════════════════════════════════════════════
# Worker-Participant Matching Enhancement, Phase 1 (Foundation) — Aug 2026
#
# Structured tag taxonomy (interests, lived experience, communication style,
# ...) and its assignment to participants/workers. No scoring here - this is
# the data foundation the Phase 2 ranking service will read from.
#
# Tag taxonomy management (categories/tags themselves) is gated on
# has_org_wide_access rather than the usual _require_coordinator-only-mutation
# convention used elsewhere in this file: this is deliberately MD-or-coordinator,
# same as the design spec's stated access model, because curating an org's
# shared tag list is an org-level admin concern the MD should be able to shape
# directly, not a routine day-to-day coordinator action.
# ══════════════════════════════════════════════════════════════════════════════

@router.get("/tags")
async def list_tags(current_user: dict = Depends(get_current_user)):
    """Full tag taxonomy (categories + nested tags) for this org."""
    org_id = _require_org_read(current_user)
    from ..services import tag_service

    return tag_service.list_tag_catalog(org_id)


class TagCategoryBody(BaseModel):
    name: str
    # Phase 2 (ranking): which scoring component this category feeds, if any.
    # None (the default) means "descriptive only" - doesn't affect the match
    # score. See migration 145's comment for why this is explicit rather than
    # matched on the free-text name.
    matching_role: Optional[str] = None


@router.post("/tag-categories", status_code=201)
async def create_tag_category(body: TagCategoryBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    if not body.name.strip():
        raise HTTPException(status_code=422, detail="Category name is required.")
    if body.matching_role and body.matching_role not in ("interests", "lived_experience"):
        raise HTTPException(status_code=422, detail="matching_role must be 'interests', 'lived_experience', or omitted.")
    from ..services import tag_service

    return tag_service.create_tag_category(org_id, body.name, body.matching_role)


class TagActiveBody(BaseModel):
    is_active: bool


@router.patch("/tag-categories/{category_id}")
async def update_tag_category_active(category_id: str, body: TagActiveBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services import tag_service

    tag_service.set_tag_category_active(org_id, category_id, body.is_active)
    return {"ok": True}


class TagCategoryRoleBody(BaseModel):
    matching_role: Optional[str] = None


@router.patch("/tag-categories/{category_id}/matching-role")
async def update_tag_category_role(category_id: str, body: TagCategoryRoleBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    if body.matching_role and body.matching_role not in ("interests", "lived_experience"):
        raise HTTPException(status_code=422, detail="matching_role must be 'interests', 'lived_experience', or omitted.")
    from ..services import tag_service

    tag_service.set_tag_category_matching_role(org_id, category_id, body.matching_role)
    return {"ok": True}


class TagBody(BaseModel):
    category_id: str
    label: str


@router.post("/tags", status_code=201)
async def create_tag(body: TagBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    if not body.label.strip():
        raise HTTPException(status_code=422, detail="Tag label is required.")
    from ..services import tag_service

    return tag_service.create_tag(org_id, body.category_id, body.label)


@router.patch("/tags/{tag_id}")
async def update_tag_active(tag_id: str, body: TagActiveBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services import tag_service

    tag_service.set_tag_active(org_id, tag_id, body.is_active)
    return {"ok": True}


@router.get("/participants/{participant_id}/tags")
async def get_participant_tags(participant_id: str, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    from ..services import tag_service

    return tag_service.list_participant_tags(participant_id)


class ParticipantTagBody(BaseModel):
    tag_id: str
    notes: Optional[str] = None


@router.post("/participants/{participant_id}/tags", status_code=201)
async def add_participant_tag(participant_id: str, body: ParticipantTagBody, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    from ..services import tag_service

    return tag_service.add_participant_tag(participant_id, body.tag_id, get_user_id(current_user), body.notes)


@router.delete("/participants/{participant_id}/tags/{tag_id}", status_code=204)
async def remove_participant_tag(participant_id: str, tag_id: str, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    from ..services import tag_service

    tag_service.remove_participant_tag(participant_id, tag_id)
    return None


@router.get("/workers/{worker_id}/tags")
async def get_worker_tags(worker_id: str, current_user: dict = Depends(get_current_user)):
    """Coordinators and the MD see a worker's full tag list, including entries
    the worker marked visible_to_coordinator_only - see migration 144's comment
    on worker_tags for why that flag doesn't further restrict within this role."""
    _require_org_read(current_user)
    from ..services import tag_service

    return tag_service.list_worker_tags(worker_id, include_private=True)


class WorkerTagBody(BaseModel):
    tag_id: str
    notes: Optional[str] = None
    visible_to_coordinator_only: bool = False


@router.post("/workers/{worker_id}/tags", status_code=201)
async def add_worker_tag(worker_id: str, body: WorkerTagBody, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    from ..services import tag_service

    return tag_service.add_worker_tag(
        worker_id, body.tag_id, get_user_id(current_user), body.notes, body.visible_to_coordinator_only
    )


@router.delete("/workers/{worker_id}/tags/{tag_id}", status_code=204)
async def remove_worker_tag(worker_id: str, tag_id: str, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    from ..services import tag_service

    tag_service.remove_worker_tag(worker_id, tag_id)
    return None


# ── Labels: the office's own words for finding people ─────────────────────────
# Shared by participants and staff, reused rather than duplicated (matched by
# their words, ignoring case). See tag_service "Labels".

class LabelBody(BaseModel):
    label: Optional[str] = Field(default=None, max_length=120)
    tag_id: Optional[str] = None


def _participant_in_org(participant_id: str, org_id: str) -> None:
    rows = (get_supabase_admin().table("participants").select("id").eq("id", participant_id)
            .eq("organization_id", org_id).limit(1).execute().data) or []
    if not rows:
        raise HTTPException(status_code=404, detail="Participant not found.")


def _worker_in_org(worker_id: str, org_id: str) -> None:
    rows = (get_supabase_admin().table("organization_members").select("user_id").eq("user_id", worker_id)
            .eq("organization_id", org_id).limit(1).execute().data) or []
    if not rows:
        raise HTTPException(status_code=404, detail="Staff member not found.")


def _label_for(org_id: str, body: LabelBody) -> dict:
    from ..services import tag_service

    if body.tag_id:
        tag = next((t for t in tag_service._org_tags(org_id) if str(t["id"]) == body.tag_id), None)
        if not tag:
            raise HTTPException(status_code=404, detail="Label not found.")
        if not tag.get("is_active"):
            tag_service.set_tag_active(org_id, tag["id"], True)
        return tag
    try:
        return tag_service.find_or_create_label(org_id, body.label or "")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/labels")
async def list_labels(current_user: dict = Depends(get_current_user)):
    """Every label, how many people have each, and who has which."""
    from ..services import tag_service

    return tag_service.label_overview(_require_org_read(current_user))


@router.post("/labels", status_code=201)
async def create_label(body: LabelBody, current_user: dict = Depends(get_current_user)):
    """A label with these words: the existing one if there is one."""
    return _label_for(_require_org_read(current_user), body)


@router.post("/participants/{participant_id}/labels", status_code=201)
async def add_participant_label(participant_id: str, body: LabelBody, current_user: dict = Depends(get_current_user)):
    from ..services import tag_service

    org_id = _require_org_read(current_user)
    _participant_in_org(participant_id, org_id)
    tag = _label_for(org_id, body)
    tag_service.add_participant_tag(participant_id, str(tag["id"]), get_user_id(current_user))
    return {"label": {"id": tag["id"], "label": tag["label"]}, "labels": tag_service.list_participant_tags(participant_id)}


@router.delete("/participants/{participant_id}/labels/{tag_id}", status_code=204)
async def remove_participant_label(participant_id: str, tag_id: str, current_user: dict = Depends(get_current_user)):
    from ..services import tag_service

    org_id = _require_org_read(current_user)
    _participant_in_org(participant_id, org_id)
    tag_service.remove_participant_tag(participant_id, tag_id)
    return None


@router.post("/workers/{worker_id}/labels", status_code=201)
async def add_worker_label(worker_id: str, body: LabelBody, current_user: dict = Depends(get_current_user)):
    """Labels on staff are for the office: the worker doesn't see them."""
    from ..services import tag_service

    org_id = _require_org_read(current_user)
    _worker_in_org(worker_id, org_id)
    tag = _label_for(org_id, body)
    tag_service.add_worker_tag(worker_id, str(tag["id"]), get_user_id(current_user), None, True)
    return {"label": {"id": tag["id"], "label": tag["label"]}, "labels": tag_service.list_worker_tags(worker_id, include_private=True)}


@router.delete("/workers/{worker_id}/labels/{tag_id}", status_code=204)
async def remove_worker_label(worker_id: str, tag_id: str, current_user: dict = Depends(get_current_user)):
    from ..services import tag_service

    org_id = _require_org_read(current_user)
    _worker_in_org(worker_id, org_id)
    tag_service.remove_worker_tag(worker_id, tag_id)
    return None


# ── Worker-Participant Matching Enhancement, Phase 3 (Feedback loop) ─────────
# Coordinator side of shift_match_feedback. Recording an outcome is a routine
# operational action (not org-wide admin config like the tag taxonomy above),
# so this follows the usual _require_coordinator-mutation / _require_org_read
# convention rather than the tags' deliberate has_org_wide_access-for-writes
# exception.

@router.get("/shifts/{shift_id}/match-feedback")
async def get_shift_match_feedback(shift_id: str, current_user: dict = Depends(get_current_user)):
    _require_org_read(current_user)
    from ..services import shift_match_feedback_service

    return shift_match_feedback_service.get_feedback_for_shift(shift_id)


class ShiftMatchFeedbackBody(BaseModel):
    participant_response: Optional[str] = None
    outcome_rating: Optional[int] = None
    would_repeat: Optional[bool] = None


@router.post("/shifts/{shift_id}/match-feedback")
async def post_shift_match_feedback(shift_id: str, body: ShiftMatchFeedbackBody, current_user: dict = Depends(get_current_user)):
    org_id = _require_coordinator(current_user)
    if body.outcome_rating is not None and not (1 <= body.outcome_rating <= 5):
        raise HTTPException(status_code=422, detail="outcome_rating must be between 1 and 5.")
    from ..services import shift_match_feedback_service

    try:
        return shift_match_feedback_service.record_coordinator_feedback(
            shift_id, org_id, get_user_id(current_user), body.participant_response, body.outcome_rating, body.would_repeat
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


# ══════════════════════════════════════════════════════════════════════════════
# CARECLIQV2-236 – Real-Time Shift Monitoring
# ══════════════════════════════════════════════════════════════════════════════

def _elapsed_minutes(dt_str: str | None) -> float:
    """Minutes elapsed since the given ISO datetime string."""
    if not dt_str:
        return 0.0
    dt = _parse_dt(dt_str)
    if not dt:
        return 0.0
    return max(0.0, (datetime.now(timezone.utc) - dt).total_seconds() / 60)


def _fetch_live_shifts_raw(
    supabase,
    org_id: str,
    window_start: str,
) -> list[dict[str, Any]]:
    # tasks: the checklist the worker ticks off. Without it the task count
    # fell back to the blank template, so every shift read "Tasks 0 of N".
    full_columns = (
        "id, organization_id, worker_id, participant_id, participant_name, "
        "shift_type, scheduled_start, scheduled_end, status, "
        "clocked_in_at, clocked_out_at, duration_minutes, clock_in_verified, clock_in_method, "
        "session_id, visit_notes, coordinator_notes, special_instructions, "
        "emergency_flagged, emergency_flagged_at, emergency_note, "
        "tasks, service_agreement_support_id, created_at, updated_at"
    )
    legacy_columns = (
        "id, organization_id, worker_id, participant_id, participant_name, "
        "scheduled_start, scheduled_end, status, "
        "clocked_in_at, clocked_out_at, duration_minutes, "
        "session_id, visit_notes, coordinator_notes, "
        "tasks, created_at, updated_at"
    )

    def _run(select_columns: str):
        return (
            supabase.table("shifts")
            .select(select_columns)
            .eq("organization_id", org_id)
            .in_("status", ["in_progress", "clocked_in", "scheduled", "completed"])
            .gte("scheduled_start", window_start)
            .lt("scheduled_start", (datetime.now(request_timezone()).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)).isoformat())
            .order("scheduled_start")
            .execute()
        )

    try:
        resp = _run(full_columns)
        return [r for r in (resp.data or []) if isinstance(r, dict)]
    except Exception as exc:
        if not _is_missing_schema_error(exc):
            raise
        resp = _run(legacy_columns)
        rows = [r for r in (resp.data or []) if isinstance(r, dict)]
        for row in rows:
            row.setdefault("shift_type", "standard_support")
            row.setdefault("special_instructions", None)
            row.setdefault("emergency_flagged", False)
            row.setdefault("emergency_flagged_at", None)
            row.setdefault("emergency_note", None)
        return rows


def _live_checklist_entry(task: dict) -> dict:
    """Map a resolved checklist task to the live-monitor board's compact shape."""
    return {
        "task_id": task.get("task_id"),
        "label": task.get("label"),
        "completed": bool(task.get("completed")),
        "completed_at": task.get("completed_at") if task.get("completed") else None,
        "documented": (
            shift_service._mandatory_task_satisfied(task)
            if task.get("mandatory")
            else bool(task.get("completed"))
        ),
        "mandatory": bool(task.get("mandatory")),
        "goal_title": task.get("goal_title"),
    }


def _shift_workflow_stage(shift: dict, checklist: list[dict]) -> str:
    """Board-column axis: where a shift sits in its workflow, independent of urgency."""
    if not shift.get("clocked_in_at"):
        return "not_clocked_in"
    has_started_documenting = bool(shift.get("session_id")) or any(t.get("completed") for t in checklist)
    if not has_started_documenting:
        return "clocked_in"
    if checklist and shift_service._mandatory_tasks_complete(checklist):
        return "wrapping_up"
    return "documenting"


def _shift_live_status(shift: dict, task_counts: dict, alerts: list[dict]) -> str:
    """Derive green/yellow/red status for a live shift."""
    elapsed = _elapsed_minutes(shift.get("clocked_in_at") or shift.get("scheduled_start"))
    has_session = bool(shift.get("session_id") or shift.get("status") == "in_progress")
    has_notes = bool(shift.get("visit_notes"))
    total_tasks = task_counts.get("total", 0)
    completed_tasks = task_counts.get("completed", 0)

    if shift.get("emergency_flagged"):
        return "red"
    if alerts:
        return "red"
    if elapsed > 30 and not has_session:
        return "red"
    if elapsed > 45 and not has_notes:
        return "yellow"
    if total_tasks > 0 and completed_tasks < total_tasks / 2 and elapsed > 60:
        return "yellow"
    return "green"


@router.get("/shifts/live")
async def get_live_shifts(
    current_user: dict = Depends(get_current_user),
):
    """Return all in-progress and recently-clocked-in shifts for real-time monitoring.
    Also auto-generates alerts for shifts that meet alert conditions.
    Read-only — coordinators and MD both get access, same _require_org_read
    pattern as /workers/pipeline. Nothing here mutates shift state."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc)
    window_start = (now.astimezone(request_timezone()).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(hours=12)).isoformat()

    try:
        shifts_raw = _fetch_live_shifts_raw(supabase, org_id, window_start)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Live shifts fetch failed", exc))

    # Fetch workers for name lookup
    worker_ids = list({s.get("worker_id") for s in shifts_raw if s.get("worker_id")})
    worker_map: dict[str, dict] = {}
    if worker_ids:
        try:
            w_resp = supabase.table("users").select("id, full_name, email, phone").in_("id", worker_ids).execute()
            for w in (w_resp.data or []):
                worker_map[w["id"]] = w
        except Exception:
            pass

    # Resolve full checklist + medication checklist per shift (reuses worker-facing logic)
    from ..services import medication_service

    shift_ids = [s["id"] for s in shifts_raw]
    checklist_map: dict[str, list[dict]] = {}
    task_counts_map: dict[str, dict] = {}
    medications_map: dict[str, list[dict]] = {}
    for shift in shifts_raw:
        sid = shift["id"]
        try:
            tasks = shift_service._resolve_shift_checklist_tasks(shift, org_id)
        except Exception:
            tasks = []
        checklist_map[sid] = tasks
        completed = sum(1 for t in tasks if t.get("completed"))
        task_counts_map[sid] = {"total": len(tasks), "completed": completed}
        try:
            medications_map[sid] = medication_service.build_shift_medication_checklist(shift, org_id)
        except Exception:
            medications_map[sid] = []

    # Fetch active alerts per shift
    alerts_map: dict[str, list] = {}
    if shift_ids:
        try:
            a_resp = (
                supabase.table("alerts")
                .select("id, alert_type, message, severity, shift_id")
                .in_("shift_id", shift_ids)
                .eq("is_read", False)
                .execute()
            )
            for alert in (a_resp.data or []):
                sid = alert.get("shift_id")
                if sid:
                    alerts_map.setdefault(sid, []).append(alert)
        except Exception:
            pass

    # Sessions first: the note a worker writes usually lives on the session,
    # not on shifts.visit_notes, and both the alerts below and the board need it.
    session_map: dict[str, dict] = {}
    session_ids = [str(s.get("session_id")) for s in shifts_raw if s.get("session_id")]
    if session_ids:
        try:
            sresp = (
                supabase.table("sessions")
                .select(
                    "id, last_activity_at, max_gap_secs, checkin_count, "
                    "break_duration_secs, engagement_score, is_long_shift, "
                    "translated_english_note, compliance_input_text, notes"
                )
                .in_("id", session_ids)
                .execute()
            )
            for row in sresp.data or []:
                session_map[str(row["id"])] = row
        except Exception:
            pass

    def _note_text(shift: dict) -> str | None:
        return (str(shift.get("visit_notes") or "").strip() or None) or session_note_text(
            session_map.get(str(shift.get("session_id") or ""))
        )

    # Auto-generate alerts for monitored conditions
    alert_service_import_ok = True
    for shift in shifts_raw:
        if shift.get("clocked_out_at") or shift.get("status") == "completed":
            continue
        sid = shift["id"]
        elapsed = _elapsed_minutes(shift.get("clocked_in_at") or shift.get("scheduled_start"))
        has_session = bool(shift.get("session_id"))
        has_notes = bool(_note_text(shift))

        if elapsed > 30 and not has_session and shift.get("clocked_in_at"):
            existing = [a for a in alerts_map.get(sid, []) if a.get("alert_type") == "no_session_started"]
            if not existing and alert_service_import_ok:
                try:
                    supabase.table("alerts").insert({
                        "organization_id": org_id,
                        "shift_id": sid,
                        "alert_type": "no_session_started",
                        "title": "No session started",
                        "message": f"Worker clocked in {elapsed:.0f} min ago but no session started",
                        "severity": "warning",
                        "is_read": False,
                    }).execute()
                except APIError as exc:
                    # The DB rejected this insert (bad/missing column, RLS,
                    # etc) — non-fatal to the shift-list response, but
                    # findable now instead of silently never happening.
                    logger.error(
                        "Failed to create no_session_started alert: shift_id=%s organization_id=%s error=%s",
                        sid, org_id, exc,
                    )

        elif elapsed > 45 and has_session and not has_notes:
            existing = [a for a in alerts_map.get(sid, []) if a.get("alert_type") == "no_notes_recorded"]
            if not existing and alert_service_import_ok:
                try:
                    supabase.table("alerts").insert({
                        "organization_id": org_id,
                        "shift_id": sid,
                        "alert_type": "no_notes_recorded",
                        "title": "No notes recorded",
                        "message": f"Session active {elapsed:.0f} min but no notes recorded",
                        "severity": "warning",
                        "is_read": False,
                    }).execute()
                except APIError as exc:
                    logger.error(
                        "Failed to create no_notes_recorded alert: shift_id=%s organization_id=%s error=%s",
                        sid, org_id, exc,
                    )

    # Build response
    # Completed shifts already through verification don't need a "Review
    # shift" prompt on the board.
    verified_ids: set[str] = set()
    completed_ids = [
        str(s["id"]) for s in shifts_raw
        if s.get("clocked_out_at") or s.get("status") == "completed"
    ]
    if completed_ids:
        try:
            v_resp = (
                supabase.table("shift_verifications")
                .select("shift_id")
                .in_("shift_id", completed_ids)
                .execute()
            )
            verified_ids = {str(r.get("shift_id")) for r in (v_resp.data or [])}
        except Exception:
            logger.warning("Live shifts: verification lookup failed", exc_info=True)

    from ..services.long_shift_service import build_live_shift_engagement

    result = []
    for shift in shifts_raw:
        sid = shift["id"]
        worker_id = shift.get("worker_id")
        worker = worker_map.get(worker_id, {}) if worker_id else {}
        task_counts = task_counts_map.get(sid, {"total": 0, "completed": 0})
        shift_alerts = alerts_map.get(sid, [])
        session = session_map.get(str(shift.get("session_id") or ""), {})
        engagement = build_live_shift_engagement(shift, session if session else None)
        live_status = _shift_live_status(shift, task_counts, shift_alerts)
        if engagement.get("is_long_shift"):
            gap_status = str(engagement.get("engagement_status") or "GREEN").lower()
            if gap_status == "red":
                live_status = "red"
            elif gap_status == "amber" and live_status == "green":
                live_status = "yellow"
        elapsed_mins = _elapsed_minutes(shift.get("clocked_in_at") or shift.get("scheduled_start"))

        raw_tasks = checklist_map.get(sid, [])
        checklist = [_live_checklist_entry(t) for t in raw_tasks]
        medications = [
            {
                "medication_id": m.get("medication_id"),
                "name": m.get("name"),
                "scheduled_time": m.get("scheduled_time"),
                "due_status": m.get("due_status"),
                "outcome": (m.get("administration") or {}).get("outcome"),
            }
            for m in medications_map.get(sid, [])
        ]
        workflow_stage = _shift_workflow_stage(shift, raw_tasks)

        result.append({
            **shift,
            # An unassigned shift has no worker; never stand the participant's
            # name in for one.
            "worker_name": worker.get("full_name") or ("Worker" if worker_id else None),
            "verified": str(sid) in verified_ids,
            "worker_email": worker.get("email"),
            "worker_phone": worker.get("phone"),
            "task_counts": task_counts,
            "alerts": shift_alerts,
            "live_status": live_status,
            "elapsed_minutes": round(elapsed_mins, 1),
            "engagement": engagement,
            "checklist": checklist,
            "medications": medications,
            "workflow_stage": workflow_stage,
            # The worker's note, wherever it was written (visit notes or the session).
            "note_recorded": bool(_note_text(shift)),
            "session_note": _note_text(shift),
            # Participant's branch zone; the live monitor labels clock-in/
            # medication times with it when it differs from the coordinator's
            # own branch (same pattern as /coordinator/shifts and shift_service).
            "timezone": str(participant_timezone(shift, organization_id=org_id)),
        })

    return result


# ── POST /shifts/{id}/message ─────────────────────────────────────────────────

class ShiftMessageBody(BaseModel):
    recipient_id: str
    message: str
    message_type: str = "text"


@router.post("/shifts/{shift_id}/message")
async def send_shift_message(
    shift_id: str,
    body: ShiftMessageBody,
    current_user: dict = Depends(get_current_user),
):
    """Send an in-app message from coordinator to worker (CARECLIQV2-262)."""
    org_id = _require_coordinator(current_user)
    sender_id = get_user_id(current_user)

    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    conv = conversation_service.get_or_create_shift_conversation(
        organization_id=org_id,
        worker_id=body.recipient_id,
        shift_id=shift_id,
        coordinator_id=sender_id,
        participant_id=str(shift.get("participant_id") or "") or None,
        participant_name=shift.get("participant_name"),
    )
    if not conv:
        raise HTTPException(status_code=500, detail="Could not open conversation")

    requires_action = body.message_type == "action_required"
    if requires_action:
        conversation_service.reopen_conversation(str(conv["id"]))
    try:
        msg = conversation_service.send_conversation_message(
            conversation_id=str(conv["id"]),
            sender_id=sender_id,
            body=body.message,
            message_type=body.message_type if body.message_type in ("text", "image", "action_required") else "text",
            requires_action=requires_action,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not msg:
        raise HTTPException(status_code=500, detail="Message send failed")

    await notify_conversation_message(
        recipient_id=body.recipient_id,
        org_id=org_id,
        conversation_id=str(conv["id"]),
        shift_id=shift_id,
        message_preview=body.message,
        sender_name=_user_display_name(sender_id) or "the office",
        sender_id=sender_id,
    )
    return msg


@router.get("/shifts/{shift_id}/messages")
async def get_shift_messages(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Get messages for a shift conversation."""
    org_id = _require_coordinator(current_user)
    user_id = get_user_id(current_user)
    try:
        conv = (
            get_supabase_admin()
            .table("conversations")
            .select("id")
            .eq("shift_id", shift_id)
            .eq("organization_id", org_id)
            .limit(1)
            .execute()
        )
        if not conv.data:
            return []
        conv_id = conv.data[0]["id"]
        return conversation_service.get_conversation_messages(str(conv_id), user_id, office_org_id=org_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Messages fetch failed", exc)) from exc


@router.get("/shifts/{shift_id}/detail")
async def coordinator_shift_detail(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Full single-shift drill-down for Master Schedule (tasks, notes, clock
    in/out, risk acknowledgement, messages) - org-wide read for coordinator
    and MD alike, same access shape as the /shifts list endpoint."""
    org_id = _require_org_read(current_user)
    detail = shift_service.get_shift_detail_for_org(shift_id, org_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Shift not found")
    return detail


# ── POST /shifts/{id}/flag ────────────────────────────────────────────────────

class ShiftFlagBody(BaseModel):
    message: str
    severity: str = "warning"


@router.post("/shifts/{shift_id}/flag")
async def flag_shift_alert(
    shift_id: str,
    body: ShiftFlagBody,
    current_user: dict = Depends(get_current_user),
):
    """Create an alert flag for a shift."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    coordinator_id = str(get_user_id(current_user) or "") or None
    try:
        resp = supabase.table("alerts").insert({
            "organization_id": org_id,
            "shift_id": shift_id,
            "alert_type": "coordinator_flag",
            "title": "Coordinator flag",
            "message": body.message,
            "severity": body.severity,
            "is_read": False,
            "created_by": coordinator_id,
        }).execute()
        result = (resp.data or [{}])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Flag failed", exc))

    logged = await audit_service.log_action(
        action_type="shift.flagged",
        entity_type="shift",
        entity_id=shift_id,
        user_id=coordinator_id,
        organization_id=org_id,
        after_state={"message": body.message, "severity": body.severity},
    )
    if not logged and result.get("id"):
        await _mark_audit_log_pending("alerts", result["id"])
    return result


# ── POST /shifts/{id}/emergency-stop ─────────────────────────────────────────

class EmergencyStopBody(BaseModel):
    note: str = "Emergency stop triggered by coordinator"


@router.post("/shifts/{shift_id}/emergency-stop")
async def emergency_stop_shift(
    shift_id: str,
    body: EmergencyStopBody,
    current_user: dict = Depends(get_current_user),
):
    """Flag a shift as an emergency and notify the worker."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc).isoformat()
    coordinator_id = str(get_user_id(current_user) or "") or None

    shift = shift_service.get_shift_by_id(shift_id)
    if not shift or str(shift.get("organization_id") or "") != org_id:
        raise HTTPException(status_code=404, detail="Shift not found")

    try:
        result = supabase.table("shifts").update({
            "emergency_flagged": True,
            "emergency_flagged_at": now,
            "emergency_flagged_by": coordinator_id,
            "emergency_note": body.note,
            "updated_at": now,
        }).eq("id", shift_id).execute()
        updated = (result.data or [{}])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Emergency stop failed", exc))

    logged = await audit_service.log_action(
        action_type="shift.emergency_stopped",
        entity_type="shift",
        entity_id=shift_id,
        user_id=coordinator_id,
        organization_id=org_id,
        before_state={"emergency_flagged": shift.get("emergency_flagged")},
        after_state={"emergency_flagged": True, "emergency_flagged_at": now, "note": body.note},
    )
    if not logged:
        await _mark_audit_log_pending("shifts", shift_id)

    worker_id = shift.get("worker_id")
    if worker_id:
        await _send_worker_notification(
            supabase, worker_id, org_id,
            "shift_unassigned", shift_id,
            "Emergency: Contact Coordinator",
            body.note,
        )
        # Also create a high-severity alert
        try:
            supabase.table("alerts").insert({
                "organization_id": org_id,
                "shift_id": shift_id,
                "alert_type": "emergency",
                "title": "Emergency stop",
                "message": body.note,
                "severity": "critical",
                "is_read": False,
                "created_by": coordinator_id,
            }).execute()
        except Exception as exc:
            logger.error(
                "Failed to create emergency-stop alert: shift_id=%s organization_id=%s error=%s",
                shift_id, org_id, exc,
            )

    return {"ok": True, "shift": updated}


# ── GET /notifications (coordinator) ─────────────────────────────────────────

@router.get("/notifications")
async def get_coordinator_notifications(
    limit: int = Query(default=50, le=200),
    unread_only: bool = Query(default=False),
    current_user: dict = Depends(get_current_user),
):
    """The organisation's shared alert feed (no-shows, missing notes, flags,
    worker replies). Alerts addressed to one person are left out: those are
    copies of that person's own notifications, which live in their inbox."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        q = (
            supabase.table("alerts")
            .select("id, alert_type, title, message, severity, is_read, session_id, shift_id, patient_id, created_at, organization_id")
            .eq("organization_id", org_id)
            .is_("recipient_user_id", "null")
            .order("created_at", desc=True)
            .limit(limit)
        )
        if unread_only:
            q = q.eq("is_read", False)
        resp = q.execute()
        return resp.data or []
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Notifications fetch failed", exc))


@router.post("/notifications/{alert_id}/read")
async def mark_coordinator_notification_read(
    alert_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Mark a specific alert as read."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        supabase.table("alerts").update({"is_read": True}).eq("id", alert_id).eq("organization_id", org_id).is_("recipient_user_id", "null").execute()
        return {"ok": True}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Mark read failed", exc))


@router.post("/notifications/read-all")
async def mark_all_coordinator_notifications_read(
    current_user: dict = Depends(get_current_user),
):
    """Mark the organisation's shared alerts as read. Alerts addressed to one
    person (a worker's messages, say) are theirs to read, so they're untouched."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        supabase.table("alerts").update({"is_read": True}).eq("organization_id", org_id).eq("is_read", False).is_("recipient_user_id", "null").execute()
        return {"ok": True}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Mark all read failed", exc))


# ══════════════════════════════════════════════════════════════════════════════
# CARECLIQV2-237/240 – NDIS Goals + Task Templates
# ══════════════════════════════════════════════════════════════════════════════

class NdisGoalBody(BaseModel):
    participant_id: str
    name: str
    goal_area: str = "daily_living"
    support_category: Optional[str] = None
    description: Optional[str] = None
    target_date: Optional[str] = None
    success_criteria: Optional[str] = None
    why_it_matters: Optional[str] = None
    worker_focus: Optional[list[str]] = None
    priority: Optional[int] = 99
    plan_id: Optional[str] = None


@router.get("/goals/review-queue")
async def list_goals_missing_support_category(
    current_user: dict = Depends(get_current_user),
):
    """Goals that still need a support_category after backfill (CARECLIQV2-329)."""
    org_id = _require_coordinator(current_user)
    supabase = get_supabase_admin()
    try:
        resp = (
            supabase.table("ndis_goals")
            .select("id, participant_id, name, goal_area, plan_id, status, created_at, participants(full_name)")
            .eq("organization_id", org_id)
            .is_("support_category", "null")
            .eq("status", "active")
            .order("created_at", desc=True)
            .execute()
        )
        rows = resp.data or []
        out: list[dict[str, Any]] = []
        for row in rows:
            patient = row.get("participants") or {}
            out.append({
                "id": row.get("id"),
                "participant_id": row.get("participant_id"),
                "participant_name": patient.get("full_name") if isinstance(patient, dict) else None,
                "name": row.get("name"),
                "goal_area": row.get("goal_area"),
                "plan_id": row.get("plan_id"),
                "status": row.get("status"),
                "created_at": row.get("created_at"),
            })
        return out
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goal review queue failed", exc))


@router.get("/goals")
async def list_coordinator_goals(
    participant_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    current_user: dict = Depends(get_current_user),
):
    """List NDIS goals for the coordinator's organization."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        q = supabase.table("ndis_goals").select("*").eq("organization_id", org_id).order("created_at", desc=True)
        if participant_id:
            q = q.eq("participant_id", participant_id)
        if status:
            q = q.eq("status", status)
        resp = q.execute()
        return resp.data or []
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goals fetch failed", exc))


@router.post("/goals", status_code=201)
async def create_ndis_goal(
    body: NdisGoalBody,
    current_user: dict = Depends(get_current_user),
):
    """Create a new NDIS goal for a participant."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    support_category = normalize_goal_support_category(body.support_category)
    if not support_category:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="support_category is required and must be a valid NDIS funding line.",
        )
    await _ensure_participant_active_plan(body.participant_id)
    now = datetime.now(timezone.utc).isoformat()
    payload: dict[str, Any] = {
        "participant_id": body.participant_id,
        "organization_id": org_id,
        "created_by": get_user_id(current_user),
        "name": body.name,
        "goal_area": body.goal_area,
        "support_category": support_category,
        "description": body.description,
        "target_date": body.target_date,
        "why_it_matters": body.why_it_matters or body.success_criteria,
        "worker_focus": body.worker_focus or [],
        "priority": body.priority if body.priority is not None else 99,
        "plan_id": body.plan_id,
        "status": "active",
        "created_at": now,
        "updated_at": now,
    }
    try:
        resp = supabase.table("ndis_goals").insert(payload).execute()
        return (resp.data or [payload])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goal create failed", exc))


@router.put("/goals/{goal_id}")
async def update_ndis_goal(
    goal_id: str,
    body: NdisGoalBody,
    current_user: dict = Depends(get_current_user),
):
    """Update an existing NDIS goal."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    support_category = normalize_goal_support_category(body.support_category)
    if not support_category:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="support_category is required and must be a valid NDIS funding line.",
        )
    now = datetime.now(timezone.utc).isoformat()
    update: dict[str, Any] = {
        "name": body.name,
        "goal_area": body.goal_area,
        "support_category": support_category,
        "description": body.description,
        "target_date": body.target_date,
        "why_it_matters": body.why_it_matters or body.success_criteria,
        "worker_focus": body.worker_focus or [],
        "priority": body.priority if body.priority is not None else 99,
        "plan_id": body.plan_id,
        "updated_at": now,
    }
    existing_resp = supabase.table("ndis_goals").select("*").eq("id", goal_id).eq("organization_id", org_id).limit(1).execute()
    existing = (existing_resp.data or [None])[0]
    try:
        resp = supabase.table("ndis_goals").update(update).eq("id", goal_id).eq("organization_id", org_id).execute()
        result = (resp.data or [update])[0]
        if existing:
            await audit_service.log_action(
                action_type="ndis_goal.updated",
                entity_type="ndis_goal",
                entity_id=goal_id,
                user_id=get_user_id(current_user),
                organization_id=org_id,
                before_state={k: existing.get(k) for k in update},
                after_state={k: result.get(k) for k in update},
            )
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goal update failed", exc))


@router.put("/goals/{goal_id}/archive")
async def archive_ndis_goal(
    goal_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Archive an NDIS goal."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc).isoformat()
    existing_resp = supabase.table("ndis_goals").select("status, archived_at").eq("id", goal_id).eq("organization_id", org_id).limit(1).execute()
    existing = (existing_resp.data or [None])[0]
    try:
        resp = supabase.table("ndis_goals").update({"status": "archived", "archived_at": now, "updated_at": now}).eq("id", goal_id).eq("organization_id", org_id).execute()
        result = (resp.data or [{}])[0]
        if existing:
            await audit_service.log_action(
                action_type="ndis_goal.archived",
                entity_type="ndis_goal",
                entity_id=goal_id,
                user_id=get_user_id(current_user),
                organization_id=org_id,
                before_state={"status": existing.get("status"), "archived_at": existing.get("archived_at")},
                after_state={"status": result.get("status"), "archived_at": result.get("archived_at")},
            )
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goal archive failed", exc))


@router.put("/goals/{goal_id}/complete")
async def complete_ndis_goal(
    goal_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Mark an NDIS goal as completed."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc).isoformat()
    existing_resp = supabase.table("ndis_goals").select("status, completed_at").eq("id", goal_id).eq("organization_id", org_id).limit(1).execute()
    existing = (existing_resp.data or [None])[0]
    try:
        resp = supabase.table("ndis_goals").update({"status": "completed", "completed_at": now, "updated_at": now}).eq("id", goal_id).eq("organization_id", org_id).execute()
        result = (resp.data or [{}])[0]
        if existing:
            await audit_service.log_action(
                action_type="ndis_goal.completed",
                entity_type="ndis_goal",
                entity_id=goal_id,
                user_id=get_user_id(current_user),
                organization_id=org_id,
                before_state={"status": existing.get("status"), "completed_at": existing.get("completed_at")},
                after_state={"status": result.get("status"), "completed_at": result.get("completed_at")},
            )
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goal complete failed", exc))


@router.get("/goals/{goal_id}/progress")
async def get_goal_progress(
    goal_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Get progress metrics for a specific goal (linked sessions + evidence)."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        goal_resp = supabase.table("ndis_goals").select("*").eq("id", goal_id).eq("organization_id", org_id).single().execute()
        if not goal_resp.data:
            raise HTTPException(status_code=404, detail="Goal not found")
        goal = goal_resp.data
        participant_id = goal.get("participant_id")

        # Get recent sessions for participant
        from datetime import timedelta
        cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
        sessions_resp = (
            supabase.table("sessions")
            .select("id, session_date, status, compliance_score, notes")
            .eq("patient_id", participant_id)
            .gte("session_date", cutoff[:10])
            .order("session_date", desc=True)
            .limit(10)
            .execute()
        )
        sessions = sessions_resp.data or []
        return {
            "goal": goal,
            "sessions_count": len(sessions),
            "sessions": sessions,
            "evidence_count": sum(1 for s in sessions if s.get("notes")),
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Goal progress failed", exc))


# ── Task templates ────────────────────────────────────────────────────────────

class TaskTemplateBody(BaseModel):
    name: str
    description: Optional[str] = None
    evidence_required: str = "none"  # canonical: none, photo, notes, photo_and_notes, voice, photo_and_voice
    is_mandatory: bool = False
    estimated_duration_minutes: Optional[int] = None
    sort_order: int = 0
    # Shift-based fields
    primary_shift_type: Optional[str] = None  # e.g., 'morning', 'afternoon', 'evening', 'flexible'
    additional_shift_types: Optional[list[str]] = None
    recurrence_type: str = "one_off"  # 'one_off', 'recurring', 'specific_weekdays'
    recurrence_frequency: Optional[str] = None  # 'daily', 'weekly'
    recurrence_weekdays: Optional[list[int]] = None  # [0-6] where 0=Sunday
    due_window_start: Optional[str] = None  # HH:MM format
    due_window_end: Optional[str] = None  # HH:MM format
    category: Optional[str] = None  # 'personal_care', 'meal_prep', 'medication', 'community_access', 'documentation', 'other'
    priority: str = "medium"  # 'low', 'medium', 'high'
    assigned_worker_id: Optional[str] = None
    linked_goal_id: Optional[str] = None
    status: str = "active"  # 'active', 'paused', 'archived'
    # NDIS support item codes this task is for (step 3b); none = any support.
    support_item_codes: list[str] = Field(default_factory=list)


def _template_support_codes(codes: list[str], already: Optional[list[str]] = None) -> list[str]:
    """Codes a template is for. A newly added code must be in the current
    NDIS price guide; one already on the template may stay, so a template
    with a retired code can still be edited (it's flagged for updating)."""
    clean = list(dict.fromkeys(str(c).strip() for c in codes if str(c).strip()))
    new = [c for c in clean if c not in set(already or [])]
    unknown = sorted(set(new) - agreement_support_service.current_codes(new))
    if unknown:
        raise HTTPException(status_code=422, detail=f"Not in the current NDIS price guide: {', '.join(unknown)}.")
    return clean


def _embedded(value: Any) -> dict:
    """A PostgREST embedded row comes back as an object or a one-item list."""
    if isinstance(value, list):
        value = value[0] if value else None
    return value if isinstance(value, dict) else {}


def _flag_retired(templates: list[dict]) -> list[dict]:
    """Each template's codes that have dropped out of the NDIS price guide."""
    codes = [c for t in templates for c in (t.get("support_item_codes") or [])]
    if not codes:
        return templates
    try:
        current = agreement_support_service.current_codes(codes)
    except Exception as exc:
        logger.warning("Retired code check failed: %s", exc)
        return templates
    for t in templates:
        t["retired_codes"] = [c for c in (t.get("support_item_codes") or []) if c not in current]
    return templates


@router.get("/participants/{participant_id}/task-templates")
async def list_task_templates(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """List task templates for a participant: org-level system defaults + participant-specific."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        # System defaults seeded by migration 088 (is_custom=FALSE, participant_id IS NULL)
        sys_resp = (
            supabase.table("participant_task_templates")
            .select("*")
            .eq("organization_id", org_id)
            .eq("is_custom", False)
            .is_("participant_id", "null")
            .eq("status", "active")
            .order("sort_order")
            .execute()
        )
        # Participant-specific templates (coordinator-authored custom ones)
        # Note: query uses status (canonical, migration 067). is_active is DEPRECATED;
        # kept in sync via trigger in migration 087 until coordinator.py callers are updated.
        custom_resp = (
            supabase.table("participant_task_templates")
            .select("*")
            .eq("participant_id", participant_id)
            .eq("organization_id", org_id)
            .eq("status", "active")
            .order("sort_order")
            .execute()
        )
        return {
            "system_tasks": _flag_retired(sys_resp.data or []),
            "custom_tasks": _flag_retired(custom_resp.data or []),
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task templates fetch failed", exc))


@router.post("/participants/{participant_id}/task-templates", status_code=201)
async def create_task_template(
    participant_id: str,
    body: TaskTemplateBody,
    current_user: dict = Depends(get_current_user),
):
    """Create a custom task template for a participant."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc).isoformat()
    payload = {
        "participant_id": participant_id,
        "organization_id": org_id,
        "created_by": get_user_id(current_user),
        "name": body.name,
        "description": body.description,
        "evidence_required": body.evidence_required,
        "is_mandatory": body.is_mandatory,
        "estimated_duration_minutes": body.estimated_duration_minutes,
        "sort_order": body.sort_order,
        "is_custom": True,
        "is_active": True,
        "created_at": now,
        "updated_at": now,
        # Shift-based fields
        "primary_shift_type": body.primary_shift_type,
        "additional_shift_types": body.additional_shift_types or [],
        "recurrence_type": body.recurrence_type,
        "recurrence_frequency": body.recurrence_frequency,
        "recurrence_weekdays": body.recurrence_weekdays or [],
        "due_window_start": body.due_window_start,
        "due_window_end": body.due_window_end,
        "category": body.category,
        "priority": body.priority,
        "assigned_worker_id": body.assigned_worker_id,
        "linked_goal_id": body.linked_goal_id,
        "status": body.status,
        "support_item_codes": _template_support_codes(body.support_item_codes),
    }
    try:
        resp = supabase.table("participant_task_templates").insert(payload).execute()
        return (resp.data or [payload])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task template create failed", exc))


@router.put("/task-templates/{template_id}")
async def update_task_template(
    template_id: str,
    body: TaskTemplateBody,
    current_user: dict = Depends(get_current_user),
):
    """Update a custom task template."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc).isoformat()
    update = {
        "name": body.name,
        "description": body.description,
        "evidence_required": body.evidence_required,
        "is_mandatory": body.is_mandatory,
        "estimated_duration_minutes": body.estimated_duration_minutes,
        "sort_order": body.sort_order,
        "updated_at": now,
        # Shift-based fields
        "primary_shift_type": body.primary_shift_type,
        "additional_shift_types": body.additional_shift_types or [],
        "recurrence_type": body.recurrence_type,
        "recurrence_frequency": body.recurrence_frequency,
        "recurrence_weekdays": body.recurrence_weekdays or [],
        "due_window_start": body.due_window_start,
        "due_window_end": body.due_window_end,
        "category": body.category,
        "priority": body.priority,
        "assigned_worker_id": body.assigned_worker_id,
        "linked_goal_id": body.linked_goal_id,
        "status": body.status,
    }
    existing = (
        supabase.table("participant_task_templates").select("support_item_codes")
        .eq("id", template_id).eq("organization_id", org_id).limit(1).execute()
    ).data or []
    update["support_item_codes"] = _template_support_codes(
        body.support_item_codes, (existing[0].get("support_item_codes") if existing else None) or [],
    )
    try:
        resp = supabase.table("participant_task_templates").update(update).eq("id", template_id).eq("organization_id", org_id).execute()
        return (resp.data or [update])[0]
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task template update failed", exc))


@router.delete("/task-templates/{template_id}", status_code=204)
async def delete_task_template(
    template_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Soft-delete a task template (mark inactive)."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        # status is canonical (list_task_templates filters on it); is_active is synced
        # from status via trigger, not the other way round, so it must be set here too.
        supabase.table("participant_task_templates").update({"status": "archived", "is_active": False}).eq("id", template_id).eq("organization_id", org_id).execute()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task template delete failed", exc))


# ── Participant Task Instances (CARECLIQV2-303/304/305) ─────────────────────

class ParticipantTaskPayload(BaseModel):
    goal_id: Optional[str] = None
    name: str
    description: Optional[str] = None
    frequency: Optional[str] = None
    status: str = "pending"
    is_mandatory: bool = False
    support_category: Optional[str] = None
    # Detailed task fields for shift management and invoicing
    shift_type: Optional[str] = None  # morning, afternoon, night, anytime
    category: Optional[str] = None  # personal_care, medication, domestic_assistance, community_access, transport, other
    priority: Optional[str] = None  # low, medium, high
    # NDIS professional fields
    evidence_required: Optional[str] = None  # none, photo, notes, photo_and_notes
    is_recurring: Optional[bool] = False
    frequency_pattern: Optional[str] = None  # every_morning_shift, every_afternoon_shift, every_night_shift, daily_all_shifts, specific_days_of_week, custom
    frequency_metadata: Optional[dict] = None  # JSON metadata for frequency (days_of_week, custom schedule, etc.)


@router.get("/participants/{participant_id}/goals-and-tasks-validation")
async def check_goals_and_tasks(
    participant_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Check if participant has active goals with associated tasks.
    Used by shift creation form to validate prerequisites.
    Returns: { has_valid: bool, active_goals: int, tasks_count: int, message?: str }
    Read-only goals/tasks check, so the managing director gets it too (the
    participant profile calls it for both roles).
    """
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        # Get active goals for participant
        goals_resp = (
            supabase.table("ndis_goals")
            .select("id")
            .eq("participant_id", participant_id)
            .eq("organization_id", org_id)
            .eq("status", "active")
            .execute()
        )
        goals = goals_resp.data or []
        active_goals = len(goals)
        
        # Get task count for participant
        tasks_resp = (
            supabase.table("participant_tasks")
            .select("id", count="exact")
            .eq("participant_id", participant_id)
            .eq("organization_id", org_id)
            .execute()
        )
        tasks_count = tasks_resp.count or 0
        
        has_valid = active_goals > 0 and tasks_count > 0
        message = None
        if not has_valid:
            if active_goals == 0:
                message = "No active NDIS goals found. Please create goals first."
            elif tasks_count == 0:
                message = "No tasks found for active goals. Please add tasks first."
        
        # Shifts also need an active NDIS plan (create_shift refuses without
        # one) — say so here, so the shift form can tell the coordinator
        # before they've filled it in rather than after they press Assign.
        from ..services import funding_service

        has_active_plan = bool(await funding_service.get_plan_for_participant(participant_id))

        return {
            "has_valid": has_valid,
            "active_goals": active_goals,
            "tasks_count": tasks_count,
            "message": message,
            "has_active_plan": has_active_plan,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Validation check failed", exc))


@router.get("/participants/{participant_id}/agreement-supports")
async def list_participant_agreement_supports(
    participant_id: str,
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    current_user: dict = Depends(get_current_user),
):
    """The supports on a participant's sent or active agreements, with hours
    delivered, booked and left, for the Create shift support picker. Given a
    proposed start and end, each line also carries its rostering warnings."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    found = (
        supabase.table("participants").select("id").eq("id", participant_id)
        .eq("organization_id", org_id).limit(1).execute()
    ).data
    if not found:
        raise HTTPException(status_code=404, detail="Participant not found")
    s_dt = _parse_dt(start)
    e_dt = _parse_dt(end)
    local_date = shift_task_service.local_shift_date(s_dt, participant_id, org_id) if s_dt else None
    return agreement_support_service.list_participant_supports(
        participant_id, org_id, start=s_dt, end=e_dt or s_dt, local_date=local_date,
    )


@router.get("/participants/{participant_id}/tasks")
async def list_participant_tasks(
    participant_id: str,
    status: Optional[str] = Query(default=None),
    goal_id: Optional[str] = Query(default=None),
    current_user: dict = Depends(get_current_user),
):
    """List tasks for a participant, optionally filtered by status or goal."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    try:
        def _tasks(columns: str) -> list[dict]:
            q = (
                supabase.table("participant_tasks")
                .select(columns)
                .eq("participant_id", participant_id)
                .eq("organization_id", org_id)
            )
            if status:
                q = q.eq("status", status)
            if goal_id:
                q = q.eq("goal_id", goal_id)
            return q.order("created_at", desc=True).execute().data or []

        # The supports each task's template is for (migration 238), so Create
        # shift can tick the tasks for the support being delivered.
        try:
            tasks = _tasks("*, ndis_goals(name), participant_task_templates(support_item_codes)")
        except Exception as exc:
            logger.warning("Task support codes unavailable: %s", exc)
            tasks = _tasks("*, ndis_goals(name)")
        
        # Format response to include goal_name
        formatted = []
        for task in tasks:
            goal_info = task.get("ndis_goals") or {}
            formatted.append({
                "id": task.get("id"),
                "goal_id": task.get("goal_id"),
                "goal_name": goal_info.get("name") if isinstance(goal_info, dict) else None,
                "participant_id": task.get("participant_id"),
                "name": task.get("name"),
                "description": task.get("description"),
                "frequency": task.get("frequency"),
                "status": task.get("status"),
                "is_mandatory": task.get("is_mandatory"),
                "support_category": task.get("support_category"),
                "support_item_codes": _embedded(task.get("participant_task_templates")).get("support_item_codes") or [],
                "completed_at": task.get("completed_at"),
                "created_at": task.get("created_at"),
            })
        
        return formatted
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task list failed", exc))


@router.post("/participants/{participant_id}/tasks", status_code=201)
async def create_participant_task(
    participant_id: str,
    body: ParticipantTaskPayload,
    current_user: dict = Depends(get_current_user),
):
    """Create a new task instance for a participant under a goal."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    await _ensure_participant_active_plan(participant_id)
    now = datetime.now(timezone.utc).isoformat()
    
    # Verify goal exists if provided
    if body.goal_id:
        goal_resp = (
            supabase.table("ndis_goals")
            .select("id")
            .eq("id", body.goal_id)
            .eq("participant_id", participant_id)
            .eq("organization_id", org_id)
            .single()
            .execute()
        )
        if not goal_resp.data:
            raise HTTPException(
                status_code=404,
                detail="Goal not found or does not belong to this participant"
            )
    
    try:
        payload = {
            "participant_id": participant_id,
            "goal_id": body.goal_id,
            "organization_id": org_id,
            "created_by": get_user_id(current_user),
            "name": body.name,
            "description": body.description,
            "frequency": body.frequency,
            "status": body.status,
            "is_mandatory": body.is_mandatory,
            "support_category": body.support_category,
            "shift_type": body.shift_type,
            "category": body.category,
            "priority": body.priority,
            "evidence_required": body.evidence_required or "none",
            "is_recurring": body.is_recurring or False,
            "frequency_pattern": body.frequency_pattern,
            "frequency_metadata": body.frequency_metadata,
            "created_at": now,
            "updated_at": now,
        }
        
        resp = supabase.table("participant_tasks").insert(payload).execute()
        task = (resp.data or [payload])[0]
        
        # Fetch with goal info
        full_resp = (
            supabase.table("participant_tasks")
            .select("*, ndis_goals(name)")
            .eq("id", task.get("id"))
            .single()
            .execute()
        )
        
        if full_resp.data:
            task = full_resp.data
            goal_info = task.get("ndis_goals") or {}
            return {
                "id": task.get("id"),
                "goal_id": task.get("goal_id"),
                "goal_name": goal_info.get("name") if isinstance(goal_info, dict) else None,
                "participant_id": task.get("participant_id"),
                "name": task.get("name"),
                "description": task.get("description"),
                "frequency": task.get("frequency"),
                "status": task.get("status"),
                "is_mandatory": task.get("is_mandatory"),
                "created_at": task.get("created_at"),
            }
        
        return task
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task creation failed", exc))


@router.put("/tasks/{task_id}")
async def update_participant_task(
    task_id: str,
    body: ParticipantTaskPayload,
    current_user: dict = Depends(get_current_user),
):
    """Update a participant task."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    now = datetime.now(timezone.utc).isoformat()
    
    # Verify task exists and belongs to org
    task_resp = (
        supabase.table("participant_tasks")
        .select("id, participant_id")
        .eq("id", task_id)
        .eq("organization_id", org_id)
        .single()
        .execute()
    )
    if not task_resp.data:
        raise HTTPException(status_code=404, detail="Task not found")
    
    try:
        update_data = {
            "name": body.name,
            "description": body.description,
            "frequency": body.frequency,
            "status": body.status,
            "is_mandatory": body.is_mandatory,
            "updated_at": now,
        }
        
        # Handle completed_at timestamp when marking complete
        if body.status == "completed" and update_data.get("completed_at") is None:
            update_data["completed_at"] = now
        
        resp = (
            supabase.table("participant_tasks")
            .update(update_data)
            .eq("id", task_id)
            .eq("organization_id", org_id)
            .execute()
        )
        
        task = (resp.data or [update_data])[0]
        
        # Fetch with goal info
        full_resp = (
            supabase.table("participant_tasks")
            .select("*, ndis_goals(name)")
            .eq("id", task_id)
            .single()
            .execute()
        )
        
        if full_resp.data:
            task = full_resp.data
            goal_info = task.get("ndis_goals") or {}
            return {
                "id": task.get("id"),
                "goal_id": task.get("goal_id"),
                "goal_name": goal_info.get("name") if isinstance(goal_info, dict) else None,
                "participant_id": task.get("participant_id"),
                "name": task.get("name"),
                "description": task.get("description"),
                "frequency": task.get("frequency"),
                "status": task.get("status"),
                "is_mandatory": task.get("is_mandatory"),
                "updated_at": task.get("updated_at"),
            }
        
        return task
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task update failed", exc))


@router.delete("/tasks/{task_id}", status_code=204)
async def delete_participant_task(
    task_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Delete a participant task."""
    org_id = _require_org_read(current_user)
    supabase = get_supabase_admin()
    
    try:
        # First delete any shift_tasks associations
        supabase.table("shift_tasks").delete().eq("task_id", task_id).execute()
        
        # Then delete the task itself
        supabase.table("participant_tasks").delete().eq("id", task_id).eq("organization_id", org_id).execute()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=internal_error_detail("Task deletion failed", exc))


# ── Check 16 — Long shift live monitor ────────────────────────────────────────


@router.get("/monitor/live")
async def get_long_shift_monitor_live(
    current_user: dict = Depends(get_current_user),
):
    """Long-shift engagement dashboard data (poll every 30s)."""
    _require_coordinator(current_user)
    shifts = await get_live_shifts(current_user)
    long_shifts = []
    green = amber = red = 0
    scores: list[int] = []

    for shift in shifts:
        eng = shift.get("engagement") or {}
        if not eng.get("is_long_shift"):
            continue
        status = str(eng.get("engagement_status") or "GREEN")
        if status == "GREEN":
            green += 1
        elif status == "AMBER":
            amber += 1
        else:
            red += 1
        score = eng.get("engagement_score")
        if score is not None:
            scores.append(int(score))
        long_shifts.append({
            "session_id": eng.get("session_id"),
            "shift_id": shift.get("id"),
            "worker_name": shift.get("worker_name"),
            "participant_name": shift.get("participant_name"),
            "started_at": shift.get("clocked_in_at"),
            "duration_secs": eng.get("duration_secs"),
            "current_gap_secs": eng.get("current_gap_secs"),
            "status": status,
            "checkins_completed": eng.get("checkins_completed"),
            "checkins_required": eng.get("checkins_required"),
            "next_checkin_due_secs": eng.get("next_checkin_due_secs"),
            "break_logged": eng.get("break_logged"),
            "break_compliant": eng.get("break_compliant"),
            "engagement_score": eng.get("engagement_score"),
            "coordinator_alerted": any(
                a.get("alert_type", "").startswith("long_shift_gap")
                for a in (shift.get("alerts") or [])
            ),
            "last_activity_type": eng.get("last_activity_type"),
            "last_activity_at": eng.get("last_activity_at"),
        })

    return {
        "active_long_shifts": long_shifts,
        "summary": {
            "total_active": len(long_shifts),
            "green_count": green,
            "amber_count": amber,
            "red_count": red,
            "avg_engagement_score": round(sum(scores) / len(scores)) if scores else None,
        },
    }


@router.get("/monitor/engagement-summary")
async def get_engagement_summary(
    start_date: Optional[str] = Query(None),
    end_date: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    """Engagement score distribution for coordinator dashboard heatmap."""
    org_id = _require_coordinator(current_user)
    from ..services.long_shift_service import get_engagement_summary

    return get_engagement_summary(org_id, start_date=start_date, end_date=end_date)


@router.get("/audit-pack/engagement")
async def get_audit_engagement_pack(
    start_date: Optional[str] = Query(None),
    end_date: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    """Check 16 audit pack sections: engagement log, KPI, billable reconciliation."""
    org_id = _require_coordinator(current_user)
    from ..services.long_shift_service import get_audit_engagement_pack

    return get_audit_engagement_pack(org_id, start_date=start_date, end_date=end_date)


# ── Training & Induction (CARECLIQV2-289 coordinator surface) ─────────────────

@router.post("/training-module-covers")
async def upload_training_cover(file: UploadFile = File(...), current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services.training_cover_service import upload_cover, MAX_COVER_BYTES
    content = await file.read(MAX_COVER_BYTES + 1)
    return upload_cover(org_id, content, file.content_type or "")


class TrainingModuleBody(BaseModel):
    material_layout: Literal["list", "cards"] = "list"
    learning_steps: list[str] = Field(default_factory=list, max_length=30)
    estimated_minutes: Optional[int] = Field(default=None, ge=1, le=1440)

    cover_color: Optional[str] = None
    cover_path: Optional[str] = None
    title: str
    description: Optional[str] = None
    linked_credential_type: Optional[str] = None
    requires_certification: bool = False
    auto_assign_on_hire: bool = False


class TrainingModuleUpdateBody(BaseModel):
    material_layout: Literal["list", "cards"] = "list"
    learning_steps: list[str] = Field(default_factory=list, max_length=30)
    estimated_minutes: Optional[int] = Field(default=None, ge=1, le=1440)

    cover_color: Optional[str] = None
    cover_path: Optional[str] = None
    title: Optional[str] = None
    description: Optional[str] = None
    linked_credential_type: Optional[str] = None
    requires_certification: Optional[bool] = None
    auto_assign_on_hire: Optional[bool] = None
    is_active: Optional[bool] = None


class TrainingModuleLockBody(BaseModel):
    is_locked: bool
    lock_reason: Optional[str] = None


@router.patch("/training-modules/{module_id}/lock")
async def set_training_module_lock(module_id: str, body: TrainingModuleLockBody,
                                   current_user: dict = Depends(get_current_user)):
    if not is_managing_director(current_user) and not has_active_grant(
        current_user, "lock_training_module", get_supabase_admin()
    ):
        raise HTTPException(status_code=403, detail="Managing Director access required.")
    org_id = _require_org_read(current_user)
    from ..services.worker_training_service import update_training_module
    reason = (body.lock_reason or "").strip()[:500] if body.is_locked else None
    return update_training_module(org_id, module_id, {"is_locked": body.is_locked, "lock_reason": reason})


class TrainingResourceBody(BaseModel):
    title: str
    resource_type: str
    external_url: Optional[str] = None
    storage_path: Optional[str] = None
    sort_order: int = 0


@router.post("/training-modules/{module_id}/resources/upload")
async def upload_training_material(module_id: str, file: UploadFile = File(...),
                                   title: str = Form(...), sort_order: int = Form(0),
                                   resource_id: Optional[str] = Form(None),
                                   current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services.training_material_service import upload_material, MAX_MATERIAL_BYTES
    content = await file.read(MAX_MATERIAL_BYTES + 1)
    return upload_material(org_id, module_id, title, content, file.content_type or "", sort_order, resource_id)


@router.get("/training-modules/{module_id}/resources/{resource_id}/access")
async def coordinator_material_access(module_id: str, resource_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services.training_material_service import material_access_url
    return material_access_url(org_id, module_id, resource_id)


@router.post("/training-modules/{module_id}/resources")
async def create_training_resource(module_id: str, body: TrainingResourceBody,
                                   current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services.worker_training_service import manage_training_resource
    return manage_training_resource(org_id, module_id, body.model_dump())


@router.patch("/training-modules/{module_id}/resources/{resource_id}")
async def update_training_resource(module_id: str, resource_id: str, body: TrainingResourceBody,
                                   current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services.worker_training_service import manage_training_resource
    return manage_training_resource(org_id, module_id, body.model_dump(), resource_id)


@router.delete("/training-modules/{module_id}/resources/{resource_id}")
async def delete_training_resource(module_id: str, resource_id: str,
                                   current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services.worker_training_service import manage_training_resource
    return manage_training_resource(org_id, module_id, None, resource_id)


class TrainingAssignBody(BaseModel):
    training_module_id: str
    title: str
    related_incident_id: Optional[str] = None


class TrainingReviewBody(BaseModel):
    approved: bool
    rejection_reason: Optional[str] = None


@router.get("/training-modules")
async def coordinator_list_training_modules(current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    return training.list_training_modules(org_id)


@router.post("/training-modules")
async def coordinator_create_training_module(
    body: TrainingModuleBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    return training.create_training_module(
        organization_id=org_id,
        created_by=get_user_id(current_user),
        title=body.title,
        description=body.description,
        linked_credential_type=body.linked_credential_type,
        requires_certification=body.requires_certification,
        auto_assign_on_hire=body.auto_assign_on_hire,
        cover_color=body.cover_color,
        cover_path=body.cover_path,
        material_layout=body.material_layout,
        learning_steps=body.learning_steps,
        estimated_minutes=body.estimated_minutes,
    )


@router.patch("/training-modules/{module_id}")
async def coordinator_update_training_module(
    module_id: str,
    body: TrainingModuleUpdateBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    return training.update_training_module(
        organization_id=org_id,
        module_id=module_id,
        updates=body.model_dump(exclude_unset=True),
    )


class InductionItemBody(BaseModel):
    title: str
    description: Optional[str] = None
    content_url: Optional[str] = None
    is_mandatory: bool = True
    sort_order: int = 0


class InductionItemUpdateBody(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    content_url: Optional[str] = None
    is_mandatory: Optional[bool] = None
    sort_order: Optional[int] = None
    is_active: Optional[bool] = None


@router.get("/induction-items")
async def coordinator_list_induction_items(current_user: dict = Depends(get_current_user)):
    org_id = _require_coordinator(current_user)
    from ..services import induction_service

    return induction_service.list_induction_items(org_id)


@router.post("/induction-items")
async def coordinator_create_induction_item(
    body: InductionItemBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    from ..services import induction_service

    return induction_service.create_induction_item(
        organization_id=org_id,
        created_by=get_user_id(current_user),
        title=body.title,
        description=body.description,
        content_url=body.content_url,
        is_mandatory=body.is_mandatory,
        sort_order=body.sort_order,
    )


@router.patch("/induction-items/{item_id}")
async def coordinator_update_induction_item(
    item_id: str,
    body: InductionItemUpdateBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_coordinator(current_user)
    from ..services import induction_service

    return induction_service.update_induction_item(
        organization_id=org_id,
        item_id=item_id,
        updates=body.model_dump(exclude_unset=True),
    )


@router.get("/workers/{worker_id}/induction")
async def coordinator_get_worker_induction(worker_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services import induction_service

    return induction_service.get_my_induction_progress(worker_id, org_id)


@router.get("/team-training-status")
async def coordinator_team_training_status(current_user: dict = Depends(get_current_user)):
    """Per-worker assigned/completed/pending-review training counts, for list badges."""
    org_id = _require_coordinator(current_user)
    from ..services import worker_training_service as training

    return training.team_training_summary(org_id)


@router.get("/training-completions/pending")
async def coordinator_pending_training_completions(current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    return training.list_pending_completions(org_id)


@router.patch("/training-completions/{completion_id}/review")
async def coordinator_review_training_completion(
    completion_id: str,
    body: TrainingReviewBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    return await training.review_training_completion(
        completion_id,
        coordinator_id=get_user_id(current_user),
        organization_id=org_id,
        approved=body.approved,
        rejection_reason=body.rejection_reason,
    )


@router.get("/workers/{worker_id}/training-assignments")
async def coordinator_list_worker_training(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    recommendations = training.list_worker_recommendations(worker_id, org_id)
    history = training.list_training_history(worker_id)
    return {"recommendations": recommendations, "history": history}


@router.post("/workers/{worker_id}/training-assignments")
async def coordinator_assign_training(
    worker_id: str,
    body: TrainingAssignBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    return training.recommend_training_module(
        worker_id=worker_id,
        coordinator_id=get_user_id(current_user),
        organization_id=org_id,
        training_module_id=body.training_module_id,
        title=body.title,
        related_incident_id=body.related_incident_id,
    )


@router.delete("/training-assignments/{recommendation_id}")
async def coordinator_dismiss_training_assignment(
    recommendation_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_training_service as training

    training.dismiss_training_recommendation(recommendation_id, org_id)
    return {"ok": True}


# ── Worker onboarding documents (offer letter, service agreement, other) ───

@router.get("/workers/{worker_id}/onboarding-documents")
async def coordinator_list_worker_onboarding_documents(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_onboarding_documents_service as onboarding_docs

    return onboarding_docs.list_worker_documents(worker_id, org_id)


@router.post("/workers/{worker_id}/onboarding-documents", status_code=status.HTTP_201_CREATED)
async def coordinator_upload_worker_onboarding_document(
    worker_id: str,
    document_type: str = Form(...),
    title: str = Form(...),
    notes: str | None = Form(None),
    file: UploadFile | None = File(None),
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_onboarding_documents_service as onboarding_docs

    record = onboarding_docs.create_document_record(
        worker_id=worker_id,
        organization_id=org_id,
        document_type=document_type,
        title=title,
        notes=notes,
        uploaded_by=get_user_id(current_user),
    )
    if file is not None and file.filename:
        content_type = file.content_type or ""
        raw = await file.read()
        record = await onboarding_docs.upload_document_file(record["id"], org_id, raw, content_type)
    return record


@router.delete("/onboarding-documents/{document_id}", status_code=204)
async def coordinator_delete_worker_onboarding_document(
    document_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    from ..services import worker_onboarding_documents_service as onboarding_docs

    onboarding_docs.delete_document(document_id, org_id)
    return None


# ── Coordinator travel management ─────────────────────────────────────────────
# Reviews/approves what workers submit via worker_travel.py; the per-org
# mileage rate here is what get_org_mileage_rate_cents() (worker.py's
# mileage-estimate flow) reads back.

class TravelSettingsUpdateBody(BaseModel):
    mileage_rate_cents: int


class TravelSubmissionActionBody(BaseModel):
    approve: bool
    rejection_reason: Optional[str] = None
    mark_paid: bool = False


@router.get("/travel/settings")
async def get_coordinator_travel_settings(current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    return travel_expense_service.get_org_travel_settings(org_id)


@router.put("/travel/settings")
async def update_coordinator_travel_settings(
    body: TravelSettingsUpdateBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return travel_expense_service.set_org_mileage_rate_cents(
        org_id, body.mileage_rate_cents, get_user_id(current_user)
    )


@router.get("/travel/submissions")
async def list_coordinator_travel_submissions(current_user: dict = Depends(get_current_user)):
    org_id = _require_org_read(current_user)
    return {"submissions": travel_expense_service.list_pending_for_coordinator(org_id)}


@router.post("/travel/submissions/{submission_id}/action")
async def action_coordinator_travel_submission(
    submission_id: str,
    body: TravelSubmissionActionBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return travel_expense_service.action_submission(
        submission_id,
        get_user_id(current_user),
        org_id,
        approve=body.approve,
        rejection_reason=body.rejection_reason,
        mark_paid=body.mark_paid,
    )


class TravelMarkPaidBody(BaseModel):
    expense_ids: list[str]


@router.get("/travel/to-pay")
async def list_coordinator_travel_to_pay(current_user: dict = Depends(get_current_user)):
    """Approved claims still to be paid with wages, and the latest paid."""
    from ..services import travel_pay_service

    org_id = _require_org_read(current_user)
    return {"to_pay": travel_pay_service.to_pay(org_id), "paid": travel_pay_service.recently_paid(org_id)}


@router.post("/travel/mark-paid")
async def mark_coordinator_travel_paid(body: TravelMarkPaidBody, current_user: dict = Depends(get_current_user)):
    """Paid some other way (outside the Payroll page)."""
    from ..services import travel_pay_service

    org_id = _require_org_read(current_user)
    return {"marked_paid": travel_pay_service.mark_paid(org_id, body.expense_ids[:500], "manual")}


# ── Coordinator evidence / signature review ───────────────────────────────────
# Org-wide mirrors of the worker-side evidence-metadata and shift-sign
# endpoints in worker.py — a coordinator reviews every worker's records in
# their org, not just their own.

class EvidenceDeleteBody(BaseModel):
    reason: str


def _session_org_or_404(session_id: str, org_id: str) -> None:
    try:
        resp = (
            get_supabase_admin()
            .table("sessions")
            .select("id, organization_id")
            .eq("id", session_id)
            .maybe_single()
            .execute()
        )
        session = resp.data if resp else None
    except Exception:
        session = None
    if not session or str(session.get("organization_id")) != str(org_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")


def _shift_org_or_404(shift_id: str, org_id: str) -> None:
    try:
        resp = (
            get_supabase_admin()
            .table("shifts")
            .select("id, organization_id")
            .eq("id", shift_id)
            .maybe_single()
            .execute()
        )
        shift = resp.data if resp else None
    except Exception:
        shift = None
    if not shift or str(shift.get("organization_id")) != str(org_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift not found")


@router.get("/sessions/{session_id}/evidence-metadata")
async def coordinator_list_evidence_metadata(
    session_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    _session_org_or_404(session_id, org_id)
    items = compliance_evidence_service.list_session_evidence_metadata(session_id, org_id)
    return {"evidence": items}


@router.get("/shifts/{shift_id}/signature")
async def coordinator_get_shift_signature(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    _shift_org_or_404(shift_id, org_id)
    signature = shift_signature_service.get_shift_signature(shift_id)
    if not signature:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Signature not found")
    return signature


@router.delete("/evidence/{evidence_id}")
async def coordinator_delete_evidence_route(
    evidence_id: str,
    body: EvidenceDeleteBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    try:
        return compliance_evidence_service.coordinator_delete_evidence(
            evidence_id, get_user_id(current_user), org_id, body.reason
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.get("/shifts/{shift_id}/audit-log")
async def coordinator_get_shift_audit_log(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return {"entries": compliance_evidence_service.list_shift_audit_log(shift_id, org_id)}


@router.get("/shifts/{shift_id}/audit-log/export")
async def coordinator_export_shift_audit_log_csv(
    shift_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    filename, csv_content = compliance_evidence_service.export_shift_evidence_audit_csv(shift_id, org_id)
    return Response(
        content=csv_content,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ── Coordinator schedule-request review ───────────────────────────────────────

class ScheduleRequestResolveBody(BaseModel):
    status: str
    coordinator_notes: Optional[str] = None


@router.get("/schedule-requests")
async def list_coordinator_schedule_requests(
    status_filter: Optional[str] = Query(None, alias="status"),
    request_type: Optional[str] = None,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    requests = schedule_request_service.list_requests(
        organization_id=org_id,
        request_type=request_type,
        status=status_filter,
        coordinator=True,
    )
    return {"requests": requests}


@router.patch("/schedule-requests/{request_id}")
async def resolve_coordinator_schedule_request(
    request_id: str,
    body: ScheduleRequestResolveBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return schedule_request_service.resolve_request(
        request_id,
        org_id,
        get_user_id(current_user),
        status=body.status,
        coordinator_notes=body.coordinator_notes,
    )


@router.post("/workers/{worker_id}/availability/request-update")
async def request_worker_availability_update(
    worker_id: str,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    _require_worker_in_org(worker_id, org_id)
    now = datetime.now(timezone.utc).isoformat()
    await notify_worker(
        user_id=worker_id,
        org_id=org_id,
        event="availability_update_requested",
        title="Please update your availability",
        message="Your coordinator has asked you to review and update your availability settings.",
        reference_key=f"availability_update_requested:{worker_id}:{now}",
        severity="medium",
        action_url=f"{settings.frontend_base_url.rstrip('/')}/worker/availability",
    )
    return {"ok": True}


# ── Coordinator shift feedback ────────────────────────────────────────────────

class ShiftFeedbackBody(BaseModel):
    strengths: str
    areas_to_improve: str
    action_items: str
    tag_ids: Optional[list[str]] = None


@router.post("/shifts/{shift_id}/feedback")
async def submit_coordinator_shift_feedback(
    shift_id: str,
    body: ShiftFeedbackBody,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return await shift_feedback_service.submit_shift_feedback(
        coordinator_id=get_user_id(current_user),
        organization_id=org_id,
        shift_id=shift_id,
        strengths=body.strengths,
        areas_to_improve=body.areas_to_improve,
        action_items=body.action_items,
        tag_ids=body.tag_ids,
    )


@router.get("/feedback/tags")
async def get_coordinator_feedback_tags(
    category: Optional[str] = None,
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return {"tags": shift_feedback_service.list_feedback_tags(org_id, category)}


@router.get("/feedback/acknowledgement-rate")
async def get_coordinator_feedback_acknowledgement_rate(
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_org_read(current_user)
    return shift_feedback_service.coordinator_acknowledgement_rate(org_id)
