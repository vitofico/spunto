"""Stable keyset pagination for account-scoped lists with millisecond timestamps."""

from spunto.api.errors import Problem
from spunto.core.notes import _cursor, _next


def boundary(cursor: str | None, scope: str, keys: int):
    values = _cursor(cursor, scope)
    if values is None:
        return (None, *([None] * keys))
    if (
        len(values) != keys + 1
        or type(values[0]) is not int
        or not 0 <= values[0] < 2**63
        or any(
            not isinstance(key, str) or not key or len(key) > 128 or "\x00" in key
            for key in values[1:]
        )
    ):
        raise Problem(422, "validation_failed", "Invalid page cursor.")
    return tuple(values)


def continuation(rows, limit: int, scope: str, *keys: str) -> str | None:
    if len(rows) <= limit:
        return None
    last = rows[limit - 1]
    return _next([last["created_at"], *(str(last[k]) for k in keys)], scope)
