#!/usr/bin/env python3
"""Run the opt-in Android rollback test against an isolated Docker server.

Example: server/.venv/bin/python scripts/check-real-rollback.py spunto:ci -- \
  android/gradlew -p android :data:sync:testDebugUnitTest \
  --tests '*RealRollbackIntegrationTest'
The controller binds only loopback and never operates user-supplied storage.
"""

import argparse
import contextlib
import importlib.util
import json
import os
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import ClassVar

spec = importlib.util.spec_from_file_location(
    "recovery_fixture", Path(__file__).with_name("recovery-fixture.py")
)
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)


@contextlib.contextmanager
def native_fixture(port):
    """Current-source local process for developer checks without Docker latency."""
    with tempfile.TemporaryDirectory(prefix="spunto-native-rollback-") as data:

        class Native:
            url = f"http://127.0.0.1:{port}"
            process = None
            snapshot = None
            binary = str(
                Path(__file__).resolve().parents[1] / "server/.venv/bin/spunto"
            )
            env: ClassVar[dict[str, str]] = {
                **{
                    key: value
                    for key, value in os.environ.items()
                    if not key.startswith("SPUNTO_")
                },
                "SPUNTO_PUBLIC_URL": f"http://127.0.0.1:{port}",
                "SPUNTO_PORT": str(port),
                "SPUNTO_DATA_DIR": data,
                "SPUNTO_OWNER_PASSWORD": recovery.PASSWORD,
            }

            def start(self):
                self.process = subprocess.Popen([self.binary, "serve"], env=self.env)
                deadline = time.monotonic() + 60
                while time.monotonic() < deadline:
                    try:
                        if (
                            recovery.httpx.get(
                                self.url + "/readyz", timeout=2
                            ).status_code
                            == 200
                        ):
                            return
                    except recovery.httpx.TransportError:
                        pass
                    time.sleep(0.2)
                raise RuntimeError("Native rollback fixture did not become ready")

            def stop(self):
                if self.process:
                    self.process.terminate()
                    try:
                        self.process.wait(timeout=30)
                    except subprocess.TimeoutExpired:
                        self.process.kill()
                        self.process.wait(timeout=10)
                    self.process = None

            def backup(self):
                self.snapshot = subprocess.check_output(
                    [self.binary, "backup"], env=self.env, text=True, timeout=30
                ).strip()

            def restore(self):
                if self.snapshot is None:
                    raise RuntimeError("Take a backup first")
                self.stop()
                subprocess.run(
                    [self.binary, "restore", self.snapshot],
                    env=self.env,
                    check=True,
                    timeout=30,
                )
                self.start()

        fixture = Native()
        try:
            fixture.start()
            yield fixture
        finally:
            fixture.stop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--native",
        action="store_true",
        help="Use current-source local server instead of image",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=18087,
        help="Disposable server port; control uses next port",
    )
    parser.add_argument("image")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("Supply the Android Gradle test command after --")
    backing = (
        native_fixture(args.port)
        if args.native
        else recovery.fixture(args.image, port=args.port)
    )
    with backing as fixture:
        completed = []

        class Controller(BaseHTTPRequestHandler):
            def do_POST(self):
                if self.headers.get("Authorization") != "Bearer " + recovery.PASSWORD:
                    self.send_error(403)
                    return
                try:
                    if self.path == "/snapshot":
                        fixture.backup()
                    elif self.path == "/restore":
                        fixture.restore()
                    else:
                        self.send_error(404)
                        return
                except Exception:
                    self.send_error(500, "Disposable fixture operation failed")
                    raise
                completed.append(self.path)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"completed": True}).encode())

            def log_message(self, *_):
                pass

        controller = HTTPServer(("127.0.0.1", args.port + 1), Controller)
        worker = threading.Thread(target=controller.serve_forever, daemon=True)
        worker.start()
        try:
            subprocess.run(
                [
                    *command,
                    "-PspuntoIntegrationUrl=" + fixture.url,
                    "-PspuntoIntegrationPassword=" + recovery.PASSWORD,
                    f"-PspuntoRollbackControl=http://127.0.0.1:{args.port + 1}",
                ],
                check=True,
            )
        finally:
            controller.shutdown()
            controller.server_close()
            worker.join()
        # A skipped or cached Gradle case never asks the real fixture to roll back.
        if completed != ["/snapshot", "/restore"]:
            raise RuntimeError("Expected one completed snapshot and restore from the Android test")


if __name__ == "__main__":
    main()
