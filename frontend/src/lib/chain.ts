import { Contract, Interface, JsonRpcProvider, Network } from "ethers";
import abi from "../abi/EmbargoRegistry.json";

export interface AppConfig {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  registry: string;
}

export const LOCAL_CHAIN_ID = 31337;
export const MAX_OPEN_REPORTS = 4;
export const MAX_TEXT_BYTES = 64;
export const MIN_COMMIT_AGE = 60;
export const MAX_COMMIT_AGE = 7 * 24 * 3600;

export const CERT_ROLE = "CERT_ROLE";
export const VENDOR_ROLE = "VENDOR_ROLE";

export const SEVERITIES = ["Faible", "Moyenne", "Élevée", "Critique"] as const;
export const STATUSES = ["Soumis", "Trié", "Fusionné", "Écarté", "Corrigé", "Divulgué"] as const;
export const STATUS = { Submitted: 0, Triaged: 1, Merged: 2, Dismissed: 3, Fixed: 4, Disclosed: 5 } as const;

export interface Report {
  id: number;
  owner: string | null; // null : rapport clos
  value: number;
  offerId: number;
  name: string;
  product: string;
  hash: string;
  advisoryHash: string;
  reporter: string;
  severity: number;
  status: number;
  createdAt: number;
  committedAt: number;
  lastTransferAt: number;
  lockedUntil: number;
  embargoUntil: number;
  keyBlock: number;
  previousOwners: string[];
  parents: number[];
}

export interface Offer {
  id: number;
  from: string;
  to: string;
  createdBlock: number;
  tokenId: number;
  requestedTokenId: number;
  bounty: bigint;
}

export interface Organization {
  account: string;
  name: string;
  isCert: boolean;
  isVendor: boolean;
  encryptionKey: string;
  bountyGrid: bigint[];
}

export const registryInterface = new Interface(abi);

export async function loadConfig(): Promise<AppConfig> {
  const response = await fetch("/config.json", { cache: "no-store" }).catch(() => undefined);
  const isJson = response?.headers.get("content-type")?.includes("json");
  if (!response?.ok || !isJson) {
    throw new Error("Aucun contrat déployé. Lancez « npm run deploy:local » dans le dossier blockchain.");
  }
  return (await response.json()) as AppConfig;
}

/** Fournisseur de lecture : interroge la blockchain sans wallet (chapitre 5 du cours). */
export function createReader(config: AppConfig): { provider: JsonRpcProvider; registry: Contract } {
  const network = Network.from(config.chainId);
  const provider = new JsonRpcProvider(config.rpcUrl, network, { staticNetwork: network });
  return { provider, registry: new Contract(config.registry, registryInterface, provider) };
}

export async function readReports(registry: Contract): Promise<Report[]> {
  const count = Number(await registry.reportCount());
  const views = await Promise.all(Array.from({ length: count }, (_, i) => registry.getReport(i + 1)));
  return views.map((view) => ({
    id: Number(view.id),
    owner: /^0x0+$/.test(view.owner) ? null : view.owner,
    value: Number(view.value),
    offerId: Number(view.activeOfferId),
    name: view.data.name,
    product: view.data.product,
    // « hash » existe déjà parmi les propriétés d'un résultat ethers : on passe par getValue.
    hash: view.data.getValue("hash"),
    advisoryHash: view.data.advisoryHash,
    reporter: view.data.reporter,
    severity: Number(view.data.severity),
    status: Number(view.data.status),
    createdAt: Number(view.data.createdAt),
    committedAt: Number(view.data.committedAt),
    lastTransferAt: Number(view.data.lastTransferAt),
    lockedUntil: Number(view.data.lockedUntil),
    embargoUntil: Number(view.data.embargoUntil),
    keyBlock: Number(view.data.keyBlock),
    previousOwners: [...view.data.previousOwners],
    parents: [...view.data.parents].map(Number),
  }));
}

export async function readOffers(registry: Contract, reports: Report[]): Promise<Offer[]> {
  const ids = reports.map((report) => report.offerId).filter((id) => id !== 0);
  const offers = await Promise.all(ids.map((id) => registry.getOffer(id)));
  return offers.map((offer, i) => ({
    id: ids[i],
    from: offer.from,
    to: offer.to,
    createdBlock: Number(offer.createdBlock),
    tokenId: Number(offer.tokenId),
    requestedTokenId: Number(offer.requestedTokenId),
    bounty: offer.bounty,
  }));
}

export async function readOrganizations(registry: Contract): Promise<Organization[]> {
  const list = await registry.getOrganizations();
  return [...list].map((item) => ({
    account: item.account,
    name: item.getValue("name"),
    isCert: item.isCert,
    isVendor: item.isVendor,
    encryptionKey: item.encryptionKey,
    bountyGrid: [...item.bountyGrid],
  }));
}

/** Clé chiffrée transmise à un destinataire : on connaît le bloc exact, donc une seule requête suffit. */
export async function readSharedKey(
  registry: Contract, tokenId: number, recipient: string, block: number,
): Promise<string> {
  const logs = await registry.queryFilter(registry.filters.AccessKeyShared(tokenId, recipient), block, block);
  const log = logs.at(-1);
  if (log === undefined || !("args" in log)) throw new Error("Clé de lecture introuvable dans l'historique.");
  return log.args.encryptedKey as string;
}
