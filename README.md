# Iron Hands — ZK Proof of Holdings

**Prove you held ≥ X of a token since an early block — without revealing your wallet or your balance — and use that proof to enter gated rooms.**

A privacy-preserving, zero-knowledge reputation primitive for the [Odyssey](https://odyssey.fun) ecosystem on **Base**. *"Prove you held. Don't show what."*

> ⚠️ **Status: early / pre-audit / testnet-first.** This is an independent, community-built protocol. It is **not affiliated with or endorsed by** the Odyssey / Interplay protocol team. Do not use with real value until audited.

---

## What it does

On a transparent chain, *who holds what* is fully public — copy-traders, snipers, and leaderboards can see every wallet. Iron Hands lets a holder prove a true statement about their on-chain history:

> *"I held at least **X** of token **T** as of snapshot block **N**."*

…and nothing else. The wallet address and the exact balance are **private inputs to a zero-knowledge proof** and never touch a server or the chain. A valid proof issues a non-transferable credential that gates access to private rooms. Reputation as a flex, conviction without the doxx.

## How it works

1. **Snapshot → Merkle root.** An indexer reconstructs every holder's balance of token T at block N *purely from public ERC-20 Transfer logs* (immutable history), builds a Poseidon2 Merkle tree, and publishes the root on Base. The indexer is **reproducible** — anyone can recompute the root from public chain data, so qualification is trustless, not "trust our server."
2. **Client-side proof.** In the browser (WASM), the holder generates a Noir proof: *"I know a leaf `(address, balance)` with a Merkle path to the published root, where `balance ≥ X`, I control `address`, and here is a campaign-bound nullifier."* The address and balance never leave the device.
3. **Verify → credential.** A `ReputationRegistry` verifies the proof on-chain, checks the nullifier (anti-replay), and issues a soulbound credential **to a fresh, unlinked address** via a relayer — so nothing on-chain links the qualifying wallet to the credential.
4. **Gated entry.** A `RoomGate` admits credential holders to a private room.

## Design choices

- **Noir + Barretenberg UltraHonk**, **no trusted setup** — preserves the "recompute it yourself" trustlessness.
- **Client-side proving** — privacy is enforced on the device, not promised by a server.
- **Non-custodial** — the system gates access/reputation; it never holds user funds.
- **Reproducible snapshots** — the root is derived from immutable Transfer logs by a public, pinned script.

## Measured benchmarks

Real numbers (nargo `1.0.0-beta.2`, bb `0.82.2`; Apple M3 Pro; 2026-06-14):

| Metric | Value |
|---|---|
| Circuit size | **4,361 gates** |
| Proof size | **14,276 bytes** (keccak oracle) |
| Native proving time | **~0.13 s** (warm) |
| Browser / WASM proving time | **~0.55–0.67 s** (warm, sub-second) |
| On-chain `verify()` gas | **~1,749,601** |
| Verifier bytecode | **21,584 bytes** (optimizer on) — fits the EIP-170 24,576-byte limit |

The Poseidon2 implementation is verified **byte-identical** between the Noir circuit and the JavaScript indexer (`@aztec/bb.js`, `@zkpassport/poseidon2`).

## Repo layout

```
docs/CANONICAL-SPEC.md   ⭐ the cross-component contract (hash, leaf, tree, nullifier, public inputs, test vector)
circuits/                the Noir circuit + benchmark harness + test vectors
contracts/               registry, soulbound credential (ERC-5192), room gate, verifier — Foundry (32 tests green)
indexer/                 reproducible snapshot service (Transfer logs → Poseidon2 Merkle root) + public recompute script
app/                     in-browser (WASM) proving harness + benchmark
```

## Build & test

```bash
# Toolchain (pinned)
noirup --version 1.0.0-beta.2
bbup -nv 1.0.0-beta.2

# Circuit
cd circuits
nargo test          # soundness + Poseidon2 byte-equality vectors
nargo info          # constraint count
# see circuits/BENCHMARK.md for proving + verifier-size + gas reproduction

# Contracts (Foundry)
cd contracts
forge install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts
forge test          # 32 tests: soundness gates, soulbound, replay, gating

# Indexer (reproducible snapshot)
cd indexer && npm install
node src/recompute.mjs   # independently recompute + byte-match a published root
```

Read [`docs/CANONICAL-SPEC.md`](docs/CANONICAL-SPEC.md) before touching any circuit, indexer, or contract code — every constant there is part of a cross-component contract, and changing one silently breaks every proof.

## Security

Pre-audit. Known properties and caveats are documented in the spec. The model is sybil-**resistant**, not sybil-proof — the one unforgeable property is that you cannot retroactively have held a token at a past block. Do not attach real value before an audit and an independent re-computation of any published snapshot root.

## License

[MIT](LICENSE) © 2026 Christopher Kocurek
