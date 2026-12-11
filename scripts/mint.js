// Mints one public token from your account.
// Usage: BYZANTINE_ADDRESS=0x... npx hardhat run scripts/mint.js --network sepolia                    (shows the cost, sends nothing)
//        BYZANTINE_ADDRESS=0x... CONFIRM_MINT=<the price in ETH> npx hardhat run scripts/mint.js --network sepolia   (mints)
// The token's client and image do not exist yet. Run scripts/reveal.js two blocks later.
//
// Carried over from Federation's scripts/mint.js.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { checkChain, isLocal, waitMined, refuseIfPending, sendCarefully, eventsOf, refuseInEnvFile } = require("./lib/chain");

// A mint needs about 100,000 gas and does not depend on what else is waiting.
const MINT_GAS_LIMIT = 200000n;

async function main() {
  refuseInEnvFile();
  const chainId = await checkChain();
  const address = process.env.BYZANTINE_ADDRESS;
  if (!address || !ethers.isAddress(address)) throw new Error("Set BYZANTINE_ADDRESS to the deployed contract address.");
  if ((await ethers.provider.getCode(address)) === "0x") throw new Error(`There is no contract at ${address} on this network.`);
  const byz = await ethers.getContractAt("Byzantine", address);
  const [me] = await ethers.getSigners();

  let price, supply;
  try {                                                   // a contract that is not a collection must be said plainly, not as a decoding error
    price = await byz.price();
    supply = await byz.totalSupply();
  } catch (e) {
    throw new Error(
      `There is a contract at ${address} on this network, but it does not answer price() and totalSupply() ` +
        `like a Byzantine collection (${e.shortMessage || e.message}). Check the address. Nothing was sent.`
    );
  }
  console.log(`network:  ${network.name} (chain ${chainId})`);
  console.log(`contract: ${address}`);
  console.log(`minter:   ${me.address}`);
  console.log(`price:    ${ethers.formatEther(price)} ETH`);
  console.log(`minted:   ${supply} of 100`);
  console.log(`clients left to assign: ${100n - (await byz.revealed())}`);

  // If this folder holds deployment records for this chain, the address must be one of them.
  const dir = path.join(__dirname, "..", "deployments");
  let known = [];
  try {
    known = fs.readdirSync(dir).filter((f) => f.startsWith(`${chainId}-`) && f.endsWith(".json"));
  } catch (e) {
    // no records here: nothing to compare with
  }
  // compared without regard to letter case, as the deploy script reads record names
  const wanted = `${chainId}-${address}.json`.toLowerCase();
  if (known.length && !known.some((f) => f.toLowerCase() === wanted)) {
    throw new Error(
      `${address} is not a collection deployed from this folder on chain ${chainId} ` +
        `(recorded: ${known.map((f) => f.slice(`${chainId}-`.length, -5)).join(", ")}). Nothing was sent.`
    );
  }
  if (!known.length) {
    console.log("NOTE: no deployment record here to compare this address with, so the price above is whatever");
    console.log("      that address reports. Check the address and the price yourself before confirming.");
  }

  if ((await byz.revealed()) < 20n) {
    throw new Error(
      "Public minting is closed until the 20 founder tokens are revealed. Nothing was sent. Reveal them with:\n" +
        `  BYZANTINE_ADDRESS=${address} npx hardhat run scripts/reveal.js --network ${network.name}`
    );
  }

  // Try the mint without sending it, so a mint that cannot succeed costs nothing.
  try {
    await byz.mint.staticCall({ value: price });
  } catch (e) {
    throw new Error(`This mint would fail, so nothing was sent: ${e.shortMessage || e.message}`);
  }

  // The price comes from the contract, so it is confirmed by typing it back.
  if (!isLocal(chainId)) {
    const priceText = ethers.formatEther(price);
    const confirm = (process.env.CONFIRM_MINT || "").trim();
    if (confirm === "") {
      console.log("\nDry run only. Nothing was sent. To mint, repeat the price in ETH:");
      // Without a record to vouch for the address, the price is not put in the command: type it in.
      const fill = known.length ? priceText : "<the price you expect>";
      console.log(`  BYZANTINE_ADDRESS=${address} CONFIRM_MINT=${fill} npx hardhat run scripts/mint.js --network ${network.name}`);
      return;
    }
    let typed = null;
    try {
      typed = /^\d+(\.\d+)?$/.test(confirm) ? ethers.parseEther(confirm) : null;
    } catch (e) {
      typed = null;
    }
    if (typed !== price) {
      throw new Error(`CONFIRM_MINT must be the price shown above, ${priceText}. Nothing was sent.`);
    }
  }

  // A mint still waiting from an earlier run would make this a second, paid mint.
  await refuseIfPending(me.address);
  const twice =
    "Do NOT simply run this again: if the waiting mint is mined later, a second run would mint and pay twice.\n" +
    "Look the transaction up in a block explorer first. Run again only once it has been mined, or cancelled.";
  const sent = await sendCarefully(
    me,
    {
      populate: (nonce) => byz.mint.populateTransaction({ value: price, gasLimit: MINT_GAS_LIMIT, nonce }),
      send: (nonce) => byz.mint({ value: price, gasLimit: MINT_GAS_LIMIT, nonce }),
    },
    "The mint",
    twice
  );
  const receipt = await waitMined(sent, "The mint", twice);
  // Take the token number from this transaction's own Transfer event, not
  // from the supply counter, which other minters may have moved.
  const transfer = eventsOf(byz, receipt, "Transfer").find(
    (e) => e.args.to === me.address && e.args.from === ethers.ZeroAddress
  );
  if (!transfer) throw new Error("Mint succeeded but no Transfer event to your address was found.");
  console.log(`\nminted token ${transfer.args.tokenId} to ${me.address}`);
  console.log(`Its client and image are not fixed yet. In two blocks, reveal it with:`);
  console.log(`  BYZANTINE_ADDRESS=${address} npx hardhat run scripts/reveal.js --network ${network.name}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
