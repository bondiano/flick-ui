import { readFileSync } from 'node:fs';
import * as Life from '../../packages/ui-web/examples/orders/dist/Ui/Lifecycle.js';
import * as Server from '../../packages/ui-web/examples/orders/dist/Orders/Server.js';
import * as Client from '../../packages/ui-web/examples/orders/dist/Orders/Client.js';
import * as Page from '../../packages/ui-web/examples/orders/dist/Orders/LivePage.js';
import * as Filters from '../../packages/ui-web/examples/orders/dist/Orders/Filters.js';
import * as Contract from '../../packages/ui-web/examples/orders/dist/Orders/Contract.js';
import * as Requests from '../../packages/ui-web/examples/orders/dist/Orders/Requests.js';
import { mapping, verify } from './public/orders-fixture.mjs';

// In-memory demo rows. Count service calls before applying the idempotent
// transition so the duplicate remains detectable even when HTML is identical.
export function fakeRepository(query, intents) {
  let table = Server.transition(Server.program.init)(Server.Search(query));
  let executions = 0;
  for (const command of intents) {
    if (command !== 'ShipOrder') continue;
    executions++;
    table = Server.transition(table)(Server.Ship('1042'));
  }
  const html = Server.render(table);
  if (html._tag !== 'Success') throw Error('Cannot render fake repository');
  const status = Server.public_row(table.orders.find(row => row.id === '1042')).status;
  return { executions, status, html: html.success };
}

export function replay(fixture, repository = fakeRepository) {
  const html = readFileSync(new URL('../../packages/ui-web/examples/orders/dist/public/index.html', import.meta.url), 'utf8');
  const lines = JSON.parse(html.match(/id="lines">([^<]+)/)[1]);
  const sources = mapping({ Filters, Requests, lines }, fixture.program === 'Orders.LivePage');
  return verify(fixture, { Life, Client, Page, Contract, Requests, Filters, sources }, repository);
}
