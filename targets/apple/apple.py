#!/usr/bin/env python3
"""Offline arm64 simulator driver. No developer identity, device signing or network."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from time import monotonic
from uuid import uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
LANG = Path(os.getenv("FLICK_LANG", ROOT.parent / "flick-lang")).resolve()
TARGET = Path(os.getenv("CARGO_TARGET_DIR", LANG / "target")).resolve()
OUT = ROOT / ".flick/apple"
GENERATED = (ROOT / ".flick/native/current").resolve()
HEADER = LANG / "vm/c/include/flick_ui.h"
IMAGE = GENERATED / "main.fvm"
VIEW = GENERATED / "apple/GeneratedView.swift"
SOURCE = HERE / "Sources"
PROTOTYPE = HERE / "Prototype"
BUNDLE = "dev.flick.demo"
NAME = "FlickDemo"
COMMON = [SOURCE / "Store.swift", SOURCE / "Mailbox.swift"]
SWIFT = ["-swift-version", "6", "-strict-concurrency=complete", "-warnings-as-errors",
         "-parse-as-library", "-module-cache-path", OUT / "cache"]
SIM = ["xcrun", "simctl"]


def require(good, reason):
    if not good:
        raise ValueError(reason)


def profile(version):
    settings = json.loads((HERE / "profile.json").read_text())
    tools = settings.pop("toolchains")
    require(version in tools, f"unsupported Xcode profile: {version}")
    return {**settings, **tools[version]}


PROFILE = profile(os.getenv("FLICK_XCODE", "27.1"))


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def run(*args, timeout=None):
    subprocess.run(args, check=True, timeout=timeout)


def check_toolchain():
    profile = PROFILE
    require(output("xcodebuild", "-version") == profile["xcode"], "Xcode build mismatch")
    require(profile["swift"] in output("xcrun", "swiftc", "--version"), "Swift version mismatch")
    sdk = ["xcrun", "--sdk", "iphonesimulator"]
    require(output(*sdk, "--show-sdk-version") == profile["sdk"], "iOS Simulator SDK mismatch")
    require(output(*sdk, "--show-sdk-build-version") == profile["sdkBuild"], "SDK build mismatch")
    path = Path(output(*sdk, "--show-sdk-path"))
    require(path.is_dir(), f"missing SDK: {path}")
    require(profile["triple"] == f'arm64-apple-ios{profile["deployment"]}-simulator',
            "only the pinned arm64 iOS Simulator profile is supported")
    require(profile["abi"] == 1, "unsupported UI ABI")
    return path


def native_files(simulator):
    lib = TARGET / ("aarch64-apple-ios-sim" if simulator else "") / "debug/libflick_vm_c.a"
    for path in (HEADER, lib, IMAGE):
        require(path.is_file() and path.stat().st_size, f"missing native artifact: {path}")
    require("#define FLICK_UI_ABI_VERSION 1u" in HEADER.read_text().splitlines(), "incompatible core ABI")
    return ["-import-objc-header", HEADER, lib]


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def graph_inputs(native):
    path = GENERATED / "manifest.json"
    manifest = json.loads(path.read_text())
    require(manifest.get("version") == 1 and manifest.get("abi") == PROFILE["abi"],
            "unsupported generator manifest or ABI")
    files = [VIEW, VIEW.with_suffix(".swift.map.json")]
    if native:
        require(digest(HEADER) == manifest.get("header"), "generated ABI header mismatch")
        files.append(IMAGE)
    for artifact in files:
        name = str(artifact.relative_to(GENERATED))
        require(digest(artifact) == manifest["files"].get(name), f"changed generated artifact: {name}")
    return [path]


def compile_view(*args):
    result = subprocess.run(args, stderr=subprocess.PIPE, text=True)
    sys.stderr.write(result.stderr)
    if result.returncode and VIEW in args:
        mappings = json.loads(VIEW.with_suffix(".swift.map.json").read_text())["mappings"]
        for line in result.stderr.splitlines():
            match = re.search(r"GeneratedView[.]swift:(\d+):\d+: (.*)", line)
            if match:
                origin = next((node for node in reversed(mappings)
                               if node["generatedLine"] <= int(match[1])), None)
                if origin:
                    print(f'{origin["file"]}:{origin["line"]}:{origin["column"]}: {match[2]}', file=sys.stderr)
    result.check_returncode()


def app_manifest():
    return {
        "CFBundleExecutable": NAME, "CFBundleIdentifier": BUNDLE, "CFBundleName": NAME,
        "CFBundlePackageType": "APPL", "CFBundleShortVersionString": "1.0", "CFBundleVersion": "1",
        "MinimumOSVersion": PROFILE["deployment"], "LSRequiresIPhoneOS": True, "UIDeviceFamily": [1],
        "UILaunchScreen": {}, "UISupportedInterfaceOrientations": ["UIInterfaceOrientationPortrait"],
    }


def package(sdk, mode, swiftc=compile_view):
    """Compile to an isolated staging directory. Publish only a complete bundle."""
    fake = mode != "native"
    view = PROTOTYPE / "GeneratedView.swift" if mode == "prototype" else VIEW
    files = [*COMMON, SOURCE / "App.swift", view]
    if fake:
        files += ["-DPROTOTYPE", PROTOTYPE / "PrototypeCore.swift"]
    else:
        files += [SOURCE / "NativeCore.swift", *native_files(True)]
    inputs = [HERE / "profile.json", Path(__file__), *files, *([] if fake else [IMAGE])]
    if mode != "prototype":
        inputs.extend(graph_inputs(not fake))
    manifest = {f"{i}/{p.name}": digest(p) for i, p in enumerate(inputs) if isinstance(p, Path)}
    key = hashlib.sha256(json.dumps([mode, PROFILE, manifest], sort_keys=True).encode()).hexdigest()
    publication = OUT / mode
    directory = OUT / key
    with tempfile.TemporaryDirectory(dir=OUT) as temporary:
        temp = Path(temporary)
        if not directory.exists():
            stage = temp / "product"
            app = stage / f"{NAME}.app"
            app.mkdir(parents=True)
            swiftc("xcrun", "--sdk", "iphonesimulator", "swiftc", *SWIFT, "-O",
                   "-Xlinker", "-dead_strip", "-Xlinker", "-x", "-target", PROFILE["triple"], "-sdk", sdk, *files, "-o", app / NAME)
            require((app / NAME).is_file(), "compiler did not emit an executable")
            (app / "Info.plist").write_bytes(plistlib.dumps(app_manifest()))
            if not fake:
                shutil.copyfile(IMAGE, app / "main.fvm")
                require(digest(app / "main.fvm") == digest(IMAGE), "mismatched model image")
            payload = {p.name: digest(p) for p in app.iterdir()}
            (stage / "manifest.json").write_text(json.dumps({"inputs": manifest, "files": payload},
                                                          indent=2, sort_keys=True) + "\n")
            stage.rename(directory)
        app = directory / f"{NAME}.app"
        cached = json.loads((directory / "manifest.json").read_text())
        require(cached["inputs"] == manifest and cached["files"] == {p.name: digest(p) for p in app.iterdir()},
                "changed simulator artifact, remove its build cache and rebuild")
        link = temp / "published"
        link.symlink_to(directory, target_is_directory=True)
        link.replace(publication)
    print(f"{mode}: {app} ({sum(p.stat().st_size for p in app.iterdir())} bytes)", flush=True)
    return app


def runtime():
    runtimes = json.loads(output(*SIM, "list", "runtimes", "--json"))["runtimes"]
    require(any(r["identifier"] == PROFILE["runtime"] and r["isAvailable"] and
                r["buildversion"] == PROFILE["runtimeBuild"] for r in runtimes),
            f'missing simulator runtime {PROFILE["runtime"]} ({PROFILE["runtimeBuild"]})')


@contextlib.contextmanager
def simulator():
    runtime()
    udid = output(*SIM, "create", f"Flick UI {os.getpid()}", PROFILE["device"], PROFILE["runtime"])
    try:
        run(*SIM, "bootstatus", udid, "-b", timeout=240)
        yield udid
    finally:
        try:
            subprocess.run([*SIM, "shutdown", udid], timeout=60, check=False)
        finally:
            run(*SIM, "delete", udid, timeout=60)


def exercise(udid, app, *, first_install, interactive=False):
    # On a newly booted CI simulator the first install can exceed 90s
    # even after bootstatus finishes. Later installs use the same device.
    limit = 180 if first_install else 90
    started = monotonic()
    run(*SIM, "install", udid, app, timeout=limit)
    print(f"Installed {app.name} in {monotonic() - started:.2f} seconds (limit {limit}s)", flush=True)
    if interactive:
        run(*SIM, "launch", "--console", udid, BUNDLE)
        return
    tests = OUT / "tests"
    shutil.copytree(HERE / "Tests", tests, dirs_exist_ok=True)
    results = OUT / "Results" / f"{uuid4()}.xcresult"
    results.parent.mkdir(exist_ok=True)
    run("xcodebuild", "-project", tests / "Acceptance.xcodeproj", "-scheme", "Acceptance",
        "-sdk", "iphonesimulator", "-destination", f"platform=iOS Simulator,id={udid}",
        "-derivedDataPath", OUT / "Derived", "-parallel-testing-enabled", "NO",
        "-collect-test-diagnostics", "never", "-test-timeouts-enabled", "YES",
        "-default-test-execution-time-allowance", "120", "-resultBundlePath", results,
        "test", timeout=420)
    summary = json.loads(output("xcrun", "xcresulttool", "get", "test-results", "summary",
                                "--path", results))
    require(summary["result"] == "Passed" and summary["passedTests"] >= 4
            and summary["skippedTests"] == 0, "incomplete XCUITest run")


def bridge(fake):
    binary = OUT / ("prototype-bridge" if fake else "bridge")
    core = (["-DPROTOTYPE", PROTOTYPE / "PrototypeCore.swift"] if fake
            else [SOURCE / "NativeCore.swift", *native_files(False)])
    if not fake:
        graph_inputs(True)
    run("xcrun", "swiftc", *SWIFT, *COMMON, *core, HERE / "Tests/Bridge.swift", "-o", binary)
    run(binary, *([] if fake else [IMAGE]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["doctor", "prototype", "fake", "build", "run", "test", "bridge", "suite"])
    command = parser.parse_args().command
    OUT.mkdir(exist_ok=True, parents=True)
    sdk = check_toolchain()
    if command == "doctor":
        runtime()
        print(f'{PROFILE["xcode"]}\n{PROFILE["swift"]}\n{sdk}\n{PROFILE["triple"]}')
        return
    if command == "suite":
        bridge(True)
        bridge(False)
        apps = {mode: package(sdk, mode) for mode in ("native", "prototype", "fake")}
        with simulator() as udid:
            for index, (mode, app) in enumerate(apps.items()):
                started = monotonic()
                print(f"Testing {mode}", flush=True)
                exercise(udid, app, first_install=index == 0)
                print(f"Passed {mode} in {monotonic() - started:.2f} seconds", flush=True)
                run(*SIM, "uninstall", udid, BUNDLE, timeout=60)
        return
    if command in ("prototype", "fake", "test", "bridge"):
        bridge(command in ("prototype", "fake"))
        if command == "bridge":
            return
    app = package(sdk, command if command in ("prototype", "fake") else "native")
    if command != "build":
        with simulator() as udid:
            exercise(udid, app, first_install=True, interactive=command == "run")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"apple: {error}")
