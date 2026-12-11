// Deploys Byzantine and reveals the 20 founder tokens.
// Usage: npx hardhat run scripts/deploy.js --network sepolia                                        (dry run, sends nothing)
//        CONFIRM_DEPLOY=<the founder address> npx hardhat run scripts/deploy.js --network sepolia   (deploys)
//
// Carried over from Federation's scripts/deploy.js. The differences are: the constructor
// also takes the 12,900 published weights, which are checked against every hash this
// repository states before anything is signed; the deployment transaction is checked to
// fit under the gas cap; and after deployment the runtime code, the weight store and the
// weights hash are checked against the audited build (scripts/lib/build.js).
//
// Nothing is assumed. MINT_PRICE_ETH and FOUNDER_ADDRESS must both be set in
// .env, because the price and the founder can never be changed afterwards.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { checkChain, isLocal, waitBlocks, waitMined, revealGasLimit, refuseInEnvFile, WAIT_MINUTES } = require("./lib/chain");
const build = require("./lib/build");

const PRICE_CEILING_ETH = "1";
const SEND_SECONDS = 60; // how long the node gets to answer while a deployment is prepared and sent
const CALL_CAP = 16777216n; // the most gas one call, including this deployment, may use

// Set to the transaction hash once this run may have put a deployment on the
// network. An unexpected error after that must not read as "nothing happened".
let sentNote = null;

function need(name) {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") throw new Error(`${name} is not set in .env. Set it explicitly.`);
  return v.trim();
}

