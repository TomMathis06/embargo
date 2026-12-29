import { readFile } from "node:fs/promises";
import path from "node:path";
import { id } from "ethers";
import { network } from "hardhat";

// Prépare la démonstration locale : deux CERT, un éditeur et sa grille de primes.
// Les comptes sont ceux de Hardhat, dont les clés sont publiques : à n'utiliser qu'en local.
const configPath = process.env.CONFIG_PATH
  ?? path.resolve(import.meta.dirname, "../../frontend/public/config.json");
const { registry: address } = JSON.parse(await readFile(configPath, "utf8")) as { registry: string };

const { ethers } = await network.create();
if ((await ethers.provider.getNetwork()).chainId !== 31337n) {
  throw new Error("Ce script est réservé à la blockchain locale.");
}
const [admin, researcher, certA, certB, vendor] = await ethers.getSigners();
const registry = await ethers.getContractAt("EmbargoRegistry", address, admin);

await (await registry.registerOrganization(certA.address, id("CERT_ROLE"), "CERT Alpha")).wait();
await (await registry.registerOrganization(certB.address, id("CERT_ROLE"), "CERT Bravo")).wait();
await (await registry.registerOrganization(vendor.address, id("VENDOR_ROLE"), "Éditeur Démo")).wait();
await (await registry.connect(vendor).setBountyGrid(
  ["0.01", "0.05", "0.2", "1"].map((value) => ethers.parseEther(value)) as [bigint, bigint, bigint, bigint],
)).wait();

console.log("Comptes de démonstration, dans l'ordre affiché par « npm run node » :");
console.log(`  0  Administrateur  ${admin.address}`);
console.log(`  1  Chercheur       ${researcher.address}`);
console.log(`  2  CERT Alpha      ${certA.address}`);
console.log(`  3  CERT Bravo      ${certB.address}`);
console.log(`  4  Éditeur Démo    ${vendor.address}`);
