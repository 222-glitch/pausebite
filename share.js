// PauseBite share card — renders a result as a PNG the user can send anywhere.
//
// Why an image and not a link: the surfaces this product's users actually talk on
// strip or gate external URLs (小紅書 removes them; WeChat interstitials them in its
// in-app browser). An image survives, and a QR inside it is scannable by WeChat's own
// 長按識別 — so the card is the only share path that works end to end on those
// surfaces. Without it, the highest-emotion moment the product produces (seeing what
// tonight's pause kept) is a dead end with nothing forwardable.
//
// Design is inherited, not invented: the colours are the tokens from styles.css and
// the mark is the pause bar from icon-512.png, so a recipient who already has the app
// installed recognises it. Nothing here reveals what the user was going to order —
// plannedItem is free text and stays local.

import { qrMatrix } from "./qr.js";

export const CARD_SIZE = 1080;

// styles.css :root, reused verbatim. No new colour values.
const C = {
  bg: "#101418",
  card: "#1a2028",
  line: "#2c3844",
  text: "#eef3f7",
  dim: "#93a4b3",
  accent: "#4fd1a5",
};
const FONT = '-apple-system, "PingFang TC", "Microsoft JhengHei", "Segoe UI", sans-serif';

/**
 * Decide what the card says. Pure — no canvas, no DOM — so the rules below are
 * testable and the drawing code has no decisions left in it.
 *
 * "$0" is never the headline: a pause with no cost entered is still a win, and a
 * card reading $0 shames the sender out of ever posting it. Falls back to the
 * month's total, then to the pause count.
 */
export function cardData(entry, stats, t) {
  const saved = Math.max(0, Number(entry?.saved) || 0);
  const monthKept = Math.max(0, Number(stats?.kept) || 0);
  const pauses = Math.max(0, Number(stats?.pauses) || 0);

  let headline;
  let label;
  if (saved > 0) {
    headline = `$${saved}`;
    label = t("card_kept_tonight");
  } else if (monthKept > 0) {
    headline = `$${monthKept}`;
    label = t("card_kept_month");
  } else {
    headline = String(pauses || 1);
    label = t("card_pauses_month");
  }

  // The secondary line only earns its place when it adds something the headline
  // did not already say.
  const parts = [];
  if (saved > 0 && monthKept > 0) parts.push(t("card_month_line", { amount: `$${monthKept}` }));
  if (pauses > 0 && !(saved === 0 && monthKept === 0)) parts.push(t("card_pause_line", { n: pauses }));

  return {
    headline,
    label,
    sub: parts.join("  ·  "),
    // Brand and promise are drawn as two lines, not one: measured against the real
    // font, the combined English string is 925px against 904px of usable card width,
    // so a single footer line overflows before a QR is even placed beside it.
    brand: t("card_brand"),
    promise: t("card_promise"),
    footer: t("card_footer"), // single-line form, used for the share sheet's text
  };
}

// A rounded rectangle path, for the QR panel.
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// The pause bar from the app icon. Ratios carried over unchanged so the card and
// the installed icon read as the same product.
function drawMark(ctx, cx, cy, barHeight) {
  const bw = (barHeight / 2.6) * 0.8;
  const gap = bw * 0.8;
  ctx.fillStyle = C.accent;
  ctx.fillRect(cx - gap / 2 - bw, cy - barHeight / 2, bw, barHeight);
  ctx.fillRect(cx + gap / 2, cy - barHeight / 2, bw, barHeight);
}

/**
 * Draw the QR as DARK modules on a LIGHT panel with the spec's 4-module quiet zone.
 * A light-on-dark QR is what a dark theme invites and many scanners refuse to read,
 * so the panel is deliberately inverted against the rest of the card.
 * @returns the panel's actual pixel size.
 */
const QUIET = 4; // modules of light margin the spec requires on every side

/**
 * Geometry for a QR panel, without drawing it — the panel's width depends on the
 * URL's length (via its QR version), so the card's text column has to be laid out
 * against the real number rather than a guess.
 */
export function qrPanelGeometry(text, target) {
  const qr = qrMatrix(text);
  const span = qr.size + QUIET * 2;
  // The panel has rounded corners, so it must be BIGGER than the quiet zone. Sizing
  // it to the quiet zone exactly lets each corner arc clip into that margin and leave
  // dark card showing precisely where a scanner needs light — and the resulting
  // failure is silent. An extra `radius` of light padding on every side fixes it,
  // which is why the divisor is span + 4 rather than span.
  const module = Math.max(1, Math.floor(target / (span + 4)));
  const radius = module * 2;
  return { qr, span, module, radius, panel: span * module + radius * 2 };
}

