# Arcade board and machine checks

Run the commands from the repository root after `npm ci`. Keep ROMs and MAME recordings outside the checkout.
The machine checks exercise the app’s emulators with your arcade programs. The lockstep checks also need
per-frame reference dumps from MAME 0.289.

Run `node test/lockstep/session.mjs ../roms` with all seven ZIPs to check the app's save and continue flow,
including both Super Pac-Man versions. This runs the real board and cabinet code with in-memory storage.
It checks the restored frame, cabinet switches after game over, the last life and Pac & Pal's second turn.

| Game | Without reference dumps | With MAME recordings |
| --- | --- | --- |
| Pac-Man, Ms. Pac-Man, Pac-Man Plus | [test/machine.ts](../machine.ts) checks the machine interface with synthetic data. | [pac.ts](#the-pac-man-board) compares the Z80 board frame by frame. |
| Super Pac-Man (Namco and Midway), Pac & Pal | [machine.ts](#machine-check) checks gameplay and saves. | [lockstep.ts](#the-super-pac-man-board) compares the two 6809 CPUs and the board. |
| Jr. Pac-Man | [jrpacman.mjs](#jr-pac-man) checks the scrolling board. | The original reference run is documented below. |

## Jr. Pac-Man

Use a complete Bally Midway 11/9/83 set. Pass the **ZIP file** itself for this check.

```sh
node test/lockstep/jrpacman.mjs ../roms/jrpacman.zip
```

The [script](jrpacman.mjs) checks the program CRC, boot, coins, one-player play, scrolling and high-score
digits. It restores a snapshot into a second machine and feeds both the same turns, checking for divergence.
It also checks two-player screen rotation, game over, free play and rack advance. To exercise the extra-life
event it starts one dot short of 10,000 and checks for one new life and one event. Success prints `JR MACHINE OK`.

This script needs no reference dumps. The separate MAME 0.289 comparison sampled 11 matching images and
2,100 frame boundaries. Eight boundaries differed by one RAM byte each. MAME performed each write within
13 CPU cycles of the boundary, while Pellet80 completes the instruction before capturing the frame.
See the [ROM-free rendering checks](../refcheck/README-video.md#jr-pac-man) for coverage of the scroll and bank registers.

## The Super Pac-Man board

`lockstep.ts` runs the board in `src/mappy/board.ts` on the real ROMs next to per-frame dumps that MAME 0.289 made of
the same scenario, and compares the two after every frame. The ROM zips and the MAME dumps stay outside the
repository.

### Run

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

### What it compares

Every frame, the tool compares main CPU RAM, the shared RAM, the 15XX sound registers and both I/O chips byte for
byte. It also compares the latch, IRQ masks, flip screen, watchdog counter, DIP multiplexer, sound enable, the I/O
chips' counters and reset lines, the port bytes for the next frame, and each CPU's cycle count, IRQ line, reset hold
and registers. Where a MAME record falls inside a CPU's instruction, a register may instead hold its value from
before or after that instruction or a state MAME passes through inside it. The summary line counts the frames whose
registers pass either way as "within the straddling instruction". A second board, run as the app runs it without
probes, must give the same snapshot every frame. With `--sndlog`, both boards' sound register writes must match
MAME's log to the cycle.

For `--snapshot-at`, pick n after the sub CPU leaves reset. `--perf` prints the first frame where both CPUs run.

### Everything that was checked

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
- In the e2e walk, the Super Pac-Man board's games show the same RAM, sound frames and timing as in v1.1.0, before
  the Pac-Man board was brought in line with MAME. That board's own check is in "The Pac-Man board" below.

### Machine check

`machine.ts` plays the three sets through the app's machine and checks its rules on the real programs.
Keep `superpac.zip`, `superpacm.zip` and `pacnpal.zip` in the same directory even when selecting a single
set with `--set`. The import checks expect a split Midway ZIP with just its three unique chips.
With `--dumps`
it also uses the recordings `<set>-play`, `-attract`, `-coin23` and `-rack`. It prints `MACHINE TOOL OK` (exit 0)
or a count of failures (exit 1).

```
node test/lockstep/machine.ts --roms <dir> [--dumps <dumps dir>] [--set <set>] [--quiet]
```

## The Pac-Man board

`pac.ts` does the same for the Pac-Man board in `src/board/board.ts` (Pac-Man, Ms. Pac-Man and Pac-Man Plus) against
MAME 0.289's `pacman` driver. It reads the ROM zips through the app's own import and keeps nothing derived from them.

```
node test/lockstep/pac.ts --roms <dir with the ROM zips> --dumps <dumps dir> [options]
```

- `--roms`: a folder with `pacman.zip`, `mspacman.zip` and `pacplus.zip`, as MAME names them.
- `--dumps`: a folder laid out as `<set>/<scenario>/`, each with `ram.bin`, `regs.bin`, `io.bin` and `scenario.txt`
  from the reference tooling's `pacdump.lua`. MAME takes record n in its frame notifier, at the start of the VBLANK
  that ends frame n. A scenario folder may also hold `patch.txt`: program ROM bytes changed before power-on, as one
  line of hexadecimal `ADDR=VV` pairs (MAME region offsets; 0x10000 and up is Ms. Pac-Man's decoded view).

| option | what |
|---|---|
| `--set pacman\|mspacman\|pacplus` | one set only |
| `--scenario <name>` | one scenario only |
| `--frames <n>` | stop after n frames |
| `--roundtrip <n>` | after every n-th frame, go on with boards restored from their JSON snapshots |
| `--machine` | check the board inside a `PacMachine` with the default settings (scenarios without inputs only) |
| `--keep-going` | report every failing frame |
| `--quiet` | one line per scenario |
| `--trace <from>-<to> --trace-out <file>` | write each instruction the board starts in frames from+1 to `to`, in the line format of `pacdump.lua`'s MAME trace; `start` as `from` means power-on |

It ends with `PAC LOCKSTEP OK` (exit 0) when every frame of every scenario matches, or `PAC LOCKSTEP FAILED` (exit 1),
also when it finds no scenario. Wrong arguments exit 2.

Every frame it compares RAM 0x4000-0x4FFF byte for byte, the 32 WSG registers, the 16 sprite coordinates, the
latch, the IRQ mask, the IM2 vector byte, the watchdog counter, sound enable, flip, Ms. Pac-Man's decode latch, the
port bytes MAME latched for the next frame, the CPU's cycle count since power-on, its registers (the main and
shadow sets, IX, IY, SP, PC, WZ, I, R, IM, IFF1, IFF2, HALT) and its IRQ line. The checked board steps one
instruction at a time with the idle-loop skip off; a second board, run as the app runs it with the skip on, must give
the same snapshot every frame. MAME's record usually falls inside an instruction. The cycle count must then fall
inside the board's instruction over the edge, and each value may be the one from before or after it or a state MAME
passes through inside it: PC partly advanced, R between two M1 cycles, SP during a push or pop, a register pair with
one half written, or a repeating LDIR or CPIR before its repeat.

Frame alignment, as measured: MAME's screen starts at line 224, so its first VBLANK comes a whole frame (50,688 T)
after power-on, and its CPU has run 50,688 * (n + 1) - 1 cycles when VBLANK n begins, because its cycle is slightly
longer than 1/50,688 of its frame. Before about frame 52, MAME can stop one cycle past that edge; the tool then
compares with the board's next instruction and lists the frame as "past the edge". MAME counts cycles from 0 again
after a watchdog reset; the tool adds its count at the reset. A board whose first VBLANK is at line 224 of the first
frame (as before these checks) gets one extra frame at the start, since the start-up code's HALT absorbs it.

What was checked, against MAME 0.289 recordings of the same ROMs (the recordings and the tooling that made them stay
outside the repository):

- 26 scenarios, 195,460 frames: for each set power-on, attract with at least two whole demo games, a game from coin
  to game over (deaths, fruit, intermissions, levels 5 to 7 reached with the rack test), test mode with every input,
  other DIP switch values with a two-player cocktail game, the watchdog with its kicks patched out (9 resets each),
  the SPEEDUP MOD bytes patched in, and coins pressed while the coin lockout is on (Pac-Man and Ms. Pac-Man); an
  input latency check; and two small Z80 test programs. A second MAME run of each gave the same dumps, except for
  one byte of MAME's own that the SCF test program never sets (TDAT2, not compared).
- 23 scenarios match at every frame, 189,456 of the 189,460 game frames have the same RAM, and the save round trip
  after every frame of the three play scenarios (48,000 frames) changes nothing. Three scenarios still differ, for
  reasons the board does not yet copy: after a watchdog reset the board finishes the instruction MAME cuts off, so
  it runs a few cycles later than MAME from then on (`mspacman-watchdog` from frame 621, R only; `pacplus-watchdog`
  from frame 315, R, cycle counts and 4 frames of stack RAM); and MAME's SCF and CCF set X and Y by a newer rule
  than the board's, which shows in the test program (`pacman-scf`) and in none of the game recordings.
- Through `PacMachine` with the default settings, power-on and attract match MAME at all 38,700 frames.
- 10,157,126 instructions of the board's traces equalled MAME's debugger traces, registers and cycles: power-on to
  frame 320 and 60 frames of play, upright and flipped, for each set.
- The board's program views equal MAME's `maincpu` regions byte for byte.
