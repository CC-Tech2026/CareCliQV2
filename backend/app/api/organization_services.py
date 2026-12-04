"""Each provider's own list of services (migration 282).

The managing director adds, edits, reorders and archives them in Settings >
Services. Booking screens read the active ones through /api/appointments/setup
(appointments.py), so anyone who can book sees them without being able to
change them. Archived, never deleted: past appointments keep their link and
their saved name.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from ..core.access import get_user_id, get_user_organization_id, is_managing_director
from ..core.security import get_current_user
from ..services import audit_service
from ..services.supabase_client import get_supabase_admin

router = APIRouter(prefix="/organization/services", tags=["organization-services"])

Kind = Literal[
    "session", "initial_assessment", "pbs_session", "counselling", "assessment",
    "report_writing", "supervision", "group", "support_coordination", "other",
]
DeliveryMode = Literal["clinic", "telehealth", "home", "community"]
FundingSource = Literal["ndis", "medicare", "private", "organisation"]

COLUMNS = (
    "id, name, kind, default_minutes, delivery_mode, funding_source, ndis_item_number, "
    "medicare_item_number, price_cents, is_active, sort_order"
)

# Offered to a provider with an empty list, to tick and add in one go. Plain
# starting points; the director renames, re-times and prices them.
SUGGESTIONS: list[dict] = [
    {"name": "Initial assessment", "kind": "initial_assessment", "default_minutes": 90},
    {"name": "Therapy session", "kind": "session", "default_minutes": 60},
    {"name": "Counselling", "kind": "counselling", "default_minutes": 60},
    {"name": "Psychotherapy", "kind": "session", "default_minutes": 60},
    {"name": "Positive behaviour support session", "kind": "pbs_session", "default_minutes": 60},
    {"name": "Functional capacity assessment", "kind": "assessment", "default_minutes": 120},
    {"name": "Psychosocial assessment", "kind": "assessment", "default_minutes": 90},
    {"name": "Report writing", "kind": "report_writing", "default_minutes": 60},
    {"name": "Support coordination", "kind": "support_coordination", "default_minutes": 60},
    {"name": "Group program", "kind": "group", "default_minutes": 90},
    {"name": "Clinical supervision", "kind": "supervision", "default_minutes": 60},
    {"name": "Telehealth session (Medicare)", "kind": "session", "default_minutes": 50,
     "delivery_mode": "telehealth", "funding_source": "medicare"},
]


def active_services(org_id: str) -> list[dict]:
    """The organisation's bookable services, in their set order. Empty before
    migration 282 or when the provider hasn't made a list yet."""
    try:
        rows = (
            get_supabase_admin().table("organization_services").select(COLUMNS)
            .eq("organization_id", org_id).eq("is_active", "true")
            .order("sort_order").order("name").execute().data
            or []
        )
    except Exception:
        return []
    return rows


def service_in_org(org_id: str, service_id: str) -> Optional[dict]:
    """An active service of this organisation, or None."""
    return next((s for s in active_services(org_id) if str(s.get("id")) == str(service_id)), None)


def _director_org(user: dict) -> str:
    if not is_managing_director(user):
        raise HTTPException(status_code=403, detail="Only the managing director can change the services list.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organisation membership required.")
    return str(org_id)


def _clean_item(value: Optional[str]) -> Optional[str]:
    v = (value or "").strip()
    return v or None


class ServiceIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: Kind = "session"
    default_minutes: int = Field(default=60, ge=5, le=600)
    delivery_mode: Optional[DeliveryMode] = None
    funding_source: Optional[FundingSource] = None
    ndis_item_number: Optional[str] = Field(default=None, max_length=40)
    medicare_item_number: Optional[str] = Field(default=None, max_length=20)
    price_cents: Optional[int] = Field(default=None, ge=0, le=100_000_000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("Give the service a name.")
        return v


class ServiceChange(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    kind: Optional[Kind] = None
    default_minutes: Optional[int] = Field(default=None, ge=5, le=600)
    delivery_mode: Optional[DeliveryMode] = None
    funding_source: Optional[FundingSource] = None
    ndis_item_number: Optional[str] = Field(default=None, max_length=40)
    medicare_item_number: Optional[str] = Field(default=None, max_length=20)
    price_cents: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    is_active: Optional[bool] = None
    sort_order: Optional[int] = Field(default=None, ge=0, le=10_000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = " ".join(v.split())
        if not v:
            raise ValueError("Give the service a name.")
        return v


class BulkIn(BaseModel):
    services: list[ServiceIn] = Field(min_length=1, max_length=50)


def _all(org_id: str) -> list[dict]:
    return (
        get_supabase_admin().table("organization_services").select(COLUMNS)
        .eq("organization_id", org_id).order("sort_order").order("name").execute().data
        or []
    )


def _name_taken(org_id: str, name: str, skip_id: Optional[str] = None) -> bool:
    key = name.strip().lower()
    return any(
        s.get("is_active") and (s.get("name") or "").strip().lower() == key and str(s.get("id")) != str(skip_id)
        for s in _all(org_id)
    )


async def _audit(user: dict, org_id: str, action: str, entity_id: str, before=None, after=None) -> None:
    try:
        await audit_service.log_action(
            action_type=action, entity_type="organization_service", entity_id=entity_id,
            user_id=str(get_user_id(user)), organization_id=org_id,
            before_state=before, after_state=after,
        )
    except Exception:
        pass


@router.get("")
async def list_services(current_user: dict = Depends(get_current_user)):
    """Every service, archived ones included, plus starting suggestions."""
    org_id = _director_org(current_user)
    return {"services": _all(org_id), "suggestions": SUGGESTIONS}


def _row(org_id: str, body: ServiceIn, user: dict, sort_order: int) -> dict:
    return {
        "organization_id": org_id,
        "name": body.name,
        "kind": body.kind,
        "default_minutes": body.default_minutes,
        "delivery_mode": body.delivery_mode,
        "funding_source": body.funding_source,
        "ndis_item_number": _clean_item(body.ndis_item_number),
        "medicare_item_number": _clean_item(body.medicare_item_number),
        "price_cents": body.price_cents,
        "sort_order": sort_order,
        "created_by": str(get_user_id(user)),
    }


@router.post("", status_code=201)
async def add_service(body: ServiceIn, current_user: dict = Depends(get_current_user)):
    org_id = _director_org(current_user)
    if _name_taken(org_id, body.name):
        raise HTTPException(status_code=409, detail=f"There's already a service called {body.name}.")
    next_order = max((s.get("sort_order") or 0 for s in _all(org_id)), default=0) + 1
    created = (
        get_supabase_admin().table("organization_services")
        .insert(_row(org_id, body, current_user, next_order)).execute().data
        or [None]
    )[0]
    if not created:
        raise HTTPException(status_code=500, detail="The service wasn't saved. Try again.")
    await _audit(current_user, org_id, "organization_service.added", created["id"], after={"name": created.get("name")})
    return created


@router.post("/bulk", status_code=201)
async def add_services(body: BulkIn, current_user: dict = Depends(get_current_user)):
    """Add several at once (the suggestions). Names already on the list are skipped."""
    org_id = _director_org(current_user)
    existing = {(s.get("name") or "").strip().lower() for s in _all(org_id) if s.get("is_active")}
    order = max((s.get("sort_order") or 0 for s in _all(org_id)), default=0)
    rows = []
    for item in body.services:
        key = item.name.strip().lower()
        if key in existing:
            continue
        existing.add(key)
        order += 1
        rows.append(_row(org_id, item, current_user, order))
    if not rows:
        return {"added": []}
    added = get_supabase_admin().table("organization_services").insert(rows).execute().data or []
    await _audit(current_user, org_id, "organization_service.added", "bulk", after={"names": [r["name"] for r in rows]})
    return {"added": added}


@router.patch("/{service_id}")
async def change_service(service_id: str, body: ServiceChange, current_user: dict = Depends(get_current_user)):
    org_id = _director_org(current_user)
    db = get_supabase_admin()
    current = next((s for s in _all(org_id) if str(s.get("id")) == service_id), None)
    if not current:
        raise HTTPException(status_code=404, detail="Service not found.")
    update = body.model_dump(exclude_unset=True)
    for key in ("ndis_item_number", "medicare_item_number"):
        if key in update:
            update[key] = _clean_item(update[key])
    becomes_active = update.get("is_active", current.get("is_active"))
    name = update.get("name", current.get("name"))
    if becomes_active and ("name" in update or update.get("is_active") is True) and _name_taken(org_id, name, skip_id=service_id):
        raise HTTPException(status_code=409, detail=f"There's already a service called {name}.")
    if not update:
        return current
    update["updated_at"] = datetime.now(timezone.utc).isoformat()
    saved = (
        db.table("organization_services").update(update)
        .eq("id", service_id).eq("organization_id", org_id).execute().data
        or [None]
    )[0]
    action = (
        "organization_service.archived" if update.get("is_active") is False
        else "organization_service.restored" if update.get("is_active") is True
        else "organization_service.changed"
    )
    await _audit(
        current_user, org_id, action, service_id,
        before={k: current.get(k) for k in update if k != "updated_at"},
        after={k: v for k, v in update.items() if k != "updated_at"},
    )
    return saved or {**current, **update}
