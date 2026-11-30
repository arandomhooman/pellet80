# End-to-end comparison harness

This harness drives two builds of Pellet80 through the same scripted session in headless Chrome, with real ROMs, and reports every place where they differ. Use it when a change shouldn't alter behavior, such as a refactor: run the last release as the baseline, and your checkout as the other build.

It isn't part of `npm test`, because it needs ROMs, Chrome, and a few minutes. It has no dependencies beyond Node 22.18+ and Chrome.

## Run

```bash
# 1. Build the baseline (in a temporary git worktree) and this checkout, each as a prod and a dev build.
#    Prints the output folder.
node test/e2e/build.mjs --base v1.0.0-or-a-commit --out /tmp/p80-builds

# 2. Compare. Dev builds expose window.machine, which allows RAM, CPU and sound checks. Fake audio makes the
#    WSG stream deterministic.
node test/e2e/run.mjs --roms /path/to/roms --a /tmp/p80-builds/base-dev --b /tmp/p80-builds/head-dev --fake-audio

# 3. The real release builds, with real Web Audio. This run checks the DOM, pixels, storage and exceptions.
node test/e2e/run.mjs --roms /path/to/roms --a /tmp/p80-builds/base-prod --b /tmp/p80-builds/head-prod
```

Options:

- `--roms <dir>`, or the `PELLET80_ROMS` environment variable: a folder holding `pacman.zip`, `mspacman.zip` and `pacplus.zip`, which are MAME sets. It also needs a zip that isn't an arcade set, named `Ms._Pac-Man.zip`, for the wrong-file test. The harness only feeds these files to the app's own importer. The partial sets are built from them in a temp folder and deleted when the run ends.
- `--sections roms,pacman,gamepad,settings,mspac,pacplus,layout`: run only some sections.
- `--out <dir>`: where the run writes `report.md`, `traces/*.json` and `shots/*.png`. The default is a new temp folder. The screenshots show ROM graphics, so keep the output out of the repo.
- `--selfcheck --b <dist>`: tests the harness itself. It runs each section twice on one build, which must match exactly. For the `pacman` section it also runs once more with every input from the first 1P press on landing one frame later, which must produce a difference.
- `CHROME_PATH`: sets the Chrome binary. Otherwise the harness uses the standard install location.

`run.mjs` exits with status 1 if it found any problem, and 0 otherwise. The report lists, for each section and build, the expectations that failed, any exceptions or console errors, and each checkpoint where the two builds differ. A difference in the `BUILD` stamp is expected, and the report lists it as expected.

## How it works

- `shim.js` is injected before the app loads.
  - **Virtual clock.** It replaces `performance.now`, `requestAnimationFrame` and `setTimeout` with a virtual clock that advances only when the harness pumps it. One tick is 16.5 ms, which is one board video frame, so both builds run exactly the same frames between inputs.
  - **Stubs.** It stubs `navigator.vibrate`, `navigator.getGamepads`, `document.hidden` and `window.AndroidApp`, which is the MainActivity bridge. With `--fake-audio`, it also stubs Web Audio.
  - **Logs.** It records vibration patterns, bridge calls, `localStorage` writes, the sound driver's calls and the WSG frames.
- `walk.mjs` holds the sections. Each section runs in a fresh browser profile and records checkpoints. A checkpoint captures:
  - the DOM: bar buttons, overlays, toasts, picker tags, layout rects and the D-pad;
  - a hash of the canvas pixels;
  - `localStorage`, plus IndexedDB where asked;
  - the logs since the last checkpoint;
  - in dev builds, the board's RAM hash, CPU registers, latches and status.

  Each section also checks expectations about what should happen, so a bug present in both builds still shows up.
- `run.mjs` runs each section on both builds, compares the checkpoints, and reports the first tick where the per-frame RAM hashes diverge.
- `lib.mjs` contains a static server, a minimal DevTools-protocol client over Node's built-in `WebSocket`, and the input helpers. Input arrives as CDP mouse, touch and key events, and ROM files go in through the intercepted file chooser.

Headless Chrome quirks this harness works around:

- `Input.synthesizeTapGesture` fires `pointerdown` and `pointerup` but no `click`. A `dispatchTouchEvent` start/end pair does fire a `click`, but only if the touch was short in real time, so under load it may not. The harness therefore uses touch for the switches that act on `pointerdown` and for swipes and the D-pad. Buttons that act on `click` get a mouse click. When comparing, it ignores how many times `unlock()` ran on a tick.
- Touch moves are aligned to rAF, so the harness waits for one real frame after each move.
- A real `resize` event can land before the picker first shows. At the first checkpoint, only the bridge state the events leave behind is compared, and repeated identical bridge calls are dropped.
- A clicked picker button can keep focus until Chrome's next real frame, and Enter on a focused button is ignored. The walk blurs focus before pressing Enter.

What it can't cover: real audio output, real vibration, real `visibilitychange` and `pagehide` (both are simulated), and the Android shell. Use a device or emulator for those.
