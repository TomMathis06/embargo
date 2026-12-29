import { expect } from "chai";
import { DAY, deploy, fakeCid, loadFixture, PRODUCT, SEVERITY, time } from "./fixtures.js";

function decode(uri: string) {
  const prefix = "data:application/json;base64,";
  expect(uri.startsWith(prefix)).to.equal(true);
  return JSON.parse(Buffer.from(uri.slice(prefix.length), "base64").toString("utf8"));
}

describe("7. Métadonnées au format imposé", function () {
  it("contient tous les champs exigés, avec les bons types", async function () {
    const { registry, alice, certA, vendor, triaged, transfer } = await loadFixture(deploy);
    const tokenId = await triaged(certA, SEVERITY.High);
    await transfer(tokenId, certA, vendor);

    const json = decode(await registry.tokenURI(tokenId));
    const { data } = await registry.getReport(tokenId);
    expect(Object.keys(json).slice(0, 7)).to.deep.equal([
      "name", "type", "value", "hash", "previousOwners", "createdAt", "lastTransferAt",
    ]);
    expect(json.name).to.equal("Dossier Aurore");
    expect(json.type).to.equal("Élevée");
    expect(json.value).to.equal(6);
    expect(json.hash).to.equal(data.hash);
    expect(json.previousOwners).to.deep.equal([alice.address, certA.address]);
    expect(json.createdAt).to.equal(Number(data.createdAt));
    expect(json.lastTransferAt).to.equal(Number(data.lastTransferAt));
    expect(json.product).to.equal(PRODUCT);
    expect(json.reporter).to.equal(alice.address);
    expect(json.status).to.equal("Trié");
  });

  it("nomme correctement chaque niveau", async function () {
    const { registry, alice, submit } = await loadFixture(deploy);
    const labels = ["Faible", "Moyenne", "Élevée", "Critique"];
    for (let level = 0; level < labels.length; level++) {
      const tokenId = await submit(alice, { severity: level });
      const json = JSON.parse(await registry.metadataJSON(tokenId));
      expect(json.type).to.equal(labels[level]);
      expect(json.status).to.equal("Soumis");
      expect(json.previousOwners).to.deep.equal([]);
    }
  });

  it("reste lisible après la clôture, dans chaque état final", async function () {
    const { registry, alice, certA, certB, vendor, submit, triaged, transfer, wait } = await loadFixture(deploy);
    const status = async (tokenId: bigint) => JSON.parse(await registry.metadataJSON(tokenId)).status;

    const dismissed = await submit(alice);
    await registry.connect(alice).dismiss(dismissed);
    expect(await status(dismissed)).to.equal("Écarté");

    const a = await triaged(certA, SEVERITY.High);
    const b = await triaged(certA, SEVERITY.High);
    await wait();
    await registry.connect(certA).chainReports([a, b], "Chaîne", fakeCid());
    expect(await status(a)).to.equal("Fusionné");

    const merged = await registry.reportCount();
    await transfer(merged, certA, vendor);
    await wait();
    const advisory = fakeCid();
    await registry.connect(vendor).closeAsFixed(merged, advisory);
    expect(await status(merged)).to.equal("Corrigé");
    expect(JSON.parse(await registry.metadataJSON(merged)).advisoryHash).to.equal(advisory);

    const open = await triaged(certB, SEVERITY.Low);
    await time.increase(90 * DAY);
    await registry.connect(alice).disclose(open, fakeCid());
    expect(await status(open)).to.equal("Divulgué");
  });

  it("échappe les guillemets : un nom piégé ne casse pas le JSON", async function () {
    const { registry, alice, submit } = await loadFixture(deploy);
    const name = 'x","type":"Critique","z":"\\';
    const tokenId = await submit(alice, { name });
    const json = decode(await registry.tokenURI(tokenId));
    expect(json.name).to.equal(name);
    expect(json.type).to.equal("Faible");
  });

  it("refuse un identifiant inconnu, et tokenURI refuse un token brûlé", async function () {
    const { registry, alice, submit } = await loadFixture(deploy);
    for (const unknown of [0, 1]) {
      await expect(registry.metadataJSON(unknown)).to.be.revertedWithCustomError(registry, "UnknownReport");
      await expect(registry.getReport(unknown)).to.be.revertedWithCustomError(registry, "UnknownReport");
    }
    const tokenId = await submit(alice);
    await registry.connect(alice).dismiss(tokenId);
    await expect(registry.tokenURI(tokenId)).to.be.revertedWithCustomError(registry, "ERC721NonexistentToken");
  });
});
