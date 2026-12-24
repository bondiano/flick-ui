import { checked } from './state.mjs';

// Each iterator belongs to one request. State is sent before the markup it
// describes. Returning early does not evaluate the view or start client work.
export function* streamRoot(document, app, root, model = app.init) {
  yield checked(document.state(app)(root)(model));
  yield checked(document.markup(app)(root)(model));
}

export function renderRoot(...args) {
  return Array.from(streamRoot(...args)).join('');
}
