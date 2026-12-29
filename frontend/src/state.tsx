import { BrowserProvider, type Contract, getBytes, hexlify, type JsonRpcProvider } from "ethers";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  type AppConfig, createReader, loadConfig, LOCAL_CHAIN_ID, type Offer, type Organization, readOffers,
  readOrganizations, readReports, readSharedKey, registryInterface, type Report,
} from "./lib/chain";
import { type KeyPair, keyMessage, keyPairFromSignature, wrapKey } from "./lib/crypto";
import { documentKeyOf, openDossier, parseDossier, type ReportContent } from "./lib/dossier";
import { explain } from "./lib/errors";
import { same, shortAddress } from "./lib/format";
import { readFromIpfs } from "./lib/ipfs";
import { requestAccess, type Wallet, withAccess } from "./lib/wallet";

declare global {
  interface Window {
    ethereum?: Wallet;
  }
}

interface Snapshot {
  reports: Report[];
  offers: Offer[];
  organizations: Organization[];
  cooldownEndsAt: number;
  pendingBounty: bigint;
  isAdmin: boolean;
  encryptionKey: string | null;
}

export interface Notice {
  kind: "pending" | "done" | "error";
  text: string;
}

interface Embargo extends Snapshot {
  config: AppConfig;
  registry: Contract;
  account: string | null;
  me: Organization | undefined;
  now: number;
  busy: boolean;
  notice: Notice | null;
  dismissNotice: () => void;
  connect: () => Promise<void>;
  /** Exécute une action en affichant sa progression ; renvoie true si elle a abouti. */
  perform: (labels: { pending: string; done: string }, action: () => Promise<void>) => Promise<boolean>;
  /** Vérifie gratuitement que le contrat accepterait l'action, sans rien envoyer. */
  simulate: (method: string, args: unknown[], value?: bigint) => Promise<void>;
  /** Simule puis envoie une transaction signée par le wallet, et attend sa confirmation. */
  send: (method: string, args: unknown[], value?: bigint) => Promise<void>;
  nameOf: (address: string) => string;
  readingKey: () => Promise<KeyPair>;
  readReport: (report: Report, offer?: Offer) => Promise<{ content: ReportContent; documentKey: Uint8Array }>;
  shareKey: (report: Report, recipient: string) => Promise<string>;
  skipTime: ((seconds: number) => Promise<void>) | null;
}

const EmbargoContext = createContext<Embargo | null>(null);

export function useEmbargo(): Embargo {
  const value = useContext(EmbargoContext);
  if (value === null) throw new Error("useEmbargo doit être utilisé dans EmbargoProvider.");
  return value;
}

/** En local, un bloc n'est produit qu'à chaque transaction : seul « pending » donne l'heure actuelle. */
const timeTag = (config: AppConfig) => (config.chainId === LOCAL_CHAIN_ID ? "pending" : "latest");

/** Heure de la blockchain. Requête directe : ethers ne sait pas lire un bloc « pending », encore sans numéro. */
async function readTime(provider: JsonRpcProvider, config: AppConfig): Promise<number> {
  const block = (await provider.send("eth_getBlockByNumber", [timeTag(config), false])) as { timestamp: string };
  return Number(block.timestamp);
}

async function readSnapshot(registry: Contract, account: string | null): Promise<Snapshot> {
  const [reports, organizations] = await Promise.all([readReports(registry), readOrganizations(registry)]);
  const offers = await readOffers(registry, reports);
  if (account === null) {
    return { reports, offers, organizations, cooldownEndsAt: 0, pendingBounty: 0n, isAdmin: false, encryptionKey: null };
  }
  const [cooldownEndsAt, pendingBounty, isAdmin, key] = await Promise.all([
    registry.cooldownEndsAt(account),
    registry.pendingBounties(account),
    registry.hasRole(`0x${"0".repeat(64)}`, account),
    registry.encryptionKeyOf(account),
  ]);
  return {
    reports, offers, organizations, pendingBounty, isAdmin,
    cooldownEndsAt: Number(cooldownEndsAt),
    encryptionKey: /^0x0+$/.test(key) ? null : key,
  };
}

