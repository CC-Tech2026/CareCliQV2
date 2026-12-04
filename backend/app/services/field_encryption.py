"""Participants' contact details encrypted at rest, in one place.

Date of birth, email, phone and address (and the copies each shift keeps)
are encrypted with AES-256-GCM (pii_service, PII_ENCRYPTION_KEY) on their way
into the database and decrypted on their way out, by wrapping the server's
Supabase client. Every query goes through it, so the code that reads and
writes participants doesn't change and can't forget a step. Names stay plain
so lists, search and sorting work.

- Writes: insert / update / upsert on `participants` and `shifts` encrypt
  these fields when PII_ENCRYPTION_ENABLED is true and the key is usable.
- Reads: any result, from any table (participants embedded in a shift, an
  RPC), has these fields decrypted wherever they hold an encrypted value.
  A value that can't be decrypted (wrong key) comes back empty and is logged,
  never shown scrambled.
- The server never filters participants by these fields (encrypted values
  can't be matched), and new code mustn't either.
- Dates of birth are only encrypted once migration 284 has made their columns
  text (pii_dates_are_text()); until then they're saved as before.
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any

from .pii_service import _is_enabled, decrypt_field, encrypt_field, encryption_key_usable, is_encrypted

logger = logging.getLogger(__name__)

# Encrypted when written to these tables.
WRITE_FIELDS: dict[str, tuple[str, ...]] = {
    "participants": ("date_of_birth", "email", "phone", "address", "address_history"),
    "shifts": ("participant_dob", "participant_address", "participant_phone"),
}
DATE_FIELDS = frozenset({"date_of_birth", "participant_dob"})
# Stored as JSON (a list of past addresses): encrypted as its JSON text.
JSON_FIELDS = frozenset({"address_history"})
# Decrypted wherever they appear in a result.
READ_FIELDS = frozenset(f for fields in WRITE_FIELDS.values() for f in fields)

_WRITE_METHODS = frozenset({"insert", "update", "upsert"})

_dates_text: dict[str, Any] = {"ok": False, "checked_at": 0.0}
_DATES_RECHECK_SECONDS = 300


def writes_enabled() -> bool:
    return _is_enabled() and encryption_key_usable()


def _dates_are_text(raw_client: Any) -> bool:
    """True once migration 284 has run (remembered); rechecked every 5 minutes before that."""
    if _dates_text["ok"]:
        return True
    now = time.monotonic()
    if now - _dates_text["checked_at"] < _DATES_RECHECK_SECONDS:
        return False
    _dates_text["checked_at"] = now
    try:
        raw_client.rpc("pii_dates_are_text", {}).execute()
        _dates_text["ok"] = True
    except Exception:
        _dates_text["ok"] = False
    return _dates_text["ok"]


def _encrypt_value(field: str, value: Any) -> Any:
    if value is None or value == "" or (isinstance(value, str) and is_encrypted(value)):
        return value
    if field in JSON_FIELDS:
        if value == [] or value == {}:
            return value
        return encrypt_field(json.dumps(value))
    return encrypt_field(str(value))


def encrypt_row(table: str, row: Any, *, dates: bool) -> Any:
    fields = WRITE_FIELDS.get(table)
    if not fields or not isinstance(row, dict):
        return row
    out = dict(row)
    for field in fields:
        if field in out and (dates or field not in DATE_FIELDS):
            out[field] = _encrypt_value(field, out[field])
    return out


def encrypt_payload(table: str, payload: Any, *, dates: bool) -> Any:
    if isinstance(payload, list):
        return [encrypt_row(table, r, dates=dates) for r in payload]
    return encrypt_row(table, payload, dates=dates)


def _decrypt_value(field: str, value: str) -> Any:
    try:
        plain = decrypt_field(value)
    except Exception as exc:
        logger.error("A %s can't be decrypted (%s); it's shown as empty.", field, type(exc).__name__)
        return None
    if field in JSON_FIELDS:
        try:
            return json.loads(plain)
        except ValueError:
            return None
    return plain


def decrypt_data(data: Any) -> Any:
    """Decrypt these fields anywhere in a result (rows, nested rows, lists)."""
    if isinstance(data, list):
        return [decrypt_data(item) for item in data]
    if isinstance(data, dict):
        out = {}
        for key, value in data.items():
            if key in READ_FIELDS and isinstance(value, str) and is_encrypted(value):
                out[key] = _decrypt_value(key, value)
            elif isinstance(value, (dict, list)):
                out[key] = decrypt_data(value)
            else:
                out[key] = value
        return out
    return data


class _Query:
    """A PostgREST request builder that encrypts on write and decrypts on execute."""

    def __init__(self, inner: Any, table: str | None, raw_client: Any):
        self._inner = inner
        self._table = table
        self._raw = raw_client

    def __getattr__(self, name: str) -> Any:
        attr = getattr(self._inner, name)
        if not callable(attr):
            return attr

        def call(*args: Any, **kwargs: Any) -> Any:
            if name in _WRITE_METHODS and self._table in WRITE_FIELDS and writes_enabled():
                dates = _dates_are_text(self._raw)
                if args:
                    args = (encrypt_payload(self._table, args[0], dates=dates), *args[1:])
                elif "json" in kwargs:
                    kwargs["json"] = encrypt_payload(self._table, kwargs["json"], dates=dates)
            result = attr(*args, **kwargs)
            if name == "execute":
                if result is not None and hasattr(result, "data"):
                    result.data = decrypt_data(result.data)
                return result
            if hasattr(result, "execute"):
                return _Query(result, self._table, self._raw)
            return result

        return call


class EncryptingClient:
    """Wraps a Supabase client: table(), from_() and rpc() go through _Query;
    everything else (auth, storage, ...) is the client's own."""

    def __init__(self, client: Any):
        self._client = client

    @property
    def raw(self) -> Any:
        return self._client

    def table(self, name: str) -> _Query:
        return _Query(self._client.table(name), name, self._client)

    def from_(self, name: str) -> _Query:
        return _Query(self._client.from_(name), name, self._client)

    def rpc(self, fn: str, params: Any = None, *args: Any, **kwargs: Any) -> _Query:
        inner = self._client.rpc(fn, params if params is not None else {}, *args, **kwargs)
        return _Query(inner, None, self._client)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._client, name)


def wrap(client: Any) -> Any:
    if client is None or isinstance(client, EncryptingClient):
        return client
    return EncryptingClient(client)
