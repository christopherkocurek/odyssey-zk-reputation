#!/usr/bin/env node
// Quick test to verify bb.js can generate a proof
import { UltraHonkBackend } from '@aztec/bb.js';
import { readFileSync } from 'fs';
import { gunzipSync } from 'zlib';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const circuitJson = JSON.parse(readFileSync(join(__dirname, '../circuits/target/holder_threshold.json'), 'utf8'));
const gz = readFileSync(join(__dirname, '../circuits/target/holder_witness.gz'));
const witness = gunzipSync(gz);

console.log('Initializing UltraHonkBackend...');
const backend = new UltraHonkBackend(circuitJson.bytecode);

console.log('Generating proof (keccak=true)...');
const t0 = Date.now();
try {
  const proof = await backend.generateProof(witness, { keccak: true });
  const elapsed = Date.now() - t0;
  console.log('SUCCESS');
  console.log('Elapsed:', elapsed, 'ms');
  console.log('Proof bytes:', proof?.proof?.length ?? JSON.stringify(Object.keys(proof ?? {})));
} catch (e) {
  console.error('FAILED:', e.message);
  console.error('Stack:', e.stack?.split('\n').slice(0,3).join('\n'));
}
await backend.destroy().catch(() => {});
