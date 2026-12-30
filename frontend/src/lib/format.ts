import { formatEther, toUtf8Bytes } from "ethers";

const dateFormat = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fullDateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "medium" });

export const formatDate = (timestamp: number): string => dateFormat.format(timestamp * 1000);
export const formatFullDate = (timestamp: number): string => fullDateFormat.format(timestamp * 1000);
/** Le contrat compte en octets, pas en caractères : une lettre accentuée en prend deux. */
export function requireText(label: string, text: string, maxBytes: number): string {
  const trimmed = text.trim();
  if (trimmed === "") throw new Error(`${label} : ce champ est vide.`);
  const size = toUtf8Bytes(trimmed).length;
  if (size > maxBytes) {
    throw new Error(`${label} : texte trop long (${size} octets sur ${maxBytes}). Une lettre accentuée compte double.`);
  }
  return trimmed;
}

export const shortAddress = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
export const same = (a?: string | null, b?: string | null): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Montant en ETH, écrit à la française : « 0,2 ETH ». */
export const formatEth = (wei: bigint): string => `${formatEther(wei).replace(/\.0$/, "").replace(".", ",")} ETH`;

/** Durée restante : « 7:42 », « 3 h 05 », « 82 jours ». */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  if (s < 172_800) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  return `${Math.floor(s / 86_400)} jours`;
}
