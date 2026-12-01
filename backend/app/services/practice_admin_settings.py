"""Per-organisation settings for the practice_admin role (migration 278).

* is_enabled(org): the organisation's switch. While it is off, a
  practice_admin user gets no access anywhere (access.py checks it).
  Fails closed: a missing column, missing org or database error all mean off.
* role_label(...): what a role is called in an organisation. Labels are for
  display only and never feed a permission check.

Kept for a minute per organisation, like subscription_access; forget()
clears it after the switch is changed.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Mapping, Optional

logger = logging.getLogger(__name__)

CACHE_SECONDS = 60
_cache: dict[str, tuple[bool, float]] = {}

DEFAULT_ROLE_LABELS: dict[str, str] = {
    "managing_director": "Managing director",
    "support_coordinator": "Support coordinator",
    "practice_admin": "Practice coordinator",
    "support_worker": "Support worker",
    "participant": "Participant",
}
# Roles an organisation may rename.
LABELLED_ROLES = frozenset(DEFAULT_ROLE_LABELS)
MAX_LABEL_LENGTH = 40


def _load_enabled(organization_id: str) -> bool:
    from .supabase_client import get_supabase_admin

    try:
        rows = (
            get_supabase_admin()
            .table("organizations")
            .select("practice_admin_enabled")
            .eq("organization_id", organization_id)
            .limit(1)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("practice_admin switch not read for %s: %s", organization_id, exc)
        return False
    return bool(rows and rows[0].get("practice_admin_enabled") is True)


def is_enabled(organization_id: Optional[str], *, use_cache: bool = True) -> bool:
    if not organization_id:
        return False
    key = str(organization_id)
    cached = _cache.get(key)
    if use_cache and cached and cached[1] > time.monotonic():
        return cached[0]
    enabled = _load_enabled(key)
    _cache[key] = (enabled, time.monotonic() + CACHE_SECONDS)
    return enabled


def get_settings(organization_id: str) -> dict[str, Any]:
    """The switch and role names as Settings shows them. Before migration
    278 is applied this reads as off with the standard names."""
    from .supabase_client import get_supabase_admin

    try:
        rows = (
            get_supabase_admin()
            .table("organizations")
            .select("practice_admin_enabled, role_labels")
            .eq("organization_id", organization_id)
            .limit(1)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("practice_admin settings not read for %s: %s", organization_id, exc)
        rows = []
    row = rows[0] if rows else {}
    custom = row.get("role_labels") if isinstance(row.get("role_labels"), Mapping) else {}
    return {
        "enabled": row.get("practice_admin_enabled") is True,
        "custom_labels": dict(custom),
        "labels": {role: role_label(role, custom) for role in DEFAULT_ROLE_LABELS},
        "uses_support_workers": uses_support_workers(organization_id),
    }


def uses_support_workers(organization_id: Optional[str]) -> bool:
    """Whether the practice has support workers on shifts (migration 281).
    True until the director says otherwise, and on a database without 281."""
    if not organization_id:
        return True
    from .supabase_client import get_supabase_admin

    try:
        rows = (
            get_supabase_admin()
            .table("organizations")
            .select("uses_support_workers")
            .eq("organization_id", str(organization_id))
            .limit(1)
            .execute()
            .data
            or []
        )
    except Exception:
        return True
    return not (rows and rows[0].get("uses_support_workers") is False)


def save_settings(
    organization_id: str,
    *,
    enabled: Optional[bool] = None,
    role_labels: Any = None,
    uses_support_workers: Optional[bool] = None,
) -> dict[str, Any]:
    """Change the switch and/or the role names. Raises ValueError for a bad
    label. Clears the cached switch so the change applies at once here."""
    from .supabase_client import get_supabase_admin

    update: dict[str, Any] = {}
    if enabled is not None:
        update["practice_admin_enabled"] = bool(enabled)
    if role_labels is not None:
        update["role_labels"] = clean_role_labels(role_labels)
    if uses_support_workers is not None:
        update["uses_support_workers"] = bool(uses_support_workers)
    if update:
        (
            get_supabase_admin()
            .table("organizations")
            .update(update)
            .eq("organization_id", organization_id)
            .execute()
        )
        forget(organization_id)
    return get_settings(organization_id)


def forget(organization_id: Optional[str] = None) -> None:
    if organization_id:
        _cache.pop(str(organization_id), None)
    else:
        _cache.clear()


def role_label(role: Optional[str], org_labels: Optional[Mapping[str, Any]] = None) -> str:
    """The organisation's name for `role`, else the standard one."""
    key = (role or "").strip()
    custom = (org_labels or {}).get(key) if isinstance(org_labels, Mapping) else None
    if isinstance(custom, str) and custom.strip():
        return custom.strip()
    return DEFAULT_ROLE_LABELS.get(key) or key.replace("_", " ").capitalize()


def clean_role_labels(raw: Any) -> dict[str, str]:
    """Validate labels before saving: known roles only, plain text, at most
    MAX_LABEL_LENGTH characters. A blank label removes the custom name."""
    if not isinstance(raw, Mapping):
        raise ValueError("Role labels must be an object of role to name.")
    cleaned: dict[str, str] = {}
    for role, label in raw.items():
        if role not in LABELLED_ROLES:
            raise ValueError(f"Unknown role '{role}'.")
        if label is None:
            continue
        if not isinstance(label, str):
            raise ValueError(f"The name for {role} must be text.")
        text = " ".join(label.split())
        if not text:
            continue
        if len(text) > MAX_LABEL_LENGTH:
            raise ValueError(f"Keep the name for {role} to {MAX_LABEL_LENGTH} characters.")
        if any(ch in text for ch in "<>{}"):
            raise ValueError(f"The name for {role} can't contain < > {{ or }}.")
        cleaned[role] = text
    return cleaned
