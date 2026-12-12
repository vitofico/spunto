"""One loopback-only Spunto instance for the Chromium/PostgreSQL collaboration test."""

import asyncio
import os
import socket
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn

from spunto.config import Settings
from spunto.hosted import create_hosted_app, hosted_startup

web = Path(__file__).resolve().parents[1] / "web"


def fixture_url(key: str, role: str) -> str:
    value = os.environ[key]
    parsed = urlsplit(value)
    if (
        parsed.scheme != "postgresql"
        or parsed.hostname != "127.0.0.1"
        or parsed.path != "/spunto_ci"
        or parsed.username != role
        or parsed.query
        or parsed.fragment
    ):
        raise SystemExit("Expected the disposable PostgreSQL fixture")
    return value


async def run() -> int:
    runtime = fixture_url("SPUNTO_TEST_POSTGRES_URL", "spunto_runtime")
    identity = fixture_url("SPUNTO_TEST_IDENTITY_URL", "spunto_identity")
    for name in list(os.environ):
        if name.startswith(("SPUNTO_", "POSTGRES_")):
            del os.environ[name]
    with tempfile.TemporaryDirectory() as folder, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        settings = Settings(
            public_url=url,
            data_dir=Path(folder),
            web_dir=web / "dist",
            database_url=runtime,
            identity_database_url=identity,
            local_registration_enabled=True,
        )
        async with hosted_startup(settings) as services:
            config = uvicorn.Config(
                create_hosted_app(services),
                access_log=False,
                timeout_graceful_shutdown=28,
            )
            server = uvicorn.Server(config)
            task = asyncio.create_task(server.serve(sockets=[sock]))
            try:
                async with asyncio.timeout(30):
                    while not server.started:
                        if task.done():
                            await task
                            raise RuntimeError("Browser fixture failed to bind")
                        await asyncio.sleep(0.05)
                process = await asyncio.create_subprocess_exec(
                    str(web / "node_modules/.bin/playwright"),
                    "test",
                    "hosted-share.spec.ts",
                    "--project=chromium",
                    "--reporter=list",
                    "--trace=off",
                    "--output",
                    str(Path(folder) / "results"),
                    cwd=web,
                    env={**os.environ, "SPUNTO_E2E_URL": url, "SPUNTO_HOSTED_FIXTURE": "1"},
                )
                result = await process.wait()
                if result:
                    for context in Path(folder).rglob("error-context.md"):
                        print(context.read_text()[:2500])
                return result
            finally:
                server.should_exit = True
                await task


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run()))
