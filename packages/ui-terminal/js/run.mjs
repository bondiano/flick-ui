import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runPromise } from '@flick-lang/runtime/rt/facade';
import { checkEntry } from './check.mjs';
import { attach } from './terminal.mjs';

const [dist, entry] = process.argv.slice(2);
if (!dist || !/^(?:[A-Z]\w*\.)+[a-z]\w*$/.test(entry)) throw Error('Expected dist Module.start');
await checkEntry(dist, entry);
const parts = entry.split('.');
const start = parts.pop();
const module = await import(pathToFileURL(join(dist, parts.join('/') + '.js')));
const terminal = await attach(await runPromise(module[start]));
await terminal.done;
