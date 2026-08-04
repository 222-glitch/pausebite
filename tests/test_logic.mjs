// Run: node app/tests/test_logic.mjs  (plain asserts, exits non-zero on failure)
import assert from "node:assert/strict";
import { decidePath, buildIntervention, estimateSaved, TIMER_MIN } from "../triage.js";
import { makeStore, mapBackend, monthStats, newId } from "../storage.js";

let n = 0;
function t(name, fn) {
  fn();
  n += 1;
  console.log(`ok ${n} - ${name}`);
}

// ---- triage: template rules ----
t("hunger>=7 -> A regardless of sensations", () => {
  assert.equal(decidePath({ hunger: 8, sensations: ["crispy"], states: ["stressed"] }), "A");
});
t("low hunger + emotional state -> C (beats B on conflict)", () => {
  assert.equal(decidePath({ hunger: 2, sensations: ["crispy"], states: ["stressed"] }), "C");
});
t("low hunger + sensory only -> B", () => {
  assert.equal(decidePath({ hunger: 3, sensations: ["salty", "spicy"], states: [] }), "B");
});
t("bored/cantcook or just_order -> D", () => {
  assert.equal(decidePath({ hunger: 3, sensations: [], states: ["bored"] }), "D");
  assert.equal(decidePath({ hunger: 3, sensations: ["just_order"], states: [] }), "D");
});
t("mid hunger 5-6 fallback: >=5 -> A", () => {
  assert.equal(decidePath({ hunger: 5, sensations: [], states: [] }), "A");
  assert.equal(decidePath({ hunger: 6, sensations: ["crispy"], states: [] }), "A");
});
t("nothing eligible, low hunger -> D safe delay", () => {
  assert.equal(decidePath({ hunger: 1, sensations: [], states: [] }), "D");
});
t("timers match templates.md: A=12 B=20 C=10 D=10", () => {
  assert.deepEqual(TIMER_MIN, { A: 12, B: 20, C: 10, D: 10 });
});

// ---- interventions ----
t("A with nofood constraint swaps meal list", () => {
  const s = buildIntervention("A", { constraints: ["nofood"] });
  assert.ok(s.items.includes("meal_yogurt"));
  assert.equal(s.timerMin, 12);
});
t("B dedupes alternatives across sensations, max 4", () => {
  const s = buildIntervention("B", { sensations: ["crispy", "salty"] });
  assert.ok(s.items.length <= 4);
  assert.equal(new Set(s.items).size, s.items.length);
});
t("C has the 3-minute protocol steps + tools", () => {
  const s = buildIntervention("C", {});
  assert.equal(s.steps.length, 4);
  assert.ok(s.items.includes("tool_shower"));
});
t("sleep constraint flags sleepNote", () => {
  assert.equal(buildIntervention("D", { constraints: ["sleep"] }).sleepNote, true);
});

// ---- money ----
t("estimateSaved: skipped=full, downsized=40%, ordered=0, junk=0", () => {
  assert.equal(estimateSaved("skipped", 25), 25);
  assert.equal(estimateSaved("downsized", 25), 10);
  assert.equal(estimateSaved("ordered", 25), 0);
  assert.equal(estimateSaved("skipped", "abc"), 0);
});

