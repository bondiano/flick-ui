import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import test, { before } from 'node:test'

const renderer = fileURLToPath(new URL('renderer.mjs', import.meta.url))
const example = fileURLToPath(new URL('../example/', import.meta.url))
const desk = fileURLToPath(new URL('../../../examples/flick-desk/desktop/', import.meta.url))
const tiers = [['--vm-tier', 'reference'], ['--vm-tier', 'engine', '--native', 'off']]

// Exercise the exact same image on both tiers and on every startup failure.
// The alternate entries still exercise the project runner directly.
before(() => {
  for (const cwd of [example, desk]) {
    const result = spawnSync('flick', ['build', '--offline', '--target', 'vm', '--warnings-as-errors'], {
      cwd, encoding: 'utf8',
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
  }
})

function launch(cwd, args, extra = {}) {
  const image = args.includes('--entry') ? [] : [join(cwd, 'dist/main.fvm')]
  const result = spawnSync('flick', ['run', '--target', 'vm', ...image, ...args], {
    cwd, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, FLICK_DESKTOP_BIN: renderer, ...extra },
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null, result.stderr)
  for (const [, pid] of result.stderr.matchAll(/renderer pid (\d+)/g)) {
    assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' })
  }
  return result
}

for (const tier of tiers) {
  for (const [title, project, options, count] of [
    ['Counter', example, [], 2],
    ['Editors', example, ['--entry', 'WindowEditors'], 2],
    ['Flick Desk', desk, [], 7],
  ]) {
    test(title + ' via the stock ' + tier[1] + ' VM, without FFI', () => {
      const result = launch(project, ['--offline', '--deny-capability', 'ffi', ...tier, ...options])
      assert.equal(result.status, 0, result.stderr)
      assert.ok(result.stderr.includes(title + ' passed ' + count + ' inputs'), result.stderr)
    })
  }
  test(tier[1] + ' closes and interrupts parked input and reaps both renderers', () => {
    const result = launch(example, [...tier, '--entry', 'WindowLifetime'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'closed and cancelled\n')
    assert.equal(result.stderr.match(/renderer pid/g)?.length, 2)
  })
  test(tier[1] + ' propagates a rejected first frame and a disconnected renderer', () => {
    for (const [failure, expected] of [['reject', /rejected by test renderer/], ['crash', /desktop renderer/]]) {
      const result = launch(example, tier, { RENDERER_FAILURE: failure })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /renderer pid/)
      assert.match(result.stderr, expected)
    }
  })
}

test('document capabilities are checked before opening the window', () => {
  for (const cap of ['window', 'input', 'graphics', 'process']) {
    const result = launch(example, ['--deny-capability', cap])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, new RegExp('ui_window.*host-document.*denied capability .' + cap))
    assert.doesNotMatch(result.stderr, /renderer pid/)
  }
})

test('the renderer cannot be selected by a working-directory relative path', () => {
  const result = launch(example, [], { FLICK_DESKTOP_BIN: './flick-zgui' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /FLICK_DESKTOP_BIN must be an absolute path/)
})
