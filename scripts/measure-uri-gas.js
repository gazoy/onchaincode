// Measures `tokenURI` of every one of the 100 tokens in the dearest state the collection can
// reach, and ranks them. This is where the worst-case figure in README.md comes from.
//
// The state, the checks and the limits are test/07-gas.test.js's; this script only runs its
// `uri:<client>` part for all 100 clients instead of the six the suite reads. One process per
// read, because each read keeps more than a gigabyte in the simulator.
//
// Usage: npx hardhat run scripts/measure-uri-gas.js    (about four minutes)
const { spawnSync } = require("child_process");
const path = require("path");

const rows = [];
for (let client = 0; client < 100; client++) {
  const r = spawnSync("npx", ["hardhat", "test", path.join("test", "07-gas.test.js")], {
    encoding: "utf8",
    env: { ...process.env, PART: `uri:${client}` },
    shell: process.platform === "win32",
  });
  const out = (r.stdout || "") + (r.stderr || "");
  const m = out.match(/gas, tokenURI of token (\d+) \(client (\d+), (\w+)\): (\d+), (\d+) characters/);
  // The figure is printed before the test's own assertions run, so a token that is DEARER
  // than the pinned worst case still reports its gas here: the part fails, and this script
  // records the number and carries on. That is the one result this script exists to find.
  if (!m) {
    console.log(out);
    throw new Error(`client ${client}: the read did not report its gas`);
  }
  rows.push({ client, id: Number(m[1]), verdict: m[3], gas: BigInt(m[4]), characters: Number(m[5]), failed: r.status !== 0 });
  console.log(`client ${String(client).padStart(3)}  token ${String(rows.at(-1).id).padStart(3)}  ${rows.at(-1).verdict.padEnd(8)}  ${m[4]} gas  ${m[5]} characters${r.status !== 0 ? "   *** the test FAILED on this token" : ""}`);
}

rows.sort((a, b) => (a.gas < b.gas ? 1 : a.gas > b.gas ? -1 : 0));
const trusted = rows.filter((r) => r.verdict === "trusted");
console.log("\nthe ten dearest:");
for (const r of rows.slice(0, 10)) console.log(`  client ${String(r.client).padStart(3)}  token ${String(r.id).padStart(3)}  ${r.verdict.padEnd(8)}  ${r.gas} gas`);
console.log(`\ndearest of all 100: client ${rows[0].client} (token ${rows[0].id}, ${rows[0].verdict}), ${rows[0].gas} gas`);
console.log(`dearest trusted:    client ${trusted[0].client} (token ${trusted[0].id}), ${trusted[0].gas} gas`);
console.log(`cheapest:           client ${rows.at(-1).client} (token ${rows.at(-1).id}, ${rows.at(-1).verdict}), ${rows.at(-1).gas} gas`);
const failed = rows.filter((r) => r.failed);
if (failed.length) {
  console.log(`\n${failed.length} token(s) failed their test: ${failed.map((r) => r.client).join(", ")}.`);
  console.log("If one of them is dearer than the figure test/07-gas.test.js pins, that figure and README.md");
  console.log("are out of date: re-derive the six clients the suite reads from the ranking above.");
  process.exitCode = 1;
}
