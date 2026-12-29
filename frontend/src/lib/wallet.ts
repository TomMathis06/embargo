import type { Eip1193Provider } from "ethers";

export type Wallet = Eip1193Provider & {
  on?: (event: string, listener: (...args: never[]) => void) => void;
  removeListener?: (event: string, listener: (...args: never[]) => void) => void;
};

/** EIP-1193 : le compte ou la méthode n'est pas autorisé. */
const UNAUTHORIZED = 4100;

/** Reconnaît le refus d'autorisation, y compris lorsqu'il est emballé par ethers. */
export function isUnauthorized(error: unknown): boolean {
  const { code, error: inner, info } = (error ?? {}) as { code?: unknown; error?: unknown; info?: { error?: unknown } };
  return code === UNAUTHORIZED || [inner, info?.error].some((cause) => (cause as { code?: unknown } | undefined)?.code === UNAUTHORIZED);
}

/**
 * Demande à l'utilisateur d'ouvrir ses comptes au site sur un réseau précis.
 * MetaMask autorise les comptes réseau par réseau : ajouter un réseau n'en ouvre aucun.
 */
export async function requestAccess(wallet: Wallet, chainId: string): Promise<void> {
  await wallet.request({
    method: "wallet_requestPermissions",
    params: [{
      eth_accounts: {},
      "endowment:permitted-chains": { caveats: [{ type: "restrictNetworkSwitching", value: [chainId] }] },
    }],
  });
}

/** Exécute une demande de signature ; si le compte n'est pas ouvert sur ce réseau, demande l'accès puis réessaie une fois. */
export async function withAccess<T>(wallet: Wallet, chainId: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    await requestAccess(wallet, chainId);
    return await action();
  }
}
