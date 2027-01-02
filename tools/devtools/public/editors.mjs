import * as Editors from '/dist/Editors.js';
import { project_cached } from '/dist/Ui/Web.js';
import { inspectRoot } from './session.mjs';

const controls = new Map([
  ['Orders', [Editors.page_messages, Editors.page_action]],
  ['Editor', [Editors.editor_messages, Editors.editor_action]],
  ['Review', [Editors.review_messages, Editors.review_action]],
]);

export function inspectEditors(container, host) {
  return inspectRoot(container, Editors.app, {
    ...host,
    project: project_cached,
    instances: snapshot => Editors.instances(snapshot).map(({ path, component, owner }) => {
      const [codec, action] = controls.get(component);
      return {
        path, codec, lift: action(owner),
        model: { generation: owner.generation }, props: {}, stores: {},
      };
    }),
    describe(msg) {
      const { path, tag } = Editors.describe(msg);
      return { path, message: { _tag: tag } };
    },
  });
}
