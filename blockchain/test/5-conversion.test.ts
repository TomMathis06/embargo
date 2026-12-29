import { expect } from "chai";
import { COOLDOWN, deploy, fakeCid, KEY, loadFixture, PRODUCT, SEVERITY, STATUS, time } from "./fixtures.js";

describe("5. Conversion : failles enchaînées", function () {
  const cases = [
    { from: SEVERITY.Low, to: SEVERITY.Medium, count: 3, label: "3 faibles en 1 moyenne" },
    { from: SEVERITY.Medium, to: SEVERITY.High, count: 2, label: "2 moyennes en 1 élevée" },
    { from: SEVERITY.High, to: SEVERITY.Critical, count: 2, label: "2 élevées en 1 critique" },
  ];

  for (const { from, to, count, label } of cases) {
    it(`convertit ${label} sans créer de valeur`, async function () {
      const { registry, alice, certA, triaged, wait } = await loadFixture(deploy);
      const parts: bigint[] = [];
      let value = 0n;
      for (let i = 0; i < count; i++) {
        const tokenId = await triaged(certA, from);
        parts.push(tokenId);
        value += (await registry.getReport(tokenId)).value;
      }
      const first = await registry.getReport(parts[0]);
      await wait();

      const cid = fakeCid();
      await expect(registry.connect(certA).chainReports(parts, "Chaîne Boréale", cid))
        .to.emit(registry, "ReportsChained").withArgs(BigInt(count + 1), parts, to);

      const merged = await registry.getReport(count + 1);
      expect(merged.owner).to.equal(certA.address);
      expect(merged.value).to.equal(value);
      expect(merged.data.severity).to.equal(BigInt(to));
      expect(merged.data.status).to.equal(BigInt(STATUS.Triaged));
      expect(merged.data.reporter).to.equal(alice.address);
      expect(merged.data.product).to.equal(PRODUCT);
      expect(merged.data.hash).to.equal(cid);
      expect([...merged.data.parents]).to.deep.equal(parts);
      // Les dates les plus anciennes sont conservées.
      expect(merged.data.committedAt).to.equal(first.data.committedAt);
      expect(merged.data.embargoUntil).to.equal(first.data.embargoUntil);

      expect(await registry.balanceOf(certA.address)).to.equal(1n);
      for (const tokenId of parts) {
        const part = await registry.getReport(tokenId);
        expect(part.data.status).to.equal(BigInt(STATUS.Merged));
        await expect(registry.ownerOf(tokenId))
          .to.be.revertedWithCustomError(registry, "ERC721NonexistentToken").withArgs(tokenId);
      }
    });
  }

  it("garde l'antériorité la plus ancienne quel que soit l'ordre des rapports", async function () {
    const { registry, certA, triaged, wait } = await loadFixture(deploy);
    const a = await triaged(certA, SEVERITY.Medium);
    const b = await triaged(certA, SEVERITY.Medium);
    const oldest = (await registry.getReport(a)).data;
    await wait();
    await registry.connect(certA).chainReports([b, a], "Chaîne", fakeCid());
    const merged = (await registry.getReport(3)).data;
    expect(merged.committedAt).to.equal(oldest.committedAt);
    expect(merged.embargoUntil).to.equal(oldest.embargoUntil);
  });

  it("fonctionne même quand le CERT a déjà 4 rapports", async function () {
    const { registry, certA, triaged, wait } = await loadFixture(deploy);
    const ids: bigint[] = [];
    for (let i = 0; i < 4; i++) ids.push(await triaged(certA, SEVERITY.Low));
    await wait();
    await registry.connect(certA).chainReports(ids.slice(0, 3), "Chaîne", fakeCid());
    expect(await registry.balanceOf(certA.address)).to.equal(2n);
  });

  it("refuse de dépasser le niveau critique", async function () {
    const { registry, certA, triaged, wait } = await loadFixture(deploy);
    const a = await triaged(certA, SEVERITY.Critical);
    const b = await triaged(certA, SEVERITY.Critical);
    await wait();
    await expect(registry.connect(certA).chainReports([a, b], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "CriticalCannotBeChained");
  });

  it("exige le bon nombre de rapports", async function () {
    const { registry, certA, triaged, wait } = await loadFixture(deploy);
    const a = await triaged(certA, SEVERITY.Low);
    const b = await triaged(certA, SEVERITY.Low);
    await wait();
    await expect(registry.connect(certA).chainReports([a, b], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "WrongChainLength").withArgs(3n, 2n);
    await expect(registry.connect(certA).chainReports([], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "WrongChainLength").withArgs(2n, 0n);
  });

  it("refuse de compter deux fois le même rapport", async function () {
    const { registry, certA, triaged, wait } = await loadFixture(deploy);
    const a = await triaged(certA, SEVERITY.Medium);
    await wait();
    await expect(registry.connect(certA).chainReports([a, a], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "NotReportOwner").withArgs(a);
    expect(await registry.ownerOf(a)).to.equal(certA.address);
  });

  it("refuse de mélanger niveaux, produits ou chercheurs", async function () {
    const { registry, bob, certA, triaged, wait } = await loadFixture(deploy);
    const base = await triaged(certA, SEVERITY.Medium);
    const otherLevel = await triaged(certA, SEVERITY.High);
    const otherProduct = await triaged(certA, SEVERITY.Medium, { product: "Autre produit" });
    const otherReporter = await triaged(certA, SEVERITY.Medium, { reporter: bob });
    await wait();
    for (const other of [otherLevel, otherProduct, otherReporter]) {
      await expect(registry.connect(certA).chainReports([base, other], "Chaîne", fakeCid()))
        .to.be.revertedWithCustomError(registry, "ChainMismatch").withArgs(other);
    }
  });

  it("refuse un rapport non trié, verrouillé ou déjà proposé", async function () {
    const { registry, alice, certA, certB, submit, transfer, triaged, wait } = await loadFixture(deploy);
    const a = await triaged(certA, SEVERITY.Medium);
    const raw = await submit(alice, { severity: SEVERITY.Medium });
    await transfer(raw, alice, certA);
    await wait();
    await expect(registry.connect(certA).chainReports([a, raw], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "NotTriaged").withArgs(raw);

    const locked = await triaged(certA, SEVERITY.Medium);
    await registry.connect(certA).triage(raw, SEVERITY.Medium);
    // Le cooldown (5 min) est passé, mais pas le verrou (10 min).
    await time.increase(COOLDOWN);
    await expect(registry.connect(certA).chainReports([a, locked], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "ReportLocked");

    await registry.connect(certA).proposeTransfer(a, certB.address, 0, KEY);
    await wait();
    await expect(registry.connect(certA).chainReports([a, raw], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "OfferPending");
  });

  it("est réservée aux CERT et exige un nom et un document neufs", async function () {
    const { registry, stranger, certA, triaged, wait } = await loadFixture(deploy);
    const a = await triaged(certA, SEVERITY.Medium);
    const b = await triaged(certA, SEVERITY.Medium);
    await wait();
    await expect(registry.connect(stranger).chainReports([a, b], "Chaîne", fakeCid()))
      .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
    await expect(registry.connect(certA).chainReports([a, b], "", fakeCid()))
      .to.be.revertedWithCustomError(registry, "InvalidText");
    const reused = (await registry.getReport(a)).data.hash;
    await expect(registry.connect(certA).chainReports([a, b], "Chaîne", reused))
      .to.be.revertedWithCustomError(registry, "DuplicateDocument");
  });
});
