#!/usr/bin/env node
// A test peer for the renderer protocol. It receives only bytes, never
// an application image or any Flick code.
import assert from 'node:assert/strict'
import { readSync, writeSync } from 'node:fs'

const [mode, owner, title] = process.argv.slice(2)
assert.equal(mode, '--document-v1')
assert.ok(owner === '1' || (title === 'Lifetime' && owner === '2'))
console.error('renderer pid', process.pid)

function read(size) {
  const bytes = Buffer.alloc(size)
  for (let at = 0; at < size;) {
    const n = readSync(0, bytes, at, size - at)
    assert.ok(n > 0, 'unexpected EOF')
    at += n
  }
  return bytes
}

function reply(text) {
  const bytes = Buffer.from(text)
  const size = Buffer.alloc(4)
  size.writeUInt32LE(bytes.length)
  writeSync(1, size)
  writeSync(1, bytes)
}

function decode(bytes) {
  let offset = 0
  const field = () => {
    const colon = bytes.indexOf(58, offset)
    assert.ok(colon > offset)
    const length = Number(bytes.toString('ascii', offset, colon))
    offset = colon + 1 + length
    assert.ok(offset <= bytes.length)
    return bytes.toString('utf8', colon + 1, offset)
  }
  const list = fn => Array.from({ length: Number(field()) }, fn)
  const pairs = () => Object.fromEntries(list(() => [field(), field()]))
  assert.equal(field(), 'v1')
  assert.equal(field(), owner)
  const nodes = list(() => ({
    id: field(), parent: field(), tag: field(), text: field(), attrs: pairs(), events: pairs(),
  }))
  assert.equal(offset, bytes.length)
  return nodes
}

let frame
let frames = 0
let step = 0
let keys
function event() {
  const text = frame.map(n => n.text).join('')
  const click = label => {
    const id = frame.find(n => n.text === label).parent
    return [frame.find(n => n.id === id), 'click', '']
  }
  const input = frame.find(n => n.tag === 'input')
  if (title === 'Counter') {
    assert.equal(text, String(step) + '+1')
    assert.equal(frames, step + 1)
    if (step < 2) return click('+1')
  } else if (title === 'Editors') {
    const fields = frame.filter(n => n.tag === 'input')
    if (step === 0) {
      keys = fields.map(n => n.id)
      return [fields[1], 'input', '日本語']
    }
    if (step === 1) return click('Reverse')
    assert.deepEqual(fields.map(n => n.id), keys.toReversed())
    assert.equal(fields[0].attrs.value, '日本語')
  } else {
    assert.equal(title, 'Flick Desk')
    const draft = input.attrs.value
    switch (step) {
      case 0:
        assert.match(text, /Alpha · transcript/)
        return [input, 'input', 'Привет']
      case 1:
        assert.equal(draft, 'Привет')
        return click('Beta')
      case 2:
        assert.equal(draft, '')
        return [input, 'input', 'Second']
      case 3:
        assert.equal(draft, 'Second')
        keys = [click('Alpha')[0].id, click('Beta')[0].id]
        return click('Reorder')
      case 4:
        assert.match(text, /BetaAlpha/)
        assert.deepEqual([click('Alpha')[0].id, click('Beta')[0].id], keys)
        return click('Alpha')
      case 5:
        assert.equal(draft, 'Привет')
        return click('Send')
      case 6:
        assert.equal(draft, '')
        assert.equal(text.split('Echo: Привет').length, 2)
        return click('Beta')
      case 7:
        assert.equal(draft, 'Second')
        assert.doesNotMatch(text, /Привет/)
        break
    }
  }
}

while (true) {
  const length = read(4).readUInt32LE()
  assert.ok(length <= 1 << 20)
  if (length) {
    frame = decode(read(length))
    frames++
    if (process.env.RENDERER_FAILURE === 'reject') {
      reply('-rejected by test renderer')
      break
    }
    if (process.env.RENDERER_FAILURE === 'crash') process.exit(7)
    reply('+')
    continue
  }
  if (title === 'Lifetime') {
    // Stay parked until the VM shuts down this renderer.
    read(1)
    assert.fail('unexpected request during input wait')
  }
  const action = event()
  if (!action) {
    console.error(title, 'passed', step, 'inputs')
    reply('')
    break
  }
  const [node, kind, value] = action
  const binding = node.events[kind]
  assert.match(binding, /^\d+$/)
  reply(['v1', owner, binding, kind, value].join('\t'))
  step++
}
