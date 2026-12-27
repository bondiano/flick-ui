import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { programFacts } from './program-facts.mjs';

const usage = 'node export-facts.mjs --component Module.binding --policy binding ' +
  '[--service binding ...] [--profile debug|release] --out file.json <Flick sources...>';
const flick = (...args) => promisify(execFile)('flick', ['--offline', ...args], { maxBuffer: 8 << 20 });

async function main() {
  const { values, positionals: sources } = parseArgs({
    allowPositionals: true,
    options: {
      component: { type: 'string' },
      policy: { type: 'string' },
      service: { type: 'string', multiple: true },
      profile: { type: 'string', default: 'release' },
      out: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(usage);
  const { component, policy, service: services, profile, out } = values;
  if (!component?.includes('.') || !policy || !out || !sources.length ||
      !['debug', 'release'].includes(profile)) throw new Error(usage);
  if (!out.endsWith('.json')) throw new Error('--out must name a JSON file');
  const split = component.lastIndexOf('.');
  const module = component.slice(0, split);
  const name = component.slice(split + 1);
  const { stdout } = await flick('inspect', '--emit', 'iface', module, ...sources);
  const iface = JSON.parse(stdout);
  if (!iface.exports.some(e => e.name === name && e.namespace === 'value')) {
    throw new Error('Expected an exported Program binding named ' + component);
  }
  const build = join('.flick', 'program-facts', profile);
  await flick('build', '--target', 'vm', '--profile', profile,
    '--warnings-as-errors', '--emit-ir=json', '--out-dir', build, ...sources);
  const ir = JSON.parse(await readFile(join(build, 'program.ir.json'), 'utf8'));
  const facts = programFacts(ir, iface, { component: name, policy, services });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(facts, null, 2) + '\n');
}

main().catch(error => {
  console.error('Cannot export UI facts: ' + error.message);
  process.exitCode = 1;
});
