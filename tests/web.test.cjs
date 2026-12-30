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
