const { expect } = require("chai");
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");
const { deploy, openMinting, forceOrder, forceSeeds, mine, WEIGHTS, CALL } = require("./helpers/util");
const { runPython } = require("./helpers/python");
const images = require("./fixture-images.json");

// The image must be exactly what fl/render_reference.py draws. Expected values come
// from fl/export_fixture.py.
//
// scripts/test-all.js runs this file once with PART=pure (the renderer on its own, light),
// once with PART=placeholder and PART=partial, once per step of the real reveal sequence
// (PART=sequence:1 to sequence:3), and then once per pair of tokens (FROM, TO) for tokenURI on
// the collection's own bytecode, because each of those reads keeps more than 1 GB in the
// simulator. No process makes more than two reads with all 100 tokens revealed.
const PART = process.env.PART;
const FROM = Number(process.env.FROM || 1);
const TO = Number(process.env.TO || 100);

const decode = (uri) => {
  expect(uri.startsWith("data:application/json;base64,")).to.equal(true);
  const raw = Buffer.from(uri.slice(29), "base64").toString("utf8");
  const json = JSON.parse(raw);
  expect(json.image.startsWith("data:image/svg+xml;base64,")).to.equal(true);
  return { json, raw, svg: Buffer.from(json.image.slice(26), "base64") };
};

// What the two looks are: the ground colour, and the solid stroke of the missing tiles.
const looksTrusted = (svg) => svg.includes('fill="#120e0b"') && !svg.includes('stroke-width="1.1"');
const looksRejected = (svg) => svg.includes('fill="#0d0b09"') && svg.includes('stroke-width="1.1"');

const attributesOf = (json, raw, client, trusted) => {
  expect(json.attributes).to.deep.equal([
    { trait_type: "Client", value: String(client) },
    { trait_type: "Verdict", value: trusted ? "Trusted" : "Rejected" },
  ]);
  // deep equality inside Hardhat treats 0 and "0" as equal, so the client number is also
  // checked in the text itself: it is a label, and a bare number would be ranked as a quantity
  expect(typeof json.attributes[0].value, "the Client value is a JSON string").to.equal("string");
  expect(raw, "the Client value is quoted in the JSON itself").to.include(`"trait_type":"Client","value":"${client}"`);
  expect(raw).to.include(`"trait_type":"Verdict","value":"${trusted ? "Trusted" : "Rejected"}"`);
};

// Parses the image with Python's XML parser (test/helpers/svgcheck.py).
const xml = (svg) => {
  try {
    return JSON.parse(runPython(path.join(__dirname, "helpers", "svgcheck.py"), [], { input: svg }));
  } catch (e) {
    throw new Error(`test/helpers/svgcheck.py could not parse the image: ${e.stderr || e.message}`);
  }
};

