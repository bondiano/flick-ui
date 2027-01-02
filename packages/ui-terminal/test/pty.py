"""Run the actual Flick program through a pseudo-terminal, using only stdlib."""
import contextlib
import fcntl
import os
import re
import select
import signal
import struct
import subprocess
import termios
import time

# The fixture uses single-width text. Check the addressed result rather than
# assuming that every change emits a complete line.
csi = re.compile(rb"\033\[([?0-9;]*)([a-zA-Z])")


class Screen:
    def __init__(self):
        self.pixels = {}
        self.x = self.y = 1

    def apply(self, output):
        while output:
            match = csi.match(output)
            if match:
                args, op = match.groups()
                if op == b"H":
                    self.y, self.x = map(int, args.split(b";"))
                elif op == b"J":
                    assert args == b"2"
                    self.pixels.clear()
                else:
                    assert op in (b"m", b"h", b"l"), match
                output = output[match.end():]
            else:
                text, separator, tail = output.partition(b"\033")
                assert text, output
                for char in text.decode():
                    self.pixels[self.y, self.x] = char
                    self.x += 1
                output = separator + tail

    def row(self, number):
        return "".join(self.pixels.get((number, x), " ") for x in range(1, 50)).rstrip()


def size(fd, columns, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


@contextlib.contextmanager
def run(*args):
    master, slave = os.openpty()
    try:
        size(slave, 40, 12)
        before = termios.tcgetattr(slave)
        with subprocess.Popen(["node", *args], stdin=slave, stdout=slave, stderr=slave) as child:
            try:
                def read(until, keys=b""):
                    if keys:
                        os.write(master, keys)
                    output = b""
                    deadline = time.monotonic() + 30
                    while until not in output:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0 or not select.select([master], [], [], remaining)[0]:
                            raise AssertionError((until, output, child.poll()))
                        output += os.read(master, 65536)
                    return output

                yield child, slave, read
                assert child.wait(timeout=10) == 0
                # BSD marks a canonical-mode transition PENDIN until the next
                # read. Probe the returned terminal and compare every field.
                os.set_blocking(slave, False)
                with contextlib.suppress(BlockingIOError):
                    assert os.read(slave, 1) == b"", "input left in the editor"
                assert termios.tcgetattr(slave) == before, "terminal attributes leaked"
            finally:
                if child.poll() is None:
                    child.kill()
    finally:
        os.close(master)
        os.close(slave)


demo = ("js/run.mjs", "dist", "Demo.start")
restored = b"\x1b[?25h\x1b[?1049l"
with run(*demo) as (child, slave, read):
    screen = Screen()
    initial = read(b"quit")
    assert b"\x1b[?25l" in initial
    assert not termios.tcgetattr(slave)[3] & termios.ICANON
    screen.apply(initial)
    assert [screen.row(i) for i in range(1, 8)] == [
        "Count 0", "> Add", "    Ada", "    Lin", "", "Focus -", "Ctrl+R reverse   Esc quit",
    ]
    # An unhandled key makes no write. Increment changes a single cell.
    patch = read(b"\x1b[1;7H1", b"x\r")
    assert patch == b"\x1b[1;7H1", patch
    screen.apply(patch)
    assert screen.row(1) == "Count 1"

    screen.apply(read(b"Lin", b"\t\t"))
    assert screen.row(4) == ">   Lin"
    assert screen.row(6) == "Focus Lin"
    screen.apply(read(b"\x1b[4;3H*", b"\r"))
    assert screen.row(4) == "> * Lin"
    screen.apply(read(b"\x1b[4;5HAda", b"\x12"))
    assert screen.row(3) == "> * Lin"
    assert screen.row(4) == "    Ada"
    assert screen.row(6) == "Focus Lin"

    screen.apply(read(b"\x1b[0m-  ", b"\t\t"))
    assert screen.row(6) == "Focus -"
    screen.apply(read(b"\x1b[5;4Hi", b"hi"))
    assert screen.row(5) == "> hi"
    screen.apply(read(b"Ada", b"\x1b[Z"))
    assert screen.row(4) == ">   Ada"

    size(slave, 35, 10)
    child.send_signal(signal.SIGWINCH)
    screen.apply(read(b"quit"))
    assert screen.row(6) == "Focus Ada 35x10"
    assert screen.row(5) == "  hi"
    assert read(restored, b"\x03").count(restored) == 1

with run(*demo) as (child, _, read):
    read(b"quit")
    child.send_signal(signal.SIGINT)
    assert read(restored).count(restored) == 1

with run(*demo) as (_, _, read):
    read(b"quit")
    assert read(restored, b"\x1b").count(restored) == 1

with run("test/failure.mjs") as (_, _, read):
    assert read(restored).count(restored) == 1

print("PTY passed: counter, keyed selection, editing, resize, Ctrl+C, SIGINT, Escape, failed attach")
