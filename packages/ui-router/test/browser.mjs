import { project } from '../dist/Ui/Web.js';
import { validate } from '../dist/Ui/Html.js';
import { app, request, unavailable } from '../dist/Ui/RouterExample.js';
import { perform, Go, ReplaceUrl, Push } from '../dist/Ui/Router.js';
import { Submit, Accepted } from '../dist/Ui/Form.js';
import { mount } from '/web/dom.mjs';
import { connect, onSubmit } from '../js/history.mjs';

function check(result, message) {
  if (!result) throw new Error(message);
}

function exerciseForm(container, signal) {
  const form = container.closest('form');
  const email = container.querySelector('[name=email]');
  const attempts = [];
  const root = mount(container, app, {
    project, validate, hydrate: true,
    onCommand: cmd => attempts.push(cmd),
    onError: ({ error }) => { throw error; },
  });
  signal.addEventListener('abort', root.close, { once: true });
  onSubmit(form, () => root.send(Submit), signal);
  check(container.querySelector('[name=email]') === email && root.model.draft.bio === 'ada', 'SSR adopted');
  check(document.getElementById(email.getAttribute('aria-labelledby')).textContent === 'Email', 'label');
  form.requestSubmit();
  check(root.commits === 2 && !attempts.length, 'invalid form blocked');
  const description = () => document.getElementById(email.getAttribute('aria-describedby'));
  check(email.ariaInvalid === 'true' && description().role === 'alert', 'ARIA error');
  check(description().textContent === 'Enter a valid email address', 'client error');
  const edit = value => {
    email.value = value;
    email.dispatchEvent(new Event('input', { bubbles: true }));
  };
  edit('ada@example.org');
  check(!description() && email.ariaInvalid === 'false', 'client error cleared');
  const button = form.querySelector('button');
  button.click();
  check(button.disabled && attempts.length === 1 && attempts[0].payload.bio === 'ada', 'single submit');
  form.requestSubmit();
  check(attempts.length === 1, 'pending attempt cannot be repeated');
  root.send(unavailable(attempts[0].attempt));
  check(description().textContent === 'Address already registered' && !button.disabled, 'server error');
  edit('new@example.org');
  form.requestSubmit();
  root.send(Accepted(attempts[1].attempt));
  check(attempts.length === 2 && !button.disabled && !description(), 'successful retry');
}

async function scenarios() {
  const container = document.querySelector('[data-ui-root]');
  history.replaceState(null, '', '/profile/ada');
  const lifetime = new AbortController();
  const enters = [];
  const releases = [];
  const router = connect(container, {
    request, perform, signal: lifetime.signal,
    onRoute(route, signal, initial) {
      enters.push(route.address);
      signal.addEventListener('abort', () => releases.push(route.address));
      if (initial) check(route.address === '/profile/ada', 'initial URL subscription');
    },
  });
  exerciseForm(container, lifetime.signal);
  const target = container.querySelector('[href="/profile/ada/favorites"]');
  let handled;
  document.addEventListener('click', event => {
    handled = event.defaultPrevented;
    event.preventDefault(); // do not actually open another tab
  }, { once: true });
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
  check(!handled && enters.length === 1, 'modified click belongs to the browser');
  target.click();
  check(location.pathname === '/profile/ada/favorites' && releases.length === 1, 'same-document navigation');
  for (const [delta, destination] of [[-1, '/profile/ada'], [1, '/profile/ada/favorites']]) {
    const changed = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    router.run(Go(delta));
    await changed;
    check(router.current.address === destination, 'back/forward returned to ' + destination);
  }
  router.run(ReplaceUrl('/search?q=a%20b&page=3'));
  check(router.current.address === '/search?page=3&q=a+b', 'typed query');
  router.run(ReplaceUrl('/search?page=3&q=a+b'));
  check(enters.length === 5 && releases.length === 4, 'same route preserves store');
  lifetime.abort();
  router.close();
  router.run(Push('/'));
  window.dispatchEvent(new PopStateEvent('popstate'));
  check(releases.length === 5 && releases.every((url, i) => url === enters[i]), 'exactly once release');
  check(location.pathname === '/search' && enters.length === 5, 'no late navigation or subscriptions');
}

try {
  await scenarios();
  document.title = 'PASS';
} catch (error) {
  document.body.textContent = error.stack;
  document.title = 'FAIL';
}
