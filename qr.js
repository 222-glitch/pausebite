// PauseBite QR encoder — byte mode, error-correction level L, versions 1-4.
// Zero dependencies, matching the rest of the app.
//
// Deliberately narrow scope: versions 1-4 at level L are all ONE data block, which
// removes block interleaving — the single largest source of correctness risk in a
// QR implementation — from this file entirely. That covers 78 bytes, which is ample
// for the tool URL plus a channel suffix. Longer input throws rather than silently
// producing a code that will not scan.
//
// Verified in tests/test_qr.mjs by three independent means:
//   (a) the GF(256) tables and the generator-polynomial coefficients are pinned
//       against the published ISO/IEC 18004 values,
//   (b) every produced matrix is decoded back and must equal its input, and
//   (c) the Reed-Solomon syndromes of the extracted codewords must be zero — a
//       check computed from the generator's ROOTS rather than from the encoder's
//       polynomial division, so it fails independently if the ECC bytes are wrong.

// ---- GF(256), primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D) ----
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  // Doubled so EXP[LOG[a] + LOG[b]] never needs a modulo (max index 254+254).
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
}

export const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
export const gfPow = (i) => EXP[((i % 255) + 255) % 255];
export const GF = { EXP, LOG };

// g(x) = product of (x - a^i) for i in [0, n). Coefficients high-order first,
// so g[0] is always 1 and synthetic division below can skip it.
export function generatorPoly(n) {
  let g = [1];
  for (let i = 0; i < n; i += 1) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j += 1) {
      next[j] ^= g[j]; //          g[j] * x
      next[j + 1] ^= gfMul(g[j], EXP[i]); // g[j] * a^i
    }
    g = next;
  }
  return g;
}

// The ecLen Reed-Solomon remainder bytes for `data`.
export function rsRemainder(data, ecLen) {
  const g = generatorPoly(ecLen);
  const buf = new Uint8Array(data.length + ecLen);
  buf.set(data, 0);
  for (let i = 0; i < data.length; i += 1) {
    const coef = buf[i];
    if (coef === 0) continue;
    for (let j = 1; j <= ecLen; j += 1) buf[i + j] ^= gfMul(g[j], coef);
  }
  return buf.slice(data.length);
}

// ---- version characteristics (ISO/IEC 18004 Table 9, level L, versions 1-4) ----
// Every one of these is a single data block, hence no interleaving. `rem` is the
// count of trailing remainder bits: 0 for version 1, 7 for versions 2-6.
export const VERSIONS = [
  { version: 1, size: 21, data: 19, ec: 7, rem: 0 },
  { version: 2, size: 25, data: 34, ec: 10, rem: 7 },
  { version: 3, size: 29, data: 55, ec: 15, rem: 7 },
  { version: 4, size: 33, data: 80, ec: 20, rem: 7 },
];

const utf8 = (text) => new TextEncoder().encode(text);

// Byte mode with an 8-bit character count is valid for versions 1-9, so the
// header is a fixed 12 bits across every version this file supports.
const HEADER_BYTES = 2;

export function pickVersion(byteLen) {
  const v = VERSIONS.find((c) => byteLen + HEADER_BYTES <= c.data);
  if (!v) {
    throw new Error(
      `qr: ${byteLen} bytes exceeds version 4-L capacity (${VERSIONS[VERSIONS.length - 1].data - HEADER_BYTES})`
    );
  }
  return v;
}

