// The bridge to the Android shell (MainActivity.java). In a plain browser it is absent and every call is a no-op.
import type { VibrationPattern } from '../haptics.ts';

declare global {
  interface Window {
    /** Set once the app has started; index.html shows an "update WebView" note when it never is. */
    __pellet80Booted?: boolean;
    /** Android Back (MainActivity calls it): true = handled here; false = nothing to close, the app may exit. */
    __pellet80Back?: () => boolean;
    /** The window lost focus (notification shade, call heads-up, overlay). */
    __pellet80Blur?: () => void;
    __pellet80Focus?: () => void;
    /** Audio is moving to the speaker, e.g. after unplugging headphones. */
    __pellet80AudioNoisy?: () => void;
    /** MainActivity's JavascriptInterface. */
    AndroidApp?: {
      isTv?: () => boolean;
      setKeepScreenOn?: (on: boolean) => void;
      setGestureExclusion?: (topCss: number, bottomCss: number) => void;
      /** A navigator.vibrate() pattern as text ("250", "25,50,40") at a strength of 1 to 255, or -1 for the
       *  phone's own; false = not sent. */
      vibrate?: (pattern: string, strength: number) => boolean;
    };
  }
}

/** The app runs on a TV: a remote's arrows, OK and Back work everything, and nobody touches the screen. */
export const isTv = (): boolean => {
  try {
    return !!window.AndroidApp?.isTv?.();
  } catch {
    return false;
  }
};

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

/** Buzz for a game event, at `strength` (1 to 255, or -1 for the phone's own). In the app the shell does it: Android
 *  takes navigator.vibrate()'s short buzzes for touch feedback, which the phone's Touch feedback switch turns off,
 *  while the shell's count as a game's (media) vibration. In a plain browser, navigator.vibrate(), which has no
 *  strength. */
export function vibrate(pattern: VibrationPattern, strength: number) {
  try {
    const bridge = window.AndroidApp;
    if (bridge?.vibrate) bridge.vibrate(typeof pattern === 'number' ? String(pattern) : pattern.join(','), strength);
    else navigator.vibrate?.(pattern);
  } catch { /* no vibration */ }
}
