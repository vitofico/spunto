"""Consistent copies of the database file, with a checksum beside each (02 §10.6)."""

import fcntl
import hashlib
import os
import re
import shutil
import sqlite3
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from spunto.errors import OperatorError

# spunto-2026-10-13T0330Z-s7.db: when it was taken (UTC) and the schema version it holds.
NAME = re.compile(r"spunto-(\d{4}-\d{2}-\d{2}T\d{4}Z)-s(\d+)\.db")
_TIME = "%Y-%m-%dT%H%MZ"


def write_snapshot(conn: sqlite3.Connection, directory: Path, now: datetime) -> Path:
    """Copy the database behind `conn` into `directory`, safely while the server writes.

    VACUUM INTO reads inside one transaction, so the copy is consistent and
    compacted without blocking writers in WAL mode. The copy appears under its
    final name only once it and its bytes are on disk.
    """
    schema = conn.execute("PRAGMA user_version").fetchone()[0]
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"spunto-{now.astimezone(UTC).strftime(_TIME)}-s{schema}.db"
    # Serialize CLI and worker snapshots: two attempts must never share staging
    # files or overwrite each other's checksum for the same minute.
    with (directory / ".snapshot.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        # Under the lock these belong to attempts that were killed; each can hold a full copy.
        for abandoned in directory.glob(".snapshot-*"):
            shutil.rmtree(abandoned, ignore_errors=True)
        if target.exists():
            raise OperatorError(f"{target} already exists; take the next snapshot in a minute.")
        # Keep a lightweight marker if staging fails before a sidecar is published.
        attempt = directory / f".{target.name}.partial"
        attempt.touch()
        with tempfile.TemporaryDirectory(prefix=".snapshot-", dir=directory) as staging:
            partial = Path(staging) / target.name
            conn.execute("VACUUM INTO ?", (str(partial),))
            digest = _sync_and_hash(partial)
            staged_checksum = checksum_path(partial)
            staged_checksum.write_text(f"{digest}  {target.name}\n")
            _sync_and_hash(staged_checksum)
            # The final database pathname is the completion signal. Make its
            # checksum durable first; an interrupted attempt is never counted.
            staged_checksum.rename(checksum_path(target))
            _sync_dir(directory)
            partial.rename(target)
            attempt.unlink(missing_ok=True)
            _forget_failed_attempts(directory)
            _sync_dir(directory)
    return target


def _forget_failed_attempts(directory: Path) -> None:
    """A good snapshot ends the alarm that earlier attempts without a database raised."""
    for marker in directory.glob(".*.partial"):
        failed = directory / marker.name[1:].removesuffix(".partial")
        if NAME.fullmatch(failed.name) and not failed.exists():
            checksum_path(failed).unlink(missing_ok=True)
            marker.unlink(missing_ok=True)


def completed_snapshot(path: Path) -> bool:
    """Cheap publication check, not a byte-integrity check (drills verify hashes).

    Also accepts existing releases' database/checksum pairs. A bare database or
    a malformed/incomplete sidecar must not advance monitoring or retention.
    """
    try:
        if not path.is_file() or not path.stat().st_size:
            return False
        with checksum_path(path).open("rb") as handle:
            value = handle.read(1024)
    except OSError:
        return False
    return (
        re.fullmatch(rb"[0-9a-f]{64}  " + re.escape(path.name.encode()) + rb"\n?", value)
        is not None
    )


def taken_at(path: Path) -> datetime | None:
    """When a snapshot was taken, from its name; None for any other file."""
    match = NAME.fullmatch(path.name)
    return datetime.strptime(match[1], _TIME).replace(tzinfo=UTC) if match else None


def checksum_path(snapshot: Path) -> Path:
    return snapshot.with_name(f"{snapshot.name}.sha256")


def inventory(directory: Path) -> tuple[list[tuple[datetime, Path]], int]:
    """Recognize complete candidate pairs cheaply. Verification still hashes the database."""
    pairs, incomplete = [], 0
    if not directory.is_dir():
        return pairs, incomplete
    candidates = set()
    for path in directory.iterdir():
        name = path.name
        if name.startswith(".") and name.endswith(".partial"):
            name = name[1:].removesuffix(".partial")
        target = directory / name.removesuffix(".sha256")
        if NAME.fullmatch(target.name):
            candidates.add(target)
    for target in candidates:
        try:
            when = taken_at(target)
            if when is None or not completed_snapshot(target):
                incomplete += 1
                continue
        except OSError, ValueError:
            incomplete += 1
            continue
        pairs.append((when, target))
    return pairs, incomplete


def verify_checksum(snapshot: Path) -> None:
    """Refuse a snapshot whose bytes differ from the sha256 written beside it."""
    try:
        expected = checksum_path(snapshot).read_text().split()[0]
    except OSError, IndexError:
        raise OperatorError(
            f"There is no readable checksum file beside {snapshot} "
            f"(expected {checksum_path(snapshot).name}), so it cannot be verified."
        ) from None
    with snapshot.open("rb") as f:
        actual = hashlib.file_digest(f, "sha256").hexdigest()
    if actual != expected:
        raise OperatorError(f"{snapshot} does not match its checksum; it is damaged or changed.")


def _sync_and_hash(path: Path) -> str:
    with path.open("rb") as f:
        os.fsync(f.fileno())
        return hashlib.file_digest(f, "sha256").hexdigest()


def _sync_dir(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
