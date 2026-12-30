// Runs in Chromium after each application has mounted its four controls.
const controls = [...document.querySelectorAll('#app button')];
if (controls.map(button => button.textContent).join() !== 'Create,Update,Swap,Clear') {
  throw Error('Unexpected controls');
}
const list = controls[3].nextElementSibling;
if (list?.localName !== 'div') throw Error('Missing list');
let initial;
let selected = false;
let swapped = false;
let updated = false;

function prepare(phase) {
  return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, phase)));
}

// Run before prepare() so the scroll settles before the usual frame offset.
async function centerRow() {
  const row = list.children[499];
  row.scrollIntoView({ block: 'center', behavior: 'instant' });
  await new Promise(resolve => requestAnimationFrame(resolve));
  const box = row.getBoundingClientRect();
  if (box.top + box.height / 2 !== innerHeight / 2) throw Error('Row 500 did not center');
}

// Independent expectation from the shared stylesheet, outside the timed interval.
function verifyGeometry(op, visible, contained) {
  const width = 120;
  const height = 24;
  const columns = Math.floor(document.documentElement.clientWidth / width);
  const listHeight = op === 'clear' ? 0 : Math.ceil(1000 / columns) * height;
  const centered = visible && op !== 'create' && op !== 'clear';
  const offset = centered ? (1.5 + Math.floor(499 / columns)) * height - innerHeight / 2 : 0;
  if (document.body.offsetHeight !== height + listHeight || scrollX !== 0 || scrollY !== offset) {
    throw Error(op + ' unexpected document height or scroll position');
  }
  function bounds(node, x, y, w, h) {
    const box = node.getBoundingClientRect();
    if (box.x !== x || box.y !== y || box.width !== w || box.height !== h) {
      throw Error(op + ' expected bounds ' + [x, y, w, h] + ', got ' + [box.x, box.y, box.width, box.height]);
    }
  }
  function button(node, i, top) {
    const x = i % columns * width;
    const y = top + Math.floor(i / columns) * height - offset;
    bounds(node, x, y, width, height);
    if (y < innerHeight && y + height > 0) {
      // Include partially visible rows at the viewport edges.
      const mid = (Math.max(0, y) + Math.min(innerHeight, y + height)) / 2;
      if (document.elementFromPoint(x + width / 2, mid) !== node) {
        throw Error(op + ' obscured button ' + node.textContent);
      }
    }
  }
  bounds(list, 0, height - offset, document.documentElement.clientWidth, listHeight);
  if (list.firstElementChild) {
    const value = getComputedStyle(list.firstElementChild).contain;
    if (value !== (contained ? 'size layout' : 'none')) throw Error('Unexpected containment ' + value);
  }
  controls.forEach((node, i) => button(node, i, 0));
  [...list.children].forEach((node, i) => button(node, i, height));
}

function action(op, trace = false) {
  if (op === 'create') selected = swapped = updated = false;
  if (op === 'one') selected = !selected;
  if (op === 'swap') swapped = !swapped;
  if (op === 'update') updated = true;
  const button = op === 'one' ? list.children[499] : controls[['create', 'update', 'swap', 'clear'].indexOf(op)];
  const ready = {
    create: () => list.childElementCount === 1000 && list.lastElementChild.textContent === 'Row 1000',
    one: () => list.children[499].textContent === (selected ? 'Row 500 *' : 'Row 500'),
    update: () => list.children[990].textContent === 'Row 991 !',
    swap: () => list.children[998].textContent === (swapped ? 'Row 2' : 'Row 999') &&
      list.children[1].textContent === (swapped ? 'Row 999' : 'Row 2'),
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
      const dom = trace ? performance.mark('rows-dom').startTime : performance.now();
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
    const index = swapped && (i === 1 || i === 998) ? 999 - i : i;
    const text = 'Row ' + (index + 1) + (updated && index % 10 === 0 ? ' !' : '') +
      (selected && index === 499 ? ' *' : '');
    if (node.localName !== 'button' || node.textContent !== text) {
      throw Error(op + ' expected ' + text + ', got ' + node.textContent);
    }
    if (node !== initial[index]) throw Error(op + ' lost identity at ' + index);
  }
}
