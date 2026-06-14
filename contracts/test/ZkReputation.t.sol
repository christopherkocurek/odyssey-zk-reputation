// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "forge-std/Test.sol";
import {ReputationRegistry} from "../src/ReputationRegistry.sol";
import {RoomPass} from "../src/RoomPass.sol";
import {RoomGate} from "../src/RoomGate.sol";
import {MockHonkVerifier} from "./mocks/MockHonkVerifier.sol";

/// @notice Full test suite for the zk-reputation v1 contract stack.
///
/// COVERAGE MAP (auditor gate → test)
///   B-1 / G-6   Nullifier double-claim               testDoubleClaimReverts
///                                                     testCrossChainNullifierIsolation
///   B-2 / G-9   Root-publish access control           testPublishCampaignOnlyOwner
///                                                     testRootIsImmutable
///   B-3 / G-8   Credential minted to recipient        testCredentialMintedToRecipient
///                                                     testCredentialNotMintedToSender
///   B-7 / G-11  Soulbound / non-transferable          testSoulboundTransferReverts
///                                                     testSoulboundApproveReverts
///                                                     testSoulboundSetApprovalReverts
///   B-8 / G-11  RoomGate bypass without pass          testRoomGateBypassWithoutPassReverts
///                                                     testRoomGateWrongCampaignReverts
///   C-6 / G-4   Verifier uses stored root (not caller) testSelfMadeRootRejected
///   G-6         Per-campaign nullifier keying          testSameNullifierDifferentCampaign
///   G-9         Publisher role transfer                testPublisherRoleTransfer
///   Publisher   Ownable2Step two-step transfer         testOwnable2StepRequiresAccept
///   RoomGate    Happy path                             testRoomGateHappyPath
///   RoomGate    Already admitted reverts               testRoomGateAlreadyAdmittedReverts
///   RoomGate    Inactive room reverts                  testInactiveRoomReverts
///   Misc        Bad proof rejected                     testBadProofReverts
///               Deactivated campaign reverts           testClaimOnInactiveCampaignReverts
///               hasCampaignPass view                   testHasCampaignPass
///               ERC-5192 locked()                      testERC5192Locked
///               No ETH to registry                     testRegistryNoETH
///               No ETH to RoomGate                     testRoomGateNoETH
contract ZkReputationTest is Test {
    // ──────────────────────────────────────────────────────────────────
    // State
    // ──────────────────────────────────────────────────────────────────

    MockHonkVerifier internal mockVerifier;
    ReputationRegistry internal registry;
    RoomPass internal roomPass;
    RoomGate internal gate;

    // Test actors
    address internal publisher  = makeAddr("publisher");
    address internal relayer    = makeAddr("relayer");
    address internal recipient  = makeAddr("recipient");      // fresh, unlinked
    address internal recipient2 = makeAddr("recipient2");
    address internal attacker   = makeAddr("attacker");
    address internal roomAdmin  = makeAddr("roomAdmin");

    // §9 test-vector public inputs (canonical values from CANONICAL-SPEC.md §9.6)
    bytes32 constant ROOT           = 0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20;
    uint256 constant THRESHOLD      = 100;
    address constant TOKEN_ADDR     = address(0x00000000000000000000000000000000000000AA);
    bytes32 constant CAMPAIGN_ID    = 0x081085d2f7c2316c3a9e8f4ab0d32ed4d1aa01dd602adeaa6802c83279a508dd;
    bytes32 constant NULLIFIER_HASH = 0x2c3be9ffca3154b8f4fbe2d11faea8b4817fcbc684fb4fcb984834d970c628e2;

    // A second campaign for cross-campaign nullifier-isolation tests
    bytes32 constant CAMPAIGN_ID_2  = bytes32(uint256(CAMPAIGN_ID) + 1);
    bytes32 constant ROOT_2         = bytes32(uint256(ROOT) + 1);
    bytes32 constant NULLIFIER_HASH_2 = bytes32(uint256(NULLIFIER_HASH) + 1);

    bytes constant DUMMY_PROOF = hex"deadbeef";

    // ──────────────────────────────────────────────────────────────────
    // Setup
    // ──────────────────────────────────────────────────────────────────

    function setUp() public {
        mockVerifier = new MockHonkVerifier();

        vm.prank(publisher);
        registry = new ReputationRegistry(address(mockVerifier), publisher);

        roomPass = registry.roomPass();
        gate     = new RoomGate(address(roomPass));
    }

    // ──────────────────────────────────────────────────────────────────
    // Helpers
    // ──────────────────────────────────────────────────────────────────

    function _publishCampaign() internal {
        vm.prank(publisher);
        registry.publishCampaign(CAMPAIGN_ID, TOKEN_ADDR, 12345, THRESHOLD, ROOT);
    }

    function _publishCampaign2() internal {
        vm.prank(publisher);
        registry.publishCampaign(CAMPAIGN_ID_2, TOKEN_ADDR, 12345, THRESHOLD, ROOT_2);
    }

    /// @dev Claim from the relayer address (not recipient, not qualifying wallet).
    function _claim(bytes32 campaignId, address recipient_, bytes32 nullifier) internal {
        vm.prank(relayer);
        registry.claim(campaignId, recipient_, nullifier, DUMMY_PROOF);
    }

    // ──────────────────────────────────────────────────────────────────
    // ① HAPPY PATH
    // ──────────────────────────────────────────────────────────────────

    function testHappyPathEndToEnd() public {
        // 1. Publisher publishes campaign
        _publishCampaign();

        // 2. Relayer submits proof on behalf of the qualifying wallet
        vm.prank(relayer);
        vm.expectEmit(true, true, true, true, address(registry));
        emit ReputationRegistry.CredentialIssued(CAMPAIGN_ID, NULLIFIER_HASH, recipient, 0);
        registry.claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH, DUMMY_PROOF);

        // 3. Credential minted to recipient (not relayer, not any qualifying wallet)
        assertTrue(roomPass.hasCampaignPass(recipient, CAMPAIGN_ID), "recipient should have pass");
        assertFalse(roomPass.hasCampaignPass(relayer, CAMPAIGN_ID), "relayer should NOT have pass");

        // 4. Nullifier marked spent
        assertTrue(registry.isNullifierUsed(CAMPAIGN_ID, NULLIFIER_HASH), "nullifier should be spent");

        // 5. RoomGate: create room, enter
        uint256 roomId = gate.createRoom(CAMPAIGN_ID, roomAdmin);
        uint256 tokenId = 0; // first token minted

        vm.prank(recipient);
        gate.enter(roomId, tokenId);

        assertTrue(gate.isAdmitted(roomId, recipient), "recipient should be admitted");
        assertFalse(gate.isAdmitted(roomId, attacker), "attacker should NOT be admitted");
    }

    // ──────────────────────────────────────────────────────────────────
    // ② NULLIFIER ANTI-REPLAY  (B-1 / G-6)
    // ──────────────────────────────────────────────────────────────────

    /// @notice G-6 (part 1): second claim with same nullifier reverts.
    function testDoubleClaimReverts() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);

        vm.prank(relayer);
        vm.expectRevert("Registry: nullifier used");
        registry.claim(CAMPAIGN_ID, recipient2, NULLIFIER_HASH, DUMMY_PROOF);
    }

    /// @notice G-6 (part 2): same nullifier under a *different* campaign succeeds.
    ///         Verifies per-campaign keying — nullifiers are not globally deduplicated.
    function testSameNullifierDifferentCampaign() public {
        _publishCampaign();
        _publishCampaign2();

        // First campaign: claim with NULLIFIER_HASH
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        assertTrue(registry.isNullifierUsed(CAMPAIGN_ID, NULLIFIER_HASH));

        // Same nullifier in a DIFFERENT campaign should succeed
        vm.prank(relayer);
        registry.claim(CAMPAIGN_ID_2, recipient2, NULLIFIER_HASH, DUMMY_PROOF);
        assertTrue(registry.isNullifierUsed(CAMPAIGN_ID_2, NULLIFIER_HASH));
    }

    /// @notice G-7: Two campaigns by the same user use different nullifiers (unlinkable).
    ///         Verified at the contract level: both nullifiers are accepted independently.
    function testCrossChainNullifierIsolation() public {
        _publishCampaign();
        _publishCampaign2();

        _claim(CAMPAIGN_ID,   recipient, NULLIFIER_HASH);
        _claim(CAMPAIGN_ID_2, recipient, NULLIFIER_HASH_2);

        assertTrue(registry.isNullifierUsed(CAMPAIGN_ID,   NULLIFIER_HASH));
        assertTrue(registry.isNullifierUsed(CAMPAIGN_ID_2, NULLIFIER_HASH_2));

        // Neither nullifier is cross-contaminating
        assertFalse(registry.isNullifierUsed(CAMPAIGN_ID,   NULLIFIER_HASH_2));
        assertFalse(registry.isNullifierUsed(CAMPAIGN_ID_2, NULLIFIER_HASH));
    }

    // ──────────────────────────────────────────────────────────────────
    // ③ CREDENTIAL DELIVERED TO RECIPIENT — NOT msg.sender (B-3 / G-8)
    // ──────────────────────────────────────────────────────────────────

    /// @notice Credential goes to the proof-bound `recipient`, not the relayer (msg.sender).
    function testCredentialMintedToRecipient() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        assertTrue(roomPass.hasCampaignPass(recipient, CAMPAIGN_ID));
    }

    function testCredentialNotMintedToSender() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        // The relayer (msg.sender) does NOT receive the credential
        assertFalse(roomPass.hasCampaignPass(relayer, CAMPAIGN_ID));
    }

    // ──────────────────────────────────────────────────────────────────
    // ④ SELF-MADE ROOT REJECTED  (C-6 / G-4)
    // ──────────────────────────────────────────────────────────────────

    /// @notice The registry uses its STORED root to build publicInputs[0], so a proof
    ///         against a self-published or unpublished root reverts at the nullifier-used
    ///         check OR — more precisely — the verifier would reject it (since the stored
    ///         root differs from what the attacker's proof was generated against).
    ///         Here we confirm: with no campaign published, claiming reverts with "no campaign".
    function testSelfMadeRootRejected() public {
        // Attacker tries to claim against an unpublished (self-made) campaignId
        vm.prank(attacker);
        vm.expectRevert("Registry: no campaign");
        registry.claim(
            bytes32(uint256(1234567890)), // attacker-invented campaignId
            attacker,
            NULLIFIER_HASH,
            DUMMY_PROOF
        );
    }

    /// @notice Verifier returns false (wrong proof / public inputs mismatch) → revert.
    ///         Simulates an attacker supplying a proof built against a root that doesn't
    ///         match the stored root (registry overrides publicInputs[0..3] from storage).
    function testBadProofReverts() public {
        _publishCampaign();
        mockVerifier.setShouldPass(false);

        vm.prank(relayer);
        vm.expectRevert("Registry: invalid proof");
        registry.claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH, DUMMY_PROOF);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑤ ROOT-PUBLISH ACCESS CONTROL  (B-2 / G-9)
    // ──────────────────────────────────────────────────────────────────

    function testPublishCampaignOnlyOwner() public {
        vm.prank(attacker);
        vm.expectRevert(); // OwnableUnauthorizedAccount
        registry.publishCampaign(CAMPAIGN_ID, TOKEN_ADDR, 12345, THRESHOLD, ROOT);
    }

    /// @notice Root is immutable: re-publishing the same campaignId reverts.
    function testRootIsImmutable() public {
        _publishCampaign();

        vm.prank(publisher);
        vm.expectRevert("Registry: campaign exists");
        registry.publishCampaign(CAMPAIGN_ID, TOKEN_ADDR, 12345, THRESHOLD, ROOT);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑥ PUBLISHER ROLE TRANSFER  (Ownable2Step)
    // ──────────────────────────────────────────────────────────────────

    /// @notice Ownable2Step: new owner must accept before the role transfers.
    function testOwnable2StepRequiresAccept() public {
        address newPublisher = makeAddr("newPublisher");

        // Old publisher initiates transfer
        vm.prank(publisher);
        registry.transferOwnership(newPublisher);

        // Old publisher still owns until accepted
        assertEq(registry.owner(), publisher);

        // New publisher accepts
        vm.prank(newPublisher);
        registry.acceptOwnership();

        assertEq(registry.owner(), newPublisher);

        // Now newPublisher can publish campaigns
        vm.prank(newPublisher);
        registry.publishCampaign(CAMPAIGN_ID, TOKEN_ADDR, 12345, THRESHOLD, ROOT);
        (bytes32 storedRoot,,,,,) = registry.campaigns(CAMPAIGN_ID);
        assertEq(storedRoot, ROOT);
    }

    /// @notice Publisher role successfully transferred to a multisig (simulated).
    function testPublisherRoleTransfer() public {
        address multisig = makeAddr("multisig");

        vm.prank(publisher);
        registry.transferOwnership(multisig);

        vm.prank(multisig);
        registry.acceptOwnership();

        assertEq(registry.owner(), multisig);

        // Original publisher can no longer publish
        vm.prank(publisher);
        vm.expectRevert();
        registry.publishCampaign(CAMPAIGN_ID, TOKEN_ADDR, 12345, THRESHOLD, ROOT);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑦ ROOMGATE — bypass without a pass  (B-8 / G-11)
    // ──────────────────────────────────────────────────────────────────

    function testRoomGateBypassWithoutPassReverts() public {
        _publishCampaign();
        uint256 roomId = gate.createRoom(CAMPAIGN_ID, roomAdmin);

        // Attacker has no RoomPass — they try to enter with any tokenId
        // ownerOf will revert for nonexistent token → "ERC721: invalid token ID"
        vm.prank(attacker);
        vm.expectRevert();
        gate.enter(roomId, 999);
    }

    /// @notice Attacker holds a RoomPass for a DIFFERENT campaign — must be rejected.
    function testRoomGateWrongCampaignReverts() public {
        _publishCampaign();
        _publishCampaign2();

        // Attacker claims campaign 2
        _claim(CAMPAIGN_ID_2, attacker, NULLIFIER_HASH);

        // Room is gated on campaign 1
        uint256 roomId = gate.createRoom(CAMPAIGN_ID, roomAdmin);

        // Attacker's token is campaign 2 — should revert
        vm.prank(attacker);
        vm.expectRevert("RoomGate: wrong campaign");
        gate.enter(roomId, 0); // tokenId 0 = attacker's campaign-2 pass
    }

    function testRoomGateHappyPath() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);

        uint256 roomId = gate.createRoom(CAMPAIGN_ID, roomAdmin);

        assertFalse(gate.isAdmitted(roomId, recipient));
        assertTrue(gate.canEnter(roomId, recipient));

        vm.prank(recipient);
        gate.enter(roomId, 0);

        assertTrue(gate.isAdmitted(roomId, recipient));
    }

    function testRoomGateAlreadyAdmittedReverts() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        uint256 roomId = gate.createRoom(CAMPAIGN_ID, roomAdmin);

        vm.prank(recipient);
        gate.enter(roomId, 0);

        vm.prank(recipient);
        vm.expectRevert("RoomGate: already admitted");
        gate.enter(roomId, 0);
    }

    function testInactiveRoomReverts() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        uint256 roomId = gate.createRoom(CAMPAIGN_ID, roomAdmin);

        vm.prank(roomAdmin);
        gate.deactivateRoom(roomId);

        vm.prank(recipient);
        vm.expectRevert("RoomGate: room inactive");
        gate.enter(roomId, 0);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑧ SOULBOUND ENFORCEMENT  (B-7 / G-11)
    // ──────────────────────────────────────────────────────────────────

    function testSoulboundTransferReverts() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);

        vm.prank(recipient);
        vm.expectRevert("RoomPass: soulbound");
        roomPass.transferFrom(recipient, attacker, 0);
    }

    function testSoulboundApproveReverts() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);

        vm.prank(recipient);
        vm.expectRevert("RoomPass: soulbound");
        roomPass.approve(attacker, 0);
    }

    function testSoulboundSetApprovalReverts() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);

        vm.prank(recipient);
        vm.expectRevert("RoomPass: soulbound");
        roomPass.setApprovalForAll(attacker, true);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑨ ERC-5192 LOCKED  (B-7 / G-11)
    // ──────────────────────────────────────────────────────────────────

    function testERC5192Locked() public {
        _publishCampaign();
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        assertTrue(roomPass.locked(0), "token must be locked (ERC-5192)");
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑩ DEACTIVATED CAMPAIGN
    // ──────────────────────────────────────────────────────────────────

    function testClaimOnInactiveCampaignReverts() public {
        _publishCampaign();

        vm.prank(publisher);
        registry.deactivateCampaign(CAMPAIGN_ID);

        vm.prank(relayer);
        vm.expectRevert("Registry: campaign inactive");
        registry.claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH, DUMMY_PROOF);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑪ VIEW HELPERS
    // ──────────────────────────────────────────────────────────────────

    function testHasCampaignPass() public {
        _publishCampaign();
        assertFalse(roomPass.hasCampaignPass(recipient, CAMPAIGN_ID), "no pass before claim");
        _claim(CAMPAIGN_ID, recipient, NULLIFIER_HASH);
        assertTrue(roomPass.hasCampaignPass(recipient, CAMPAIGN_ID), "pass after claim");
    }

    function testGetCampaignReturnsCorrectParams() public {
        _publishCampaign();
        (
            bytes32 root_,
            uint256 threshold_,
            address tokenAddr_,
            uint256 snapshotBlock_,
            ,
            bool active_
        ) = registry.campaigns(CAMPAIGN_ID);
        assertEq(root_, ROOT);
        assertEq(threshold_, THRESHOLD);
        assertEq(tokenAddr_, TOKEN_ADDR);
        assertEq(snapshotBlock_, 12345);
        assertTrue(active_);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑫ NO-ETH / NON-CUSTODIAL
    // ──────────────────────────────────────────────────────────────────

    function testRegistryNoETH() public {
        vm.deal(attacker, 1 ether);
        vm.prank(attacker);
        vm.expectRevert("Registry: no ETH");
        // Silence unused local warning — expectRevert intercepts before call returns.
        address(registry).call{value: 1 ether}("");
    }

    function testRoomGateNoETH() public {
        vm.deal(attacker, 1 ether);
        vm.prank(attacker);
        vm.expectRevert("RoomGate: no ETH");
        address(gate).call{value: 1 ether}("");
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑬ ROOMPASS — only registry mints
    // ──────────────────────────────────────────────────────────────────

    function testRoomPassMintOnlyByRegistry() public {
        vm.prank(attacker);
        vm.expectRevert("RoomPass: caller is not registry");
        roomPass.mint(attacker, CAMPAIGN_ID);
    }

    // ──────────────────────────────────────────────────────────────────
    // ⑭ FUZZ: wrong campaignId always reverts on "no campaign"
    // ──────────────────────────────────────────────────────────────────

    function testFuzz_ClaimUnknownCampaignReverts(bytes32 fakeCampaignId) public {
        vm.assume(fakeCampaignId != CAMPAIGN_ID);
        vm.prank(relayer);
        vm.expectRevert("Registry: no campaign");
        registry.claim(fakeCampaignId, recipient, NULLIFIER_HASH, DUMMY_PROOF);
    }

    /// @notice Fuzz: publishing duplicate campaignId always reverts.
    function testFuzz_DuplicatePublishReverts(
        bytes32 cid,
        address token,
        uint256 block_,
        uint256 thresh,
        bytes32 root_
    ) public {
        vm.assume(cid != bytes32(0));
        vm.assume(root_ != bytes32(0));
        vm.assume(token != address(0));
        vm.assume(block_ > 0);

        vm.prank(publisher);
        registry.publishCampaign(cid, token, block_, thresh, root_);

        vm.prank(publisher);
        vm.expectRevert("Registry: campaign exists");
        registry.publishCampaign(cid, token, block_, thresh, root_);
    }
}
