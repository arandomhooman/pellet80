// Writes test/fixtures/upgrade-23b88eb.json: what an install of 23b88eb keeps in localStorage, written by 23b88eb's
// own code, for test/upgrade.ts to load with this build's. Run it on a copy of the 23b88eb source (only its src/ is
// used, so no npm install there):
//
//   git archive -o old.tar 23b88eb src && mkdir <dir> && tar -xf old.tar -C <dir>
//   node test/fixtures/make-upgrade-fixture.ts <dir> [out.json]
//
// It stores, through 23b88eb's saveSettings(): its defaults (PAD never chosen), every setting moved off its default,
// and seven objects that between them hold each of its seven COINAGE values on both Super Pac-Man board games. The
// install keeps the second. Also every value each setting offered. Through its saveGame() and saveHigh(): a game in
// progress for Super Pac-Man (Namco), Super Pac-Man (Midway) and Pac & Pal, and a high score for all five games. Each
// saved game is then restored by 23b88eb (CONT) and run 60 frames, and the file keeps a hash of the machine's snapshot
// there, which this build must reach from the same saved game.
//
// No ROM bytes and no real game's memory: the machines are test/fixtures/romless.ts's (a few hand-written
// instructions), with a game staged in RAM by hand. The CRCs of Super Pac-Man's two program images are the only
// figures from the real games, as the saved games' keys depend on them; they are in src/mappy/romset.ts already.
import { romlessPack } from './romless.ts';

interface Fs { writeFileSync(p: string, d: string): void }
interface Hash { update(s: string): Hash; digest(enc: 'hex'): string }
declare const process: { argv: string[]; exit(code: number): never; getBuiltinModule(id: string): unknown };
const fs = process.getBuiltinModule('node:fs') as Fs;
const { createHash } = process.getBuiltinModule('node:crypto') as { createHash(alg: string): Hash };
const { pathToFileURL, fileURLToPath } =
  process.getBuiltinModule('node:url') as { pathToFileURL(p: string): URL; fileURLToPath(u: URL): string };

const [base, outFile = fileURLToPath(new URL('./upgrade-23b88eb.json', import.meta.url))] = process.argv.slice(2);
if (!base) {
  console.error('usage: node test/fixtures/make-upgrade-fixture.ts <dir holding 23b88eb\'s src/> [out.json]');
  process.exit(2);
}
/** A module of the 23b88eb source. */
const old = async (p: string): Promise<any> => import(pathToFileURL(`${base}/src/${p}`).href);

const ls = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => { ls.set(k, String(v)); },
    removeItem: (k: string) => { ls.delete(k); },
  },
});

// ---- the settings, as 23b88eb stores them
const S = await old('settings.ts');
const KEY = 'pellet80.settings';
const stored = (s: object) => { S.saveSettings(s); return ls.get(KEY)!; };
const defaults = stored(S.DEFAULT_SETTINGS);   // before PAD is marked chosen: padExplicit false
S.markPadExplicit();
const full: Record<string, unknown> = {};
for (const [k, opts] of Object.entries(S.OPTIONS as Record<string, unknown[]>)) {
  const d = S.DEFAULT_SETTINGS[k];
  // the app options that make the install keep its games and scores stay ON
  full[k] = k === 'resume' || k === 'saveHigh' ? d : opts[(opts.indexOf(d) + 1) % opts.length];
}
const coins = S.OPTIONS.spCoinage as string[];
const coinage = coins.map((c, i) => stored({ ...S.DEFAULT_SETTINGS, spCoinage: c, ppCoinage: coins[coins.length - 1 - i] }));
const fullStored = stored(full);

// ---- the games in progress and the high scores, as 23b88eb saves them
const { session, settings } = await old('app/state.ts');   // loads the stored settings: the last ones, `full`
const saves = await old('app/saves.ts');
const { MappyMachine } = await old('mappy/machine.ts');
const { SUPERPAC_PROGRAM_CRC } = await old('mappy/romset.ts');
const FRAMES_ON = 60;
const GAMES = [
  { name: 'Super Pac-Man (Namco)', kind: 'superpac', version: 'namco', rom: SUPERPAC_PROGRAM_CRC.namco, level: 7 },
  { name: 'Super Pac-Man (Midway)', kind: 'superpac', version: 'midway', rom: SUPERPAC_PROGRAM_CRC.midway, level: 12 },
  { name: 'Pac & Pal', kind: 'pacnpal', version: 'namco', rom: 0x1234, level: 4 },
] as const;
const bcd = (n: number) => ((n / 10) | 0) * 16 + (n % 10);
const games = [];
for (const g of GAMES) {
  const m = new MappyMachine(settings, romlessPack(g.kind, g.rom, g.version));
  m.powerOn(false);
  const r: Uint8Array = m.board.ram;
  // the program's boot sign, then a game in the maze at the level (src/mappy/machine.ts's RAM map)
  if (g.kind === 'superpac') r[0x10e8] = 1;
  else { r[0x0839] = 0; r.set([0x00, 0x30, 0x00], 0x116d); }
  for (let k = 0; k < 3 && !m.booted; k++) m.frame();
  if (g.kind === 'superpac') {
    r[0x10c7] = 0; r[0x108b] = 1; r[0x1086] = 1; r.set([0xe8, 0x44], 0x1108); r.set([0xe8, 0x44], 0x1100);
    r[0x1003] = bcd(g.level); r[0x1007] = 2;
  } else {
    r[0x0839] = 0xff; r[0x1175] = 2; r[0x1041] = 0; r[0x1100] = 0x11; r[0x1168] = g.level;
  }
  for (let k = 0; k < 30; k++) m.frame();
  if (!m.booted || !m.playing || m.level !== g.level) throw new Error(`${g.name}: not in play at level ${g.level}`);
  session.machine = m;
  saves.forgetSavedGame();
  const keysBefore = new Set(ls.keys());
  saves.saveGame();
  const key = [...ls.keys()].find((k) => !keysBefore.has(k));
  if (!key) throw new Error(`${g.name}: 23b88eb saved nothing`);
  m.restore(JSON.parse(ls.get(key)!).snap);   // CONT on 23b88eb
  for (let k = 0; k < FRAMES_ON; k++) m.frame();
  games.push({ ...g, key, frames: FRAMES_ON, sha256: createHash('sha256').update(JSON.stringify(m.snapshot())).digest('hex') });
}
const HIGH = { pacman: 123450, mspac: 98760, pacplus: 45670, superpac: 87650, pacnpal: 54320 };
for (const [kind, high] of Object.entries(HIGH)) {
  session.machine = { kind, booted: true, high };
  saves.saveHigh();
}
session.machine = null;
ls.set(KEY, fullStored);

const fixture = {
  about: 'What an install of 23b88eb keeps in localStorage, written by its own code: see make-upgrade-fixture.ts. ' +
    'The saved games come from ROM-less machines (romless.ts) with a game staged in RAM by hand.',
  from: '23b88eb',
  options: S.OPTIONS,
  settings: { defaults, full: fullStored, coinage },
  storage: Object.fromEntries([...ls].sort(([a], [b]) => a.localeCompare(b))),
  games,
  high: HIGH,
};
fs.writeFileSync(outFile, JSON.stringify(fixture, null, 2) + '\n');
console.log(`wrote ${outFile}: ${ls.size} storage keys, ${games.length} saved games`);
