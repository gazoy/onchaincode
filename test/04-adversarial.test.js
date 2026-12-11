const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy, openMinting, forceOrder, swapWeights, CALL } = require("./helpers/util");
const adv = require("./fixture-adversarial.json");

// The collection's own bytecode on weights the stored set never contains: every weight
// at -128, every weight at 127, ten identical clients (zero distance, zero MAD), repeats
// in the client list, and lists of 1, 4, 5, 6 and 100 clients. The constructor accepts
// only the published weights, so the real collection is deployed and then only its
// weight store's code is replaced (test instrumentation). Expected values come from
// fl/reference.py through fl/export_fixture.py.
//
// scripts/test-all.js runs this file once per PART, because the simulator keeps about
// 0.6 GB per heavy read: PART=bands, PART=case:<k>, PART=forced:<k>.
describe("the collection's bytecode on constructed weights", function () {
  let byz;
  const PART = process.env.PART;
  const wanted = (part) => PART === undefined || PART === part;

  before(async function () {
    const [, founder] = await ethers.getSigners();
    byz = await deploy(0, founder.address);
    await openMinting(byz);
    await swapWeights(byz, adv.weights);
  });

  it("draws the reference's bands for constructed clients", async function () {
    this.timeout(900000);
    if (!wanted("bands")) this.skip();
    for (const c of adv.bandClients) {
      const bands = await byz.bandsQuadrantOf(c, CALL);
      expect(ethers.sha256(bands), `client ${c}`).to.equal(adv.bandHashes[String(c)]);
    }
  });

  for (const [k, cs] of adv.cases.entries()) {
    it(`gives the reference's verdicts and consensus for constructed list ${k} (${cs.clients.length} clients)`, async function () {
      this.timeout(900000);
      if (!wanted(`case:${k}`)) this.skip();
      const [trusted, consensus] = await byz.aggregate(cs.clients, CALL);
      expect(trusted, "verdicts").to.equal(cs.trusted);
      expect(consensus, "consensus").to.equal(cs.consensus);
      const bands = await byz.consensusBandsQuadrant(cs.clients, CALL);
      expect(ethers.sha256(bands), "consensus bands").to.equal(cs.consensusBands);
    });
  }

  for (const [k, cs] of adv.forced.entries()) {
    it(`gives the reference's verdicts through verdicts() and trustedOf() for forced reveal order ${k} (${cs.clients.length} tokens)`, async function () {
      this.timeout(900000);
      if (!wanted(`forced:${k}`)) this.skip();
      const [, founder] = await ethers.getSigners();
      const fresh = await deploy(0, founder.address); // forceOrder checks the layout on untouched founders
      await openMinting(fresh);
      await forceOrder(fresh, cs.clients);
      await swapWeights(fresh, adv.weights);
      expect(await fresh.verdicts(CALL)).to.equal(cs.trusted);
      for (const id of [1, 20]) { // only the founders' tokens exist here
        expect(await fresh.trustedOf(id, CALL), `token ${id}`).to.equal(cs.trusted.slice(2 * id, 2 * id + 2) === "01");
      }
    });
  }
});
