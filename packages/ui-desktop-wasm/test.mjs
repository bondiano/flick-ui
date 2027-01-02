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

function flick(cwd, args, refusal, env = process.env) {
  const result = spawnSync('flick', args, { cwd, env, encoding: 'utf8', timeout: 90000 })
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

// Observe the production close in the isolated copy. Registered before the
// root's defer, this observer runs after it and never calls the trapped guest.
function observeClose(cwd) {
  const path = join(cwd, '../src/Ui/Desktop/Wasm.fl')
  const source = readFileSync(path, 'utf8')
    .replace('import Scope', 'import Host\nimport Ref\nimport Scope')
    .replace('let root = H.mount program', `let root = H.mount program
  let releases = Ref.make 0
  ignore (H.on_close root (fun _ -> Ref.update releases (+ 1)))
  Scope.defer (fun _ ->
    let stats = H.stats root
    Host.raw_stdout_line ("finalizers=" ++ show (Ref.get releases)
      ++ " nodes=" ++ show stats.live_nodes ++ " bindings=" ++ show stats.live_bindings))`)
  writeFileSync(path, source)
}

for (const [failure, component, message] of [
  ['refusal', 'plugin', /desktop commit refused/],
  ['trap', 'adapter/target/trap', /ui_desktop.*commit.*trapped/i],
]) {
  test(`commit ${failure} publishes nothing and releases the root once`, { skip: !process.env.FLICK_TEST_TRAP }, t => {
    const cwd = fixture(t, component)
    observeClose(cwd)
    if (failure === 'refusal') {
      // The decoder has already seen a complete binding before the trailing junk.
      const path = join(cwd, '../src/Ui/Desktop/Wasm.fl')
      const batch = 'Wire.batch owner (H.snapshot root)'
      const corrupt = `Bytes.encode_utf8 (Option.with_default "" (Bytes.decode_utf8 (${batch})) ++ "!")`
      // Check the component before the application can clean up on its own.
      const refusal = `if not (Raw.commit owner (${corrupt})) then
      let click = Bytes.encode_utf8 (String.join "\\t" ["v1", show owner, "0", "click", ""])
      Host.raw_stdout_line ("offer=" ++ show (Raw.offer click))
      Host.raw_stdout_line (Raw.stats ())`
      const commit = `if not (Raw.commit owner (${batch})) then`
      writeFileSync(path, readFileSync(path, 'utf8').replace(commit, refusal))
    }
    flick(cwd, ['build', '--offline', '--target', 'vm', '--warnings-as-errors'])
    for (const tier of tiers) {
      const log = join(cwd, tier[1] + '.json')
      const args = [...run, join(cwd, 'dist/main.fvm'), ...tier]
      const stdout = flick(cwd, args, message, { ...process.env, FLICK_MEMORY: log })
      const rejected = failure === 'refusal' ? 'offer=0\n' + idle : ''
      assert.equal(stdout, rejected + 'finalizers=1 nodes=0 bindings=0\n')
      const report = JSON.parse(readFileSync(log, 'utf8'))
      assert.deepEqual(report.teardown, { heap_objects: 0, native_handles: 0 })
    }
  })
}
