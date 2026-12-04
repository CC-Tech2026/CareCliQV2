import asyncio
import re
import time
import uuid
import logging
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional
import json
import urllib.error
import urllib.parse
import urllib.request
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, status, Depends
from pydantic import BaseModel, Field, model_validator
from ..core.config import settings
from ..services.supabase_client import get_supabase_admin, new_auth_client, signed_storage_url

PROFILE_PHOTOS_BUCKET = "profile-photos"
from fastapi.responses import JSONResponse
from ..core import session_cookie
from ..core.security import create_access_token, decode_access_token, get_current_user, is_sign_in_token
from ..core.timezone import request_timezone, timezone_for_state
from ..services.branch_service import member_branch_id
from ..services.employee_id_service import generate_employee_id
from ..services import email_service
from ..services import device_security_service as dss
from ..services import member_roles
from ..services.password_policy import auth_password_error, validate_password_policy

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])

# ---------------------------------------------------------------------------
# Rate limiter (10 login attempts / 60 s per IP)
# ---------------------------------------------------------------------------
_login_attempts: dict[str, list[float]] = defaultdict(list)
_RATE_LIMIT_MAX = 10
_RATE_LIMIT_WINDOW = 60.0


def _check_rate_limit(ip: str) -> None:
    now = time.monotonic()
    window_start = now - _RATE_LIMIT_WINDOW
    attempts = [t for t in _login_attempts[ip] if t > window_start]
    _login_attempts[ip] = attempts
    if len(attempts) >= _RATE_LIMIT_MAX:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many login attempts — please wait 60 seconds",
        )
    _login_attempts[ip].append(now)


# ---------------------------------------------------------------------------
# Account lockout (5 failed attempts → 15 min cooldown)
# ---------------------------------------------------------------------------
_LOCKOUT_MAX_ATTEMPTS = 5
_LOCKOUT_COOLDOWN_MINUTES = 15
_REMEMBER_DEVICE_DAYS = 30


def _looks_like_email(identifier: str) -> bool:
    return "@" in identifier


def _normalize_phone(phone: str) -> str:
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("61") and len(digits) >= 11:
        digits = "0" + digits[2:]
    return digits


def _phone_lookup_candidates(phone: str) -> list[str]:
    normalized = _normalize_phone(phone)
    if not normalized:
        return []
    candidates = {normalized, normalized.lstrip("0")}
    if normalized.startswith("0"):
        candidates.add("+61" + normalized[1:])
        candidates.add("61" + normalized[1:])
    return [c for c in candidates if c]


async def _resolve_login_email(identifier: str) -> str:
    """Resolve email or mobile identifier to the auth email address."""
    raw = (identifier or "").strip()
    if not raw:
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    if _looks_like_email(raw):
        return raw.lower()

    admin = get_supabase_admin()
    for candidate in _phone_lookup_candidates(raw):
        try:
            result = await asyncio.to_thread(
                lambda c=candidate: admin.table("users")
                .select("email")
                .eq("phone", c)
                .maybe_single()
                .execute()
            )
            if result and result.data and result.data.get("email"):
                return str(result.data["email"]).lower()
        except Exception as exc:
            logger.debug("Phone lookup failed for %s: %s", candidate, exc)
    return raw.lower()


async def _get_lockout_state(email: str) -> dict:
    admin = get_supabase_admin()
    try:
        result = await asyncio.to_thread(
            lambda: admin.table("users")
            .select("id, email, failed_login_count, locked_until")
            .eq("email", email.lower())
            .maybe_single()
            .execute()
        )
        return result.data if result and result.data else {}
    except Exception as exc:
        logger.debug("Lockout lookup failed for %s: %s", email, exc)
        return {}


def _parse_locked_until(value) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


async def _check_account_lockout(email: str) -> None:
    state = await _get_lockout_state(email)
    locked_until = _parse_locked_until(state.get("locked_until"))
    if locked_until and locked_until > datetime.now(timezone.utc):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=(
                "Too many failed attempts. Please try again in 15 minutes "
                "or check your email."
            ),
        )


async def _record_failed_login(email: str, background_tasks: BackgroundTasks) -> None:
    state = await _get_lockout_state(email)
    user_id = state.get("id")
    if not user_id:
        return

    count = int(state.get("failed_login_count") or 0) + 1
    payload: dict = {"failed_login_count": count}
    if count >= _LOCKOUT_MAX_ATTEMPTS:
        locked_until = datetime.now(timezone.utc) + timedelta(
            minutes=_LOCKOUT_COOLDOWN_MINUTES
        )
        payload["locked_until"] = locked_until.isoformat()
        email_service.send_account_lockout_email_safe(
            to_email=email,
            locked_until=locked_until,
        )

    admin = get_supabase_admin()
    try:
        await asyncio.to_thread(
            lambda: admin.table("users").update(payload).eq("id", user_id).execute()
        )
    except Exception as exc:
        logger.warning("Could not record failed login for %s: %s", email, exc)


async def _clear_failed_login(user_id: str) -> None:
    admin = get_supabase_admin()
    try:
        await asyncio.to_thread(
            lambda: admin.table("users")
            .update({"failed_login_count": 0, "locked_until": None})
            .eq("id", user_id)
            .execute()
        )
    except Exception as exc:
        logger.debug("Could not clear failed login for %s: %s", user_id, exc)


async def _mark_successful_login(user_id: str, *, email_verified: bool | None = None) -> None:
    """Single users-table write after a successful login."""
    admin = get_supabase_admin()
    payload: dict = {
        "failed_login_count": 0,
        "locked_until": None,
        "last_login": datetime.now(timezone.utc).isoformat(),
    }
    if email_verified is not None:
        payload["email_verified"] = email_verified
    try:
        await asyncio.to_thread(
            lambda: admin.table("users").update(payload).eq("id", user_id).execute()
        )
    except Exception as exc:
        logger.debug("Could not mark successful login for %s: %s", user_id, exc)


