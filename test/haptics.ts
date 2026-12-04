// HAPTICS on a made-up RAM: the Pac-Man board's game events (src/board/events.ts) and the buzz picked for them
// (src/haptics.ts). Each event buzzes once, only in the maze, and the strongest wins. Then the HAPTICS levels. Run
// via `npm test`.
import { PacEvents } from '../src/board/events.ts';
import { atLevel, BUZZ, buzzFor, STRONGEST_FIRST, type VibrationPattern } from '../src/haptics.ts';
import type { GameEvent } from '../src/machine.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
const same = (got: VibrationPattern | null, want: number | readonly number[] | null) =>
  JSON.stringify(got) === JSON.stringify(want);

const DYING = 0x4da5, FRIGHTENED = 0x4da6, FRIGHT_LEFT = 0x4dcb, REQ1 = 0x4e9c, REQ3 = 0x4ebc;
const ram = () => new Uint8Array(0x5000);

/** The board's events and the buzz for them, as a machine and the frame loop (src/app/frame.ts) use them
 *  together. reset() stands for a board powered on, which has seen nothing yet. */
class Haptics {
  private events = new PacEvents();
  reset() { this.events = new PacEvents(); }
  sync(mem: Uint8Array) { this.events.sync(mem); }
  update(mem: Uint8Array, inMaze: boolean) { return buzzFor(this.events.update(mem, inMaze)); }
}

// ---- each event, on its rising edge only
{
  const h = new Haptics(), mem = ram();
  check(h.update(mem, true) === null, 'nothing happening -> no buzz');

  mem[DYING] = 1;
  check(same(h.update(mem, true), BUZZ.death), 'caught by a ghost -> the death buzz');
  check(h.update(mem, true) === null, 'still dying -> no second buzz');
  mem[DYING] = 0;
  check(h.update(mem, true) === null, 'death flag cleared -> no buzz');

  mem[REQ1] = 0x01;
  check(same(h.update(mem, true), BUZZ.extraLife), 'extra-life chime requested -> its buzz');
  check(h.update(mem, true) === null, 'request still set -> no second buzz');
  mem[REQ1] = 0x03;
  check(h.update(mem, true) === null, 'another voice-1 effect -> no buzz');
  mem[REQ1] = 0;

  mem[REQ3] = 0x08;
  check(same(h.update(mem, true), BUZZ.ghostEaten), 'ghost eaten -> its buzz');
  mem[REQ3] = 0x0c;
  check(same(h.update(mem, true), BUZZ.fruitEaten), 'fruit eaten while the ghost bit is still set -> the fruit buzz');
  mem[REQ3] = 0x01;
  check(h.update(mem, true) === null, 'another voice-3 effect -> no buzz');
}

// ---- power pellets: the first one, and another while it is still in effect
{
  const h = new Haptics(), mem = ram();
  mem[FRIGHTENED] = 1;
  mem[FRIGHT_LEFT] = 0x68;
  mem[FRIGHT_LEFT + 1] = 0x01;   // 0x0168
  check(same(h.update(mem, true), BUZZ.powerPellet), 'power pellet eaten -> its buzz');
  mem[FRIGHT_LEFT] = 0x67;
  check(h.update(mem, true) === null, 'its time running down -> no buzz');
  mem[FRIGHT_LEFT] = 0xff;
  mem[FRIGHT_LEFT + 1] = 0x00;   // 0x00FF: the low byte rose but the 16-bit time fell
  check(h.update(mem, true) === null, 'the time left is read as 16 bits');
  mem[FRIGHT_LEFT] = 0x68;
  mem[FRIGHT_LEFT + 1] = 0x01;
  check(same(h.update(mem, true), BUZZ.powerPellet), 'a second pellet while the first lasts -> another buzz');
  mem[FRIGHTENED] = 0;
  mem[FRIGHT_LEFT] = 0;
  mem[FRIGHT_LEFT + 1] = 0;
  check(h.update(mem, true) === null, 'the effect ends -> no buzz');
}

// ---- several in one frame: death, extra life, power pellet, ghost, fruit
{
  const all = () => {
    const mem = ram();
    mem[DYING] = 1;
    mem[REQ1] = 0x01;
    mem[FRIGHTENED] = 1;
    mem[FRIGHT_LEFT] = 10;
    mem[REQ3] = 0x0c;
    return mem;
  };
  const order: [string, number, number | readonly number[]][] = [
    ['death', DYING, BUZZ.death],
    ['extra life', REQ1, BUZZ.extraLife],
    ['power pellet', FRIGHTENED, BUZZ.powerPellet],
    ['ghost eaten', REQ3, BUZZ.ghostEaten],
  ];
  const mem = all();
  for (const [name, addr, buzz] of order) {
    check(same(new Haptics().update(mem, true), buzz), `${name} wins over everything after it`);
    mem[addr] = addr === REQ3 ? 0x04 : 0;
  }
  check(same(new Haptics().update(mem, true), BUZZ.fruitEaten), 'fruit eaten comes last');
}

