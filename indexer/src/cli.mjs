#!/usr/bin/env node
/**
 * cli.mjs — CLI wrapper for common indexer queries.
 *
 * Usage:
 *   node src/cli.mjs get-root
 *   node src/cli.mjs get-path <leafIndex>
 *   node src/cli.mjs list-holders [--limit N]
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_PATH = join(__dirname, '..', 'snapshot.json');

function loadSnapshot() {
  if (!existsSync(SNAPSHOT_PATH)) {
    console.error('No snapshot.json found. Run: node src/index.mjs');
    process.exit(1);
  }
  return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
}

const [,, cmd, ...args] = process.argv;

if (cmd === 'get-root') {
  const snap = loadSnapshot();
  console.log(JSON.stringify({
    root: snap.root,
    depth: snap.depth,
    leafCount: snap.leafCount,
    ...snap.meta,
  }, null, 2));

} else if (cmd === 'get-path') {
  const snap = loadSnapshot();
  const leafIndex = parseInt(args[0]);
  if (isNaN(leafIndex)) {
    console.error('Usage: node src/cli.mjs get-path <leafIndex>');
    process.exit(1);
  }
  const entry = Object.values(snap.paths).find(p => p.leafIndex === leafIndex);
  if (!entry) {
    console.error(`No leaf at index ${leafIndex} (tree has ${snap.leafCount} leaves)`);
    process.exit(1);
  }
  console.log(JSON.stringify({
    leafIndex: entry.leafIndex,
    leaf: entry.leaf,
    merkle_path: entry.merkle_path,
    path_indices: entry.path_indices,
    root: snap.root,
  }, null, 2));

} else if (cmd === 'list-holders') {
  const snap = loadSnapshot();
  const limit = parseInt(args[args.indexOf('--limit') + 1] ?? '20') || 20;
  const entries = Object.values(snap.paths).slice(0, limit);
  console.log(`Showing ${entries.length} of ${snap.leafCount} holders:`);
  entries.forEach(e => {
    console.log(`  [${e.leafIndex}] ${e.address}  balance=${e.balance}`);
  });

} else {
  console.log('Odyssey zk-reputation indexer CLI');
  console.log('');
  console.log('Commands:');
  console.log('  get-root              Print root + metadata');
  console.log('  get-path <leafIndex>  Print Merkle path for leaf (by index, not address)');
  console.log('  list-holders          Print first 20 holders');
}
