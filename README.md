# Pellet80

Small offline Android arcade emulator for two Namco / Midway boards from 1980-1983:

- The Pac-Man board:
  - Pac-Man (`pacman.zip`)
  - Ms. Pac-Man (`mspacman.zip`)
  - Pac-Man Plus (`pacplus.zip`)
- The Super Pac-Man board:
  - Super Pac-Man (`superpac.zip`, Namco; or `superpacm.zip`, Midway, which also needs `superpac.zip`)
  - Pac & Pal (`pacnpal.zip`)

The web app is 192 KB (77 KB gzipped). No bundled ROMs, no native dependencies, no `INTERNET` permission.

<p align="center">
  <img src="assets/screenshots/01-picker-help.png" alt="Game picker with ROM import help" width="210" />
  <img src="assets/screenshots/02-settings.png" alt="Settings" width="210" />
  <img src="assets/screenshots/03-level1-phone.png" alt="Level 1 on a phone" width="210" />
</p>

<p align="center">
  <img src="assets/screenshots/04-level1-tablet.png" alt="Level 1 on a tablet in landscape" width="640" />
</p>

## Features

- Two emulated boards running the original programs: the Pac-Man board (one Z80, 3-voice WSG sound) and the Super Pac-Man board (two 6809s, 8-voice Namco 15XX sound). Sound is synthesized on an AudioWorklet.
- DIP switches, and persistent high scores (with in-settings reset)
- Per-game speedup mod for the Pac-Man board's games (`pacfast.6f`)
- Both versions of Super Pac-Man (Namco and Midway) under `SETTINGS -> VERSION`, each with its own saved game
- Auto-save and instant resume
- Swipe controls, sliding D-pad (`CENTER` / `LEFT` / `RIGHT` / `HIDDEN`), a round game button for Super Pac-Man and Pac & Pal, Bluetooth/USB gamepads, and landscape layout for tablets/handhelds
- Optional scanlines or a CRT shader (WebGL: soft pixels, scanlines, a phosphor mask, glow and a curved screen), whole-number pixel scaling, and haptics at three strengths

## Controls

- **Touch:** Swipe anywhere to steer, or tap/slide across the on-screen D-pad (`SETTINGS -> PAD`). Super Pac-Man (SPEED) and Pac & Pal (FIRE) add a round button on the other side of the D-pad, for the other thumb; with `HIDDEN` it sits on the right.
- **Keyboard:** Arrow keys steer, X is the game button, 5 inserts a coin, 1 and 2 start, Escape goes back.
- **Gamepad (Bluetooth / USB):**
  - **D-Pad / Left Stick:** Steer
  - **Select / X:** Insert Coin
  - **Start:** 1P Start / Pause & Resume (also skips boot self-test)
  - **Y:** 2P Start
  - **A:** Continue saved game / 1P Start / Resume, and the game button in play
  - **B:** Back / Pause

## ROMs

Bring your own MAME / FBNeo arcade ROM zips (`pacman.zip`, `mspacman.zip`, `pacplus.zip`, `superpac.zip`, `superpacm.zip`, `pacnpal.zip`). Do not unzip them. Imported chips are verified by CRC32 and stored locally in IndexedDB.

