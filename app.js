// PauseBite UI — screen router + SOS flow. Logic lives in triage.js / storage.js.
import { decidePath, buildIntervention, estimateSaved, SENSORY } from "./triage.js";
import { makeStore, monthStats, newId, sanitizeSource } from "./storage.js";
import { makeT } from "./i18n.js";
import { cardData, cardBlob, shareOrDownload } from "./share.js";

const store = makeStore(localStorage);
let lang = store.settings().lang || (String(navigator.language || "").startsWith("zh") ? "zh" : "en");
let t = makeT(lang);
const syncDocLang = () => { document.documentElement.lang = lang === "zh" ? "zh-Hant" : "en"; };
syncDocLang();

const $screen = document.getElementById("screen");
const $tabbar = document.getElementById("tabbar");
let sos = null; // in-flight SOS answers
let timerHandle = null;

// ---------- helpers ----------
const el = (html) => {
  const d = document.createElement("div");
  d.innerHTML = html.trim();
  return d.firstElementChild;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function show(node, { tabs = true, active = "home" } = {}) {
  if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  $screen.replaceChildren(node);
  $tabbar.hidden = !tabs;
  for (const b of $tabbar.querySelectorAll(".tab")) b.classList.toggle("active", b.dataset.nav === active);
  window.scrollTo(0, 0);
  // Focus the incoming heading so screen readers announce what the new screen is
  // (focusing the unnamed <main> announced nothing).
  const h = node.querySelector("h1, h2");
  if (h) { h.tabIndex = -1; h.focus(); } else { $screen.focus(); }
}

function chips(list, prefix, selected) {
  return `<div class="chips" role="group" aria-labelledby="q-title" aria-describedby="q-hint">${list
    .map((k) => `<button class="chip${selected.includes(k) ? " on" : ""}" data-k="${k}"
      aria-pressed="${selected.includes(k)}">${esc(t(prefix + k))}</button>`)
    .join("")}</div>`;
}
function wireChips(root, selected) {
  root.querySelectorAll(".chip").forEach((c) =>
    c.addEventListener("click", () => {
      const k = c.dataset.k;
      const i = selected.indexOf(k);
      i === -1 ? selected.push(k) : selected.splice(i, 1);
      c.classList.toggle("on");
      c.setAttribute("aria-pressed", String(i === -1));
    }));
}

// Assembled at runtime rather than written as a literal: this repo is public and a
// plain address in the source is free food for scrapers. That defeats naive
// harvesters only — it is obfuscation, not protection.
const CONTACT = ["tclinton222", "gmail.com"].join("@");

// General contact, distinct from the paid coach hand-off: no triage answers, no
// promised reply time, and available to everyone including free users. Carries the
// acquisition tag so a reply is traceable to the channel that produced it.
function contactMailto() {
  const src = sanitizeSource(store.settings().source);
  const body = src ? `\n\n---\n${t("source_label")}: ${src}` : "";
  return `mailto:${encodeURIComponent(CONTACT)}?subject=${encodeURIComponent(t("contact_subject"))}`
    + (body ? `&body=${encodeURIComponent(body)}` : "");
}

function contactRow() {
  return `<div class="row"><a class="btn linkbtn" href="${contactMailto()}">${esc(t("contact_btn"))}</a></div>`;
}

// The URL the share card encodes. Derived from location so it is correct on the
// deployed site, a custom domain, or a local server without a hardcoded host.
// ?s=card marks traffic that arrived because a user forwarded a card, which is the
// only signal that distinguishes word of mouth from a channel push.
function shareUrl() {
  const u = new URL(location.href);
  u.search = "?s=card";
  u.hash = "";
  return u.toString();
}

// First-touch acquisition tag. Never overwritten: the FIRST link a user arrived on
// is the acquisition source, and a later visit through a different link must not
// rewrite that history.
function captureSource() {
  const src = sanitizeSource(new URLSearchParams(location.search).get("s"));
  if (src && !store.settings().source) {
    store.settings({ source: src, sourceAt: new Date().toISOString() });
  }
}

// Comma-decimal keyboards produce "25,50"; thousands grouping produces "1,000".
function parseCost(value) {
  const raw = String(value).trim().replace(/[^0-9.,-]/g, "");
  const normalized = /^\d+,\d{1,2}$/.test(raw) ? raw.replace(",", ".") : raw.replace(/,/g, "");
  const c = parseFloat(normalized);
  return Number.isFinite(c) && c > 0 ? c : null;
}

// ---------- screens ----------
// Every un-logged pause inside 24h, oldest first, so a backlog actually drains
// (a single "last entry" check strands older ones forever). Excludes the pause
// that is still counting down — that one is resumable, not pending.
function pendingEntries() {
  const active = store.settings().activeSos;
  const liveId = active && Date.now() < active.endAt ? active.entryId : null;
  const cutoff = Date.now() - 24 * 3600 * 1000;
  return store.all().filter((e) => {
    if (e.outcome || e.id === liveId) return false;
    const ts = new Date(e.ts).getTime();
    return ts >= cutoff && ts <= Date.now();
  });
}

// A pause still counting down, if any — home offers to jump back into it.
function liveSos() {
  const active = store.settings().activeSos;
  if (!active || Date.now() >= active.endAt) return null;
  const entry = store.all().find((e) => e.id === active.entryId);
  return entry && !entry.outcome ? { active, entry } : null;
}

function homeScreen() {
  const s = monthStats(store.all());
  const pending = pendingEntries();
  const live = liveSos();
  const hourLabel = s.topHour === null ? "—"
    : t("hour_fmt", { h: String(s.topHour).padStart(2, "0"), h2: String((s.topHour + 1) % 24).padStart(2, "0") });
  // $0 is never informative here — a pause with no cost entered is still a win.
  const keptLabel = s.kept > 0 ? `$${s.kept}` : "—";
  const node = el(`<div>
    <div class="brand"><h1>${t("app_name")}<span class="dot">.</span></h1></div>
    <p class="tagline">${t("tagline")}</p>
    <button class="bigbtn" id="go">${t("cta_main")}</button>
    ${live ? `<div class="card"><div class="dim small">${t("live_title")}</div>
      <div class="row"><button class="btn" id="resume">${t("live_btn")}</button></div></div>` : ""}
    ${pending.length ? `<div class="card"><div class="dim small">${t("pending_title")}${
      pending.length > 1 ? ` (${pending.length})` : ""}</div>
      <div class="row"><button class="btn" id="pending">${t("pending_btn")}</button></div></div>` : ""}
    ${s.pauses === 0
      ? `<p class="dim">${t("stat_none")}</p>`
      : `<div class="statrow">
          <div class="card"><div class="stat-num">${keptLabel}</div><div class="dim small">${t("stat_kept")}</div></div>
          <div class="card"><div class="stat-num">${s.pauses}</div><div class="dim small">${t("stat_pauses")}</div></div>
          <div class="card"><div class="stat-num">${hourLabel}</div><div class="dim small">${t("stat_top")}</div></div>
        </div>`}
    <p class="disclaimer">${t("disclaimer")}</p>
  </div>`);
  let started = false;
  node.querySelector("#go").addEventListener("click", () => {
    if (started) return;
    started = true;
    sos = { hunger: 5, sensations: [], states: [], constraints: [], plannedItem: "", plannedCost: null };
    show(q1Screen(), { tabs: false });
  });
  if (live) node.querySelector("#resume").addEventListener("click", () =>
    show(interventionScreen(buildIntervention(live.active.path, live.entry), live.entry, live.active.endAt),
      { tabs: false }));
  if (pending.length) node.querySelector("#pending").addEventListener("click", () =>
    show(outcomeScreen(pending[0]), { tabs: false })); // oldest first — drains the backlog
  return node;
}

function q1Screen() {
  const node = el(`<div>
    <h2>${t("q1_title")}</h2><p class="dim">${t("q1_hint")}</p>
    <div class="slider-wrap">
      <div class="slider-val" id="val">${sos.hunger}</div>
      <input type="range" id="slider" min="0" max="10" step="1" value="${sos.hunger}"
        aria-label="${t("q1_title")}" />
    </div>
    <div class="row"><button class="btn" id="back">${t("back")}</button>
      <button class="btn primary" id="next">${t("next")}</button></div>
  </div>`);
  const slider = node.querySelector("#slider");
  slider.addEventListener("input", () => {
    sos.hunger = Number(slider.value);
    node.querySelector("#val").textContent = slider.value;
  });
  node.querySelector("#back").addEventListener("click", () => show(homeScreen()));
  node.querySelector("#next").addEventListener("click", () => show(q2Screen(), { tabs: false }));
  return node;
}

function multiScreen({ title, hint, list, prefix, selected, onBack, onNext }) {
  const node = el(`<div>
    <h2 id="q-title">${title}</h2><p class="dim" id="q-hint">${hint}</p>
    ${chips(list, prefix, selected)}
    <div class="row"><button class="btn" id="back">${t("back")}</button>
      <button class="btn primary" id="next">${t("next")}</button></div>
  </div>`);
  wireChips(node, selected);
  node.querySelector("#back").addEventListener("click", onBack);
  node.querySelector("#next").addEventListener("click", onNext);
  return node;
}

const q2Screen = () => multiScreen({
  title: t("q2_title"), hint: t("q2_hint"),
  list: [...SENSORY, "just_order"], prefix: "s_", selected: sos.sensations,
  onBack: () => show(q1Screen(), { tabs: false }),
  onNext: () => show(q3Screen(), { tabs: false }),
});
const q3Screen = () => multiScreen({
  title: t("q3_title"), hint: t("q3_hint"),
  list: ["postworkout", "stressed", "bored", "tired", "lonely", "foodcontent", "cantcook"],
  prefix: "st_", selected: sos.states,
  onBack: () => show(q2Screen(), { tabs: false }),
  onNext: () => show(q4Screen(), { tabs: false }),
});
const q4Screen = () => multiScreen({
  title: t("q4_title"), hint: t("q4_hint"),
  list: ["wait3", "wait10", "wait20", "havefood", "nofood", "sleep"],
  prefix: "c_", selected: sos.constraints,
  onBack: () => show(q3Screen(), { tabs: false }),
  onNext: () => show(q5Screen(), { tabs: false }),
});

function q5Screen() {
  const node = el(`<div>
    <h2>${t("q5_title")}</h2>
    <input class="textfield" id="item" placeholder="${t("q5_item_ph")}" value="${esc(sos.plannedItem)}" />
    <input class="textfield" id="cost" inputmode="decimal" placeholder="${t("q5_cost_ph")}"
      value="${sos.plannedCost ?? ""}" />
    <p class="dim small">${t("q5_optional")}</p>
    <div class="row"><button class="btn" id="back">${t("back")}</button>
      <button class="btn primary" id="next">${t("see_result")}</button></div>
  </div>`);
  let submitted = false;
  // No "skip" button: empty fields already mean "skipped" (parseCost("") -> null),
  // and a separate skip discarded whatever the user had typed.
  const done = () => {
    if (submitted) return;
    submitted = true;
    sos.plannedItem = node.querySelector("#item").value.trim();
    sos.plannedCost = parseCost(node.querySelector("#cost").value);
    startIntervention();
  };
  node.querySelector("#back").addEventListener("click", () => show(q4Screen(), { tabs: false }));
  node.querySelector("#next").addEventListener("click", done);
  return node;
}

function startIntervention() {
  const path = decidePath(sos);
  const spec = buildIntervention(path, sos);
  const entry = {
    id: newId(), ts: new Date().toISOString(), hunger: sos.hunger, sensations: sos.sensations,
    states: sos.states, constraints: sos.constraints, path,
    plannedItem: sos.plannedItem, plannedCost: sos.plannedCost, outcome: null, saved: 0,
  };
  store.add(entry);
  const endAt = Date.now() + spec.timerMin * 60 * 1000;
  store.settings({ activeSos: { entryId: entry.id, endAt, path } });
  show(interventionScreen(spec, entry, endAt), { tabs: false });
}

function interventionScreen(spec, entry, endAt) {
  const kept = monthStats(store.all()).kept;
  const node = el(`<div>
    <span class="pathtag">${t("path_label_" + spec.path)}</span>
    <h2>${t("path_" + spec.path)}</h2>
    <p>${t("path_" + spec.path + "_body")}</p>
    ${spec.sleepNote ? `<div class="note">${t("sleep_note")}</div>` : ""}
    ${spec.steps.length ? `<ol class="steps">${spec.steps.map((k) => `<li>${t(k)}</li>`).join("")}</ol>` : ""}
    ${spec.items.length ? `<ul class="items">${spec.items.map((k) => `<li>${t(k)}</li>`).join("")}</ul>` : ""}
    ${spec.path === "D" ? `<div class="card"><div class="dim small">${t("month_kept_now")}</div>
      <div class="stat-num">$${kept}</div></div>` : ""}
    <div class="timer" id="timerbox" role="timer">
      <div class="dim small" id="tlabel" role="status" aria-live="polite">${t("timer_running")}</div>
      <div class="timer-num" id="tnum" aria-hidden="true">--:--</div></div>
    ${store.settings().coachEmail
      ? `<div class="row"><button class="btn" id="coach">${t("coach_btn")}</button></div>` : ""}
    <div class="row"><button class="btn" id="leave">${t("leave_running")}</button>
      <button class="btn primary" id="outcome">${t("outcome_q")}</button></div>
  </div>`);
  const $num = node.querySelector("#tnum");
  const tick = () => {
    const left = Math.max(0, endAt - Date.now());
    const mm = String(Math.floor(left / 60000)).padStart(2, "0");
    const ss = String(Math.floor((left % 60000) / 1000)).padStart(2, "0");
    $num.textContent = `${mm}:${ss}`;
    if (left === 0) {
      node.querySelector("#timerbox").classList.add("timer-done");
      node.querySelector("#tlabel").textContent = t("timer_done");
      clearInterval(timerHandle); timerHandle = null;
    }
  };
  tick();
  // show() clears timerHandle synchronously after this function returns —
  // defer interval creation past that (P0 fix; see review finding app.js:189).
  queueMicrotask(() => {
    if (document.getElementById("tnum") === $num) timerHandle = setInterval(tick, 500);
  });
  // Leaving does NOT kill the pause — the timer keeps running and home offers
  // a resume card. (Destroying it here contradicted the reload-resume behaviour.)
  node.querySelector("#leave").addEventListener("click", () => show(homeScreen()));
  node.querySelector("#outcome").addEventListener("click", () => show(outcomeScreen(entry), { tabs: false }));
  // Paid-cohort only: hands the triage answers to a human by opening the user's
  // own mail app. No backend, no third-party form, nothing sent without them
  // pressing send. Hidden entirely until a coach email is set in Settings.
  const $coach = node.querySelector("#coach");
  if ($coach) $coach.addEventListener("click", () => {
    location.href = coachMailto(entry, spec);
  });
  return node;
}

// Build a pre-filled mailto: from an entry. Everything is encodeURIComponent'd —
// free-text plannedItem would otherwise break the URL on & or #.
export function coachMailto(entry, spec, to) {
  const label = (k) => t(k);
  const list = (arr, prefix) => (arr || []).map((k) => label(prefix + k)).join("、") || "—";
  const body = [
    `${t("q1_title")} ${entry.hunger}/10`,
    `${t("q2_title")} ${list(entry.sensations, "s_")}`,
    `${t("q3_title")} ${list(entry.states, "st_")}`,
    `${t("q4_title")} ${list(entry.constraints, "c_")}`,
    entry.plannedItem ? `${t("q5_title")} ${entry.plannedItem}` : "",
    entry.plannedCost ? `~$${entry.plannedCost}` : "",
    "",
    `${t("path_label_" + entry.path)} · ${spec ? spec.timerMin : ""}min`,
    new Date(entry.ts).toLocaleString(),
    // Which link brought this buyer in — the only way the acquisition channel
    // survives from the app on their phone back to whoever is coaching them.
    sanitizeSource(store.settings().source) ? `${t("source_label")}: ${store.settings().source}` : "",
  ].filter(Boolean).join("\n");
  const addr = to ?? store.settings().coachEmail ?? "";
  return `mailto:${encodeURIComponent(addr)}?subject=${encodeURIComponent(t("coach_subject"))}`
    + `&body=${encodeURIComponent(body)}`;
}

function outcomeScreen(entry) {
  const node = el(`<div>
    <h2>${t("outcome_q")}</h2>
    <p class="dim">${t("win_line")}</p>
    <div class="row"><button class="btn" data-o="skipped">${t("o_skipped")}</button></div>
    <div class="row"><button class="btn" data-o="downsized">${t("o_downsized")}</button></div>
    <div class="row"><button class="btn" data-o="ordered">${t("o_ordered")}</button></div>
    <div class="row"><button class="btn" id="later">${t("o_later")}</button></div>
  </div>`);
  node.querySelectorAll("[data-o]").forEach((b) =>
    b.addEventListener("click", () => {
      const outcome = b.dataset.o;
      const saved = estimateSaved(outcome, entry.plannedCost);
      const updated = store.update(entry.id, { outcome, saved }) || { ...entry, outcome, saved };
      store.settings({ activeSos: null });
      show(doneScreen(updated, saved), { tabs: false });
    }));
  node.querySelector("#later").addEventListener("click", () => {
    store.settings({ activeSos: null }); // stop resuming; home keeps it in the pending list
    show(homeScreen());
  });
  return node;
}

// The end of a pause is the highest-emotion moment this product produces, and until
// now it produced nothing forwardable — so a user who wanted to pass it on had only
// a bare URL to retype. This is the only screen a share belongs on.
//
// The card is encoded when the screen MOUNTS, never inside the click handler:
// awaiting canvas.toBlob on tap loses the user activation that navigator.share
// requires on iOS Safari, which then rejects with NotAllowedError.
function doneScreen(entry, saved) {
  // $0 is not a scoreboard zero — headline the win, not the number (review P2).
  const headline = saved > 0 ? `${t("saved_line")}: $${saved}` : t("o_counts");
  const data = cardData(entry, monthStats(store.all()), t);
  // Sharing is only the affirmative action when there was something to keep.
  // Offering it loudly right after "ordered anyway" would be tone-deaf.
  const shareIsPrimary = saved > 0;
  const node = el(`<div>
    <h2>${headline}</h2>
    <p class="dim">${t("win_line")}</p>
    <div class="row"><button class="btn${shareIsPrimary ? " primary" : ""}" id="share">${t("share_btn")}</button></div>
    <div class="row"><button class="btn${shareIsPrimary ? "" : " primary"}" id="home">${t("home")}</button></div>
    ${contactRow()}
  </div>`);

  const $share = node.querySelector("#share");
  let blob = null;
  $share.disabled = true;
  cardBlob(data, shareUrl())
    .then((b) => { blob = b; $share.disabled = false; })
    // No canvas support, no card — hide the control rather than leave a dead button.
    .catch(() => { $share.hidden = true; });

  let sharing = false;
  $share.addEventListener("click", async () => {
    if (!blob || sharing) return;
    sharing = true;
    $share.disabled = true;
    try {
      const how = await shareOrDownload(blob, {
        filename: "pausebite.png",
        text: `${data.label} ${data.headline} · ${data.footer}`,
      });
      // A download gives no OS-level confirmation, so say where the file went.
      if (how === "downloaded") $share.textContent = t("share_saved");
    } finally {
      sharing = false;
      $share.disabled = false;
    }
  });
  node.querySelector("#home").addEventListener("click", () => show(homeScreen()));
  return node;
}

function progressScreen() {
  const s = monthStats(store.all());
  const maxPath = Math.max(1, ...Object.values(s.paths));
  const bars = ["A", "B", "C", "D"].map((p) =>
    `<div class="dim small">${t("path_label_" + p)} · ${s.paths[p]}</div>
     <div class="bar"><i style="width:${(100 * s.paths[p]) / maxPath}%"></i></div>`).join("");
  const hourLabel = s.topHour === null ? "—"
    : t("hour_fmt", { h: String(s.topHour).padStart(2, "0"), h2: String((s.topHour + 1) % 24).padStart(2, "0") });
  return el(`<div>
    <h2>${t("progress_title")}</h2>
    <p class="dim">${t("p_hint")}</p>
    <div class="statrow">
      <div class="card"><div class="stat-num">${s.pauses}</div><div class="dim small">${t("p_pauses")}</div></div>
      <div class="card"><div class="stat-num">${s.deliberate}</div><div class="dim small">${t("p_deliberate")}</div></div>
    </div>
    <div class="statrow">
      <div class="card"><div class="stat-num">${s.downsizes}</div><div class="dim small">${t("p_downsizes")}</div></div>
      <div class="card"><div class="stat-num">${s.skipped}</div><div class="dim small">${t("p_skipped")}</div></div>
    </div>
    <div class="card"><div class="dim small">${t("p_kept")}</div>
      <div class="stat-num">${s.kept > 0 ? `$${s.kept}` : "—"}</div></div>
    <div class="card"><div class="dim small">${t("p_top")}</div><div class="stat-num">${hourLabel}</div></div>
    <div class="card"><div class="dim small">${t("p_paths")}</div>${bars}</div>
  </div>`);
}

function settingsScreen() {
  const alias = store.settings().alias || "";
  const node = el(`<div>
    <h2>${t("settings_title")}</h2>
    <div class="card">
      <button class="btn" id="lang">${t("lang_toggle")}</button>
    </div>
    <div class="card">
      <label class="dim small">${t("coach_label")}</label>
      <input class="textfield" id="coach-email" type="email" inputmode="email"
        placeholder="${t("coach_ph")}" value="${esc(store.settings().coachEmail || "")}" />
      <p class="dim small">${t("coach_hint")}</p>
    </div>
    <div class="card">
      <div class="dim small">${t("source_label")}: ${esc(sanitizeSource(store.settings().source) || t("source_none"))}</div>
      ${contactRow()}
      <p class="dim small">${t("contact_hint")}</p>
    </div>
    <div class="card">
      <label class="dim small">${t("alias_label")}</label>
      <input class="textfield" id="alias" placeholder="${t("alias_ph")}" value="${esc(alias)}" />
      <div class="row"><button class="btn" id="csv">${t("export_csv")}</button></div>
      <div class="row"><button class="btn" id="json">${t("export_json")}</button>
        <button class="btn" id="import">${t("import_json")}</button></div>
      <input type="file" id="file" accept="application/json" hidden />
    </div>
    <p class="disclaimer">${t("disclaimer")}</p>
  </div>`);
  const download = (name, text, type) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  node.querySelector("#lang").addEventListener("click", () => {
    lang = lang === "zh" ? "en" : "zh";
    store.settings({ lang });
    t = makeT(lang);
    syncDocLang();
    renderTabs();
    show(settingsScreen(), { active: "settings" });
  });
  node.querySelector("#alias").addEventListener("change", (e) => store.settings({ alias: e.target.value.trim() }));
  node.querySelector("#coach-email").addEventListener("change", (e) =>
    store.settings({ coachEmail: e.target.value.trim() }));
  node.querySelector("#csv").addEventListener("click", () =>
    download("pausebite_sos_uses.csv", store.exportCSV(store.settings().alias || "self"), "text/csv"));
  node.querySelector("#json").addEventListener("click", () =>
    download("pausebite_backup.json", store.exportJSON(), "application/json"));
  node.querySelector("#import").addEventListener("click", () => node.querySelector("#file").click());
  node.querySelector("#file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    e.target.value = ""; // allow re-picking the same file after a cancel
    try {
      const text = await f.text();
      const incoming = JSON.parse(text);
      if (!Array.isArray(incoming.entries)) throw new Error("bad backup");
      // Restore REPLACES everything — never do that silently.
      const current = store.all().length;
      if (current && !confirm(t("import_confirm", { n: incoming.entries.length, cur: current }))) return;
      const count = store.importJSON(text);
      alert(t("import_ok", { n: count }));
      show(settingsScreen(), { active: "settings" });
    } catch {
      alert(t("import_bad"));
    }
  });
  return node;
}

