// BEST-5 high-score table validation, serialization and merge policy (src/highscore.ts), using synthetic fixtures only
// (zero ROM bytes). Run via `npm test`.
import {
  HIGH_TABLE_ENTRIES, SCORE_MAX, hasHighTable, highTablesEqual, mergeHighTable, parseHighTable, serializeHighTable,
  validateHighTable, type HighTable,
} from '../src/highscore.ts';
import type { GameKind } from '../src/machine.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };

const SYNTH: HighTable = [
  { score: 987650, stage: 12, name: 'A.B' },
  { score: 543210, stage: 5, name: 'C D' },
  { score: 30000, stage: 0, name: 'E.F' },
  { score: 30000, stage: 0, name: '   ' },
  { score: 0, stage: 99, name: '...' },
];

// ---- which games keep a BEST-5 table
{
  check(hasHighTable('superpac') && hasHighTable('pacnpal'), 'Super Pac-Man and Pac & Pal have BEST-5 tables');
  for (const kind of ['pacman', 'mspac', 'pacplus'] as GameKind[]) {
    check(!hasHighTable(kind) && validateHighTable(SYNTH, kind) === null, `${kind}: no BEST-5 table`);
  }
}

// ---- valid tables, normalization, round-trip serialization
for (const kind of ['superpac', 'pacnpal'] as const) {
  const v = validateHighTable(SYNTH, kind);
  check(v !== null && v.length === HIGH_TABLE_ENTRIES && highTablesEqual(v, SYNTH),
    `${kind}: synthetic valid table passes`);
  const json = serializeHighTable(SYNTH);
  check(highTablesEqual(parseHighTable(json, kind), SYNTH), `${kind}: serialize / parse round trip`);
  // max score (9,999,990), ties, -0 normalization, extra keys stripped
  const edges = [
    { score: SCORE_MAX[kind], stage: 99, name: 'Z.Z', extra: 1 },
    { score: SCORE_MAX[kind], stage: 0, name: 'A A' },
    { score: 10, stage: 1, name: 'M. ' },
    { score: -0, stage: -0, name: '   ' },
    { score: 0, stage: 0, name: 'AAA' },
  ];
  const nv = validateHighTable(edges, kind);
  check(nv !== null && !('extra' in nv[0]) && Object.is(nv[3].score, 0) && Object.is(nv[3].stage, 0),
    `${kind}: max score, ties, -0 and extra fields normalized`);
}

// ---- invalid tables rejected
{
  const withRow = (i: number, patch: Record<string, unknown>) =>
    SYNTH.map((e, k) => (k === i ? { ...e, ...patch } : { ...e }));
  const sparse = new Array(5);
  sparse[0] = SYNTH[0];
  const bad: [string, unknown][] = [
    ['null', null], ['object', {}], ['string', 'hi'],
    ['too short', SYNTH.slice(0, 4)], ['too long', [...SYNTH, SYNTH[4]]], ['sparse array', sparse],
    ['null row', [null, ...SYNTH.slice(1)]],
    ['negative score', withRow(4, { score: -10 })],
    ['score above SCORE_MAX', withRow(0, { score: SCORE_MAX.superpac + 10 })],
    ['score not multiple of 10', withRow(0, { score: 12345 })],
    ['float score', withRow(0, { score: 100.5 })],
    ['NaN score', withRow(0, { score: Number.NaN })],
    ['string score', withRow(0, { score: '50000' })],
    ['unsorted scores', [SYNTH[1], SYNTH[0], SYNTH[2], SYNTH[3], SYNTH[4]]],
    ['negative stage', withRow(0, { stage: -1 })],
    ['stage > 99', withRow(0, { stage: 100 })],
    ['float stage', withRow(0, { stage: 1.5 })],
    ['string stage', withRow(0, { stage: '1' })],
    ['short name', withRow(0, { name: 'AB' })],
    ['long name', withRow(0, { name: 'ABCD' })],
    ['lowercase name', withRow(0, { name: 'a.b' })],
    ['digit in name', withRow(0, { name: 'A1B' })],
    ['punctuation in name', withRow(0, { name: 'A!B' })],
    ['dash in name', withRow(0, { name: 'A-B' })],
    ['non-string name', withRow(0, { name: 123 })],
  ];
  for (const kind of ['superpac', 'pacnpal'] as const) {
    for (const [what, val] of bad) {
      check(validateHighTable(val, kind) === null, `${kind}: rejects ${what}`);
    }
    check(parseHighTable(null, kind) === null && parseHighTable('', kind) === null &&
      parseHighTable('{bad', kind) === null, `${kind}: parseHighTable rejects missing and malformed JSON`);
  }
}

// ---- mergeHighTable: never lowers any rank below the stored table
{
  const higher: HighTable = [
    { score: 1200000, stage: 15, name: 'X.Y' },
    ...SYNTH.slice(0, 4),
  ];
  const updatedName: HighTable = SYNTH.map((e, i) => (i === 0 ? { ...e, name: 'J.P' } : e));
  const weaker: HighTable = [
    { score: 50000, stage: 2, name: 'W.W' },
    { score: 30000, stage: 0, name: 'A.A' },
    { score: 30000, stage: 0, name: 'B.B' },
    { score: 30000, stage: 0, name: 'C.C' },
    { score: 30000, stage: 0, name: 'D.D' },
  ];
  check(highTablesEqual(mergeHighTable(null, SYNTH), SYNTH), 'no stored table: takes current');
  check(highTablesEqual(mergeHighTable(SYNTH, higher), higher), 'new higher entry: takes current');
  check(highTablesEqual(mergeHighTable(SYNTH, updatedName), updatedName), 'equal scores with updated initials: takes current');
  check(highTablesEqual(mergeHighTable(SYNTH, weaker), SYNTH), 'lower rank score: keeps stored table');
}

console.log(fails ? `${fails} failures` : 'HIGHSCORE OK');
process.exit(fails ? 1 : 0);
