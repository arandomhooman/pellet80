# Video checks

For the per-frame CPU and memory checks, see the [board comparison guide](../lockstep/README.md).

## Jr. Pac-Man

Run `node test/jr-video.ts` from the repository root, or run it as part of `npm test`.
[The test](../jr-video.ts) renders six 224 × 288 images using synthetic chip data. It checks the CRC32
of the RGB pixels after changing the scroll position, palette, lookup table, tile and sprite banks,
background priority and screen orientation. A pass prints `JR VIDEO OK`.

These six images are regression fixtures. The [separate arcade ROM check](../lockstep/README.md#jr-pac-man)
exercises an actual game, and the same section records the results of the original MAME comparison.

## Super Pac-Man and Pac & Pal

`video.mjs` renders frames with `src/mappy/video.ts` and compares them pixel by pixel with MAME 0.289's own
screenshots of the same frames. It needs the user's ROM zips and reference dumps made with MAME, which may not enter
the repo, so `npm test` does not run it.

```sh
node test/refcheck/video.mjs --roms <dir with superpac.zip, superpacm.zip, pacnpal.zip> \
                             --dumps <dir of <set>/<scenario>/ dumps> [--out <dir>] \
                             [--set superpac] [--scenario superpac-play] [--align] [--coverage] [--perf]
```

- `--roms`: a folder of ROM zips. The tool finds the chips by size and CRC-32, so a split clone set takes the chips
  it shares from its parent's zip.
- `--dumps`: each scenario folder holds `index.json` with the set name, record count and record sizes, `main.bin`
  with the main CPU's RAM 0x0000-0x1FFF per record, `misc.bin` with the flip latch in byte 3 of each record, and
  `png/<record>.png` with the record number in six digits.
- `--out`: write MAME, ours and the difference in magenta side by side for each screenshot that differs.
- `--align`: also render records n-1 and n+1 for each screenshot n and count which of the three match.
- `--coverage`: count the special cases the screenshots and all records exercise, such as sprites cut by an edge,
  double sizes, flips and priority tiles.
- `--perf`: time the renderer on the screenshot frames, with the tile cache and with a full redraw every frame.

Screenshot `png/<n>.png` is MAME's picture of video frame n. The tool compares it with the picture it renders from
record n, the RAM and flip latch at the start of the vblank that ends frame n.

It prints one line per scenario and ends with `VIDEO REFCHECK OK` (exit 0) when every screenshot matches exactly, or
`VIDEO REFCHECK FAILED` (exit 1). Wrong arguments exit 2. It writes nothing except into `--out`.

## The Pac-Man board

`pac-video.mjs` does the same for the Pac-Man board's renderer (`src/board/render.ts`), which draws on a browser
canvas. It bundles `pac-video-page.mjs` with the app's own modules, opens it in headless Chrome, has the renderer
draw each recorded frame on a 224 x 288 canvas, and compares the pixels with MAME's screenshot.

```sh
node test/refcheck/pac-video.mjs --roms <dir with pacman.zip, mspacman.zip, pacplus.zip> \
                                 --dumps <dir of <set>/<scenario>/ dumps> [--out <dir>] \
                                 [--set pacman] [--scenario pacman-play] [--match <text>] \
                                 [--align] [--coverage] [--paused] [--mame-palette <dir>]
```

- `--dumps`: the recordings `test/lockstep/pac.ts` uses, with `png/<record>.png` beside `ram.bin` and `io.bin`.
- `--coverage`: count the special cases with `pac-video-model.mjs`, a model of MAME's drawing that shares no code
  with `src/`.
- `--paused`: also check that the PAUSED word changes only its own strip.
- `--mame-palette`: compare the decoded colours with a palette dumped from MAME.

It ends with `PAC VIDEO REFCHECK OK` (exit 0) or `PAC VIDEO REFCHECK FAILED` (exit 1).

What was checked: 21,230 screenshots of Pac-Man, Ms. Pac-Man and Pac-Man Plus match pixel for pixel. 19,430 come
from game recordings (power-on, attract, play, test mode, intermissions, the flipped two-player screen) and 1,800
from constructed memory that reaches cases the games never produce: every pair of tile code and colour, and sprites
cut by the clip rows. The decoded colours equal MAME's palette for all 128 pens of each set.
