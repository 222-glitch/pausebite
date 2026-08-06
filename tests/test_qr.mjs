// Run: node app/tests/test_qr.mjs
//
// A QR code cannot be checked by looking at it, and no QR library is installed on
// this machine, so correctness is established three independent ways:
//
//   1. PINNING — the GF(256) tables and the generator-polynomial coefficients are
//      asserted against the published ISO/IEC 18004 values. If the field arithmetic
//      is wrong, this fails before anything else runs.
//   2. ROUND TRIP — a decoder written here walks the matrix back to the input string.
//      It learns the mask by reading the format information OUT OF THE MATRIX rather
//      than from the encoder's return value, so a placement or masking bug surfaces.
//   3. SYNDROMES — the extracted codewords are evaluated at the generator's ROOTS.
//      A valid Reed-Solomon codeword yields zero at every root. This uses the roots
//      directly, never the encoder's synthetic division, so wrong ECC bytes fail here
//      even though the round trip (which only reads the data half) would still pass.
//
// (3) is the check that keeps (2) from being circular: the round trip alone would
// happily accept a code with corrupt error correction, which a real scanner rejects.

import assert from "node:assert/strict";
import {
  qrMatrix, generatorPoly, rsRemainder, gfMul, gfPow, GF,
  VERSIONS, pickVersion, formatBits, dataPath, reservedMapFor, penalty, MASK_COUNT,
} from "../qr.js";

let n = 0;
function t(name, fn) {
  fn();
  n += 1;
  console.log(`ok ${n} - ${name}`);
}

// ---------- 1. pinning ----------

t("GF(256) is built on the primitive polynomial 0x11D", () => {
  assert.equal(GF.EXP[0], 1);
  assert.equal(GF.EXP[1], 2);
  // a^8 = a^4 + a^3 + a^2 + 1 = 0b00011101 once x^8 wraps via 0x11D
  assert.equal(GF.EXP[8], 0x1d);
  assert.equal(GF.EXP[254], 142);
  // exp and log are inverse across the whole multiplicative group
  for (let i = 0; i < 255; i += 1) assert.equal(GF.LOG[GF.EXP[i]], i);
  // the doubled tail makes EXP[LOG[a]+LOG[b]] safe without a modulo
  for (let i = 255; i < 512; i += 1) assert.equal(GF.EXP[i], GF.EXP[i - 255]);
});

t("GF multiplication has the field's required properties", () => {
  assert.equal(gfMul(0, 123), 0);
  assert.equal(gfMul(123, 0), 0);
  assert.equal(gfMul(1, 123), 123);
  // commutative, associative, and every nonzero element has an inverse
  for (const [a, b, c] of [[2, 3, 5], [17, 200, 7], [255, 128, 33]]) {
    assert.equal(gfMul(a, b), gfMul(b, a));
    assert.equal(gfMul(gfMul(a, b), c), gfMul(a, gfMul(b, c)));
  }
  for (let a = 1; a < 256; a += 1) {
    const inv = gfPow(255 - GF.LOG[a]);
    assert.equal(gfMul(a, inv), 1);
  }
});

t("generator polynomials match the published ISO/IEC 18004 coefficients", () => {
  // Coefficients expressed as alpha exponents, high-order term first.
  const PUBLISHED = {
    7: [0, 87, 229, 146, 149, 238, 102, 21],
    10: [0, 251, 67, 46, 61, 118, 70, 64, 94, 32, 45],
    15: [0, 8, 183, 61, 91, 202, 37, 51, 58, 58, 237, 140, 124, 5, 99, 105],
    20: [0, 17, 60, 79, 50, 61, 163, 26, 187, 202, 180, 221, 225, 83, 239, 156, 164,
      212, 212, 188, 190],
  };
  for (const [len, expected] of Object.entries(PUBLISHED)) {
    const g = generatorPoly(Number(len));
    assert.equal(g.length, Number(len) + 1, `g(x) degree for ${len} EC codewords`);
    assert.equal(g[0], 1, "leading coefficient is 1 so synthetic division can skip it");
    assert.deepEqual(g.map((v) => GF.LOG[v]), expected, `generator for ${len} EC codewords`);
  }
});

