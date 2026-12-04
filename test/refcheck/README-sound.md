# Sound reference check (Super Pac-Man board, Namco 15XX)

`sound.mjs` checks the 15XX synthesizer (`src/mappy/n15xx-core.ts`, fed by `src/mappy/sound.ts`) against MAME 0.289.
It is a developer tool, not part of `npm test` (that one is `test/mappy-sound.ts`, which needs no ROMs). It reads
the user's ROM zips and reference dumps made with MAME; neither may enter the repo, and the tool writes nothing
except the numeric report given to `--out`.

```sh
node test/refcheck/sound.mjs --roms <dir of ROM zips> --dumps <dir> [--dumps <dir> ...] \
                             [--only <text>[,<text>...]] [--perf] [--out <report.md>]
```

- `--roms`: the waveform PROM (`superpac.3m` CRC ad43688f, `pap1-3.3m` CRC 94782db5, 256 bytes) is found by size
  and CRC-32 in any zip there. With `pacman.zip` (and `mspacman.zip`) present, the Pac-Man board also runs headless
  for the loudness comparison.
- `--dumps`: every folder up to two levels down that holds `sndregs.bin`, `misc.bin` and `scenario.txt` is a
  scenario. `sndlog.txt` (every write to the 15XX registers with its CPU, cycle and value) and `sound.wav` (MAME
  `-wavwrite`) are used when present. The log must start at frame 0 for the timed model. A `sndlog.txt` without
  the `attoseconds_since_vblank` column (an older dump format) is left out, with a line saying so, and the
  scenario is checked without it.
- `--perf`: times both synthesizers through `process()` for one minute of audio and counts garbage collections
  (run with `node --expose-gc` so each timed minute starts from a clean heap). The count includes collections of
  what the checks before it left behind, so a few here do not mean `process()` allocates; measure that in a
  process of its own with `node --trace-gc`.

It ends with `## SOUND GATES PASS` (exit 0) or the list of failed gates (exit 1).

## What it checks

1. **Register timing** (`sndlog.txt`): when in the frame the sound CPU writes the registers, how many writes,
   whether any register is written twice in one frame, and the spacing between voices. This decides what the
   board must hand the synthesizer each frame.
2. **A literal model of MAME's 15XX** at its own 192 kHz, driven by the logged writes at their exact times:
   - equal, sample for sample, to a 192 kHz WAV (`-samplerate 192000`: MAME then writes the 15XX stream without
     resampling, and each WAV sample is exactly 32 times the model's sum);
   - through a float32 model of MAME's default "lofi" output resampler, against a 48 kHz WAV. This one is close
     but not sample-exact: the resampler restarts its phase at every stream update, and MAME's updates fall at
     register writes and timer ticks that the model replaces with constant update lengths;
   - its voice counters against MAME's own, per record (`misc.bin`).

   Sound enable (latch Q3) comes from each record and holds for the whole frame, as the app takes it. With sound
   disabled no voice moves, as in MAME. The log has no time for the latch write, and MAME applies an enable change
   back to its last stream update. So when enable changes while a voice has a volume (the watchdog reset on entering
   test mode does this), the model cannot know how far that voice moved in that frame. The tool reports such
   changes. It skips the counter checks of those voices until MAME shows them silent, then takes MAME's counter for
   them once (a resync), and counts both. Every other scenario shows none.
3. **The app's synthesizer** at 48 kHz, fed one frame per record the way the board feeds it, both with the frame's
   write log and without one (the fallback). The comparisons are:
   - against the model on the same frames or writes;
   - against the model at MAME's exact write times;
   - against the 192 kHz WAV;
   - pitch on steady notes;
   - loudness, also against the Pac-Man board's WSG at the same rate.

   The comparisons use 4096-sample Hann windows that contain sound. They report the signal-to-error ratio up to
   16 kHz (and up to 20 kHz), correlation, level, and a phase-blind third-octave spectrum difference. The app's
   constant half-sample lead at 192 kHz is taken out first.

## Thresholds

| gate | value | why |
|---|---|---|
| `wav192Exact` | all samples equal | the model is meant to be MAME's arithmetic; one differing sample means it misreads MAME |
| `wav48Ser` | 75 dB | the 48 kHz WAV is the 192 kHz stream through MAME's lofi resampler; with constant update lengths the model leaves 1-3 LSB differences on 1-4% of samples (measured 81-82 dB at updates of 1024). No difference at all, a silent WAV included, counts as exact |
| `counters` | all equal | the voice counters are the phase state; they must agree wherever MAME's stream is up to date (checks skipped after an enable change under a sounding voice are counted apart, see above) |
| `serFrame` | 40 dB | app vs model on identical input: only the resampling differs (the band-limited resampler shared with the WSG, the 96 kHz pair average); measured 46-50 dB |
| `serTimed` | 40 dB | the write log puts each write at `ceil(cycle / 8)`, which is MAME's own sample, so the same bound holds |
| `serWav` | 20 dB | adds the AC coupling: the app removes each waveform's mean (as the WSG does) and MAME keeps it, so every volume change is a DC step in MAME only; measured 29-31 dB (per-window median 38-47 dB) |
| `levelDb` | 0.25 dB | the app must not change loudness, also in the fallback |
| `lsd50` | 1.5 dB, guide only | the fallback starts each frame's voices at other phases than MAME; voices in unison or an octave apart then add or cancel differently. This is lost information, not a synthesizer error, so it is reported and not gated |
| `pitchGap` | 0.5 cent | app vs MAME on the same notes, windows and estimator: the estimator's own bias cancels |
| `pitchCents` | 5 cents | app vs `freq x 192000 / 2^23`; the estimator reads short notes in a mix up to about 3 cents off, MAME's too |
| `peak` | below 1.0 | the app's peak times `MASTER_GAIN` (0.77, `src/stream-audio.ts`) must not clip |

Steady notes: a voice that holds its frequency and waveform for 6 or more records, with sound enabled. A note
is skipped if another sounding voice puts one of its first three harmonics within 6% of one of the note's first
three. Super Pac-Man rarely plays a voice alone, so lone notes alone would leave too few to measure.

## Making the references

Run MAME 0.289 with a Lua script that dumps, once per frame at the start of vblank, the 15XX registers
(main CPU 0x4000-0x403F), the sound-enable latch and the voice state. Log every write to 0x4000-0x403F (main) and
0x0000-0x003F (sound CPU) with its frame and CPU cycle, and record `-wavwrite` at `-samplerate 192000`
(and 48000 for the resampler check). Give MAME its own `-nvram_directory`, `-cfg_directory`,
`-snapshot_directory` and `-state_directory`, so runs start from power-on with nothing saved.
