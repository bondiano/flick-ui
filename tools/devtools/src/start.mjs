import { pathToFileURL } from 'node:url';
import { listen } from '../server.mjs';

export function serve(name, workspace) {
  const allowDispatch = process.argv.slice(2).includes('--allow-dispatch');
  const port = Number(process.env.FLICK_UI_PORT ?? 4174);
  // flick dev gives every rebuild a fresh output directory next to its entry.
  const dist = new URL('./', pathToFileURL(process.argv[1]));
  listen({ port, allowDispatch, dist }).then(server => {
    console.log(`${name} devtools http://127.0.0.1:${server.address().port}/ (dispatch ${allowDispatch ? 'on' : 'off'}) · ${workspace} at /?workspace`);
  });
}
