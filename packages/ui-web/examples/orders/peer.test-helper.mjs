import assert from 'node:assert/strict';
import * as Wire from './dist/Orders/Wire.js';
import { action, candidate } from './live-protocol.mjs';

// A transport peer retains its event sequence across reconnects. Only a
// successful decode and commit may advance the cursor advertised in Hello.
export function peer(tab = crypto.randomUUID(), eventId = 0) {
  let frame;
  let online = false;
  return {
    get frame() { return frame; },
    hello() {
      online = false;
      const { epoch = '', generation = 0, revision = -1 } = frame ?? {};
      return Wire.hello({ key: 'main', tab, epoch, generation, revision });
    },
    commit(raw) {
      const next = candidate(Wire, raw, tab, frame, online);
      assert.ok(next.frame, 'expected a complete projection, got ' + next.error);
      frame = next.frame;
      online = true;
      return frame;
    },
    event(input, trace) { return action(Wire, frame, ++eventId, input, trace); },
  };
}
