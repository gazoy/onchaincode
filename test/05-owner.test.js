const { expect } = require("chai");
const { ethers } = require("hardhat");
const { openMinting, deploy, WEIGHTS } = require("./helpers/util");

const PRICE = ethers.parseEther("0.01");

describe("owner and proceeds", function () {
  let fed, owner, founder, alice, bob;

  beforeEach(async function () {
    [owner, founder, alice, bob] = await ethers.getSigners();
    fed = await deploy(PRICE, founder.address);
    await openMinting(fed);
    await fed.connect(alice).mint({ value: PRICE });
  });

  it("lets only the owner withdraw, to any address it names", async function () {
    await expect(fed.connect(alice).withdraw(alice.address)).to.be.revertedWithCustomError(
      fed,
      "OwnableUnauthorizedAccount"
    );
    await expect(fed.connect(founder).withdraw(founder.address)).to.be.revertedWithCustomError(
      fed,
      "OwnableUnauthorizedAccount"
    );
    await expect(fed.withdraw(ethers.ZeroAddress)).to.be.revertedWithCustomError(fed, "ZeroAddress");
    const tx = fed.withdraw(bob.address);
    await expect(tx).to.changeEtherBalance(bob, PRICE);
    await expect(tx).to.emit(fed, "Withdrawn").withArgs(bob.address, PRICE);
    expect(await ethers.provider.getBalance(await fed.getAddress())).to.equal(0n);
  });

  it("reports a failed payout instead of losing the money", async function () {
    const rejecter = await (await ethers.getContractFactory("NoReceiver")).deploy();
    await expect(fed.withdraw(await rejecter.getAddress())).to.be.revertedWithCustomError(fed, "WithdrawFailed");
    expect(await ethers.provider.getBalance(await fed.getAddress())).to.equal(PRICE);
  });

  it("hands ownership over in two steps and cannot be renounced", async function () {
    await expect(fed.connect(alice).transferOwnership(alice.address)).to.be.revertedWithCustomError(
      fed,
      "OwnableUnauthorizedAccount"
    );
    await fed.transferOwnership(bob.address);
    expect(await fed.owner()).to.equal(owner.address); // nothing changes until bob accepts
    await expect(fed.connect(alice).acceptOwnership()).to.be.revertedWithCustomError(fed, "OwnableUnauthorizedAccount");
    await fed.connect(bob).acceptOwnership();
    expect(await fed.owner()).to.equal(bob.address);
    await expect(fed.withdraw(owner.address)).to.be.revertedWithCustomError(fed, "OwnableUnauthorizedAccount");
    await expect(fed.connect(bob).renounceOwnership()).to.be.revertedWithCustomError(fed, "RenounceDisabled");
    await expect(fed.connect(bob).withdraw(bob.address)).to.changeEtherBalance(bob, PRICE);
  });

  it("does not lock proceeds when the deployer is a contract that cannot receive ETH", async function () {
    const factory = await (await ethers.getContractFactory("Factory")).deploy();
    await factory.deploy(PRICE, founder.address, WEIGHTS);
    const f2 = await ethers.getContractAt("Byzantine", await factory.fed());
    await openMinting(f2);
    await f2.connect(alice).mint({ value: PRICE });
    expect(await f2.owner()).to.equal(await factory.getAddress());
    await expect(factory.withdrawTo(bob.address)).to.changeEtherBalance(bob, PRICE);
    await factory.handOver(bob.address);
    await f2.connect(bob).acceptOwnership();
    expect(await f2.owner()).to.equal(bob.address);
  });
});
