import { app, fallback, Rename, Select, Prefix } from '../dist/AutoExample.js';
import { project } from '../dist/Ui/Web.js';
import { render, validate } from '../web-dist/Ui/Html.js';
import { mount } from '../js/dom.mjs';

function check(value, message) {
  if (!value) throw Error(message);
}

function exercise() {
  const parent = document.body.appendChild(document.createElement('main'));
  const server = document.createElement('main');
  const html = model => render(app.view(model)).success;
  parent.innerHTML = html(app.init);
  const original = parent.querySelector('button');
  const root = mount(parent, app, { project, validate, hydrate: 'markup' });
  check(original === parent.querySelector('button'), 'adopt the server subtree');
  parent.querySelectorAll = () => { throw Error('missed automatic dependency compilation'); };
  root.send(Rename(0)(''), Rename(1)('Beta'));
  check(original.textContent === '' && !original.firstChild, 'text can disappear');
  root.send(Rename(0)('<Ada & Co>'), Prefix('!'));
  original.click();
  check(root.model.title === '<Ada & Co>', 'the retained button gets its new handler');
  check(root.log.entries.length === 5 && root.commits === 4, 'batched messages and log');
  server.innerHTML = html(root.model);
  check(parent.isEqualNode(server), 'compiled DOM matches escaped SSR');
  root.close();
  original.click();
  check(!parent.firstChild && root.commits === 4, 'handlers revoked');
  delete parent.querySelectorAll;
  const plain = mount(parent, fallback, { project, validate });
  plain.send(Select(''));
  check(parent.textContent === 'Empty', 'unsupported applications keep the ordinary renderer');
  plain.close();
}

try {
  exercise();
  document.title = 'PASS';
} catch (error) {
  document.body.textContent = error.stack;
  document.title = 'FAIL';
}
