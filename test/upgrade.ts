// An install of an older build, upgraded to this one: what it keeps in localStorage must load. The storage is
// test/fixtures/upgrade-23b88eb.json, written by 23b88eb's own code (test/fixtures/make-upgrade-fixture.ts says how to
// write it again). Settings: every value 23b88eb offered still loads as itself, or as MIGRATE says; each stored object
// gets back every value it holds, and its missing settings take their defaults. Saved games: each is offered at its
// level, and continued here it runs the next frames exactly as 23b88eb ran them. High scores: all five stay. Nothing
// is rewritten on the way. Run via `npm test`.
//
// A setting whose stored values change meaning: give MIGRATE a function from the old value to the new one. Another
// stored object to try: add it to SETTINGS_CASES (and, if 23b88eb's code must write it, to the fixture's generator).
import type { GameKind } from '../src/machine.ts';
import type { MappyKind, MappyVersion } from '../src/mappy/romset.ts';
import { DEFAULT_SETTINGS, loadSettings, parseSettings, type Settings } from '../src/settings.ts';
import { romlessPack } from './fixtures/romless.ts';

interface Fs { readFileSync(p: string, enc: string): string }
interface Hash { update(s: string): Hash; digest(enc: 'hex'): string }
declare const process: { exit(c: number): void; getBuiltinModule(id: string): unknown };
const fs = process.getBuiltinModule('node:fs') as Fs;
const { createHash } = process.getBuiltinModule('node:crypto') as { createHash(alg: string): Hash };
const { fileURLToPath } = process.getBuiltinModule('node:url') as { fileURLToPath(u: URL): string };

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };

interface Fixture {
  from: string;
  /** Every value of each setting, as the old build offered them. */
  options: Record<string, unknown[]>;
  /** pellet80.settings as the old build stored it: its defaults (PAD never chosen), every setting off its default,
   *  and objects holding each COINAGE value. */
  settings: { defaults: string; full: string; coinage: string[] };
  /** The install's whole localStorage: the `full` settings, three saved games, five high scores. */
  storage: Record<string, string>;
  games: {
    name: string; kind: MappyKind; version: MappyVersion; rom: number; level: number; key: string;
    /** The frames the old build ran after restoring the save, and a hash of its machine's snapshot then. */
    frames: number; sha256: string;
  }[];
  high: Record<GameKind, number>;
}
const fx = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/upgrade-23b88eb.json', import.meta.url)), 'utf8')) as Fixture;
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

const ls = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => { ls.set(k, String(v)); },
    removeItem: (k: string) => { ls.delete(k); },
  },
});

// ---- settings
/** What this build makes of an old stored value that it no longer offers as such, by setting. CRT SCANLINES was a
 *  boolean: ON is SCREEN EFFECT SCANLINES (its lines now run down the picture), OFF is OFF, and anything else OFF. */
const MIGRATE: Partial<Record<keyof Settings, (old: unknown) => unknown>> = {
  crt: (old) => (old === true ? 'scanlines' : 'off'),
};
const loaded = (k: keyof Settings, old: unknown) => (MIGRATE[k] ? MIGRATE[k]!(old) : old);
const keys = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

for (const [k, values] of Object.entries(fx.options)) {
  if (!keys.includes(k as keyof Settings)) { check(false, `${fx.from}'s setting ${k} is gone`); continue; }
  const lost = values.filter((v) => parseSettings({ [k]: v })[k as keyof Settings] !== loaded(k as keyof Settings, v));
  check(!lost.length, `${fx.from}'s ${k} values load as before: ${lost.length ? `not ${JSON.stringify(lost)}` : 'all'}`);
}

const without = (json: string, drop: (k: string) => boolean) =>
  JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(json) as object).filter(([k]) => !drop(k))));
const withValue = (json: string, k: string, v: unknown) => JSON.stringify({ ...(JSON.parse(json) as object), [k]: v });
const SETTINGS_CASES: { name: string; stored: string }[] = [
  { name: `${fx.from}'s defaults, PAD never chosen`, stored: fx.settings.defaults },
  { name: `${fx.from}'s with every setting off its default`, stored: fx.settings.full },
  ...fx.settings.coinage.map((stored) => {
    const o = JSON.parse(stored) as Settings;
    return { name: `${fx.from}'s with COINAGE ${o.spCoinage} (Super Pac-Man) and ${o.ppCoinage} (Pac & Pal)`, stored };
  }),
  {
    name: 'one from before the Super Pac-Man board, every other setting off its default',
    stored: without(fx.settings.full, (k) => /^(sp|pp)[A-Z]/.test(k)),
  },
  ...['yes', 1, null, 'CRT'].map((v) => ({
    name: `${fx.from}'s with every setting off its default, CRT SCANLINES unreadable (${JSON.stringify(v)})`,
    stored: withValue(fx.settings.full, 'crt', v),
  })),
];
for (const c of SETTINGS_CASES) {
  ls.set('pellet80.settings', c.stored);
  const s = loadSettings();
  const old = JSON.parse(c.stored) as Record<string, unknown>;
  const wrong = keys.flatMap((k) => {
    // PAD never chosen: the screen's default (DEFAULT_SETTINGS.pad here, with no window)
    const want = k in old && !(k === 'pad' && old.padExplicit === false) ? loaded(k, old[k]) : DEFAULT_SETTINGS[k];
    return s[k] === want ? [] : [`${k} ${JSON.stringify(s[k])}, not ${JSON.stringify(want)}`];
  });
  check(!wrong.length, `settings: ${c.name}: ${wrong.join('; ') || 'as stored'}`);
}

// ---- the install's storage: saved games and high scores
ls.clear();
for (const [k, v] of Object.entries(fx.storage)) ls.set(k, v);
// the app's modules read the stored settings when they load: after the storage above
const { session, settings } = await import('../src/app/state.ts');
const saves = await import('../src/app/saves.ts');
const { MappyMachine } = await import('../src/mappy/machine.ts');
check(sha(settings) === sha(loadSettings()) && settings.resume && settings.saveHigh, 'the app loads the install\'s settings');
check(JSON.parse(fx.storage['pellet80.settings']).crt === true && settings.crt === 'scanlines',
  `the install had CRT SCANLINES ON: it comes up as SCREEN EFFECT SCANLINES (${settings.crt})`);

for (const g of fx.games) {
  const m = new MappyMachine(settings, romlessPack(g.kind, g.rom, g.version));
  m.powerOn(false);
  session.machine = m;
  saves.forgetSavedGame();
  const save = saves.savedGame();
  check(save?.level === g.level, `${g.name}: CONT offers the saved game at level ${g.level} (${save?.level})`);
  if (!save) continue;
  let restored = true;
  try { m.restore(save.snap); } catch { restored = false; }
  check(restored && m.booted && m.playing && m.level === g.level, `${g.name}: the saved game restores, in play`);
  for (let k = 0; k < g.frames; k++) m.frame();
  check(sha(m.snapshot()) === g.sha256, `${g.name}: ${g.frames} frames on, the same machine as ${fx.from}'s`);
}
session.machine = null;

for (const [kind, high] of Object.entries(fx.high) as [GameKind, number][]) {
  check(saves.storedHigh(kind) === high, `${kind}: the high score ${high} stays (${saves.storedHigh(kind)})`);
}
const changed = [...new Set([...ls.keys(), ...Object.keys(fx.storage)])].filter((k) => ls.get(k) !== fx.storage[k]);
check(!changed.length, `loading rewrote nothing (${changed.join() || 'none'})`);

console.log(fails ? `${fails} failures` : 'UPGRADE OK');
process.exit(fails ? 1 : 0);
