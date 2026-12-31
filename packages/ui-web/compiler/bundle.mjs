import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, gzip } from 'node:zlib';
import { DOM_FEATURES } from '../js/features.mjs';
import { annotateSchemas } from './schema.mjs';

const br = promisify(brotliCompress);
const gz = promisify(gzip);

// Each variant keeps its original extension for static servers that infer MIME
// types from the path. Only the server chooses a compressed representation.
export async function publish(dir, name, bytes) {
  const [brotli, compressed] = await Promise.all([br(bytes), gz(bytes, { level: 9 })]);
  for (const [prefix, body] of [['', bytes], ['br', brotli], ['gzip', compressed]]) {
    const file = join(dir, prefix, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, body);
  }
  console.log(name, Buffer.byteLength(bytes), 'bytes', compressed.length, 'gzip', brotli.length, 'br');
}

// Keep every capability unless the application explicitly selects its host.
export function definitions(features = DOM_FEATURES) {
  if (!Array.isArray(features)) throw new TypeError('Expected an array of DOM features');
  for (const name of features) {
    if (!DOM_FEATURES.includes(name)) throw new Error('Unknown DOM feature: ' + name);
  }
  return Object.fromEntries(DOM_FEATURES.map(name => ['__FLICK_DOM_' + name + '__', String(features.includes(name))]));
}

function derivedSchemas(dir) {
  return {
    name: 'flick-derived-schemas',
    setup(builder) {
      builder.onLoad({ filter: /\.js$/ }, async ({ path }) => {
        if (!path.startsWith(dir + sep)) return;
        const source = await readFile(path, 'utf8');
        return { contents: annotateSchemas(source), loader: 'js' };
      });
    },
  };
}

export async function bundle({ root, entry = 'main.mjs', name = 'main.js', features, modules = 'dist' }) {
  const dist = join(root, 'dist');
  const output = join(dist, 'public');
  const result = await build({
    absWorkingDir: root, entryPoints: [entry], outfile: join(output, name),
    nodePaths: [resolve(import.meta.dirname, '../node_modules')],
    platform: 'browser', target: 'es2022', format: 'iife', charset: 'utf8',
    bundle: true, treeShaking: true, minify: true, legalComments: 'inline',
    define: definitions(features), plugins: [derivedSchemas(join(root, modules))],
    metafile: true, write: false,
  });
  for (const file of result.outputFiles) {
    await publish(output, relative(output, file.path), file.contents);
  }
  // Keep the input graph outside the document root.
  await writeFile(join(dist, name + '.meta.json'), JSON.stringify(result.metafile, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2]);
  // Libraries and debug builds retain individually importable modules.
  if (process.argv[3] === 'release' && existsSync(join(root, 'main.mjs'))) {
    const config = join(root, 'web.config.json');
    const { features } = existsSync(config) ? JSON.parse(await readFile(config, 'utf8')) : {};
    await bundle({ root, features });
  }
}
