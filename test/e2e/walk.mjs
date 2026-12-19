// The scripted walk: every feature, as sections. Each section runs in a fresh browser profile and records
// checkpoints (full observations of the page) plus expectations. The same section is run on both builds with the
// same inputs on the same virtual frames, and run.mjs compares the checkpoints.
//
// Tick = one board video frame (16.5 ms of virtual time). Rough calibration (Pac-Man): power-on self-test 298 ticks,
// start to play 138, autosave every 243, an idle game lasts ~3,400.
import { existsSync } from 'node:fs';
import path from 'node:path';

const BACK = `__e2e.back()`;
export const PAD = { A: 0, B: 1, X: 2, Y: 3, L1: 4, R1: 5, SELECT: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
/** Where the focus is (src/app/menu.ts): its screen, its control, the control's place among the screen's buttons,
 *  whether the focus shows, and for SETTINGS the row it is on (its help's id) and whether a list of values is open. */
const FOCUS = `(() => {
  const a = document.activeElement, el = a && a !== document.body ? a : null;
  const s = el && el.closest('#dip, #roms, #picker');
  const all = s ? [...s.querySelectorAll('button')].filter((b) => !b.disabled && b.getClientRects().length > 0) : [];
  const row = el && el.closest('.row');
  return {
    screen: s ? s.id : null, id: (el && el.id) || null, text: el ? el.textContent.trim().slice(0, 40) : null,
    cls: (el && el.className) || null, index: el ? all.indexOf(el) : -1,
    shown: document.documentElement.classList.contains('navfocus'), inList: !!(el && el.closest('ul.choices')),
    list: !!document.querySelector('#dip ul.choices'),
    row: row ? (row.querySelector('.ask') || {}).getAttribute?.('aria-controls') ?? null : null,
  };
})()`;
/** The games of the zips the walk imports (the picker has others, which stay unimported). */
const PAC_GAMES = ['pacman', 'mspac', 'pacplus'];

/** The section API: p is the Page, ctx holds the ROM files and the recorder. */
export function helpers(p, ctx) {
  const roms = ctx.roms;
  const h = {
    async check(label, extra = {}, { shot = false } = {}) {
      const o = await p.eval('__e2e.observe()');
      o.extra = extra;
      o.exceptions = p.exceptions.splice(0);
      o.console = p.console.splice(0);
      o.choosers = p.choosers.splice(0).length;
      if (extra.idb) o.idb = await p.eval('__e2e.idb()');
      ctx.record(label, o);
      if (shot && ctx.shots) await p.screenshot(path.join(ctx.shots, `${ctx.tag}-${ctx.section.replace(":", "-")}-${label}.png`));
      return o;
    },
    expect(ok, msg) { ctx.expect(!!ok, msg); return !!ok; },
    async back() { return p.eval(BACK); },
    pump: (n) => p.pump(n),
    async importRoms(...names) { await p.setRomFiles(names.map((n) => roms[n])); },
    async pick(game) { await p.click(game === 'superpacOther' ? '#pickSuperOther' : `#picker button[data-game="${game}"]`); },
    /** Pick a game and skip its self-test with a tap on the maze. */
    async pickAndSkip(game) {
      await h.pick(game);
      await p.pump(30);
      await p.tap('#screen');
      await p.pump(10);
    },
    async padPress(idx, hold = 3) {
      await p.eval(`__e2e.setPad({ ${idx}: true })`);
      await p.pump(hold);
      await p.eval(`__e2e.setPad({ ${idx}: false })`);
      await p.pump(2);
    },
    async keyPress(key, hold = 3) {
      await p.key(key, { up: false });
      await p.pump(hold);
      await p.key(key, { down: false });
      await p.pump(1);
    },
    /** A finger on a bar switch (pointerdown acts), held for `hold` ticks. */
    async touchButton(sel, hold = 3) {
      const [x, y] = await p.center(sel);
      await p.touchStart(x, y);
      await p.pump(hold);
      await p.touchEnd();
      await p.pump(1);
    },
    async swipeMaze(dx, dy, framesPerMove = 0) {
      const [x, y] = await p.center('#screen');
      await p.swipe(x, y, dx, dy, 6, framesPerMove);
    },
    dev: () => p.eval('!!window.machine'),
    mval: (expr) => p.eval(`window.machine ? (${expr}) : null`),
    async openSettings() { await p.click('#setBtn'); },
    async settingsDone() { await p.click('#dip .done'); },
    /** Click a SETTINGS row's value button (by label, without the *); returns the value's text after. */
    async clickSetting(label) {
      const sel = await p.eval(`(() => {
        const rows = [...document.querySelectorAll('#dip .row')];
        rows.forEach((r) => r.removeAttribute('data-e2e'));
        const r = rows.find((r) => r.querySelector('.label').textContent.replace(/ \\*$/, '') === ${JSON.stringify(label)});
        if (!r) return null;
        r.setAttribute('data-e2e', 'x');
        return '#dip .row[data-e2e="x"] .val';
      })()`);
      if (!sel) throw new Error(`no SETTINGS row ${label}`);
      await p.click(sel);
      return p.eval(`document.querySelector('#dip .row[data-e2e="x"] .val').textContent`);
    },
    /** Click the value button of setting `key`'s row, found by its help text's id (help-<key>), which a row keeps
     *  when its label changes; returns the value's text after. */
    async clickSettingKey(key) {
      const sel = `#dip .row:has(.ask[aria-controls="help-${key}"]) .val`;
      await p.click(sel);
      return p.eval(`document.querySelector(${JSON.stringify(sel)}).textContent`);
    },
    async settingValue(label) {
      return p.eval(`(() => { const r = [...document.querySelectorAll('#dip .row')].find((r) => r.querySelector('.label').textContent.replace(/ \\*$/, '') === ${JSON.stringify(label)}); return r ? r.querySelector('.val').textContent : null; })()`);
    },
    /** The SPEEDUP rows on the SETTINGS screen, each with its game: the one its label names in brackets, or the one
     *  that heads its block (`game`), and the label to tap it by. */
    async speedupRows() {
      return p.eval(`[...document.querySelectorAll('#dip .row')].flatMap((row) => {
        const label = row.querySelector('.label').textContent.replace(/ \\*$/, '');
        if (!/^SPEEDUP/.test(label)) return [];
        let e = row.previousElementSibling;
        while (e && !/^H[12]$/.test(e.tagName)) e = e.previousElementSibling;
        const named = /^SPEEDUP \\((.+)\\)$/.exec(label);
        return [{ label, game: named ? named[1] : (e ? e.textContent : '') }];
      })`);
    },
    /** Step a SETTINGS row until its value reads `want` (at most 16 taps). */
    async setSetting(label, want) {
      for (let k = 0; k < 16; k++) {
        if ((await h.settingValue(label)) === want) return true;
        await h.clickSetting(label);
      }
      throw new Error(`SETTINGS ${label} never reached ${want}`);
    },
    async pauseQuitTwice() {
      if ((await p.eval('document.body.dataset.bar')) === 'play') await p.click('#pauseBtn');
      await p.click('#quitBtn');
      await p.click('#quitBtn');
      await p.pump(5);
    },
  };
  return h;
}
export const barOf = (o) => o.dom.body.bar;
export const shown = (o, id) => !o.dom.bar[id].hidden;
export const vibs = (o) => o.logs.vib.map((v) => v.p);
export const bridge = (o, call) => o.logs.bridge.filter((b) => b.call === call).map((b) => b.args);
export const lsOps = (o, k) => o.logs.ls.filter((l) => l.k === k).map((l) => l.op);

export const SECTIONS = {
  // ------------------------------------------------------------------ ROM import and MANAGE ROMS
  async roms(p, ctx) {
    const h = helpers(p, ctx);
    await p.load();
    let o = await h.check('fresh', { idb: true });
    h.expect(Object.values(o.dom.picker.picks).every((x) => x.tag === 'TAP TO IMPORT .ZIP' && !x.hidden), 'fresh picker: all three games say TAP TO IMPORT .ZIP');
    h.expect(!o.dom.picker.manage, 'fresh picker: ROMS (manage) hidden');
    h.expect(o.dom.picker.head && o.dom.picker.tools, 'picker head and BYO tools shown');
    o = await h.check('back-on-picker', { back: await h.back() });
    h.expect(o.extra.back === false, 'Back on the picker returns false (app may exit)');
    await p.click('#byoHelpBtn');
    o = await h.check('help-open');
    h.expect(o.dom.picker.help && o.dom.picker.helpBtn[0] === 'true', 'picker ? opens the help');
    o = await h.check('help-back', { back: await h.back() });
    h.expect(o.extra.back === true && !o.dom.picker.help, 'Back closes the picker help and returns true');
    await p.click('#byoHelpBtn');
    await p.click('#byoHelpBtn');
    o = await h.check('help-toggle');
    h.expect(!o.dom.picker.help, 'picker ? toggles the help closed again');

    // a game without ROMs opens the file chooser; the wrong zip is rejected
    await h.pick('mspac');
    await new Promise((r) => setTimeout(r, 100));
    h.expect(!!p.lastChooser, 'tapping a game without ROMs opens the file chooser');
    await h.importRoms('wrong');
    o = await h.check('wrong-zip', { idb: true });
    h.expect(o.dom.picker.status?.cls === 'err' && /NO MATCHING MAME ROMS IN Ms\._Pac-Man\.zip/.test(o.dom.picker.status.text), `wrong zip rejected: ${o.dom.picker.status?.text}`);
    h.expect(Object.keys(o.idb.chips).length === 0, 'wrong zip stores nothing');

    const clearAll = async (label) => {
      await p.click('#manageBtn');
      await p.click('#roms .act.danger');
      const armed = await h.check(`${label}-clear-armed`);
      h.expect(/CLEAR ALL\?/.test(armed.dom.roms), 'CLEAR ALL arms on the first tap');
      await p.click('#roms .act.danger');
      await p.waitFor(`!/CLEAR ALL[?]|REMOVING[.]/.test(document.getElementById('roms').innerText)`, 5000, 'CLEAR ALL');
      const done = await h.check(`${label}-cleared`, { idb: true });
      h.expect(Object.keys(done.idb.chips).length === 0, 'CLEAR ALL empties the ROM store');
      await p.click('#roms .done');
    };

    // partial sets: each hint and picker badge
    await p.click('#importBtn');
    await h.importRoms('plusNoProm');
    o = await h.check('partial-plus', { idb: true });
    h.expect(o.dom.picker.status?.text === 'SAVED 8 CHIPS · NEED SOUND PROM FROM pacman.zip / puckman.zip (82s126.1m)', `plus partial hint: ${o.dom.picker.status?.text}`);
    h.expect(o.dom.picker.picks.pacplus.tag === 'NEED 82s126.1m', `plus partial badge: ${o.dom.picker.picks.pacplus.tag}`);
    h.expect(o.dom.picker.manage, 'ROMS (manage) shows once a chip is stored');
    await p.click('#manageBtn');
    o = await h.check('partial-plus-manage');
    h.expect(/PAC-MAN PLUS 8\/9 NEED: 82s126\.1m/.test(o.dom.roms), 'MANAGE ROMS lists the missing chip');
    o = await h.check('manage-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.roms === null && o.dom.picker, 'Back closes MANAGE ROMS and returns true');
    // CLEAR ALL: arm, let it lapse, then confirm
    await p.click('#manageBtn');
    await p.click('#roms .act.danger');
    await p.pump(190);
    o = await h.check('clear-lapsed');
    h.expect(/CLEAR ALL ROMS/.test(o.dom.roms) && !/CLEAR ALL\?/.test(o.dom.roms), 'CLEAR ALL? disarms after 3 s');
    await p.click('#roms .done');
    await clearAll('plus');

    await h.importRoms('pacNoProms');
    o = await h.check('partial-pac-proms');
    h.expect(o.dom.picker.status?.text === 'SAVED 6 CHIPS · NEED PROMS FROM puckman.zip (82s123.7f, 82s126.4a, 82s126.1m)', `pacman PROM hint: ${o.dom.picker.status?.text}`);
    h.expect(o.dom.picker.picks.pacman.tag === 'NEED puckman.zip', `pacman PROM badge: ${o.dom.picker.picks.pacman.tag}`);
    await clearAll('pacproms');

    await h.importRoms('msOwn');
    o = await h.check('partial-ms-own');
    h.expect(o.dom.picker.status?.text === 'SAVED 5 CHIPS · ALSO IMPORT pacman.zip FOR BASE ROMS', `ms own-chips hint: ${o.dom.picker.status?.text}`);
    h.expect(o.dom.picker.picks.mspac.tag === 'NEED pacman.zip', `ms own-chips badge: ${o.dom.picker.picks.mspac.tag}`);
    await h.importRoms('pacman');
    o = await h.check('ms-own-plus-pacman');
    h.expect(/^LOADED PAC-MAN (&|AND) MS\. PAC-MAN! TAP TO PLAY/.test(o.dom.picker.status?.text || ''), `pacman completes both: ${o.dom.picker.status?.text}`);
    await clearAll('msown');

    await h.importRoms('pacOne');
    o = await h.check('partial-pac-one');
    h.expect(o.dom.picker.status?.text === 'SAVED 1 CHIPS · PAC-MAN MISSING: pacman.6f, pacman.6h, pacman.6j, 82s123.7f, ...', `one-chip hint: ${o.dom.picker.status?.text}`);
    h.expect(o.dom.picker.picks.pacman.tag === 'INCOMPLETE (1/9)', `one-chip badge: ${o.dom.picker.picks.pacman.tag}`);
    await clearAll('pacone');

    // full sets, mixed with the wrong file, again, and too large
    await h.importRoms('pacman', 'wrong');
    o = await h.check('pacman-plus-wrong', { idb: true });
    h.expect(/^LOADED PAC-MAN! TAP TO PLAY/.test(o.dom.picker.status?.text || ''), `pacman + wrong: ${o.dom.picker.status?.text}`);
    h.expect(o.dom.picker.picks.pacman.tag === 'READY', 'Pac-Man READY');
    await h.importRoms('pacman');
    o = await h.check('again');
    h.expect(o.dom.picker.status?.text === 'ROMS ALREADY LOADED' && o.dom.picker.status.cls === 'ok', `re-import: ${o.dom.picker.status?.text}`);
    await h.importRoms('huge');
    o = await h.check('huge');
    h.expect(o.dom.picker.status?.cls === 'err' && /FILE TOO LARGE/.test(o.dom.picker.status.text), `too large: ${o.dom.picker.status?.text}`);
    await h.importRoms('mspacman');
    await h.importRoms('pacplus');
    o = await h.check('all-three', { idb: true }, { shot: true });
    h.expect(PAC_GAMES.every((k) => o.dom.picker.picks[k]?.tag === 'READY'), 'all three READY');
    h.expect(Object.keys(o.idb.chips).length === 22, `all 22 chips stored (${Object.keys(o.idb.chips).length})`);

    // REMOVE one game (two taps) keeps the chips another game shares
    await p.click('#manageBtn');
    o = await h.check('manage-all', {}, { shot: true });
    await p.click('#roms .rom-card:nth-of-type(2) .danger');
    o = await h.check('remove-ms-armed');
    h.expect(/MS\. PAC-MAN READY \(12\/12\) REMOVE\?/.test(o.dom.roms) && (o.dom.roms.match(/REMOVE\?/g) || []).length === 1, 'REMOVE on Ms. Pac-Man arms only that card');
    await p.click('#roms .act.danger');
    o = await h.check('arm-moves-to-clear');
    h.expect(/CLEAR ALL\?/.test(o.dom.roms) && !/REMOVE\?/.test(o.dom.roms), 'CLEAR ALL then takes the arm (REMOVE? gone, nothing removed)');
    await p.click('#roms .rom-card:nth-of-type(1) .danger');
    o = await h.check('remove-armed', { idb: true });
    h.expect(Object.keys(o.idb.chips).length === 22, 'moving the arm between buttons removed nothing');
    h.expect(/PAC-MAN READY \(9\/9\) REMOVE\?/.test(o.dom.roms), 'REMOVE arms (REMOVE?)');
    await p.click('#roms .rom-card:nth-of-type(1) .danger');
    await p.waitFor(`/REMOVED PAC-MAN ROMS/.test(document.getElementById('roms').innerText)`, 5000, 'REMOVE');
    o = await h.check('removed-pacman', { idb: true });
    h.expect(!o.idb.chips.pac5e && !o.idb.chips.pac5f && o.idb.chips['6e'] && o.idb.chips.prom1m, 'REMOVE Pac-Man drops its own chips and keeps the shared ones');
    h.expect(/MS\. PAC-MAN READY \(12\/12\)/.test(o.dom.roms) && /REMOVED PAC-MAN ROMS/.test(o.dom.roms), 'Ms. Pac-Man still READY after removing Pac-Man');
    await p.click('#roms .done');
    o = await h.check('after-remove-picker');
    h.expect(o.dom.picker.picks.pacman.tag === 'INCOMPLETE (7/9)' || /NEED/.test(o.dom.picker.picks.pacman.tag), `Pac-Man badge after REMOVE: ${o.dom.picker.picks.pacman.tag}`);
    await h.pick('pacman');
    await new Promise((r) => setTimeout(r, 100));
    h.expect(!!p.lastChooser, 'a removed game opens the file chooser again');
    await h.importRoms('pacman');

    // stored ROMs survive a reload
    await p.reload();
    o = await h.check('reload', { idb: true });
    h.expect(PAC_GAMES.every((k) => o.dom.picker.picks[k]?.tag === 'READY'), 'ROMs survive a reload');
    await clearAll('final');
    o = await h.check('final', { idb: true });
    h.expect(!o.dom.picker.manage && Object.values(o.dom.picker.picks).every((x) => x.tag === 'TAP TO IMPORT .ZIP'), 'after CLEAR ALL the picker is empty again');
  },

  // ------------------------------------------------------------------ Pac-Man: switches, steering, pause, saves
  async pacman(p, ctx) {
    const h = helpers(p, ctx);
    await p.load();
    await h.importRoms('pacman');
    await h.pick('pacman');
    let o = await h.check('boot-start', {}, { shot: true });
    h.expect(barOf(o) === 'boot' && o.dom.picker === null, 'picking a game powers on into its self-test');
    await p.pump(60);
    o = await h.check('boot-60', { back: undefined }, { shot: true });
    o = await h.check('boot-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.picker, 'Back in the self-test goes to the picker (true)');
    // skip the self-test by a tap
    await h.pick('pacman');
    await p.pump(30);
    await p.tap('#screen');
    await p.pump(2);
    o = await h.check('skip-tap', {}, { shot: true });
    h.expect(barOf(o) === 'attract', 'a tap skips the self-test');
    o = await h.check('title-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.picker, 'Back on the title goes to the picker (true)');
    // skip by a key (Enter, nothing focused)
    await h.pick('pacman');
    await p.pump(30);
    await p.eval('document.activeElement && document.activeElement.blur()');
    await p.key('Enter');
    await p.pump(2);
    o = await h.check('skip-key');
    h.expect(barOf(o) === 'attract', 'Enter skips the self-test');
    await p.pump(ctx.perturb ? 61 : 60);   // --selfcheck: every input from here on lands one frame later

    // 1P with no credits: the button is disabled, and neither the key nor a touch starts a game
    await h.keyPress('1');
    await h.touchButton('#p1Btn');
    await h.touchButton('#p2Btn');
    await p.pump(20);
    o = await h.check('start-no-credits');
    h.expect(barOf(o) === 'attract' && o.dom.bar.p1Btn.disabled && o.dom.bar.p2Btn.disabled, '1P / 2P without credits: disabled, no game starts');
    if (o.machine) h.expect(o.machine.credits === 0 && !o.machine.inGame, 'no credits used, no game');

    // COIN three ways, credits
    await h.touchButton('#coinBtn');
    await p.pump(ctx.perturb ? 39 : 40);
    o = await h.check('coin-touch');
    if (o.machine) h.expect(o.machine.credits === 1, `COIN (touch) gives 1 credit: ${o.machine.credits}`);
    await p.click('#coinBtn');
    await p.pump(40);
    await h.keyPress('5');
    await p.pump(40);
    o = await h.check('coins-3', {}, { shot: true });
    if (o.machine) h.expect(o.machine.credits === 3, `COIN click + key 5: 3 credits (${o.machine.credits})`);
    h.expect(!o.dom.bar.p1Btn.disabled && !o.dom.bar.p2Btn.disabled, '1P and 2P enabled with credits');
    // 1P by key
    await h.keyPress('1', 4);
    o = await h.check('start-1p');
    h.expect(barOf(o) === 'play', '1P key starts a game');
    h.expect(bridge(o, 'keepOn').some((a) => a[0] === true), 'keep-screen-on turns on in play');
    await p.pump(150);
    o = await h.check('playing', {}, { shot: true });
    if (o.machine) h.expect(o.machine.playing, 'in play after the start tune');

    // steering: arrows, WASD, swipe, D-pad tap and slide, mouse on the D-pad
    await p.key('ArrowLeft');
    await p.pump(20);
    o = await h.check('steer-arrow');
    if (o.machine) h.expect(o.machine.dir === 1, `ArrowLeft steers left (${o.machine.dir})`);
    await p.key('w');
    await p.pump(20);
    o = await h.check('steer-w');
    if (o.machine) h.expect(o.machine.dir === 0, `W steers up (${o.machine.dir})`);
    await p.pump(30);
    await h.swipeMaze(70, 0);
    await p.pump(20);
    o = await h.check('steer-swipe');
    if (o.machine) h.expect(o.machine.dir === 3, `swipe right steers right (${o.machine.dir})`);
    {
      const [dx, dy] = await p.center('.dpad [data-dir="2"]');
      const [lx, ly] = await p.center('.dpad [data-dir="1"]');
      await p.touchStart(dx, dy);
      await p.pump(10);
      o = await h.check('dpad-down-held');
      h.expect(o.dom.dpad.on.join() === '2', `D-pad down lit (${o.dom.dpad.on})`);
      if (o.machine) h.expect(o.machine.dir === 2, `D-pad down steers down (${o.machine.dir})`);
      await p.touchMove((dx + lx) / 2, (dy + ly) / 2);
      await p.touchMove(lx, ly);
      await p.pump(10);
      o = await h.check('dpad-slide-left');
      h.expect(o.dom.dpad.on.join() === '1', `sliding to D-pad left lights left (${o.dom.dpad.on})`);
      if (o.machine) h.expect(o.machine.dir === 1, `sliding steers left (${o.machine.dir})`);
      await p.touchEnd();
      await p.pump(5);
      o = await h.check('dpad-release');
      h.expect(o.dom.dpad.on.length === 0, 'D-pad unlit after release');
      const [ux, uy] = await p.center('.dpad [data-dir="0"]');
      await p.mouseDown([ux, uy]);
      await p.pump(8);
      await p.mouseUp([ux, uy]);
      await p.pump(8);
      o = await h.check('dpad-mouse');
      if (o.machine) h.expect(o.machine.dir === 0, `mouse on D-pad up steers up (${o.machine.dir})`);
    }
    // autosave every ~4 s of play
    await p.pump(250);
    o = await h.check('autosave');
    h.expect(lsOps(o, 'pellet80.pac.resume').includes('set'), 'the game autosaves within ~4 s of play');

    // pause and resume, every way
    await p.click('#pauseBtn');
    await p.pump(1);   // the paused picture (PAUSED drawn) comes on the next display frame
    o = await h.check('pause-button', {}, { shot: true });
    h.expect(barOf(o) === 'paused' && o.dom.bar.pauseBtn.text === 'RESUME', 'PAUSE pauses (RESUME shown)');
    h.expect(lsOps(o, 'pellet80.pac.resume').includes('set'), 'pausing saves the game');
    h.expect(bridge(o, 'keepOn').some((a) => a[0] === false), 'keep-screen-on off when paused');
    h.expect(shown(o, 'quitBtn') && !shown(o, 'coinBtn'), 'paused bar: QUIT shown, COIN hidden');
    const pausedHash = o.canvas.hash;
    await p.pump(30);
    o = await h.check('paused-30');
    h.expect(o.canvas.hash === pausedHash, 'the picture holds still while paused');
    await p.click('#pauseBtn');
    await p.pump(20);
    o = await h.check('resume-button');
    h.expect(barOf(o) === 'play', 'RESUME resumes');
    await p.key('Escape');
    o = await h.check('pause-escape');
    h.expect(barOf(o) === 'paused', 'Escape (Back) in play pauses');
    o = await h.check('back-paused', { back: await h.back() });
    h.expect(o.extra.back === false && barOf(o) === 'paused', 'Back while paused returns false and stays paused');
    h.expect(lsOps(o, 'pellet80.pac.resume').includes('set'), 'Back while paused saves the game');
    await p.tap('#screen');
    await p.pump(20);
    o = await h.check('paused-tap');
    h.expect(barOf(o) === 'paused', 'a tap on the maze leaves the game paused');
    await p.click('#pauseBtn');
    await p.pump(20);
    o = await h.check('back-play', { back: await h.back() });
    h.expect(o.extra.back === true && barOf(o) === 'paused', 'Back in play pauses and returns true');
    await p.eval('document.activeElement && document.activeElement.blur()');
    await p.key('Enter');
    await p.pump(10);
    o = await h.check('resume-enter');
    h.expect(barOf(o) === 'play', 'Enter resumes');
    await p.eval(`window.dispatchEvent(new Event('blur'))`);
    o = await h.check('pause-blur');
    h.expect(barOf(o) === 'paused', 'window blur pauses');
    await p.eval(`window.dispatchEvent(new Event('focus'))`);
    await h.swipeMaze(0, 70);
    await p.pump(10);
    o = await h.check('resume-swipe');
    h.expect(barOf(o) === 'play', 'a swipe resumes');
    o = await h.check('pause-blur-hook', { hook: await p.eval('__e2e.blurHook()') });
    h.expect(o.extra.hook === true && barOf(o) === 'paused', 'the Android blur hook pauses');
    await p.eval('window.__pellet80Focus()');
    await p.click('#pauseBtn');
    await p.pump(10);
    await p.eval('__e2e.setHidden(true)');
    o = await h.check('hidden');
    h.expect(barOf(o) === 'paused', 'hiding the page pauses');
    const hiddenHash = o.canvas.hash;
    await p.pump(30);
    await p.eval('__e2e.setHidden(false)');
    o = await h.check('visible-again');
    h.expect(barOf(o) === 'paused' && o.canvas.hash === hiddenHash, 'shown again: still paused, picture unchanged');
    await p.click('#pauseBtn');
    await p.pump(30);
    await p.eval(`window.dispatchEvent(new Event('pagehide'))`);
    o = await h.check('pagehide');
    h.expect(lsOps(o, 'pellet80.pac.resume').includes('set'), 'pagehide saves the game');

    // QUIT: arm, lapse, then twice to the title; CONT back to the exact frame
    await p.click('#pauseBtn');
    await p.click('#quitBtn');
    o = await h.check('quit-armed');
    h.expect(o.dom.bar.quitBtn.text === 'QUIT?' && /Your game is saved, and CONT picks it up/.test(o.dom.toast || ''), `QUIT arms with a toast: ${o.dom.toast}`);
    await p.pump(190);
    o = await h.check('quit-lapsed');
    h.expect(o.dom.bar.quitBtn.text === 'QUIT' && o.dom.toast === null, 'QUIT? lapses after 3 s');
    await p.click('#quitBtn');
    await p.click('#quitBtn');
    await p.pump(5);
    o = await h.check('quit-title', {}, { shot: true });
    h.expect(barOf(o) === 'attract' && shown(o, 'contBtn') && o.dom.bar.contBtn.aria === 'Continue level 1', 'QUIT twice: title with CONT (level 1)');
    const saveKey = 'pellet80.pac.resume';
    const saved = o.ls[saveKey];
    await p.pump(60);
    await h.touchButton('#contBtn');
    o = await h.check('cont', { exact: await p.eval(`window.machine ? JSON.stringify(window.machine.snapshot()) === JSON.stringify(JSON.parse(localStorage.getItem('${saveKey}')).snap) : null`) }, { shot: true });
    h.expect(barOf(o) === 'paused', 'CONT restores the game, paused');
    if (o.machine) h.expect(o.extra.exact === true, 'CONT restores the exact saved machine');
    h.expect(o.ls[saveKey]?.snap === saved?.snap, 'CONT itself does not rewrite the save');
    await p.click('#pauseBtn');
    await p.pump(100);
    await p.click('#pauseBtn');
    o = await h.check('paused-before-reload');
    // reload, pick, skip, CONT
    await p.reload();
    o = await h.check('reload-picker');
    h.expect(o.dom.picker.picks.pacman.resume === 'CONT · LVL 1 SAVED', 'picker offers CONT for the saved level');
    await h.pickAndSkip('pacman');
    o = await h.check('reload-title');
    h.expect(shown(o, 'contBtn'), 'CONT offered after a reload');
    await h.keyPress('c');
    o = await h.check('cont-after-reload', { exact: await p.eval(`window.machine ? JSON.stringify(window.machine.snapshot()) === JSON.stringify(JSON.parse(localStorage.getItem('${saveKey}')).snap) : null`) }, { shot: true });
    if (o.machine) h.expect(o.extra.exact === true, 'CONT after a reload restores the exact saved machine');
    h.expect(barOf(o) === 'paused', 'CONT after reload: paused');
    await p.click('#pauseBtn');
    await p.pump(60);

    // a new game over a save needs two taps
    await h.pauseQuitTwice();
    await h.keyPress('5');
    await p.pump(40);
    await h.touchButton('#p1Btn');
    o = await h.check('newgame-armed');
    h.expect(/Starting a new game drops your saved level 1\. Tap 1P again to start\./.test(o.dom.toast || '') && /confirm/.test(o.dom.bar.p1Btn.cls), `1P over a save warns: ${o.dom.toast}`);
    h.expect(barOf(o) === 'attract', 'the first 1P over a save does not start');
    await h.touchButton('#p1Btn');
    o = await h.check('newgame-started');
    h.expect(barOf(o) === 'play' && lsOps(o, saveKey).includes('del'), 'the second 1P starts and drops the save');

    // idle to GAME OVER: deaths buzz, the save is dropped, the high score is kept
    const n = await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 8000);
    o = await h.check('gameover', { ticks: n }, { shot: true });
    h.expect(n > 0, `the game ends (${n} ticks)`);
    h.expect(vibs(o).filter((v) => v === '250').length === 3, `three deaths buzz 250 ms: ${vibs(o)}`);
    h.expect(lsOps(o, saveKey).includes('del') && !o.ls[saveKey], 'GAME OVER drops the save');
    h.expect(Number(o.ls['pellet80.high']) > 0, `high score kept (${o.ls['pellet80.high']})`);

    // 2P game by touch
    await h.keyPress('5');
    await p.pump(40);
    await h.keyPress('5');
    await p.pump(40);
    await h.touchButton('#p2Btn');
    await p.pump(200);
    o = await h.check('2p-game');
    h.expect(barOf(o) === 'play', '2P starts a game');
    if (o.machine) h.expect(o.machine.players === 2, `two players (${o.machine.players})`);
    await h.pauseQuitTwice();
    // 2P by the 2 key, over the save QUIT just made: the first press warns, the second starts
    await h.keyPress('5');
    await p.pump(40);
    await h.keyPress('5');
    await p.pump(40);
    await h.keyPress('2');
    o = await h.check('key2-armed');
    h.expect(/Tap 2P again/.test(o.dom.toast || '') && barOf(o) === 'attract', `key 2 over a save warns: ${o.dom.toast}`);
    await h.keyPress('2');
    await p.pump(200);
    o = await h.check('key2-2p-game');
    h.expect(barOf(o) === 'play', 'key 2 twice starts a 2P game');
    if (o.machine) h.expect(o.machine.players === 2, `two players (${o.machine.players})`);
    await h.pauseQuitTwice();
    // GAME to the picker; switch game and back
    await p.click('#gameBtn');
    o = await h.check('game-button');
    h.expect(o.dom.picker, 'GAME goes to the picker');
  },

  // ------------------------------------------------------------------ gamepad
  async gamepad(p, ctx) {
    const h = helpers(p, ctx);
    await p.load();
    await h.importRoms('pacman');
    await p.eval('__e2e.connectPad()');
    await h.pick('pacman');
    await p.pump(30);
    await h.padPress(PAD.START);
    let o = await h.check('start-skips');
    h.expect(barOf(o) === 'attract', 'gamepad Start skips the self-test');
    await h.padPress(PAD.B);
    o = await h.check('b-title');
    h.expect(o.dom.picker, 'gamepad B on the title goes to the picker');
    await h.pick('pacman');
    await p.pump(30);
    await h.padPress(PAD.A);
    o = await h.check('a-skips');
    h.expect(barOf(o) === 'attract', 'gamepad A skips the self-test');
    await p.pump(30);
    await h.padPress(PAD.X);
    await p.pump(40);
    await h.padPress(PAD.SELECT);
    await p.pump(40);
    o = await h.check('x-select-coins');
    if (o.machine) h.expect(o.machine.credits === 2, `X and Select insert coins (${o.machine.credits})`);
    await h.padPress(PAD.START);
    o = await h.check('start-1p');
    h.expect(barOf(o) === 'play', 'gamepad Start on the title starts 1P');
    await p.pump(150);
    for (const [name, idx, dir] of [['up', PAD.UP, 0], ['left', PAD.LEFT, 1], ['down', PAD.DOWN, 2], ['right', PAD.RIGHT, 3]]) {
      await p.eval(`__e2e.setPad({ ${idx}: true })`);
      await p.pump(12);
      o = await h.check(`dpad-${name}`);
      if (o.machine) h.expect(o.machine.dir === dir, `gamepad D-pad ${name} (${o.machine.dir})`);
      await p.eval(`__e2e.setPad({ ${idx}: false })`);
      await p.pump(4);
    }
    for (const [name, axes, dir] of [['stick-left', [-0.9, 0.1], 1], ['stick-down', [0.1, 0.9], 2], ['stick-up', [0, -0.6], 0], ['stick-right', [0.8, -0.3], 3]]) {
      await p.eval(`__e2e.setPad({}, ${JSON.stringify(axes)})`);
      await p.pump(12);
      o = await h.check(name);
      if (o.machine) h.expect(o.machine.dir === dir, `left stick ${name} (${o.machine.dir})`);
      await p.eval(`__e2e.setPad({}, [0, 0])`);
      await p.pump(4);
    }
    await p.eval(`__e2e.setPad({}, [0.3, 0.2])`);
    await p.pump(6);
    o = await h.check('stick-deadzone');
    await p.eval(`__e2e.setPad({}, [0, 0])`);
    await h.padPress(PAD.START);
    o = await h.check('start-pauses');
    h.expect(barOf(o) === 'paused', 'gamepad Start in play pauses');
    await h.padPress(PAD.START);
    o = await h.check('start-resumes');
    h.expect(barOf(o) === 'play', 'gamepad Start resumes');
    await h.padPress(PAD.B);
    o = await h.check('b-pauses');
    h.expect(barOf(o) === 'paused', 'gamepad B in play pauses');
    await h.padPress(PAD.A);
    o = await h.check('a-resumes');
    h.expect(barOf(o) === 'play', 'gamepad A resumes');
    await h.padPress(PAD.START);
    await h.padPress(PAD.B);
    o = await h.check('b-paused');
    h.expect(barOf(o) === 'paused' && lsOps(o, 'pellet80.pac.resume').includes('set'), 'gamepad B while paused stays paused and saves');
    await p.click('#quitBtn');
    await p.click('#quitBtn');
    await p.pump(10);
    await h.padPress(PAD.A);
    o = await h.check('a-continues');
    h.expect(barOf(o) === 'paused', 'gamepad A on the title continues the saved game');
    await h.padPress(PAD.A);
    await p.pump(30);
    await h.pauseQuitTwice();
    await h.padPress(PAD.X);
    await p.pump(40);
    await h.padPress(PAD.X);
    await p.pump(40);
    await h.padPress(PAD.Y);
    o = await h.check('y-armed');
    h.expect(/Tap 2P again/.test(o.dom.toast || ''), `gamepad Y over a save warns: ${o.dom.toast}`);
    await h.padPress(PAD.Y);
    await p.pump(150);
    o = await h.check('y-2p');
    h.expect(barOf(o) === 'play', 'gamepad Y twice starts 2P');
    if (o.machine) h.expect(o.machine.players === 2, `two players (${o.machine.players})`);
    // under SETTINGS the pad is ignored; in test mode Start / Y are the raw start switches and the D-pad a press
    await h.pauseQuitTwice();
    await h.openSettings();
    await h.setSetting('TEST BUTTONS', 'ON');
    await h.padPress(PAD.X);
    await h.padPress(PAD.START);
    await p.pump(40);
    o = await h.check('pad-under-settings');
    h.expect(o.dom.settings !== null, 'gamepad X / Start under SETTINGS: SETTINGS stays open');
    if (o.machine) h.expect(o.machine.credits === 0 && !o.machine.inGame, `gamepad ignored under SETTINGS (credits ${o.machine.credits})`);
    await h.settingsDone();
    await h.touchButton('#testBtn');
    await p.pump(240);
    await p.eval(`__e2e.setPad({ ${PAD.START}: true, ${PAD.Y}: true })`);
    await p.pump(10);
    o = await h.check('test-starts-held', { in1: await h.mval('window.machine.board.io.in1') });
    h.expect(barOf(o) === 'test', 'still in test mode with both starts held');
    if (o.machine) h.expect((o.extra.in1 & 0x60) === 0, `gamepad Start + Y hold both raw start switches (IN1 ${o.extra.in1})`);
    await p.eval(`__e2e.setPad({ ${PAD.START}: false, ${PAD.Y}: false })`);
    await p.pump(12);
    o = await h.check('test-starts-released', { in1: await h.mval('window.machine.board.io.in1') });
    if (o.machine) h.expect((o.extra.in1 & 0x60) === 0x60, `released (IN1 ${o.extra.in1})`);
    await p.eval(`__e2e.setPad({ ${PAD.RIGHT}: true })`);
    await p.pump(4);
    o = await h.check('test-dpad-held');
    if (o.machine) h.expect(o.machine.dir === 3, `gamepad D-pad right in test mode (${o.machine.dir})`);
    await p.eval(`__e2e.setPad({ ${PAD.RIGHT}: false })`);
    await p.pump(12);
    o = await h.check('test-dpad-released');
    if (o.machine) h.expect(o.machine.dir === -1, `released D-pad lets go in test mode (${o.machine.dir})`);
    await h.touchButton('#testBtn');
    await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 1500);
    await p.eval(`__e2e.setPad({ ${PAD.LEFT}: true })`);
    await p.pump(4);
    await p.eval('__e2e.disconnectPad()');
    await p.pump(4);
    o = await h.check('disconnected');

    // ---- the screens with the pad alone (src/app/menu.ts): the picker, SETTINGS with its list of values, MANAGE ROMS.
    // Nothing here presses a control that opens a file chooser or a download: whether one opens would depend on the
    // user activation a CDP click left in real time. Super Pac-Man's zip comes in through the harness, as the file
    // chooser's files do.
    if (!existsSync(ctx.roms.superpac)) {
      h.expect(false, 'the gamepad section needs superpac.zip for the list of values');
      return;
    }
    const focus = () => p.eval(FOCUS);
    await h.importRoms('superpac');
    await p.eval('__e2e.connectPad()');
    await p.pump(2);
    await h.padPress(PAD.B);
    o = await h.check('menu-picker', { focus: await focus() });
    h.expect(o.dom.picker && o.extra.focus.id === 'pickPac' && o.extra.focus.shown,
      `pad B opens the picker with the focus on the game played last (${JSON.stringify(o.extra.focus)})`);
    await h.padPress(PAD.DOWN);
    o = await h.check('menu-picker-resume', { focus: await focus() });
    h.expect(/^CONT · LVL \d+ SAVED$/.test(o.extra.focus.text), `pad down moves to the saved game's CONT (${o.extra.focus.text})`);
    await h.padPress(PAD.DOWN);
    o = await h.check('menu-picker-down', { focus: await focus() });
    h.expect(o.extra.focus.id === 'pickMs', `pad down moves to the next card (${o.extra.focus.id})`);
    await h.padPress(PAD.DOWN);
    await h.padPress(PAD.DOWN);
    await h.keyPress('ArrowUp');
    await h.keyPress('ArrowDown');
    o = await h.check('menu-picker-keys', { focus: await focus() });
    h.expect(o.extra.focus.id === 'pickSuper', `the D-pad and the arrow keys move the same focus (${o.extra.focus.id})`);
    await h.padPress(PAD.A);
    o = await h.check('menu-picked', { focus: await focus() });
    h.expect(!o.dom.picker && barOf(o) === 'boot' && o.extra.focus.screen === null,
      `pad A on a card picks its game (${barOf(o)}, ${o.machine?.kind})`);
    await p.pump(30);
    await h.padPress(PAD.A);
    await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 1500);
    await h.padPress(PAD.R1);
    o = await h.check('menu-settings', { focus: await focus() });
    h.expect(o.dom.settings && o.extra.focus.screen === 'dip' && /\bval\b/.test(o.extra.focus.cls || ''),
      `pad R1 opens SETTINGS with the focus on the first row's value (${JSON.stringify(o.extra.focus)})`);
    const firstRow = o.extra.focus.row, firstValue = o.extra.focus.text;
    await h.padPress(PAD.A);
    o = await h.check('menu-value', { focus: await focus() });
    h.expect(o.extra.focus.row === firstRow && o.extra.focus.text !== firstValue,
      `pad A changes the value (${firstValue} to ${o.extra.focus.text})`);
    for (let k = 0; k < 40 && (await focus()).row !== 'help-spRank'; k++) await h.padPress(PAD.DOWN);
    o = await h.check('menu-difficulty', { focus: await focus() });
    h.expect(o.extra.focus.row === 'help-spRank' && /\bval\b/.test(o.extra.focus.cls || ''),
      `down the value buttons to DIFFICULTY (${JSON.stringify(o.extra.focus)})`);
    const rank = o.extra.focus.text;
    await h.padPress(PAD.A);
    o = await h.check('menu-list-open', { focus: await focus() });
    h.expect(o.extra.focus.list && o.extra.focus.inList && /\bon\b/.test(o.extra.focus.cls || ''),
      `pad A opens the list with the focus on the value in use (${JSON.stringify(o.extra.focus)})`);
    await h.padPress(PAD.DOWN);
    await h.padPress(PAD.A);
    o = await h.check('menu-list-pick', { focus: await focus() });
    h.expect(!o.extra.focus.list && o.extra.focus.row === 'help-spRank' && o.extra.focus.text !== rank,
      `pad A takes a value from the list and the focus goes back to its row (${rank} to ${o.extra.focus.text})`);
    await h.padPress(PAD.A);
    await h.padPress(PAD.B);
    o = await h.check('menu-list-back', { focus: await focus() });
    h.expect(o.dom.settings && !o.extra.focus.list && o.extra.focus.row === 'help-spRank' && /\bval\b/.test(o.extra.focus.cls || ''),
      `pad B closes the list first, the focus back on its value (${JSON.stringify(o.extra.focus)})`);
    await h.padPress(PAD.B);
    o = await h.check('menu-settings-back', { focus: await focus() });
    h.expect(!o.dom.settings && o.extra.focus.screen === null, 'pad B then closes SETTINGS and the focus with it');
    // a held direction: one step at once, the next after the delay, then steadily, none after the release
    await h.padPress(PAD.R1);
    await p.eval('window.__menuMoves = 0; document.addEventListener(\'focusin\', () => { window.__menuMoves++; })');
    const moves = () => p.eval('window.__menuMoves');
    await p.eval(`__e2e.setPad({ ${PAD.DOWN}: true })`);
    const counts = [];
    for (const n of [1, 22, 3, 24]) {
      await p.pump(n);
      counts.push(await moves());
    }
    await p.eval(`__e2e.setPad({ ${PAD.DOWN}: false })`);
    await p.pump(30);
    counts.push(await moves());
    o = await h.check('menu-repeat', { moves: counts, focus: await focus() });
    h.expect(counts[0] === 1 && counts[1] === 1 && counts[2] === 2 && counts[3] === 5 && counts[4] === 5,
      `a held direction repeats after a delay, then steadily, and stops when let go (moves ${counts.join(',')} at ticks 1, 23, 26, 50 and after)`);
    await h.padPress(PAD.B);
    // L1 is QUIT while a game is paused, and asks twice
    await h.padPress(PAD.X);
    await p.pump(60);
    await h.padPress(PAD.START);
    await p.pump(120);
    await h.padPress(PAD.START);
    o = await h.check('menu-paused');
    h.expect(barOf(o) === 'paused', `Start pauses the game (${barOf(o)})`);
    await h.padPress(PAD.L1);
    o = await h.check('menu-quit-armed');
    h.expect(barOf(o) === 'paused' && o.dom.bar.quitBtn.text === 'QUIT?', `the first L1 arms QUIT (${o.dom.bar.quitBtn.text})`);
    await h.padPress(PAD.L1);
    await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 1500);
    o = await h.check('menu-quit');
    h.expect(barOf(o) === 'attract', `the second L1 quits to the title screen (${barOf(o)})`);
    // a two-step confirm on MANAGE ROMS: REMOVE, pressed twice
    await h.padPress(PAD.B);
    o = await h.check('menu-picker-again', { focus: await focus() });
    h.expect(o.extra.focus.id === 'pickSuper', `the picker opens on the game played last (${o.extra.focus.id})`);
    for (let k = 0; k < 12; k++) {
      const f = await focus();
      if (f.id === 'manageBtn') break;
      await h.padPress(f.id === 'importBtn' || f.id === 'byoHelpBtn' ? PAD.RIGHT : PAD.DOWN);
    }
    o = await h.check('menu-roms-button', { focus: await focus() });
    h.expect(o.extra.focus.id === 'manageBtn', `down and right to ROMS (${o.extra.focus.id})`);
    await h.padPress(PAD.A);
    o = await h.check('menu-roms', { focus: await focus() });
    h.expect(o.dom.roms && o.extra.focus.screen === 'roms' && o.extra.focus.text === 'REMOVE',
      `pad A opens MANAGE ROMS with the focus on the first REMOVE (${JSON.stringify(o.extra.focus)})`);
    const removeAt = o.extra.focus.index;
    await h.padPress(PAD.A);
    o = await h.check('menu-remove-armed', { focus: await focus() });
    h.expect(o.extra.focus.text === 'REMOVE?' && o.extra.focus.index === removeAt,
      `the first A arms REMOVE, drawn again with the focus still on it (${JSON.stringify(o.extra.focus)})`);
    await h.padPress(PAD.A);
    await p.waitFor(`/REMOVED PAC-MAN ROMS/.test(document.getElementById('roms').textContent)`, 10000, 'the removal');
    await p.pump(2);
    o = await h.check('menu-removed', { focus: await focus() });
    h.expect(o.extra.focus.screen === 'roms' && o.extra.focus.index >= 0,
      `the second A removes the game's ROMs, and the focus stays on the screen (${JSON.stringify(o.extra.focus)})`);
    await h.padPress(PAD.B);
    o = await h.check('menu-roms-back', { focus: await focus() });
    h.expect(!o.dom.roms && o.dom.picker && o.extra.focus.id === 'manageBtn',
      `pad B closes MANAGE ROMS and the focus goes back to ROMS (${o.extra.focus.id})`);
    // a touch takes the focus away
    await p.tap('#pickHead');
    await p.pump(2);
    o = await h.check('menu-touch', { focus: await focus() });
    h.expect(!o.extra.focus.shown, 'a touch hides the focus');
  },

  // ------------------------------------------------------------------ SETTINGS, test mode, rack test, high score, haptics
  async settings(p, ctx) {
    const h = helpers(p, ctx);
    await p.load();
    await h.importRoms('pacman');
    await h.pickAndSkip('pacman');
    await p.pump(30);
    await h.openSettings();
    let o = await h.check('open', {}, { shot: true });
    h.expect(o.dom.settings && /^SETTINGS/.test(o.dom.settings), 'SET opens SETTINGS');
    // every ? opens its help, again closes it
    const asks = await p.eval(`document.querySelectorAll('#dip .ask').length`);
    for (let k = 0; k < asks; k++) await p.click(`#dip .row:nth-of-type(${k + 1}) .ask`);
    o = await h.check('help-all');
    h.expect(o.dom.settingsOpenHelp.length === asks, `every ? opened its help (${o.dom.settingsOpenHelp.length}/${asks})`);
    for (let k = 0; k < asks; k++) await p.click(`#dip .row:nth-of-type(${k + 1}) .ask`);
    o = await h.check('help-none');
    h.expect(o.dom.settingsOpenHelp.length === 0, 'every ? closes its help again');
    // every row: step through all its values back to the start
    const labels = await p.eval(`[...document.querySelectorAll('#dip .row .label')].map((l) => l.textContent.replace(/ \\*$/, '')).filter((l) => l !== 'HIGH SCORE')`);
    const cycles = {};
    for (const label of labels) {
      const first = await h.settingValue(label);
      const seen = [first];
      for (let k = 0; k < 16; k++) {
        const v = await h.clickSetting(label);
        if (v === first) break;
        seen.push(v);
      }
      cycles[label] = seen;
    }
    o = await h.check('cycled', { cycles });
    h.expect(labels.every((l) => cycles[l].length >= 2), 'every row has at least two values');
    // the ones the rest of the walk needs
    await h.setSetting('COINAGE', 'FREE PLAY');
    await h.setSetting('TEST BUTTONS', 'ON');
    await h.setSetting('RACK TEST', 'FITTED');
    // the scanlines: CRT SCANLINES ON on builds before SCREEN EFFECT, SCANLINES since; one step from OFF either way
    const crt = await h.clickSettingKey('crt');
    h.expect(crt === 'ON' || crt === 'SCANLINES', `one step from OFF turns the scanlines on (${crt})`);
    await h.clickSetting('VOLUME');
    const volume = await h.settingValue('VOLUME');
    o = await h.check('changed', { volume });
    await h.settingsDone();
    o = await h.check('done', {}, { shot: true });
    h.expect(o.dom.settings === null && /crt/.test(o.dom.body.cls), 'DONE closes SETTINGS; CRT applies at once');
    h.expect(shown(o, 'testBtn'), 'TEST BUTTONS ON shows TEST on the title');
    const stored = o.ls['pellet80.settings'];
    // settings persist across a reload; free play needs the reset
    await p.reload();
    await h.pickAndSkip('pacman');
    await p.pump(30);
    o = await h.check('reload-freeplay', {}, { shot: true });
    h.expect(o.ls['pellet80.settings'] === stored, 'settings persist across a reload');
    h.expect(!shown(o, 'coinBtn') && !o.dom.bar.p1Btn.disabled, 'FREE PLAY after power-on: no COIN, 1P enabled');
    if (o.machine) h.expect(o.machine.credits === -1, `free play credits (${o.machine.credits})`);
    await h.openSettings();
    o = await h.check('reload-settings');
    h.expect((await h.settingValue('COINAGE')) === 'FREE PLAY' && (await h.settingValue('VOLUME')) === volume, 'SETTINGS show the stored values after a reload');
    o = await h.check('settings-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.settings === null, 'Back closes SETTINGS (true)');

    // TEST switch: into test mode, its inputs, Back, SETTINGS from test mode, out again
    await h.touchButton('#testBtn');
    await p.pump(240);
    o = await h.check('test-mode', {}, { shot: true });
    h.expect(barOf(o) === 'test' && o.dom.bar.testBtn.pressed === 'true', 'TEST enters test mode');
    h.expect(shown(o, 'coinBtn') && shown(o, 'p1Btn') && shown(o, 'p2Btn'), 'test mode shows COIN, 1P, 2P');
    await h.touchButton('#p1Btn', 12);
    await h.touchButton('#coinBtn', 6);
    await h.swipeMaze(-70, 0);
    await p.pump(4);
    o = await h.check('test-inputs');
    if (o.machine) h.expect(o.machine.dir === 1, `swipe in test mode presses left (${o.machine.dir})`);
    await p.pump(10);
    o = await h.check('test-pulse-released');
    if (o.machine) h.expect(o.machine.dir === -1, `the test-mode press is let go after 8 frames (${o.machine.dir})`);
    o = await h.check('test-back', { back: await h.back() });
    h.expect(o.extra.back === false && barOf(o) === 'test', 'Back in test mode returns false');
    await h.openSettings();
    o = await h.check('test-settings', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.settings === null, 'SETTINGS from test mode, closed by Back');
    await h.touchButton('#testBtn');
    const back = await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 1500);
    o = await h.check('test-off', { ticks: back });
    h.expect(back >= 0 && barOf(o) === 'attract' && o.dom.bar.testBtn.pressed === 'false', `TEST off returns to the title (${back} ticks)`);

    // RACK TEST: SKIP and R skip the level
    await h.touchButton('#p1Btn');
    await p.pump(280);   // the rack-test switch is read only once play proper starts (after READY!)
    o = await h.check('rack-play');
    h.expect(shown(o, 'rackBtn'), 'SKIP shows in play with RACK TEST fitted');
    await h.touchButton('#rackBtn');
    await p.pump(400);
    o = await h.check('rack-skip-button', {}, { shot: true });
    if (o.machine) h.expect(o.machine.level === 2, `SKIP goes to level 2 (${o.machine.level})`);
    await h.keyPress('r');
    await p.pump(1000);   // level 2 ends in Pac-Man's first intermission before level 3 starts
    o = await h.check('rack-skip-key', {}, { shot: true });
    if (o.machine) h.expect(o.machine.level === 3, `R goes to level 3 (${o.machine.level})`);
    // haptics: synthetic RAM writes at the bytes src/haptics.ts reads (dev builds only)
    if (await h.dev()) {
      await p.pump(200);
      const inMaze = await h.mval('window.machine.inMaze');
      for (const [addr, val, mode] of [[0x4ebc, 0x08, 'or'], [0x4ebc, 0x04, 'or'], [0x4e9c, 0x01, 'or'], [0x4da6, 0x01, 'set']]) {
        await p.eval(`__e2e.poke(${addr}, ${val}, '${mode}')`);
        await p.pump(30);
      }
      o = await h.check('haptics-synthetic', { inMaze });
      h.expect(inMaze, 'in the maze for the synthetic haptics');
      const v = vibs(o);
      h.expect(v.includes('30') && v.includes('18') && v.includes('[25,50,40]') && v.includes('[18,22,34]'), `ghost, fruit, extra life and power pellet buzz: ${v}`);
    }
    // mute
    await p.click('#muteBtn');
    o = await h.check('muted');
    h.expect(o.dom.bar.muteBtn.text === 'MUTED' && o.ls['pellet80.muted'] === '1', 'SOUND mutes (stored)');
    await p.click('#muteBtn');
    o = await h.check('unmuted');
    h.expect(o.dom.bar.muteBtn.text === 'SOUND' && o.ls['pellet80.muted'] === '0', 'SOUND unmutes');

    // high score: RESET in SETTINGS (two taps, lapses), then SAVE HIGH SCORE OFF and ON
    const n = await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 9000);
    o = await h.check('gameover', { ticks: n });
    h.expect(Number(o.ls['pellet80.high']) > 0, `high score stored (${o.ls['pellet80.high']})`);
    await h.openSettings();
    await h.clickSetting('HIGH SCORE');
    o = await h.check('reset-armed', { v: await h.settingValue('HIGH SCORE') });
    h.expect(o.extra.v === 'RESET?', `RESET arms (${o.extra.v})`);
    await p.pump(190);
    o = await h.check('reset-lapsed', { v: await h.settingValue('HIGH SCORE') });
    h.expect(o.extra.v === 'RESET', `RESET? lapses (${o.extra.v})`);
    await h.clickSetting('HIGH SCORE');
    await h.clickSetting('HIGH SCORE');
    o = await h.check('reset-done', { v: await h.settingValue('HIGH SCORE') });
    h.expect(o.extra.v === '0' && !('pellet80.high' in o.ls), `RESET clears the high score (${o.extra.v})`);
    if (o.machine) h.expect(o.machine.high === 0, 'RESET clears the running high score');
    await h.setSetting('SAVE HIGH SCORE', 'OFF');
    await h.settingsDone();
    await h.touchButton('#p1Btn');
    await p.pump(200);
    await p.key('ArrowLeft');
    const n2 = await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 9000);
    o = await h.check('savehigh-off-gameover', { ticks: n2 });
    h.expect(!('pellet80.high' in o.ls), 'SAVE HIGH SCORE OFF: nothing stored');
    await h.openSettings();
    await h.setSetting('SAVE HIGH SCORE', 'ON');
    o = await h.check('savehigh-on');
    if (o.machine && o.machine.high > 0) h.expect(Number(o.ls['pellet80.high']) === o.machine.high, 'SAVE HIGH SCORE ON stores the running high score');
    await h.settingsDone();
    await p.reload();
    await h.pickAndSkip('pacman');
    o = await h.check('high-after-reload', {}, { shot: true });
    if (o.machine) h.expect(o.machine.high === Number(o.ls['pellet80.high'] || 0), `the stored high score comes back after power-on (${o.machine.high})`);
  },

  // ------------------------------------------------------------------ Ms. Pac-Man: intermission, deaths, switching games
  async mspac(p, ctx) {
    const h = helpers(p, ctx);
    await p.load();
    await h.importRoms('mspacman');
    await p.eval('__e2e.connectPad()');
    await h.pick('mspac');
    let o = await h.check('boot');
    await p.pump(40);
    await h.padPress(PAD.START);
    o = await h.check('skip-start', {}, { shot: true });
    h.expect(barOf(o) === 'attract', 'gamepad Start skips the Ms. Pac-Man self-test');
    await h.openSettings();
    const msSpeedup = await h.speedupRows();
    o = await h.check('settings-ms', { speedup: msSpeedup });
    h.expect(msSpeedup.length === 1 && msSpeedup[0].game === 'MS. PAC-MAN', `SETTINGS shows only this game's SPEEDUP row (${JSON.stringify(msSpeedup)})`);
    await h.setSetting('RACK TEST', 'FITTED');
    await h.setSetting(msSpeedup[0]?.label ?? 'SPEEDUP', 'FAST');
    await h.settingsDone();
    await p.click('#gameBtn');
    await h.pickAndSkip('mspac');
    await p.click('#coinBtn');
    await p.pump(40);
    await p.click('#p1Btn');
    await p.pump(280);   // past READY!: the rack-test switch is read only in play proper
    o = await h.check('play', {}, { shot: true });
    h.expect(barOf(o) === 'play', 'Ms. Pac-Man game running');
    // SKIP twice: level 2 ends in the first intermission (which sets the death flag for a frame: no buzz)
    await h.touchButton('#rackBtn');
    await p.pump(420);
    o = await h.check('level2');
    if (o.machine) h.expect(o.machine.level === 2, `SKIP to level 2 (${o.machine.level})`);
    await h.touchButton('#rackBtn');
    // Watch every frame (inside the page, so no checkpoint drains the vibration log in between): the ticks spent
    // out of the maze in the cutscene, and those on which the death flag 0x4DA5 was set then.
    const watch = (n) => p.eval(`(() => {
      const r = { cutscene: 0, deathFlag: 0 };
      for (let k = 0; k < ${n}; k++) {
        __e2e.pump(1);
        const m = window.machine;
        if (!m) continue;
        if (m.playing && !m.inMaze) { r.cutscene++; if (m.board.mem[0x4da5]) r.deathFlag++; }
      }
      return r;
    })()`);
    const w1 = await watch(300);
    if (ctx.shots) await p.screenshot(path.join(ctx.shots, `${ctx.tag}-${ctx.section}-intermission.png`));
    const w2 = await watch(600);
    const cutscene = w1.cutscene + w2.cutscene, deathFlag = w1.deathFlag + w2.deathFlag;
    o = await h.check('after-intermission', { cutscene, deathFlag });
    if (o.machine) {
      h.expect(cutscene > 100, `reached the first intermission (${cutscene} ticks out of the maze)`);
      h.expect(o.machine.level === 3, `after the intermission: level 3 (${o.machine.level})`);
    }
    h.expect(!vibs(o).includes('250'), `no death buzz from the level end or the intermission: ${vibs(o)}`);
    const n = await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 12000);
    o = await h.check('gameover', { ticks: n });
    h.expect(vibs(o).filter((v) => v === '250').length >= 1, `deaths buzz: ${vibs(o)}`);
    await p.click('#gameBtn');
    await h.importRoms('pacplus');
    o = await h.check('picker-switch');
    await h.pick('pacplus');
    await p.pump(20);
    await h.padPress(PAD.A);
    o = await h.check('switched-to-plus', {}, { shot: true });
    h.expect(barOf(o) === 'attract', 'switched to Pac-Man Plus');
    if (o.machine) h.expect(o.machine.kind === 'pacplus', 'board kind pacplus');
  },

  // ------------------------------------------------------------------ Pac-Man Plus
  async pacplus(p, ctx) {
    const h = helpers(p, ctx);
    await p.load();
    await h.importRoms('pacplus');
    const picker = await h.check('plus-only');
    h.expect(picker.dom.picker.picks.pacman.tag === 'TAP TO IMPORT .ZIP',
      'the sound PROM shared with Plus and Jr. does not mark Pac-Man as incomplete');
    await h.pick('pacplus');
    await p.pump(30);
    // the clicked picker button can keep focus until Chrome's next real frame, and Enter on a button is ignored
    await p.eval('document.activeElement && document.activeElement.blur()');
    await p.key('Enter');
    await p.pump(5);
    let o = await h.check('title', {}, { shot: true });
    h.expect(barOf(o) === 'attract', 'Pac-Man Plus title');
    await h.openSettings();
    const plusSpeedup = await h.speedupRows();
    o = await h.check('settings-plus', { speedup: plusSpeedup });
    h.expect(plusSpeedup.length === 1 && plusSpeedup[0].game === 'PAC-MAN PLUS', `Pac-Man Plus SPEEDUP row (${JSON.stringify(plusSpeedup)})`);
    await h.setSetting(plusSpeedup[0]?.label ?? 'SPEEDUP', 'FAST');
    await h.settingsDone();
    await h.keyPress('5');
    await p.pump(40);
    await h.keyPress('1');
    await p.pump(200);
    o = await h.check('play', {}, { shot: true });
    h.expect(barOf(o) === 'play', 'Pac-Man Plus game running');
    for (const [k, d] of [['ArrowUp', 0], ['a', 1], ['ArrowDown', 2], ['d', 3]]) {
      await p.key(k);
      await p.pump(40);
      o = await h.check(`steer-${k}`);
      if (o.machine) h.expect(o.machine.dir === d, `${k} steers (${o.machine.dir})`);
    }
    await p.pump(250);
    await p.click('#pauseBtn');
    o = await h.check('paused');
    h.expect(lsOps(o, 'pellet80.pacplus.resume').includes('set'), 'Pac-Man Plus game saved');
    await p.click('#quitBtn');
    await p.click('#quitBtn');
    await p.pump(5);
    await h.touchButton('#contBtn');
    o = await h.check('cont', { exact: await p.eval(`window.machine ? JSON.stringify(window.machine.snapshot()) === JSON.stringify(JSON.parse(localStorage.getItem('pellet80.pacplus.resume')).snap) : null`) });
    if (o.machine) h.expect(o.extra.exact === true, 'Pac-Man Plus CONT restores the exact frame');
    await p.click('#pauseBtn');
    const n = await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 12000);
    o = await h.check('gameover', { ticks: n }, { shot: true });
    h.expect(n > 0 && !o.ls['pellet80.pacplus.resume'], 'Pac-Man Plus GAME OVER drops the save');
  },
};

