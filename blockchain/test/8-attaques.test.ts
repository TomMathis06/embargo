import { expect } from "chai";
import { hexlify, id, randomBytes } from "ethers";
import {
  COOLDOWN, DAY, deploy, ethers, fakeCid, GRID, KEY, loadFixture, LOCK, MINUTE, PRODUCT, SEVERITY, time, VENDOR_ROLE,
} from "./fixtures.js";

describe("8. Attaques simulées (chapitre 6 du cours)", function () {
  describe("Réentrance", function () {
    async function withMaliciousReporter(contractName: "ReentrantReporter" | "RejectingReporter") {
      const context = await deploy();
      const { registry, certA, vendor, triaged, transfer } = context;
      const attacker = await ethers.deployContract(contractName, [await registry.getAddress()]);
      const address = await attacker.getAddress();

      const cid = fakeCid();
      const salt = id("sel");
      await attacker.commit(cid, salt);
      await time.increase(MINUTE);
      await attacker.submit("Dossier piégé", PRODUCT, SEVERITY.High, cid, salt);
      const tokenId = await registry.reportCount();
      await time.increase(LOCK);
      await attacker.propose(tokenId, certA.address, KEY);
      await registry.connect(certA).acceptOffer(await registry.offerCount(), "0x");
      await registry.connect(certA).triage(tokenId, SEVERITY.High);
      await transfer(tokenId, certA, vendor);

      // Un chercheur honnête a aussi une prime dans le contrat : c'est la cible du vol.
      const honest = await triaged(certA, SEVERITY.High);
      await transfer(honest, certA, vendor);
      expect(await registry.pendingBounties(address)).to.equal(GRID[2]);
      expect(await ethers.provider.getBalance(await registry.getAddress())).to.equal(GRID[2] * 2n);
      return { ...context, attacker, address };
    }

    it("ne laisse pas retirer deux fois la même prime", async function () {
      const { registry, attacker, address } = await withMaliciousReporter("ReentrantReporter");
      await attacker.getFunction("attack")();
      expect(await attacker.getFunction("reentryAttempts")()).to.equal(1n);
      expect(await attacker.getFunction("reentrySuccesses")()).to.equal(0n);
      expect(await ethers.provider.getBalance(address)).to.equal(GRID[2]);
      expect(await ethers.provider.getBalance(await registry.getAddress())).to.equal(GRID[2]);
    });

    it("garde la prime disponible si le destinataire refuse le paiement", async function () {
      const { registry, attacker, address } = await withMaliciousReporter("RejectingReporter");
      await expect(attacker.getFunction("withdraw")()).to.be.revertedWithCustomError(registry, "WithdrawalFailed");
      expect(await registry.pendingBounties(address)).to.equal(GRID[2]);
    });
  });

  describe("Front-running", function () {
    it("recopier l'engagement d'Alice ne donne aucun droit à Bob", async function () {
      const { registry, alice, bob } = await loadFixture(deploy);
      const cid = fakeCid();
      const salt = hexlify(randomBytes(32));
      const commitment = await registry.computeCommitment(alice.address, cid, salt);
      // Bob voit la transaction d'Alice dans la mempool et passe devant avec plus de gas.
      await registry.connect(bob).commitReport(commitment);
      await expect(registry.connect(alice).commitReport(commitment))
        .to.be.revertedWithCustomError(registry, "CommitmentAlreadyExists");
      await time.increase(COOLDOWN);
      // Même en connaissant le CID et le sel, Bob ne peut pas révéler à sa place...
      await expect(registry.connect(bob).submitReport("Vol", PRODUCT, 0, cid, salt))
        .to.be.revertedWithCustomError(registry, "CommitmentNotFound");
      // ... et l'engagement recopié sert finalement à Alice.
      await registry.connect(alice).submitReport("Dossier", PRODUCT, 0, cid, salt);
      expect((await registry.getReport(1)).data.reporter).to.equal(alice.address);
    });

    it("copier un dépôt vu dans la mempool échoue : l'engagement de Bob est trop récent", async function () {
      const { registry, alice, bob } = await loadFixture(deploy);
      const cid = fakeCid();
      const salt = hexlify(randomBytes(32));
      await registry.connect(alice).commitReport(await registry.computeCommitment(alice.address, cid, salt));
      await time.increase(COOLDOWN);
      // Le CID d'Alice devient visible au moment de son dépôt. Bob tente de la devancer.
      await registry.connect(bob).commitReport(await registry.computeCommitment(bob.address, cid, salt));
      await expect(registry.connect(bob).submitReport("Vol", PRODUCT, 0, cid, salt))
        .to.be.revertedWithCustomError(registry, "CommitmentTooRecent");
      await registry.connect(alice).submitReport("Dossier", PRODUCT, 0, cid, salt);
      expect((await registry.getReport(1)).data.reporter).to.equal(alice.address);
    });

    it("l'éditeur ne peut pas baisser sa prime juste avant la proposition", async function () {
      const { registry, certA, vendor, triaged, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Critical);
      await wait();
      await registry.connect(vendor).setBountyGrid([0, 0, 0, 1]);
      await expect(registry.connect(certA).proposeTransfer(tokenId, vendor.address, GRID[3], KEY))
        .to.be.revertedWithCustomError(registry, "BountyTooLow").withArgs(1n, GRID[3]);
    });

    it("ni la baisser entre la proposition et l'acceptation : elle est figée dans l'offre", async function () {
      const { registry, certA, vendor, triaged, wait } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.Critical);
      await wait();
      await registry.connect(certA).proposeTransfer(tokenId, vendor.address, GRID[3], KEY);
      await registry.connect(vendor).setBountyGrid([0, 0, 0, 0]);
      const offerId = await registry.offerCount();
      await expect(registry.connect(vendor).acceptOffer(offerId, "0x", { value: 0n }))
        .to.be.revertedWithCustomError(registry, "WrongBounty").withArgs(GRID[3], 0n);
    });
  });

  describe("Contournement des règles par les fonctions ERC-721 standard", function () {
    it("bloque transferFrom et les deux versions de safeTransferFrom", async function () {
      const { registry, alice, certA, submit } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      const from = registry.connect(alice);
      await expect(from.transferFrom(alice.address, certA.address, tokenId))
        .to.be.revertedWithCustomError(registry, "DirectTransferDisabled");
      await expect(from["safeTransferFrom(address,address,uint256)"](alice.address, certA.address, tokenId))
        .to.be.revertedWithCustomError(registry, "DirectTransferDisabled");
      await expect(from["safeTransferFrom(address,address,uint256,bytes)"](alice.address, certA.address, tokenId, "0x"))
        .to.be.revertedWithCustomError(registry, "DirectTransferDisabled");
    });

    it("bloque les délégations approve et setApprovalForAll", async function () {
      const { registry, alice, bob, submit } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await expect(registry.connect(alice).approve(bob.address, tokenId))
        .to.be.revertedWithCustomError(registry, "DirectTransferDisabled");
      await expect(registry.connect(alice).setApprovalForAll(bob.address, true))
        .to.be.revertedWithCustomError(registry, "DirectTransferDisabled");
    });
  });

  describe("Abus de pouvoir et blocage", function () {
    it("l'administrateur ne peut ni déplacer, ni trier, ni clore un rapport", async function () {
      const { registry, admin, alice, certA, submit } = await loadFixture(deploy);
      const tokenId = await submit(alice);
      await time.increase(LOCK);
      const byAdmin = registry.connect(admin);
      await expect(byAdmin.proposeTransfer(tokenId, certA.address, 0, KEY)).to.be.revertedWithCustomError(registry, "NotReportOwner");
      await expect(byAdmin.triage(tokenId, 0)).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
      await expect(byAdmin.closeAsFixed(tokenId, fakeCid())).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
      await expect(byAdmin.dismiss(tokenId)).to.be.revertedWithCustomError(registry, "NotReportOwner");
    });

    it("personne ne peut saturer les 4 places d'un CERT : il doit accepter chaque rapport", async function () {
      const { registry, bob, certA, submit } = await loadFixture(deploy);
      for (let i = 0; i < 4; i++) {
        const tokenId = await submit(bob);
        await time.increase(LOCK);
        await registry.connect(bob).proposeTransfer(tokenId, certA.address, 0, KEY);
        await time.increase(COOLDOWN);
      }
      expect(await registry.balanceOf(certA.address)).to.equal(0n);
    });

    it("un éditeur dont le rôle est retiré ne bloque pas le chercheur", async function () {
      const { registry, alice, certA, vendor, triaged, transfer } = await loadFixture(deploy);
      const tokenId = await triaged(certA, SEVERITY.High);
      await transfer(tokenId, certA, vendor);
      await registry.revokeRole(VENDOR_ROLE, vendor.address);
      await time.increase(90 * DAY);
      await registry.connect(alice).disclose(tokenId, fakeCid());
      expect(await registry.balanceOf(vendor.address)).to.equal(0n);
    });

    it("un envoi direct d'ETH au contrat est refusé : aucun fonds ne peut y rester coincé", async function () {
      const { registry, alice } = await loadFixture(deploy);
      await expect(alice.sendTransaction({ to: await registry.getAddress(), value: 1n })).to.revert(ethers);
    });
  });
});
