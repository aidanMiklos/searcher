// Whether the reader has done anything since the text was shown. This is a module of its own so
// that it can be imported first: the key engine hides the keys it handles from later listeners.
export const state = { untouched: false };

for (const type of ["keydown", "wheel", "mousedown", "touchstart"]) {
  globalThis.addEventListener(type, () => state.untouched = false, { capture: true, passive: true });
}
