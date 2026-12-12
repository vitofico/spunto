import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
cla = runpy.run_path(str(ROOT / "cla-checklist.py"))
warning = runpy.run_path(str(ROOT / "check-latest.py"))["warning"]
pinned = runpy.run_path(str(ROOT / "fdroid-handoff.py"))["pinned"]


class HandoffTest(unittest.TestCase):
    def test_exact_signatures_only(self):
        authors = ["one", "two", "dependabot[bot]"]
        comments = [{"user": {"login": name}, "body": prefix + cla["PHRASE"], "html_url": "link"}
                    for name, prefix in [("one", ""), ("two", "> ")]]
        report = dict(cla["checklist"](authors, comments, "owner"))
        self.assertEqual(report["one"], "link")
        self.assertEqual(report["two"], "Missing exact signature")
        self.assertIn("Automation", report[authors[-1]])
        self.assertIn("new", dict(cla["checklist"](authors + ["new"], comments, "owner")))

    def test_latest_only(self):
        old, new = tags = ["android/2026.11.01.9", "android/2026.11.01.10"]
        self.assertIn("spunto-2026.11.01.10.apk", warning("user/app", new, tags, old))
        self.assertIsNone(warning("user/app", old, tags, new))
        self.assertIsNone(warning("user/app", new, tags, new))

    def test_handoff(self):
        record = dict(tag="android/V", versionName="V", versionCode=7, sourceCommit="a"*40, certificateSha256="b"*64, apkSha256="d"*64)
        recipe = "  - versionName: V\n    versionCode: 7\n    commit: android/V\n  - "+ "b"*64 +"\nCurrentVersion: V\nCurrentVersionCode: 7\n"
        self.assertIn("commit: " + "a"*40, pinned(recipe, record, record))
        for key in record:
            with self.assertRaises(ValueError):
                pinned(recipe, {**record, key: "wrong"}, record)
