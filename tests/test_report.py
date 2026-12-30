from __future__ import annotations

import csv
import io
import json
import random
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from parcelproof.__main__ import parser, run
from parcelproof.ledger import Ledger
from parcelproof.report import ASSETS, data_script, export_csv, offline_html, payload, snapshot
from parcelproof.sample import BATCHES, encode, sample_batches, trip
from parcelproof.verify import verify


class VerificationTest(unittest.TestCase):
    def test_randomly_partitioned_ingest_matches_full_rebuild(self):
        rows = b"".join(sample_batches(120)).splitlines()
        with Ledger() as complete:
            complete.ingest(b"\n".join(rows))
            expected = snapshot(complete)
        for seed in range(4):
            random.Random(seed).shuffle(rows)
            with Ledger() as incremental:
                for offset in range(0, len(rows), 37):
                    incremental.ingest(b"\n".join(rows[offset:offset + 37]))
                self.assertTrue(verify(incremental)["verified"])
                actual = snapshot(incremental)
                self.assertEqual(actual["cases"], expected["cases"])
                self.assertEqual(actual["totals"], expected["totals"])
                self.assertEqual(
                    sorted(r[-1] for r in expected["invalid"]),
                    sorted(r[-1] for r in actual["invalid"]),
                )

    def test_verifier_detects_divergent_facts(self):
        with Ledger() as ledger:
            ledger.ingest(encode(trip(1)))
            ledger.db.execute("UPDATE facts SET copies = 2")
            with self.assertRaisesRegex(ValueError, "facts"):
                verify(ledger)

    def test_verifier_detects_corrupt_source_accounting(self):
        with Ledger() as ledger:
            ledger.ingest(b"bad")
            ledger.db.execute("UPDATE rejects SET line = 2")
            with self.assertRaisesRegex(ValueError, "accounting"):
                verify(ledger)


class ReportTest(unittest.TestCase):
    def test_demo_is_regenerated_from_source(self):
        generated = data_script(payload())
        self.assertEqual((ASSETS / "scenarios.js").read_text("utf-8"), generated)
        self.assertEqual(generated, data_script(payload()))
        self.assertEqual((ASSETS.parent / "docs/index.html").read_text("utf-8"), offline_html())

    def test_offline_report_is_standalone(self):
        with Ledger() as ledger:
            ledger.ingest(encode(trip(31)) + b"</script><script>untrusted()</script>\n")
            report = offline_html(ledger)
            self.assertNotIn("<script src", report)
            self.assertNotIn('<link rel="stylesheet"', report)
            self.assertNotIn("untrusted()", report)
            self.assertIn("PP-43031", report)
            self.assertIn('"synthetic":false', report)
            self.assertNotIn('"id":"PP-43003"', report)
            self.assertEqual(report.count("<script>"), report.count("</script>"))
            self.assertEqual(report, offline_html(ledger))

    def test_replay_delta_is_empty(self):
        demo = payload()
        self.assertEqual([len(run["changes"]) for run in demo["runs"]], [288, 6, 2, 0])
        self.assertEqual(demo["runs"][2]["totals"], demo["runs"][3]["totals"])
        self.assertTrue(demo["runs"][3]["ingest"]["replay"])

    def test_exports_are_typed_and_malformed_values_do_not_leak(self):
        with Ledger() as ledger:
            rows = trip(1)
            bad = {**rows[0], "event_id": "=unexpected()"}
            ledger.ingest(encode([*rows, bad]))
            for kind, count in [("facts", 4), ("journeys", 1), ("rejects", 1), ("totals", 1)]:
                target = io.StringIO()
                export_csv(ledger, kind, target)
                self.assertNotIn("unexpected", target.getvalue())
                data = list(csv.DictReader(io.StringIO(target.getvalue())))
                self.assertEqual(len(data), count)
                if kind == "journeys":
                    self.assertEqual(data[0]["stage"], "delivered")
                    self.assertEqual(data[0]["finished"], rows[-1]["occurred_at"])
                    self.assertEqual(data[0]["on_time"], "1")

    def test_zero_denominator_and_only_rejects(self):
        with Ledger() as ledger:
            self.assertEqual(snapshot(ledger)["cases"], {})
            ledger.ingest(b"bad\nbad again")
            self.assertEqual(ledger.totals()["quarantined"], 2)
            self.assertEqual(ledger.totals()["delivered"], 0)
            self.assertEqual(len(snapshot(ledger)["invalid"]), 2)

    def test_cli_workflow_and_non_overwriting_exports(self):
        def call(*parts) -> str:
            with redirect_stdout(io.StringIO()) as stdout:
                run(parser().parse_args(list(map(str, parts))))
                return stdout.getvalue()

        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            db, source = directory / "trips.db", directory / "batches"
            with self.assertRaises(ValueError):
                call("summary", "--db", db)
            self.assertFalse(db.exists())
            call("sample", source)
            inputs = [source / filename for filename in BATCHES]
            logs = call("ingest", "--db", db, *inputs, inputs[-1]).splitlines()
            self.assertTrue(json.loads(logs[-1])["import"]["replay"])
            self.assertEqual(json.loads(call("summary", "--db", db))["delivered"], 221)
            self.assertTrue(json.loads(call("verify", "--db", db))["verified"])
            for kind, name in [("export", "trips.csv"), ("report", "audit.html")]:
                path = directory / name
                call(kind, "--db", db, "--out", path)
                before = path.read_bytes()
                self.assertGreater(len(before), 1024)
                with self.assertRaises(FileExistsError):
                    call(kind, "--db", db, "--out", path)
                self.assertEqual(path.read_bytes(), before)
