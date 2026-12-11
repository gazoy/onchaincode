const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { mine, deploy, WEIGHTS } = require("./helpers/util");

const HISTORY = "0x0000F90827F1C53a10cb7A02335B175320002935";

async function hashAfterAnchor(fed, id) {
  const anchor = await fed.anchorOf(id);
  return (await ethers.provider.getBlock(Number(anchor) + 1)).hash;
}

async function seedFrom(fed, id, hash) {
  return ethers.solidityPackedKeccak256(["bytes32", "uint256", "address"], [hash, id, await fed.getAddress()]);
}

const expectedSeed = async (fed, id) => seedFrom(fed, id, await hashAfterAnchor(fed, id));

const events = (receipt, name) => receipt.logs.filter((l) => l.fragment && l.fragment.name === name);

// Puts a stand-in for the EIP-2935 history contract at its real address.
async function installHistory() {
  const fake = await (await ethers.getContractFactory("FakeHistory")).deploy();
  const code = await ethers.provider.getCode(await fake.getAddress());
  await network.provider.send("hardhat_setCode", [HISTORY, code]);
  return ethers.getContractAt("FakeHistory", HISTORY);
}

describe("reveal", function () {
  let fed, founder, alice, deployBlock;

  beforeEach(async function () {
    // Start every test with no history contract; tests that need one install it.
    await network.provider.send("hardhat_setCode", [HISTORY, "0x"]);
    [, founder, alice] = await ethers.getSigners();
    fed = await deploy(0, founder.address);
    deployBlock = (await fed.deploymentTransaction().wait()).blockNumber;
  });

  it("gives a new token no seed and no client until it is revealed", async function () {
    expect(await fed.revealed()).to.equal(0n);
    expect(await fed.seedOf(1)).to.equal(ethers.ZeroHash);
    await expect(fed.clientOf(1)).to.be.revertedWithCustomError(fed, "NotRevealed");
    await expect(fed.trustedOf(1)).to.be.revertedWithCustomError(fed, "NotRevealed");
    await expect(fed.verdicts()).to.be.revertedWithCustomError(fed, "NotRevealed");
    await expect(fed.clientOf(21)).to.be.revertedWithCustomError(fed, "ERC721NonexistentToken");
    await expect(fed.trustedOf(21)).to.be.revertedWithCustomError(fed, "ERC721NonexistentToken");
  });

  it("cannot reveal until the block after the anchor has been mined", async function () {
    await fed.reveal(); // lands in the block right after deployment: too early
    expect(await fed.revealed()).to.equal(0n);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(20n);
  });

  it("derives each seed from the hash of the block after the anchor block", async function () {
    await mine(2);
    const receipt = await (await fed.reveal()).wait();
    expect(events(receipt, "Revealed").length).to.equal(20);
    expect(events(receipt, "MetadataUpdate").length).to.equal(20);
    for (const id of [1, 7, 20]) expect(await fed.seedOf(id)).to.equal(await expectedSeed(fed, id));
    const seeds = new Set();
    for (let id = 1; id <= 20; id++) seeds.add(await fed.seedOf(id));
    expect(seeds.size).to.equal(20);
    expect(await fed.supportsInterface("0x49064906")).to.equal(true);
    expect(await fed.supportsInterface("0x80ac58cd")).to.equal(true);
  });

  it("does not reveal during a mint, so a mint costs the same whatever is waiting", async function () {
    await mine(2);
    await fed.reveal(); // the founders, which opens minting
    const first = await (await fed.connect(alice).mint()).wait();
    expect(await fed.revealed()).to.equal(20n);
    await mine(300);
    const second = await (await fed.connect(alice).mint()).wait();
    expect(await fed.revealed()).to.equal(20n);
    expect(await fed.seedOf(21)).to.equal(ethers.ZeroHash);
    // the first mint pays once for the buyer's first balance entry; nothing else differs
    expect(first.gasUsed - second.gasUsed).to.equal(17100n);
    expect(first.gasUsed < 110000n).to.equal(true);
  });

  it("lets anyone reveal and never changes a seed once it is fixed", async function () {
    await mine(2);
    await fed.connect(alice).reveal();
    const seed = await fed.seedOf(5);
    await mine(600);
    await fed.connect(alice).reveal();
    await fed.reveal();
    expect(await fed.seedOf(5)).to.equal(seed);
    expect(await fed.revealed()).to.equal(20n);
  });

  it("reveals at exactly 256 blocks after the hash block when there is no longer history", async function () {
    // founders anchor at deployBlock; their hash block is deployBlock + 1
    await mine(256);
    const receipt = await (await fed.reveal()).wait();
    expect(receipt.blockNumber).to.equal(deployBlock + 1 + 256);
    expect(events(receipt, "Reanchored").length).to.equal(0);
    expect(await fed.revealed()).to.equal(20n);
    expect(await fed.seedOf(1)).to.equal(await expectedSeed(fed, 1));
  });

  it("re-anchors one block later, at 257, instead of using a zero hash", async function () {
    await mine(257);
    const receipt = await (await fed.reveal()).wait();
    expect(receipt.blockNumber).to.equal(deployBlock + 1 + 257);
    expect(events(receipt, "Reanchored").length).to.equal(20);
    expect(await fed.revealed()).to.equal(0n);
    expect(await fed.anchorOf(1)).to.equal(BigInt(receipt.blockNumber));

    await mine(2);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(20n);
    expect(await fed.seedOf(1)).to.equal(await expectedSeed(fed, 1));
    expect(await fed.seedOf(1)).to.not.equal(await seedFrom(fed, 1, ethers.ZeroHash));
  });

  it("uses the long history, when the chain has it, instead of re-anchoring", async function () {
    const history = await installHistory();
    const target = deployBlock + 1;
    const hash = (await ethers.provider.getBlock(target)).hash;
    await mine(5000);
    await history.put(target, hash);
    const receipt = await (await fed.reveal()).wait();
    expect(events(receipt, "Reanchored").length).to.equal(0);
    expect(await fed.revealed()).to.equal(20n);
    expect(await fed.seedOf(3)).to.equal(await seedFrom(fed, 3, hash));
  });

  it("reads the long history at exactly 8191 blocks and re-anchors at 8192", async function () {
    const history = await installHistory();
    const target = deployBlock + 1;
    const hash = (await ethers.provider.getBlock(target)).hash;
    await history.put(target, hash);

    const snapshot = await network.provider.send("evm_snapshot", []);
    await mine(8191 - 2); // one block used by put(), one by the reveal itself
    let receipt = await (await fed.reveal()).wait();
    expect(receipt.blockNumber - target).to.equal(8191);
    expect(events(receipt, "Reanchored").length).to.equal(0);
    expect(await fed.revealed()).to.equal(20n);
    expect(await fed.seedOf(1)).to.equal(await seedFrom(fed, 1, hash));

    await network.provider.send("evm_revert", [snapshot]);
    await mine(8192 - 2);
    receipt = await (await fed.reveal()).wait();
    expect(receipt.blockNumber - target).to.equal(8192);
    expect(events(receipt, "Reanchored").length).to.equal(20);
    expect(await fed.revealed()).to.equal(0n);
  });

  it("re-anchors when the long history is in range but holds nothing for the block", async function () {
    await installHistory(); // nothing stored: it answers with 32 zero bytes
    await mine(1000);
    const receipt = await (await fed.reveal()).wait();
    expect(events(receipt, "Reanchored").length).to.equal(20);
    expect(await fed.revealed()).to.equal(0n);
  });

  it("treats a history answer of the wrong length as unreadable, and reads at most 32 bytes of it", async function () {
    const odd = await (await ethers.getContractFactory("OddHistory")).deploy();
    await network.provider.send("hardhat_setCode", [HISTORY, await ethers.provider.getCode(await odd.getAddress())]);
    const history = await ethers.getContractAt("OddHistory", HISTORY);
    await mine(300);

    for (const len of [0, 31, 33, 64, 120000]) {
      const snapshot = await network.provider.send("evm_snapshot", []);
      await history.setLen(len);
      const receipt = await (await fed.reveal()).wait();
      expect(events(receipt, "Reanchored").length, `length ${len}`).to.equal(20);
      expect(await fed.revealed()).to.equal(0n);
      // an oversized answer must not make the caller pay to copy it
      expect(receipt.gasUsed < 1500000n, `gas at length ${len}: ${receipt.gasUsed}`).to.equal(true);
      await network.provider.send("evm_revert", [snapshot]);
    }

    // exactly 32 bytes is accepted as a hash: this is the trust the header describes
    await history.setLen(32);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(20n);
    expect(await fed.seedOf(1)).to.equal(await seedFrom(fed, 1, "0x" + "11".repeat(32)));
  });

  it("gives the same result or none at all, whatever gas limit the caller chooses", async function () {
    // Founders are older than 256 blocks, so their hash comes from the history
    // contract. A caller must not be able to starve that call and force a re-roll.
    const history = await installHistory();
    const target = deployBlock + 1;
    const hash = (await ethers.provider.getBlock(target)).hash;
    await history.put(target, hash);
    await mine(300);
    const full = await seedFrom(fed, 1, hash);
    let succeeded = 0;
    for (let gas = 30000; gas <= 2400000; gas += 7919) {
      const snapshot = await network.provider.send("evm_snapshot", []);
      let ok = true;
      try {
        await (await fed.reveal({ gasLimit: gas })).wait();
      } catch (e) {
        ok = false;
      }
      if (ok) {
        succeeded++;
        expect(await fed.revealed(), `gas ${gas}`).to.equal(20n);
        expect(await fed.seedOf(1), `gas ${gas}`).to.equal(full);
        expect(await fed.anchorOf(1), `gas ${gas}`).to.equal(BigInt(deployBlock));
      } else {
        expect(await fed.revealed(), `gas ${gas}`).to.equal(0n);
      }
      await network.provider.send("evm_revert", [snapshot]);
    }
    expect(succeeded > 0).to.equal(true);
  });

  it("holds the hash of a ready token that is queued behind one that is not", async function () {
    await mine(2);
    await fed.reveal(); // the founders, which opens minting
    await fed.connect(alice).mint(); // token 21
    await mine(256); // token 21's hash block is now too old to read
    const mint22 = await (await fed.connect(alice).mint()).wait(); // token 22
    await mine(1);
    const hash22 = (await ethers.provider.getBlock(mint22.blockNumber + 1)).hash;
    const expected22 = await seedFrom(fed, 22, hash22);

    const receipt = await (await fed.reveal()).wait();
    expect(events(receipt, "Reanchored").length).to.equal(1); // token 21 only
    expect(events(receipt, "Revealed").length).to.equal(0);
    expect(await fed.anchorOf(21)).to.equal(BigInt(receipt.blockNumber));
    expect(await fed.heldHashOf(22)).to.equal(hash22);
    expect(await fed.anchorOf(22)).to.equal(BigInt(mint22.blockNumber));
    expect(await fed.revealed()).to.equal(20n);

    await mine(400); // without the held hash, token 22 would now have expired too
    const second = await (await fed.reveal()).wait();
    expect(events(second, "Reanchored").length).to.equal(1); // token 21 expired again
    expect(await fed.heldHashOf(22)).to.equal(hash22);
    await mine(2);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(22n);
    expect(await fed.seedOf(21)).to.equal(await expectedSeed(fed, 21));
    expect(await fed.seedOf(22)).to.equal(expected22);
    expect(await fed.heldHashOf(22)).to.equal(ethers.ZeroHash);
  });

  it("holds a hash read at the last block it is readable, 256 after its own", async function () {
    await mine(2);
    await fed.reveal(); // the founders, which opens minting
    const mint21 = await (await fed.connect(alice).mint()).wait(); // token 21
    const mint22 = await (await fed.connect(alice).mint()).wait(); // token 22, one block later
    expect(mint22.blockNumber).to.equal(mint21.blockNumber + 1);
    // The reveal below lands 257 blocks after token 21's hash block (too late)
    // and exactly 256 after token 22's (the last moment BLOCKHASH can read it).
    await mine(256);
    const hash22 = (await ethers.provider.getBlock(mint22.blockNumber + 1)).hash;
    const receipt = await (await fed.reveal()).wait();
    expect(receipt.blockNumber).to.equal(mint22.blockNumber + 1 + 256);
    const re = events(receipt, "Reanchored");
    expect(re.length).to.equal(1);
    expect(re[0].args[0]).to.equal(21n);
    expect(await fed.heldHashOf(22)).to.equal(hash22);
    expect(await fed.anchorOf(22)).to.equal(BigInt(mint22.blockNumber)); // a held token is not re-anchored
    expect(await fed.seedOf(22)).to.equal(ethers.ZeroHash); // held is not revealed
    expect(await fed.revealed()).to.equal(20n);

    // one block later the same token could no longer have been read: only the held hash saves it
    await mine(2);
    await fed.reveal();
    expect(await fed.revealed()).to.equal(22n);
    expect(await fed.seedOf(22)).to.equal(await seedFrom(fed, 22, hash22));
  });

  it("needs a gas limit under the cap, not just a gas charge under it, when 79 held hashes are released", async function () {
    // Clearing a held hash earns a refund at the end, so the limit a caller must
    // give is higher than the gas the receipt shows. The limit is what matters.
    const CAP = 16777216n;
    await mine(2);
    await fed.reveal(); // the founders
    await fed.connect(alice).mint(); // token 21
    await mine(256);
    for (let i = 0; i < 79; i++) await fed.connect(alice).mint(); // tokens 22 to 100
    await mine(1);
    const hold = await (await fed.reveal()).wait(); // 21 re-anchored, 22 to 100 held
    expect(events(hold, "Reanchored").length).to.equal(1);
    expect(await fed.heldHashOf(22)).to.not.equal(ethers.ZeroHash);
    expect(await fed.heldHashOf(100)).to.not.equal(ethers.ZeroHash);
    await mine(2);

    // smallest limit with which the release succeeds, by bisection on a call that changes nothing
    const works = async (gas) => {
      try {
        return (await fed.reveal.staticCall({ gasLimit: gas })) === 80n;
      } catch (e) {
        return false;
      }
    };
    let lo = 1000000n;
    let hi = CAP;
    expect(await works(hi)).to.equal(true);
    expect(await works(lo)).to.equal(false); // so the search really does close in on a boundary
    while (hi - lo > 2000n) {
      const mid = (lo + hi) / 2n;
      if (await works(mid)) hi = mid;
      else lo = mid;
    }
    const receipt = await (await fed.reveal({ gasLimit: hi })).wait();
    expect(events(receipt, "Revealed").length).to.equal(80);
    expect(await fed.revealed()).to.equal(100n);
    expect(hi > receipt.gasUsed).to.equal(true); // the limit really is above the charge
    expect(hi < CAP - 5000000n).to.equal(true); // and well under the cap
    console.log(`      releasing 79 held hashes: gas limit needed ${hi}, gas charged ${receipt.gasUsed}`);
  });

  it("reveals the largest possible queue, all 80 public tokens, in one call under the per-transaction gas cap", async function () {
    // Minting is closed until the founders are revealed, so at most 80 tokens can ever wait together.
    await mine(2);
    const founders = await (await fed.reveal()).wait();
    console.log(`      gas to reveal the 20 founder tokens: ${founders.gasUsed}`);
    for (let i = 0; i < 80; i++) await fed.connect(alice).mint();
    await mine(2);
    const receipt = await (await fed.reveal()).wait();
    expect(events(receipt, "Revealed").length).to.equal(80);
    expect(await fed.revealed()).to.equal(100n);
    expect(await fed.seedOf(100)).to.equal(await expectedSeed(fed, 100));
    console.log(`      gas to reveal 80 tokens at once: ${receipt.gasUsed}`);
    expect(receipt.gasUsed < 16777216n).to.equal(true);
    const again = await (await fed.reveal()).wait();
    expect(events(again, "Revealed").length).to.equal(0);
  });
});