// ---- bit stream -> data codewords ----
function dataCodewords(bytes, cap) {
  const bits = [];
  const push = (value, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  push(0b0100, 4); // mode indicator: byte
  push(bytes.length, 8); // character count (versions 1-9)
  for (const b of bytes) push(b, 8);

  const capBits = cap * 8;
  // Terminator: up to four 0 bits, truncated if the capacity ends first.
  for (let i = 0; i < 4 && bits.length < capBits; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(cap);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    out[i / 8] = byte;
  }
  // Pad bytes alternate 0xEC / 0x11 to the end of the data capacity.
  for (let i = bits.length / 8; i < cap; i += 1) out[i] = i % 2 === bits.length / 8 % 2 ? 0xec : 0x11;
  return out;
}

// ---- matrix scaffolding ----
// `reserved` marks every function module (finders, separators, timing, alignment,
// format, dark module) so the data walk and the mask both skip them.
function blankMatrix(size) {
  return {
    size,
    mods: new Uint8Array(size * size),
    reserved: new Uint8Array(size * size),
    get(r, c) { return this.mods[r * size + c]; },
    set(r, c, v) { this.mods[r * size + c] = v ? 1 : 0; },
    isReserved(r, c) { return this.reserved[r * size + c] === 1; },
    reserve(r, c) { this.reserved[r * size + c] = 1; },
  };
}

function placeFinder(m, row, col) {
  // 7x7 finder plus its 1-module light separator, clipped to the matrix.
  for (let r = -1; r <= 7; r += 1) {
    for (let c = -1; c <= 7; c += 1) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || rr >= m.size || cc < 0 || cc >= m.size) continue;
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      const dark = r >= 0 && r <= 6 && c >= 0 && c <= 6 && ring !== 2;
      m.set(rr, cc, dark);
      m.reserve(rr, cc);
    }
  }
}

function placePatterns(m, spec) {
  const n = m.size;
  placeFinder(m, 0, 0);
  placeFinder(m, 0, n - 7);
  placeFinder(m, n - 7, 0);

  // Timing patterns: row 6 and column 6, dark on even coordinates.
  for (let i = 8; i <= n - 9; i += 1) {
    m.set(6, i, i % 2 === 0);
    m.reserve(6, i);
    m.set(i, 6, i % 2 === 0);
    m.reserve(i, 6);
  }

  // Versions 2-6 carry exactly one alignment pattern, centred at (n-7, n-7).
  if (spec.version > 1) {
    const cy = n - 7;
    for (let r = -2; r <= 2; r += 1) {
      for (let c = -2; c <= 2; c += 1) {
        const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
        m.set(cy + r, cy + c, dark);
        m.reserve(cy + r, cy + c);
      }
    }
  }

  // Dark module, always at (4*version + 9, 8).
  m.set(n - 8, 8, 1);
  m.reserve(n - 8, 8);

  // Reserve both format-information areas before the data walk.
  for (let i = 0; i <= 8; i += 1) {
    if (!m.isReserved(8, i)) m.reserve(8, i);
    if (!m.isReserved(i, 8)) m.reserve(i, 8);
  }
  // Copy 2 is 7 modules up column 8 from the bottom, then 8 along row 8 to the
  // right edge. The dark module already reserved above sits at (n-8, 8), directly
  // above the vertical run — it is NOT one of the 15 format modules.
  for (let i = 0; i < 7; i += 1) m.reserve(n - 1 - i, 8);
  for (let i = 0; i < 8; i += 1) m.reserve(8, n - 1 - i);
}

// BCH(15,5) format information, XOR-masked with 0b101010000010010 per the spec.
export function formatBits(eccBits, mask) {
  const data = (eccBits << 3) | mask;
  let v = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if (v & (1 << (i + 10))) v ^= 0x537 << i;
  }
  return ((data << 10) | v) ^ 0x5412;
}

function placeFormat(m, bits) {
  const n = m.size;
  const bit = (i) => (bits >> i) & 1;
  for (let i = 0; i <= 5; i += 1) m.set(8, i, bit(i));
  m.set(8, 7, bit(6));
  m.set(8, 8, bit(7));
  m.set(7, 8, bit(8));
  for (let i = 9; i <= 14; i += 1) m.set(14 - i, 8, bit(i));

  for (let i = 0; i <= 6; i += 1) m.set(n - 1 - i, 8, bit(i));
  for (let i = 7; i <= 14; i += 1) m.set(8, n - 15 + i, bit(i));
}

// The zigzag data walk: two-module columns, right to left, alternating direction,
// skipping the vertical timing pattern at column 6 and every reserved module.
// Exported so the test decoder can walk the identical path in reverse.
export function dataPath(m) {
  const n = m.size;
  const path = [];
  let upward = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col = 5; // column 6 is the timing pattern
    for (let k = 0; k < n; k += 1) {
      const row = upward ? n - 1 - k : k;
      for (const c of [col, col - 1]) {
        if (!m.isReserved(row, c)) path.push([row, c]);
      }
    }
    upward = !upward;
  }
  return path;
}

