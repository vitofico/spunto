"""Stream a scoped PostgreSQL snapshot into the portable Markdown exporter."""

import asyncio
import sqlite3
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from spunto.core.export import build_zip, export_directory
from spunto.store.db import DB_NAME
from spunto.store.migrations import migrate


class _Stage:
    """All disk operations run on a single worker. Cancellation queues cleanup last."""

    def __init__(self, settings):
        self.settings = settings
        self.temp = self.snapshot = self.output = None

    def open(self):
        self.staging = export_directory(self.settings)
        self.temp = tempfile.TemporaryDirectory(prefix="spunto-export-snapshot-", dir=self.staging)
        self.directory = Path(self.temp.name)
        migrate(self.directory / DB_NAME, self.directory / "backups")
        self.snapshot = sqlite3.connect(self.directory / DB_NAME)

    def columns(self, table):
        return [row[1] for row in self.snapshot.execute(f"PRAGMA table_info({table})")]

    def insert(self, table, columns, rows):
        self.snapshot.executemany(
            f"INSERT INTO {table}({','.join(columns)}) "  # noqa: S608
            f"VALUES ({','.join('?' for _ in columns)})",
            [tuple(row[column] for column in columns) for row in rows],
        )

    def finish(self, principal, options):
        self.snapshot.commit()
        # The archive outlives the snapshot directory, so it is staged beside it.
        self.output = build_zip(
            self.settings.model_copy(update={"data_dir": self.directory}),
            principal,
            directory=self.staging,
            **options,
        )
        return self.output

    def close(self):
        try:
            if self.snapshot is not None:
                self.snapshot.close()
            if self.temp is not None:
                self.temp.cleanup()
        finally:
            self.snapshot = self.temp = None

    def abort(self):
        try:
            self.close()
        finally:
            if self.output is not None:
                self.output.unlink(missing_ok=True)


async def build_postgres_zip(services, principal, **options):
    # Only export data is staged. Await each batch for bounded backpressure.
    stage = _Stage(services.settings)
    worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="spunto-export")

    def submit(action, *args):
        return asyncio.get_running_loop().run_in_executor(worker, action, *args)

    try:
        await submit(stage.open)
        async with services.store.read() as source:
            for table, order in (
                ("note", "id"),
                ("label", "id"),
                ("attachment", "id"),
                ("note_label", "note_id,label_id"),
                ("note_attachment", "note_id,attachment_id"),
            ):
                columns = await submit(stage.columns, table)
                keys = order.split(",")
                after = ()
                while True:
                    where = f"WHERE ({order}) > ({','.join('?' for _ in keys)})" if after else ""
                    rows = await source.execute_fetchall(
                        f"SELECT {','.join(columns)} FROM {table} "  # noqa: S608
                        f"{where} ORDER BY {order} LIMIT 100",
                        after,
                    )
                    if not rows:
                        break
                    await submit(stage.insert, table, columns, rows)
                    after = tuple(rows[-1][key] for key in keys)
        output = await submit(stage.finish, principal, options)
        await asyncio.shield(submit(stage.close))
        return output
    except BaseException:
        # Keep cleanup on this worker even if the caller is cancelled again.
        await asyncio.shield(submit(stage.abort))
        raise
    finally:
        worker.shutdown(wait=False)
