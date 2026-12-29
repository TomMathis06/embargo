import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { artifacts, network } from "hardhat";

// Déploie les deux contrats, puis écrit l'adresse et l'ABI là où le front les attend.
const frontend = path.resolve(import.meta.dirname, "../../frontend");
const configPath = process.env.CONFIG_PATH ?? path.join(frontend, "public/config.json");

const { ethers } = await network.create();
const [deployer] = await ethers.getSigners();
const chainId = Number((await ethers.provider.getNetwork()).chainId);

const renderer = await ethers.deployContract("ReportRenderer");
await renderer.waitForDeployment();
const registry = await ethers.deployContract("EmbargoRegistry", [deployer.address, await renderer.getAddress()]);
await registry.waitForDeployment();
const address = await registry.getAddress();

const config = {
  chainId,
  chainName: "Embargo local",
  rpcUrl: "http://127.0.0.1:8545", // adresse vue du navigateur, pas celle du réseau Docker
  registry: address,
};
await mkdir(path.dirname(configPath), { recursive: true });
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);

if (process.env.CONFIG_PATH === undefined) {
  const { abi } = await artifacts.readArtifact("EmbargoRegistry");
  await writeFile(path.join(frontend, "src/abi/EmbargoRegistry.json"), `${JSON.stringify(abi, null, 2)}\n`);
}

console.log(`Réseau         ${config.chainName} (${chainId})`);
console.log(`Administrateur ${deployer.address}`);
console.log(`ReportRenderer ${await renderer.getAddress()}`);
console.log(`EmbargoRegistry ${address}`);
console.log(`Configuration du front écrite dans ${configPath}`);
