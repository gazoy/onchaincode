// Reveals every token that is ready, and reports which earlier tokens the reveal changed.
// Usage: BYZANTINE_ADDRESS=0x... npx hardhat run scripts/reveal.js --network sepolia
//
// Run this soon after each mint, and at least every 12 hours while tokens are
// waiting. A token left unrevealed for about 27 hours on Ethereum is
// re-anchored and gets a different seed.
// reveal() handles every waiting token in one transaction, about 35,000 gas each.
// Exits with an error if tokens are still waiting when it finishes.
//
// Unlike deploy.js and mint.js, this script has NO confirmation switch and sends on the first
// run. That is deliberate: a reveal takes no payment, cannot be aimed at a particular outcome,
// anyone may reveal anyone's token, and it is meant to be run often. It costs only gas. The
// README says so too; if that ever stops being true, this script needs a confirmation.
//
// Carried over from Federation's scripts/reveal.js. Federation saved each token's glyph
// here; Byzantine's image comes from tokenURI, which costs up to 11.91 million gas to read
// and may be refused by a public endpoint, so this script does not read images at all. What
// it reports instead is the rule's verdicts, which a reveal can change for earlier tokens.
const { ethers } = require("hardhat");
const { checkChain, waitBlocks, waitMined, refuseIfPending, sendCarefully, eventsOf, revealGasLimit, refuseInEnvFile } = require("./lib/chain");

const MAX_ROUNDS = 3;

// The rule's verdict on every revealed token, or null if the endpoint would not run the read.
// One byte per revealed token, in token order.
async function verdictsOrNull(byz, revealed) {
  if (revealed === 0n) return null;
  try {
    return await byz.verdicts();
  } catch (e) {
    console.log(`(could not read the verdicts: ${e.shortMessage || e.message})`);
    return null;
  }
}

const verdictOf = (verdicts, id) => (verdicts === null ? null : verdicts.slice(2 * Number(id), 2 * Number(id) + 2) === "01");

async function main() {
  refuseInEnvFile();
  await checkChain();
  const address = process.env.BYZANTINE_ADDRESS;
  if (!address || !ethers.isAddress(address)) throw new Error("Set BYZANTINE_ADDRESS to the deployed contract address.");
  if ((await ethers.provider.getCode(address)) === "0x") throw new Error(`There is no contract at ${address} on this network.`);
  const byz = await ethers.getContractAt("Byzantine", address);

  const was = { revealed: await byz.revealed() };
  was.verdicts = await verdictsOrNull(byz, was.revealed);

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const head = (await byz.revealed()) + 1n;
    if (head > (await byz.totalSupply())) break;

    // Nothing can happen until the block after the head token's anchor has
    // been mined, so wait for it instead of paying for an empty transaction.
    const ready = BigInt(await ethers.provider.getBlockNumber()) + 1n > (await byz.anchorOf(head)) + 1n;
    const held = (await byz.heldHashOf(head)) !== ethers.ZeroHash;
    if (!ready && !held) {
      await waitBlocks(2);
      continue;
    }

    try {
      await byz.reveal.staticCall(); // try it without sending
    } catch (e) {
      throw new Error(`reveal() would fail, so nothing was sent: ${e.shortMessage || e.message}`);
    }
    // A reveal still waiting from an earlier run will do the job: do not queue another behind it.
    const signer = (await ethers.getSigners())[0];
    await refuseIfPending(signer.address);
    const limit = await revealGasLimit(byz);
    const sent = await sendCarefully(
      signer,
      { populate: (nonce) => byz.reveal.populateTransaction({ gasLimit: limit, nonce }), send: (nonce) => byz.reveal({ gasLimit: limit, nonce }) },
      "The reveal"
    );
    const receipt = await waitMined(sent, "The reveal");
    const named = (n) => eventsOf(byz, receipt, n);
    console.log(`round ${round}: revealed ${named("Revealed").length}, re-anchored ${named("Reanchored").length}, ${receipt.gasUsed} gas`);
    if (named("Reanchored").length) console.log("  NOTE: re-anchored tokens waited too long and will get different seeds.");
    if (named("BatchMetadataUpdate").length) {
      const [from, to] = named("BatchMetadataUpdate")[0].args;
      console.log(`  tokens ${from} to ${to} were flagged for refresh: this reveal can have changed their verdicts`);
    }
    if ((await byz.revealed()) < (await byz.totalSupply()) && round < MAX_ROUNDS) await waitBlocks(2);
  }

  const revealed = await byz.revealed();
  const total = await byz.totalSupply();
  console.log(`${revealed} of ${total} tokens are revealed`);

  // What this reveal did to the collection. A token's verdict, its image and its `Verdict`
  // attribute all change together, and none of them is final until all 100 are revealed.
  const now = await verdictsOrNull(byz, revealed);
  if (now !== null) {
    const newly = [];
    for (let id = was.revealed + 1n; id <= revealed; id++) newly.push(id);
    if (newly.length) {
      const lines = [];
      for (const id of newly) lines.push(`${id} (client ${await byz.clientOf(id)}, ${verdictOf(now, id) ? "trusted" : "rejected"})`);
      console.log(`newly revealed: ${lines.join(", ")}`);
    }
    const changed = [];
    if (was.verdicts !== null) {
      for (let id = 1n; id <= was.revealed; id++) {
        if (verdictOf(was.verdicts, id) !== verdictOf(now, id)) changed.push(`${id} is now ${verdictOf(now, id) ? "trusted" : "rejected"}`);
      }
    }
    if (changed.length) {
      console.log(`verdicts changed for ${changed.length} earlier token(s): ${changed.join(", ")}`);
      console.log("Their images and their Verdict attributes changed with them. The contract emitted the ERC-4906");
      console.log("events for this; a marketplace that caches metadata may still need to be asked to refresh.");
    } else if (was.verdicts !== null && revealed > was.revealed) {
      console.log("no earlier token changed verdict");
    }
    if (revealed === 100n) console.log("All 100 tokens are revealed, so every verdict is now final.");
    else console.log(`No verdict is final: ${100n - revealed} token(s) are still unrevealed.`);
  }

  if (revealed < total) throw new Error(`${total - revealed} token(s) are still waiting. Run this again shortly.`);
}

main().catch((e) => {
  console.error(e.message || e);
  if (/ minutes/.test(String(e.message))) {
    console.error("Nothing is lost. Run the same command again later to finish: it will not send a second reveal while one is waiting.");
  }
  process.exit(1);
});
