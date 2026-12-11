const { expect } = require("chai");
const { ethers } = require("hardhat");
const model = require("./helpers/util");
const { WEIGHTS } = model;

const PRICE = ethers.parseEther("0.01");

describe("attacks and bad inputs", function () {
  let fed, founder, alice, Fed;

  beforeEach(async function () {
    [, founder, alice] = await ethers.getSigners();
    Fed = await ethers.getContractFactory("Byzantine");
    fed = await Fed.deploy(PRICE, founder.address, WEIGHTS);
  });

  it("gives a minting contract no seed to read: none exists during the mint (the unassigned clients stay public)", async function () {
    await model.openMinting(fed);
    const peeker = await (await ethers.getContractFactory("Peeker")).deploy();
    await peeker.go(await fed.getAddress(), { value: PRICE });
    expect(await peeker.seenId()).to.equal(21n);
    expect(await peeker.seenSeed()).to.equal(ethers.ZeroHash);
    expect(await peeker.seenRevealed()).to.be.lessThan(21n);
  });

  it("survives re-entry into mint and reveal from the receiver hook", async function () {
    await model.openMinting(fed);
    const re = await (await ethers.getContractFactory("Reenterer")).deploy();
    await re.attack(await fed.getAddress(), 3, { value: PRICE * 4n });
    expect(await fed.totalSupply()).to.equal(24n);
    expect(await fed.balanceOf(await re.getAddress())).to.equal(4n);
    expect(await ethers.provider.getBalance(await fed.getAddress())).to.equal(PRICE * 4n);
    for (let id = 21; id <= 24; id++) expect(await fed.ownerOf(id)).to.equal(await re.getAddress());

    // every revealed token still holds a different client
    await model.mine(2);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(24n);
    const seen = new Set();
    for (let id = 1; id <= 24; id++) seen.add(await fed.clientOf(id));
    expect(seen.size).to.equal(24);
  });

  it("cannot be re-entered past the cap", async function () {
    await model.openMinting(fed);
    for (let i = 0; i < 78; i++) await fed.connect(alice).mint({ value: PRICE });
    const re = await (await ethers.getContractFactory("Reenterer")).deploy();
    await expect(re.attack(await fed.getAddress(), 5, { value: PRICE * 6n })).to.be.revertedWithCustomError(fed, "SoldOut");
    expect(await fed.totalSupply()).to.equal(98n);
  });

  it("refuses a founder that is the zero address or cannot hold tokens", async function () {
    await expect(Fed.deploy(PRICE, ethers.ZeroAddress, WEIGHTS)).to.be.revertedWithCustomError(fed, "ERC721InvalidReceiver");
    const bad = await (await ethers.getContractFactory("NoReceiver")).deploy();
    await expect(Fed.deploy(PRICE, await bad.getAddress(), WEIGHTS)).to.be.reverted;
  });

  it("accepts a founder contract that can hold tokens", async function () {
    const good = await (await ethers.getContractFactory("GoodReceiver")).deploy();
    const f2 = await Fed.deploy(PRICE, await good.getAddress(), WEIGHTS);
    expect(await f2.balanceOf(await good.getAddress())).to.equal(20n);
  });
});
