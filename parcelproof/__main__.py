"""Command-line entry point. Run from the repository root."""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from dataclasses import asdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .ledger import Ledger, read_batch
from .report import ASSETS, EXPORTS, data_script, export_csv, offline_html, payload
from .sample import BATCHES, sample_batches
from .verify import verify


def serve(page: str, port: int) -> None:
    body = page.encode("utf-8")

    class SnapshotHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path not in {"/", "/index.html"}:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'none'; style-src 'unsafe-inline'; "
                "script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
            )
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        do_HEAD = do_GET

    with ThreadingHTTPServer(("127.0.0.1", port), SnapshotHandler) as server:
        print(f"Parcel Proof  http://127.0.0.1:{server.server_port}  (Ctrl+C to stop)", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="python -m parcelproof", description=__doc__)
    commands = root.add_subparsers(dest="command", required=True)
    demo = commands.add_parser("demo", help="serve a local read-only replay lab")
    demo.add_argument("--port", type=int, default=8315)
    sample = commands.add_parser("sample", help="write three synthetic JSONL files to a new directory")
    sample.add_argument("directory", type=Path)
    sample.add_argument("--count", type=int, default=288)
    ingest = commands.add_parser("ingest", help="import one or more files in order, one transaction per file")
    ingest.add_argument("files", nargs="+", type=Path)
    report = commands.add_parser("report", help="create a single-file offline HTML report")
    export = commands.add_parser("export", help="stream a CSV export to a new file")
    export.add_argument("--kind", choices=EXPORTS, default="journeys")
    summary = commands.add_parser("summary", help="print totals as JSON")
    audit = commands.add_parser("verify", help="compare incremental results to an in-memory rebuild")
    for command in [ingest, export, report, summary, audit]:
        command.add_argument("--db", required=True, type=Path)
    for command in [export, report]:
        command.add_argument("--out", required=True, type=Path)
    commands.add_parser("build-demo", help="regenerate web/scenarios.js and the offline docs/index.html")
    return root


def run(args: argparse.Namespace) -> None:
    if args.command == "demo":
        if not 0 <= args.port <= 65_535:
            raise ValueError("Choose a port in 0–65535")
        serve(offline_html(), args.port)
    elif args.command == "sample":
        batches = sample_batches(args.count)
        args.directory.mkdir(exist_ok=False, parents=True)
        for name, body in zip(BATCHES, batches, strict=True):
            (args.directory / name).write_bytes(body)
    elif args.command == "build-demo":
        (ASSETS / "scenarios.js").write_text(data_script(payload()), encoding="utf-8", newline="\n")
        docs = ASSETS.parent / "docs"
        docs.mkdir(exist_ok=True)
        (docs / "index.html").write_text(offline_html(), encoding="utf-8", newline="\n")
    elif args.command == "ingest":
        with Ledger(args.db) as ledger:
            for path in args.files:
                event = ledger.ingest(read_batch(path))
                print(json.dumps({"import": asdict(event), "totals": ledger.totals()}))
    else:
        if not args.db.is_file() or not args.db.stat().st_size:
            raise ValueError("Open an existing Parcel Proof database")
        with Ledger(args.db, read_only=True) as ledger:
            if args.command == "summary":
                print(json.dumps(ledger.totals(), indent=2))
            elif args.command == "verify":
                print(json.dumps(verify(ledger), indent=2))
            elif args.command == "report":
                page = offline_html(ledger)
                with args.out.open("x", encoding="utf-8", newline="\n") as stream:
                    stream.write(page)
            else:
                with args.out.open("x", encoding="utf-8", newline="") as stream:
                    export_csv(ledger, args.kind, stream)


def main() -> int:
    try:
        run(parser().parse_args())
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f"parcelproof: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