def _supabase_auth_request(
    path: str,
    payload: dict,
    *,
    bearer_token: str | None = None,
    method: str = "POST",
) -> dict:
    """Call Supabase Auth directly for recovery flows not covered by supabase-py."""
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(
            status_code=500, detail="Authentication provider is not configured."
        )

    url = f"{settings.supabase_url.rstrip('/')}/auth/v1/{path.lstrip('/')}"
    headers = {
        "Content-Type": "application/json",
        "apikey": settings.supabase_anon_key,
    }
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            body = resp.read().decode("utf-8")
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        logger.warning("Supabase auth request failed: %s %s", exc.code, body)
        raise HTTPException(
            status_code=502, detail="Authentication provider rejected the request."
        )
    except Exception as exc:
        logger.error("Supabase auth request failed: %s", exc)
        raise HTTPException(
            status_code=502, detail="Authentication provider is unavailable."
        )


def _is_auth_user_email_verified(auth_user) -> bool:
    return bool(
        getattr(auth_user, "email_confirmed_at", None)
        or getattr(auth_user, "confirmed_at", None)
        or getattr(auth_user, "email_verified", False)
    )


# ---------------------------------------------------------------------------
# Account type → access role mapping
# ---------------------------------------------------------------------------
_ACCOUNT_TYPE_TO_ROLE: dict[str, str] = {
    "independent_worker": "support_worker",
    "small_provider": "support_coordinator",
    "managing_director": "managing_director",
}
VALID_ACCOUNT_TYPES = set(_ACCOUNT_TYPE_TO_ROLE.keys())


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------


class LoginRequest(BaseModel):
    email: str = ""
    identifier: str = ""
    password: str
    remember_device: bool = False
    device_id: str = ""
    # Which sign-in page was used. The web staff login sends "staff" and the
    # Participants Portal login sends "participant"; a mismatched account is
    # refused before any session is created. Omitted (mobile app) = no check.
    portal: Optional[Literal["staff", "participant"]] = None

    @model_validator(mode="after")
    def _require_identifier(self):
        if not (self.identifier or self.email).strip():
            raise ValueError("Email or mobile number is required")
        return self

    def resolved_identifier(self) -> str:
        return (self.identifier or self.email).strip()


class MfaLoginRequest(BaseModel):
    mfa_challenge_token: str
    code: str = Field(min_length=6, max_length=12)
    trust_device: bool = False
    device_id: str = ""


class RegisterRequest(BaseModel):
    email: str
    password: str
    full_name: str
    account_type: str = "independent_worker"


class OnboardingCompleteRequest(BaseModel):
    account_type: str
    onboarding_data: dict = {}
    organization_name: Optional[str] = None
    provider_type: Optional[str] = None
    org_type: Optional[str] = None
    registration_status: Optional[str] = None
    team_size: Optional[str] = None
    participant_volume: Optional[str] = None
    contact_number: Optional[str] = None
    address: Optional[str] = None
    org_address: Optional[str] = None
    # Head-office state (SA/NSW/VIC/…). Sets the organisation's timezone
    # (198_branches.sql); omitted → the deployment default.
    state: Optional[str] = None


class PasswordResetRequest(BaseModel):
    email: str
    # True when requested from the Participants Portal, so the emailed link
    # returns the user to the portal sign-in rather than the staff one.
    portal: bool = False


def _check_login_door(portal: Optional[str], role: str) -> None:
    if portal == "participant" and role != "participant":
        raise HTTPException(
            status_code=403,
            detail="This sign-in is for participants and families. Staff please use the staff sign-in.",
        )
    if portal == "staff" and role == "participant":
        raise HTTPException(
            status_code=403,
            detail="Please use the Participants Portal sign-in.",
        )


def _set_head_office_state(supabase, organization_id: Optional[str], state: Optional[str]) -> None:
    """Point the auto-created head office at the provider's state.

    The organizations insert trigger creates the head office in the default
    zone; the branches trigger derives timezone from state on update.
    Best-effort — a failure here leaves the org on the default zone, which
    the MD can change under Settings → Branches.
    """
    if not organization_id or not timezone_for_state(state):
        return
    try:
        (
            supabase.table("branches")
            .update({"state": str(state).strip().upper()})
            .eq("organization_id", str(organization_id))
            .eq("is_head_office", True)
            .execute()
        )
    except Exception as exc:
        logger.warning("Could not set head office state for org %s: %s", organization_id, exc)


class PasswordResetConfirmRequest(BaseModel):
    access_token: str = ""
    token_hash: str = ""
    password: str


class ResendVerificationRequest(BaseModel):
    email: str


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


async def _get_user_profile(user_id: str) -> dict:
    """Fetch the user's public.users row.  Two-pass: try new columns first,
    fall back to base columns so the function never crashes if the
    onboarding migration hasn't been run yet."""
    supabase = get_supabase_admin()

    # Pass 1: select with all new columns (works once migration is applied)
    try:
        result = await asyncio.to_thread(
            lambda: supabase.table("users")
            .select(
                "role, full_name, account_type, onboarding_complete, organization_id, "
                "email_verified, profile_completed, onboarding_completed, "
                "role_specific_profile_completed, profile_photo_url, profile_photo_path, "
                "is_active, deactivation_reason, deactivation_note"
            )
            .eq("id", user_id)
            .maybe_single()
            .execute()
        )
        if result is not None and result.data:
            # profile-photos is a private bucket — never trust a stored profile_photo_url
            # (stale public link or expired signature); always regenerate from
            # profile_photo_path on read.
            data = dict(result.data)
            data["profile_photo_url"] = signed_storage_url(PROFILE_PHOTOS_BUCKET, data.get("profile_photo_path"))
            return data
        if result is not None and result.data is None:
            # Row simply doesn't exist yet — return empty dict
            return {}
    except Exception as e1:
        logger.debug(f"Extended user profile select failed for {user_id}: {e1}")

    # Pass 2: base columns only (always available)
    try:
        result = await asyncio.to_thread(
            lambda: supabase.table("users")
            .select("role, full_name, email_verified, onboarding_complete")
            .eq("id", user_id)
            .maybe_single()
            .execute()
        )
        if result is not None and result.data:
            return result.data
    except Exception as e2:
        logger.warning(f"Base user profile select also failed for {user_id}: {e2}")

    return {}


