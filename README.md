# Pellet80

Pellet80 is an offline emulator for Android phones, tablets and TVs. It runs six Namco and Midway arcade games from 1980–1983. Bring your own arcade ROM ZIPs. No ads, no analytics, no `INTERNET` permission.

[Install](#install) · [First game](#first-game) · [ROMs](#roms) · [Controls](#controls) · [Saves and backups](#saves-and-backups) · [Reference](#reference)

<p align="center">
  <img src="assets/screenshots/01-picker-help.png" alt="Six-game picker with CONT buttons for saved Pac-Man and Jr. Pac-Man games" width="197" />
  <img src="assets/screenshots/02-settings.png" alt="Super Pac-Man settings for version, lives, difficulty and saving" width="208" />
  <img src="assets/screenshots/03-level1-phone.png" alt="Level 1 with touch controls in portrait" width="203" />
</p>

## Install

Download the signed APK from [GitHub Releases](https://github.com/arandomhooman/pellet80/releases/latest) or use [Obtainium](https://obtainium.imranr.dev/). Pellet80 requires Android 7.0 or later and an up-to-date Android System WebView. It also runs on [Android TV](#android-tv).

**Upgrading from v1.1.0?** Install [v1.2.0](https://github.com/arandomhooman/pellet80/releases/tag/v1.2.0) or later over your existing app to keep your ROMs, settings and saves. To add Jr. Pac-Man, import your own `jrpacman.zip`.

<a href="https://apps.obtainium.imranr.dev/redirect.html?r=obtainium://add/https://github.com/arandomhooman/pellet80"><img src="https://raw.githubusercontent.com/ImranR98/Obtainium/main/assets/graphics/badge_obtainium.png" alt="Get it on Obtainium" height="54" /></a>

<details>
<summary>Release signing certificate (SHA-256)</summary>

```text
51:D0:BD:F5:4C:99:57:13:DA:34:1B:BF:D8:7E:E0:93:DF:02:6F:50:D6:34:87:4F:3E:0D:79:38:C2:7E:B5:46
```

</details>

## First game

1. Tap **IMPORT ROM (.ZIP)** and select one or more arcade ZIPs.
2. Pick a game marked **READY**. Tap the picture to skip the startup test, or turn on **SET → SKIP STARTUP TEST** for future launches.
3. At the default settings, tap **COIN** once per player, then **1P** or **2P**. Two players take turns on the same device.
4. Swipe or slide a thumb across the D-pad to steer.

To switch games, tap **PAUSE**, press **QUIT** twice, then tap **GAME** on the title screen.

## ROMs

Use MAME or FBNeo **arcade** sets. Pellet80 checks each chip by size and CRC32 and stores it locally in IndexedDB. If your arcade set came in a `.7z` or `.rar` archive, extract the chip files and put them in a ZIP using Deflate or Store. Renaming the archive won’t convert it. If a ZIP contains game ZIPs, import the individual game ZIPs. Console ROMs are incompatible.

| Game | Arcade ZIP | Which set to use |
| --- | --- | --- |
| Pac-Man | `pacman.zip` | Midway. A split set may need the PROMs in `puckman.zip`. |
| Ms. Pac-Man | `mspacman.zip` | A split set also needs `pacman.zip` and may need `puckman.zip`. |
| Pac-Man Plus | `pacplus.zip` | If `82s126.1m` is missing, import the sound PROM from `pacman.zip` or `puckman.zip`. |
| Super Pac-Man | `superpac.zip` or `superpacm.zip` | Namco or Midway. A split Midway set needs the shared chips from `superpac.zip`. |
| Pac & Pal | `pacnpal.zip` | Use the parent set. `pacnpal2.zip` and `pacnchmp.zip` are unsupported. |
| Jr. Pac-Man | `jrpacman.zip` | Bally Midway, 11/9/83. The complete set includes the 7P sound PROM. |

If a game shows **INCOMPLETE** or **NEED**, open **ROMS** to see which chips are missing. Import the additional ZIP alongside the first. You can remove a game there too. **REMOVE MIDWAY** keeps Super Pac-Man’s Namco version and the chips they share.

## Controls

| Action | Touch | Bluetooth or USB gamepad | Keyboard |
| --- | --- | --- | --- |
| Steer | Swipe or slide on the D-pad | D-pad or left stick | Arrows or WASD |
| Insert a coin | COIN | Select or X | 5 |
| Start one or two players | 1P or 2P | Start or Y | 1 or 2 |
| Continue a save from the title screen | CONT | A | C |
| Super Pac-Man speed / Pac & Pal fire | SPEED or FIRE | A | X or Enter |
| Pause or resume | PAUSE or RESUME | Start | P |
| Choose a menu item | Tap it | D-pad or stick, then A | Arrows, then Enter |
| Go back | Android Back | B | Esc |

On the title screen, **A** continues a saved game when **CONT** is available. Otherwise it starts 1P with credit. **R1** opens settings wherever **SET** appears. Press **L1** twice while paused to quit. On a keyboard, **M** toggles sound.

Losing focus or disconnecting the active controller pauses play. Release held controls before resuming. A fresh swipe or direction resumes play. A tap on the maze alone leaves the game paused.

### Android TV

Pellet80 appears among the TV’s games and works with the remote alone. The arrows steer and move through menus. **OK** picks a menu item and is the **SPEED** or **FIRE** button during play. **Back** pauses. A gamepad works too; on the title and pause screens, its **A** presses the highlighted button.

Android TV has no file picker of its own. Before you import ROMs, install a file manager such as [Material Files](https://github.com/zhanghai/MaterialFiles) and copy the ZIPs to the TV.

## Saves and backups

**RESUME LEVEL** and **SAVE HIGH SCORE** are independent and both start enabled.

### Continue a game

Tap **CONT · LVL … SAVED** on the picker to go straight to your saved frame, paused. Press **RESUME** when ready. Tapping the game name still opens the title screen, where **CONT** also works. Confirming a new game or reaching game over clears the previous save. In a two-player game, that is when both players are out.

Pellet80 saves during play and when you pause. If **QUIT** warns that the latest save failed, keep playing or retry before leaving. A continued game keeps its original cabinet settings. When it ends, the next game uses your selected settings. If you still have credits, use **SET → RESTART TO APPLY** to switch immediately and clear those credits.

Super Pac-Man keeps separate Namco and Midway saves. With both versions installed and at least one save, the picker shows both versions. They share high scores, personal bests and initials.

### Scores and initials

**YOUR BEST** tracks the highest score earned during play, even below the cabinet’s starting high score. A factory score of 30,000 can stay on the title screen while the picker shows your personal best of 12,000.

Super Pac-Man and Pac & Pal keep a **BEST-5** table. When you qualify, swipe left or right to change letters, or hold the D-pad to scroll. Confirm each of the three letters with **SPEED** or **FIRE** (gamepad **A**, keyboard **X**).

Turning **SAVE HIGH SCORE** off leaves stored records intact. To clear them, go to the title screen, open **SET** and press **RESET** twice beside **HIGH SCORE**. This clears the game’s personal best, high score and initials. The cabinet may still display its factory score.

### Move records to another device

1. Open **SET → BACKUP → EXPORT** and save the JSON file.
2. On the other device, import your ROM ZIPs and open a game’s title screen. Press **SET → BACKUP → IMPORT**, confirm and choose the JSON file. Import is unavailable during a paused game.

Import replaces settings and restarts the board. It keeps the higher personal best and high score for each game. A BEST-5 table transfers as a whole only if every rank matches or beats the corresponding local score. Ties take the imported initials.

**Backups exclude ROMs and games in progress.** Keep your original ZIPs. Clearing app data or uninstalling removes the local saves.

If storage is unavailable, retry the export or select the same ROM ZIP again once storage works. **SET → GITHUB** opens the project page in an external app.

## Reference

<details>
<summary><a name="features"></a><strong>Features</strong> · Cabinet settings, display and haptics</summary>

Open **SET** on the title screen to change cabinet switches such as lives, bonus lives and difficulty. Tap **?** beside a setting for help. Starred settings take effect when the board restarts. Use **RESTART TO APPLY** to apply them immediately.

- **Super Pac-Man** offers **VERSION** when both programs are installed. Choose **NAMCO** or **MIDWAY**, then restart or pick the game again. **QUIT** keeps the current program.
- **SPEEDUP** applies separately to Pac-Man, Ms. Pac-Man and Pac-Man Plus. **FAST** speeds up the player while ghosts and music keep their normal timing. Choose **ORIGINAL** for standard arcade speed.
- **PAD** places the D-pad in the center, on either side or out of sight. Swiping still works with the pad hidden. Adjust swipe sensitivity and choose from three haptic strengths or turn feedback off.
- **SCREEN EFFECT** offers sharp pixels, scanlines or a WebGL CRT effect. **SCALING** can fill the available space or use whole-number pixels. Tablets and handhelds support landscape play.
- **2P ORIENTATION** can rotate the screen 180° for player two on a tabletop device.

<p align="center">
  <img src="assets/screenshots/04-level1-tablet.png" alt="Landscape layout with controls on either side of the maze" width="640" />
</p>

</details>

<details>
<summary><a name="build"></a><strong>Build</strong> · Debug and release APKs</summary>

Use Node.js 22.18 or later, JDK 17 and Android SDK Platform 36. Set `ANDROID_HOME` to your SDK directory. To build an installable debug APK, run these commands from the repository root.

```sh
npm ci
npm run apk:debug
```

The APK is at `android/app/build/outputs/apk/debug/app-debug.apk`. Both `npm run apk:debug` and `npm run apk` run the ROM-free tests, build the web app, sync its assets and invoke the Gradle wrapper. For Android Studio, run `npm run build` and `npm run sync` before building after web source changes.

<details>
<summary>Build and sign a release APK</summary>

Run `npm run apk` to build into `android/app/build/outputs/apk/release/`. Without signing credentials, Gradle produces `app-release-unsigned.apk`. For a signed `app-release.apk`, put your keystore in `android/` and create the ignored file `android/keystore.properties`.

```properties
storeFile=release.keystore
storePassword=...
keyAlias=release
keyPassword=...
```

Keep the keystore and passwords private. Android requires the same signing key for in-place updates. A debug build uses a different key from the published APK.

</details>

</details>

<details>
<summary><a name="source-layout"></a><strong>Source layout</strong> · Emulators, app and Android shell</summary>

- [src/board/](src/board/) implements the Pac-Man board and Jr. Pac-Man’s scrolling variant, with a Z80 and three-voice WSG sound.
- [src/mappy/](src/mappy/) implements Super Pac-Man and Pac & Pal with two 6809 CPUs and eight-voice Namco 15XX sound.
- [src/z80/](src/z80/) and [src/m6809/](src/m6809/) contain the CPU interpreters.
- [src/roms/](src/roms/) reads ZIPs, matches chips to games and stores them.
- [src/machine.ts](src/machine.ts) defines the shared interface. [src/games.ts](src/games.ts) selects a machine for each game.
- [src/app/](src/app/) handles the picker, controls, settings and local storage. [android/](android/) contains the WebView shell, which uses only Android platform APIs.

</details>

<details>
<summary><a name="accuracy"></a><strong>Accuracy</strong> · Tests and MAME comparisons</summary>

Run `npm test` for the ROM-free suite. With your own Jr. Pac-Man arcade set, run `node test/lockstep/jrpacman.mjs path/to/jrpacman.zip` for a gameplay and save/restore check.

The reference measurements below used MAME 0.289 running the same programs. They measure agreement with that emulator. Physical cabinets were outside the comparison.

| Board | Recorded results |
| --- | --- |
| Pac-Man, Ms. Pac-Man and Pac-Man Plus | 22 game scenarios matched across 183,460 frames. All 21,230 reference images matched pixel for pixel. The watchdog reset and two undocumented Z80 flags have [known timing and flag differences](test/lockstep/README.md#the-pac-man-board). |
| Super Pac-Man and Pac & Pal | RAM, sound registers, I/O and CPU cycle counts matched across 152,000 frames in 20 scenarios. All 6,471 reference images matched. |
| Jr. Pac-Man | All 11 sampled images matched. Eight of 2,100 frame boundaries differed by one byte of RAM when a write fell near the sampling boundary. |

The AudioWorklet synthesizes sound from the boards’ register writes. Across 12 Pac-Man board recordings, register changes took effect on the same audio samples as in MAME. The measured signal-to-error ratios against the chip models were 42–46 dB for the Pac-Man board and 46–53 dB for the Super Pac-Man board.

See the [board checks](test/lockstep/README.md), [video comparisons](test/refcheck/README-video.md), [sound measurements](test/refcheck/README-sound.md) and [end-to-end tests](test/e2e/README.md) for methods and commands.

</details>

## License

Pellet80 uses the [MIT license](LICENSE). The Press Start 2P font uses [OFL 1.1](assets/fonts/OFL.txt). See [third-party notices](THIRD_PARTY_NOTICES.md) for acknowledgments.

This project is independent of Bandai Namco Entertainment Inc. The APK contains no arcade ROMs, game graphics or recorded game audio.
