// Plain ESM has the complete host. A release may explicitly disable features.
export const DOM_FEATURES = ['HYDRATE', 'OVERLAYS', 'TEMPLATES', 'PLAN'];

export const OVERLAYS = typeof __FLICK_DOM_OVERLAYS__ === 'undefined' || __FLICK_DOM_OVERLAYS__;
export const PLAN = typeof __FLICK_DOM_PLAN__ === 'undefined' || __FLICK_DOM_PLAN__;
