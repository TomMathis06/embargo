import { useState } from "react";
import { Desk } from "./components/Desk";
import { Directory } from "./components/Directory";
import { Ledger } from "./components/Ledger";
import { SubmitForm } from "./components/SubmitForm";
import { formatEth, shortAddress } from "./lib/format";
import { useEmbargo } from "./state";

const VIEWS = { desk: "Bureau", submit: "Déposer", ledger: "Registre", directory: "Annuaire" } as const;
type View = keyof typeof VIEWS;

export function App() {
  const { account, me, isAdmin, busy, connect, perform, send, pendingBounty, notice, dismissNotice, skipTime } = useEmbargo();
  const [view, setView] = useState<View>("ledger");

  const role = me?.name ?? (isAdmin ? "Administrateur" : "Chercheur");
  const withdraw = () =>
    perform({ pending: "Retrait de la prime…", done: "Prime versée sur votre compte." }, () => send("withdrawBounty", []));

  return (
    <>
      <header className="masthead">
        <span className="wordmark">Embargo</span>
        <nav aria-label="Navigation principale">
          {(Object.keys(VIEWS) as View[]).map((key) => (
            <button key={key} className="tab" aria-current={view === key ? "page" : undefined} onClick={() => setView(key)}>
              {VIEWS[key]}
            </button>
          ))}
        </nav>
        <div className="identity">
          {account === null ? (
            <button className="primary" onClick={() => void connect()} disabled={busy}>Connecter mon wallet</button>
          ) : (
            <>
              {pendingBounty > 0n && (
                <button onClick={() => void withdraw()} disabled={busy}>Retirer {formatEth(pendingBounty)}</button>
              )}
              <span><strong>{role}</strong> <span className="muted" title={account}>{shortAddress(account)}</span></span>
            </>
          )}
        </div>
      </header>

      <main>
        {view === "desk" && <Desk onSubmit={() => setView("submit")} />}
        {view === "submit" && <SubmitForm onDone={() => setView("desk")} />}
        {view === "ledger" && <Ledger />}
        {view === "directory" && <Directory />}
      </main>

      {skipTime !== null && (
        <footer className="local-tools">
          <span>Blockchain locale : avancer l'horloge de</span>
          {[["1 min", 60], ["5 min", 300], ["10 min", 600], ["90 jours", 7_776_000]].map(([label, seconds]) => (
            <button key={label} disabled={busy} onClick={() => void skipTime(seconds as number)}>{label}</button>
          ))}
        </footer>
      )}

      {notice !== null && (
        <div className={`notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
          <span>{notice.text}</span>
          {notice.kind !== "pending" && <button onClick={dismissNotice}>Fermer</button>}
        </div>
      )}
    </>
  );
}
