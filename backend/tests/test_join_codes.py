"""App join codes are for support workers only. Coordinators, directors and
practice coordinators set up on the website from the emailed link, so their
invitations carry no 6-digit code, their emails don't mention the app, and an
old office code can't be used to fetch the invitation's token."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from backend.app.api import invitations as inv
from backend.app.services import email_service

OFFICE_ROLES = ["support_coordinator", "managing_director", "practice_admin"]


def _future():
    return (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()


class _Invites:
    """An invitations table that records inserts and serves lookups."""

    def __init__(self, rows=None):
        self.rows = list(rows or [])
        self.inserted = []

    def table(self, name):
        q = MagicMock()
        parent = self

        def insert(row):
            parent.inserted.append(row)
            stored = {"id": "inv-1", **row}
            parent.rows.append(stored)
            q.execute.return_value = SimpleNamespace(data=[stored])
            return q

        def eq(k, v):
            q._filters.append((k, v))
            return q

        q._filters = []
        q.select.return_value = q
        q.insert.side_effect = insert
        q.eq.side_effect = eq
        q.is_.return_value = q
        q.limit.return_value = q
        q.update.return_value = q
        q.delete.return_value = q
        q.execute.side_effect = lambda: SimpleNamespace(
            data=[r for r in parent.rows if all(str(r.get(k)) == str(v) for k, v in q._filters)]
            if name == "invitations" else []
        )
        return q


def test_only_support_workers_use_join_codes():
    assert inv.uses_join_code("support_worker")
    for role in OFFICE_ROLES + [None, "participant"]:
        assert not inv.uses_join_code(role)
        assert inv.join_code_for(MagicMock(), role) is None


@pytest.mark.parametrize("role,has_code", [("support_worker", True)] + [(r, False) for r in OFFICE_ROLES])
def test_new_invitations_get_a_code_only_for_support_workers(role, has_code):
    db = _Invites()
    with patch.object(inv, "get_supabase_admin", return_value=db), \
         patch.object(inv, "queue_invitation_email", return_value={"status": "queued"}) as email:
        out = inv.issue_invitation(org_id="org-1", email="new@example.com", role=role,
                                   invited_by="md-1", background_tasks=MagicMock())
    assert bool(db.inserted[0]["short_code"]) is has_code
    assert bool(out["short_code"]) is has_code
    assert bool(email.call_args.kwargs["short_code"]) is has_code


@pytest.mark.parametrize("role", OFFICE_ROLES)
def test_an_old_office_code_is_refused_without_handing_out_the_token(role):
    db = _Invites([{"id": "i", "email": "co@example.com", "role": role, "token": "SECRET-TOKEN",
                    "short_code": "123456", "expires_at": _future(), "accepted_at": None, "organization_id": "org-1"}])
    request = SimpleNamespace(client=SimpleNamespace(host="198.51.100.7"))
    with patch.object(inv, "get_supabase_admin", return_value=db), patch.object(inv, "_check_lookup_rate_limit"):
        with pytest.raises(HTTPException) as e:
            asyncio.run(inv.lookup_invite_code("123456", request))
    assert e.value.status_code == 403
    assert "web browser" in e.value.detail
    assert "SECRET-TOKEN" not in str(e.value.detail)


def test_a_support_workers_code_still_works_in_the_app():
    db = _Invites([{"id": "i", "email": "sw@example.com", "role": "support_worker", "token": "TOKEN",
                    "short_code": "654321", "expires_at": _future(), "accepted_at": None, "organization_id": "org-1"}])
    request = SimpleNamespace(client=SimpleNamespace(host="198.51.100.8"))
    with patch.object(inv, "get_supabase_admin", return_value=db), patch.object(inv, "_check_lookup_rate_limit"):
        out = asyncio.run(inv.lookup_invite_code("654321", request))
    assert out["role"] == "support_worker" and out["token"] == "TOKEN"


def _sent(role, short_code):
    with patch.object(email_service, "send_email") as send:
        email_service.send_invitation_email(to_email="a@example.com", invite_url="https://app.example/accept-invite?token=t",
                                            organization_name="Org", role=role, short_code=short_code)
    kwargs = send.call_args.kwargs
    args = send.call_args.args
    text = " ".join(str(x) for x in list(args) + list(kwargs.values()))
    return text


@pytest.mark.parametrize("role", OFFICE_ROLES)
def test_office_invitation_emails_send_people_to_the_website_with_no_code(role):
    text = _sent(role, "999888")  # even if a code were passed by mistake
    assert "999888" not in text
    assert "join code" not in text.lower()
    assert "web browser" in text and "only for support workers" in text and "nothing to install" in text.lower()


def test_support_worker_emails_still_carry_the_app_join_code():
    text = _sent("support_worker", "123456")
    assert "123456" in text
    assert "Activate account" in text
