# Lockstep check of the Super Pac-Man board against MAME

`lockstep.ts` runs the board in `src/mappy/board.ts` on the real ROMs, frame by frame, next to per-frame dumps
that MAME 0.289 made of the same scenario, and compares the two after every frame. It is the proof that the board
runs Super Pac-Man and Pac & Pal exactly as MAME does.

Nothing derived from the ROMs is in this repository. The ROM zips and the MAME dumps stay outside it; the tool reads
the zips at run time with the app's own unzip (`src/board/zip.ts`) and picks the chips by CRC.

## Run

```
node test/lockstep/lockstep.ts --roms <dir with the ROM zips> --dumps <dumps dir> [options]
```

- `--roms`: a folder with `superpac.zip`, `superpacm.zip` (its parent `superpac.zip` supplies the sub CPU's ROM)
  and `pacnpal.zip`, as MAME names them.
- `--dumps`: a folder laid out as `<set>/<scenario>/`, each with MAME's `main.bin`, `shared.bin`, `sndregs.bin`,
  `io.bin`, `cpu.bin`, `misc.bin`, `scenario.txt` and optionally `sndlog.txt` (made by the reference tooling's
  `dump.lua`; record n is taken at the start of the vblank that ends video frame n).

Options:

| option | what |
|---|---|
| `--set superpac\|superpacm\|pacnpal` | one ROM set only |
| `--scenario <name>` | one scenario only |
| `--frames <n>` | stop after n frames |
| `--snapshot-at <n>` | after frame n, save the board's state as JSON, restore it into a new board and go on with that one |
| `--roundtrip <n>` | the same after every n-th frame (`--roundtrip 1`: every frame), for both boards; the app's-path board is restored into the board left behind by the trip before, as the app restores into a board that has run |
| `--sndlog` | also compare every sound register write (frame, CPU, register, value and time) with MAME's `sndlog.txt` |
| `--keep-going` | report every failing frame, not just the first |
| `--quiet` | one line per scenario |
| `--trace <from>-<to> --trace-cpu main\|sub --trace-out <file>` | log every instruction one CPU starts in frames from+1 .. to (`start-<to>`: from power-on), in the line format of MAME's debugger traces (cycles, PC, registers before the instruction), to diff against a MAME trace |
| `--perf <frames>` | speed of the board as the app runs it (no probes, no comparison; `--dumps` not needed): per set, the mean time per frame, and over the frames where both CPUs run, the mean, 99th percentile and slowest frame |
| `--repeat <k>` | with `--perf`: measure the sets k times over, each time on a new board in the same process (as when a player switches games). Many laptop CPUs boost their clock only for the first few seconds of a busy process, so there the first board runs faster than the later ones whatever the code does; read the later boards as the speed over a real session |

Run it from the repository root.

The exit code is 0 when every frame of every scenario run matches (`LOCKSTEP OK`), 1 otherwise.

## What is compared, every frame

- Main CPU RAM 0x0000-0x1FFF, the shared RAM (0x4040-0x43FF), the 15XX sound registers and both I/O chips' 16
  cells each: byte for byte.
- The latch outputs, both IRQ masks, flip screen, the watchdog counter, the DIP multiplexer, sound enable, the I/O
  chips' internal coin and credit counters and reset lines, and the port bytes the chips read next frame.
- Each CPU's total cycle count since its last reset (exact), its IRQ line, and whether it is held in reset.
- Each CPU's registers. MAME's 6809 stops inside an instruction when its time slice ends, and the dumps catch it
  there (at most records). The board's core runs whole instructions but places each of that instruction's bus
  accesses on the cycle MAME makes it (see `src/mappy/board.ts`). The check finds the instruction MAME is inside,
  from its exact cycle count. Each register must then hold its value from before or after that instruction. The
  allowed in-between states are the ones MAME's microcode passes through: the PC partway through the instruction's
  bytes, a 16-bit register with one byte loaded, S or U partway through a push or pull. Where MAME is between
  instructions, every register must be equal.
- A second board, run as the app runs it (no probes), must be in the same state as the checked board after every
  frame: its whole snapshot is compared.
- With `--sndlog`: every write to a sound register, in order, with its time to the cycle. The board without probes
  must make the same writes at the same times, since the sound driver takes its times from that path.

The register rule is the only comparison that is not plain equality, because no instruction-stepped core can stop
where MAME's microcode stops. `--trace` closes that gap between frames, wherever a MAME trace exists: diffed against
MAME's per-instruction debugger traces, the board's registers must equal MAME's before every instruction.

## Save-state and watchdog checks

`--snapshot-at <n>` checks save states on real game code. After frame n the board's state goes through
`JSON.stringify` and `JSON.parse` into a new board, which must give the same snapshot back. The comparison then goes
on with the restored board. Choose n after both CPUs run (the sub CPU leaves reset at about frame 250 in Super
Pac-Man and 620 in Pac & Pal). Then the snapshot covers both CPUs running, and can hold an instruction that a CPU
is partway through.

`--roundtrip <n>` does this after every n-th frame, which is what the app needs: it saves the game every few seconds
at whatever frame it happens to be, and restores it on CONT. With `--roundtrip 1` every frame end of a scenario goes
through a save and restore, and the run must still match MAME at every frame. The summary line counts the trips and
how many of them caught a CPU inside an instruction.

In the reference scenarios the game feeds the watchdog, so it never fires there. To check a watchdog reset, make a
dump in which the game stops feeding the watchdog:
- Change the address of the watchdog write that runs in attract mode, in the main ROM bytes MAME loads.
- Lower a fill byte of the same ROM chip by as much as the change added, so the game's ROM checksum still passes.
  Otherwise the game stops in its self-test.
- Make the dump as usual from those bytes, and write the changed bytes into the scenario folder as `patch.txt`: one
  line of `ADDR=VV` pairs, comma separated, hexadecimal, with main CPU addresses (A000-FFFF).

The tool applies `patch.txt` to the main ROM it loads, then compares as usual. The watchdog counter, the soft reset
of both CPUs, the latch and the I/O chips' reset are all part of every frame's comparison. Such a dump stays outside
the repository like the others.

## Everything that was checked

Every reference is MAME 0.289 running the same ROMs. While it was written, the 6809 interpreter ran MAME's power-on traces of both CPUs with no register or cycle difference, and matched MAME on 150 random programs that cover every opcode; the tools for those two checks are not in the repo, where `test/m6809.ts` holds fixed expected values. The board matches MAME's per-frame dumps at every frame of 20 recorded scenarios (152,000 frames over the three sets): main RAM, shared RAM, the sound registers, the I/O chips, the latch, both CPUs' cycle counts and interrupt lines, and every sound write at its cycle. A save and restore after every frame keeps it in step. CPU registers at the record points are checked against the instruction boundaries MAME can be inside, and between instructions 7.5 million instructions of the board's traces equalled MAME's debugger traces (a comparison made once, with a tool that is not in the repo; `lockstep.ts --trace` writes the board's side). The picture matches MAME's screenshots pixel for pixel, flipped and upright: on the scenarios' 1,245 reference frames, and on 5,226 frames of further MAME runs (every boot frame, bonus stages and intermissions reached by skipping rounds, edge cases), which `test/refcheck/video.mjs` checks against those runs' recordings. The sound registers each frame equal MAME's for all three sets; the 15XX synthesizer follows MAME's waveforms sample for sample: `test/refcheck/sound.mjs` gives 46.3-52.9 dB signal-to-error against an exact model of MAME's chip over the scenarios, and 29.7-31.3 dB against MAME's own 192 kHz recordings of further runs, most of the rest being the DC offset the app removes on purpose. Like every MAME recording here, those further runs are not in the repo. The Pac-Man board's three games run the same as before the new board was added: in the e2e walk their RAM, sound frames and timing are identical.
