import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

// On a fresh loopback navigation Chromium advertises Brotli. Count all
// scripts, including transitive module requests, after the first commit.
export async function checkScriptTransfer(page, name) {
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => entry.initiatorType === 'script')
    .map(entry => [new URL(entry.name).pathname, entry.encodedBodySize, entry.decodedBodySize]));
  const bytes = async path => (await readFile(new URL('dist/public/' + path, import.meta.url))).length;
  assert.deepEqual(scripts, [['/' + name, await bytes('br/' + name), await bytes(name)]]);
}

// fetch transparently decompresses responses. Inspect the bytes on the wire instead.
function asset(url, path, accept, options = {}) {
  const headers = accept === undefined ? {} : { 'accept-encoding': accept };
  if (options.etag) headers['if-none-match'] = options.etag;
  return new Promise((resolve, reject) => {
    request(url + path, { method: options.method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks),
      }));
    }).on('error', reject).end();
  });
}

export function staticDeliveryCases(server, { voidHost = false } = {}) {
  test('production assets serve the built Brotli and gzip files with original media types', async t => {
    const url = await server(t);
    const files = {
      'live.mjs': 'text/javascript', 'client.mjs': 'text/javascript',
      'index.html': 'text/html', 'live.html': 'text/html', 'style.css': 'text/css',
    };
    for (const [name, mime] of Object.entries(files)) {
      const original = await readFile(new URL('dist/public/' + name, import.meta.url));
      for (const [encoding, decode] of [['br', brotliDecompressSync], ['gzip', gunzipSync]]) {
        const { status, headers, body } = await asset(url, '/' + name + '?v=1', encoding);
        assert.equal(status, 200, name);
        assert.equal(headers['content-type'].split(';')[0], mime);
        assert.equal(headers['content-encoding'], encoding);
        assert.equal(headers.vary.toLowerCase(), 'accept-encoding');
        if (voidHost && name === 'live.html') {
          assert.equal(headers['cache-control'], 'private, no-store');
          assert.match(headers['set-cookie'][0], /^orders_void=/);
          assert.equal(headers['x-content-type-options'], 'nosniff');
        } else {
          assert.equal(headers['cache-control'], 'no-cache');
        }
        const file = new URL('dist/public/' + encoding + '/' + name, import.meta.url);
        assert.deepEqual(body, await readFile(file));
        assert.deepEqual(decode(body), original);
      }
    }
    if (!voidHost) {
      const index = await asset(url, '/', 'br');
      assert.deepEqual(index.body, await readFile(new URL('dist/public/br/index.html', import.meta.url)));
    }
  });

  test('static negotiation uses quality weights, exclusions and representation validators', async t => {
    const url = await server(t);
    const path = '/live.mjs';
    const plain = await asset(url, path);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers.vary.toLowerCase(), 'accept-encoding');
    assert.deepEqual(plain.body, await readFile(new URL('dist/public/live.mjs', import.meta.url)));
    for (const [accept, expected] of [
      ['gzip, br', 'br'], ['BR; q=0.1, GZIP;Q=0.9', 'gzip'], ['br;q=0, *', 'gzip'],
      ['gzip;q=0, br;q=0', undefined], ['identity, gzip;q=0.4', undefined],
      ['*;q=0, identity;q=1', undefined], ['deflate', undefined],
    ]) {
      const response = await asset(url, path, accept);
      assert.equal(response.status, 200, accept);
      assert.equal(response.headers['content-encoding'], expected, accept);
    }
    const rejected = await asset(url, path, '*;q=0');
    assert.equal(rejected.status, 406);
    assert.equal(rejected.headers.vary.toLowerCase(), 'accept-encoding');
    const compressed = await asset(url, path, 'br', { etag: plain.headers.etag });
    assert.equal(compressed.status, 200);
    assert.ok(compressed.headers.etag);
    assert.notEqual(compressed.headers.etag, plain.headers.etag);
    const cached = await asset(url, path, 'br', { etag: compressed.headers.etag });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.vary.toLowerCase(), 'accept-encoding');
    const head = await asset(url, path, 'br', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-encoding'], 'br');
    assert.equal(head.body.length, 0);
    for (const hidden of ['/br/live.mjs', '/gzip/client.mjs']) {
      assert.equal((await asset(url, hidden)).status, 404);
    }
  });
}
