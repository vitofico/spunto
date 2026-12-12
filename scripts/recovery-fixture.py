#!/usr/bin/env python3
"""Disposable Docker recovery fixture; never accepts an existing volume or server URL.

Run with server/.venv/bin/python. Commands use synthetic notes/passwords only.
"""

import argparse
import contextlib
import hashlib
import json
import os
import subprocess
import time
import uuid
from pathlib import Path

import httpx

PASSWORD = "Synthetic recovery fixture password only"
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c02"
    "0000000b49444154789c6364f80f00010501012718e3660000000049454e44ae426082"
)


def docker(*args):
    print("recovery fixture: docker " + " ".join(args[:2]), flush=True)
    return subprocess.check_output(
        ["docker", *args],
        text=True,
        stderr=subprocess.PIPE,
        timeout=int(os.environ.get("SPUNTO_FIXTURE_DOCKER_TIMEOUT", "300")),
    ).strip()


class RecoveryFixture:
    def __init__(self, image, port=18085):
        self.image = image
        self.identity = docker("image", "inspect", "--format", "{{.Id}}", image)
        self.port = port
        self.url = f"http://127.0.0.1:{port}"
        self.name = "spunto-recovery-" + uuid.uuid4().hex[:12]
        self.volumes = []
        self.tasks = []
        self.active = self.volume()
        self.container = None
        self.snapshot = None
        self.client = httpx.Client(
            base_url=self.url, headers={"Origin": self.url}, timeout=30
        )

    def run_task(self, *args):
        name = self.name + "-task-" + str(len(self.tasks))
        self.tasks.append(name)
        return docker("run", "--rm", "--name", name, *args)

    def volume(self):
        name = self.name + "-" + str(len(self.volumes))
        docker("volume", "create", name)
        self.volumes.append(name)
        return name

    def arguments(self, volume=None):
        return [
            "--read-only",
            "--tmpfs",
            "/tmp",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "-v",
            (volume or self.active) + ":/data",
            "-e",
            "SPUNTO_PUBLIC_URL=" + self.url,
            "-e",
            "SPUNTO_OWNER_PASSWORD=" + PASSWORD,
        ]

    def start(self):
        self.container = self.name
        docker(
            "run",
            "-d",
            "--name",
            self.container,
            "-p",
            f"127.0.0.1:{self.port}:8080",
            *self.arguments(),
            self.image,
        )
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            try:
                if self.client.get("/readyz").status_code == 200:
                    return
            except httpx.TransportError:
                pass
            time.sleep(0.2)
        try:
            print(docker("logs", "--tail", "30", self.container), flush=True)
        except (subprocess.SubprocessError, OSError):
            pass
        raise RuntimeError("Disposable recovery server did not become ready")

    def stop(self):
        if self.container:
            docker("rm", "-f", self.container)
            self.container = None

    def login(self):
        response = self.client.post("/api/v1/auth/login", json={"password": PASSWORD})
        response.raise_for_status()

    def backup(self):
        # Only the emitted snapshot path belongs in the restore invocation.
        self.snapshot = docker("exec", self.container, "spunto", "backup").splitlines()[-1]
        if not self.snapshot.startswith("/data/backups/spunto-") or not self.snapshot.endswith(".db"):
            raise RuntimeError("Backup did not report a snapshot path")
        return self.snapshot

    def restore(self, *, fresh=False):
        if not self.snapshot:
            raise RuntimeError("Take a fixture backup before restoring")
        self.stop()
        if fresh:
            source = self.active
            self.active = self.volume()
            # Copy only recovery artifacts. The source database/WAL is not copied.
            program = (
                "import pathlib,shutil; "
                "root=pathlib.Path('/data'); root.mkdir(exist_ok=True); "
                "shutil.copytree('/source/backups','/data/backups'); "
                "shutil.copytree('/source/attachments','/data/attachments',dirs_exist_ok=True)"
            )
            self.run_task(
                "--user",
                "0",
                "-v",
                source + ":/source:ro",
                "-v",
                self.active + ":/data",
                "--entrypoint",
                "python",
                self.image,
                "-c",
                program + "; shutil.chown('/data',user=10001,group=10001); "
                "[(shutil.chown(p,user=10001,group=10001)) for p in root.rglob('*')]",
            )
            # Prove the recovery run cannot fall back to original storage.
            docker("volume", "rm", source)
            self.volumes.remove(source)
        summary = self.run_task(
            *self.arguments(),
            self.image,
            "spunto",
            "restore",
            self.snapshot,
        )
        self.start()
        return summary

    def close(self):
        self.client.close()
        pending = [*self.tasks, *([self.container] if self.container else [])]
        for name in pending:
            try:
                docker("rm", "-f", name)
            except subprocess.CalledProcessError as error:
                if "No such container" not in (error.stderr or ""):
                    print(f"Fixture cleanup needs attention: {name}", flush=True)
            except subprocess.TimeoutExpired:
                print(f"Fixture cleanup timed out: {name}", flush=True)
        for volume in reversed(self.volumes):
            try:
                docker("volume", "rm", volume)
            except subprocess.SubprocessError:
                print(f"Fixture cleanup needs attention: {volume}", flush=True)


@contextlib.contextmanager
def fixture(image, port=18085):
    instance = RecoveryFixture(image, port)
    try:
        instance.start()
        yield instance
    finally:
        instance.close()


def check_recovery(instance, output):
    began = time.monotonic()
    instance.login()
    client = instance.client
    uploaded = client.post(
        "/api/v1/attachments", files={"file": ("synthetic.png", PNG, "image/png")}
    )
    uploaded.raise_for_status()
    media = uploaded.json()["id"]
    body = f"Synthetic recovery phrase #recovery\n![fixture](/a/{media})"
    made = client.post("/api/v1/notes", json={"body": body})
    made.raise_for_status()
    note = made.json()
    # Record a real second revision before the backup.
    edited = client.patch(
        "/api/v1/notes/" + note["id"],
        headers={"If-Match": f'"{note["version"]}"'},
        json={"body": body + "\nPreserved revision"},
    )
    edited.raise_for_status()
    before = edited.json()
    revisions = client.get("/api/v1/notes/" + note["id"] + "/revisions")
    revisions.raise_for_status()
    saved_revisions = revisions.json()
    instance.backup()
    manifest = {
        "format": "spunto-recovery-drill/1",
        "image_identity": instance.identity,
        "schema": client.get("/api/v1/status").json()["schema"],
        "attachment_sha256": hashlib.sha256(PNG).hexdigest(),
        "required_configuration": {
            "public_url": instance.url,
            "owner_secret": "external",
        },
        "operator_packages": [],
        "source_storage_disconnected": False,
    }
    instance.restore(fresh=True)
    instance.login()
    recovered = client.get("/api/v1/notes/" + note["id"])
    recovered.raise_for_status()
    assert recovered.json()["body"] == before["body"]
    assert recovered.json()["version"] == before["version"]
    revisions = client.get("/api/v1/notes/" + note["id"] + "/revisions")
    revisions.raise_for_status()
    assert revisions.json() == saved_revisions
    download = client.get("/a/" + media)
    download.raise_for_status()
    assert hashlib.sha256(download.content).hexdigest() == manifest["attachment_sha256"]
    search = client.get("/api/v1/search", params={"q": "recovery"})
    search.raise_for_status()
    assert note["id"] in search.text
    manifest.update(
        source_storage_disconnected=True,
        elapsed_seconds=round(time.monotonic() - began, 3),
    )
    output.write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="Already-built disposable Spunto image")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with fixture(args.image) as instance:
        check_recovery(instance, args.output)
