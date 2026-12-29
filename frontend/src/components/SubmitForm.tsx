import { hexlify, randomBytes } from "ethers";
import { type FormEvent, useEffect, useState } from "react";
import { MAX_COMMIT_AGE, MAX_TEXT_BYTES, MIN_COMMIT_AGE, SEVERITIES } from "../lib/chain";
import { toBase64 } from "../lib/bytes";
import { type ReportContent, sealDossier } from "../lib/dossier";
import { requireText } from "../lib/format";
import { addToIpfs, computeCid } from "../lib/ipfs";
import { useEmbargo } from "../state";
import { Field, Wait } from "./ui";

/** Deux encodages base64 successifs multiplient la taille par 16/9 : au-delà, le dossier dépasserait 1 Mio. */
const MAX_ATTACHMENT_BYTES = 550_000;

async function readAttachment(file: FormDataEntryValue | null): Promise<ReportContent["attachment"]> {
  if (!(file instanceof File) || file.size === 0) return undefined;
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("La pièce jointe dépasse 550 Ko.");
  return { name: file.name, type: file.type, data: toBase64(new Uint8Array(await file.arrayBuffer())) };
}

/** Dépôt engagé mais pas encore révélé. Conservé dans le navigateur entre les deux étapes. */
interface Pending {
  name: string;
  product: string;
  severity: number;
  cid: string;
  salt: string;
  dossier: string;
}

function loadPending(key: string): Pending | null {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? null : (JSON.parse(stored) as Pending);
  } catch {
    return null;
  }
}

export function SubmitForm({ onDone }: { onDone: () => void }) {
  const { account, config, registry, busy, connect, now, perform, send, readingKey, cooldownEndsAt } = useEmbargo();
  const storageKey = `embargo:pending:${config.registry}:${account}`;
  const [pending, setPending] = useState<Pending | null>(null);
  // null : lecture en cours ; 0 : la blockchain ne connaît pas cet engagement.
  const [committedAt, setCommittedAt] = useState<number | null>(null);

  useEffect(() => {
    setPending(account === null ? null : loadPending(storageKey));
  }, [account, storageKey]);

  useEffect(() => {
    setCommittedAt(null);
    if (pending === null || account === null) return;
    void (async () => {
      const commitment = await registry.computeCommitment(account, pending.cid, pending.salt);
      setCommittedAt(Number(await registry.commitments(commitment)));
    })().catch(() => setCommittedAt(null));
  }, [pending, account, registry]);

  if (account === null) {
    return (
      <section className="blank">
        <h1>Déposer un rapport</h1>
        <p>Connectez votre wallet : il signe le dépôt et protège votre clé de lecture.</p>
        <button className="primary" onClick={() => void connect()} disabled={busy}>Connecter mon wallet</button>
      </section>
    );
  }

  const forget = () => {
    localStorage.removeItem(storageKey);
    setPending(null);
  };

  const commit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key)).trim();
    void perform({ pending: "Chiffrement et engagement…", done: "Engagement daté sur la blockchain." }, async () => {
      const severity = Number(form.get("severity"));
      // Vérifié avant l'engagement : ensuite, le contrat refuserait le dépôt et l'antériorité serait perdue.
      const name = requireText("Nom de code", text("name"), MAX_TEXT_BYTES);
      const product = requireText("Produit concerné", text("product"), MAX_TEXT_BYTES);
      const attachment = await readAttachment(form.get("attachment"));
      const metadata = { name, type: SEVERITIES[severity], product, summary: text("summary") };
      const { publicKey } = await readingKey();
      const dossier = sealDossier(metadata, { weakness: text("weakness"), details: text("details"), steps: text("steps"), attachment }, publicKey);
      const next: Pending = {
        name: metadata.name, product: metadata.product, severity, dossier, cid: computeCid(dossier), salt: hexlify(randomBytes(32)),
      };
      // Sauvegarde avant l'envoi : sans le sel, l'engagement serait inutilisable.
      localStorage.setItem(storageKey, JSON.stringify(next));
      try {
        await send("commitReport", [await registry.computeCommitment(account, next.cid, next.salt)]);
      } catch (error) {
        localStorage.removeItem(storageKey);
        throw error;
      }
      setPending(next);
    });
  };

  const reveal = async (dossier: Pending) => {
    const done = await perform({ pending: "Dépôt du rapport…", done: `« ${dossier.name} » est déposé.` }, async () => {
      // Le fichier ne part sur IPFS que maintenant : rien n'est visible avant l'engagement.
      await addToIpfs(dossier.dossier);
      await send("submitReport", [dossier.name, dossier.product, dossier.severity, dossier.cid, dossier.salt]);
    });
    if (done) {
      forget();
      onDone();
    }
  };

  if (pending !== null) {
    if (committedAt === 0) {
      return (
        <section className="narrow">
          <h1>Engagement introuvable</h1>
          <p>La blockchain ne connaît pas l'engagement de « {pending.name} ». Elle a sans doute été redémarrée. Recommencez le dépôt.</p>
          <button className="primary" onClick={forget} disabled={busy}>Recommencer</button>
        </section>
      );
    }
    const readyAt = committedAt === null ? 0 : Math.max(committedAt + MIN_COMMIT_AGE, cooldownEndsAt);
    const expired = committedAt !== null && now > committedAt + MAX_COMMIT_AGE;
    return (
      <section className="narrow">
        <h1>Terminer le dépôt</h1>
        <p>
          L'engagement de « {pending.name} » est daté sur la blockchain : il prouve que vous connaissiez la faille à cet instant,
          sans rien révéler. Il reste à déposer le rapport chiffré, dans les 7 jours.
        </p>
        {expired && <p className="wait">L'engagement a expiré. Abandonnez-le et recommencez.</p>}
        <div className="row">
          <button className="primary" onClick={() => void reveal(pending)} disabled={busy || expired || committedAt === null || now < readyAt}>
            Déposer le rapport
          </button>
          <button onClick={forget} disabled={busy}>Abandonner</button>
          <Wait until={readyAt}>Possible dans</Wait>
        </div>
      </section>
    );
  }

  return (
    <form className="narrow" onSubmit={commit}>
      <h1>Déposer un rapport</h1>
      <fieldset>
        <legend>Visible par tous</legend>
        <p className="muted">Ces champs sont publics et définitifs. N'y décrivez pas la faille.</p>
        <Field label="Nom de code" hint="Neutre, par exemple « Dossier Aurore ».">
          <input name="name" maxLength={64} required />
        </Field>
        <Field label="Produit concerné"><input name="product" maxLength={64} required /></Field>
        <Field label="Niveau estimé" hint="Un CERT le confirmera ou le corrigera.">
          <select name="severity" defaultValue={1}>{SEVERITIES.map((label, i) => <option key={label} value={i}>{label}</option>)}</select>
        </Field>
        <Field label="Résumé public"><input name="summary" maxLength={200} required /></Field>
      </fieldset>
      <fieldset>
        <legend>Chiffré avant l'envoi</legend>
        <Field label="Type de faiblesse"><input name="weakness" placeholder="CWE-89, injection SQL" required /></Field>
        <Field label="Description"><textarea name="details" rows={5} required /></Field>
        <Field label="Étapes de reproduction"><textarea name="steps" rows={4} /></Field>
        <Field label="Pièce jointe" hint="Facultative, 550 Ko au plus."><input name="attachment" type="file" /></Field>
      </fieldset>
      <button className="primary" disabled={busy}>Engager le rapport</button>
    </form>
  );
}
