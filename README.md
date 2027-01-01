# Embargo

Registre décentralisé de signalement de vulnérabilités (projet 5BLOC).

Un chercheur en sécurité dépose un rapport de faille sous forme de token ERC-721. Le rapport passe
ensuite à un CERT, qui le trie, puis à l'éditeur, qui paie la prime et corrige. La blockchain prouve
qui a signalé quoi, quand, et par quelles mains le rapport est passé. Son contenu est chiffré dans le
navigateur et stocké sur IPFS.

| Contrainte du sujet | Réalisation | Où la trouver |
| --- | --- | --- |
| Tokens à plusieurs niveaux | Faible, moyenne, élevée, critique | `EmbargoTypes.sol` |
| Échange entre utilisateurs | Transmission acceptée par le destinataire, échange un pour un entre CERT | `proposeTransfer`, `proposeSwap`, `acceptOffer` |
| Conversion entre types | 3 faibles en 1 moyenne, 2 moyennes en 1 élevée, 2 élevées en 1 critique | `chainReports` |
| Limite de possession | 4 rapports ouverts par adresse | `_requireFreeSlot` |
| Cooldown | 5 minutes entre deux transactions d'un même utilisateur | `respectsCooldown` |
| Lock | 10 minutes après chaque acquisition | `_requireMovable` |
| IPFS | Dossier chiffré, CID recalculé par le navigateur | `frontend/src/lib` |
| Métadonnées imposées | JSON produit par le contrat | `ReportRenderer.sol`, `tokenURI` |
| Tests Hardhat | 107 tests | `blockchain/test` |

## Équipe

| Membre | Partie |
| --- | --- |
| Tom | Contrats, tests 1 à 6 |
| Théo | Écrans et état du front |
| Jean-Baptiste | Chiffrement, IPFS, tests 7 à 9, déploiement et Docker |

La présentation du cas d'usage et le rapport technique sont dans `docs/`.

## Démarrer avec Docker

Prérequis : Docker et l'extension MetaMask.

```bash
docker compose up --build
```

L'application est sur http://127.0.0.1:3000. Tout est remis à zéro à chaque redémarrage de la
blockchain locale.

## Démarrer sans Docker

Prérequis : Node.js 22 et un nœud IPFS ([IPFS Desktop](https://docs.ipfs.tech/install/ipfs-desktop/)
convient, il écoute sur les ports 5001 et 8080).

```bash
# Terminal 1 : la blockchain locale
cd blockchain
npm ci
npm run node

# Terminal 2 : le contrat et les organisations de démonstration
cd blockchain
npm run deploy:local

# Terminal 3 : le front
cd frontend
npm ci
npm run dev
```

L'application est sur http://127.0.0.1:5173.

Si le réseau bloque le téléchargement du compilateur Solidity, indiquez une copie locale de la
version 0.8.35 avec la variable `SOLC_PATH`.

## Scénario de démonstration

Importez dans MetaMask les comptes 1 à 4 affichés par `npm run node` (ou `docker compose logs chain`).
Leurs clés sont publiques : ne leur envoyez jamais de vrais fonds.

| Compte | Rôle |
| --- | --- |
| 0 | Administrateur du registre |
| 1 | Chercheur |
| 2 | CERT Alpha |
| 3 | CERT Bravo |
| 4 | Éditeur Démo |

1. Avec les comptes 2, 3 et 4 : onglet Bureau, « Activer la lecture ».
2. Compte 1 : déposez un rapport, attendez une minute, terminez le dépôt.
3. Compte 1 : après le verrou, transmettez le rapport au CERT Alpha.
4. Compte 2 : lisez, acceptez, triez, puis transmettez à l'éditeur.
5. Compte 4 : acceptez en payant la prime, puis publiez l'avis et clôturez.
6. Compte 1 : retirez la prime.

La barre du bas avance l'horloge de la blockchain locale, pour ne pas attendre les délais.

Après un redémarrage de la blockchain locale, MetaMask peut refuser les transactions : effacez les
données d'activité du compte dans ses paramètres avancés.

MetaMask autorise les comptes réseau par réseau. S'il demande l'accès à « Embargo local », gardez les
comptes de démonstration cochés et acceptez.

## Tests

```bash
cd blockchain
npm test            # 107 tests
npm run coverage    # rapport dans coverage/html
npm run gas         # coût de chaque fonction

cd ../frontend
npm test            # chiffrement, calcul du CID, autorisation du wallet et textes
```

## Organisation du dépôt

```
blockchain/
  contracts/EmbargoRegistry.sol    règles métier et token ERC-721
  contracts/ReportRenderer.sol     métadonnées JSON
  contracts/EmbargoTypes.sol       structures partagées
  contracts/mocks/                 contrats malveillants, pour les tests
  scripts/                         déploiement et données de démonstration
  test/                            un fichier par thème, de 1 à 9
frontend/
  src/lib/                         chiffrement, IPFS, accès au contrat
  src/state.tsx                    état de l'application et envoi des transactions
  src/components/                  écrans
docs/                              cas d'usage et rapport technique
docker-compose.yml                 blockchain, déploiement, IPFS et front
```

## Données de démonstration

N'utilisez que des produits et des failles fictifs. Un document publié sur IPFS peut être copié par
d'autres nœuds : il ne s'efface plus.
