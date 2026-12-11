// Runs every test file in its own process. The model reads are heavy enough
// that one long-running process can run out of memory on a small machine.
// Usage: npm test
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const files = fs.readdirSync(path.join(__dirname, "..", "test")).filter((f) => f.endsWith(".test.js")).sort();
const runs = [];
for (const f of files) {
  if (f.startsWith("00-model")) {
    for (let from = 0; from < 100; from += 4) runs.push({ f, env: { FROM: String(from), TO: String(from + 3), CASE: "none" } });
    const cases = require("../test/fixture.json").cases.length;
    for (let k = 0; k < cases; k++) runs.push({ f, env: { FROM: "1", TO: "0", CASE: String(k) } });
  } else if (f.startsWith("04-adversarial")) {
    const adv = require("../test/fixture-adversarial.json");
    runs.push({ f, env: { PART: "bands" } });
    for (let k = 0; k < adv.cases.length; k++) runs.push({ f, env: { PART: `case:${k}` } });
    for (let k = 0; k < adv.forced.length; k++) runs.push({ f, env: { PART: `forced:${k}` } });
  } else if (f.startsWith("07-gas")) {
    const images = require("../test/fixture-images.json");
    // two heavy reads per process: the bands of one candidate client, then verdicts + bands
    for (let n = 0; n < require("../test/fixture.json").dearestBandsCandidates.length; n++) runs.push({ f, env: { PART: `reads:${n}` } });
    for (const client of images.gasSuiteClients) runs.push({ f, env: { PART: `uri:${client}` } });
  } else if (f.startsWith("08-art")) {
    runs.push({ f, env: { PART: "pure" } });
    runs.push({ f, env: { PART: "placeholder" } });
    runs.push({ f, env: { PART: "partial" } });
    for (const stop of [1, 2, 3]) runs.push({ f, env: { PART: `sequence:${stop}` } });
    // tokenURI on the real bytecode: two tokens per process
    for (let from = 1; from <= 100; from += 2) runs.push({ f, env: { PART: "uri", FROM: String(from), TO: String(from + 1) } });
  } else runs.push({ f, env: {} });
}

let failed = 0;
for (const { f, env } of runs) {
  const label = env.PART
    ? `${f} (${env.PART}${env.FROM ? `, tokens ${env.FROM} to ${env.TO}` : ""})`
    : !env.FROM
      ? f
      : env.CASE === "none"
        ? `${f} (clients ${env.FROM} to ${env.TO})`
        : `${f} (aggregation case ${env.CASE})`;
  console.log(`\n=== ${label}`);
  const r = spawnSync("npx", ["hardhat", "test", path.join("test", f)], {
    stdio: "inherit",
    env: { ...process.env, ...env },
    shell: process.platform === "win32",
  });
  if (r.status !== 0) {
    failed++;
    console.log(`*** FAILED: ${label}`);
  }
}
console.log(failed ? `\n${failed} of ${runs.length} runs failed` : `\nall ${runs.length} runs passed`);
process.exit(failed ? 1 : 0);
