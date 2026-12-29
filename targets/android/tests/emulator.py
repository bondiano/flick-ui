"""Run each APK on a disposable Android 35 AVD and assert its accessibility tree."""
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

SDK = Path(os.environ["ANDROID_HOME"])
ADB = SDK / "platform-tools/adb"
MAIN = "dev.flick.ui.MainActivity"


def free_port():
    for port in range(5554, 5683, 2):
        with socket.socket() as console, socket.socket() as adb:
            try:
                console.bind(("127.0.0.1", port))
                adb.bind(("127.0.0.1", port + 1))
            except OSError:
                continue
            return port
    raise RuntimeError("no available emulator port pair")


def adb(*args, check=True):
    return subprocess.run(
        [ADB, "-s", serial, *args], text=True, capture_output=True, check=check, timeout=60
    ).stdout.strip()


def screen(*labels):
    deadline = time.monotonic() + 30
    nodes = {}
    while time.monotonic() < deadline:
        dump = adb("shell", "uiautomator dump /sdcard/flick.xml >/dev/null && cat /sdcard/flick.xml", check=False)
        start = dump.find("<hierarchy")
        end = dump.find("</hierarchy>")
        if 0 <= start < end:
            root = ET.fromstring(dump[start:end] + "</hierarchy>")
            nodes = {}
            for node in root.iter("node"):
                for key in ("text", "content-desc"):
                    value = node.get(key)
                    if value:
                        nodes[value] = node
            if all(label in nodes for label in labels):
                return nodes
        time.sleep(0.25)
    raise AssertionError(f"Expected {labels}, saw {list(nodes)} on {serial}")


def center(node):
    x, y, right, bottom = map(int, re.findall(r"-?\d+", node.get("bounds")))
    assert right > x and bottom > y and node.get("enabled") == "true", node.attrib
    return (x + right) // 2, (y + bottom) // 2


def tap(nodes, label):
    x, y = center(nodes[label])
    adb("shell", "input", "tap", str(x), str(y))


def exercise(variant, suffix):
    apk = Path(f"app/build/outputs/apk/{variant}/debug/app-{variant}-debug.apk")
    package = "dev.flick.ui" + suffix
    result = adb("install", "-r", apk)
    assert "Success" in result, result
    timing = adb("shell", "am", "start", "-W", "-S", "-n", f"{package}/{MAIN}",
                 "--ez", "failFirst", "true", "--el", "delayMs", "9000")
    assert "Status: ok" in timing, timing
    print(f"{variant}: {apk.stat().st_size} bytes\n{timing}", flush=True)
    home = screen("Count: 0", "Increment", "Item 1", "Item 2", "Reorder", "Details")
    assert center(home["Item 1"])[1] < center(home["Item 2"])[1]
    tap(home, "Increment")
    tap(screen("Count: 1", "Item 2"), "Item 2")
    adb("shell", "input", "text", "Bird")
    if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap(screen("Reorder"), "Reorder")
    rows = screen("Item 1", "Item 2", "Details")
    assert center(rows["Item 2"])[1] < center(rows["Item 1"])[1]
    edited = next(text for text in rows if "Bird" in text)
    assert center(rows[edited])[1] < center(rows["Item 1"])[1]
    tap(rows, "Details")
    tap(screen("Idle", "Count: 1", "Load", "Cancel", "Back"), "Load")
    tap(screen("Loading", "Cancel"), "Cancel")
    tap(screen("Cancelled", "Load"), "Load")
    tap(screen("Failed", "Load"), "Load")
    tap(screen("Loaded", "Back"), "Back")
    tap(screen("Count: 1", edited, "Details"), "Details")
    tap(screen("Idle", "Load"), "Load")
    screen("Loading")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    screen("Count: 1", edited, "Increment")
    adb("shell", "am", "force-stop", package)
    print(f"{variant}: edit, identity, navigation, cancellation, failure, retry passed", flush=True)


def exercise_all(emulator):
    for _ in range(240):
        if emulator.poll() is not None:
            raise RuntimeError("emulator exited during boot")
        if adb("shell", "getprop", "sys.boot_completed", check=False) == "1":
            break
        time.sleep(1)
    else:
        raise TimeoutError("Android boot timed out")
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
    adb("shell", "wm", "dismiss-keyguard")
    adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "0")
    adb("shell", "settings", "put", "system", "font_scale", "1.15")
    for variant, suffix in (("prototype", ".prototype"), ("generatedFake", ".fake"), ("nativeCore", "")):
        exercise(variant, suffix)


def run(abi, out, port):
    log = out / "emulator.log"
    with tempfile.TemporaryDirectory(dir=out) as home, log.open("w") as stream:
        env = dict(os.environ, ANDROID_AVD_HOME=home)
        subprocess.run(
            ["avdmanager", "create", "avd", "--name", "flick",
             "--package", f"system-images;android-35;google_apis;{abi}", "--device", "pixel_5"],
            env=env, input="no\n", text=True, check=True,
        )
        with subprocess.Popen(
            [SDK / "emulator/emulator", "-avd", "flick", "-port", str(port),
             "-gpu", "swiftshader", "-accel", "on", "-cores", "2", "-memory", "2048",
             "-no-window", "-no-snapshot", "-no-boot-anim", "-no-audio"],
            env=env, stdout=stream, stderr=subprocess.STDOUT,
        ) as emulator:
            try:
                exercise_all(emulator)
            except Exception:
                print(log.read_text(errors="replace")[-2000:], file=sys.stderr)
                print(adb("logcat", "-d", "-b", "crash", check=False)[-3000:], file=sys.stderr)
                raise
            finally:
                emulator.terminate()
                try:
                    emulator.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    emulator.kill()


if __name__ == "__main__":
    port = free_port()
    serial = f"emulator-{port}"
    run(sys.argv[1], Path(sys.argv[2]), port)
