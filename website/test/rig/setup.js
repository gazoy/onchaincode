// Puts the rig's chain into the state the page is tested against: the collection deployed,
// every token minted, and as many revealed as asked for. Writes what the page copy needs to
// website/test/rig/state.json.
//
//   npx hardhat run website/test/rig/setup.js --network rig
//
// REVEAL=n stops after n revealed tokens (default: all 100).
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");

const PRICE = 20000000000000000n;   // 0.02 ETH, the rig's price

async function mine(n) { await network.provider.send("hardhat_mine", ["0x" + n.toString(16)]); }

async function main() {
  const want = Number(process.env.REVEAL || 100);
  const [deployer, founder, alice] = await ethers.getSigners();
  const weights = require(path.join(__dirname, "..", "..", "..", "test", "fixture.json")).weights;
  const byz = await (await ethers.getContractFactory("Byzantine")).deploy(PRICE, founder.address, weights);
  await byz.waitForDeployment();
  const addr = await byz.getAddress();
  await mine(2);
  await (await byz.reveal()).wait();                      // the 20 founder tokens

  let revealed = 20;
  while (revealed < want) {
    const batch = Math.min(10, want - revealed);
    for (let i = 0; i < batch; i++) await (await byz.connect(alice).mint({ value: PRICE })).wait();
    await mine(2);
    await (await byz.reveal()).wait();
    revealed = Number(await byz.revealed());
  }
  // tokens minted but not revealed, so the page's "waiting" cells and Reveal button are exercised
  if (want < 100) for (let i = 0; i < Math.min(3, 100 - Number(await byz.totalSupply())); i++) await (await byz.connect(alice).mint({ value: PRICE })).wait();

  const state = {
    address: addr,
    price: PRICE.toString(),
    total: Number(await byz.totalSupply()),
    revealed: Number(await byz.revealed()),
    weightStore: await byz.weightStore(),
    deployer: deployer.address,
    founder: founder.address,
    clients: [],
    seeds: [],
    verdicts: await byz.verdicts()
  };
  for (let id = 1; id <= state.revealed; id++) {
    state.clients.push(Number(await byz.clientOf(id)));
    state.seeds.push(await byz.seedOf(id));
  }
  fs.writeFileSync(path.join(__dirname, "state.json"), JSON.stringify(state, null, 2) + "\n");
  console.log(`rig: ${addr}, ${state.total} minted, ${state.revealed} revealed, price ${ethers.formatEther(PRICE)} ETH`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
