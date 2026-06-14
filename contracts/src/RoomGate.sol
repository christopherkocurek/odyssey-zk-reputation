// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {RoomPass} from "./RoomPass.sol";

/// @title RoomGate
/// @notice Maps roomId → campaignId; admits RoomPass holders; records admission.
///
/// DESIGN
///   - Anyone can create a room for any active campaign.
///   - `enter(roomId, tokenId)` verifies the caller holds a RoomPass for the room's
///     campaign and writes an immutable admission record on-chain.
///   - `isAdmitted(roomId, wallet)` is the cheap view for app-layer gate enforcement.
///   - `canEnter(roomId, wallet)` is a pure credential check (no state write).
///   - RoomPass ownership is verified by reading the RoomPass contract directly —
///     the caller cannot supply a fake pass or bypass via self-reporting. §B-8
///
/// NON-CUSTODIAL
///   No ETH, no tokens held. No receive/fallback. No withdrawals.
contract RoomGate {
    // ──────────────────────────────────────────────────────────────────
    // Structs
    // ──────────────────────────────────────────────────────────────────

    struct Room {
        bytes32 campaignId;  // which campaign's RoomPass is required
        address admin;       // who can deactivate this room
        bool    active;
    }

    // ──────────────────────────────────────────────────────────────────
    // Storage
    // ──────────────────────────────────────────────────────────────────

    /// @notice The RoomPass contract to check credentials against. Immutable.
    RoomPass public immutable roomPass;

    /// @notice Auto-incremented room counter (0-indexed; first roomId = 0).
    uint256 public roomCount;

    /// @notice Room definitions.
    mapping(uint256 roomId => Room) private _rooms;

    /// @notice Admission registry. Written once on first successful `enter`.
    mapping(uint256 roomId => mapping(address wallet => bool)) private _admitted;

    // ──────────────────────────────────────────────────────────────────
    // Events
    // ──────────────────────────────────────────────────────────────────

    event RoomCreated(
        uint256 indexed roomId,
        bytes32 indexed campaignId,
        address         admin
    );

    event RoomEntered(
        uint256 indexed roomId,
        address indexed entrant,
        uint256         roomPassTokenId
    );

    event RoomDeactivated(uint256 indexed roomId);

    // ──────────────────────────────────────────────────────────────────
    // Constructor
    // ──────────────────────────────────────────────────────────────────

    constructor(address roomPass_) {
        require(roomPass_ != address(0), "RoomGate: zero roomPass");
        roomPass = RoomPass(roomPass_);
    }

    // ──────────────────────────────────────────────────────────────────
    // Room management
    // ──────────────────────────────────────────────────────────────────

    /// @notice Create a gated room tied to a campaign. Anyone can call.
    /// @param campaignId  Which campaign's RoomPass grants entry.
    /// @param roomAdmin   Who can deactivate this room.
    /// @return roomId     The newly created room ID.
    function createRoom(bytes32 campaignId, address roomAdmin) external returns (uint256 roomId) {
        require(campaignId != bytes32(0), "RoomGate: zero campaignId");
        require(roomAdmin != address(0), "RoomGate: zero admin");

        roomId = roomCount++;
        _rooms[roomId] = Room({campaignId: campaignId, admin: roomAdmin, active: true});

        emit RoomCreated(roomId, campaignId, roomAdmin);
    }

    /// @notice Deactivate a room. Only the room's admin may call.
    function deactivateRoom(uint256 roomId) external {
        Room storage r = _rooms[roomId];
        require(r.campaignId != bytes32(0), "RoomGate: no room");
        require(r.admin == msg.sender, "RoomGate: not admin");
        require(r.active, "RoomGate: already inactive");
        r.active = false;
        emit RoomDeactivated(roomId);
    }

    // ──────────────────────────────────────────────────────────────────
    // Admission
    // ──────────────────────────────────────────────────────────────────

    /// @notice Enter a room. Verifies RoomPass ownership and records admission.
    ///
    /// SECURITY
    ///   §B-8: Credential check reads the RoomPass contract directly — caller cannot
    ///         fake or self-report membership.
    ///   tokenId must be owned by msg.sender AND match the room's campaignId.
    ///   Reverts if already admitted (idempotent on the read side via isAdmitted,
    ///   but write side reverts to prevent state-drift and event spam).
    ///
    /// @param roomId          Room to enter.
    /// @param roomPassTokenId The caller's RoomPass token ID.
    function enter(uint256 roomId, uint256 roomPassTokenId) external {
        Room storage r = _rooms[roomId];
        require(r.campaignId != bytes32(0), "RoomGate: no room");
        require(r.active, "RoomGate: room inactive");
        require(!_admitted[roomId][msg.sender], "RoomGate: already admitted");

        // §B-8: verify ownership via ERC-721 ownerOf — cannot be spoofed.
        require(roomPass.ownerOf(roomPassTokenId) == msg.sender, "RoomGate: not token owner");

        // Verify the token is for this room's campaign.
        require(roomPass.campaignOf(roomPassTokenId) == r.campaignId, "RoomGate: wrong campaign");

        _admitted[roomId][msg.sender] = true;

        emit RoomEntered(roomId, msg.sender, roomPassTokenId);
    }

    // ──────────────────────────────────────────────────────────────────
    // Views
    // ──────────────────────────────────────────────────────────────────

    /// @notice Pure credential check. True if wallet currently holds a valid RoomPass.
    ///         Does NOT write any state. Safe for app-layer polling.
    function canEnter(uint256 roomId, address wallet) external view returns (bool) {
        Room storage r = _rooms[roomId];
        if (!r.active || r.campaignId == bytes32(0)) return false;
        return roomPass.hasCampaignPass(wallet, r.campaignId);
    }

    /// @notice True iff wallet has called `enter` and been admitted to this room.
    function isAdmitted(uint256 roomId, address wallet) external view returns (bool) {
        return _admitted[roomId][wallet];
    }

    /// @notice Full room struct.
    function getRoom(uint256 roomId) external view returns (Room memory) {
        return _rooms[roomId];
    }

    // ──────────────────────────────────────────────────────────────────
    // No ETH reception (non-custodial)
    // ──────────────────────────────────────────────────────────────────
    receive() external payable { revert("RoomGate: no ETH"); }
    fallback() external payable { revert("RoomGate: no ETH"); }
}
