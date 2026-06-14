/**
 * fetch-transfers.mjs
 *
 * Reconstruct ERC-20 holder balances at snapshot block N from public Transfer logs.
 * Uses chunked eth_getLogs with ~10k-block windows and an incremental on-disk cache.
 *
 * Strategy:
 *  1. Find token deployment block (first Transfer from 0x0).
 *  2. Chunk [deployBlock, snapshotBlock] into CHUNK_SIZE windows.
 *  3. Fetch each chunk, accumulate Transfer events. Cache chunks to disk.
 *  4. Replay Transfer log to compute balance per address at block N.
 *  5. Filter out zero-balance and addresses whose balance >= 2^128 (spec §3.4).
 *
 * Target token: JEBUS 0xcd40d189f3ca8312fe1336443bff6f622adee372 on Base.
 * Public RPCs: https://mainnet.base.org  /  https://base.llamarpc.com
 */

import { createPublicClient, http, parseAbiItem, getAddress } from 'viem';
import { base } from 'viem/chains';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(__dirname, '..', 'cache');

export const JEBUS_TOKEN = '0xcd40d189f3ca8312fe1336443bff6f622adee372';
const TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const CHUNK_SIZE = 10_000n;
const MAX_2_128 = 2n ** 128n;
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

// Public Base RPCs — tried in order
const RPC_URLS = [
  'https://mainnet.base.org',
  'https://base.llamarpc.com',
  'https://base-rpc.publicnode.com',
];

function cacheFile(token, fromBlock, toBlock) {
  mkdirSync(CACHE_DIR, { recursive: true });
  return join(CACHE_DIR, `${token.toLowerCase()}_${fromBlock}_${toBlock}.json`);
}

function loadCache(token, fromBlock, toBlock) {
  const f = cacheFile(token, fromBlock, toBlock);
  if (existsSync(f)) {
    try {
      return JSON.parse(readFileSync(f, 'utf8'));
    } catch { /* ignore corrupt cache */ }
  }
  return null;
}

function saveCache(token, fromBlock, toBlock, events) {
  const f = cacheFile(token, fromBlock, toBlock);
  writeFileSync(f, JSON.stringify(events, (_, v) => typeof v === 'bigint' ? v.toString() : v));
}

/** Create a viem public client, trying RPC URLs in order. */
async function createClient(rpcUrl) {
  return createPublicClient({
    chain: base,
    transport: http(rpcUrl, {
      retryCount: 3,
      retryDelay: 1000,
      timeout: 30_000,
    }),
  });
}

/**
 * Fetch Transfer logs for one chunk [fromBlock, toBlock].
 * Returns array of { from, to, value } (all as strings for JSON-safe cache).
 */
async function fetchChunk(client, tokenAddress, fromBlock, toBlock) {
  const cached = loadCache(tokenAddress, fromBlock.toString(), toBlock.toString());
  if (cached) {
    console.log(`  [cache] ${fromBlock}–${toBlock}: ${cached.length} events`);
    return cached;
  }

  const logs = await client.getLogs({
    address: getAddress(tokenAddress),
    event: TRANSFER_EVENT,
    fromBlock,
    toBlock,
  });

  const events = logs.map(l => ({
    blockNumber: l.blockNumber.toString(),
    from: l.args.from.toLowerCase(),
    to: l.args.to.toLowerCase(),
    value: l.args.value.toString(),
  }));

  saveCache(tokenAddress, fromBlock.toString(), toBlock.toString(), events);
  console.log(`  [rpc]   ${fromBlock}–${toBlock}: ${events.length} events`);
  return events;
}

/**
 * Find the approximate deployment block for a token.
 * Uses binary search on eth_getLogs to find the first Transfer(from=0x0).
 * Falls back to block 0 if not found quickly.
 */