describe("the renderer on its own", function () {
  let art;

  before(async function () {
    if (PART !== undefined && PART !== "pure") this.skip();
    const [, founder] = await ethers.getSigners();
    art = await (await ethers.getContractFactory("ArtHarness")).deploy(0, founder.address, WEIGHTS);
  });

  it("draws every client exactly as the reference does, trusted and rejected", async function () {
    this.timeout(900000);
    for (let c = 0; c < 100; c++) {
      const seed = images.seeds[c];
      expect(ethers.sha256(await art.svgOfBands(images.bands[c], true, seed)), `client ${c} trusted`).to.equal(images.pure[c].trusted);
      expect(ethers.sha256(await art.svgOfBands(images.bands[c], false, seed)), `client ${c} rejected`).to.equal(images.pure[c].rejected);
    }
  });

  // The two images below are pinned by hashes written here, not in a fixture, so that any
  // change to the drawing needs a deliberate edit of this file.
  it("draws client 0's mosaic as it was drawn when the collection was published", async function () {
    const seed = "0x47d2ab59f4634e7ad321a5f7853e7ada9ada73d661ba144d6adf137affa4d569";
    expect(seed).to.equal(images.seeds[0]);
    expect(ethers.sha256(await art.svgOfBands(images.bands[0], true, seed)), "trusted")
      .to.equal("0x03844169c6bdc170949197ab991d0e85229fa68bc86390313892ff21ae0ebf20");
    expect(ethers.sha256(await art.svgOfBands(images.bands[0], false, seed)), "rejected")
      .to.equal("0xa8695f78a2f103b1e525248f3659b2935709caf47b13b3dedf599a20013e4c40");
    expect(ethers.sha256(await art.placeholderSvg()), "placeholder")
      .to.equal("0x5c6a00c2de3dad14adf549f591a138c2471b191dbd3f312408faa746994531a1");
  });

  it("draws the reference's placeholder", async function () {
    expect(ethers.sha256(await art.placeholderSvg())).to.equal(images.placeholderSvgSha256);
  });

  it("draws valid, self-contained SVG for the extreme fields", async function () {
    const seed = images.seeds[0];
    const flat = "0x" + "00".repeat(529); // one band everywhere: the fewest runs
    const checker = "0x" + Array.from({ length: 529 }, (_, k) => (((k % 23) + Math.floor(k / 23)) % 2 ? "01" : "04")).join(""); // every tile an outline
    const stripes = "0x" + Array.from({ length: 529 }, (_, k) => ((k % 23) % 2 ? "01" : "04")).join("");
    for (const bands of [flat, checker, stripes, images.mostRunsField.bands]) {
      for (const trusted of [true, false]) {
        const svg = Buffer.from((await art.svgOfBands(bands, trusted, seed)).slice(2), "hex").toString("utf8");
        expect(svg.startsWith("<svg ")).to.equal(true);
        expect(svg.endsWith("</svg>")).to.equal(true);
        expect(/^[\x20-\x7e]+$/.test(svg), "printable ASCII only").to.equal(true);
        // the only address in the image is the SVG namespace, which is a name and is never fetched
        const body = svg.replace('xmlns="http://www.w3.org/2000/svg"', "").replace('xmlns:xlink="http://www.w3.org/1999/xlink"', "");
        const outside = /https?:|\/\/|<script|<image|<foreignObject|<filter|@import|url\((?!#[st]\))|href="(?!#q")|xmlns|xlink:(?!href="#q")/;
        expect(outside.test(body), "no outside reference").to.equal(false);
        // a dash pattern that turns the dashes off would draw slivers in some renderers
        expect(svg.includes('stroke-dasharray="none"') || svg.includes('stroke-dasharray="0"'), "no empty dash pattern").to.equal(false);
        // every run stays inside the quarter
        for (const m of svg.matchAll(/M(\d+) (\d+)h(\d+)/g)) {
          expect(Number(m[1]) + Number(m[3]) <= 26 && Number(m[2]) < 26).to.equal(true);
        }
      }
    }
    await expect(art.svgOfBands("0x" + "00".repeat(528), true, seed)).to.be.reverted; // wrong field size
  });

  // The field that needs the most room: 276 runs in one colour, the most any field can have.
  it("draws the field with the most runs", async function () {
    const seed = images.worstSeed;
    expect(ethers.sha256(await art.svgOfBands(images.mostRunsField.bands, true, seed)), "trusted").to.equal(images.mostRunsField.trusted);
    expect(ethers.sha256(await art.svgOfBands(images.mostRunsField.bands, false, seed)), "rejected").to.equal(images.mostRunsField.rejected);
    expect(images.mostRunsField.runs).to.equal(276);
  });

  it("gives a rejected token different missing tiles for a different seed, and a trusted token none", async function () {
    const a = await art.svgOfBands(images.bands[0], false, images.seeds[0]);
    const b = await art.svgOfBands(images.bands[0], false, images.seeds[1]);
    expect(a).to.not.equal(b);
    const t1 = await art.svgOfBands(images.bands[0], true, images.seeds[0]);
    const t2 = await art.svgOfBands(images.bands[0], true, images.seeds[1]);
    expect(t1).to.equal(t2);
  });

  // Seeds that draw the longest missing-tile texts found, which need the most room of all.
  it("draws the seeds with the most missing tiles", async function () {
    for (const e of images.extremeSeeds) {
      expect(ethers.sha256(await art.svgOfBands(images.bands[e.client], true, e.seed)), `${e.seed} trusted`).to.equal(e.trusted);
      expect(ethers.sha256(await art.svgOfBands(images.bands[e.client], false, e.seed)), `${e.seed} rejected`).to.equal(e.rejected);
    }
    expect(Math.max(...images.extremeSeeds.map((e) => e.patchTextBytes))).to.be.greaterThan(400);
  });

  // No seed can make the missing-tile text overflow its buffer, so no seed can revert.
  // fl/export_fixture.py enumerates every centre, radius and offset pair for the supremum.
  it("leaves room for the longest missing-tile text any seed could draw", function () {
    const src = fs.readFileSync(path.join(__dirname, "..", "contracts", "ByzantineArt.sol"), "utf8");
    const runMaxText = src.match(/uint256 private constant RUN_MAX = (\d+);/);
    const capText = src.match(/uint256 private constant PATCH_CAP = \((\d+) \* (\d+) \+ (\d+)\) \* RUN_MAX;/);
    expect(runMaxText, "RUN_MAX is no longer written as this test reads it").to.not.equal(null);
    expect(capText, "PATCH_CAP is no longer written as this test reads it").to.not.equal(null);
    const runMax = Number(runMaxText[1]);
    const cap = capText.slice(1, 4).map(Number);
    const patchCap = (cap[0] * cap[1] + cap[2]) * runMax;
    expect(runMax).to.equal(9);
    expect(images.patchTextSupremum).to.equal(904);
    // _writeRun demands RUN_MAX free bytes before each write, and the text before any write
    // is shorter than the supremum, so the supremum plus one run is enough for every seed
    expect(patchCap).to.be.at.least(images.patchTextSupremum + runMax);
    expect(patchCap).to.equal((8 * 11 + 16) * 9); // changing the constant must be deliberate
  });

  // An SVG 1.1 renderer such as QtWebKit follows xlink:href and ignores href; an SVG 2 one
  // follows href. The image carries both on each of the three mirrored quarters, or three
  // quarters of it would be blank in one of them.
  it("draws XML that mirrors the quarter in both the SVG 1.1 and the SVG 2 form", async function () {
    for (const trusted of [true, false]) {
      const svg = Buffer.from((await art.svgOfBands(images.bands[86], trusted, images.worstSeed)).slice(2), "hex");
      const parsed = xml(svg);
      expect(parsed.root, "the root is svg, in the SVG namespace").to.equal("{http://www.w3.org/2000/svg}svg");
      expect(parsed.declaresXlink, "the root declares the XLink namespace").to.equal(true);
      expect(parsed.ids.filter((x) => x === "q").length, "exactly one element has id q").to.equal(1);
      expect(parsed.uses.length, "three mirrored quarters").to.equal(3);
      expect(parsed.uses.map((u) => u.href), "href").to.deep.equal(["#q", "#q", "#q"]);
      expect(parsed.uses.map((u) => u.xlinkHref), "xlink:href").to.deep.equal(["#q", "#q", "#q"]);
      expect(parsed.uses.map((u) => u.transform)).to.deep.equal(["scale(-1 1)", "scale(1 -1)", "scale(-1 -1)"]);
      expect(parsed.tags).to.deep.equal([
        "{http://www.w3.org/2000/svg}defs",
        "{http://www.w3.org/2000/svg}g",
        "{http://www.w3.org/2000/svg}path",
        "{http://www.w3.org/2000/svg}pattern",
        "{http://www.w3.org/2000/svg}rect",
        "{http://www.w3.org/2000/svg}svg",
        "{http://www.w3.org/2000/svg}use",
      ]);
    }
  });
});

describe("tokenURI on the collection's own bytecode", function () {
  let byz, alice;

  before(async function () {
    if (PART === "pure") this.skip();
    this.timeout(900000);
    let founder;
    [, founder, alice] = await ethers.getSigners();
    byz = await deploy(0, founder.address);
    await openMinting(byz);
  });

  it("returns a cheap placeholder for a minted token that is not revealed, and nothing for one that does not exist", async function () {
    if (PART !== undefined && PART !== "placeholder") this.skip();
    await byz.connect(alice).mint();
    expect(await byz.tokenURI(21)).to.equal(images.placeholderUri21);
    const { json, svg } = decode(await byz.tokenURI(21));
    expect(json.name).to.equal("Byzantine #21 (unrevealed)");
    expect(json.attributes).to.deep.equal([]); // an unrevealed token has no traits
    expect(ethers.sha256(svg)).to.equal(images.placeholderSvgSha256);
    const parsed = xml(svg);
    expect(parsed.root).to.equal("{http://www.w3.org/2000/svg}svg");
    expect(parsed.uses).to.deep.equal([]); // the placeholder mirrors nothing
    const meter = await (await ethers.getContractFactory("GasMeter")).deploy();
    const [used] = await meter.tokenURIGas(await byz.getAddress(), 21);
    console.log(`      gas, tokenURI of an unrevealed token: ${used}`);
    expect(used < 200000n).to.equal(true);
    await expect(byz.tokenURI(22)).to.be.revertedWithCustomError(byz, "ERC721NonexistentToken");
    await expect(byz.tokenURI(0)).to.be.revertedWithCustomError(byz, "ERC721NonexistentToken");
  });

  it(`returns exactly the reference's metadata and image for tokens ${FROM} to ${TO}, all 100 revealed`, async function () {
    if (PART !== undefined && PART !== "uri") this.skip();
    this.timeout(900000);
    const have = Number(await byz.totalSupply());
    for (let i = have; i < 100; i++) await byz.connect(alice).mint(); // so that all 100 tokens exist
    // token id holds client id - 1, with the fixture's seeds: the state fl/export_fixture.py assumed
    await forceOrder(byz, Array.from({ length: 100 }, (_, i) => i));
    await forceSeeds(byz, images.seeds);
    for (let id = FROM; id <= TO; id++) {
      const uri = await byz.tokenURI(id, CALL);
      expect(ethers.sha256(ethers.toUtf8Bytes(uri)), `token ${id} tokenURI`).to.equal(images.uriSha256[id - 1]);
      if (id === 1) {
        expect(uri).to.equal(images.sampleUri1);
        const { json, raw, svg } = decode(uri);
        expect(json.name).to.equal("Byzantine #1");
        expect(Object.keys(json)).to.deep.equal(["name", "description", "image", "attributes"]);
        attributesOf(json, raw, 0, true);
        expect(ethers.sha256(svg)).to.equal(images.svgSha256[0]);
        // the markup itself, parsed: one quarter, mirrored three times, in both forms
        const parsed = xml(svg);
        expect(parsed.root).to.equal("{http://www.w3.org/2000/svg}svg");
        expect(parsed.declaresXlink, "the root declares the XLink namespace").to.equal(true);
        expect(parsed.ids.filter((x) => x === "q").length, "exactly one element has id q").to.equal(1);
        expect(parsed.uses.length).to.equal(3);
        expect(parsed.uses.map((u) => u.href)).to.deep.equal(["#q", "#q", "#q"]);
        expect(parsed.uses.map((u) => u.xlinkHref)).to.deep.equal(["#q", "#q", "#q"]);
        expect(parsed.uses.map((u) => u.transform)).to.deep.equal(["scale(-1 1)", "scale(1 -1)", "scale(-1 -1)"]);
      }
    }
  });

  // A reveal order that is not the identity, with a verdict that is not final: client 92 is
  // rejected here and trusted once all 100 are revealed. Clients 1 and 88 are never revealed.
  it("returns the reference's metadata in a partial reveal, where a verdict is not yet final", async function () {
    if (PART !== undefined && PART !== "partial") this.skip();
    this.timeout(900000);
    const have = Number(await byz.totalSupply());
    for (let i = have; i < 100; i++) await byz.connect(alice).mint(); // tokens 99 and 100 must exist
    await forceOrder(byz, images.partial.clients);
    expect(await byz.revealed()).to.equal(98n);
    await forceSeeds(byz, images.partial.clients.map(() => images.worstSeed));
    for (const t of images.partial.tokens) {
      expect(await byz.clientOf(t.id), `token ${t.id}`).to.equal(BigInt(t.client));
      const uri = await byz.tokenURI(t.id, CALL);
      expect(ethers.sha256(ethers.toUtf8Bytes(uri)), `token ${t.id} tokenURI`).to.equal(t.uriSha256);
      const { json, raw, svg } = decode(uri);
      attributesOf(json, raw, t.client, t.trusted);
      const text = svg.toString("utf8");
      expect(t.trusted ? looksTrusted(text) : looksRejected(text), `token ${t.id} look`).to.equal(true);
    }
    // a token above `revealed` is still a placeholder
    expect(await byz.tokenURI(99)).to.equal(images.placeholderUri99);
  });

  // The same, without writing to storage at all: mint and reveal for real, and check that the
  // metadata agrees with what the contract says about the token. The reveals are transactions
  // and cost little; the reads are three per process, each a few million gas at these reveal
  // counts, which is why the sequence is cut into one part per step (scripts/test-all.js).
  for (const stop of [1, 2, 3]) {
    it(`agrees with the chain after reveal ${stop} of a real sequence`, async function () {
      if (PART !== undefined && PART !== `sequence:${stop}`) this.skip();
      this.timeout(900000);
      let before = Number(await byz.revealed());
      expect(before).to.equal(20);
      let now = before;
      for (let step = 1; step <= stop; step++) {
        for (let i = 0; i < 5; i++) await byz.connect(alice).mint();
        await mine(2);
        const receipt = await (await byz.reveal()).wait();
        const named = (n) => receipt.logs.filter((l) => l.fragment && l.fragment.name === n);
        now = Number(await byz.revealed());
        expect(now).to.equal(before + 5);
        expect(named("MetadataUpdate").length, "one per token revealed").to.equal(5);
        expect(named("MetadataUpdate").map((l) => Number(l.args[0])))
          .to.deep.equal(Array.from({ length: 5 }, (_, k) => before + 1 + k));
        expect(named("BatchMetadataUpdate").map((l) => l.args.map(Number)), "refresh the earlier tokens")
          .to.deep.equal([[1, before]]);
        before = now;
      }
      expect(now).to.equal(20 + 5 * stop);

      // The image and the traits must agree with the contract's own answers in this state.
      // `verdicts()` runs the same rule `tokenURI` does, so this is a consistency check: what
      // proves the rule itself is the comparison with the reference in the parts above.
      const verdicts = await byz.verdicts(CALL); // every token's verdict in this state, in one read
      for (const id of [1, 21]) {
        const { json, raw, svg } = decode(await byz.tokenURI(id, CALL));
        const trusted = verdicts.slice(2 * id, 2 * id + 2) === "01";
        expect(json.name).to.equal(`Byzantine #${id}`);
        attributesOf(json, raw, Number(await byz.clientOf(id)), trusted);
        const text = svg.toString("utf8");
        expect(trusted ? looksTrusted(text) : looksRejected(text), `token ${id} look at ${now} revealed`).to.equal(true);
      }
    });
  }
});
