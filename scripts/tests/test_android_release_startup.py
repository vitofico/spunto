"""Release startup guard contracts. No SDK, key generation or live devices."""
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
loader = SourceFileLoader("startup", str(ROOT / "scripts/check-android-release-startup"))
startup = module_from_spec(spec_from_loader(loader.name, loader))
loader.exec_module(startup)


class AndroidReleaseStartup(unittest.TestCase):
    def test_refuses_real_wrong_and_occupied_devices_before_install(self):
        with patch.object(startup, "device") as device:
            for serial, avd in (("01234", "ci"), ("emulator-5554", None)):
                with self.assertRaises(RuntimeError):
                    startup.preflight(serial, avd)
            device.assert_not_called()
            device.side_effect = ["other", "ci", "1", "1", "package:android\npackage:io.theficos.spunto"]
            for _ in range(2):
                with self.assertRaises(RuntimeError):
                    startup.preflight("emulator-5554", "ci")
            self.assertTrue(all(call.args[1] == "shell" for call in device.call_args_list))

    def test_only_disposable_copy_is_signed(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(startup, "run") as run:
            run.return_value = "package: name='io.theficos.spunto' versionCode='1'"
            signed = startup.sign_copy(Path("tools"), Path(tmp))
            sign = run.call_args.args
            self.assertEqual(sign[-3:], ("--out", signed, startup.APK))
            self.assertEqual(sign[sign.index("--ks") + 1].parent, Path(tmp))
            self.assertEqual(signed.parent, Path(tmp))

    def test_launch_requires_same_foreground_process_and_editor_focus(self):
        node = ('<hierarchy><node package="io.theficos.spunto" class="android.widget.EditText" '
                'enabled="true" focused="true" bounds="[10,40][30,60]"/></hierarchy>')
        def respond(serial, *args):
            if "am" in args:
                return "Status: ok"
            if "pidof" in args:
                return next(pids)
            if "dump" in args:
                return args[-1]
            if "cat" in args:
                return node
            if "window" in args:
                return window
            return ""

        for ids, window, valid in (
            ([""], "", False),  # am start can succeed even on an immediate VerifyError.
            (["20", "21"], "mCurrentFocus=io.theficos.spunto/.MainActivity", False),
            (["20", "20"], "mCurrentFocus=com.android.launcher/.Home", False),
            (["20", "20"], "mCurrentFocus=io.theficos.spunto/.MainActivity", True),
        ):
            pids = iter(ids)
            with self.subTest(ids=ids, window=window), patch.object(startup, "device", side_effect=respond) as device:
                if valid:
                    with patch("builtins.print"):
                        startup.launch("emulator-5554")
                    device.assert_any_call("emulator-5554", "shell", "input", "tap", "20", "50")
                else:
                    with self.assertRaises(RuntimeError):
                        startup.launch("emulator-5554")

    def test_cleanup_only_after_our_own_successful_install(self):
        for installed in (False, True):
            with (self.subTest(installed=installed),
                  patch.dict(os.environ, {"GITHUB_ACTIONS": "true", "ANDROID_SERIAL": "emulator-5554",
                                          "ANDROID_HOME": "/unused"}),
                  patch.object(sys, "argv", ["startup"]),
                  patch.object(startup, "sign_copy", return_value="temporary.apk"),
                  patch.object(startup, "launch", side_effect=RuntimeError("crashed")),
                  patch.object(startup, "device") as device):
                device.side_effect = ["spunto-ci", "1", "1", "package:android",
                                      "Success" if installed else "Failure", "", "spunto-ci", "Success"]
                with self.assertRaises(RuntimeError):
                    startup.main()
                uninstalls = [call.args for call in device.call_args_list if call.args[1] == "uninstall"]
                self.assertEqual(uninstalls, [("emulator-5554", "uninstall", startup.PACKAGE)] if installed else [])

    def test_native_ci_requires_release_smoke_before_debug_instrumentation(self):
        workflow = (ROOT / ".github/workflows/android.yml").read_text()
        self.assertIn('"scripts/check-android-release-startup"', workflow)
        build = workflow.index(":app:assembleRelease")
        launch = workflow.index("ANDROID_SERIAL=emulator-5554 ../scripts/check-android-release-startup")
        instrumentation = workflow.index("../scripts/check-android-native --ci-app-lock")
        self.assertLess(build, launch)
        self.assertLess(launch, instrumentation)
