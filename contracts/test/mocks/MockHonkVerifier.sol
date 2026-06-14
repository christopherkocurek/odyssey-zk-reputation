// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IHonkVerifier} from "../../src/IHonkVerifier.sol";

/// @notice Test-only mock verifier. Returns `shouldPass` regardless of proof content.
///         Flip to false to simulate a bad proof.
contract MockHonkVerifier is IHonkVerifier {
    bool public shouldPass = true;

    function setShouldPass(bool v) external {
        shouldPass = v;
    }

    function verify(bytes calldata, bytes32[] calldata) external view override returns (bool) {
        return shouldPass;
    }
}
