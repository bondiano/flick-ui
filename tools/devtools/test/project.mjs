import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep relative Flick package dependencies identical to tools/devtools.
export async function scratch({ localOrders = false } = {}) {
  const project = await mkdtemp(resolve('tools/preview-test-'));
  let server;
  try {
    for (const file of ['src', 'public', 'preview.mjs', 'generations.mjs', 'flick.toml', 'flick.lock', 'package.json', 'server.mjs', 'mcp.mjs', 'orders-host.mjs', 'orders-bridge.mjs']) {
      await cp(resolve('tools/devtools', file), resolve(project, file), { recursive: true });
    }
    if (localOrders) {
      // Exercise edits of the actual generated state/bind component without
      // ever writing into a developer's working tree.
      const source = resolve('packages/ui-web/examples/orders');
      await cp(resolve(source, 'src'), resolve(project, 'orders/src'), { recursive: true });
      const manifest = await readFile(resolve(source, 'flick.toml'), 'utf8');
      await writeFile(resolve(project, 'orders/flick.toml'), manifest.replaceAll('../../../ui-', '../../../packages/ui-'));
      const main = resolve(project, 'flick.toml');
      await writeFile(main, (await readFile(main, 'utf8')).replace('../../packages/ui-web/examples/orders', 'orders'));
    }
    await symlink(resolve('tools/devtools/node_modules'), resolve(project, 'node_modules'));
    // The supervisor resolves both its asset watcher and its HTTP root
    // relative to its own file. Keep live edits inside this fixture.
    const { preview } = await import(pathToFileURL(resolve(project, 'preview.mjs')));
    return {
      project,
      async start() { server = await preview({ project, port: 0 }); return server.url; },
      async close() {
        await server?.close();
        await rm(project, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(project, { recursive: true, force: true });
    throw error;
  }
}
