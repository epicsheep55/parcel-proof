/* The UI reads a local snapshot. Only the imported event contract reaches this file. */
(() => {
  "use strict";
  const ui = id => document.getElementById(id);
  const model = ParcelModel;
  const data = PARCEL_DATA;
  const lanes = data.lanes;
  const stages = data.stages;
  const size = 8;
  const fmt = n => n.toLocaleString("en-US");
  const stamp = (value, opts) =>
    new Date(value * 1000).toLocaleString("en-GB", { ...opts, timeZone: "UTC" });
  const date = value => stamp(value, { day: "numeric", month: "short", year: "numeric" });
  const time = value => stamp(value, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
  const esc = value => String(value).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const interval = seconds => {
    if (seconds === null) return "—";
    if (seconds < 60) return seconds + "s";
    const m = Math.floor(seconds / 60);
    if (m < 60) return `${m}m ${seconds % 60}s`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  };
  let runs;
  try {
    runs = model.states(data);
  } catch (error) {
    ui("fault").hidden = false;
    ui("fault").textContent = "Report validation failed. Regenerate your snapshot before reviewing the numbers.";
    return;
  }
  let run = data.synthetic ? 2 : 0;
  let lane = "";
  let view = runs[run].totals.held > 0 ? "held" : "all";
  let query = "";
  let page = 0;
  let filtered = [];
  const current = () => runs[run];
  const selected = () => model.search(current().cases, lane);
  const press = (node, value) => node.setAttribute("aria-pressed", String(value));
  const oneOrMore = (n, word, plural = word + "s") => `${fmt(n)} ${n === 1 ? word : plural}`;
  const userMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";

  function heading() {
    const { summary: t, ingest } = current();
    ui("sourceLabel").innerHTML = "<i></i>" + (data.synthetic ? "Synthetic data" : "Local snapshot");
    ui("period").innerHTML = icon("date") + (t.first === null ? "No valid scans" :
      date(t.first) === date(t.last) ? date(t.first) : `${date(t.first)} – ${date(t.last)}`) + " · UTC";
    if (!data.synthetic) return;
    ui("period").insertAdjacentHTML("beforeend", '<span class="mobileSource"> · Sample</span>');
    ui("replay").hidden = false;
    ui("runs").querySelectorAll("button").forEach((b, i) => press(b, i === run));
    const delta = run ? t.delivered - runs[run - 1].summary.delivered : 0;
    const notes = [
      `${fmt(current().totals.raw)} incoming rows, ${fmt(current().totals.rejects)} rejected by the contract`,
      `${fmt(ingest.rows)} late scans restored ${oneOrMore(delta, "delivery", "deliveries")}`,
      `One reused scan ID moved ${oneOrMore(-delta, "parcel")} to hold`,
      `Exact replay. ${fmt(ingest.rows)} rows added, ${oneOrMore(ingest.rebuilt, "parcel")} rebuilt`,
    ];
    ui("stepNote").innerHTML = notes[run] + icon("arrow");
  }

  function metrics() {
    const t = current().totals;
    const rate = t.delivered ? (100 * t.punctual / t.delivered).toFixed(1) + "%" : "—";
    const metrics = [
      ["scan", "Scans received", fmt(t.raw), `${fmt(t.trusted)} trusted · ${fmt(t.retries)} retries`, "ledger"],
      ["warning", "Parcels on hold", fmt(t.held), `${fmt(t.quarantined)} rows quarantined`, "quarantine"],
      ["box", "Verified deliveries", fmt(t.delivered), `${fmt(t.parcels - t.held - t.delivered)} parcels in transit`, "delivered"],
      ["clock", "On-time rate", rate, `${fmt(t.punctual)} of ${fmt(t.delivered)} met SLA`, "slow"],
    ];
    ui("metrics").innerHTML = metrics.map(([sym, label, value, hint, detail]) => `
      <button class="metric" data-key="${detail}">
        <span>${icon(sym)}${label}</span>
        <strong>${value}</strong><small>${hint}</small>
      </button>`).join("");
  }

  function map() {
    const stats = {};
    const focused = document.activeElement?.dataset?.lane;
    for (const code of Object.keys(lanes)) {
      const scoped = model.search(current().cases, code);
      stats[code] = { total: scoped.length, held: model.count(scoped).held };
    }
    ui("map").innerHTML = laneMap(lanes, stats, lane);
    ui("routeList").innerHTML = Object.entries(lanes).map(([code, [name]]) =>
      `<button data-lane="${code}" aria-pressed="${code === lane}">
        <span>${name} <small>${code}</small></span>
        <span>${fmt(stats[code].total)} parcels · ${fmt(stats[code].held)} held</span>
      </button>`).join("");
    ui("scopeClear").hidden = !lane;
    ui("mapLegend").hidden = !!lane;
    ui("lane").value = lane;
    if (focused && lanes[focused]) {
      const key = matchMedia("(max-width: 620px)").matches ? "routeList" : "map";
      ui(key).querySelector(`[data-lane="${focused}"]`).focus({ preventScroll: true });
    }
  }

  function bridge() {
    const t = model.count(selected());
    const length = n => (100 * n / Math.max(t.naive, 1)).toFixed(4) + "%";
    const bars = [
      ["Delivery scans", t.naive, t.naive],
      ["After retries", t.unique, t.naive],
      ["After holds", t.delivered, t.unique],
    ];
    ui("bridgeScope").textContent = lane ? lanes[lane][0] + " · " + lane : "All lanes";
    ui("bridgePlot").innerHTML = bars.map(([label, value, before]) =>
      `<div class="bar">
        <div><span>${label}${value !== before ? `<small>−${fmt(before - value)}</small>` : ""}</span>
          <strong>${fmt(value)}</strong></div>
        <div class="track"><i style="width:${length(value)}"></i><em style="width:${length(before - value)}"></em></div>
      </div>`).join("");
    ui("heldLink").innerHTML = `<span>Review ${fmt(t.held)} held parcels</span>${icon("arrow")}`;
    ui("heldLink").disabled = !t.held;
    if (!t.held) ui("heldLink").textContent = "No parcels on hold in this scope";
  }

  function status(c) {
    const kind = c.issue ? "bad" : c.onTime === null ? "open" : c.onTime ? "good" : "slow";
    return `<span class="state ${kind}">${c.status}</span>`;
  }

  function path(c) {
    const steps = stages.map((label, i) => {
      const scans = c.scans.filter(s => s.step === i + 1);
      const missing = !scans.length && c.scans.some(s => s.step > i + 1);
      const flag = scans.some(s => s.conflict) || scans.length > 1 || missing;
      const desc = missing ? "missing" : scans.length ? scans.length + " scan(s)" : "pending";
      const color = flag ? "alert" : scans.length ? "filled" : "";
      return `<i class="${color}" title="${label} · ${desc}"><span class="sr">${label} ${desc}. </span></i>`;
    });
    return `<span class="path">${steps.join("")}</span>`;
  }

  function register() {
    const base = model.search(current().cases, lane, query);
    const active = document.activeElement?.dataset?.view;
    ui("views").innerHTML = Object.entries(model.views).map(([name, label]) => {
      const n = base.filter(c => model.matches(c, name)).length;
      return `<button data-view="${name}" aria-pressed="${view === name}">${label} <span>${fmt(n)}</span></button>`;
    }).join("");
    if (active && model.views[active]) {
      ui("views").querySelector(`[data-view="${active}"]`).focus({ preventScroll: true });
    }
    filtered = base.filter(c => model.matches(c, view));
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    page = Math.max(0, Math.min(pages - 1, page));
    const offset = page * size;
    const slice = filtered.slice(offset, offset + size);
    ui("rows").innerHTML = slice.map(c => `
      <tr data-parcel="${c.id}">
        <td><button class="parcel" data-id="${c.id}">${c.id}</button></td>
        <td><span class="laneToken">${c.lane}</span>${lanes[c.lane][0]}</td>
        <td>${path(c)}</td><td>${status(c)}</td>
        <td>${interval(c.duration)}</td><td>${interval(c.maxLag)}</td><td>${icon("chev")}</td>
      </tr>`).join("");
    ui("noRows").hidden = !!slice.length;
    ui("prevPage").disabled = page === 0;
    ui("nextPage").disabled = page + 1 === pages;
    ui("pageNum").textContent = `${page + 1} / ${pages}`;
    ui("pageSummary").textContent = slice.length ?
      `${fmt(offset + 1)}–${fmt(offset + slice.length)} of ${oneOrMore(filtered.length, "parcel")}` : "0 parcels";
    ui("export").disabled = filtered.length === 0;
    ui("export").title = `Export ${oneOrMore(filtered.length, "parcel")} in the filtered register`;
  }

  function refresh() {
    heading();
    metrics();
    map();
    bridge();
    register();
  }
  function filterLane(value) {
    lane = value;
    page = 0;
    map();
    bridge();
    register();
  }
  function openView(value, resetLane = false) {
    view = value;
    query = ui("query").value = "";
    page = 0;
    if (resetLane) filterLane("");
    else register();
    ui("register").focus({ preventScroll: true });
    ui("register").scrollIntoView({ behavior: userMotion(), block: "start" });
  }
  function drawer(kicker, title, content) {
    ui("detailKicker").textContent = kicker;
    ui("detailTitle").textContent = title;
    ui("detailBody").innerHTML = content;
    if (!ui("drawer").open) ui("drawer").showModal();
    ui("detailBody").scrollTop = 0;
    ui("closeDetail").focus();
  }
  function line(k, v) {
    return `<div class="line"><span>${k}</span><strong>${v}</strong></div>`;
  }

  function inspect(id) {
    const c = current().cases.find(row => row.id === id);
    if (!c) return;
    const [name, sla] = lanes[c.lane];
    const description = c.issue ? model.labels[c.issue][1] :
      c.onTime === null ? "This journey is a valid prefix. It has no delivery and does not enter the on-time denominator." :
        `${interval(c.duration)} in transit. The lane allows ${sla} hours from acceptance to delivery.`;
    const conflicts = c.scans.filter(s => s.conflict).map(s => s.event);
    const peers = conflicts.length ? current().cases.filter(other => other.id !== c.id &&
      other.scans.some(s => conflicts.includes(s.event))) : [];
    const linked = peers.slice(0, 12).map(other =>
      `<button class="bare" data-id="${other.id}">Inspect ${other.id} ${icon("arrow")}</button>`).join("");
    const timeline = c.scans.map(s => `
      <li class="scanStep${s.conflict ? " collides" : ""}">
        <strong>${stages[s.step - 1]}</strong><code>${s.event}</code>
        ${line("Occurred", time(s.happened))}
        ${line("First received", time(s.received))}
        ${line("Lane · lag", s.lane + " · " + interval(s.received - s.happened))}
        ${s.conflict ? "<span class='flag'>ID reused</span>" : ""}
        ${s.reordered ? "<span class='flag'>Out of order</span>" : ""}
        ${s.copies > 1 ? `<span class="flag">${fmt(s.copies - 1)} retries</span>` : ""}
      </li>`).join("");
    drawer(`${name} · ${c.lane} · ${sla}h SLA`, c.id,
      `${status(c)}<p>${description}</p>${linked}
      <h3>Scan evidence <small>UTC · event sequence</small></h3>
      <ol class="timeline">${timeline}</ol>`);
  }

  function ledger() {
    const { totals: t, invalid, ingest } = current();
    const rejects = invalid.map(([digest, at, reason]) =>
      line(`<code>${esc(digest)}</code> · line ${at}`, esc(reason.replaceAll("_", " ")))).join("");
    const evidence = ingest ? `
      <h3>Selected import</h3>
      ${line("Batch", `<code>${ingest.batch_id.slice(0, 12)}</code>`)}
      ${line("Rows added", fmt(ingest.rows))}
      ${line("Parcels rebuilt", fmt(ingest.rebuilt))}
      ${line("Exact replay", ingest.replay ? "Yes" : "No")}` : "";
    drawer("All lanes · entire intake", "Import ledger", `
      <p>Each incoming row belongs to exactly one of three buckets. Repeated business payloads are counted first, even on held parcels.</p>
      <div class="balance">
        ${line("Trusted scans", fmt(t.trusted))}
        ${line("Suppressed retries", fmt(t.retries))}
        ${line("Quarantined rows", fmt(t.quarantined))}
        ${line("Total intake", fmt(t.raw))}
      </div>
      ${evidence}
      <h3>Quarantine</h3>
      ${line("Distinct scans on held parcels", fmt(t.suspended))}
      ${line("Invalid contract rows", fmt(t.rejects))}
      <p>Invalid rows have no trusted lane. The ledger retains a batch ID and source line without the payload.</p>
      ${t.rejects ? `<h3>Rejected lines <small>${fmt(invalid.length)} of ${fmt(t.rejects)}</small></h3>${rejects}` : ""}
    `);
  }

  function rules() {
    drawer("Reference", "Data rules", `
      <h3>What the counts mean</h3>
      <p>Headline metrics cover every lane. The map filters the count chart and the register. Search and status filters apply to the register and CSV export.</p>
      <p>A delivery scan is a contract-valid row in the delivered stage. First remove identical business payloads. Then exclude every scan on a held parcel. This leaves one verified delivery per completed trip.</p>
      <p>On-time rate divides completed journeys inside their lane’s deadline by verified deliveries. The clock starts at acceptance. A scan at the deadline is on time.</p>
      <h3>One path, four stages</h3>
      <p>Accepted → sorted → loaded → delivered. A complete prefix can remain in transit. Out-of-order receipts are safe when the original timestamps make a valid sequence.</p>
      ${Object.values(model.labels).map(([label, text]) => `<h4>${label}</h4><p>${text}</p>`).join("")}
      <h3>Lane deadlines</h3>
      ${Object.entries(lanes).map(([code, [name, sla]]) => line(`${code} · ${name}`, sla + " h")).join("")}
      <h3>Local snapshot</h3>
      <p>Map geometry is illustrative. The date range runs from the first event to the latest first receipt. All times use UTC. The four replay steps in the demo are snapshots of separate database transactions.</p>
      <p>CSV exports contain every parcel in the current filtered list, including other pages. No records are transmitted.</p>
    `);
  }

  ui("overviewNav").onclick = () => {
    press(ui("overviewNav"), true);
    press(ui("registerNav"), false);
    ui("title").textContent = "Delivery audit";
    ui("audit").hidden = false;
  };
  ui("registerNav").onclick = () => {
    press(ui("overviewNav"), false);
    press(ui("registerNav"), true);
    ui("title").textContent = "Manifest";
    ui("audit").hidden = true;
    page = 0;
    view = "all";
    register();
  };
  ui("rulesNav").onclick = rules;
  ui("closeDetail").onclick = () => ui("drawer").close();
  ui("drawer").addEventListener("click", e => {
    if (e.target === ui("drawer")) {
      const rect = ui("drawer").getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right) ui("drawer").close();
    }
    const peer = e.target.closest("[data-id]");
    if (peer) inspect(peer.dataset.id);
  });
  ui("runs").onclick = e => {
    const button = e.target.closest("button");
    if (!button) return;
    run = Number(button.dataset.run);
    page = 0;
    refresh();
  };
  ui("stepNote").onclick = () => {
    if (run === 2) inspect("PP-43003");
    else if (run === 1) inspect("PP-43017");
    else ledger();
  };
  ui("scopeClear").onclick = () => filterLane("");
  ui("heldLink").onclick = () => openView("held");
  ui("metrics").onclick = e => {
    const key = e.target.closest("[data-key]")?.dataset.key;
    if (key === "quarantine") openView("held", true);
    else if (key === "ledger") ledger();
    else if (key) openView(key, true);
  };
  for (const id of ["map", "routeList"]) {
    ui(id).onclick = e => {
      const value = e.target.closest("[data-lane]")?.dataset.lane;
      if (value) filterLane(lane === value ? "" : value);
    };
  }
  ui("map").onkeydown = e => {
    const value = e.target.closest("[data-lane]")?.dataset.lane;
    if (value && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      filterLane(lane === value ? "" : value);
    }
  };
  ui("lane").innerHTML = '<option value="">All lanes</option>' +
    Object.entries(lanes).map(([code, [name]]) => `<option value="${code}">${code} · ${name}</option>`).join("");
  ui("lane").onchange = e => filterLane(e.target.value);
  ui("query").oninput = e => {
    query = e.target.value;
    if (query.trim()) view = "all";
    page = 0;
    register();
  };
  ui("clear").onclick = () => openView("all", true);
  ui("views").onclick = e => {
    const value = e.target.closest("[data-view]")?.dataset.view;
    if (!value) return;
    view = value;
    page = 0;
    register();
  };
  ui("rows").onclick = e => {
    const row = e.target.closest("[data-parcel]");
    if (row) inspect(row.dataset.parcel);
  };
  const browse = dir => {
    page += dir;
    register();
    ui("register").scrollIntoView({ behavior: userMotion(), block: "start" });
  };
  ui("prevPage").onclick = () => browse(-1);
  ui("nextPage").onclick = () => browse(1);
  ui("evidence").onclick = ledger;
  ui("export").onclick = () => {
    if (!filtered.length) return;
    const blob = new Blob([model.csv(filtered)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `parcel-proof-${lane || "network"}-${view}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  refresh();
})();