// Writes a record so that a crash or a full disk cannot leave half a file:
// the new content goes to a temporary file, which then replaces the old one.
function writeRecord(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

const isHash = (x) => typeof x === "string" && ethers.isHexString(x, 32);

// Gives up on a network request that does not answer, instead of hanging.
function bounded(promise, seconds, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${seconds} seconds.`)), seconds * 1000);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Every deployment transaction a record knows about, each with the founder
// and price it was signed with. Returns null if anything in the record is not
// what this script writes.
function attemptsOf(rec) {
  const out = [];
  const add = (transaction, founder, priceWei) => {
    if (!isHash(transaction) || typeof founder !== "string" || typeof priceWei !== "string") return false;
    if (!out.some((a) => a.transaction === transaction)) out.push({ transaction, founder, priceWei });
    return true;
  };
  if (rec.attempts !== undefined) {
    if (!Array.isArray(rec.attempts)) return null;
    for (const a of rec.attempts) {
      if (a === null || typeof a !== "object" || !add(a.transaction, a.founder, a.priceWei)) return null;
    }
  }
  if (rec.transaction !== undefined && !add(rec.transaction, rec.founder, rec.priceWei)) return null;
  return out;
}

// Reports on deployments already recorded for this chain and sorts each one:
//   unrevealed  a contract exists but its founder tokens are not revealed.
//               It must be finished with reveal.js. Never deploy again.
//   unknown     something is recorded that this run cannot account for.
//   finished    a complete collection. Deploying again needs ALLOW_REDEPLOY.
// The contract address is taken from the FILE NAME, and the chain is asked
// about it, so a damaged record still stops a second deployment.
// `now` is what this run would deploy: { deployer, nonce, founder, priceWei }.
async function describeEarlier(dir, files, chainId, now) {
  const found = { unrevealed: 0, unknown: 0, finished: 0, attempts: [] };
  const byHand = (f) => `If you are sure it stands for nothing, delete deployments/${f} yourself and run again.`;
  for (const f of files) {
    const address = ethers.getAddress(f.slice(`${chainId}-`.length, -".json".length).toLowerCase());
    let rec = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) rec = parsed;
    } catch (e) {
      rec = null;
    }

    const code = await ethers.provider.getCode(address);
    if (code === "0x") {
      const attempts = rec === null ? null : attemptsOf(rec);
      const sound =
        attempts !== null &&
        typeof rec.deployer === "string" &&
        ethers.isAddress(rec.deployer) &&
        Number.isInteger(rec.nonce) &&
        rec.nonce >= 0 &&
        ethers.getCreateAddress({ from: rec.deployer, nonce: rec.nonce }) === address;
      if (!sound) {
        console.log(`\ndeployments/${f} cannot be read as a deployment record, and there is no contract at ${address} yet.`);
        console.log("A deployment may have been sent and may still be waiting. Look the deploying wallet up in a block explorer.");
        console.log(byHand(f));
        found.unknown++;
        continue;
      }
      // Has any recorded transaction been mined? With no contract at the address, a mined one failed.
      let failed = 0;
      let odd = false;
      for (const a of attempts) {
        const receipt = await ethers.provider.getTransactionReceipt(a.transaction);
        if (receipt === null) continue;
        if (receipt.status === 0) failed++;
        else odd = true;
      }
      if (odd) {
        console.log(`\ndeployments/${f} records a transaction that was mined and succeeded, yet there is no contract at ${address}.`);
        console.log("That should not be possible. Look the transaction up in a block explorer before doing anything else.");
        console.log(byHand(f));
        found.unknown++;
      } else if (failed) {
        console.log(`NOTE: deployments/${f} records a deployment that was mined and failed. It created no contract.`);
      } else if (rec.deployer !== now.deployer) {
        console.log(`\ndeployments/${f} records a deployment from another wallet, ${rec.deployer}, nonce ${rec.nonce}, not mined.`);
        if (attempts.length) console.log(`Transaction(s): ${attempts.map((a) => a.transaction).join(", ")}`);
        console.log("It may still be waiting, or may never have been sent. Look that wallet up in a block explorer.");
        console.log("If it is mined, run this command again. If it will never be mined:");
        console.log(byHand(f));
        found.unknown++;
      } else if (rec.nonce < now.nonce) {
        console.log(`NOTE: deployments/${f} records an attempt that was never mined and now never can be. It created no contract.`);
      } else if (rec.nonce > now.nonce) {
        console.log(`\ndeployments/${f} records an attempt with nonce ${rec.nonce}, but this wallet's next nonce is ${now.nonce}.`);
        console.log("That does not add up on this chain. Check that the network and the wallet are the ones you mean.");
        console.log(byHand(f));
        found.unknown++;
      } else {
        // Same wallet, same nonce. A new deployment takes those transactions'
        // place: only one of them can ever be mined, so this cannot make a
        // second collection. But ANY of them may be the one that is mined, so
        // none may carry a different price or founder from this run.
        const settings = attempts.length ? attempts : [{ transaction: null, founder: rec.founder, priceWei: rec.priceWei }];
        const differ = settings.filter((a) => a.founder !== now.founder || a.priceWei !== now.priceWei);
        const wayOut = () => {
          console.log(`from the wallet, send any transaction with nonce ${rec.nonce} and a higher fee than the waiting one (0 ETH to`);
          console.log("yourself will do), and wait until a transaction with that nonce is mined. Then check in a block explorer WHICH one");
          console.log("was mined: the earlier deployment may still have won. Then run this command again, and it will say where things stand.");
        };
        if (!Array.isArray(rec.attempts)) {
          console.log(`\ndeployments/${f} does not record which settings each attempt was signed with, and one has not been mined.`);
          if (attempts.length) console.log(`Transaction(s): ${attempts.map((a) => a.transaction).join(", ")}`);
          console.log("So this run cannot tell whether one of them could still be mined with other settings. First make sure none of them can be:");
          wayOut();
          found.unknown++;
        } else if (differ.length) {
          console.log(`\ndeployments/${f} records an earlier attempt from this wallet with the same nonce and DIFFERENT settings:`);
          for (const a of differ) {
            console.log(`  earlier: founder ${a.founder}, price ${a.priceWei} wei, transaction ${a.transaction || "(none recorded)"}`);
          }
          console.log(`  now:     founder ${now.founder}, price ${now.priceWei} wei`);
          console.log("That attempt could still be mined, and its price and founder would then be permanent.");
          console.log("Either put the earlier settings back in .env and run again, or first make sure it can never be mined:");
          wayOut();
          found.unknown++;
        } else {
          console.log(`NOTE: deployments/${f} records an earlier attempt with the same settings that has not been mined.`);
          console.log("      This run uses the same wallet and nonce, so only one of them can ever be mined.");
          for (const a of attempts) if (!found.attempts.some((x) => x.transaction === a.transaction)) found.attempts.push(a);
        }
      }
      continue;
    }

    // There is code at the address. Ask it what it is.
    let revealed, chainPrice, chainFounder;
    try {
      const byz = await ethers.getContractAt("Byzantine", address);
      revealed = await byz.revealed();
      chainPrice = (await byz.price()).toString();
      chainFounder = await byz.ownerOf(1);
    } catch (e) {
      // Only an answer that is wrong for a Byzantine contract (a revert, or data
      // that cannot be decoded) means "this is something else". A node or network
      // failure says nothing about the contract, and must never lead to advice to
      // delete the record of what may be a live collection.
      const text = `${e.shortMessage || ""} ${e.message || ""}`;
      const wrongAnswer = e.code === "CALL_EXCEPTION" || e.code === "BAD_DATA" || /revert|could not decode|invalid opcode/i.test(text);
      if (!wrongAnswer) {
        throw new Error(
          `The node gave an error when asked about the contract recorded in deployments/${f} (${address}): ${e.shortMessage || e.message}\n` +
            "That says nothing about the contract. Nothing was sent. Do NOT delete the record and do NOT change .env. Run the same command again."
        );
      }
      console.log(`\ndeployments/${f} points at ${address}, which holds code that does not answer as a Byzantine contract.`);
      console.log("Look that address up in a block explorer before doing anything else.");
      console.log(byHand(f));
      found.unknown++;
      continue;
    }
    if (rec === null) console.log(`NOTE: deployments/${f} cannot be read, but there is a Byzantine contract at ${address}.`);
    if (revealed < 20n) {
      console.log(`\nAn earlier run deployed the collection at ${address} but did not finish.`);
      console.log(`Only ${revealed} of 20 founder tokens are revealed. Do NOT deploy again.`);
      console.log(`It is permanent as deployed: price ${ethers.formatEther(chainPrice)} ETH, founder tokens sent to ${chainFounder}.`);
      const finish = `  BYZANTINE_ADDRESS=${address} npx hardhat run scripts/reveal.js --network ${network.name}`;
      if (chainPrice !== now.priceWei || chainFounder !== now.founder) {
        console.log("WARNING: that is NOT what .env says now. The contract cannot be changed, and .env does not affect it.");
        console.log(`         .env now says price ${ethers.formatEther(now.priceWei)} ETH, founder ${now.founder}.`);
        console.log("If the deployed settings are the ones you want, put them back in .env and finish it:");
        console.log(finish);
        console.log("If they are wrong, this collection has to be abandoned. It stays on the chain for ever, and anyone can");
        console.log("reveal it. The way out is to reveal it yourself with the command above, after which this script treats");
        console.log("it as a finished collection, and then deploy the one you want with ALLOW_REDEPLOY=yes.");
      } else {
        console.log("To finish it:");
        console.log(finish);
      }
      found.unrevealed++;
    } else {
      console.log(`NOTE: this chain already has a recorded collection at ${address}.`);
      found.finished++;
    }
  }
  return found;
}

