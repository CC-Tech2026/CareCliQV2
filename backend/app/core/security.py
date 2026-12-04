import asyncio
import re
from datetime import datetime, timedelta
from typing import Optional
from jose import JWTError, jwt
from passlib.context import CryptContext
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from .config import settings

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
_bearer_scheme = HTTPBearer(auto_error=False)

# Participants Portal logins belong to an organisation, and many staff
# endpoints only check organisation membership — so a participant (or their
# nominee/parent) calling the API directly could otherwise reach staff data.
# Deny by default: a participant token only works on these paths. Anything
# else is 403 (get_current_user) or treated as anonymous (get_optional_user).
PARTICIPANT_ALLOWED_PATH_PREFIXES = (
    "/api/participant-portal/",
    "/api/auth/me",
    "/api/auth/logout",
    "/api/auth/supabase-refresh",
    "/api/auth/password-reset/",
)
# Self-only account settings (each acts on the caller's own user id): the
# portal's Settings page. Exact paths — the rest of /api/users stays refused.
PARTICIPANT_ALLOWED_EXACT_PATHS = frozenset({
    "/api/users/me/accessibility",
    "/api/users/me/language",
    "/api/users/me/change-password",
})


def participant_may_call(path: str) -> bool:
    if path in PARTICIPANT_ALLOWED_EXACT_PATHS:
        return True
    return any(path == p.rstrip("/") or path.startswith(p) for p in PARTICIPANT_ALLOWED_PATH_PREFIXES)


# practice_admin (office staff in a PBS practice, docs/roles/practice_admin_plan.md)
# is denied by default too. Many endpoints only turn support workers away at
# the door, so without this a practice_admin would pass them as office staff
# and could reach clinical records. A path is opened here only once its
# endpoints check the role themselves (access.can_* helpers).
# Signed in with the organisation's switch off, only these work, so the app
# can say why there's nothing to see.
PRACTICE_ADMIN_ACCOUNT_PATH_PREFIXES = (
    "/api/auth/me",
    "/api/auth/logout",
    "/api/auth/supabase-refresh",
    "/api/auth/password-reset/",
    # Someone who also holds another role switches to it from here.
    "/api/auth/switch-role",
    # Confirming their password before a sensitive action (sending an invite).
    "/api/security/reauthenticate",
)
PRACTICE_ADMIN_ACCOUNT_EXACT_PATHS = PARTICIPANT_ALLOWED_EXACT_PATHS
PRACTICE_ADMIN_WORK_PATHS = tuple(re.compile(p) for p in (
    r"^/api/participant-intakes(/|$)",
    r"^/api/service-agreements/",
    r"^/api/participants/[^/]+/service-agreements(/|$)",
    r"^/api/participants/[^/]+/billing-periods(/|$)",
    # Scheduling (coordinator.py _require_scheduler, shift_series.py, assignments.py).
    r"^/api/coordinator/shifts$",
    r"^/api/coordinator/shifts/(bulk|unassigned|overdue-unassigned)$",
    r"^/api/coordinator/shifts/[^/]+/(schedule|cancel|assign|unassign|offer|reassign)$",
    r"^/api/coordinator/shift-series(/|$)",
    r"^/api/coordinator/available-workers$",
    r"^/api/coordinator/workers/availability$",
    r"^/api/coordinator/workers/[^/]+/(availability|conflicts|clients)$",
    r"^/api/assignments(/|$)",
    # Participant details for office work only (office_participants.py).
    r"^/api/office/participants(/|$)",
    r"^/api/office/due-dates$",
    # Appointments (appointments.py, can_schedule).
    r"^/api/appointments(/|$)",
    # Inviting practitioners and office staff (invitations.py,
    # roles_user_can_invite); the team list read-only.
    r"^/api/invitations/(create|list|members)$",
    r"^/api/invitations/revoke/[^/]+$",
    r"^/api/invitations/[^/]+/link$",
    # App-wide reads: the organisation's subscription state (the read-only
    # banner) and the caller's own temporary access grants.
    r"^/api/platform-billing/access$",
    r"^/api/me/access-grants$",
    # The header: the organisation's name, and its logo and display name.
    # Changing branding (PATCH, /logo) stays with the director.
    r"^/api/hub/org$",
    r"^/api/organization/branding$",
    # Their own inbox (notifications.py acts on the caller's own notifications only).
    r"^/api/worker/notifications$",
    r"^/api/worker/notifications/(read-all|push-token)$",
    r"^/api/worker/notifications/[^/]+/(read|dismiss)$",
))


