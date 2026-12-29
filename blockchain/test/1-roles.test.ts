import { expect } from "chai";
import { id, ZeroHash } from "ethers";
import { CERT_ROLE, deploy, GRID, loadFixture, SEVERITY, VENDOR_ROLE } from "./fixtures.js";

describe("1. Rôles et annuaire", function () {
  it("n'accorde à l'administrateur que le rôle d'administration", async function () {
    const { registry, admin } = await loadFixture(deploy);
    expect(await registry.hasRole(ZeroHash, admin.address)).to.equal(true);
    expect(await registry.hasRole(CERT_ROLE, admin.address)).to.equal(false);
    expect(await registry.hasRole(VENDOR_ROLE, admin.address)).to.equal(false);
  });

  it("enregistre une organisation et l'expose dans l'annuaire", async function () {
    const { registry, stranger, certA, vendor } = await loadFixture(deploy);
    await expect(registry.registerOrganization(stranger.address, CERT_ROLE, "CERT Charlie"))
      .to.emit(registry, "OrganizationRegistered")
      .withArgs(stranger.address, CERT_ROLE, "CERT Charlie");

    const list = await registry.getOrganizations();
    expect(list.length).to.equal(5);
    expect(list[0].account).to.equal(certA.address);
    expect(list[0].isCert).to.equal(true);
    expect(list[0].isVendor).to.equal(false);
    expect(list[2].account).to.equal(vendor.address);
    expect(list[2].isVendor).to.equal(true);
    expect([...list[2].bountyGrid]).to.deep.equal(GRID);
    expect(list[2].encryptionKey).to.equal(id(vendor.address));
  });

  it("ne crée pas de doublon quand une organisation est renommée", async function () {
    const { registry, certA } = await loadFixture(deploy);
    await registry.registerOrganization(certA.address, CERT_ROLE, "CERT Alpha 2");
    const list = await registry.getOrganizations();
    expect(list.length).to.equal(4);
    expect(list[0].name).to.equal("CERT Alpha 2");
  });

  it("refuse l'enregistrement par une adresse qui n'est pas administratrice", async function () {
    const { registry, stranger } = await loadFixture(deploy);
    await expect(registry.connect(stranger).registerOrganization(stranger.address, CERT_ROLE, "Pirate"))
      .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount")
      .withArgs(stranger.address, ZeroHash);
  });

  it("refuse un rôle inconnu, y compris celui d'administrateur", async function () {
    const { registry, stranger } = await loadFixture(deploy);
    await expect(registry.registerOrganization(stranger.address, ZeroHash, "Admin bis"))
      .to.be.revertedWithCustomError(registry, "InvalidRole");
  });

  it("refuse un nom vide ou trop long", async function () {
    const { registry, stranger } = await loadFixture(deploy);
    await expect(registry.registerOrganization(stranger.address, CERT_ROLE, ""))
      .to.be.revertedWithCustomError(registry, "InvalidText");
    await expect(registry.registerOrganization(stranger.address, CERT_ROLE, "x".repeat(65)))
      .to.be.revertedWithCustomError(registry, "InvalidText");
  });

  it("interdit de cumuler CERT et éditeur, même en passant par grantRole", async function () {
    const { registry, certA, vendor } = await loadFixture(deploy);
    await expect(registry.registerOrganization(certA.address, VENDOR_ROLE, "Juge et partie"))
      .to.be.revertedWithCustomError(registry, "RoleConflict").withArgs(certA.address);
    await expect(registry.grantRole(CERT_ROLE, vendor.address))
      .to.be.revertedWithCustomError(registry, "RoleConflict").withArgs(vendor.address);
  });

  it("publie une clé de chiffrement et refuse une clé nulle", async function () {
    const { registry, stranger } = await loadFixture(deploy);
    const key = id("clé");
    await expect(registry.connect(stranger).publishEncryptionKey(key))
      .to.emit(registry, "EncryptionKeyPublished").withArgs(stranger.address, key);
    expect(await registry.encryptionKeyOf(stranger.address)).to.equal(key);
    await expect(registry.connect(stranger).publishEncryptionKey(ZeroHash))
      .to.be.revertedWithCustomError(registry, "InvalidEncryptionKey");
  });

  it("réserve la grille de primes aux éditeurs", async function () {
    const { registry, certA, vendor } = await loadFixture(deploy);
    await expect(registry.connect(vendor).setBountyGrid([1, 2, 3, 4])).to.emit(registry, "BountyGridUpdated");
    await expect(registry.connect(certA).setBountyGrid([1, 2, 3, 4]))
      .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount")
      .withArgs(certA.address, VENDOR_ROLE);
  });

  it("annonce les interfaces ERC-165, ERC-721 et AccessControl", async function () {
    const { registry } = await loadFixture(deploy);
    expect(await registry.supportsInterface("0x01ffc9a7")).to.equal(true);
    expect(await registry.supportsInterface("0x80ac58cd")).to.equal(true);
    expect(await registry.supportsInterface("0x7965db0b")).to.equal(true);
    expect(await registry.supportsInterface("0xffffffff")).to.equal(false);
  });

  it("donne à chaque niveau une valeur que la conversion conserve", async function () {
    const { registry } = await loadFixture(deploy);
    for (const level of [SEVERITY.Low, SEVERITY.Medium, SEVERITY.High]) {
      const total = (await registry.severityValue(level)) * (await registry.chainLength(level));
      expect(total).to.equal(await registry.severityValue(level + 1));
    }
  });
});