export function EmbargoProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [clock, setClock] = useState(() => Date.now() / 1000);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  // Compte lu par refresh : une référence reste à jour même dans une action déjà lancée.
  const current = useRef<string | null>(null);
  // Clé de lecture : en mémoire seulement, oubliée à la fermeture de l'onglet.
  const keys = useRef(new Map<string, KeyPair>());

  useEffect(() => {
    loadConfig().then(setConfig, (error: unknown) => setFailure(explain(error)));
  }, []);

  const reader = useMemo(() => (config === null ? null : createReader(config)), [config]);

  const refresh = useCallback(async () => {
    if (config === null || reader === null) return;
    const reading = current.current;
    const [next, time] = await Promise.all([readSnapshot(reader.registry, reading), readTime(reader.provider, config)]);
    // Le compte a changé pendant la lecture : ces données ne sont plus les bonnes.
    if (reading !== current.current) return;
    setSnapshot(next);
    // Les règles s'appliquent à l'heure de la blockchain, qui peut avancer sur celle du poste.
    setOffset(Math.max(0, time - Date.now() / 1000));
  }, [config, reader]);

  useEffect(() => {
    let active = true;
    const update = () =>
      refresh().then(
        () => active && setFailure(null),
        () => active && setFailure("La blockchain ne répond pas. Vérifiez qu'elle est démarrée et que le contrat y est déployé."),
      );
    void update();
    const polling = setInterval(update, 5000);
    return () => {
      active = false;
      clearInterval(polling);
    };
  }, [refresh]);

  useEffect(() => {
    const ticking = setInterval(() => setClock(Date.now() / 1000), 1000);
    return () => clearInterval(ticking);
  }, []);

  useEffect(() => {
    const wallet = window.ethereum;
    const onAccounts = (accounts: string[]) => {
      current.current = accounts[0] ?? null;
      setAccount(current.current);
      void refresh();
    };
    wallet?.on?.("accountsChanged", onAccounts as never);
    return () => wallet?.removeListener?.("accountsChanged", onAccounts as never);
  }, [refresh]);

  if (failure !== null && snapshot === null) return <p className="fatal" role="alert">{failure}</p>;
  if (config === null || reader === null || snapshot === null) return <p className="fatal">Lecture du registre…</p>;

  const requireWallet = (): Wallet => {
    if (window.ethereum === undefined) {
      throw new Error("Aucun wallet détecté. Installez l'extension MetaMask, puis rechargez la page.");
    }
    return window.ethereum;
  };

  const chainId = `0x${config.chainId.toString(16)}`;

  const ensureNetwork = async (wallet: Wallet) => {
    if ((await wallet.request({ method: "eth_chainId" })) === chainId) return;
    try {
      await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (error) {
      if ((error as { code?: number }).code === 4001) throw error;
      await wallet.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId,
          chainName: config.chainName,
          rpcUrls: [config.rpcUrl],
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        }],
      });
    }
  };

  const perform: Embargo["perform"] = async (labels, action) => {
    setBusy(true);
    setNotice({ kind: "pending", text: labels.pending });
    try {
      await action();
      await refresh();
      setNotice({ kind: "done", text: labels.done });
      return true;
    } catch (error) {
      setNotice({ kind: "error", text: explain(error) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    await perform({ pending: "Connexion au wallet…", done: "Wallet connecté." }, async () => {
      const wallet = requireWallet();
      // Le réseau d'abord : un compte n'est ouvert que sur les réseaux connus au moment de l'accord.
      await ensureNetwork(wallet);
      const accounts = async () => (await wallet.request({ method: "eth_accounts" })) as string[];
      if ((await accounts()).length === 0) await requestAccess(wallet, chainId);
      const [address] = await accounts();
      if (address === undefined) throw new Error("Aucun compte n'a été ouvert à Embargo dans le wallet.");
      current.current = address;
      setAccount(address);
    });
  };

  const signer = async () => {
    const wallet = requireWallet();
    if (account === null) throw new Error("Connectez d'abord votre wallet.");
    await ensureNetwork(wallet);
    return new BrowserProvider(wallet, config.chainId).getSigner(account);
  };

  const encode = (method: string, args: unknown[], value: bigint) =>
    ({ to: config.registry, data: registryInterface.encodeFunctionData(method, args), value });

  const simulate: Embargo["simulate"] = async (method, args, value = 0n) => {
    const from = await signer();
    await reader.provider.call({ ...encode(method, args, value), from: from.address, blockTag: timeTag(config) });
  };

  const send: Embargo["send"] = async (method, args, value = 0n) => {
    // Simulation gratuite : un refus du contrat est expliqué avant de demander une signature.
    await simulate(method, args, value);
    const from = await signer();
    const transaction = encode(method, args, value);
    const sent = await withAccess(requireWallet(), chainId, () => from.sendTransaction(transaction));
    const receipt = await reader.provider.waitForTransaction(sent.hash, 1);
    if (receipt?.status !== 1) throw new Error("La transaction a été refusée par la blockchain.");
  };

  const readingKey: Embargo["readingKey"] = async () => {
    const from = await signer();
    const known = keys.current.get(from.address);
    if (known !== undefined) return known;
    const message = keyMessage(config.registry, config.chainId);
    const signature = await withAccess(requireWallet(), chainId, () => from.signMessage(message));
    const pair = keyPairFromSignature(getBytes(signature));
    keys.current.set(from.address, pair);
    return pair;
  };

  const readReport: Embargo["readReport"] = async (report, offer) => {
    const dossier = parseDossier(await readFromIpfs(report.hash));
    const pair = await readingKey();
    // Le chercheur, ou l'auteur d'une fusion, garde sa propre copie de la clé dans le dossier.
    const block = offer?.createdBlock ?? (same(account, report.owner) ? report.keyBlock : 0);
    const shared = block === 0 || account === null
      ? undefined
      : getBytes(await readSharedKey(reader.registry, report.id, account, block));
    const documentKey = documentKeyOf(dossier, pair, shared);
    return { content: openDossier(dossier, documentKey), documentKey };
  };

  const shareKey: Embargo["shareKey"] = async (report, recipient) => {
    const publicKey: string = await reader.registry.encryptionKeyOf(recipient);
    if (/^0x0+$/.test(publicKey)) {
      throw new Error("Le destinataire n'a pas encore activé la lecture des rapports chiffrés.");
    }
    const { documentKey } = await readReport(report);
    return hexlify(wrapKey(documentKey, getBytes(publicKey)));
  };

  const skipTime = config.chainId !== LOCAL_CHAIN_ID ? null : async (seconds: number) => {
    await perform({ pending: "Avance de l'horloge…", done: "L'horloge de la blockchain locale a avancé." }, async () => {
      const provider: JsonRpcProvider = reader.provider;
      await provider.send("evm_increaseTime", [seconds]);
      await provider.send("evm_mine", []);
    });
  };

  const value: Embargo = {
    ...snapshot,
    config,
    registry: reader.registry,
    account,
    me: snapshot.organizations.find((org) => same(org.account, account)),
    now: clock + offset,
    busy,
    notice,
    dismissNotice: () => setNotice(null),
    connect,
    perform,
    simulate,
    send,
    nameOf: (address) =>
      snapshot.organizations.find((org) => same(org.account, address))?.name ?? `Chercheur ${shortAddress(address)}`,
    readingKey,
    readReport,
    shareKey,
    skipTime,
  };
  return <EmbargoContext.Provider value={value}>{children}</EmbargoContext.Provider>;
}
