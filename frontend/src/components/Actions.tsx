import { type FormEvent, useState } from "react";
import { MAX_TEXT_BYTES, type Report, SEVERITIES, STATUS } from "../lib/chain";
import { type Advisory, sealDossier } from "../lib/dossier";
import { formatEth, requireText, same } from "../lib/format";
import { addToIpfs, computeCid } from "../lib/ipfs";
import { useEmbargo } from "../state";
import { Field } from "./ui";

/** Actions possibles pour le détenteur, selon son rôle et l'état du rapport. */
export function Actions({ report }: { report: Report }) {
  const { account, me, now, offers, nameOf, busy, perform, send } = useEmbargo();
  const offer = offers.find((item) => item.id === report.offerId);

  if (offer !== undefined) {
    const cancel = () => perform({ pending: "Annulation…", done: "Offre annulée." }, () => send("cancelOffer", [offer.id]));
    return (
      <div className="actions">
        <div>
          <h3>Offre en cours</h3>
          <p>En attente de la réponse de {nameOf(offer.to)}.</p>
          <button onClick={() => void cancel()} disabled={busy}>Annuler l'offre</button>
        </div>
      </div>
    );
  }

  const locked = report.lockedUntil > now;
  const isCert = me?.isCert ?? false;
  const triaged = report.status === STATUS.Triaged;
  const canDismiss = (isCert && !triaged) || same(account, report.reporter);
  const dismiss = () => perform({ pending: "Clôture…", done: "Rapport écarté, une place est libre." }, () => send("dismiss", [report.id]));

  return (
    <div className="actions">
      {isCert && !triaged && <Triage report={report} />}
      {locked && <p className="muted">La transmission, la fusion et la clôture seront possibles à la fin du verrou.</p>}
      {!locked && <Transfer report={report} />}
      {!locked && isCert && triaged && <Swap report={report} />}
      {!locked && isCert && triaged && report.severity < 3 && <Chain report={report} />}
      {!locked && me?.isVendor && <CloseAction report={report} />}
      {canDismiss && (
        <div>
          <h3>{isCert ? "Rapport non recevable" : "Retirer le rapport"}</h3>
          <button onClick={() => void dismiss()} disabled={busy}>{isCert ? "Écarter le rapport" : "Retirer"}</button>
        </div>
      )}
    </div>
  );
}

function Triage({ report }: { report: Report }) {
  const { busy, perform, send } = useEmbargo();
  const [level, setLevel] = useState(report.severity);
  const confirm = (event: FormEvent) => {
    event.preventDefault();
    void perform({ pending: "Enregistrement du triage…", done: `Faille confirmée : ${SEVERITIES[level].toLowerCase()}.` },
      () => send("triage", [report.id, level]));
  };
  return (
    <form onSubmit={confirm}>
      <h3>Trier</h3>
      <Field label="Niveau confirmé" hint="Définitif : le niveau fixe la valeur et la prime.">
        <select value={level} onChange={(event) => setLevel(Number(event.target.value))}>
          {SEVERITIES.map((label, i) => <option key={label} value={i}>{label}</option>)}
        </select>
      </Field>
      <button className="primary" disabled={busy}>Confirmer la faille</button>
    </form>
  );
}

function Transfer({ report }: { report: Report }) {
  const { account, me, organizations, busy, perform, send, shareKey } = useEmbargo();
  const vendorsAllowed = (me?.isCert ?? false) && report.status === STATUS.Triaged;
  const recipients = organizations.filter((org) =>
    !same(org.account, account) && (org.isCert || (org.isVendor && vendorsAllowed)));
  const [chosen, setChosen] = useState("");
  const recipient = recipients.find((org) => org.account === chosen) ?? recipients[0];
  if (recipient === undefined) return <p className="muted">Aucune organisation vérifiée ne peut recevoir ce rapport.</p>;
  const bounty = recipient.isVendor ? recipient.bountyGrid[report.severity] : 0n;

  const propose = (event: FormEvent) => {
    event.preventDefault();
    void perform({ pending: "Préparation de la transmission…", done: `Offre envoyée à ${recipient.name}.` }, async () => {
      const key = await shareKey(report, recipient.account);
      await send("proposeTransfer", [report.id, recipient.account, bounty, key]);
    });
  };
  return (
    <form onSubmit={propose}>
      <h3>Transmettre</h3>
      <Field label="Destinataire" hint={recipient.isVendor ? `Prime versée au chercheur : ${formatEth(bounty)}` : undefined}>
        <select value={recipient.account} onChange={(event) => setChosen(event.target.value)}>
          {recipients.map((org) => <option key={org.account} value={org.account}>{org.name}{org.isVendor ? " (éditeur)" : ""}</option>)}
        </select>
      </Field>
      <button className="primary" disabled={busy}>Proposer la transmission</button>
    </form>
  );
}

