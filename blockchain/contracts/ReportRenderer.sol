// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Report, Severity, Status} from "./EmbargoTypes.sol";

/// @title Métadonnées JSON d'un rapport
/// @notice Produit le format imposé par le sujet (name, type, value, hash, previousOwners,
///         createdAt, lastTransferAt) à partir de l'état du contrat.
/// @dev Un fichier IPFS est immuable : il ne peut pas contenir previousOwners ni
///      lastTransferAt, qui changent à chaque transfert. Le JSON est donc assemblé ici,
///      et son champ « hash » pointe vers le dossier stocké sur IPFS.
///      Contrat séparé du registre pour que celui-ci reste sous la limite de 24 576 octets
///      imposée par Ethereum. Il ne garde aucun état et n'a aucun pouvoir.
contract ReportRenderer {
    using Strings for uint256;
    using Strings for address;

    /// @notice JSON encodé en base64, au format attendu par les wallets et places de marché.
    function toDataURI(Report calldata report, uint256 value) external pure returns (string memory) {
        return string.concat("data:application/json;base64,", Base64.encode(bytes(_json(report, value))));
    }

    /// @notice Le même JSON, en clair.
    function toJSON(Report calldata report, uint256 value) external pure returns (string memory) {
        return _json(report, value);
    }

    /// @dev Deux morceaux pour rester sous la limite de profondeur de pile de l'EVM.
    function _json(Report memory report, uint256 value) private pure returns (string memory) {
        return string.concat(_required(report, value), _extra(report));
    }

    /// @dev Les champs exigés par le sujet, dans le même ordre.
    function _required(Report memory report, uint256 value) private pure returns (string memory) {
        return string.concat(
            '{"name":"',
            Strings.escapeJSON(report.name),
            '","type":"',
            _severityLabel(report.severity),
            '","value":',
            value.toString(),
            ',"hash":"',
            Strings.escapeJSON(report.hash),
            '","previousOwners":',
            _addresses(report.previousOwners),
            ',"createdAt":',
            uint256(report.createdAt).toString(),
            ',"lastTransferAt":',
            uint256(report.lastTransferAt).toString()
        );
    }

    /// @dev Les attributs propres à notre cas d'usage.
    function _extra(Report memory report) private pure returns (string memory) {
        return string.concat(
            ',"product":"',
            Strings.escapeJSON(report.product),
            '","status":"',
            _statusLabel(report.status),
            '","reporter":"',
            report.reporter.toChecksumHexString(),
            '","committedAt":',
            uint256(report.committedAt).toString(),
            ',"lockedUntil":',
            uint256(report.lockedUntil).toString(),
            ',"embargoUntil":',
            uint256(report.embargoUntil).toString(),
            ',"advisoryHash":"',
            Strings.escapeJSON(report.advisoryHash),
            '"}'
        );
    }

    function _severityLabel(Severity severity) private pure returns (string memory) {
        if (severity == Severity.Low) return "Faible";
        if (severity == Severity.Medium) return "Moyenne";
        if (severity == Severity.High) return unicode"Élevée";
        return "Critique";
    }

    function _statusLabel(Status status) private pure returns (string memory) {
        if (status == Status.Submitted) return "Soumis";
        if (status == Status.Triaged) return unicode"Trié";
        if (status == Status.Merged) return unicode"Fusionné";
        if (status == Status.Dismissed) return unicode"Écarté";
        if (status == Status.Fixed) return unicode"Corrigé";
        return unicode"Divulgué";
    }

    function _addresses(address[] memory list) private pure returns (string memory json) {
        uint256 length = list.length;
        for (uint256 i = 0; i < length; ++i) {
            json = string.concat(json, i == 0 ? '"' : ',"', list[i].toChecksumHexString(), '"');
        }
        json = string.concat("[", json, "]");
    }
}
