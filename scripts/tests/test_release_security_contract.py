"""The publisher must require exact-candidate security checks, even on manual runs."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class ReleaseSecurityContractTest(unittest.TestCase):
    def test_security_is_a_required_candidate_dependency(self):
        release = (ROOT / ".github/workflows/release.yml").read_text()
        needs = re.search(r"  release:\n    needs: \[([^]]+)\]", release).group(1)
        self.assertIn("security-checks", needs.split(", "))
        security_job = release.split("  security-checks:\n", 1)[1].split(
            "\n  apk:", 1
        )[0]
        self.assertIn("uses: ./.github/workflows/security.yml", security_job)
        for field in ("source", "android_version", "tree"):
            self.assertIn(
                f"release_{field}: ${{{{ needs.plan.outputs.{field} }}}}", security_job
            )
        # The publisher permits a skipped APK job only for server-only releases.
        publisher = release.split("  release:\n", 1)[1]
        gate = publisher.split("    steps:", 1)[0]
        self.assertNotIn("if: always()", gate)
        self.assertIn("needs.security-checks.result == 'success' &&", gate)
        self.assertIn("needs.apk.result == 'skipped'", gate)
        self.assertIn("needs.apk.result == 'success'", gate)

    def test_each_security_checkout_reassembles_and_checks_the_planned_tree(self):
        workflow = (ROOT / ".github/workflows/security.yml").read_text()
        self.assertIn("  workflow_call:", workflow)
        self.assertIn("group: ${{ github.workflow }}-security-${{ github.ref }}", workflow)
        for job in ("secrets", "dependencies", "web-dependencies"):
            # Select full job by indentation, including its nested steps.
            body = re.split(
                r"\n  [a-z][a-z-]+:\n", workflow.split(f"  {job}:\n", 1)[1]
            )[0]
            self.assertIn("ref: ${{ inputs.release_source }}", body)
            self.assertIn(
                'bash scripts/release-source.sh "$RELEASE_ANDROID_VERSION" "$RELEASE_TREE"', body
            )
            self.assertIn("working-directory: ${{ github.workspace }}", body)

    def test_recovery_artifacts_follow_image_architecture(self):
        workflow = (ROOT / ".github/workflows/server.yml").read_text()
        recovery = workflow.split("      - name: Recover onto fresh storage", 1)[1].split(
            "      - name: Save the scanned", 1
        )[0]
        self.assertIn("ARCHITECTURE: amd64", workflow)
        self.assertIn("ARCHITECTURE: arm64", workflow)
        self.assertIn("steps: *image-steps", workflow)
        self.assertEqual(recovery.count("recovery-${{ env.ARCHITECTURE }}"), 3)
        self.assertIn("overwrite: true", recovery)
