"""Invitation system — create and accept staff invitations.

Flow:
  1. Managing director calls POST /invitations/create with email + role.
     Support coordinators can still view the invite list (GET /list) and
     deactivate accounts (DELETE /members/{id}), but cannot originate new
     invitations themselves.
  2. Backend stores invite record with a secure token; returns invite_url.
  3. Backend emails the invite link when SMTP is configured; link is also returned.
  4. Staff member opens /accept-invite?token=X in browser.
  5. Frontend calls GET /invitations/validate/{token} to show org + role info.
  6. Staff member sets their name + password.
  7. Frontend calls POST /invitations/accept/{token} — backend creates the user,
     links them to the organization, and returns an access_token so they are
     immediately logged in.
"""
from __future__ import annotations

import hashlib
import logging
import secrets
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Optional

import uuid
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from pydantic import BaseModel

from ..core.access import has_active_grant
from ..core.config import settings
from ..core.security import create_access_token, get_current_user
from ..api.security import require_recent_reauth
from ..services.branch_service import member_branch_id
from ..services.email_service import queue_invitation_email, queue_invite_verification_email
from ..services.employee_id_service import generate_employee_id
from ..services.password_policy import auth_password_error, validate_password_policy
from ..services.supabase_client import get_supabase_admin
from ..services import audit_service, member_roles, webhook_service

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/invitations", tags=["invitations"])

# ---------------------------------------------------------------------------
# Rate limiter for the public short-code lookup (10 attempts / 60s per IP).
# short_code is only ~24 bits of entropy (6 hex chars) and a hit returns the
# full invitation token — unlimited guessing would turn that weak code into
# a way to obtain a strong (256-bit) token and self-accept someone else's
# pending invite. Same pattern as auth.py's login rate limiter.
# ---------------------------------------------------------------------------
_lookup_attempts: dict[str, list[float]] = defaultdict(list)
_LOOKUP_RATE_LIMIT_MAX = 10
_LOOKUP_RATE_LIMIT_WINDOW = 60.0


def _check_lookup_rate_limit(ip: str) -> None:
    now = time.monotonic()
    window_start = now - _LOOKUP_RATE_LIMIT_WINDOW
    attempts = [t for t in _lookup_attempts[ip] if t > window_start]
    _lookup_attempts[ip] = attempts
    if len(attempts) >= _LOOKUP_RATE_LIMIT_MAX:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts — please wait 60 seconds",
        )
    _lookup_attempts[ip].append(now)


COORDINATOR_ROLES = frozenset({"support_coordinator", "managing_director"})
VALID_INVITE_ROLES = ("support_worker", "support_coordinator")


def _role_fields(role: str, org_id: str | None) -> dict:
    from .auth import _practice_admin_fields

    return _practice_admin_fields(role, org_id)


# A practice coordinator invites practitioners and other office staff
# (decided 2026-12-02); never support workers' managers' managers.
OFFICE_INVITE_ROLES = ("support_coordinator", "practice_admin")


def roles_user_can_invite(user: dict) -> tuple[str, ...]:
    """The roles this person may invite into their organisation. The
    director: every invitable role and another director. A practice
    coordinator (role on): practitioners and practice coordinators. Someone
    with the director's temporary staff-invitations grant: the usual roles,
    never a director. Everyone else: none."""
    from ..core.access import practice_admin_active

    org_id = user.get("organization_id")
    if not org_id:
        return ()
    base = invite_roles_for(org_id)
    role = user.get("role")
    if role == "managing_director":
        return (*base, "managing_director")
    if role == "practice_admin":
        return tuple(r for r in OFFICE_INVITE_ROLES if r in base) if practice_admin_active(user) else ()
    if has_active_grant(user, "staff_invitations", get_supabase_admin()):
        return base
    return ()


def invite_roles_for(org_id: str | None) -> tuple[str, ...]:
    """Roles this organisation can invite or move someone into. The practice
    coordinator (practice_admin) only while the organisation's switch is on;
    read fresh, not from the minute-long cache, since this grants a role."""
    from ..services import practice_admin_settings

    if practice_admin_settings.is_enabled(org_id, use_cache=False):
        return (*VALID_INVITE_ROLES, "practice_admin")
    return VALID_INVITE_ROLES


_INVITE_ROLE_TO_ACCOUNT_TYPE: dict[str, str] = {
    "support_worker":     "independent_worker",
    "support_coordinator": "small_provider",
    "practice_admin":     "small_provider",
    # Only ever inserted by the Stripe signup webhook (platform_billing_service),
    # never reachable through POST /invitations/create — VALID_INVITE_ROLES there
    # deliberately doesn't include this, so an existing org can't invite a second MD.
    "managing_director":  "managing_director",
}


# ---------------------------------------------------------------------------
# Request / response models
# ---------------------------------------------------------------------------

class InviteCreateRequest(BaseModel):
    email: str
    role: str = "support_worker"
    onboarding_id: str | None = None


class InviteAcceptRequest(BaseModel):
    full_name: str
    password: str


class InviteVerifyCodeRequest(BaseModel):
    code: str


class InviteRequestBody(BaseModel):
    full_name: str
    email: str
    organization_id: str | None = None
    organization_name: str | None = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Only support workers use the CareCliQ app, so only their invitations get a
# 6-digit join code. Everyone else (coordinators, directors, practice
# coordinators) sets up on the website from the emailed link. A code is also
# the weak way in (a hit returns the invitation's token), so office
# invitations, which open the most, never have one.
APP_JOIN_ROLES = frozenset({"support_worker"})


def uses_join_code(role: Optional[str]) -> bool:
    return role in APP_JOIN_ROLES


def join_code_for(supabase, role: Optional[str]) -> Optional[str]:
    """A 6-digit app join code for a support worker's invitation, else None."""
    return _generate_short_code(supabase) if uses_join_code(role) else None


