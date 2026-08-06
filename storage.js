// PauseBite storage + stats — pure logic over a pluggable key-value backend
// (localStorage in browser, in-memory Map in tests). No streak metrics anywhere.

const KEY = "pausebite.entries.v1";
const SETTINGS_KEY = "pausebite.settings.v1";

export function newId() {
  return globalThis.crypto?.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// Acquisition tag from a ?s= link. Deliberately narrow: this value ends up in a CSV
// cell, a mailto: body and the settings screen, so anything that is not a short
// opaque token is rejected outright rather than escaped at each use site.
export function sanitizeSource(raw) {
  const s = String(raw ?? "").trim();
  return /^[A-Za-z0-9_-]{1,24}$/.test(s) ? s : null;
}

export function makeStore(backend) {
  const kv = backend || mapBackend();
  const memSettings = {}; // settings that failed to persist; kept for this session

  function load() {
    try {
      const v = JSON.parse(kv.getItem(KEY) || "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  function save(entries) {
    try {
      kv.setItem(KEY, JSON.stringify(entries));
      return true;
    } catch {
      return false; // quota/private-mode: the pause must still render, logging is secondary
    }
  }

  // Shared by settings() and exportCSV() so the CSV cannot drift out of sync with
  // what is actually stored.
  function readSettings() {
    let s;
    try {
      s = JSON.parse(kv.getItem(SETTINGS_KEY) || "{}");
      if (!s || typeof s !== "object" || Array.isArray(s)) s = {};
    } catch {
      s = {};
    }
    // Layer any writes that could not be persisted (quota/private mode) on top,
    // so the setting really does hold for the rest of the session.
    return { ...s, ...memSettings };
  }

  return {
    all: load,
    add(entry) {
      const entries = load();
      entries.push(entry);
      save(entries);
      return entry;
    },
    update(id, patch) {
      const entries = load();
      const i = entries.findIndex((e) => e.id === id);
      if (i === -1) return null;
      entries[i] = { ...entries[i], ...patch };
      save(entries);
      return entries[i];
    },
    settings(patch) {
      let s = readSettings();
      if (patch) {
        s = { ...s, ...patch };
        try {
          kv.setItem(SETTINGS_KEY, JSON.stringify(s));
        } catch {
          Object.assign(memSettings, patch);
        }
      }
      return s;
    },
    exportJSON() {
      return JSON.stringify({ entries: load(), exported: new Date().toISOString() }, null, 2);
    },
    importJSON(text) {
      const data = JSON.parse(text);
      if (!Array.isArray(data.entries)) throw new Error("bad backup: no entries[]");
      // Sanitize every element — a hand-edited or shared backup must never brick the app.
      const OUTCOMES = ["skipped", "downsized", "ordered"];
      const clean = data.entries
        .filter((e) => e && typeof e === "object" && !Array.isArray(e) && !Number.isNaN(new Date(e.ts).getTime()))
        .map((e) => ({
          id: String(e.id ?? newId()),
          ts: String(e.ts),
          hunger: Number(e.hunger) || 0,
          sensations: Array.isArray(e.sensations) ? e.sensations.map(String) : [],
          states: Array.isArray(e.states) ? e.states.map(String) : [],
          constraints: Array.isArray(e.constraints) ? e.constraints.map(String) : [],
          path: ["A", "B", "C", "D"].includes(e.path) ? e.path : "D",
          plannedItem: String(e.plannedItem ?? ""),
          plannedCost: Number.isFinite(Number(e.plannedCost)) && e.plannedCost !== null ? Number(e.plannedCost) : null,
          outcome: OUTCOMES.includes(e.outcome) ? e.outcome : null,
          saved: Math.max(0, Number(e.saved) || 0), // never let an edited backup produce "$-30"
        }));
      // save() is fail-soft; a silent failure here would report a restore that never happened.
      if (!save(clean)) throw new Error("could not persist import");
      return clean.length;
    },
    // CSV matching the validation sprint's sos_uses schema -> compute_report.py works on it.
    // ordered_anyway: "n" = didn't order, "d" = ordered but downsized (partial win),
    // "y" = ordered, "" = pause not yet logged. Text cells are sanitized (newlines
    // stripped, leading =+-@ neutralized against spreadsheet formula injection,
    // commas/quotes RFC-4180 quoted); numbers are emitted raw so they stay parseable.
    exportCSV(alias) {
      const cell = (v) => {
        if (typeof v === "number") return Number.isFinite(v) ? String(v) : "0";
        let s = String(v ?? "").replace(/[\r\n]+/g, " ");
        if (/^[=+\-@\t]/.test(s)) s = "'" + s;
        return /[",]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
      };
      // `source` is appended, never inserted: compute_report.py reads this with
      // csv.DictReader and looks fields up by name, so a trailing column is
      // backward-compatible with both the script and older exports.
      const head = "date,buyer_alias,hunger_0_10,path,responded_in_min,ordered_anyway,est_saved_CAD,source";
      const src = sanitizeSource(readSettings().source) || "";
      const lines = load().map((e) => {
        const d = new Date(e.ts);
        const pad = (n) => String(n).padStart(2, "0");
        const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const ordered = e.outcome === "skipped" ? "n" : e.outcome === "downsized" ? "d" : e.outcome ? "y" : "";
        return [date, cell(alias || "self"), cell(Number(e.hunger) || 0), cell(e.path), "", ordered,
          cell(Math.max(0, Number(e.saved) || 0)), cell(src)].join(",");
      });
      return [head, ...lines].join("\n");
    },
  };
}

export function mapBackend() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

// ---- stats (recovery-based only: pauses, deliberate choices, downsizes, money) ----

export function monthStats(entries, now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth();
  const inMonth = entries.filter((e) => {
    const d = new Date(e.ts);
    return d.getFullYear() === y && d.getMonth() === m;
  });
  const decided = inMonth.filter((e) => e.outcome);
  const kept = Math.max(0, Math.round(inMonth.reduce((s, e) => s + (Number(e.saved) || 0), 0) * 100) / 100);
  const hours = {};
  for (const e of inMonth) {
    const h = new Date(e.ts).getHours();
    hours[h] = (hours[h] || 0) + 1;
  }
  let topHour = null;
  for (const [h, n] of Object.entries(hours))
    if (topHour === null || n > hours[topHour]) topHour = Number(h);
  const paths = { A: 0, B: 0, C: 0, D: 0 };
  for (const e of inMonth) if (paths[e.path] !== undefined) paths[e.path] += 1;
  return {
    pauses: inMonth.length,
    deliberate: decided.length,
    deliberateRate: inMonth.length ? Math.round((100 * decided.length) / inMonth.length) : 0,
    downsizes: inMonth.filter((e) => e.outcome === "downsized").length,
    skipped: inMonth.filter((e) => e.outcome === "skipped").length,
    kept,
    topHour,
    paths,
  };
}
