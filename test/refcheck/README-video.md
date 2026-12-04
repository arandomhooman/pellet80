# Video reference check (Super Pac-Man board)

`video.mjs` renders frames with `src/mappy/video.ts` and compares them pixel by pixel with MAME 0.289's own
screenshots of the same frames. It is a developer tool, not part of `npm test`: it needs the user's ROM zips and
reference dumps made with MAME, and neither may enter the repo.

```sh
node test/refcheck/video.mjs --roms <dir with superpac.zip, superpacm.zip, pacnpal.zip> \
                             --dumps <dir of <set>/<scenario>/ dumps> [--out <dir>] \
                             [--set superpac] [--scenario superpac-play] [--align] [--coverage] [--perf]
```

- Chips are found in the zips by size and CRC-32 (MAME `-listxml`), so a split clone set (`superpacm.zip` with only
  its own three chips) takes the shared chips from its parent's zip.
- A dump folder holds `index.json` (set name, record counts and sizes), `main.bin` (the main CPU's RAM
  0x0000-0x1FFF, 8192 bytes per record), `misc.bin` (byte 3 of each 128-byte record is the flip latch, 0x00 or
  0xFF) and `png/<record>.png`.
- `png/<n>.png` is MAME's picture of video frame n. It is compared with the picture rendered from record n: the RAM
  and the flip latch as they stand at the start of the vblank that ends frame n, which is when MAME draws the frame.
  `--align` shows this: it also renders records n-1 and n+1, and on frames where both differ from n, only n
  matches.
- `--out` writes MAME | ours | difference (magenta) side by side for each screenshot that differs.
- `--coverage` counts, over the screenshots and over every record, the special cases they exercise (sprites cut by
  each edge, X bit 8, Y wrap, double sizes, flips, codes >= 128, colours >= 64, flipped screen, priority tiles,
  sprite pixels hidden by a priority tile, lookup-0/1 sprite pixels over one).
- `--perf` times the renderer on the screenshot frames, with the tile cache and with a full redraw every frame.

It prints one line per scenario and ends with `VIDEO REFCHECK OK` (exit 0) when every screenshot matches exactly,
or `VIDEO REFCHECK FAILED` (exit 1). It writes nothing except into `--out`.
