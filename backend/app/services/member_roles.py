"""Several roles for one person in one organisation (migration 280).

organization_members.role is the main role. extra_roles holds the others.
The person works as one role at a time: the role in their sign-in token.
Switching (POST /api/auth/switch-role) issues a new token for another role
they hold, so every existing per-role check reads one role, as before.
"""
from __future__ import annotations

import logging
from typing import Iterable, Optional

from .supabase_client import get_supabase_admin

logger = logging.getLogger(__name__)

# Roles that can be added on top of a main role. Never the director (an
# organisation has exactly one, set at sign-up), a participant or CareCliQ staff.
EXTRA_ROLE_CHOICES = ("support_worker", "support_coordinator", "practice_admin")
# Main roles that can hold extra roles.
CAN_HOLD_EXTRA = ("support_worker", "support_coordinator", "practice_admin", "managing_director")


def _clean(roles: Optional[Iterable]) -> list[str]:
    out: list[str] = []
    for r in roles or []:
        if isinstance(r, str) and r in EXTRA_ROLE_CHOICES and r not in out:
            out.append(r)
    return out


def membership(user_id: str, org_id: str) -> Optional[dict]:
    """The active membership row: role, extra_roles, last_role. None if there
    is none. Tolerates a database without migration 280 (no extra roles)."""
    db = get_supabase_admin()
    try:
        res = (
            db.table("organization_members")
            .select("id, role, extra_roles, last_role")
            .eq("user_id", user_id)
            .eq("organization_id", org_id)
            .eq("is_active", "true")
            .limit(1)
            .execute()
        )
    except Exception as exc:  # 280 not applied yet
        logger.debug("membership with extra roles failed, falling back: %s", exc)
        try:
            res = (
                db.table("organization_members")
                .select("id, role")
                .eq("user_id", user_id)
                .eq("organization_id", org_id)
                .eq("is_active", "true")
                .limit(1)
                .execute()
            )
        except Exception as exc2:
            logger.debug("membership lookup failed: %s", exc2)
            return None
    rows = res.data or []
    if not rows:
        return None
    row = dict(rows[0])
    row["extra_roles"] = _clean(row.get("extra_roles")) if row.get("role") in CAN_HOLD_EXTRA else []
    return row


def member_by_id(member_id: str, org_id: Optional[str]) -> Optional[dict]:
    """A membership row in this organisation, with extra roles (empty on a
    database without migration 280)."""
    if not org_id:
        return None
    db = get_supabase_admin()
    try:
        res = (
            db.table("organization_members")
            .select("id, user_id, role, extra_roles, last_role")
            .eq("id", member_id)
            .eq("organization_id", org_id)
            .limit(1)
            .execute()
        )
    except Exception:
        try:
            res = (
                db.table("organization_members")
                .select("id, user_id, role")
                .eq("id", member_id)
                .eq("organization_id", org_id)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            logger.debug("member_by_id failed: %s", exc)
            return None
    rows = res.data or []
    if not rows:
        return None
    row = dict(rows[0])
    row["extra_roles"] = _clean(row.get("extra_roles"))
    return row


def held_roles(row: Optional[dict]) -> list[str]:
    """Main role first, then the extra roles."""
    if not row or not row.get("role"):
        return []
    main = row["role"]
    return [main, *[r for r in row.get("extra_roles") or [] if r != main]]


def roles_for(user_id: Optional[str], org_id: Optional[str], fallback: Optional[str] = None) -> list[str]:
    if not user_id or not org_id:
        return [fallback] if fallback else []
    roles = held_roles(membership(str(user_id), str(org_id)))
    return roles or ([fallback] if fallback else [])


def can_work_as(role: str, org_id: Optional[str]) -> bool:
    """Roles with their own switch: a practice coordinator only while the
    organisation has the role on (read fresh, since this grants access)."""
    if role == "practice_admin":
        from . import practice_admin_settings

        return practice_admin_settings.is_enabled(org_id, use_cache=False)
    return True


def sign_in_role(row: Optional[dict], main_role: str, org_id: Optional[str]) -> str:
    """The role to open the app in: the one used last, if they still hold it
    and can work as it; otherwise the main role."""
    last = (row or {}).get("last_role")
    if last and last in held_roles(row) and can_work_as(last, org_id):
        return last
    return main_role


def remember_role(member_id: str, role: str) -> None:
    try:
        get_supabase_admin().table("organization_members").update({"last_role": role}).eq("id", member_id).execute()
    except Exception as exc:
        logger.debug("remember_role failed: %s", exc)


def validate_extra_roles(main_role: str, requested: Iterable, allowed: Iterable[str]) -> list[str]:
    """Cleaned list, or ValueError with a message for the person."""
    if main_role not in CAN_HOLD_EXTRA:
        raise ValueError("This person can't hold other roles.")
    allowed_set = set(allowed)
    out: list[str] = []
    for r in requested or []:
        if not isinstance(r, str) or r not in EXTRA_ROLE_CHOICES:
            raise ValueError(f"{r} can't be added as an extra role.")
        if r not in allowed_set:
            raise ValueError(f"Your organisation can't give the {r} role yet.")
        if r != main_role and r not in out:
            out.append(r)
    return out
