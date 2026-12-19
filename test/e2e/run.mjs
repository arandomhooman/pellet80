// Run the walk (walk.mjs) on two builds and compare them checkpoint by checkpoint.
//
//   node test/e2e/run.mjs --roms <dir> --a <dist> --b <dist> [--fake-audio] [--sections roms,pacman,...]
//                         [--out <dir>] [--selfcheck] [--compare-all]
//
// The ROM folder (also PELLET80_ROMS) holds pacman.zip, mspacman.zip, pacplus.zip and, for the wrong-file test,
// Ms._Pac-Man.zip; the sections of the Super Pac-Man board's games also need superpac.zip, superpacm.zip and
// pacnpal.zip. Partial sets are made from them in a temp folder and deleted afterwards. Traces, screenshots and
// report.md go to --out (default: a new temp folder); they show ROM graphics, so keep them out of the repo.
//
// The sections of walk-mappy.mjs (HEAD_ONLY) check what build B adds, so build A may lack it: they run twice on
// build B, and the two runs must match exactly (the same inputs on the same frames give the same checkpoints). The
// other sections run once on each build, and the two builds are compared.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchChrome, serve, Page, VIEWPORTS } from './lib.mjs';
import { SECTIONS as PAC_SECTIONS, LAYOUTS, layout } from './walk.mjs';
import { MAPPY_SECTIONS, NEW_LAYOUTS, newLayout } from './walk-mappy.mjs';
import { PICTURE_SECTIONS } from './walk-picture.mjs';
import { readZip, writeZip } from './zipkit.mjs';

// ---------------------------------------------------------------- arguments
const args = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const flag = (name) => args.includes(`--${name}`);
const romDir = opt('roms', process.env.PELLET80_ROMS);
const distA = opt('a'), distB = opt('b');
const fakeAudio = flag('fake-audio');
const selfcheck = flag('selfcheck');
const nameA = opt('a-name', distA ? path.basename(path.resolve(distA)) : 'A');
const nameB = opt('b-name', distB ? path.basename(path.resolve(distB)) : 'B');
const SECTIONS = { ...PAC_SECTIONS, ...MAPPY_SECTIONS, ...PICTURE_SECTIONS };
// --compare-all: compare the walk-mappy sections between A and B too, for a baseline that already has them. The
// picture sections stay B only.
const compareAll = flag('compare-all');
const HEAD_ONLY = new Set([
  ...(compareAll ? [] : [...Object.keys(MAPPY_SECTIONS), 'newLayout']), ...Object.keys(PICTURE_SECTIONS),
]);
const ALL = [...Object.keys(PAC_SECTIONS), 'layout', ...Object.keys(MAPPY_SECTIONS), 'newLayout', ...Object.keys(PICTURE_SECTIONS)];
const sections = (opt('sections') || ALL.join(',')).split(',').filter(Boolean);
if (!romDir || !distB || (!distA && !selfcheck)) {
  console.error('usage: node test/e2e/run.mjs --roms <dir> --a <distA> --b <distB> [--fake-audio] [--sections a,b] [--out dir] [--selfcheck]');
  process.exit(2);
}
const out = path.resolve(opt('out') || mkdtempSync(path.join(tmpdir(), 'pellet80-e2e-')));
mkdirSync(path.join(out, 'traces'), { recursive: true });
mkdirSync(path.join(out, 'shots'), { recursive: true });

