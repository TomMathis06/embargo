import { useState } from "react";
import { type Report, STATUSES } from "../lib/chain";
import type { Advisory, ReportContent } from "../lib/dossier";
import { same } from "../lib/format";
import { readFromIpfs } from "../lib/ipfs";
import { useEmbargo } from "../state";
import { Actions, DiscloseAction } from "./Actions";
import { EmbargoRuler, Moment, SeverityMark, Wait } from "./ui";

export function Dossier({ report }: { report: Report }) {
  const { account, now, nameOf, busy, perform, readReport } = useEmbargo();
  const [content, setContent] = useState<ReportContent | null>(null);
  const [advisory, setAdvisory] = useState<Advisory | null>(null);
  const isOwner = same(report.owner, account);
  const isReporter = same(report.reporter, account);
  const isOpen = report.owner !== null;
  // Un rapport fusionné est rechiffré par le CERT, pour lui seul : le chercheur garde ses rapports d'origine.
  const isMerger = report.parents.length > 0;
  const canRead = isOwner || (isReporter && !isMerger);

  const decrypt = () =>
    perform({ pending: "Déchiffrement…", done: "Rapport déchiffré." }, async () => setContent((await readReport(report)).content));
  const openAdvisory = () =>
    perform({ pending: "Lecture de l'avis…", done: "Avis chargé." }, async () =>
      setAdvisory(JSON.parse(await readFromIpfs(report.advisoryHash)) as Advisory));

  return (
    <section className="dossier" aria-label={`Rapport ${report.name}`}>
      <div className="dossier-head">
        <h2>{report.name}</h2>
        <SeverityMark level={report.severity} />
        <span>{STATUSES[report.status]}</span>
        {isOpen && <Wait until={report.lockedUntil}>Verrouillé encore</Wait>}
      </div>

      <div className="dossier-body">
        <div>
          <dl className="facts">
            <div><dt>Numéro</dt><dd>{report.id}</dd></div>
            <div><dt>Produit</dt><dd>{report.product}</dd></div>
            <div><dt>Valeur</dt><dd>{report.value}</dd></div>
            <div><dt>Antériorité</dt><dd><Moment at={report.committedAt} /></dd></div>
            <div><dt>Création</dt><dd><Moment at={report.createdAt} /></dd></div>
            <div><dt>Dernier transfert</dt><dd><Moment at={report.lastTransferAt} /></dd></div>
            {report.parents.length > 0 && <div><dt>Fusion de</dt><dd>{report.parents.map((id) => `n° ${id}`).join(", ")}</dd></div>}
            <div className="wide"><dt>Document IPFS</dt><dd className="hash"><a href={`/ipfs/${report.hash}`} target="_blank" rel="noreferrer">{report.hash}</a></dd></div>
          </dl>
          {isOpen && <EmbargoRuler report={report} />}

          <h3>Chaîne de possession</h3>
          <ol className="custody">
            {report.previousOwners.map((owner, i) => <li key={i}>{nameOf(owner)}</li>)}
            <li className="current">{report.owner === null ? `Clos : ${STATUSES[report.status].toLowerCase()}` : `${nameOf(report.owner)}, détenteur actuel`}</li>
          </ol>

          {canRead && (
            <>
              <h3>Contenu confidentiel</h3>
              {content === null
                ? <button onClick={() => void decrypt()} disabled={busy}>Déchiffrer le rapport</button>
                : <Content content={content} />}
            </>
          )}

          {report.advisoryHash !== "" && (
            <>
              <h3>Avis public</h3>
              {advisory === null
                ? <button onClick={() => void openAdvisory()} disabled={busy}>Lire l'avis</button>
                : <article className="content"><h4>{advisory.title}</h4><p>{advisory.body}</p></article>}
            </>
          )}
        </div>

        {isOwner && <Actions report={report} />}
        {isReporter && isOpen && report.embargoUntil <= now && (
          <div className="actions"><DiscloseAction report={report} /></div>
        )}
        {!canRead && isOpen && (
          <p className="muted aside">
            {isMerger
              ? "Le contenu est chiffré : seul le détenteur peut lire un rapport fusionné."
              : "Le contenu est chiffré : seuls le chercheur et le détenteur peuvent le lire."}
          </p>
        )}
      </div>
    </section>
  );
}

export function Content({ content }: { content: ReportContent }) {
  const { attachment } = content;
  return (
    <article className="content">
      <h4>{content.weakness}</h4>
      <p>{content.details}</p>
      {content.steps !== "" && <><h4>Étapes de reproduction</h4><p>{content.steps}</p></>}
      {attachment !== undefined && (
        /^image\/(png|jpeg|webp|gif)$/.test(attachment.type)
          ? <img src={`data:${attachment.type};base64,${attachment.data}`} alt={`Pièce jointe : ${attachment.name}`} />
          : <a href={`data:application/octet-stream;base64,${attachment.data}`} download={attachment.name}>Télécharger {attachment.name}</a>
      )}
    </article>
  );
}
