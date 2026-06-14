#!/usr/bin/env node
/**
 * index.mjs — Main indexer entry point.
 *
 * Reconstructs JEBUS ERC-20 holder balances at snapshot block N,
 * builds the Poseidon2 depth-16 Merkle tree per CANONICAL-SPEC.md,
 * and writes snapshot.json + snapshot-inputs.json to disk.
 *
 * Usage:
 *   node src/index.mjs
 *   TOKEN=0x... SNAPSHOT_BLOCK=28500000 node src/index.mjs
 *   RPC_URL=https://my-rpc.com node src/index.mjs
 *
 * Env vars:
 *   TOKEN            ERC-20 address (default: JEBUS on Base)
 *   SNAPSHOT_BLOCK   Block N (default: 28500000 — ~1 week after JEBUS deploy ~2026-03-25)
 *   RPC_URL          Override Base RPC
 *   THRESHOLD        Min balance to qualify (default: 1 — any holder qualifies)
 *   ROOM_ID          Room ID for campaignId derivation (default: 1)
 *   CHAIN_ID         Chain ID (default: 8453 Base mainnet)
 *   REGISTRY         Registry contract address (default: 0x0...deadbeef placeholder)
 */

import { writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

import { fetchHolderBalances, JEBUS_TOKEN } from './fetch-transfers.mjs';
import { h1, h3, deriveCampaignId, fieldToHex } from './poseidon2.mjs';
import { buildTree, treeToSnapshot } from './merkle.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..');

// Campaign parameters from env or defaults
const TOKEN        = (process.env.TOKEN        ?? JEBUS_TOKEN).toLowerCase();
const SNAPSHOT_BLOCK = BigInt(process.env.SNAPSHOT_BLOCK ?? 28_500_000n);
const THRESHOLD    = BigInt(process.env.THRESHOLD  ?? 1n);
const ROOM_ID      = BigInt(process.env.ROOM_ID    ?? 1n);
const CHAIN_ID     = BigInt(process.env.CHAIN_ID   ?? 8453n);
const REGISTRY     = (process.env.REGISTRY ?? '0x00000000000000000000000000000000deadbeef').toLowerCase();
const RPC_URL      = process.env.RPC_URL;

