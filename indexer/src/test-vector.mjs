#!/usr/bin/env node
/**
 * test-vector.mjs — Validate our indexer's Poseidon2 + Merkle implementation
 * against the CANONICAL-SPEC.md §9 test vector.
 *
 * Must reproduce byte-exactly:
 *   - All 4 leaf values (§9.3)
 *   - The zero table (§9.4)
 *   - The Merkle path for holder 0 (§9.5)
 *   - root R (§9.6)
 *   - nullifierHash (§9.6)
 *   - campaignId (§9.2)
 *
 * Run: node src/test-vector.mjs
 * Expected: all assertions PASS and "ALL TESTS PASSED" printed.
 */

import { h1, h2, h3, deriveCampaignId, fieldToHex, hexToField } from './poseidon2.mjs';
import { buildTree, getMerklePath, verifyPath, getZeroTable, DEPTH } from './merkle.mjs';

let failed = 0;
let passed = 0;

function assert(label, got, expected) {
  const g = typeof got === 'bigint' ? fieldToHex(got) : got;
  const e = typeof expected === 'string' && !expected.startsWith('0x') ? expected : expected;
  if (g.toLowerCase() === e.toLowerCase()) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}`);
    console.error(`    got:      ${g}`);
    console.error(`    expected: ${e}`);
    failed++;
  }
}

console.log('=== CANONICAL-SPEC §9 Test Vector Validation ===\n');

// ── §9.1 Campaign parameters ─────────────────────────────────────────────────
const chainId       = 84532n;
const registry      = '0x00000000000000000000000000000000deadbeef';
const tokenAddr     = '0x00000000000000000000000000000000000000aa';
const snapshotBlock = 12345n;
const threshold     = 100n;
const roomId        = 7n;
const recipient     = 0x00000000000000000000000000000000000000bbn;

// ── §9.2 campaignId fold ─────────────────────────────────────────────────────
console.log('§9.2 campaignId fold:');
const campaignId = deriveCampaignId({ chainId, registry, tokenAddr, snapshotBlock, threshold, roomId });
assert('campaignId',
  campaignId,
  '0x081085d2f7c2316c3a9e8f4ab0d32ed4d1aa01dd602adeaa6802c83279a508dd'
);
console.log('');

// ── §9.3 Leaves ──────────────────────────────────────────────────────────────
console.log('§9.3 Leaves:');
const holderData = [
  { addr: 0x0000000000000000000000000000000000000001n, bal: 150n, secret: 0x1111111111111111111111111111111111111111111111111111111111111111n },
  { addr: 0x0000000000000000000000000000000000000002n, bal:  90n, secret: 0x2222222222222222222222222222222222222222222222222222222222222222n },
  { addr: 0x0000000000000000000000000000000000000003n, bal: 500n, secret: 0x3333333333333333333333333333333333333333333333333333333333333333n },
  { addr: 0x0000000000000000000000000000000000000004n, bal: 100n, secret: 0x4444444444444444444444444444444444444444444444444444444444444444n },
];

const EXPECTED_CC = [
  '0x1b4c3387f52121b470ee627eb8f192b1f4e6ef25ffbc65ed404182fba75ed576',
  '0x238e4b15a158e2914522a9c5c607cf5853030498150cd50ad26604b1748fd4c5',
  '0x1ce63e402f717678dd43ed78407ec5a9cfca8513d92a8f78121a053b186a058c',
  '0x1c957c5900e34aefbc6ceab360fcdd5854b6a4fad01479120f38c0ef25a545db',
];
const EXPECTED_LEAF = [
  '0x18cabedabf1cc47eb5fff1ebe4887422b4c17192d26777d7a071e92401024f6b',
  '0x1eebcdf0574af7803df153146a698b82472b0164525c463a7794c3894baa1047',
  '0x1876c2c6e1a68b54b07b129b8e1d825700e002444ce9c2e7c3152c27c103bef2',
  '0x2e39fecb5b102060d356360ccefcbef76cbb1127fc16bcc69cf0fa8629b101c4',
];

const leaves = [];
const claimCommitments = [];
for (let i = 0; i < holderData.length; i++) {
  const cc = h1(holderData[i].secret);
  const leaf = h3(holderData[i].addr, holderData[i].bal, cc);
  assert(`holder[${i}].claimCommitment`, cc, EXPECTED_CC[i]);
  assert(`holder[${i}].leaf`, leaf, EXPECTED_LEAF[i]);
  leaves.push(leaf);
  claimCommitments.push(cc);
}
console.log('');

// ── §9.4 Zero table ───────────────────────────────────────────────────────────
console.log('§9.4 Zero subtree table:');
const EXPECTED_ZERO = {
  0:  '0x0000000000000000000000000000000000000000000000000000000000000000',
  1:  '0x0b63a53787021a4a962a452c2921b3663aff1ffd8d5510540f8e659e782956f1',
  2:  '0x0e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b2290',
  3:  '0x21f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a20',
  4:  '0x2373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e',
  15: '0x2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee9',
  16: '0x14f44d672eb357739e42463497f9fdac46623af863eea4d947ca00a497dcdeb3',
};
const zeroTable = getZeroTable();
for (const [k, expected] of Object.entries(EXPECTED_ZERO)) {
  assert(`zero[${k}]`, zeroTable[parseInt(k)], expected);
}
console.log('');

// ── §9.5 Merkle path ──────────────────────────────────────────────────────────
console.log('§9.5 Merkle path for holder 0:');
const tree = buildTree(leaves);

const EXPECTED_PATH = [
  '0x1eebcdf0574af7803df153146a698b82472b0164525c463a7794c3894baa1047', // leaf[1]
  '0x0ca0b4db09c32c11cbfd7fcd37a9222b5d864f803249991c8417cbcdccf6e71d', // H2(leaf2,leaf3)
  '0x0e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b2290', // zero[2]
  '0x21f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a20', // zero[3]
  '0x2373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e', // zero[4]
  '0x120157cfaaa49ce3da30f8b47879114977c24b266d58b0ac18b325d878aafddf', // zero[5]
  '0x01c28fe1059ae0237b72334700697bdf465e03df03986fe05200cadeda66bd76', // zero[6]
  '0x2d78ed82f93b61ba718b17c2dfe5b52375b4d37cbbed6f1fc98b47614b0cf21b', // zero[7]
  '0x067243231eddf4222f3911defbba7705aff06ed45960b27f6f91319196ef97e1', // zero[8]
  '0x1849b85f3c693693e732dfc4577217acc18295193bede09ce8b97ad910310972', // zero[9]
  '0x2a775ea761d20435b31fa2c33ff07663e24542ffb9e7b293dfce3042eb104686', // zero[10]
  '0x0f320b0703439a8114f81593de99cd0b8f3b9bf854601abb5b2ea0e8a3dda4a7', // zero[11]
  '0x0d07f6e7a8a0e9199d6d92801fff867002ff5b4808962f9da2ba5ce1bdd26a73', // zero[12]
  '0x1c4954081e324939350febc2b918a293ebcdaead01be95ec02fcbe8d2c1635d1', // zero[13]
  '0x0197f2171ef99c2d053ee1fb5ff5ab288d56b9b41b4716c9214a4d97facc4c4a', // zero[14]
  '0x2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee9', // zero[15]
];
const EXPECTED_INDICES = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

const proof0 = getMerklePath(tree, 0);
for (let i = 0; i < DEPTH; i++) {
  assert(
    `path[${i}]`,
    fieldToHex(proof0.merkle_path[i]),
    EXPECTED_PATH[i]
  );
}
assert(
  'path_indices',
  JSON.stringify(proof0.path_indices),
  JSON.stringify(EXPECTED_INDICES)
);
console.log('');

// ── §9.6 Root + nullifier ─────────────────────────────────────────────────────
console.log('§9.6 Root + nullifier:');
assert('root R', tree.root, '0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20');

const nullifierHash = h2(holderData[0].secret, campaignId);
assert('nullifierHash', nullifierHash, '0x2c3be9ffca3154b8f4fbe2d11faea8b4817fcbc684fb4fcb984834d970c628e2');

// Path verification
const pathValid = verifyPath({
  leaf: leaves[0],
  merkle_path: proof0.merkle_path,
  path_indices: proof0.path_indices,
  root: tree.root,
});
assert('path reconstructs root', String(pathValid), 'true');
console.log('');

// ── Public inputs (canonical order, §6.1) ─────────────────────────────────────
console.log('§6.1 Public inputs (canonical order):');
const pubInputs = [
  { name: 'root',          value: tree.root },
  { name: 'threshold',     value: threshold },
  { name: 'tokenAddr',     value: hexToField(tokenAddr) },
  { name: 'campaignId',    value: campaignId },
  { name: 'recipient',     value: recipient },
  { name: 'nullifierHash', value: nullifierHash },
];
const EXPECTED_PUB = [
  '0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20',
  '0x0000000000000000000000000000000000000000000000000000000000000064',
  '0x00000000000000000000000000000000000000000000000000000000000000aa',
  '0x081085d2f7c2316c3a9e8f4ab0d32ed4d1aa01dd602adeaa6802c83279a508dd',
  '0x00000000000000000000000000000000000000000000000000000000000000bb',
  '0x2c3be9ffca3154b8f4fbe2d11faea8b4817fcbc684fb4fcb984834d970c628e2',
];
for (let i = 0; i < pubInputs.length; i++) {
  assert(`pub[${i}] (${pubInputs[i].name})`, fieldToHex(pubInputs[i].value), EXPECTED_PUB[i]);
}
console.log('');

// ── Summary ───────────────────────────────────────────────────────────────────
console.log(`=== Results: ${passed} passed, ${failed} failed ===`);
if (failed > 0) {
  console.error('\nFAILED — indexer does not match CANONICAL-SPEC §9 vector.');
  process.exit(1);
} else {
  console.log('\nALL TESTS PASSED — byte-identical to CANONICAL-SPEC §9 vector.');
  console.log('(O-1 GREEN confirmed: @zkpassport/poseidon2 == Noir Poseidon2::hash)');
}
