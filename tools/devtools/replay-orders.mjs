// Offline only. Never import a host, browser adapter or service driver.
import { readFileSync } from 'node:fs';
import { replay } from './orders-offline.mjs';

try {
  const args = process.argv.slice(2);
  const scenario = args[0] === '--scenario';
  const portable = args[0] === '--portable';
  if (scenario || portable) args.shift();
  if (args.length > 1) throw Error();
  const data = readFileSync(args[0] ?? 0, 'utf8');
  if (data.length > 65536) throw Error();
  const fixture = JSON.parse(data);
  const result = replay(fixture);
  const { checkpoint, deliveries } = fixture;
  console.log(JSON.stringify(portable ? { scenario: result.scenario, checkpoint, deliveries } :
    scenario ? result.scenario : result));
} catch (error) {
  console.error(/^Orders(Page|Client)\/OrdersTable\[main\] #\d+ /.test(error.message) ?
    error.message : 'Invalid or unavailable Orders recording');
  process.exitCode = 1;
}
