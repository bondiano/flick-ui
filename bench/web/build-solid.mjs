import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

// Keep the comparison toolchain outside the workspace dependency graph.
if (!process.env.SOLID_TOOLS) throw Error('Set SOLID_TOOLS to the external SolidJS project directory');
const tools = resolve(process.env.SOLID_TOOLS);
const require = createRequire(join(tools, 'package.json'));
const { transformFileSync } = require('@babel/core');
const { build } = require('esbuild');

const solid = transformFileSync(join(import.meta.dirname, 'solid.jsx'), {
  presets: [require.resolve('babel-preset-solid')],
  babelrc: false,
  configFile: false,
});
await build({
  stdin: { contents: solid.code, resolveDir: tools },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  conditions: ['browser', 'production'],
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
  target: 'es2022',
  legalComments: 'inline',
  outfile: join(import.meta.dirname, 'dist', 'solid.js'),
});
