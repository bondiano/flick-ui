// Plain ESM has the complete host. A bundler may replace any of these
// constants with false to remove the corresponding branches and imports.
export const DOM_FEATURES = ['HYDRATE', 'OVERLAYS', 'WIDGETS', 'LOCAL', 'TRACE', 'HISTORY', 'TEMPLATES', 'PLAN'];

export const OVERLAYS = typeof __FLICK_DOM_OVERLAYS__ === 'undefined' || __FLICK_DOM_OVERLAYS__;
export const WIDGETS = typeof __FLICK_DOM_WIDGETS__ === 'undefined' || __FLICK_DOM_WIDGETS__;
export const LOCAL = typeof __FLICK_DOM_LOCAL__ === 'undefined' || __FLICK_DOM_LOCAL__;
export const PLAN = typeof __FLICK_DOM_PLAN__ === 'undefined' || __FLICK_DOM_PLAN__;
