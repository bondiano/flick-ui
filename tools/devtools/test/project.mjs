import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { preview } from '../preview.mjs';

// Keep relative Flick package dependencies identical to tools/devtools.
export async function scratch() {
  const project = await mkdtemp(resolve('tools/preview-test-'));
  let server;
  try {
    for (const file of ['src', 'flick.toml', 'flick.lock', 'package.json', 'server.mjs', 'mcp.mjs']) {
      await cp(resolve('tools/devtools', file), resolve(project, file), { recursive: true });
    }
    await symlink(resolve('tools/devtools/node_modules'), resolve(project, 'node_modules'));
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
