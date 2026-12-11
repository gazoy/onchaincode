const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const fixture = require("../fixture.json");

const WEIGHTS = fixture.weights;
const CAP = 16_777_216; // the most gas one call may use
const CALL = { gasLimit: CAP };

async function mine(n) {
  await network.provider.send("hardhat_mine", ["0x" + n.toString(16)]);
}

// Deploys the collection with the real stored weights.
async function deploy(price, founder, signer) {
  const factory = await ethers.getContractFactory("Byzantine", signer);
  return factory.deploy(price, founder, WEIGHTS);
}

// Reveals the 20 founder tokens, which is what opens public minting.
async function openMinting(byz) {
  await mine(2);
  await byz.reveal();
}

// TEST INSTRUMENTATION ONLY. Writes a chosen reveal order straight into storage:
// `revealed` (slot 9) and the packed `_client` array (slots 17 to 20, one byte per
// token, lowest byte first). The founders must be revealed first, so that the layout
// can be checked against `clientOf` before anything is written.
async function forceOrder(byz, order) {
  const addr = await byz.getAddress();
  expect(BigInt(await ethers.provider.getStorage(addr, 9)), "slot 9 is not `revealed`").to.equal(20n);
  const slot17 = BigInt(await ethers.provider.getStorage(addr, 17));
  for (let id = 1; id <= 20; id++) {
    expect((slot17 >> BigInt(8 * (id - 1))) & 0xffn, "slot 17 is not `_client`").to.equal(await byz.clientOf(id));
  }
  for (let s = 0; s < 4; s++) {
    let v = 0n;
    for (let k = 0; k < 32 && s * 32 + k < order.length; k++) v |= BigInt(order[s * 32 + k]) << BigInt(8 * k);
    await network.provider.send("hardhat_setStorageAt", [addr, ethers.toBeHex(17 + s), ethers.toBeHex(v, 32)]);
  }
  await network.provider.send("hardhat_setStorageAt", [addr, "0x9", ethers.toBeHex(order.length, 32)]);
  expect(await byz.revealed()).to.equal(BigInt(order.length));
  // clientOf answers only for minted tokens; the founders' 20 always exist
  for (const id of [1, 7, 20]) {
    if (id <= order.length) expect(await byz.clientOf(id)).to.equal(BigInt(order[id - 1]));
  }
}

// TEST INSTRUMENTATION ONLY. Writes chosen seeds into the `seedOf` mapping (slot 10) for
// tokens 1..seeds.length. The founders must be revealed first, so the slot can be checked.
async function forceSeeds(byz, seeds) {
  const addr = await byz.getAddress();
  const slotOf = (id) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [id, 10]));
  expect(await ethers.provider.getStorage(addr, slotOf(1)), "slot 10 is not `seedOf`").to.equal(await byz.seedOf(1));
  for (let id = 1; id <= seeds.length; id++) {
    await network.provider.send("hardhat_setStorageAt", [addr, slotOf(id), seeds[id - 1]]);
  }
  expect(await byz.seedOf(1)).to.equal(seeds[0]);
  expect(await byz.seedOf(seeds.length)).to.equal(seeds[seeds.length - 1]);
}

// TEST INSTRUMENTATION ONLY. Replaces the weight store's code, so the real collection
// bytecode can be run on weights its constructor would refuse.
async function swapWeights(byz, weights) {
  const store = await byz.weightStore();
  await network.provider.send("hardhat_setCode", [store, "0x00" + weights.slice(2)]);
}

module.exports = { WEIGHTS, CAP, CALL, fixture, mine, deploy, openMinting, forceOrder, forceSeeds, swapWeights };
