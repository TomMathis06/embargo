import { describe, expect, it } from "vitest";
import { fromBase64, toBase64, utf8 } from "./bytes";
import { keyPairFromSignature, newDocumentKey, openDocument, sealDocument, unwrapKey, wrapKey } from "./crypto";
import { documentKeyOf, openDossier, parseDossier, sealDossier } from "./dossier";
import { computeCid, MAX_DOCUMENT_BYTES } from "./ipfs";

const alice = keyPairFromSignature(utf8.encode("signature d'Alice"));
const cert = keyPairFromSignature(utf8.encode("signature du CERT"));
const metadata = { name: "Dossier Aurore", type: "Élevée", product: "VPN fictif", summary: "Résumé public" };
const content = { weakness: "CWE-89", details: "Détails confidentiels", steps: "1. Ouvrir…" };

describe("clés de lecture", () => {
  it("la même signature redonne la même clé, une autre signature une autre clé", () => {
    expect(keyPairFromSignature(utf8.encode("signature d'Alice"))).toEqual(alice);
    expect(cert.publicKey).not.toEqual(alice.publicKey);
    expect(alice.publicKey.length).toBe(32);
  });

  it("la clé enveloppée fait 80 octets, comme l'exige le contrat, et change à chaque envoi", () => {
    const key = newDocumentKey();
    const first = wrapKey(key, cert.publicKey);
    expect(first.length).toBe(80);
    expect(wrapKey(key, cert.publicKey)).not.toEqual(first);
    expect(unwrapKey(first, cert)).toEqual(key);
  });

  it("seul le destinataire peut ouvrir la clé", () => {
    const wrapped = wrapKey(newDocumentKey(), cert.publicKey);
    expect(() => unwrapKey(wrapped, alice)).toThrow();
    expect(() => unwrapKey(wrapped.subarray(0, 79), cert)).toThrow();
  });
});

describe("chiffrement du document", () => {
  it("détecte une modification du contenu", () => {
    const key = newDocumentKey();
    const sealed = sealDocument("secret", key);
    expect(openDocument(sealed, key)).toBe("secret");
    const bytes = fromBase64(sealed.ciphertext);
    bytes[0] ^= 1;
    expect(() => openDocument({ ...sealed, ciphertext: toBase64(bytes) }, key)).toThrow();
  });

  it("suit un rapport du chercheur au CERT sans modifier le fichier IPFS", () => {
    const file = sealDossier(metadata, content, alice.publicKey);
    expect(file).not.toContain("confidentiels");
    expect(file).toContain("Résumé public");

    const dossier = parseDossier(file);
    const key = documentKeyOf(dossier, alice);
    const shared = wrapKey(key, cert.publicKey);
    expect(openDossier(dossier, documentKeyOf(dossier, cert, shared))).toEqual(content);
    expect(() => documentKeyOf(dossier, cert)).toThrow(/chiffré pour quelqu'un d'autre/);
  });

  it("refuse un fichier qui n'est pas un dossier", () => {
    expect(() => parseDossier("pas du JSON")).toThrow(/n'est pas un dossier/);
    expect(() => parseDossier('{"format":"autre"}')).toThrow(/n'est pas un dossier/);
    expect(() => parseDossier("null")).toThrow(/n'est pas un dossier/);
  });
});

describe("CID calculé localement", () => {
  // Valeurs de référence obtenues avec la bibliothèque officielle ipfs-unixfs-importer.
  it("correspond à celui d'IPFS", () => {
    expect(computeCid("hello world")).toBe("bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e");
    expect(computeCid("Élevée")).toBe("bafkreiajpq33fxl24udbfufjp7fu55clvzyv5msgqrabzreyjtl7u74tqi");
    expect(computeCid("a".repeat(MAX_DOCUMENT_BYTES))).toBe("bafkreie3ygzkfcfsnl3sk6rwe55ohalkpvhrn2e4dz7hpuffysf22yvtma");
  });

  it("refuse un document de plus de 1 Mio", () => {
    expect(() => computeCid("a".repeat(MAX_DOCUMENT_BYTES + 1))).toThrow(/1 Mio/);
  });
});
