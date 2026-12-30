/* Pure report logic, shared with the Node contract tests. */
const ParcelModel = (() => {
  "use strict";
  const labels = {
    id_conflict: ["ID conflict", "One scan ID has multiple payloads. Check all uses of the ID with the depot before accepting any of them."],
    lane_change: ["Lane change", "The parcel has scans on different lanes. Verify any transfer with the dispatch log."],
    stage_collision: ["Repeated stage", "Two distinct scans claim the same stage. Ask the depot which event is authoritative."],
    no_origin: ["No origin", "An acceptance scan is missing. Request the original intake record."],
    missing_step: ["Missing stage", "A later scan arrived before the path was complete. Import the missing stage to recover this parcel."],
    clock_order: ["Clock order", "Event times do not increase with stage. Check device clocks and timestamps against the manifest."],
  };
  const views = {
    held: "On hold", all: "All", active: "In transit", delivered: "Delivered",
    slow: "Past SLA", reordered: "Out of order", retried: "Retries",
  };

  function decode(row) {
    const scans = row.scans.map(([event, lane, step, happened, received, copies, conflict, reordered]) =>
      ({ event, lane, step, happened, received, copies, conflict, reordered }));
    const retries = scans.reduce((sum, scan) => sum + scan.copies - 1, 0);
    const onTime = row.onTime;
    const status = row.issue ? labels[row.issue][0] :
      onTime === null ? "In transit" : onTime ? "On time" : "Past SLA";
    const maxLag = scans.reduce((max, s) => Math.max(max, s.received - s.happened), 0);
    const reordered = scans.some(s => s.reordered);
    return { ...row, scans, retries, status, maxLag, reordered };
  }

  function states(data) {
    if (data.version !== 1 || !data.runs.length) throw new Error("Unknown report format");
    const registry = new Map();
    return data.runs.map(run => {
      for (const raw of run.changes) registry.set(raw.id, decode(raw));
      const cases = Array.from(registry.values()).sort((a, b) => {
        const rank = c => c.issue ? Object.keys(labels).indexOf(c.issue) : 100;
        return rank(a) - rank(b) || a.id.localeCompare(b.id);
      });
      const summary = count(cases);
      const totals = run.totals;
      for (const key of ["naive", "held", "delivered", "punctual", "retries", "trusted", "reordered", "suspended"]) {
        if (summary[key] !== totals[key]) throw new Error("Exported facts disagree with SQL totals");
      }
      if (totals.raw !== totals.quarantined + totals.retries + totals.trusted ||
          totals.quarantined !== totals.rejects + totals.suspended ||
          totals.parcels !== cases.length || totals.overcount !== totals.naive - totals.delivered) {
        throw new Error("Import balance failed");
      }
      return { ...run, cases, summary };
    });
  }

  function count(cases) {
    const t = { naive: 0, unique: 0, delivered: 0, held: 0, punctual: 0, retries: 0,
      trusted: 0, suspended: 0, reordered: 0, first: null, last: null };
    for (const c of cases) {
      t.held += Number(!!c.issue);
      t.delivered += Number(c.onTime !== null);
      t.punctual += c.onTime || 0;
      t.retries += c.retries;
      t.reordered += Number(c.reordered);
      t[c.issue ? "suspended" : "trusted"] += c.scans.length;
      for (const s of c.scans) {
        if (s.step === 4) {
          t.naive += s.copies;
          t.unique++;
        }
        t.first = t.first === null ? s.happened : Math.min(t.first, s.happened);
        t.last = t.last === null ? s.received : Math.max(t.last, s.received);
      }
    }
    return t;
  }

  function matches(c, view) {
    switch (view) {
      case "held": return !!c.issue;
      case "all": return true;
      case "active": return c.onTime === null && !c.issue;
      case "delivered": return c.onTime !== null;
      case "slow": return c.onTime === 0;
      case "reordered": return c.reordered;
      case "retried": return c.retries > 0;
      default: throw new Error("Unknown filter");
    }
  }

  function search(cases, lane = "", query = "") {
    const q = query.trim().toUpperCase();
    return cases.filter(c => (!lane || c.lane === lane) &&
      (c.id.includes(q) || c.scans.some(s => s.event.includes(q))));
  }

  function csv(cases) {
    const headers = ["parcel_id", "lane", "state", "issue", "event_count", "retry_count",
      "out_of_order", "transit_seconds", "max_lag_seconds"];
    const escape = value => {
      let text = String(value ?? "");
      if (/^[=+\-@\t\r\n]/.test(text.trimStart())) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    return [headers, ...cases.map(c => [c.id, c.lane, c.status, c.issue, c.scans.length,
      c.retries, Number(c.reordered), c.duration, c.maxLag])]
      .map(row => row.map(escape).join(",")).join("\r\n") + "\r\n";
  }

  return { states, count, matches, search, csv, views, labels };
})();
