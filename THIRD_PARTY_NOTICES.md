# Third-Party Notices

## Press Start 2P Font
Copyright 2012 The Press Start 2P Project Authors (cody@zone38.net), with Reserved Font Name "Press Start 2P".
Licensed under the SIL Open Font License, Version 1.1 (`assets/fonts/OFL.txt`).

## MAME Hardware Documentation & Reference Tables
Jr. Pac-Man hardware and PAL address masks follow MAME 0.289's `src/mame/pacman/jrpacman.cpp` (Nicola Salmoria, decryption table by David Caldwell) and `pacman_v.cpp`. The BSD-3-Clause terms below apply.

Ms. Pac-Man auxiliary-board decryption/patch tables, Pac-Man Plus decryption tables (`src/board/romset.ts`, derived from `pacman.cpp` by Nicola Salmoria and Stephane Humbert), and Z80 opcode timing reference tables (`src/z80/z80.mjs`, derived from `z80.cpp` by Juergen Buchmueller) are adapted from MAME documentation and source code (BSD-3-Clause):

Copyright (c) MAMEdev and contributors (Nicola Salmoria, Stephane Humbert, Juergen Buchmueller).
Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## MAME Source Code: the Super Pac-Man Board
The Super Pac-Man board (`src/m6809/`, `src/mappy/`) and the tools that check it against MAME (`test/lockstep/`, `test/refcheck/`) follow the behaviour of MAME 0.289 (tag `mame0289`), read from the source files below. The code is written for this project; no MAME code is copied. Each file is licensed BSD-3-Clause, with the license text above, and names these copyright holders in its header:

- 6809 CPU (`src/devices/cpu/m6809/`): `m6809.cpp`, `m6809.h`, `m6809inl.h`, `m6809.lst`, `base6x09.lst` (Nathan Woods); `m6809make.py` (Olivier Galibert); `6x09dasm.cpp` (Nathan Woods,Sean Riddle,Tim Lindner).
- Super Pac-Man / Pac & Pal driver (`src/mame/namco/`): `mappy.cpp`, `mappy.h`, `mappy_v.cpp`, `namcoio.cpp`, `namcoio.h` (Nicola Salmoria).
- Board logic (`src/devices/machine/`): `74259.cpp`, `74259.h`, `74157.cpp`, `74157.h` (AJR); `watchdog.cpp`, `watchdog.h` (Aaron Giles).
- Namco 15XX sound (`src/devices/sound/`): `namco.cpp`, `namco.h` (Nicola Salmoria,Aaron Giles).
- Video resistor networks (`src/emu/video/`): `resnet.cpp`, `resnet.h` (Couriersud).
- Emulator core (`src/emu/`): `schedule.cpp`, `diexec.cpp`, `screen.cpp`, `machine.cpp`, `attotime.h`, `ioport.cpp`, `dipalette.cpp`, `emupal.cpp`, `tilemap.cpp`, `video.cpp` (Aaron Giles); `drawgfx.cpp` (Nicola Salmoria, Aaron Giles); `sound.cpp`, `sound.h` (O. Galibert, Aaron Giles); `resampler.cpp`, `resampler.h` (Olivier Galibert).
- Debugger and Lua engine, for recording the reference data: `src/emu/debug/debugcmd.cpp`, `debugcpu.cpp` (Aaron Giles); `debugcon.cpp` (Aaron Giles, Vas Crabb); `src/frontend/mame/luaengine.cpp` (Miodrag Milanovic,Luca Bruno); `luaengine_render.cpp` (Vas Crabb).
