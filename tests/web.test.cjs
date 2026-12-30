const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", "web", file), "utf8");
const sources = ["model.js", "cartogram.js", "scenarios.js"].map(read).join("\n");
const { model, data, map } = vm.runInNewContext(
  sources + "\n({model: ParcelModel, data: PARCEL_DATA, map: laneMap})"
);
const runs = model.states(data);
const demo = runs[2];

test("the UI independently derives each journey from event facts", () => {
  for (const edit of [
    c => { c.scans[3][3]++; }, // Move only the original delivery timestamp.
    c => { c.duration++; },
    c => { c.onTime = 0; },
    c => { c.issue = "lane_change"; },
    c => { c.lane = "S05"; },
    c => { c.scans[1][1] = "S05"; },
    c => { c.scans[1][6] = 1; },
    c => { c.scans[0][7] = 1; },
    c => { c.scans[1][0] = "EV-43002-2"; },
  ]) {
    const broken = structuredClone(data);
    const parcel = broken.runs[0].changes.find(c => c.id === "PP-43001");
    edit(parcel);
    assert.throws(() => model.states(broken), /disagree/, edit.toString());
  }
  const wrongReason = structuredClone(data);
  wrongReason.runs[0].changes.find(c => c.issue === "missing_step").issue = "no_origin";
  assert.throws(() => model.states(wrongReason), /disagree/);
});

test("a one-second SLA miss is visible, including in the transit description", () => {
  const fixture = structuredClone(data);
  fixture.runs = fixture.runs.slice(0, 1);
  const row = fixture.runs[0].changes.find(c => c.id === "PP-43001");
  const sla = fixture.lanes[row.lane][1];
  const seconds = sla * 3600;
  row.duration = seconds;
  row.scans[3][3] = row.scans[0][3] + seconds;
  row.scans[3][4] = row.scans[3][3] + 60;
  assert.equal(model.search(model.states(fixture)[0].cases, "", row.id)[0].onTime, 1);
  assert.match(model.transitDetail(seconds, sla), /exactly at the deadline/);
  row.scans[3][3]++;
  row.duration++;
  assert.throws(() => model.states(fixture), /disagree/);
  row.onTime = 0;
  fixture.runs[0].totals.punctual--;
  const trip = model.search(model.states(fixture)[0].cases, "", row.id)[0];
  assert.equal(trip.onTime, 0);
  assert.equal(model.interval(trip.duration), "24h 0m 1s");
  assert.match(model.transitDetail(trip.duration, sla), /Past the deadline by 1s/);
  assert.equal(model.interval(3601), "1h 0m 1s");
  assert.equal(model.interval(0), "0s");
});

test("the lane scope attributes a changed delivery to the earliest stage", () => {
  const west = model.search(demo.cases, "W04");
  const changed = west.filter(c => c.issue === "lane_change" && c.scans.at(-1).lane === "S05");
  assert.equal(changed.length, 3);
  assert.equal(changed.reduce((n, c) => n + c.scans.at(-1).copies, 0), 4);
  assert.ok(changed.every(c => c.scans[0].lane === "W04"));
  assert.equal(model.count(changed).delivered, 0);
  assert.equal(model.count(changed).naive, 4);
  assert.match(read("desk.js"), /Lane filters group the entire parcel by its earliest available stage/);
});

test("independent UI calculations reconcile all four imported snapshots", () => {
  assert.deepEqual(Array.from(runs, run => run.summary.delivered), [217, 223, 221, 221]);
  assert.deepEqual(runs[2].cases, runs[3].cases);
  assert.equal(demo.summary.naive, 302);
  assert.equal(demo.summary.unique, 253);
  assert.equal(demo.summary.delivered, 221);
  assert.equal(demo.summary.punctual, 193);
  const broken = structuredClone(data);
  broken.runs[2].totals.trusted++;
  assert.throws(() => model.states(broken), /disagree/);
});

test("search resolves a reused event to both affected parcels", () => {
  const hits = model.search(demo.cases, "", "  ev-43003-4 ");
  assert.deepEqual(Array.from(hits, c => c.id), ["PP-43003", "PP-43011"]);
  assert.ok(hits.every(c => c.issue === "id_conflict"));
  assert.equal(model.search(hits, "C03").length, 1);
  assert.equal(model.search(hits, "W04").length, 1);
  assert.equal(model.search(hits, "N01").length, 0);
  assert.equal(model.search(hits, "", ".*").length, 0);
});

test("a delayed sort scan repairs an earlier hold without changing event time", () => {
  const journey = i => model.search(runs[i].cases, "", "PP-43017")[0];
  assert.equal(journey(0).issue, "missing_step");
  assert.equal(journey(1).issue, null);
  assert.equal(journey(1).reordered, true);
  assert.equal(journey(1).scans[3].happened, journey(0).scans[2].happened);
  assert.equal(journey(0).scans.length, 3);
});

test("lane and status partitions account for every parcel", () => {
  for (const run of runs) {
    const scopes = Object.keys(data.lanes).map(k => model.search(run.cases, k));
    for (const key of ["naive", "unique", "delivered", "held", "punctual"]) {
      assert.equal(scopes.reduce((n, rows) => n + model.count(rows)[key], 0), run.summary[key]);
    }
    for (const c of run.cases) {
      const group = ["active", "held", "delivered"].filter(k => model.matches(c, k));
      assert.equal(group.length, 1);
      assert.equal(model.matches(c, "slow"), c.onTime === 0);
      assert.equal(model.matches(c, "retried"), c.retries > 0);
    }
  }
  const empty = model.count([]);
  assert.equal(empty.delivered, 0);
  assert.equal(empty.first, null);
});

test("filtered exports preserve IDs and quote formula-like values", () => {
  const held = demo.cases.filter(c => model.matches(c, "held"));
  const rows = model.csv(held).trim().split("\r\n");
  assert.equal(rows.length, 29);
  assert.ok(rows[1].startsWith('"PP-43003","W04","ID conflict"'));
  const fake = { ...held[0], id: '=SUM("x")' };
  assert.ok(model.csv([fake]).includes("'=SUM(\"\"x\"\")"));
});

test("all five diagram lanes are keyboard controls and one is selected", () => {
  const stats = Object.fromEntries(Object.keys(data.lanes).map(k => [k, { total: 0, held: 0 }]));
  const result = map(data.lanes, stats, "W04");
  assert.equal(result.match(/role="button" tabindex="0"/g).length, 5);
  assert.equal(result.match(/aria-pressed="true"/g).length, 1);
  assert.ok(!/undefined|NaN/.test(result));
});

test("page script targets real IDs and uses local assets only", () => {
  const html = read("index.html"), desk = read("desk.js");
  const ids = [...html.matchAll(/\bid="([\w-]+)"/g)].map(x => x[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [_, id] of desk.matchAll(/ui\("([^"]+)"\)/g)) assert.ok(ids.includes(id), id);
  assert.ok(!/(src|href)="https?:|fetch\(|WebSocket|XMLHttpRequest/.test(html + desk));
  new vm.Script(desk);
});
