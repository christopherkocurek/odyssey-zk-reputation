import { poseidon2Hash } from '@zkpassport/poseidon2';

const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const hex = (x) => '0x' + (x % P).toString(16).padStart(64, '0');
const h1 = (a) => poseidon2Hash([a]);
const h2 = (a,b) => poseidon2Hash([a,b]);
const h3 = (a,b,c) => poseidon2Hash([a,b,c]);

console.log('# ============ POSEIDON2 TEST VECTOR (lib: @zkpassport/poseidon2 v0.6.2) ============');
console.log('# Field modulus p =', P);
console.log('');

// ---- Campaign parameters (chosen, small, human-readable) ----
const tokenAddr   = 0x00000000000000000000000000000000000000aan; // token T (160-bit, small)
const snapshotN   = 12345n;          // not hashed alone; folds into campaignId
const threshold   = 100n;            // X = 100 base units
const roomId      = 7n;
const chainId     = 84532n;          // Base Sepolia
const registry    = 0x00000000000000000000000000000000deadbeefn;

// campaignId = H(chainId, registry, tokenAddr, snapshotN, threshold, roomId)
// We pack the 6 domain fields by hashing them as a Poseidon2 sponge of 6 inputs is
// not one of our arities (we only expose 1/2/3 in-circuit). campaignId is computed
// OFF-CIRCUIT by the registry and passed in as a public input, so it may use any
// agreed derivation. We DEFINE it as a left-folded chain of hash2 for determinism:
//   t1 = H(chainId, registry)
//   t2 = H(t1, tokenAddr)
//   t3 = H(t2, snapshotN)
//   t4 = H(t3, threshold)
//   campaignId = H(t4, roomId)
const t1 = h2(chainId, registry);
const t2 = h2(t1, tokenAddr);
const t3 = h2(t2, snapshotN);
const t4 = h2(t3, threshold);
const campaignId = h2(t4, roomId);
console.log('campaignId step t1 = H(chainId, registry)  =', hex(t1));
console.log('campaignId step t2 = H(t1, tokenAddr)       =', hex(t2));
console.log('campaignId step t3 = H(t2, snapshotN)       =', hex(t3));
console.log('campaignId step t4 = H(t3, threshold)       =', hex(t4));
console.log('campaignId         = H(t4, roomId)          =', hex(campaignId));
console.log('');

// ---- recipient (fresh unlinked address that gets the RoomPass) ----
const recipient = 0x00000000000000000000000000000000000000bbn;

// ---- 4 holders (addresses SORTED ascending). Indexer sorts by address asc. ----
// Each holder registered claimCommitment = H(claimSecret).
const holders = [
  { addr: 0x0000000000000000000000000000000000000001n, bal: 150n, secret: 0x1111111111111111111111111111111111111111111111111111111111111111n },
  { addr: 0x0000000000000000000000000000000000000002n, bal:  90n, secret: 0x2222222222222222222222222222222222222222222222222222222222222222n },
  { addr: 0x0000000000000000000000000000000000000003n, bal: 500n, secret: 0x3333333333333333333333333333333333333333333333333333333333333333n },
  { addr: 0x0000000000000000000000000000000000000004n, bal: 100n, secret: 0x4444444444444444444444444444444444444444444444444444444444444444n },
];

console.log('# ---- Leaves (sorted by address asc) ----');
const leaves = holders.map((hd, i) => {
  const cc = h1(hd.secret);
  const leaf = h3(hd.addr, hd.bal, cc);
  console.log(`leaf[${i}] addr=${hd.addr} bal=${hd.bal}`);
  console.log(`   claimCommitment = H(secret)               = ${hex(cc)}`);
  console.log(`   leaf            = H(addr, bal, commitment) = ${hex(leaf)}`);
  return leaf;
});
console.log('');

// ---- Pad to depth 16 with ZERO leaf value = 0. Build precomputed zero-subtree roots ----
// zero[0] = 0 (empty leaf value). zero[k] = H(zero[k-1], zero[k-1]).
const DEPTH = 16;
const zero = [0n];
for (let k = 1; k <= DEPTH; k++) zero.push(h2(zero[k-1], zero[k-1]));
console.log('# ---- Zero-subtree roots (empty-leaf = 0) ----');
for (let k = 0; k <= DEPTH; k++) console.log(`zero[${k}] = ${hex(zero[k])}`);
console.log('');

