# Odyssey zk-reputation — CANONICAL SPEC (v1 "Iron Hands")

> **THE authoritative shared source of truth.** The circuit, the indexer, and the contracts all build to *this document*. Any value here is a hard cross-component contract: if the circuit and the indexer disagree on a single byte of this spec, **every proof silently fails** (verifies against a root that means something else). Nothing in here is "roughly"; everything is exact.
>
> Owner: zk-researcher. Co-signers required before M1 production code: **contract-engineer + app-engineer.** Chain: Base (Sepolia → mainnet). Date: 2026-06-14. Status: **M0 deliverable — toolchain byte-equality CONFIRMED (O-1 GREEN, §2.4/§9/§10, measured 2026-06-14); locked pending the two co-signs.**
>
> **TOOLCHAIN PIN (measured + frozen 2026-06-14, resolves O-4):** `nargo` **1.0.0-beta.2** (noirc `1a2a08c`) + `bb` **0.82.2** (via `bbup -nv 1.0.0-beta.2`; the canonical pairing — NOT 0.84.0, and 0.82.2 is the version that patches the UltraHonk soundness bug) + indexer `@aztec/bb.js@0.82.2`. Real numbers: circuit **4,361 gates** / 112 ACIR opcodes; proof **14,276 B**; native prove **~0.13 s**; verifier deployed bytecode **21,584 B (FITS EIP-170 via optimizer alone)**; on-chain `verify()` **1,743,621 gas**. See `circuits/BENCHMARK.md` for the full measured table and reproduction.

---

## 0. What the system proves (one sentence)

*"I know a wallet `address` holding `balance ≥ threshold` of token `T` as of snapshot block `N`, whose leaf is in the Merkle tree with published `root`; I control that wallet (I know the secret behind its registered claim commitment); here is a deterministic, campaign-scoped `nullifierHash`; and I bind this proof to the fresh `recipient` that will receive the credential"* — with `address` and `balance` never leaving the device.

---

## 1. Locked decisions this spec assumes (do not relitigate)

| Decision | Value |
|---|---|
| Proving stack | Noir + Barretenberg **UltraHonk**, keccak oracle, no trusted setup, client-side WASM proving, one `HonkVerifier` on Base. |
| Address control | **Claim-key commitment** (one-time EIP-712 sig folded into the leaf). In-circuit ECDSA deferred to v1.1. |
| Credential delivery | **Relayed to a fresh, unlinked `recipient`**, which is a **bound public input** of the circuit. |
| Token | **Tokenless v1** (credential only). |
| Hash | **Poseidon2** (Barretenberg BN254 instance). |
| Tree | Binary Merkle, **depth 16**, leaves **sorted by address ascending**, leaf = `Poseidon2(address, balance, claimCommitment)`. |
| Nullifier | `nullifierHash = Poseidon2(claimSecret, campaignId)`. |

---

## 2. Poseidon2 — the one hash, pinned exactly

Everything hashed in this system uses **one** Poseidon2 instance: the **Barretenberg BN254 sponge** that Noir's `std::hash::poseidon2::Poseidon2::hash` calls. There is exactly one chokepoint per implementation; no other hash is used anywhere on the proving path.

### 2.1 Instance / parameters

| Parameter | Value |
|---|---|
| Field | BN254 scalar field `Fr`. Modulus `p = 21888242871839275222246405745257275088548364400416034343698204186575808495617` ( = `0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001` ). |
| Construction | **Sponge** (Barretenberg `FieldSponge`), rate = 3, capacity = 1, state width **t = 4**. |
| S-box | `x^5` (α = 5). |
| Rounds | 8 full + 56 partial (the Barretenberg BN254 Poseidon2 round constants / MDS — taken as-is from the backend; not re-derived here). |
| Domain / length handling | Noir's `Poseidon2::hash(input, message_size)` is called with `message_size == input.len()` for **every** hash in this system. Indexer/browser must call the equivalent fixed-length sponge with the input length equal to the number of field elements (no trailing padding semantics, no extra domain separator). |

> We do **not** re-specify the round constants or MDS matrix by hand — that is a recipe for a subtle mismatch. The contract is: **"the exact thing the pinned `nargo`/`bb` computes."** §2.4 names the libraries that mirror it, and §9 gives a byte-exact vector both sides must reproduce.

### 2.2 Arities used (the only ones that exist on the proving path)

| Helper | Inputs | Used for |
|---|---|---|
| `H1(a)` | 1 field | `claimCommitment = H1(claimSecret)` |
| `H2(a,b)` | 2 fields | Merkle internal nodes; nullifier; `campaignId` fold (off-circuit) |
| `H3(a,b,c)` | 3 fields | leaf = `H3(address, balance, claimCommitment)` |

