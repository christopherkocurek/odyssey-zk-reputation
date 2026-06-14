/**
 * poseidon2.mjs — Poseidon2 BN254 sponge wrapper for the Odyssey indexer.
 *
 * CANONICAL CONTRACT (CANONICAL-SPEC.md §2.4):
 *   Library: @zkpassport/poseidon2 v0.6.2
 *   CONFIRMED byte-equal to @aztec/bb.js@0.82.2 AND Noir nargo 1.0.0-beta.2.
 *   O-1 CLOSED GREEN 2026-06-14.
 *
 * Exposes exactly H1/H2/H3 — the only arities on the proving path (§2.2).
 * All arities use the sponge (NOT permutation) — §2.3.
 *
 * All inputs must be BigInt field elements (BN254 Fr, 0 <= x < P).
 * Returns BigInt.
 */

import { poseidon2Hash } from '@zkpassport/poseidon2';

export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/** Reduce to canonical Fr field element */
export const toFr = (x) => ((BigInt(x) % P) + P) % P;

/** H1(a) — used for claimCommitment = H1(claimSecret) */
export const h1 = (a) => poseidon2Hash([toFr(a)]);

/** H2(a,b) — used for Merkle internal nodes, nullifier, campaignId fold */
export const h2 = (a, b) => poseidon2Hash([toFr(a), toFr(b)]);

/** H3(a,b,c) — used for leaf = H3(address, balance, claimCommitment) */
export const h3 = (a, b, c) => poseidon2Hash([toFr(a), toFr(b), toFr(c)]);

/** Convert BigInt field element to 0x-prefixed 64-char hex string */
export const fieldToHex = (x) => '0x' + toFr(x).toString(16).padStart(64, '0');

/** Parse hex string (with or without 0x) to BigInt */
export const hexToField = (s) => BigInt(s.startsWith('0x') ? s : '0x' + s);

/**
 * Compute campaignId from campaign parameters (CANONICAL-SPEC.md §6.4).
 * Left-folded H2 chain:
 *   t1 = H2(chainId, registry)
 *   t2 = H2(t1, tokenAddr)
 *   t3 = H2(t2, snapshotBlock)
 *   t4 = H2(t3, threshold)
 *   campaignId = H2(t4, roomId)
 */
export function deriveCampaignId({ chainId, registry, tokenAddr, snapshotBlock, threshold, roomId }) {
  const t1 = h2(BigInt(chainId), hexToField(registry));
  const t2 = h2(t1, hexToField(tokenAddr));
  const t3 = h2(t2, BigInt(snapshotBlock));
  const t4 = h2(t3, BigInt(threshold));
  return h2(t4, BigInt(roomId));
}
