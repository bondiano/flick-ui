"""Portable failure-injection tests. No Xcode or simulator required."""
import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import call, patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import apple


class Toolchain(unittest.TestCase):
    def setUp(self):
        profile = apple.PROFILE
        self.answers = {"-version": profile["xcode"], "--version": profile["swift"],
                        "--show-sdk-version": profile["sdk"], "--show-sdk-build-version": profile["sdkBuild"],
                        "--show-sdk-path": str(apple.HERE)}
        mock = patch.object(apple, "output", side_effect=lambda *args: self.answers[args[-1]])
        mock.start()
        self.addCleanup(mock.stop)

    def test_pins(self):
        self.assertEqual(apple.check_toolchain(), apple.HERE)
        for option in self.answers:
            with self.subTest(option=option), patch.dict(self.answers, {option: "/missing-tool-or-sdk"}):
                with self.assertRaises(ValueError):
                    apple.check_toolchain()

    def test_select_only_declared_toolchains(self):
        self.assertEqual(apple.profile("27.1")["sdkBuild"], "24A94232")
        self.assertEqual(apple.profile("26.2")["sdkBuild"], "23C53")
        for key in ("runtimeBuild", "device", "triple", "abi"):
            self.assertEqual(apple.profile("27.1")[key], apple.profile("26.2")[key])
        with self.assertRaisesRegex(ValueError, "unsupported Xcode"):
            apple.profile("latest")

    def test_unsupported_target(self):
        with patch.dict(apple.PROFILE, {"triple": "arm64-apple-ios18.0"}):
            with self.assertRaisesRegex(ValueError, "arm64 iOS Simulator"):
                apple.check_toolchain()


class Destination(unittest.TestCase):
    def test_interruption_removes_only_the_disposable_device(self):
        with patch.object(apple, "runtime"), patch.object(apple, "output", return_value="owned") as create, \
                patch.object(apple, "run") as run, patch.object(apple.subprocess, "run") as shutdown:
            with self.assertRaises(KeyboardInterrupt):
                with apple.simulator() as udid:
                    self.assertEqual(udid, "owned")
                    raise KeyboardInterrupt
            self.assertEqual(create.call_args.args[2], "create")
            self.assertEqual(run.call_args_list, [
                call(*apple.SIM, "bootstatus", "owned", "-b", timeout=240),
                call(*apple.SIM, "delete", "owned", timeout=60),
            ])
            shutdown.assert_called_once_with([*apple.SIM, "shutdown", "owned"], timeout=60, check=False)


class Installation(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(apple, OUT=root, check_toolchain=lambda: root,
                                        runtime=lambda: None, bridge=lambda fake: None,
                                        package=lambda sdk, mode: Path(mode + ".app")))
        self.enterContext(patch.object(apple, "output", side_effect=self.output))
        self.enterContext(patch.object(apple.subprocess, "run"))
        self.run = self.enterContext(patch.object(apple, "run"))
        self.log = self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    @staticmethod
    def output(*args):
        if args[:3] == (*apple.SIM, "create"):
            return "owned"
        return json.dumps({"result": "Passed", "passedTests": 4, "skippedTests": 0})

    def drive(self, command):
        with patch.object(sys, "argv", ["apple.py", command]):
            apple.main()

    def test_only_first_install_on_a_new_simulator_can_take_two_minutes(self):
        installs = []

        def run(*args, timeout=None):
            if args[:3] != (*apple.SIM, "install"):
                return
            seconds = 120 if not installs else 10
            if seconds > timeout:
                raise subprocess.TimeoutExpired(args, timeout)
            installs.append((args[-1].name, timeout))

        self.run.side_effect = run
        self.drive("suite")
        self.assertEqual(installs, [("native.app", 180), ("prototype.app", 90), ("fake.app", 90)])
        self.assertEqual(self.log.getvalue().count("Installed "), 3)
        installs.clear()
        self.drive("prototype")
        self.assertEqual(installs, [("prototype.app", 180)])

    def test_failed_install_stops_before_xctest_and_releases_the_device(self):
        for error in (subprocess.TimeoutExpired("install", 180), subprocess.CalledProcessError(1, "install")):
            with self.subTest(error=error):
                self.run.reset_mock()
                self.run.side_effect = [None, error, None]
                with self.assertRaises(type(error)):
                    self.drive("suite")
                self.assertEqual(self.run.call_args_list, [
                    call(*apple.SIM, "bootstatus", "owned", "-b", timeout=240),
                    call(*apple.SIM, "install", "owned", Path("native.app"), timeout=180),
                    call(*apple.SIM, "delete", "owned", timeout=60),
                ])


