import { project } from '/kit/Ui/Web.js';
import { command } from '/kit/Ui/Kit.js';
import { demo, validate } from '/kit/Ui/KitChoices.js';
import { field, form } from '/kit/Ui/Kit/Field.js';
import { dialog, alertdialog, popover, toast, tooltip } from '/kit/Ui/Kit/Overlay.js';
import { checkbox, switch$ as toggle } from '/kit/Ui/Kit/Controls.js';
import { mount } from '/web/dom.mjs';
import { hostCommand } from '/web/commands.mjs';

const [select, listbox, tabs, search, menu, radio] = demo;
const examples = {
  'Search docs': search, Tabs: tabs, Select: select, Listbox: listbox, Menu: menu,
  'Radio group': radio, Field: field, Form: form, Checkbox: checkbox,
  Switch: toggle, Dialog: dialog, 'Alert dialog': alertdialog, Popover: popover,
  Toast: toast, Tooltip: tooltip,
};

for (const [label, app] of Object.entries(examples)) {
  const section = document.createElement('section');
  const title = document.createElement('h2');
  title.textContent = label;
  const container = document.createElement('div');
  container.dataset.uiRoot = label;
  section.append(title, container);
  document.querySelector('.examples').append(section);
  mount(container, app, {
    project, validate,
    onCommand(cmd) {
      const operation = command(cmd);
      if (operation.op === 'emit') container.dataset.value = operation.value;
      else hostCommand(container, operation);
    },
  });
}
