"""Appointments: clients seeing a practitioner (counselling, PBS sessions,
assessments, clinical supervision), booked by the office (migration 281,
docs/roles/practice_admin_plan.md).

Separate from shifts on purpose: no clock in, worker app, payroll or shift
notes. Anyone who can schedule (coordinators, the director, and a practice
coordinator while the organisation has that role on) books for the whole
organisation. Nothing here is clinical: office_notes are for parking and
interpreters, and the client is shown by name only.

Practitioners are the active members who see clients: organization_members
.sees_clients true, or left unset for a support coordinator (the
practitioners in a PBS practice).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator

from ..core.access import can_schedule, get_user_id, get_user_organization_id
from ..core.security import get_current_user
from ..services import audit_service, practice_admin_settings
from . import organization_services
from ..services.supabase_client import get_supabase_admin

router = APIRouter(prefix="/appointments", tags=["appointments"])

ServiceType = Literal[
    "session", "initial_assessment", "pbs_session", "counselling", "assessment",
    "report_writing", "supervision", "group", "support_coordination", "other",
]
DeliveryMode = Literal["clinic", "telehealth", "home", "community"]
FundingSource = Literal["ndis", "medicare", "private", "organisation"]
Status = Literal["booked", "confirmed", "completed", "cancelled", "did_not_attend"]

_COLUMNS = (
    "id, participant_id, client_name, practitioner_id, starts_at, ends_at, service_type, "
    "delivery_mode, funding_source, status, cancellation_reason, office_notes, telehealth_link, created_at"
)
# Migration 282: the provider's own service booked, and its name at the time.
_SERVICE_COLUMNS = ", service_id, service_name"


_service_columns_seen = False


def _has_service_columns(db) -> bool:
    """True once the database has migration 282's columns (remembered when
    seen; checked again otherwise, so a later migration is picked up)."""
    global _service_columns_seen
    if not _service_columns_seen:
        try:
            db.table("appointments").select("service_id, service_name").limit(1).execute()
            _service_columns_seen = True
        except Exception:
            return False
    return True


def _select(db, org_id: str):
    """Appointments with the service columns when the database has them."""
    cols = _COLUMNS + (_SERVICE_COLUMNS if _has_service_columns(db) else "")
    return db.table("appointments").select(cols).eq("organization_id", org_id)


def _apply_service(org_id: str, service_id: Optional[str], target: dict) -> None:
    """Fill service_id, service_name and service_type from the provider's own list."""
    if not service_id:
        return
    service = organization_services.service_in_org(org_id, service_id)
    if not service:
        raise HTTPException(status_code=422, detail="That service isn't on your list any more.")
    target["service_id"] = service["id"]
    target["service_name"] = service["name"]
    target["service_type"] = service.get("kind") or "session"
# Roles whose members can be practitioners. Never a participant login.
_PRACTITIONER_ROLES = ("support_coordinator", "managing_director", "support_worker", "practice_admin")


def _org(user: dict) -> str:
    if not can_schedule(user):
        raise HTTPException(status_code=403, detail="Booking access required.")
    org_id = get_user_organization_id(user)
    if not org_id:
        raise HTTPException(status_code=403, detail="Organisation membership required.")
    return str(org_id)


def _parse(value: str, field: str) -> datetime:
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=422, detail=f"{field} isn't a date and time.")
    if dt.tzinfo is None:
        raise HTTPException(status_code=422, detail=f"{field} needs a time zone.")
    return dt


def sees_clients(member: dict) -> bool:
    flag = member.get("sees_clients")
    if flag is None:
        return member.get("role") == "support_coordinator"
    return flag is True


def practitioners(org_id: str) -> list[dict]:
    """Active members who take appointments, with name and discipline."""
    db = get_supabase_admin()
    try:
        members = (
            db.table("organization_members")
            .select("user_id, role, sees_clients, discipline")
            .eq("organization_id", org_id)
            .eq("is_active", "true")
            .execute()
            .data
            or []
        )
    except Exception:  # before migration 281: coordinators only
        members = [
            {**m, "sees_clients": None, "discipline": None}
            for m in (
                db.table("organization_members")
                .select("user_id, role")
                .eq("organization_id", org_id)
                .eq("is_active", "true")
                .execute()
                .data
                or []
            )
        ]
    chosen = [m for m in members if m.get("role") in _PRACTITIONER_ROLES and sees_clients(m)]
    ids = [m["user_id"] for m in chosen if m.get("user_id")]
    names: dict[str, dict] = {}
    if ids:
        for u in (
            db.table("users").select("id, full_name, email, profile_photo_url").in_("id", ids).execute().data or []
        ):
            names[u["id"]] = u
    out = []
    for m in chosen:
        u = names.get(m["user_id"], {})
        out.append({
            "id": m["user_id"],
            "full_name": u.get("full_name") or u.get("email") or "Practitioner",
            "photo_url": u.get("profile_photo_url"),
            "discipline": m.get("discipline"),
            "role": m.get("role"),
        })
    return sorted(out, key=lambda p: (p["full_name"] or "").lower())