t("the four EC lengths this encoder uses are exactly the ones pinned above", () => {
  // If a version table is ever edited, this fails rather than silently running
  // an unpinned generator polynomial.
  assert.deepEqual([...new Set(VERSIONS.map((v) => v.ec))].sort((a, b) => a - b), [7, 10, 15, 20]);
});

t("format information is a valid BCH(15,5) codeword", () => {
  for (let mask = 0; mask < MASK_COUNT; mask += 1) {
    const bits = formatBits(0b01, mask);
    assert.ok(bits >= 0 && bits < 1 << 15, "15 bits wide");
    // Un-XOR, then the BCH remainder over the generator 0x537 must be zero.
    let v = bits ^ 0x5412;
    assert.equal(v >> 10, (0b01 << 3) | mask, "data bits survive the round trip");
    for (let i = 4; i >= 0; i -= 1) if (v & (1 << (i + 10))) v ^= 0x537 << i;
    assert.equal(v & 0x3ff, 0, `BCH remainder is zero for mask ${mask}`);
  }
  // The all-zero data word must still produce the spec's nonzero pattern, which
  // is the whole point of the 0x5412 mask.
  assert.notEqual(formatBits(0, 0), 0);
});

// ---------- version selection ----------

t("version selection is driven by capacity, and overflow throws", () => {
  // 2 bytes of header (4-bit mode + 8-bit count) come out of the data capacity.
  assert.equal(pickVersion(17).version, 1);
  assert.equal(pickVersion(19).version, 2, "19 + 2 header > 19 data codewords");
  assert.equal(pickVersion(32).version, 2);
  assert.equal(pickVersion(33).version, 3);
  assert.equal(pickVersion(53).version, 3);
  assert.equal(pickVersion(54).version, 4);
  assert.equal(pickVersion(78).version, 4);
  assert.throws(() => pickVersion(79), /exceeds version 4-L capacity/);
  assert.throws(() => qrMatrix("x".repeat(200)), /exceeds version 4-L capacity/);
});

t("every version's data path length equals its codeword bits plus remainder bits", () => {
  // qrMatrix throws on a mismatch; assert it directly too so a scaffolding change
  // is attributed to the layout rather than to whichever payload happened to run.
  for (const spec of VERSIONS) {
    const scaffold = reservedMapFor(spec.version);
    assert.equal(scaffold.size, spec.size);
    assert.equal(dataPath(scaffold).length, (spec.data + spec.ec) * 8 + spec.rem,
      `version ${spec.version} usable modules`);
  }
});

// ---------- 2 + 3. decoder, round trip, syndromes ----------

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

// Read the 15 format bits back out of the first copy (around the top-left finder).
function readFormat(qr) {
  const bit = (r, c) => qr.get(r, c);
  let bits = 0;
  const put = (i, v) => { bits |= v << i; };
  for (let i = 0; i <= 5; i += 1) put(i, bit(8, i));
  put(6, bit(8, 7));
  put(7, bit(8, 8));
  put(8, bit(7, 8));
  for (let i = 9; i <= 14; i += 1) put(i, bit(14 - i, 8));
  return bits;
}

// The second copy, around the bottom-left and top-right finders: 7 modules up
// column 8 from the bottom edge, then 8 along row 8 to the right edge.
function readFormat2(qr) {
  const n = qr.size;
  let bits = 0;
  for (let i = 0; i <= 6; i += 1) bits |= qr.get(n - 1 - i, 8) << i;
  for (let i = 7; i <= 14; i += 1) bits |= qr.get(8, n - 15 + i) << i;
  return bits;
}

