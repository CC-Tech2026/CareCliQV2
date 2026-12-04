"""Participants' contact details encrypted at rest through the wrapped
Supabase client (services/field_encryption.py, migration 284)."""
from __future__ import annotations

import base64
import os
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend.app.services import field_encryption as fe
from backend.app.services.pii_service import decrypt_field, encrypt_field, is_encrypted

KEY = base64.b64encode(b"q" * 32).decode()
OTHER_KEY = base64.b64encode(b"z" * 32).decode()
ON = {"PII_ENCRYPTION_ENABLED": "true", "PII_ENCRYPTION_KEY": KEY}


class _Builder:
    """Records what reaches PostgREST and returns stored rows."""

    def __init__(self, store, table):
        self.store, self.table, self.sent = store, table, None

    def select(self, *_a, **_k):
        return self

    def eq(self, *_a, **_k):
        return self

    def insert(self, payload, **_k):
        self.sent = payload
        rows = payload if isinstance(payload, list) else [payload]
        self.store.setdefault(self.table, []).extend(dict(r) for r in rows)
        return self

    def update(self, payload, **_k):
        self.sent = payload
        for r in self.store.get(self.table, []):
            r.update(payload)
        return self

    upsert = insert

    def maybe_single(self):
        return self

    def execute(self):
        return SimpleNamespace(data=[dict(r) for r in self.store.get(self.table, [])])


class _Raw:
    def __init__(self, dates_text=True):
        self.store, self.dates_text, self.last = {}, dates_text, None

    def table(self, name):
        self.last = _Builder(self.store, name)
        return self.last

    def rpc(self, fn, params):
        if fn == "pii_dates_are_text" and not self.dates_text:
            raise RuntimeError("function does not exist")
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=True))

    auth = "the client's own auth"


@pytest.fixture(autouse=True)
def _fresh():
    fe._dates_text.update(ok=False, checked_at=0.0)
    yield


PARTICIPANT = {
    "full_name": "Liam Carter",
    "date_of_birth": "2000-05-14",
    "email": "liam@example.com",
    "phone": "0412 345 678",
    "address": "12 Example St, Elizabeth SA 5112",
    "address_history": [{"address": "1 Old Rd", "until": "2025-01-01"}],
    "ndis_number": "430000000",
}


def test_contact_details_are_encrypted_on_the_way_in_and_back_on_the_way_out():
    raw = _Raw()
    client = fe.wrap(raw)
    with patch.dict(os.environ, ON):
        client.table("participants").insert(PARTICIPANT).execute()
        stored = raw.store["participants"][0]
        for field in ("date_of_birth", "email", "phone", "address", "address_history"):
            assert is_encrypted(stored[field]), field
            assert "Example" not in stored[field] and "liam@" not in stored[field]
        # Name and NDIS number stay plain so search and claims work.
        assert stored["full_name"] == "Liam Carter" and stored["ndis_number"] == "430000000"
        back = client.table("participants").select("*").execute().data[0]
    assert back == PARTICIPANT


def test_updates_and_lists_are_encrypted_too():
    raw = _Raw()
    client = fe.wrap(raw)
    with patch.dict(os.environ, ON):
        client.table("participants").insert([{"full_name": "A", "phone": "1"}, {"full_name": "B", "phone": "2"}]).execute()
        client.table("participants").update({"address": "New place"}).eq("id", "x").execute()
        assert all(is_encrypted(r["phone"]) and is_encrypted(r["address"]) for r in raw.store["participants"])
        assert {r["address"] for r in client.table("participants").select("*").execute().data} == {"New place"}


def test_the_copies_on_each_shift_are_encrypted():
    raw = _Raw()
    client = fe.wrap(raw)
    shift = {"participant_dob": "2000-05-14", "participant_address": "12 Example St", "participant_phone": "0412", "notes": "plain"}
    with patch.dict(os.environ, ON):
        client.table("shifts").insert(shift).execute()
        stored = raw.store["shifts"][0]
        assert all(is_encrypted(stored[f]) for f in ("participant_dob", "participant_address", "participant_phone"))
        assert stored["notes"] == "plain"
        assert client.table("shifts").select("*").execute().data[0] == shift


def test_participants_embedded_in_other_results_are_decrypted():
    with patch.dict(os.environ, ON):
        row = {"id": "s1", "participants": {"full_name": "Liam", "address": encrypt_field("12 Example St")},
               "list": [{"phone": encrypt_field("0412")}]}
        out = fe.decrypt_data(row)
    assert out["participants"]["address"] == "12 Example St"
    assert out["list"][0]["phone"] == "0412"


def test_dates_wait_for_migration_284():
    raw = _Raw(dates_text=False)
    client = fe.wrap(raw)
    with patch.dict(os.environ, ON):
        client.table("participants").insert({"date_of_birth": "2000-05-14", "phone": "0412"}).execute()
    stored = raw.store["participants"][0]
    assert stored["date_of_birth"] == "2000-05-14"  # still a date column: saved as before
    assert is_encrypted(stored["phone"])