async def _upsert_user_record(
    user_id: str,
    email: str,
    role: str,
    full_name: str = "",
    account_type: str = "independent_worker",
    onboarding_complete: bool = False,
    extra: Optional[dict] = None,
) -> None:
    """Upsert into public.users.  Two-pass: full payload first,
    base-columns-only fallback so saves never fail due to missing
    onboarding migration columns."""
    supabase = get_supabase_admin()

    base_payload: dict = {
        "id": user_id,
        "email": email,
        "role": role,
        "full_name": full_name,
        "is_active": True,
    }
    extended_payload: dict = {
        **base_payload,
        "account_type": account_type,
        "onboarding_complete": onboarding_complete,
        "email_verified": bool(extra.get("email_verified"))
        if extra and "email_verified" in extra
        else False,
        "profile_completed": bool(extra.get("profile_completed"))
        if extra and "profile_completed" in extra
        else onboarding_complete,
        "onboarding_completed": bool(extra.get("onboarding_completed"))
        if extra and "onboarding_completed" in extra
        else onboarding_complete,
        "role_specific_profile_completed": bool(
            extra.get("role_specific_profile_completed")
        )
        if extra and "role_specific_profile_completed" in extra
        else onboarding_complete,
    }
    if extra:
        extended_payload.update(extra)

    # Pass 1: with new columns
    try:
        await asyncio.to_thread(
            lambda: supabase.table("users").upsert(extended_payload, on_conflict="id").execute()
        )
        return
    except Exception as e1:
        err = str(e1)
        # 42703 = undefined_column, PGRST116/204 = schema cache mismatch
        if "42703" in err or "does not exist" in err or "PGRST" in err:
            logger.info(
                f"Onboarding columns not yet in DB for user {user_id} — "
                "using base upsert. Run supabase_setup.sql to enable full onboarding."
            )
        else:
            # Different error — log it but still attempt fallback
            logger.warning(f"Extended upsert failed for {user_id}: {e1}")

    # Pass 2: base columns only
    try:
        await asyncio.to_thread(
            lambda: supabase.table("users").upsert(base_payload, on_conflict="id").execute()
        )
    except Exception as e2:
        logger.warning(f"Base upsert also failed for {user_id}: {e2}")


async def _resolve_org_member_role(
    user_id: str, org_id: str, fallback_role: str
) -> str:
    """Upsert into organization_members and return the authoritative role.

    If a membership already exists we trust its role (admin may have changed it
    in the Team panel). If no row exists (first login after onboarding), we
    create one with the fallback_role derived from users.role.
    Returns the final role to embed in the JWT.
    """
    try:
        supabase = get_supabase_admin()

        # Look up an existing active membership first
        existing = await asyncio.to_thread(
            lambda: supabase.table("organization_members")
            .select("role")
            .eq("user_id", user_id)
            .eq("organization_id", org_id)
            .eq("is_active", "true")
            .limit(1)
            .execute()
        )
        if existing.data:
            return existing.data[0].get("role") or fallback_role

        # No row yet — create it (idempotent via UNIQUE constraint)
        member_row = {
            "user_id": user_id,
            "organization_id": org_id,
            "role": fallback_role,
            "is_active": True,
        }
        employee_id = await asyncio.to_thread(generate_employee_id, supabase, org_id, fallback_role)
        if employee_id:
            member_row["employee_id"] = employee_id
        await asyncio.to_thread(
            lambda: supabase.table("organization_members").insert(member_row).execute()
        )
        return fallback_role

    except Exception as e:
        logger.debug(f"_resolve_org_member_role({user_id}): {e}")
        return fallback_role


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@router.post("/register", status_code=201)
async def register(body: RegisterRequest):
    """Create a new user account.

    Uses the service-role admin API to create the Supabase Auth user
    so that the FK constraint (public.users.id -> auth.users.id) is
    satisfied before we upsert the profile row. Email verification is
    not bypassed unless AUTH_AUTO_CONFIRM_EMAIL is explicitly enabled
    for local/demo environments.
    """
    if body.account_type not in VALID_ACCOUNT_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid account_type. Must be one of: {', '.join(VALID_ACCOUNT_TYPES)}",
        )

    policy_error = validate_password_policy(body.password)
    if policy_error:
        raise HTTPException(status_code=422, detail=policy_error)

    role = _ACCOUNT_TYPE_TO_ROLE[body.account_type]
    supabase_admin = get_supabase_admin()

    try:
        # Admin create_user guarantees the auth.users row is fully committed
        # before we upsert into public.users, eliminating the FK race condition.
        create_payload = {
            "email": body.email,
            "password": body.password,
            "user_metadata": {"full_name": body.full_name},
            "email_confirm": settings.auth_auto_confirm_email,
        }
        result = supabase_admin.auth.admin.create_user(create_payload)
        auth_user = result.user
        if not auth_user:
            raise HTTPException(
                status_code=400, detail="Registration failed — please try again"
            )

    except HTTPException:
        raise
    except Exception as e:
        err_msg = str(e)
        logger.error(f"Admin create_user failed for {body.email}: {err_msg}")
        if (
            "already registered" in err_msg.lower()
            or "already been registered" in err_msg.lower()
            or "already exists" in err_msg.lower()
        ):
            raise HTTPException(
                status_code=409,
                detail="An account with this email already exists. Please sign in.",
            )
        password_error = auth_password_error(e)
        if password_error:
            raise HTTPException(status_code=422, detail=password_error)
        raise HTTPException(
            status_code=400,
            detail="Registration failed — please check your details and try again.",
        )

    # Create public.users profile row (two-pass resilient)
    await _upsert_user_record(
        user_id=str(auth_user.id),
        email=body.email,
        role=role,
        full_name=body.full_name,
        account_type=body.account_type,
        onboarding_complete=False,
        extra={
            "email_verified": settings.auth_auto_confirm_email,
            "profile_completed": False,
            "onboarding_completed": False,
            "role_specific_profile_completed": False,
        },
    )

    if not settings.auth_auto_confirm_email:
        try:
            redirect_to = f"{settings.frontend_base_url.rstrip('/')}/login?verified=1"
            _supabase_auth_request(
                "resend",
                {
                    "type": "signup",
                    "email": body.email,
                    "options": {"email_redirect_to": redirect_to},
                },
                method="POST",
            )
        except Exception as exc:
            logger.warning(
                "Could not send verification email for %s: %s", body.email, exc
            )

    return {
        "message": "Account created successfully. Verify your email before signing in.",
        "user_id": str(auth_user.id),
        "account_type": body.account_type,
        "role": role,
        "email_confirmed": settings.auth_auto_confirm_email,
    }