def practice_admin_account_path(path: str) -> bool:
    if path in PRACTICE_ADMIN_ACCOUNT_EXACT_PATHS:
        return True
    return any(path == p.rstrip("/") or path.startswith(p) for p in PRACTICE_ADMIN_ACCOUNT_PATH_PREFIXES)


def practice_admin_work_path(path: str) -> bool:
    return any(p.match(path) for p in PRACTICE_ADMIN_WORK_PATHS)


async def practice_admin_may_call(path: str, payload: dict) -> bool:
    if practice_admin_account_path(path):
        return True
    if not practice_admin_work_path(path):
        return False
    from ..services import practice_admin_settings

    return await asyncio.to_thread(practice_admin_settings.is_enabled, payload.get("organization_id"))


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=settings.access_token_expire_minutes))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, settings.secret_key, algorithm=settings.algorithm)


def decode_access_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
    except JWTError:
        return None


def is_sign_in_token(payload: dict) -> bool:
    """A token from a finished sign-in. The MFA challenge tokens login hands
    out after the password step (type mfa_challenge / mfa_challenge_native)
    are signed with the same key and carry the same user claims, so without
    this they worked as a full sign-in for their five minutes, skipping the
    second factor. They are only good at /auth/login/mfa*, which decode them
    directly."""
    return not payload.get("type")


async def _session_is_active(jti: str) -> bool:
    """Whether this sign-in hasn't been ended (signed out, revoked, org
    suspended). It's a database read, so it runs on a worker thread: run
    directly in this async dependency it held up every other request on
    the machine while it waited."""
    from ..services import device_security_service as dss

    return await asyncio.to_thread(dss.is_session_active, jti)


async def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> dict:
    """FastAPI dependency — decodes JWT from Authorization header.

    Async so FastAPI runs it directly in the event loop (not a thread pool),
    preventing thread exhaustion on high-concurrency routes.
    Raises HTTP 401 when the token is missing or invalid.
    Returns the decoded payload dict (includes sub, email, role).

    The token comes from the Authorization header, or for the website with
    cookie sign-in on, the httpOnly session cookie (core/session_cookie.py);
    a cookie-signed request that changes something needs the web header.
    """
    from . import session_cookie

    token, source = session_cookie.request_token(request, credentials.credentials if credentials else None)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if source == "cookie" and not session_cookie.cookie_request_allowed(request):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Request not allowed.")
    payload = decode_access_token(token)
    if not payload or not is_sign_in_token(payload):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if payload.get("jti") and not await _session_is_active(payload.get("jti")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has ended. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if payload.get("role") == "participant" and not participant_may_call(request.url.path):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Participants Portal accounts can't access this.",
        )
    if payload.get("role") == "practice_admin" and not await practice_admin_may_call(request.url.path, payload):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your role doesn't have access to this.",
        )
    _count_ai_use_as(payload)
    return payload


def _count_ai_use_as(payload: dict) -> None:
    """AI calls made for this request count toward this user's and their
    organisation's limits (services/ai_usage_guard.py), not the address's."""
    from ..services import ai_usage_guard

    ai_usage_guard.set_request_user(payload.get("sub"), payload.get("organization_id"))


async def get_optional_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> Optional[dict]:
    """Like get_current_user but returns None instead of raising 401.

    Use on routes that should work unauthenticated but scope data by org when
    a valid token is present.
    """
    from . import session_cookie

    token, source = session_cookie.request_token(request, credentials.credentials if credentials else None)
    if not token:
        return None
    if source == "cookie" and not session_cookie.cookie_request_allowed(request):
        return None
    payload = decode_access_token(token)
    if not payload or not is_sign_in_token(payload):
        return None
    if payload.get("role") == "participant" and not participant_may_call(request.url.path):
        return None
    if payload.get("role") == "practice_admin" and not await practice_admin_may_call(request.url.path, payload):
        return None
    # A signed-out session's token is anonymous here too, as in get_current_user.
    if payload.get("jti") and not await _session_is_active(payload.get("jti")):
        return None
    _count_ai_use_as(payload)
    return payload


def require_role(allowed_roles: list[str]):
    """FastAPI dependency factory — validates JWT and enforces role membership.

    Usage:
        @router.get("/protected")
        async def endpoint(user=Depends(require_role(["support_coordinator", "support_worker"]))):
            ...
    """
    async def dependency(user: dict = Depends(get_current_user)) -> dict:
        role = user.get("role", "support_worker")
        if role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied — required role(s): {', '.join(allowed_roles)}",
            )
        return user
    return dependency