// Independent decoder: derives the version from the size, learns the mask from the
// matrix, un-masks, walks the same zigzag, and reassembles the codewords.
function extractCodewords(qr) {
  const version = (qr.size - 17) / 4;
  const spec = VERSIONS.find((v) => v.version === version);
  assert.ok(spec, `size ${qr.size} maps to a known version`);

  const raw = readFormat(qr);
  let fmt = raw ^ 0x5412;
  for (let i = 4; i >= 0; i -= 1) if (fmt & (1 << (i + 10))) fmt ^= 0x537 << i;
  assert.equal(fmt & 0x3ff, 0, "format info read off the matrix is a valid BCH codeword");
  const data5 = (raw ^ 0x5412) >> 10;
  assert.equal(data5 >> 3, 0b01, "error-correction level L is recorded in the matrix");
  const mask = data5 & 7;

  const scaffold = reservedMapFor(version);
  const path = dataPath(scaffold);
  const bits = path.map(([r, c]) => qr.get(r, c) ^ (MASKS[mask](r, c) ? 1 : 0));

  const total = spec.data + spec.ec;
  const stream = new Uint8Array(total);
  for (let i = 0; i < total * 8; i += 1) {
    if (bits[i]) stream[i >> 3] |= 1 << (7 - (i & 7));
  }
  // Remainder bits past the codewords must be light.
  for (let i = total * 8; i < path.length; i += 1) {
    assert.equal(bits[i], 0, "remainder bit is light");
  }
  return { spec, stream, mask };
}

// Evaluate the received polynomial at each generator root. Zero everywhere means a
// valid Reed-Solomon codeword. Computed from the roots, not from the encoder.
function syndromes(stream, ecLen) {
  const out = [];
  for (let i = 0; i < ecLen; i += 1) {
    const x = gfPow(i);
    let s = 0;
    for (const byte of stream) s = gfMul(s, x) ^ byte;
    out.push(s);
  }
  return out;
}

