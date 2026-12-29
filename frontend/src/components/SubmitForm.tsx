import { hexlify, randomBytes } from "ethers";
import { type ChangeEvent, type FormEvent, useEffect, useState } from "react";
import { MAX_COMMIT_AGE, MIN_COMMIT_AGE, SEVERITIES } from "../lib/chain";
import { toBase64 } from "../lib/bytes";
import { type ReportContent, sealDossier } from "../lib/dossier";
import { addToIpfs, computeCid } from "../lib/ipfs";
import { useEmbargo } from "../state";
import { Field, Wait } from "./ui";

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
  const [committedAt, setCommittedAt] = useState(0);
  const [attachment, setAttachment] = useState<ReportContent["attachment"]>();

  useEffect(() => {
    setPending(account === null ? null : loadPending(storageKey));
  }, [account, storageKey]);

  useEffect(() => {
    if (pending === null || account === null) return;
    void (async () => {
      const commitment = await registry.computeCommitment(account, pending.cid, pending.salt);
      setCommittedAt(Number(await registry.commitments(commitment)));
    })().catch(() => setCommittedAt(0));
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
    setCommittedAt(0);
  };

  const attach = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setAttachment(file === undefined
      ? undefined
      : { name: file.name, type: file.type, data: toBase64(new Uint8Array(await file.arrayBuffer())) });
  };

  const commit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key)).trim();
    void perform({ pending: "Chiffrement et engagement…", done: "Engagement daté sur la blockchain." }, async () => {
      const severity = Number(form.get("severity"));
      const metadata = { name: text("name"), type: SEVERITIES[severity], product: text("product"), summary: text("summary") };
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
    const readyAt = Math.max(committedAt + MIN_COMMIT_AGE, cooldownEndsAt);
    const expired = committedAt !== 0 && now > committedAt + MAX_COMMIT_AGE;
    return (
      <section className="narrow">
        <h1>Terminer le dépôt</h1>
        <p>
          L'engagement de « {pending.name} » est daté sur la blockchain : il prouve que vous connaissiez la faille à cet instant,
          sans rien révéler. Il reste à déposer le rapport chiffré, dans les 7 jours.
        </p>
        {expired && <p className="wait">L'engagement a expiré. Abandonnez-le et recommencez.</p>}
        <div className="row">
          <button className="primary" onClick={() => void reveal(pending)} disabled={busy || expired || committedAt === 0 || now < readyAt}>
            Déposer le rapport
          </button>
          <button onClick={forget} disabled={busy}>Abandonner</button>
          <Wait until={committedAt === 0 ? 0 : readyAt}>Possible dans</Wait>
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
        <Field label="Pièce jointe" hint="Facultative, 700 Ko au plus."><input type="file" onChange={(event) => void attach(event)} /></Field>
      </fieldset>
      <button className="primary" disabled={busy}>Engager le rapport</button>
    </form>
  );
}