export function drawQR(ctx, text, x, y, target) {
  const { qr, span, module, radius, panel } = qrPanelGeometry(text, target);

  ctx.fillStyle = "#ffffff";
  roundRect(ctx, x, y, panel, panel, radius);
  ctx.fill();

  const ox = x + radius;
  const oy = y + radius;
  ctx.fillStyle = C.bg;
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.get(r, c)) {
        ctx.fillRect(ox + (c + QUIET) * module, oy + (r + QUIET) * module, module, module);
      }
    }
  }
  return panel;
}

/** Render the whole card onto a 1080x1080 canvas context. */
export function drawCard(ctx, data, url) {
  const S = CARD_SIZE;
  const PAD = 88;

  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, S, S);

  drawMark(ctx, PAD + 34, PAD + 40, 80);

  ctx.textBaseline = "alphabetic";
  const HEAD_Y = 510;
  const LABEL_GAP = 28;

  // The label's baseline is DERIVED from measured metrics, not fixed. A "$" at 800
  // weight and 200px rises far above the digits, and an English label carries
  // descenders ("Kept tonight" has a p and a g) — with both baselines hardcoded the
  // two boxes overlapped by 2px, which is invisible until you measure it. Deriving
  // the position keeps the clearance true for any string, font fallback or size.
  ctx.font = `800 200px ${FONT}`;
  const headAscent = ctx.measureText(data.headline).actualBoundingBoxAscent;
  ctx.font = `400 40px ${FONT}`;
  const labelDescent = ctx.measureText(data.label).actualBoundingBoxDescent;

  ctx.fillStyle = C.dim;
  ctx.fillText(data.label, PAD, HEAD_Y - headAscent - LABEL_GAP - labelDescent);

  // The headline is the only element allowed to be loud.
  ctx.fillStyle = C.accent;
  ctx.font = `800 200px ${FONT}`;
  ctx.fillText(data.headline, PAD, HEAD_Y);

  if (data.sub) {
    ctx.fillStyle = C.text;
    ctx.font = `400 40px ${FONT}`;
    ctx.fillText(data.sub, PAD, 600);
  }

  // Hairline above the footer block, using the same divider token as the UI.
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, 700);
  ctx.lineTo(S - PAD, 700);
  ctx.stroke();

  // The QR is placed first and the text column is sized against what it actually
  // returned — the panel's width varies with the URL's length (and so its QR
  // version), so a hardcoded column would collide on longer URLs.
  const QR_TOP = 744;
  const QR_TARGET = 300;
  const { panel } = qrPanelGeometry(url, QR_TARGET);
  drawQR(ctx, url, S - PAD - panel, QR_TOP, QR_TARGET);
  const colRight = S - PAD - panel - 40; // 40px gutter between text and panel

  // Vertically centre the text column against the panel.
  const mid = QR_TOP + panel / 2;
  ctx.fillStyle = C.text;
  ctx.font = `700 52px ${FONT}`;
  ctx.fillText(data.brand, PAD, mid - 42, colRight - PAD);

  ctx.fillStyle = C.dim;
  ctx.font = `400 34px ${FONT}`;
  ctx.fillText(data.promise, PAD, mid + 16, colRight - PAD);

  // The URL is printed as well as encoded: the QR covers WeChat's 長按識別, the text
  // covers anyone looking at a screenshot of a screenshot. The tracking query is
  // deliberately NOT printed — it is noise to a human and it is already in the QR.
  ctx.font = `400 32px ${FONT}`;
  ctx.fillText(url.replace(/^https?:\/\//, "").replace(/\?.*$/, ""), PAD, mid + 74, colRight - PAD);

  return { panel, colRight };
}

/** Render to a PNG Blob. Rejects if the canvas cannot be encoded. */
export function cardBlob(data, url) {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_SIZE;
  canvas.height = CARD_SIZE;
  drawCard(canvas.getContext("2d"), data, url);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))), "image/png");
  });
}

/**
 * Hand the PNG to the OS share sheet, falling back to a download.
 *
 * The blob MUST already exist when this is called. Awaiting canvas encoding inside
 * the click handler loses the user-activation that navigator.share requires on iOS
 * Safari, which fails with NotAllowedError — so app.js renders the card when the
 * screen mounts and this only ever receives a ready blob.
 *
 * No URL is put in the share text: the link lives in the QR, and some target
 * surfaces strip or penalise pasted links.
 *
 * @returns "shared" | "cancelled" | "downloaded"
 */
export async function shareOrDownload(blob, { filename, text }) {
  const file = new File([blob], filename, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({ files: [file], text });
      return "shared";
    } catch (err) {
      // A dismissed share sheet is a normal outcome, not a failure to route around.
      if (err && (err.name === "AbortError" || err.name === "NotAllowedError")) return "cancelled";
      // Anything else (unsupported target, transient platform error) falls through.
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
  return "downloaded";
}