def _serialize_supabase_session(session) -> dict | None:
    """Expose Supabase Auth tokens for client-side Realtime (RLS uses auth.uid())."""
    if not session:
        return None
    access = getattr(session, "access_token", None) or (session.get("access_token") if isinstance(session, dict) else None)
    refresh = getattr(session, "refresh_token", None) or (session.get("refresh_token") if isinstance(session, dict) else None)
    if not access or not refresh:
        return None
    expires_at = getattr(session, "expires_at", None) or (session.get("expires_at") if isinstance(session, dict) else None)
    return {
        "access_token": str(access),
        "refresh_token": str(refresh),
        "expires_at": int(expires_at) if expires_at is not None else None,
    }


async def _finalize_login_response(
    *,
    auth_user,
    profile: dict,
    role: str,
    account_type: str,
    organization_id,
    remember_device: bool,
    request: Request,
    device_id: str | None,
    background_tasks: BackgroundTasks,
    supabase_session=None,
) -> dict:
    onboarding_complete = profile.get("onboarding_complete")
    if onboarding_complete is None:
        onboarding_complete = True
    full_name = profile.get("full_name") or (
        auth_user.user_metadata.get("full_name", "") if auth_user.user_metadata else ""
    )
    email_verified = _is_auth_user_email_verified(auth_user)
    if not email_verified:
        email_verified = (
            bool(profile.get("email_verified")) and settings.auth_auto_confirm_email
        )

    session_jti = str(uuid.uuid4())
    token_expiry = (
        timedelta(days=_REMEMBER_DEVICE_DAYS)
        if remember_device
        else timedelta(minutes=settings.access_token_expire_minutes)
    )
    token = create_access_token(
        {
            "sub": str(auth_user.id),
            "email": str(auth_user.email),
            "role": role,
            "account_type": account_type,
            "organization_id": organization_id,
            "jti": session_jti,
        },
        expires_delta=token_expiry,
    )

    user_agent = request.headers.get("user-agent")
    client_ip = request.client.host if request.client else "unknown"
    user_id = str(auth_user.id)
    city, country = await dss.record_login_event(
        user_id,
        email=str(auth_user.email),
        device_id=device_id,
        user_agent=user_agent,
        ip_address=client_ip,
        background_tasks=background_tasks,
    )

    email_verified_update = (
        email_verified if email_verified != bool(profile.get("email_verified")) else None
    )
    await asyncio.gather(
        _mark_successful_login(user_id, email_verified=email_verified_update),
        asyncio.to_thread(
            dss.create_session,
            user_id,
            session_jti,
            device_id=device_id,
            user_agent=user_agent,
            ip_address=client_ip,
            city=city,
            country=country,
        ),
    )
    if device_id and remember_device:
        device_name, os_name = dss.parse_user_agent(user_agent)
        background_tasks.add_task(
            dss.trust_device,
            user_id,
            device_id,
            device_name=device_name,
            os_name=os_name,
            user_agent=user_agent,
        )

    response: dict = {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            **_practice_admin_fields(role, organization_id),
            **(await asyncio.to_thread(_roles_fields, str(auth_user.id), organization_id, role)),
            "id": str(auth_user.id),
            "email": str(auth_user.email),
            "full_name": full_name,
            "role": role,
            "account_type": account_type,
            "organization_id": organization_id,
            "onboarding_complete": bool(onboarding_complete),
            "email_verified": email_verified,
            "profile_completed": bool(profile.get("profile_completed")),
            "onboarding_completed": bool(
                profile.get("onboarding_completed") or onboarding_complete
            ),
            "role_specific_profile_completed": bool(
                profile.get("role_specific_profile_completed")
            ),
            "profile_photo_url": profile.get("profile_photo_url"),
            "is_active": profile.get("is_active") is not False,
            "deactivation_reason": profile.get("deactivation_reason"),
            "deactivation_note": profile.get("deactivation_note"),
        },
    }
    supabase_payload = _serialize_supabase_session(supabase_session)
    if supabase_payload:
        response["supabase_session"] = supabase_payload
    # The website with cookie sign-in on gets its tokens as httpOnly cookies.
    return session_cookie.finish_login(
        request, response,
        max_age=int(token_expiry.total_seconds()) if remember_device else None,
    )