function Swap({ report }: { report: Report }) {
  const { account, reports, organizations, nameOf, busy, perform, send, shareKey } = useEmbargo();
  const candidates = reports.filter((other) =>
    other.owner !== null && !same(other.owner, account) && other.status === STATUS.Triaged && other.offerId === 0
    && Math.abs(other.severity - report.severity) <= 1
    && organizations.some((org) => org.isCert && same(org.account, other.owner)));
  const [chosen, setChosen] = useState(0);
  const target = candidates.find((other) => other.id === chosen) ?? candidates[0];
  if (target === undefined) return null;

  const propose = (event: FormEvent) => {
    event.preventDefault();
    void perform({ pending: "Préparation de l'échange…", done: `Échange proposé à ${nameOf(target.owner!)}.` }, async () => {
      const key = await shareKey(report, target.owner!);
      await send("proposeSwap", [report.id, target.id, key]);
    });
  };
  return (
    <form onSubmit={propose}>
      <h3>Échanger avec un autre CERT</h3>
      <Field label="Rapport demandé" hint="Même niveau ou niveau voisin.">
        <select value={target.id} onChange={(event) => setChosen(Number(event.target.value))}>
          {candidates.map((other) => (
            <option key={other.id} value={other.id}>{other.name}, {SEVERITIES[other.severity].toLowerCase()} ({nameOf(other.owner!)})</option>
          ))}
        </select>
      </Field>
      <button className="primary" disabled={busy}>Proposer l'échange</button>
    </form>
  );
}

function Chain({ report }: { report: Report }) {
  const { account, reports, now, busy, perform, send, readReport, readingKey } = useEmbargo();
  const [name, setName] = useState("");
  const [analysis, setAnalysis] = useState("");
  const needed = report.severity === 0 ? 3 : 2;
  const parts = [report, ...reports.filter((other) =>
    other.id !== report.id && same(other.owner, account) && other.status === STATUS.Triaged && other.offerId === 0
    && other.lockedUntil <= now && other.severity === report.severity && other.product === report.product
    && same(other.reporter, report.reporter))].slice(0, needed);
  const target = SEVERITIES[report.severity + 1].toLowerCase();

  if (parts.length < needed) {
    return (
      <div>
        <h3>Fusionner en faille {target}</h3>
        <p className="muted">
          Il faut {needed} rapports triés de même niveau, sur le même produit et du même chercheur. Vous en avez {parts.length}.
        </p>
      </div>
    );
  }

  const merge = (event: FormEvent) => {
    event.preventDefault();
    void perform({ pending: "Fusion des rapports…", done: `Une faille ${target} remplace ${needed} rapports.` }, async () => {
      const title = requireText("Nom de code", name, MAX_TEXT_BYTES);
      const contents = [];
      for (const part of parts) contents.push({ part, content: (await readReport(part)).content });
      const { publicKey } = await readingKey();
      const dossier = sealDossier(
        { name: title, type: SEVERITIES[report.severity + 1], product: report.product, summary: `Fusion des rapports ${parts.map((part) => part.id).join(", ")}` },
        {
          weakness: contents.map(({ content }) => content.weakness).join(" + "),
          details: [analysis, ...contents.map(({ part, content }) => `Rapport n° ${part.id}, ${part.name}\n${content.details}`)].join("\n\n"),
          steps: contents.map(({ part, content }) => `Rapport n° ${part.id}\n${content.steps}`).join("\n\n"),
        },
        publicKey,
      );
      const cid = await addToIpfs(dossier);
      await send("chainReports", [parts.map((part) => part.id), title, cid]);
    });
  };
  return (
    <form onSubmit={merge}>
      <h3>Fusionner en faille {target}</h3>
      <p className="muted">Remplace {parts.map((part) => `« ${part.name} »`).join(", ")}.</p>
      <Field label="Nom de code du rapport fusionné">
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} required />
      </Field>
      <Field label="Pourquoi ces failles s'enchaînent" hint="Chiffré avec le contenu des rapports d'origine.">
        <textarea value={analysis} onChange={(event) => setAnalysis(event.target.value)} rows={3} required />
      </Field>
      <button className="primary" disabled={busy}>Fusionner {needed} rapports</button>
    </form>
  );
}

/** Avis public, commun à la correction par l'éditeur et à la publication par le chercheur. */
function AdvisoryForm(props: { report: Report; heading: string; hint: string; method: string; submit: string; done: string }) {
  const { report, heading, hint, method, submit, done } = props;
  const { busy, perform, simulate, send } = useEmbargo();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const publish = (event: FormEvent) => {
    event.preventDefault();
    void perform({ pending: "Publication de l'avis…", done }, async () => {
      const advisory: Advisory = { format: "embargo-advisory/1", name: report.name, product: report.product, title, body };
      const document = JSON.stringify(advisory);
      // L'avis est en clair : on s'assure que le contrat accepte la clôture avant de le publier sur IPFS.
      await simulate(method, [report.id, computeCid(document)]);
      await send(method, [report.id, await addToIpfs(document)]);
    });
  };
  return (
    <form onSubmit={publish}>
      <h3>{heading}</h3>
      <Field label="Titre de l'avis"><input value={title} onChange={(event) => setTitle(event.target.value)} required /></Field>
      <Field label="Avis" hint={hint}><textarea value={body} onChange={(event) => setBody(event.target.value)} rows={4} required /></Field>
      <button className="primary" disabled={busy}>{submit}</button>
    </form>
  );
}

function CloseAction({ report }: { report: Report }) {
  return (
    <AdvisoryForm report={report} heading="Clôturer après correction" method="closeAsFixed" submit="Publier l'avis et clôturer"
      hint="Public et définitif. Indiquez la version corrigée." done="Avis publié, rapport clos." />
  );
}

export function DiscloseAction({ report }: { report: Report }) {
  return (
    <AdvisoryForm report={report} heading="Publier la faille" method="disclose" submit="Publier"
      hint="L'embargo est terminé. L'avis sera public et définitif." done="Faille publiée, rapport clos." />
  );
}