// ---------------------------------------------------------------- ROM files, and partial sets made from them
const romTmp = mkdtempSync(path.join(tmpdir(), 'pellet80-e2e-roms-'));
function prepareRoms(needNew) {
  const src = (n) => path.resolve(romDir, n);   // Chrome opens a file chooser's files by absolute path only
  for (const n of ['pacman.zip', 'mspacman.zip', 'pacplus.zip', 'Ms._Pac-Man.zip', ...(needNew ? NEW_ZIPS : [])]) {
    if (!existsSync(src(n))) throw new Error(`missing ${src(n)}`);
  }
  const subset = (from, keep, name) => {
    const entries = readZip(readFileSync(src(from))).filter((e) => keep(e.name));
    const file = path.join(romTmp, name);
    writeFileSync(file, writeZip(entries));
    return file;
  };
  /** A Midway Super Pac-Man zip that holds the chips it shares with the Namco set too, as a non-merged set does. */
  const midwayWhole = () => {
    const shared = ['spc-3.1k', 'spv-2.3f', 'superpac.4c', 'superpac.4e', 'superpac.3l', 'superpac.3m'];
    const entries = [...readZip(readFileSync(src('superpacm.zip'))), ...readZip(readFileSync(src('superpac.zip')))
      .filter((e) => shared.includes(e.name))];
    const file = path.join(romTmp, 'superpacm-whole.zip');
    writeFileSync(file, writeZip(entries));
    return file;
  };
  const huge = path.join(romTmp, 'huge.zip');
  writeFileSync(huge, Buffer.alloc(33 * 1024 * 1024));
  return {
    pacman: src('pacman.zip'), mspacman: src('mspacman.zip'), pacplus: src('pacplus.zip'), wrong: src('Ms._Pac-Man.zip'),
    plusNoProm: subset('pacplus.zip', (n) => n !== '82s126.1m', 'pacplus-no-1m.zip'),
    pacNoProms: subset('pacman.zip', (n) => !n.startsWith('82s'), 'pacman-no-proms.zip'),
    msOwn: subset('mspacman.zip', (n) => ['u5', 'u6', 'u7', '5e', '5f'].includes(n), 'mspacman-own.zip'),
    pacOne: subset('pacman.zip', (n) => n === 'pacman.6e', 'pacman-6e-only.zip'),
    huge,
    superpac: src('superpac.zip'), superpacm: src('superpacm.zip'), pacnpal: src('pacnpal.zip'),
    ...(needNew ? { superpacmWhole: midwayWhole() } : {}),
  };
}
const NEW_ZIPS = ['superpac.zip', 'superpacm.zip', 'pacnpal.zip'];

// ---------------------------------------------------------------- running a section on one build
async function runSection(chrome, url, tag, section, { perturb = false } = {}) {
  const trace = { tag, section, checks: [], expects: [], ramHashes: [], error: null };
  const lay = /^(layout|newLayout):(.+)$/.exec(section);
  const vpName = lay ? lay[2] : 'phone';
  const p = await Page.open(chrome, url, { viewport: VIEWPORTS[vpName], fakeAudio });
  const ctx = {
    roms, tag, section, perturb, shots: path.join(out, 'shots'),
    record: (label, o) => trace.checks.push({ label, o }),
    expect: (ok, msg) => trace.expects.push({ ok, msg, at: trace.checks.length ? trace.checks[trace.checks.length - 1].label : '' }),
  };
  try {
    if (lay?.[1] === 'layout') await layout(p, ctx, vpName, VIEWPORTS);
    else if (lay) await newLayout(p, ctx, vpName, VIEWPORTS);
    else await SECTIONS[section](p, ctx);
  } catch (e) {
    trace.error = String(e && e.stack || e);
  }
  try { trace.ramHashes = [...p.ramHistory, ...(await p.eval('__e2e.ramHashes()'))]; } catch { trace.ramHashes = p.ramHistory; }
  trace.pageExceptions = p.exceptions.splice(0);
  await p.close();
  writeFileSync(path.join(out, 'traces', `${tag}-${section.replace(':', '-')}.json`), JSON.stringify(trace));
  return trace;
}

// ---------------------------------------------------------------- comparing two traces
const STAMP = /BUILD \S+ \S+ \d{4}-\d\d-\d\d \d\d:\d\d UTC/;
function normalize(o, expected) {
  const c = structuredClone(o);
  if (c.dom?.settings && STAMP.test(c.dom.settings)) {
    expected.add(`build stamp: ${o.dom.settings.match(STAMP)[0]}`);
    c.dom.settings = c.dom.settings.replace(STAMP, 'BUILD <stamp>');
  }
  if (!fakeAudio) {   // real audio: when the stream runs depends on the real audio thread
    delete c.wsg;
    delete c.n15xx;
  }
  delete c.logs?.events;
  // unlock() runs from pointerup, click and keydown alike and is idempotent; whether Chrome turns a touch into a
  // click depends on how long the touch lasted in real time, so only that it ran on a tick is compared
  for (const e of c.logs?.sound || []) if (e.call === 'unlock') delete e.n;
  return c;
}
function diff(a, b, p = '', outList = []) {
  if (outList.length > 40) return outList;
  if (a === b) return outList;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    outList.push({ path: p, a, b });
    return outList;
  }
  if (Array.isArray(a) !== Array.isArray(b)) { outList.push({ path: p, a, b }); return outList; }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) diff(a[k], b[k], p ? `${p}.${k}` : k, outList);
  return outList;
}
/** Repeated identical bridge calls are harmless (the shell just sets the same flag again) and their count depends
 *  on real resize events, so a call equal to the trace's previous one is dropped before comparing. */
