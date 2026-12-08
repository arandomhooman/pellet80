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
- Backup at the end of SETTINGS: EXPORT writes the high scores and settings to a JSON file, and IMPORT reads one back without lowering any score. ROMs and games in progress stay out of it.
- Per-game speedup mod for the Pac-Man board's games (`pacfast.6f`)
- Both versions of Super Pac-Man (Namco and Midway) under `SETTINGS -> VERSION`, each with its own saved game
- Auto-save and instant resume
- Swipe controls, sliding D-pad (`CENTER` / `LEFT` / `RIGHT` / `HIDDEN`), a round game button for Super Pac-Man and Pac & Pal, Bluetooth/USB gamepads, and landscape layout for tablets/handhelds
- Optional scanlines or a CRT shader (WebGL: soft pixels, scanlines, a phosphor mask, glow and a curved screen), whole-number pixel scaling, and haptics at three strengths

## Controls

- **Touch:** Swipe anywhere to steer, or tap/slide across the on-screen D-pad (`SETTINGS -> PAD`). Super Pac-Man (SPEED) and Pac & Pal (FIRE) add a round button on the other side of the D-pad, for the other thumb; with `HIDDEN` it sits on the right.
- **Keyboard:** Arrow keys or W, A, S, D steer, X is the game button, 5 inserts a coin, 1 and 2 start, P pauses and resumes, M mutes, Escape goes back. On the game picker, SETTINGS and MANAGE ROMS the arrow keys move between the buttons and Enter presses the one you moved to.
- **Gamepad (Bluetooth / USB):**
  - **D-Pad / Left Stick:** Steer. On the game picker, SETTINGS and MANAGE ROMS it moves between the buttons, and keeps moving while you hold it.
  - **Select / X:** Insert Coin
  - **Start:** 1P Start / Pause & Resume (also skips boot self-test)
  - **Y:** 2P Start
  - **A:** Continue saved game / 1P Start / Resume, and the game button in play. On the game picker, SETTINGS and MANAGE ROMS it presses the button you moved to. A button that asks for a second tap takes a second press.
  - **B:** Back / Pause
  - **R1:** Opens SETTINGS wherever SET shows on the bar.
  - **L1:** QUIT while a game is paused. Press it twice to go back to the title screen.

## ROMs

Bring your own MAME / FBNeo arcade ROM zips (`pacman.zip`, `mspacman.zip`, `pacplus.zip`, `superpac.zip`, `superpacm.zip`, `pacnpal.zip`). Do not unzip them. Imported chips are verified by CRC32 and stored locally in IndexedDB.

- Split sets may also need `puckman.zip` for the Pac-Man board's games.
- `superpacm.zip` (Midway's Super Pac-Man) holds only the chips that differ from Namco's, so import `superpac.zip` too.
- Pac & Pal's other two MAME sets (`pacnpal2.zip`, `pacnchmp.zip`) are deliberately not supported; importing one says to use `pacnpal.zip`.

## Install

Download the latest APK from [Releases](https://github.com/arandomhooman/pellet80/releases) and sideload on Android 7.0+, or add the app to [Obtainium](https://obtainium.imranr.dev/) to get updates:

<a href="https://apps.obtainium.imranr.dev/redirect.html?r=obtainium://add/https://github.com/arandomhooman/pellet80"><img src="https://raw.githubusercontent.com/ImranR98/Obtainium/main/assets/graphics/badge_obtainium.png" alt="Get it on Obtainium" height="54" /></a>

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

- `src/board/`: the Pac-Man board, plus ROM matching and the sound stream both boards share.
- `src/mappy/`: the Super Pac-Man board.
- `src/z80/`, `src/m6809/`: the CPU interpreters.
- `src/machine.ts`, `src/games.ts`: the interface both boards implement, and which board runs each game.
- `src/app/`, `src/*.ts`: the app around the cabinet.
- `test/`: unit tests (`npm test`, no ROMs needed), MAME comparisons (`lockstep/`, `refcheck/`) and a headless Chrome walk of the app (`e2e/`).
- `android/`: the WebView shell.

## Accuracy

Both boards were checked against MAME 0.289 running the same ROMs.

The Super Pac-Man board:

- RAM, sound registers, I/O chips and both CPUs' cycle counts match on every frame of 20 recorded scenarios (152,000 frames).
- The picture matches MAME's screenshots pixel for pixel on about 6,500 frames.
- The sound follows MAME's waveforms, at 46 to 53 dB signal-to-error against a model of MAME's sound chip.

The Pac-Man board:

- RAM, sound registers, CPU registers and the cycle count match on every frame of 22 recorded game scenarios (183,460 frames).
- The picture matches MAME's screenshots pixel for pixel on 21,230 frames.
- The sound follows MAME's waveforms, at 42 to 46 dB signal-to-error against a model of MAME's sound chip. The board times each sound register write as MAME does, and in the 12 sound recordings every write takes effect on MAME's sample.
- Two differences remain. After a watchdog reset, which follows a crash of the game program, the board runs a few cycles later than MAME. Two undocumented flag bits of the SCF and CCF instructions follow an older rule. Neither shows in any recording of normal play.

The reference is MAME, not a real arcade board. The full method is in [test/lockstep/README.md](test/lockstep/README.md#everything-that-was-checked).

## License

MIT. Press Start 2P font is [OFL-1.1](assets/fonts/OFL.txt). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Bandai Namco Entertainment Inc. The app includes no copyrighted ROMs, art, or audio.