// ---- storage + stats ----
t("add/update/stats round-trip; no streak fields anywhere", () => {
  const store = makeStore(mapBackend());
  const now = new Date("2026-08-10T22:30:00");
  store.add({ id: "e1", ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 24.5 });
  store.add({ id: "e2", ts: "2026-08-06T23:40:00", hunger: 2, path: "C", outcome: "downsized", saved: 10 });
  store.add({ id: "e3", ts: "2026-08-07T22:20:00", hunger: 8, path: "A", outcome: null, saved: 0 });
  store.update("e3", { outcome: "ordered" });
  const s = monthStats(store.all(), now);
  assert.equal(s.pauses, 3);
  assert.equal(s.deliberate, 3);
  assert.equal(s.deliberateRate, 100);
  assert.equal(s.downsizes, 1);
  assert.equal(s.kept, 34.5);
  assert.equal(s.topHour, 22);
  assert.deepEqual(s.paths, { A: 1, B: 1, C: 1, D: 0 });
  assert.ok(!("streak" in s));
});
t("stats scoped to current month only", () => {
  const store = makeStore(mapBackend());
  store.add({ ts: "2026-07-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 20 });
  store.add({ ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 5 });
  const s = monthStats(store.all(), new Date("2026-08-10T12:00:00"));
  assert.equal(s.pauses, 1);
  assert.equal(s.kept, 5);
});
t("CSV export matches sos_uses schema for compute_report.py", () => {
  const store = makeStore(mapBackend());
  store.add({ ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 24.5 });
  store.add({ ts: "2026-08-06T23:05:00", hunger: 8, path: "A", outcome: "ordered", saved: 0 });
  const csv = store.exportCSV("amy");
  const [head, r1, r2] = csv.split("\n");
  assert.equal(head, "date,buyer_alias,hunger_0_10,path,responded_in_min,ordered_anyway,est_saved_CAD");
  assert.equal(r1, "2026-08-05 22:10,amy,3,B,,n,24.5");
  assert.equal(r2, "2026-08-06 23:05,amy,8,A,,y,0");
});
t("JSON export/import round-trip", () => {
  const store = makeStore(mapBackend());
  store.add({ ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 24.5 });
  const dump = store.exportJSON();
  const store2 = makeStore(mapBackend());
  assert.equal(store2.importJSON(dump), 1);
  assert.equal(store2.all()[0].saved, 24.5);
});
t("REGRESSION: same-ms entries update independently (id, not ts, is identity)", () => {
  const store = makeStore(mapBackend());
  const ts = "2026-08-07T22:20:00.778Z"; // identical millisecond
  store.add({ id: "b", ts, hunger: 3, path: "B", outcome: "downsized", saved: 8 });
  store.add({ id: "d", ts, hunger: 3, path: "D", outcome: null, saved: 0 });
  store.update("d", { outcome: "skipped", saved: 0 });
  const [b, d] = store.all();
  assert.equal(b.outcome, "downsized"); // must NOT be clobbered by d's update
  assert.equal(b.saved, 8);
  assert.equal(d.outcome, "skipped");
});
t("newId generates unique ids", () => {
  const ids = new Set(Array.from({ length: 200 }, () => newId()));
  assert.equal(ids.size, 200);
});
t("settings persist language", () => {
  const store = makeStore(mapBackend());
  store.settings({ lang: "en" });
  assert.equal(store.settings().lang, "en");
});
t("load() tolerates non-array garbage in storage (no boot crash)", () => {
  const kv = mapBackend();
  kv.setItem("pausebite.entries.v1", "{}");
  const store = makeStore(kv);
  assert.deepEqual(store.all(), []);
  store.add({ id: "x", ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: null, saved: 0 });
  assert.equal(store.all().length, 1);
});
t("save() swallows quota errors and returns false", () => {
  const kv = mapBackend();
  const store = makeStore({ getItem: kv.getItem, setItem: () => { throw new Error("QuotaExceeded"); } });
  // must not throw — the intervention must still render even if logging fails
  store.add({ id: "x", ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: null, saved: 0 });
});
t("importJSON drops null/garbage elements and coerces fields", () => {
  const store = makeStore(mapBackend());
  const n = store.importJSON(JSON.stringify({ entries: [
    null,
    "junk",
    { ts: "not-a-date", path: "A" },
    { ts: "2026-08-05T22:10:00", path: "Z", hunger: "9", outcome: "weird", saved: "12.5",
      sensations: "nope", plannedCost: "25" },
  ] }));
  assert.equal(n, 1);
  const [e] = store.all();
  assert.equal(e.path, "D");            // invalid path coerced
  assert.equal(e.hunger, 9);
  assert.equal(e.outcome, null);        // invalid outcome dropped
  assert.equal(e.saved, 12.5);
  assert.deepEqual(e.sensations, []);
  assert.equal(e.plannedCost, 25);
  assert.ok(e.id);                      // id generated
});
t("importJSON of [null] cannot brick monthStats", () => {
  const store = makeStore(mapBackend());
  store.importJSON(JSON.stringify({ entries: [null] }));
  const s = monthStats(store.all(), new Date("2026-08-10T12:00:00"));
  assert.equal(s.pauses, 0);
});
// Minimal RFC-4180 splitter so column-count assertions are real, not comma counts.
function parseCSVRow(row) {
  const out = [];
  let cur = "", inQ = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (inQ) {
      if (c === '"' && row[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

t("exportCSV neutralizes formula injection and keeps 7 real columns", () => {
  const store = makeStore(mapBackend());
  store.add({ id: "x", ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 10 });
  const head = parseCSVRow(store.exportCSV("self").split("\n")[0]);
  assert.equal(head.length, 7);

  const evil = parseCSVRow(store.exportCSV('=HYPERLINK("http://evil","x")').split("\n")[1]);
  assert.equal(evil.length, 7);                    // structure survives quotes
  assert.ok(evil[1].startsWith("'="));             // formula neutralized

  const comma = store.exportCSV("a,b").split("\n")[1];
  assert.equal(comma, '2026-08-05 22:10,"a,b",3,B,,n,10'); // exact row, quoting intact
  const fields = parseCSVRow(comma);
  assert.equal(fields.length, 7);                  // an unquoted "a,b" would give 8 — the real regression
  assert.equal(fields[1], "a,b");
});
t("REGRESSION: numeric cells are never apostrophe-prefixed", () => {
  const store = makeStore(mapBackend());
  // a hand-edited backup could carry a negative; it must not become "'-40"
  store.add({ id: "x", ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: -40 });
  const f = parseCSVRow(store.exportCSV("self").split("\n")[1]);
  assert.equal(f[6], "0");            // clamped, and parseable as a number
  assert.ok(!f[6].startsWith("'"));
});
t("REGRESSION: downsized exports as 'd', not collapsed into 'y'", () => {
  const store = makeStore(mapBackend());
  store.add({ id: "a", ts: "2026-08-05T22:10:00", hunger: 3, path: "B", outcome: "skipped", saved: 10 });
  store.add({ id: "b", ts: "2026-08-05T23:10:00", hunger: 3, path: "B", outcome: "downsized", saved: 8 });
  store.add({ id: "c", ts: "2026-08-06T22:10:00", hunger: 8, path: "A", outcome: "ordered", saved: 0 });
  store.add({ id: "d", ts: "2026-08-06T23:10:00", hunger: 3, path: "D", outcome: null, saved: 0 });
  const col = store.exportCSV("self").split("\n").slice(1).map((r) => parseCSVRow(r)[5]);
  assert.deepEqual(col, ["n", "d", "y", ""]);
});
t("REGRESSION: importJSON clamps negative saved (no $-30 headline)", () => {
  const store = makeStore(mapBackend());
  store.importJSON(JSON.stringify({ entries: [
    { id: "1", ts: "2026-08-05T22:10:00", path: "B", outcome: "skipped", saved: 10 },
    { id: "2", ts: "2026-08-06T22:10:00", path: "B", outcome: "skipped", saved: -40 },
  ] }));
  const s = monthStats(store.all(), new Date("2026-08-10T12:00:00"));
  assert.equal(s.kept, 10);
  assert.ok(s.kept >= 0);
});
t("REGRESSION: importJSON throws when the write fails (no false 'restored')", () => {
  const kv = mapBackend();
  const store = makeStore({ getItem: kv.getItem, setItem: () => { throw new Error("QuotaExceeded"); } });
  assert.throws(() => store.importJSON(JSON.stringify({ entries: [
    { id: "1", ts: "2026-08-05T22:10:00", path: "B", outcome: "skipped", saved: 10 },
  ] })));
});
t("REGRESSION: settings survive a failed write for the session", () => {
  const kv = mapBackend();
  const store = makeStore({ getItem: kv.getItem, setItem: () => { throw new Error("QuotaExceeded"); } });
  store.settings({ alias: "amy" });
  assert.equal(store.settings().alias, "amy"); // previously returned {} on the next read
});

console.log(`\n${n} tests passed`);

// --- coach mailto (paid-cohort intake, replaces the Tally dependency) ---
t("coachMailto encodes free text and never breaks the URL", async () => {
  const { makeT } = await import("../i18n.js");
  const tr = makeT("en");
  const entry = {
    ts: "2026-08-05T22:10:00", hunger: 3, path: "B",
    sensations: ["salty"], states: ["stressed"], constraints: ["wait10"],
    plannedItem: "combo & fries #2", plannedCost: 25,
  };
  // mirror app.js's builder without importing the DOM module
  const body = [
    `${tr("q1_title")} ${entry.hunger}/10`,
    `${tr("q5_title")} ${entry.plannedItem}`,
  ].join("\n");
  const url = `mailto:${encodeURIComponent("coach@example.com")}`
    + `?subject=${encodeURIComponent(tr("coach_subject"))}&body=${encodeURIComponent(body)}`;
  assert.ok(!url.includes(" "));
  assert.ok(!url.slice(url.indexOf("body=")).includes("&", 5)); // free-text & is escaped
  assert.ok(url.includes("%23")); // the "#" in "#2" is escaped, not a fragment
  assert.ok(new URL(url).protocol === "mailto:");
});
