# How a delivery becomes a number

A scan is a device observation. A delivery is a conclusion about an entire sequence of observations. The two have different identities and different failure modes.

## The grain of each table

| Table | One row per | Why it exists |
| --- | --- | --- |
| `batches` | normalized file digest | Detect exact batch replays under a write lock. |
| `scans` | contract-valid source line | Preserve retry receipts and original event time. |
| `rejects` | invalid source line | Identify a failing file and line without retaining arbitrary payloads. |
| `lanes` | service lane | Keep each contractual transit allowance in one place. |
| `facts` | distinct business payload | Count copies, retain earliest receipt, identify collisions and reordered arrivals. |
| `journeys` | parcel, including held parcels | Evaluate the complete available path before contributing to the delivery KPI. |
| `totals` | whole snapshot, as a view | Reconcile source lines and calculate delivery and service-level counts. |

All relations use SQLite `STRICT` tables where applicable. Foreign keys are enabled for each connection. The database has its own application ID and schema version. A different application or unsupported schema causes an error.

## Input rules

Each UTF-8 JSONL line must contain one object satisfying [scan.schema.json](scan.schema.json). The [Python parser](../parcelproof/contract.py) is authoritative and additionally enforces the following rules.

- Exactly six string fields, with no repeated keys or nonstandard numeric constants.
- An event and receipt time in years 2000–2099, real calendar dates, whole seconds and literal UTC `Z`. A receipt cannot predate the event.
- A maximum of 4,096 bytes per record. Overlong rows are rejected individually within a valid batch.
- A maximum of 25,000 lines and 8 MiB per batch. Oversized batches and empty files fail before insertion.

A malformed line contributes only its batch identifier, line number and reason. It cannot assign an event to a parcel or taint a valid event ID. For this reason, a missing terminal delivery scan can leave a valid in-transit prefix. Operationally, rejected records still need a separate source-level investigation.

The digest is SHA-256 over the file after normalizing CRLF to LF and removing one optional terminal LF. Other changes such as JSON field order or whitespace create a new batch. The event model still recognizes equivalent payloads as retries.

## Conflict and retry semantics

The business key contains `event_id`, `parcel_id`, `lane`, `stage` and `occurred_at`. A change to `received_at` alone indicates another receipt. Grouping by the five fields yields a copy count and an earliest receipt. Receipt order cannot change the canonical business payload.

An ID that names more than one business payload is ambiguous. All affected parcels go on hold. Picking whichever variant arrived first would make verified counts depend on batch ordering. Neither a later copy nor a replay resolves a collision.

A scan is flagged as out of order if a strictly earlier receipt for that parcel had a higher stage. The `GROUPS` frame in [facts.sql](../parcelproof/sql/facts.sql) treats simultaneous receipts as peers. Legitimate late arrivals can complete a journey even when the carrier receives the missing stage after delivery.

### Why the incremental rebuild is sufficient

1. A batch can change the variant set only for its incoming valid event IDs.
2. Find every parcel ever associated with any of those IDs, including previously accepted parcels. Materialize this set as a connection-local temporary table.
3. Replace facts for all those parcels using their entire receipt history. An existing variant outside the affected set still matters. The `cross_boundary` lookup finds it by indexed event ID.
4. Re-evaluate complete paths for affected parcels. Untouched parcels retain their previous rows.
5. Confirm the global accounting identities before committing. Readers see either the previous snapshot or the complete new one.

This works because receipts are append-only. Supporting retractions would require tracking both old and new affected IDs. Each global integrity check still reads the current aggregate tables. Incremental updates reduce the transformation work, and the design makes no constant-time latency claim.

### Worked example

`EV-43003-4` first carries a Westhaven delivery for `PP-43003`. The third fixture later assigns the same ID to `PP-43011` on Port Union. The second parcel already has its own delivered scan. Both lose eligibility at once. The count of raw delivery attempts rises by one while verified deliveries fall by two.

A later retry of the acceptance scan on `PP-43003` would rebuild only that parcel. Its original collision with `PP-43011` remains visible through the facts outside the rebuild set. The boundary case has a dedicated regression test.