function decodeText(qr) {
  const { spec, stream } = extractCodewords(qr);

  assert.deepEqual(syndromes(stream, spec.ec), new Array(spec.ec).fill(0),
    "Reed-Solomon syndromes are all zero");

  let bitPos = 0;
  const take = (len) => {
    let v = 0;
    for (let i = 0; i < len; i += 1, bitPos += 1) {
      v = (v << 1) | ((stream[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
    }
    return v;
  };
  assert.equal(take(4), 0b0100, "mode indicator is byte mode");
  const count = take(8);
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) bytes[i] = take(8);
  return new TextDecoder().decode(bytes);
}

const PAYLOADS = [
  "https://222-glitch.github.io/pausebite/",
  "https://222-glitch.github.io/pausebite/?s=card",
  "https://222-glitch.github.io/pausebite/?s=rest01",
  "HELLO WORLD",
  "a", // shortest realistic input, version 1
  "x".repeat(78), // exactly the version 4-L ceiling
  "慢點點", // multi-byte UTF-8 must survive byte mode
];

for (const payload of PAYLOADS) {
  const label = payload.length > 34 ? `${payload.slice(0, 31)}...` : payload;
  t(`round trip + zero syndromes: ${label}`, () => {
    const qr = qrMatrix(payload);
    assert.equal(decodeText(qr), payload);
  });
}

t("both format-information copies carry identical bits", () => {
  // The decoder above reads only copy 1, so a wrong bit order or geometry in copy 2
  // would round-trip fine here and still fail in a real scanner that reads either.
  for (const payload of PAYLOADS) {
    const qr = qrMatrix(payload);
    assert.equal(readFormat2(qr), readFormat(qr), `copies disagree for ${payload.slice(0, 24)}`);
  }
});

t("the encoder's reported mask is the one actually written into the matrix", () => {
  // Guards against the format bits and the applied mask drifting apart, which
  // would leave a matrix that decodes here but not in a real scanner.
  for (const payload of PAYLOADS) {
    const qr = qrMatrix(payload);
    assert.equal(extractCodewords(qr).mask, qr.mask, payload.slice(0, 20));
    assert.ok(qr.mask >= 0 && qr.mask < MASK_COUNT);
  }
});

t("a single flipped data module breaks the syndromes", () => {
  // Proves the syndrome check has teeth: if it passed unconditionally, every
  // guarantee above would be vacuous.
  const qr = qrMatrix("https://222-glitch.github.io/pausebite/?s=card");
  const scaffold = reservedMapFor(qr.version);
  const [r, c] = dataPath(scaffold)[40];
  qr.mods[r * qr.size + c] ^= 1;
  const { spec, stream } = extractCodewords(qr);
  assert.notDeepEqual(syndromes(stream, spec.ec), new Array(spec.ec).fill(0));
});

// ---------- structure a scanner depends on ----------

t("finder patterns, separators, timing patterns and the dark module are correct", () => {
  for (const spec of VERSIONS) {
    const qr = qrMatrix("x".repeat(Math.min(spec.data - 2, 40)));
    if (qr.version !== spec.version) continue; // payload landed on a smaller version
    const n = qr.size;
    const corners = [[0, 0], [0, n - 7], [n - 7, 0]];
    for (const [br, bc] of corners) {
      for (let r = 0; r < 7; r += 1) {
        for (let c = 0; c < 7; c += 1) {
          const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
          assert.equal(qr.get(br + r, bc + c), ring === 2 ? 0 : 1,
            `v${spec.version} finder at ${br},${bc} module ${r},${c}`);
        }
      }
    }
    // Separators: the light row/column between each finder and the data region.
    for (let i = 0; i < 8; i += 1) {
      assert.equal(qr.get(7, i), 0, "top-left separator row");
      assert.equal(qr.get(i, 7), 0, "top-left separator column");
    }
    // Timing patterns alternate, dark on even coordinates.
    for (let i = 8; i <= n - 9; i += 1) {
      assert.equal(qr.get(6, i), i % 2 === 0 ? 1 : 0, "horizontal timing");
      assert.equal(qr.get(i, 6), i % 2 === 0 ? 1 : 0, "vertical timing");
    }
    assert.equal(qr.get(n - 8, 8), 1, "dark module");
    if (spec.version > 1) {
      const cy = n - 7;
      assert.equal(qr.get(cy, cy), 1, "alignment centre");
      assert.equal(qr.get(cy - 1, cy), 0, "alignment inner ring is light");
      assert.equal(qr.get(cy - 2, cy), 1, "alignment outer ring is dark");
    }
  }
});

t("mask selection actually minimises the penalty score", () => {
  // Recompute every candidate independently and confirm the encoder picked the best.
  const payload = "https://222-glitch.github.io/pausebite/?s=card";
  const qr = qrMatrix(payload);
  const chosen = penalty(qr);
  const scaffold = reservedMapFor(qr.version);
  const reserved = scaffold.reserved;
  // Reconstruct the unmasked matrix, then score all eight masks.
  const unmasked = new Uint8Array(qr.mods);
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (!reserved[r * qr.size + c] && MASKS[qr.mask](r, c)) unmasked[r * qr.size + c] ^= 1;
    }
  }
  for (let mask = 0; mask < MASK_COUNT; mask += 1) {
    const cand = {
      size: qr.size,
      mods: new Uint8Array(unmasked),
      get(r, c) { return this.mods[r * this.size + c]; },
    };
    for (let r = 0; r < qr.size; r += 1) {
      for (let c = 0; c < qr.size; c += 1) {
        if (!reserved[r * qr.size + c] && MASKS[mask](r, c)) cand.mods[r * qr.size + c] ^= 1;
      }
    }
    // Format bits differ per mask; write them so the comparison is apples to apples.
    const bits = formatBits(0b01, mask);
    const bit = (i) => (bits >> i) & 1;
    const set = (r, c, v) => { cand.mods[r * qr.size + c] = v; };
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i <= 14; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i <= 7; i += 1) set(qr.size - 1 - i, 8, bit(i));
    for (let i = 8; i <= 14; i += 1) set(8, qr.size - 15 + i, bit(i));
    assert.ok(penalty(cand) >= chosen,
      `mask ${mask} scored ${penalty(cand)} < chosen ${chosen}`);
  }
});

t("rsRemainder produces the right number of bytes and is deterministic", () => {
  const data = new Uint8Array([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17, 236, 17, 236]);
  const a = rsRemainder(data, 7);
  const b = rsRemainder(data, 7);
  assert.equal(a.length, 7);
  assert.deepEqual([...a], [...b]);
  // Appending the remainder must give a codeword the roots annihilate.
  const stream = new Uint8Array([...data, ...a]);
  assert.deepEqual(syndromes(stream, 7), new Array(7).fill(0));
});

console.log(`\n${n} QR tests passed`);
