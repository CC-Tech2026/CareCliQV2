"""Participant Onboarding Board API (MD-only) — Enquiry -> Screening ->
Meet & Greet -> Service Agreement -> Active/Inactive. See
participant_intake_service for the pipeline rules (reason-required
transitions, activation creating a real participant record).
"""

from __future__ import annotations

import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from ..core.access import (
    get_user_organization_id,
    has_org_wide_access,
    is_managing_director,
    practice_admin_active,
)
from ..core.security import get_current_user
from ..services import meet_greet_summary_service, participant_service
from ..services import participant_intake_service as svc
from ..services.organization_branding_service import get_branding
from ..services.ai_usage_guard import limit_ai_requests

router = APIRouter(prefix="/participant-intakes", tags=["participant-intake"])


def _require_md(current_user: dict) -> str:
    if not is_managing_director(current_user):
        raise HTTPException(status_code=403, detail="Managing Director access required.")
    org_id = current_user.get("organization_id")
    if not org_id:
        raise HTTPException(status_code=403, detail="Organization membership required.")
    return org_id


def _require_board(current_user: dict) -> str:
    """The onboarding board: the managing director, and the practice
    coordinator (practice_admin) where the practice has switched the role on.
    The Meet & Greet recording and its summary stay the director's."""
    if practice_admin_active(current_user):
        org_id = get_user_organization_id(current_user)
        if org_id:
            return org_id
    return _require_md(current_user)


# What was said at the Meet & Greet (the recording and the summary built
# from it) is about the person's needs and history, so a practice
# coordinator doesn't get it. The board itself works without it.
_CONVERSATION_FIELDS = (
    "meet_greet_summary",
    "meet_greet_recording_path",
    "meet_greet_recording_url",
)


def _for_viewer(row: Any, current_user: dict) -> Any:
    if not isinstance(row, dict) or not practice_admin_active(current_user):
        return row
    return {k: v for k, v in row.items() if k not in _CONVERSATION_FIELDS}


async def _tell_practice_coordinators(org_id: str, intake: Any, added_by: Optional[str]) -> None:
    """A new referral alert for the practice's coordinators. Never holds up
    or fails the referral itself."""
    try:
        from ..services.practice_admin_alerts import notify_new_referral

        await notify_new_referral(org_id, intake, added_by=added_by)
    except Exception:
        pass


# ── Public referral form ─────────────────────────────────────────────────────
# Families and referrers aren't CareCliQ users, so these two routes take no
# auth. The organisation comes from the link the provider shares
# (/participant-referral?org=<id>); a referral lands on that provider's
# Onboarding board as an Enquiry. Previously the form saved referrals to the
# referrer's own browser storage, so they never reached the provider.

_PUBLIC_MAX_REFERRALS = 5
_PUBLIC_WINDOW_SECONDS = 600.0
_public_referrals: dict[str, list[float]] = defaultdict(list)


def _check_referral_rate_limit(ip: str) -> None:
    now = time.monotonic()
    recent = [t for t in _public_referrals[ip] if t > now - _PUBLIC_WINDOW_SECONDS]
    if len(recent) >= _PUBLIC_MAX_REFERRALS:
        _public_referrals[ip] = recent
        raise HTTPException(status_code=429, detail="Too many referrals from this connection. Please try again later.")
    recent.append(now)
    _public_referrals[ip] = recent


def _public_org(org_id: str) -> dict[str, Any]:
    try:
        uuid.UUID(org_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="This referral link isn't valid.")
    try:
        return get_branding(org_id)
    except HTTPException as exc:
        if exc.status_code == 404:
            raise HTTPException(status_code=404, detail="This referral link isn't valid.") from exc
        raise


class PublicReferralBody(BaseModel):
    full_name: str = Field(min_length=1, max_length=200)
    service_category: Literal["aged_care", "disability"] = "disability"
    date_of_birth: str = Field(min_length=8, max_length=10)
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=254)
    ndis_number: str = Field(default="", max_length=20)
    primary_disability: str = Field(default="", max_length=500)
    support_needs: str = Field(default="", max_length=4000)
    service_hours_required: Optional[float] = Field(default=None, ge=0, le=168)
    referrer_name: str = Field(min_length=1, max_length=200)
    referrer_relationship: str = Field(default="", max_length=60)
    referrer_phone: str = Field(default="", max_length=40)
    referrer_email: str = Field(default="", max_length=254)
    # Honeypot: hidden from people, filled in by bots.
    website: str = Field(default="", max_length=200)


@router.get("/public/{org_id}")
async def public_referral_provider(org_id: str):
    """The provider a referral link belongs to, so the form can name them."""
    branding = _public_org(org_id)
    return {"display_name": branding.get("display_name"), "logo_url": branding.get("logo_url")}


