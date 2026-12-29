import { demo, Model$schema, Loaded, Failed } from '../dist/Native/Demo.js';
import { application, project } from '/web-dist/Ui/Web.js';
import { validate } from '/web-dist/Ui/Html.js';
import { mount } from '/web/dom.mjs';

function check(value, message) {
  if (!value) throw new Error(message);
}

function exercise() {
  const view = document.querySelector('main');
  const app = application(Model$schema)(demo);
  const started = [];
  const root = mount(view, {
    ...app,
    // A provider promotes the committed Fetch token into the snapshot, just as
    // Native.Demo.dispatch does at the mobile ABI boundary.
    update: model => msg => {
      const [next, commands] = app.update(model)(msg);
      return [commands.length ? { ...next, request: commands[0]._0 } : next, commands];
    },
  }, { project, validate, onCommand: cmd => started.push(cmd._0) });
  const click = label => [...view.querySelectorAll('button')].find(b => b.textContent === label).click();
  click('Increment');
  const first = view.querySelector('input');
  first.value = 'A:📝';
  first.dispatchEvent(new Event('input', { bubbles: true }));
  click('Reorder');
  check(view.querySelectorAll('input')[1] === first && first.value === 'A:📝', 'row identity');
  click('Details');
  click('Load');
  click('Load');
  check(started.join() === '5,6', 'exact request sequence');
  root.send(Loaded(5));
  check(root.model.status === 'Loading', 'late result');
  root.send(Failed(6));
  check(view.textContent.includes('Failed'), 'error projection');
  click('Load');
  click('Cancel');
  root.send(Loaded(8));
  check(root.model.status === 'Cancelled', 'cancelled provider');
  click('Load');
  click('Back');
  root.send(Loaded(10));
  check(root.model.request === 0 && root.model.count === 1, 'leave screen');
  check(view.querySelectorAll('input')[1].value === 'A:📝', 'retained edit');
  click('Details');
  click('Load');
  root.send(Loaded(13));
  check(root.model.status === 'Loaded' && root.model.revision === 14, 'retry success');
  root.close();
}

try {
  exercise();
  document.title = 'PASS';
} catch (error) {
  document.title = 'FAIL';
  document.body.textContent = error.stack;
  throw error;
}
