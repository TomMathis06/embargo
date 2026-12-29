import { sha256 } from "@noble/hashes/sha2.js";
import { concat, utf8 } from "./bytes";

// Un bloc IPFS fait au plus 1 Mio. En restant sous cette taille, un dossier tient dans un seul
// bloc : son CID est alors simplement l'empreinte SHA-256 du fichier, que l'on sait recalculer.
// On n'a donc besoin de faire confiance ni au nœud qui stocke, ni à la passerelle qui sert.
export const MAX_DOCUMENT_BYTES = 1_048_576;

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

/** CID v1 d'un bloc unique : version 1, codec « raw » (0x55), empreinte SHA-256 (0x12, 32 octets). */
export function computeCid(content: string): string {
  const bytes = utf8.encode(content);
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    throw new Error("Le dossier dépasse 1 Mio. Réduisez la pièce jointe.");
  }
  return `b${base32(concat(Uint8Array.of(0x01, 0x55, 0x12, 0x20), sha256(bytes)))}`;
}

/** Ajoute et épingle un document, puis vérifie que le nœud a calculé le même CID que nous. */
export async function addToIpfs(content: string): Promise<string> {
  const expected = computeCid(content);
  const body = new FormData();
  body.append("file", new Blob([content], { type: "application/json" }));
  const query = "cid-version=1&raw-leaves=true&pin=true&chunker=size-1048576";
  let response: Response;
  try {
    response = await fetch(`/api/v0/add?${query}`, { method: "POST", body });
  } catch {
    throw new Error("Le nœud IPFS ne répond pas. Vérifiez qu'il est démarré.");
  }
  if (!response.ok) {
    throw new Error(`Le nœud IPFS a refusé le document (code ${response.status}). Vérifiez qu'il est démarré.`);
  }
  const { Hash: cid } = (await response.json()) as { Hash: string };
  if (cid !== expected) throw new Error("Le nœud IPFS a renvoyé un identifiant inattendu. Envoi interrompu.");
  return cid;
}

/** Lit un document et rejette tout contenu qui ne correspond pas à son CID. */
export async function readFromIpfs(cid: string): Promise<string> {
  const response = await fetch(`/ipfs/${cid}`).catch(() => undefined);
  if (response === undefined || !response.ok) {
    throw new Error("Document introuvable sur IPFS. Aucun nœud joignable ne semble l'héberger.");
  }
  const content = await response.text();
  if (computeCid(content) !== cid) {
    throw new Error("Le document reçu ne correspond pas à son empreinte : il a été modifié.");
  }
  return content;
}
