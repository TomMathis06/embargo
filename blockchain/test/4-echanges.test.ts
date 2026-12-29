import { expect } from "chai";
import { ZeroAddress } from "ethers";
import { CERT_ROLE, deploy, ethers, GRID, KEY, loadFixture, LOCK, SEVERITY, time } from "./fixtures.js";

describe("4. Échanges entre utilisateurs", function () {
  describe("Transmission d'un rapport", function () {
    it("passe du chercheur au CERT, puis à l'éditeur, en gardant l'historique", async function () {
      const { registry, alice, certA, vendor, triaged, transfer } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.High);
      await transfer(tokenId, certA, vendor);

      const report = await registry.getReport(tokenId);
      expect(report.owner).to.equal(vendor.address);
      expect([...report.data.previousOwners]).to.deep.equal([alice.address, certA.address]);
      expect(report.data.lastTransferAt).to.equal(await time.latest());
      expect(report.data.reporter).to.equal(alice.address);
    });

    it("émet la clé chiffrée et retient le bloc où la retrouver", async function () {
      const { registry, alice, certA, submit, wait } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      expect((await registry.getReport(tokenId)).data.keyBlock).to.equal(0n);
      await wait();
      await expect(registry.connect(alice).proposeTransfer(tokenId, certA.address, 0, KEY))
        .to.emit(registry, "OfferCreated").withArgs(1n, tokenId, certA.address, 0n, 0n)
        .and.to.emit(registry, "AccessKeyShared").withArgs(tokenId, certA.address, KEY);
      const offerBlock = await time.latestBlock();
      await expect(registry.connect(certA).acceptOffer(1, "0x")).to.emit(registry, "OfferAccepted").withArgs(1n);

      const { data } = await registry.getReport(tokenId);
      expect(data.keyBlock).to.equal(offerBlock);
      const logs = await registry.queryFilter(
        registry.filters.AccessKeyShared(tokenId, certA.address), Number(data.keyBlock), Number(data.keyBlock),
      );
      expect(logs.length).to.equal(1);
      expect(logs[0].args.encryptedKey).to.equal(KEY);
    });

    it("refuse un destinataire non vérifié", async function () {
      const { registry, alice, bob, submit, wait } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await wait();
      await expect(registry.connect(alice).proposeTransfer(tokenId, bob.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "RecipientNotVerified").withArgs(bob.address);
    });

    it("refuse que le chercheur passe directement par l'éditeur", async function () {
      const { registry, alice, vendor, submit, wait } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await wait();
      await expect(registry.connect(alice).proposeTransfer(tokenId, vendor.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "OnlyCertCanTransmitToVendor");
    });

    it("refuse d'envoyer à l'éditeur un rapport non trié", async function () {
      const { registry, alice, certA, vendor, submit, transfer, wait } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await transfer(tokenId, alice, certA);
      await wait();
      await expect(registry.connect(certA).proposeTransfer(tokenId, vendor.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "NotTriaged").withArgs(tokenId);
    });

    it("laisse l'éditeur renvoyer au CERT un rapport qui ne le concerne pas", async function () {
      const { registry, certA, certB, vendor, triaged, transfer } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Low);
      await transfer(tokenId, certA, vendor);
      await transfer(tokenId, vendor, certB);
      expect(await registry.ownerOf(tokenId)).to.equal(certB.address);
    });

    it("refuse de proposer un rapport qu'on ne détient pas, ou à soi-même", async function () {
      const { registry, bob, certA, triaged, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Low);
      await wait();
      await expect(registry.connect(bob).proposeTransfer(tokenId, certA.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "NotReportOwner").withArgs(tokenId);
      await expect(registry.connect(certA).proposeTransfer(tokenId, certA.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "SelfOffer");
    });

    it("exige une clé de chiffrement valide pour le destinataire", async function () {
      const { registry, alice, stranger, certA, submit, wait } = await loadFixture(deploy);
      await registry.registerOrganization(stranger.address, CERT_ROLE, "CERT sans clé");
      const tokenId = await submit(alice);
      await wait();
      await expect(registry.connect(alice).proposeTransfer(tokenId, stranger.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "MissingEncryptionKey").withArgs(stranger.address);
      await expect(registry.connect(alice).proposeTransfer(tokenId, certA.address, 0, "0x1234"))
        .to.be.revertedWithCustomError(registry, "InvalidEncryptionKey");
    });
  });

  describe("Offres", function () {
    async function withOffer() {
      const context = await deploy();
      const tokenId = await context.submit(context.alice);
      await context.wait();
      await context.registry.connect(context.alice).proposeTransfer(tokenId, context.certA.address, 0, KEY);
      return { ...context, tokenId, offerId: await context.registry.offerCount() };
    }

    it("expose l'offre en cours", async function () {
      const { registry, alice, certA, tokenId, offerId } = await loadFixture(withOffer);
      const offer = await registry.getOffer(offerId);
      expect(offer.from).to.equal(alice.address);
      expect(offer.to).to.equal(certA.address);
      expect(offer.tokenId).to.equal(tokenId);
      expect((await registry.getReport(tokenId)).activeOfferId).to.equal(offerId);
    });

    it("n'autorise qu'une offre à la fois par rapport", async function () {
      const { registry, alice, certB, tokenId, offerId, wait } = await loadFixture(withOffer);
      await wait();
      await expect(registry.connect(alice).proposeTransfer(tokenId, certB.address, 0, KEY))
        .to.be.revertedWithCustomError(registry, "OfferPending").withArgs(offerId);
    });

    it("réserve l'acceptation au destinataire", async function () {
      const { registry, certB, offerId } = await loadFixture(withOffer);
      await expect(registry.connect(certB).acceptOffer(offerId, "0x"))
        .to.be.revertedWithCustomError(registry, "NotOfferParty").withArgs(offerId);
    });

    it("peut être annulée par l'émetteur ou refusée par le destinataire, pas par un tiers", async function () {
      const { registry, alice, certA, certB, tokenId, offerId, wait } = await loadFixture(withOffer);
      await expect(registry.connect(certB).cancelOffer(offerId)).to.be.revertedWithCustomError(registry, "NotOfferParty");
      await expect(registry.connect(certA).cancelOffer(offerId))
        .to.emit(registry, "OfferCancelled").withArgs(offerId, certA.address);
      expect((await registry.getReport(tokenId)).activeOfferId).to.equal(0n);

      await wait();
      await registry.connect(alice).proposeTransfer(tokenId, certA.address, 0, KEY);
      await registry.connect(alice).cancelOffer(offerId + 1n);
      expect(await registry.ownerOf(tokenId)).to.equal(alice.address);
    });

    it("ne peut pas être rejouée après acceptation ou annulation", async function () {
      const { registry, certA, offerId, wait } = await loadFixture(withOffer);
      await registry.connect(certA).acceptOffer(offerId, "0x");
      await wait();
      await expect(registry.connect(certA).acceptOffer(offerId, "0x"))
        .to.be.revertedWithCustomError(registry, "OfferNotFound").withArgs(offerId);
      await expect(registry.cancelOffer(offerId)).to.be.revertedWithCustomError(registry, "OfferNotFound");
      await expect(registry.getOffer(offerId)).to.be.revertedWithCustomError(registry, "OfferNotFound");
    });

    it("devient caduque si le destinataire a perdu son rôle", async function () {
      const { registry, certA, offerId } = await loadFixture(withOffer);
      await registry.revokeRole(CERT_ROLE, certA.address);
      await expect(registry.connect(certA).acceptOffer(offerId, "0x"))
        .to.be.revertedWithCustomError(registry, "RecipientNotVerified").withArgs(certA.address);
    });
  });

  describe("Primes", function () {
    it("fixe la prime selon la grille de l'éditeur et la crédite au chercheur, pas au CERT", async function () {
      const { registry, alice, certA, vendor, triaged, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.High);
      await wait();
      await registry.connect(certA).proposeTransfer(tokenId, vendor.address, GRID[2], KEY);
      const offerId = await registry.offerCount();
      expect((await registry.getOffer(offerId)).bounty).to.equal(GRID[2]);

      await expect(registry.connect(vendor).acceptOffer(offerId, "0x", { value: GRID[2] }))
        .to.emit(registry, "BountyCredited").withArgs(tokenId, alice.address, GRID[2]);
      expect(await registry.pendingBounties(alice.address)).to.equal(GRID[2]);
      expect(await registry.pendingBounties(certA.address)).to.equal(0n);

      await expect(registry.connect(alice).withdrawBounty()).to.changeEtherBalances(
        ethers, [alice, registry], [GRID[2], -GRID[2]],
      );
      await expect(registry.connect(alice).withdrawBounty())
        .to.be.revertedWithCustomError(registry, "NothingToWithdraw");
    });

    it("refuse un paiement inférieur ou supérieur à la prime", async function () {
      const { registry, certA, vendor, triaged, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Medium);
      await wait();
      await registry.connect(certA).proposeTransfer(tokenId, vendor.address, 0, KEY);
      const offerId = await registry.offerCount();
      for (const value of [0n, GRID[1] - 1n, GRID[1] + 1n]) {
        await expect(registry.connect(vendor).acceptOffer(offerId, "0x", { value }))
          .to.be.revertedWithCustomError(registry, "WrongBounty").withArgs(GRID[1], value);
      }
    });

    it("refuse de l'ETH envoyé sur une transmission sans prime", async function () {
      const { registry, alice, certA, submit, wait } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await wait();
      await registry.connect(alice).proposeTransfer(tokenId, certA.address, 0, KEY);
      await expect(registry.connect(certA).acceptOffer(1, "0x", { value: 1n }))
        .to.be.revertedWithCustomError(registry, "WrongBounty").withArgs(0n, 1n);
    });
  });

  describe("Échange de deux rapports entre CERT", function () {
    async function twoReports() {
      const context = await deploy();
      const a = await context.triaged(context.certA, SEVERITY.Medium);
      const b = await context.triaged(context.certB, SEVERITY.High, { reporter: context.bob });
      await context.wait();
      return { ...context, a, b };
    }

    it("échange les deux rapports de façon atomique", async function () {
      const { registry, alice, bob, certA, certB, a, b } = await loadFixture(twoReports);
      await registry.connect(certA).proposeSwap(a, b, KEY);
      await registry.connect(certB).acceptOffer(await registry.offerCount(), KEY);

      expect(await registry.ownerOf(a)).to.equal(certB.address);
      expect(await registry.ownerOf(b)).to.equal(certA.address);
      const reportB = await registry.getReport(b);
      expect([...reportB.data.previousOwners]).to.deep.equal([bob.address, certB.address]);
      expect(reportB.data.keyBlock).to.equal(await time.latestBlock());
      expect((await registry.getReport(a)).data.reporter).to.equal(alice.address);
    });

    it("exige la clé du rapport cédé en retour", async function () {
      const { registry, certA, certB, a, b } = await loadFixture(twoReports);
      await registry.connect(certA).proposeSwap(a, b, KEY);
      await expect(registry.connect(certB).acceptOffer(await registry.offerCount(), "0x"))
        .to.be.revertedWithCustomError(registry, "InvalidEncryptionKey");
    });

    it("refuse un écart de plus d'un niveau, dans les deux sens", async function () {
      const { registry, certA, certB, triaged, b, wait } = await loadFixture(twoReports);
      const low = await triaged(certA, SEVERITY.Low);
      await wait();
      await expect(registry.connect(certA).proposeSwap(low, b, KEY))
        .to.be.revertedWithCustomError(registry, "SeverityGapTooWide");
      await expect(registry.connect(certB).proposeSwap(b, low, KEY))
        .to.be.revertedWithCustomError(registry, "SeverityGapTooWide");
    });

    it("est réservé aux CERT", async function () {
      const { registry, certA, vendor, triaged, transfer, a, wait } = await loadFixture(twoReports);
      const sold = await triaged(certA, SEVERITY.Medium);
      await transfer(sold, certA, vendor);
      await wait();
      await expect(registry.connect(vendor).proposeSwap(sold, a, KEY))
        .to.be.revertedWithCustomError(registry, "SwapReservedToCerts");
      await expect(registry.connect(certA).proposeSwap(a, sold, KEY))
        .to.be.revertedWithCustomError(registry, "SwapReservedToCerts");
    });

    it("exige que les deux rapports soient triés", async function () {
      const { registry, bob, certA, certB, submit, transfer, a, b, wait } = await loadFixture(twoReports);
      const raw = await submit(bob);
      await transfer(raw, bob, certB);
      await wait();
      await expect(registry.connect(certA).proposeSwap(a, raw, KEY))
        .to.be.revertedWithCustomError(registry, "NotTriaged").withArgs(raw);
      await registry.connect(certB).triage(raw, SEVERITY.Low);
      const raw2 = await submit(bob);
      await transfer(raw2, bob, certA);
      await wait();
      await expect(registry.connect(certA).proposeSwap(raw2, b, KEY))
        .to.be.revertedWithCustomError(registry, "NotTriaged").withArgs(raw2);
    });

    it("refuse un rapport inexistant ou qui nous appartient déjà", async function () {
      const { registry, certA, triaged, a, wait } = await loadFixture(twoReports);
      await expect(registry.connect(certA).proposeSwap(a, 999, KEY))
        .to.be.revertedWithCustomError(registry, "UnknownReport").withArgs(999n);
      const other = await triaged(certA, SEVERITY.Medium);
      await wait();
      await expect(registry.connect(certA).proposeSwap(a, other, KEY))
        .to.be.revertedWithCustomError(registry, "SelfOffer");
    });

    it("échoue si le rapport demandé a bougé, est verrouillé ou déjà proposé", async function () {
      const { registry, certA, certB, vendor, a, b, wait } = await loadFixture(twoReports);
      await registry.connect(certA).proposeSwap(a, b, KEY);
      const offerId = await registry.offerCount();
      await registry.connect(certB).proposeTransfer(b, vendor.address, 0, KEY);
      await wait();
      await expect(registry.connect(certB).acceptOffer(offerId, KEY))
        .to.be.revertedWithCustomError(registry, "OfferPending");
      await registry.connect(vendor).acceptOffer(offerId + 1n, "0x", { value: GRID[2] });
      await expect(registry.connect(certB).acceptOffer(offerId, KEY))
        .to.be.revertedWithCustomError(registry, "NotReportOwner").withArgs(b);
      expect(await registry.ownerOf(a)).to.equal(certA.address);
    });

    it("échoue si l'un des deux CERT a perdu son rôle entre-temps", async function () {
      const { registry, certA, certB, a, b } = await loadFixture(twoReports);
      await registry.connect(certA).proposeSwap(a, b, KEY);
      await registry.revokeRole(CERT_ROLE, certA.address);
      await expect(registry.connect(certB).acceptOffer(await registry.offerCount(), KEY))
        .to.be.revertedWithCustomError(registry, "SwapReservedToCerts");
    });
  });

  it("refuse l'adresse nulle comme destinataire", async function () {
    const { registry, alice, submit } = await loadFixture(deploy);
    const tokenId = await submit(alice);
    await time.increase(LOCK);
    await expect(registry.connect(alice).proposeTransfer(tokenId, ZeroAddress, 0, KEY))
      .to.be.revertedWithCustomError(registry, "RecipientNotVerified");
  });
});
