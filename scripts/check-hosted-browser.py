#!/usr/bin/env python3
"""Packaged web + real disposable PostgreSQL + synthetic OIDC, without API stubs.

Uses the disposable runtime and identity URLs prepared by the hosted CI job.
"""

import argparse
import os
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import httpx

ROOT = Path(__file__).resolve().parents[1]


def wait(url):
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            if httpx.get(url, timeout=2).status_code == 200:
                return
        except httpx.TransportError:
            pass
        time.sleep(0.2)
    raise RuntimeError("Disposable composed fixture did not become ready")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument(
        "--native",
        action="store_true",
        help="Use current Python and built web/dist for local diagnosis",
    )
    args = parser.parse_args()
    runtime = os.environ["SPUNTO_TEST_POSTGRES_URL"]
    identity = os.environ["SPUNTO_TEST_IDENTITY_URL"]
    for value in (runtime, identity):
        if urlsplit(value).hostname not in {"127.0.0.1", "localhost"}:
            parser.error("Only loopback disposable PostgreSQL fixtures are accepted")
    name = "spunto-hosted-browser-" + uuid.uuid4().hex[:12]
    provider = subprocess.Popen(
        [sys.executable, str(ROOT / "scripts/fixtures/synthetic-oidc.py")]
    )
    app_process = None
    data = tempfile.TemporaryDirectory(prefix="spunto-hosted-browser-")
    try:
        wait("http://127.0.0.1:18082/.well-known/openid-configuration")
        if args.native:
            app_process = subprocess.Popen(
                [str(ROOT / "server/.venv/bin/spunto"), "serve"],
                env={
                    **{
                        key: value
                        for key, value in os.environ.items()
                        if not key.startswith("SPUNTO_")
                    },
                    "SPUNTO_PUBLIC_URL": "http://127.0.0.1:18081",
                    "SPUNTO_PORT": "18081",
                    "SPUNTO_DATA_DIR": data.name,
                    "SPUNTO_WEB_DIR": str(ROOT / "web/dist"),
                    "SPUNTO_DATABASE_URL": runtime,
                    "SPUNTO_IDENTITY_DATABASE_URL": identity,
                    "SPUNTO_OIDC_ISSUER": "http://127.0.0.1:18082",
                    "SPUNTO_OIDC_CLIENT_ID": "spunto-composed-fixture",
                    "SPUNTO_OIDC_ALLOW_INSECURE_LOOPBACK": "true",
                },
            )
        else:
            subprocess.run(
                [
                    "docker",
                    "run",
                    "-d",
                    "--name",
                    name,
                    "--network",
                    "host",
                    "--read-only",
                    "--tmpfs",
                    "/tmp",
                    "--tmpfs",
                    "/data:rw,uid=10001,gid=10001,mode=0750",
                    "--cap-drop",
                    "ALL",
                    "--security-opt",
                    "no-new-privileges",
                    "-e",
                    "SPUNTO_PUBLIC_URL=http://127.0.0.1:18081",
                    "-e",
                    "SPUNTO_PORT=18081",
                    "-e",
                    "SPUNTO_DATABASE_URL=" + runtime,
                    "-e",
                    "SPUNTO_IDENTITY_DATABASE_URL=" + identity,
                    "-e",
                    "SPUNTO_OIDC_ISSUER=http://127.0.0.1:18082",
                    "-e",
                    "SPUNTO_OIDC_CLIENT_ID=spunto-composed-fixture",
                    "-e",
                    "SPUNTO_OIDC_ALLOW_INSECURE_LOOPBACK=true",
                    args.image,
                ],
                check=True,
            )
        wait("http://127.0.0.1:18081/readyz")
        subprocess.run(
            [
                str(ROOT / "web/node_modules/.bin/playwright"),
                "test",
                "hosted-composed.spec.ts",
                "--project=chromium",
                "--trace=off",
                "--output",
                str(Path(data.name) / "browser-results"),
            ],
            cwd=ROOT / "web",
            check=True,
            env={
                **{
                    key: value
                    for key, value in os.environ.items()
                    if not key.startswith(("SPUNTO_", "POSTGRES_"))
                },
                "SPUNTO_HOSTED_E2E": "1",
                "SPUNTO_E2E_URL": "http://127.0.0.1:18081",
            },
        )
    finally:
        if app_process:
            app_process.terminate()
            app_process.wait(timeout=30)
        else:
            subprocess.run(
                ["docker", "rm", "-f", name], check=False, stdout=subprocess.DEVNULL
            )
        data.cleanup()
        provider.terminate()
        provider.wait(timeout=15)


if __name__ == "__main__":
    main()
