"""Strict scan parsing. Reject unsafe or ambiguous input before assigning dimensions."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime

STAGES = ("accepted", "sorted", "loaded", "delivered")

# IDs, names and service levels belong to a fictional carrier.
LANES = {
    "N01": ("Highgate", 18),
    "E02": ("Millbrook", 24),
    "C03": ("Port Union", 12),
    "W04": ("Westhaven", 30),
    "S05": ("Southbank", 36),
}

KEYS = {"event_id", "parcel_id", "lane", "stage", "occurred_at", "received_at"}
EVENT_ID = re.compile(r"EV-[A-Z0-9][A-Z0-9-]{2,31}")
PARCEL_ID = re.compile(r"PP-[0-9]{5,8}")
UTC_STAMP = re.compile(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
MAX_ROW_BYTES = 4096
MAX_ROWS = 25_000
MAX_BYTES = 8 * 1024 * 1024


class RowError(ValueError):
    """A stable code safe to persist in the quarantine ledger."""


@dataclass(frozen=True, slots=True)
class Scan:
    event: str
    parcel: str
    lane: str
    step: int
    happened: int
    received: int


def stamp(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, UTC).isoformat().replace("+00:00", "Z")


def parse_time(value: str) -> int:
    if not UTC_STAMP.fullmatch(value):
        raise RowError("bad_time")
    try:
        return int(datetime.fromisoformat(value).timestamp())
    except ValueError as exc:
        raise RowError("bad_time") from exc


def unique_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise RowError("duplicate_key")
        result[key] = value
    return result


def reject_constant(_: str) -> None:
    raise RowError("bad_json")


def parse(line: bytes) -> Scan:
    if len(line) > MAX_ROW_BYTES:
        raise RowError("oversize_row")
    try:
        data = json.loads(
            line.decode("utf-8"),
            object_pairs_hook=unique_keys,
            parse_constant=reject_constant,
        )
    except (json.JSONDecodeError, UnicodeDecodeError, RecursionError) as exc:
        raise RowError("bad_json") from exc
    if (
        not isinstance(data, dict)
        or data.keys() != KEYS
        or not all(isinstance(v, str) for v in data.values())
    ):
        raise RowError("bad_shape")
    if not EVENT_ID.fullmatch(data["event_id"]):
        raise RowError("bad_event_id")
    if not PARCEL_ID.fullmatch(data["parcel_id"]):
        raise RowError("bad_parcel_id")
    if data["lane"] not in LANES:
        raise RowError("bad_lane")
    if data["stage"] not in STAGES:
        raise RowError("bad_stage")
    happened, received = map(parse_time, [data["occurred_at"], data["received_at"]])
    if received < happened:
        raise RowError("negative_lag")
    return Scan(
        data["event_id"], data["parcel_id"], data["lane"],
        STAGES.index(data["stage"]) + 1, happened, received,
    )
