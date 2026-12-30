# Parcel Proof

**302 delivery scans. 221 verified deliveries. Where did the other 81 go?**

Parcel Proof is a local data quality pipeline and interactive audit desk for a fictional carrier. It tracks each delivery count back to individual scans, removes repeated transmissions, holds contradictory histories and restores delayed journeys when the missing evidence arrives.

[**Open the interactive demo ↗**](https://epicsheep55.github.io/parcel-proof/) · [Offline demo](docs/index.html) · [SQL transformations](parcelproof/sql) · [Data contract](docs/scan.schema.json) · [Design notes](docs/architecture.md)

![Parcel Proof shows verified deliveries, held parcels, a lane diagram and the scan history across four imports](docs/preview.png)

## Try it in a minute

Open the live demo or download the raw [single-file report](docs/index.html) and open it in a browser. The synthetic dataset, map and interactive controls are embedded. No account, API key or package install is required.

1. Choose **Intake**, then **Late scans**. Six missing sort events bring the verified count from 217 to 223. Click the note beneath the selector to inspect a repaired journey.
2. Choose **Collision**. A reused event ID places two previously complete parcels on hold. Open `PP-43003` and follow its link to `PP-43011`.
3. Choose **Replay**. The second import of the collision batch adds zero rows and rebuilds zero parcels. Check the import ledger to see the batch identity.
4. Select **Westhaven** on the schematic. Review its held parcels, search by scan ID and export the filtered register as CSV. Lane filters follow the earliest available stage, even when a later scan reports a different lane.

The controls switch between recorded outputs of real SQLite transactions. Run the command-line workflow below to process other data.

## What the fixture proves

| Import | Rows added | Parcels rebuilt | On hold | Verified deliveries |
| --- | ---: | ---: | ---: | ---: |
| Manifest | 1,119 | 288 | 32 | 217 |
| Delayed scans | 6 | 6 | 26 | 223 |
| ID collision | 1 | 2 | 28 | 221 |
| Exact replay | 0 | 0 | 28 | 221 |

The final 302 raw delivery attempts contain **49 retries** and **32 distinct delivery records on held journeys**. This leaves 221 verified deliveries. Of these, 193 met their lane deadline. The on-time rate is **87.3%**.

Every source row has a disposition. The 1,126 input rows reconcile to 962 trusted events, 57 repeated receipts and 107 quarantined rows. These are reproducible fixture results from the [synthetic generator](parcelproof/sample.py).

## Run locally

Use Python 3.12+ with SQLite 3.37+ from the repository root. All runtime dependencies are in the standard library.

```sh
python -m parcelproof demo
```

Open [http://127.0.0.1:8315](http://127.0.0.1:8315). This serves the read-only demo on loopback. Use `--port` to choose another port. Stop with Ctrl+C. The [web entry point](web/index.html) also works directly from a local checkout.

### Reproduce every transaction

Choose an unused output directory. The commands work in PowerShell and common Unix shells.

```sh
python -m parcelproof sample out
python -m parcelproof ingest --db out/parcels.db out/01-manifest.jsonl
python -m parcelproof ingest --db out/parcels.db out/02-late.jsonl
python -m parcelproof ingest --db out/parcels.db out/03-conflict.jsonl
python -m parcelproof ingest --db out/parcels.db out/03-conflict.jsonl
python -m parcelproof summary --db out/parcels.db
python -m parcelproof verify --db out/parcels.db
python -m parcelproof report --db out/parcels.db --out out/audit.html
python -m parcelproof export --db out/parcels.db --kind rejects --out out/rejects.csv
```

The repeated fourth import is intentional. The final `verify` should return `"verified": true` with 1,126 rows, 288 parcels and 221 delivered. Open `out/audit.html` to explore this database snapshot. Choose `journeys`, `facts`, `rejects` or `totals` for a complete CSV export. All four analysis commands open the existing database read-only. Reports and exports refuse to overwrite an existing file.

For a larger run, use `python -m parcelproof sample out-large --count 5000` and a separate database. The deterministic larger fixture ends at 19,524 incoming rows and 3,869 verified deliveries after all three batches.

### Import a different manifest

Use one object per UTF-8 JSONL line. For example, the following record starts a valid in-transit journey.

```json
{"event_id":"EV-73011-1","parcel_id":"PP-73011","lane":"N01","stage":"accepted","occurred_at":"2026-06-16T08:00:00Z","received_at":"2026-06-16T08:00:20Z"}
```

Save it in `incoming.jsonl`, then run `python -m parcelproof ingest --db example.db incoming.jsonl`. The [schema](docs/scan.schema.json) and [operating boundaries](docs/architecture.md#storage-and-operating-boundaries) cover validation, batch limits and the privacy of exported reports.

## Engineering decisions

- **Two identities.** Normalized file digests guard against replay. A business payload excludes its receipt time, so retransmission cannot create a second delivery.
- **Incremental SQL.** An indexed lookup finds every parcel touched by incoming IDs, including an earlier owner of a reused ID. Window functions identify conflicting variants and reordered receipts. Only the affected journeys are rematerialized.
- **Atomic accounting.** One transaction covers intake, classification, derived rows and balance checks. A failed transformation leaves the previous report available.
- **Two consistency checks.** The `verify` command rebuilds all materialized rows in memory using the same SQL over the stored receipts. The browser independently derives lane, issue, transit time and SLA result from the exported facts, then compares the counts with SQL totals. It relies on the snapshot’s receipt multiplicities, rejection counts and lane definitions. These checks detect inconsistent results but cannot establish whether the original inputs were accurate.

The [worked example](docs/architecture.md#worked-example) explains a subtle case where a conflict survives even after only one of its parcels is rebuilt. The model deliberately covers one delivery path per parcel. It has no correction or retraction workflow.

## Tests and reproducibility

```sh
python -m unittest discover -v
node --test tests/web.test.cjs
```

The optional web-model tests use Node.js 20+ with its built-in test runner. The Python suite exercises all 24 arrival permutations, randomized batch splits, two concurrent importers, a forced rollback, deliberately corrupted state, rejection safety and byte-for-byte demo regeneration.

After changing the fixtures or frontend, run `python -m parcelproof build-demo` to refresh `web/scenarios.js` and `docs/index.html`. The generated artifacts are checked in so the demo works offline immediately.

## Provenance

This is an AI-assisted engineering portfolio project. The code, fictional locations, synthetic records and original schematic were developed for this demonstration. All figures describe the included fixtures. No production shipment or customer data is included.
