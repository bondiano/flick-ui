// Exercise rollback after raw mode and alternate screen have been acquired.
import assert from 'node:assert/strict';
import { runPromise } from '@flick-lang/runtime/rt/facade';
import { start } from '../dist/Demo.js';
import { attach } from '../js/terminal.mjs';

const session = await runPromise(start);
await assert.rejects(attach({ ...session, screen() { throw Error('failed snapshot'); } }), /failed snapshot/);
assert.deepEqual(await runPromise(session.screen), []);
