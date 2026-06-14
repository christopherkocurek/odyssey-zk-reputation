# Circuit Benchmarks — exact commands to get REAL numbers

> **Status: MEASURED on 2026-06-14** (Apple M3 Pro, 12 cores, macOS 14.4). The toolchain was installed and the circuit was compiled, proved, verified, and the Solidity verifier deployed in a Foundry EVM. All "(estimate)" values below have been replaced with measured numbers. **O-1 Poseidon2 byte-equality: GREEN** (Noir == @aztec/bb.js@0.82.2 == @zkpassport/poseidon2, byte-for-byte). The runbook is kept below for reproduction.
>
> **PINNED TOOLCHAIN (resolves O-4):**
> - `nargo` **1.0.0-beta.2** (noirc `1a2a08cbcb68646ff1aaef383cfc1798933c1355`) via `noirup --version 1.0.0-beta.2`
> - `bb` **0.82.2** via `bbup -nv 1.0.0-beta.2` (bbup's canonical `bb-versions.json` maps `1.0.0-beta.2 -> 0.82.2`; 0.82.2 is ALSO the version that patches the UltraHonk soundness bug bbup warns about for `<0.82.2`). **The Nargo.toml header previously said 0.84.0 — that was wrong; corrected to 0.82.2.**
> - Indexer/browser reference: `@aztec/bb.js`**@0.82.2** (same C++ backend ⇒ byte-identical).
>
> **MEASURED HEADLINE NUMBERS (2026-06-14):**
> | Metric | Measured value |
> |---|---|
> | ACIR opcodes (`nargo info`) | **112** |
> | UltraHonk circuit size (`bb gates`) | **4,361** gates |
> | Proof size (keccak oracle, binary) | **14,276 bytes** (440 proof fields + 6 public-input fields + header) |
> | Native proving (warm, `bb prove`) | **~0.13 s** (cold first run ~0.6 s) |
> | Verifier source | 78 KB / 1,883 lines, `NUMBER_OF_PUBLIC_INPUTS = 6` ✓ |
> | Verifier **deployed bytecode** (optimizer runs=200) | **21,584 bytes → FITS EIP-170 (24,576)** with ~3 KB headroom. Unoptimized = 30,112 (over). Resolved by the **optimizer alone**; no library split needed. |
> | On-chain `verify()` gas (real proof, real EVM) | **1,743,621 gas** (Foundry, optimizer runs=200). Tampered public input → `verify=false` (binding confirmed). |
>
> ⚠️ Note: the measured verify gas (**~1.74M**) is materially higher than the old ~440k–700k estimate; UltraHonk + keccak transcript is heavier than the pre-M0 guess. Budget accordingly (still a few cents on Base; ~$0.01–0.05 range depending on gas price).

---

## 0. Install the pinned toolchain (one time)

```bash
# Noir (nargo) via noirup
curl -L https://raw.githubusercontent.com/noir-lang/noirup/main/install | bash
noirup --version 1.0.0-beta.2        # PIN. installs noirc 1a2a08c. (VERIFIED 2026-06-14)

# Barretenberg (bb) via bbup, PAIRED to that nargo
curl -L https://raw.githubusercontent.com/AztecProtocol/aztec-packages/master/barretenberg/bbup/install | bash
bbup -nv 1.0.0-beta.2                  # auto-resolves to bb 0.82.2 (the paired+patched version)

export PATH="$HOME/.nargo/bin:$HOME/.bb:$PATH"
nargo --version    # => 1.0.0-beta.2
bb --version       # => v0.82.2  (Aztec Barretenberg, NOT the Browserbase 'bb' that ships v0.5.x)
```

> ⚠️ MEASURED REALITY (2026-06-14): on this machine `which bb` resolved to `/opt/homebrew/bin/bb` = **Browserbase CLI v0.5.6**. You MUST prepend `$HOME/.bb` to PATH so the Aztec `bb` (`~/.bb/bb`, prints `v0.82.2`) wins. All commands below assume that PATH.

> ⚠️ If `bb --version` prints a Browserbase/Node banner, the wrong `bb` is shadowing it — fix PATH so the Aztec `bb` (usually `~/.bb/bb`) wins.

> ⚠️ Version check: this circuit uses `std::hash::poseidon2::Poseidon2::hash(input, N)`, which exists on `1.0.0-beta.x` but was removed on Noir master. If `nargo compile` errors on `Poseidon2::hash`, you're on too-new a nargo — pin back, or update `src/poseidon2.nr` to the new API and **re-run step 4 to regenerate the test vector** in the spec.

---

## 1. Compile + count constraints (REAL constraint count)

```bash
cd circuits
nargo compile
nargo info               # ACIR opcodes per function (measured: 112)
bb gates -b ./target/holder_threshold.json   # REAL UltraHonk circuit size (measured: 4361)
```

→ MEASURED 2026-06-14: `nargo info` = **112 ACIR opcodes**; `bb gates` = **4,361** gates. (`bb gates` is the real backend size — `nargo info` only counts ACIR opcodes, not the lowered range-check/Poseidon2 constraints.)

> ⚠️ Two source fixes were required before this compiled (the circuit was authored without a compiler): (1) `Nargo.toml` `compiler_version = ">=1.0.0-beta.2"` is REJECTED by this nargo ("Requirements may only refer to full releases") — the field was removed (toolchain is pinned via noirup/bbup instead). (2) nargo 1.0.0-beta.2 only accepts **ASCII in comments** — all Unicode box-drawing / `§` / `≥` chars in `src/main.nr` and `src/poseidon2.nr` were transliterated to ASCII. No circuit logic changed.

---

## 2. Generate the verification key with the keccak oracle

```bash
# bb 0.82.2 syntax (note: --scheme ultra_honk required; -o is a DIRECTORY that must exist).
mkdir -p ./target/vk_out
bb write_vk --scheme ultra_honk --oracle_hash keccak \
  -b ./target/holder_threshold.json -o ./target/vk_out      # writes ./target/vk_out/vk
```

---

## 3. Generate the Solidity verifier + measure its bytecode size (EIP-170)

```bash
bb write_solidity_verifier --scheme ultra_honk \
  -k ./target/vk_out/vk -o ../contracts/HonkVerifier.sol

# Measure deployed bytecode size against the 24,576-byte EIP-170 limit, optimizer ON.
# (solc CLI, OR the npm `solc` package, OR Foundry below — all agree.)
solc --optimize --optimize-runs 200 --bin-runtime ./HonkVerifier.sol \
  | tail -1 | tr -d '\n' | wc -c | awk '{print "runtime hex chars:", $1, "-> bytes:", $1/2}'
```

→ MEASURED 2026-06-14: **unoptimized 30,112 B (over) → optimizer runs=200 = 21,584 B → FITS EIP-170** with ~3 KB headroom. **Resolved by the optimizer alone — NO library split needed (§12 option 1).** (runs=1 → 20,657 B; runs=∞ → 23,029 B; all fit.) The generated verifier has `NUMBER_OF_PUBLIC_INPUTS = 6` and the `verify(bytes,bytes32[])` interface, matching §6.1/§8.2. Saved to `contracts/HonkVerifier.sol`.

Alternatively, via Foundry (recommended, since you'll want fork tests anyway):

```bash
forge build
# then in a Foundry test, deploy HonkVerifier and read code size:
#   uint256 size; address v = address(new HonkVerifier());
#   assembly { size := extcodesize(v) }
#   assertLt(size, 24576, "EIP-170");
```

---

## 4. Execute the witness + CONFIRM the canonical test vector (CRITICAL — gates O-1)

```bash
# Uses Prover.toml (the §9 vector). Generates the witness; the in-circuit asserts
# (node==root, computed_nullifier==nullifier_hash) make this SOLVE only if Noir's
# Poseidon2 reproduces the §9 root + nullifier from the private witness.
nargo execute holder_witness                # MEASURED: "Circuit witness successfully solved"

# Prove + write_vk + verify end to end (bb 0.82.2 syntax):
mkdir -p ./target/proof_out ./target/vk_out
bb prove   --scheme ultra_honk --oracle_hash keccak -b ./target/holder_threshold.json -w ./target/holder_witness.gz -o ./target/proof_out
bb write_vk --scheme ultra_honk --oracle_hash keccak -b ./target/holder_threshold.json -o ./target/vk_out
bb verify  --scheme ultra_honk --oracle_hash keccak -k ./target/vk_out/vk -p ./target/proof_out/proof   # MEASURED: "Proof verified successfully"
```

**O-1 Poseidon2 triangulation — RESOLVED GREEN 2026-06-14:**

```bash
# (a) PINNED Noir: `nargo execute` solved the witness (above) AND `nargo test` includes
#     4 explicit byte-equality tests (test_o1_poseidon2_*) that recompute the §9
#     claimCommitment / leaf / campaignId / nullifier / root with Noir's own Poseidon2
#     and assert == the §9 constants. All 8 tests pass.  ⇒ Noir matches §9 exactly.

# (b) @aztec/bb.js@0.82.2 (canonical TS reference; MUST match the prover's bb version):
cd /tmp && mkdir bbcheck && cd bbcheck && npm init -y && npm i @aztec/bb.js@0.82.2
node -e '
const { BarretenbergSync, Fr } = require("@aztec/bb.js");
(async () => {
  const api = await BarretenbergSync.initSingleton();
  const h = api.poseidon2Hash([new Fr(4n), new Fr(8n)]);
  console.log("bb.js@0.82.2 poseidon2Hash([4,8]) =", h.toString());
  // => 0x2bcaeb6d58bb38baf753d58c3c96618fea82163345295eb40e88344eeb0ce2a1
})();'

# (c) Indexer pure-JS lib (already in repo). NOTE: verify_reference.mjs had a STALE WRONG
# hardcoded "expected" (0x02bcaeb6...455e5b40...) that did NOT match bb.js — it was a
# pre-toolchain typo, now corrected. The lib's ACTUAL output matches bb.js byte-for-byte.
cd <repo>/circuits && node verify_reference.mjs    # MATCH: true
```

**VERDICT (O-1): GREEN.** Noir == @aztec/bb.js@0.82.2 == @zkpassport/poseidon2, byte-for-byte, on `poseidon2Hash([4,8])` AND on every §9 digest (claimCommitment, leaf, campaignId, nullifierHash, root). The §9 vector is now toolchain-confirmed and production indexer code may proceed against it. The only artifact that was wrong was the stale "expected" constant in `verify_reference.mjs` (fixed) — never the actual hashes.

**Pass condition (MET 2026-06-14):** the `root` Noir computes equals the §9 root, AND bb.js + the indexer lib agree on `poseidon2Hash([4,8])`. All true. → O-1 GREEN.

---

## 5. Measure proving time (browser-relevant) + proof size

```bash
# Native proving time (laptop baseline) — bb 0.82.2 syntax:
time bb prove --scheme ultra_honk --oracle_hash keccak \
  -b ./target/holder_threshold.json -w ./target/holder_witness.gz -o ./target/proof_out
ls -l ./target/proof_out/proof          # proof size in bytes

# In-browser (WASM) timing — STILL TODO. Use @noir-lang/noir_js + @aztec/bb.js@0.82.2
# in a tiny vite app; log Date.now() around `await backend.generateProof(witness)`.
# Test on a laptop AND a mid-tier phone.
```

→ MEASURED 2026-06-14: native proving **~0.13 s warm / ~0.6 s cold** (M3 Pro), proof size **14,276 bytes**. **WASM/browser proving is the one number still un-measured** — needs the vite harness above (priority before any UX claim).

---

## 6. Measure on-chain verify gas (REAL gas) — DONE 2026-06-14

A real Foundry test lives at `contracts/test/HonkGas.t.sol` (`foundry.toml` sets optimizer runs=200). It deploys the real `HonkVerifier`, embeds the real keccak proof (440 fields) + the §9 public-input array, and snapshots gas. Reproduce:

```bash
# 1) Emit the proof in `fields` form and split off the 6 public inputs:
bb prove --scheme ultra_honk --oracle_hash keccak --output_format fields \
  -b ./target/holder_threshold.json -w ./target/holder_witness.gz -o ./target/proof_fields
#    proof_fields.json = 446 fields; first 6 are EXACTLY the §6.1 public inputs (root,
#    threshold=0x64, tokenAddr=0xaa, campaignId, recipient=0xbb, nullifierHash).
#    The Solidity verifier wants the remaining 440 fields as `bytes` + the 6 as bytes32[].
# 2) forge test (in contracts/):
forge test -vvv --match-contract HonkGasTest
```

→ MEASURED 2026-06-14:
- `testCodeSize` → **21,584 bytes** (< 24,576, EIP-170 OK).
- `testVerifyGas` → **verify() = 1,743,621 gas**, proof verifies TRUE.
- `testVerifyRejectsTamperedPublicInput` → flipping one bit of the nullifier makes `verify` return FALSE (binding confirmed).

The **~1.74M verify gas is ~2.5–4x the old ~440k–700k estimate** — UltraHonk + keccak transcript is heavier than guessed. Per-claim total ≈ 1.74M + registry overhead (~60k–120k) ≈ **1.8M–1.9M gas** (still a few cents on Base at typical L2 gas prices).

---

## 7. EIP-170 — RESOLVED 2026-06-14 (optimizer alone, no split)

The optimizer alone brings the verifier from **30,112 B (unoptimized, over)** to **21,584 B (runs=200, fits)** — §12 option 1. **No library split was needed.** (For the record, if a future circuit change pushes it back over: runs=1 gives the smallest deployed size at 20,657 B; beyond that, the library-split path in §12 option 2 remains available, owned by contract-engineer.)

---

## Estimates vs MEASURED (2026-06-14)

| Metric | OLD estimate | **MEASURED 2026-06-14 (M3 Pro, macOS 14.4)** |
|---|---|---|
| ACIR opcodes | — | **112** (`nargo info`) |
| Circuit size (Honk gates) | ~6k–15k | **4,361** (`bb gates`) — *leaner than estimated* |
| Verifier bytecode (deployed) | ~33 KB (over EIP-170) before optimizer | **30,112 B unoptimized → 21,584 B with optimizer (runs=200) → FITS** |
| Proof size | low single-digit KB | **14,276 bytes** (binary, keccak oracle) |
| Native proving | ~1–3 s laptop | **~0.13 s warm / ~0.6 s cold** (`bb prove`, native) |
| WASM proving | ~2–10 s laptop / ~5–20 s mid phone | **NOT yet measured** — needs the vite/bb.js WASM harness (step 5). Native is ~0.13 s; WASM is typically 5–20x slower, so expect ~1–3 s laptop / a few s on a phone, but MEASURE before quoting. |
| Verify gas | ~440k–700k | **1,743,621** (Foundry, real proof, real EVM) — *materially higher than estimate* |
| Per-claim total | ~0.5M–0.85M gas | **~1.74M verify + registry overhead (~60k–120k) ≈ 1.8M–1.9M gas** → still a few cents on Base |

> The only un-measured item is **WASM/browser proving time** (requires a small vite + `@noir-lang/noir_js` + `@aztec/bb.js@0.82.2` app, ideally tested on a phone). Everything else is measured.
