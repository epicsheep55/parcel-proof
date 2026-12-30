/* Pure report logic, shared with the Node contract tests. */
const ParcelModel = (() => {
  "use strict";
  const labels = {
    id_conflict: ["ID conflict", "One scan ID has multiple payloads. Check all uses of the ID with the depot before accepting any of them."],
    lane_change: ["Lane change", "The register groups this parcel by its earliest available stage. A later scan names a different lane. Verify any transfer with the dispatch log."],
    stage_collision: ["Repeated stage", "Two distinct scans claim the same stage. Ask the depot which event is authoritative."],
    no_origin: ["No origin", "An acceptance scan is missing. Request the original intake record."],
    missing_step: ["Missing stage", "A later scan arrived before the path was complete. Import the missing stage to recover this parcel."],
    clock_order: ["Clock order", "Event times do not increase with stage. Check device clocks and timestamps against the manifest."],
  };
  const views = {
    held: "On hold", all: "All", active: "In transit", delivered: "Delivered",
    slow: "Past SLA", reordered: "Out of order", retried: "Retries",
  };

  function interval(seconds) {
    if (seconds === null) return "—";
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const parts = [];
    if (hours) parts.push(hours + "h");
    if (hours || minutes) parts.push(minutes + "m");
    if (!parts.length || seconds % 60) parts.push(seconds % 60 + "s");
    return parts.join(" ");
  }

  function transitDetail(seconds, slaHours) {
    const difference = seconds - slaHours * 3600;
    const note = difference > 0 ? `Past the deadline by ${interval(difference)}.` :
      difference === 0 ? "Arrived exactly at the deadline." : `${interval(-difference)} inside the deadline.`;
    return `${interval(seconds)} in transit. The lane allows ${slaHours} hours. ${note}`;
  }

  // Match SQLite's binary order for the ASCII fields in the scan contract.
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  function sequence(a, b) {
    return a.step - b.step || a.happened - b.happened ||
      compare(a.event, b.event) || compare(a.lane, b.lane);
  }

  function checkScan(raw, lanes) {
    const [event, lane, step, happened, received, copies, conflict, reordered] = raw;
    if (raw.length !== 8 || typeof event !== "string" || !/^EV-[A-Z0-9][A-Z0-9-]{2,31}$/.test(event) ||
        typeof lane !== "string" || !Object.hasOwn(lanes, lane) ||
        ![step, happened, received, copies].every(Number.isSafeInteger) ||
        step < 1 || step > 4 || copies < 1 || happened < 946684800 ||
        received < happened || received >= 4102444800) {
      throw new Error("Invalid scan fact");
    }
    return { event, lane, step, happened, received, copies, conflict, reordered };
  }

  function classify(scans) {
    const steps = new Set(scans.map(s => s.step));
    if (scans.some(s => s.conflict)) return "id_conflict";
    if (scans.some(s => s.lane !== scans[0].lane)) return "lane_change";
    if (scans.length > steps.size) return "stage_collision";
    if (scans[0].step > 1) return "no_origin";
    if (steps.size < scans.at(-1).step) return "missing_step";
    if (scans.some((s, i) => i > 0 && s.happened <= scans[i - 1].happened)) return "clock_order";
    return null;
  }

  function decode(row, lanes, variants) {
    const scans = row.scans.map(s => checkScan(s, lanes)).sort(sequence);
    if (!scans.length) throw new Error("Empty journey");
    const first = [Infinity, Infinity, Infinity, Infinity];
    for (const [i, s] of scans.entries()) {
      if (i && !sequence(s, scans[i - 1])) throw new Error("Repeated business payload");
      first[s.step - 1] = Math.min(first[s.step - 1], s.received);
    }
    for (const s of scans) {
      const conflict = Number(variants.get(s.event) > 1);
      const reordered = Number(first.slice(s.step).some(t => t < s.received));
      if (conflict !== s.conflict || reordered !== s.reordered) {
        throw new Error("Exported flags disagree with scan facts");
      }
    }
    const lane = scans[0].lane;
    const issue = classify(scans);
    const duration = !issue && scans.at(-1).step === 4 ?
      scans.at(-1).happened - scans[0].happened : null;
    const onTime = duration === null ? null : Number(duration <= lanes[lane][1] * 3600);
    if (lane !== row.lane || issue !== row.issue || duration !== row.duration || onTime !== row.onTime) {
      throw new Error("Exported journey disagrees with scan facts");
    }
    const retries = scans.reduce((sum, scan) => sum + scan.copies - 1, 0);
    const status = issue ? labels[issue][0] :
      onTime === null ? "In transit" : onTime ? "On time" : "Past SLA";
    const maxLag = scans.reduce((max, s) => Math.max(max, s.received - s.happened), 0);
    const reordered = scans.some(s => s.reordered);
    return { id: row.id, lane, issue, duration, onTime, scans, retries, status, maxLag, reordered };
  }

  function states(data) {
    if (data.version !== 1 || !data.runs.length) throw new Error("Unknown report format");
    const registry = new Map();
    return data.runs.map(run => {
      for (const raw of run.changes) {
        if (typeof raw.id !== "string" || !/^PP-[0-9]{5,8}$/.test(raw.id)) throw new Error("Invalid parcel ID");
        registry.set(raw.id, raw);
      }
      // Count ID variants across the entire snapshot, including unchanged peers.
      const variants = new Map();
      for (const row of registry.values()) {
        for (const [id] of row.scans) variants.set(id, (variants.get(id) || 0) + 1);
      }
      const cases = Array.from(registry.values(), row => decode(row, data.lanes, variants)).sort((a, b) => {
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

  return { states, count, matches, search, csv, views, labels, interval, transitDetail };
})();
