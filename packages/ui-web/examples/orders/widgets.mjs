// The build and the browser resolve exactly the same application registry.
export function widgets({ registerWidgets, ordersProgress }) {
  return registerWidgets(ordersProgress);
}
