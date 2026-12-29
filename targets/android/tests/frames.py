"""Check JNI results against independently enumerated states, including rejected tokens."""
import json
import sys

with open(sys.argv[1], encoding="utf-8") as reports:
    frames = [json.loads(line) for line in reports]
one = {"id": 1, "title": "One"}
two = {"id": 2, "title": "Two"}
edited = {"id": 2, "title": "Tea:\x00🍵:Привет"}
expected = [
    (0, 0, "Idle"), (1, 0, "Idle"), (2, 0, "Idle"), (3, 0, "Idle"), (4, 0, "Idle"),
    (5, 5, "Loading"), (6, 6, "Loading"), (6, 6, "Loading"), (7, 0, "Cancelled"),
    (7, 0, "Cancelled"), (8, 8, "Loading"), (9, 0, "Failed"), (10, 10, "Loading"),
    (11, 0, "Loaded"), (12, 0, "Idle"),
]
assert len(frames) == len(expected), len(frames)
for index, (revision, request, status) in enumerate(expected):
    rows = [one, two] if index < 2 else ([one, edited] if index == 2 else [edited, one])
    desired = dict(version=1, revision=revision, request=request, status=status, items=rows,
                   count=int(index > 0), detail=4 <= index < 14)
    assert frames[index] == desired, (index, frames[index], desired)
print(f"Android JNI: all {len(frames)} copied UTF-8 frames match the Flick contract")
