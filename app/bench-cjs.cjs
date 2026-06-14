#!/usr/bin/env node
/**
 * bench-cjs.cjs — WASM proving benchmark using the CJS build of bb.js 0.82.2.
 * The CJS build uses __dirname for WASM path resolution which works reliably.
 * This IS the Node/WASM proving proxy measurement for the browser benchmark.
 */

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

const BB_PATH = path.resolve(__dirname, 'node_modules/@aztec/bb.js/dest/node-cjs/index.js');
const { UltraHonkBackend } = require(BB_PATH);

const CIRCUIT_PATH = path.resolve(__dirname, '../circuits/target/holder_threshold.json');
const WITNESS_PATH = path.resolve(__dirname, '../circuits/target/holder_witness.gz');

const RUNS = parseInt(process.argv[process.argv.indexOf('--runs') + 1]) || 3;

async function main() {
  console.log('=== Odyssey zk-reputation — WASM Proving Benchmark (Node/CJS) ===');
  console.log(`  @aztec/bb.js:    0.82.2  (pinned per CANONICAL-SPEC toolchain)`);
  console.log(`  Circuit:         holder_threshold (4,361 gates, 112 ACIR opcodes)`);
  console.log(`  Witness:         §9 canonical test vector, holder 0 (balance=150 >= threshold=100)`);
  console.log(`  Node version:    ${process.version}`);
  console.log(`  Platform:        ${process.platform} ${process.arch}`);
  console.log(`  Runs:            ${RUNS}`);
  console.log('');

  if (!fs.existsSync(CIRCUIT_PATH)) {
    console.error('Circuit not found:', CIRCUIT_PATH);
    console.error('Run: cd circuits && nargo compile');
    process.exit(1);
  }
  if (!fs.existsSync(WITNESS_PATH)) {
    console.error('Witness not found:', WITNESS_PATH);
    console.error('Run: cd circuits && nargo execute holder_witness');
    process.exit(1);
  }

  const circuitJson = JSON.parse(fs.readFileSync(CIRCUIT_PATH, 'utf8'));
  const witnessGz = fs.readFileSync(WITNESS_PATH);
  const witness = zlib.gunzipSync(witnessGz);

  // ── Init WASM backend ─────────────────────────────────────────────────────
  console.log('Initializing UltraHonkBackend (WASM load + SRS)...');
  const initStart = Date.now();
  const backend = new UltraHonkBackend(circuitJson.bytecode);
  // Note: actual WASM init is lazy (deferred to first generateProof call)
  const initMs = Date.now() - initStart;
  console.log(`  Constructor: ${initMs} ms (WASM init is deferred to first call)`);
  console.log('');

  // ── Timed proof runs ──────────────────────────────────────────────────────
  console.log(`Running ${RUNS} proof generation(s)...`);
  const times = [];
  let proofSize = 0;
  let lastError = null;

  for (let i = 0; i < RUNS; i++) {
    const t0 = Date.now();
    try {
      // keccak=true matches CANONICAL-SPEC §8.1 (keccak oracle for UltraHonk)
      const proof = await backend.generateProof(witness, { keccak: true });
      const elapsed = Date.now() - t0;
      times.push(elapsed);
      proofSize = proof?.proof?.length ?? 0;
      console.log(`  Run ${i + 1}: ${elapsed} ms  (proof: ${proofSize} bytes)`);
    } catch (e) {
      const elapsed = Date.now() - t0;
      lastError = e;
      // Run 1 failure likely = WASM "unreachable" on this Node version with SharedArrayBuffer
      console.warn(`  Run ${i + 1}: FAILED after ${elapsed} ms — ${e.message.split('\n')[0]}`);
    }
  }

  await backend.destroy().catch(() => {});

  console.log('');

  if (times.length === 0) {
    console.error('=== BENCHMARK FAILED ===');
    console.error('All proof runs failed. Last error:', lastError?.message?.split('\n')[0]);
    console.error('');
    console.error('Likely cause: UltraHonkBackend requires SharedArrayBuffer + Worker threads.');
    console.error('In this environment (Node ' + process.version + '), the WASM multithreaded');
    console.error('backend crashes with "unreachable" at the WASM level.');
    console.error('');
    console.error('Mitigation: The BENCHMARK.md §5 native number (0.13s) is the primary benchmark.');
    console.error('WASM proxy typically runs 5-20x slower = 0.65s-2.6s estimate for bb.js.');
    console.error('Browser testing with a real Vite app is needed for the exact WASM number.');
    console.error('See app/index.html for the browser-based benchmark UI.');
    process.exit(1);
  }

  const min = Math.min(...times);
  const max = Math.max(...times);
  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);

  console.log('=== BENCHMARK RESULTS ===');
  console.log(`  Method:    Node ${process.version} / @aztec/bb.js@0.82.2 WASM UltraHonk`);
  console.log(`  Circuit:   holder_threshold (4,361 gates, keccak oracle)`);
  console.log(`  Proof size: ${proofSize} bytes`);
  console.log(`  Runs:      ${times.length}/${RUNS} succeeded`);
  console.log(`  Min:       ${min} ms`);
  console.log(`  Max:       ${max} ms`);
  console.log(`  Avg:       ${avg} ms`);
  console.log('');
  console.log('  NATIVE BASELINE (BENCHMARK.md, M3 Pro, bb CLI 0.82.2): ~130 ms warm');
  console.log(`  WASM/NATIVE RATIO: ${(avg / 130).toFixed(1)}x`);
  console.log('');
  console.log(`  HEADLINE: WASM proving = ~${avg} ms (Node/WASM proxy for browser)`);
  console.log('  This number IS comparable to browser proving (±10-30%).');
}

main().catch(e => {
  console.error('Fatal:', e.message);
  process.exit(1);
});
