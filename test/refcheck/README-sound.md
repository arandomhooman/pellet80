# Sound reference checks

The [board comparison guide](../lockstep/README.md) covers CPU and register timing. These checks measure
the waveforms produced from those register writes. The WSG measurements below cover Pac-Man, Ms. Pac-Man
and Pac-Man Plus. Jr. Pac-Man uses the same synthesizer but has no dedicated recording in that set.

## Super Pac-Man and Pac & Pal (Namco 15XX)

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

`pac-sound.mjs` measures the Pac-Man board's 3-voice WSG (`WsgSynthCore` in `src/board/worklet-core.ts`) and the
board's log of its sound writes that feeds it, on recordings of Pac-Man, Ms. Pac-Man and Pac-Man Plus with `io.bin`,
`iolog.bin` and a 192 kHz `sound.wav`. It also runs the app's board on each recording's inputs, from the ROM zips.

```sh
node test/refcheck/pac-sound.mjs --roms <dir of ROM zips> --dumps <dir> [--dumps <dir> ...] \
                                 [--only <text>[,<text>...]] [--out <report.md>] [--core <file>]
```

It ends with `## PAC SOUND GATES PASS` (exit 0) or the list of failed gates (exit 1). The thresholds are the `GATE`
table in the file.

What was measured, on 12 recordings (2,475 s):

- A literal model of MAME's WSG, driven by the logged writes at their times, equals MAME's 192 kHz recording in
  every one of 475,153,932 samples. In that model a write at CPU cycle c is heard from sample ceil(c / 16), as the
  app takes it, for all 2,766,385 logged writes.
- The board, run on each recording's inputs, sends the same sound frames as MAME's write log gives, word for word,
  in all 150,000 frames: each of 149,603 writes that change a register or sound enable takes effect on MAME's
  sample.
- Fed those frames, the synthesizer's raw samples equal MAME's arithmetic averaged in pairs, to within 3.1e-5 of a
  voice-sum unit (float rounding). Its output scores 42.4 to 45.9 dB signal-to-error against MAME's chip without
  its DC offset in the play and DIP switch recordings, and 44.4 to 45.2 dB in test mode. What remains is the 96 kHz
  raw rate.
- Pitch on steady notes is within 0.005 cent of MAME's, level within 0.01 dB, and loudness per frame within 0.005 dB
  at the 95th percentile, also where two voices share a pitch. The waveform PROM decode equals MAME's in 256 of 256
  entries.
- MAME applies a sound enable change from its last stream update and the app at the write. In the recordings no voice
  had a volume in between, at any of the 48 changes, so the two give the same samples.
- The app removes each waveform's DC offset and uses its own output level, both on purpose.

## Making the references

Run MAME 0.289 with a Lua script that dumps, once per frame at the start of vblank, the 15XX registers (main CPU
0x4000-0x403F), the sound-enable latch and the voice state. It logs every write to 0x4000-0x403F by the main CPU and
to 0x0000-0x003F by the sound CPU, with its frame and CPU cycle. Record `sound.wav` with `-wavwrite` at
`-samplerate 192000` for the exact check, or 48000 for the resampler check. Give MAME its own `-nvram_directory`,
`-cfg_directory`, `-snapshot_directory` and `-state_directory`, so that runs start from power-on with nothing saved.
