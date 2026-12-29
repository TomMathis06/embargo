import { expect } from "chai";
import {
  COOLDOWN, deploy, fakeCid, KEY, loadFixture, LOCK, MAX_REPORTS, SEVERITY, STATUS, time,
} from "./fixtures.js";

describe("3. Contraintes imposées : limite, cooldown et verrou", function () {
  describe("Limite de 4 rapports ouverts par adresse", function () {
    it("accepte le quatrième dépôt et refuse le cinquième", async function () {
      const { registry, alice, submit } = await loadFixture(deploy);
      for (let i = 0; i < MAX_REPORTS; i++) await submit(alice);
      expect(await registry.balanceOf(alice.address)).to.equal(4n);
      await expect(submit(alice)).to.be.revertedWithCustomError(registry, "OpenReportLimitReached").withArgs(alice.address);
    });

    it("refuse une transmission vers un CERT qui a déjà 4 rapports", async function () {
      const { registry, bob, certA, submit, transfer, triaged } = await loadFixture(deploy);
      for (let i = 0; i < MAX_REPORTS; i++) await triaged(certA, SEVERITY.Low);
      const extra = await submit(bob);
      await expect(transfer(extra, bob, certA))
        .to.be.revertedWithCustomError(registry, "OpenReportLimitReached").withArgs(certA.address);
    });

    it("libère une place quand un rapport est clos", async function () {
      const { registry, bob, certA, submit, transfer } = await loadFixture(deploy);
      const ids: bigint[] = [];
      for (let i = 0; i < MAX_REPORTS; i++) {
        const tokenId = await submit(bob);
        await transfer(tokenId, bob, certA);
        ids.push(tokenId);
      }
      await registry.connect(certA).dismiss(ids[0]);
      const extra = await submit(bob);
      await transfer(extra, bob, certA);
      expect(await registry.balanceOf(certA.address)).to.equal(4n);
    });

    it("autorise un échange un pour un entre deux CERT qui ont chacun 4 rapports", async function () {
      const { registry, bob, certA, certB, triaged, wait } = await loadFixture(deploy);
      const a: bigint[] = [];
      const b: bigint[] = [];
      for (let i = 0; i < MAX_REPORTS; i++) {
        a.push(await triaged(certA, SEVERITY.Medium));
        b.push(await triaged(certB, SEVERITY.Medium, { reporter: bob }));
      }
      await wait();
      await registry.connect(certA).proposeSwap(a[0], b[0], KEY);
      await registry.connect(certB).acceptOffer(await registry.offerCount(), KEY);
      expect(await registry.ownerOf(a[0])).to.equal(certB.address);
      expect(await registry.ownerOf(b[0])).to.equal(certA.address);
      expect(await registry.balanceOf(certA.address)).to.equal(4n);
      expect(await registry.balanceOf(certB.address)).to.equal(4n);
    });
  });

  describe("Cooldown de 5 minutes entre deux transactions", function () {
    it("vaut 0 pour une adresse qui n'a jamais agi", async function () {
      const { registry, stranger } = await loadFixture(deploy);
      expect(await registry.cooldownEndsAt(stranger.address)).to.equal(0n);
    });

    it("refuse à 4 min 59 s et accepte à 5 min pile", async function () {
      const { registry, alice, certA, submit } = await loadFixture(deploy);
      const first = await submit(alice);
      const second = await submit(alice);
      await time.increase(LOCK);

      await registry.connect(alice).proposeTransfer(first, certA.address, 0, KEY);
      const last = await time.latest();
      expect(await registry.cooldownEndsAt(alice.address)).to.equal(last + COOLDOWN);

      await time.setNextBlockTimestamp(last + COOLDOWN - 1);
      await expect(registry.connect(alice).proposeTransfer(second, certA.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "CooldownActive").withArgs(last + COOLDOWN);
      await time.setNextBlockTimestamp(last + COOLDOWN);
      await registry.connect(alice).proposeTransfer(second, certA.address, 0, KEY);
    });

    it("s'applique à chaque utilisateur séparément", async function () {
      const { registry, alice, bob, certA, submit } = await loadFixture(deploy);
      const a = await submit(alice);
      const b = await submit(bob);
      await time.increase(LOCK);
      await registry.connect(alice).proposeTransfer(a, certA.address, 0, KEY);
      await registry.connect(bob).proposeTransfer(b, certA.address, 0, KEY);
      expect(await registry.offerCount()).to.equal(2n);
    });

    it("bloque aussi l'acceptation, la conversion et la clôture", async function () {
      const { registry, alice, certA, vendor, submit, transfer, triaged, wait } = await loadFixture(deploy);
      const first = await triaged(certA, SEVERITY.Low);
      const second = await submit(alice);
      await wait();
      await registry.connect(alice).proposeTransfer(second, certA.address, 0, KEY);
      const offerId = await registry.offerCount();
      await registry.connect(certA).proposeTransfer(first, vendor.address, 0, KEY);

      const blocked = (action: Promise<unknown>) =>
        expect(action).to.be.revertedWithCustomError(registry, "CooldownActive");
      await blocked(registry.connect(certA).acceptOffer(offerId, "0x"));
      await blocked(registry.connect(certA).chainReports([first], "Dossier", fakeCid()));

      await registry.connect(certA).cancelOffer(await registry.offerCount());
      await transfer(first, certA, vendor);
      await blocked(registry.connect(vendor).closeAsFixed(first, fakeCid()));
    });

    it("ne redémarre pas après une tentative refusée", async function () {
      const { registry, alice, certA, submit } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      const before = await registry.cooldownEndsAt(alice.address);
      await time.increase(COOLDOWN);
      await expect(registry.connect(alice).proposeTransfer(tokenId, certA.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "ReportLocked");
      expect(await registry.cooldownEndsAt(alice.address)).to.equal(before);
    });
  });

  describe("Verrou de 10 minutes après une acquisition", function () {
    it("bloque la retransmission à 9 min 59 s et l'autorise à 10 min pile", async function () {
      const { registry, alice, certA, certB, submit, transfer } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await transfer(tokenId, alice, certA);
      const acquired = await time.latest();

      await time.setNextBlockTimestamp(acquired + LOCK - 1);
      await expect(registry.connect(certA).proposeTransfer(tokenId, certB.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "ReportLocked").withArgs(tokenId, acquired + LOCK);
      await time.setNextBlockTimestamp(acquired + LOCK);
      await registry.connect(certA).proposeTransfer(tokenId, certB.address, 0, KEY);
    });

    it("laisse le CERT trier pendant le verrou", async function () {
      const { registry, alice, certA, submit, transfer } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await transfer(tokenId, alice, certA);
      await registry.connect(certA).triage(tokenId, SEVERITY.High);
      const report = await registry.getReport(tokenId);
      expect(report.data.status).to.equal(BigInt(STATUS.Triaged));
      expect(report.data.lockedUntil).to.be.greaterThan(await time.latest());
    });

    it("bloque la clôture par l'éditeur juste après l'acquisition", async function () {
      const { registry, certA, vendor, triaged, transfer } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Low);
      await transfer(tokenId, certA, vendor);
      await time.increase(COOLDOWN);
      await expect(registry.connect(vendor).closeAsFixed(tokenId, fakeCid()))
        .to.be.revertedWithCustomError(registry, "ReportLocked");
    });

    it("s'applique aux deux rapports d'un échange", async function () {
      const { registry, certA, certB, bob, triaged, wait } = await loadFixture(deploy);
      const a = await triaged(certA, SEVERITY.Low);
      const b = await triaged(certB, SEVERITY.Low, { reporter: bob });
      await wait();
      await registry.connect(certA).proposeSwap(a, b, KEY);
      await registry.connect(certB).acceptOffer(await registry.offerCount(), KEY);
      const now = await time.latest();
      expect((await registry.getReport(a)).data.lockedUntil).to.equal(now + LOCK);
      expect((await registry.getReport(b)).data.lockedUntil).to.equal(now + LOCK);
    });
  });
});
