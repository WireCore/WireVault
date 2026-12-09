import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const file = new URL('../packages/core-wasm/pkg/core_bg.wasm', import.meta.url);
const raw = readFileSync(file);
const kib = (n) => (n / 1024).toFixed(1);
console.log(`raw:  ${kib(raw.length)} KiB`);
console.log(`gzip: ${kib(gzipSync(raw, { level: 9 }).length)} KiB`);
