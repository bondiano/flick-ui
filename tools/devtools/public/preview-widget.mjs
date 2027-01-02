// Dev-only adapter. Register teardown immediately so a partially mounted
// replacement is disposable even when the adapter throws before returning.
export function attach({ stage, output, cleanup }) {
  const size = new ResizeObserver(([entry]) => {
    output.textContent = 'Stage width ' + Math.round(entry.contentRect.width) + ' px';
  });
  cleanup(() => size.disconnect());
  size.observe(stage);
}
