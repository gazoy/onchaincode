// Byzantine — the contract's network and drawing, in JavaScript.
//
// This is a port of fl/reference.py and fl/render_reference.py, which are the specification
// the contract matches byte for byte. The page draws every mosaic with this code from the
// published weights, instead of reading each image from the chain: reading one image costs up
// to 11.91 million gas, and a public endpoint may refuse it. The weights themselves cannot be
// faked: they are the code of the weight store, and their SHA-256 is fixed in the contract.
//
// Integer arithmetic only, as in the reference. Every division here has operands far below
// 2^53 and a divisor that is never zero, so truncating a double division is exact.
// Tested against the contract's own output for all 100 clients, both looks, in
// website/test/t_port.js. The page's inline copy must be these exact bytes
// (website/test/t_inline.js).
var PORT = (function () {
  "use strict";

  // ---- fl/reference.py ----
  var T = 46, NB = 10, IN = 5, H = 8, P = 129, S1 = 7, S2 = 7, S3 = 5;
  var TANH = [], SIN = [];
  for (var k = 0; k < 256; k++) {
    TANH.push(Math.round(127 * Math.tanh((k - 128) / 32)));
    SIN.push(Math.round(127 * Math.sin((k - 128) / 32)));
  }

  function tdiv(a, b) { return Math.trunc(a / b); }          // truncates toward zero, as EVM SDIV
  function clip8(v) { return v < -128 ? -128 : v > 127 ? 127 : v; }
  function isqrt(n) {                                        // exact floor square root
    if (n < 2) return n;
    var r = Math.floor(Math.sqrt(n));
    while (r * r > n) r--;
    while ((r + 1) * (r + 1) <= n) r++;
    return r;
  }
  function coord(i) { return tdiv((2 * i + 1 - T) * 127, T); }
  function features(i, j) {
    var x = coord(j), y = coord(i), r2 = x * x + y * y;
    var r = isqrt(Math.floor(r2 / 2));
    var num = x * x * x * x - 6 * x * x * y * y + y * y * y * y;   // r^4 * cos(4*theta)
    return [Math.abs(x), Math.abs(y), r, tdiv(num * r, r2 * r2), 127];
  }
  // One tile: 129 int8 weights and five features to one int8 output.
  function forward(w, f) {
    var h1 = [], h2 = [], i, j, s;
    for (j = 0; j < H; j++) {
      s = 0;
      for (i = 0; i < IN; i++) s += w[i * H + j] * f[i];
      h1.push(TANH[clip8((s + w[IN * H + j] * 127) >> S1) + 128]);
    }
    for (j = 0; j < H; j++) {
      s = 0;
      for (i = 0; i < H; i++) s += w[IN * H + H + i * H + j] * h1[i];
      h2.push(SIN[clip8((s + w[IN * H + H + H * H + j] * 127) >> S2) + 128]);
    }
    s = 0;
    for (i = 0; i < H; i++) s += w[IN * H + H + H * H + H + i] * h2[i];
    return clip8((s + w[P - 1] * 127) >> S3);
  }
  // The top-left quarter of the mosaic: 23 x 23 band indices, 0..9, row-major.
  function bandsQuadrant(w) {
    var out = [], i, j;
    for (i = 0; i < T / 2; i++) {
      for (j = 0; j < T / 2; j++) out.push(((forward(w, features(i, j)) + 128) * NB) >> 8);
    }
    return out;
  }
  // The truncated mean of the given weight sets, position by position: what the rule calls
  // the consensus once the rejected tokens are left out (fl/reference.py, `aggregate`).
  function consensus(sets) {
    var out = [], c, i, sum;
    if (!sets.length) return null;
    for (c = 0; c < P; c++) {
      sum = 0;
      for (i = 0; i < sets.length; i++) sum += sets[i][c];
      out.push(tdiv(sum, sets.length));
    }
    return out;
  }
  // The weight store's code: one zero byte, then 100 clients of 129 int8 weights.
  function unpackStore(hex) {
    if (typeof hex !== "string" || !/^0x00([0-9a-f]{2})+$/i.test(hex) || hex.length !== 2 + 2 + 2 * 100 * P) return null;
    var all = [], c, i, v;
    for (c = 0; c < 100; c++) {
      var w = [];
      for (i = 0; i < P; i++) {
        v = parseInt(hex.substr(4 + (c * P + i) * 2, 2), 16);
        w.push(v > 127 ? v - 256 : v);
      }
      all.push(w);
    }
    return all;
  }

  // ---- fl/render_reference.py ----
  var Q = 26, BORDER = 3, FIELD = 23, LOSS_LIMIT = 135;
  var GOLD = 0, LAPIS = 1, IVORY = 2, CRIMSON = 3, EMERALD = 4, INK = 5;
  var BAND_COLOUR = [GOLD, LAPIS, IVORY, GOLD, CRIMSON, GOLD, EMERALD, IVORY, LAPIS, GOLD];
  var TRUSTED = ["#d9aa2b", "#1c3f95", "#efe5cc", "#8f1d21", "#17694f", "#1d1815"];
  var REJECTED = ["#9a917f", "#4a5676", "#b8b1a2", "#70504c", "#4b6459", "#514a40"];
  var GROUND_TRUSTED = "#120e0b", GROUND_REJECTED = "#0d0b09";
  var HEAD = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="-27 -27 54 54" width="1080" height="1080">' +
    '<defs>' +
    '<pattern id="s" width="7" height="5" patternUnits="userSpaceOnUse">' +
    '<path stroke="#fff" stroke-opacity=".13" stroke-width=".9" stroke-dasharray=".9 .1" d="M.05 .5h1M3.05 1.5h1M5.05 3.5h2M2.05 4.5h1"/>' +
    '<path stroke="#000" stroke-opacity=".16" stroke-width=".9" stroke-dasharray=".9 .1" d="M2.05 .5h1M6.05 1.5h1M.05 2.5h2M4.05 3.5h1"/>' +
    '</pattern>' +
    '<pattern id="t" width="4" height="9" patternUnits="userSpaceOnUse">' +
    '<path stroke="#fff" stroke-opacity=".09" stroke-width=".9" stroke-dasharray=".9 .1" d="M1.05 1.5h1M3.05 4.5h1M.05 6.5h1M2.05 8.5h1"/>' +
    '<path stroke="#000" stroke-opacity=".11" stroke-width=".9" stroke-dasharray=".9 .1" d="M3.05 .5h1M.05 3.5h1M2.05 5.5h1M1.05 7.5h1"/>' +
    '</pattern>' +
    '</defs>';
  var DASH = ".9 .1 .86 .14 .93 .07 .88 .12 .92 .08 .85 .15 .91 .09 .87 .13";
  var QUARTER_OPEN = '<g id="q" transform="translate(-25.95 -25.5)" fill="none" stroke-width=".9" stroke-dasharray="' + DASH + '">';
  var PATCH_OPEN = '<path stroke="' + GROUND_REJECTED + '" stroke-width="1.1" stroke-dasharray="26 0" d="';
  var TAIL = '</g>' +
    '<use href="#q" xlink:href="#q" transform="scale(-1 1)"/>' +
    '<use href="#q" xlink:href="#q" transform="scale(1 -1)"/>' +
    '<use href="#q" xlink:href="#q" transform="scale(-1 -1)"/>' +
    '<rect x="-26" y="-26" width="52" height="52" fill="url(#s)"/>' +
    '<rect x="-26" y="-26" width="52" height="52" fill="url(#t)"/>' +
    '</svg>';

  function ground(colour) { return '<rect x="-27" y="-27" width="54" height="54" fill="' + colour + '"/>'; }
  function borderColour(r, c) {
    var ring = r < c ? r : c;
    if (ring === 0) return (r + c) % 2 ? CRIMSON : GOLD;
    if (ring === 1) return GOLD;
    return (r + c) % 2 ? LAPIS : GOLD;
  }
  function runsOf(row, r, c0, d) {                           // appends each run to d[colour]
    var start = 0;
    for (var k = 1; k <= row.length; k++) {
      if (k === row.length || row[k] !== row[start]) {
        d[row[start]] += "M" + (c0 + start) + " " + r + "h" + (k - start);
        start = k;
      }
    }
  }
  function borderPaths() {
    var d = ["", "", "", "", "", ""], r, c, cells;
    for (r = 0; r < Q; r++) {
      cells = [];
      for (c = 0; c < (r < BORDER ? Q : BORDER); c++) cells.push(borderColour(r, c));
      runsOf(cells, r, 0, d);
    }
    return d;
  }
  function fieldPaths(bands) {
    var d = ["", "", "", "", "", ""], i, j, row, b, edge;
    for (i = 0; i < FIELD; i++) {
      row = [];
      for (j = 0; j < FIELD; j++) {
        b = bands[i * FIELD + j];
        edge = (j > 0 && b !== bands[i * FIELD + j - 1]) || (i > 0 && b !== bands[(i - 1) * FIELD + j]);
        row.push(edge ? INK : BAND_COLOUR[b]);
      }
      runsOf(row, BORDER + i, BORDER, d);
    }
    return d;
  }
  // The tiles a rejected token has lost. `seed` is its 32 bytes; `digests` holds
  // SHA-256(seed, k) for k = 0..7 and SHA-256(seed, 255) last, each as 32 numbers.
  function patchPath(seed, digests) {
    var d = "", lost = 0, k, h, cx, cy, rad, t, r, dy, half, c0, c1;
    for (k = 0; k < 5 + seed[31] % 4; k++) {
      if (lost >= LOSS_LIMIT) break;
      h = digests[k];
      cx = h[0] % Q;
      cy = h[1] % Q;
      rad = 2 + h[2] % 4;
      for (t = 0; t < 2 * rad + 1; t++) {
        r = cy - rad + t;
        if (r < 0 || r >= Q) continue;
        dy = t - rad;
        half = isqrt(rad * rad - dy * dy);
        c0 = Math.max(0, cx - (half + (h[3 + t] & 3) - 1));
        c1 = Math.min(Q - 1, cx + (half + ((h[3 + t] >> 2) & 3) - 1));
        if (c1 >= c0) { d += "M" + c0 + " " + r + "h" + (c1 - c0 + 1); lost += c1 - c0 + 1; }
      }
    }
    var g = digests[8];
    for (var i = 0; i < 16; i++) d += "M" + (g[2 * i] % Q) + " " + (g[2 * i + 1] % Q) + "h1";
    return d;
  }
  // A revealed token's image, byte for byte as the contract returns it.
  function svg(bands, trusted, seed, digests) {
    var palette = trusted ? TRUSTED : REJECTED, border = borderPaths(), field = fieldPaths(bands);
    var s = HEAD + ground(trusted ? GROUND_TRUSTED : GROUND_REJECTED) + QUARTER_OPEN;
    for (var c = 0; c < 6; c++) s += '<path stroke="' + palette[c] + '" d="' + border[c] + field[c] + '"/>';
    if (!trusted) s += PATCH_OPEN + patchPath(seed, digests) + '"/>';
    return s + TAIL;
  }
  var PLACEHOLDER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-27 -27 54 54" width="1080" height="1080">' +
    ground(GROUND_TRUSTED) +
    '<path stroke="' + TRUSTED[GOLD] + '" stroke-width=".9" d="M-.95 -.5h.9M.05 -.5h.9M-.95 .5h.9M.05 .5h.9"/>' +
    '</svg>';
  var DESCRIPTION = "One of 100 mosaics drawn on-chain, each from the weights one client submitted in a " +
    "federated-learning round. 20 of the 100 clients submitted poisoned weights. The contract " +
    "is not told which: its robust aggregation rule decides which tokens to trust.";

  // The exact string tokenURI returns. `b64` encodes an ASCII string.
  function tokenUri(id, revealed, image, client, trusted, b64) {
    var traits = revealed ? '{"trait_type":"Client","value":"' + client + '"},{"trait_type":"Verdict","value":"' + (trusted ? "Trusted" : "Rejected") + '"}' : "";
    var json = '{"name":"Byzantine #' + id + (revealed ? "" : " (unrevealed)") + '","description":"' + DESCRIPTION +
      '","image":"data:image/svg+xml;base64,' + b64(image) + '","attributes":[' + traits + "]}";
    return "data:application/json;base64," + b64(json);
  }

  // The seeds and digests a rejected token's drawing needs, as byte arrays to hash.
  function digestInputs(seed) {
    var out = [], k, i, a;
    for (k = 0; k < 9; k++) {
      a = new Uint8Array(33);
      for (i = 0; i < 32; i++) a[i] = seed[i];
      a[32] = k < 8 ? k : 255;
      out.push(a);
    }
    return out;
  }

  // A self-test with figures from the published collection, so a browser that computes
  // differently shows no art at all rather than wrong art.
  // Client 0 of the published weights, the quarter it draws, and the length of its trusted
  // image. A browser that computes anything else must show no art rather than wrong art.
  var SELF = {
    w: "f5411edc172ba202f7f208d8172999f0ce0919c001329510a114dae4a92ff44aff07dd3007dc270a1c02d323f7e6131905f80909260a0d18ed09f509fe050a07fe1af503131231e1f8bb2dfec2f0cf04f82411ef161105e52722070209f413f3ded222cc1cf11ad8fbe8fe02e5edd9083520ca080fff030cfd0808f9fdfbfefe00",
    bands: "2221110000122334556667721111000001122345566666111100000001223445666661110000000112234455666611000000001123344556565100000000112233444555550000000011223333444444400000001122233333333333000000112223333333332221000011222333333222222111011122233333222211111211122233333222222111112222233333322222211111132233333333222221111111333333333322222211111124444444333222222112223355444443322221112223445555554433221111223345666665544332111112335677766665543321111123467888666655432211111245788886666554322111113467888876665443211111235678889",
    svgLen: 3842, flatBand: 5
  };

  return {
    T: T, Q: Q, FIELD: FIELD, P: P, LOSS_LIMIT: LOSS_LIMIT, TANH: TANH, SIN: SIN, SELF: SELF,
    GROUND_TRUSTED: GROUND_TRUSTED, GROUND_REJECTED: GROUND_REJECTED, PLACEHOLDER: PLACEHOLDER,
    tdiv: tdiv, isqrt: isqrt, coord: coord, features: features, forward: forward,
    bandsQuadrant: bandsQuadrant, unpackStore: unpackStore, consensus: consensus,
    borderPaths: borderPaths, fieldPaths: fieldPaths, patchPath: patchPath,
    svg: svg, tokenUri: tokenUri, digestInputs: digestInputs
  };
})();
if (typeof module !== "undefined" && module.exports) module.exports = PORT;
