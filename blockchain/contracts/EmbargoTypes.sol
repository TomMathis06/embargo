// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

/// @notice Niveau d'un rapport. C'est le « type de ressource » demandé par le sujet.
enum Severity {
    Low,
    Medium,
    High,
    Critical
}

/// @notice Cycle de vie d'un rapport.
/// @dev Submitted et Triaged : rapport ouvert, le token existe.
///      Les autres états sont finaux : le token est brûlé, l'historique reste lisible.
enum Status {
    Submitted,
    Triaged,
    Merged,
    Dismissed,
    Fixed,
    Disclosed
}

/// @notice Données d'un rapport conservées sur la chaîne.
struct Report {
    string name; // nom de code neutre, jamais la description de la faille
    string product; // produit concerné
    string hash; // CID IPFS du dossier (métadonnées publiques + rapport chiffré)
    string advisoryHash; // CID IPFS de l'avis public, renseigné à la clôture
    address reporter; // chercheur à l'origine du rapport, ne change jamais
    uint64 createdAt; // création du token
    Severity severity;
    Status status;
    uint64 committedAt; // date de l'engagement : preuve d'antériorité
    uint64 lastTransferAt; // dernier changement de propriétaire
    uint64 lockedUntil; // fin du verrou posé après une acquisition
    uint64 embargoUntil; // au-delà, le chercheur peut publier
    uint64 keyBlock; // bloc où la clé du propriétaire actuel a été émise (0 = dépôt)
    address[] previousOwners;
    uint256[] parents; // rapports fusionnés pour créer celui-ci
}

/// @notice Rapport enrichi, renvoyé en lecture au front.
struct ReportView {
    uint256 id;
    address owner; // adresse nulle si le rapport est clos
    uint256 value;
    uint256 activeOfferId; // 0 si aucune offre en cours
    Report data;
}

/// @notice Proposition de transmission, ou d'échange si requestedTokenId est non nul.
struct Offer {
    address from;
    uint64 createdAt;
    address to;
    uint64 createdBlock;
    uint256 tokenId;
    uint256 requestedTokenId;
    uint256 bounty; // prime figée à la création de l'offre
}

/// @notice Organisation vérifiée (CERT ou éditeur).
struct Organization {
    address account;
    string name;
    bool isCert;
    bool isVendor;
    bytes32 encryptionKey;
    uint256[4] bountyGrid;
}
