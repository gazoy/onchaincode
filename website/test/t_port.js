// Does the page's drawing code produce exactly what the contract produces?
//
// The expected values are test/fixture-images.json and test/fixture.json, which
// fl/export_fixture.py generates from the reference, and which test/08-art.test.js has
// already checked against the collection's own bytecode for all 100 clients, both looks,
// every token with all 100 revealed, a partial reveal and the extreme seeds. So a hash
// matched here is a hash the contract itself returns.
//
// Run: node website/test/t_port.js
const crypto = require("crypto");
const path = require("path");
const PORT = require(path.join(__dirname, "..", "source", "port.js"));
const fixture = require(path.join(__dirname, "..", "..", "test", "fixture.json"));
const images = require(path.join(__dirname, "..", "..", "test", "fixture-images.json"));

const sha = (s) => "0x" + crypto.createHash("sha256").update(Buffer.from(s, "binary")).digest("hex");
const b64 = (s) => Buffer.from(s, "binary").toString("base64");
const bytesOf = (hex) => {
  const a = new Uint8Array((hex.length - 2) / 2);
  for (let i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(2 + i * 2, 2), 16);
  return a;
};
const digestsFor = (seed) => PORT.digestInputs(seed).map((inp) => new Uint8Array(crypto.createHash("sha256").update(Buffer.from(inp)).digest()));

let pass = 0;
const fail = [];
const check = (name, got, want) => {
  if (got === want) pass++;
  else fail.push(`${name}\n  got  ${String(got).slice(0, 120)}\n  want ${String(want).slice(0, 120)}`);
};

// ---- the weight store, as the page reads it: eth_getCode of the store address
const store = "0x00" + fixture.weights.slice(2);
const all = PORT.unpackStore(store);
check("unpackStore gives 100 clients", all && all.length, 100);
check("the store's SHA-256 is the constant the contract enforces", sha(Buffer.from(bytesOf(fixture.weights)).toString("binary")), fixture.weightsSha256);
check("a store of the wrong length is refused", PORT.unpackStore(store.slice(0, -2)), null);
check("a store without its leading zero byte is refused", PORT.unpackStore("0x01" + fixture.weights.slice(2)), null);

// ---- the network: the bands of every client
for (let c = 0; c < 100; c++) {
  const bands = PORT.bandsQuadrant(all[c]);
  check(`client ${c} bands`, "0x" + bands.map((b) => b.toString(16).padStart(2, "0")).join(""), images.bands[c]);
}

// ---- the drawing: both looks of every client, with that client's test seed
for (let c = 0; c < 100; c++) {
  const seed = bytesOf(images.seeds[c]);
  const d = digestsFor(seed);
  const bands = PORT.bandsQuadrant(all[c]);
  check(`client ${c} trusted image`, sha(PORT.svg(bands, true, seed, d)), images.pure[c].trusted);
  check(`client ${c} rejected image`, sha(PORT.svg(bands, false, seed, d)), images.pure[c].rejected);
}

// ---- the rule's consensus, for every case the fixture holds
fixture.cases.forEach((cs, k) => {
  const kept = cs.clients.filter((c, i) => cs.trusted.slice(2 + 2 * i, 4 + 2 * i) === "01").map((c) => all[c]);
  const con = PORT.consensus(kept);
  check(`case ${k}: the consensus weights`, "0x" + con.map((v) => ((v + 256) % 256).toString(16).padStart(2, "0")).join(""), cs.consensus);
  check(`case ${k}: the consensus mosaic`, sha(Buffer.from(PORT.bandsQuadrant(con)).toString("binary")), cs.consensusBands);
});

// ---- the placeholder and the metadata string
check("placeholder image", sha(PORT.PLACEHOLDER), images.placeholderSvgSha256);
check("placeholder metadata, token 21", PORT.tokenUri(21, false, PORT.PLACEHOLDER, null, null, b64), images.placeholderUri21);
check("placeholder metadata, token 99", PORT.tokenUri(99, false, PORT.PLACEHOLDER, null, null, b64), images.placeholderUri99);

// every token with all 100 revealed, token id holding client id - 1, the fixture's seeds
for (let id = 1; id <= 100; id++) {
  const c = id - 1, seed = bytesOf(images.seeds[c]);
  const trusted = fixture.cases[0].trusted.slice(2 + 2 * c, 4 + 2 * c) === "01";
  const image = PORT.svg(PORT.bandsQuadrant(all[c]), trusted, seed, digestsFor(seed));
  check(`token ${id} image`, sha(image), images.svgSha256[c]);
  check(`token ${id} metadata`, sha(PORT.tokenUri(id, true, image, c, trusted, b64)), images.uriSha256[c]);
}
check("token 1's metadata, in full", PORT.tokenUri(1, true, PORT.svg(PORT.bandsQuadrant(all[0]), true, bytesOf(images.seeds[0]), digestsFor(bytesOf(images.seeds[0]))), 0, true, b64), images.sampleUri1);

