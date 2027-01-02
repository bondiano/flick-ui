import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const packages = fileURLToPath(new URL('../../packages/', import.meta.url))

test('vm/desktop rejects reachable Web elements at the constructor before entering main', t => {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'desktop-profile-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const dependency = name => JSON.stringify(relative(cwd, join(packages, name)))
  writeFileSync(join(cwd, 'flick.toml'), `schema-version = 1
[project]
kind = "app"
entry = "Main"
[build]
target = "vm"
environment = "vm/desktop"
[dependencies]
std = "0.5.0"
ui-desktop-window = { path = ${dependency('ui-desktop-window')} }
ui-core = { path = ${dependency('ui-core')} }
`)
  mkdirSync(join(cwd, 'src'))
  const source = `module Main exposing (main)
import Ui.Node as N

/// Страница для браузера.
web : Unit -> N.Node Unit
let web () = N.element (N.Html "article") [] [] []

main : Unit -> Unit
let main () = ignore (web ())
`
  const main = join(cwd, 'src/Main.fl')
  const flick = (...args) => {
    const result = spawnSync(process.env.FLICK_BIN || 'flick', [...args, '--offline', '--diagnostics', 'json'],
      { cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, FLICK_NO_CHECKOUT_STD: '1' } })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    return result
  }
  writeFileSync(main, source)
  const install = flick('install')
  assert.equal(install.status, 0, install.stderr)
  for (const args of [['check'], ['run', '--profile', 'release']]) {
    const result = flick(...args, '--target', 'vm')
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.stdout, '')
    const errors = result.stderr.trim().split('\n').map(line => JSON.parse(line))
      .filter(d => d.severity === 'error')
    assert.equal(errors.length, 1, result.stderr)
    const [error] = errors
    assert.equal(error.code, 'FLICK-P064', result.stderr)
    assert.match(error.message, /Ui\.Node\.Html.*vm\/desktop.*Main\.web/)
    assert.match(error.path, /src[/\\]Main\.fl$/)
    assert.equal(Buffer.from(source).subarray(error.range.start, error.range.end).toString(), 'N.Html')
  }
  const native = flick('check', '--environment', 'vm/native')
  assert.equal(native.status, 0, native.stderr)
  writeFileSync(main, source.replace('ignore (web ())', '()'))
  const unused = flick('check', '--target', 'vm')
  assert.equal(unused.status, 0, unused.stderr)
})