@router.post("/login")
async def login(body: LoginRequest, request: Request, background_tasks: BackgroundTasks):
    client_ip = request.client.host if request.client else "unknown"
    _check_rate_limit(client_ip)

    login_email = await _resolve_login_email(body.resolved_identifier())
    await _check_account_lockout(login_email)

    supabase = new_auth_client()  # one per sign-in; see new_auth_client
    try:
        result = await asyncio.to_thread(
            supabase.auth.sign_in_with_password,
            {
                "email": login_email,
                "password": body.password,
            },
        )
        auth_user = result.user
        if not auth_user or not result.session:
            await _record_failed_login(login_email, background_tasks)
            raise HTTPException(status_code=401, detail="Incorrect email or password")
    except HTTPException:
        raise
    except Exception as e:
        msg = str(e).lower()
        if "email not confirmed" in msg:
            raise HTTPException(
                status_code=401,
                detail="Please verify your email address before signing in.",
            )
        provider_unavailable_markers = (
            "no address associated with hostname",
            "name or service not known",
            "temporary failure in name resolution",
            "connection refused",
            "timed out",
            "connecterror",
            "network is unreachable",
        )
        if any(marker in msg for marker in provider_unavailable_markers):
            logger.error(
                "Authentication provider unreachable for %s: %s", login_email, e
            )
            raise HTTPException(
                status_code=503,
                detail=(
                    "Authentication provider is unreachable. Check Docker internet/DNS "
                    "and Supabase configuration, then try again."
                ),
            )
        logger.warning("Login failed for %s: %s", login_email, e)
        await _record_failed_login(login_email, background_tasks)
        raise HTTPException(status_code=401, detail="Incorrect email or password")

    profile, mfa_settings = await asyncio.gather(
        _get_user_profile(str(auth_user.id)),
        asyncio.to_thread(dss.get_mfa_settings, str(auth_user.id)),
    )
    role = profile.get("role") or "support_worker"
    full_name = profile.get("full_name") or (
        auth_user.user_metadata.get("full_name", "") if auth_user.user_metadata else ""
    )
    account_type = profile.get("account_type") or "independent_worker"
    organization_id = profile.get("organization_id")

    # Super Admin portal: a suspended/offboarded provider can't sign in at
    # all. super_admin users have no organization_id, so this never applies
    # to them. Mid-session cutoff (for someone already logged in when this
    # happens) is separate — see revoke_all_sessions_for_org, called from
    # the suspend action itself.
    if organization_id:
        try:
            org_row = (
                get_supabase_admin()
                .table("organizations")
                .select("status")
                .eq("organization_id", organization_id)
                .maybe_single()
                .execute()
            )
            org_status = (org_row.data or {}).get("status") if org_row else None
        except Exception as exc:
            # Fails open (treat as active) — e.g. migration 151 not run yet,
            # so the status column doesn't exist. Missing suspend enforcement
            # briefly is a much smaller problem than breaking login entirely
            # for every organisation on the platform.
            logger.warning("Could not check organisation status for %s: %s", organization_id, exc)
            org_status = None
        if org_status and org_status != "active":
            raise HTTPException(
                status_code=403,
                detail="This organisation's access has been suspended. Contact CareCliQ support.",
            )

    email_verified = _is_auth_user_email_verified(auth_user)
    if not email_verified:
        email_verified = (
            bool(profile.get("email_verified")) and settings.auth_auto_confirm_email
        )

    # Existing users who pre-date the onboarding system are treated as complete
    onboarding_complete = profile.get("onboarding_complete")
    if onboarding_complete is None:
        onboarding_complete = True

    # If the user row doesn't exist yet (e.g., created via another auth path),
    # create it now so future lookups succeed.
    if not profile:
        await _upsert_user_record(
            user_id=str(auth_user.id),
            email=str(auth_user.email),
            role=role,
            full_name=full_name,
            account_type=account_type,
            onboarding_complete=True,  # treat as complete since they pre-dated onboarding
        )

    # T001: Resolve authoritative role from organization_members.
    # If the user belongs to an org, their membership row is the source of truth
    # (an admin may have changed their role in the Team panel since last login).
    # This also seeds the membership row on first login after onboarding.
    if organization_id:
        role = await _resolve_org_member_role(str(auth_user.id), organization_id, role)

    _check_login_door(body.portal, role)

    device_id = (body.device_id or request.headers.get("x-device-id") or "").strip() or None
    if mfa_settings.get("mfa_enabled") and not dss.is_device_trusted(str(auth_user.id), device_id):
        # OLD, custom pyotp-based MFA flow (device_security_service). Left
        # untouched. A user can only ever be enrolled in ONE of the two
        # flows at a time -- see the NEW-flow check below, which only runs
        # when this old flag is NOT set, so the two never overlap.
        challenge_payload: dict = {
            "sub": str(auth_user.id),
            "email": str(auth_user.email),
            "type": "mfa_challenge",
            "role": role,
            "account_type": account_type,
            "organization_id": organization_id,
            "remember_device": body.remember_device,
            "device_id": device_id,
        }
        supabase_for_mfa = _serialize_supabase_session(result.session)
        if supabase_for_mfa:
            challenge_payload["supabase_refresh"] = supabase_for_mfa["refresh_token"]
        challenge = create_access_token(
            challenge_payload,
            expires_delta=timedelta(minutes=5),
        )
        return {
            "mfa_required": True,
            "mfa_challenge_token": challenge,
            "mfa_method": mfa_settings.get("mfa_method") or "totp",
        }

    if not mfa_settings.get("mfa_enabled"):
        # NEW, Supabase-native MFA flow. Only checked for accounts that are
        # NOT using the old flag above, so the two flows never overlap for
        # the same user. Supabase itself tracks whether this user has a
        # verified TOTP factor and reports it via the session's AAL: a
        # `next_level` of aal2 while `current_level` is still aal1 means
        # they must complete a TOTP step-up before we issue our own app JWT.
        try:
            aal = await asyncio.to_thread(
                supabase.auth.mfa.get_authenticator_assurance_level
            )
        except Exception as exc:
            logger.debug("Native MFA AAL check failed for %s: %s", login_email, exc)
            aal = None
        if aal and aal.next_level == "aal2" and aal.current_level != "aal2":
            factors = await asyncio.to_thread(supabase.auth.mfa.list_factors)
            verified_totp = [f for f in factors.totp if f.status == "verified"]
            if verified_totp:
                supabase_for_native = _serialize_supabase_session(result.session)
                challenge_payload = {
                    "sub": str(auth_user.id),
                    "email": str(auth_user.email),
                    "type": "mfa_challenge_native",
                    "role": role,
                    "account_type": account_type,
                    "organization_id": organization_id,
                    "remember_device": body.remember_device,
                    "device_id": device_id,
                    "supabase_access": supabase_for_native["access_token"] if supabase_for_native else None,
                    "supabase_refresh": supabase_for_native["refresh_token"] if supabase_for_native else None,
                }
                challenge = create_access_token(challenge_payload, expires_delta=timedelta(minutes=5))
                return {
                    "mfa_required": True,
                    "mfa_challenge_token": challenge,
                    "mfa_method": "totp",
                    "mfa_factor_id": verified_totp[0].id,
                    "mfa_native": True,
                }

    return await _finalize_login_response(
        auth_user=auth_user,
        profile=profile,
        role=role,
        account_type=account_type,
        organization_id=organization_id,
        remember_device=body.remember_device,
        request=request,
        device_id=device_id,
        background_tasks=background_tasks,
        supabase_session=result.session,
    )