// ---------- tabs ----------
function renderTabs() {
  document.getElementById("tab-home").textContent = t("home");
  document.getElementById("tab-progress").textContent = t("progress");
  document.getElementById("tab-settings").textContent = t("settings");
}
$tabbar.addEventListener("click", (e) => {
  const nav = e.target.dataset?.nav;
  if (!nav) return;
  if (nav === "home") show(homeScreen());
  if (nav === "progress") show(progressScreen(), { active: "progress" });
  if (nav === "settings") show(settingsScreen(), { active: "settings" });
});

renderTabs();

// Resume an in-flight SOS after a reload/discard (mobile PWAs get killed in the
// background constantly — the 10–20 min wait must survive that).
function boot() {
  captureSource();
  const active = store.settings().activeSos;
  if (active) {
    const entry = store.all().find((e) => e.id === active.entryId);
    const fresh = Date.now() < active.endAt + 6 * 3600 * 1000;
    if (entry && !entry.outcome && fresh) {
      if (Date.now() < active.endAt) {
        // timer still running — put the user back where they were
        show(interventionScreen(buildIntervention(active.path, entry), entry, active.endAt),
          { tabs: false });
      } else {
        // timer already finished — don't show a dead 00:00 screen, ask the outcome
        store.settings({ activeSos: null });
        show(outcomeScreen(entry), { tabs: false });
      }
      return;
    }
    store.settings({ activeSos: null }); // stale — home's pending card handles logging
  }
  show(homeScreen());
}
boot();
