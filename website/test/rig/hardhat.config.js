// The rig's chain: the real compiled contracts, on a local chain that reports chain id 1,
// because the page refuses to read or send anything on another chain.
// Started by website/test/rig/up.sh on port 8641.
const path = require("path");
const base = require(path.join(__dirname, "..", "..", "..", "hardhat.config.js"));
const root = path.join(__dirname, "..", "..", "..");

module.exports = Object.assign({}, base, {
  paths: {
    root: root,                      // the project is the repository, not this folder
    sources: path.join(root, "contracts"),
    tests: path.join(root, "test"),
    cache: path.join(root, "cache"),
    artifacts: path.join(root, "artifacts")
  },
  networks: Object.assign({}, base.networks, {
    hardhat: Object.assign({}, (base.networks || {}).hardhat, { chainId: 1, mining: { auto: true }, loggingEnabled: false }),
    rig: { url: "http://127.0.0.1:" + (process.env.PORT_CHAIN || 8641), chainId: 1 }
  })
});
