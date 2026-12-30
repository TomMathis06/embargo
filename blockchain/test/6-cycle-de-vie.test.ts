import { expect } from "chai";
import { DAY, deploy, fakeCid, KEY, loadFixture, SEVERITY, STATUS, time, VENDOR_ROLE, CERT_ROLE } from "./fixtures.js";

describe("6. Cycle de vie : triage, rejet, correction, divulgation", function () {
  describe("Triage", function () {
    it("remplace le niveau déclaré par le niveau confirmé", async function () {
      const { registry, alice, certA, submit, transfer } = await loadFixture(deploy);
      const tokenId = await submit(alice, { severity: SEVERITY.Critical });
      await transfer(tokenId, alice, certA);
      await expect(registry.connect(certA).triage(tokenId, SEVERITY.Medium))
        .to.emit(registry, "ReportTriaged")
        .withArgs(tokenId, certA.address, SEVERITY.Critical, SEVERITY.Medium);
      expect((await registry.getReport(tokenId)).value).to.equal(3n);
    });

    it("n'est possible qu'une fois, par un CERT qui détient le rapport", async function () {
      const { registry, alice, certA, certB, submit, transfer } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await expect(registry.connect(alice).triage(tokenId, SEVERITY.Low))
        .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount").withArgs(alice.address, CERT_ROLE);
      await transfer(tokenId, alice, certA);
      await expect(registry.connect(certB).triage(tokenId, SEVERITY.Low))
        .to.be.revertedWithCustomError(registry, "NotReportOwner");
      await registry.connect(certA).triage(tokenId, SEVERITY.Low);
      await expect(registry.connect(certA).triage(tokenId, SEVERITY.High))
        .to.be.revertedWithCustomError(registry, "AlreadyTriaged").withArgs(tokenId);
    });

    it("est impossible tant qu'une offre est en cours sur le rapport", async function () {
      const { registry, alice, certA, certB, submit, transfer, wait } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await transfer(tokenId, alice, certA);
      await wait();
      await registry.connect(certA).proposeTransfer(tokenId, certB.address, 0, KEY);
      await expect(registry.connect(certA).triage(tokenId, SEVERITY.Low))
        .to.be.revertedWithCustomError(registry, "OfferPending");
      await expect(registry.connect(certA).dismiss(tokenId))
        .to.be.revertedWithCustomError(registry, "OfferPending");
    });
  });

  describe("Rejet", function () {
    it("permet au CERT d'écarter un rapport non recevable", async function () {
      const { registry, alice, certA, submit, transfer } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await transfer(tokenId, alice, certA);
      await expect(registry.connect(certA).dismiss(tokenId))
        .to.emit(registry, "ReportClosed").withArgs(tokenId, STATUS.Dismissed, "");
      expect((await registry.getReport(tokenId)).owner).to.equal("0x0000000000000000000000000000000000000000");
    });

    it("permet au chercheur de retirer un rapport pas encore transmis", async function () {
      const { registry, alice, submit } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await registry.connect(alice).dismiss(tokenId);
      expect(await registry.balanceOf(alice.address)).to.equal(0n);
    });

    it("interdit au CERT d'écarter un rapport qu'il a confirmé", async function () {
      const { registry, certA, triaged } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.High);
      await expect(registry.connect(certA).dismiss(tokenId))
        .to.be.revertedWithCustomError(registry, "DismissalNotAllowed").withArgs(tokenId);
    });

    it("interdit à l'éditeur d'écarter un rapport et au chercheur de le reprendre", async function () {
      const { registry, alice, certA, vendor, triaged, transfer } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Low);
      await transfer(tokenId, certA, vendor);
      await expect(registry.connect(vendor).dismiss(tokenId))
        .to.be.revertedWithCustomError(registry, "DismissalNotAllowed");
      await expect(registry.connect(alice).dismiss(tokenId))
        .to.be.revertedWithCustomError(registry, "NotReportOwner");
    });
  });

  describe("Correction par l'éditeur", function () {
    it("clôt le rapport, publie l'avis et garde l'historique lisible", async function () {
      const { registry, alice, certA, vendor, triaged, transfer, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.High);
      await transfer(tokenId, certA, vendor);
      await wait();
      const advisory = fakeCid();
      await expect(registry.connect(vendor).closeAsFixed(tokenId, advisory))
        .to.emit(registry, "ReportClosed").withArgs(tokenId, STATUS.Fixed, advisory);
      const report = await registry.getReport(tokenId);
      expect(report.data.advisoryHash).to.equal(advisory);
      expect([...report.data.previousOwners]).to.deep.equal([alice.address, certA.address, vendor.address]);
      expect(await registry.balanceOf(vendor.address)).to.equal(0n);
    });

    it("est réservée à l'éditeur qui détient le rapport, avec un avis valide", async function () {
      const { registry, certA, vendor, vendor2, triaged, transfer, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Low);
      await wait();
      await expect(registry.connect(certA).closeAsFixed(tokenId, fakeCid()))
        .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount").withArgs(certA.address, VENDOR_ROLE);
      await transfer(tokenId, certA, vendor);
      await wait();
      await expect(registry.connect(vendor2).closeAsFixed(tokenId, fakeCid()))
        .to.be.revertedWithCustomError(registry, "NotReportOwner");
      await expect(registry.connect(vendor).closeAsFixed(tokenId, "avis"))
        .to.be.revertedWithCustomError(registry, "InvalidCid");
    });
  });

  describe("Divulgation après 90 jours", function () {
    it("est refusée une seconde avant l'échéance et acceptée à l'échéance", async function () {
      const { registry, alice, certA, vendor, triaged, transfer } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Critical);
      await transfer(tokenId, certA, vendor);
      const deadline = Number((await registry.getReport(tokenId)).data.embargoUntil);

      await time.setNextBlockTimestamp(deadline - 1);
      await expect(registry.connect(alice).disclose(tokenId, fakeCid()))
        .to.be.revertedWithCustomError(registry, "EmbargoNotOver").withArgs(deadline);
      await time.setNextBlockTimestamp(deadline);
      const advisory = fakeCid();
      await expect(registry.connect(alice).disclose(tokenId, advisory))
        .to.emit(registry, "ReportClosed").withArgs(tokenId, STATUS.Disclosed, advisory);
      expect(await registry.balanceOf(vendor.address)).to.equal(0n);
    });

    it("annule l'offre en cours : une offre ne peut pas bloquer la publication", async function () {
      const { registry, alice, certA, vendor, triaged, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.High);
      await wait();
      await registry.connect(certA).proposeTransfer(tokenId, vendor.address, 0, KEY);
      const offerId = await registry.offerCount();
      await time.increase(90 * DAY);
      await expect(registry.connect(alice).disclose(tokenId, fakeCid()))
        .to.emit(registry, "OfferCancelled").withArgs(offerId, alice.address);
      await expect(registry.getOffer(offerId)).to.be.revertedWithCustomError(registry, "OfferNotFound");
    });

    it("n'appartient qu'au chercheur, sur un rapport encore ouvert, avec un avis valide", async function () {
      const { registry, alice, certA, triaged } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Low);
      await time.increase(90 * DAY);
      await expect(registry.connect(certA).disclose(tokenId, fakeCid()))
        .to.be.revertedWithCustomError(registry, "NotReporter").withArgs(tokenId);
      await expect(registry.connect(alice).disclose(tokenId, "avis"))
        .to.be.revertedWithCustomError(registry, "InvalidCid");
      await registry.connect(alice).disclose(tokenId, fakeCid());
      await expect(registry.connect(alice).disclose(tokenId, fakeCid()))
        .to.be.revertedWithCustomError(registry, "UnknownReport").withArgs(tokenId);
    });

    it("n'est pas retardée par une fusion", async function () {
      const { registry, alice, certA, triaged } = await loadFixture(deploy);
      const a = await triaged(certA, SEVERITY.High);
      const b = await triaged(certA, SEVERITY.High);
      const deadline = Number((await registry.getReport(a)).data.embargoUntil);
      await time.setNextBlockTimestamp(deadline - 60);
      await registry.connect(certA).chainReports([a, b], "Chaîne", fakeCid());
      await time.setNextBlockTimestamp(deadline);
      await registry.connect(alice).disclose(3, fakeCid());
    });
  });

  it("garde le dernier détenteur dans l'historique, quelle que soit la sortie", async function () {
    const { registry, alice, certA, certB, vendor, submit, triaged, transfer, wait } = await loadFixture(deploy);
    const owners = async (tokenId: bigint) => [...(await registry.getReport(tokenId)).data.previousOwners];

    const dismissed = await submit(alice);
    await registry.connect(alice).dismiss(dismissed);
    expect(await owners(dismissed)).to.deep.equal([alice.address]);

    const a = await triaged(certA, SEVERITY.High);
    const b = await triaged(certA, SEVERITY.High);
    await wait();
    await registry.connect(certA).chainReports([a, b], "Chaîne", fakeCid());
    expect(await owners(a)).to.deep.equal([alice.address, certA.address]);
    expect(await owners(b)).to.deep.equal([alice.address, certA.address]);

    const merged = await registry.reportCount();
    expect(await owners(merged)).to.deep.equal([]);
    await transfer(merged, certA, vendor);
    await wait();
    await registry.connect(vendor).closeAsFixed(merged, fakeCid());
    expect(await owners(merged)).to.deep.equal([certA.address, vendor.address]);

    const disclosed = await triaged(certB, SEVERITY.Low);
    await time.increase(90 * DAY);
    await registry.connect(alice).disclose(disclosed, fakeCid());
    expect(await owners(disclosed)).to.deep.equal([alice.address, certB.address]);
  });
});