@router.post("/public/{org_id}", status_code=201)
async def submit_public_referral(org_id: str, body: PublicReferralBody, request: Request):
    _public_org(org_id)
    _check_referral_rate_limit(request.client.host if request.client else "unknown")
    if body.website.strip():
        # Looks like a bot; answer as if accepted so it doesn't retry.
        return {"received": True}

    referrer = {
        "name": body.referrer_name.strip(),
        "relationship": body.referrer_relationship.strip(),
        "phone": body.referrer_phone.strip(),
        "email": body.referrer_email.strip(),
    }
    notes = [f"Referred by {referrer['name']}" + (f" ({referrer['relationship']})" if referrer["relationship"] else "")]
    contact = " · ".join(v for v in (referrer["phone"], referrer["email"]) if v)
    if contact:
        notes.append(f"Referrer contact: {contact}")
    if body.support_needs.strip():
        notes.append(f"Support needs: {body.support_needs.strip()}")
    web_intake = {
        "submitted_at": datetime.now(timezone.utc).isoformat(),
        "submitted_by": referrer["name"],
        "date_of_birth": body.date_of_birth.strip(),
        "referral_source": "online_form",
        "presenting_needs": [body.primary_disability.strip()] if body.primary_disability.strip() else [],
        "notes": "\n".join(notes),
        "referrer": referrer,
    }
    intake = svc.create_intake(
        organization_id=org_id,
        created_by=None,
        full_name=body.full_name,
        ndis_number=body.ndis_number,
        email=body.email,
        phone=body.phone,
        source="online_form",
        service_category=body.service_category,
        service_hours_required=body.service_hours_required,
        web_intake=web_intake,
    )
    await _tell_practice_coordinators(org_id, intake, None)
    # Don't echo the stored record back to an unauthenticated caller.
    return {"received": True}


class IntakeCreateBody(BaseModel):
    full_name: str
    ndis_number: str = ""
    email: str = ""
    phone: str = ""
    source: str = "coordinator_referral"
    service_category: Optional[str] = None
    service_hours_required: Optional[float] = None
    web_intake: dict[str, Any] = {}


@router.get("")
async def list_intakes(current_user: dict = Depends(get_current_user)):
    org_id = _require_board(current_user)
    return [_for_viewer(row, current_user) for row in svc.list_intakes(org_id)]


@router.post("", status_code=201)
async def create_intake(body: IntakeCreateBody, current_user: dict = Depends(get_current_user)):
    """A new enquiry on the onboarding board. New participants join only
    through onboarding, so support coordinators can add one too; the
    managing director takes it from there."""
    if is_managing_director(current_user) or practice_admin_active(current_user):
        org_id = _require_board(current_user)
    elif has_org_wide_access(current_user) and get_user_organization_id(current_user):
        org_id = get_user_organization_id(current_user)
    else:
        raise HTTPException(status_code=403, detail="Support coordinator or managing director access required.")
    intake = svc.create_intake(
        organization_id=org_id,
        created_by=current_user.get("sub") or current_user.get("id"),
        full_name=body.full_name,
        ndis_number=body.ndis_number,
        email=body.email,
        phone=body.phone,
        source=body.source,
        service_category=body.service_category,
        service_hours_required=body.service_hours_required,
        web_intake=body.web_intake,
    )
    await _tell_practice_coordinators(org_id, intake, current_user.get("sub") or current_user.get("id"))
    return _for_viewer(intake, current_user)


@router.patch("/{intake_id}")
async def update_intake(intake_id: str, body: dict[str, Any], current_user: dict = Depends(get_current_user)):
    org_id = _require_board(current_user)
    if practice_admin_active(current_user) and any(k in body for k in _CONVERSATION_FIELDS):
        raise HTTPException(status_code=403, detail="The Meet & Greet summary is the managing director's.")
    return _for_viewer(await svc.update_intake(intake_id, org_id, body, current_user), current_user)


@router.post("/{intake_id}/meet-greet/recording", status_code=201)
async def upload_meet_greet_recording(
    intake_id: str,
    session_id: str = Form(...),
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user),
):
    org_id = _require_md(current_user)
    raw = await file.read()
    return svc.upload_meet_greet_recording(intake_id, org_id, session_id, raw, file.content_type or "")


# ── Meet & Greet summary ─────────────────────────────────────────────────
# The conversation by topic, every point tied to what was said, and the
# supports asked for, which draft the service agreement.


class SummaryLineReview(BaseModel):
    action: Literal["include", "dismiss"]


@router.post("/{intake_id}/meet-greet/summary", dependencies=[Depends(limit_ai_requests("ai-actions", 30, 1500))])
async def summarise_meet_greet(intake_id: str, current_user: dict = Depends(get_current_user)):
    org_id = _require_md(current_user)
    intake = svc.get_intake(intake_id, org_id)
    return meet_greet_summary_service.summarise(intake, current_user.get("sub") or current_user.get("id"))


@router.post("/{intake_id}/meet-greet/summary/lines/{line_id}", dependencies=[Depends(limit_ai_requests("ai-actions", 30, 1500))])
async def review_meet_greet_line(
    intake_id: str, line_id: str, body: SummaryLineReview, current_user: dict = Depends(get_current_user),
):
    """Something said that the summary doesn't cover: include it word for
    word, or dismiss it as not about the person."""
    org_id = _require_md(current_user)
    return meet_greet_summary_service.review_line(svc.get_intake(intake_id, org_id), line_id, body.action)


@router.get("/by-participant/{participant_id}/meet-greet-summary")
async def participant_meet_greet_summary(participant_id: str, current_user: dict = Depends(get_current_user)):
    """The summary from the participant's onboarding, on their record once
    they're active. None when they didn't come through onboarding."""
    if not has_org_wide_access(current_user):
        raise HTTPException(status_code=403, detail="Support coordinator or managing director access required.")
    if not await participant_service.get_participant_by_id(participant_id, current_user):
        raise HTTPException(status_code=404, detail="Participant not found.")
    return svc.meet_greet_summary_for_participant(participant_id, get_user_organization_id(current_user))
