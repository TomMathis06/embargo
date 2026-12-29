import type { ReactNode } from "react";
import { type Report, SEVERITIES } from "../lib/chain";
import { formatDate, formatDuration, formatFullDate } from "../lib/format";
import { useEmbargo } from "../state";

/** Niveau : quatre traits d'encre, d'autant plus remplis que la faille est grave. */
export function SeverityMark({ level }: { level: number }) {
  return (
    <span className="severity">
      <span className="severity-ink" aria-hidden="true">
        {SEVERITIES.map((label, i) => <i key={label} className={i <= level ? "on" : undefined} />)}
      </span>
      {SEVERITIES[level]}
    </span>
  );
}

/** Règle graduée des 90 jours d'embargo : chaque trait vaut 10 jours. */
export function EmbargoRuler({ report }: { report: Report }) {
  const { now } = useEmbargo();
  const total = 90 * 86_400;
  const remaining = report.embargoUntil - now;
  const elapsed = Math.min(1, Math.max(0, 1 - remaining / total));
  const text = remaining > 0 ? `Publiable dans ${formatDuration(remaining)}` : "Embargo terminé, le chercheur peut publier";
  return (
    <div className="ruler" title={`Fin de l'embargo : ${formatFullDate(report.embargoUntil)}`}>
      <div className="ruler-track" aria-hidden="true"><div style={{ width: `${elapsed * 100}%` }} /></div>
      <span>{text}</span>
    </div>
  );
}

/** Attente imposée par une règle du contrat. L'orange est réservé au temps qui bloque. */
export function Wait({ until, children }: { until: number; children: ReactNode }) {
  const { now } = useEmbargo();
  if (until <= now) return null;
  return (
    <span className="wait" title={formatFullDate(until)}>
      {children} <b>{formatDuration(until - now)}</b>
    </span>
  );
}

export function Moment({ at }: { at: number }) {
  return <time dateTime={new Date(at * 1000).toISOString()} title={formatFullDate(at)}>{formatDate(at)}</time>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint !== undefined && <small>{hint}</small>}
    </label>
  );
}