def _participant_in_org(db, participant_id: str, org_id: str) -> dict:
    rows = (
        db.table("participants")
        .select("id, full_name, preferred_name, is_purged")
        .eq("id", participant_id)
        .eq("organization_id", org_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows or rows[0].get("is_purged"):
        raise HTTPException(status_code=404, detail="Participant not found.")
    return rows[0]


def _clashes(db, org_id: str, practitioner_id: str, start: datetime, end: datetime, skip_id: Optional[str] = None) -> list[dict]:
    rows = (
        db.table("appointments")
        .select("id, starts_at, ends_at, participant_id, client_name, status")
        .eq("organization_id", org_id)
        .eq("practitioner_id", practitioner_id)
        .lt("starts_at", end.astimezone(timezone.utc).isoformat())
        .gt("ends_at", start.astimezone(timezone.utc).isoformat())
        .execute()
        .data
        or []
    )
    return [r for r in rows if r.get("status") != "cancelled" and r.get("id") != skip_id]


def _with_names(db, rows: list[dict], org_id: str) -> list[dict]:
    pids = sorted({r["participant_id"] for r in rows if r.get("participant_id")})
    uids = sorted({r["practitioner_id"] for r in rows if r.get("practitioner_id")})
    people = {}
    if pids:
        for p in (
            db.table("participants").select("id, full_name, preferred_name, plan_management_type")
            .eq("organization_id", org_id).in_("id", pids).execute().data or []
        ):
            people[p["id"]] = p
    staff = {}
    if uids:
        for u in db.table("users").select("id, full_name, email").in_("id", uids).execute().data or []:
            staff[u["id"]] = u.get("full_name") or u.get("email")
    out = []
    for r in rows:
        p = people.get(r.get("participant_id") or "", {})
        out.append({
            **r,
            "client_display_name": p.get("preferred_name") or p.get("full_name") or r.get("client_name") or "Client",
            "practitioner_name": staff.get(r.get("practitioner_id")),
        })
    return out


class AppointmentIn(BaseModel):
    participant_id: Optional[str] = None
    client_name: Optional[str] = Field(default=None, max_length=160)
    practitioner_id: str
    starts_at: str
    ends_at: str
    service_type: ServiceType = "session"
    # One of the provider's own services (Settings > Services). Wins over
    # service_type, which is then set from the service's kind.
    service_id: Optional[str] = None
    delivery_mode: DeliveryMode = "clinic"
    funding_source: Optional[FundingSource] = None
    office_notes: Optional[str] = Field(default=None, max_length=1000)
    telehealth_link: Optional[str] = Field(default=None, max_length=500)
    # Book even though the practitioner already has something at that time.
    allow_clash: bool = False

    @model_validator(mode="after")
    def _client(self):
        if not self.participant_id and not (self.client_name or "").strip():
            raise ValueError("Choose a participant or type the client's name.")
        return self


class AppointmentChange(BaseModel):
    practitioner_id: Optional[str] = None
    starts_at: Optional[str] = None
    ends_at: Optional[str] = None
    service_type: Optional[ServiceType] = None
    service_id: Optional[str] = None
    delivery_mode: Optional[DeliveryMode] = None
    funding_source: Optional[FundingSource] = None
    status: Optional[Status] = None
    cancellation_reason: Optional[str] = Field(default=None, max_length=500)
    office_notes: Optional[str] = Field(default=None, max_length=1000)
    telehealth_link: Optional[str] = Field(default=None, max_length=500)
    allow_clash: bool = False


@router.get("/setup")
async def appointments_setup(current_user: dict = Depends(get_current_user)):
    """What the office pages need to lay themselves out."""
    org_id = _org(current_user)
    return {
        "practitioners": practitioners(org_id),
        "uses_support_workers": practice_admin_settings.uses_support_workers(org_id),
        # The provider's own services; empty means the built-in types are used.
        "services": organization_services.active_services(org_id),
    }


@router.get("")
async def list_appointments(
    start: str = Query(..., description="ISO date or date-time, inclusive"),
    end: str = Query(..., description="ISO date or date-time, exclusive"),
    practitioner_id: Optional[str] = None,
    participant_id: Optional[str] = None,
    current_user: dict = Depends(get_current_user),
):
    org_id = _org(current_user)
    db = get_supabase_admin()
    q = (
        _select(db, org_id)
        .gte("starts_at", start)
        .lt("starts_at", end)
        .order("starts_at")
        .limit(2000)
    )
    if practitioner_id:
        q = q.eq("practitioner_id", practitioner_id)
    if participant_id:
        q = q.eq("participant_id", participant_id)
    return _with_names(db, q.execute().data or [], org_id)


@router.post("", status_code=201)
async def book_appointment(body: AppointmentIn, current_user: dict = Depends(get_current_user)):
    org_id = _org(current_user)
    db = get_supabase_admin()
    start, end = _parse(body.starts_at, "Start"), _parse(body.ends_at, "End")
    if end <= start:
        raise HTTPException(status_code=422, detail="The end needs to be after the start.")
    if body.practitioner_id not in {p["id"] for p in practitioners(org_id)}:
        raise HTTPException(status_code=422, detail="That person doesn't take appointments here.")
    if body.participant_id:
        _participant_in_org(db, body.participant_id, org_id)
    clashes = _clashes(db, org_id, body.practitioner_id, start, end)
    if clashes and not body.allow_clash:
        raise HTTPException(status_code=409, detail={"code": "clash", "message": "They already have an appointment then.", "clashes": clashes})

    row = {
        "organization_id": org_id,
        "participant_id": body.participant_id or None,
        "client_name": None if body.participant_id else (body.client_name or "").strip(),
        "practitioner_id": body.practitioner_id,
        "starts_at": start.astimezone(timezone.utc).isoformat(),
        "ends_at": end.astimezone(timezone.utc).isoformat(),
        "service_type": body.service_type,
        "delivery_mode": body.delivery_mode,
        "funding_source": body.funding_source,
        "office_notes": (body.office_notes or "").strip() or None,
        "telehealth_link": (body.telehealth_link or "").strip() or None,
        "created_by": str(get_user_id(current_user)),
    }
    _apply_service(org_id, body.service_id, row)
    created = (db.table("appointments").insert(row).execute().data or [None])[0]
    if not created:
        raise HTTPException(status_code=500, detail="The appointment wasn't saved. Try again.")
    try:
        await audit_service.log_action(
            action_type="appointment.booked", entity_type="appointment", entity_id=created["id"],
            user_id=str(get_user_id(current_user)), organization_id=org_id,
            after_state={k: created.get(k) for k in ("participant_id", "practitioner_id", "starts_at", "ends_at", "service_type")},
        )
    except Exception:
        pass
    return _with_names(db, [created], org_id)[0]


@router.patch("/{appointment_id}")
async def change_appointment(appointment_id: str, body: AppointmentChange, current_user: dict = Depends(get_current_user)):
    org_id = _org(current_user)
    db = get_supabase_admin()
    rows = _select(db, org_id).eq("id", appointment_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    current = rows[0]
    update = body.model_dump(exclude_unset=True, exclude={"allow_clash"})
    if "service_id" in update:
        service_id = update.pop("service_id")
        if service_id:
            _apply_service(org_id, service_id, update)
        else:
            update.update(service_id=None, service_name=None)

    if body.status == "cancelled" and not (body.cancellation_reason or current.get("cancellation_reason") or "").strip():
        raise HTTPException(status_code=422, detail="Say why it's cancelled.")
    if "practitioner_id" in update and update["practitioner_id"] not in {p["id"] for p in practitioners(org_id)}:
        raise HTTPException(status_code=422, detail="That person doesn't take appointments here.")

    start = _parse(update["starts_at"], "Start") if "starts_at" in update else _parse(current["starts_at"], "Start")
    end = _parse(update["ends_at"], "End") if "ends_at" in update else _parse(current["ends_at"], "End")
    if end <= start:
        raise HTTPException(status_code=422, detail="The end needs to be after the start.")
    if "starts_at" in update:
        update["starts_at"] = start.astimezone(timezone.utc).isoformat()
    if "ends_at" in update:
        update["ends_at"] = end.astimezone(timezone.utc).isoformat()

    moved = any(k in update for k in ("starts_at", "ends_at", "practitioner_id"))
    if moved and update.get("status", current["status"]) != "cancelled":
        clashes = _clashes(db, org_id, update.get("practitioner_id", current["practitioner_id"]), start, end, skip_id=appointment_id)
        if clashes and not body.allow_clash:
            raise HTTPException(status_code=409, detail={"code": "clash", "message": "They already have an appointment then.", "clashes": clashes})

    for key in ("office_notes", "telehealth_link", "cancellation_reason"):
        if key in update:
            update[key] = (update[key] or "").strip() or None
    if not update:
        return _with_names(db, [current], org_id)[0]
    update["updated_at"] = datetime.now(timezone.utc).isoformat()
    saved = (db.table("appointments").update(update).eq("id", appointment_id).eq("organization_id", org_id).execute().data or [None])[0]
    try:
        await audit_service.log_action(
            action_type="appointment.changed", entity_type="appointment", entity_id=appointment_id,
            user_id=str(get_user_id(current_user)), organization_id=org_id,
            before_state={k: current.get(k) for k in update if k != "updated_at"},
            after_state={k: v for k, v in update.items() if k != "updated_at"},
        )
    except Exception:
        pass
    return _with_names(db, [saved or {**current, **update}], org_id)[0]
