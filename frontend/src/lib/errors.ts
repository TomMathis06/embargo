import { registryInterface } from "./chain";
import { formatDate, formatEth } from "./format";
import { isUnauthorized } from "./wallet";

const date = (value: unknown) => formatDate(Number(value));

/** Ce qui s'est passé et quoi faire, pour chaque refus possible du contrat. */
const messages: Record<string, (args: readonly unknown[]) => string> = {
  CooldownActive: ([at]) => `Une transaction toutes les 5 minutes. Réessayez après ${date(at)}.`,
  ReportLocked: ([id, at]) => `Le rapport n° ${id} est verrouillé après son acquisition, jusqu'à ${date(at)}.`,
  OpenReportLimitReached: () => "Les 4 places sont occupées. Clôturez ou transmettez un rapport pour en libérer une.",
  CommitmentTooRecent: ([at]) => `L'engagement est trop récent. Le dépôt sera possible après ${date(at)}.`,
  CommitmentExpired: () => "L'engagement a plus de 7 jours. Recommencez le dépôt.",
  CommitmentNotFound: () => "Aucun engagement ne correspond à ce dossier. Recommencez le dépôt.",
  CommitmentAlreadyExists: () => "Cet engagement est déjà enregistré.",
  DuplicateDocument: () => "Ce document a déjà été déposé.",
  RecipientNotVerified: () => "Le destinataire n'est pas une organisation vérifiée.",
  OnlyCertCanTransmitToVendor: () => "Seul un CERT peut transmettre un rapport à un éditeur.",
  NotTriaged: ([id]) => `Le rapport n° ${id} doit d'abord être trié par un CERT.`,
  AlreadyTriaged: () => "Ce rapport est déjà trié.",
  DismissalNotAllowed: () => "Vous ne pouvez plus écarter ce rapport.",
  SwapReservedToCerts: () => "Seuls les CERT peuvent échanger des rapports entre eux.",
  SeverityGapTooWide: () => "L'échange n'est possible qu'entre rapports du même niveau ou de niveaux voisins.",
  OfferPending: () => "Une offre est déjà en cours sur ce rapport. Annulez-la d'abord.",
  OfferNotFound: () => "Cette offre n'existe plus.",
  MissingEncryptionKey: () => "Le destinataire n'a pas encore activé la lecture des rapports chiffrés.",
  BountyTooLow: ([offered]) => `L'éditeur ne propose plus que ${formatEth(offered as bigint)}.`,
  WrongBounty: ([expected]) => `La prime attendue est de ${formatEth(expected as bigint)}.`,
  CriticalCannotBeChained: () => "Un rapport critique est déjà au niveau le plus élevé.",
  WrongChainLength: ([expected]) => `Il faut exactement ${expected} rapports de ce niveau.`,
  ChainMismatch: ([id]) => `Le rapport n° ${id} diffère par son niveau, son produit ou son chercheur.`,
  EmbargoNotOver: ([at]) => `L'embargo court jusqu'à ${date(at)}.`,
  NothingToWithdraw: () => "Aucune prime à retirer.",
  RoleConflict: () => "Une organisation ne peut pas être à la fois CERT et éditeur.",
  InvalidText: () => "Un texte est vide ou dépasse 64 octets. Une lettre accentuée compte double.",
  AccessControlUnauthorizedAccount: () => "Votre compte n'a pas le rôle nécessaire pour cette action.",
  NotReportOwner: ([id]) => `Vous ne détenez pas le rapport n° ${id}.`,
};

function findRevertData(error: unknown, depth = 0): string | undefined {
  if (typeof error !== "object" || error === null || depth > 5) return undefined;
  const { data } = error as { data?: unknown };
  if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) return data;
  for (const value of Object.values(error)) {
    const found = findRevertData(value, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function explain(error: unknown): string {
  const data = findRevertData(error);
  if (data !== undefined) {
    const parsed = registryInterface.parseError(data);
    if (parsed !== null) {
      return messages[parsed.name]?.([...parsed.args]) ?? `Le contrat a refusé l'action (${parsed.name}).`;
    }
  }
  if (isUnauthorized(error)) return "MetaMask n'autorise pas ce compte sur ce réseau. Déconnectez le site dans MetaMask, puis reconnectez votre wallet.";
  const { code, message, shortMessage } = (error ?? {}) as { code?: string | number; message?: string; shortMessage?: string };
  if (code === "ACTION_REJECTED" || code === 4001) return "Vous avez refusé la demande dans le wallet.";
  if (code === "INSUFFICIENT_FUNDS") return "Le solde du compte ne couvre pas la prime et les frais.";
  if (code === "NETWORK_ERROR" || code === "ECONNREFUSED") return "La blockchain ne répond pas. Vérifiez qu'elle est démarrée.";
  return shortMessage ?? message ?? "Erreur inconnue.";
}
