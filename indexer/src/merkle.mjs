/**
 * merkle.mjs — Poseidon2 depth-16 binary Merkle tree.
 *
 * CANONICAL-SPEC.md §4 + §9 — exact construction:
 *   - Depth 16 (65536 leaf slots)
 *   - Leaves sorted by address ascending (indexer responsibility — not enforced here)
 *   - Empty leaf value = field 0
 *   - zero[0] = 0, zero[k] = H2(zero[k-1], zero[k-1])
 *   - Internal node = H2(left, right)
 *   - Leaf value = H3(address, balance, claimCommitment)
 *
 * All values as BigInt field elements.
 */

import { h2, P } from './poseidon2.mjs';

export const DEPTH = 16;

/**
 * Precompute zero-subtree hashes for all levels.
 * zero[0] = 0n (empty leaf)
 * zero[k] = H2(zero[k-1], zero[k-1])
 */
export function buildZeroTable() {
  const zero = [0n];
  for (let k = 1; k <= DEPTH; k++) {
    zero.push(h2(zero[k - 1], zero[k - 1]));
  }
  return zero;
}

// Singleton zero table (computed once)
let _zeroTable = null;
export function getZeroTable() {
  if (!_zeroTable) _zeroTable = buildZeroTable();
  return _zeroTable;
}

/**
 * Build the full depth-16 Merkle tree from an array of leaf values (BigInt[]).
 * Leaves must already be sorted by address ascending before calling.
 * Leaves are zero-padded to 2^DEPTH positions.
 *
 * Returns:
 *   { root: BigInt, levels: BigInt[][] }
 *   levels[0] = leaf level (2^DEPTH entries, padded with 0n)
 *   levels[16] = [root]
 */
export function buildTree(leafValues) {
  const zero = getZeroTable();
  const SIZE = 1 << DEPTH; // 65536

  if (leafValues.length > SIZE) {
    throw new Error(`Too many leaves: ${leafValues.length} > ${SIZE}`);
  }

  // Build leaf level — pad with empty leaf (0n)
  const levels = [];
  const leafLevel = new Array(SIZE).fill(0n);
  for (let i = 0; i < leafValues.length; i++) {
    leafLevel[i] = leafValues[i];
  }
  levels.push(leafLevel);

  // Bottom-up construction
  let currentLevel = leafLevel;
  for (let d = 0; d < DEPTH; d++) {
    const nextSize = currentLevel.length / 2;
    const nextLevel = new Array(nextSize);
    for (let i = 0; i < nextSize; i++) {
      nextLevel[i] = h2(currentLevel[2 * i], currentLevel[2 * i + 1]);
    }
    levels.push(nextLevel);
    currentLevel = nextLevel;
  }

  return {
    root: currentLevel[0],
    levels,
  };
}

/**
 * Get a Merkle proof (sibling path + indices) for a leaf at position `leafIndex`.
 *
 * Returns:
 *   {
 *     leafIndex: number,
 *     leaf: BigInt,
 *     root: BigInt,
 *     merkle_path: BigInt[16],   // sibling at each level
 *     path_indices: number[16],  // 0 = current is left child, 1 = current is right child
 *   }
 */
export function getMerklePath(tree, leafIndex) {
  const { root, levels } = tree;
  const path = [];
  const indices = [];

  let idx = leafIndex;
  for (let d = 0; d < DEPTH; d++) {
    const level = levels[d];
    const isRight = idx % 2 === 1;
    const sibIdx = isRight ? idx - 1 : idx + 1;
    path.push(sibIdx < level.length ? level[sibIdx] : 0n);
    indices.push(isRight ? 1 : 0);
    idx = Math.floor(idx / 2);
  }

  return {
    leafIndex,
    leaf: levels[0][leafIndex],
    root,
    merkle_path: path,
    path_indices: indices,
  };
}

/**
 * Verify a Merkle path — recompute from leaf to root and check match.
 * Uses the same H2 as the tree builder.
 * Returns true if the path is valid.
 */
export function verifyPath({ leaf, merkle_path, path_indices, root }) {
  let node = leaf;
  for (let i = 0; i < DEPTH; i++) {
    const sib = merkle_path[i];
    const [l, r] = path_indices[i] === 0 ? [node, sib] : [sib, node];
    node = h2(l, r);
  }
  return node === root;
}

/**
 * Compact tree output: just root + a map of address -> { leafIndex, leaf, path, indices }
 * for serialisation to JSON (BigInt -> hex strings via the replacer in caller).
 */
export function treeToSnapshot(tree, holders) {
  const { root, levels } = tree;
  const paths = {};
  for (let i = 0; i < holders.length; i++) {
    const proof = getMerklePath(tree, i);
    paths[holders[i].address.toLowerCase()] = {
      leafIndex: i,
      address: holders[i].address,
      balance: holders[i].balance.toString(),
      claimCommitment: holders[i].claimCommitment
        ? '0x' + holders[i].claimCommitment.toString(16).padStart(64, '0')
        : null,
      leaf: '0x' + proof.leaf.toString(16).padStart(64, '0'),
      merkle_path: proof.merkle_path.map(x => '0x' + x.toString(16).padStart(64, '0')),
      path_indices: proof.path_indices,
    };
  }
  return {
    root: '0x' + root.toString(16).padStart(64, '0'),
    depth: DEPTH,
    leafCount: holders.length,
    paths,
    zero_table: getZeroTable().map(x => '0x' + x.toString(16).padStart(64, '0')),
  };
}