// ---- the dearest token in the dearest state: worst reveal order, the dearest seed
{
  const seed = bytesOf(images.worstSeed), d = digestsFor(seed);
  for (const want of [images.worst, images.dearestTrusted]) {
    const e = images.worstOrderUri[want.client];
    const image = PORT.svg(PORT.bandsQuadrant(all[e.client]), e.trusted, seed, d);
    const uri = PORT.tokenUri(e.id, true, image, e.client, e.trusted, b64);
    check(`token ${e.id} (client ${e.client}) in the worst order`, sha(uri), e.uriSha256);
    check(`token ${e.id} characters`, uri.length, e.characters);
  }
}

// ---- a partial reveal, where a verdict is not final: client 92 is rejected there
for (const t of images.partial.tokens) {
  const seed = bytesOf(images.worstSeed);
  const image = PORT.svg(PORT.bandsQuadrant(all[t.client]), t.trusted, seed, digestsFor(seed));
  check(`partial reveal, token ${t.id} (client ${t.client})`, sha(PORT.tokenUri(t.id, true, image, t.client, t.trusted, b64)), t.uriSha256);
}

// ---- the seeds that draw the most missing tiles, and the field with the most runs
for (const e of images.extremeSeeds) {
  const seed = bytesOf(e.seed), d = digestsFor(seed), bands = PORT.bandsQuadrant(all[e.client]);
  check(`extreme seed ${e.seed.slice(0, 10)} trusted`, sha(PORT.svg(bands, true, seed, d)), e.trusted);
  check(`extreme seed ${e.seed.slice(0, 10)} rejected`, sha(PORT.svg(bands, false, seed, d)), e.rejected);
  check(`extreme seed ${e.seed.slice(0, 10)} missing-tile text`, PORT.patchPath(seed, d).length, e.patchTextBytes);
}
{
  const bands = Array.from(bytesOf(images.mostRunsField.bands));
  const seed = bytesOf(images.worstSeed), d = digestsFor(seed);
  check("the field with the most runs, trusted", sha(PORT.svg(bands, true, seed, d)), images.mostRunsField.trusted);
  check("the field with the most runs, rejected", sha(PORT.svg(bands, false, seed, d)), images.mostRunsField.rejected);
}

// ---- the self-test the page runs before it draws anything
{
  const w = [];
  for (let i = 0; i < 129; i++) { const v = parseInt(PORT.SELF.w.substr(i * 2, 2), 16); w.push(v > 127 ? v - 256 : v); }
  check("the self-test's weights are client 0's", w.join(","), all[0].join(","));
  check("the self-test's bands", PORT.bandsQuadrant(w).join(""), PORT.SELF.bands);
  check("the self-test's image length", PORT.svg(PORT.bandsQuadrant(w), true, new Uint8Array(32), []).length, PORT.SELF.svgLen);
  check("flat weights give one band everywhere", [...new Set(PORT.bandsQuadrant(new Array(129).fill(0)))].join(), String(PORT.SELF.flatBand));
}

// ---- the integer helpers, where a floating-point port would go wrong
check("tdiv truncates toward zero, negative", PORT.tdiv(-127, 46), -2);
check("tdiv truncates toward zero, positive", PORT.tdiv(127, 46), 2);
check("isqrt is exact below a square", PORT.isqrt(99), 9);
check("isqrt is exact at a square", PORT.isqrt(100), 10);
check("isqrt of a large value", PORT.isqrt(32258), 179);
check("no tile sits at the centre, so no feature divides by zero", PORT.coord(22) !== 0 && PORT.coord(23) !== 0, true);
// the two activation tables, against the bytes generated into the contract's own source
{
  const src = require("fs").readFileSync(path.join(__dirname, "..", "..", "contracts", "ByzantineTables.sol"), "utf8");
  for (const name of ["TANH", "SIN"]) {
    const m = src.match(new RegExp(`bytes internal constant ${name} = hex"([0-9a-f]+)"`));
    check(`${name} is in the contract's source`, m !== null, true);
    const want = [];
    for (let i = 0; i < 256; i++) { const v = parseInt(m[1].substr(i * 2, 2), 16); want.push(v > 127 ? v - 256 : v); }
    check(`the ${name} table, all 256 entries`, PORT[name].join(","), want.join(","));
  }
}

console.log(`${pass} passed, ${fail.length} failed`);
if (fail.length) { console.log("\n" + fail.join("\n")); process.exit(1); }