function dedupeBridge(t) {
  if (t.deduped) return;
  t.deduped = true;
  // Before the first checkpoint a real resize event can land before or after the picker shows (it races the async
  // startup), so only the bridge state it leaves is compared there.
  const first = t.checks[0]?.o.logs;
  if (first) {
    const lastOf = (call) => JSON.stringify(first.bridge.filter((b) => b.call === call).at(-1)?.args ?? null);
    first.bridge = [{ call: 'state', args: [lastOf('gesture'), lastOf('keepOn')] }];
  }
  let last = '';
  for (const c of t.checks) {
    c.o.logs.bridge = c.o.logs.bridge.filter((b) => {
      const k = `${b.call}${JSON.stringify(b.args)}`;
      if (k === last) return false;
      last = k;
      return true;
    });
  }
}
function compare(ta, tb) {
  dedupeBridge(ta);
  dedupeBridge(tb);
  const expected = new Set();
  const diffs = [];
  const n = Math.max(ta.checks.length, tb.checks.length);
  for (let i = 0; i < n; i++) {
    const ca = ta.checks[i], cb = tb.checks[i];
    if (!ca || !cb || ca.label !== cb.label) { diffs.push({ label: `#${i}`, list: [{ path: 'label', a: ca?.label, b: cb?.label }] }); break; }
    const list = diff(normalize(ca.o, expected), normalize(cb.o, expected));
    if (list.length) diffs.push({ label: ca.label, list });
  }
  let firstRam = -1;
  const ra = ta.ramHashes || [], rb = tb.ramHashes || [];
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) if (ra[i] !== rb[i]) { firstRam = i + 1; break; }
  const hasRam = ra.some((x) => x) || rb.some((x) => x);   // prod builds expose no board: hashes are all 0
  return { diffs, expected: [...expected], firstRamDivergence: firstRam, hasRam, ticks: [ra.length, rb.length] };
}

// ---------------------------------------------------------------- main
const expanded = sections.flatMap((s) => (s === 'layout' ? LAYOUTS.map((v) => `layout:${v}`)
  : s === 'newLayout' ? NEW_LAYOUTS.map((v) => `newLayout:${v}`) : [s]));
