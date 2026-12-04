# End-to-end comparison harness

This harness drives two builds of Pellet80 through the same scripted session in headless Chrome, with real ROMs, and reports every place where they differ. Use it when a change shouldn't alter behavior, such as a refactor: run the last release as the baseline, and your checkout as the other build.

It isn't part of `npm test`, because it needs ROMs, Chrome, and a few minutes. It has no dependencies beyond Node 22.18+ and Chrome.

## Run

```bash
# 1. Build the baseline (in a temporary git worktree) and this checkout, each as a prod and a dev build.
#    Prints the output folder.
node test/e2e/build.mjs --base v1.0.0-or-a-commit --out /tmp/p80-builds
#    --head <rev> builds a commit (also in a temporary worktree) instead of the checkout, so that edits not yet
#    committed stay out of the comparison.

# 2. Compare. Dev builds expose window.machine, which allows RAM, CPU and sound checks. Fake audio makes the
#    WSG and 15XX streams deterministic.
node test/e2e/run.mjs --roms /path/to/roms --a /tmp/p80-builds/base-dev --b /tmp/p80-builds/head-dev --fake-audio

# 3. The real release builds, with real Web Audio. This run checks the DOM, pixels, storage and exceptions.
node test/e2e/run.mjs --roms /path/to/roms --a /tmp/p80-builds/base-prod --b /tmp/p80-builds/head-prod
```

Options:

- `--roms <dir>`, or the `PELLET80_ROMS` environment variable: a folder holding `pacman.zip`, `mspacman.zip` and `pacplus.zip`, which are MAME sets. It also needs a zip that isn't an arcade set, named `Ms._Pac-Man.zip`, for the wrong-file test. The sections of the Super Pac-Man board's games also need `superpac.zip`, `superpacm.zip` and `pacnpal.zip`; a run without those sections doesn't. The harness only feeds these files to the app's own importer. The partial sets are built from them in a temp folder and deleted when the run ends.
- `--sections roms,pacman,gamepad,settings,mspac,pacplus,layout,newroms,superpac,superpacMore,superpacRack,pacnpal,switching,settingsBlocks,newLayout,crt,scaling`: run only some sections. `layout` and `newLayout` run in every viewport; `layout:phone` or `newLayout:tablet` runs one.
- `--out <dir>`: where the run writes `report.md`, `traces/*.json` and `shots/*.png`. The default is a new temp folder. The screenshots show ROM graphics, so keep the output out of the repo.
- `--compare-all`: compare the sections of `walk-mappy.mjs` between A and B too, instead of running them twice on B, for a baseline that already has them.
- `--selfcheck --b <dist>`: tests the harness itself. It runs each section twice on one build, which must match exactly. For the `pacman` section it also runs once more with every input from the first 1P press on landing one frame later, which must produce a difference.
- `CHROME_PATH`: sets the Chrome binary. Otherwise the harness uses the standard install location.

The sections of `walk-mappy.mjs` (`newroms`, `superpac`, `superpacMore`, `superpacRack`, `pacnpal`, `switching`, `settingsBlocks` and `newLayout`) check what the Super Pac-Man board and the SETTINGS blocks add, so a baseline from before them has nothing to compare them with. `settingsBlocks` opens SETTINGS in each of the five games and checks its blocks, their headings (that they fit and that each game's name has its picker colour), the `*` marks and the note. They run twice on build B instead, and the two runs must match exactly; the report marks them "B only: run 1 vs run 2". Their expectations still run on both runs.

The sections of `walk-picture.mjs` (`crt` and `scaling`) check the picture settings, SCREEN EFFECT CRT (the WebGL shader) and SCALING WHOLE NUMBER, and also run twice on build B. `crt` reads the shader's picture from page screenshots and records only facts about it (lit or not, equal to an earlier picture or not), so the two runs match on any GPU. It also loses the WebGL context with `WEBGL_lose_context` while paused, and takes WebGL away (no context, or no `highp` float) to check the fallback to SCANLINES. `scaling` checks the layout with WHOLE NUMBER in every viewport.

Exact whole-number scaling can't be seen under CDP's emulated device scale factor, which lays the page out in CSS pixels. `scaling.mjs` starts its own Chrome with a real `--force-device-scale-factor` for each case (2.625, 2.75, 1.5, 2; portrait, landscape, tablet; an odd number of device pixels across). On a screenshot it checks that every game pixel is a k x k block of device pixels in the colour the canvas holds, on the k grid from a corner that lies on a device pixel:

```bash
node test/e2e/scaling.mjs --roms /path/to/roms --b /tmp/p80-builds/head-prod --out /tmp/p80-scaling
```

`run.mjs` exits with status 1 if it found any problem, and 0 otherwise. The report lists, for each section and build, the expectations that failed, any exceptions or console errors, and each checkpoint where the two builds differ. A difference in the `BUILD` stamp is expected, and the report lists it as expected.

## How it works

- `shim.js` is injected before the app loads.
  - **Virtual clock.** It replaces `performance.now`, `requestAnimationFrame` and `setTimeout` with a virtual clock that advances only when the harness pumps it. One tick is 16.5 ms, which is one board video frame, so both builds run exactly the same frames between inputs.
  - **Stubs.** It stubs `navigator.vibrate`, `navigator.getGamepads`, `document.hidden` and `window.AndroidApp`, which is the MainActivity bridge. With `--fake-audio`, it also stubs Web Audio.
  - **Logs.** It records vibration patterns, bridge calls, `localStorage` writes, the sound driver's calls and the sound frames: the WSG's on the Pac-Man board, the 15XX's on the Super Pac-Man board (counted and hashed alike, each only when its board has run).
  - **Both boards.** In dev builds it hashes the Pac-Man board's memory, or the Super Pac-Man board's RAM and sound registers, and reads each board's status, CPUs and latch. It also lets a section compare the hidden power-on spread over display frames with the one-call run: it captures the machine's snapshot on the boot frame and computes the one-call result from the same start.
- `walk.mjs` holds the Pac-Man board's sections, `walk-mappy.mjs` the Super Pac-Man board's. Each section runs in a fresh browser profile and records checkpoints. A checkpoint captures:
  - the DOM: bar buttons, overlays, toasts, picker tags, layout rects, the D-pad and, when shown, the game button;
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
- `Input.dispatchTouchEvent` takes every finger on the screen for a start or a move, but only the fingers that lift for an end. Two-thumb play (steering with one finger while the other holds the game button) is driven that way.
- A real `resize` event can land before the picker first shows. At the first checkpoint, only the bridge state the events leave behind is compared, and repeated identical bridge calls are dropped.
- A clicked picker button can keep focus until Chrome's next real frame, and Enter on a focused button is ignored. The walk blurs focus before pressing Enter.

What it can't cover: real audio output, real vibration, real `visibilitychange` and `pagehide` (both are simulated), and the Android shell. Use a device or emulator for those.

`focus.mjs` (`node test/e2e/focus.mjs --roms <dir> --b <development dist>`) checks the sound held while the window has no focus: a title screen's sound stops at a blur or an unplug and goes on when the focus is back, also when it comes back while the page is still hidden, at a touch, and at a gamepad's coin or start.
