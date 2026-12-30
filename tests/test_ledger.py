from __future__ import annotations

import concurrent.futures
import itertools
import sqlite3
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path

from parcelproof.contract import LANES, MAX_BYTES, RowError, parse, parse_time, stamp
from parcelproof.ledger import Ledger, split_rows
from parcelproof.sample import encode, sample_batches, trip


def facts(db: sqlite3.Connection) -> tuple[list, list]:
    return (
        list(db.execute("SELECT * FROM facts ORDER BY parcel, step, happened, event, lane")),
        list(db.execute("SELECT * FROM journeys ORDER BY parcel")),
    )


class ContractTest(unittest.TestCase):
    def test_parser(self):
        row = trip(1)[0]
        a = parse(encode([row]))
        b = parse(encode([{**row, "received_at": row["occurred_at"]}]))
        self.assertEqual(replace(a, received=a.happened), b)

    def test_untrusted_inputs(self):
        row = trip(1)[0]
        cases = [
            (b"[]", "bad_shape"), (b"\xff", "bad_json"),
            (b'{"k":1,"k":2}', "duplicate_key"), (b"NaN", "bad_json"),
            (b"[" * 3000, "bad_json"), (b"." * 4097, "oversize_row"),
            (encode([{**row, "lane": []}]), "bad_shape"),
            (encode([{**row, "extra": "field"}]), "bad_shape"),
            (encode([{**row, "lane": "D11"}]), "bad_lane"),
            (encode([{**row, "stage": "picked"}]), "bad_stage"),
            (encode([{**row, "event_id": "=FORMULA()"}]), "bad_event_id"),
            (encode([{**row, "parcel_id": "PP-１２３４５"}]), "bad_parcel_id"),
            (encode([{**row, "occurred_at": "2026-02-29T09:00:00Z"}]), "bad_time"),
            (encode([{**row, "occurred_at": "2026-01-01T12:00:00+00:00"}]), "bad_time"),
            (encode([{**row, "received_at": "2025-06-01T00:00:00Z"}]), "negative_lag"),
        ]
        for raw, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(RowError, reason):
                parse(raw)

    def test_empty_and_excessive_batches_are_rejected(self):
        for payload in [b"\r\n", b" " * (MAX_BYTES + 1), b"{}\n" * 25_001]:
            with self.assertRaises(ValueError):
                split_rows(payload)


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.ledger = self.enterContext(Ledger())
        self.db = self.ledger.db

    def test_all_arrival_permutations_converge(self):
        sample = trip(3)
        self.ledger.ingest(encode(sample))
        for order in itertools.permutations(sample):
            with self.subTest(order=[r["stage"] for r in order]), Ledger() as other:
                for event in order:
                    other.ingest(encode([event]))
                self.assertEqual(other.totals(), self.ledger.totals())
                self.assertEqual(facts(other.db), facts(self.db))

    def test_crlf_and_trailing_newline_replays_change_no_rows(self):
        raw = encode(trip(3))
        original = self.ledger.ingest(raw)
        changes = self.db.total_changes
        for payload in (raw.replace(b"\n", b"\r\n"), raw[:-1], raw):
            r = self.ledger.ingest(payload)
            self.assertTrue(r.replay)
            self.assertEqual(r.batch_id, original.batch_id)
            self.assertEqual((r.rows, r.invalid, r.rebuilt), (0, 0, 0))
        self.assertEqual(changes, self.db.total_changes)

    def test_retries_preserve_earliest_receive_time(self):
        rows = trip(1)
        duplicate = {**rows[1], "received_at": rows[-1]["received_at"]}
        self.ledger.ingest(encode([*rows[:1], duplicate, *rows[2:]]))
        self.assertEqual(self.ledger.totals()["reordered"], 1)
        self.ledger.ingest(encode([rows[1]]))
        t = self.ledger.totals()
        self.assertEqual((t["reordered"], t["retries"], t["held"]), (0, 1, 0))

    def test_held_id_crosses_rebuild_boundary(self):
        a, b = trip(1), trip(2)
        b[0]["event_id"] = a[0]["event_id"]
        self.ledger.ingest(encode(a))
        self.assertEqual(self.ledger.totals()["delivered"], 1)
        result = self.ledger.ingest(encode(b))
        self.assertEqual(result.rebuilt, 2)
        self.assertEqual(self.ledger.totals()["held"], 2)
        result = self.ledger.ingest(encode([a[1]]))
        self.assertEqual(result.rebuilt, 1)
        self.assertEqual(self.ledger.totals()["held"], 2)
        with Ledger() as full:
            full.ingest(encode([*a, *b, a[1]]))
            self.assertEqual(facts(full.db), facts(self.db))

    def test_sla_boundary_and_prefix(self):
        rows = trip(1)
        self.ledger.ingest(encode(rows[:2]))
        t = self.ledger.totals()
        self.assertEqual((t["held"], t["delivered"], t["parcels"]), (0, 0, 1))
        for extra, expected in [(0, 1), (1, 0)]:
            seconds = LANES[rows[0]["lane"]][1] * 3600
            when = stamp(parse_time(rows[0]["occurred_at"]) + seconds + extra)
            rows[-1].update(occurred_at=when, received_at=when)
            with Ledger() as db:
                db.ingest(encode(rows))
                self.assertEqual(db.totals()["punctual"], expected)

    def test_invalid_rows_leave_only_a_code_and_do_not_poison_an_id(self):
        rows = trip(1)
        bad = {**rows[1], "lane": "invalid"}
        result = self.ledger.ingest(encode([bad, *rows]))
        self.assertEqual(result.invalid, 1)
        reject = self.db.execute("SELECT line, reason FROM rejects").fetchone()
        self.assertEqual(tuple(reject), (1, "bad_lane"))
        self.assertEqual(self.ledger.totals()["delivered"], 1)

    def test_failed_rebuild_rolls_back_every_layer(self):
        self.ledger.ingest(encode(trip(1)))
        before, old = self.ledger.totals(), facts(self.db)
        self.db.execute(
            """CREATE TEMP TRIGGER fail BEFORE INSERT ON journeys
               BEGIN SELECT RAISE(ABORT, 'forced failure'); END"""
        )
        second = encode([trip(1)[1], *trip(2)])
        with self.assertRaisesRegex(sqlite3.IntegrityError, "forced"):
            self.ledger.ingest(second)
        self.assertEqual(self.ledger.totals(), before)
        self.assertEqual(facts(self.db), old)
        self.db.execute("DROP TRIGGER fail")
        self.assertFalse(self.ledger.ingest(second).replay)

    def test_sample_reconciles_every_scan(self):
        batches = sample_batches()
        expected = [
            (1119, 946, 116, 301, 217, 189, 32, 288),
            (1125, 970, 98, 301, 223, 195, 26, 6),
            (1126, 962, 107, 302, 221, 193, 28, 2),
            (1126, 962, 107, 302, 221, 193, 28, 0),
        ]
        for batch, values in zip((*batches, batches[-1]), expected, strict=True):
            result = self.ledger.ingest(batch)
            t = self.ledger.totals()
            self.assertEqual(
                (t["raw"], t["trusted"], t["quarantined"], t["naive"], t["delivered"],
                 t["punctual"], t["held"], result.rebuilt), values
            )
            self.assertEqual(t["raw"], t["trusted"] + t["retries"] + t["quarantined"])
            self.assertEqual(t["retries"], 57)
        codes = dict(self.db.execute("SELECT issue, COUNT(*) FROM journeys GROUP BY issue"))
        self.assertEqual(codes, {
            None: 260, "missing_step": 7, "no_origin": 7, "lane_change": 5,
            "clock_order": 4, "stage_collision": 3, "id_conflict": 2,
        })


class FileTest(unittest.TestCase):
    def test_unknown_database_is_left_alone(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "unrelated.db"
            with sqlite3.connect(path) as db:
                db.execute("CREATE TABLE something (id INTEGER)")
            db.close()
            before = path.read_bytes()
            with self.assertRaisesRegex(ValueError, "Parcel Proof"):
                Ledger(path)
            self.assertEqual(before, path.read_bytes())

    def test_two_writers_same_batch(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "dataset.db"
            sync = threading.Barrier(2, timeout=8)

            def worker():
                with Ledger(path) as db:
                    sync.wait()
                    return db.ingest(encode(trip(8))).replay

            with concurrent.futures.ThreadPoolExecutor(2) as executor:
                jobs = [executor.submit(worker) for _ in range(2)]
                self.assertEqual(sorted(j.result() for j in jobs), [False, True])
            with Ledger(path) as reopened:
                self.assertEqual(reopened.totals()["raw"], 4)
