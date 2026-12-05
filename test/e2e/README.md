# End-to-end comparison harness

This harness drives two builds of Pellet80 through the same scripted session in headless Chrome, with real ROMs, and reports every place where they differ. Use it when a change such as a refactor should not alter behavior, with the last release as build A and your checkout as build B.

It needs ROMs, Chrome and Node 22.18 or later, and takes a few minutes, so `npm test` does not run it.

## Run

```bash
# Build the baseline and this checkout as prod and dev builds. --head <rev> builds a commit instead of the checkout.
node test/e2e/build.mjs --base v1.0.0-or-a-commit --out /tmp/p80-builds

# Dev builds with fake audio, for the RAM, CPU and sound checks.
node test/e2e/run.mjs --roms /path/to/roms --a /tmp/p80-builds/base-dev --b /tmp/p80-builds/head-dev --fake-audio

# Release builds with real Web Audio, for the DOM, pixels, storage and exceptions.
node test/e2e/run.mjs --roms /path/to/roms --a /tmp/p80-builds/base-prod --b /tmp/p80-builds/head-prod
```

Options of `run.mjs`:

- `--roms <dir>`, or the `PELLET80_ROMS` environment variable: a folder with the MAME sets `pacman.zip`, `mspacman.zip` and `pacplus.zip`, and a zip that is not an arcade set, named `Ms._Pac-Man.zip`, for the wrong-file test. The Super Pac-Man board's sections also need `superpac.zip`, `superpacm.zip` and `pacnpal.zip`.
- `--a <dist>`, `--b <dist>`: the two builds. `--a-name` and `--b-name` name them in the report instead of their folder names.
- `--fake-audio`: stub Web Audio, which makes the WSG and 15XX streams deterministic.
- `--sections <list>`: run only some of `roms,pacman,gamepad,settings,mspac,pacplus,layout,newroms,superpac,superpacMore,superpacRack,pacnpal,switching,settingsBlocks,newLayout,crt,scaling`. `layout` and `newLayout` run in every viewport; `layout:phone` or `newLayout:tablet` runs one.
- `--out <dir>`: where `report.md`, `traces/*.json` and `shots/*.png` go, by default a new temp folder. The screenshots show ROM graphics, so keep the output out of the repo.
- `--compare-all`: compare the `walk-mappy.mjs` sections between A and B too, for a baseline that already has them.
- `--selfcheck --b <dist>`: test the harness. Each section runs twice on one build and must match exactly, and `pacman` runs once more with its inputs one frame later, which must differ.
- `CHROME_PATH`: the Chrome binary, when it is not in the standard install location.

## What it checks

Each section runs in a fresh browser profile on a virtual clock of one board video frame per tick, so both builds run the same frames between inputs. It records checkpoints, and each checkpoint holds:

- the DOM: bar buttons, overlays, toasts, picker tags, layout rects, the D-pad and the game button;
- a hash of the canvas pixels;
- `localStorage`, and IndexedDB where asked;
- the logs since the last checkpoint: vibration, bridge calls, storage writes, sound driver calls and sound frames;
- in dev builds, the board's RAM hash, CPU registers, latches and status.

Each section also checks its own expectations, so a bug present in both builds still shows up.

The sections of `walk-mappy.mjs` and `walk-picture.mjs` check what newer builds add, so they run twice on build B instead of once on each build, and the two runs must match exactly.

Use a device or emulator for audio output, vibration and the Android shell.

## Report

`run.mjs` writes `report.md`. For each section and build it lists the failed expectations, exceptions and console errors, each checkpoint where the two runs differ, and the first tick where the per-frame RAM hashes diverge. It lists a different `BUILD` stamp as an expected difference. The exit code is 1 if it found any problem and 0 otherwise.

## Other checks

`scaling.mjs` checks SCALING WHOLE NUMBER under real device scale factors, which the emulated ones in `run.mjs` cannot show. It prints `SCALING EXACT` (exit 0) or a count of problems (exit 1):

```bash
node test/e2e/scaling.mjs --roms /path/to/roms --b /tmp/p80-builds/head-prod --out /tmp/p80-scaling
```

`focus.mjs` checks that the sound holds while the window has no focus. It needs a dev build and `superpac.zip`, and prints `FOCUS CHECK OK` (exit 0) or a count of failures (exit 1):

```bash
node test/e2e/focus.mjs --roms /path/to/roms --b /tmp/p80-builds/head-dev
```

Wrong arguments to any of these tools print the usage line and exit 2.
