import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { concat, fromBase64, toBase64, utf8 } from "./bytes";

// IPFS est public : le rapport est chiffré dans le navigateur, avant tout envoi.
//
//   1. Le rapport est chiffré avec une clé AES-256 tirée au hasard (la « clé du dossier »).
//   2. Cette clé est elle-même chiffrée pour une personne précise, à partir de sa clé publique
//      X25519 publiée dans le contrat. C'est ce petit paquet de 80 octets qui voyage quand
//      le rapport change de mains : le document IPFS, lui, ne bouge pas.

export interface KeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface SealedDocument {
  algorithm: "AES-256-GCM";
  nonce: string;
  ciphertext: string;
}

const WRAPPED_KEY_LENGTH = 80;

/** Texte à signer avec le wallet pour retrouver sa clé de lecture. */
export function keyMessage(registry: string, chainId: number): string {
  return [
    "Embargo : ouvrir mes rapports chiffrés",
    "",
    "Cette signature recrée votre clé de lecture. Elle ne déplace aucun fonds.",
    "Ne la signez que dans l'application Embargo.",
    "",
    `Registre : ${registry}`,
    `Réseau : ${chainId}`,
  ].join("\n");
}

/**
 * Dérive la paire de clés de la signature du wallet. La signature étant déterministe, la même
 * clé est retrouvée à chaque session : rien de secret n'est stocké sur le disque.
 */
export function keyPairFromSignature(signature: Uint8Array): KeyPair {
  const privateKey = hkdf(sha256, signature, undefined, utf8.encode("embargo/reading-key/1"), 32);
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
}

export function newDocumentKey(): Uint8Array {
  return randomBytes(32);
}

export function sealDocument(content: string, documentKey: Uint8Array): SealedDocument {
  const nonce = randomBytes(12);
  const ciphertext = gcm(documentKey, nonce).encrypt(utf8.encode(content));
  return { algorithm: "AES-256-GCM", nonce: toBase64(nonce), ciphertext: toBase64(ciphertext) };
}

/** Lève une erreur si la clé est mauvaise ou si le contenu a été modifié. */
export function openDocument(sealed: SealedDocument, documentKey: Uint8Array): string {
  return utf8.decode(gcm(documentKey, fromBase64(sealed.nonce)).decrypt(fromBase64(sealed.ciphertext)));
}

function wrappingKey(shared: Uint8Array, ephemeral: Uint8Array, recipient: Uint8Array): Uint8Array {
  return hkdf(sha256, shared, concat(ephemeral, recipient), utf8.encode("embargo/key-wrap/1"), 32);
}

// La clé d'enveloppe ne sert qu'une fois (clé éphémère neuve à chaque appel) : un nonce fixe
// est donc sûr ici, et économise 12 octets de gas à chaque transmission.
const FIXED_NONCE = new Uint8Array(12);

/** Chiffre la clé du dossier pour un destinataire : clé éphémère (32) + clé chiffrée (48). */
export function wrapKey(documentKey: Uint8Array, recipientPublicKey: Uint8Array): Uint8Array {
  const ephemeralPrivate = x25519.utils.randomSecretKey();
  const ephemeralPublic = x25519.getPublicKey(ephemeralPrivate);
  const shared = x25519.getSharedSecret(ephemeralPrivate, recipientPublicKey);
  const key = wrappingKey(shared, ephemeralPublic, recipientPublicKey);
  return concat(ephemeralPublic, gcm(key, FIXED_NONCE).encrypt(documentKey));
}

export function unwrapKey(wrapped: Uint8Array, recipient: KeyPair): Uint8Array {
  if (wrapped.length !== WRAPPED_KEY_LENGTH) throw new Error("Clé de lecture de longueur inattendue.");
  const ephemeralPublic = wrapped.subarray(0, 32);
  const shared = x25519.getSharedSecret(recipient.privateKey, ephemeralPublic);
  const key = wrappingKey(shared, ephemeralPublic, recipient.publicKey);
  return gcm(key, FIXED_NONCE).decrypt(wrapped.subarray(32));
}