class Publication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        mock = patch.multiple(apple, OUT=self.root, TARGET=self.root, GENERATED=self.root, HEADER=self.root / "flick_ui.h",
                              IMAGE=self.root / "main.fvm", VIEW=self.root / "GeneratedView.swift")
        mock.start()
        self.addCleanup(mock.stop)
        apple.HEADER.write_text("#define FLICK_UI_ABI_VERSION 1u\n")
        apple.IMAGE.write_bytes(b"image")
        apple.VIEW.write_text("struct GeneratedView {}")
        self.lib = self.root / "aarch64-apple-ios-sim/debug/libflick_vm_c.a"
        self.lib.parent.mkdir(parents=True)
        self.lib.write_bytes(b"library")
        self.calls = 0
        self.mapping = apple.VIEW.with_suffix(".swift.map.json")
        self.mapping.write_text(json.dumps({"mappings": [
            {"generatedLine": 8, "file": "Native/Demo.fl", "line": 106, "column": 5}
        ]}))
        self.publish_inputs()

    def publish_inputs(self):
        manifest = {"version": 1, "abi": 1, "header": apple.digest(apple.HEADER),
                    "files": {p.name: apple.digest(p) for p in (apple.VIEW, apple.IMAGE, self.mapping)}}
        (self.root / "manifest.json").write_text(json.dumps(manifest))

    def test_graph_integrity(self):
        apple.IMAGE.write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "changed generated artifact: main.fvm"):
            self.build()
        self.assertEqual(self.calls, 0)

    def test_error_origin(self):
        error = "GeneratedView.swift:9:7: error: invalid type"
        result = subprocess.CompletedProcess(["swiftc"], 1, stderr=error + "\n")
        stderr = io.StringIO()
        with patch.object(apple.subprocess, "run", return_value=result), contextlib.redirect_stderr(stderr):
            with self.assertRaises(subprocess.CalledProcessError):
                apple.compile_view("swiftc", apple.VIEW)
        self.assertIn("Native/Demo.fl:106:5: error: invalid type", stderr.getvalue())

    def compiler(self, *args):
        self.calls += 1
        args[-1].write_bytes(b"program")

    def build(self, compiler=None):
        with contextlib.redirect_stdout(io.StringIO()):
            return apple.package(self.root, "native", compiler or self.compiler)

    def test_cache(self):
        first = self.build()
        self.assertEqual(first, self.build())
        self.assertEqual(self.calls, 1)
        for artifact in [apple.IMAGE, apple.VIEW, apple.HEADER, self.lib]:
            with self.subTest(artifact=artifact):
                artifact.write_bytes(artifact.read_bytes() + b"\n")
                self.publish_inputs()
                second = self.build()
                self.assertNotEqual(first, second)
                first = second
        self.assertEqual(self.calls, 5)
        (first / "main.fvm").write_bytes(b"corrupted")
        with self.assertRaisesRegex(ValueError, "changed simulator artifact"):
            self.build()

    def test_cache_separates_toolchains(self):
        with patch.object(apple, "PROFILE", apple.profile("27.1")):
            local = self.build()
        with patch.object(apple, "PROFILE", apple.profile("26.2")):
            hosted = self.build()
        self.assertNotEqual(local, hosted)
        self.assertEqual(self.calls, 2)

    def test_previous_publication_survives_failure(self):
        previous = self.build()
        before = set(self.root.iterdir())
        apple.VIEW.write_text("struct Changed {}")
        self.publish_inputs()

        def cancel(*args):
            args[-1].write_bytes(b"partial output")
            raise KeyboardInterrupt

        with self.assertRaises(KeyboardInterrupt):
            self.build(cancel)
        with self.assertRaisesRegex(ValueError, "did not emit"):
            self.build(lambda *args: None)
        apple.HEADER.write_text("#define FLICK_UI_ABI_VERSION 2u\n")
        with self.assertRaisesRegex(ValueError, "incompatible core ABI"):
            self.build()
        self.lib.unlink()
        with self.assertRaisesRegex(ValueError, "missing native artifact"):
            self.build()
        self.assertEqual(before, set(self.root.iterdir()))
        self.assertEqual((self.root / "native").resolve(), previous.parent.resolve())
        self.assertEqual((previous / apple.NAME).read_bytes(), b"program")


if __name__ == "__main__":
    unittest.main()
