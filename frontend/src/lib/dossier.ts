import { fromBase64, toBase64 } from "./bytes";
import { type KeyPair, newDocumentKey, openDocument, type SealedDocument, sealDocument, unwrapKey, wrapKey } from "./crypto";

/** Partie confidentielle du rapport. */
export interface ReportContent {
  weakness: string; // type de faiblesse, par exemple « CWE-89 »
  details: string;
  steps: string;
  attachment?: { name: string; type: string; data: string }; // data en base64
}

/** Fichier déposé sur IPFS : métadonnées publiques en clair, rapport chiffré. */
export interface Dossier {
  format: "embargo/1";
  metadata: { name: string; type: string; product: string; summary: string };
  document: SealedDocument;
  /** Clé du dossier, chiffrée pour son auteur : il peut toujours relire son propre rapport. */
  authorKey: string;
}

/** Avis publié à la clôture, entièrement public. */
export interface Advisory {
  format: "embargo-advisory/1";
  name: string;
  product: string;
  title: string;
  body: string;
}

export function sealDossier(metadata: Dossier["metadata"], content: ReportContent, authorPublicKey: Uint8Array): string {
  const documentKey = newDocumentKey();
  const dossier: Dossier = {
    format: "embargo/1",
    metadata,
    document: sealDocument(JSON.stringify(content), documentKey),
    authorKey: toBase64(wrapKey(documentKey, authorPublicKey)),
  };
  return JSON.stringify(dossier);
}

export function parseDossier(text: string): Dossier {
  let dossier: Dossier;
  try {
    dossier = JSON.parse(text) as Dossier;
  } catch {
    throw new Error("Ce document IPFS n'est pas un dossier Embargo.");
  }
  if (dossier?.format !== "embargo/1") throw new Error("Ce document IPFS n'est pas un dossier Embargo.");
  return dossier;
}

/** Retrouve la clé du dossier, reçue avec une transmission ou, à défaut, laissée par l'auteur. */
export function documentKeyOf(dossier: Dossier, reader: KeyPair, sharedKey?: Uint8Array): Uint8Array {
  try {
    return unwrapKey(sharedKey ?? fromBase64(dossier.authorKey), reader);
  } catch {
    throw new Error("Votre clé n'ouvre pas ce rapport : il est chiffré pour quelqu'un d'autre.");
  }
}

export function openDossier(dossier: Dossier, documentKey: Uint8Array): ReportContent {
  return JSON.parse(openDocument(dossier.document, documentKey)) as ReportContent;
}
