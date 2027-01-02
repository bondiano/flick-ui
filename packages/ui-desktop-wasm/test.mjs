import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const pkg = fileURLToPath(new URL('.', import.meta.url))
const app = join(pkg, 'example')
const image = join(app, 'dist/main.fvm')
const tiers = [['--vm-tier', 'reference'], ['--vm-tier', 'engine', '--native', 'off']]
const run = ['run', '--target', 'vm', '--offline', '--deny-capability', 'ffi']
const idle = 'nodes=0 bindings=0 queued=0 closes=1 waiters=0 parks=0 polls=0 cancelled=0\n'
const parked = 'nodes=3 bindings=1 queued=0 closes=0 waiters=1 parks=1 polls=0 cancelled=0\n'
const woke = 'nodes=0 bindings=0 queued=0 closes=1 waiters=0 parks=1 polls=1 cancelled=0\n'
const demo = '0\n1\n2\n' + idle

function flick(cwd, args, refusal) {
  const result = spawnSync('flick', args, { cwd, encoding: 'utf8', timeout: 90000 })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  if (refusal) {
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, refusal)
  } else {
    assert.equal(result.status, 0, result.stderr)
  }
  return result.stdout
}

test('standard CLI loads the locked dependency with FFI disabled', () => {
  flick(app, ['build', '--offline', '--target', 'vm', '--warnings-as-errors'])
  assert.equal(flick(app, [...run, ...tiers[0]]), demo)
})

for (const tier of tiers) {
  test(tier.join(' ') + ' runs the same self-contained image with fresh sessions', () => {
    const launch = (...args) => flick(app, [...run, image, ...tier, '--', ...args])
    assert.equal(launch(), demo)
    assert.equal(launch(), demo)
    assert.equal(launch('burst'), idle)
    assert.equal(launch('malformed'), idle)
    assert.equal(launch('wake'), parked + '1\n' + woke)
    assert.equal(launch('stop'), parked + woke)
    assert.equal(launch('cancel'), '1\nnodes=0 bindings=0 queued=0 closes=1 waiters=0 parks=1 polls=0 cancelled=1\n')
  })
}

test('capability denial stops the image before main', () => {
  for (const [cap, reason] of [
    ['window', /ui_desktop.*host-window.*denied capability .window./],
    ['input', /ui_desktop.*host-input.*denied capability .input./],
    ['plugins', /host-tasks.*denied capability .plugins./],
  ]) {
    assert.equal(flick(app, [...run, image, '--deny-capability', cap], reason), '')
  }
})

// Never modify a shared package or the pinned component during negative tests.
function fixture(t, component) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'ui-desktop-wasm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(join(pkg, component), join(dir, 'plugin'), { recursive: true })
  for (const sub of ['', 'example']) {
    const from = join(pkg, sub)
    const to = join(dir, sub)
    cpSync(join(from, 'src'), join(to, 'src'), { recursive: true })
    const manifest = readFileSync(join(from, 'flick.toml'), 'utf8')
      .replace(/path = "([^"]+)"/g, (original, path) => path === '..'
        ? original : 'path = "' + relative(to, join(from, path)) + '"')
    writeFileSync(join(to, 'flick.toml'), manifest)
  }
  const cwd = join(dir, 'example')
  flick(cwd, ['install', '--offline'])
  return cwd
}

test('a mismatched foreign declaration is rejected before main', t => {
  const cwd = fixture(t, 'plugin')
  const raw = join(cwd, '../src/Ui/Desktop/Wasm/Raw.fl')
  const source = readFileSync(raw, 'utf8').replace('close_attachment : Int ->{IO} Bool', 'close_attachment : Int ->{IO} Int')
  writeFileSync(raw, source)
  assert.equal(flick(cwd, run, /binding .Ui.Desktop.Wasm.Raw.close_attachment.*plugin declares/), '')
})

test('commit trap cannot expose an unpublished initial frame', { skip: !process.env.FLICK_TEST_TRAP }, t => {
  const cwd = fixture(t, 'adapter/target/trap')
  for (const tier of tiers) {
    assert.equal(flick(cwd, [...run, ...tier], /trap|unreachable/i), '')
  }
})
