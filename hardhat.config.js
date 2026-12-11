require("@nomicfoundation/hardhat-toolbox");
// Always the .env beside this file, whatever directory the command is run from.
require("dotenv").config({ path: require("path").join(__dirname, ".env") });

// Keys are read from a local .env file that is never committed. See .env.example.
const { SEPOLIA_RPC_URL, MAINNET_RPC_URL, PRIVATE_KEY, ETHERSCAN_API_KEY } = process.env;

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.39",
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" },
  },
  networks: {
    hardhat: { blockGasLimit: 30_000_000 },
    ...(SEPOLIA_RPC_URL && PRIVATE_KEY
      ? { sepolia: { url: SEPOLIA_RPC_URL, accounts: [PRIVATE_KEY] } }
      : {}),
    // Ethereum mainnet: real money. Only defined when MAINNET_RPC_URL is set in .env.
    ...(MAINNET_RPC_URL && PRIVATE_KEY
      ? { mainnet: { url: MAINNET_RPC_URL, accounts: [PRIVATE_KEY] } }
      : {}),
  },
  etherscan: { apiKey: ETHERSCAN_API_KEY || "" },
};
