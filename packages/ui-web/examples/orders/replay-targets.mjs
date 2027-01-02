// The input crosses one trust boundary, the same offline validator as MCP.
// No file content, path or caller-supplied code is evaluated by Flick.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const orders = fileURLToPath(new URL('.', import.meta.url));
const runner = fileURLToPath(new URL('../../../../tools/devtools/replay-orders.mjs', import.meta.url));
const text = new Map([['Anna', 'Анна'], ['Ilya', 'Илья'], ['Order1042', '1042'], ['Empty', '']]);
const witnesses = new Map([['WarehouseReply', 'Export.live Scenario.WarehouseReply'],
  ['BrowserReply', 'Export.live Scenario.BrowserReply'], ['HttpReply', 'Export.http']]);

// Generate only closed constructors, app-owned aliases and bounded literals.
function int(n) {
  if (!Number.isInteger(n) || n < -1 || n > 2147483647) throw Error('Unsupported position');
  return String(n);
}
function label(key) {
  if (!text.has(key)) throw Error('Missing fixture replacement');
  return JSON.stringify(text.get(key));
}
function props(p) {
  return '{ counts = { total = ' + int(p.total) + '; shipped = ' + int(p.shipped) + ' }; ' +
    'page = 1; pages = 1; issued = ' + int(p.issued) + '; notice = ""; settled = ' +
    (p.settled ? '"1042"' : '""') + '; can_receive = ' + Boolean(p.can_receive) +
    '; locked = ' + Boolean(p.locked) + '; unknown = ' + Boolean(p.unknown) + ' }';
}
function fold({ scenario: s, checkpoint: cp, deliveries }) {
  const live = s.loss !== 'HttpReply', lose = s.loss === 'WarehouseReply';
  function message(item) {
    switch (item.type) {
      case 'Ship': return live ? 'Fold.live_ship ' + lose : 'Fold.http_ship';
      case 'DraftChanged': return (live ? 'Fold.live_edit ' : 'Fold.http_edit ') + label(item.draft);
      case 'Resumed': return 'Fold.resumed ' + Boolean(item.missing);
      case 'Disconnected': return 'Fold.disconnected';
      case 'Reconcile': return 'Fold.reconcile';
      case 'Sync': return 'Fold.sync';
      case 'Failed': return 'Fold.failed';
      case 'Checked': return 'Fold.checked ' + label(cp.applied) + ' ' + int(item.revision);
      case 'Loaded': return 'Fold.loaded ' + int(item.count) + ' ' + int(item.revision);
      case 'Projected': return 'Fold.projection ' + int(item.revision) + ' ' + props(item.props);
      default: throw Error('Unknown portable delivery');
    }
  }
  const start = '{ draft = ' + label(cp.draft) + '; applied = ' + label(cp.applied) +
    '; seq = ' + int(cp.seq) + '; revision = ' + int(cp.revision) + ' } ';
  const check = live ? 'Fold.live ' + start + props(cp.props) + ' (' + lose + ', ' + label(s.draft) + ')' :
    'Fold.http ' + start + int(cp.count) + ' ' + label(s.draft);
  return check + ' [' + deliveries.map(d => '(' + int(d.seq) + ', ' + message(d) + ')').join(', ') + ']';
}

function witness(path, index) {
  const validated = execFileSync(process.execPath, [runner, '--portable', path],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const data = JSON.parse(validated);
  const { loss, applied, draft, operation, order, writes } = data.scenario;
  if (!witnesses.has(loss) || !text.has(applied) || !text.has(draft) ||
      operation !== 'fixture-1' || order !== 'fixture-1042' || writes !== 1) {
    throw new Error('Unsupported portable Orders fixture');
  }
  return '  test "fixture ' + index + ' ' + loss + '" {\n    ' + fold(data) + '\n    ' + witnesses.get(loss) +
    ' { applied = "' + text.get(applied) + '"; draft = "' + text.get(draft) + '" }\n  }';
}

const files = process.argv.slice(2);
if (!files.length) throw new Error('Expected at least one local Orders fixture');
const cases = files.map(witness).join('\n');
const imports = cases.includes('Scenario.') ? 'import Orders.Scenario as Scenario\n' : '';
const source = 'module Orders.OfflineTest\n\nimport Orders.Export as Export\nimport Orders.ExportFold as Fold\n' + imports +
  '\nsuite "Validated Orders regression" {\n' + cases + '\n}\n';

// A sibling preserves the checked-in dependency paths and plugin checksum.
// Only copy sources from the checkout. Never start a host or connect to a DB.
const dir = await mkdtemp(join(orders, '../.orders-replay-'));
try {
  await mkdir(join(dir, 'test/Orders'), { recursive: true });
  for (const file of ['flick.toml', 'flick.lock', 'src', 'test/Orders/Export.fl', 'test/Orders/ExportFold.fl',
    'test/Orders/ScenarioPair.fl', 'test/Orders/ScenarioChannel.fl']) {
    await cp(join(orders, file), join(dir, file), { recursive: true });
  }
  await writeFile(join(dir, 'test/Orders/OfflineTest.fl'), source);
  for (const target of ['vm', 'js', 'go']) {
    execFileSync('flick', ['test', '--offline', '--target', target, '--forbid-only',
      '--warnings-as-errors', 'test/Orders/OfflineTest.fl'], { cwd: dir, stdio: 'inherit' });
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
