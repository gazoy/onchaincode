// The things a deployment must be built from, and the checks that they are the audited ones.
// Byzantine's own: Federation had no weights to carry and no data contract to check.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { artifacts, ethers } = require("hardhat");

const root = path.join(__dirname, "..", "..");
const sha256 = (bytes) => "0x" + crypto.createHash("sha256").update(bytes).digest("hex");

// The 12,900 weight bytes the collection is published with, from data/weights.json, with
// every hash this repository states about them checked against each other. The constructor
// accepts no other weights, so a mismatch here would be a deployment that cannot succeed.
function weights() {
  const file = path.join(root, "data", "weights.json");
  const raw = fs.readFileSync(file);
  const data = JSON.parse(raw.toString("utf8"));
  const flat = data.weights.flat();
  if (data.weights.length !== 100 || flat.length !== 12900) {
    throw new Error(`data/weights.json holds ${data.weights.length} clients and ${flat.length} weights, expected 100 and 12900.`);
  }
  for (const w of flat) {
    if (!Number.isInteger(w) || w < -128 || w > 127) throw new Error(`data/weights.json holds ${w}, which is not an int8.`);
  }
  const bytes = Buffer.from(flat.map((w) => (w + 256) % 256));

  // the constant the constructor enforces, as generated into the contract source
  const tables = fs.readFileSync(path.join(root, "contracts", "ByzantineTables.sol"), "utf8");
  const pinned = tables.match(/WEIGHTS_SHA256 = (0x[0-9a-f]{64});/);
  if (pinned === null) throw new Error("contracts/ByzantineTables.sol does not state WEIGHTS_SHA256.");
  const hash = sha256(bytes);
  if (hash !== pinned[1]) {
    throw new Error(
      `data/weights.json does not hash to the constant the contract enforces.\n` +
        `  weights:  ${hash}\n  contract: ${pinned[1]}\n` +
        "Run python3 fl/export_fixture.py and rebuild, or restore the published weights. Nothing was sent."
    );
  }
  // the same two hashes as the test fixture and as fl/train_round.py state them
  const fixture = JSON.parse(fs.readFileSync(path.join(root, "test", "fixture.json"), "utf8"));
  if (fixture.weightsSha256 !== hash || fixture.weights !== "0x" + bytes.toString("hex")) {
    throw new Error("test/fixture.json was generated from other weights. Run python3 fl/export_fixture.py. Nothing was sent.");
  }
  const fileHash = sha256(raw);
  if (fixture.weightsFileSha256 !== fileHash) {
    throw new Error("data/weights.json has changed since test/fixture.json was generated. Nothing was sent.");
  }
  const script = fs.readFileSync(path.join(root, "fl", "train_round.py"), "utf8");
  for (const [name, want] of [["PUBLISHED_WEIGHTS_SHA256", hash], ["PUBLISHED_FILE_SHA256", fileHash]]) {
    const stated = script.match(new RegExp(`${name}\\s*=\\s*['"]([0-9a-fx]{64,66})['"]`));
    if (stated === null) {
      throw new Error(
        `fl/train_round.py does not state ${name} where this check looks for it. Nothing was sent. ` +
          "A constant that cannot be found is not a constant that agrees: restore the line, or correct this check."
      );
    }
    if ("0x" + stated[1].replace(/^0x/, "") !== want) {
      throw new Error(`fl/train_round.py states a different ${name}. Nothing was sent.`);
    }
  }
  // The same hash, as the page and the README publish it: a mismatch means one of them was missed.
  const page = fs.readFileSync(path.join(root, "website", "source", "page.js"), "utf8");
  const inPage = page.match(/WEIGHTS_SHA256\s*=\s*"(0x[0-9a-f]{64})"/);
  if (inPage === null) throw new Error("website/source/page.js does not state WEIGHTS_SHA256 where this check looks for it. Nothing was sent.");
  if (inPage[1] !== hash) throw new Error(`website/source/page.js states a different WEIGHTS_SHA256:\n  page:     ${inPage[1]}\n  weights:  ${hash}\nNothing was sent.`);
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  for (const [what, want] of [["weights", hash], ["weights file", fileHash]]) {
    if (!readme.includes(want.replace(/^0x/, ""))) {
      throw new Error(`README.md does not state the ${what} SHA-256 ${want}. Nothing was sent.`);
    }
  }
  return { bytes: "0x" + bytes.toString("hex"), sha256: hash, fileSha256: fileHash };
}

