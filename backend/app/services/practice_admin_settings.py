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