const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];
export const MASK_COUNT = MASKS.length;

// ISO/IEC 18004 section 8.8.2 penalty rules. Lowest total wins.
export function penalty(m) {
  const n = m.size;
  const at = (r, c) => m.get(r, c);
  let score = 0;

  // Rule 1: runs of 5+ identical modules in a row or column.
  for (let a = 0; a < n; a += 1) {
    for (const byRow of [true, false]) {
      let run = 1;
      for (let b = 1; b < n; b += 1) {
        const cur = byRow ? at(a, b) : at(b, a);
        const prev = byRow ? at(a, b - 1) : at(b - 1, a);
        if (cur === prev) {
          run += 1;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
  }

  // Rule 2: every 2x2 block of one colour.
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3;
    }
  }

  // Rule 3: the 1:1:3:1:1 finder-lookalike, either orientation, rows and columns.
  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let a = 0; a < n; a += 1) {
    for (let b = 0; b + 10 < n; b += 1) {
      for (const byRow of [true, false]) {
        let hitA = true;
        let hitB = true;
        for (let k = 0; k < 11; k += 1) {
          const v = byRow ? at(a, b + k) : at(b + k, a);
          if (v !== A[k]) hitA = false;
          if (v !== B[k]) hitB = false;
        }
        if (hitA) score += 40;
        if (hitB) score += 40;
      }
    }
  }

  // Rule 4: deviation of the dark-module proportion from 50%.
  let dark = 0;
  for (let i = 0; i < n * n; i += 1) dark += m.mods[i];
  const pct = (100 * dark) / (n * n);
  score += 10 * Math.floor(Math.abs(pct - 50) / 5);

  return score;
}

const ECC_L_BITS = 0b01; // level indicator for L

/**
 * Encode `text` as a QR matrix.
 * @returns {{size:number, mods:Uint8Array, version:number, mask:number,
 *            get:(r:number,c:number)=>number}} 1 = dark.
 */
export function qrMatrix(text) {
  const bytes = utf8(text);
  const spec = pickVersion(bytes.length);
  const data = dataCodewords(bytes, spec.data);
  const ec = rsRemainder(data, spec.ec);

  // Single block, so the final stream is simply data followed by ECC.
  const stream = new Uint8Array(spec.data + spec.ec);
  stream.set(data, 0);
  stream.set(ec, spec.data);

  const base = blankMatrix(spec.size);
  placePatterns(base, spec);
  const path = dataPath(base);
  // path length must equal the codeword bits plus the version's remainder bits;
  // a mismatch means the scaffolding is wrong, which would produce a dead code.
  const expected = stream.length * 8 + spec.rem;
  if (path.length !== expected) {
    throw new Error(`qr: data path ${path.length} != expected ${expected} (v${spec.version})`);
  }
  for (let i = 0; i < path.length; i += 1) {
    const [r, c] = path[i];
    // Remainder bits past the codeword stream stay light.
    const bit = i < stream.length * 8 ? (stream[i >> 3] >> (7 - (i & 7))) & 1 : 0;
    base.set(r, c, bit);
  }

  let best = null;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    const cand = blankMatrix(spec.size);
    cand.mods.set(base.mods);
    cand.reserved.set(base.reserved);
    for (let r = 0; r < spec.size; r += 1) {
      for (let c = 0; c < spec.size; c += 1) {
        if (!cand.isReserved(r, c) && MASKS[mask](r, c)) cand.set(r, c, cand.get(r, c) ^ 1);
      }
    }
    placeFormat(cand, formatBits(ECC_L_BITS, mask));
    const p = penalty(cand);
    if (!best || p < best.p) best = { p, mask, m: cand };
  }

  return {
    size: spec.size,
    mods: best.m.mods,
    version: spec.version,
    mask: best.mask,
    get(r, c) { return this.mods[r * this.size + c]; },
  };
}

// Reconstruct the reserved-module map for a size, so a decoder can identify
// which modules carry data without re-deriving the pattern layout.
export function reservedMapFor(version) {
  const spec = VERSIONS.find((v) => v.version === version);
  if (!spec) throw new Error(`qr: unknown version ${version}`);
  const m = blankMatrix(spec.size);
  placePatterns(m, spec);
  return m;
}
