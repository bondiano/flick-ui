// Cost per host command, including a real Ui.Command decision, service
// invocation and completion. No network, DOM, inspector, exporter or disk IO.
import assert from 'node:assert/strict';
import * as scheduler from '../../packages/ui-core/dist/Ui/Command.js';
import { Exhaust } from '../../packages/ui-core/dist/Ui/Core.js';
import { createDriver } from '../../packages/ui-web/js/driver.mjs';
import { createTrace } from '../../packages/ui-web/js/trace.mjs';

const modes = [['disabled', null], ['enabled', 1], ['sampled-10%', 0.1]];
const iterations = 5000;
async function run(sample, n) {
  let starts = 0, deliveries = 0, draws = 0;
  const trace = sample === null ? undefined : createTrace({ sample, random: () => (draws++ % 10) / 10 });
  const d = createDriver({
    scheduler, trace, describe: () => ['ShipOrder', Exhaust],
    execute() { return ++starts; },
    resolve() { deliveries++; },
    reject: assert.fail,
  });
  const start = performance.now();
  for (let i = 0; i < n; i++) {
    d.submit(i);
    await d.idle();
  }
  const elapsed = performance.now() - start;
  await d.close();
  assert.equal(starts, n);
  assert.equal(deliveries, n);
  if (trace) {
    const { counts, events } = trace.snapshot();
    assert.equal(counts.service, n * sample);
    assert.equal(counts.resolved, n * sample);
    assert.ok(events.length <= 1024);
    trace.close();
  }
  return elapsed * 1000 / n;
}

const results = new Map();
for (const [mode, sample] of modes) {
  await run(sample, 1000);
  results.set(mode, []);
}
for (let round = 0; round < 6; round++) {
  for (let offset = 0; offset < modes.length; offset++) {
    const [mode, sample] = modes[(round + offset) % modes.length];
    results.get(mode).push(await run(sample, iterations));
  }
}
console.log(process.version, process.platform, process.arch, iterations, 'commands/run, µs/command (median, min, max)');
for (const [mode, times] of results) {
  times.sort((a, b) => a - b);
  console.log(mode, ...[(times[2] + times[3]) / 2, times[0], times.at(-1)].map(n => n.toFixed(2)));
}
