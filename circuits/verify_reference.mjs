import { poseidon2Hash } from '@zkpassport/poseidon2';

// Sanity: poseidon2Hash([4,8]). The expected value was CORRECTED 2026-06-14 after
// measuring @aztec/bb.js@0.82.2 directly (the canonical C++ backend the prover uses):
//   bb.js@0.82.2 poseidon2Hash([4,8]) = 0x2bcaeb6d58bb38baf753d58c3c96618fea82163345295eb40e88344eeb0ce2a1
// @zkpassport/poseidon2 v0.6.2 produces the SAME value (this script confirms it).
// The OLD hardcoded "expected" (0x02bcaeb6...455e5b40...) was a stale/wrong constant
// from before the toolchain existed -- it is NOT what bb.js produces. O-1 is GREEN.
const EXPECTED = '0x2bcaeb6d58bb38baf753d58c3c96618fea82163345295eb40e88344eeb0ce2a1';
const h = poseidon2Hash([4n, 8n]);
const hex = '0x' + h.toString(16).padStart(64, '0');
console.log('poseidon2Hash([4,8])        =', hex);
console.log('expected (bb.js@0.82.2 ref) =', EXPECTED);
console.log('MATCH:', hex === EXPECTED);
