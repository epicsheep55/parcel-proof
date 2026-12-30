"""Optional whole-ledger proof. Recompute every journey in a fresh in-memory database."""
from __future__ import annotations

from itertools import zip_longest

from .ledger import Ledger, run_sql

# Exactly one receipt or one rejection must account for each source line.
LINE_ERRORS = """
WITH detail AS (
    SELECT digest, line, 0 AS rejected FROM scans
    UNION ALL
    SELECT digest, line, 1 AS rejected FROM rejects
)
SELECT b.digest
FROM batches AS b
LEFT JOIN detail AS d ON b.digest = d.digest
GROUP BY b.digest
HAVING MIN(d.line) <> 1 OR MAX(d.line) <> b.row_count
    OR COUNT(DISTINCT d.line) <> b.row_count OR COUNT(d.line) <> b.row_count
    OR SUM(d.rejected) <> b.rejected
LIMIT 1
"""


def verify(ledger: Ledger) -> dict[str, int | bool]:
    """Detect incremental drift, not errors common to both uses of the same SQL."""
    with ledger.snapshot() as source, Ledger() as fresh:
        if source.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise ValueError("SQLite integrity check failed")
        if source.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise ValueError("Dangling foreign key")
        if source.execute(LINE_ERRORS).fetchone() is not None:
            raise ValueError("Receipt accounting failed")

        rebuilt = fresh.db
        rebuilt.execute("BEGIN IMMEDIATE")
        for table, n in (("batches", 3), ("scans", 8), ("rejects", 3)):
            placeholders = ",".join(["?"] * n)
            rebuilt.executemany(
                f"INSERT INTO {table} VALUES ({placeholders})",
                source.execute(f"SELECT * FROM {table}"),
            )
        rebuilt.execute("INSERT INTO affected SELECT DISTINCT parcel FROM scans")
        run_sql(rebuilt, "facts.sql")
        run_sql(rebuilt, "journeys.sql")
        rebuilt.execute("COMMIT")

        for table, order in (
            ("lanes", "lane"),
            ("facts", "parcel, step, happened, event, lane"),
            ("journeys", "parcel"),
        ):
            query = f"SELECT * FROM {table} ORDER BY {order}"
            streams = source.execute(query), rebuilt.execute(query)
            if any(a != b for a, b in zip_longest(*streams)):
                raise ValueError(f"Full rebuild disagrees with {table}")
        totals = ledger.totals()
        if totals != fresh.totals():
            raise ValueError("Full rebuild disagrees with totals")
        return {
            "verified": True, "raw": totals["raw"],
            "parcels": totals["parcels"], "delivered": totals["delivered"],
        }
