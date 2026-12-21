# End-to-end checks

The Chrome harness plays scripted sessions with your arcade ROMs. Use it to reproduce a bug on one build or to find the first difference between two builds. The app’s [ROM-free tests](../../README.md#accuracy) run separately with `npm test`.

## Setup

Run `npm ci` at the repository root with Node.js 22.18 or later. Install Chrome and set `CHROME_PATH` if the harness cannot find its executable. Keep ROMs and generated screenshots outside the checkout.

Point `--roms` or the `PELLET80_ROMS` environment variable at a directory containing these files for a full run.

| Files | Purpose |
| --- | --- |
| `pacman.zip`, `mspacman.zip`, `pacplus.zip` | Every `run.mjs` invocation prepares partial sets from these archives. Use complete sets with the original MAME chip filenames. |
| `Ms._Pac-Man.zip` | A valid ZIP with no matching arcade chips. A small text file inside is enough. The runner checks for this exact filename even when running one section. |
| `superpac.zip`, `superpacm.zip`, `pacnpal.zip` | Super Pac-Man and Pac & Pal sections, including initials and backup, plus `newLayout` and picture checks. Use the split Midway set for the import tests. The gamepad section also opens Super Pac-Man. |

Jr. Pac-Man has a [separate machine check](../lockstep/README.md#jr-pac-man) using `jrpacman.zip`. The Chrome walk has no dedicated Jr. gameplay section.

## Run

The examples use paths relative to the repository root. Substitute your ROM directory and a dedicated output folder. The build script empties its individual build directories before writing them.

```sh
node test/e2e/build.mjs --base HEAD --out ../p80-builds
node test/e2e/run.mjs --roms ../roms --b ../p80-builds/head-dev --selfcheck --fake-audio --sections initials,backup
```

The first command builds committed `HEAD` as the baseline and the working tree as the candidate. Use `--base <rev>` to pick a different baseline or `--head <rev>` to test a committed candidate. Each gets a development build with machine state exposed and a production build with the release code paths. The script uses temporary Git worktrees and the dependencies installed in this checkout.

The second command runs each selected section twice on the candidate. Use the development build for `initials` because it sets a qualifying score in RAM. In `--selfcheck` mode, including the `pacman` section also adds a third run with one input delayed by a frame. That run must diverge.

### Compare two builds

```sh
node test/e2e/run.mjs --roms ../roms --a ../p80-builds/base-dev --b ../p80-builds/head-dev --fake-audio --out ../p80-dev-report
node test/e2e/run.mjs --roms ../roms --a ../p80-builds/base-prod --b ../p80-builds/head-prod --out ../p80-prod-report
```

Use `--fake-audio` for deterministic WSG and 15XX stream comparisons. Omit it to exercise Web Audio. The first build is A and the second is B. Set `--a-name` and `--b-name` to label them in the report.

| Sections for `--sections` | Default comparison |
| --- | --- |
| `roms`, `pacman`, `gamepad`, `settings`, `mspac`, `pacplus`, `layout` | A against B |
| `newroms`, `superpac`, `superpacMore`, `superpacRack`, `pacnpal`, `switching`, `settingsBlocks`, `initials`, `backup`, `newLayout` | B twice. Add `--compare-all` to compare A against B when both support these features. |
| `crt`, `scaling` | B twice, including with `--compare-all` |

Omit `--sections` to run all sections. Supply a comma-separated list without spaces to run a subset. Both layout sections accept a viewport suffix such as `layout:phone` or `newLayout:tablet`. Available sizes are `phone`, `short`, `phoneLand` and `tablet`.

## Read the report

Each section starts with a fresh browser profile and a virtual clock. Each tick advances one board video frame. Checkpoints record the controls, overlays and layout, a canvas pixel hash, storage, and logs of vibration, bridge calls and sound. Development builds also expose RAM hashes, CPU registers and latches.

Start with `report.md` under `--out` or the temporary directory printed at the end of the run. Check the failed expectations and the first divergent tick, then inspect `traces/*.json` and `shots/*.png`. A changed `BUILD` stamp is expected. Intentional UI or timing changes can also cause differences, especially across releases.

A clean run exits with 0. Failed checks or unexpected differences exit with 1. Missing required arguments print usage and exit with 2.

## Other checks

The focus check uses the development build and `superpac.zip`. It simulates window focus, backgrounding, headphone disconnection and a held gamepad stick. It prints `FOCUS CHECK OK` on success.

```sh
node test/e2e/focus.mjs --roms ../roms --b ../p80-builds/head-dev
```

The TV check uses the development build and `superpac.zip`. It imports, plays, pauses, quits and continues with a TV remote’s keys alone. It prints `TV CHECK OK` on success.

```sh
node test/e2e/tv.mjs --roms ../roms --b ../p80-builds/head-dev
```

The scaling check uses `pacman.zip` and `superpac.zip`. It launches Chrome at different device scale factors and checks whole-number scaling against screenshots. It prints `SCALING EXACT` on success.

```sh
node test/e2e/scaling.mjs --roms ../roms --b ../p80-builds/head-prod --out ../p80-scaling
```

Check the Android file picker, actual sound and vibration, and Bluetooth or USB controller disconnection on a device.