// ---- outside the maze nothing buzzes, but what happened there is not news later
{
  const h = new Haptics(), mem = ram();
  mem[DYING] = 1;
  mem[REQ1] = 0x01;
  mem[REQ3] = 0x0c;
  mem[FRIGHTENED] = 1;
  mem[FRIGHT_LEFT] = 50;
  check(h.update(mem, false) === null, 'outside the maze -> no buzz');
  check(h.update(mem, true) === null, 'back in the maze with the same RAM -> still no buzz');
}

// ---- reset (a board powered on) and sync (a saved game put back)
{
  const mem = ram();
  mem[DYING] = 1;
  mem[REQ3] = 0x08;
  const h = new Haptics();
  h.sync(mem);
  check(h.update(mem, true) === null, 'sync takes the saved RAM as already seen');
  h.reset();
  check(same(h.update(mem, true), BUZZ.death), 'reset forgets it: the same RAM is news again');

  const blue = ram();
  blue[FRIGHTENED] = 1;
  blue[FRIGHT_LEFT] = 0x20;
  blue[FRIGHT_LEFT + 1] = 0x01;
  h.sync(blue);
  check(h.update(blue, true) === null, 'sync also takes the time left');
  blue[REQ1] = 0x01;
  check(same(h.update(blue, true), BUZZ.extraLife), 'new events after a sync still buzz');
}

// ---- the events themselves: every one of a frame is reported, and a frame with none gives an empty list
{
  const e = new PacEvents(), mem = ram();
  check(e.update(mem, true).length === 0, 'nothing happening -> no events');
  mem[DYING] = 1;
  mem[REQ1] = 0x01;
  mem[FRIGHTENED] = 1;
  mem[REQ3] = 0x0c;
  check(e.update(mem, true).join() === 'death,extraLife,powerPellet,ghostEaten,fruitEaten',
    'all five in one frame are all reported');
  check(e.update(mem, true).length === 0, 'and none of them again on the next frame');
}

// ---- the buzz for a frame's events: each event's own, the strongest of several, nothing for none
{
  const events = Object.keys(BUZZ) as GameEvent[];
  check(STRONGEST_FIRST.length === events.length && events.every((ev) => STRONGEST_FIRST.includes(ev)),
    'every event has its place in the order');
  for (const ev of events) check(same(buzzFor([ev]), BUZZ[ev]), `${ev} alone -> its buzz`);
  check(buzzFor([]) === null, 'no events -> no buzz');
  check(same(buzzFor(['fruitEaten', 'ghostEaten']), BUZZ.ghostEaten), 'the order given does not matter');
  const pellet = buzzFor(['powerPellet']);
  check(Array.isArray(pellet) && pellet !== (BUZZ.powerPellet as unknown), 'a pattern comes as a copy');
}

// ---- HAPTICS levels: the strength sent, and STRONG's longer buzzes (the pauses keep their length)
{
  const show = (b: ReturnType<typeof atLevel>) => JSON.stringify(b);
  check(atLevel(BUZZ.death, 'off') === null && atLevel([18, 22, 34], 'off') === null, 'OFF -> no buzz');
  check(show(atLevel(BUZZ.death, 'light')) === '{"pattern":250,"strength":102}', 'LIGHT: same length, strength 102');
  check(show(atLevel([18, 22, 34], 'normal')) === '{"pattern":[18,22,34],"strength":-1}',
    'NORMAL: same length, the phone\'s own strength');
  check(show(atLevel([18, 22, 34], 'strong')) === '{"pattern":[27,22,51],"strength":255}',
    'STRONG: buzzes 1.5 times as long, pauses unchanged, full strength');
  check(show(atLevel(BUZZ.ghostEaten, 'strong')) === '{"pattern":45,"strength":255}', 'STRONG single buzz');
  const pellet: VibrationPattern = [...BUZZ.powerPellet];
  atLevel(pellet, 'strong');
  check(same(pellet, BUZZ.powerPellet), 'the pattern given is not changed');
}

if (fails) { console.error(`haptics: ${fails} failure(s)`); process.exit(1); }
console.log('HAPTICS OK');
