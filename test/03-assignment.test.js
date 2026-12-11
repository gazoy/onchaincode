const { expect } = require("chai");
const { ethers } = require("hardhat");
const { mine, deploy, openMinting, CALL, fixture, forceOrder } = require("./helpers/util");

// Replays the contract's draw without replacement from the seeds it stored.
async function expectedClients(byz, upTo) {
  const pool = Array.from({ length: 100 }, (_, i) => i);
  const out = [];
  for (let id = 1; id <= upTo; id++) {
    const left = 100 - (id - 1);
    const pick = Number(BigInt(await byz.seedOf(id)) % BigInt(left));
    out.push(pool[pick]);
    pool[pick] = pool[left - 1];
  }
  return out;
}

describe("client assignment and verdicts", function () {
  let byz, founder, alice;

  beforeEach(async function () {
    [, founder, alice] = await ethers.getSigners();
    byz = await deploy(0, founder.address);
  });

  it("gives each revealed token the client its seed picks from those left", async function () {
    await openMinting(byz);
    const want = await expectedClients(byz, 20);
    for (let id = 1; id <= 20; id++) expect(await byz.clientOf(id), `token ${id}`).to.equal(BigInt(want[id - 1]));
    expect(new Set(want).size).to.equal(20);
  });

  it("assigns every client exactly once when all 100 tokens are revealed", async function () {
    this.timeout(600000);
    await openMinting(byz);
    for (let i = 0; i < 80; i++) {
      await byz.connect(alice).mint();
      if (i % 7 === 0) { await mine(2); await byz.reveal(); } // reveal in uneven batches
    }
    await mine(2);
    await byz.reveal();
    expect(await byz.revealed()).to.equal(100n);
    const want = await expectedClients(byz, 100);
    const got = [];
    for (let id = 1; id <= 100; id++) got.push(Number(await byz.clientOf(id)));
    expect(got).to.deep.equal(want);
    expect([...got].sort((a, b) => a - b)).to.deep.equal(Array.from({ length: 100 }, (_, i) => i));
  });

  it("never changes a token's client once it is revealed", async function () {
    await openMinting(byz);
    const before = [];
    for (let id = 1; id <= 20; id++) before.push(await byz.clientOf(id));
    for (let i = 0; i < 5; i++) await byz.connect(alice).mint();
    await mine(2);
    await byz.reveal();
    for (let id = 1; id <= 20; id++) expect(await byz.clientOf(id)).to.equal(before[id - 1]);
  });

  it("reports the rule's verdict over exactly the revealed tokens, in token order", async function () {
    this.timeout(600000);
    await openMinting(byz);
    for (let i = 0; i < 12; i++) await byz.connect(alice).mint();
    await mine(2);
    await byz.reveal();
    const clients = [];
    for (let id = 1; id <= 32; id++) clients.push(await byz.clientOf(id));
    const [trusted] = await byz.aggregate(clients, CALL);
    expect(await byz.verdicts(CALL)).to.equal(trusted);
    for (const id of [1, 13, 32]) {
      expect(await byz.trustedOf(id, CALL)).to.equal(trusted.slice(2 + 2 * (id - 1), 4 + 2 * (id - 1)) === "01");
    }
  });

  it("gives the reference's verdicts for a full collection, through verdicts() and trustedOf()", async function () {
    this.timeout(600000);
    await openMinting(byz);
    for (let i = 0; i < 80; i++) await byz.connect(alice).mint(); // so that all 100 tokens exist
    // clients 0 to 99 in order, so token id holds client id - 1 and fixture case 0 applies directly
    await forceOrder(byz, Array.from({ length: 100 }, (_, i) => i));
    const want = fixture.cases[0].trusted;
    expect(await byz.verdicts(CALL)).to.equal(want);
    for (const id of [1, 50, 100]) {
      expect(await byz.trustedOf(id, CALL), `token ${id}`).to.equal(want.slice(2 * id, 2 * id + 2) === "01");
    }
  });

  it("tells marketplaces to refresh earlier tokens when a reveal can change their verdicts", async function () {
    await mine(2);
    const first = await (await byz.reveal()).wait();
    const batch = (r) => r.logs.filter((l) => l.fragment && l.fragment.name === "BatchMetadataUpdate");
    expect(batch(first).length).to.equal(0); // nothing was revealed before this
    await byz.connect(alice).mint();
    await mine(2);
    const second = await (await byz.reveal()).wait();
    expect(batch(second).length).to.equal(1);
    expect(batch(second)[0].args).to.deep.equal([1n, 20n]);
    const third = await (await byz.reveal()).wait();
    expect(batch(third).length).to.equal(0); // nothing new revealed
  });
});