// ---- Build the tree. Level 0 = leaves padded with zero[0] to width 2^DEPTH. ----
// We only need the path for holder index 0 (addr=1, bal=150 >= 100 -> qualifies).
// Compute level by level, capturing the sibling on holder-0's path.
const PROVE_INDEX = 0;
let level = leaves.slice(); // copy
let idx = PROVE_INDEX;
const pathSiblings = [];
const pathIndices = [];
for (let d = 0; d < DEPTH; d++) {
  // pad current level to even width using zero[d]
  const width = level.length;
  const paddedWidth = width % 2 === 0 ? width : width + 1;
  const cur = level.slice();
  while (cur.length < paddedWidth) cur.push(zero[d]);
  // sibling of idx
  const isRight = idx % 2 === 1;
  const sibIndex = isRight ? idx - 1 : idx + 1;
  const sibling = sibIndex < cur.length ? cur[sibIndex] : zero[d];
  pathSiblings.push(sibling);
  pathIndices.push(isRight ? 1 : 0); // 1 = current node is RIGHT child
  // build next level
  const next = [];
  for (let i = 0; i < cur.length; i += 2) next.push(h2(cur[i], cur[i+1]));
  // but the FULL tree pads to 2^DEPTH; for empty right subtrees we use zero[d+1].
  // Our `next` already covers the populated left portion; the path only ever needs
  // zero[d] siblings beyond it, which we've handled above.
  level = next;
  idx = Math.floor(idx / 2);
}
// After DEPTH reductions of the populated portion we have a partial root for the
// left-most populated subtree; the true root combines it up the zero spine. Because
// only 4 leaves exist and they sit in the left-most 4 slots, the populated subtree of
// depth 2 (covering 4 leaves) has root R4; above it every sibling is a zero-subtree.
// Recompute the honest full root deterministically from scratch to avoid path-logic
// drift:
function fullRoot(leafVals) {
  let lvl = leafVals.slice();
  for (let d = 0; d < DEPTH; d++) {
    const next = [];
    const width = lvl.length;
    for (let i = 0; i < width; i += 2) {
      const l = lvl[i];
      const r = (i+1 < width) ? lvl[i+1] : zero[d];
      next.push(h2(l, r));
    }
    // if level had a single trailing populated node, it's now combined with zero[d].
    // pad next up by collapsing: but we want exactly one node at the end.
    lvl = next.length ? next : [zero[d+1]];
  }
  return lvl[0];
}
const root = fullRoot(leaves);

console.log('# ---- Merkle path for holder index 0 (addr=1, bal=150) ----');
pathSiblings.forEach((s, i) => {
  console.log(`merkle_path[${i}] = ${hex(s)}   path_index[${i}] = ${pathIndices[i]}`);
});
console.log('');
console.log('ROOT R =', hex(root));
console.log('');

// ---- Nullifier for holder 0 ----
const nullifier = h2(holders[PROVE_INDEX].secret, campaignId);
console.log('nullifierHash = H(claimSecret_0, campaignId) =', hex(nullifier));
console.log('');

// ---- diff range sanity ----
console.log('balance(150) >= threshold(100): diff =', 150n - 100n, '(< 2^128 OK)');
console.log('');

// ---- Final public-input array, in LOCKED order ----
console.log('# ---- PUBLIC INPUTS (canonical order) ----');
console.log('[0] root          =', hex(root));
console.log('[1] threshold     =', hex(threshold));
console.log('[2] tokenAddr     =', hex(tokenAddr));
console.log('[3] campaignId    =', hex(campaignId));
console.log('[4] recipient     =', hex(recipient));
console.log('[5] nullifierHash =', hex(nullifier));
console.log('');
console.log('# ---- Prover.toml private witness (holder 0) ----');
console.log('address      =', hex(holders[0].addr));
console.log('balance      =', '"'+holders[0].bal.toString()+'"');
console.log('claim_secret =', hex(holders[0].secret));
console.log('path_indices =', JSON.stringify(pathIndices));
console.log('merkle_path  = [');
pathSiblings.forEach(s => console.log('  "'+hex(s)+'",'));
console.log(']');