- Split sets may also need `puckman.zip` for the Pac-Man board's games.
- `superpacm.zip` (Midway's Super Pac-Man) holds only the chips that differ from Namco's, so import `superpac.zip` too.
- Pac & Pal's other two MAME sets (`pacnpal2.zip`, `pacnchmp.zip`) are deliberately not supported; importing one says to use `pacnpal.zip`.

## Install

Download the latest APK from [Releases](https://github.com/arandomhooman/pellet80/releases) and sideload on Android 7.0+ (or track updates with Obtainium).

Release signing cert SHA-256:
```
51:D0:BD:F5:4C:99:57:13:DA:34:1B:BF:D8:7E:E0:93:DF:02:6F:50:D6:34:87:4F:3E:0D:79:38:C2:7E:B5:46
```

## Build

Requires Node 22.18+, JDK 17+, and Android SDK (`ANDROID_HOME`):

```bash
npm install
npm test
npm run build
npm run sync
./android/gradlew -p android assembleRelease
```

`npm run apk` runs the last four. `npm run sync` and the Android build both stop with a message when the web app they would use is older than its sources, so a build from Android Studio needs `npm run build && npm run sync` first.

Optional local signing via `android/keystore.properties` (gitignored):

```properties
storeFile=release.keystore
storePassword=...
keyAlias=release
keyPassword=...
```

## Source layout

- `src/machine.ts`: the `Machine` interface, the app's one view of a running cabinet (power-on and frames, switches, status, high score, picture, sound frames, game events, saved states, settings), with the game ids and the picture size. `src/games.ts` says which board runs each game and makes its machine.
- `src/board/`: the Pac-Man board, for Pac-Man, Ms. Pac-Man and Pac-Man Plus. The bus and memory map (`board.ts`), `PacMachine`, its `Machine` (`machine.ts`: the cabinet's switches, the status read from RAM, saved states), the game events read from RAM (`events.ts`), the score digits (`score.ts`), tile and sprite drawing (`gfx.ts`, `render.ts`) and the WSG synthesizer. ROM matching for all five games (`romset.ts`, `zip.ts`, `romstore.ts`) and the sound stream both boards share (`worklet-core.ts`) live here too.
- `src/z80/`: the Z80 interpreter.
- `src/m6809/`: the MC6809 interpreter (`m6809.mjs`, typed in `m6809.d.mts`).
- `src/mappy/`: the Super Pac-Man board, for Super Pac-Man and Pac & Pal. The board with its two CPUs, latch, watchdog and timing (`board.ts`), the Namco I/O chips (`namcoio.ts`), `MappyMachine`, its `Machine` (`machine.ts`), the program and chip images of each game and version (`romset.ts`), the picture (`video.ts`, `video-canvas.ts`), the 15XX's sound frames (`sound.ts`) and its synthesizer (`n15xx-core.ts`).
- `src/app/`: the app around the cabinet. Shared state, layout, the bar, pause / QUIT / CONT, saved games and high scores, the SETTINGS and ROM screens, input wiring and the frame loop, and the CRT shader (`crt.ts`, its look's numbers at the top). `src/main.ts` starts it.
- `src/*.ts`: rules and helpers: the bar and Back (`ui.ts`), settings (`settings.ts`), high scores (`highscore.ts`), what the import's status line says about the ROMs (`romtext.ts`), the buzz for each game event (`haptics.ts`), input (`input.ts`), the hidden power-on spread over display frames (`hidden.ts`) and the math of whole-number scaling (`scaling.ts`), plus the audio driver (`stream-audio.ts`, `wsg-worklet.ts`).
- `test/*.ts` (`npm test`, no ROMs needed): `ui.ts` (the bar, the settings and the high scores), `scaling.ts`, `haptics.ts` with the Pac-Man board's game events, `hidden.ts`, the saved games (`saves.ts`), the zip reader and the chip sets (`romset.ts`), the 6809, both boards' `Machine` without the games' ROMs (the Super Pac-Man board's with its game events), the Super Pac-Man board, its picture and its sound, the gamepad part of `input.ts` and the audio driver. `upgrade.ts` loads what an install of an older build keeps (`test/fixtures/upgrade-23b88eb.json`: settings, saved games and high scores, written by that build's own code through `test/fixtures/make-upgrade-fixture.ts`).
- `test/lockstep/` (needs the ROM zips and MAME recordings): `lockstep.ts` runs the Super Pac-Man board next to MAME 0.289's per-frame dumps and compares them after every frame; `machine.ts` plays the board's games through their `Machine` as the app does.
- `test/refcheck/` (needs the ROM zips and MAME recordings): `video.mjs` compares the picture with MAME's screenshots, `sound.mjs` the 15XX with MAME's sound.
- `test/e2e/`: a walk through the whole app in headless Chrome, comparing two builds frame by frame, and `scaling.mjs`, which measures whole-number scaling on screenshots (see its README).
- `android/`: the WebView shell (`MainActivity.java`).

## How the Super Pac-Man board was checked

Every reference is MAME 0.289 running the same ROMs. While it was written, the 6809 interpreter ran MAME's power-on traces of both CPUs with no register or cycle difference, and matched MAME on 150 random programs that cover every opcode; the tools for those two checks are not in the repo, where `test/m6809.ts` holds fixed expected values. The board matches MAME's per-frame dumps at every frame of 20 recorded scenarios (152,000 frames over the three sets): main RAM, shared RAM, the sound registers, the I/O chips, the latch, both CPUs' cycle counts and interrupt lines, and every sound write at its cycle. A save and restore after every frame keeps it in step. CPU registers at the record points are checked against the instruction boundaries MAME can be inside, and between instructions 7.5 million instructions of the board's traces equalled MAME's debugger traces (a comparison made once, with a tool that is not in the repo; `lockstep.ts --trace` writes the board's side). The picture matches MAME's screenshots pixel for pixel, flipped and upright: on the scenarios' 1,245 reference frames, and on 5,226 frames of further MAME runs (every boot frame, bonus stages and intermissions reached by skipping rounds, edge cases), which `test/refcheck/video.mjs` checks against those runs' recordings. The sound registers each frame equal MAME's for all three sets; the 15XX synthesizer follows MAME's waveforms sample for sample: `test/refcheck/sound.mjs` gives 46.3-52.9 dB signal-to-error against an exact model of MAME's chip over the scenarios, and 29.7-31.3 dB against MAME's own 192 kHz recordings of further runs, most of the rest being the DC offset the app removes on purpose. Like every MAME recording here, those further runs are not in the repo. The Pac-Man board's three games run the same as before the new board was added: in the e2e walk their RAM, sound frames and timing are identical.

Not checked on real hardware: nothing was compared against a real arcade board, only against MAME. The new board's speed on a phone, the length of the pause QUIT takes there, the game button's feel and the haptics were not tried on a phone, and nobody has listened to the new games' sound side by side with MAME.

## License

MIT. Press Start 2P font is [OFL-1.1](assets/fonts/OFL.txt). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Bandai Namco Entertainment Inc. The app includes no copyrighted ROMs, art, or audio.
