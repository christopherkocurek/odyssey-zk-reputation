// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHonkVerifier} from "./IHonkVerifier.sol";
import {RoomPass} from "./RoomPass.sol";

/// @title ReputationRegistry
/// @notice On-chain backbone of the Odyssey zk-reputation system (v1).
///
/// ARCHITECTURE SUMMARY
///   - A "campaign" pairs a token snapshot (T, N, X) with an immutable Merkle root R.
///   - Anyone who held ≥X of T at block N can generate a client-side Noir/UltraHonk proof.
///   - `claim()` receives the proof + caller-supplied (recipient, nullifierHash) and:
///       1. Loads (root, threshold, tokenAddr, campaignId) from OWN storage (never caller). §C-6
///       2. Constructs the 6-element public-input array per §6.1 canonical order.
///       3. Calls HonkVerifier.verify(proof, publicInputs).
///       4. Checks + marks the nullifier (anti-replay). §B-1
///       5. Mints a soulbound RoomPass to `recipient` (NOT msg.sender). §B-3 / §P-1
///   - Campaigns are immutable once published (root cannot be overwritten). §B-2
///   - Publisher role is TRANSFERABLE to a multisig via Ownable2Step. §R-4
///   - Verifier address is immutable at deploy for v1. §B-4 / §R-4
///   - Non-upgradeable. §B-5
///
/// PUBLIC-INPUT ARRAY (§6.1 CANONICAL ORDER — LOCKED)
///   [0] root          — registry storage
///   [1] threshold     — registry storage
///   [2] tokenAddr     — registry storage (160-bit addr as Fr)
///   [3] campaignId    — registry storage (Poseidon2-chain, §6.4)
///   [4] recipient     — caller-supplied, proof-bound
///   [5] nullifierHash — caller-supplied, proof-bound, anti-replayed
///
/// CAMPAIGN-ID DERIVATION (§6.4)
///   campaignId is the 5-step Poseidon2-chain folding of
///   (chainId, registry, tokenAddr, snapshotBlock, threshold, roomId).
///   It is computed OFF-CHAIN by the publisher and supplied as a parameter.
///   The registry stores it as-is — it is the *same* Fr value used inside the circuit.
///   (O-3 recommendation: unify storage key and in-circuit value — done here.)
///
/// RELAYER / META-TX (EIP-2771 light pattern)
///   `claim()` is intentionally callable by ANY account (typically a relayer).
///   The qualifying wallet NEVER sends the claim tx — that wallet is kept off-chain.
///   The recipient (fresh, unlinked address) is committed inside the Noir proof (§7.5).
///   A relayer cannot redirect the credential because changing `recipient` invalidates
///   the proof. The relayer's only power is liveness: it can refuse to relay, but it
///   cannot forge or redirect a credential. Trust assumption: LIVENESS ONLY (not safety).
///
/// NON-CUSTODIAL
///   No ETH, no ERC-20 balances held. No receive/fallback. No withdrawals.
contract ReputationRegistry is Ownable2Step, ReentrancyGuard {
    // ──────────────────────────────────────────────────────────────────
    // Structs
    // ──────────────────────────────────────────────────────────────────

    struct Campaign {
        bytes32 root;           // Merkle root R (immutable once set)
        uint256 threshold;      // minimum balance X (base units)
        address tokenAddr;      // ERC-20 token T
        uint256 snapshotBlock;  // block N of the snapshot
        uint64  publishedAt;    // block.timestamp at publication
        bool    active;         // can deactivate; cannot delete
    }

    // ──────────────────────────────────────────────────────────────────
    // Storage
    // ──────────────────────────────────────────────────────────────────

    /// @notice The UltraHonk Solidity verifier (immutable for v1).
    IHonkVerifier public immutable verifier;

    /// @notice The soulbound credential NFT (immutable for v1).
    RoomPass public immutable roomPass;

    /// @notice Campaign storage keyed by the Poseidon2-chain campaignId (§6.4).
    mapping(bytes32 campaignId => Campaign) public campaigns;

    /// @notice Per-campaign nullifier registry. Keyed by (campaignId, nullifierHash).
    ///         Two campaigns share nullifier-space isolation — the same claimSecret
    ///         produces different nullifiers per campaign (domain-separated by campaignId).
    ///         §B-1, §G-6, §G-7.
    mapping(bytes32 campaignId => mapping(bytes32 nullifierHash => bool)) public usedNullifier;

    // ──────────────────────────────────────────────────────────────────
    // Events
    // ──────────────────────────────────────────────────────────────────

    event CampaignPublished(
        bytes32 indexed campaignId,
        address indexed tokenAddr,
        uint256         snapshotBlock,
        uint256         threshold,
        bytes32         root,
        address         publisher
    );

    event CredentialIssued(
        bytes32 indexed campaignId,
        bytes32 indexed nullifierHash,
        address indexed recipient,
        uint256         tokenId
    );

    event CampaignDeactivated(bytes32 indexed campaignId);

    // ──────────────────────────────────────────────────────────────────
    // Constructor
    // ──────────────────────────────────────────────────────────────────

    /// @param verifier_    Address of the deployed HonkVerifier (immutable).
    /// @param publisher_   Initial root-publisher (typically an EOA for testing;
    ///                     transfer to multisig via transferOwnership / Ownable2Step).
    constructor(address verifier_, address publisher_) Ownable(publisher_) {
        require(verifier_ != address(0), "Registry: zero verifier");
        verifier = IHonkVerifier(verifier_);
        roomPass = new RoomPass(address(this));
    }

    // ──────────────────────────────────────────────────────────────────
    // Root publication (publisher-only)
    // ──────────────────────────────────────────────────────────────────

    /// @notice Publish a new campaign. Immutable once set. §B-2, §G-9.
    /// @dev    `campaignId` MUST be the Poseidon2-chain value computed off-chain per §6.4.
    ///         It is also the value the circuit uses as its `campaignId` public input.
    ///         Publishing with a wrong campaignId means valid proofs will fail to verify.
    ///
    /// @param campaignId    Poseidon2-chain domain separator (§6.4). Storage key AND
    ///                      the in-circuit value — they are the same (O-3 resolved).
    /// @param tokenAddr_    ERC-20 token T.
    /// @param snapshotBlock Block N at which balances were frozen.
    /// @param threshold_    Minimum base-unit balance X.
    /// @param root          Merkle root R of the (depth-16) Poseidon2 holder tree.
    function publishCampaign(
        bytes32 campaignId,
        address tokenAddr_,
        uint256 snapshotBlock,
        uint256 threshold_,
        bytes32 root
    ) external onlyOwner {
        require(campaigns[campaignId].root == bytes32(0), "Registry: campaign exists");
        require(root != bytes32(0), "Registry: zero root");
        require(tokenAddr_ != address(0), "Registry: zero token");
        require(snapshotBlock > 0, "Registry: zero snapshot block");

        campaigns[campaignId] = Campaign({
            root: root,
            threshold: threshold_,
            tokenAddr: tokenAddr_,
            snapshotBlock: snapshotBlock,
            publishedAt: uint64(block.timestamp),
            active: true
        });

        emit CampaignPublished(campaignId, tokenAddr_, snapshotBlock, threshold_, root, msg.sender);
    }

    /// @notice Deactivate a campaign. No new claims. Root record is preserved.
    function deactivateCampaign(bytes32 campaignId) external onlyOwner {
        require(campaigns[campaignId].root != bytes32(0), "Registry: no campaign");
        require(campaigns[campaignId].active, "Registry: already inactive");
        campaigns[campaignId].active = false;
        emit CampaignDeactivated(campaignId);
    }

    // ──────────────────────────────────────────────────────────────────
    // Claim (callable by anyone — typically a relayer)
    // ──────────────────────────────────────────────────────────────────

    /// @notice Submit a UltraHonk proof to receive a soulbound RoomPass.
    ///
    /// SECURITY-CRITICAL PROPERTIES:
    ///   §C-6 / §G-4: Registry loads (root, threshold, tokenAddr, campaignId) from
    ///                 OWN storage and builds publicInputs[0..3] itself.
    ///                 Caller NEVER supplies these values.
    ///   §B-1 / §G-6: usedNullifier checked-and-set atomically; per-campaign keying.
    ///   §B-3 / §P-1: Credential minted to `recipient` (proof-bound), not msg.sender.
    ///   §B-6:        Nullifier marked BEFORE external calls (checks-effects-interactions).
    ///   §7.5 / §G-8: `recipient` is a public input constrained inside the proof —
    ///                a relayer/front-runner cannot swap the destination.
    ///
    /// @param campaignId    The campaign to claim against (identifies the stored root).
    /// @param recipient     The fresh, unlinked address that will receive the RoomPass.
    ///                      Must match publicInputs[4] inside the proof.
    /// @param nullifierHash H2(claimSecret, campaignId) as computed in-circuit.
    ///                      Must match publicInputs[5] inside the proof.
    /// @param proof         Raw UltraHonk proof bytes.
    function claim(
        bytes32 campaignId,
        address recipient,
        bytes32 nullifierHash,
        bytes calldata proof
    ) external nonReentrant {
        Campaign storage c = campaigns[campaignId];

        // ── Pre-conditions ────────────────────────────────────────────
        require(c.root != bytes32(0), "Registry: no campaign");
        require(c.active, "Registry: campaign inactive");
        require(recipient != address(0), "Registry: zero recipient");
        require(!usedNullifier[campaignId][nullifierHash], "Registry: nullifier used");

        // ── Build trusted public inputs (§6.1 canonical order) ───────
        // Indices 0-3: from OWN storage (never from caller). §C-6
        // Index 4:     recipient, caller-supplied but proof-bound. §7.5
        // Index 5:     nullifierHash, caller-supplied but proof-bound + deduped.
        bytes32[] memory pub = new bytes32[](6);
        pub[0] = c.root;                                         // root
        pub[1] = bytes32(c.threshold);                           // threshold (Fr encoding)
        pub[2] = bytes32(uint256(uint160(c.tokenAddr)));         // tokenAddr as 160-bit Fr
        pub[3] = campaignId;                                     // in-circuit campaignId == storage key
        pub[4] = bytes32(uint256(uint160(recipient)));           // recipient as 160-bit Fr
        pub[5] = nullifierHash;                                  // nullifierHash

        // ── Verify proof ──────────────────────────────────────────────
        require(verifier.verify(proof, pub), "Registry: invalid proof");

        // ── Checks-Effects-Interactions: mark nullifier BEFORE mint ──
        // §B-6: no reentrancy vector through nullifier — state written first.
        usedNullifier[campaignId][nullifierHash] = true;

        // ── Issue credential to `recipient` (not msg.sender) ─────────
        uint256 tokenId = roomPass.mint(recipient, campaignId);

        emit CredentialIssued(campaignId, nullifierHash, recipient, tokenId);
    }

    // ──────────────────────────────────────────────────────────────────
    // Views
    // ──────────────────────────────────────────────────────────────────

    /// @notice Full campaign struct for a given campaignId.
    function getCampaign(bytes32 campaignId) external view returns (Campaign memory) {
        return campaigns[campaignId];
    }

    /// @notice Whether the campaign exists and is currently active.
    function isCampaignActive(bytes32 campaignId) external view returns (bool) {
        return campaigns[campaignId].active && campaigns[campaignId].root != bytes32(0);
    }

    /// @notice Whether a nullifier has been spent for a given campaign.
    function isNullifierUsed(bytes32 campaignId, bytes32 nullifierHash) external view returns (bool) {
        return usedNullifier[campaignId][nullifierHash];
    }

    // ──────────────────────────────────────────────────────────────────
    // No ETH reception (non-custodial)
    // ──────────────────────────────────────────────────────────────────
    receive() external payable { revert("Registry: no ETH"); }
    fallback() external payable { revert("Registry: no ETH"); }
}
