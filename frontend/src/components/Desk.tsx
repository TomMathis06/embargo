import { hexlify } from "ethers";
import { useState } from "react";
import { MAX_OPEN_REPORTS, type Offer, type Report, STATUSES } from "../lib/chain";
import type { ReportContent } from "../lib/dossier";
import { formatEth, same } from "../lib/format";
import { useEmbargo } from "../state";
import { Content, Dossier } from "./Dossier";
import { EmbargoRuler, SeverityMark, Wait } from "./ui";

export function Desk({ onSubmit }: { onSubmit: () => void }) {
  const { account, reports, offers, cooldownEndsAt, now, me, encryptionKey, busy, connect, perform, readingKey, send } = useEmbargo();
  const [selectedId, setSelectedId] = useState<number | null>(null);

  if (account === null) {
    return (
      <section className="blank">
        <h1>Votre bureau</h1>
        <p>Connectez votre wallet pour voir les rapports que vous détenez et les offres reçues.</p>
        <button className="primary" onClick={() => void connect()} disabled={busy}>Connecter mon wallet</button>
      </section>
    );
  }

  const held = reports.filter((report) => same(report.owner, account));
  const incoming = offers.filter((offer) => same(offer.to, account));
  const selected = held.find((report) => report.id === selectedId) ?? held[0];
  const bays = Array.from({ length: MAX_OPEN_REPORTS }, (_, i) => held[i]);

  const publishKey = () =>
    perform({ pending: "Signez pour créer votre clé de lecture…", done: "Vous pouvez recevoir des rapports chiffrés." }, async () => {
      const { publicKey } = await readingKey();
      await send("publishEncryptionKey", [hexlify(publicKey)]);
    });

  return (
    <>
      <div className="page-head">
        <h1>{me === undefined ? "Votre bureau" : `Bureau de ${me.name}`}</h1>
        {cooldownEndsAt > now
          ? <Wait until={cooldownEndsAt}>Prochaine transaction dans</Wait>
          : <span className="ready">Prêt pour une transaction</span>}
      </div>

      {me !== undefined && encryptionKey === null && (
        <div className="callout">
          <p>Activez la lecture des rapports chiffrés : sans cela, personne ne peut vous en transmettre.</p>
          <button className="primary" onClick={() => void publishKey()} disabled={busy}>Activer la lecture</button>
        </div>
      )}

      <ol className="bays" aria-label={`Rapports détenus : ${held.length} sur ${MAX_OPEN_REPORTS}`}>
        {bays.map((report, i) => (
          <li key={i}>
            {report === undefined ? (
              <div className="bay bay-free">Place libre</div>
            ) : (
              <button className="bay" aria-pressed={selected?.id === report.id} onClick={() => setSelectedId(report.id)}>
                <SeverityMark level={report.severity} />
                <strong>{report.name}</strong>
                <span className="muted">{report.product}</span>
                <BayState report={report} />
                <EmbargoRuler report={report} />
              </button>
            )}
          </li>
        ))}
      </ol>

      {incoming.length > 0 && (
        <section>
          <h2>Offres reçues</h2>
          <ul className="offers">{incoming.map((offer) => <IncomingOffer key={offer.id} offer={offer} />)}</ul>
        </section>
      )}

      {selected !== undefined && <Dossier key={`${account}-${selected.id}`} report={selected} />}

      {held.length === 0 && incoming.length === 0 && (
        <section className="blank">
          <p>Aucun rapport en cours. {me === undefined ? "Déposez votre premier rapport." : "Les rapports transmis par les chercheurs arriveront ici."}</p>
          {me === undefined && <button className="primary" onClick={onSubmit}>Déposer un rapport</button>}
        </section>
      )}
    </>
  );
}

function BayState({ report }: { report: Report }) {
  const { now, offers, nameOf } = useEmbargo();
  const offer = offers.find((item) => item.id === report.offerId);
  if (offer !== undefined) return <span>Proposé à {nameOf(offer.to)}</span>;
  return (
    <span className="bay-state">
      {STATUSES[report.status]}
      {report.lockedUntil > now && <Wait until={report.lockedUntil}>Verrouillé</Wait>}
    </span>
  );
}

function IncomingOffer({ offer }: { offer: Offer }) {
  const { reports, nameOf, busy, perform, send, readReport, shareKey } = useEmbargo();
  const [content, setContent] = useState<ReportContent | null>(null);
  const report = reports.find((item) => item.id === offer.tokenId);
  const requested = reports.find((item) => item.id === offer.requestedTokenId);
  if (report === undefined) return null;

  const read = () =>
    perform({ pending: "Déchiffrement…", done: "Rapport déchiffré." }, async () => {
      setContent((await readReport(report, offer)).content);
    });
  const accept = () =>
    perform({ pending: "Acceptation de l'offre…", done: `« ${report.name} » est sur votre bureau.` }, async () => {
      const key = requested === undefined ? "0x" : await shareKey(requested, offer.from);
      await send("acceptOffer", [offer.id, key], offer.bounty);
    });
  const refuse = () => perform({ pending: "Refus de l'offre…", done: "Offre refusée." }, () => send("cancelOffer", [offer.id]));

  return (
    <li className="offer">
      <SeverityMark level={report.severity} />
      <div>
        <strong>{report.name}</strong>, {report.product}
        <p className="muted">
          {requested === undefined
            ? `${nameOf(offer.from)} vous transmet ce rapport.`
            : `${nameOf(offer.from)} vous le propose en échange de « ${requested.name} » (n° ${requested.id}).`}
        </p>
        {content !== null && <Content content={content} />}
      </div>
      <div className="row">
        {content === null && <button onClick={() => void read()} disabled={busy}>Lire le rapport</button>}
        <button className="primary" onClick={() => void accept()} disabled={busy}>
          {offer.bounty > 0n ? `Accepter et payer ${formatEth(offer.bounty)}` : "Accepter"}
        </button>
        <button onClick={() => void refuse()} disabled={busy}>Refuser</button>
      </div>
    </li>
  );
}
