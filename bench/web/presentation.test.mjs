import assert from 'node:assert/strict';
import { test } from 'node:test';
import { timings } from './presentation.mjs';

function trace() {
  const renderer = { pid: 3, tid: 5 };
  const input = (type, ts, data) => ({
    ...renderer, name: 'EventTiming', ph: 'b', ts,
    args: { data: { type, frame: 'page', interactionId: 7, ...data } },
  });
  return {
    down: input('pointerdown', 1000),
    up: input('pointerup', 2000),
    click: input('click', 2000, {
      timeStamp: 2, processingStart: 2.25, processingEnd: 2.5, commitFinishTime: 4, duration: 8.501,
    }),
    mutation: { ...renderer, name: 'rows-mutated', ts: 2600 },
    paint: { ...renderer, name: 'Paint', ph: 'X', ts: 3000, dur: 125, args: { data: { frame: 'page' } } },
    presentation: { ...renderer, name: 'AnimationFrame::Presentation', ts: 10501, args: { id: 11 } },
    display: { name: 'Display::FrameDisplayed', pid: 9, ts: 10501 },
  };
}

const measure = events => timings(Object.values(events), [{ op: 'one' }]);

test('latency includes the press before the click and ends at the displayed frame', () => {
  const [sample] = measure(trace());
  assert.equal(sample.inputToFrame, 9.501);
  assert.equal(sample.clickToFrame, 8.501);
  assert.equal(sample.inputToDom, 1.6);
  assert.equal(sample.paintDuration, 0.125);
  assert.equal(sample.frame, 11);
});

test('a timing endpoint requires both display and matching renderer feedback', () => {
  const events = trace();
  events.display.ts++;
  assert.throws(() => measure(events), /no display feedback/);
  events.display.ts--;
  events.presentation.tid++;
  assert.throws(() => measure(events), /no renderer presentation/);
});

test('only a paint of the same document between mutation and commit counts', () => {
  const events = trace();
  events.paint.args.data.frame = 'other';
  assert.throws(() => measure(events), /no paint between/);
  events.paint.args.data.frame = 'page';
  events.paint.ts = 4001;
  assert.throws(() => measure(events), /no paint between/);
  events.paint.ts = 2100;
  assert.throws(() => measure(events), /no paint between/);
  events.paint.ts = 10500;
  assert.throws(() => measure(events), /no paint between/);
});

test('missing or unrelated input events cannot form a complete click', () => {
  const events = trace();
  events.up.args.data.interactionId = 8;
  assert.throws(() => measure(events), /unpaired interaction/);
  delete events.up;
  assert.throws(() => measure(events), /incomplete input trace/);
});
