import * as N from '../dist/Ui/Node.js';
import { render, validate } from '../dist/Ui/Html.js';
import { project_cached as project, template } from '../dist/Ui/Web.js';
import { app, Edit, Increment, SetRows } from '../dist/Ui/WebExample.js';
import { mount } from '../js/dom.mjs';

export function templates(check) {
  let built = 0;
  let validated = 0;
  const row = value => {
    built++;
    return N.keyed(value)(N.element(N.Button)([{ name: 'title', value }])([
      N.on_click(Edit(value)),
    ])([N.text(value)]));
  };
  const editor = value => N.stack([N.input(value)([N.on_input(Edit)])]);
  const plan = template(memo => model => N.stack([
    N.text(String(model.count)),
    memo(editor)(model.query),
    N.row(model.rows.map(memo(row))),
  ]));
  const program = { ...app, view: plan.view };
  const container = document.createElement('section');
  container.innerHTML = render(program.view(program.init)).success;
  const original = container.firstChild;
  const options = {
    template: plan, project,
    validate: tag => attrs => children => {
      if (tag === 'button') validated++;
      return validate(tag)(attrs)(children);
    },
  };
  built = 0;
  const root = mount(container, program, { ...options, hydrate: 'markup' });
  check(original === container.firstChild && built === 2 && validated === 2, 'compile on adoption');
  const field = container.querySelector('input');
  const a = container.querySelector('button');
  field.value = 'draft';
  root.send(Increment);
  check(field.value === '' && original.firstChild.data === '1', 'controlled value inside skipped branch');
  root.send(SetRows(['b', 'a']));
  check(built === 2 && validated === 2, 'skip view and projection across a move');
  a.click();
  check(root.model.query === 'a', 'retained row handler still active');
  root.send(SetRows(['b', 'c']));
  check(built === 3 && validated === 3, 'one new row');
  root.send(SetRows(['b', 'a']));
  check(built === 4 && validated === 4 && !container.contains(a), 'removed row is rebuilt');
  const other = mount(document.createElement('section'), program, options);
  check(built === 6 && validated === 6, 'each root compiles independently');
  other.close();
  root.close();
  changingInputs(check);
  staticControls(check);
  removedInputs(check);
}

function changingInputs(check) {
  const parent = document.createElement('section');
  const stable = { id: 'outer' };
  const row = item => N.keyed(item.id)(N.button([N.on_click(Edit(item.value))])([N.text(item.id)]));
  const plan = template(memo => model => N.stack([
    memo(row)({ id: 'key', value: 'value ' + model.count }),
    memo(input => N.button([N.on_click(Edit(input.id + model.count))])([N.text(input.id)]))(stable),
  ]));
  const root = mount(parent, { ...app, view: plan.view }, { project, validate, template: plan });
  const [a, b] = parent.querySelectorAll('button');
  root.send(Increment);
  a.click();
  check(root.model.query === 'value 1', 'same key with new input updates a handler');
  b.click();
  check(root.model.query === 'outer1', 'new function with same input updates captured state');
  root.close();
}

function staticControls(check) {
  const parent = document.createElement('section');
  const details = open => N.element(N.Html('details'))(open ? [{ name: 'open', value: 'open' }] : [])([])([
    N.element(N.Html('summary'))([])([])([N.text('Summary')]),
  ]);
  const plan = template(memo => {
    const fixed = memo(details)(true);
    return () => N.stack([fixed, details(false)]);
  });
  const root = mount(parent, { ...app, view: plan.view }, { project, validate, template: plan });
  const [a, b] = parent.querySelectorAll('details');
  a.firstChild.click();
  b.firstChild.click();
  check(!a.open && b.open, 'native details toggles');
  root.send(Increment);
  check(a.getAttribute('open') === 'open' && !b.open, 'restore both cached and dynamic details');
  root.close();
}

function removedInputs(check) {
  const parent = document.createElement('section');
  const inputs = new Map(['a', 'b'].map(id => [id, { id }]));
  let built = 0;
  const row = item => {
    built++;
    return N.keyed(item.id)(N.button([])([N.text(item.id)]));
  };
  const plan = template(memo => model => N.stack(model.rows.map(id => memo(row)(inputs.get(id)))));
  const root = mount(parent, { ...app, view: plan.view }, { project, validate, template: plan });
  root.send(SetRows(['b', 'a']));
  check(built === 2, 'reference inputs survive moves');
  root.send(SetRows(['b']));
  root.send(SetRows(['a', 'b']));
  check(built === 3, 'a retained object cannot resurrect a removed memo entry');
  root.close();
}
