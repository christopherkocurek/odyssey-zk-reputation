//! Poseidon2 hash wrapper - THE single chokepoint for hashing in this circuit.
//!
//! Every hash the circuit computes (leaf, Merkle nodes, claimCommitment, nullifier)
//! goes through the helpers here. The indexer (TypeScript) and the contract (none -
//! it never hashes) must produce byte-identical outputs for the SAME field-element
//! inputs. See docs/CANONICAL-SPEC.md sec.2 (Poseidon2 instance) and sec.9 (test vector).
//!
//! CANONICAL REFERENCE IMPLEMENTATION (what TS must match):
//!   - Noir:  `std::hash::poseidon2::Poseidon2::hash(input, N)`  (sponge, rate 3 / cap 1,
//!            4-wide state over BN254, d=5, 8 full + 56 partial rounds - the Barretenberg
//!            BN254 instance).
//!   - bb.js: `BarretenbergSync.poseidon2Hash({ inputs })`  - SAME C++ backend, so it is
//!            byte-identical by construction.
//!   - pure JS: `@zkpassport/poseidon2` `poseidon2Hash([...])` - cross-tested vs bb.js.
//!
//! IMPORTANT: use `Poseidon2::hash([...], N)` (the SPONGE), NOT `poseidon2_permutation`
//! (the raw permutation). They differ. The indexer must use `poseidon2Hash` (sponge)
//! too - NOT `poseidon2Permutation`.
//!
//! `message_size` is passed equal to the array length N, so this is the fixed-length
//! sponge with no extra domain separator. Both implementers MUST call with
//! message_size == N for every hash below or the digests will not match.

use std::hash::poseidon2::Poseidon2;

/// Hash exactly 1 field element (used for claimCommitment = H(claimSecret)).
pub fn hash1(a: Field) -> Field {
    Poseidon2::hash([a], 1)
}

/// Hash exactly 2 field elements (used for Merkle internal nodes and the nullifier).
pub fn hash2(a: Field, b: Field) -> Field {
    Poseidon2::hash([a, b], 2)
}

/// Hash exactly 3 field elements (used for the leaf = H(address, balance, claimCommitment)).
pub fn hash3(a: Field, b: Field, c: Field) -> Field {
    Poseidon2::hash([a, b, c], 3)
}
