import datetime
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FILES = [
    "scripts/release-source.sh",
    "scripts/plan-release-version.sh",
    "scripts/server-release.py",
    "scripts/prepare-android-release.py",
    "scripts/android-version.py",
    "android/gradle.properties",
    "distribution/fdroid/metadata/io.theficos.spunto.yml",
]


class ReleaseSourceTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.env = dict(
            os.environ,
            GIT_AUTHOR_NAME="Fixture",
            GIT_COMMITTER_NAME="Fixture",
            GIT_AUTHOR_EMAIL="fixture@example.invalid",
            GIT_COMMITTER_EMAIL="fixture@example.invalid",
        )
        for file in FILES:
            target = self.source / file
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / file, target)
        (self.source / "README.md").write_text("Synthetic release fixture.\n")
        self.git(self.source, "init", "-q", "-b", "main")
        self.git(self.source, "add", ".")
        self.git(self.source, "commit", "-qm", "Fixture source")
        properties = (self.source / "android/gradle.properties").read_text()
        name = next(
            x.split("=", 1)[1]
            for x in properties.splitlines()
            if x.startswith("spuntoVersionName=")
        )
        self.date = (
            datetime.date.fromisoformat(name[:10].replace(".", "-"))
            + datetime.timedelta(days=1)
        ).isoformat()
        self.planned = self.date.replace("-", ".") + ".7"
        self.git(self.source, "tag", f"android/{name}")

    def git(self, root, *args):
        return subprocess.check_output(
            ["git", *args], cwd=root, env=self.env, stderr=subprocess.PIPE, text=True
        ).strip()

    def clone(self, name):
        path = self.root / name
        self.git(self.root, "clone", "-q", str(self.source), str(path))
        return path

    def prepare(self, root, version, tree=""):
        return subprocess.run(
            ["bash", "scripts/release-source.sh", version, tree],
            cwd=root,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_pending_notes_follow_the_allocated_code_in_each_checkout(self):
        for language in ("en-US", "it-IT"):
            directory = self.source / f"fastlane/metadata/android/{language}/changelogs"
            directory.mkdir(parents=True)
            (directory / "pending.txt").write_text(language)
            (directory / "1.txt").write_text("history")
        self.git(self.source, "add", "fastlane")
        self.git(self.source, "commit", "-qm", "Store fixture")
        tree = ""
        for name in ("plan", "publish"):
            path = self.clone(name)
            result = self.prepare(path, self.planned, tree)
            self.assertEqual(result.returncode, 0, result.stderr)
            tree = result.stdout.strip()
            code = next(line.split("=")[1] for line in (path / "android/gradle.properties").read_text().splitlines() if line.startswith("spuntoVersionCode="))
            for language in ("en-US", "it-IT"):
                directory = path / f"fastlane/metadata/android/{language}/changelogs"
                self.assertEqual((directory / f"{code}.txt").read_text(), language)
                self.assertEqual((directory / "1.txt").read_text(), "history")
                self.assertFalse((directory / "pending.txt").exists())

    def test_independent_jobs_prepare_identical_trees_without_publishing(self):
        first, second = self.clone("first"), self.clone("second")
        gh = self.root / "gh"
        gh.write_text(
            "#!/bin/sh\n"
            'case "$4" in\n'
            """  repos/*) echo '[[{"ref":"refs/tags/android/@DAY@.5"}]]' ;;\n"""
            """  users/*) echo '[[{"metadata":{"container":{"tags":["@DAY@.6"]}}}]]' ;;\n"""
            "  *) exit 1 ;;\nesac\n"
        )
        gh.write_text(gh.read_text().replace("@DAY@", self.date.replace("-", ".")))
        gh.chmod(0o755)
        env = dict(self.env, RUNNER_TEMP=str(self.root), PATH=f"{self.root}:{self.env['PATH']}",
                   GITHUB_REPOSITORY="user/repo", GITHUB_REPOSITORY_OWNER="user")
        planned = subprocess.check_output(
            ["bash", "scripts/plan-release-version.sh", self.date],
            cwd=first, env=env, text=True,
        ).strip()
        self.assertEqual(planned, self.planned)
        a = self.prepare(first, planned)
        self.assertEqual(a.returncode, 0, a.stderr)
        tree = a.stdout.strip()
        self.assertRegex(tree, r"^[0-9a-f]{40}$")
        b = self.prepare(second, self.planned, tree)
        self.assertEqual(b.returncode, 0, b.stderr)
        self.assertEqual(tree, b.stdout.strip())
        self.assertIn(f"spuntoVersionName={planned}", (second / FILES[-2]).read_text())
        self.assertIn(f"commit: android/{planned}", (second / FILES[-1]).read_text())
        self.assertEqual(self.git(first, "rev-list", "--count", "HEAD"), "1")
        self.assertEqual(
            self.git(second, "diff", "--cached", "--name-only").splitlines(), FILES[-2:]
        )

    def test_mismatched_or_unstaged_source_is_rejected(self):
        first = self.clone("first")
        result = self.prepare(first, self.planned, "0" * 40)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs", result.stderr)
        second = self.clone("second")
        (second / "README.md").write_text("Untested source.\n")
        result = self.prepare(second, self.planned)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("source outside", result.stderr)

    def test_server_only_keeps_the_existing_tree(self):
        clone = self.clone("server")
        tree = self.git(clone, "rev-parse", "HEAD^{tree}")
        result = self.prepare(clone, "", tree)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), tree)
        self.assertEqual(self.git(clone, "status", "--porcelain"), "")


if __name__ == "__main__":
    unittest.main()
