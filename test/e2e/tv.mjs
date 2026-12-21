// Android TV, on a development build: everything with a remote's keys alone (the arrows, OK = Enter, Back = Escape).
// Import, the start-up test, COIN, 1P, the game's button, pause, QUIT and the picker's CONT. Two things the walk has no
// place for are checked on the way: the picture after the browser lost its canvases, and the start switches let go when
// the window loses the focus.
//   node test/e2e/tv.mjs --roms <dir> --b <development dist>
import path from 'node:path';
import { launchChrome, serve, Page, sleep } from './lib.mjs';
import { helpers } from './walk.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const romDir = opt('roms') ?? process.env.PELLET80_ROMS, dist = opt('b');
if (!romDir || !dist) { console.error('usage: node test/e2e/tv.mjs --roms <dir> --b <development dist>'); process.exit(2); }
const roms = { superpac: path.resolve(romDir, 'superpac.zip') };
const server = await serve(dist);
const chrome = await launchChrome();
let fails = 0;
const check = (ok, what) => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
try {
  // a 1080p TV at Android TV's usual density
  const p = await Page.open(chrome, server.url, { fakeAudio: true, tv: true, viewport: { width: 960, height: 540, dpr: 2, mobile: true } });
  const h = helpers(p, { roms, record() {}, expect() {}, shots: null, tag: 'tv', section: 'tv' });
  const focus = () => p.eval(`document.activeElement?.id || document.activeElement?.dataset.game || document.activeElement?.className || ''`);
  const bar = () => p.eval('document.body.dataset.bar');
  const press = async (key) => { await p.key(key); await p.pump(3); };
  await p.load();
  await p.pump(3);
  check(await p.eval(`document.documentElement.classList.contains('navfocus')`), 'the focus shows from the start');
  check(await p.eval(`document.getElementById('picker').scrollHeight <= innerHeight`), 'the whole picker fits');
  await h.importRoms('superpac');
  await p.waitFor(`!!document.querySelector('#picker [data-game="superpac"]:not(.empty)')`);
  await p.pump(3);
  await p.eval(`document.querySelector('#picker [data-game="superpac"]').focus(), true`);

  // OK picks the game, skips the start-up test, then works the bar
  await press('Enter');
  check(await bar() === 'boot', `OK on the game: the start-up test (${await bar()})`);
  await p.pump(20);
  await press('Enter');
  await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 60);
  check(await bar() === 'attract', 'OK skips the test');
  check(await focus() === 'coinBtn', `COIN has the focus (${await focus()})`);
  await p.pump(30);
  await press('Enter');
  await p.pump(20);
  check(await p.eval('window.machine.credits') === 1, 'OK on COIN: one credit');
  await press('ArrowDown');
  check(await focus() === 'p1Btn', `down: 1P (${await focus()})`);
  await press('Enter');
  await p.pumpUntil('() => window.machine.inMaze', 1500);
  check(await bar() === 'play' && await p.eval('window.machine.inMaze'), 'OK on 1P: a game');
  check(await p.eval(`!document.activeElement?.closest('#bar')`), 'in play no button of the bar has the focus');

  // in play OK is SPEED and the arrows steer
  await p.key('Enter', { up: false });
  await p.pump(2);
  check(await p.eval('window.machine.button') === true, 'OK held: SPEED');
  await p.key('Enter', { down: false });
  await p.pump(2);
  check(await p.eval('window.machine.button') === false && await bar() === 'play', 'OK let go: SPEED off, still playing');
  await press('ArrowLeft');
  await p.pump(20);
  check(await bar() === 'play' && !(await focus()).endsWith('Btn'), 'an arrow steers and moves no focus');
  await press('Escape');
  check(await bar() === 'paused' && await focus() === 'pauseBtn', `Back pauses, RESUME has the focus (${await focus()})`);
  await press('Enter');
  check(await bar() === 'play', 'OK on RESUME plays on');
  await press('Escape');

  // the graphics process ended: the board's own tiles and sprites are made again, and the paused picture drawn
  const hash = () => p.eval(`(() => { const c = document.getElementById('screen'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let h = 0, lit = 0; for (let i = 0; i < d.length; i += 4) { h = Math.imul(h ^ (d[i] << 16 | d[i + 1] << 8 | d[i + 2]), 16777619) >>> 0; lit += d[i] + d[i + 1] + d[i + 2] > 0; }
    return { h, lit }; })()`);
  const before = await hash();
  await p.eval(`(() => { const c = document.getElementById('screen'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
    const m = window.machine, f = m.forgetPicture?.bind(m); window.__forgot = 0; m.forgetPicture = () => { window.__forgot++; f?.(); }; })(), true`);
  check((await hash()).lit === 0, 'the picture is gone');
  await p.eval(`document.getElementById('screen').dispatchEvent(new Event('contextrestored')), true`);
  await p.pump(3);
  const after = await hash();
  check(before.lit > 0 && after.h === before.h && await p.eval('window.__forgot') === 1, `and back as it was (${JSON.stringify([before, after])})`);

  // the window loses the focus: the start switches are let go with everything else
  await p.eval(`(() => { const m = window.machine, f = m.holdStart.bind(m); window.__starts = []; m.holdStart = (n, on) => { window.__starts.push(n + ':' + on); f(n, on); }; })(), true`);
  await p.eval(`window.dispatchEvent(new Event('blur')), window.dispatchEvent(new Event('focus')), true`);
  check(await p.eval(`window.__starts.includes('1:false') && window.__starts.includes('2:false')`), 'focus lost: 1P and 2P let go');

  // QUIT twice, GAME, and CONT on the picker: the saved picture at once
  await p.eval(`document.getElementById('quitBtn').focus(), true`);
  await press('Enter');
  await press('Enter');
  await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 2000);
  await p.pump(5);
  check(await focus() === 'contBtn', `QUIT: the title screen, CONT has the focus (${await focus()})`);
  await press('Escape');
  check(await p.eval(`!document.getElementById('picker').hidden`), 'Back on the title screen: the picker');
  await press('ArrowDown');
  check((await focus()).includes('pick-resume'), `down from the game: its CONT (${await focus()})`);
  await p.key('Enter');
  await p.pump(1);
  await sleep(60);
  check(await bar() === 'paused' && (await hash()).h === before.h, `CONT: one frame later the saved picture, paused (${await bar()})`);
  const errors = [...p.exceptions, ...p.console];
  check(!errors.length, `no page errors ${JSON.stringify(errors)}`);
  await p.close();
} finally {
  await chrome.close();
  await server.close();
}
console.log(fails ? `${fails} FAILED` : 'TV CHECK OK');
process.exit(fails ? 1 : 0);
