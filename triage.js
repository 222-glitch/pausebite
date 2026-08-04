// PauseBite triage engine — pure logic, no DOM. Mirrors templates.md rules.
// Paths: A 真餓 / B 感官 / C 情緒 / D 習慣. Priority on conflict: A > C > B > D.

export const SENSORY = ["crispy", "salty", "rich", "spicy", "meaty", "sweet"];
export const EMO_STATES = ["stressed", "tired", "lonely"];
export const HABIT_STATES = ["bored", "cantcook"];

export const TIMER_MIN = { A: 12, B: 20, C: 10, D: 10 };

// answers = { hunger:0-10, sensations:[], states:[], constraints:[] }
export function decidePath(a) {
  const sens = (a.sensations || []).filter((s) => SENSORY.includes(s));
  const eligA = a.hunger >= 7;
  const eligC = a.hunger <= 4 && (a.states || []).some((s) => EMO_STATES.includes(s));
  const eligB = a.hunger <= 4 && sens.length > 0;
  const eligD =
    (a.states || []).some((s) => HABIT_STATES.includes(s)) ||
    (a.sensations || []).includes("just_order");
  if (eligA) return "A";
  if (eligC) return "C";
  if (eligB) return "B";
  if (eligD) return "D";
  // Nothing eligible (typically hunger 5-6): feed-first is the safe default when
  // leaning hungry; otherwise treat as habit-style delay.
  return a.hunger >= 5 ? "A" : "D";
}

// Sensation -> home alternatives (templates.md sensory-match table), i18n keys.
const SENSE_ALTS = {
  crispy: ["alt_popcorn", "alt_wedges", "alt_airfried_thigh", "alt_chickpeas"],
  salty: ["alt_popcorn", "alt_seaweed", "alt_wedges", "alt_soup_spicy"],
  rich: ["alt_cheese_toast", "alt_airfried_thigh", "alt_tofu_pan"],
  spicy: ["alt_soup_spicy", "alt_spicy_thigh", "alt_seaweed"],
  meaty: ["alt_airfried_thigh", "alt_spicy_thigh", "alt_tofu_pan"],
  sweet: ["alt_toast_fruit", "alt_popcorn"],
};

const BASE_MEALS = ["meal_egg_rice", "meal_shake_banana_toast", "meal_chicken_rice", "meal_sandwich_fruit"];
const NOFOOD_MEALS = ["meal_yogurt", "meal_bread_pb", "meal_noodle_half"];
const EMO_TOOLS = ["tool_shower", "tool_walk", "tool_tea", "tool_brush", "tool_call"];

// Build the intervention spec the UI renders for a decided path.
export function buildIntervention(path, a) {
  const cons = a.constraints || [];
  const spec = { path, timerMin: TIMER_MIN[path], sleepNote: cons.includes("sleep"), steps: [] };
  if (path === "A") {
    spec.items = cons.includes("nofood") ? NOFOOD_MEALS : BASE_MEALS;
  } else if (path === "B") {
    const picked = (a.sensations || []).filter((s) => SENSORY.includes(s));
    const keys = [];
    for (const s of picked.length ? picked : ["crispy"])
      for (const k of SENSE_ALTS[s] || []) if (!keys.includes(k)) keys.push(k);
    spec.items = keys.slice(0, 4);
  } else if (path === "C") {
    spec.steps = ["c_step_leave", "c_step_breathe", "c_step_name", "c_step_pick"];
    spec.items = EMO_TOOLS;
  } else {
    spec.items = []; // D: timer + money-kept positive frame (no spend-shaming)
  }
  return spec;
}

// Outcome -> estimated CAD kept. Conservative: downsized keeps ~40% of planned cost.
export function estimateSaved(outcome, plannedCost) {
  const cost = Number(plannedCost);
  if (!Number.isFinite(cost) || cost <= 0) return 0;
  if (outcome === "skipped") return Math.round(cost * 100) / 100;
  if (outcome === "downsized") return Math.round(cost * 0.4 * 100) / 100;
  return 0; // ordered deliberately — still a win, just not a money one
}
