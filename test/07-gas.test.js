const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy, openMinting, forceOrder, forceSeeds, fixture, CALL, CAP } = require("./helpers/util");

// The heaviest reads must fit in one call with room to spare. Every read here is made in the
// dearest state the collection can reach: all 100 tokens revealed in the order that costs the
// rule's two insertion sorts the most (fixture.worstOrder, from fl/export_fixture.py), and every
// token carrying the seed that draws the longest missing-tile text of the 4 million seeds the
// second audit searched (fixture-images.json: worstSeed). Measured from inside a call, on the
// collection's own bytecode, and the string returned is checked against the reference's hash.
//
// The gas figures below were measured on this build for ALL 100 clients in that state;
// `npx hardhat run scripts/measure-uri-gas.js` reads every one of them again and ranks them.
// The suite reads the five dearest and the dearest trusted token. WHICH six those are cannot
// be worked out from the weights: it was settled by that measurement. Whenever the weights,
// the rule or the renderer change, run the script again and bring both the six clients
// (fixture-images.json: gasSuiteClients, from fl/export_fixture.py) and the figures below
// with it, or the suite will keep pinning tokens that are no longer the dearest. Editing a contract — even a
// comment, which changes the metadata solc appends — can move these figures by a few gas; when
// that happens, re-measure and update both this file and README.md.
//
// scripts/test-all.js runs this file once per PART, for the simulator's memory; no process it
// starts makes more than two of these reads. Running the file without PART makes all of them.
const images = require("./fixture-images.json");
const PART = process.env.PART;

// client -> tokenURI gas, measured on this build (the five dearest, then the dearest trusted)
const MEASURED = { 86: 11_913_011n, 43: 11_910_120n, 18: 11_905_484n, 73: 11_875_303n, 67: 11_872_793n, 96: 11_794_855n };
const WORST_URI_GAS = 11_913_011n; // the token holding client 86: the figure README states
const TRUSTED_URI_GAS = 11_794_855n; // the token holding client 96: the dearest trusted token

describe("gas of the heaviest reads, worst case", function () {
  const READS_LIMIT = 10_600_000n; // verdicts + bands, before any drawing
  const URI_LIMIT = 13_421_772n; // tokenURI: 80% of the cap on one call

  async function worstState(withSeeds) {
    const [, founder, alice] = await ethers.getSigners();
    const byz = await deploy(0, founder.address);
    await openMinting(byz);
    for (let i = 0; i < 80; i++) await byz.connect(alice).mint(); // so that all 100 tokens exist
    await forceOrder(byz, fixture.worstOrder);
    if (withSeeds) await forceSeeds(byz, Array.from({ length: 100 }, () => images.worstSeed));
    const meter = await (await ethers.getContractFactory("GasMeter")).deploy();
    return { byz, addr: await byz.getAddress(), meter };
  }

  // the clients whose mosaics make the network clip the most: the driver of the bands read's gas
  for (const [n, client] of fixture.dearestBandsCandidates.entries()) {
    it(`reads all verdicts and client ${client}'s bands in one call within ${READS_LIMIT} gas`, async function () {
      if (PART !== undefined && PART !== `reads:${n}`) this.skip();
      this.timeout(900000);
      const { addr, meter } = await worstState(false);

      const [bands, bandsHash] = await meter.bandsGas(addr, client, CALL);
      expect(bandsHash, `client ${client} bands`).to.equal(fixture.bandHashes[client]);
      console.log(`      gas, bands of client ${client} alone: ${bands}`);

      const [used, trusted, hash] = await meter.bothGas(addr, client, CALL);
      expect(hash).to.equal(fixture.bandHashes[client]);
      // fixture case 0 is clients 0..99 in order, so its byte c is the verdict on client c
      const order = fixture.worstOrder;
      const ref = fixture.cases[0].trusted;
      for (let k = 0; k < 100; k++) {
        expect(trusted.slice(2 + 2 * k, 4 + 2 * k), `token ${k + 1}`).to.equal(ref.slice(2 + 2 * order[k], 4 + 2 * order[k]));
      }
      console.log(`      gas, verdicts in the worst order + bands of client ${client}, one call: ${used}`);
      expect(used <= READS_LIMIT, `${used} gas is over the limit of ${READS_LIMIT}`).to.equal(true);
    });
  }

  // tokenURI itself. PART=uri:<client> reads any one client; the suite reads these six.
  expect(images.gasSuiteClients.slice().sort(), "the suite's clients and the measured figures must be the same set")
    .to.deep.equal(Object.keys(MEASURED).map(Number).sort());
  const asked = PART !== undefined && PART.startsWith("uri:") ? [Number(PART.slice(4))] : images.gasSuiteClients;
  for (const client of asked) {
    const want = images.worstOrderUri[client];
    it(`reads tokenURI of token ${want.id}, which holds client ${client}, within ${URI_LIMIT} gas`, async function () {
      if (PART !== undefined && PART !== `uri:${client}`) this.skip();
      this.timeout(900000);
      const { byz, addr, meter } = await worstState(true);
      expect(want.client, "fixture-images.json: worstOrderUri is indexed by client").to.equal(client);
      expect(await byz.clientOf(want.id)).to.equal(BigInt(client));
      // the verdict is not read separately: it is part of the string the hash below pins
      const [used, hash, length] = await meter.tokenURIGas(addr, want.id, CALL);
      expect(hash, `token ${want.id} tokenURI`).to.equal(want.uriSha256);
      expect(length).to.equal(BigInt(want.characters));
      // the two the README names, read from their own fixture entries
      if (client === 86) expect({ ...images.worst, seed: undefined }).to.deep.equal({ ...want, seed: undefined });
      if (client === 96) expect(images.dearestTrusted).to.deep.equal(want);
      console.log(`      gas, tokenURI of token ${want.id} (client ${client}, ${want.trusted ? "trusted" : "rejected"}): ${used}, ${length} characters, ${BigInt(CAP) - used} left under the cap`);
      expect(used <= URI_LIMIT, `${used} gas is over the limit of ${URI_LIMIT}`).to.equal(true);
      // client 86 is the dearest of all 100 in this state, and client 96 the dearest trusted one
      expect(used <= WORST_URI_GAS, `${used} gas is over the measured worst case of ${WORST_URI_GAS}`).to.equal(true);
      if (client === 86) expect(used, "the worst case README states").to.equal(WORST_URI_GAS);
      if (client === 96) expect(used, "the dearest trusted token README states").to.equal(TRUSTED_URI_GAS);
      if (MEASURED[client] !== undefined) expect(used, `client ${client} was measured at ${MEASURED[client]}`).to.equal(MEASURED[client]);
    });
  }
});
