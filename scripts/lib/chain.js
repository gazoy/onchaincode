// Small helpers shared by the scripts. Carried over from Federation's scripts/lib/chain.js;
// only the gas limit for reveal() is Byzantine's own.
const { ethers, network } = require("hardhat");

const LOCAL_CHAIN_ID = 31337n;
const KNOWN_CHAINS = { mainnet: 1n, sepolia: 11155111n, hardhat: LOCAL_CHAIN_ID, localhost: LOCAL_CHAIN_ID };

// Stops unless the network name and the chain actually connected to agree.
// A node at localhost that reports a real chain id is refused, not trusted.
async function checkChain() {
  const { chainId } = await ethers.provider.getNetwork();
  const want = KNOWN_CHAINS[network.name];
  if (want === undefined) {
    throw new Error(`Network "${network.name}" is not one this project is built for (mainnet, sepolia, or local).`);
  }
  if (want !== chainId) {
    throw new Error(`Network "${network.name}" should be chain ${want} but the node reports chain ${chainId}.`);
  }
  return chainId;
}

// "Local" is decided by the chain id the node reports, never by the name alone.
const isLocal = (chainId) => chainId === LOCAL_CHAIN_ID;

const WAIT_MINUTES = 15;

// Waits until `count` more blocks exist. On a local chain it mines them.
// Gives up with an error after WAIT_MINUTES, so a stalled or unreachable node
// cannot leave a command hanging for ever.
async function waitBlocks(count) {
  const { chainId } = await ethers.provider.getNetwork();
  const start = await ethers.provider.getBlockNumber();
  if (isLocal(chainId)) {
    await network.provider.send("hardhat_mine", ["0x" + count.toString(16)]);
    return;
  }
  const deadline = Date.now() + WAIT_MINUTES * 60000;
  while ((await ethers.provider.getBlockNumber()) < start + count) {
    if (Date.now() > deadline) {
      throw new Error(
        `Waited ${WAIT_MINUTES} minutes and the chain did not advance ${count} block(s). ` +
          "The node may be stalled or unreachable."
      );
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

// Stops if the wallet already has a transaction waiting to be mined. Sending
// another on top of it could repeat what the waiting one is about to do.
async function refuseIfPending(address) {
  const latest = await ethers.provider.getTransactionCount(address, "latest");
  const pending = await ethers.provider.getTransactionCount(address, "pending");
  if (pending !== latest) {
    throw new Error(
      `The wallet has a transaction still waiting to be mined (nonce ${latest}). Nothing was sent. ` +
        "Wait for it, then run again. If it stays stuck, speed it up or cancel it from the wallet: " +
        `send a transaction with nonce ${latest} and a higher fee.`
    );
  }
}

// Waits for a sent transaction to be mined, for at most WAIT_MINUTES.
// `what` names it in the error, for example "The reveal". `warning` is added
// to the error when the wait runs out.
async function waitMined(tx, what, warning = "") {
  try {
    return await tx.wait(1, WAIT_MINUTES * 60000);
  } catch (e) {
    if (e && e.code === "TIMEOUT") {
      throw new Error(
        `${what} was sent but not mined within ${WAIT_MINUTES} minutes. Transaction ${tx.hash}, nonce ${tx.nonce}.\n` +
          "It may still be mined later. If it stays stuck, speed it up or cancel it from the wallet: " +
          `send a transaction with the same nonce (${tx.nonce}) and a higher fee.` +
          (warning ? `\n${warning}` : "")
      );
    }
    throw e;
  }
}

// Send a transaction and, when the SEND ITSELF fails, never say that nothing was sent: a node
// that errors or drops the connection may already hold the transaction. The account and the
// nonce are known before the call, so the operator is told exactly what to look up, and this
// asks the chain whether that nonce has since been used, which is what decides whether running
// again would pay twice. `send` receives the nonce to use.
async function sendCarefully(signer, job, what, warning = "") {
  const { ethers } = require("hardhat");
  const from = await signer.getAddress();
  const nonce = await signer.provider.getTransactionCount(from, "pending");
  // Where the key is in this process (PRIVATE_KEY in .env, which deploy.js already requires),
  // the transaction is signed HERE so its hash is known and printed before anything is sent --
  // as deploy.js does. A signer that cannot sign locally (a hardware wallet, a remote signer)
  // falls back to the account and the nonce, which is enough to look a transaction up.
  let signed = null, hash = null;
  if (process.env.PRIVATE_KEY && typeof job.populate === "function") {
    try {
      const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, signer.provider);
      if (wallet.address === from) {
        const filled = await wallet.populateTransaction({ ...(await job.populate(nonce)), nonce });
        signed = await wallet.signTransaction(filled);
        hash = ethers.keccak256(signed);
        console.log(`${what} is signed. Transaction ${hash}, nonce ${nonce}.`);
        console.log("   If anything goes wrong from here, look that hash up before running this again.");
      }
    } catch (e) {
      signed = null;
      hash = null;
    }
  }
  let tx;
  try {
    if (signed) {
      await signer.provider.broadcastTransaction(signed);
      tx = (await signer.provider.getTransaction(hash)) || {
        hash: hash,
        nonce: nonce,
        wait: (c, ms) => signer.provider.waitForTransaction(hash, c, ms),
      };
    } else {
      tx = await job.send(nonce);
    }
  } catch (e) {
    const why = e.shortMessage || e.message || String(e);
    let used = null;
    try {
      used = (await signer.provider.getTransactionCount(from, "latest")) > nonce;
    } catch (lookup) {
      // cannot tell: said as such below
    }
    throw new Error(
      `${what} could not be sent: ${why}\n` +
        `It MAY OR MAY NOT have reached the network. It was prepared from ${from} with nonce ${nonce}` +
        (hash ? `, as transaction ${hash}` : "") +
        ".\n" +
        (used === true
          ? "A transaction with that nonce has since been mined from this account, so it probably WAS sent."
          : used === false
            ? "No transaction with that nonce has been mined yet. One may still be waiting at a node."
            : "This run could not ask the node whether that nonce has been used.") +
        `\nLook ${hash ? "that transaction, and " : ""}${from}, up in a block explorer before running this again.` +
        (warning ? `\n${warning}` : "")
    );
  }
  console.log(`${what} was sent. Transaction ${tx.hash}, nonce ${tx.nonce}.`);
  return tx;
}

// The events of one contract in a receipt, parsed. A receipt that came back from a transaction
// this script broadcast itself carries raw logs -- ethers only attaches `fragment` to the logs of
// a call it made through the contract object -- so the interface does the parsing here, and both
// routes are read the same way.
function eventsOf(contract, receipt, name) {
  const out = [];
  for (const log of receipt.logs || []) {
    if (log.address && contract.target && log.address.toLowerCase() !== String(contract.target).toLowerCase()) continue;
    let parsed = null;
    try {
      parsed = contract.interface.parseLog({ topics: Array.from(log.topics), data: log.data });
    } catch (e) {
      parsed = null;
    }
    if (parsed && (name === undefined || parsed.name === name)) out.push(parsed);
  }
  return out;
}

// A gas limit for reveal() that covers every waiting token with headroom.
// Measured on the local chain: about 35,000 per token (0.7 million for the 20
// founder tokens, 2.6 million for 80 at once). The allowance is more than
// twice that, because a token whose hash must come from the EIP-2935 history
// contract, or that is re-anchored, costs more than one revealed straight away.
async function revealGasLimit(byz) {
  const waiting = (await byz.totalSupply()) - (await byz.revealed());
  const limit = 300000n + 80000n * waiting;
  return limit > 15000000n ? 15000000n : limit;
}

// These switches must be typed on the command line each time. Kept in .env,
// they would silently apply to every later run.
// Every switch that confirms a decision or waives a refusal. Kept in .env, any of them would
// apply silently to every later run: the price "confirmation" would confirm the file against
// itself, and the two permanent-decision refusals -- a zero price, a founder address with code --
// would be waived for ever by three lines nobody reads again.
const SWITCHES = [
  "CONFIRM_DEPLOY",
  "CONFIRM_PRICE_ETH",
  "CONFIRM_MINT",
  "ALLOW_HIGH_PRICE",
  "ALLOW_LOCAL",
  "ALLOW_REDEPLOY",
  "ALLOW_ZERO_PRICE",
  "ALLOW_FOUNDER_CODE",
];

function refuseInEnvFile(names = SWITCHES) {
  const fs = require("fs");
  const path = require("path");
  const file = path.join(__dirname, "..", "..", ".env");
  if (!fs.existsSync(file)) return;
  const keys = Object.keys(require("dotenv").parse(fs.readFileSync(file)));
  const found = names.filter((n) => keys.includes(n));
  if (found.length) throw new Error(`Remove ${found.join(", ")} from .env. Give it on the command line instead.`);
}

module.exports = { checkChain, isLocal, waitBlocks, waitMined, refuseIfPending, sendCarefully, eventsOf, revealGasLimit, refuseInEnvFile, WAIT_MINUTES };
