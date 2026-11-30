// The bridge to the Android shell (MainActivity.java). In a plain browser it is absent and every call is a no-op.
declare global {
  interface Window {
    /** Set once the app has started; index.html shows an "update WebView" note when it never is. */
    __pellet80Booted?: boolean;
    /** Android Back (MainActivity calls it): true = handled here; false = nothing to close, the app may exit. */
    __pellet80Back?: () => boolean;
    /** The window lost focus (notification shade, call heads-up, overlay) or the headphones were unplugged. */
    __pellet80Blur?: () => void;
    /** MainActivity's JavascriptInterface. */
    AndroidApp?: {
      setKeepScreenOn?: (on: boolean) => void;
      setGestureExclusion?: (topCss: number, bottomCss: number) => void;
    };
  }
}

export function setKeepScreenOn(on: boolean) {
  try {
    window.AndroidApp?.setKeepScreenOn?.(on);
  } catch { /* no bridge */ }
}

/** The band of the screen (CSS px, top to bottom) where edge swipes steer instead of meaning Back; 0, 0 = none. */
export function setGestureExclusion(top: number, bottom: number) {
  try {
    window.AndroidApp?.setGestureExclusion?.(top, bottom);
  } catch { /* no bridge */ }
}