def test_nothing_changes_when_encryption_is_off_or_the_key_is_bad():
    for env in ({"PII_ENCRYPTION_ENABLED": "false", "PII_ENCRYPTION_KEY": KEY},
                {"PII_ENCRYPTION_ENABLED": "true", "PII_ENCRYPTION_KEY": "not-a-key"}):
        raw = _Raw()
        with patch.dict(os.environ, env):
            fe.wrap(raw).table("participants").insert({"phone": "0412"}).execute()
        assert raw.store["participants"][0]["phone"] == "0412"


def test_a_value_under_another_key_comes_back_empty_not_scrambled():
    with patch.dict(os.environ, {"PII_ENCRYPTION_KEY": OTHER_KEY}):
        sealed = encrypt_field("12 Example St")
    with patch.dict(os.environ, ON):
        out = fe.decrypt_data([{"address": sealed, "full_name": "Liam"}])
    assert out == [{"address": None, "full_name": "Liam"}]


def test_already_encrypted_values_are_not_encrypted_twice():
    raw = _Raw()
    with patch.dict(os.environ, ON):
        sealed = encrypt_field("0412")
        fe.wrap(raw).table("participants").update({"phone": sealed}).execute()
        assert decrypt_field(raw.last.sent["phone"]) == "0412"


def test_other_tables_and_the_rest_of_the_client_are_untouched():
    raw = _Raw()
    client = fe.wrap(raw)
    with patch.dict(os.environ, ON):
        client.table("users").insert({"email": "staff@example.com", "phone": "1"}).execute()
    assert raw.store["users"][0] == {"email": "staff@example.com", "phone": "1"}
    assert client.auth == "the client's own auth"
    assert fe.wrap(client) is client


def test_get_supabase_admin_is_wrapped():
    from backend.app.services import supabase_client as sc

    with patch.object(sc, "_admin_client", None), patch.object(sc, "create_client", return_value=_Raw()), \
         patch.object(sc, "_ensure_supabase_region"):
        assert isinstance(sc.get_supabase_admin(), fe.EncryptingClient)


# ── Encrypting records saved before (scripts/encrypt_participant_contacts) ──


class _Pages:
    def __init__(self, rows):
        self.rows, self.updates = rows, []

    def table(self, name):
        parent = self
        q = SimpleNamespace()
        state = {}
        q.select = lambda *_a, **_k: q
        q.order = lambda *_a, **_k: q

        def rng(a, b):
            state["range"] = (a, b)
            return q

        def upd(values):
            state["update"] = values
            return q

        def eq(k, v):
            if "update" in state:
                parent.updates.append((name, v, state["update"]))
                for r in parent.rows.get(name, []):
                    if r["id"] == v:
                        r.update(state["update"])
            return q

        def execute():
            if "range" in state:
                a, b = state["range"]
                return SimpleNamespace(data=[dict(r) for r in parent.rows.get(name, [])][a:b + 1])
            return SimpleNamespace(data=[])

        q.range, q.update, q.eq, q.execute = rng, upd, eq, execute
        return q

    def rpc(self, *_a, **_k):
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=True))


def _script():
    """The backfill script, imported without loading the real .env (which would
    leak this machine's settings into later tests)."""
    import importlib
    import sys

    with patch("dotenv.load_dotenv", return_value=False):
        sys.modules.pop("backend.scripts.encrypt_participant_contacts", None)
        return importlib.import_module("backend.scripts.encrypt_participant_contacts")


def test_backfill_encrypts_old_records_once_and_checks_each_value():
    script = _script()

    rows = {
        "participants": [
            {"id": "p1", "date_of_birth": "2000-05-14", "email": "a@example.com", "phone": "0412", "address": "1 St", "address_history": []},
            {"id": "p2", "date_of_birth": None, "email": None, "phone": None, "address": None, "address_history": None},
        ],
        "shifts": [{"id": "s1", "participant_dob": "2000-05-14", "participant_address": "1 St", "participant_phone": None}],
    }
    fake = _Pages(rows)
    with patch.dict(os.environ, ON), patch.object(script, "get_supabase_admin", return_value=fake):
        assert script.run(apply=False) == 0
        assert fake.updates == []  # a dry run writes nothing
        assert script.run(apply=True) == 0
        p1 = rows["participants"][0]
        assert all(is_encrypted(p1[f]) for f in ("date_of_birth", "email", "phone", "address"))
        assert p1["address_history"] == []  # nothing to hide
        assert is_encrypted(rows["shifts"][0]["participant_address"])
        assert fe.decrypt_data(p1)["email"] == "a@example.com"
        count = len(fake.updates)
        assert script.run(apply=True) == 0
        assert len(fake.updates) == count  # already encrypted: nothing more to do


def test_backfill_refuses_without_a_usable_key():
    script = _script()

    with patch.dict(os.environ, {"PII_ENCRYPTION_KEY": ""}):
        assert script.run(apply=True) == 2
