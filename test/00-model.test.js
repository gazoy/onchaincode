const { expect } = require("chai");
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");
const { fixture, WEIGHTS, CALL, deploy } = require("./helpers/util");

// Differential tests: the collection's own bytecode must equal fl/reference.py on every
// stored client and on every aggregation case in test/fixture.json.
describe("model against the integer reference", function () {
  let byz, founder;

  // The simulator keeps about 0.6 GB per heavy read and does not release it, so
  // scripts/test-all.js runs this file many times, each over a few clients (FROM, TO)
  // or one aggregation case (CASE). Run directly it covers everything and needs far
  // more memory than most machines have.
  const FROM = Number(process.env.FROM || 0);
  const TO = Number(process.env.TO || 99);
  const CASE = process.env.CASE;

  before(async function () {
    [, founder] = await ethers.getSigners();
    byz = await deploy(0, founder.address);
  });

  it(`draws the same colour bands as the reference for clients ${FROM} to ${TO}`, async function () {
    this.timeout(600000);
    for (let c = FROM; c <= TO; c++) {
      const bands = await byz.bandsQuadrantOf(c, CALL);
      expect(ethers.sha256(bands), `client ${c}`).to.equal(fixture.bandHashes[c]);
    }
  });

  it("gives the same verdicts and consensus as the reference", async function () {
    this.timeout(600000);
    for (const [k, cs] of fixture.cases.entries()) {
      if (CASE !== undefined && String(k) !== CASE) continue;
      const [trusted, consensus] = await byz.aggregate(cs.clients, CALL);
      expect(trusted, `case ${k} verdicts`).to.equal(cs.trusted);
      expect(consensus, `case ${k} consensus`).to.equal(cs.consensus);
      const bands = await byz.consensusBandsQuadrant(cs.clients, CALL);
      expect(ethers.sha256(bands), `case ${k} consensus bands`).to.equal(cs.consensusBands);
    }
  });

  it("refuses an empty list, an unknown client and too long a list", async function () {
    await expect(byz.aggregate([])).to.be.revertedWithCustomError(byz, "NoClients");
    await expect(byz.aggregate([100])).to.be.revertedWithCustomError(byz, "BadClient");
    await expect(byz.aggregate(new Array(101).fill(0))).to.be.revertedWithCustomError(byz, "TooManyClients");
    await expect(byz.bandsQuadrantOf(100)).to.be.revertedWithCustomError(byz, "BadClient");
    await expect(byz.consensusBandsQuadrant([])).to.be.revertedWithCustomError(byz, "NoClients");
  });
});

describe("the stored weights", function () {
  const raw = "0x" + WEIGHTS.slice(2);
  const bytes = (n) => "0x" + "00".repeat(n);

  it("accepts only the published weights, in the model and in the collection", async function () {
    const [, founder] = await ethers.getSigners();
    const Model = await ethers.getContractFactory("ByzantineModel");
    const Byz = await ethers.getContractFactory("Byzantine");
    const model = await Model.deploy(raw);
    expect(await model.WEIGHTS_SHA256()).to.equal(fixture.weightsSha256);

    // one byte changed, at the start, in the middle and at the end
    for (const at of [0, 6450, 12899]) {
      const i = 2 + 2 * at;
      const changed = raw.slice(0, i) + (raw.slice(i, i + 2) === "00" ? "01" : "00") + raw.slice(i + 2);
      await expect(Model.deploy(changed), `byte ${at}`).to.be.revertedWithCustomError(model, "BadWeightsHash");
      await expect(Byz.deploy(0, founder.address, changed), `byte ${at}`).to.be.revertedWithCustomError(model, "BadWeightsHash");
    }
    // a wrong length is refused before the hash is looked at
    for (const n of [0, 2, 12899, 12901]) {
      await expect(Model.deploy(bytes(n)), `length ${n}`).to.be.revertedWithCustomError(model, "BadWeightsLength");
    }
    await expect(Model.deploy(raw + "00")).to.be.revertedWithCustomError(model, "BadWeightsLength");
    await expect(Model.deploy(bytes(12900))).to.be.revertedWithCustomError(model, "BadWeightsHash");
  });

  it("keeps them in a store whose code is exactly one zero byte and then the weights", async function () {
    const [, founder] = await ethers.getSigners();
    const byz = await deploy(0, founder.address);
    const code = await ethers.provider.getCode(await byz.weightStore());
    expect((code.length - 2) / 2).to.equal(12901);
    expect(ethers.keccak256(code)).to.equal(ethers.keccak256("0x00" + WEIGHTS.slice(2)));
    expect(await byz.WEIGHTS_SHA256()).to.equal(fixture.weightsSha256);
  });

  it("has one set of weights: the published file, the test fixture and the contract's hash agree", async function () {
    const file = fs.readFileSync(path.join(__dirname, "..", "data", "weights.json"));
    const data = JSON.parse(file);
    expect(data.weights.length).to.equal(100);
    const fromFile = "0x" + data.weights.map((w) => {
      expect(w.length).to.equal(129);
      return w.map((v) => ((v + 256) % 256).toString(16).padStart(2, "0")).join("");
    }).join("");
    expect(fromFile).to.equal(WEIGHTS);
    expect(ethers.sha256(fromFile)).to.equal(fixture.weightsSha256);
    expect(ethers.sha256(file)).to.equal(fixture.weightsFileSha256);
    const tables = fs.readFileSync(path.join(__dirname, "..", "contracts", "ByzantineTables.sol"), "utf8");
    expect(tables.includes(fixture.weightsSha256)).to.equal(true);
    // the published roles: 20 poisoned clients, never read by the contract
    expect(data.roles.filter((r) => r !== "loyal").length).to.equal(20);
  });
});
