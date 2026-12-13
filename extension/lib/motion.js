export const MOTION_MODULE_VERSION = 1;
export function clampMotionDuration(value, max = 120000) { return Math.max(0, Math.min(Number(value) || 0, max)); }