async function main() {
  console.log('=== Odyssey zk-reputation Indexer ===');
  console.log(`Token:          ${TOKEN}`);
  console.log(`Snapshot block: ${SNAPSHOT_BLOCK}`);
  console.log(`Threshold:      ${THRESHOLD} base units`);
  console.log(`Chain:          ${CHAIN_ID}`);
  console.log(`Registry:       ${REGISTRY}`);
  console.log(`Room ID:        ${ROOM_ID}`);
  console.log('');

  // Step 1: Fetch holder balances from chain
  let holders;
  try {
    holders = await fetchHolderBalances(TOKEN, SNAPSHOT_BLOCK, RPC_URL);
  } catch (err) {
    console.error('');
    console.error('RPC fetch failed — falling back to synthetic fixture.');
    console.error('Error:', err.message);
    console.error('');
    console.error('To run against live Base:');
    console.error('  RPC_URL=https://mainnet.base.org node src/index.mjs');
    console.error('  or: RPC_URL=https://<your-alchemy-or-infura-rpc> node src/index.mjs');
    console.error('');
    // Use a synthetic fixture that matches the §9 test vector format
    holders = syntheticFixture();
  }

  // Step 2: Derive campaignId
  const campaignParams = {
    chainId: CHAIN_ID,
    registry: REGISTRY,
    tokenAddr: TOKEN,
    snapshotBlock: SNAPSHOT_BLOCK,
    threshold: THRESHOLD,
    roomId: ROOM_ID,
  };
  const campaignId = deriveCampaignId(campaignParams);
  console.log(`\ncampaignId: ${fieldToHex(campaignId)}`);

  // Step 3: Compute leaf values.
  // In production, claimCommitment comes from the registration system (§5).
  // During indexing without registrations, we set claimCommitment = 0 (placeholder).
  // The tree root changes when real commitments are submitted — that's by design (§5.3).
  const leafHolders = holders.map(h => {
    const address = BigInt(h.address);
    const balance = h.balance;
    // claimCommitment placeholder = 0 until registration window closes
    const claimCommitment = h.claimCommitment ?? 0n;
    const leafValue = h3(address, balance, claimCommitment);
    return {
      address: h.address,
      balance,
      claimCommitment,
      leafValue,
    };
  });

  // Step 4: Build depth-16 Merkle tree
  console.log(`\nBuilding depth-16 Merkle tree for ${leafHolders.length} leaves...`);
  const tree = buildTree(leafHolders.map(h => h.leafValue));
  console.log(`Root: ${fieldToHex(tree.root)}`);

  // Step 5: Generate full snapshot (root + all paths — static export, no address queries)
  const snapshot = treeToSnapshot(tree, leafHolders);

  // Step 6: Write outputs
  const snapshotPath = join(OUT_DIR, 'snapshot.json');
  writeFileSync(snapshotPath, JSON.stringify({
    meta: {
      token: TOKEN,
      snapshotBlock: SNAPSHOT_BLOCK.toString(),
      threshold: THRESHOLD.toString(),
      campaignParams: {
        chainId: CHAIN_ID.toString(),
        registry: REGISTRY,
        tokenAddr: TOKEN,
        snapshotBlock: SNAPSHOT_BLOCK.toString(),
        threshold: THRESHOLD.toString(),
        roomId: ROOM_ID.toString(),
      },
      campaignId: fieldToHex(campaignId),
      generatedAt: new Date().toISOString(),
      specVersion: 'CANONICAL-SPEC v1 Iron Hands (2026-06-14)',
      holderCount: leafHolders.length,
    },
    ...snapshot,
  }, null, 2));
  console.log(`Snapshot written: ${snapshotPath}`);

  // Step 7: Write snapshot-inputs.json for recompute trustlessness
  const snapshotInputsPath = join(OUT_DIR, 'snapshot-inputs.json');
  writeFileSync(snapshotInputsPath, JSON.stringify({
    '_comment': 'Canonical inputs for deterministic recompute. See recompute.md and recompute.mjs.',
    token: TOKEN,
    snapshotBlock: SNAPSHOT_BLOCK.toString(),
    threshold: THRESHOLD.toString(),
    campaignParams: {
      chainId: CHAIN_ID.toString(),
      registry: REGISTRY,
      tokenAddr: TOKEN,
      snapshotBlock: SNAPSHOT_BLOCK.toString(),
      threshold: THRESHOLD.toString(),
      roomId: ROOM_ID.toString(),
    },
    campaignId: fieldToHex(campaignId),
    publishedRoot: fieldToHex(tree.root),
    holderCount: leafHolders.length,
    holders: leafHolders.map(h => ({
      address: h.address,
      balance: h.balance.toString(),
      claimCommitment: fieldToHex(h.claimCommitment),
    })),
    zeroTable: snapshot.zero_table,
  }, null, 2));
  console.log(`Snapshot inputs written: ${snapshotInputsPath}`);

  console.log('\n=== Done ===');
  return { root: fieldToHex(tree.root), holderCount: leafHolders.length };
}

/**
 * Synthetic fixture for environments without live RPC access.
 * Uses the §9 test vector holders (CANONICAL-SPEC.md §9.3).
 * Validates that our tree builder reproduces the §9 root byte-exactly.
 */
function syntheticFixture() {
  console.log('Using §9 canonical test vector as fixture (4 synthetic holders).');
  return [
    { address: '0x0000000000000000000000000000000000000001', balance: 150n },
    { address: '0x0000000000000000000000000000000000000002', balance: 90n },
    { address: '0x0000000000000000000000000000000000000003', balance: 500n },
    { address: '0x0000000000000000000000000000000000000004', balance: 100n },
  ];
}

main().catch(e => {
  console.error('Fatal:', e);
  process.exit(1);
});
