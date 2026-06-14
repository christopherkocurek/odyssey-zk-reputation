//! Odyssey zk-reputation v1 - "Iron Hands" holder-threshold circuit.
//!
//! PROVES, in zero knowledge:
//!   "I know a wallet `address` holding `balance >= threshold` of token T at snapshot
//!    block N, whose leaf H(address, balance, claimCommitment) is in the Merkle tree
//!    with the published `root`; I control `address` (I know the claimSecret behind its
//!    registered claimCommitment); here is a campaign-bound `nullifierHash`; and I bind
//!    this proof to the `recipient` address that will receive the credential."
//!
//! `address` and `balance` are PRIVATE and never leave the device.
//!
//! Public-input order (LOCKED - must match docs/CANONICAL-SPEC.md sec.6 and the registry):
//!   [0] root          [1] threshold     [2] tokenAddr
//!   [3] campaignId    [4] recipient     [5] nullifierHash
//!
//! Read docs/CANONICAL-SPEC.md before touching this file. Every constant here
//! (tree depth, comparison width, hash arity, leaf field order) is part of the
//! cross-component contract; changing one silently breaks every proof.

mod poseidon2;

use poseidon2::{hash1, hash2, hash3};

// -- Constants (part of the canonical contract) ----------------------------------
global TREE_DEPTH: u32 = 16; // binary Merkle, 2^16 = 65_536 leaf slots. LOCKED.
global ADDR_BITS: u32 = 160; // EVM addresses are 160-bit. LOCKED.
global BALANCE_BITS: u32 = 128; // balances & threshold bounded to < 2^128. LOCKED.
// A token is only campaign-eligible if its max realistic (supply * 10^decimals) < 2^128;
// the indexer enforces this at snapshot time. 2^128 ~= 3.4e38 covers any realistic token.
// Two-limb (>= 2^128) support is a v1.1 item.

fn main(
    // ---- PUBLIC INPUTS (declared in canonical order; `pub` = public) ----
    root: pub Field, // [0] published snapshot Merkle root R for (token, N)
    threshold: pub Field, // [1] X - minimum balance (raw token base units, < 2^128)
    token_addr: pub Field, // [2] token contract address (160-bit) as a field
    campaign_id: pub Field, // [3] domain separator = fold(chainId, registry, token, N, X, roomId)
    recipient: pub Field, // [4] fresh unlinked address that receives the RoomPass (front-run guard)
    nullifier_hash: pub Field, // [5] H(claimSecret, campaignId) - one-claim-per-wallet-per-campaign
    // ---- PRIVATE INPUTS (witness; never revealed) ----
    address: Field, // the qualifying wallet (160-bit) as a field
    balance: Field, // exact ERC-20 balance at N (base units, < 2^128)
    claim_secret: Field, // address-control secret (the "claim key"); >=128-bit entropy
    merkle_path: [Field; TREE_DEPTH], // sibling hashes, leaf -> root
    path_indices: [u1; TREE_DEPTH], // 0 = current node is LEFT child, 1 = current is RIGHT child
) {
    // -- 1. Address-control: reconstruct the claim commitment from the secret ------
    // The owner of `address` registered claimCommitment = H(claimSecret) once, via an
    // EIP-712 signature the indexer verified before folding it into the leaf. Knowing
    // claim_secret here is what proves control of `address`. An attacker with a valid
    // Merkle path but no claim_secret can neither rebuild the leaf nor the nullifier.
    let claim_commitment = hash1(claim_secret);

    // -- 2. Leaf reconstruction (3-input leaf - LOCKED order: addr, bal, commitment) -
    let leaf = hash3(address, balance, claim_commitment);

    // -- 3. Merkle membership: recompute the root from leaf + path, assert equality -
    let mut node = leaf;
    for i in 0..TREE_DEPTH {
        // path_indices[i] is a u1, so it is already constrained to {0,1} by its type -
        // this closes the classic "non-boolean index" under-constraint hole.
        let idx = path_indices[i] as Field;
        let sibling = merkle_path[i];
        // Branchless ordering of (node, sibling) by the index bit:
        //   idx == 0  -> (left, right) = (node, sibling)
        //   idx == 1  -> (left, right) = (sibling, node)
        let left = (1 - idx) * node + idx * sibling;
        let right = (1 - idx) * sibling + idx * node;
        node = hash2(left, right);
    }
    assert(node == root, "merkle: computed root != public root");

    // -- 4. Threshold: balance >= threshold, as a SOUND bounded range check ---------
    // A naive `assert(balance - threshold >= 0)` over `Field` is ALWAYS true (field
    // subtraction wraps mod p). The sound pattern:
    //   (i)  bound BOTH operands to < 2^128, and
    //   (ii) bound `diff = balance - threshold` to < 2^128.
    // If balance >= threshold, diff is a small non-negative value < 2^128 (passes (ii)).
    // If balance <  threshold, diff = p - (threshold - balance) ~= 2^254, which FAILS
    // (ii). So passing (ii), given (i), is exactly `balance >= threshold`. No wraparound
    // can fake it because both operands are < 2^128 << p.
    balance.assert_max_bit_size::<BALANCE_BITS>(); // (i) balance  < 2^128
    threshold.assert_max_bit_size::<BALANCE_BITS>(); // (i) threshold < 2^128
    let diff = balance - threshold;
    diff.assert_max_bit_size::<BALANCE_BITS>(); // (ii) diff < 2^128  <=>  balance >= threshold

    // -- 5. Nullifier: deterministic, campaign-scoped, unlinkable ------------------
    // Bound to the SAME claim_secret as the leaf (kills "prove someone else's membership,
    // attach my own nullifier") and to campaign_id (kills cross-campaign linkage/reuse).
    let computed_nullifier = hash2(claim_secret, campaign_id);
    assert(computed_nullifier == nullifier_hash, "nullifier mismatch");

    // -- 6. Recipient + token + address binding (anti-front-run, encoding validation) -
    // `recipient` and `token_addr` are public inputs not otherwise consumed by a secret
    // computation. Declaring them `pub` commits them to the proof's public-input vector,
    // and `assert_max_bit_size` adds a REAL range constraint so the wires are genuinely
    // in the constraint system (never optimized to dangling) AND their 160-bit address
    // encoding is validated. This is what stops a mempool watcher from re-targeting the
    // credential: the proof is valid for exactly the recipient the prover committed to.
    recipient.assert_max_bit_size::<ADDR_BITS>(); // valid 160-bit address & bound into proof
    token_addr.assert_max_bit_size::<ADDR_BITS>(); // valid 160-bit address & bound into proof
    address.assert_max_bit_size::<ADDR_BITS>(); // validate the private address encoding too
}