// Where the compiled code differs from the artifact this repository builds. The contract's
// two immutable values, `price` and `weightStore`, are written into the runtime code at
// deployment, and the artifact leaves their places zero, so those are the only differences
// there may be. `allowed` is the list of {start, length} the compiler recorded for them.
function codeDifferences(onchainHex, artifactHex, allowed = null) {
  const a = Buffer.from(onchainHex.slice(2), "hex");
  const b = Buffer.from(artifactHex.slice(2), "hex");
  if (a.length !== b.length) return [{ start: 0, length: a.length, inImmutable: false, lengths: [a.length, b.length] }];
  const inside = (start, end) =>
    allowed === null
      ? end - start <= 32 // no list to go by: any run longer than one value is wrong whatever else
      : allowed.some((r) => start >= r.start && end <= r.start + r.length);
  const runs = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const start = i;
    while (i < a.length && a[i] !== b[i]) i++;
    runs.push({ start, length: i - start, inImmutable: inside(start, i) && b.subarray(start, i).every((x) => x === 0) });
  }
  return runs;
}

// The places the compiler reserved for the contract's immutable values in the runtime code.
// Returns null if the build information is not there to read. The caller must treat that as a
// failure: without the list, "a run short enough to be one value" is the only test available,
// and in this build 90 bytes in 61 runs over zero bytes would pass it.
async function immutablePlaces() {
  try {
    const info = await artifacts.getBuildInfo("contracts/Byzantine.sol:Byzantine");
    const refs = info.output.contracts["contracts/Byzantine.sol"].Byzantine.evm.deployedBytecode.immutableReferences;
    return Object.values(refs).flat();
  } catch (e) {
    return null;
  }
}

// Checks a deployed contract against the audited build: the runtime code, the weight store's
// contents, and the weights hash the constructor enforced. Throws on any difference.
async function checkDeployedCode(address, store, want) {
  const artifact = await artifacts.readArtifact("Byzantine");
  const onchain = await ethers.provider.getCode(address);
  const places = await immutablePlaces();
  if (places === null) {
    throw new Error(
      "The compiler's record of where the contract's immutable values sit could not be read, so the deployed code " +
        "cannot be compared with the audited build at all. Nothing was checked. Run npx hardhat compile in this " +
        "folder and try again; do not announce the contract until this check has passed."
    );
  }
  const runs = codeDifferences(onchain, artifact.deployedBytecode, places);
  console.log(`runtime code:  ${(onchain.length - 2) / 2} bytes, keccak256 ${ethers.keccak256(onchain)}`);
  console.log(`audited build: ${(artifact.deployedBytecode.length - 2) / 2} bytes, keccak256 ${ethers.keccak256(artifact.deployedBytecode)}`);
  if (runs.length === 0) {
    console.log("               identical to the audited build");
  } else if (runs.every((r) => r.inImmutable)) {
    console.log(`               identical except ${runs.length} short run(s) of bytes, every one inside a place the compiler reserved for an immutable value:`);
    console.log(`               the price and the weight store's address, written in at deployment`);
  } else {
    throw new Error(
      `The deployed runtime code is not the audited build. Differing runs: ` +
        runs.map((r) => `${r.length} byte(s) at ${r.start}`).join(", ") +
        "\nThe contract exists and cannot be changed. Do NOT announce it. Find out what was compiled before doing anything else."
    );
  }

  const storeCode = await ethers.provider.getCode(store);
  const wanted = "0x00" + want.bytes.slice(2);
  if (storeCode.toLowerCase() !== wanted.toLowerCase()) {
    throw new Error(
      `The weight store at ${store} does not hold the published weights (${(storeCode.length - 2) / 2} bytes, expected ${(wanted.length - 2) / 2}).\n` +
        "The contract exists and cannot be changed. Do NOT announce it."
    );
  }
  console.log(`weight store:  ${store}, ${(storeCode.length - 2) / 2} bytes: one zero byte and the 12,900 published weights`);
  console.log(`WEIGHTS_SHA256 ${want.sha256}  (enforced by the constructor)`);
}

module.exports = { weights, codeDifferences, immutablePlaces, checkDeployedCode, sha256 };
