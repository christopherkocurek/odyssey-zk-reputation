# Odyssey zk-reputation — Reproducible Recompute

> **THE TRUSTLESSNESS DELIVERABLE.** Anyone can run this script with the pinned `snapshot-inputs.json` to independently verify that the published Merkle root was honestly computed from on-chain Transfer logs. No trust in the indexer operator is required — only trust in the public Base RPC and the open-source Poseidon2 library.

---

## What is this?

The zk-reputation system publishes a Merkle root that commits to all holder balances at a snapshot block N. The trust model has two halves:

1. **Circuit side**: Noir's Poseidon2 == our Poseidon2 (confirmed O-1 GREEN, 2026-06-14).
2. **Indexer side**: The published root was computed from honest on-chain data using the same Poseidon2 and the same tree construction as the circuit. **This document is proof of the second half.**

---

## Prerequisites

```bash
node --version   # >= 18 (tested v25.2.1)
npm --version    # >= 9
```

---

## Quick verify (3 commands)

```bash
git clone <this-repo>
cd zk-reputation/indexer
npm install
node src/recompute.mjs snapshot-inputs.json
```

Expected output:
```
ROOT MATCH — recompute verified. ✓
```

---

## What recompute.mjs verifies

1. **Address sort order**: holders are sorted by address ascending (CANONICAL-SPEC §4).
2. **Leaf computation**: each leaf is recomputed as `H3(address, balance, claimCommitment)` (CANONICAL-SPEC §4).
3. **Tree construction**: depth-16 binary Merkle tree, zero-padded, `H2(left, right)` at each level.
4. **Root match**: the recomputed root bytes-exactly matches `publishedRoot` in `snapshot-inputs.json`.
5. **campaignId**: recomputed from the left-folded H2 chain (CANONICAL-SPEC §6.4) and checked against the stored value.

If any of these fail, the script exits non-zero with a specific error message.

---

## Pinned library

| Library | Version | Role |
|---|---|---|
| `@zkpassport/poseidon2` | `^0.6.2` | Poseidon2 BN254 sponge (O-1 GREEN: byte-equal to Noir + `@aztec/bb.js@0.82.2`) |

No other cryptographic library is used. The CANONICAL-SPEC O-1 confirmation (2026-06-14) proves this library is byte-identical to the Noir circuit's `Poseidon2::hash`.

---

## Reproducing from scratch (full pipeline)

```bash
# 1. Reconstruct balances from Transfer logs at snapshot block N
TOKEN=0xcd40d189f3ca8312fe1336443bff6f622adee372 \
SNAPSHOT_BLOCK=46300000 \
RPC_URL=https://mainnet.base.org \
node src/index.mjs

# 2. Verify the root byte-matches
node src/recompute.mjs snapshot-inputs.json
# => ROOT MATCH ✓

# 3. Optionally run the §9 test vector to confirm library correctness
node src/test-vector.mjs
# => ALL TESTS PASSED
```

---

## snapshot-inputs.json schema

```json
{
  "token": "0x...",
  "snapshotBlock": "46300000",
  "threshold": "1",
  "campaignParams": {
    "chainId": "8453",
    "registry": "0x...",
    "tokenAddr": "0x...",
    "snapshotBlock": "46300000",
    "threshold": "1",
    "roomId": "1"
  },
  "campaignId": "0x...",
  "publishedRoot": "0x...",
  "holderCount": 89,
  "holders": [
    { "address": "0x...", "balance": "12345", "claimCommitment": "0x0" },
    ...
  ],
  "zeroTable": ["0x0000...", ...]
}
```

- `holders` are sorted by address ascending (numeric).
- `claimCommitment` is `"0x0"` (zero) until the registration window closes and real commitments are submitted. The root changes when real commitments are folded in — that is by design (CANONICAL-SPEC §5.3).
- `zeroTable[k]` = `H2(zero[k-1], zero[k-1])` for `k` in `[1..16]`; `zero[0] = 0`.

---

## Live JEBUS snapshot (block 46,300,000)

| Field | Value |
|---|---|
| Token | `0xcd40d189f3ca8312fe1336443bff6f622adee372` (JEBUS, Base mainnet) |
| Snapshot block | `46,300,000` |
| Holders | **89** (balance > 0, < 2^128) |
| Transfer events | **534** (from block 44,300,000 to 46,300,000) |
| Root (no claimCommitments) | `0x2de5df3434537f66cb66833ad9196a2892b4e866a78ed6fafa208a4a62297378` |
| Indexed | 2026-06-14 |

This root is a "pre-registration" root — with `claimCommitment = 0` for all holders. The production root is built in two passes (CANONICAL-SPEC §5.3): (1) balance freeze at N, (2) claimCommitments folded in during the registration window.

---

## Why this is trustless

The recompute is trustless because:

1. **All inputs are on-chain**: Transfer events are public, immutable, and verifiable against any Base archive node.
2. **The algorithm is deterministic**: sort → leaf → tree → root is a pure function.
3. **The library is open-source and pinned**: `@zkpassport/poseidon2@0.6.2`, confirmed byte-equal to the Noir circuit.
4. **The inputs are pinned**: `snapshot-inputs.json` is a static file anyone can inspect before running.
5. **No trusted parties**: no oracle, no relayer, no backend — just public RPC + open-source code.

A third party who distrusts the indexer operator can:
1. Fetch Transfer events independently using any Base RPC.
2. Replay the balance computation.
3. Build the tree.
4. Compare roots.

The contract's `root` is set from the registry's own storage (CANONICAL-SPEC §6.3), which in turn was set by a permissioned `createCampaign()` call. Anyone can verify the registry's stored root matches the recomputed root.