@router.post("/login/mfa")
async def login_mfa(body: MfaLoginRequest, request: Request, background_tasks: BackgroundTasks):
    payload = decode_access_token(body.mfa_challenge_token)
    if not payload or payload.get("type") != "mfa_challenge":
        raise HTTPException(status_code=401, detail="MFA challenge expired. Sign in again.")

    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="MFA challenge expired. Sign in again.")
    try:
        dss.mfa_attempt_allowed(str(user_id))
    except dss.MfaLocked as locked:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many wrong codes. Try again in {max(1, locked.retry_after // 60)} minutes.",
            headers={"Retry-After": str(locked.retry_after)},
        )
    ok = await asyncio.to_thread(dss.verify_mfa_login, str(user_id), body.code)
    dss.record_mfa_result(str(user_id), ok)
    if not ok:
        raise HTTPException(status_code=401, detail="Invalid verification code.")

    profile = await _get_user_profile(str(user_id))
    role = payload.get("role") or profile.get("role") or "support_worker"
    account_type = payload.get("account_type") or profile.get("account_type") or "independent_worker"
    organization_id = payload.get("organization_id") or profile.get("organization_id")
    device_id = (body.device_id or payload.get("device_id") or request.headers.get("x-device-id") or "").strip() or None
    remember_device = bool(payload.get("remember_device"))

    class _AuthUserShim:
        id = str(user_id)
        email = payload.get("email") or profile.get("email")
        user_metadata = {"full_name": profile.get("full_name") or ""}
        email_confirmed_at = None

    supabase_session = None
    refresh_token = payload.get("supabase_refresh")
    if refresh_token:
        try:
            refreshed = await asyncio.to_thread(
                new_auth_client().auth.refresh_session,
                str(refresh_token),
            )
            supabase_session = refreshed.session
        except Exception as exc:
            logger.debug("Could not refresh Supabase session after MFA: %s", exc)

    response = await _finalize_login_response(
        auth_user=_AuthUserShim(),
        profile=profile,
        role=role,
        account_type=account_type,
        organization_id=organization_id,
        remember_device=remember_device,
        request=request,
        device_id=device_id,
        background_tasks=background_tasks,
        supabase_session=supabase_session,
    )
    if body.trust_device and device_id:
        device_name, os_name = dss.parse_user_agent(request.headers.get("user-agent"))
        dss.trust_device(
            str(user_id),
            device_id,
            device_name=device_name,
            os_name=os_name,
            user_agent=request.headers.get("user-agent"),
        )
    return response


@router.post("/complete-onboarding")
async def complete_onboarding(
    body: OnboardingCompleteRequest,
    current_user: dict = Depends(get_current_user),
):
    """Save professional/organisation details and mark onboarding complete."""
    user_id = current_user.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="Not authenticated")

    supabase = get_supabase_admin()
    # Support workers still have a dedicated /worker-onboarding checklist to
    # complete (and must not be rosterable until they finish it), so this
    # generic step should only mark profile_completed here, not the
    # role-specific/overall onboarding flags.
    is_support_worker = current_user.get("role") == "support_worker"
    update_payload: dict = {
        "account_type": body.account_type,
        "onboarding_data": body.onboarding_data,
        "profile_completed": True,
        "onboarding_complete": not is_support_worker,
        "role_specific_profile_completed": not is_support_worker,
        "onboarding_completed": not is_support_worker,
    }

    # For small providers: create an organisation only when the user is not
    # already linked (e.g. joining via invitation must not spawn a second org).
    existing_org_id = current_user.get("organization_id")
    if not existing_org_id:
        try:
            profile = (
                supabase.table("users")
                .select("organization_id")
                .eq("id", user_id)
                .limit(1)
                .execute()
            )
            if profile.data:
                existing_org_id = profile.data[0].get("organization_id")
        except Exception as e:
            logger.debug("Could not load existing organization_id for %s: %s", user_id, e)

    if (
        body.account_type == "small_provider"
        and body.organization_name
        and not existing_org_id
    ):
        try:
            org_address = (body.org_address or body.address or "").strip() or None
            org_payload = {
                "owner_user_id": user_id,
                "organization_name": body.organization_name,
                "provider_type": body.provider_type,
                "org_type": body.org_type,
                "registration_status": body.registration_status,
                "team_size": body.team_size,
                "participant_volume": body.participant_volume,
                "contact_number": body.contact_number,
                "org_address": org_address,
            }
            org_payload = {k: v for k, v in org_payload.items() if v is not None}
            org_result = supabase.table("organizations").insert(org_payload).execute()
            if org_result.data:
                row = org_result.data[0]
                new_org_id = row.get("organization_id") or row.get("id")
                update_payload["organization_id"] = new_org_id
                _set_head_office_state(supabase, new_org_id, body.state)
        except Exception as e:
            logger.warning(f"Could not create organisation for {user_id}: {e}")
    elif existing_org_id:
        update_payload["organization_id"] = existing_org_id
        # A paid signup's org is created by the Stripe webhook before anyone
        # can say where it is, so its head office starts on the default zone.
        # The founding MD picks the state while setting up their account.
        if current_user.get("role") == "managing_director":
            _set_head_office_state(supabase, existing_org_id, body.state)
        if body.organization_name or body.provider_type or body.team_size or body.address or body.org_address:
            update_payload["onboarding_data"] = {
                **(body.onboarding_data or {}),
                "organization_name": body.organization_name,
                "provider_type": body.provider_type,
                "org_type": body.org_type,
                "registration_status": body.registration_status,
                "team_size": body.team_size,
                "participant_volume": body.participant_volume,
                "contact_number": body.contact_number,
                "address": body.address or body.org_address,
            }

    # Two-pass update: with new columns, then fallback
    try:
        supabase.table("users").update(update_payload).eq("id", user_id).execute()
    except Exception as e:
        err = str(e)
        if "42703" in err or "does not exist" in err:
            logger.warning(
                f"Onboarding columns missing — skipping extended update for {user_id}"
            )
            # At minimum record that onboarding happened (if base column exists)
        else:
            logger.error(f"Could not complete onboarding for {user_id}: {e}")
            raise HTTPException(
                status_code=500, detail="Could not save your profile. Please try again."
            )

    return {
        "success": True,
        "message": "Onboarding complete.",
        "organization_id": update_payload.get("organization_id")
        or current_user.get("organization_id"),
    }


