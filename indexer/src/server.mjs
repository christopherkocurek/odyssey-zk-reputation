#!/usr/bin/env node
/**
 * server.mjs — Minimal read-only HTTP API over the snapshot.
 *
 * Privacy note (spec §3 SCOPE): The full tree and ALL paths are served as a
 * static export — no per-address query endpoint. Clients load the whole tree
 * (or a pre-committed static file) so their address is never sent to a server.
 *
 * Endpoints:
 *   GET /                    Health check + metadata
 *   GET /root                { root, leafCount, campaignId, ... }
 *   GET /tree                Full snapshot (all paths, privacy-preserving static export)
 *   GET /path/:leafIndex     Path for leaf at given index (0-based, no address disclosure)
 *   GET /zero-table          The zero-subtree table (for external recompute verification)
 *
 * Start: node src/server.mjs [port]  (default port 3042)
 */

import { createServer } from 'http';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_PATH = join(__dirname, '..', 'snapshot.json');
const PORT = parseInt(process.argv[2] ?? process.env.PORT ?? '3042');

function loadSnapshot() {
  if (!existsSync(SNAPSHOT_PATH)) {
    return null;
  }
  return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
}

function json(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=3600',
  });
  res.end(body);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  const snapshot = loadSnapshot();
  if (!snapshot && pathname !== '/') {
    return json(res, 503, { error: 'Snapshot not generated yet. Run: node src/index.mjs' });
  }

  if (pathname === '/') {
    return json(res, 200, {
      service: 'Odyssey zk-reputation indexer API',
      status: snapshot ? 'ready' : 'no-snapshot',
      spec: 'CANONICAL-SPEC v1 Iron Hands (2026-06-14)',
      privacy: 'Full tree served as static export. No per-address queries.',
      endpoints: ['/root', '/tree', '/path/:leafIndex', '/zero-table'],
    });
  }

  if (pathname === '/root') {
    return json(res, 200, {
      root: snapshot.root,
      depth: snapshot.depth,
      leafCount: snapshot.leafCount,
      ...snapshot.meta,
    });
  }

  if (pathname === '/tree') {
    // Full static export — client finds their own entry locally
    return json(res, 200, snapshot);
  }

  if (pathname === '/zero-table') {
    return json(res, 200, { zero_table: snapshot.zero_table });
  }

  const pathMatch = pathname.match(/^\/path\/(\d+)$/);
  if (pathMatch) {
    const leafIndex = parseInt(pathMatch[1]);
    const paths = snapshot.paths;
    // Find by leafIndex in the paths map
    const entry = Object.values(paths).find(p => p.leafIndex === leafIndex);
    if (!entry) {
      return json(res, 404, { error: `No leaf at index ${leafIndex}` });
    }
    return json(res, 200, {
      leafIndex: entry.leafIndex,
      leaf: entry.leaf,
      merkle_path: entry.merkle_path,
      path_indices: entry.path_indices,
      root: snapshot.root,
    });
  }

  return json(res, 404, { error: 'Not found' });
});

server.listen(PORT, () => {
  console.log(`Odyssey zk-reputation indexer API running on http://localhost:${PORT}`);
  console.log('Endpoints: /root  /tree  /path/:leafIndex  /zero-table');
  if (!loadSnapshot()) {
    console.log('WARNING: No snapshot.json found. Run: node src/index.mjs first.');
  }
});
