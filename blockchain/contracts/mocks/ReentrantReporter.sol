// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

import {EmbargoRegistry} from "../EmbargoRegistry.sol";
import {Severity} from "../EmbargoTypes.sol";

/// @title Chercheur malveillant, réservé aux tests
/// @notice Tente de retirer sa prime plusieurs fois en rappelant withdrawBounty
///         pendant la réception des fonds (schéma de l'attaque de The DAO).
contract ReentrantReporter {
    EmbargoRegistry public immutable registry;
    bool public attacking;
    uint256 public reentrySuccesses;
    uint256 public reentryAttempts;

    constructor(EmbargoRegistry registry_) {
        registry = registry_;
    }

    function commit(string calldata cid, bytes32 salt) external {
        registry.commitReport(registry.computeCommitment(address(this), cid, salt));
    }

    function submit(string calldata name, string calldata product, Severity severity, string calldata cid, bytes32 salt)
        external
    {
        registry.submitReport(name, product, severity, cid, salt);
    }

    function propose(uint256 tokenId, address to, bytes calldata key) external {
        registry.proposeTransfer(tokenId, to, 0, key);
    }

    function attack() external {
        attacking = true;
        registry.withdrawBounty();
        attacking = false;
    }

    receive() external payable virtual {
        if (!attacking) return;
        ++reentryAttempts;
        try registry.withdrawBounty() {
            ++reentrySuccesses;
        } catch {}
    }
}

/// @title Chercheur qui refuse les paiements, réservé aux tests
contract RejectingReporter is ReentrantReporter {
    constructor(EmbargoRegistry registry_) ReentrantReporter(registry_) {}

    function withdraw() external {
        registry.withdrawBounty();
    }

    receive() external payable override {
        revert("paiement refuse");
    }
}
