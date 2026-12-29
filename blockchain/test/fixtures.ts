import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import { id, randomBytes, hexlify } from "ethers";
import { network } from "hardhat";

// Une blockchain simulée, partagée par tous les tests d'un fichier. Chaque test repart de
// l'état produit par « deploy » grâce à loadFixture.
export const { ethers, networkHelpers } = await network.create();
export const { time, loadFixture } = networkHelpers;

export const SEVERITY = { Low: 0, Medium: 1, High: 2, Critical: 3 } as const;
export const STATUS = { Submitted: 0, Triaged: 1, Merged: 2, Dismissed: 3, Fixed: 4, Disclosed: 5 } as const;

export const MINUTE = 60;
export const DAY = 24 * 60 * MINUTE;
export const COOLDOWN = 5 * MINUTE;
export const LOCK = 10 * MINUTE;
export const MAX_REPORTS = 4;

export const CERT_ROLE = id("CERT_ROLE");
export const VENDOR_ROLE = id("VENDOR_ROLE");
export const PRODUCT = "Passerelle VPN Fictive 4.2";

/** Primes de l'éditeur, du niveau faible au niveau critique. */
export const GRID = ["0.01", "0.05", "0.2", "1"].map((value) => ethers.parseEther(value));

/** Clé chiffrée factice : le contrat ne contrôle que sa longueur (80 octets). */
export const KEY = hexlify(randomBytes(80));

let cidCounter = 0;
/** CID de test : bonne longueur et unique, sans contenu réel sur IPFS. */
export function fakeCid(): string {
  cidCounter += 1;
  return `bafkrei${cidCounter.toString(36).padStart(52, "a")}`;
}

export async function deploy() {
  const [admin, alice, bob, certA, certB, vendor, vendor2, stranger] = await ethers.getSigners();

  const renderer = await ethers.deployContract("ReportRenderer");
  const registry = await ethers.deployContract("EmbargoRegistry", [admin.address, await renderer.getAddress()]);

  await registry.registerOrganization(certA.address, CERT_ROLE, "CERT Alpha");
  await registry.registerOrganization(certB.address, CERT_ROLE, "CERT Bravo");
  await registry.registerOrganization(vendor.address, VENDOR_ROLE, "Éditeur Démo");
  await registry.registerOrganization(vendor2.address, VENDOR_ROLE, "Autre Éditeur");
  for (const account of [alice, bob, certA, certB, vendor, vendor2]) {
    await registry.connect(account).publishEncryptionKey(id(account.address));
  }
  await registry.connect(vendor).setBountyGrid([GRID[0], GRID[1], GRID[2], GRID[3]]);

  // ------------------------------------------------------------- Raccourcis de scénario

  /** Attend la fin du cooldown et du verrou : l'utilisateur peut de nouveau tout faire. */
  const wait = () => time.increase(LOCK);

  /** Engagement puis dépôt d'un rapport. Renvoie l'identifiant du token créé. */
  async function submit(
    reporter: HardhatEthersSigner,
    options: { severity?: number; product?: string; cid?: string; name?: string } = {},
  ): Promise<bigint> {
    const cid = options.cid ?? fakeCid();
    const salt = hexlify(randomBytes(32));
    await registry
      .connect(reporter)
      .commitReport(await registry.computeCommitment(reporter.address, cid, salt));
    await time.increase(COOLDOWN);
    await registry
      .connect(reporter)
      .submitReport(options.name ?? "Dossier Aurore", options.product ?? PRODUCT, options.severity ?? SEVERITY.Low, cid, salt);
    return registry.reportCount();
  }

  /** Proposition puis acceptation, délais compris. */
  async function transfer(tokenId: bigint, from: HardhatEthersSigner, to: HardhatEthersSigner) {
    await wait();
    await registry.connect(from).proposeTransfer(tokenId, to.address, 0, KEY);
    const offerId = await registry.offerCount();
    const { bounty } = await registry.getOffer(offerId);
    await registry.connect(to).acceptOffer(offerId, "0x", { value: bounty });
  }

  /** Rapport déposé par le chercheur, transmis au CERT et trié au niveau voulu. */
  async function triaged(
    cert: HardhatEthersSigner,
    severity: number,
    options: { reporter?: HardhatEthersSigner; product?: string } = {},
  ): Promise<bigint> {
    const reporter = options.reporter ?? alice;
    const tokenId = await submit(reporter, { product: options.product });
    await transfer(tokenId, reporter, cert);
    await registry.connect(cert).triage(tokenId, severity);
    return tokenId;
  }

  return {
    registry, admin, alice, bob, certA, certB, vendor, vendor2, stranger,
    wait, submit, transfer, triaged,
  };
}
