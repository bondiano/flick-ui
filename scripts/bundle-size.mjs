// Measure the emitted library modules, excluding shared std, runtime and source maps.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

for (const name of ["ui-core", "ui-test"]) {
  const dist = new URL(`../packages/${name}/dist/`, import.meta.url);
  const files = readdirSync(dist, { recursive: true })
    .filter(file => /^Ui(?:\/.*)?\.js$/.test(file))
    .sort();
  if (!files.length) throw new Error(`No compiled modules in ${dist.pathname}`);
  const code = Buffer.concat(files.map(file => readFileSync(new URL(file, dist))));
  console.log(`${name}  ${files.length} modules  ${code.length} bytes  ${gzipSync(code).length} gzip`);
}
