// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @title RoomPass
/// @notice Soulbound (non-transferable) ERC-721 credential. One per (recipient, campaignId).
///         Implements ERC-5192 minimal soulbound interface: `locked()` returns true for all tokens.
///         Only the ReputationRegistry may mint.
///
/// SOULBOUND ENFORCEMENT
///   transferFrom / safeTransferFrom / approve / setApprovalForAll all revert.
///   The only state-change callable externally is `mint`, restricted to the registry.
///
/// PRIVACY NOTE
///   The recipient is the *fresh, unlinked* address bound in the zk proof public inputs.
///   No qualifying wallet address or balance appears in any event or storage slot here.
contract RoomPass is ERC721 {
    // ── ERC-5192 event ────────────────────────────────────────────────
    event Locked(uint256 indexed tokenId);

    // ── Events ────────────────────────────────────────────────────────
    event RoomPassMinted(
        uint256 indexed tokenId,
        bytes32 indexed campaignId,
        address indexed recipient
    );

    // ── Storage ───────────────────────────────────────────────────────
    address public immutable registry;

    uint256 private _nextTokenId;

    /// @notice campaignId a token was minted for
    mapping(uint256 tokenId => bytes32 campaignId) private _campaignOf;

    /// @notice Whether a (holder, campaignId) has already been minted
    mapping(address holder => mapping(bytes32 campaignId => bool)) private _hasCampaignPass;

    // ── Constructor ───────────────────────────────────────────────────
    constructor(address registry_) ERC721("OdysseyRoomPass", "ORP") {
        require(registry_ != address(0), "RoomPass: zero registry");
        registry = registry_;
    }

    // ── Modifiers ─────────────────────────────────────────────────────
    modifier onlyRegistry() {
        require(msg.sender == registry, "RoomPass: caller is not registry");
        _;
    }

    // ── Mint ──────────────────────────────────────────────────────────
    /// @notice Mint a soulbound pass to `to` for `campaignId`.
    /// @dev    Reverts if `to` already holds a pass for this campaign.
    ///         Only callable by the ReputationRegistry.
    /// @return tokenId The newly minted token ID.
    function mint(address to, bytes32 campaignId) external onlyRegistry returns (uint256 tokenId) {
        require(to != address(0), "RoomPass: zero recipient");
        require(!_hasCampaignPass[to][campaignId], "RoomPass: already claimed");

        tokenId = _nextTokenId++;
        _campaignOf[tokenId] = campaignId;
        _hasCampaignPass[to][campaignId] = true;

        _mint(to, tokenId);

        emit Locked(tokenId);
        emit RoomPassMinted(tokenId, campaignId, to);
    }

    // ── ERC-5192 ──────────────────────────────────────────────────────
    /// @notice All tokens are permanently locked (soulbound). Always returns true.
    function locked(uint256 /*tokenId*/) external pure returns (bool) {
        return true;
    }

    // ── Views ─────────────────────────────────────────────────────────
    /// @notice The campaignId the token was minted for.
    function campaignOf(uint256 tokenId) external view returns (bytes32) {
        require(_ownerOf(tokenId) != address(0), "RoomPass: nonexistent token");
        return _campaignOf[tokenId];
    }

    /// @notice True iff `holder` holds any RoomPass for `campaignId`.
    function hasCampaignPass(address holder, bytes32 campaignId) external view returns (bool) {
        return _hasCampaignPass[holder][campaignId];
    }

    // ── Soulbound: block all transfers ────────────────────────────────
    function transferFrom(address, address, uint256) public pure override {
        revert("RoomPass: soulbound");
    }

    function safeTransferFrom(address, address, uint256, bytes memory) public pure override {
        revert("RoomPass: soulbound");
    }

    function approve(address, uint256) public pure override {
        revert("RoomPass: soulbound");
    }

    function setApprovalForAll(address, bool) public pure override {
        revert("RoomPass: soulbound");
    }

    // ── ERC-165 ───────────────────────────────────────────────────────
    /// @dev Also advertises ERC-5192 (0xb45a3c0e).
    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == 0xb45a3c0e // ERC-5192
            || super.supportsInterface(interfaceId);
    }
}