The circuit exposes exactly these three (`circuits/src/poseidon2.nr`). The indexer must expose the same three over the same instance.

### 2.3 ⚠️ Sponge, NOT permutation

Use the **sponge hash** (`Poseidon2::hash` / `poseidon2Hash`), **never** the raw permutation (`poseidon2_permutation` / `poseidon2Permutation`). They produce different outputs. This is the single most common cross-impl bug. Both sides MUST use the sponge.

### 2.4 Exact library per side (the byte-equality contract)

| Side | Library / API | Call |
|---|---|---|
| **Circuit (Noir)** | Noir stdlib | `use std::hash::poseidon2::Poseidon2; Poseidon2::hash(input, N)` — **canonical reference.** ⚠️ This static method exists on the **1.0.0-beta.x** line and was *removed* on Noir master (aztec-packages #12402). Pin nargo accordingly (see `circuits/Nargo.toml`). |
| **Indexer / browser (canonical TS reference)** | `@aztec/bb.js` | `const api = await BarretenbergSync.initSingleton(); api.poseidon2Hash({ inputs })`. Same C++ backend as the prover ⇒ byte-identical **by construction**. `inputs` = array of 32-byte **big-endian** `Uint8Array` field elements; result `.hash` = 32-byte big-endian. **This is the reference the indexer must match.** |
| **Indexer (pure-JS option, no WASM)** | `@zkpassport/poseidon2` | `import { poseidon2Hash } from '@zkpassport/poseidon2'; poseidon2Hash([...bigints]) -> bigint`. Cross-tested against bb.js in its CI. Used to compute the §9 vector here. **Must be confirmed byte-equal to `@aztec/bb.js` in our own test before production (§10 open item O-1).** |

> **Status flag — CONFIRMED GREEN 2026-06-14 (O-1 closed):** the §9 vector (generated with `@zkpassport/poseidon2` **v0.6.2**) has now been confirmed **byte-equal to the pinned Noir `Poseidon2::hash` (nargo 1.0.0-beta.2) AND to `@aztec/bb.js@0.82.2`.** Evidence: (1) `nargo execute` on `Prover.toml` solved the witness (the in-circuit `node==root` / `nullifier==nullifier_hash` asserts can only pass if Noir's Poseidon2 reproduces the §9 root + nullifier); (2) four explicit `nargo test` cases (`test_o1_poseidon2_*`) recompute the §9 claimCommitment/leaf/campaignId/nullifier/root with Noir's own Poseidon2 and assert `==` the §9 constants — all pass; (3) `@aztec/bb.js@0.82.2` `poseidon2Hash([4,8]) = 0x2bcaeb6d58bb38baf753d58c3c96618fea82163345295eb40e88344eeb0ce2a1`, which `@zkpassport/poseidon2` reproduces exactly. **All three implementations agree byte-for-byte.** Production indexer code MAY now build against §9. (One incidental fix: `verify_reference.mjs` had a stale/wrong hardcoded "expected" constant — corrected; the actual hashes were always right.)

### 2.5 Forbidden

- ❌ keccak / Pedersen / SHA inside the tree, leaf, commitment, or nullifier. (keccak appears **only** at the verifier transcript boundary — §8.1 — never in circuit logic.)
- ❌ `poseidon2_permutation` for hashing.
- ❌ Any Poseidon (v1) library (e.g. circomlib `poseidon`, garaga `poseidonHashBN254`) — those are a **different** hash and will not match Poseidon2.

---

## 3. Field, encoding, and range rules

### 3.1 Field

All values are BN254 `Fr` elements, `0 ≤ x < p`. On-chain / in calldata each is a **32-byte big-endian** word `< p`.

### 3.2 Address encoding

A 20-byte EVM address is interpreted as a **160-bit unsigned big-endian integer**, zero-extended into one `Fr` element (it is `< 2^160 << p`, always valid). Lowercase, no checksum games — the indexer canonicalizes to the integer value; the byte representation never matters, only the integer. Example: `0x00…01` → field `1`.

### 3.3 Balance encoding

`balance` is the raw ERC-20 base-unit balance at `N` (an integer, **not** scaled by decimals — `threshold` is expressed in the same base units). Committed directly as one `Fr` element.

### 3.4 Range rules (the soundness-critical part)

- **`balance < 2^128`** and **`threshold < 2^128`** are enforced *in-circuit* (bit-decomposition range checks). The indexer MUST reject any holder whose base-unit balance is `≥ 2^128` at snapshot time (a token is only campaign-eligible if its max realistic `supply × 10^decimals < 2^128`). `2^128 ≈ 3.4e38`; covers any realistic token. Two-limb (≥2^128) support is **v1.1**.
- **`threshold ≥ 0`** trivially (field), and `< 2^128` by the in-circuit check.
- The comparison `balance ≥ threshold` is enforced as: `diff = balance − threshold`, then **`diff < 2^128`** by bit-decomposition. Because `balance, threshold ∈ [0, 2^128)`, if `balance < threshold` the field subtraction wraps to a value `≈ p − (threshold − balance)` which is astronomically larger than `2^128`, so the range check **rejects** it. This is a *sound* `≥`, not a field compare. **Bit width = 128, locked.** (Soundness rationale: §7.1.)

### 3.5 Public-input validity

Every public input must be a canonical `Fr` (`< p`). Barretenberg's verifier enforces field validity; the registry additionally constructs the trusted public inputs itself (§6.3) so a caller cannot smuggle a non-canonical or wrong value.

---

## 4. Leaf

```
claimCommitment = Poseidon2( [claimSecret] )                 // H1
leaf            = Poseidon2( [address, balance, claimCommitment] )   // H3, THIS field order
```

- **Field order in the leaf is LOCKED: `(address, balance, claimCommitment)`** — three `Fr` elements, hashed with the 3-input sponge. Any other order is a different tree.
- `claimSecret` is a ≥128-bit cryptographically-random scalar generated client-side at registration (§5). Never derived from low-entropy input.
- The leaf binds the address, the snapshot balance, AND control-of-address into one commitment. An attacker with a valid Merkle path but no `claimSecret` cannot rebuild the leaf and cannot produce the matching nullifier.

---

## 5. claimCommitment derivation & how the secret binds (claim-key registration)

### 5.1 Registration (one-time, off-circuit)

Address control in v1 is established **once**, at registration, not inside every proof:

1. The wallet owner generates a random `claimSecret` (≥128-bit) client-side and computes `claimCommitment = Poseidon2([claimSecret])`.
2. The owner signs an **EIP-712** typed message authorizing that commitment for that campaign, with their wallet key.
3. The indexer verifies the signature recovers to `address`, then folds `claimCommitment` into that address's leaf.

**EIP-712 domain & types (LOCKED):**

```
EIP712Domain = {
  name:              "OdysseyReputation",
  version:           "1",
  chainId:           <deployment chainId>,        // 84532 Sepolia / 8453 mainnet
  verifyingContract: <ReputationRegistry address>
}

ClaimKeyRegistration = {
  address:         address,    // the qualifying wallet (== signer)
  claimCommitment: bytes32,    // Poseidon2([claimSecret]) as a 32-byte field element
  campaignId:      bytes32,    // the campaign this registration is valid for
  snapshotBlock:   uint256     // N — binds the registration to one snapshot
}
```

Binding to `campaignId` + `snapshotBlock` prevents a registration from one campaign being replayed into another. The indexer rejects any leaf whose `claimCommitment` is not accompanied by a valid signature recovering to that exact `address`.

### 5.2 How the secret binds into BOTH the leaf and the nullifier

The **same** `claimSecret` feeds:
- the **leaf**, via `claimCommitment = H1(claimSecret)` → `leaf = H3(address, balance, claimCommitment)`, and
- the **nullifier**, via `nullifierHash = H2(claimSecret, campaignId)`.

This single-secret binding is what makes the proof sound: you cannot prove membership for a leaf whose secret you don't know, and you cannot detach the nullifier from the leaf you proved (kills "prove someone else's membership, attach my own nullifier" — §7.2).

### 5.3 Registration sequencing vs snapshot N (resolved)

Balances are **historical and immutable** (reconstructed from Transfer logs at `N`), so registration can happen **any time after N** without affecting balances. The published root is built in **two logical layers**: (1) balances frozen from chain history at `N`; (2) claim commitments collected during a registration window and folded into leaves. The root is published (and frozen) at the close of the registration window. **App-engineer + contract-engineer own the exact window mechanics; this spec fixes only that the leaf is the 3-input form and the commitment must carry a valid §5.1 signature.** (Tracked as open item O-2, §10.)

---

## 6. Public inputs — exact order and encoding

### 6.1 The array (LOCKED)

The circuit declares public inputs in this order; the verifier receives them as a flat `bytes32[]` in **exactly** this order:

| index | name | type | source of truth |
|---|---|---|---|
| 0 | `root` | `bytes32` (Fr) | **registry storage** (never caller) |
| 1 | `threshold` | `bytes32` (Fr) | **registry storage** |
| 2 | `tokenAddr` | `bytes32` (Fr, 160-bit) | **registry storage** |
| 3 | `campaignId` | `bytes32` (Fr) | **registry storage** (derivation §6.4) |
| 4 | `recipient` | `bytes32` (Fr, 160-bit) | **caller-supplied, bound in proof** |
| 5 | `nullifierHash` | `bytes32` (Fr) | caller-supplied, bound in proof, deduped by registry |

### 6.2 Why this order (justification)

The order is **"registry-owned values first (0–3), then the proof-bound caller values (4–5)."**

- **Indices 0–3 are everything the registry pins from its own storage** (`root`, `threshold`, `tokenAddr`, `campaignId`). Grouping them first means the registry can `memcpy`/assign a contiguous prefix straight from the `Campaign` struct and the only "external" tail is `[recipient, nullifierHash]`. It makes the trust boundary visually obvious in the verifier-integration code and in audit: *prefix = ours, suffix = theirs-but-bound.*
- `root` is index 0 because it is the value the registry's anti-spoof check keys on first (`require(pub[0] == campaign.root)`), and it's conventional for the snapshot root to lead.
- `nullifierHash` is **last** because it is the dedup key the registry reads after a successful verify; keeping it at the tail matches the registry's read order (verify → then `usedNullifier[pub[5]]`).
- `recipient` sits at index 4, immediately before the nullifier, because both are the "this proof is mine, for me" binding pair (anti-front-run): a reviewer sees `[…, recipient, nullifierHash]` as the personalization suffix.
- This supersedes the older 4- and 5-element layouts in the stale scope docs (see §11 reconciliation). `tokenAddr` is now an explicit element (was folded only into `campaignId` before); having it explicit lets the registry assert token without re-deriving, and lets the circuit bind it (§ circuit step 6).

> **The circuit's `fn main` parameter order MUST match this list exactly**, with `pub` on indices 0–5 and the private witness after. See `circuits/src/main.nr`. If you reorder `main`'s public params, you reorder `bytes32[] publicInputs`, and every deployed root breaks.

### 6.3 Registry supplies 0–3 from its OWN storage (never the caller)

The registry stores, per `campaignId`, the immutable `(root, threshold, tokenAddr, snapshotBlock)`. On `claim()` it **constructs** `publicInputs[0..3]` from that storage and only takes `recipient` and `nullifierHash` from the caller. This defeats **root-spoofing** (a caller proving against an attacker-made tree): the circuit proves "member of *some* tree with this root"; the registry proves "this root is *ours*." Both halves are required. (See §8.3 for the reference flow.)

### 6.4 `campaignId` derivation (LOCKED)

`campaignId` is a domain separator that uniquely binds a campaign and the deployment. It is computed **off-circuit** (by whoever creates the campaign) and stored in the registry; the circuit and registry treat it as an opaque `Fr`. Derivation, as a left-folded Poseidon2 chain (so it stays a single `Fr` and is reproducible by anyone):

```
t1 = H2(chainId,  registry)
t2 = H2(t1,       tokenAddr)
t3 = H2(t2,       snapshotBlock)   // N
t4 = H2(t3,       threshold)
campaignId = H2(t4, roomId)
```

Folding `chainId` + `registry` in is what gives **cross-chain / cross-contract replay protection** (§7.4): a proof for a Sepolia campaign cannot be replayed on mainnet or against a different registry, because its `campaignId` (and thus its nullifier) differ. `roomId` lets the same `(token, N, X)` back multiple distinct rooms with independent nullifier spaces.

> The registry MAY alternatively store `campaignId = keccak256(abi.encode(...))` for its *own* indexing key, but the value passed to the verifier as `publicInputs[3]` **must** be the Poseidon2-chain value above, because that's what the circuit's nullifier (`H2(claimSecret, campaignId)`) is computed against. **Do not confuse the registry's storage key with the in-circuit `campaignId`.** Recommendation: make them the same value (use the Poseidon2-chain `campaignId` as the mapping key too) to remove the footgun. (Flagged for contract-engineer; §10 O-3.)

---

## 7. Soundness rules baked into this spec

(Full threat list lives in the zk-researcher scope §4; these are the ones that are *contract clauses* other components must honor.)

### 7.1 Threshold is a bounded range check, never a field compare
`diff = balance − threshold` then `diff < 2^128` by bit-decomposition, with `balance, threshold < 2^128`. **#1 trap.** Auditor must confirm Noir lowers `to_le_bits::<128>()` to real range constraints.

### 7.2 Nullifier bound to the proven leaf
Same `claimSecret` in `claimCommitment` (leaf) and in `nullifierHash`. Non-negotiable.

### 7.3 Path indices are boolean
`path_indices: [u1; 16]` — the `u1` type constrains each to `{0,1}`. Forbids sibling-mixing forgery.

### 7.4 Domain separation / replay
`chainId` + `registry` folded into `campaignId` → folded into the nullifier. One proof is bound to one deployment and one campaign. Registry dedups `nullifierHash` per campaign.

### 7.5 Recipient binding
`recipient` is a public input *constrained into the circuit* (not dangling), so a mempool watcher cannot swap the credential's destination — the proof is invalid for any recipient other than the one the prover chose. Carries the §3 (SCOPE) credential-anonymity decision.

---

## 8. Verifier integration contract

### 8.1 Generation (keccak oracle)

```bash
nargo compile
bb write_vk          -b ./target/holder_threshold.json -o ./target --oracle_hash keccak
bb write_solidity_verifier -k ./target/vk -o ./target/HonkVerifier.sol
```

keccak oracle ⇒ the Fiat–Shamir transcript uses keccak256 (native EVM opcode) ⇒ EVM-cheap verify. **This keccak is the transcript hash only; it is NOT used anywhere in circuit logic** (§2.5).

### 8.2 Interface (what the registry consumes)

```solidity
interface IHonkVerifier {
    function verify(bytes calldata proof, bytes32[] calldata publicInputs)
        external view returns (bool);
}
```

`publicInputs` is the flat array in the **§6.1 order**, each a 32-byte big-endian `Fr < p`.

### 8.3 Registry call flow (reference — contract-engineer owns final form)

```solidity
function claim(
    bytes32 campaignId,
    address recipient,          // fresh, unlinked
    bytes32 nullifierHash,
    bytes calldata proof
) external {                    // called by a RELAYER, not the qualifying wallet
    Campaign storage c = campaigns[campaignId];
    require(c.root != 0, "no campaign");
    require(c.active, "inactive");
    require(!usedNullifier[campaignId][nullifierHash], "replayed");

    // Registry builds public inputs 0..3 from TRUSTED storage; 4..5 from caller-but-bound:
    bytes32[] memory pub = new bytes32[](6);
    pub[0] = c.root;                                   // not from caller
    pub[1] = bytes32(c.threshold);                     // not from caller
    pub[2] = bytes32(uint256(uint160(c.tokenAddr)));   // not from caller
    pub[3] = campaignId;                               // == in-circuit campaignId (§6.4)
    pub[4] = bytes32(uint256(uint160(recipient)));     // caller, bound in proof
    pub[5] = nullifierHash;                            // caller, bound + deduped

    require(verifier.verify(proof, pub), "bad proof");

    usedNullifier[campaignId][nullifierHash] = true;
    _mintRoomPass(recipient, campaignId);              // soulbound, to the FRESH address
}
```

**Invariant:** the only caller-controlled public inputs are `recipient` and `nullifierHash`, and both are bound inside the proof, so neither can be abused (a wrong recipient just invalidates the proof; a wrong nullifier only burns the attacker's own slot). `root/threshold/tokenAddr/campaignId` are registry-owned.

### 8.4 EIP-170 verifier size — see §12 + `circuits/BENCHMARK.md`.

---

## 9. Worked test vector (byte-exact, internally verified)

A tiny 4-leaf tree (depth 16) with one qualifying holder. **Every hash below was computed with `@zkpassport/poseidon2` v0.6.2** and the Merkle path is verified to reconstruct `root` (run `node circuits/verify_path.mjs`). Regenerate with `node circuits/test_vector.mjs`.

> ✅ **TOOLCHAIN-CONFIRMED 2026-06-14 (O-1 GREEN).** `nargo execute` on `circuits/Prover.toml` solved the witness, and `nargo test` byte-equality cases reproduce every value below with Noir's own Poseidon2; `@aztec/bb.js@0.82.2` agrees. These values ARE the production reference. The full keccak-oracle proof over this witness verifies TRUE on a real EVM (1,743,621 gas), and flipping one bit of any public input makes it verify FALSE.

### 9.1 Campaign parameters (chosen)

| | value |
|---|---|
| `chainId` | `84532` (Base Sepolia) |
| `registry` | `0x00000000000000000000000000000000deadbeef` |
| `tokenAddr` (T) | `0x00000000000000000000000000000000000000aa` |
| `snapshotBlock` (N) | `12345` |
| `threshold` (X) | `100` (base units) |
| `roomId` | `7` |
| `recipient` (fresh) | `0x00000000000000000000000000000000000000bb` |

### 9.2 campaignId fold (§6.4)

| step | value |
|---|---|
| `t1 = H2(chainId, registry)` | `0x22b1b626bcf14e5029a75355ae7ddd8c337a9bc47a5bcbdf70a193391be18957` |
| `t2 = H2(t1, tokenAddr)` | `0x1c870848e834c2ff2925debb0f86a99bce5fc4ff96d24918907144153fc9dc1d` |
| `t3 = H2(t2, snapshotBlock)` | `0x09cae455dbdfcebd091e116f0bcaa07f1cfc32372c4f949c40a9a2274e123534` |
| `t4 = H2(t3, threshold)` | `0x163c7f511638a09622d4d54d026ea1a410221b1b73276dd9095c0677b579b3df` |
| **`campaignId = H2(t4, roomId)`** | **`0x081085d2f7c2316c3a9e8f4ab0d32ed4d1aa01dd602adeaa6802c83279a508dd`** |

### 9.3 Leaves (sorted by address asc)

| i | address | balance | `claimSecret` | `claimCommitment = H1(secret)` | `leaf = H3(addr, bal, commitment)` |
|---|---|---|---|---|---|
| 0 | `0x..01` | 150 | `0x1111…1111` | `0x1b4c3387f52121b470ee627eb8f192b1f4e6ef25ffbc65ed404182fba75ed576` | `0x18cabedabf1cc47eb5fff1ebe4887422b4c17192d26777d7a071e92401024f6b` |
| 1 | `0x..02` | 90  | `0x2222…2222` | `0x238e4b15a158e2914522a9c5c607cf5853030498150cd50ad26604b1748fd4c5` | `0x1eebcdf0574af7803df153146a698b82472b0164525c463a7794c3894baa1047` |
| 2 | `0x..03` | 500 | `0x3333…3333` | `0x1ce63e402f717678dd43ed78407ec5a9cfca8513d92a8f78121a053b186a058c` | `0x1876c2c6e1a68b54b07b129b8e1d825700e002444ce9c2e7c3152c27c103bef2` |
| 3 | `0x..04` | 100 | `0x4444…4444` | `0x1c957c5900e34aefbc6ceab360fcdd5854b6a4fad01479120f38c0ef25a545db` | `0x2e39fecb5b102060d356360ccefcbef76cbb1127fc16bcc69cf0fa8629b101c4` |

### 9.4 Empty-leaf / padding

- **Empty-leaf value = field `0`.** `zero[0] = 0`; `zero[k] = H2(zero[k-1], zero[k-1])`.
- The 4 leaves occupy the left-most 4 slots; all other slots are `zero[0]`. Internal nodes over empty subtrees use the precomputed `zero[k]`.
- Precomputed zero-subtree roots (publish these with the methodology so anyone can recompute `root`):

| k | zero[k] |
|---|---|
| 0 | `0x0000…0000` |
| 1 | `0x0b63a53787021a4a962a452c2921b3663aff1ffd8d5510540f8e659e782956f1` |
| 2 | `0x0e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b2290` |
| 3 | `0x21f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a20` |
| 4 | `0x2373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e` |
| 5 | `0x120157cfaaa49ce3da30f8b47879114977c24b266d58b0ac18b325d878aafddf` |
| 6 | `0x01c28fe1059ae0237b72334700697bdf465e03df03986fe05200cadeda66bd76` |
| 7 | `0x2d78ed82f93b61ba718b17c2dfe5b52375b4d37cbbed6f1fc98b47614b0cf21b` |
| 8 | `0x067243231eddf4222f3911defbba7705aff06ed45960b27f6f91319196ef97e1` |
| 9 | `0x1849b85f3c693693e732dfc4577217acc18295193bede09ce8b97ad910310972` |
| 10 | `0x2a775ea761d20435b31fa2c33ff07663e24542ffb9e7b293dfce3042eb104686` |
| 11 | `0x0f320b0703439a8114f81593de99cd0b8f3b9bf854601abb5b2ea0e8a3dda4a7` |
| 12 | `0x0d07f6e7a8a0e9199d6d92801fff867002ff5b4808962f9da2ba5ce1bdd26a73` |
| 13 | `0x1c4954081e324939350febc2b918a293ebcdaead01be95ec02fcbe8d2c1635d1` |
| 14 | `0x0197f2171ef99c2d053ee1fb5ff5ab288d56b9b41b4716c9214a4d97facc4c4a` |
| 15 | `0x2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee9` |
| 16 (root of all-empty tree) | `0x14f44d672eb357739e42463497f9fdac46623af863eea4d947ca00a497dcdeb3` |

### 9.5 Merkle path for holder 0 (`addr=0x..01`, `bal=150`)

`path_indices = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]` (`0` = current node is LEFT child).

| level | sibling |
|---|---|
| 0 | `0x1eebcdf0574af7803df153146a698b82472b0164525c463a7794c3894baa1047` (= leaf[1]) |
| 1 | `0x0ca0b4db09c32c11cbfd7fcd37a9222b5d864f803249991c8417cbcdccf6e71d` (= H2(leaf2, leaf3)) |
| 2 | `0x0e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b2290` (= zero[2]) |
| 3 | `0x21f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a20` (= zero[3]) |
| 4 | `0x2373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e` (= zero[4]) |
| 5 | `0x120157cfaaa49ce3da30f8b47879114977c24b266d58b0ac18b325d878aafddf` (= zero[5]) |
| 6 | `0x01c28fe1059ae0237b72334700697bdf465e03df03986fe05200cadeda66bd76` (= zero[6]) |
| 7 | `0x2d78ed82f93b61ba718b17c2dfe5b52375b4d37cbbed6f1fc98b47614b0cf21b` (= zero[7]) |
| 8 | `0x067243231eddf4222f3911defbba7705aff06ed45960b27f6f91319196ef97e1` (= zero[8]) |
| 9 | `0x1849b85f3c693693e732dfc4577217acc18295193bede09ce8b97ad910310972` (= zero[9]) |
| 10 | `0x2a775ea761d20435b31fa2c33ff07663e24542ffb9e7b293dfce3042eb104686` (= zero[10]) |
| 11 | `0x0f320b0703439a8114f81593de99cd0b8f3b9bf854601abb5b2ea0e8a3dda4a7` (= zero[11]) |
| 12 | `0x0d07f6e7a8a0e9199d6d92801fff867002ff5b4808962f9da2ba5ce1bdd26a73` (= zero[12]) |
| 13 | `0x1c4954081e324939350febc2b918a293ebcdaead01be95ec02fcbe8d2c1635d1` (= zero[13]) |
| 14 | `0x0197f2171ef99c2d053ee1fb5ff5ab288d56b9b41b4716c9214a4d97facc4c4a` (= zero[14]) |
| 15 | `0x2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee9` (= zero[15]) |

### 9.6 Root + nullifier + final public inputs

| | value |
|---|---|
| **`root` R** | `0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20` |
| `diff` | `150 − 100 = 50` (`< 2^128` ✓) |
| **`nullifierHash = H2(claimSecret_0, campaignId)`** | `0x2c3be9ffca3154b8f4fbe2d11faea8b4817fcbc684fb4fcb984834d970c628e2` |

**Public inputs (canonical §6.1 order):**

| idx | name | value |
|---|---|---|
| 0 | `root` | `0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20` |
| 1 | `threshold` | `0x0000000000000000000000000000000000000000000000000000000000000064` (`100`) |
| 2 | `tokenAddr` | `0x00000000000000000000000000000000000000000000000000000000000000aa` |
| 3 | `campaignId` | `0x081085d2f7c2316c3a9e8f4ab0d32ed4d1aa01dd602adeaa6802c83279a508dd` |
| 4 | `recipient` | `0x00000000000000000000000000000000000000000000000000000000000000bb` |
| 5 | `nullifierHash` | `0x2c3be9ffca3154b8f4fbe2d11faea8b4817fcbc684fb4fcb984834d970c628e2` |

This exact witness is in `circuits/Prover.toml`. **Each implementer unit-tests byte-equality against this table.** (Indexer: build the 4-leaf tree, assert same leaves/root. Contract: feed these public inputs, assert verify-true on the real proof. Circuit: `nargo execute` should reproduce `root`.)

---

## 10. Open decisions (need Sneadus/Christopher or a co-owner)

| # | Item | Owner(s) | Blocking |
|---|---|---|---|
| ~~**O-1**~~ ✅ **CLOSED 2026-06-14** | **Poseidon2 byte-equality CONFIRMED GREEN.** Noir `Poseidon2::hash` (nargo 1.0.0-beta.2) == `@aztec/bb.js@0.82.2` == `@zkpassport/poseidon2` v0.6.2, byte-for-byte, on the §9 vector AND `poseidon2Hash([4,8])`. Proven via `nargo execute` + 4 `nargo test` byte-equality cases + a bb.js script. Production indexer code may proceed against §9. | zk + app | ~~M1~~ DONE |
| **O-2** | Exact registration-window mechanics vs snapshot N (two-layer root build). Spec fixes the leaf form + the §5.1 sig requirement; the *sequencing* (when registration opens/closes, who triggers root publish) is undecided. | app + contract | M1/M2 |
| **O-3** | Make the registry's `campaignId` storage key == the in-circuit Poseidon2-chain `campaignId` (§6.4) to remove a footgun, OR keep them distinct and document the mapping. Recommend: unify. | contract | M2 |
| ~~**O-4**~~ ✅ **CLOSED 2026-06-14** | **Toolchain pinned + frozen:** `nargo 1.0.0-beta.2` + `bb 0.82.2` (`bbup -nv 1.0.0-beta.2`). `Poseidon2::hash` present ✓; keccak-oracle UltraHonk verifier generates ✓ (21,584 B deployed, fits EIP-170). `@aztec/bb.js@0.82.2` for the indexer. (Note: the Nargo.toml comment that said 0.84.0 was wrong; corrected.) | zk | ~~M1~~ DONE |
| ~~**O-5**~~ ✅ **RESOLVED 2026-06-14** | **EIP-170 resolved by the Solidity optimizer alone** (runs=200 → 21,584 B, ~3 KB headroom; unoptimized was 30,112 B). **No library split needed.** §12 option 1. (Library-split path remains documented as a fallback if a future circuit change pushes it over.) | contract + zk | ~~M2/deploy~~ DONE |

---

## 11. Reconciliation with stale scope docs (read this, contract/app engineers)

The pre-M0 scope drafts disagree with this spec in three places. **This spec wins.**

1. **Tree depth.** zk-researcher-scope.md §2.5 says depth **32**. **SUPERSEDED → depth 16** (locked in SCOPE.md and app-engineer-scope). The circuit, indexer, and zero-subtree table here are all depth 16.
2. **Public-input array.** contract-engineer-scope.md (lines ~112–119) specifies a **5-element** array `[merkleRoot, threshold, ???, campaignId, nullifierHash]` with NO `recipient`, and an older zk draft had a **4-element** `[root, threshold, campaignId, nullifierHash]`. **SUPERSEDED → the 6-element array in §6.1** `[root, threshold, tokenAddr, campaignId, recipient, nullifierHash]`. `recipient` is now a bound public input (SCOPE §3 credential-anonymity decision); `tokenAddr` is now explicit. **Contract-engineer must update `claim()` and `INoirVerifier` doc to 6 elements in this order.**
3. **Leaf format.** app-engineer-scope.md shows `leaf = hash(address || balance)` (2-input). **SUPERSEDED → 3-input** `Poseidon2(address, balance, claimCommitment)` (claim-key address control is locked).

---

## 12. EIP-170 (24,576-byte) verifier-size resolution

**✅ MEASURED + RESOLVED 2026-06-14.** The generated UltraHonk Solidity verifier (`contracts/HonkVerifier.sol`, bb 0.82.2) is **30,112 bytes unoptimized** (over EIP-170, matching the ~33 KB working assumption) and **21,584 bytes deployed with the Solidity optimizer on (runs=200)** — **FITS the 24,576-byte limit with ~3 KB headroom.** Confirmed three ways: solc CLI `--bin-runtime`, the npm `solc@0.8.27` compiler, and a real Foundry deploy reading `extcodesize` (`contracts/test/HonkGas.t.sol`, `testCodeSize` → 21,584). **Option 1 below was sufficient; no library split was needed.** Priority list kept for the record:

1. **`bb` optimized codegen + Solidity optimizer. ← THIS RESOLVED IT.** Compile with the optimizer on (`runs = 200`). For our small circuit (4,361 gates, no in-circuit ECDSA) this brings the verifier to 21,584 B. (runs=1 → 20,657 B is even smaller; runs=∞ → 23,029 B still fits.)
2. **Library split.** If still over, split the verifier into a thin entrypoint + an external `library` (the Barretenberg tooling / community pattern supports a SELFDESTRUCT-free split). The registry holds the verifier address; the verifier delegatecalls/links the library. No protocol change.
3. **Deploy-time `--code-size-limit` is NOT a mainnet option** — it's a local/anvil flag only; do not rely on it for Base. (Sepolia/anvil can use it for early testing, but the mainnet artifact must genuinely fit via 1 or 2.)
4. **Fallback if it truly won't fit:** (a) reduce public-input count is not meaningful here (6 is already minimal); (b) evaluate the **Arbitrum-Stylus / alternative-target** Honk verifiers as a *non-Base* path — not applicable to Base mainnet, so this is not a real fallback for v1; (c) last resort: a hand-thinned verifier — **rejected for v1** (re-introduces audit surface we explicitly avoided). In practice option 1 or 2 resolves this; the only real work is measuring and, if needed, doing the library split.

**MEASURED 2026-06-14 (zk side): deployed bytecode = 21,584 B with optimizer runs=200 → fits EIP-170 via option 1 alone.** The contract-engineer only needs to ship the verifier compiled with the optimizer on (runs=200; `contracts/foundry.toml` already does this). No split, no `--code-size-limit`, no fallback required for v1.

---

## 13. Sign-off

- [x] zk-researcher (author) — M0 benchmark + O-1 confirmation complete 2026-06-14.
- [ ] contract-engineer (confirms §6, §8, §12, reconciliation §11.2)
- [ ] app-engineer (confirms §2.4, §4, §5.3, §9, reconciliation §11.1/§11.3)
- [x] **toolchain triangulation passed (O-1, 2026-06-14)** — §9 vector confirmed byte-equal across Noir (nargo 1.0.0-beta.2) / `@aztec/bb.js@0.82.2` / `@zkpassport/poseidon2` v0.6.2. Circuit compiles (4,361 gates), all 8 `nargo test` pass, end-to-end keccak proof verifies TRUE on a real EVM (1.74M gas), verifier fits EIP-170 (21,584 B).
