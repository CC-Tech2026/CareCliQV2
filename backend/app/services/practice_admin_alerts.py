"""Office alerts and due dates for the practice coordinator (practice_admin),
docs/roles/practice_admin_plan.md. Chosen by the user 2026-12-01: new
referrals, invoice problems, and plan and BSP due dates.

Only practice coordinators in organisations with the role switched on are
sent these. Coordinators and the director keep exactly the alerts they had;
the shared recipient list (_org_coordinator_user_ids) is left alone because
it also carries incidents and medication alerts.

Due dates are dates only: when a plan ends, when the participant's review is,
and when a behaviour support plan is due for its yearly review (12 months
after the newest BSP document's date, the NDIS Commission's minimum). Never
the content of any document.
"""

from __future__ import annotations

import hashlib
import logging
from datetime import date, timedelta
from typing import Any, Iterable, Optional

from . import practice_admin_settings
from .supabase_client import get_supabase_admin

logger = logging.getLogger(__name__)

DUE_WINDOW_DAYS = 30
BSP_REVIEW_DAYS = 365
OPEN_INVOICE_EXCLUDED = ("cancelled", "void", "paid", "draft")


# ── Who gets them ────────────────────────────────────────────────────────


def practice_admin_user_ids(org_id: Optional[str]) -> list[str]:
    """Active practice coordinators, only while the switch is on."""
    if not org_id or not practice_admin_settings.is_enabled(org_id, use_cache=False):
        return []
    try:
        rows = (
            get_supabase_admin()
            .table("users")
            .select("id, is_active")
            .eq("organization_id", org_id)
            .eq("role", "practice_admin")
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("practice_admin recipients not read for %s: %s", org_id, exc)
        return []
    return [str(r["id"]) for r in rows if r.get("id") and r.get("is_active") is not False]


async def _send(org_id: str, *, title: str, message: str, reference_key: str,
                action_url: Optional[str] = None, participant_id: Optional[str] = None,
                severity: str = "medium", exclude_user_id: Optional[str] = None) -> int:
    from .notification_service import notify_worker

    sent = 0
    for user_id in practice_admin_user_ids(org_id):
        if exclude_user_id and user_id == str(exclude_user_id):
            continue
        try:
            await notify_worker(
                user_id=user_id,
                org_id=org_id,
                event="coordinator_message",
                title=title,
                message=message,
                reference_key=reference_key,
                severity=severity,
                action_url=action_url,
                participant_id=participant_id,
                email_subject=title,
            )
            sent += 1
        except Exception as exc:
            logger.warning("practice_admin alert %s not sent to %s: %s", reference_key, user_id, exc)
    return sent


# ── New referrals (sent as they arrive) ──────────────────────────────────


async def notify_new_referral(
    org_id: Optional[str], intake: Optional[dict], *, added_by: Optional[str] = None
) -> int:
    """added_by: whoever put it on the board, who doesn't need telling."""
    if not org_id or not isinstance(intake, dict) or not intake.get("id"):
        return 0
    name = (intake.get("full_name") or "Someone").strip()
    source = (intake.get("source") or "").replace("_", " ").strip()
    return await _send(
        str(org_id),
        title="New referral",
        message=f"{name} has been referred{f' ({source})' if source else ''}. It's on the onboarding board.",
        reference_key=f"practice-admin:referral:{intake['id']}",
        action_url="/office/onboarding",
        exclude_user_id=added_by,
    )


# ── Due dates ────────────────────────────────────────────────────────────


def _as_date(value: Any) -> Optional[date]:
    if not value:
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def due_dates(org_id: str, *, today: date, window_days: int = DUE_WINDOW_DAYS) -> list[dict[str, Any]]:
    """Plan ends, reviews and BSP yearly reviews due within the window, and
    any already overdue. Dates and names only."""
    db = get_supabase_admin()
    horizon = today + timedelta(days=window_days)
    participants = (
        db.table("participants")
        .select("id, full_name, plan_end_date, upcoming_review_date, plan_status, is_purged")
        .eq("organization_id", org_id)
        .execute()
        .data
        or []
    )
    participants = [p for p in participants if p.get("is_purged") is not True and p.get("plan_status") != "inactive"]
    names = {str(p["id"]): p.get("full_name") or "Participant" for p in participants}
    items: list[dict[str, Any]] = []

    def add(kind: str, pid: str, due: Optional[date], label: str) -> None:
        if due and due <= horizon:
            items.append({
                "kind": kind,
                "participant_id": pid,
                "participant_name": names.get(pid, "Participant"),
                "due_date": due.isoformat(),
                "days_left": (due - today).days,
                "label": label,
            })

    for p in participants:
        pid = str(p["id"])
        end = _as_date(p.get("plan_end_date"))
        if end and end >= today - timedelta(days=window_days):
            add("plan_end", pid, end, "NDIS plan ends")
        add("review", pid, _as_date(p.get("upcoming_review_date")), "Participant review")

    if names:
        docs = (
            db.table("participant_documents")
            .select("participant_id, document_date, archived_at, category")
            .eq("organization_id", org_id)
            .eq("category", "behaviour_support_plan")
            .execute()
            .data
            or []
        )
        newest: dict[str, date] = {}
        for d in docs:
            pid, when = str(d.get("participant_id")), _as_date(d.get("document_date"))
            if d.get("archived_at") or pid not in names or not when:
                continue
            if pid not in newest or when > newest[pid]:
                newest[pid] = when
        for pid, when in newest.items():
            add("bsp_review", pid, when + timedelta(days=BSP_REVIEW_DAYS), "Behaviour support plan review")

    items.sort(key=lambda i: (i["due_date"], i["participant_name"]))
    return items


def _due_message(item: dict[str, Any]) -> tuple[str, str]:
    days = item["days_left"]
    when = "is overdue" if days < 0 else ("is today" if days == 0 else f"is in {days} day{'s' if days != 1 else ''}")
    return f"{item['label']}: {item['participant_name']}", f"{item['label']} for {item['participant_name']} {when} ({item['due_date']})."


# ── Invoice problems ─────────────────────────────────────────────────────


def invoice_problems(org_id: str) -> list[dict[str, Any]]:
    rows = (
        get_supabase_admin()
        .table("invoices")
        .select("id, invoice_number, recipient_name, status, xero_sync_error, myob_sync_error, "
                "pdf_generation_failed, pdf_generation_error, auto_email_error")
        .eq("organization_id", org_id)
        .execute()
        .data
        or []
    )
    problems = []
    for r in rows:
        if r.get("status") in OPEN_INVOICE_EXCLUDED:
            continue
        reasons = []
        if r.get("xero_sync_error"):
            reasons.append(("xero", "didn't reach Xero", r["xero_sync_error"]))
        if r.get("myob_sync_error"):
            reasons.append(("myob", "didn't reach MYOB", r["myob_sync_error"]))
        if r.get("pdf_generation_failed"):
            reasons.append(("pdf", "has no PDF", r.get("pdf_generation_error") or ""))
        if r.get("auto_email_error"):
            reasons.append(("email", "wasn't emailed", r["auto_email_error"]))
        for code, text, raw in reasons:
            problems.append({
                "invoice_id": str(r["id"]),
                "invoice_number": r.get("invoice_number") or str(r["id"])[:8],
                "recipient_name": r.get("recipient_name"),
                "problem": code,
                "text": text,
                # A new error on the same invoice is a new alert; the same one isn't.
                "fingerprint": hashlib.sha1(f"{code}:{raw}".encode()).hexdigest()[:12],
            })
    return problems


# ── The hourly pass ──────────────────────────────────────────────────────


def _orgs_switched_on() -> Iterable[str]:
    rows = (
        get_supabase_admin()
        .table("organizations")
        .select("organization_id")
        .eq("practice_admin_enabled", True)
        .execute()
        .data
        or []
    )
    return [str(r["organization_id"]) for r in rows if r.get("organization_id")]


async def run_practice_admin_alert_pass(today: Optional[date] = None) -> int:
    """Due dates and invoice problems for every organisation with the role on.
    Safe to repeat: each alert has a stable reference key, and notify_worker
    sends a key only once."""
    if today is None:
        from ..core.timezone import app_today

        today = app_today()
    try:
        orgs = list(_orgs_switched_on())
    except Exception as exc:
        logger.warning("practice_admin alert pass skipped: %s", exc)
        return 0
    sent = 0
    for org_id in orgs:
        try:
            for item in due_dates(org_id, today=today):
                title, message = _due_message(item)
                sent += await _send(
                    org_id, title=title, message=message,
                    reference_key=f"practice-admin:{item['kind']}:{item['participant_id']}:{item['due_date']}",
                    participant_id=item["participant_id"],
                    severity="high" if item["days_left"] < 0 else "medium",
                )
            for problem in invoice_problems(org_id):
                sent += await _send(
                    org_id,
                    title=f"Invoice {problem['invoice_number']} {problem['text']}",
                    message=f"Invoice {problem['invoice_number']}"
                            f"{' for ' + problem['recipient_name'] if problem.get('recipient_name') else ''}"
                            f" {problem['text']}. Open Invoices to fix it or send it again.",
                    reference_key=f"practice-admin:invoice:{problem['invoice_id']}:{problem['problem']}:{problem['fingerprint']}",
                    action_url="/invoices",
                    severity="high",
                )
        except Exception as exc:
            logger.warning("practice_admin alert pass failed for %s: %s", org_id, exc)
    return sent