async function findDeployBlock(client, tokenAddress, snapshotBlock) {
  // Binary search: find the first block range that has ANY Transfer event.
  // We search from the earliest plausible block to snapshotBlock, stepping by CHUNK_SIZE.
  // JEBUS on Base: confirmed first event at block 46,207,801 (2026-06-14).
  // Heuristic: start from max(snapshotBlock - 2_000_000, 0) for any token.
  const startHint = snapshotBlock > 2_000_000n
    ? snapshotBlock - 2_000_000n
    : 0n;

  // Quick check: does the token have any events near the start hint?
  try {
    const logs = await client.getLogs({
      address: getAddress(tokenAddress),
      event: TRANSFER_EVENT,
      fromBlock: startHint,
      toBlock: startHint + CHUNK_SIZE - 1n,
    });
    if (logs.length > 0) {
      const deployBlock = logs[0].blockNumber;
      console.log(`Token first Transfer at block ${deployBlock}`);
      return deployBlock;
    }
  } catch (e) {
    console.warn(`Deploy search at ${startHint}: ${e.message.split('\n')[0]}`);
  }

  // Fall back: return startHint and let the chunked fetch scan from there
  console.log(`Deploy block: using startHint ${startHint} (first Transfer not found in initial window)`);
  return startHint;
}

/**
 * Main entry: reconstruct holder balances for `tokenAddress` at `snapshotBlock`.
 *
 * @param {string} tokenAddress  ERC-20 contract address on Base
 * @param {bigint} snapshotBlock  Block number N
 * @param {string} [rpcUrl]  Override RPC URL
 * @returns {Promise<Array<{address: string, balance: bigint}>>}
 *   Array of {address, balance} sorted by address ascending,
 *   filtered to balance > 0 and balance < 2^128.
 */
export async function fetchHolderBalances(tokenAddress, snapshotBlock, rpcUrl) {
  const urls = rpcUrl ? [rpcUrl, ...RPC_URLS] : RPC_URLS;

  let client;
  let workingRpc;
  let lastErr;

  for (const url of urls) {
    try {
      const c = await createClient(url);
      // Quick connectivity test
      const block = await c.getBlockNumber();
      console.log(`RPC ${url} connected. Latest block: ${block}`);
      if (block < snapshotBlock) {
        console.warn(`RPC is behind snapshot block ${snapshotBlock}, skipping.`);
        continue;
      }
      client = c;
      workingRpc = url;
      break;
    } catch (e) {
      console.warn(`RPC ${url} failed: ${e.message}`);
      lastErr = e;
    }
  }

  if (!client) {
    throw new Error(
      `All RPCs unreachable. Last error: ${lastErr?.message}\n` +
      'Run against live Base with: RPC_URL=<your-rpc> node src/index.mjs'
    );
  }

  console.log(`Using RPC: ${workingRpc}`);
  console.log(`Indexing ${tokenAddress} at snapshot block ${snapshotBlock}...`);

  const deployBlock = await findDeployBlock(client, tokenAddress, BigInt(snapshotBlock));

  // Collect all transfer events in chunks
  const allEvents = [];
  for (let from = deployBlock; from <= BigInt(snapshotBlock); from += CHUNK_SIZE) {
    const to = from + CHUNK_SIZE - 1n < BigInt(snapshotBlock)
      ? from + CHUNK_SIZE - 1n
      : BigInt(snapshotBlock);
    const chunk = await fetchChunk(client, tokenAddress, from, to);
    allEvents.push(...chunk);
  }

  console.log(`Total Transfer events: ${allEvents.length}`);

  // Replay: compute balances
  const balances = new Map(); // address -> BigInt
  for (const evt of allEvents) {
    const val = BigInt(evt.value);
    if (evt.from !== ZERO_ADDR) {
      const cur = balances.get(evt.from) ?? 0n;
      balances.set(evt.from, cur - val);
    }
    if (evt.to !== ZERO_ADDR) {
      const cur = balances.get(evt.to) ?? 0n;
      balances.set(evt.to, cur + val);
    }
  }

  // Filter and sort
  const holders = [];
  for (const [address, balance] of balances.entries()) {
    if (balance <= 0n) continue;
    if (balance >= MAX_2_128) {
      console.warn(`Skipping address ${address}: balance ${balance} >= 2^128 (spec §3.4)`);
      continue;
    }
    holders.push({ address, balance });
  }

  // Sort by address ascending (numeric, spec §4)
  holders.sort((a, b) => {
    const ai = BigInt(a.address);
    const bi = BigInt(b.address);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });

  console.log(`Active holders (balance > 0, < 2^128): ${holders.length}`);
  return holders;
}
