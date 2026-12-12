"""Synthetic SQLite schema 9 from migrations 0001–0009 at f443759.

Run inside the packaged image on an empty, disposable volume only.
"""

import hashlib
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

from spunto.store.db import DB_NAME, connect
from spunto.store.migrations import LATEST, _apply
from spunto.store.snapshot import verify_checksum

NOTE = "01974500-0000-7000-8000-000000000001"
ASSET = "01974500-0000-7000-8000-000000000002"
CONTENT = b"synthetic-upgrade-media"
SHA = hashlib.sha256(CONTENT).hexdigest()
BODY = f"Upgrade fixture #upgrade\n\n[Media](/a/{ASSET})"
VERSION = 9


def seed(directory):
    if any(directory.iterdir()):
        raise RuntimeError("The upgrade fixture requires an empty disposable volume")
    target = directory / "attachments" / SHA[:2] / SHA[2:4] / SHA
    target.parent.mkdir(parents=True)
    target.write_bytes(CONTENT)
    with closing(connect(directory / DB_NAME)) as db:
        for index in range(1, VERSION + 1):
            _apply(db, index)
        db.execute("UPDATE meta SET value='1' WHERE key='change_seq'")
        db.execute(
            "INSERT INTO note(id,body,title,body_hash,version,change_seq,created_at,updated_at,"
            "source_kind,origin,created_by,updated_by)"
            " VALUES (?,?,?, ?,1,1,1750000000000,1750000000000,'api','owner','fixture','fixture')",
            (NOTE, BODY, "Upgrade fixture", hashlib.sha256(BODY.encode()).hexdigest()),
        )
        db.execute(
            "INSERT INTO note_revision VALUES (?,1,?,'create','fixture',1750000000000)",
            (NOTE, BODY),
        )
        db.execute(
            "INSERT INTO note_fts(rowid,title,body,extra) SELECT rowid,title,body,'' FROM note"
        )
        db.execute("INSERT INTO label VALUES (1,'upgrade','upgrade',1750000000000)")
        db.execute("INSERT INTO note_label VALUES (?,1)", (NOTE,))
        db.execute(
            "INSERT INTO attachment(id,sha256,mime,size,filename,created_at) VALUES (?,?,'text/plain',?,'example.txt',1750000000000)",
            (ASSET, SHA, len(CONTENT)),
        )
        db.execute("INSERT INTO note_attachment VALUES (?,?)", (NOTE, ASSET))
        db.execute("INSERT INTO plugin_kv VALUES ('tasks','upgrade-fixture','42')")


def check(directory):
    snapshots = list((directory / "backups" / "pre-migration").glob(f"spunto-*-s{VERSION}.db"))
    if len(snapshots) != 1:
        raise RuntimeError("Expected a single schema-9 pre-migration snapshot")
    verify_checksum(snapshots[0])
    with closing(sqlite3.connect(f"file:{directory / DB_NAME}?mode=ro", uri=True)) as db:
        if db.execute("PRAGMA user_version").fetchone()[0] != LATEST:
            raise RuntimeError("Upgrade did not reach the current schema")
        if db.execute("SELECT id,body FROM note").fetchall() != [(NOTE, BODY)]:
            raise RuntimeError("Upgraded note identity or text differs")
        if db.execute(
            "SELECT value FROM plugin_kv WHERE plugin_id='tasks' AND key='upgrade-fixture'"
        ).fetchone() != ("42",):
            raise RuntimeError("Upgraded plugin state differs")
        if db.execute(
            "SELECT attachment_id FROM note_attachment WHERE note_id=?", (NOTE,)
        ).fetchone() != (ASSET,):
            raise RuntimeError("Upgraded attachment association differs")
    if (directory / "attachments" / SHA[:2] / SHA[2:4] / SHA).read_bytes() != CONTENT:
        raise RuntimeError("Upgraded media bytes differ")


if __name__ == "__main__":
    {"seed": seed, "check": check}[sys.argv[1]](Path("/data"))
