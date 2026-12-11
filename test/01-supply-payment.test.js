const { expect } = require("chai");
const { ethers } = require("hardhat");
const { openMinting, mine, deploy } = require("./helpers/util");

const PRICE = ethers.parseEther("0.01");

describe("supply and payment", function () {
  let fed, owner, founder, alice;

  beforeEach(async function () {
    [owner, founder, alice] = await ethers.getSigners();
    fed = await deploy(PRICE, founder.address);
  });

  it("mints tokens 1 to 20 to the founder at deployment", async function () {
    expect(await fed.totalSupply()).to.equal(20n);
    expect(await fed.balanceOf(founder.address)).to.equal(20n);
    for (const id of [1, 10, 20]) expect(await fed.ownerOf(id)).to.equal(founder.address);
    await expect(fed.ownerOf(0)).to.be.revertedWithCustomError(fed, "ERC721NonexistentToken");
    await expect(fed.ownerOf(21)).to.be.revertedWithCustomError(fed, "ERC721NonexistentToken");
  });

  it("keeps public minting closed until all 20 founder tokens are revealed", async function () {
    await expect(fed.connect(alice).mint({ value: PRICE })).to.be.revertedWithCustomError(fed, "FoundersNotRevealed");
    await expect(fed.connect(alice).mint({ value: 0 })).to.be.revertedWithCustomError(fed, "FoundersNotRevealed");
    // founders left to expire are re-anchored, not revealed: still closed
    await mine(300);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(0n);
    await expect(fed.connect(alice).mint({ value: PRICE })).to.be.revertedWithCustomError(fed, "FoundersNotRevealed");
    expect(await fed.totalSupply()).to.equal(20n);
    expect(await ethers.provider.getBalance(await fed.getAddress())).to.equal(0n);
    // once they are revealed minting opens
    await mine(2);
    await fed.connect(alice).reveal();
    expect(await fed.revealed()).to.equal(20n);
    await fed.connect(alice).mint({ value: PRICE });
    expect(await fed.ownerOf(21)).to.equal(alice.address);
  });

  it("requires exactly the set price", async function () {
    await openMinting(fed);
    await expect(fed.connect(alice).mint({ value: 0 })).to.be.revertedWithCustomError(fed, "WrongPrice");
    await expect(fed.connect(alice).mint({ value: PRICE - 1n })).to.be.revertedWithCustomError(fed, "WrongPrice");
    await expect(fed.connect(alice).mint({ value: PRICE + 1n })).to.be.revertedWithCustomError(fed, "WrongPrice");
    await fed.connect(alice).mint({ value: PRICE });
    expect(await fed.ownerOf(21)).to.equal(alice.address);
    expect(await ethers.provider.getBalance(await fed.getAddress())).to.equal(PRICE);
  });

  it("allows exactly 80 public mints and rejects the 81st", async function () {
    await openMinting(fed);
    for (let i = 0; i < 80; i++) await fed.connect(alice).mint({ value: PRICE });
    expect(await fed.totalSupply()).to.equal(100n);
    expect(await fed.balanceOf(alice.address)).to.equal(80n);
    expect(await fed.ownerOf(100)).to.equal(alice.address);
    await expect(fed.connect(alice).mint({ value: PRICE })).to.be.revertedWithCustomError(fed, "SoldOut");
    await expect(fed.ownerOf(101)).to.be.revertedWithCustomError(fed, "ERC721NonexistentToken");
    expect(await fed.totalSupply()).to.equal(100n);
  });

  it("rejects ETH sent directly", async function () {
    await expect(alice.sendTransaction({ to: await fed.getAddress(), value: 1n })).to.be.reverted;
  });

  it("has no way to change price, supply, weights or the rule after deployment", async function () {
    const mutating = fed.interface.fragments
      .filter((f) => f.type === "function" && f.stateMutability !== "view" && f.stateMutability !== "pure")
      .map((f) => f.name)
      .sort();
    expect(mutating).to.deep.equal(
      [
        "acceptOwnership",
        "approve",
        "mint",
        "reveal",
        "safeTransferFrom",
        "safeTransferFrom",
        "setApprovalForAll",
        "transferFrom",
        "transferOwnership",
        "withdraw",
      ].sort()
    );
  });
});
