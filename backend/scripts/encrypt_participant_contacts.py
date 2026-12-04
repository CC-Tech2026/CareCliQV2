"""Encrypt the participants' contact details already in the database.

New and changed records are encrypted by the API (services/field_encryption.py).
This does the records saved before that: participants' date of birth, email,
phone, address and address history, and the copies on each shift.

    .venv/Scripts/python -m backend.scripts.encrypt_participant_contacts           # dry run: counts only
    .venv/Scripts/python -m backend.scripts.encrypt_participant_contacts --apply

Needs the same PII_ENCRYPTION_KEY as the API that will read the data, and
migration 284. Keep a copy of that key somewhere safe: without it these
details can't be read again. Each value is checked to decrypt back to exactly
what it was before it's written; already-encrypted values are skipped, so it
can be run again safely.
"""

from __future__ import annotations

import os
import sys
from typing import Any

from dotenv import load_dotenv

load_dotenv()

from backend.app.services import field_encryption as fe  # noqa: E402
from backend.app.services.pii_service import _get_key, decrypt_field, encryption_key_usable, is_encrypted  # noqa: E402
from backend.app.services.supabase_client import get_supabase_admin  # noqa: E402

PAGE = 500


def _plain_fields(table: str, row: dict[str, Any]) -> list[str]:
    return [
        f for f in fe.WRITE_FIELDS[table]
        if row.get(f) not in (None, "", [], {}) and not (isinstance(row.get(f), str) and is_encrypted(row[f]))
    ]


def _round_trips(field: str, original: Any, sealed: str) -> bool:
    plain = decrypt_field(sealed)
    if field in fe.JSON_FIELDS:
        import json

        return json.loads(plain) == original
    return plain == str(original)


def run(apply: bool) -> int:
    if not encryption_key_usable():
        print("PII_ENCRYPTION_KEY is missing or isn't a 32-byte base64 key. Nothing done.")
        return 2
    _get_key()
    raw = get_supabase_admin()
    raw = raw.raw if isinstance(raw, fe.EncryptingClient) else raw
    print("TARGET:", os.environ.get("SUPABASE_URL", "?"), "| mode:", "APPLY" if apply else "dry run")
    try:
        raw.rpc("pii_dates_are_text", {}).execute()
    except Exception:
        print("Migration 284 hasn't run on this database yet. Nothing done.")
        return 2

    total = 0
    for table, select in (
        ("participants", "id, date_of_birth, email, phone, address, address_history"),
        ("shifts", "id, participant_dob, participant_address, participant_phone"),
    ):
        changed = 0
        start = 0
        while True:
            rows = raw.table(table).select(select).order("id").range(start, start + PAGE - 1).execute().data or []
            if not rows:
                break
            for row in rows:
                fields = _plain_fields(table, row)
                if not fields:
                    continue
                update = {}
                for f in fields:
                    sealed = fe._encrypt_value(f, row[f])
                    if not _round_trips(f, row[f], sealed):
                        print(f"  {table} {row['id']}: {f} didn't decrypt back the same; left as it is.")
                        continue
                    update[f] = sealed
                if update:
                    changed += 1
                    if apply:
                        raw.table(table).update(update).eq("id", row["id"]).execute()
            start += PAGE
        print(f"{table}: {changed} record(s) {'encrypted' if apply else 'to encrypt'}")
        total += changed
    if not apply and total:
        print("Dry run only. Run again with --apply to encrypt them.")
    return 0


if __name__ == "__main__":
    sys.exit(run("--apply" in sys.argv))