const headOnly = (s) => HEAD_ONLY.has(s.replace(/:.*/, ''));
const needsNewZips = (s) => headOnly(s) || s.replace(/:.*/, '') in MAPPY_SECTIONS || s.startsWith('newLayout');
const roms = prepareRoms(expanded.some(needsNewZips));
const servers = [], report = [];
let failures = 0;
const chrome = await launchChrome();
const fmt = (v) => JSON.stringify(v)?.slice(0, 160);
/** A run's own problems: failed expectations and a section that threw. */
const runProblems = (t) => t.expects.filter((e) => !e.ok).length + (t.error ? 1 : 0);
try {
  const sB = await serve(distB); servers.push(sB);
  if (selfcheck) {
    // the harness itself: the same build twice must match exactly; one input a tick later must not
    for (const s of expanded) {
      const t1 = await runSection(chrome, sB.url, `${nameB}-run1`, s);
      const t2 = await runSection(chrome, sB.url, `${nameB}-run2`, s);
      const same = compare(t1, t2);
      const errors = [t1.error, t2.error].filter(Boolean).map((e) => `\n- error: ${e}`).join('');
      report.push(`## selfcheck ${s}\n- run1 vs run2: ${same.diffs.length} differing checkpoints, first RAM divergence ${same.firstRamDivergence} (ticks ${same.ticks})${errors}`);
      for (const d of same.diffs.slice(0, 5)) report.push(`  - ${d.label}: ${d.list.slice(0, 5).map((x) => `${x.path}: ${fmt(x.a)} vs ${fmt(x.b)}`).join('; ')}`);
      if (same.diffs.length || same.firstRamDivergence >= 0) failures++;
      failures += runProblems(t1) + runProblems(t2);
      if (s !== 'pacman') continue;   // only the pacman section has the one-frame perturbation
      const t3 = await runSection(chrome, sB.url, `${nameB}-perturbed`, s, { perturb: true });
      const pert = compare(t1, t3);
      // a prod build has no per-frame RAM hashes; there the checkpoints alone must show the late input
      if (!pert.diffs.length || (pert.hasRam && pert.firstRamDivergence < 0) || t3.error) failures++;
      report.push(`- run1 vs perturbed (inputs from the first 1P press on land a frame later): ${pert.diffs.length} differing checkpoints, first at ${pert.diffs[0]?.label}, first RAM divergence at tick ${pert.firstRamDivergence}`);
    }
  } else {
    const sA = await serve(distA); servers.push(sA);
    for (const s of expanded) {
      // a HEAD_ONLY section: build B twice, which must match exactly
      const own = headOnly(s);
      const [urlA, tagA, tagB] = own ? [sB.url, `${nameB}-run1`, `${nameB}-run2`] : [sA.url, nameA, nameB];
      const ta = await runSection(chrome, urlA, tagA, s);
      const tb = await runSection(chrome, sB.url, tagB, s);
      const c = compare(ta, tb);
      const start = report.length;
      report.push(own ? `## ${s} (${nameB} only: run 1 vs run 2)` : `## ${s}`);
      for (const [t, nm] of [[ta, tagA], [tb, tagB]]) {
        const bad = t.expects.filter((e) => !e.ok);
        report.push(`- ${nm}: ${t.checks.length} checkpoints, ${t.expects.length - bad.length}/${t.expects.length} expectations pass${t.error ? `, ERROR ${t.error.split('\n').slice(0, 3).join(' | ')}` : ''}`);
        for (const e of bad) report.push(`  - FAIL (${e.at}): ${e.msg}`);
        const ex = t.checks.flatMap((c) => [...c.o.exceptions, ...c.o.logs.errors.map((x) => x.msg), ...c.o.console]).concat(t.pageExceptions || []);
        if (ex.length) report.push(`  - exceptions / console: ${ex.slice(0, 6).map((x) => String(x).slice(0, 200)).join(' || ')}`);
        failures += runProblems(t) + ex.length;
      }
      report.push(`- ${tagA} vs ${tagB}: ${c.diffs.length} differing checkpoints; first RAM divergence: ${!c.hasRam ? 'n/a (prod build, or no game was started)' : c.firstRamDivergence < 0 ? 'none' : `tick ${c.firstRamDivergence}`} (ticks ${c.ticks.join(' / ')})`);
      if (c.expected.length) report.push(`  - expected differences: ${c.expected.join('; ')}`);
      for (const d of c.diffs.slice(0, 12)) report.push(`  - DIFF ${d.label}: ${d.list.slice(0, 6).map((x) => `${x.path}: ${fmt(x.a)} vs ${fmt(x.b)}`).join('; ')}`);
      // RAM can diverge between two checkpoints and converge again, or after the last one
      failures += c.diffs.length + (c.hasRam && c.firstRamDivergence >= 0 ? 1 : 0);
      console.log(report.slice(start).join('\n'));
    }
    report.unshift(`# pellet80 e2e: ${nameA} vs ${nameB} (${fakeAudio ? 'fake audio' : 'real audio'})\n\nTotal problems: ${failures}\n`);
  }
} finally {
  await chrome.close();
  for (const s of servers) await s.close();
  rmSync(romTmp, { recursive: true, force: true });
}
writeFileSync(path.join(out, 'report.md'), report.join('\n') + '\n');
console.log(report.join('\n'));
console.log(`\nreport: ${path.join(out, 'report.md')}`);
process.exitCode = failures ? 1 : 0;
