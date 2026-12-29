import { expect } from "chai";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import { deploy, ethers, fakeCid, KEY, loadFixture, MAX_REPORTS, STATUS, time } from "./fixtures.js";

/** Générateur pseudo-aléatoire à graine fixe : un échec est reproductible à l'identique. */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("9. Invariants sous actions aléatoires", function () {
  const ROUNDS = 400;
  /** Actions acceptées par le contrat, toutes graines confondues. */
  const done: Record<string, number> = {};

  for (const seed of [1, 2026, 51223]) {
    it(`tiennent après ${ROUNDS} tentatives d'actions au hasard (graine ${seed})`, async function () {
      this.timeout(120_000);
      const context = await loadFixture(deploy);
      const { registry, alice, bob, certA, certB, vendor, vendor2 } = context;
      const reporters = [alice, bob];
      const certs = [certA, certB];
      const vendors = [vendor, vendor2];
      const actors: HardhatEthersSigner[] = [...reporters, ...certs, ...vendors];

      const random = mulberry32(seed);
      const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];

      // Une action refusée par le contrat est normale : on vérifie seulement qu'aucune suite
      // d'actions acceptées ne casse les règles.
      const attempt = async (name: string, action: () => Promise<unknown>) => {
        try {
          await action();
          done[name] = (done[name] ?? 0) + 1;
        } catch (error) {
          if (!/revert/i.test(String(error))) throw error;
        }
      };
      /** Rapports détenus par une adresse. */
      const heldBy = async (account: HardhatEthersSigner) => {
        const total = Number(await registry.reportCount());
        const reports = await Promise.all(Array.from({ length: total }, (_, i) => registry.getReport(i + 1)));
        return reports.filter((report) => report.owner === account.address);
      };
      const lastOfferTo = async (account: HardhatEthersSigner) => {
        for (let offerId = await registry.offerCount(); offerId > 0n; offerId--) {
          const offer = await registry.getOffer(offerId).catch(() => undefined);
          if (offer?.to === account.address) return { offerId, offer };
        }
        return undefined;
      };

      for (let round = 0; round < ROUNDS; round++) {
        // Les CERT ont le plus d'actions possibles : ils jouent deux fois plus souvent.
        const actor = pick([...actors, ...certs]);
        const held = await heldBy(actor);
        const report = held.length > 0 ? pick(held) : undefined;
        const incoming = await lastOfferTo(actor);

        if (incoming !== undefined && random() < 0.6) {
          const { offerId, offer } = incoming;
          const swap = offer.requestedTokenId !== 0n;
          await attempt(swap ? "échange" : "transmission", () =>
            registry.connect(actor).acceptOffer(offerId, swap ? KEY : "0x", { value: offer.bounty }));
        } else if (reporters.includes(actor)) {
          if (report === undefined || random() < 0.5) {
            await attempt("dépôt", () => context.submit(actor, { severity: Math.floor(random() * 4) }));
          } else {
            await attempt("proposition", () =>
              registry.connect(actor).proposeTransfer(report.id, pick(actors).address, 0, KEY));
          }
        } else if (certs.includes(actor) && report !== undefined) {
          const level = report.data.severity;
          const same = held.filter((r) =>
            r.data.severity === level && r.data.status === BigInt(STATUS.Triaged)
            && r.data.reporter === report.data.reporter && r.activeOfferId === 0n);
          const other = pick(await heldBy(actor === certA ? certB : certA));
          const roll = random();
          if (report.data.status === BigInt(STATUS.Submitted)) {
            if (roll < 0.15) await attempt("rejet", () => registry.connect(actor).dismiss(report.id));
            else await attempt("triage", () => registry.connect(actor).triage(report.id, Math.floor(random() * 3)));
          } else if (report.activeOfferId !== 0n) {
            if (roll < 0.4) {
              await attempt("annulation", () => registry.connect(actor).cancelOffer(report.activeOfferId));
            }
          } else if (roll < 0.2 || same.length >= Number(await registry.chainLength(level))) {
            const ids = same.slice(0, level === 0n ? 3 : 2).map((r) => r.id);
            await attempt("conversion", () => registry.connect(actor).chainReports(ids, "Chaîne", fakeCid()));
          } else if (roll < 0.5 && other !== undefined) {
            await attempt("proposition", () => registry.connect(actor).proposeSwap(report.id, other.id, KEY));
          } else {
            await attempt("proposition", () =>
              registry.connect(actor).proposeTransfer(report.id, pick(vendors).address, 0, KEY));
          }
        } else if (report !== undefined) {
          await attempt("clôture", () => registry.connect(actor).closeAsFixed(report.id, fakeCid()));
        }
        if (random() < 0.7) await time.increase(1 + Math.floor(random() * 700));

        // Invariant 1 : jamais plus de 4 rapports ouverts par adresse.
        for (const account of actors) {
          expect(await registry.balanceOf(account.address)).to.be.at.most(BigInt(MAX_REPORTS));
        }
        // Invariant 2 : le contrat détient exactement la somme des primes dues.
        let owed = 0n;
        for (const account of actors) owed += await registry.pendingBounties(account.address);
        expect(await ethers.provider.getBalance(await registry.getAddress())).to.equal(owed);
      }

      // Invariant 3 : un token existe si et seulement si son rapport est ouvert, et chaque
      // offre en cours vise un rapport encore détenu par son émetteur.
      const total = Number(await registry.reportCount());
      for (let i = 1; i <= total; i++) {
        const report = await registry.getReport(i);
        const open = report.data.status <= BigInt(STATUS.Triaged);
        expect(report.owner !== ethers.ZeroAddress).to.equal(open);
        if (report.activeOfferId !== 0n) {
          expect((await registry.getOffer(report.activeOfferId)).from).to.equal(report.owner);
        }
      }
    });
  }

  it("ont été vérifiés sur tous les types d'actions", function () {
    // Le test n'a de valeur que si chaque type d'action a réellement abouti au moins une fois.
    if (process.env.DEBUG_INVARIANTS) console.log(done);
    expect(done).to.include.keys(
      "dépôt", "proposition", "annulation", "transmission", "échange", "triage", "rejet", "conversion", "clôture",
    );
  });
});