@router.post("/password-reset/request")
async def request_password_reset(body: PasswordResetRequest):
    """Send a Supabase recovery email without revealing whether the account exists."""
    email = body.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(status_code=422, detail="Enter a valid email address.")

    redirect_to = f"{settings.frontend_base_url.rstrip('/')}/reset-password"
    if body.portal:
        redirect_to += "?portal=1"
    encoded_redirect = urllib.parse.quote(redirect_to, safe="")
    _supabase_auth_request(
        f"recover?redirect_to={encoded_redirect}",
        {"email": email},
        method="POST",
    )
    return {
        "message": "If an account exists for this email, a password reset link has been sent.",
    }


@router.post("/password-reset/confirm")
async def confirm_password_reset(body: PasswordResetConfirmRequest):
    """Set a new password using the Supabase recovery access token."""
    token = body.access_token.strip()
    token_hash = body.token_hash.strip()
    password = body.password
    policy_error = validate_password_policy(password)
    if policy_error:
        raise HTTPException(status_code=422, detail=policy_error)
    if not token and token_hash:
        verify_result = _supabase_auth_request(
            "verify",
            {"type": "recovery", "token_hash": token_hash},
            method="POST",
        )
        token = verify_result.get("access_token") or verify_result.get(
            "session", {}
        ).get("access_token", "")
    if not token:
        raise HTTPException(
            status_code=422, detail="Reset token is missing or expired."
        )

    _supabase_auth_request(
        "user",
        {"password": password},
        bearer_token=token,
        method="PUT",
    )
    return {"message": "Password updated successfully. You can now sign in."}


@router.post("/verification/resend")
async def resend_verification(body: ResendVerificationRequest):
    email = body.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    redirect_to = f"{settings.frontend_base_url.rstrip('/')}/login?verified=1"
    try:
        _supabase_auth_request(
            "resend",
            {
                "type": "signup",
                "email": email,
                "options": {"email_redirect_to": redirect_to},
            },
            method="POST",
        )
    except HTTPException:
        # Do not leak whether an account exists.
        pass
    return {"message": "If the account exists, a verification email has been sent."}


class SupabaseRefreshBody(BaseModel):
    # The website with cookie sign-in sends none: it's in an httpOnly cookie.
    refresh_token: Optional[str] = Field(default=None, min_length=10)


@router.post("/supabase-refresh")
async def refresh_supabase_session(
    request: Request,
    body: Optional[SupabaseRefreshBody] = None,
    current_user: dict = Depends(get_current_user),
):
    """Refresh Supabase Auth session for client-side Realtime subscriptions."""
    refresh_token = (body.refresh_token if body else None) or request.cookies.get(session_cookie.SB_REFRESH_COOKIE)
    if not refresh_token:
        raise HTTPException(status_code=401, detail="Supabase session expired. Sign in again.")
    try:
        result = await asyncio.to_thread(
            new_auth_client().auth.refresh_session,
            refresh_token,
        )
    except Exception as exc:
        logger.debug("Supabase refresh failed for %s: %s", current_user.get("sub"), exc)
        raise HTTPException(status_code=401, detail="Supabase session expired. Sign in again.")

    # Only the caller's own Supabase session: a refresh token belonging to
    # someone else is refused, not handed back as theirs.
    refreshed_user = getattr(result, "user", None) or getattr(getattr(result, "session", None), "user", None)
    refreshed_id = str(getattr(refreshed_user, "id", "") or "")
    if refreshed_id and refreshed_id != str(current_user.get("sub")):
        logger.warning("Supabase refresh for another user refused (caller %s)", current_user.get("sub"))
        raise HTTPException(status_code=401, detail="Supabase session expired. Sign in again.")

    session_payload = _serialize_supabase_session(result.session)
    if not session_payload:
        raise HTTPException(status_code=401, detail="Supabase session unavailable.")
    exp = current_user.get("exp")
    remaining = max(60, int(exp) - int(datetime.now(timezone.utc).timestamp())) if exp else None
    return session_cookie.supabase_refresh_response(request, session_payload, max_age=remaining)


