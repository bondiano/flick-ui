import assert from 'node:assert/strict';

// Trace timestamps are in µs. EventTiming's trace payload contains the
// unrounded duration in ms, but its end can also be a visibility fallback.
// Accept only endpoints confirmed by the window's presentation feedback.
export function timings(events, samples) {
  const starts = events.filter(e => e.name === 'EventTiming' && e.ph === 'b');
  const ofType = type => starts.filter(e => e.args.data.type === type).sort((a, b) => a.ts - b.ts);
  const clicks = ofType('click');
  const presses = ofType('pointerdown');
  const releases = ofType('pointerup');
  const displays = new Set(events.filter(e => e.name === 'Display::FrameDisplayed').map(e => e.ts));
  const presentations = events.filter(e => e.name === 'AnimationFrame::Presentation');
  const paints = events.filter(e => e.name === 'Paint' && e.ph === 'X');
  const commits = events.filter(e => e.name === 'rows-mutated').sort((a, b) => a.ts - b.ts);
  for (const list of [clicks, presses, releases, commits]) {
    assert.equal(list.length, samples.length, 'incomplete input trace');
  }
  return samples.map((sample, i) => {
    const click = clicks[i];
    const down = presses[i];
    const up = releases[i];
    const { interactionId, frame, duration, timeStamp, processingStart, processingEnd,
      commitFinishTime } = click.args.data;
    const end = click.ts + Math.round(1000 * duration);
    const committed = click.ts + Math.round(1000 * (commitFinishTime - timeStamp));
    const mutation = commits[i];
    assert.ok(interactionId > 0 && down.args.data.interactionId === interactionId &&
      up.args.data.interactionId === interactionId, 'unpaired interaction');
    assert.ok(down.ts <= up.ts && up.ts === click.ts && click.ts <= mutation.ts &&
      mutation.ts < end && (!presses[i + 1] || end < presses[i + 1].ts), 'overlapping frames');
    for (const event of [down, up, mutation]) {
      assert.equal(event.pid, click.pid);
      assert.equal(event.tid, click.tid);
    }
    assert.ok(frame && [down, up].every(e => e.args.data.frame === frame), 'wrong input frame');
    assert.ok(mutation.ts < committed && committed <= end, 'missing or mistimed commit');
    assert.ok(displays.has(end), 'no display feedback for click');
    const presented = presentations.find(e => e.pid === click.pid && e.tid === click.tid && e.ts === end);
    assert.ok(presented, 'no renderer presentation for click');
    const paint = paints.find(e => e.pid === click.pid && e.tid === click.tid &&
      e.args.data.frame === frame && e.ts >= mutation.ts && e.ts + e.dur <= committed);
    assert.ok(paint, 'no paint between the DOM change and frame commit');
    return { ...sample, interactionId, frame: presented.args.id, down: down.ts,
      release: click.ts, mutation: mutation.ts, paint: paint.ts, presented: end,
      inputToFrame: (end - down.ts) / 1000, clickToFrame: duration,
      inputToDom: (mutation.ts - down.ts) / 1000, clickDispatch: processingEnd - processingStart,
      inputDelay: processingStart - timeStamp, paintDuration: paint.dur / 1000 };
  });
}