// Lists this chain's entries in the deployments folder. Every one must be a
// record named <chainId>-<address>.json. Anything else that starts with the
// chain id is reported, never skipped: a record that is silently ignored
// cannot stop a second deployment.
function listRecords(dir, chainId) {
  const good = [];
  const bad = [];
  if (!fs.existsSync(dir)) return { good, bad };
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    throw new Error(`The deployments folder cannot be read (${e.message}). Nothing was sent. Fix that first.`);
  }
  const shape = new RegExp(`^${chainId}-0x[0-9a-fA-F]{40}\\.json$`);
  const args = new RegExp(`^${chainId}-0x[0-9a-fA-F]{40}\\.args\\.js$`);
  for (const name of names.sort()) {
    if (!name.startsWith(`${chainId}-`)) continue;
    if (shape.test(name)) {
      good.push(name);
    } else if (args.test(name)) {
      continue; // the constructor arguments this script writes for `hardhat verify`
    } else if (name.endsWith(".json.tmp") && shape.test(name.slice(0, -4)) && names.includes(name.slice(0, -4))) {
      // this script's own half-written copy of a record that exists: clear it away
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch (e) {
        bad.push(name);
      }
    } else {
      bad.push(name);
    }
  }
  return { good, bad };
}

async function main() {
  refuseInEnvFile();
  const chainId = await checkChain();

  // The weights the constructor will be given, with every hash this repository
  // states about them checked. Done first: it needs no network and no wallet.
  const weights = build.weights();
  console.log(`weights:   12,900 bytes, SHA-256 ${weights.sha256}`);
  console.log(`           data/weights.json SHA-256 ${weights.fileSha256}`);

  const priceText = need("MINT_PRICE_ETH");
  if (!/^\d+(\.\d+)?$/.test(priceText)) throw new Error(`MINT_PRICE_ETH is not a plain number: ${priceText}`);
  const price = ethers.parseEther(priceText);
  if (price > ethers.parseEther(PRICE_CEILING_ETH) && process.env.ALLOW_HIGH_PRICE !== "yes") {
    throw new Error(
      `MINT_PRICE_ETH is ${priceText} ETH, above the ${PRICE_CEILING_ETH} ETH safety ceiling. ` +
        "The value is in ETH, not wei. If it is really intended, add ALLOW_HIGH_PRICE=yes on the command line."
    );
  }

  const founderRaw = need("FOUNDER_ADDRESS");
  if (!ethers.isAddress(founderRaw)) throw new Error(`FOUNDER_ADDRESS is not a valid address: ${founderRaw}`);
  const founder = ethers.getAddress(founderRaw);
  if (founder === ethers.ZeroAddress) throw new Error("FOUNDER_ADDRESS is the zero address.");

  const [deployer] = await ethers.getSigners();
  // On a real network this script signs the deployment itself, so it needs the
  // private key from .env. Say so now, not after the operator has confirmed.
  let wallet = null;
  if (!isLocal(chainId)) {
    const key = Array.isArray(network.config.accounts) ? network.config.accounts[0] : undefined;
    try {
      wallet = typeof key === "string" ? new ethers.Wallet(key, ethers.provider) : null;
    } catch (e) {
      wallet = null;
    }
    if (wallet === null || wallet.address !== deployer.address) {
      throw new Error(
        "This script signs the deployment with a private key set as PRIVATE_KEY in .env. " +
          "A recovery phrase, a hardware wallet or a remote signer is not supported. Nothing was sent."
      );
    }
  }
  if ((await ethers.provider.getCode(deployer.address)) !== "0x") {
    throw new Error("The deploying account has contract code. Deploy from an ordinary wallet.");
  }
  // Count transactions still waiting to be mined, so the address below is the one this deployment will get.
  const nonce = await ethers.provider.getTransactionCount(deployer.address, "pending");
  if (nonce !== (await ethers.provider.getTransactionCount(deployer.address, "latest"))) {
    const latest = await ethers.provider.getTransactionCount(deployer.address, "latest");
    throw new Error(
      `The deploying wallet has a transaction still waiting to be mined (nonce ${latest}). Nothing was sent. ` +
        "Wait for it, then run again. If it stays stuck, speed it up or cancel it from the wallet: " +
        `send a transaction with nonce ${latest} and a higher fee. Then run again.`
    );
  }
  const predicted = ethers.getCreateAddress({ from: deployer.address, nonce });
  if (founder === predicted) {
    throw new Error("FOUNDER_ADDRESS is the address this deployment would create. The founder tokens would be locked.");
  }
  const founderIsContract = (await ethers.provider.getCode(founder)) !== "0x";
  const founderUnused =
    !founderIsContract &&
    (await ethers.provider.getTransactionCount(founder)) === 0 &&
    (await ethers.provider.getBalance(founder)) === 0n;

  const factory = await ethers.getContractFactory("Byzantine");
  const request = await factory.getDeployTransaction(price, founder, weights.bytes);

  // The deployment is one call, so it is subject to the same cap as any other.
  let estimate = null;
  try {
    estimate = await ethers.provider.estimateGas({ ...request, from: deployer.address });
  } catch (e) {
    throw new Error(
      `The node refused to estimate the deployment: ${e.shortMessage || e.message}\nNothing was sent. ` +
        "If the cause is clear (not enough ETH, or a founder that cannot receive tokens), fix it and run again."
    );
  }
  if (estimate > CALL_CAP) {
    throw new Error(`The deployment would use about ${estimate} gas, over the cap of ${CALL_CAP}. Nothing was sent.`);
  }

  console.log(`network:   ${network.name} (chain ${chainId})`);
  console.log(`deployer:  ${deployer.address}  (becomes the owner, who can withdraw proceeds)`);
  console.log(`contract:  ${predicted}  (the address this deployment will create)`);
  console.log(`founder:   ${founder}  (receives tokens 1 to 20)${founderIsContract ? "  [a contract]" : ""}`);
  console.log(`price:     ${price === 0n ? "0" : ethers.formatEther(price)} ETH per public mint, permanent`);
  console.log(`gas:       about ${estimate}, against the cap of ${CALL_CAP} for one call`);
  if (founderIsContract) {
    console.log("           NOTE: the founder is a contract. It must accept ERC-721 tokens AND be able to move them.");
  }
  if (founderUnused) {
    console.log("           NOTE: the founder address has never been used on this chain. Check it is not a typo.");
    console.log("           If it is a contract wallet not yet created on this chain, the contract cannot check");
    console.log("           that it can hold tokens. Create the wallet first, then deploy.");
  }
  if (nonce !== 0) {
    console.log(`           NOTE: the deployer has already sent ${nonce} transaction(s). For a launch others can check, deploy from a fresh wallet.`);
  }

  // Two refusals that stand without any record on disk. A zero price and a founder that cannot
  // move its tokens are both permanent, and neither is ever what an operator meant by default.
  if (price === 0n && process.env.ALLOW_ZERO_PRICE !== "yes") {
    throw new Error(
      "MINT_PRICE_ETH is 0, so the 80 public tokens would be free for ever and nothing could be withdrawn. " +
        "Nothing was sent. If that is deliberate, add ALLOW_ZERO_PRICE=yes on the command line."
    );
  }
  if (founderIsContract && process.env.ALLOW_FOUNDER_CODE !== "yes") {
    throw new Error(
      `FOUNDER_ADDRESS ${founder} has contract code, so the 20 founder tokens could be locked in it for ever: ` +
        "the contract is checked for accepting ERC-721 tokens, never for being able to send them on. " +
        "An ordinary wallet that has signed an EIP-7702 delegation also has code. Nothing was sent. " +
        "If the founder really is a contract that can move tokens, add ALLOW_FOUNDER_CODE=yes on the command line."
    );
  }

  // One collection per chain. A second deployment would make the first look like a discarded attempt.
  const dir = path.join(__dirname, "..", "deployments");
  // A throwaway chain leaves nothing worth recording -- and neither does a node on this machine,
  // whatever chain id it reports: the brief asks for rehearsals on a local chain reporting a real
  // id, and a record from one of those would be committed and then trusted as a real deployment.
  let localNode = false;
  try {
    const url = String((ethers.provider._getConnection && ethers.provider._getConnection().url) || network.config.url || "");
    localNode = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(url);
  } catch (e) {
    localNode = false;
  }
  const keepRecord = !isLocal(chainId) && !localNode;
  if (localNode && !isLocal(chainId)) {
    console.log(`\nNOTE: the node at this network's URL is on this machine, so this is a rehearsal even though the`);
    console.log(`      chain reports id ${chainId}. No deployment record will be written.`);
  }
  const listed = listRecords(dir, chainId);
  for (const name of listed.bad) {
    console.log(`\ndeployments/${name} is not named like a deployment record (<chain id>-<contract address>.json).`);
    console.log("If it is a record that was renamed or copied, give it back its name. A record under another name cannot be checked.");
    console.log("If you are sure it stands for nothing, move it out of the deployments folder yourself and run again.");
  }
  const found = await describeEarlier(dir, listed.good, chainId, {
    deployer: deployer.address,
    nonce,
    founder,
    priceWei: price.toString(),
  });
  // No switch overrides these two. An unfinished deployment is finished, never repeated.
  if (found.unrevealed) {
    throw new Error("\nNothing was sent. See the earlier deployment described above.");
  }
  if (found.unknown || listed.bad.length) {
    throw new Error("\nNothing was sent. Settle what is described above first.");
  }
  if (found.finished && process.env.ALLOW_REDEPLOY !== "yes") {
    throw new Error(
      `A finished collection on chain ${chainId} is already recorded. Nothing was sent. ` +
        "To deploy another on purpose, add ALLOW_REDEPLOY=yes on the command line."
    );
  }
  // The records are the first guard and they live in the repository, but a fresh clone, a second
  // machine or `git clean -xdf` can still arrive here with none. A wallet that has sent nothing
  // cannot have deployed anything, whatever is or is not on disk, so the nonce is the guard that
  // survives losing them.
  if (keepRecord && nonce !== 0 && process.env.ALLOW_REDEPLOY !== "yes") {
    throw new Error(
      `This wallet has already sent ${nonce} transaction(s) on chain ${chainId}, so it may already have deployed a ` +
        `collection that this folder has no record of. Nothing was sent. Check ${deployer.address} in a block explorer. ` +
        "Deploy from a wallet that has sent nothing, or, if you mean to deploy a second collection, add ALLOW_REDEPLOY=yes."
    );
  }
  if (keepRecord && listed.good.length === 0) {
    console.log(`\nNOTE: there is no deployment record for chain ${chainId} in the deployments folder. If this is not the first`);
    console.log(`      deployment, STOP: the records are committed to the repository, so a missing one means this is a fresh`);
    console.log(`      clone or they were deleted. Check ${deployer.address} in a block explorer before going on.`);
  }

  const confirm = (process.env.CONFIRM_DEPLOY || "").trim();
  const confirmPrice = (process.env.CONFIRM_PRICE_ETH || "").trim();
  if (confirm === "" && confirmPrice === "") {
    console.log("\nDry run only. Nothing was sent. Check the lines above. To deploy, repeat the founder address AND the price:");
    const again = ["ALLOW_REDEPLOY", "ALLOW_HIGH_PRICE", "ALLOW_LOCAL", "ALLOW_ZERO_PRICE", "ALLOW_FOUNDER_CODE"].filter((n) => process.env[n] === "yes").map((n) => `${n}=yes `).join("");
    console.log(`  ${again}CONFIRM_DEPLOY=${founder} CONFIRM_PRICE_ETH=${ethers.formatEther(price)} npx hardhat run scripts/deploy.js --network ${network.name}`);
    return;
  }
  if (!ethers.isAddress(confirm) || ethers.getAddress(confirm) !== founder) {
    throw new Error("CONFIRM_DEPLOY must be the founder address shown above. Nothing was sent.");
  }
  // The price can never be changed afterwards, so it is confirmed by hand too, not only read from .env.
  let confirmWei = null;
  try { confirmWei = /^\d+(\.\d+)?$/.test(confirmPrice) ? ethers.parseEther(confirmPrice) : null; } catch (e) { confirmWei = null; }
  if (confirmWei === null || confirmWei !== price) {
    throw new Error(
      `CONFIRM_PRICE_ETH must be the price shown above, ${ethers.formatEther(price)}, in ETH. ` +
        `It was ${confirmPrice === "" ? "not set" : confirmPrice}. Nothing was sent.`
    );
  }
  if (network.name === "hardhat" && process.env.ALLOW_LOCAL !== "yes") {
    throw new Error(
      'No network was named, so this would deploy to a throwaway in-memory chain. Add "--network sepolia". ' +
        "To rehearse in memory on purpose, add ALLOW_LOCAL=yes."
    );
  }

  const record = path.join(dir, `${chainId}-${predicted}.json`);
  const details = {
    network: network.name,
    chainId: chainId.toString(),
    address: predicted,
    deployer: deployer.address,
    nonce,
    founder,
    priceWei: price.toString(),
    weightsSha256: weights.sha256,
  };
  // Every transaction signed for this wallet and nonce, earlier runs' included.
  // They are never dropped from the record: any ONE of them may be the one mined.
  const attempts = found.attempts.slice();
  const save = (extra) => {
    if (!keepRecord) return false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      writeRecord(record, { ...details, attempts, ...extra });
      return true;
    } catch (e) {
      console.log(`WARNING: could not write ${record}: ${e.message}. Write the address and transaction down yourself.`);
      return false;
    }
  };

  let hash;
  if (keepRecord) {
    // Sign here, on this computer, so the transaction's hash is known and
    // RECORDED before anything is sent. If the send then fails, hangs or is
    // interrupted, the record still says exactly what may be out there.
    let signed;
    try {
      const filled = await bounded(wallet.populateTransaction({ ...request, nonce }), SEND_SECONDS, "The node");
      signed = await wallet.signTransaction(filled);
    } catch (e) {
      throw new Error(
        `The deployment could not be prepared: ${e.shortMessage || e.message}\nNothing was sent. ` +
          "If the cause is clear (for example not enough ETH, or a founder contract that cannot receive tokens), fix it and run again."
      );
    }
    hash = ethers.keccak256(signed);
    if (!attempts.some((x) => x.transaction === hash)) attempts.push({ transaction: hash, founder, priceWei: price.toString() });
    if (!save({ status: "signed" })) {
      throw new Error("The deployment record could not be written. Nothing was sent. Fix that first.");
    }
    console.log(`\nDeployment signed. Transaction ${hash}`);
    console.log(`It will create the contract at ${predicted}`);
    try {
      sentNote = hash; // from here on, anything that goes wrong must say that a deployment may be out there
      await bounded(ethers.provider.send("eth_sendRawTransaction", [signed]), SEND_SECONDS, "The node");
      save({ status: "sent" });
      console.log("Sent. Waiting for it to be mined...");
    } catch (e) {
      const why = e.shortMessage || e.message || String(e);
      // "Already known" means the node already holds this very transaction: an
      // earlier run signed the same one. Any other refusal is only harmless if
      // an earlier attempt, which has the same settings, can be seen on the
      // chain or waiting at the node.
      let seen = /already ?known|known transaction|already imported/i.test(why);
      for (const a of found.attempts) {
        if (seen) break;
        try {
          seen =
            (await ethers.provider.getTransactionReceipt(a.transaction)) !== null ||
            (await ethers.provider.getTransaction(a.transaction)) !== null;
        } catch (lookup) {
          // cannot tell: treated as not seen, which stops below
        }
      }
      if (seen) {
        sentNote = hash;
        console.log(`The send failed, or its outcome is not known (${why}).`);
        console.log("A transaction for this deployment with the same settings was seen at the node and may still be mined.");
        console.log("Waiting for whichever of them is mined...");
      } else {
        throw new Error(
          `Sending failed, or its outcome is not known: ${why}\n` +
            `The transaction may or may not have reached the network. It is recorded in ${record}.\n` +
            "Do NOT change .env. Run the same command again: it checks the chain and says what state the deployment is in."
        );
      }
    }
  } else {
    // A throwaway local chain: nothing is recorded, so send the ordinary way.
    let sent;
    try {
      sent = await factory.deploy(price, founder, weights.bytes, { nonce });
    } catch (e) {
      throw new Error(
        `The deployment failed on the local chain: ${e.shortMessage || e.message}\nNothing is deployed. ` +
          "If the cause is clear (for example a founder contract that cannot receive tokens), correct it and run again."
      );
    }
    hash = sent.deploymentTransaction().hash;
    sentNote = hash;
    attempts.push({ transaction: hash, founder, priceWei: price.toString() });
    console.log(`\nDeployment sent. Transaction ${hash}`);
    console.log(`It will create the contract at ${predicted}`);
  }

  // Wait, for a limited time, for ANY of the recorded transactions to be mined.
  let mined = null;
  let lookupFailed = false;
  const deadline = Date.now() + WAIT_MINUTES * 60000;
  while (mined === null) {
    for (const a of attempts) {
      try {
        const receipt = await ethers.provider.getTransactionReceipt(a.transaction);
        if (receipt !== null) mined = { attempt: a, receipt };
        lookupFailed = false;
      } catch (e) {
        // one failed lookup must not end the wait: say so once, and keep asking
        if (!lookupFailed) console.log(`(the node gave an error when asked about the transaction: ${e.shortMessage || e.message}. Still trying.)`);
        lookupFailed = true;
      }
    }
    if (mined !== null) break;
    // If the wallet's nonce has moved past this deployment's and none of the
    // recorded transactions was mined, something else used the nonce.
    let used = false;
    try {
      used = (await ethers.provider.getTransactionCount(deployer.address, "latest")) > nonce;
      if (used) {
        for (const a of attempts) {
          const receipt = await ethers.provider.getTransactionReceipt(a.transaction);
          if (receipt !== null) mined = { attempt: a, receipt };
        }
      }
    } catch (e) {
      used = false; // cannot tell on this pass: ask again on the next
    }
    if (mined !== null) break;
    if (used) {
      save({ status: "replaced" });
      throw new Error(
        `Another transaction from this wallet with nonce ${nonce} has been mined, so this deployment can never be.\n` +
          `Nothing is deployed at ${predicted}. Run again when you are ready: it will be a fresh deployment at a new address.`
      );
    }
    if (Date.now() > deadline) {
      let there = "It could not be confirmed whether a contract exists";
      try {
        there = (await ethers.provider.getCode(predicted)) === "0x" ? "There is no contract" : "There IS code";
      } catch (e) {
        // keep the cautious wording
      }
      throw new Error(
        `The deployment was not seen to be mined within ${WAIT_MINUTES} minutes. ${there} at ${predicted} yet.\n` +
          `Transaction(s) that may still be mined: ${attempts.map((a) => a.transaction).join(", ")}\n` +
          "Do NOT change .env. Run the same command again later: it checks the chain and says what state the deployment is in.\n" +
          `If it stays stuck, speed it up or cancel it from the wallet: send a transaction with nonce ${nonce} and a higher fee.`
      );
    }
    await new Promise((r) => setTimeout(r, isLocal(chainId) ? 50 : 4000));
  }
  if (mined.receipt.status !== 1) {
    save({ status: "failed", minedTransaction: mined.attempt.transaction });
    throw new Error(
      `The deployment was mined but FAILED (transaction ${mined.attempt.transaction}). It created no contract, and its gas is spent.\n` +
        "The usual causes are a founder address that is a contract and does not accept ERC-721 tokens, or weights that do not\n" +
        "match WEIGHTS_SHA256. Nothing is deployed, so you may correct .env. Then run again: it will be a fresh deployment at a new address."
    );
  }
  if (mined.attempt.transaction !== hash) {
    console.log(`NOTE: the transaction that was mined is an earlier attempt's, ${mined.attempt.transaction}. It has the same settings.`);
  }
  if ((await ethers.provider.getCode(predicted)) === "0x") {
    throw new Error(`Transaction ${mined.attempt.transaction} was mined but there is no contract at ${predicted}. Stop and investigate.`);
  }
  const byz = await ethers.getContractAt("Byzantine", predicted);
  const address = predicted;
  console.log(`Byzantine deployed to ${address}`);
  console.log(`deployment used ${mined.receipt.gasUsed} gas`);

  // Check the deployed contract is in the state we asked for.
  const checks = [
    ["owner", await byz.owner(), deployer.address],
    ["price", (await byz.price()).toString(), price.toString()],
    ["total supply", (await byz.totalSupply()).toString(), "20"],
    ["founder balance", (await byz.balanceOf(founder)).toString(), "20"],
    ["owner of token 1", await byz.ownerOf(1), founder],
    ["weights hash", await byz.WEIGHTS_SHA256(), weights.sha256],
  ];
  for (const [name, got, want] of checks) {
    if (got !== want) {
      throw new Error(
        `Post-deployment check failed at ${address}: ${name} is ${got}, expected ${want}.\n` +
          "The contract exists and cannot be changed. Do NOT deploy again. Run the same command again to see its state."
      );
    }
  }
  // The code itself, against the build this repository compiled and audited.
  await build.checkDeployedCode(address, await byz.weightStore(), weights);
  console.log("All post-deployment checks passed.");

  // Only now is it recorded as deployed, with what the chain itself reports.
  const recorded = save({
    status: "deployed",
    minedTransaction: mined.attempt.transaction,
    gasUsed: mined.receipt.gasUsed.toString(),
    weightStore: await byz.weightStore(),
    founder: await byz.ownerOf(1),
    priceWei: (await byz.price()).toString(),
  });
  if (recorded) console.log(`Recorded in ${record}`);
  else if (keepRecord) console.log("NOT recorded. Keep the address and transaction above safe.");

  // The constructor arguments, for `hardhat verify`: the weights are far too long for a command line.
  let argsFile = null;
  if (keepRecord) {
    try {
      argsFile = path.join(dir, `${chainId}-${address}.args.js`);
      fs.writeFileSync(argsFile, `// Constructor arguments of ${address} on chain ${chainId}, for hardhat verify.\nmodule.exports = [\n  "${price}",\n  "${founder}",\n  "${weights.bytes}",\n];\n`);
    } catch (e) {
      console.log(`WARNING: could not write the constructor arguments file: ${e.message}`);
      argsFile = null;
    }
  }

  // Reveal the founder tokens straight away, so their seeds cannot be left to expire.
  console.log("Waiting two blocks to reveal the founder tokens...");
  const finish = `BYZANTINE_ADDRESS=${address} npx hardhat run scripts/reveal.js --network ${network.name}`;
  let revealed;
  try {
    await waitBlocks(2);
    await waitMined(await byz.reveal({ gasLimit: await revealGasLimit(byz) }), "The reveal");
    revealed = await byz.revealed();
  } catch (e) {
    throw new Error(
      `${e.shortMessage || e.message}\nThe collection IS deployed at ${address}, but its founder tokens are not revealed yet. ` +
        `Do NOT deploy again. Finish it now with:\n  ${finish}`
    );
  }
  if (revealed !== 20n) {
    throw new Error(`Only ${revealed} of 20 founder tokens were revealed. Do NOT deploy again. Finish it now with:\n  ${finish}`);
  }
  console.log("The 20 founder tokens are revealed. Public minting is now open.");
  if (network.name === "hardhat") {
    console.log("This was an in-memory rehearsal. The chain and the contract no longer exist once this command ends.");
    return;
  }
  console.log(`\nAfter each mint:      ${finish}`);
  console.log(`\nThe deploying wallet is the owner. It can withdraw the mint proceeds and hand ownership on, and nothing else.`);
  console.log(`Hand ownership to the wallet that is to keep it -- a hardware wallet -- in two steps, from that wallet's own`);
  console.log(`interface or with cast. The transfer takes effect only when the new owner accepts it:`);
  console.log(`  1. as the owner:      transferOwnership(<the new owner>)   on ${address}`);
  console.log(`  2. as the new owner:  acceptOwnership()                    on ${address}`);
  console.log(`Until step 2 is mined, pendingOwner holds the new address and the deploying wallet is still the owner.`);
  console.log(`Do not announce the collection until acceptOwnership has been mined and owner() returns the new address.`);
  console.log(`Commit the new deployments/ record: it is part of the repository, and the next run reads it.`);
  if (argsFile !== null) {
    console.log(`To verify the source: npx hardhat verify --network ${network.name} --constructor-args ${path.relative(path.join(__dirname, ".."), argsFile).split(path.sep).join("/")} ${address}`);
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || e);
  // Errors written by this script say what to do next. One that comes straight
  // from the node, Hardhat or the network library does not.
  // A file-system error (it carries `syscall`) is neither: its own message says what is wrong.
  const kind = e ? `${e.name || ""} ${e.constructor ? e.constructor.name : ""}` : "";
  const outside = e && e.syscall === undefined && (e.code !== undefined || e.number !== undefined || /Hardhat|Provider/.test(kind));
  if (outside) {
    if (sentNote === null) {
      console.error("That error came from outside this script: the node, the network or Hardhat. This run sent nothing.");
      console.error("If it names a setting, correct that. Otherwise leave .env as it is and run the same command again:");
      console.error("it checks the chain and says what state things are in.");
    } else {
      console.error(`That error came from outside this script (the node, the network or Hardhat), AFTER this run signed deployment ${sentNote}.`);
      console.error("The deployment may be on the network or already mined. Do NOT change .env and do NOT assume it failed.");
      console.error("Run the same command again: it checks the chain and says what state the deployment is in.");
    }
  }
  process.exit(1);
});
