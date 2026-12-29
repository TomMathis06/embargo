import { formatEther, id, isAddress, parseEther } from "ethers";
import type { FormEvent } from "react";
import { CERT_ROLE, MAX_TEXT_BYTES, SEVERITIES, VENDOR_ROLE } from "../lib/chain";
import { formatEth, requireText, shortAddress } from "../lib/format";
import { useEmbargo } from "../state";
import { Field } from "./ui";

export function Directory() {
  const { organizations, me, isAdmin } = useEmbargo();
  const verified = organizations.filter((org) => org.isCert || org.isVendor);
  return (
    <>
      <h1>Organisations vérifiées</h1>
      {verified.length === 0 ? (
        <p className="blank">Aucune organisation. L'administrateur du registre doit en ajouter une.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Organisation</th><th>Rôle</th><th>Réception</th>
                {SEVERITIES.map((label) => <th key={label} className="num">Prime {label.toLowerCase()}</th>)}
              </tr>
            </thead>
            <tbody>
              {verified.map((org) => (
                <tr key={org.account}>
                  <td><strong>{org.name}</strong> <span className="muted" title={org.account}>{shortAddress(org.account)}</span></td>
                  <td>{org.isCert ? "CERT" : "Éditeur"}</td>
                  <td>{/^0x0+$/.test(org.encryptionKey) ? "Lecture non activée" : "Active"}</td>
                  {org.bountyGrid.map((amount, i) => (
                    <td key={SEVERITIES[i]} className="num">{org.isVendor ? formatEth(amount) : ""}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {me?.isVendor && <BountyForm grid={me.bountyGrid} />}
      {isAdmin && <RegisterForm />}
    </>
  );
}

function BountyForm({ grid }: { grid: bigint[] }) {
  const { busy, perform, send } = useEmbargo();
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void perform({ pending: "Mise à jour de la grille…", done: "Grille de primes mise à jour." }, () =>
      send("setBountyGrid", [SEVERITIES.map((_, i) => parseEther(String(form.get(`level-${i}`)).replace(",", ".")))]));
  };
  return (
    <form className="narrow" onSubmit={save}>
      <h2>Votre grille de primes</h2>
      <p className="muted">Montants en ETH, visibles par tous. Une offre déjà reçue garde la prime affichée à sa création.</p>
      <div className="grid-4">
        {SEVERITIES.map((label, i) => (
          <Field key={label} label={label}><input name={`level-${i}`} inputMode="decimal" pattern="\d+([.,]\d{1,18})?" title="Un montant en ETH, par exemple 0,05" defaultValue={formatEther(grid[i]).replace(".", ",")} required /></Field>
        ))}
      </div>
      <button className="primary" disabled={busy}>Mettre à jour la grille</button>
    </form>
  );
}

function RegisterForm() {
  const { busy, perform, send } = useEmbargo();
  const register = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const name = String(form.get("name")).trim();
    const address = String(form.get("address")).trim();
    void perform({ pending: "Enregistrement…", done: `${name} est maintenant vérifié.` }, async () => {
      if (!isAddress(address)) throw new Error("Cette adresse Ethereum n'est pas valide.");
      await send("registerOrganization", [address, id(String(form.get("role"))), requireText("Nom", name, MAX_TEXT_BYTES)]);
      element.reset();
    });
  };
  return (
    <form className="narrow" onSubmit={register}>
      <h2>Vérifier une organisation</h2>
      <Field label="Nom"><input name="name" maxLength={64} required /></Field>
      <Field label="Adresse Ethereum"><input name="address" placeholder="0x…" required /></Field>
      <Field label="Rôle">
        <select name="role"><option value={CERT_ROLE}>CERT</option><option value={VENDOR_ROLE}>Éditeur</option></select>
      </Field>
      <button className="primary" disabled={busy}>Ajouter l'organisation</button>
    </form>
  );
}