## Journey policy

Every path follows `accepted → sorted → loaded → delivered` on one lane. A valid prefix of one to three steps is in transit. [journeys.sql](../parcelproof/sql/journeys.sql) orders stages by business sequence and chooses one primary issue in this priority order.

| Code | Meaning |
| --- | --- |
| `id_conflict` | At least one event ID describes multiple business payloads. |
| `lane_change` | More than one lane was recorded. |
| `stage_collision` | More than one distinct event claims the same stage. |
| `no_origin` | Acceptance is absent. |
| `missing_step` | A later stage exists with an intermediate gap. |
| `clock_order` | Consecutive event times fail strict chronological order. |

The UI groups each journey by the lane of its earliest available stage. Ties use event time, event ID and lane. In the collision snapshot, three held W04 parcels have four S05 delivery receipts because one delivery scan was retried. All four receipts appear under W04 in the count chart. The timeline shows the actual lane of each scan. A held journey contributes no transit duration or SLA outcome.

Lane allowances are 18 hours for Highgate, 24 for Millbrook, 12 for Port Union, 30 for Westhaven and 36 for Southbank. The upper boundary is inclusive. Out-of-order receipt lag does not extend the allowance. The on-time denominator includes only complete verified deliveries. Open parcels and quarantined chains never enter it. If that denominator is zero, the desk displays a dash.

## Balances and independent checks

The dashboard keeps units separate. In the collision fixture the following balances hold.

- 1,126 incoming **rows** = 962 trusted scans + 57 suppressed retries + 107 quarantined rows.
- 107 quarantined **rows** = 102 distinct scans on held parcels + 5 invalid lines.
- 302 delivery **attempts** − 49 delivery retries − 32 delivery facts on held parcels = 221 verified deliveries.
- 288 **parcels** = 221 verified deliveries + 39 in transit + 28 held.
- 193 verified deliveries met their allowance, so the on-time rate is 193 / 221 = 87.3% rounded to one decimal place.

Quarantine and retry counts are disjoint. A retry of a held event counts once as a retry. The unique underlying event counts once under quarantine. A given parcel can appear in several operational filters, such as “Retries” and “Out of order”.

`verify` checks SQLite integrity, foreign keys and the complete sequence of source line numbers. It copies the normalized input into a fresh in-memory database, compares a full SQL rebuild to each incremental fact and journey, then compares totals. This catches materialization drift. Shared SQL logic still needs external expectations. Tests cover known fixtures, permutations of all four scan stages, randomized batch partitioning, two concurrent writers, a forced rollback and deliberate data corruption. A separate JavaScript calculation checks the displayed counts against SQL totals.

## Storage and operating boundaries

- Use a trusted local SQLite file and synthetic or authorized event data. The CLI rejects unknown schema IDs. It is not a sandbox for hostile database files.
- `summary`, `verify`, `report` and `export` open existing databases with SQLite `mode=ro` and enable `query_only`. Only an ingest operation can initialize a new on-disk ledger.
- Browser checks recalculate classification, flags, time and service outcomes from the normalized facts and compare them against exported journey fields. The browser relies on the exported lane allowances, copy counts, first receipts and number of rejected lines. Original input files remain outside the report.
- A file commits in one transaction. When several files are passed to a command, earlier successful imports remain committed if a later file fails.
- Use `verify` on a machine with memory available for a second copy of the normalized dataset.
- An interactive report supports 5,000 parcels and 25,000 distinct event facts. It displays up to 1,000 rejected source lines. The CLI exports the entire selected table.
- HTML reports contain validated IDs and timestamps for every included row regardless of the visible filter. Treat the artifact as a data export. The browser CSV includes every row in the filtered register, even records on other pages.
- The static lab stores four real database snapshots as an initial manifest and three deltas. Selecting a step is read-only. Use the CLI to ingest your own batches.
- The model has one path per parcel and one fixed lane per journey. Split shipments, returns, corrected IDs, retractions and business calendars would require additional contracts.
