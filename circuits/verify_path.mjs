import { poseidon2Hash } from '@zkpassport/poseidon2';
const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const hex = (x) => '0x' + (x % P).toString(16).padStart(64, '0');
const h1 = (a) => poseidon2Hash([a]);
const h2 = (a,b) => poseidon2Hash([a,b]);
const h3 = (a,b,c) => poseidon2Hash([a,b,c]);

// Recompute leaf 0
const leaf0 = h3(1n, 150n, h1(0x1111111111111111111111111111111111111111111111111111111111111111n));

const path = [
  "0x1eebcdf0574af7803df153146a698b82472b0164525c463a7794c3894baa1047",
  "0x0ca0b4db09c32c11cbfd7fcd37a9222b5d864f803249991c8417cbcdccf6e71d",
  "0x0e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b2290",
  "0x21f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a20",
  "0x2373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e",
  "0x120157cfaaa49ce3da30f8b47879114977c24b266d58b0ac18b325d878aafddf",
  "0x01c28fe1059ae0237b72334700697bdf465e03df03986fe05200cadeda66bd76",
  "0x2d78ed82f93b61ba718b17c2dfe5b52375b4d37cbbed6f1fc98b47614b0cf21b",
  "0x067243231eddf4222f3911defbba7705aff06ed45960b27f6f91319196ef97e1",
  "0x1849b85f3c693693e732dfc4577217acc18295193bede09ce8b97ad910310972",
  "0x2a775ea761d20435b31fa2c33ff07663e24542ffb9e7b293dfce3042eb104686",
  "0x0f320b0703439a8114f81593de99cd0b8f3b9bf854601abb5b2ea0e8a3dda4a7",
  "0x0d07f6e7a8a0e9199d6d92801fff867002ff5b4808962f9da2ba5ce1bdd26a73",
  "0x1c4954081e324939350febc2b918a293ebcdaead01be95ec02fcbe8d2c1635d1",
  "0x0197f2171ef99c2d053ee1fb5ff5ab288d56b9b41b4716c9214a4d97facc4c4a",
  "0x2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee9",
].map(BigInt);
const idxs = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

let node = leaf0;
for (let i = 0; i < 16; i++) {
  const sib = path[i];
  const [l, r] = idxs[i] === 0 ? [node, sib] : [sib, node];
  node = h2(l, r);
}
console.log('leaf0          =', hex(leaf0));
console.log('reconstructed  =', hex(node));
console.log('expected ROOT  = 0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20');
console.log('PATH VALID:', hex(node) === '0x274d0e8c8390647b453839ffccd524d56854a4773ff4d08ebb70f49ad0ed2e20');
