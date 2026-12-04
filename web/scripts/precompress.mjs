// Write .br and .gz twins next to each built asset so the server can send them as-is (no runtime compression).
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const dir = new URL("../dist/assets/", import.meta.url).pathname;
let n = 0;
for (const name of readdirSync(dir)) {
  if (!/\.(js|css|svg|json)$/.test(name)) continue;
  const p = join(dir, name);
  if (statSync(p).size < 1024) continue;
  const buf = readFileSync(p);
  writeFileSync(p + ".br", brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
  writeFileSync(p + ".gz", gzipSync(buf, { level: 9 }));
  n++;
}
console.log(`precompressed ${n} assets`);
