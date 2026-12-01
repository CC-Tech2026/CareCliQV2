"""Settings: the practice coordinator role (practice_admin) for PBS practices,
docs/roles/practice_admin_plan.md.

Coordinators and the director can see whether the role is on and what each
role is called here; only the managing director changes either. Turning the
role off locks practice coordinators out at once (core/security.py).
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..core.access import get_user_id, get_user_organization_id, has_org_wide_access, is_managing_director
from ..core.security import get_current_user
from ..services import audit_service, practice_admin_settings

router = APIRouter(prefix="/organization/practice-admin", tags=["practice-admin-settings"])


class PracticeAdminSettingsBody(BaseModel):
    enabled: Optional[bool] = None
    role_labels: Optional[dict[str, Optional[str]]] = None
    # Whether the practice has support workers on shifts (migration 281).
    uses_support_workers: Optional[bool] = None


def _org(user: dict) -> str:
    if not has_org_wide_access(user):
        raise HTTPException(status_code=403, detail="Coordinator or managing director access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organisation membership required.")
    return str(org_id)


@router.get("")
async def practice_admin_setting(current_user: dict = Depends(get_current_user)):
    settings = practice_admin_settings.get_settings(_org(current_user))
    return {**settings, "can_change": is_managing_director(current_user)}


@router.put("")
async def change_practice_admin_setting(
    body: PracticeAdminSettingsBody, current_user: dict = Depends(get_current_user)
):
    org_id = _org(current_user)
    if not is_managing_director(current_user):
        raise HTTPException(status_code=403, detail="Only the managing director can change this.")
    try:
        settings = practice_admin_settings.save_settings(
            org_id, enabled=body.enabled, role_labels=body.role_labels,
            uses_support_workers=body.uses_support_workers,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    try:
        await audit_service.log_action(
            action_type="organization.practice_admin_settings_changed",
            entity_type="organization", entity_id=org_id, user_id=str(get_user_id(current_user)),
            organization_id=org_id,
            details={
                "enabled": body.enabled,
                "labels_changed": body.role_labels is not None,
                "uses_support_workers": body.uses_support_workers,
            },
        )
    except Exception:
        pass
    return {**settings, "can_change": True}
