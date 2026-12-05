# Video reference check (Super Pac-Man board)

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
