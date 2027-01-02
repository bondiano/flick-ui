// The server supplies values only. The same Flick table view supplies all
// elements, attributes, text, default actions and bindings on both web hosts.
import { view } from './Orders/TableView.js';
import { project } from './Ui/Web.js';
import { validate } from './Ui/Html.js';
import { projector } from './web/projection.mjs';
import { bindingsForRoot, handler, patch } from './web/tree.mjs';

// This adapter is selected by local source at mount. The peer cannot
// replace the view or its synchronous default-action policy.
export function tableRegion(region, present = frame => view(id => id)(frame.rows)) {
  const render = projector(project, validate);
  const bindings = bindingsForRoot();
  let slots = [];
  let active;
  return {
    commit(frame, fresh, commitProps) {
      if (!frame.present && (fresh || !active)) return false;
      const { scrollLeft, scrollTop } = region;
      // Materialize the complete checked tree before touching a single slot.
      const items = frame.present ? render(present(frame)) : null;
      active = undefined;
      if (fresh) slots = patch(region, slots, [], bindings);
      if (items) slots = patch(region, slots, items, bindings);
      region.scrollLeft = scrollLeft;
      region.scrollTop = scrollTop;
      if (!commitProps()) return false;
      active = frame;
      return true;
    },
    // The local button is type=button. A revoked, stale or offline binding
    // returns AllowDefault immediately. DOM attributes never grant authority.
    click(node) {
      if (!active?.present || region.inert || !region.contains(node)) return;
      const dispatch = handler(bindings.events.get(node)?.item, 'click');
      const message = dispatch?.('')[1];
      if (message?._tag === 'Some') return message.value;
    },
    close() {
      active = undefined;
      slots = patch(region, slots, [], bindings);
    },
  };
}