def _generate_short_code(supabase) -> str:
    """Return a unique 6-digit join code for pending invites."""
    for _ in range(20):
        code = f"{secrets.randbelow(1_000_000):06d}"
        try:
            existing = (
                supabase.table("invitations")
                .select("id")
                .eq("short_code", code)
                .is_("accepted_at", "null")
                .limit(1)
                .execute()
            )
            if not existing.data:
                return code
        except Exception:
            return code
    return secrets.token_hex(3)[:6].upper()


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _hash_code(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _get_valid_invite(supabase, token: str) -> dict:
    result = (
        supabase.table("invitations")
        .select("*")
        .eq("token", token)
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Invitation not found")
    invite = result.data[0]
    if invite.get("accepted_at"):
        raise HTTPException(status_code=410, detail="This invitation has already been accepted")
    if _parse_iso(invite["expires_at"]) < _now_utc():
        raise HTTPException(status_code=410, detail="This invitation has expired")
    return invite


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/create", status_code=201)
async def create_invite(
    body: InviteCreateRequest,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user: dict = Depends(get_current_user),
):
    """Invite someone into the organisation: the director, a practice
    coordinator (practitioners and office staff only), or someone the
    director has given the staff-invitations grant to."""
    allowed_roles = roles_user_can_invite(current_user)
    if not allowed_roles:
        raise HTTPException(status_code=403, detail="Only managing directors can send staff invitations")
    require_recent_reauth(request, current_user)

    org_id = current_user.get("organization_id")
    if not org_id:
        raise HTTPException(
            status_code=400,
            detail="You must belong to an organization to invite staff",
        )

    if body.role not in allowed_roles:
        raise HTTPException(
            status_code=403 if body.role in (*invite_roles_for(org_id), "managing_director") else 400,
            detail=f"You can invite: {', '.join(allowed_roles)}",
        )
    if body.onboarding_id:
        from ..services import employee_onboarding_service as onboarding_svc
        hire = onboarding_svc.get_hire(body.onboarding_id, org_id)
        # "signed" is the first invite; "invited" is a resend (the candidate's original
        # invite expired after 7 days without them logging in — see
        # offer_letter_reminder_service.py's day-7 "hire_invite_expired" notice — or the
        # MD just wants to re-send it). The pending-invite check below still applies: a
        # still-live invite for this email must be revoked first, only an expired one is
        # silently replaced.
        if hire["status"] not in {"signed", "invited"}:
            raise HTTPException(
                status_code=409,
                detail="This hire's offer letter and service agreement must be signed by both sides before sending the login invite.",
            )

    issued = issue_invitation(
        org_id=org_id,
        email=body.email,
        role=body.role,
        invited_by=current_user.get("sub"),
        background_tasks=background_tasks,
        onboarding_id=body.onboarding_id,
    )
    if body.role == "managing_director":
        try:
            await audit_service.log_action(
                action_type="invitation.director_invited",
                entity_type="invitation",
                entity_id=str(issued.get("id")),
                user_id=current_user.get("sub"),
                organization_id=str(org_id),
                details={"email": issued.get("email")},
            )
        except Exception:
            logger.warning("director invite audit failed for org %s", org_id)
    return issued


def issue_invitation(
    *,
    org_id: str,
    email: str,
    role: str,
    invited_by: str | None,
    background_tasks: BackgroundTasks,
    onboarding_id: str | None = None,
) -> dict:
    """Create the invitation row and email it. Shared by the organisation's
    own invite (create_invite) and the CareCliQ admin console. The caller
    has already checked who may invite which role."""
    token = secrets.token_hex(32)
    expires_at = (_now_utc() + timedelta(days=7)).isoformat()
    email = email.lower().strip()

    try:
        supabase = get_supabase_admin()

        # Check for an existing pending invite for this email + org
        existing = (
            supabase.table("invitations")
            .select("id, accepted_at, expires_at")
            .eq("organization_id", org_id)
            .eq("email", email)
            .is_("accepted_at", "null")
            .execute()
        )
        if existing.data:
            ex = existing.data[0]
            ex_expires = _parse_iso(ex["expires_at"])
            # For the general "invite a new team member" flow, a still-live invite must be
            # revoked explicitly first — two people getting two different valid links for
            # the same email would be confusing. For the hire-specific "resend this
            # candidate's login invite" flow (onboarding_id set), clicking Resend on their
            # record IS the explicit confirmation — silently replace it instead of making
            # the MD go find and revoke the old one first.
            if ex_expires > _now_utc() and not onboarding_id:
                raise HTTPException(
                    status_code=409,
                    detail=f"A pending invitation for {email} already exists. Revoke it first or wait for it to expire.",
                )
            supabase.table("invitations").delete().eq("id", ex["id"]).execute()

        short_code = join_code_for(supabase, role)
        result = supabase.table("invitations").insert({
            "organization_id": org_id,
            "invited_by": invited_by,
            "email": email,
            "role": role,
            "token": token,
            "short_code": short_code,
            "expires_at": expires_at,
            "onboarding_id": onboarding_id,
        }).execute()

        if not result.data:
            raise HTTPException(status_code=500, detail="Failed to create invitation")

        invite = result.data[0]

        if onboarding_id:
            supabase.table("employee_onboarding").update({
                "status": "invited",
                "invitation_id": invite["id"],
                "invited_at": _now_utc().isoformat(),
                "invite_reminder_sent_at": None,
                "invite_expired_notified_at": None,
            }).eq("id", onboarding_id).execute()
        invite_url = f"/accept-invite?token={token}"
        full_invite_url = f"{settings.frontend_base_url.rstrip('/')}{invite_url}"
        organization_name = None
        logo_url = None
        brand_accent_color = None
        try:
            from ..services import organization_branding_service
            branding = organization_branding_service.get_branding(org_id)
            organization_name = branding.get("display_name")
            logo_url = branding.get("logo_url")
            brand_accent_color = branding.get("brand_accent_color")
        except Exception as org_error:
            logger.debug("Could not load organization branding for invite email: %s", org_error)

        email_delivery = queue_invitation_email(
            background_tasks,
            to_email=email,
            invite_url=full_invite_url,
            organization_name=organization_name,
            role=role,
            short_code=short_code,
            logo_url=logo_url,
            brand_accent_color=brand_accent_color,
        )
        logger.info(
            "Invite created: org=%s email=%s role=%s by=%s email_status=%s",
            org_id[:8],
            email,
            role,
            (invited_by or "carecliq")[:8],
            email_delivery.get("status"),
        )
        return {
            "id": invite["id"],
            "email": invite["email"],
            "role": invite["role"],
            "token": token,
            "short_code": short_code,
            "expires_at": invite["expires_at"],
            "invite_url": invite_url,
            "email_delivery": email_delivery,
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error("issue_invitation error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to create invitation")


@router.get("/list")
async def list_invites(current_user: dict = Depends(get_current_user)):
    """List all pending invitations for the current organization."""
    user_role = current_user.get("role", "")
    if user_role not in COORDINATOR_ROLES and not roles_user_can_invite(current_user):
        raise HTTPException(status_code=403, detail="Access denied")

    org_id = current_user.get("organization_id")
    if not org_id:
        return []

    try:
        supabase = get_supabase_admin()
        result = (
            supabase.table("invitations")
            .select("id, email, role, expires_at, accepted_at, created_at")
            .eq("organization_id", org_id)
            .order("created_at", desc=True)
            .execute()
        )
        return result.data or []
    except Exception as e:
        logger.error("list_invites error: %s", e)
        return []


@router.delete("/revoke/{invite_id}", status_code=204)
async def revoke_invite(invite_id: str, request: Request, current_user: dict = Depends(get_current_user)):
    """Revoke (delete) a pending invitation. A practice coordinator only
    revokes invitations for roles they could have sent."""
    user_role = current_user.get("role", "")
    if user_role not in COORDINATOR_ROLES and not roles_user_can_invite(current_user):
        raise HTTPException(status_code=403, detail="Access denied")
    require_recent_reauth(request, current_user)

    org_id = current_user.get("organization_id")
    if user_role not in COORDINATOR_ROLES:
        found = (
            get_supabase_admin().table("invitations").select("role")
            .eq("id", invite_id).eq("organization_id", org_id).limit(1).execute().data or []
        )
        if found and found[0].get("role") not in roles_user_can_invite(current_user):
            raise HTTPException(status_code=403, detail="Only the director can cancel that invitation.")
    try:
        supabase = get_supabase_admin()
        supabase.table("invitations").delete().eq("id", invite_id).eq("organization_id", org_id).execute()
    except Exception as e:
        logger.error("revoke_invite error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to revoke invitation")


@router.post("/{invite_id}/link")
async def get_invite_link(invite_id: str, request: Request, current_user: dict = Depends(get_current_user)):
    """The sign-up link for one pending invitation, so the office can send it
    another way (a text message, say) when the email doesn't arrive.

    The link is a credential: whoever opens it can set up the account for the
    invited email. So it's never part of /list. It's handed out one invite at
    a time, only to someone who could have sent that invitation (create's own
    rule), after they confirm their password, and only while the invite is
    still usable. Every hand-out is audit-logged.
    """
    can_send = roles_user_can_invite(current_user)
    if not can_send:
        raise HTTPException(status_code=403, detail="Only managing directors can share invitation links")
    require_recent_reauth(request, current_user)

    org_id = current_user.get("organization_id")
    if not org_id:
        raise HTTPException(status_code=404, detail="Invitation not found")

    try:
        result = (
            get_supabase_admin().table("invitations")
            .select("id, email, role, token, short_code, expires_at, accepted_at")
            .eq("id", invite_id)
            .eq("organization_id", org_id)
            .limit(1)
            .execute()
        )
    except Exception as e:
        logger.error("get_invite_link error: %s", e)
        raise HTTPException(status_code=500, detail="Couldn't load that invitation")

    if not result.data:
        raise HTTPException(status_code=404, detail="Invitation not found")
    invite = result.data[0]
    if invite.get("role") not in can_send:
        raise HTTPException(status_code=403, detail="Only the director can share that invitation's link.")
    if invite.get("accepted_at"):
        raise HTTPException(status_code=410, detail="This invitation has already been accepted")
    if _parse_iso(invite["expires_at"]) < _now_utc():
        raise HTTPException(status_code=410, detail="This invitation has expired. Revoke it and send a new one.")

    try:
        await audit_service.log_action(
            action_type="invitation.link_shared",
            entity_type="invitation",
            entity_id=invite["id"],
            user_id=current_user.get("sub"),
            organization_id=org_id,
            details={"email": invite["email"], "role": invite["role"]},
        )
    except Exception:
        logger.warning("Failed to audit invitation link share for %s", invite["id"])

    return {
        "invite_url": f"{settings.frontend_base_url.rstrip('/')}/accept-invite?token={invite['token']}",
        "short_code": invite.get("short_code") if uses_join_code(invite.get("role")) else None,
        "email": invite["email"],
        "expires_at": invite["expires_at"],
    }


@router.get("/organizations")
async def list_joinable_organizations():
    """Public — org picker for mobile invite-request flow."""
    try:
        supabase = get_supabase_admin()
        result = (
            supabase.table("organizations")
            .select("organization_id, organization_name, name")
            .order("organization_name")
            .limit(200)
            .execute()
        )
        rows = result.data or []
        out = []
        for r in rows:
            oid = r.get("organization_id")
            if not oid:
                continue
            label = (
                str(r.get("organization_name") or "").strip()
                or str(r.get("name") or "").strip()
                or "Organisation"
            )
            out.append({"id": str(oid), "organization_name": label})
        out.sort(key=lambda x: x["organization_name"].lower())
        return out
    except Exception as e:
        logger.error("list_joinable_organizations error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to load organisations")


@router.post("/request-invite", status_code=201)
async def request_invite(body: InviteRequestBody):
    """Public — prospective worker asks coordinators to send a staff invite."""
    full_name = (body.full_name or "").strip()
    email = (body.email or "").strip().lower()
    org_id = (body.organization_id or "").strip() or None
    org_name_query = (body.organization_name or "").strip() or None

    if len(full_name) < 2:
        raise HTTPException(status_code=400, detail="Enter your full name")
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(status_code=400, detail="Enter a valid email address")
    if not org_id and not org_name_query:
        raise HTTPException(
            status_code=400,
            detail="Select your organisation so we can notify the right coordinators",
        )

    try:
        supabase = get_supabase_admin()
        org_row = None
        if org_id:
            org_res = (
                supabase.table("organizations")
                .select("organization_id, organization_name, name")
                .eq("organization_id", org_id)
                .limit(1)
                .execute()
            )
            org_row = (org_res.data or [None])[0]
        if not org_row and org_name_query:
            org_res = (
                supabase.table("organizations")
                .select("organization_id, organization_name, name")
                .ilike("organization_name", f"%{org_name_query}%")
                .limit(5)
                .execute()
            )
            rows = org_res.data or []
            if not rows:
                org_res = (
                    supabase.table("organizations")
                    .select("organization_id, organization_name, name")
                    .ilike("name", f"%{org_name_query}%")
                    .limit(5)
                    .execute()
                )
                rows = org_res.data or []
            if len(rows) == 1:
                org_row = rows[0]
            elif len(rows) > 1:
                exact = next(
                    (
                        r
                        for r in rows
                        if str(r.get("organization_name") or r.get("name") or "").lower()
                        == org_name_query.lower()
                    ),
                    None,
                )
                org_row = exact or rows[0]
            else:
                raise HTTPException(
                    status_code=404,
                    detail="Organisation not found. Check the name or ask your coordinator for the exact organisation name.",
                )
        if not org_row:
            raise HTTPException(status_code=404, detail="Organisation not found")

        organization_id = str(org_row.get("organization_id") or org_row.get("id") or "")
        organization_name = (
            str(org_row.get("organization_name") or org_row.get("name") or "").strip()
            or "your organisation"
        )
        if not organization_id:
            raise HTTPException(status_code=404, detail="Organisation not found")

        # Only notify coordinators whose home organisation matches the request.
        # Do not use cross-org organization_members rows (demo seed often dual-links people).
        users_res = (
            supabase.table("users")
            .select("id, role, organization_id")
            .eq("organization_id", organization_id)
            .in_("role", ["support_coordinator", "managing_director"])
            .execute()
        )
        coordinator_ids = [
            str(u["id"])
            for u in (users_res.data or [])
            if u.get("id") and str(u.get("organization_id") or "") == organization_id
        ]
        # De-dupe while preserving order
        coordinator_ids = list(dict.fromkeys(coordinator_ids))

        if not coordinator_ids:
            raise HTTPException(
                status_code=404,
                detail="No coordinator found for that organisation. Contact your provider directly.",
            )

        # One request per email + name + org (anti-spam)
        try:
            existing = (
                supabase.table("staff_invite_requests")
                .select("id")
                .eq("organization_id", organization_id)
                .eq("requester_email_norm", email)
                .eq("requester_full_name_norm", full_name.lower())
                .limit(1)
                .execute()
            )
            if existing.data:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "You’ve already requested an invite for this organisation with this name and email. "
                        "Please wait for your coordinator to send you the invite code."
                    ),
                )
            supabase.table("staff_invite_requests").insert(
                {
                    "organization_id": organization_id,
                    "requester_email": email,
                    "requester_full_name": full_name,
                }
            ).execute()
        except HTTPException:
            raise
        except Exception as dedupe_exc:
            err = str(dedupe_exc).lower()
            if "duplicate" in err or "23505" in err or "unique" in err:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "You’ve already requested an invite for this organisation with this name and email. "
                        "Please wait for your coordinator to send you the invite code."
                    ),
                ) from dedupe_exc
            logger.warning("staff_invite_requests check failed: %s", dedupe_exc)

        from ..services.notification_service import notify_worker
        from ..services.fcm_service import send_fcm_to_user

        title = "Staff invite requested"
        body_text = (
            f"{full_name} ({email}) is asking to join {organization_name}. "
            f"Please send them a staff invitation from Team settings."
        )
        reference_key = f"invite_request:{organization_id}:{email}:{full_name.lower()}"
        notified = 0
        for coordinator_id in coordinator_ids:
            try:
                result = await notify_worker(
                    user_id=coordinator_id,
                    org_id=organization_id,
                    event="invite_request",
                    title=title,
                    message=body_text,
                    reference_key=reference_key,
                    severity="medium",
                    action_url="/team",
                    banner_style="orange",
                    payload={
                        "requester_full_name": full_name,
                        "requester_email": email,
                        "organization_id": organization_id,
                        "organization_name": organization_name,
                    },
                    push_priority="high",
                )
                if result.get("in_app"):
                    notified += 1
            except Exception as notify_exc:
                logger.warning(
                    "invite-request notify failed for %s: %s",
                    coordinator_id[:8],
                    notify_exc,
                )
            try:
                await send_fcm_to_user(
                    coordinator_id,
                    title=title,
                    body=body_text,
                    data={
                        "type": "invite_request",
                        "action_url": "/team",
                        "requester_email": email,
                    },
                    android_channel_id="safety-alerts",
                )
            except Exception as push_exc:
                logger.debug("invite-request fcm failed for %s: %s", coordinator_id[:8], push_exc)

        return {
            "ok": True,
            "organization_name": organization_name,
            "coordinators_notified": notified or len(coordinator_ids),
            "message": (
                f"Your request was sent to coordinators at {organization_name}. "
                "They'll email you an invite code once approved."
            ),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error("request_invite error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to submit invite request")


@router.get("/lookup/{code}")
async def lookup_invite_code(code: str, request: Request):
    """Public — resolve a 6-digit mobile join code to invite preview + token."""
    client_ip = request.client.host if request.client else "unknown"
    _check_lookup_rate_limit(client_ip)
    normalized = (code or "").strip()
    if len(normalized) != 6 or not normalized.isalnum():
        raise HTTPException(status_code=400, detail="Enter the 6-character invite code")

    try:
        supabase = get_supabase_admin()
        result = (
            supabase.table("invitations")
            .select("id, email, role, token, expires_at, accepted_at, organization_id, short_code")
            .eq("short_code", normalized)
            .is_("accepted_at", "null")
            .limit(1)
            .execute()
        )
        if not result.data:
            raise HTTPException(status_code=404, detail="Invite code not found")

        invite = result.data[0]
        if _parse_iso(invite["expires_at"]) < _now_utc():
            raise HTTPException(status_code=410, detail="This invitation has expired")
        if not uses_join_code(invite.get("role")):
            # An office invitation from before codes were workers-only: never
            # hand its token out for a 6-digit code; send them to the link.
            raise HTTPException(
                status_code=403,
                detail="This invitation is for the CareCliQ website, not the app. Open the link in your invitation email in your web browser to set up your account. There is nothing to install.",
            )

        org_name = None
        try:
            org_res = (
                supabase.table("organizations")
                .select("organization_name, name")
                .eq("organization_id", invite["organization_id"])
                .limit(1)
                .execute()
            )
            if org_res.data:
                org_name = (
                    org_res.data[0].get("organization_name")
                    or org_res.data[0].get("name")
                )
        except Exception:
            pass

        return {
            "email": invite["email"],
            "role": invite["role"],
            "token": invite["token"],
            "organization_id": invite["organization_id"],
            "organization_name": org_name,
            "expires_at": invite["expires_at"],
            "short_code": invite.get("short_code"),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error("lookup_invite_code error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to look up invite code")


@router.get("/validate/{token}")
async def validate_invite(token: str):
    """Public endpoint — validate an invite token and return preview info."""
    try:
        supabase = get_supabase_admin()
        result = (
            supabase.table("invitations")
            .select("id, email, role, expires_at, accepted_at, organization_id, onboarding_id, email_verified_at")
            .eq("token", token)
            .execute()
        )
        if not result.data:
            raise HTTPException(status_code=404, detail="Invitation not found")

        invite = result.data[0]

        if invite.get("accepted_at"):
            raise HTTPException(status_code=410, detail="This invitation has already been accepted")

        if _parse_iso(invite["expires_at"]) < _now_utc():
            raise HTTPException(status_code=410, detail="This invitation has expired")

        # Fetch org name for display
        org_name = None
        try:
            org_res = (
                supabase.table("organizations")
                .select("organization_name, name")
                .eq("organization_id", invite["organization_id"])
                .limit(1)
                .execute()
            )
            if org_res.data:
                org_name = (
                    org_res.data[0].get("organization_name")
                    or org_res.data[0].get("name")
                )
        except Exception:
            pass

        return {
            "email": invite["email"],
            "role": invite["role"],
            "organization_id": invite["organization_id"],
            "organization_name": org_name,
            "expires_at": invite["expires_at"],
            "email_verified": bool(invite.get("email_verified_at")),
            # accept_invite no longer gates on this (see its comment) — the
            # frontend never consumed this flag either, kept only in case a
            # future caller wants to know an email-code flow is available
            # (send-code/verify-code below still work, just aren't required).
            "requires_email_code": False,
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error("validate_invite error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to validate invitation")


@router.post("/{token}/send-code", status_code=201)
async def send_invite_code(token: str):
    """Public — email a fresh 6-digit verification code for this invite.

    A second, in-the-moment proof of inbox access before the invitee can set
    a password, on top of the link itself. Safe to call again for a resend.
    """
    supabase = get_supabase_admin()
    invite = _get_valid_invite(supabase, token)

    if invite.get("email_code_sent_at"):
        last_sent = _parse_iso(invite["email_code_sent_at"])
        if _now_utc() - last_sent < timedelta(seconds=30):
            return {"ok": True, "message": "Code already sent — check your inbox, or wait a moment to resend."}

    code = f"{secrets.randbelow(1_000_000):06d}"
    now = _now_utc()
    supabase.table("invitations").update({
        "email_code_hash": _hash_code(code),
        "email_code_expires_at": (now + timedelta(minutes=10)).isoformat(),
        "email_code_sent_at": now.isoformat(),
        "email_verified_at": None,
    }).eq("id", invite["id"]).execute()

    organization_name = None
    try:
        org_res = (
            supabase.table("organizations")
            .select("organization_name, name")
            .eq("organization_id", invite["organization_id"])
            .limit(1)
            .execute()
        )
        if org_res.data:
            organization_name = org_res.data[0].get("organization_name") or org_res.data[0].get("name")
    except Exception:
        pass

    email_delivery = queue_invite_verification_email(
        to_email=invite["email"],
        code=code,
        organization_name=organization_name,
    )
    return {"ok": True, "email_delivery": email_delivery}


@router.post("/{token}/verify-code")
async def verify_invite_code(token: str, body: InviteVerifyCodeRequest, request: Request):
    """Public — verify the 6-digit code sent via send-code."""
    client_ip = request.client.host if request.client else "unknown"
    _check_lookup_rate_limit(client_ip)
    supabase = get_supabase_admin()
    invite = _get_valid_invite(supabase, token)

    code_hash = invite.get("email_code_hash")
    expires_at = invite.get("email_code_expires_at")
    if not code_hash or not expires_at:
        raise HTTPException(status_code=400, detail="No verification code was sent. Request a new code.")
    if _parse_iso(expires_at) < _now_utc():
        raise HTTPException(status_code=400, detail="This code has expired. Request a new one.")
    if _hash_code((body.code or "").strip()) != code_hash:
        raise HTTPException(status_code=400, detail="Incorrect code. Check your email and try again.")

    supabase.table("invitations").update({
        "email_verified_at": _now_utc().isoformat(),
    }).eq("id", invite["id"]).execute()
    return {"ok": True}


@router.get("/members")
async def list_members(current_user: dict = Depends(get_current_user)):
    """List all active members in the current organization. A practice
    coordinator sees the list (names, emails, roles) but can't change it."""
    if current_user.get("role") not in COORDINATOR_ROLES and not roles_user_can_invite(current_user):
        raise HTTPException(status_code=403, detail="Only support coordinators can view team members")

    org_id = current_user.get("organization_id")
    if not org_id:
        return []

    try:
        supabase = get_supabase_admin()
        result = None
        for columns in (
            "id, user_id, role, extra_roles, sees_clients, discipline, is_active, joined_at, branch_id",
            "id, user_id, role, extra_roles, is_active, joined_at, branch_id",  # before migration 281
            "id, user_id, role, is_active, joined_at, branch_id",  # before migration 280
        ):
            try:
                result = (
                    supabase.table("organization_members")
                    .select(columns)
                    .eq("organization_id", org_id)
                    .eq("is_active", "true")
                    .execute()
                )
                break
            except Exception:
                continue
        members = (result.data if result else None) or []
        for m in members:
            m["extra_roles"] = m.get("extra_roles") or []
            m.setdefault("sees_clients", None)
            m.setdefault("discipline", None)

        # Batch-fetch user names + emails
        user_ids = [m["user_id"] for m in members]
        if user_ids:
            users_res = (
                supabase.table("users")
                .select("id, full_name, email")
                .in_("id", user_ids)
                .eq("organization_id", org_id)
                .execute()
            )
            user_map = {u["id"]: u for u in (users_res.data or [])}
            for m in members:
                u = user_map.get(m["user_id"], {})
                m["full_name"] = u.get("full_name", "")
                m["email"] = u.get("email", "")

        return members
    except Exception as e:
        logger.error("list_members error: %s", e)
        return []


@router.patch("/members/{member_id}/role", status_code=200)
async def update_member_role(
    member_id: str,
    body: dict,
    request: Request,
    current_user: dict = Depends(get_current_user),
):
    """Update a member's role (support coordinator only)."""
    if current_user.get("role") not in COORDINATOR_ROLES:
        raise HTTPException(status_code=403, detail="Access denied")
    require_recent_reauth(request, current_user)

    org_id = current_user.get("organization_id")
    new_role = (body or {}).get("role")
    if new_role not in invite_roles_for(org_id):
        raise HTTPException(status_code=400, detail=f"Invalid role: {new_role}")

    try:
        supabase = get_supabase_admin()
        
        # Safeguard: prevent demoting the last coordinator in the organization
        if new_role != "support_coordinator":
            members_query = supabase.table("organization_members").select("id, role").eq("organization_id", org_id).eq("is_active", True).execute()
            other_coordinators = [m for m in (members_query.data or []) if m["id"] != member_id and m["role"] == "support_coordinator"]
            if len(other_coordinators) == 0:
                raise HTTPException(
                    status_code=400,
                    detail="Cannot demote the last coordinator in the organization. Ensure at least one coordinator remains."
                )
        
        # A new main role can't also be listed as an extra role (migration 280).
        update: dict = {"role": new_role}
        current = member_roles.member_by_id(member_id, org_id)
        if current is not None and new_role in (current.get("extra_roles") or []):
            update["extra_roles"] = [r for r in current["extra_roles"] if r != new_role]
        # Update organization_members (source of truth on login)
        member_row = supabase.table("organization_members").update(update).eq("id", member_id).eq("organization_id", org_id).returning("*").execute()
        if not (member_row.data or []):
            raise HTTPException(status_code=404, detail="Member not found")
        user_id = member_row.data[0].get("user_id")
        # Keep users.role in sync so the login fallback path also reflects the change
        if user_id:
            supabase.table("users").update({"role": new_role}).eq("id", user_id).execute()
        return {"ok": True}
    except HTTPException:
        raise
    except Exception as e:
        logger.error("update_member_role error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to update role")


class ExtraRolesRequest(BaseModel):
    extra_roles: list[str]


@router.put("/members/{member_id}/extra-roles", status_code=200)
async def update_member_extra_roles(
    member_id: str,
    body: ExtraRolesRequest,
    request: Request,
    current_user: dict = Depends(get_current_user),
):
    """Set the other roles a person holds on top of their main role, for
    example a director who is also a practitioner. They switch between roles
    in the app. Same people and re-check as changing the main role."""
    if current_user.get("role") not in COORDINATOR_ROLES:
        raise HTTPException(status_code=403, detail="Access denied")
    require_recent_reauth(request, current_user)

    org_id = current_user.get("organization_id")
    member = member_roles.member_by_id(member_id, org_id)
    if member is None:
        raise HTTPException(status_code=404, detail="Member not found")
    try:
        extras = member_roles.validate_extra_roles(member["role"], body.extra_roles, invite_roles_for(org_id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    removed = set(member.get("extra_roles") or []) - set(extras)
    update: dict = {"extra_roles": extras}
    get_supabase_admin().table("organization_members").update(update).eq("id", member_id).eq("organization_id", org_id).execute()

    # Someone signed in as a role they no longer hold must sign in again.
    if removed and member.get("user_id"):
        from ..services import device_security_service as dss

        # Ends sign-ins only; trusted devices stay, so no extra MFA step. Your
        # own current sign-in stays unless you removed the role you're using.
        is_self = str(member["user_id"]) == str(current_user.get("sub"))
        keep = current_user.get("jti") if is_self and current_user.get("role") not in removed else None
        dss.revoke_other_sessions(str(member["user_id"]), keep)
    await audit_service.log_action(
        action_type="member.extra_roles_changed",
        entity_type="organization_member",
        entity_id=str(member_id),
        user_id=str(current_user.get("sub")),
        organization_id=str(org_id),
        before_state={"extra_roles": member.get("extra_roles") or []},
        after_state={"extra_roles": extras},
    )
    return {"ok": True, "extra_roles": extras}


class PractitionerRequest(BaseModel):
    # None: decided by role (support coordinators see clients).
    sees_clients: bool | None = None
    discipline: str | None = None


@router.put("/members/{member_id}/practitioner", status_code=200)
async def update_member_practitioner(
    member_id: str,
    body: PractitionerRequest,
    current_user: dict = Depends(get_current_user),
):
    """Whether someone takes appointments, and what they practise (migration
    281). The director ticks it for themselves to appear on the calendar."""
    if current_user.get("role") not in COORDINATOR_ROLES:
        raise HTTPException(status_code=403, detail="Access denied")
    org_id = current_user.get("organization_id")
    discipline = (body.discipline or "").strip() or None
    if discipline and len(discipline) > 60:
        raise HTTPException(status_code=422, detail="Keep the discipline to 60 characters.")
    supabase = get_supabase_admin()
    found = (
        supabase.table("organization_members").select("id, role").eq("id", member_id).eq("organization_id", org_id).limit(1).execute().data
        or []
    )
    if not found:
        raise HTTPException(status_code=404, detail="Member not found")
    if found[0].get("role") == "participant":
        raise HTTPException(status_code=422, detail="Participants don't take appointments.")
    supabase.table("organization_members").update({"sees_clients": body.sees_clients, "discipline": discipline}).eq("id", member_id).eq("organization_id", org_id).execute()
    await audit_service.log_action(
        action_type="member.practitioner_changed",
        entity_type="organization_member",
        entity_id=str(member_id),
        user_id=str(current_user.get("sub")),
        organization_id=str(org_id),
        after_state={"sees_clients": body.sees_clients, "discipline": discipline},
    )
    return {"ok": True, "sees_clients": body.sees_clients, "discipline": discipline}


@router.delete("/members/{member_id}", status_code=204)
async def remove_member(member_id: str, request: Request, current_user: dict = Depends(get_current_user)):
    """Deactivate an org member (does not delete their account)."""
    if current_user.get("role") not in COORDINATOR_ROLES:
        raise HTTPException(status_code=403, detail="Access denied")
    require_recent_reauth(request, current_user)

    org_id = current_user.get("organization_id")
    try:
        supabase = get_supabase_admin()
        supabase.table("organization_members").update({"is_active": False}).eq("id", member_id).eq("organization_id", org_id).execute()
    except Exception as e:
        logger.error("remove_member error: %s", e)
        raise HTTPException(status_code=500, detail="Failed to remove member")


@router.post("/accept/{token}", status_code=201)
async def accept_invite(token: str, body: InviteAcceptRequest, request: Request):
    """Public endpoint — create a new user account from an invitation.

    On success returns an access_token so the invitee is immediately logged in.
    """
    supabase = get_supabase_admin()

    # ------------------------------------------------------------------
    # 1. Validate the token
    # ------------------------------------------------------------------
    result = (
        supabase.table("invitations")
        .select("id, email, role, expires_at, accepted_at, organization_id, invited_by, onboarding_id, email_verified_at")
        .eq("token", token)
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Invitation not found")

    invite = result.data[0]

    if invite.get("accepted_at"):
        raise HTTPException(status_code=410, detail="This invitation has already been accepted")

    if _parse_iso(invite["expires_at"]) < _now_utc():
        raise HTTPException(status_code=410, detail="This invitation has expired")

    # Hire-based invites (onboarding_id set) used to require a second, invite-level
    # email code here — but accept-invite.tsx never implemented the send-code/
    # verify-code screen for it (only validate_invite's requires_email_code flag
    # exists, unconsumed), so email_verified_at could never actually be set and
    # this permanently 403'd every candidate who came through Offer -> Signed ->
    # Invited (confirmed Aug 2026: reproducible for essentially every seeded
    # hire, not an edge case). The candidate already proved they control this
    # inbox to get this far — the invite link itself is only ever emailed to
    # hire.email (queue_invitation_email), and reaching "signed"/"invited"
    # status requires having received and acted on that same offer email
    # earlier in the pipeline — so a second, unbuildable code gate here added
    # friction without a corresponding security gap it closed. Removed rather
    # than reintroduce the (already broken) code screen.

    if not body.full_name.strip():
        raise HTTPException(status_code=422, detail="Enter your full name.")
    policy_error = validate_password_policy(body.password)
    if policy_error:
        raise HTTPException(status_code=422, detail=policy_error)

    email = invite["email"]
    role  = invite["role"]
    org_id = invite["organization_id"]
    account_type = _INVITE_ROLE_TO_ACCOUNT_TYPE.get(role, "independent_worker")

    # ------------------------------------------------------------------
    # 2. Create the Supabase Auth user
    # ------------------------------------------------------------------
    try:
        create_result = supabase.auth.admin.create_user({
            "email": email,
            "password": body.password,
            "user_metadata": {"full_name": body.full_name},
            "email_confirm": True,
        })
        auth_user = create_result.user
        if not auth_user:
            raise HTTPException(status_code=400, detail="Failed to create account")
    except HTTPException:
        raise
    except Exception as e:
        err = str(e).lower()
        if "already" in err or "exists" in err:
            raise HTTPException(
                status_code=409,
                detail="An account with this email already exists. Please sign in and contact your support coordinator to link you to the organization.",
            )
        password_error = auth_password_error(e)
        if password_error:
            raise HTTPException(status_code=422, detail=password_error)
        logger.error("accept_invite create_user error: %s", e)
        raise HTTPException(status_code=400, detail="Failed to create account — please try again")

    user_id = str(auth_user.id)

    # ------------------------------------------------------------------
    # 3. Create public.users profile row
    # ------------------------------------------------------------------
    try:
        from ..api.auth import _upsert_user_record
        await _upsert_user_record(
            user_id=user_id,
            email=email,
            role=role,
            full_name=body.full_name,
            account_type=account_type,
            onboarding_complete=True,
            extra={
                "organization_id": org_id,
                "email_verified": True,
                "profile_completed": False,
                "onboarding_completed": False,
                "role_specific_profile_completed": False,
            },
        )
    except Exception as e:
        logger.error("accept_invite _upsert_user_record error: %s", e)

    # ------------------------------------------------------------------
    # 4. Link to organization via organization_members
    # ------------------------------------------------------------------
    try:
        member_row = {
            "user_id": user_id,
            "organization_id": org_id,
            "role": role,
            "is_active": True,
            "invited_by": invite.get("invited_by"),
        }
        # New staff join the inviter's office (a Melbourne coordinator
        # invites Melbourne staff). The DB falls back to head office if the
        # inviter's branch is unknown; the MD can move them under Team.
        inviter_branch = member_branch_id(invite.get("invited_by"), org_id)
        if inviter_branch:
            member_row["branch_id"] = inviter_branch
        employee_id = generate_employee_id(supabase, org_id, role)
        if employee_id:
            member_row["employee_id"] = employee_id
        supabase.table("organization_members").insert(member_row).execute()
        webhook_service.emit_worker(org_id, member_row.get("user_id"), "worker.created")
    except Exception as e:
        logger.error("accept_invite organization_members insert error: %s", e)

    # ------------------------------------------------------------------
    # 4b. Default coordinator_id to whoever sent the invite, but only when
    #     that person is a coordinator - an MD-sent invite shouldn't
    #     auto-assign the MD as the new worker's day-to-day coordinator.
    # ------------------------------------------------------------------
    if invite.get("invited_by"):
        try:
            inviter = (
                supabase.table("users")
                .select("id, role")
                .eq("id", invite["invited_by"])
                .maybe_single()
                .execute()
            )
            if inviter and inviter.data and inviter.data.get("role") == "support_coordinator":
                supabase.table("users").update(
                    {"coordinator_id": invite["invited_by"]}
                ).eq("id", user_id).execute()
        except Exception as e:
            logger.warning("accept_invite coordinator_id default error (non-critical): %s", e)

    # ------------------------------------------------------------------
    # 4c. The founding managing_director invite comes from the Stripe signup
    #     webhook (platform_billing_service), which creates the org before
    #     any user exists, so owner_user_id is still NULL: backfill it now.
    #     A second director (invited later by a director or from the
    #     CareCliQ admin console) leaves the existing owner in place.
    # ------------------------------------------------------------------
    if role == "managing_director":
        try:
            # organization_id, not id - filtering organizations by `id` is
            # unreliable via PostgREST here (organization_branding_service.py),
            # and org_id came from the webhook's organization_id anyway.
            supabase.table("organizations").update(
                {"owner_user_id": user_id}
            ).eq("organization_id", org_id).is_("owner_user_id", "null").execute()
        except Exception as e:
            logger.warning("accept_invite owner_user_id backfill error (non-critical): %s", e)

    # ------------------------------------------------------------------
    # 5. Mark invite as accepted
    # ------------------------------------------------------------------
    try:
        supabase.table("invitations").update({
            "accepted_at": _now_utc().isoformat(),
            "accepted_by": user_id,
        }).eq("id", invite["id"]).execute()
    except Exception as e:
        logger.warning("accept_invite mark-accepted error (non-critical): %s", e)

    # ------------------------------------------------------------------
    # 5b. If this invite came from a signed new-hire record, hand off its
    #     offer letter / service agreement onto the new worker's profile.
    # ------------------------------------------------------------------
    if invite.get("onboarding_id"):
        try:
            from ..services import employee_onboarding_service as onboarding_svc
            onboarding_svc.migrate_documents_to_worker(invite["onboarding_id"], user_id, org_id)
        except Exception as e:
            logger.warning("accept_invite onboarding document handoff error (non-critical): %s", e)

        try:
            from ..services import resume_extraction_service as resume_svc
            resume_svc.migrate_profile_to_worker(invite["onboarding_id"], user_id, org_id)
        except Exception as e:
            logger.warning("accept_invite resume profile handoff error (non-critical): %s", e)

    # ------------------------------------------------------------------
    # 5c. Auto-assign any mandatory (auto_assign_on_hire) training modules,
    #     e.g. NDIS Worker Orientation / org induction.
    # ------------------------------------------------------------------
    try:
        from ..services import worker_training_service
        worker_training_service.assign_mandatory_modules_on_hire(user_id, org_id, invite.get("invited_by"))
    except Exception as e:
        logger.warning("accept_invite mandatory training auto-assign error (non-critical): %s", e)

    # ------------------------------------------------------------------
    # 6. Issue access token — invitee is immediately signed in
    # ------------------------------------------------------------------
    # A recorded session (jti), like every other sign-in, so signing out,
    # "sign out other devices" and suspending the organisation can end it.
    session_jti = str(uuid.uuid4())
    access_token = create_access_token({
        "sub": user_id,
        "email": email,
        "role": role,
        "account_type": account_type,
        "organization_id": org_id,
        "jti": session_jti,
    })
    try:
        from ..services import device_security_service as dss

        user_agent = request.headers.get("user-agent")
        dss.create_session(
            user_id, session_jti,
            device_id=(request.headers.get("x-device-id") or "").strip() or None,
            user_agent=user_agent,
            ip_address=request.client.host if request.client else None,
            city="Unknown", country="Unknown",
        )
    except Exception as e:
        logger.warning("accept_invite session record error: %s", e)

    logger.info(
        "Invite accepted: user=%s role=%s org=%s",
        user_id[:8], role, org_id[:8],
    )

    from ..core import session_cookie

    return session_cookie.finish_login(request, {
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            **_role_fields(role, org_id),
            "id": user_id,
            "email": email,
            "full_name": body.full_name,
            "role": role,
            "account_type": account_type,
            "organization_id": org_id,
            "onboarding_complete": True,
        },
    }, max_age=None)
