import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers],
  solidity: {
    version: "0.8.35",
    // Par défaut, Hardhat télécharge cette version du compilateur. SOLC_PATH permet d'en
    // fournir une copie locale si le réseau bloque le téléchargement.
    path: process.env.SOLC_PATH,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    // Blockchain locale lancée par « npm run node » ou par Docker.
    localhost: {
      type: "http",
      chainType: "l1",
      url: process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8545",
    },
  },
});