// ------------------------------------------------------------------ layout, per viewport (fresh profile each)
export const LAYOUTS = ['phone', 'short', 'phoneLand', 'tablet'];
export async function layout(p, ctx, vpName, VIEWPORTS) {
  const h = helpers(p, ctx);
  await p.load();
  let o = await h.check(`${vpName}-picker`, {}, { shot: true });
  await h.importRoms('pacman');
  await h.pickAndSkip('pacman');
  await p.pump(30);
  o = await h.check(`${vpName}-title`, {}, { shot: true });
  h.expect(o.dom.layout.canvas[2] > 100, `${vpName}: canvas laid out (${o.dom.layout.canvas})`);
  const defaultPad = o.dom.body.pad;
  const v = VIEWPORTS[vpName];
  h.expect(defaultPad === (Math.min(v.width, v.height) >= 600 ? 'right' : 'center'), `${vpName}: default PAD ${defaultPad}`);
  h.expect(bridge(o, 'gesture').length > 0, `${vpName}: gesture exclusion sent`);
  await h.keyPress('5');
  await p.pump(40);
  await h.keyPress('1');
  await p.pump(160);
  o = await h.check(`${vpName}-play`, {}, { shot: true });
  for (let k = 0; k < 4; k++) {
    await h.pauseQuitTwice();
    await h.openSettings();
    const pad = await h.clickSetting('PAD');
    await h.settingsDone();
    await p.pump(5);
    o = await h.check(`${vpName}-pad-${pad}-title`, { pad }, { shot: true });
    h.expect(pad === 'HIDDEN' ? o.dom.dpad.rect[2] === 0 : o.dom.dpad.rect[2] > 0, `${vpName}: PAD ${pad} shows the D-pad accordingly`);
    await h.keyPress('5');
    await p.pump(40);
    await h.touchButton('#p1Btn');   // a game is saved by now: the first 1P only warns, the second starts
    await h.touchButton('#p1Btn');
    await p.pump(150);
    o = await h.check(`${vpName}-pad-${pad}-play`, { pad }, { shot: true });
    h.expect(barOf(o) === 'play', `${vpName}: PAD ${pad}: a game runs`);
    if (pad !== 'HIDDEN') {
      // the D-pad where this PAD setting put it: hold left, slide to up, let go
      const [lx, ly] = await p.center('.dpad [data-dir="1"]');
      const [ux, uy] = await p.center('.dpad [data-dir="0"]');
      await p.touchStart(lx, ly);
      await p.pump(6);
      o = await h.check(`${vpName}-pad-${pad}-dpad-left`);
      h.expect(o.dom.dpad.on.join() === '1', `${vpName}: PAD ${pad}: D-pad left lit (${o.dom.dpad.on})`);
      if (o.machine) h.expect(o.machine.dir === 1, `${vpName}: PAD ${pad}: D-pad steers left (${o.machine.dir})`);
      await p.touchMove(ux, uy);
      await p.pump(6);
      await p.touchEnd();
      await p.pump(2);
      o = await h.check(`${vpName}-pad-${pad}-dpad-up`);
      h.expect(o.dom.dpad.on.length === 0, `${vpName}: PAD ${pad}: D-pad unlit after release`);
      if (o.machine) h.expect(o.machine.dir === 0, `${vpName}: PAD ${pad}: sliding to up steers up (${o.machine.dir})`);
    }
  }
  // a live resize to the other orientation and back
  await p.setViewport({ ...v, width: v.height, height: v.width }, true);
  await p.pump(5);
  o = await h.check(`${vpName}-rotated`, {}, { shot: true });
  await p.setViewport(v, true);
  await p.pump(5);
  o = await h.check(`${vpName}-rotated-back`);
}
