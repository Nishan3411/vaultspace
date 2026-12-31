/** True when the reader asked their system for less movement. */
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether this browser can draw 3D at all. This file loads nothing, so that pages can ask first. */
let able: boolean | undefined;
export const webgl = () => (able ??= !!document.createElement("canvas").getContext("webgl2"));
