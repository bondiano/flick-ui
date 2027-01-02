#!/usr/bin/env python3
"""A local JSONL child. No Codex installation, network, shell or display."""
import fcntl
import json
import os
from pathlib import Path
import sys
import time

assert sys.argv[1:] == [
    "exec", "--json", "--ephemeral", "--sandbox", "read-only", "--cd", os.getcwd(), "-"
]
prompt = sys.stdin.read()
Path("child").write_text(str(os.getpid()))
Path("prompt").write_text(prompt)


def emit(message):
    print(json.dumps({"type": "item.completed",
                      "item": {"type": "agent_message", "text": message}}), flush=True)


if prompt == "silent":
    time.sleep(120)
elif prompt == "fork":
    leader = os.getpid()
    if os.fork():
        os._exit(0)
    while os.getppid() == leader:
        time.sleep(0.005)
    with open("descendant.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        emit("holding stdout")
        time.sleep(30)
elif prompt == "stderr":
    while True:
        os.write(2, b"x" * 32768)
elif prompt == "long":
    print("x" * 150000, flush=True)
elif prompt == "large":
    emit("a" * 65537)
elif prompt == "flood":
    for number in range(500):
        emit(str(number))
elif prompt == "fail":
    sys.exit(17)
else:
    print('{"type":"thread.started","thread_id":"fixture"}')
    emit("first")
    while not Path("continue").exists():
        time.sleep(0.005)
    emit("second\tline\nПривет")
