import { expect } from "chai";
import { hexlify, randomBytes } from "ethers";
import {
  COOLDOWN, DAY, deploy, ethers, fakeCid, loadFixture, LOCK, MINUTE, PRODUCT, SEVERITY, STATUS, time,
} from "./fixtures.js";

describe("2. Dépôt d'un rapport en deux temps", function () {
  async function committed() {
    const context = await deploy();
    const { registry, alice } = context;
    const cid = fakeCid();
    const salt = hexlify(randomBytes(32));
    const commitment = await registry.computeCommitment(alice.address, cid, salt);
    await registry.connect(alice).commitReport(commitment);
    const committedAt = await time.latest();
    return { ...context, cid, salt, commitment, committedAt };
  }

  it("enregistre l'engagement à la date du bloc", async function () {
    const { registry, commitment, committedAt } = await loadFixture(committed);
    expect(await registry.commitments(commitment)).to.equal(committedAt);
  });

  it("calcule la même empreinte que le front (abi.encode + keccak256)", async function () {
    const { alice, cid, salt, commitment } = await loadFixture(committed);
    const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "string", "bytes32"], [alice.address, cid, salt],
    );
    expect(ethers.keccak256(encoded)).to.equal(commitment);
  });

  it("refuse deux fois le même engagement", async function () {
    const { registry, alice, commitment } = await loadFixture(committed);
    await expect(registry.connect(alice).commitReport(commitment))
      .to.be.revertedWithCustomError(registry, "CommitmentAlreadyExists");
  });

  it("crée le token avec toutes ses données", async function () {
    const { registry, alice, cid, salt, commitment, committedAt } = await loadFixture(committed);
    await time.increase(MINUTE);
    await expect(registry.connect(alice).submitReport("Dossier Aurore", PRODUCT, SEVERITY.High, cid, salt))
      .to.emit(registry, "ReportSubmitted").withArgs(1n, alice.address, SEVERITY.High, cid);

    const now = await time.latest();
    const report = await registry.getReport(1);
    expect(report.owner).to.equal(alice.address);
    expect(report.value).to.equal(6n);
    expect(report.activeOfferId).to.equal(0n);
    expect(report.data.name).to.equal("Dossier Aurore");
    expect(report.data.product).to.equal(PRODUCT);
    expect(report.data.hash).to.equal(cid);
    expect(report.data.reporter).to.equal(alice.address);
    expect(report.data.status).to.equal(BigInt(STATUS.Submitted));
    expect(report.data.createdAt).to.equal(now);
    expect(report.data.lastTransferAt).to.equal(now);
    expect(report.data.committedAt).to.equal(committedAt);
    expect(report.data.lockedUntil).to.equal(now + LOCK);
    expect(report.data.embargoUntil).to.equal(now + 90 * DAY);
    expect(report.data.previousOwners.length).to.equal(0);
    expect(await registry.commitments(commitment)).to.equal(0n);
  });

  it("refuse un dépôt sans engagement préalable", async function () {
    const { registry, bob } = await loadFixture(deploy);
    await expect(registry.connect(bob).submitReport("Dossier", PRODUCT, 0, fakeCid(), hexlify(randomBytes(32))))
      .to.be.revertedWithCustomError(registry, "CommitmentNotFound");
  });

  it("refuse un dépôt une seconde trop tôt, l'accepte à la minute pile", async function () {
    const { registry, alice, cid, salt, committedAt } = await loadFixture(committed);
    await time.setNextBlockTimestamp(committedAt + MINUTE - 1);
    await expect(registry.connect(alice).submitReport("Dossier", PRODUCT, 0, cid, salt))
      .to.be.revertedWithCustomError(registry, "CommitmentTooRecent").withArgs(committedAt + MINUTE);
    await time.setNextBlockTimestamp(committedAt + MINUTE);
    await registry.connect(alice).submitReport("Dossier", PRODUCT, 0, cid, salt);
  });

  it("accepte un engagement de 7 jours pile, le refuse une seconde plus tard", async function () {
    const { registry, alice, cid, salt, committedAt } = await loadFixture(committed);
    await time.setNextBlockTimestamp(committedAt + 7 * DAY + 1);
    await expect(registry.connect(alice).submitReport("Dossier", PRODUCT, 0, cid, salt))
      .to.be.revertedWithCustomError(registry, "CommitmentExpired").withArgs(committedAt + 7 * DAY);

    const { registry: other, alice: reporter, cid: cid2, salt: salt2, committedAt: at2 } = await loadFixture(committed);
    await time.setNextBlockTimestamp(at2 + 7 * DAY);
    await other.connect(reporter).submitReport("Dossier", PRODUCT, 0, cid2, salt2);
  });

  it("refuse un document déjà déposé, même par quelqu'un d'autre", async function () {
    const { registry, alice, bob, submit } = await loadFixture(deploy);
    const cid = fakeCid();
    await submit(alice, { cid });
    const salt = hexlify(randomBytes(32));
    await registry.connect(bob).commitReport(await registry.computeCommitment(bob.address, cid, salt));
    await time.increase(COOLDOWN);
    await expect(registry.connect(bob).submitReport("Copie", PRODUCT, 0, cid, salt))
      .to.be.revertedWithCustomError(registry, "DuplicateDocument");
  });

  it("refuse un nom ou un produit vide ou trop long", async function () {
    const { registry, alice, cid, salt } = await loadFixture(committed);
    await time.increase(MINUTE);
    for (const [name, product] of [["", PRODUCT], ["x".repeat(65), PRODUCT], ["Dossier", ""], ["Dossier", "x".repeat(65)]]) {
      await expect(registry.connect(alice).submitReport(name, product, 0, cid, salt))
        .to.be.revertedWithCustomError(registry, "InvalidText");
    }
  });

  it("refuse un CID dont la longueur est impossible", async function () {
    const { registry, alice, submit } = await loadFixture(deploy);
    for (const cid of ["trop-court", "x".repeat(101)]) {
      await expect(submit(alice, { cid })).to.be.revertedWithCustomError(registry, "InvalidCid");
    }
  });

  it("refuse un niveau qui n'existe pas", async function () {
    const { registry, alice, cid, salt } = await loadFixture(committed);
    await time.increase(MINUTE);
    await expect(registry.connect(alice).submitReport("Dossier", PRODUCT, 4, cid, salt)).to.revert(ethers);
  });
});
