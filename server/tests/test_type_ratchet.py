"""The boundary ratchet accepts its reviewed baseline and rejects a new real diagnostic."""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_boundary_type_ratchet_rejects_new_diagnostic(tmp_path):
    checker = ROOT / "scripts/check-type-ratchet.py"
    probe = tmp_path / "synthetic_type_probe.py"
    probe.write_text('synthetic_probe: int = "wrong"\n')
    rejected = subprocess.run(  # noqa: S603 - fixed checker and synthetic temporary source
        [sys.executable, str(checker), str(probe)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert rejected.returncode == 1, rejected.stdout + rejected.stderr
    assert "invalid-assignment" in rejected.stdout + rejected.stderr
    accepted = subprocess.run(  # noqa: S603 - fixed repository checker
        [sys.executable, str(checker)], capture_output=True, text=True, check=False
    )
    assert accepted.returncode == 0, accepted.stdout + accepted.stderr
