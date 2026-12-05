# Lockstep check of the Super Pac-Man board against MAME

`lockstep.ts` runs the board in `src/mappy/board.ts` on the real ROMs next to per-frame dumps that MAME 0.289 made of
the same scenario, and compares the two after every frame. The ROM zips and the MAME dumps stay outside the
repository.

## Run

From the repository root:

```
node test/lockstep/lockstep.ts --roms <dir with the ROM zips> --dumps <dumps dir> [options]
```

- `--roms`: a folder with `superpac.zip`, `superpacm.zip` and `pacnpal.zip`, as MAME names them.
- `--dumps`: a folder laid out as `<set>/<scenario>/`. Each scenario folder holds `main.bin`, `shared.bin`,
  `sndregs.bin`, `io.bin`, `cpu.bin`, `misc.bin` and `scenario.txt` from the reference tooling's `dump.lua`, and
  `sndlog.txt` for `--sndlog`. MAME takes record n at the start of the vblank that ends video frame n. A scenario
  folder may also hold `patch.txt`, main ROM bytes to change before the run, as one line of comma-separated
  hexadecimal `ADDR=VV` pairs with main CPU addresses. Use it to check a watchdog reset; the comment where
  `lockstep.ts` reads the file says how to make such a dump.

| option | what |
|---|---|
| `--set superpac\|superpacm\|pacnpal` | one ROM set only |
| `--scenario <name>` | one scenario only |
| `--frames <n>` | stop after n frames |
| `--snapshot-at <n>` | after frame n, go on with a board restored from the board's saved state |
| `--roundtrip <n>` | the same after every n-th frame, for both boards |
| `--sndlog` | also compare the sound register writes and their times with `sndlog.txt` |
| `--keep-going` | report every failing frame |
| `--quiet` | one line per scenario |
| `--trace <from>-<to> --trace-cpu main\|sub --trace-out <file>` | write each instruction one CPU starts in frames from+1 to `to` in MAME's trace format; `start` as `from` means power-on |
| `--perf <frames>` | time the board as the app runs it, without `--dumps` |
| `--repeat <k>` | with `--perf`: k passes, each on a new board; the later passes show the speed over a session |

It ends with `LOCKSTEP OK` (exit 0) when every frame of every scenario matches, or `LOCKSTEP FAILED` (exit 1), also
when it finds no scenario. Wrong arguments exit 2.

## What it compares

Every frame, the tool compares main CPU RAM, the shared RAM, the 15XX sound registers and both I/O chips byte for
byte. It also compares the latch, IRQ masks, flip screen, watchdog counter, DIP multiplexer, sound enable, the I/O
chips' counters and reset lines, the port bytes for the next frame, and each CPU's cycle count, IRQ line, reset hold
and registers. Where a MAME record falls inside a CPU's instruction, a register may instead hold its value from
before or after that instruction or a state MAME passes through inside it. The summary line counts the frames whose
registers pass either way as "within the straddling instruction". A second board, run as the app runs it without
probes, must give the same snapshot every frame. With `--sndlog`, both boards' sound register writes must match
MAME's log to the cycle.

For `--snapshot-at`, pick n after the sub CPU leaves reset. `--perf` prints the first frame where both CPUs run.

## Everything that was checked

Every reference is MAME 0.289 running the same ROMs.

- While it was written, the 6809 interpreter ran MAME's power-on traces of both CPUs with no register or cycle
  difference, and matched MAME on 150 random programs that cover every opcode. Those two tools are not in the repo;
  `test/m6809.ts` holds fixed expected values.
- The board matches MAME's per-frame dumps at every frame of 20 recorded scenarios, 152,000 frames over the three
  sets, in main RAM, shared RAM, the sound registers, the I/O chips, the latch, both CPUs' cycle counts and
  interrupt lines, and every sound write at its cycle. With a save and restore after every frame it still matches.
- The tool checks CPU registers at the record points against the instruction MAME can be inside. Between
  instructions, 7.5 million instructions of the board's traces equalled MAME's debugger traces, in a comparison made
  once with a tool that is not in the repo. `lockstep.ts --trace` writes the board's side.
- The picture matches MAME's screenshots pixel for pixel, flipped and upright, on the scenarios' 1,245 reference
  frames and on 5,226 frames of further MAME runs: every boot frame, bonus stages and intermissions reached by
  skipping rounds, and edge cases. `test/refcheck/video.mjs` checks the further runs against their recordings.
- The sound registers equal MAME's every frame for all three sets, and the 15XX synthesizer follows MAME's waveforms
  sample for sample. `test/refcheck/sound.mjs` gives 46.3-52.9 dB signal-to-error against an exact model of MAME's
  chip over the scenarios, and 29.7-31.3 dB against MAME's 192 kHz recordings of further runs, most of the rest
  being the DC offset the app removes on purpose. Like every MAME recording here, those runs are not in the repo.
- In the e2e walk, the Pac-Man board's three games show the same RAM, sound frames and timing as in builds from
  before the Super Pac-Man board.

## Machine check

`machine.ts` plays the three sets through the app's machine and checks its rules on the real programs. With `--dumps`
it also uses the recordings `<set>-play`, `-attract`, `-coin23` and `-rack`. It prints `MACHINE TOOL OK` (exit 0)
or a count of failures (exit 1).

```
node test/lockstep/machine.ts --roms <dir> [--dumps <dumps dir>] [--set <set>] [--quiet]
```