// -- Circuit unit tests (run with `nargo test`) ----------------------------------
// Soundness-critical checks that do NOT depend on exact Poseidon2 digests (so they pass
// without the toolchain-confirmed test vector). The happy-path end-to-end proof is
// validated by BENCHMARK.md step 4 against circuits/Prover.toml (the sec.9 vector).

// The exact comparison the circuit performs in step 4, factored out for testing.
fn threshold_holds(balance: Field, threshold: Field) {
    balance.assert_max_bit_size::<BALANCE_BITS>();
    threshold.assert_max_bit_size::<BALANCE_BITS>();
    let diff = balance - threshold;
    diff.assert_max_bit_size::<BALANCE_BITS>();
}

#[test]
fn test_balance_above_threshold_passes() {
    threshold_holds(150, 100);
}

#[test]
fn test_balance_equal_threshold_passes() {
    threshold_holds(100, 100);
}

#[test(should_fail)]
fn test_balance_below_threshold_fails() {
    // 99 < 100: diff = 99 - 100 wraps to ~2^254, which FAILS the < 2^128 bound.
    threshold_holds(99, 100);
}

#[test(should_fail)]
fn test_balance_overflow_fails() {
    // balance >= 2^128 must fail the < 2^128 bound on `balance`.
    let two_pow_128: Field = 0x0100000000000000000000000000000000;
    threshold_holds(two_pow_128, 100);
}

// -- O-1 Poseidon2 byte-equality gate (run with `nargo test`) ---------------------
// These tests recompute the sec.9 test-vector digests with NOIR's own Poseidon2
// (the canonical reference) and assert they equal the constants the indexer side
// (@zkpassport/poseidon2 and @aztec/bb.js@0.82.2) produced. If all three impls did
// not agree byte-for-byte, one of these asserts would fail. Measured GREEN 2026-06-14.

