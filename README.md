# Pellet80

Small (~80 KB) offline Android arcade emulator for Midway's 1980-1982 Pac-Man hardware:

- Pac-Man (`pacman.zip`)
- Ms. Pac-Man (`mspacman.zip`)
- Pac-Man Plus (`pacplus.zip`)

No bundled ROMs, no native dependencies, no `INTERNET` permission.

<p align="center">
  <img src="assets/screenshots/01-picker-help.png" alt="Game picker with ROM import help" width="210" />
  <img src="assets/screenshots/02-settings.png" alt="Settings" width="210" />
  <img src="assets/screenshots/03-level1-phone.png" alt="Level 1 on a phone" width="210" />
</p>

<p align="center">
  <img src="assets/screenshots/04-level1-tablet.png" alt="Level 1 on a tablet in landscape" width="640" />
</p>

## Features

- Original Z80 arcade hardware, 3-voice WSG audio (AudioWorklet), DIP switches, and persistent high scores (with in-settings reset)
- Per-game speedup mod (`pacfast.6f`)
- Auto-save and instant resume
- Swipe controls, sliding D-pad (`CENTER` / `LEFT` / `RIGHT` / `HIDDEN`), Bluetooth/USB gamepads, and landscape layout for tablets/handhelds
- Optional CRT scanlines, and haptics at three strengths

## Controls

- **Touch:** Swipe anywhere to steer, or tap/slide across the on-screen D-pad (`SETTINGS -> PAD`).
- **Gamepad (Bluetooth / USB):**
  - **D-Pad / Left Stick:** Steer
  - **Select / X:** Insert Coin
  - **Start:** 1P Start / Pause & Resume (also skips boot self-test)
  - **Y:** 2P Start
  - **A:** Continue saved game / 1P Start / Resume
  - **B:** Back / Pause

## ROMs

Bring your own MAME / FBNeo arcade ROM zips (`pacman.zip`, `mspacman.zip`, `pacplus.zip`). Split sets may also need `puckman.zip`. Do not unzip them. Imported chips are verified by CRC32 and stored locally in IndexedDB.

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

- `src/board/`: the emulated hardware. The bus and memory map (`board.ts`), the cabinet's switches and the status read from RAM (`machine.ts`), ROM matching and decoding (`romset.ts`, `zip.ts`, `romstore.ts`), tile and sprite drawing (`gfx.ts`, `render.ts`) and the WSG synthesizer (`worklet-core.ts`).
- `src/z80/`: the Z80 interpreter.
- `src/app/`: the app around the cabinet. Shared state, layout, the bar, pause / QUIT / CONT, saved games and high scores, the SETTINGS and ROM screens, input wiring and the frame loop. `src/main.ts` starts it.
- `src/*.ts`: rules and helpers: the bar and Back (`ui.ts`), settings (`settings.ts`), high scores (`highscore.ts`, `score.ts`), haptics (`haptics.ts`) and input (`input.ts`), plus the audio driver (`stream-audio.ts`, `wsg-worklet.ts`). `test/` covers `ui.ts`, `settings.ts`, `highscore.ts`, `haptics.ts`, the gamepad part of `input.ts` and the audio driver.
- `android/`: the WebView shell (`MainActivity.java`).

## License

MIT. Press Start 2P font is [OFL-1.1](assets/fonts/OFL.txt). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Bandai Namco Entertainment Inc. The app includes no copyrighted ROMs, art, or audio.
