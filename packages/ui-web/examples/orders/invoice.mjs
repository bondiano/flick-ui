import * as Invoice from './Orders/Invoice.js';
import { project } from './Ui/Web.js';
import { validate } from './Ui/Html.js';
import { mount } from './web/dom.mjs';
import { localActions } from './web/local.mjs';
import { boundedHistory } from './web/history.mjs';

// A local, synthetic example. Neither the file name nor the contents can
// be supplied by a server projection, a command, or a historical frame.
const invoice = 'Учебный пример · Счёт №1042\nЗаказ №1042\nНе для оплаты.\n';

async function save(view, current) {
  if (typeof view.showSaveFilePicker !== 'function') return 'unsupported';
  let stream;
  try {
    const file = await view.showSaveFilePicker({
      suggestedName: 'invoice-1042.txt',
      types: [{ description: 'Текстовый документ', accept: { 'text/plain': ['.txt'] } }],
    });
    let status = current();
    if (status !== 'ready') return status;
    stream = await file.createWritable();
    status = current();
    if (status !== 'ready') return status;
    await stream.write(invoice);
    status = current();
    if (status !== 'ready') return status;
    await stream.close();
    stream = undefined;
    return 'applied';
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'denied';
    return 'failed';
  } finally {
    if (stream) {
      try { await stream.abort(); } catch { /* The failed stream may already be closed. */ }
    }
  }
}

export function mountInvoice(container) {
  const root = mount(container, Invoice.app, { project, validate, local: localActions, history: boundedHistory() });
  root.local.onGesture({ target: 'Invoice', key: '1042' }, async current => {
    if (root.model.busy) return;
    root.send(Invoice.Begin);
    const { request } = root.model;
    // Open synchronously, before the first await of the trusted click.
    const valid = () => root.model.busy && root.model.request === request ? current() : 'replaced';
    const result = await save(container.ownerDocument.defaultView, valid);
    root.send(Invoice.finished(request)(result));
  }, status => {
    if (!root.model.busy) root.send(Invoice.Begin, Invoice.finished(root.model.request + 1)(status));
  });
  return root;
}
