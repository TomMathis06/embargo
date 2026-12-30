// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Offer, Organization, Report, ReportView, Severity, Status} from "./EmbargoTypes.sol";
import {ReportRenderer} from "./ReportRenderer.sol";

/// @title Embargo, registre décentralisé de signalement de vulnérabilités
/// @notice Chaque rapport de faille est un token ERC-721 qui circule du chercheur vers un CERT,
///         puis vers l'éditeur concerné. Le contenu du rapport est chiffré et stocké sur IPFS :
///         la chaîne ne garde que la preuve d'antériorité, la chaîne de possession et les règles.
contract EmbargoRegistry is ERC721, AccessControl, ReentrancyGuard {
    // --------------------------------------------------------------------- Règles métier

    /// @notice Équipe de réponse à incident : trie, fusionne et transmet les rapports.
    bytes32 public constant CERT_ROLE = keccak256("CERT_ROLE");
    /// @notice Éditeur du produit : paie la prime, corrige et clôt les rapports.
    bytes32 public constant VENDOR_ROLE = keccak256("VENDOR_ROLE");

    /// @notice Nombre maximal de rapports ouverts détenus par une adresse.
    uint256 public constant MAX_OPEN_REPORTS = 4;
    /// @notice Délai entre deux transactions de marché d'un même utilisateur.
    uint256 public constant COOLDOWN = 5 minutes;
    /// @notice Verrou d'un rapport après son acquisition : c'est le temps du triage.
    uint256 public constant ACQUISITION_LOCK = 10 minutes;
    /// @notice Âge minimal d'un engagement avant le dépôt (protection contre le front-running).
    uint256 public constant MIN_COMMIT_AGE = 1 minutes;
    /// @notice Au-delà, l'engagement expire : on ne garde pas une faille sous le coude.
    uint256 public constant MAX_COMMIT_AGE = 7 days;
    /// @notice Délai laissé pour corriger avant que le chercheur puisse publier.
    uint256 public constant DISCLOSURE_DELAY = 90 days;

    uint256 private constant MAX_TEXT_LENGTH = 64;
    uint256 private constant MIN_CID_LENGTH = 46; // CID v0 : 46 caractères
    uint256 private constant MAX_CID_LENGTH = 100;
    uint256 private constant ENCRYPTED_KEY_LENGTH = 80; // clé éphémère 32 + clé AES 32 + tag 16

    // --------------------------------------------------------------------- État

    /// @notice Contrat qui met en forme les métadonnées JSON. Fixé au déploiement.
    ReportRenderer public immutable renderer;

    /// @notice Nombre de rapports créés depuis le déploiement (les identifiants commencent à 1).
    uint256 public reportCount;
    /// @notice Nombre d'offres créées depuis le déploiement (les identifiants commencent à 1).
    uint256 public offerCount;

    mapping(uint256 tokenId => Report) private _reports;
    mapping(uint256 offerId => Offer) private _offers;
    mapping(uint256 tokenId => uint256 offerId) private _activeOfferOf;
    mapping(bytes32 cidHash => bool) private _usedCids;

    /// @notice Date de chaque engagement encore en attente de dépôt.
    mapping(bytes32 commitment => uint256 timestamp) public commitments;
    /// @notice Primes acquises par chaque chercheur et pas encore retirées.
    mapping(address reporter => uint256 amount) public pendingBounties;
    /// @notice Clé publique X25519 à utiliser pour chiffrer à destination d'une adresse.
    mapping(address account => bytes32 key) public encryptionKeyOf;

    mapping(address account => uint256 timestamp) private _lastActionAt;
    mapping(address vendor => uint256[4] grid) private _bountyGrids;
    mapping(address account => string name) private _organizationNames;
    address[] private _organizationAccounts;

    // --------------------------------------------------------------------- Événements

    event OrganizationRegistered(address indexed account, bytes32 indexed role, string name);
    event EncryptionKeyPublished(address indexed account, bytes32 key);
    event BountyGridUpdated(address indexed vendor, uint256[4] grid);

    event ReportCommitted(bytes32 indexed commitment);
    event ReportSubmitted(uint256 indexed tokenId, address indexed reporter, Severity severity, string hash);
    event ReportTriaged(uint256 indexed tokenId, address indexed cert, Severity declared, Severity confirmed);
    event ReportsChained(uint256 indexed tokenId, uint256[] parents, Severity severity);
    event ReportClosed(uint256 indexed tokenId, Status status, string advisoryHash);

    event OfferCreated(
        uint256 indexed offerId, uint256 indexed tokenId, address indexed to, uint256 requestedTokenId, uint256 bounty
    );
    event OfferCancelled(uint256 indexed offerId, address by);
    event OfferAccepted(uint256 indexed offerId);
    /// @notice Clé de lecture du rapport, chiffrée pour son destinataire.
    /// @dev Émise en événement plutôt que stockée : bien moins cher, et le contrat n'en a pas besoin.
    event AccessKeyShared(uint256 indexed tokenId, address indexed recipient, bytes encryptedKey);

    event BountyCredited(uint256 indexed tokenId, address indexed reporter, uint256 amount);
    event BountyWithdrawn(address indexed reporter, uint256 amount);

    // --------------------------------------------------------------------- Erreurs

    error InvalidText();
    error InvalidCid();
    error InvalidRole();
    error RoleConflict(address account);
    error InvalidEncryptionKey();
    error MissingEncryptionKey(address account);

    error CommitmentAlreadyExists();
    error CommitmentNotFound();
    error CommitmentTooRecent(uint256 readyAt);
    error CommitmentExpired(uint256 expiredAt);
    error DuplicateDocument();

    error CooldownActive(uint256 readyAt);
    error ReportLocked(uint256 tokenId, uint256 unlockAt);
    error OpenReportLimitReached(address account);

    error UnknownReport(uint256 tokenId);
    error NotReportOwner(uint256 tokenId);
    error NotReporter(uint256 tokenId);
    error NotTriaged(uint256 tokenId);
    error AlreadyTriaged(uint256 tokenId);
    error DismissalNotAllowed(uint256 tokenId);
    error EmbargoNotOver(uint256 endsAt);

    error DirectTransferDisabled();
    error SelfOffer();
    error RecipientNotVerified(address account);
    error OnlyCertCanTransmitToVendor();
    error SwapReservedToCerts();
    error SeverityGapTooWide();
    error OfferPending(uint256 offerId);
    error OfferNotFound(uint256 offerId);
    error NotOfferParty(uint256 offerId);
    error BountyTooLow(uint256 offered, uint256 minimum);
    error WrongBounty(uint256 expected, uint256 received);

    error CriticalCannotBeChained();
    error WrongChainLength(uint256 expected, uint256 received);
    error ChainMismatch(uint256 tokenId);

    error NothingToWithdraw();
    error WithdrawalFailed();

    // --------------------------------------------------------------------- Modificateurs

    /// @dev Contrainte « cooldown » : bloque puis redémarre le compteur de l'appelant.
    modifier respectsCooldown() {
        uint256 readyAt = cooldownEndsAt(msg.sender);
        if (block.timestamp < readyAt) revert CooldownActive(readyAt);
        _lastActionAt[msg.sender] = block.timestamp;
        _;
    }

    modifier onlyReportOwner(uint256 tokenId) {
        _requireReportOwner(tokenId);
        _;
    }

    constructor(address admin, ReportRenderer renderer_) ERC721("Embargo Report", "EMB") {
        renderer = renderer_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // --------------------------------------------------------------------- Annuaire

    /// @notice Enregistre un CERT ou un éditeur vérifié. Seul pouvoir de l'administrateur.
    function registerOrganization(address account, bytes32 role, string calldata name)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (role != CERT_ROLE && role != VENDOR_ROLE) revert InvalidRole();
        _requireText(name);
        if (bytes(_organizationNames[account]).length == 0) _organizationAccounts.push(account);
        _organizationNames[account] = name;
        _grantRole(role, account);
        emit OrganizationRegistered(account, role, name);
    }

    /// @notice Publie la clé publique qui servira à chiffrer les rapports envoyés à l'appelant.
    function publishEncryptionKey(bytes32 key) external {
        if (key == bytes32(0)) revert InvalidEncryptionKey();
        encryptionKeyOf[msg.sender] = key;
        emit EncryptionKeyPublished(msg.sender, key);
    }

    /// @notice L'éditeur affiche sa prime pour chaque niveau. Le montant n'est jamais négocié,
    ///         ce qui évite qu'un rapport serve de moyen de pression.
    function setBountyGrid(uint256[4] calldata grid) external onlyRole(VENDOR_ROLE) {
        _bountyGrids[msg.sender] = grid;
        emit BountyGridUpdated(msg.sender, grid);
    }

    // --------------------------------------------------------------------- Dépôt

    /// @notice Étape 1 : enregistre une empreinte qui ne révèle rien, mais qui fixe la date.
    /// @param commitment Résultat de computeCommitment.
    function commitReport(bytes32 commitment) external {
        if (commitments[commitment] != 0) revert CommitmentAlreadyExists();
        commitments[commitment] = block.timestamp;
        emit ReportCommitted(commitment);
    }

    /// @notice Étape 2 : révèle l'engagement et crée le token.
    /// @dev L'empreinte contient l'adresse du chercheur : recopier la transaction d'un autre
    ///      ne donne aucun droit sur son antériorité.
    function submitReport(
        string calldata name,
        string calldata product,
        Severity severity,
        string calldata cid,
        bytes32 salt
    ) external respectsCooldown returns (uint256 tokenId) {
        _requireText(name);
        _requireText(product);
        _requireFreeSlot(msg.sender);

        bytes32 commitment = computeCommitment(msg.sender, cid, salt);
        uint256 committedAt = commitments[commitment];
        if (committedAt == 0) revert CommitmentNotFound();
        if (block.timestamp < committedAt + MIN_COMMIT_AGE) {
            revert CommitmentTooRecent(committedAt + MIN_COMMIT_AGE);
        }
        if (block.timestamp > committedAt + MAX_COMMIT_AGE) {
            revert CommitmentExpired(committedAt + MAX_COMMIT_AGE);
        }
        delete commitments[commitment];

        tokenId = _createReport(msg.sender, name, cid);
        Report storage report = _reports[tokenId];
        report.product = product;
        report.reporter = msg.sender;
        report.severity = severity;
        report.committedAt = uint64(committedAt);
        report.embargoUntil = uint64(block.timestamp + DISCLOSURE_DELAY);
        emit ReportSubmitted(tokenId, msg.sender, severity, cid);
    }

    // --------------------------------------------------------------------- Triage

    /// @notice Le CERT confirme la faille et fixe son niveau. Possible une seule fois,
    ///         y compris pendant le verrou, qui est fait pour cela.
    function triage(uint256 tokenId, Severity severity) external onlyRole(CERT_ROLE) onlyReportOwner(tokenId) {
        _requireNoOffer(tokenId);
        Report storage report = _reports[tokenId];
        if (report.status != Status.Submitted) revert AlreadyTriaged(tokenId);
        emit ReportTriaged(tokenId, msg.sender, report.severity, severity);
        report.severity = severity;
        report.status = Status.Triaged;
    }

    /// @notice Écarte un rapport : par le CERT s'il n'est pas recevable,
    ///         ou par le chercheur tant qu'il ne l'a pas transmis.
    function dismiss(uint256 tokenId) external onlyReportOwner(tokenId) {
        _requireNoOffer(tokenId);
        Report storage report = _reports[tokenId];
        bool byCert = hasRole(CERT_ROLE, msg.sender) && report.status == Status.Submitted;
        if (!byCert && msg.sender != report.reporter) revert DismissalNotAllowed(tokenId);
        _closeReport(tokenId, Status.Dismissed, "");
    }

    // --------------------------------------------------------------------- Échanges

    /// @notice Propose de transmettre un rapport à un CERT, ou à un éditeur contre sa prime.
    /// @param minBounty Prime minimale acceptée : protège si l'éditeur baisse sa grille
    ///                  juste avant l'inclusion de la transaction.
    /// @param encryptedKey Clé de lecture du rapport, chiffrée pour le destinataire.
    function proposeTransfer(uint256 tokenId, address to, uint256 minBounty, bytes calldata encryptedKey)
        external
        respectsCooldown
        onlyReportOwner(tokenId)
        returns (uint256 offerId)
    {
        if (to == msg.sender) revert SelfOffer();
        uint256 bounty = 0;
        if (hasRole(VENDOR_ROLE, to)) {
            if (!hasRole(CERT_ROLE, msg.sender)) revert OnlyCertCanTransmitToVendor();
            _requireTriaged(tokenId);
            bounty = _bountyGrids[to][uint256(_reports[tokenId].severity)];
        } else if (!hasRole(CERT_ROLE, to)) {
            revert RecipientNotVerified(to);
        }
        if (bounty < minBounty) revert BountyTooLow(bounty, minBounty);
        offerId = _createOffer(tokenId, to, 0, bounty, encryptedKey);
    }

    /// @notice Propose à un autre CERT d'échanger deux rapports triés, par exemple par spécialité.
    function proposeSwap(uint256 tokenId, uint256 requestedTokenId, bytes calldata encryptedKey)
        external
        respectsCooldown
        onlyReportOwner(tokenId)
        returns (uint256 offerId)
    {
        address to = _ownerOf(requestedTokenId);
        if (to == address(0)) revert UnknownReport(requestedTokenId);
        if (to == msg.sender) revert SelfOffer();
        _requireSwapRules(tokenId, msg.sender, requestedTokenId, to);
        offerId = _createOffer(tokenId, to, requestedTokenId, 0, encryptedKey);
    }

    /// @notice Accepte une offre. Le rapport ne bouge jamais sans l'accord du destinataire :
    ///         sinon, on pourrait saturer ses 4 places avec des rapports indésirables.
    /// @param encryptedKey Pour un échange : clé du rapport cédé, chiffrée pour l'autre partie.
    ///                     Vide pour une simple transmission.
    function acceptOffer(uint256 offerId, bytes calldata encryptedKey) external payable respectsCooldown {
        Offer memory offer = _requireOffer(offerId);
        if (msg.sender != offer.to) revert NotOfferParty(offerId);
        if (msg.value != offer.bounty) revert WrongBounty(offer.bounty, msg.value);

        _deleteOffer(offerId, offer.tokenId);

        if (offer.requestedTokenId == 0) {
            if (!hasRole(CERT_ROLE, offer.to) && !hasRole(VENDOR_ROLE, offer.to)) {
                revert RecipientNotVerified(offer.to);
            }
            _requireFreeSlot(offer.to);
            _handOver(offer.tokenId, offer.from, offer.to, offer.createdBlock);
            _creditBounty(offer.tokenId, msg.value);
        } else {
            _requireReportOwner(offer.requestedTokenId);
            _requireMovable(offer.requestedTokenId);
            _requireSwapRules(offer.tokenId, offer.from, offer.requestedTokenId, offer.to);
            // Un pour un : le nombre de rapports détenus par chacun ne change pas.
            _handOver(offer.tokenId, offer.from, offer.to, offer.createdBlock);
            _handOver(offer.requestedTokenId, offer.to, offer.from, uint64(block.number));
            _shareAccessKey(offer.requestedTokenId, offer.from, encryptedKey);
        }
        emit OfferAccepted(offerId);
    }

    /// @notice Annule une offre (émetteur) ou la refuse (destinataire).
    function cancelOffer(uint256 offerId) external {
        Offer memory offer = _requireOffer(offerId);
        if (msg.sender != offer.from && msg.sender != offer.to) revert NotOfferParty(offerId);
        _deleteOffer(offerId, offer.tokenId);
        emit OfferCancelled(offerId, msg.sender);
    }

    // --------------------------------------------------------------------- Conversion

    /// @notice Fusionne des failles de même niveau, enchaînées sur un même produit, en une faille
    ///         du niveau supérieur : 3 faibles, 2 moyennes ou 2 élevées.
    /// @dev La valeur est conservée (3×1=3, 2×3=6, 2×6=12) : la conversion ne crée rien.
    ///      Le nombre d'éléments est borné à 3, donc le coût en gas de la boucle aussi.
    function chainReports(uint256[] calldata tokenIds, string calldata name, string calldata cid)
        external
        respectsCooldown
        onlyRole(CERT_ROLE)
        returns (uint256 newTokenId)
    {
        _requireText(name);
        if (tokenIds.length == 0) revert WrongChainLength(2, 0);
        Report storage first = _reports[tokenIds[0]];
        Severity level = first.severity;
        if (level == Severity.Critical) revert CriticalCannotBeChained();
        if (tokenIds.length != chainLength(level)) {
            revert WrongChainLength(chainLength(level), tokenIds.length);
        }

        (uint64 committedAt, uint64 embargoUntil) = _absorbParts(tokenIds, first, level);

        newTokenId = _createReport(msg.sender, name, cid);
        Report storage merged = _reports[newTokenId];
        merged.product = first.product;
        merged.reporter = first.reporter;
        merged.severity = Severity(uint8(level) + 1);
        merged.status = Status.Triaged;
        merged.committedAt = committedAt;
        merged.embargoUntil = embargoUntil;
        merged.parents = tokenIds;
        emit ReportsChained(newTokenId, tokenIds, merged.severity);
    }

    /// @dev Vérifie et brûle chaque rapport fusionné. Le plus ancien l'emporte pour les dates :
    ///      fusionner ne repousse ni l'antériorité ni la fin de l'embargo.
    function _absorbParts(uint256[] calldata tokenIds, Report storage first, Severity level)
        private
        returns (uint64 committedAt, uint64 embargoUntil)
    {
        bytes32 productHash = keccak256(bytes(first.product));
        committedAt = type(uint64).max;
        embargoUntil = type(uint64).max;

        uint256 length = tokenIds.length;
        for (uint256 i = 0; i < length; ++i) {
            uint256 tokenId = tokenIds[i];
            _requireReportOwner(tokenId);
            _requireMovable(tokenId);
            _requireTriaged(tokenId);

            Report storage part = _reports[tokenId];
            bool sameOrigin = part.reporter == first.reporter && keccak256(bytes(part.product)) == productHash;
            if (part.severity != level || !sameOrigin) revert ChainMismatch(tokenId);

            if (part.committedAt < committedAt) committedAt = part.committedAt;
            if (part.embargoUntil < embargoUntil) embargoUntil = part.embargoUntil;
            _closeReport(tokenId, Status.Merged, "");
        }
    }

    // --------------------------------------------------------------------- Clôture

    /// @notice L'éditeur a corrigé : il publie son avis et libère une place.
    function closeAsFixed(uint256 tokenId, string calldata advisoryCid)
        external
        respectsCooldown
        onlyRole(VENDOR_ROLE)
        onlyReportOwner(tokenId)
    {
        _requireMovable(tokenId);
        _requireCid(advisoryCid);
        _closeReport(tokenId, Status.Fixed, advisoryCid);
    }

    /// @notice Passé l'embargo, le chercheur peut publier même si l'éditeur ou le CERT ne répond pas.
    function disclose(uint256 tokenId, string calldata advisoryCid) external {
        if (_ownerOf(tokenId) == address(0)) revert UnknownReport(tokenId);
        Report storage report = _reports[tokenId];
        if (msg.sender != report.reporter) revert NotReporter(tokenId);
        if (block.timestamp < report.embargoUntil) revert EmbargoNotOver(report.embargoUntil);
        _requireCid(advisoryCid);

        uint256 offerId = _activeOfferOf[tokenId];
        if (offerId != 0) {
            _deleteOffer(offerId, tokenId);
            emit OfferCancelled(offerId, msg.sender);
        }
        _closeReport(tokenId, Status.Disclosed, advisoryCid);
    }

    /// @notice Le chercheur retire lui-même ses primes (paiement « pull »).
    /// @dev Ordre Checks-Effects-Interactions, doublé de nonReentrant.
    function withdrawBounty() external nonReentrant {
        uint256 amount = pendingBounties[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingBounties[msg.sender] = 0;
        emit BountyWithdrawn(msg.sender, amount);
        (bool success,) = msg.sender.call{value: amount}("");
        if (!success) revert WithdrawalFailed();
    }

    // --------------------------------------------------------------------- Lectures

    /// @notice Empreinte à passer à commitReport.
    function computeCommitment(address reporter, string calldata cid, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(reporter, cid, salt));
    }

    /// @notice Valeur d'un niveau. Trois faibles valent une moyenne, deux moyennes une élevée, etc.
    function severityValue(Severity severity) public pure returns (uint256) {
        if (severity == Severity.Low) return 1;
        if (severity == Severity.Medium) return 3;
        if (severity == Severity.High) return 6;
        return 12;
    }

    /// @notice Nombre de rapports à fusionner pour passer au niveau supérieur.
    function chainLength(Severity severity) public pure returns (uint256) {
        return severity == Severity.Low ? 3 : 2;
    }

    /// @notice Date à partir de laquelle l'utilisateur peut de nouveau agir (0 s'il n'a jamais agi).
    function cooldownEndsAt(address account) public view returns (uint256) {
        uint256 last = _lastActionAt[account];
        return last == 0 ? 0 : last + COOLDOWN;
    }

    /// @notice Rapport complet, y compris s'il est clos.
    function getReport(uint256 tokenId) external view returns (ReportView memory) {
        _requireKnown(tokenId);
        Report memory report = _reports[tokenId];
        return ReportView({
            id: tokenId,
            owner: _ownerOf(tokenId),
            value: severityValue(report.severity),
            activeOfferId: _activeOfferOf[tokenId],
            data: report
        });
    }

    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return _requireOffer(offerId);
    }

    /// @notice Annuaire des organisations. La liste n'est alimentée que par l'administrateur.
    function getOrganizations() external view returns (Organization[] memory list) {
        uint256 length = _organizationAccounts.length;
        list = new Organization[](length);
        for (uint256 i = 0; i < length; ++i) {
            address account = _organizationAccounts[i];
            list[i] = Organization({
                account: account,
                name: _organizationNames[account],
                isCert: hasRole(CERT_ROLE, account),
                isVendor: hasRole(VENDOR_ROLE, account),
                encryptionKey: encryptionKeyOf[account],
                bountyGrid: _bountyGrids[account]
            });
        }
    }

    /// @notice Métadonnées au format imposé, y compris pour un rapport clos.
    function metadataJSON(uint256 tokenId) external view returns (string memory) {
        _requireKnown(tokenId);
        Report memory report = _reports[tokenId];
        return renderer.toJSON(report, severityValue(report.severity));
    }

    /// @inheritdoc ERC721
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        Report memory report = _reports[tokenId];
        return renderer.toDataURI(report, severityValue(report.severity));
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721, AccessControl) returns (bool) {
        return super.supportsInterface(interfaceId);
    }

    // --------------------------------------------------------------------- Transferts directs interdits

    /// @dev Un transfert ERC-721 classique contournerait la limite, le cooldown, le verrou et
    ///      l'accord du destinataire. safeTransferFrom passe par transferFrom : il est bloqué aussi.
    function transferFrom(address, address, uint256) public pure override {
        revert DirectTransferDisabled();
    }

    function approve(address, uint256) public pure override {
        revert DirectTransferDisabled();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert DirectTransferDisabled();
    }

    // --------------------------------------------------------------------- Fonctions internes

    /// @dev Séparation des rôles : celui qui évalue une faille ne peut pas être celui qui la paie.
    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        if (
            (role == CERT_ROLE && hasRole(VENDOR_ROLE, account)) || (role == VENDOR_ROLE && hasRole(CERT_ROLE, account))
        ) revert RoleConflict(account);
        return super._grantRole(role, account);
    }

    function _createReport(address owner, string calldata name, string calldata cid) private returns (uint256 tokenId) {
        _requireCid(cid);
        bytes32 cidHash = keccak256(bytes(cid));
        if (_usedCids[cidHash]) revert DuplicateDocument();
        _usedCids[cidHash] = true;

        tokenId = ++reportCount;
        Report storage report = _reports[tokenId];
        report.name = name;
        report.hash = cid;
        report.createdAt = uint64(block.timestamp);
        report.lastTransferAt = uint64(block.timestamp);
        report.lockedUntil = uint64(block.timestamp + ACQUISITION_LOCK);
        // _mint et non _safeMint : aucun appel externe, donc aucune prise pour une réentrance.
        _mint(owner, tokenId);
    }

    function _createOffer(
        uint256 tokenId,
        address to,
        uint256 requestedTokenId,
        uint256 bounty,
        bytes calldata encryptedKey
    ) private returns (uint256 offerId) {
        _requireMovable(tokenId);
        offerId = ++offerCount;
        _offers[offerId] = Offer({
            from: msg.sender,
            createdAt: uint64(block.timestamp),
            to: to,
            createdBlock: uint64(block.number),
            tokenId: tokenId,
            requestedTokenId: requestedTokenId,
            bounty: bounty
        });
        _activeOfferOf[tokenId] = offerId;
        emit OfferCreated(offerId, tokenId, to, requestedTokenId, bounty);
        _shareAccessKey(tokenId, to, encryptedKey);
    }

    function _deleteOffer(uint256 offerId, uint256 tokenId) private {
        delete _offers[offerId];
        delete _activeOfferOf[tokenId];
    }

    function _shareAccessKey(uint256 tokenId, address recipient, bytes calldata encryptedKey) private {
        if (encryptionKeyOf[recipient] == bytes32(0)) revert MissingEncryptionKey(recipient);
        if (encryptedKey.length != ENCRYPTED_KEY_LENGTH) revert InvalidEncryptionKey();
        emit AccessKeyShared(tokenId, recipient, encryptedKey);
    }

    /// @dev Change le propriétaire, complète l'historique et pose le verrou.
    function _handOver(uint256 tokenId, address from, address to, uint64 keyBlock) private {
        Report storage report = _reports[tokenId];
        report.previousOwners.push(from);
        report.lastTransferAt = uint64(block.timestamp);
        report.lockedUntil = uint64(block.timestamp + ACQUISITION_LOCK);
        report.keyBlock = keyBlock;
        _transfer(from, to, tokenId);
    }

    /// @dev La prime revient toujours au chercheur, jamais à l'intermédiaire :
    ///      revendre un rapport ne rapporte rien.
    function _creditBounty(uint256 tokenId, uint256 amount) private {
        if (amount == 0) return;
        address reporter = _reports[tokenId].reporter;
        pendingBounties[reporter] += amount;
        emit BountyCredited(tokenId, reporter, amount);
    }

    function _closeReport(uint256 tokenId, Status status, string memory advisoryCid) private {
        Report storage report = _reports[tokenId];
        report.status = status;
        if (bytes(advisoryCid).length != 0) report.advisoryHash = advisoryCid;
        // Une fois le token brûlé, plus rien d'autre n'indiquerait qui a clos le rapport.
        report.previousOwners.push(ownerOf(tokenId));
        _burn(tokenId);
        emit ReportClosed(tokenId, status, advisoryCid);
    }

    function _requireSwapRules(uint256 tokenId, address from, uint256 requestedTokenId, address to) private view {
        if (!hasRole(CERT_ROLE, from) || !hasRole(CERT_ROLE, to)) revert SwapReservedToCerts();
        _requireTriaged(tokenId);
        _requireTriaged(requestedTokenId);
        uint8 a = uint8(_reports[tokenId].severity);
        uint8 b = uint8(_reports[requestedTokenId].severity);
        if ((a > b ? a - b : b - a) > 1) revert SeverityGapTooWide();
    }

    function _requireMovable(uint256 tokenId) private view {
        uint256 unlockAt = _reports[tokenId].lockedUntil;
        if (block.timestamp < unlockAt) revert ReportLocked(tokenId, unlockAt);
        _requireNoOffer(tokenId);
    }

    function _requireNoOffer(uint256 tokenId) private view {
        uint256 offerId = _activeOfferOf[tokenId];
        if (offerId != 0) revert OfferPending(offerId);
    }

    function _requireOffer(uint256 offerId) private view returns (Offer memory offer) {
        offer = _offers[offerId];
        if (offer.from == address(0)) revert OfferNotFound(offerId);
    }

    function _requireReportOwner(uint256 tokenId) private view {
        if (_ownerOf(tokenId) != msg.sender) revert NotReportOwner(tokenId);
    }

    function _requireTriaged(uint256 tokenId) private view {
        if (_reports[tokenId].status != Status.Triaged) revert NotTriaged(tokenId);
    }

    function _requireKnown(uint256 tokenId) private view {
        if (tokenId == 0 || tokenId > reportCount) revert UnknownReport(tokenId);
    }

    /// @dev Contrainte « limite de possession ».
    function _requireFreeSlot(address account) private view {
        if (balanceOf(account) >= MAX_OPEN_REPORTS) revert OpenReportLimitReached(account);
    }

    function _requireText(string calldata text) private pure {
        uint256 length = bytes(text).length;
        if (length == 0 || length > MAX_TEXT_LENGTH) revert InvalidText();
    }

    function _requireCid(string calldata cid) private pure {
        uint256 length = bytes(cid).length;
        if (length < MIN_CID_LENGTH || length > MAX_CID_LENGTH) revert InvalidCid();
    }
}
