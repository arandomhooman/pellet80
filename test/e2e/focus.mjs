// The sound held while the window has no focus (src/app/cabinet.ts holdSoundForFocus), on a development build with the
// walk's fake audio: a title screen's sound stops at a blur or an unplug (the shell's __pellet80AudioNoisy) and goes on when
// the focus is back, also when it comes back while the page is still hidden, at a touch, and at a gamepad's coin or
// start; SETTINGS keeps its own hold.
//   node test/e2e/focus.mjs --roms <dir> --b <development dist>
import path from 'node:path';
import { launchChrome, serve, Page, sleep } from './lib.mjs';
import { helpers } from './walk.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const romDir = opt('roms') ?? process.env.PELLET80_ROMS, dist = opt('b');
if (!romDir || !dist) { console.error('usage: node test/e2e/focus.mjs --roms <dir> --b <development dist>'); process.exit(2); }
const roms = { superpac: path.resolve(romDir, 'superpac.zip') };
const server = await serve(dist);
const chrome = await launchChrome();
let fails = 0;
const check = (ok, what) => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
try {
  const p = await Page.open(chrome, server.url, { fakeAudio: true });
  const h = helpers(p, { roms, record() {}, expect() {}, shots: null, tag: 'focus', section: 'focus' });
  await p.load();
  await h.importRoms('superpac');
  await h.pick('superpac');
  await p.pump(30);
  await p.tap('#screen');
  await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 400);
  await p.pump(60);
  const state = async () => { await sleep(60); return p.eval(`({ held: window.sound.held, hidden: window.sound.hidden, ctx: window.sound.ctx?.state, active: window.sound.streamActive, bar: document.body.dataset.bar })`); };
  const ev = (target, name) => p.eval(`${target}.dispatchEvent(new Event('${name}')), true`);
  let s = await state();
  check(s.bar === 'attract' && !s.held, `title screen, sound not held (${JSON.stringify(s)})`);

  // 1. focus lost and back
  await ev('window', 'blur');
  s = await state();
  check(s.held === true, `blur on the title: sound held (${JSON.stringify(s)})`);
  await ev('window', 'focus');
  s = await state();
  check(s.held === false, `focus back: sound goes on (${JSON.stringify(s)})`);

  // 2. the race: blur, hidden, focus while hidden, visible
  await ev('window', 'blur');
  await p.eval(`__e2e.setHidden(true), true`);
  await ev('window', 'focus');
  s = await state();
  check(s.held === true && s.hidden === true, `focus while hidden: still held (${JSON.stringify(s)})`);
  await p.eval(`__e2e.setHidden(false), true`);
  s = await state();
  check(s.held === false && s.hidden === false, `visible again: sound goes on (${JSON.stringify(s)})`);

  // 3. headphones unplugged without losing window focus, then a gamepad only: coin and start
  await p.eval(`window.__pellet80AudioNoisy(), true`);
  s = await state();
  check(s.held === true, `unplugged on the title: sound held (${JSON.stringify(s)})`);
  await p.eval(`__e2e.connectPad(), true`);
  await p.pump(2);
  await h.padPress(8);   // SELECT: coin
  s = await state();
  check(s.held === false, `the pad's coin: sound goes on (${JSON.stringify(s)})`);
  await p.eval(`window.__pellet80AudioNoisy(), true`);
  await h.padPress(9);   // START: 1P, with the credit
  await p.pump(30);
  s = await state();
  check(s.held === false && s.bar === 'play', `the pad's start after another unplug: the game plays with sound (${JSON.stringify(s)})`);
  // The notification shade can take Android focus while the page stays visible.
  await p.eval('window.__pellet80Blur(), __e2e.setPad({}, [1, 0]), true');
  await p.pump(4);
  check((await state()).bar === 'paused', 'moving the stick while Android lacks focus leaves play paused');
  await p.eval('window.__pellet80Focus(), true');
  await p.pump(4);
  check((await state()).bar === 'paused', 'holding the stick through focus return leaves play paused');
  await p.eval('__e2e.setPad({}, [0, 0]), true');
  await p.pump(4);
  await h.padPress(14);
  check((await state()).bar === 'play', 'a fresh direction resumes after the stick returns to neutral');
  await p.click('#pauseBtn');
  await p.click('#quitBtn');
  await p.click('#quitBtn');
  await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 2000);
  await p.pump(30);
  s = await state();
  check(s.bar === 'attract', `back on the title (${JSON.stringify(s)})`);

  // 4. a touch releases it too
  await p.eval(`window.__pellet80AudioNoisy(), true`);
  await p.tap('#screen');
  s = await state();
  check(s.held === false, `a touch: sound goes on (${JSON.stringify(s)})`);

  // 5. SETTINGS open: the hold is not taken, and DONE resumes as before
  await h.openSettings();
  await ev('window', 'blur');
  await ev('window', 'focus');
  s = await state();
  check(s.held === true, `under SETTINGS the sound stays held by SETTINGS (${JSON.stringify(s)})`);
  await h.settingsDone();
  s = await state();
  check(s.held === false, `DONE: sound goes on (${JSON.stringify(s)})`);
  console.log('page errors', JSON.stringify([...p.exceptions, ...p.console]));
  await p.close();
} finally {
  await chrome.close();
  await server.close();
}
console.log(fails ? `${fails} FAILED` : 'FOCUS CHECK OK');
process.exit(fails ? 1 : 0);
