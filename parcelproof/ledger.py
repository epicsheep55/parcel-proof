"""Transactional ingestion and incremental rematerialization."""
from __future__ import annotations

import hashlib
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

from .contract import LANES, MAX_BYTES, MAX_ROWS, RowError, Scan, parse

APP_ID = 0x50525046
VERSION = 1
SQL = Path(__file__).parent / "sql"


@dataclass(frozen=True, slots=True)
class Ingest:
    batch_id: str
    rows: int
    invalid: int
    rebuilt: int
    replay: bool


def run_sql(db: sqlite3.Connection, name: str) -> None:
    """Execute bundled SQL inside the caller's transaction, without implicit commits."""
    statement = ""
    for line in (SQL / name).read_text("utf-8").splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            db.execute(statement)
            statement = ""
    if statement.strip():
        raise RuntimeError(f"Incomplete SQL in {name}")


def read_batch(path: Path) -> bytes:
    with path.open("rb") as source:
        return source.read(MAX_BYTES + 1)


def split_rows(raw: bytes) -> tuple[str, list[bytes]]:
    if len(raw) > MAX_BYTES:
        raise ValueError("Batch exceeds 8 MiB")
    # Normalized record terminators make cross-platform file replays a no-op.
    body = raw.replace(b"\r\n", b"\n").removesuffix(b"\n")
    if not body.strip():
        raise ValueError("Batch has no records")
    if body.count(b"\n") >= MAX_ROWS:
        raise ValueError("Batch exceeds 25,000 records")
    return hashlib.sha256(body).hexdigest(), body.split(b"\n")


class Ledger:
    """A single connection. Use one instance per thread, closed via a with block."""

    def __init__(self, path: Path | str = ":memory:", *, read_only: bool = False):
        # URI encoding keeps spaces, '#' and '?' in paths separate from SQLite options.
        source = Path(path).absolute().as_uri() + "?mode=ro" if read_only else path
        self.db = sqlite3.connect(source, uri=read_only, isolation_level=None, timeout=10)
        self.read_only = read_only
        self.db.row_factory = sqlite3.Row
        try:
            self.db.execute("PRAGMA foreign_keys = ON")
            self.db.execute("PRAGMA trusted_schema = OFF")
            if read_only:
                self.db.execute("PRAGMA query_only = ON")
            # BEGIN IMMEDIATE can allocate a page. Distinguish a brand new
            # store from an unrelated database whose tables were dropped.
            can_initialize = not read_only and self.db.execute(
                "PRAGMA page_count"
            ).fetchone()[0] == 0
            with self._transaction(write=not read_only):
                app = self.db.execute("PRAGMA application_id").fetchone()[0]
                version = self.db.execute("PRAGMA user_version").fetchone()[0]
                if can_initialize and app == version == 0 and not self.db.execute(
                    "SELECT 1 FROM sqlite_schema LIMIT 1"
                ).fetchone():
                    run_sql(self.db, "schema.sql")
                    self.db.executemany(
                        "INSERT INTO lanes VALUES (?, ?, ?)",
                        [(code, *lane) for code, lane in LANES.items()],
                    )
                    self.db.execute(f"PRAGMA application_id = {APP_ID}")
                    self.db.execute(f"PRAGMA user_version = {VERSION}")
                elif (app, version) != (APP_ID, VERSION):
                    raise ValueError("Expected a Parcel Proof v1 database")
            if not read_only:
                self.db.execute("CREATE TEMP TABLE affected (parcel TEXT PRIMARY KEY) STRICT")
        except BaseException:
            self.db.close()
            raise

    def __enter__(self) -> Ledger:
        return self

    def __exit__(self, *_: object) -> None:
        self.db.close()

    @contextmanager
    def _transaction(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        self.db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        try:
            yield self.db
            self.db.execute("COMMIT")
        except BaseException:
            if self.db.in_transaction:
                self.db.execute("ROLLBACK")
            raise

    @contextmanager
    def snapshot(self) -> Iterator[sqlite3.Connection]:
        """Read a consistent set of report rows, even during a concurrent import."""
        with self._transaction(write=False) as db:
            yield db

    def ingest(self, raw: bytes) -> Ingest:
        if self.read_only:
            raise ValueError("Cannot ingest into a read-only ledger")
        digest, rows = split_rows(raw)
        valid: list[tuple[int, Scan]] = []
        rejects: list[tuple[int, str]] = []
        for line, value in enumerate(rows, 1):
            try:
                valid.append((line, parse(value)))
            except RowError as exc:
                rejects.append((line, str(exc)))

        # Lock before checking for replays. A second process can never book the
        # same batch between our existence check and INSERT.
        with self._transaction(write=True) as db:
            if db.execute("SELECT 1 FROM batches WHERE digest=?", (digest,)).fetchone():
                return Ingest(digest, 0, 0, 0, True)
            db.execute("INSERT INTO batches VALUES (?, ?, ?)", (digest, len(rows), len(rejects)))
            db.executemany(
                "INSERT INTO scans VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    (digest, line, s.event, s.parcel, s.lane, s.step, s.happened, s.received)
                    for line, s in valid
                ),
            )
            db.executemany(
                "INSERT INTO rejects VALUES (?, ?, ?)",
                ((digest, line, reason) for line, reason in rejects),
            )

            db.execute("DELETE FROM affected")
            db.execute(
                """INSERT INTO affected
                   SELECT DISTINCT parcel FROM scans
                   WHERE event IN (SELECT event FROM scans WHERE digest = ?)""",
                (digest,),
            )
            rebuilt = db.execute("SELECT COUNT(*) FROM affected").fetchone()[0]
            run_sql(db, "facts.sql")
            run_sql(db, "journeys.sql")
            self._assert_totals()
        return Ingest(digest, len(rows), len(rejects), rebuilt, False)

    def totals(self) -> dict[str, int]:
        return dict(self.db.execute("SELECT * FROM totals").fetchone())

    def _assert_totals(self) -> None:
        t = self.totals()
        if t["raw"] != t["quarantined"] + t["retries"] + t["trusted"]:
            raise RuntimeError("Scan conservation failed")
        if not 0 <= t["punctual"] <= t["delivered"] <= t["parcels"] - t["held"]:
            raise RuntimeError("Delivery bounds failed")
        if not 0 <= t["overcount"] <= t["quarantined"] + t["retries"]:
            raise RuntimeError("Delivery bridge failed")