#[test]
fn test_o1_poseidon2_h1_claim_commitment() {
    // claimCommitment[0] = H1(claimSecret_0), claimSecret_0 = 0x1111...1111
    let secret0: Field = 0x1111111111111111111111111111111111111111111111111111111111111111;
    let cc0 = hash1(secret0);
    assert(
        cc0 == 0x1b4c3387f52121b470ee627eb8f192b1f4e6ef25ffbc65ed404182fba75ed576,
        "O-1: H1(secret0) != sec.9 claimCommitment[0]",
    );
}

#[test]
fn test_o1_poseidon2_h3_leaf0() {
    // leaf0 = H3(addr=1, bal=150, claimCommitment0)
    let cc0: Field = 0x1b4c3387f52121b470ee627eb8f192b1f4e6ef25ffbc65ed404182fba75ed576;
    let leaf0 = hash3(1, 150, cc0);
    assert(
        leaf0 == 0x18cabedabf1cc47eb5fff1ebe4887422b4c17192d26777d7a071e92401024f6b,
        "O-1: H3(addr,bal,cc) != sec.9 leaf[0]",
    );
}

#[test]
fn test_o1_poseidon2_h2_campaign_and_nullifier() {
    // campaignId fold = left-folded H2 chain (sec.6.4); then nullifier = H2(secret0, campaignId)
    let chain_id: Field = 84532;
    let registry: Field = 0xdeadbeef;
    let token_addr: Field = 0xaa;
    let snapshot_n: Field = 12345;
    let threshold: Field = 100;
    let room_id: Field = 7;

    let t1 = hash2(chain_id, registry);
    let t2 = hash2(t1, token_addr);
    let t3 = hash2(t2, snapshot_n);
    let t4 = hash2(t3, threshold);
    let campaign_id = hash2(t4, room_id);
    assert(
        campaign_id == 0x081085d2f7c2316c3a9e8f4ab0d32ed4d1aa01dd602adeaa6802c83279a508dd,
        "O-1: campaignId fold != sec.9 campaignId",
    );

    let secret0: Field = 0x1111111111111111111111111111111111111111111111111111111111111111;
    let nullifier = hash2(secret0, campaign_id);
    assert(
        nullifier == 0x2c3be9ffca3154b8f4fbe2d11faea8b4817fcbc684fb4fcb984834d970c628e2,
        "O-1: nullifierHash != sec.9 nullifierHash",
    );
}

#[test]
fn test_o1_poseidon2_merkle_root() {
    // Recompute the sec.9 root from leaf0 + the published Merkle path (all left children).
    let leaf0: Field = 0x18cabedabf1cc47eb5fff1ebe4887422b4c17192d26777d7a071e92401024f6b;
    let path: [Field; TREE_DEPTH] = [
        0x1eebcdf0574af7803df153146a698b82472b0164525c463a7794c3894baa1047,
        0x0ca0b4db09c32c11cbfd7fcd37a9222b5d864f803249991c8417cbcdccf6e71d,
        0x0e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b2290,
        0x21f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a20,
        0x2373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e,
        0x120157cfaaa49ce3da30f8b47879114977c24b266d58b0ac18b325d878aafddf,
        0x01c28fe1059ae0237b72334700697bdf465e03df03986fe05200cadeda66bd76,
        0x2d78ed82f93b61ba718b17c2dfe5b52375b4d37cbbed6f1fc98b47614b0cf21b,
        0x067243231eddf4222f3911defbba7705aff06ed45960b27f6f91319196ef97e1,
        0x1849b85f3c693693e732dfc4577217acc18295193bede09ce8b97ad910310972,
        0x2a775ea761d20435b31fa2c33ff07663e24542ffb9e7b293dfce3042eb104686,
        0x0f320b0703439a8114f81593de99cd0b8f3b9bf854601abb5b2ea0e8a3dda4a7,
        0x0d07f6e7a8a0e9199d6d92801fff867002ff5b4808962f9da2ba5ce1bdd26a73,
        0x1c4954081e324939350febc2b918a293ebcdaead01be95ec02fcbe8d2c1635d1,
        0x0197f2171ef99c2d053ee1fb5ff5ab288d56b9b41b4716c9214a4d97facc4c4a,
        0x2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee9,
    ];
    let mut node = leaf0;
    for i in 0..TREE_DEPTH {
        // holder 0 is the left child at every level (path_indices all 0)
        node = hash2(node, path[i]);
    }
    assert(
        node == 0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20,
        "O-1: recomputed root != sec.9 root",
    );
}
