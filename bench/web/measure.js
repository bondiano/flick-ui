// Runs in Chromium after each application has mounted its four controls.
const controls = [...document.querySelectorAll('#app button')];
if (controls.map(button => button.textContent).join() !== 'Create,Update,Swap,Clear') {
  throw Error('Unexpected controls');
}
const list = controls[3].nextElementSibling;
if (list?.localName !== 'div') throw Error('Missing list');
let initial;

function prepare(phase) {
  return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, phase)));
}

function action(op) {
  const button = op === 'one' ? list.children[499] : controls[['create', 'update', 'swap', 'clear'].indexOf(op)];
  const ready = {
    create: () => list.childElementCount === 1000 && list.lastElementChild.textContent === 'Row 1000',
    one: () => list.children[499].textContent === 'Row 500 *',
    update: () => list.children[990].textContent === 'Row 991 !',
    swap: () => list.children[998].textContent === 'Row 2' && list.children[1].textContent === 'Row 999',
    clear: () => list.childElementCount === 0,
  }[op];
  return new Promise((resolve, reject) => {
    const batches = [];
    const timeout = setTimeout(() => {
      observer.disconnect();
      reject(Error(op + ' timed out'));
    }, 3000);
    const observer = new MutationObserver(records => {
      batches.push(records);
      if (!ready()) return;
      const dom = performance.now();
      const height = document.body.offsetHeight;
      const end = performance.mark('rows-end').startTime;
      observer.disconnect();
      clearTimeout(timeout);
      const mutations = batches.reduce((n, batch) => n + batch.length, 0);
      // verify() checks identity, so each button inserted during swap is a retained row.
      const moved = new Set();
      if (op === 'swap') {
        for (const batch of batches) {
          for (const record of batch) {
            if (record.target === list) {
              for (const node of record.addedNodes) if (node.localName === 'button') moved.add(node);
            }
          }
        }
      }
      resolve({ dom: dom - start, layout: end - start, height, mutations, moved: moved.size });
    });
    observer.observe(list, { childList: true, characterData: true, subtree: true });
    const start = performance.mark('rows-start').startTime;
    button.click();
  });
}

function verify(op) {
  const rows = [...list.children];
  if (!list.isConnected) throw Error(op + ' detached list');
  if (op === 'clear') {
    if (rows.length || initial.some(node => node.isConnected)) throw Error('Clear left nodes');
    initial = null;
    return;
  }
  if (rows.length !== 1000) throw Error(op + ' row count ' + rows.length);
  if (op === 'create') initial = rows;
  for (const [i, node] of rows.entries()) {
    const index = op === 'swap' && (i === 1 || i === 998) ? 999 - i : i;
    const updated = (op === 'update' || op === 'swap') && index % 10 === 0;
    const selected = op !== 'create' && index === 499;
    const text = 'Row ' + (index + 1) + (updated ? ' !' : '') + (selected ? ' *' : '');
    if (node.localName !== 'button' || node.textContent !== text) {
      throw Error(op + ' expected ' + text + ', got ' + node.textContent);
    }
    if (node !== initial[index]) throw Error(op + ' lost identity at ' + index);
  }
}
