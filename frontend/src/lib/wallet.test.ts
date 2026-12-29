import { describe, expect, it, vi } from "vitest";
import { requestAccess, type Wallet, withAccess } from "./wallet";

const CHAIN = "0x7a69";
const refusal = { code: "UNKNOWN_ERROR", error: { code: 4100 } };

function fakeWallet(answer: () => Promise<unknown> = async () => []) {
  const request = vi.fn(answer);
  return { wallet: { request } as unknown as Wallet, request };
}

describe("autorisation du wallet", () => {
  it("demande l'accès au réseau puis réessaie quand le compte n'y est pas ouvert", async () => {
    const { wallet, request } = fakeWallet();
    const action = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce("signature");
    await expect(withAccess(wallet, CHAIN, action)).resolves.toBe("signature");
    expect(action).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledExactlyOnceWith({
      method: "wallet_requestPermissions",
      params: [{
        eth_accounts: {},
        "endowment:permitted-chains": { caveats: [{ type: "restrictNetworkSwitching", value: [CHAIN] }] },
      }],
    });
  });

  it("ne réessaie qu'une fois", async () => {
    const { wallet } = fakeWallet();
    const action = vi.fn().mockRejectedValue(refusal);
    await expect(withAccess(wallet, CHAIN, action)).rejects.toBe(refusal);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("ne demande rien pour une autre erreur, comme une signature refusée", async () => {
    const { wallet, request } = fakeWallet();
    const rejected = { code: "ACTION_REJECTED" };
    await expect(withAccess(wallet, CHAIN, () => Promise.reject(rejected))).rejects.toBe(rejected);
    expect(request).not.toHaveBeenCalled();
  });

  it("transmet le refus de l'utilisateur", async () => {
    const denied = { code: 4001 };
    const { wallet } = fakeWallet(() => Promise.reject(denied));
    await expect(requestAccess(wallet, CHAIN)).rejects.toBe(denied);
  });
});
