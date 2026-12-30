"""Deterministic fictional scans. No external datasets or random state."""
from __future__ import annotations

import json
from collections.abc import Iterable
from datetime import UTC, datetime

from .contract import LANES, STAGES, parse_time, stamp

START = int(datetime(2026, 6, 16, 6, 0, tzinfo=UTC).timestamp())
LATE = {17, 31, 39, 62, 78, 96}
BATCHES = ("01-manifest.jsonl", "02-late.jsonl", "03-conflict.jsonl")


def encode(rows: Iterable[dict]) -> bytes:
    return "".join(
        json.dumps(row, separators=(",", ":"), sort_keys=True) + "\n" for row in rows
    ).encode("utf-8")


def trip(i: int) -> list[dict]:
    """Four scans for one parcel on a deterministic lane and SLA."""
    lane = tuple(LANES)[(i * 11 + i // 8) % len(LANES)]
    start = START + (i * 379 % 86_400)
    # Most scans arrive under SLA, with a small but measurable slow tail.
    basis = 102 + (i % 17) if i % 9 == 0 else 40 + (i * 137 % 59)
    total = LANES[lane][1] * 36 * basis
    parcel = 43_000 + i
    scans = []
    for step, fraction in enumerate([0, 12, 33, 100], 1):
        when = start + total * fraction // 100
        lag = 12 + (i * 97 + step * 17) % 153
        scans.append(
            {
                "parcel_id": f"PP-{parcel:05d}",
                "event_id": f"EV-{parcel:05d}-{step}",
                "lane": lane,
                "stage": STAGES[step - 1],
                "occurred_at": stamp(when),
                "received_at": stamp(when + lag),
            }
        )
    return scans


def sample_batches(count: int = 288) -> tuple[bytes, bytes, bytes]:
    """A base manifest, six delayed sort scans and one reused delivery ID."""
    if not 120 <= count <= 5_000:
        raise ValueError("Choose between 120 and 5,000 parcels")
    base: list[dict] = []
    late: list[dict] = []
    for i in range(1, count + 1):
        records = trip(i)
        if i in LATE:
            delayed = records.pop(1)
            delayed["received_at"] = stamp(START + 72 * 3600 + i)
            late.append(delayed)
        elif i % 41 == 0:
            records.pop(0)  # orphaned chain
        elif i % 37 == 0:
            records.pop(2)  # permanent gap
        elif i % 53 == 0:
            records[-1]["lane"] = "S05" if records[0]["lane"] != "S05" else "E02"
        elif i % 61 == 0:
            records[1]["occurred_at"] = records[0]["occurred_at"]
        elif i % 73 == 0:
            records.append({**records[-1], "event_id": f"EV-EXTRA-{i}"})
        elif i % 7 == 0:
            records = records[: (i % 3) + 1]  # valid in-progress prefix
        elif i % 13 == 0:
            records[1]["received_at"] = records[-1]["received_at"]
        base.extend(records)
        if i % 5 == 0:
            retry = records[-1].copy()
            retry["received_at"] = stamp(parse_time(retry["received_at"]) + 60)
            base.append(retry)

    base.sort(key=lambda row: (row["received_at"], row["event_id"]))
    invalid = [
        {**trip(1)[0], "stage": "unknown"},
        {**trip(2)[1], "lane": "Z00"},
        {**trip(3)[2], "received_at": stamp(START)},
        {**trip(4)[3], "event_id": "bad"},
    ]
    conflict = {
        **trip(11)[3],
        "event_id": trip(3)[3]["event_id"],
        "received_at": stamp(START + 73 * 3600),
    }
    return encode(base + invalid) + b"{truncated\n", encode(late), encode([conflict])
