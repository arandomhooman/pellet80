# Sound reference check (Super Pac-Man board, Namco 15XX)

`sound.mjs` checks the 15XX synthesizer in `src/mappy/n15xx-core.ts`, which `src/mappy/sound.ts` feeds, against
MAME 0.289. It reads the user's ROM zips and reference dumps made with MAME, which may not enter the repo, and
writes nothing except the numeric report given to `--out`. `npm test` checks the synthesizer without ROMs in
`test/mappy-sound.ts`.

```sh
node test/refcheck/sound.mjs --roms <dir of ROM zips> --dumps <dir> [--dumps <dir> ...] \
                             [--only <text>[,<text>...]] [--perf] [--out <report.md>]
```

- `--roms`: a folder of ROM zips. The tool finds the waveform PROM, `superpac.3m` (CRC ad43688f) or `pap1-3.3m`
  (CRC 94782db5), in any of them by size and CRC-32. With `pacman.zip` there too, the loudness check also runs the
  Pac-Man board, and Ms. Pac-Man as well when `mspacman.zip` is there.
- `--dumps`: every folder up to two levels down that holds `sndregs.bin`, `misc.bin` and `scenario.txt` is a
  scenario. The tool also reads `sndlog.txt` and `sound.wav` when present. The literal model needs a `sndlog.txt`
  that covers every record from frame 0.
- `--only`: check only the scenarios whose folder name contains one of these texts.
- `--perf`: time both synthesizers through `process()` for one minute of audio and count garbage collections. Run
  with `node --expose-gc` so that each timed minute starts from a clean heap.
- `--out`: also write the report to this file.

## What it checks

1. Register timing in `sndlog.txt`: when in the frame the sound CPU writes the registers, how many writes, whether
   it writes a register twice in one frame, and the spacing between voices.
2. A literal model of MAME's 15XX at 192 kHz, driven by the logged writes at their exact times. It must equal a
   192 kHz WAV sample for sample, come close to a 48 kHz WAV through a model of MAME's "lofi" resampler, and match
   MAME's voice counters in `misc.bin`.
3. The app's synthesizer at 48 kHz, fed one frame per record as the board feeds it, with and without the frame's
   write log. The tool compares it with the model on the same input, with the model at MAME's exact write times
   and with the 192 kHz WAV, in signal-to-error, level and the pitch of steady notes. It also compares its loudness
   with the Pac-Man board's WSG.

The thresholds are the `GATE` table at the top of `sound.mjs`, with a comment on each. The run ends with
`## SOUND GATES PASS` (exit 0) or the list of failed gates (exit 1). Wrong arguments, or no scenario found, exit 2.

## The Pac-Man board

`pac-sound.mjs` measures the Pac-Man board's 3-voice WSG (`WsgSynthCore` in `src/board/worklet-core.ts`) the same
way, on recordings of Pac-Man, Ms. Pac-Man and Pac-Man Plus with `io.bin`, `iolog.bin` and a 192 kHz `sound.wav`.

```sh
node test/refcheck/pac-sound.mjs --roms <dir of ROM zips> --dumps <dir> [--dumps <dir> ...] \
                                 [--only <text>[,<text>...]] [--out <report.md>] [--core <file>]
```

It ends with `## PAC SOUND GATES PASS` (exit 0) or the list of failed gates (exit 1). The thresholds are the `GATE`
table in the file.

What was measured, on 12 recordings (2,475 s):

- A literal model of MAME's WSG, driven by the logged writes at their times, equals MAME's 192 kHz recording in
  every one of 475,153,932 samples.
- The app's register packing equals MAME's voice parameters on every frame, and its waveform PROM decode equals
  MAME's in 256 of 256 entries.
- Pitch on steady notes is within 0.05 cent of MAME's, and level within 0.02 dB.
- On the same once-per-frame registers the synthesizer scores 42.6 to 49.2 dB signal-to-error against MAME's
  arithmetic at 192 kHz.
- The waveform is not MAME's sample for sample. The board hands over the registers once per frame, at VBLANK, so
  each change takes effect 0.05 to 0.22 ms earlier than in MAME and the voices' phases drift. Loudness per frame
  stays within 0.71 dB (95th percentile) where no two voices share a pitch, and within 2.62 dB where they do.
- The app removes each waveform's DC offset and uses its own output level, both on purpose.

## Making the references

Run MAME 0.289 with a Lua script that dumps, once per frame at the start of vblank, the 15XX registers (main CPU
0x4000-0x403F), the sound-enable latch and the voice state. It logs every write to 0x4000-0x403F by the main CPU and
to 0x0000-0x003F by the sound CPU, with its frame and CPU cycle. Record `sound.wav` with `-wavwrite` at
`-samplerate 192000` for the exact check, or 48000 for the resampler check. Give MAME its own `-nvram_directory`,
`-cfg_directory`, `-snapshot_directory` and `-state_directory`, so that runs start from power-on with nothing saved.
