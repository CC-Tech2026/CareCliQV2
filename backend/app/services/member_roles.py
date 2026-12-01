"""Several roles for one person in one organisation (migration 280).

organization_members.role is the main role. extra_roles holds the others.
The person works as one role at a time: the role in their sign-in token.
Sign-in always opens the main role. Switching (POST /api/auth/switch-role)
issues a new token for another role they hold, so every existing per-role
check reads one role, as before.

Only pairs that add something are allowed. The office roles nest: a
director can do everything a coordinator can, and a coordinator everything
a practice coordinator can, so holding two of them would only offer a
smaller view. Support work (shifts) is a different job. So the one useful
pairing is support worker plus one office role, either way round.
"""
from __future__ import annotations

import logging
from typing import Iterable, Optional

from .supabase_client import get_supabase_admin

logger = logging.getLogger(__name__)

# Roles that can be added on top of a main role. Never the director (an
# organisation has exactly one, set at sign-up), a participant or CareCliQ staff.
EXTRA_ROLE_CHOICES = ("support_worker", "support_coordinator", "practice_admin")
# Office roles, each covering everything the ones after it can do.
OFFICE_ROLES = ("managing_director", "support_coordinator", "practice_admin")


def extra_roles_allowed_for(main_role: str) -> tuple[str, ...]:
    """What can be added on top of this main role: support work for an
    office role, one office role (not director) for a support worker."""
    if main_role == "support_worker":
        return ("support_coordinator", "practice_admin")
    if main_role in OFFICE_ROLES:
        return ("support_worker",)
    return ()


def _clean(roles: Optional[Iterable]) -> list[str]:
    out: list[str] = []
    for r in roles or []:
        if isinstance(r, str) and r in EXTRA_ROLE_CHOICES and r not in out:
            out.append(r)
    return out


def _usable(main_role, extras) -> list[str]:
    """Extra roles that still make sense with this main role. Anything left
    over from a changed main role is ignored, never offered."""
    allowed = extra_roles_allowed_for(main_role or "")
    picked = [r for r in _clean(extras) if r in allowed]
    return picked[:1] if main_role == "support_worker" else picked


def membership(user_id: str, org_id: str) -> Optional[dict]:
    """The active membership row: role and extra_roles. None if there
    is none. Tolerates a database without migration 280 (no extra roles)."""
    db = get_supabase_admin()
    try:
        res = (
            db.table("organization_members")
            .select("id, role, extra_roles")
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
    row["extra_roles"] = _usable(row.get("role"), row.get("extra_roles"))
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
            .select("id, user_id, role, extra_roles")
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
    row["extra_roles"] = _usable(row.get("role"), row.get("extra_roles"))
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


def validate_extra_roles(main_role: str, requested: Iterable, allowed: Iterable[str]) -> list[str]:
    """Cleaned list, or ValueError with a message for the person."""
    fits = extra_roles_allowed_for(main_role)
    if not fits:
        raise ValueError("This person can't hold other roles.")
    allowed_set = set(allowed)
    out: list[str] = []
    for r in requested or []:
        if not isinstance(r, str) or r not in EXTRA_ROLE_CHOICES:
            raise ValueError(f"{r} can't be added as an extra role.")
        if r == main_role or r in out:
            continue
        if r not in fits:
            if main_role in OFFICE_ROLES and r in OFFICE_ROLES:
                if OFFICE_ROLES.index(main_role) < OFFICE_ROLES.index(r):
                    raise ValueError("Their main role can already do everything that role can.")
                raise ValueError("That role can do everything their main role can. Change their main role instead.")
            raise ValueError(f"{r} can't be added to this person's role.")
        if r not in allowed_set:
            raise ValueError(f"Your organisation can't give the {r} role yet.")
        out.append(r)
    if main_role == "support_worker" and len(out) > 1:
        raise ValueError("Pick one office role. A support coordinator already covers the practice coordinator's work.")
    return out
