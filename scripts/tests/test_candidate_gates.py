"""Catch review-only path gaps and silent test skips in candidate workflows."""

from fnmatch import fnmatch
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


def selected(workflow, filename):
    text = (ROOT / ".github/workflows" / workflow).read_text()
    paths = text.split("  pull_request:", 1)[1].split("    paths:", 1)[1]
    patterns = re.split(r"\n(?=  [a-z]|[a-z])", paths, maxsplit=1)[0]
    return any(fnmatch(filename, pattern) for pattern in re.findall(r'"([^"]+)"', patterns))


class CandidateGates(unittest.TestCase):
    def test_scoped_triggers(self):
        for workflow in ("server.yml", "android.yml"):
            self.assertTrue(selected(workflow, "spec/fixtures/labels.json"))
            self.assertFalse(selected(workflow, "docs/operations.md"))
        self.assertTrue(selected("server.yml", "android/app/src/androidTest/assets/plugin-workflow-forms.json"))
        for path in ("scripts/server-release.py", "scripts/promote-release.py",
                     "scripts/release-source.sh", ".github/workflows/server-recovery.yml"):
            self.assertTrue(selected("release-tools.yml", path))
        self.assertFalse(selected("release-tools.yml", "docs/api.md"))

    def test_live_sync_and_postgres_require_positive_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "TEST-example.xml"
            for gate, path in (("require-sync-test.py", tmp), ("check-postgres-results.py", report)):
                for body, success in (("absent", False), ("<skipped/>", False), ("<error/>", False),
                                      ("<failure/>", False), ("", True)):
                    case = "" if body == "absent" else (
                        '<testcase classname="sync.RealServerIntegrationTest" '
                        'name="offlineEditsMergeAndRestoreAgainstDisposableServer">'
                        + body + "</testcase>"
                    )
                    report.write_text("<testsuite>" + case + "</testsuite>")
                    process = subprocess.run([sys.executable, ROOT / "scripts" / gate, path], capture_output=True)
                    self.assertEqual(process.returncode == 0, success, (gate, body, process.stderr))

    def test_smoke_is_a_required_step_before_promotion(self):
        release = (ROOT / ".github/workflows/release.yml").read_text()
        smoke = release.index('scripts/smoke-selfhost.sh "$candidate"')
        self.assertLess(release.index('candidate="$IMAGE@$IMAGE_DIGEST"'), smoke)
        self.assertLess(smoke, release.index("python3 scripts/promote-release.py"))