@router.post("/logout")
async def logout(request: Request):
    """Sign out: end this sign-in on the server, so its token stops working
    everywhere (not just forgotten by this browser), and clear the cookies."""
    token, _source = session_cookie.request_token(request)
    payload = decode_access_token(token) if token else None
    if payload and is_sign_in_token(payload) and payload.get("jti") and payload.get("sub"):
        try:
            await asyncio.to_thread(dss.revoke_session, str(payload["sub"]), str(payload["jti"]))
        except Exception as exc:
            logger.warning("Sign-out couldn't end the session on the server: %s", exc)
    response = JSONResponse({"message": "Logged out successfully"})
    session_cookie.clear_cookies(response)
    return response


def _practice_admin_fields(role: Optional[str], org_id: Optional[str]) -> dict:
    """For a practice coordinator: whether their organisation has the role
    switched on, and what it calls the role. Display only; the server checks
    the switch on every request itself."""
    if role != "practice_admin" or not org_id:
        return {}
    from ..services import practice_admin_settings

    settings_ = practice_admin_settings.get_settings(str(org_id))
    return {
        "practice_admin_enabled": settings_["enabled"],
        "role_label": settings_["labels"].get("practice_admin"),
    }


def _roles_fields(user_id: Optional[str], org_id: Optional[str], role: Optional[str]) -> dict:
    """Every role this person holds in their organisation (main role first),
    so the app can offer "Working as". One role means no switcher."""
    roles = member_roles.roles_for(user_id, org_id, role)
    if role and role not in roles:
        roles = [role, *roles]
    out: dict = {"roles": roles, "primary_role": roles[0] if roles else role}
    if len(roles) > 1 and org_id:
        # What this practice calls each role, for the switcher.
        from ..services import practice_admin_settings

        labels = practice_admin_settings.get_settings(str(org_id)).get("labels") or {}
        out["role_names"] = {r: labels.get(r) for r in roles if labels.get(r)}
    return out


class SwitchRoleRequest(BaseModel):
    role: str


@router.post("/switch-role")
async def switch_role(body: SwitchRoleRequest, request: Request, current_user: dict = Depends(get_current_user)):
    """Work as another role this person holds. Issues a token for that role
    on the same sign-in (same session id and expiry), so signing out or
    ending the session still covers it."""
    user_id = current_user.get("sub")
    org_id = current_user.get("organization_id")
    if not user_id or not org_id:
        raise HTTPException(status_code=400, detail="This account has only one role.")
    row = await asyncio.to_thread(member_roles.membership, str(user_id), str(org_id))
    if body.role not in member_roles.held_roles(row):
        raise HTTPException(status_code=403, detail="You don't have that role in this organisation.")
    if not await asyncio.to_thread(member_roles.can_work_as, body.role, org_id):
        raise HTTPException(status_code=409, detail="Your organisation hasn't switched that role on.")

    # Only a finished sign-in can switch: not a re-check token, and only one
    # tied to a session, so signing out still ends the switched token too.
    if current_user.get("reauth") or current_user.get("type") or not current_user.get("jti"):
        raise HTTPException(status_code=401, detail="Sign in again to switch roles.")
    claims = {k: current_user[k] for k in ("sub", "email", "account_type", "organization_id", "jti") if k in current_user}
    claims["role"] = body.role
    exp = current_user.get("exp")
    remaining = (
        timedelta(seconds=max(60, int(exp) - int(datetime.now(timezone.utc).timestamp())))
        if exp
        else None
    )
    token = create_access_token(claims, expires_delta=remaining)
    try:
        from ..services import audit_service

        await audit_service.log_action(
            action_type="user.role_switched",
            entity_type="user",
            entity_id=str(user_id),
            user_id=str(user_id),
            organization_id=str(org_id),
            details={"from": current_user.get("role"), "to": body.role},
        )
    except Exception as exc:
        logger.debug("switch_role audit failed: %s", exc)

    me = await get_me({**claims, "role": body.role})
    return session_cookie.finish_login(
        request,
        {"access_token": token, "token_type": "bearer", "user": me["user"]},
        max_age=int(remaining.total_seconds()) if remaining and request.cookies.get(session_cookie.SESSION_COOKIE) else None,
    )


@router.get("/me")
async def get_me(current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("sub")
    profile = await _get_user_profile(user_id) if user_id else {}
    onboarding_complete = profile.get("onboarding_complete")
    if onboarding_complete is None:
        onboarding_complete = True
    full_name = (profile.get("full_name") or "").strip() or None
    org_id = profile.get("organization_id") or current_user.get("organization_id")
    roles_info = await asyncio.to_thread(
        _roles_fields, user_id, org_id, profile.get("role") or current_user.get("role", "support_worker")
    )
    # The role they are working as is the one in their token, while they
    # still hold it; otherwise their main role.
    token_role = current_user.get("role")
    role = token_role if token_role in roles_info.get("roles", []) else (
        profile.get("role") or token_role or "support_worker"
    )
    return {
        "user": {
            **_practice_admin_fields(role, org_id),
            **roles_info,
            "id": user_id,
            "email": current_user.get("email"),
            "full_name": full_name,
            "role": role,
            "account_type": current_user.get("account_type")
            or profile.get("account_type")
            or "independent_worker",
            "organization_id": profile.get("organization_id")
            or current_user.get("organization_id"),
            "onboarding_complete": bool(onboarding_complete),
            "email_verified": bool(profile.get("email_verified")),
            "profile_completed": bool(profile.get("profile_completed")),
            "onboarding_completed": bool(
                profile.get("onboarding_completed") or onboarding_complete
            ),
            "role_specific_profile_completed": bool(
                profile.get("role_specific_profile_completed")
            ),
            "profile_photo_url": profile.get("profile_photo_url"),
            "is_active": profile.get("is_active") is not False,
            "deactivation_reason": profile.get("deactivation_reason"),
            "deactivation_note": profile.get("deactivation_note"),
            # The office this user works from; clients format times and
            # compute "today" in this zone (198_branches.sql).
            "branch_id": member_branch_id(user_id, profile.get("organization_id") or current_user.get("organization_id")),
            "timezone": str(request_timezone()),
        }
    }
