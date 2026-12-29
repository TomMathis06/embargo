import { Fragment, useState } from "react";
import { STATUSES } from "../lib/chain";
import { useEmbargo } from "../state";
import { Dossier } from "./Dossier";
import { Moment, SeverityMark } from "./ui";

export function Ledger() {
  const { reports, nameOf, account } = useEmbargo();
  const [scope, setScope] = useState<"all" | "open" | "closed">("all");
  const [openId, setOpenId] = useState<number | null>(null);
  const rows = reports.filter((report) => scope === "all" || (scope === "open") === (report.owner !== null)).toReversed();

  return (
    <>
      <div className="page-head">
        <h1>Registre des vulnérabilités signalées</h1>
        <label className="inline">Afficher{" "}
          <select value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
            <option value="all">tous les rapports</option>
            <option value="open">les rapports ouverts</option>
            <option value="closed">les rapports clos</option>
          </select>
        </label>
      </div>
      {account === null && (
        <p className="lede">
          Chaque ligne prouve qui a signalé une faille, quand, et entre quelles mains le rapport est passé.
          Le contenu reste chiffré jusqu'à la correction ou la fin des 90 jours d'embargo.
        </p>
      )}
      {rows.length === 0 ? (
        <p className="blank">Aucun rapport pour l'instant. Le premier déposé apparaîtra ici.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th className="num">N°</th><th>Rapport</th><th>Niveau</th><th>État</th><th>Détenteur</th><th>Antériorité</th></tr>
            </thead>
            <tbody>
              {rows.map((report) => (
                <Fragment key={report.id}>
                  <tr className={report.owner === null ? "closed" : undefined}>
                    <td className="num">{report.id}</td>
                    <td>
                      <button className="link" aria-expanded={openId === report.id} onClick={() => setOpenId(openId === report.id ? null : report.id)}>
                        {report.name}
                      </button>
                      <span className="muted">{report.product}</span>
                    </td>
                    <td><SeverityMark level={report.severity} /></td>
                    <td>{STATUSES[report.status]}</td>
                    <td>{report.owner === null ? "Aucun" : nameOf(report.owner)}</td>
                    <td><Moment at={report.committedAt} /></td>
                  </tr>
                  {openId === report.id && <tr className="expanded"><td colSpan={6}><Dossier key={account} report={report} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
