// Static MV3 helper boundary. Page execution remains local to the service worker.
export const PAGE_HELPERS_VERSION = 1;
export function isElementVisible(element) { return Boolean(element && element.getClientRects?.().length); }
