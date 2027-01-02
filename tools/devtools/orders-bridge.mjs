// Keep the per-page grant out of application state, URLs for ordinary HTTP
// requests, cookies, persisted storage, and the inspector's event stream.
const key = document.querySelector('meta[name="flick-peer"]').content;
// Reloading the laboratory starts a new ledger. Do not recover the intent
// of the previous laboratory or read a real page's session storage.
const intents = new Map();
window.ordersPending = {
  getItem: name => intents.get(name),
  setItem: (name, value) => intents.set(name, value),
  removeItem: name => intents.delete(name),
};
const original = window.fetch.bind(window);
window.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.origin !== location.origin || !/^\/(?:orders|api\/orders)\//.test(url.pathname)) {
    return original(input, options);
  }
  const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('X-Flick-Peer', key);
  return original(input, { ...options, headers, redirect: 'error' });
};
window.addEventListener('pagehide', event => {
  if (!event.persisted) {
    original('/__orders/close', { method: 'POST', keepalive: true, headers: { 'X-Flick-Peer': key } })
      .catch(() => {});
  }
});
