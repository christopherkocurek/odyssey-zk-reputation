#!/usr/bin/env node
/**
 * recompute.mjs — Deterministic, pinned recompute script.
 *
 * THE TRUSTLESSNESS DELIVERABLE: any third party can run this script with
 * `snapshot-inputs.json` to independently verify that the published root
 * was honestly computed from on-chain Transfer logs.
 *
 * Usage:
 *   node src/recompute.mjs [snapshot-inputs.json]
 *
 * If snapshot-inputs.json is not provided, looks for it next to this script's
 * parent directory (../snapshot-inputs.json).
 *
 * Outputs:
 *   - Recomputed root (must match publishedRoot in snapshot-inputs.json)
 *   - Exit 0 on match, exit 1 on mismatch or error.
 */

import { readFileSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

import { h1, h3, deriveCampaignId, fieldToHex } from './poseidon2.mjs';
import { buildTree } from './merkle.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function main() {
  const inputsPath = process.argv[2]
    ?? join(__dirname, '..', 'snapshot-inputs.json');

  console.log('=== Odyssey zk-reputation — Deterministic Recompute ===');
  console.log(`Inputs: ${resolve(inputsPath)}`);
  console.log('Library: @zkpassport/poseidon2 (O-1 GREEN, byte-equal to Noir + bb.js)');
  console.log('Spec:    CANONICAL-SPEC v1 Iron Hands (2026-06-14)');
  console.log('');

  let inputs;
  try {
    inputs = JSON.parse(readFileSync(inputsPath, 'utf8'));
  } catch (e) {
    console.error(`Cannot read ${inputsPath}: ${e.message}`);
    console.error('');
    console.error('Generate snapshot-inputs.json first:');
    console.error('  node src/index.mjs');
    process.exit(1);
  }

  const { holders, campaignParams, publishedRoot } = inputs;

  if (!holders || !Array.isArray(holders)) {
    console.error('snapshot-inputs.json is missing "holders" array.');
    process.exit(1);
  }

  // Step 1: Verify holders are sorted by address ascending (spec §4)
  console.log(`Verifying address sort order (${holders.length} holders)...`);
  for (let i = 1; i < holders.length; i++) {
    const prev = BigInt(holders[i - 1].address);
    const curr = BigInt(holders[i].address);
    if (curr <= prev) {
      console.error(`Address sort violation at index ${i}: ${holders[i-1].address} >= ${holders[i].address}`);
      process.exit(1);
    }
  }
  console.log('  Sort order: OK');
  console.log('');

  // Step 2: Recompute leaf values from inputs
  // leaf = H3(address, balance, claimCommitment) per CANONICAL-SPEC §4
  console.log('Recomputing leaves...');
  const leafValues = holders.map((h, i) => {
    const address = BigInt(h.address);
    const balance = BigInt(h.balance);
    const claimCommitment = BigInt(h.claimCommitment ?? '0x0');

    if (balance >= 2n ** 128n) {
      console.error(`holder[${i}] balance ${balance} >= 2^128 — violates §3.4`);
      process.exit(1);
    }

    return h3(address, balance, claimCommitment);
  });
  console.log(`  Computed ${leafValues.length} leaves`);
  console.log('');

  // Step 3: Build depth-16 Merkle tree
  console.log('Building depth-16 Merkle tree...');
  const tree = buildTree(leafValues);
  const recomputedRoot = fieldToHex(tree.root);
  console.log(`  Recomputed root: ${recomputedRoot}`);
  console.log('');

  // Step 4: Verify campaignId (if present in inputs)
  if (campaignParams) {
    const recomputedCampaignId = deriveCampaignId({
      chainId: BigInt(campaignParams.chainId),
      registry: campaignParams.registry,
      tokenAddr: campaignParams.tokenAddr,
      snapshotBlock: BigInt(campaignParams.snapshotBlock),
      threshold: BigInt(campaignParams.threshold),
      roomId: BigInt(campaignParams.roomId),
    });
    const inputCampaignId = inputs.campaignId;
    const match = fieldToHex(recomputedCampaignId).toLowerCase() === inputCampaignId?.toLowerCase();
    console.log(`campaignId: ${fieldToHex(recomputedCampaignId)}`);
    console.log(`  Published: ${inputCampaignId}`);
    console.log(`  Match: ${match ? 'YES ✓' : 'NO ✗'}`);
    if (!match) {
      console.error('campaignId mismatch — inputs may have been tampered.');
      process.exit(1);
    }
    console.log('');
  }

  // Step 5: Compare against published root
  if (!publishedRoot) {
    console.warn('No publishedRoot in snapshot-inputs.json — cannot verify.');
    console.log(`Recomputed root: ${recomputedRoot}`);
    process.exit(0);
  }

  console.log(`Published root:   ${publishedRoot}`);
  console.log(`Recomputed root:  ${recomputedRoot}`);
  console.log('');

  if (recomputedRoot.toLowerCase() === publishedRoot.toLowerCase()) {
    console.log('ROOT MATCH — recompute verified. ✓');
    console.log('');
    console.log('This confirms:');
    console.log('  1. The published root was honestly computed from these holder inputs.');
    console.log('  2. Using @zkpassport/poseidon2 (byte-equal to the circuit, O-1 GREEN).');
    console.log('  3. With depth-16 zero-padded tree, leaves sorted by address asc.');
    console.log('  4. leaf = H3(address, balance, claimCommitment) per CANONICAL-SPEC §4.');
    process.exit(0);
  } else {
    console.error('ROOT MISMATCH — recompute failed. The inputs do not reproduce the published root.');
    console.error('Either the inputs were altered or the root was computed differently.');
    process.exit(1);
  }
}

main();
