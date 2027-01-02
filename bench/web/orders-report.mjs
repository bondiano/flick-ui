import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Use nearest rank only when the sample can resolve the tail in question.
function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  const rank = q => Number(sorted[Math.ceil(n * q) - 1].toFixed(3));
  return { n, p50: rank(.5), p95: n >= 20 ? rank(.95) : undefined, p99: n >= 100 ? rank(.99) : undefined };
}

export function report({ raw }) {
  const groups = new Map();
  function add(name, value, run) {
    if (!Number.isFinite(value)) throw Error('invalid observation ' + name);
    if (!groups.has(name)) groups.set(name, []);
    const values = groups.get(name);
    (values[run] ??= []).push(value);
  }
  for (const row of raw) {
    const { run, mode, sample, count } = row;
    if (mode === 'peers') {
      const prefix = 'peers/' + count + '/';
      add(prefix + 'deliveriesPerSecond', row.deliveriesPerSecond, run);
      add(prefix + 'convergenceMs', row.convergenceMs, run);
      add(prefix + 'peakBytes', Math.max(...row.peaks.map(p => p.bytes)), run);
      for (const [i, times] of row.clientsMs.entries()) {
        for (const value of times) {
          add(prefix + 'pushMs', value, run);
          add(prefix + 'client' + (i + 1) + '/pushMs', value, run);
        }
      }
      continue;
    }
    const prefix = mode + '/' + sample + '/';
    for (const action of row.actions) {
      for (const field of ['commitMs', 'frameMs']) add(prefix + action.action + '/' + field, action[field], run);
    }
    if (row.push) {
      add(prefix + 'reorderMs', row.push.fixtureToObservationMs, run);
      add(prefix + 'navigationToRowsMs', row.push.navigationToRowsMs, run);
      add(prefix + 'fullBytes', row.push.fullBytes, run);
    }
    for (const scale of row.scales) {
      for (const [key, value] of Object.entries(scale)) {
        if (key !== 'count') add('local/' + scale.count + '/' + key, value, run);
      }
    }
    if (row.joined) {
      const { browser, server } = row.joined;
      function span(list, name, from, to) {
        const a = list.find(e => e.stage === from);
        const b = list.findLast(e => e.stage === to);
        if (a && b) add(prefix + name, b.at - a.at, run);
      }
      span(browser, 'roundTripMs', 'send', 'receive');
      span(browser, 'replyToDomMs', 'receive', 'dom');
      span(browser, 'replyToAckMs', 'receive', 'ack');
      span(server, 'serverCommitMs', 'receive', 'committed');
      span(server, 'runnerMs', 'started', 'result');
      span(server, 'resultToProjectionMs', 'result', 'projection');
      span(server, 'projectionToSendMs', 'projection', 'send');
      for (const e of browser) {
        if (['view', 'update'].includes(e.stage)) add(prefix + e.stage + 'Ms', e.durationMs, run);
        if (e.stage === 'binding') add(prefix + 'inputQueueMs', e.queueMs, run);
      }
      for (const e of server) if (e.stage === 'started') add(prefix + 'serverQueueMs', e.queueMs, run);
    }
  }
  return Object.fromEntries([...groups.entries()].map(([key, runs]) => [key, {
    ...distribution(runs.flat()), runP50: runs.map(values => distribution(values).p50),
  }]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(JSON.stringify(report(result), null, 2));
}
