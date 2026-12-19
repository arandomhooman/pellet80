// The walk's sections for the Super Pac-Man board's games: Super Pac-Man (its Namco and Midway versions) and Pac & Pal.
// ROM import, the reset pause of QUIT and of a skipped self-test, play with the D-pad, swipes, keys and a gamepad, the
// game's button by touch, key X and gamepad A (and two fingers at once), saved games and the VERSION row, GAME OVER and
// the high score, SETTINGS (and, for all five games, its blocks, headings and * marks), test mode and 2P ORIENTATION,
// the game events' buzzes, sound and mute, switching between all five games, and the button's place in every
// viewport and PAD setting. run.mjs runs these on build B only, twice
// (HEAD_ONLY): build A may not have what they check.
//
// Tick = one board video frame. Calibration: the self-test is 395 frames (Super Pac-Man) or 804 (Pac & Pal); a hidden
// run takes 24 per tick (Machine.hiddenBatch), so a skipped self-test ends about 16 or 33 ticks after the tap.
import { PAD, barOf, bridge, helpers, lsOps, shown, vibs } from './walk.mjs';

const BAR_IDS = ['gameBtn', 'testBtn', 'rackBtn', 'quitBtn', 'coinBtn', 'p1Btn', 'p2Btn', 'contBtn', 'setBtn', 'muteBtn', 'pauseBtn'];
const SAVE = (k) => `pellet80.${k}.resume`;
const HIGH = (k) => `pellet80.${k}.high`;
const TABLE = (k) => `pellet80.${k}.table`;
const LABEL = { superpac: 'SPEED', pacnpal: 'FIRE' };
const NAME = { superpac: 'SUPER PAC-MAN', pacnpal: 'PAC & PAL' };
/** The bar's buttons on show, by id. */
const barShown = (o) => BAR_IDS.filter((id) => shown(o, id)).join();
const isOn = (o) => !!o.dom.fire?.on;

/** The walk's helpers plus the ones these games need. */
function mh(p, ctx) {
  const h = helpers(p, ctx);
  const x = {
    untilBar: (mode, max) => p.pumpUntil(`() => document.body.dataset.bar === '${mode}'`, max),
    /** Pick a game whose ROMs are all imported, and skip its self-test with a tap: the title after the hidden run. */
    async pickSkip(game) {
      await h.pick(game);
      await p.pump(30);
      await p.tap('#screen');
      return x.untilBar('attract', 200);
    },
    /** COIN (one per player) and 1P / 2P by touch (twice over a saved game), into play proper. */
    async startGame(players = 1, playTicks = 300) {
      for (let k = 0; k < players; k++) {
        await h.touchButton('#coinBtn');
        await p.pump(20);
      }
      const btn = players === 2 ? '#p2Btn' : '#p1Btn';
      await h.touchButton(btn);
      if ((await p.eval('document.body.dataset.bar')) === 'attract') await h.touchButton(btn);
      await p.pump(playTicks);
    },
    /** Hold the on-screen game button for `ticks`, checkpoint while held, let go; returns [held, released]. */
    async holdFire(label, ticks = 6) {
      const [fx, fy] = await p.center('#fire');
      await p.touchStart(fx, fy);
      await p.pump(ticks);
      const held = await h.check(`${label}-held`);
      await p.touchEnd();
      await p.pump(2);
      const released = await h.check(`${label}-released`);
      return [held, released];
    },
    /** The reset pause: the second QUIT tap (`mode` 'quit'), or a tap that skips the self-test ('skip'), then the title.
     *  Meanwhile the screen is black under the power-on bar (only SOUND), no sound frame is posted, and with `tries` a
     *  second QUIT, a tap, COIN (key 5, gamepad X), the stick (arrow key, D-pad, gamepad), the game button and gamepad
     *  A / Start all leave the board alone. Dev builds: the machine on its boot frame equals the one-call run's. */
    async resetPause(label, mode, { tries = false } = {}) {
      const dev = await h.dev();
      const ref = dev ? await p.eval(`__e2e.bootReference('${mode}')`) : null;
      if (dev) await p.eval('__e2e.watchBoot()');
      const quitAt = mode === 'quit' ? await p.center('#quitBtn') : null;
      if (mode === 'quit') await p.click(quitAt);
      else await p.tap('#screen');
      await p.pump(1);
      let o = await h.check(`${label}-black`, { black: await p.eval('__e2e.canvasBlack()') }, { shot: true });
      const frames0 = o.n15xx?.frames ?? 0;
      h.expect(barOf(o) === 'boot' && o.extra.black, `${label}: the screen goes black under the power-on bar (${barOf(o)}, black ${o.extra.black})`);
      h.expect(barShown(o) === 'muteBtn', `${label}: only SOUND on the bar meanwhile (${barShown(o)})`);
      if (tries) {
        if (quitAt) await p.click(quitAt);
        await p.tap('#screen');
        await p.key('5');
        await p.key('ArrowLeft');
        await p.key('x', { up: false });
        const dpad = await p.eval(`!document.body.classList.contains('nopad')`);
        const [dx, dy] = dpad ? await p.center('.dpad [data-dir="1"]') : [0, 0];
        const [fx, fy] = await p.center('#fire');
        if (dpad) await p.touches('touchStart', [{ x: dx, y: dy, id: 1 }]);
        await p.touches('touchStart', [...(dpad ? [{ x: dx, y: dy, id: 1 }] : []), { x: fx, y: fy, id: 2 }]);
        await p.eval(`__e2e.setPad({ ${PAD.X}: true, ${PAD.A}: true, ${PAD.START}: true, ${PAD.LEFT}: true })`);
        await p.pump(1);
        o = await h.check(`${label}-tries`, { black: await p.eval('__e2e.canvasBlack()') });
        await p.eval(`__e2e.setPad({ ${PAD.X}: false, ${PAD.A}: false, ${PAD.START}: false, ${PAD.LEFT}: false })`);
        await p.touchEnd();
        await p.key('x', { down: false });
        await p.pump(1);
        h.expect(barOf(o) === 'boot' && o.extra.black && barShown(o) === 'muteBtn' && o.dom.toast === null,
          `${label}: QUIT again, a tap, COIN (5, gamepad X), the stick (arrow key, D-pad, gamepad), the game button (touch, X) and gamepad A and Start change nothing: still black, power-on bar (${barOf(o)})`);
        if (o.machine) h.expect(o.machine.dir === -1 && !o.machine.button && !o.machine.booted,
          `${label}: the board's stick and button stay as the run found them (dir ${o.machine.dir}, button ${o.machine.button})`);
      }
      const n = await x.untilBar('attract', 200);
      o = await h.check(`${label}-title`, { ticks: n, same: dev ? (await p.eval('__e2e.bootSnapshot()')) === ref : null }, { shot: true });
      h.expect(n >= 0 && barOf(o) === 'attract', `${label}: the title shows ${n} ticks later`);
      h.expect((o.n15xx?.frames ?? 0) === frames0, `${label}: no sound frame while it ran (${frames0} then ${o.n15xx?.frames ?? 0})`);
      if (dev) h.expect(o.extra.same === true, `${label}: the machine on its boot frame equals the one-call ${mode === 'quit' ? 'power-on' : 'skip'}'s (whole snapshot)`);
      if (o.machine) h.expect(o.machine.credits === 0 && o.machine.dir === -1, `${label}: the title with no credits and the stick centred (${o.machine.credits}, ${o.machine.dir})`);
      // (dev builds) the first picture shown is the game's own, not the end of the self-test: not Super Pac-Man's
      // crosshatch (rows lit across the screen every 16 lines from top to bottom, 36 of them; its title has 8, the
      // edges of a box), and no start lamp lit with no credit (Pac & Pal)
      const first = await p.eval(`(() => {
        if (!window.machine) return null;
        const c = document.createElement('canvas');
        c.width = 224;
        c.height = 288;
        const g = c.getContext('2d');
        g.fillStyle = '#000';
        g.fillRect(0, 0, 224, 288);
        window.machine.render(g, false);
        const d = g.getImageData(0, 0, 224, 288).data;
        let lines = 0;
        for (let y = 0; y < 288; y++) {
          let lit = 0;
          for (let x = 0; x < 224; x++) if (d[(y * 224 + x) * 4] | d[(y * 224 + x) * 4 + 1] | d[(y * 224 + x) * 4 + 2]) lit++;
          if (lit > 224 * 0.8) lines++;
        }
        return { lines, lamps: window.machine.lamps.map(Number).join('') };
      })()`);
      if (first) h.expect(first.lines < 16 && first.lamps === '00',
        `${label}: the first picture is the title, with no self-test crosshatch and no start lamp lit (${first.lines} full-width lines, lamps ${first.lamps})`);
      return o;
    },
    /** PAUSE (if playing), arm QUIT, and its reset pause. */
    async quit(label, opts) {
      if ((await p.eval('document.body.dataset.bar')) === 'play') await p.click('#pauseBtn');
      await p.click('#quitBtn');
      return x.resetPause(label, 'quit', opts);
    },
    /** The SETTINGS rows' labels, with their * marks. */
    rows: () => p.eval(`[...document.querySelectorAll('#dip .row:not([hidden]) .label')].map((e) => e.textContent)`),
    /** How CLEAR ALL looks on MANAGE ROMS beside a REMOVE and the IMPORT ROM button. */
    clearAllLook: () => p.eval(`(() => {
      const b = document.querySelector('#roms .act.danger'), r = document.querySelector('#roms .rom-actions .danger');
      const i = document.querySelector('#roms .act:not(.danger)');
      if (!b || !r || !i) return null;
      const c = getComputedStyle(b), rc = getComputedStyle(r);
      return {
        text: b.textContent, color: c.color, border: c.borderTopColor, background: c.backgroundColor,
        removeColor: rc.color, removeBorder: rc.borderTopColor, width: b.offsetWidth, importWidth: i.offsetWidth,
        height: b.offsetHeight,
      };
    })()`),
    /** RESTART TO APPLY on the SETTINGS screen: shown (true), there but hidden (false), or not there (null). */
    restartShown: () => p.eval(`(() => { const b = document.querySelector('#dip .restart'); return b ? !b.hidden : null; })()`),
    /** The list of values open under setting `key`'s row (null: none): its group headings, how many values it holds,
     *  the ones marked as in use, and whether the row's value button says the list is open. */
    choiceList: (key) => p.eval(`(() => {
      const ul = document.querySelector('#dip ul.choices#list-${key}');
      if (!ul) return null;
      const picks = [...ul.querySelectorAll('.choice')];
      return {
        groups: [...ul.querySelectorAll('.group')].map((g) => g.textContent),
        choices: picks.length,
        on: picks.filter((c) => c.classList.contains('on') && c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent),
        expanded: document.querySelector('#dip .row:has(.ask[aria-controls="help-${key}"]) .val').getAttribute('aria-expanded'),
      };
    })()`),
    /** Click the value `text` in the open list of values; false when there is no such value. */
    async pickChoice(text) {
      const sel = await p.eval(`(() => {
        const b = [...document.querySelectorAll('#dip ul.choices .choice')].find((c) => c.textContent === ${JSON.stringify(text)});
        if (!b) return null;
        b.setAttribute('data-e2e', 'pick');
        return '#dip ul.choices .choice[data-e2e="pick"]';
      })()`);
      if (!sel) return false;
      await p.click(sel);
      return true;
    },
    /** The HIGH SCORE row's score beside RESET (null while hidden), and its value button's text. */
    highRow: () => p.eval(`(() => {
      const r = document.querySelector('#dip .row:has(.ask[aria-controls="help-resetHigh"])');
      if (!r) return null;
      const s = r.querySelector('.score');
      return { score: s && !s.hidden ? s.textContent : null, value: r.querySelector('.val').textContent };
    })()`),
    /** What PAUSED changes in the running machine's picture (dev builds): the box around every pixel that differs from
     *  the same frame drawn unpaused, and the colours inside that box. The pictures are drawn on a coloured ground,
     *  so a pixel left transparent shows as a colour of its own. */
    pausedDiff: () => p.eval(`(() => {
      const draw = (paused) => {
        const c = document.createElement('canvas');
        c.width = 224;
        c.height = 288;
        const g = c.getContext('2d');
        g.fillStyle = '#123456';
        g.fillRect(0, 0, 224, 288);
        window.machine.render(g, paused);
        return g.getImageData(0, 0, 224, 288).data;
      };
      const a = draw(false), b = draw(true);
      let x0 = 224, y0 = 288, x1 = -1, y1 = -1;
      for (let i = 0; i < a.length; i += 4) {
        if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2] && a[i + 3] === b[i + 3]) continue;
        const x = (i / 4) % 224, y = Math.floor(i / 4 / 224);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      const colours = new Set();
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * 224 + x) * 4;
          colours.add(b[i] + ',' + b[i + 1] + ',' + b[i + 2] + ',' + b[i + 3]);
        }
      }
      return { box: [x0, y0, x1 - x0 + 1, y1 - y0 + 1], colours: [...colours] };
    })()`),
    /** The SETTINGS screen as text: each block's heading, then its rows' labels with their * marks. */
    blocks: () => p.eval(`(() => {
      const out = [];
      for (const e of document.querySelectorAll('#dip > h2, #dip > .row:not([hidden])')) {
        if (e.tagName === 'H2') out.push({ heading: e.textContent, rows: [] });
        else if (out.length) out.at(-1).rows.push(e.querySelector('.label').textContent);
      }
      return out.map((b) => b.heading + ': ' + b.rows.join(',')).join(' / ');
    })()`),
    /** What does not fit among the SETTINGS headings: one wider than the screen, or a game's name over two lines. */
    headingMisfits: () => p.eval(`[...document.querySelectorAll('#dip h1, #dip h2')].flatMap((h) => [
      ...(h.scrollWidth > h.clientWidth ? [h.textContent + ': wider than the screen'] : []),
      ...[...h.querySelectorAll('span')].filter((s) => s.getClientRects().length !== 1)
        .map((s) => s.textContent + ': over two lines'),
    ])`),
    /** Each game name in a SETTINGS heading, and whether it has its picker button's colour. */
    headingColours: () => p.eval(`[...document.querySelectorAll('#dip h2.games span')].map((s) => {
      const b = [...document.querySelectorAll('#picker button[data-game]')]
        .find((b) => b.querySelector('.pick-name').textContent === s.textContent);
      return s.textContent + (b && getComputedStyle(b).color === getComputedStyle(s).color ? '' : ' (not its picker colour)');
    })`),
  };
  return Object.assign(h, x);
}

/** The box problems of the game's button: off the viewport, smaller than a finger, over the D-pad, bar or picture. */
export function boxProblems(o, v) {
  const f = o.dom.fire?.rect;
  if (!f) return ['no game button'];
  const out = [];
  if (!(f[0] >= 0 && f[1] >= 0 && f[0] + f[2] <= v.width && f[1] + f[3] <= v.height)) out.push(`off the ${v.width}x${v.height} viewport ${f}`);
  if (f[2] < 48 || f[3] < 48) out.push(`smaller than 48 px ${f}`);
  const meets = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  for (const [name, r] of [['D-pad', o.dom.dpad?.rect], ['bar', o.dom.layout.bar], ['picture', o.dom.layout.canvas]]) {
    if (r && r[2] > 0 && r[3] > 0 && meets(f, r)) out.push(`over the ${name} ${r}`);
  }
  return out;
}
/** The button is on the other thumb's side: away from the D-pad, or on the bar's side in a landscape side column, or
 *  on the right with PAD HIDDEN. Returns the rule it was held to, or a failure. */
function sideOf(o, v) {
  const f = o.dom.fire.rect, d = o.dom.dpad?.rect, c = o.dom.layout.canvas, pad = o.dom.body.pad;
  const cls = o.dom.body.cls, land = /\bland\b/.test(cls), short = /\bshort\b/.test(cls);
  const fx = f[0] + f[2] / 2, dx = d ? d[0] + d[2] / 2 : 0;
  if (pad === 'hidden') return [fx > v.width / 2, 'right half (PAD HIDDEN)'];
  if (land && (pad !== 'center' || short)) {
    return pad === 'left' ? [fx > c[0] + c[2], 'right of the picture (D-pad on the left)'] : [fx < c[0], 'left of the picture (D-pad on the right)'];
  }
  if (pad === 'left') return [f[0] > d[0] + d[2] && v.width - (f[0] + f[2]) < 60, 'at the right edge, the D-pad at the left'];
  if (pad === 'right') return [f[0] + f[2] < d[0] && f[0] < 60, 'at the left edge, the D-pad at the right'];
  return [fx > dx, 'right of the D-pad'];
}

/** CONT is offered once the board's score table has settled, a frame or two after the title appears. */
const CONT_SHOWN = `() => !document.getElementById('contBtn').hidden`;

export const MAPPY_SECTIONS = {
  // ------------------------------------------------------------------ importing the two games, VERSION
  async newroms(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    let o = await h.check('fresh', { idb: true });
    h.expect(o.dom.picker.picks.superpac?.tag === 'TAP TO IMPORT .ZIP' && o.dom.picker.picks.pacnpal?.tag === 'TAP TO IMPORT .ZIP', 'fresh picker: SUPER PAC-MAN and PAC & PAL say TAP TO IMPORT .ZIP');
    const sub = await p.eval(`document.querySelector('#pickHead .pick-sub').textContent`);
    await p.click('#byoHelpBtn');
    const help = await p.eval(`[...document.querySelectorAll('#byoHelp p')].map((e) => e.textContent)`);
    o = await h.check('help', { sub, help }, { shot: true });
    h.expect(sub === '1980–1983 ARCADE BOARDS', `the subtitle names both boards' years: ${sub}`);
    h.expect(help.some((l) => /^Super Pac-Man: superpac\.zip \(Namco\)/.test(l)) && help.some((l) => /superpacm\.zip \(Midway\).*superpac\.zip/.test(l)) &&
      help.some((l) => /^Pac & Pal: pacnpal\.zip \(Namco\)$/.test(l)), `the import help lists superpac.zip, superpacm.zip (with superpac.zip) and pacnpal.zip: ${help.join(' / ')}`);
    await p.click('#byoHelpBtn');

    // a new game without ROMs opens the file chooser; the wrong zip is refused
    await h.pick('superpac');
    await new Promise((r) => setTimeout(r, 100));
    h.expect(!!p.lastChooser, 'tapping SUPER PAC-MAN without ROMs opens the file chooser');
    await h.importRoms('wrong');
    o = await h.check('wrong-zip', { idb: true });
    h.expect(o.dom.picker.status?.cls === 'err' && Object.keys(o.idb.chips).length === 0, `the wrong zip is refused and stores nothing: ${o.dom.picker.status?.text}`);
    // the file name wraps whole: in a line too narrow for the message it moves down in one piece, and in one narrower
    // than the name it breaks without spilling out of the box
    const nameWrap = await p.eval(`(() => {
      const s = document.getElementById('byoStatus'), w = s.querySelector('.whole');
      if (!w) return null;
      const range = document.createRange();
      range.selectNodeContents(w);
      const at = (px) => {
        s.style.width = px + 'px';
        const rects = [...range.getClientRects()], box = s.getBoundingClientRect();
        return { lines: new Set(rects.map((r) => Math.round(r.top))).size, inside: rects.every((r) => r.right <= box.right) };
      };
      const r = { name: w.textContent, narrow: at(200), tiny: at(90) };
      s.style.width = '';
      return r;
    })()`);
    h.expect(nameWrap?.name === 'Ms._Pac-Man.zip' && nameWrap.narrow.lines === 1 && nameWrap.tiny.lines > 1 && nameWrap.tiny.inside,
      `the file name in the status line wraps whole: ${JSON.stringify(nameWrap)}`);

    // superpacm.zip alone: the Midway program needs superpac.zip's other chips
    await h.importRoms('superpacm');
    o = await h.check('superpacm-alone', { idb: true });
    h.expect(o.dom.picker.status?.text === 'SAVED 3 CHIPS · ALSO IMPORT superpac.zip FOR BASE ROMS', `superpacm.zip alone: ${o.dom.picker.status?.text}`);
    h.expect(o.dom.picker.picks.superpac.tag === 'NEED superpac.zip', `its tag: ${o.dom.picker.picks.superpac.tag}`);
    await p.click('#manageBtn');
    o = await h.check('superpacm-manage');
    h.expect(/SUPER PAC-MAN 3\/9 NEED:/.test(o.dom.roms), `MANAGE ROMS: SUPER PAC-MAN 3/9 and what it needs (${(o.dom.roms.match(/SUPER PAC-MAN[^R]*/) || [''])[0].slice(0, 80)})`);
    await p.click('#roms .done');
    await h.importRoms('superpac');
    o = await h.check('superpac-added', { idb: true });
    h.expect(o.dom.picker.status?.text === 'LOADED SUPER PAC-MAN (BOTH VERSIONS)! TAP TO PLAY · PICK THE VERSION IN SETTINGS' && o.dom.picker.picks.superpac.tag === 'READY', `+ superpac.zip: both versions at once (${o.dom.picker.status?.text})`);
    await h.importRoms('pacnpal');
    o = await h.check('pacnpal-added', { idb: true }, { shot: true });
    h.expect(/^LOADED PAC & PAL! TAP TO PLAY/.test(o.dom.picker.status?.text || '') && o.dom.picker.picks.pacnpal.tag === 'READY', `+ pacnpal.zip: ${o.dom.picker.status?.text}`);
    await p.click('#manageBtn');
    o = await h.check('manage-both', { clear: await h.clearAllLook() }, { shot: true });
    h.expect(/SUPER PAC-MAN READY \(9\/9\) NAMCO AND MIDWAY VERSIONS REMOVE/.test(o.dom.roms) && /PAC & PAL READY \(10\/10\) REMOVE/.test(o.dom.roms), 'MANAGE ROMS: SUPER PAC-MAN READY (9/9) with both versions named, PAC & PAL READY (10/10)');
    {
      const c = o.extra.clear;
      h.expect(c && c.color === c.removeColor && c.border === c.removeBorder && c.width === c.importWidth && c.height >= 48,
        `CLEAR ALL ROMS looks like REMOVE, as wide and tall as IMPORT ROM (${JSON.stringify(c)})`);
    }
    // REMOVE Super Pac-Man (both versions' chips) keeps Pac & Pal
    await p.click('#roms .rom-card:nth-of-type(4) .danger');
    o = await h.check('remove-super-armed');
    h.expect(/SUPER PAC-MAN READY \(9\/9\) NAMCO AND MIDWAY VERSIONS REMOVE BOTH VERSIONS\?/.test(o.dom.roms), 'REMOVE on SUPER PAC-MAN arms, saying it removes both versions');
    await p.click('#roms .rom-card:nth-of-type(4) .danger');
    await p.waitFor(`/REMOVED SUPER PAC-MAN ROMS/.test(document.getElementById('roms').innerText)`, 5000, 'REMOVE');
    o = await h.check('removed-super', { idb: true });
    h.expect(/PAC & PAL READY \(10\/10\)/.test(o.dom.roms) && /SUPER PAC-MAN 0\/9/.test(o.dom.roms), 'after REMOVE: PAC & PAL still READY, SUPER PAC-MAN 0/9');
    h.expect(Object.keys(o.idb.chips).length === 10, `only Pac & Pal's 10 chips stay stored (${Object.keys(o.idb.chips).length})`);
    await p.click('#roms .done');
    o = await h.check('removed-picker');
    h.expect(o.dom.picker.picks.superpac.tag === 'TAP TO IMPORT .ZIP' && o.dom.picker.picks.pacnpal.tag === 'READY', 'picker: SUPER PAC-MAN to import again, PAC & PAL READY');
    // CLEAR ALL, then both zips in one go
    await p.click('#manageBtn');
    await p.click('#roms .act.danger');
    o = await h.check('clear-all-armed', { clear: await h.clearAllLook() });
    h.expect(o.extra.clear?.text === 'CLEAR ALL?' && o.extra.clear.background === 'rgb(255, 0, 0)' &&
      o.extra.clear.border === 'rgb(255, 0, 0)', `CLEAR ALL? is armed in a red fill with a red border (${JSON.stringify(o.extra.clear)})`);
    await p.click('#roms .act.danger');
    await p.waitFor(`!/CLEAR ALL[?]|REMOVING[.]/.test(document.getElementById('roms').innerText)`, 5000, 'CLEAR ALL');
    await p.click('#roms .done');
    await h.importRoms('superpac', 'pacnpal');
    o = await h.check('both-at-once', { idb: true });
    h.expect(/^LOADED SUPER PAC-MAN AND PAC & PAL! TAP TO PLAY/.test(o.dom.picker.status?.text || ''), `both zips at once: ${o.dom.picker.status?.text}`);
    h.expect(Object.keys(o.idb.chips).length === 19, `19 chips stored (${Object.keys(o.idb.chips).length})`);

    // VERSION: with both versions imported, a row picks the program; a save belongs to one version only
    await h.importRoms('superpacm');
    o = await h.check('midway-second');
    h.expect(o.dom.picker.status?.text === 'LOADED SUPER PAC-MAN (MIDWAY)! PICK THE VERSION IN SETTINGS' && o.dom.picker.status.cls === 'ok', `superpacm.zip after superpac.zip, no Pac-Man board game: ${o.dom.picker.status?.text}`);
    await h.pickSkip('superpac');
    await h.openSettings();
    o = await h.check('version-row', { rows: await h.rows(), v: await h.settingValue('VERSION') }, { shot: true });
    h.expect(o.extra.rows[0] === 'VERSION *' && o.extra.v === 'NAMCO', `VERSION * first, NAMCO (${o.extra.rows[0]}, ${o.extra.v})`);
    await h.settingsDone();
    await h.startGame(1);
    await p.click('#pauseBtn');
    o = await h.check('namco-saved');
    h.expect(lsOps(o, SAVE('superpac')).includes('set'), 'the Namco game is saved on pause');
    await h.quit('namco-quit');
    await p.click('#gameBtn');
    o = await h.check('namco-save-tag');
    const hasSave = (card, version) => card?.tag === version && card.resume === 'CONT · LVL 1 SAVED';
    h.expect(hasSave(o.dom.picker.picks.superpac, 'NAMCO') && o.dom.picker.picks.superpacOther?.tag === 'MIDWAY' &&
      !o.dom.picker.picks.superpacOther.resume,
      'both versions are offered with only Namco saved');
    await h.pickSkip('superpac');
    await h.openSettings();
    await h.setSetting('VERSION', 'MIDWAY');
    await h.settingsDone();
    await p.click('#gameBtn');
    o = await h.check('midway-tag');
    h.expect(o.dom.picker.picks.superpac.tag === 'MIDWAY' && hasSave(o.dom.picker.picks.superpacOther, 'NAMCO'),
      'the Namco save stays visible when Midway is selected');
    await h.pickSkip('superpac');
    o = await h.check('midway-title', {}, { shot: true });
    h.expect(barOf(o) === 'attract' && !shown(o, 'contBtn'), 'the Midway title has no CONT');
    if (o.machine) h.expect(o.machine.version === 'midway', `the Midway program runs (${o.machine.version})`);
    // a Midway game while the Namco one is saved: each version keeps its own, and neither start nor play touches the
    // other's
    const namcoSave = o.ls[SAVE('superpac')];
    h.expect(namcoSave?.level === 1, `the Namco save is stored (${JSON.stringify(namcoSave)})`);
    await h.startGame(1);
    o = await h.check('midway-play');
    h.expect(barOf(o) === 'play', `1P on the Midway title starts a game at once: no save of its own to warn about (${barOf(o)})`);
    await p.click('#pauseBtn');
    o = await h.check('midway-saved');
    const midwaySave = o.ls[SAVE('superpac.midway')];
    h.expect(midwaySave?.level === 1 && midwaySave.rom !== namcoSave?.rom, `the Midway game is saved under its own key (${JSON.stringify(midwaySave)})`);
    h.expect(o.ls[SAVE('superpac')]?.snap === namcoSave?.snap && o.ls[SAVE('superpac')]?.rom === namcoSave?.rom,
      `the Namco save is untouched by the Midway start and pause (${JSON.stringify(o.ls[SAVE('superpac')])})`);
    await h.quit('midway-quit');
    o = await h.check('midway-cont');
    h.expect(shown(o, 'contBtn') && o.dom.bar.contBtn.aria === 'Continue level 1', 'the Midway title offers its own CONT');
    await p.click('#gameBtn');
    o = await h.check('midway-save-tag');
    h.expect(hasSave(o.dom.picker.picks.superpac, 'MIDWAY') && hasSave(o.dom.picker.picks.superpacOther, 'NAMCO'),
      'both versions show their saved level');
    await h.pickSkip('superpac');
    await h.openSettings();
    await h.setSetting('VERSION', 'NAMCO');
    await h.settingsDone();
    await p.click('#gameBtn');
    o = await h.check('namco-again-tag');
    h.expect(hasSave(o.dom.picker.picks.superpac, 'NAMCO'), 'Namco is the primary button again');
    await h.pickSkip('superpac');
    o = await h.check('namco-again-title');
    h.expect(shown(o, 'contBtn'), 'and CONT is on the Namco title');
    // each CONT puts back its own version's game
    const contExact = (key) => p.eval(`(() => {
      const s = localStorage.getItem('${key}');
      if (!window.machine) return null;
      return s !== null && JSON.stringify(window.machine.snapshot()) === JSON.stringify(JSON.parse(s).snap);
    })()`);
    await h.touchButton('#contBtn');
    o = await h.check('namco-cont', { exact: await contExact(SAVE('superpac')) });
    h.expect(barOf(o) === 'paused', `Namco CONT: back in the game, paused (${barOf(o)})`);
    if (o.machine) h.expect(o.extra.exact === true && o.machine.version === 'namco', `Namco CONT restores the Namco save (${o.machine.version}, exact ${o.extra.exact})`);
    await h.quit('namco-cont-quit');
    await p.click('#gameBtn');
    await p.click('#pickSuperOther + .pick-resume');
    await h.untilBar('paused', 200);
    o = await h.check('midway-cont-play', { exact: await contExact(SAVE('superpac.midway')) });
    h.expect(barOf(o) === 'paused' && o.ls[SAVE('superpac')]?.level === 1, `Midway CONT: back in the game, paused, the Namco save still there (${barOf(o)})`);
    if (o.machine) h.expect(o.extra.exact === true && o.machine.version === 'midway', `Midway CONT restores the Midway save (${o.machine.version}, exact ${o.extra.exact})`);
    await h.quit('midway-cont-quit');
    await h.openSettings();
    await h.setSetting('VERSION', 'NAMCO');
    await h.settingsDone();
    await p.click('#gameBtn');

    await p.reload();
    o = await h.check('reload', { idb: true });
    h.expect(hasSave(o.dom.picker.picks.superpac, 'NAMCO') && hasSave(o.dom.picker.picks.superpacOther, 'MIDWAY') &&
      o.dom.picker.picks.pacnpal.tag === 'READY', 'the ROMs and both saves survive a reload');

    // the second version in either order, with no Pac-Man board game and then with Pac-Man complete: the line names
    // the version the import added
    const removeSuper = async () => {
      await p.click('#manageBtn');
      await p.click('#roms .rom-card:nth-of-type(4) .danger');
      await p.click('#roms .rom-card:nth-of-type(4) .danger');
      await p.waitFor(`/REMOVED SUPER PAC-MAN ROMS/.test(document.getElementById('roms').innerText)`, 5000, 'REMOVE');
      await p.click('#roms .done');
    };
    for (const state of ['nopac', 'pacman']) {
      if (state === 'pacman') {
        await h.importRoms('pacman');
        o = await h.check('pacman-added');
        h.expect(o.dom.picker.picks.pacman.tag === 'READY', `Pac-Man complete (${o.dom.picker.picks.pacman.tag})`);
      }
      await removeSuper();
      await h.importRoms('superpacmWhole');
      o = await h.check(`${state}-midway-whole`);
      h.expect(/^LOADED SUPER PAC-MAN! TAP TO PLAY/.test(o.dom.picker.status?.text || ''), `${state}: a whole Midway set alone (${o.dom.picker.status?.text})`);
      await p.click('#manageBtn');
      await p.click('#roms .rom-card:nth-of-type(4) .danger');
      o = await h.check(`${state}-midway-manage`);
      h.expect(/SUPER PAC-MAN READY \(9\/9\) MIDWAY VERSION REMOVE\?/.test(o.dom.roms), `${state}: MANAGE ROMS names the Midway version, and REMOVE? removes one (${(o.dom.roms.match(/SUPER PAC-MAN.{0,60}/) || [''])[0]})`);
      await p.click('#roms .done');
      await h.importRoms('superpac');
      o = await h.check(`${state}-namco-second`);
      h.expect(o.dom.picker.status?.text === 'LOADED SUPER PAC-MAN (NAMCO)! PICK THE VERSION IN SETTINGS' && o.dom.picker.status.cls === 'ok', `${state}: superpac.zip after a whole Midway set (${o.dom.picker.status?.text})`);
      await removeSuper();
      await h.importRoms('superpac');
      await p.click('#manageBtn');
      o = await h.check(`${state}-namco-manage`);
      h.expect(/SUPER PAC-MAN READY \(9\/9\) NAMCO VERSION REMOVE/.test(o.dom.roms), `${state}: MANAGE ROMS names the Namco version (${(o.dom.roms.match(/SUPER PAC-MAN.{0,60}/) || [''])[0]})`);
      await p.click('#roms .done');
      await h.importRoms('superpacm');
      o = await h.check(`${state}-midway-second`);
      h.expect(o.dom.picker.status?.text === 'LOADED SUPER PAC-MAN (MIDWAY)! PICK THE VERSION IN SETTINGS' && o.dom.picker.status.cls === 'ok', `${state}: superpacm.zip after superpac.zip (${o.dom.picker.status?.text})`);
    }
  },

  // ------------------------------------------------------------------ Super Pac-Man: reset pause, play, button, saves
  async superpac(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('superpac');
    await p.eval('__e2e.connectPad()');
    await h.pick('superpac');
    let o = await h.check('boot', {}, { shot: true });
    h.expect(barOf(o) === 'boot' && o.dom.fire?.text === 'SPEED', `power-on self-test, the SPEED button shown (${o.dom.fire?.text})`);
    await p.pump(60);
    o = await h.check('boot-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.picker, 'Back in the self-test goes to the picker');
    await h.pick('superpac');
    await p.pump(30);
    await h.resetPause('skip', 'skip');
    o = await h.check('title-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.picker, 'Back on the title goes to the picker');
    // the picker covers the title's bar from a finger, not from a keyboard or a screen reader: SET does nothing there
    await p.eval(`document.getElementById('setBtn').click()`);
    o = await h.check('set-under-picker');
    h.expect(o.dom.settings === null && o.dom.picker, 'SET under the picker does nothing, like the other bar buttons');
    await h.pick('superpac');
    await p.pump(30);
    await p.eval('document.activeElement && document.activeElement.blur()');
    await p.key('Enter');
    await p.pump(1);
    o = await h.check('skip-enter-black', { black: await p.eval('__e2e.canvasBlack()') });
    h.expect(barOf(o) === 'boot' && o.extra.black, 'Enter skips the self-test too (black, power-on bar)');
    await h.untilBar('attract', 200);
    await h.padPress(PAD.A);   // A on the title with no credits and no save: nothing
    await p.pump(30);

    // SETTINGS: this game's rows only
    await h.openSettings();
    o = await h.check('settings', { rows: await h.rows(), blocks: await h.blocks() }, { shot: true });
    const rows = o.extra.rows.join('|');
    h.expect(/^COINAGE \*\|LIVES \*\|BONUS LIFE \*\|DIFFICULTY \*\|2P ORIENTATION \*\|SAVE HIGH SCORE\|HIGH SCORE\|RESUME LEVEL/.test(rows), `Super Pac-Man's rows, latched ones marked *: ${rows}`);
    h.expect(/DEMO SOUNDS \*\|RACK TEST\|/.test(rows) && !/VERSION|SPEEDUP|GHOST NAMES/.test(rows), 'DEMO SOUNDS and RACK TEST; no VERSION with one version imported; no Pac-Man board rows');
    h.expect(/^SUPER PAC-MAN: COINAGE \*,LIVES \*,BONUS LIFE \*,DIFFICULTY \* \/ ALL GAMES: 2P ORIENTATION \*,/.test(o.extra.blocks),
      `its own switches under SUPER PAC-MAN, then ALL GAMES: ${o.extra.blocks}`);
    h.expect((await h.restartShown()) === false, 'nothing changed since the power-on: no RESTART TO APPLY');
    // DIFFICULTY is picked from a list: a tap on the value opens it under the row, its 16 ranks in two groups, the
    // one in use marked; a pick takes the value and closes the list; Back closes an open list before SETTINGS
    await h.clickSettingKey('spRank');
    o = await h.check('rank-list', { list: await h.choiceList('spRank') }, { shot: true });
    const list = o.extra.list;
    h.expect(list?.choices === 16 && list.groups.join() === 'SET RANKS,AUTO RANKS' && list.on.join() === 'RANK 0 NORMAL' &&
      list.expanded === 'true', `DIFFICULTY opens its list: 16 ranks in two groups, RANK 0 NORMAL marked (${JSON.stringify(list)})`);
    if (list) {
      await h.pickChoice('RANK 8 DEFAULT');
      o = await h.check('rank-picked', {
        v: await h.settingValue('DIFFICULTY'), list: await h.choiceList('spRank'), restart: await h.restartShown(),
      });
      h.expect(o.extra.v === 'RANK 8 DEFAULT' && o.extra.list === null && JSON.parse(o.ls['pellet80.settings']).spRank === 8,
        `a pick takes RANK 8 DEFAULT, stores it and closes the list (${o.extra.v}, ${JSON.stringify(o.extra.list)})`);
      h.expect(o.extra.restart === true, `the changed rank waits for a reset: RESTART TO APPLY shows (${o.extra.restart})`);
      await h.clickSettingKey('spRank');
      o = await h.check('rank-reopened', { list: await h.choiceList('spRank') });
      h.expect(o.extra.list?.on.join() === 'RANK 8 DEFAULT', `the list opens again with RANK 8 DEFAULT marked (${JSON.stringify(o.extra.list)})`);
      await p.key('Escape');
      await p.pump(1);
      o = await h.check('rank-back', { list: await h.choiceList('spRank') });
      h.expect(o.extra.list === null && o.dom.settings !== null, `Back (Escape) closes the list, and SETTINGS stays open (${JSON.stringify(o.extra.list)})`);
      // back to RANK 0, which the board took in at its power-on: nothing waits any more
      await h.clickSettingKey('spRank');
      await h.pickChoice('RANK 0 NORMAL');
      o = await h.check('rank-restored', { v: await h.settingValue('DIFFICULTY'), restart: await h.restartShown() });
      h.expect(o.extra.v === 'RANK 0 NORMAL' && o.extra.restart === false,
        `RANK 0 NORMAL again: nothing waits, no RESTART TO APPLY (${o.extra.v}, ${o.extra.restart})`);
    }
    await h.settingsDone();
    // P and M act only where PAUSE and SOUND would: P on the title does nothing
    await h.keyPress('p');
    o = await h.check('key-p-title');
    h.expect(barOf(o) === 'attract' && shown(o, 'p1Btn'), `P on the title changes nothing (${barOf(o)})`);

    // COIN four ways
    await h.touchButton('#coinBtn');
    await p.pump(20);
    await p.click('#coinBtn');
    await p.pump(20);
    await h.keyPress('5');
    await p.pump(20);
    await h.padPress(PAD.X);
    await p.pump(30);
    o = await h.check('coins-4');
    if (o.machine) h.expect(o.machine.credits === 4, `COIN by touch, click, key 5 and gamepad X: 4 credits (${o.machine.credits})`);
    h.expect(!o.dom.bar.p1Btn.disabled && !o.dom.bar.p2Btn.disabled, '1P and 2P enabled');
    await h.touchButton('#p1Btn');
    o = await h.check('start-1p');
    h.expect(barOf(o) === 'play', '1P starts a game');
    await p.pump(300);
    o = await h.check('playing', {}, { shot: true });
    if (o.machine) h.expect(o.machine.playing && o.machine.inMaze, 'in the maze after the start tune');

    // steering: D-pad, swipe, keys, gamepad
    for (const [how, act, want] of [
      ['dpad-left', () => h.touchButton('.dpad [data-dir="1"]', 8), 1],
      ['swipe-right', () => h.swipeMaze(70, 0), 3],
      ['key-up', () => p.key('ArrowUp'), 0],
      ['key-s', () => p.key('s'), 2],
      ['pad-left', () => h.padPress(PAD.LEFT, 6), 1],
      ['pad-stick-up', async () => { await p.eval('__e2e.setPad({}, [0, -0.9])'); await p.pump(6); await p.eval('__e2e.setPad({}, [0, 0])'); }, 0],
      ['key-caps-D', () => p.key('D'), 3],   // Caps Lock: the letter keys come in upper case
    ]) {
      await act();
      await p.pump(6);
      o = await h.check(`steer-${how}`);
      if (o.machine) h.expect(o.machine.dir === want, `${how} steers (${o.machine.dir})`);
    }
    // P pauses and resumes, M mutes and unmutes, in either case, as PAUSE and SOUND do
    await h.keyPress('p');
    o = await h.check('key-p-pause');
    h.expect(barOf(o) === 'paused' && o.dom.bar.pauseBtn.text === 'RESUME', `P pauses (${barOf(o)})`);
    await h.keyPress('P');
    o = await h.check('key-p-resume');
    h.expect(barOf(o) === 'play', `P resumes (${barOf(o)})`);
    await h.keyPress('M');
    o = await h.check('key-m-mute');
    h.expect(o.dom.bar.muteBtn.text === 'MUTED' && o.ls['pellet80.muted'] === '1', `M mutes (${o.dom.bar.muteBtn.text})`);
    await h.keyPress('m');
    o = await h.check('key-m-unmute');
    h.expect(o.dom.bar.muteBtn.text === 'SOUND' && o.ls['pellet80.muted'] === '0', `M unmutes (${o.dom.bar.muteBtn.text})`);

    // the game button: touch (lit while held), key X, gamepad A
    let [held, released] = await h.holdFire('fire-touch');
    h.expect(isOn(held) && !isOn(released), 'the SPEED button lights while a finger holds it');
    if (held.machine) h.expect(held.machine.button && !released.machine.button, `touch holds the game's button (${held.machine.button}, then ${released.machine.button})`);
    await p.key('x', { up: false });
    await p.pump(6);
    held = await h.check('fire-key-held');
    await p.key('x', { down: false });
    await p.pump(2);
    released = await h.check('fire-key-released');
    if (held.machine) h.expect(held.machine.button && !released.machine.button, `key X holds it (${held.machine.button}, then ${released.machine.button})`);
    await p.eval(`__e2e.setPad({ ${PAD.A}: true })`);
    await p.pump(6);
    held = await h.check('fire-pad-held');
    await p.eval(`__e2e.setPad({ ${PAD.A}: false })`);
    await p.pump(2);
    released = await h.check('fire-pad-released');
    h.expect(barOf(held) === 'play' && barOf(released) === 'play', 'gamepad A in play does not pause or start anything');
    if (held.machine) h.expect(held.machine.button && !released.machine.button, `gamepad A holds it (${held.machine.button}, then ${released.machine.button})`);
    // two fingers: steer with the D-pad while holding the button, let go of the button first
    {
      const [dx, dy] = await p.center('.dpad [data-dir="2"]');
      const [fx, fy] = await p.center('#fire');
      await p.touches('touchStart', [{ x: dx, y: dy, id: 1 }]);
      await p.pump(4);
      await p.touches('touchStart', [{ x: dx, y: dy, id: 1 }, { x: fx, y: fy, id: 2 }]);
      await p.pump(6);
      o = await h.check('two-fingers');
      h.expect(o.dom.dpad.on.join() === '2' && isOn(o), `D-pad down and the button both held and lit (${o.dom.dpad.on}, ${isOn(o)})`);
      if (o.machine) h.expect(o.machine.dir === 2 && o.machine.button, `the board gets both (dir ${o.machine.dir}, button ${o.machine.button})`);
      await p.touches('touchEnd', [{ x: fx, y: fy, id: 2 }]);
      await p.pump(4);
      o = await h.check('two-fingers-button-up');
      h.expect(o.dom.dpad.on.join() === '2' && !isOn(o), 'the button let go, the D-pad still held');
      if (o.machine) h.expect(o.machine.dir === 2 && !o.machine.button, `button up, still steering down (${o.machine.dir}, ${o.machine.button})`);
      await p.touchEnd();
      await p.pump(2);
    }
    // a key held across a touch: letting go of the touch keeps the key's hold
    await p.key('x', { up: false });
    const [fx, fy] = await p.center('#fire');
    await p.touchStart(fx, fy);
    await p.pump(3);
    await p.touchEnd();
    await p.pump(3);
    o = await h.check('key-and-touch');
    if (o.machine) h.expect(o.machine.button, 'X still held after a touch on the button ends');
    await p.key('x', { down: false });
    await p.pump(2);

    // autosave, pause, the button resumes, Back pauses
    await p.pump(250);
    o = await h.check('autosave');
    h.expect(lsOps(o, SAVE('superpac')).includes('set'), 'the game autosaves within ~4 s of play');
    await p.click('#pauseBtn');
    await p.pump(1);
    o = await h.check('paused', {}, { shot: true });
    h.expect(barOf(o) === 'paused' && lsOps(o, SAVE('superpac')).includes('set'), 'PAUSE pauses and saves');
    await h.holdFire('fire-resumes', 3);
    o = await h.check('resumed-by-button');
    h.expect(barOf(o) === 'play', 'the game button resumes a paused game');
    o = await h.check('back-play', { back: await h.back() });
    h.expect(o.extra.back === true && barOf(o) === 'paused', 'Back in play pauses');

    // QUIT: arm, then the reset pause with everything a player might try; CONT to the exact frame
    await p.click('#quitBtn');
    o = await h.check('quit-armed');
    h.expect(o.dom.bar.quitBtn.text === 'QUIT?' && /CONT picks it up/.test(o.dom.toast || ''), `QUIT arms: ${o.dom.toast}`);
    o = await h.resetPause('quit', 'quit', { tries: true });
    h.expect(shown(o, 'contBtn') && o.dom.bar.contBtn.aria === 'Continue level 1', 'the title offers CONT (level 1)');
    const saved = o.ls[SAVE('superpac')];
    await p.pump(30);
    await h.touchButton('#contBtn');
    o = await h.check('cont', { exact: await p.eval(`window.machine ? JSON.stringify(window.machine.snapshot()) === JSON.stringify(JSON.parse(localStorage.getItem('${SAVE('superpac')}')).snap) : null`) }, { shot: true });
    h.expect(barOf(o) === 'paused' && o.ls[SAVE('superpac')]?.snap === saved?.snap, 'CONT: back in the game, paused, the save untouched');
    if (o.machine) h.expect(o.extra.exact === true, 'CONT restores the exact saved machine');
    // Back during the reset pause goes to the game picker; picking the game again runs its self-test
    await p.click('#quitBtn');
    await p.click('#quitBtn');
    await p.pump(3);
    o = await h.check('quit-back', { back: await h.back() });
    h.expect(o.extra.back === true && o.dom.picker, 'Back during the reset pause goes to the picker');
    await h.pick('superpac');
    await p.pump(5);
    o = await h.check('quit-back-pick');
    h.expect(barOf(o) === 'boot', 'picked again: its power-on self-test');
    if (o.machine) h.expect(o.machine.frames <= 6, `at its own speed, one frame per tick (${o.machine.frames} frames)`);
    await h.untilBar('attract', 500);
    await p.pump(30);

    // a new game over the save, idle to GAME OVER: deaths buzz, the save goes, the high score stays
    await h.startGame(1, 10);
    o = await h.check('newgame');
    h.expect(barOf(o) === 'play' && lsOps(o, SAVE('superpac')).includes('del'), 'the second 1P over a save starts and drops it');
    const n = await h.untilBar('attract', 15000);
    o = await h.check('gameover', { ticks: n }, { shot: true });
    h.expect(n > 0, `the idle game ends (${n} ticks)`);
    h.expect(vibs(o).filter((v) => v === '250').length === 3, `three deaths buzz 250 ms: ${vibs(o)}`);
    h.expect(!o.ls[SAVE('superpac')], 'GAME OVER drops the save');
    h.expect(!(HIGH('superpac') in o.ls) || Number(o.ls[HIGH('superpac')]) > 30000,
      `a game that scored nothing stores no high score: the board's own 30,000 is nobody's (${o.ls[HIGH('superpac')]})`);

    // 2P by gamepad Y, then GAME to the picker
    await h.padPress(PAD.X);
    await p.pump(20);
    await h.padPress(PAD.X);
    await p.pump(20);
    await h.padPress(PAD.Y);
    await p.pump(300);
    o = await h.check('2p');
    h.expect(barOf(o) === 'play', 'gamepad Y starts 2P');
    if (o.machine) h.expect(o.machine.players === 2, `two players (${o.machine.players})`);
    await h.quit('2p-quit');
    await p.click('#gameBtn');
    o = await h.check('game-button');
    h.expect(o.dom.picker, 'GAME goes to the picker');
  },

  // ------------------------------------------------------------------ Super Pac-Man: high score, test mode, cocktail, buzzes, sound
  async superpacMore(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('superpac');
    await h.pickSkip('superpac');
    const dev = await h.dev();
    await h.startGame(1);
    // events: the request bytes the sound program reads, written right after a frame (dev builds)
    if (dev) {
      const inMaze = await h.mval('window.machine.inMaze');
      const power = await h.mval('window.machine.board.ram[0x1091]');
      for (const [addr, val] of [[0x404d, 1], [0x404f, 1], [0x4054, 1], [0x1091, power - 1]]) {
        await p.eval(`__e2e.poke(${addr}, ${val}, 'set')`);
        await p.pump(30);
      }
      const o = await h.check('haptics-synthetic', { inMaze, power });
      const v = vibs(o);
      h.expect(inMaze && power > 0, `in the maze, ${power} power pellets left`);
      h.expect(v.includes('30') && v.includes('18') && v.includes('[25,50,40]') && v.includes('[18,22,34]'), `ghost, bonus item, extra life and power pellet buzz: ${v}`);
      // a high score above the program's own, kept on pause
      await p.eval(`__e2e.poke(${0x1087}, 0x00, 'set'); __e2e.poke(${0x1088}, 0x50, 'set'); __e2e.poke(${0x1089}, 0x00, 'set')`);
      await p.pump(2);
    }
    // mute stops the 15XX frames; VOLUME is stored
    let o = await h.check('sound-before');
    const fa = o.n15xx?.frames ?? 0;
    await p.pump(30);
    o = await h.check('sound-on');
    const f0 = o.n15xx?.frames ?? 0;
    await p.click('#muteBtn');
    await p.pump(30);
    o = await h.check('muted');
    h.expect(o.dom.bar.muteBtn.text === 'MUTED' && o.ls['pellet80.muted'] === '1', 'SOUND mutes (stored)');
    const f1 = o.n15xx?.frames ?? 0;
    await p.pump(30);
    o = await h.check('muted-30');
    h.expect((o.n15xx?.frames ?? 0) === f1, `muted: no 15XX frame posted (${f1} then ${o.n15xx?.frames ?? 0})`);
    await p.click('#muteBtn');
    await p.pump(30);
    o = await h.check('unmuted');
    if (dev) h.expect(f0 > fa && (o.n15xx?.frames ?? 0) > f1, `15XX frames flow while sound is on (${fa}, ${f0}; muted ${f1}; ${o.n15xx?.frames})`);
    await p.click('#pauseBtn');
    o = await h.check('paused-high');
    if (dev) h.expect(Number(o.ls[HIGH('superpac')]) === 50000, `pausing keeps the high score (${o.ls[HIGH('superpac')]})`);
    // SETTINGS over a paused game: SET is on the paused bar; only the app's own options take a tap, the board's
    // switches and what is kept of the game show their values locked; DONE comes back to the same paused game
    h.expect(shown(o, 'setBtn') && barOf(o) === 'paused', 'SET is on the bar of a paused game');
    const saved = JSON.stringify(o.ls[SAVE('superpac')]);
    await h.openSettings();
    const locks = await p.eval(`Object.fromEntries([...document.querySelectorAll('#dip .row:not([hidden])')].map((r) =>
      [r.querySelector('.label').textContent.replace(/ \\*$/, ''), r.querySelector('.val').disabled]))`);
    const open = Object.keys(locks).filter((k) => !locks[k]).join();
    const before = { coinage: await h.settingValue('COINAGE'), resume: await h.settingValue('RESUME LEVEL'), swipe: await h.settingValue('SWIPE SENSITIVITY') };
    // a disabled button takes no click at all: enable each locked one for its click, so that the handlers' own refusal
    // is what is tried
    await p.eval(`[...document.querySelectorAll('#dip .row .val')].filter((b) => b.disabled).forEach((b) => { b.disabled = false; b.click(); b.disabled = true; }), true`);
    const swipe1 = await h.clickSetting('SWIPE SENSITIVITY');
    o = await h.check('paused-settings', {
      locks, note: await p.eval(`document.querySelector('#dip .note.paused')?.textContent ?? null`),
      coinage: await h.settingValue('COINAGE'), resume: await h.settingValue('RESUME LEVEL'), swipe1,
    }, { shot: true });
    h.expect(open === 'SCREEN EFFECT,SCALING,SKIP STARTUP TEST,VOLUME,HAPTICS,PAD,SWIPE SENSITIVITY', `paused: only the app's options are open (${open})`);
    h.expect(o.extra.note === 'A game is paused. The greyed settings can be changed from the title screen.', `paused: the note says why (${o.extra.note})`);
    h.expect(o.extra.coinage === before.coinage && o.extra.resume === before.resume, 'paused: a locked row takes no click');
    h.expect(swipe1 !== before.swipe, `paused: an open row steps (${before.swipe} -> ${swipe1})`);
    for (let k = 0; k < 3; k++) await h.clickSetting('SWIPE SENSITIVITY');   // four values: back where it was
    await h.settingsDone();
    await p.pump(5);
    o = await h.check('paused-settings-done');
    h.expect(o.dom.settings === null && barOf(o) === 'paused' && shown(o, 'quitBtn'), 'DONE: the paused bar again');
    h.expect(saved !== undefined && JSON.stringify(o.ls[SAVE('superpac')]) === saved && !lsOps(o, SAVE('superpac')).length,
      'the saved game is untouched: the same snapshot, and no write to it');
    await p.click('#pauseBtn');
    await p.pump(10);
    o = await h.check('paused-settings-resumed');
    h.expect(barOf(o) === 'play' && !shown(o, 'setBtn'), 'RESUME plays on, with no SET in play');
    await p.click('#pauseBtn');
    await h.quit('quit');
    // after QUIT the same rows are open again
    await h.openSettings();
    h.expect(await p.eval(`[...document.querySelectorAll('#dip .row:not([hidden]) .val')].every((b) => !b.disabled || b.classList.contains('danger')) && !document.querySelector('#dip .note.paused')`),
      'on the title screen every setting is open again, and the paused note is gone');
    await h.settingsDone();
    // SETTINGS opens from attract after the power-on
    await h.openSettings();
    const vol0 = await h.settingValue('VOLUME');
    await h.clickSetting('VOLUME');
    o = await h.check('volume', { v: await h.settingValue('VOLUME') });
    h.expect(o.extra.v !== vol0 && JSON.parse(o.ls['pellet80.settings']).volume !== 100, `VOLUME steps (${vol0} -> ${o.extra.v}) and is stored`);
    if (dev) h.expect(o.logs.sound.some((s) => s.call === 'setVolume'), 'the sound driver takes the new volume');
    await h.settingsDone();

    // SAVE HIGH SCORE across a reload, then the HIGH SCORE row's reset
    await p.reload();
    // the picker shows the kept high score on the game's button; none while nothing is stored
    o = await h.check('picker-high');
    {
      const kept = Number(o.ls[HIGH('superpac')] || 0);
      const best = Number(o.ls['pellet80.superpac.best'] || 0);
      const lines = [best ? `YOUR BEST ${best}` : '', kept > best ? `HIGH SCORE ${kept}` : ''].filter(Boolean);
      h.expect((o.dom.picker.picks.superpac.high ?? '') === lines.join('\n'),
        `the picker shows the kept high score (${kept}: ${o.dom.picker.picks.superpac.high})`);
      h.expect(o.dom.picker.picks.pacnpal.high === undefined, `none for a game with nothing kept (${o.dom.picker.picks.pacnpal.high})`);
    }
    await h.pickSkip('superpac');
    o = await h.check('high-after-reload', {}, { shot: true });
    if (o.machine) h.expect(o.machine.high === Number(o.ls[HIGH('superpac')]) && o.machine.high >= 30000, `the kept high score is back after power-on (${o.machine.high})`);
    await h.openSettings();
    // RESET also clears personal bests that never beat the factory score.
    const stored = Math.max(Number(o.ls[HIGH('superpac')] || 0), Number(o.ls['pellet80.superpac.best'] || 0));
    const offered = await h.settingValue('HIGH SCORE');
    h.expect(offered === (stored ? 'RESET' : '30000'), `RESET is offered for a saved score (${stored}: ${offered})`);
    // beside RESET the row shows the score it would clear; with nothing to clear the value button shows the board's own
    const highRow = await h.highRow();
    h.expect(highRow?.score === (stored ? String(stored) : null),
      `the HIGH SCORE row shows the score beside RESET (${stored}: ${JSON.stringify(highRow)})`);
    await h.clickSetting('HIGH SCORE');
    await h.clickSetting('HIGH SCORE');
    o = await h.check('high-reset', { v: await h.settingValue('HIGH SCORE') });
    h.expect(!(HIGH('superpac') in o.ls) && !('pellet80.superpac.best' in o.ls), 'RESET clears both records');
    if (o.machine) h.expect(o.machine.high === 30000, `and the board shows its own again (${o.machine.high})`);
    h.expect(o.extra.v === '30000', `nothing is left to reset: the row shows the board's own 30,000, as the game does (${o.extra.v})`);
    // TEST BUTTONS, test mode in and out
    await h.setSetting('TEST BUTTONS', 'ON');
    await h.setSetting('2P ORIENTATION', 'FLIPPED');
    await h.settingsDone();
    await h.touchButton('#testBtn');
    await p.pump(600);
    o = await h.check('test-mode', {}, { shot: true });
    h.expect(barOf(o) === 'test' && o.dom.bar.testBtn.pressed === 'true' && shown(o, 'coinBtn') && shown(o, 'p1Btn'), 'TEST: test mode, with COIN, 1P, 2P');
    // SETTINGS from test mode: the stored score is the board's own (TEST stored the 30,000 on the screen), so the row
    // shows it, with no RESET
    await h.openSettings();
    o = await h.check('test-mode-settings', {
      v: await h.settingValue('HIGH SCORE'),
      disabled: await p.eval(`[...document.querySelectorAll('#dip .row')].find((r) => r.querySelector('.label').textContent === 'HIGH SCORE')?.querySelector('.val').disabled`),
    });
    h.expect(o.extra.v === '30000' && o.extra.disabled === true, `in test mode the row shows the board's own 30,000, nothing to reset (${o.extra.v}, disabled ${o.extra.disabled}, stored ${o.ls[HIGH('superpac')]})`);
    await h.settingsDone();
    await h.swipeMaze(-70, 0);
    await p.pump(3);
    o = await h.check('test-swipe');
    if (o.machine) h.expect(o.machine.dir === 1, `a swipe in test mode presses left (${o.machine.dir})`);
    await p.pump(12);
    await h.holdFire('test-fire', 4);
    await h.touchButton('#testBtn');
    const back = await h.untilBar('attract', 1500);
    o = await h.check('test-off', { ticks: back });
    h.expect(back >= 0 && barOf(o) === 'attract', `TEST off: back to the title (${back} ticks)`);

    // 2P ORIENTATION FLIPPED: on player 2's turn the picture turns and the stick follows
    await h.startGame(2, 300);
    if (dev) {
      const t = await p.pumpUntil(`() => window.machine.flip`, 6000);
      await p.key('ArrowLeft');
      await p.pump(3);
      o = await h.check('cocktail-p2', { t, inputs: await h.mval('({ ...window.machine.board.inputs })') }, { shot: true });
      h.expect(t > 0 && o.machine.flip && o.machine.player === 1, `player 2's turn flips the picture (${t} ticks)`);
      h.expect(o.extra.inputs.p2Right && !o.extra.inputs.p2Left, 'left on the turned screen is player 2\'s right');
      // PAUSED turns with the picture, its black strip with it: upright at (80, 136), 64 x 8, so turned at (80, 144)
      const d = await h.pausedDiff();
      h.expect(d.box[0] >= 80 && d.box[1] >= 144 && d.box[0] + d.box[2] <= 144 && d.box[1] + d.box[3] <= 152 &&
        d.colours.length === 2 && d.colours.includes('0,0,0,255'), `PAUSED on the turned picture: ${JSON.stringify(d)}`);
    }
    await h.quit('2p-quit');
  },

  // ------------------------------------------------------------------ Super Pac-Man: RACK TEST and SKIP (the freeze switch)
  async superpacRack(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('superpac');
    await h.pickSkip('superpac');
    const dev = await h.dev();
    await h.openSettings();
    let o = await h.check('rack-row', { v: await h.settingValue('RACK TEST'), rows: await h.rows() });
    h.expect(o.extra.v === 'NONE' && o.extra.rows.includes('RACK TEST'), `Super Pac-Man has RACK TEST, NONE at first (${o.extra.v})`);
    await h.settingsDone();
    await h.startGame(1, 300);
    o = await h.check('rack-none-play');
    h.expect(barOf(o) === 'play' && !shown(o, 'rackBtn'), 'RACK TEST NONE: no SKIP in play');
    await h.quit('rack-none-quit');
    await h.openSettings();
    await h.setSetting('RACK TEST', 'FITTED');
    o = await h.check('rack-fitted');
    h.expect(JSON.parse(o.ls['pellet80.settings']).rackTest === true, 'RACK TEST FITTED is stored');
    await h.settingsDone();
    // a new game (over the save the QUIT kept: the second tap starts), into the maze, past an autosave
    await h.startGame(1, 300);
    await p.pump(260);
    o = await h.check('rack-play', {}, { shot: true });
    h.expect(barOf(o) === 'play' && shown(o, 'rackBtn'), 'RACK TEST FITTED: SKIP in play');
    h.expect(o.ls[SAVE('superpac')]?.level === 1, `saved in level 1 (${JSON.stringify(o.ls[SAVE('superpac')])})`);
    if (o.machine) h.expect(o.machine.inMaze && o.machine.level === 1 && !o.machine.freeze, 'in the maze of level 1, the freeze switch open');
    await h.touchButton('#rackBtn');
    await p.pump(60);
    o = await h.check('rack-skipping', {}, { shot: true });
    if (o.machine) h.expect(o.machine.skipping && o.machine.freeze && o.machine.inGame && !o.machine.playing, `SKIP closes the freeze switch (skipping ${o.machine.skipping})`);
    // paused mid-skip: no save of a half-done skip; the one from before it stays
    const before = o.ls[SAVE('superpac')];
    await p.click('#pauseBtn');
    await p.pump(1);
    o = await h.check('rack-paused');
    h.expect(barOf(o) === 'paused' && before?.level === 1 && o.ls[SAVE('superpac')]?.snap === before.snap, 'paused mid-skip: the saved game is still the level 1 one from before SKIP');
    h.expect(!shown(o, 'rackBtn'), 'no SKIP while paused');
    await p.click('#pauseBtn');
    if (dev) await p.pumpUntil('() => !window.machine.skipping', 1200);
    else await p.pump(400);
    await p.pump(20);
    o = await h.check('rack-skipped', {}, { shot: true });
    h.expect(barOf(o) === 'play' && shown(o, 'rackBtn'), 'play goes on, SKIP still there');
    if (o.machine) h.expect(!o.machine.skipping && !o.machine.freeze && o.machine.level === 2 && o.machine.inMaze, `level 2, in the maze, the switch open (level ${o.machine.level})`);
    await p.pump(260);
    o = await h.check('rack-saved-2');
    h.expect(o.ls[SAVE('superpac')]?.level === 2, `the game is saved again, in level 2 (${o.ls[SAVE('superpac')]?.level})`);
    // the R key is SKIP too
    await h.keyPress('r');
    await p.pump(20);
    o = await h.check('rack-key');
    if (o.machine) h.expect(o.machine.skipping, 'the R key taps SKIP');
    if (dev) await p.pumpUntil('() => !window.machine.skipping', 1200);
    else await p.pump(1100);
    await p.pump(20);
    o = await h.check('rack-key-done');
    if (o.machine) h.expect(!o.machine.skipping && o.machine.level === 3 && o.machine.inMaze, `R: level 3 (${o.machine.level})`);
    await h.quit('rack-quit');
    o = await h.check('rack-title');
    if (o.machine) h.expect(!o.machine.freeze && !o.machine.skipping, 'QUIT: the switch open');
  },

  // ------------------------------------------------------------------ Pac & Pal
  async pacnpal(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('pacnpal');
    await p.eval('__e2e.connectPad()');
    await h.pick('pacnpal');
    let o = await h.check('boot', {}, { shot: true });
    h.expect(barOf(o) === 'boot' && o.dom.fire?.text === 'FIRE', `power-on self-test, the FIRE button shown (${o.dom.fire?.text})`);
    await p.pump(30);
    await h.resetPause('skip', 'skip', { tries: true });
    await h.openSettings();
    o = await h.check('settings', { rows: await h.rows(), blocks: await h.blocks() }, { shot: true });
    const rows = o.extra.rows.join('|');
    h.expect(/^COINAGE \*\|LIVES \*\|BONUS LIFE \*\|DIFFICULTY \*\|2P ORIENTATION\|SAVE HIGH SCORE/.test(rows), `Pac & Pal's rows, latched ones marked * (not 2P ORIENTATION, read live): ${rows}`);
    h.expect(/^PAC & PAL: COINAGE \*,LIVES \*,BONUS LIFE \*,DIFFICULTY \* \/ ALL GAMES: 2P ORIENTATION,/.test(o.extra.blocks),
      `its own switches under PAC & PAL, then ALL GAMES: ${o.extra.blocks}`);
    h.expect(!/VERSION|DEMO SOUNDS|SPEEDUP|GHOST NAMES|RACK TEST/.test(rows), 'no VERSION, DEMO SOUNDS or Pac-Man board rows');
    await h.settingsDone();
    await h.padPress(PAD.SELECT);
    await p.pump(30);
    await h.padPress(PAD.START);
    o = await h.check('start');
    h.expect(barOf(o) === 'play', 'gamepad Select and Start: a game');
    await p.pump(320);
    o = await h.check('playing', {}, { shot: true });
    if (o.machine) h.expect(o.machine.playing, 'in play after the start tune');
    for (const [how, act, want] of [
      ['dpad-up', () => h.touchButton('.dpad [data-dir="0"]', 8), 0],
      ['swipe-left', () => h.swipeMaze(-70, 0), 1],
      ['key-d', () => p.key('d'), 3],
    ]) {
      await act();
      await p.pump(6);
      o = await h.check(`steer-${how}`);
      if (o.machine) h.expect(o.machine.dir === want, `${how} steers (${o.machine.dir})`);
    }
    const [held, released] = await h.holdFire('fire-touch');
    h.expect(isOn(held) && !isOn(released), 'the FIRE button lights while held');
    if (held.machine) h.expect(held.machine.button && !released.machine.button, 'touch holds the button');
    await p.key('x', { up: false });
    await p.pump(4);
    o = await h.check('fire-key');
    await p.key('x', { down: false });
    if (o.machine) h.expect(o.machine.button, 'key X holds it');
    // a press whose window loses focus (the notification shade, a call) may never see its finger lift: a blur, or
    // Android's own focus-loss call, lets go of everything held, and the next press of the button, the D-pad or the
    // maze works (pointer events made here, with ids no real touch has, and no pointerup for the first press)
    const press = (sel, type, id, dx = 0, dy = 0) => p.eval(`(() => {
      const el = document.querySelector('${sel}'), r = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('${type}', { pointerId: ${id}, pointerType: 'touch', isPrimary: true, bubbles: true,
        cancelable: true, clientX: r.left + r.width / 2 + ${dx}, clientY: r.top + r.height / 2 + ${dy} }));
    })()`);
    const lit = (sel) => p.eval(`document.querySelector('${sel}').classList.contains('on')`);
    for (const [how, lose] of [['blur', `dispatchEvent(new Event('blur'))`], ['android', 'window.__pellet80Blur()']]) {
      await press('#fire', 'pointerdown', 901);
      await p.pump(2);
      await p.eval(lose);
      await p.pump(2);
      const after = await lit('#fire');
      await press('#fire', 'pointerdown', 902);
      await p.pump(2);
      o = await h.check(`fire-after-${how}`, { after, again: await lit('#fire') });
      h.expect(!o.extra.after && o.extra.again && barOf(o) === 'play', `${how}: the held FIRE goes out, and a new press holds it and resumes (${o.extra.after}, ${o.extra.again}, ${barOf(o)})`);
      if (o.machine) h.expect(o.machine.button, `${how}: the board gets the new press`);
      await press('#fire', 'pointerup', 902);
      await p.pump(2);
      await press('.dpad [data-dir="0"]', 'pointerdown', 903);
      await p.pump(2);
      await p.eval(lose);
      await p.pump(2);
      await press('.dpad [data-dir="2"]', 'pointerdown', 904);
      await p.pump(2);
      o = await h.check(`dpad-after-${how}`, { up: await lit('.dpad [data-dir="0"]'), down: await lit('.dpad [data-dir="2"]') });
      h.expect(!o.extra.up && o.extra.down && barOf(o) === 'play', `${how}: the D-pad lets go of up, and a new press of down takes (${o.extra.up}, ${o.extra.down}, ${barOf(o)})`);
      if (o.machine) h.expect(o.machine.dir === 2, `${how}: and steers (${o.machine.dir})`);
      await press('.dpad [data-dir="2"]', 'pointerup', 904);
      await press('#screen', 'pointerdown', 905);
      await p.pump(2);
      await p.eval(lose);
      await p.pump(2);
      const paused = await p.eval('document.body.dataset.bar');
      await press('#screen', 'pointerdown', 906);
      await press('#screen', 'pointerup', 906);
      await p.pump(2);
      const tapped = await p.eval('document.body.dataset.bar');
      await press('#screen', 'pointerdown', 907);
      await press('#screen', 'pointermove', 907, 0, 70);
      await press('#screen', 'pointerup', 907);
      await p.pump(2);
      o = await h.check(`swipe-after-${how}`, { paused, tapped });
      await p.eval(how === 'android' ? 'window.__pellet80Focus()' : "dispatchEvent(new Event('focus'))");
      h.expect(o.extra.paused === 'paused' && o.extra.tapped === 'paused' && barOf(o) === 'play', `${how}: a finger on the maze when the window went: paused, a tap leaves it paused, and the next swipe resumes (${o.extra.paused}, ${o.extra.tapped}, ${barOf(o)})`);
    }
    if (await h.dev()) {
      const inMaze = await h.mval('window.machine.inMaze');
      for (const [addr, val, mode] of [[0x4044, 1, 'set'], [0x4050, 1, 'set'], [0x1110, 1, 'or']]) {
        await p.eval(`__e2e.poke(${addr}, ${val}, '${mode}')`);
        await p.pump(30);
      }
      o = await h.check('haptics-synthetic', { inMaze });
      const v = vibs(o);
      h.expect(inMaze && v.includes('18') && v.includes('[25,50,40]') && v.includes('[18,22,34]'), `bonus item, extra life and power buzz: ${v}`);
    }
    await p.pump(200);
    await p.click('#pauseBtn');
    o = await h.check('paused');
    h.expect(lsOps(o, SAVE('pacnpal')).includes('set'), 'pausing saves the game');
    o = await h.quit('quit', { tries: true });
    h.expect(shown(o, 'contBtn'), 'the title offers CONT');
    await h.touchButton('#contBtn');
    o = await h.check('cont', { exact: await p.eval(`window.machine ? JSON.stringify(window.machine.snapshot()) === JSON.stringify(JSON.parse(localStorage.getItem('${SAVE('pacnpal')}')).snap) : null`) });
    if (o.machine) h.expect(o.extra.exact === true, 'CONT restores the exact saved machine');
    await p.click('#pauseBtn');
    const n = await h.untilBar('attract', 20000);
    o = await h.check('gameover', { ticks: n }, { shot: true });
    h.expect(n > 0 && !o.ls[SAVE('pacnpal')], `the idle game ends and the save goes (${n} ticks)`);
    h.expect(vibs(o).filter((v) => v === '250').length >= 1, `deaths buzz: ${vibs(o)}`);
    h.expect(!(HIGH('pacnpal') in o.ls) || Number(o.ls[HIGH('pacnpal')]) > 30000,
      `a game that scored nothing stores no high score: the board's own 30,000 is nobody's (${o.ls[HIGH('pacnpal')]})`);
    if (o.machine) h.expect(o.machine.high >= 30000, `the board still shows a high score (${o.machine.high})`);
    // test mode: the sound test steps with the button
    await h.openSettings();
    await h.setSetting('TEST BUTTONS', 'ON');
    await h.settingsDone();
    await h.touchButton('#testBtn');
    await p.pump(1000);
    o = await h.check('test-mode', {}, { shot: true });
    h.expect(barOf(o) === 'test', 'TEST: test mode');
    await h.holdFire('test-fire', 6);
    await h.touchButton('#testBtn');
    const back = await h.untilBar('attract', 2500);
    o = await h.check('test-off', { ticks: back });
    h.expect(back >= 0 && barOf(o) === 'attract', `TEST off: back to the title (${back} ticks)`);

    // TEST from a paused game: the program resets 26 frames after it sees the switch and reports the game in play
    // until then. The pause's save stays as it was: not dropped as at GAME OVER, and not replaced by a snapshot of a
    // game on its way into the self-test (after a pause of over 4 s an autosave is due at once)
    await h.startGame(1);
    await p.click('#pauseBtn');
    o = await h.check('test-paused');
    const pausedSave = o.ls[SAVE('pacnpal')];
    h.expect(barOf(o) === 'paused' && pausedSave?.level >= 1, `paused and saved (${JSON.stringify(pausedSave)})`);
    await p.pump(300);
    await h.touchButton('#testBtn');
    await p.pump(60);
    o = await h.check('test-from-pause');
    h.expect(o.ls[SAVE('pacnpal')]?.snap === pausedSave?.snap, `TEST from a paused game neither drops nor replaces its save (${JSON.stringify(o.ls[SAVE('pacnpal')])})`);
    await h.touchButton('#testBtn');
    await h.untilBar('attract', 2500);
    await p.pumpUntil(CONT_SHOWN, 10);
    o = await h.check('test-from-pause-off');
    h.expect(o.ls[SAVE('pacnpal')]?.snap === pausedSave?.snap && shown(o, 'contBtn'), 'TEST off: the title offers the paused game');
    // TEST on and off again within the 26 frames: the reset still comes, and the save still stays
    await h.touchButton('#contBtn');
    await p.pump(60);
    await h.touchButton('#testBtn');
    await p.pump(2);
    await h.touchButton('#testBtn');
    await h.untilBar('attract', 2500);
    o = await h.check('test-blip');
    h.expect(o.ls[SAVE('pacnpal')]?.snap === pausedSave?.snap && shown(o, 'contBtn'), `TEST on and off at once: the save stays (${JSON.stringify(o.ls[SAVE('pacnpal')])})`);
    // and that save is a game that plays on
    await h.touchButton('#contBtn');
    await p.click('#pauseBtn');
    await p.pump(120);
    o = await h.check('test-cont-plays');
    h.expect(barOf(o) === 'play', `CONT puts back a game that plays on (${barOf(o)})`);
    if (o.machine) h.expect(o.machine.playing, 'in play 120 frames after CONT');

    // TEST on and off again before the board runs a frame (two fingers, a page that stalled): the program never saw
    // the switch and does not reset, so no TEST session starts, and the game is saved as ever
    await p.click('#pauseBtn');
    await p.pump(2);
    // (that CONT came in the frame the program reported its game over, before its reset: the game put back never saw
    // TEST, so it is saved like any other)
    o = await h.check('test-cont-paused');
    h.expect(barOf(o) === 'paused' && lsOps(o, SAVE('pacnpal')).includes('set'), 'the game CONT put back is saved on pause');
    for (let k = 0; k < 2; k++) {
      const [x, y] = await p.center('#testBtn');
      await p.touchStart(x, y);
      await p.touchEnd();
    }
    await p.pump(120);
    o = await h.check('test-unseen');
    h.expect(barOf(o) === 'play' && o.dom.bar.testBtn.pressed === 'false', `TEST on and off with no frame between: the game plays on (${barOf(o)})`);
    if (o.machine) h.expect(o.machine.playing, 'the program did not reset');
    await p.click('#pauseBtn');
    o = await h.check('test-unseen-paused');
    h.expect(barOf(o) === 'paused' && lsOps(o, SAVE('pacnpal')).includes('set'), 'and a pause saves the game, as ever');
  },

  // ------------------------------------------------------------------ all five games in one session
  async switching(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('pacman', 'mspacman', 'pacplus', 'superpac', 'pacnpal');
    let o = await h.check('all-five', {}, { shot: true });
    h.expect(['pacman', 'mspac', 'pacplus', 'superpac', 'pacnpal'].every(k => o.dom.picker.picks[k].tag === 'READY'),
      'all five imported games READY');
    let pacLayout = null, last = null;
    const order = ['pacman', 'superpac', 'pacnpal', 'superpac', 'pacman', 'mspac', 'superpac', 'pacplus', 'pacnpal', 'pacman'];
    for (const [i, game] of order.entries()) {
      const mappy = game === 'superpac' || game === 'pacnpal';
      await h.pick(game);
      await p.pump(30);
      await p.tap('#screen');
      await h.untilBar('attract', 200);
      await h.startGame(1, 250);
      o = await h.check(`${i}-${game}`, {}, { shot: mappy || game === 'pacman' });
      h.expect(barOf(o) === 'play', `${game} (${i}): a game runs`);
      h.expect(mappy ? o.dom.fire?.text === LABEL[game] : !o.dom.fire, `${game}: ${mappy ? `the ${LABEL[game]} button` : 'no game button'} (${o.dom.fire?.text})`);
      if (o.machine) h.expect(o.machine.kind === game, `${game}: its machine (${o.machine.kind})`);
      if (last && o.n15xx && await h.dev()) {
        const sw = mappy ? o.n15xx.setups > last.n15xx : o.wsg.waves > last.waves;
        h.expect(sw, `${game}: the sound driver was set up for its chip (${mappy ? '15XX' : 'WSG'})`);
      }
      last = { n15xx: o.n15xx?.setups ?? 0, waves: o.wsg.waves };
      if (game === 'pacman') {
        const lay = JSON.stringify({ l: o.dom.layout, d: o.dom.dpad?.rect, s: o.dom.dpad?.s });
        if (pacLayout) h.expect(lay === pacLayout, `Pac-Man's picture, bar, pad and D-pad are where they were before the other games (${lay})`);
        pacLayout = lay;
      }
      await p.click('#pauseBtn');
      await p.click('#quitBtn');
      await p.click('#quitBtn');
      await h.untilBar('attract', 200);
      o = await h.check(`${i}-${game}-back`, { back: await h.back() });
      h.expect(o.extra.back === true && o.dom.picker, `${game}: Back on the title goes to the picker`);
    }
    // TEST from a game paused over 4 s, on the Pac-Man board too: the autosave due at once falls in the frames before
    // the program's reset (1 on the Pac-Man board, 3 on Super Pac-Man) and must not replace the pause's save
    for (const game of ['pacman', 'superpac']) {
      await h.pickSkip(game);
      await h.openSettings();
      await h.setSetting('TEST BUTTONS', 'ON');
      await h.settingsDone();
      await h.startGame(1, 250);
      await p.click('#pauseBtn');
      o = await h.check(`${game}-test-paused`);
      const key = game === 'pacman' ? 'pellet80.pac.resume' : SAVE(game);
      const before = o.ls[key];
      await p.pump(300);
      await h.touchButton('#testBtn');
      await p.pump(10);
      o = await h.check(`${game}-test-from-pause`);
      h.expect(before?.level >= 1 && o.ls[key]?.snap === before?.snap, `${game}: TEST from a paused game keeps its save as it was (${JSON.stringify(before)}, then ${JSON.stringify(o.ls[key])})`);
      await h.touchButton('#testBtn');
      await h.untilBar('attract', 3000);
      await p.pumpUntil(CONT_SHOWN, 10);
      await h.touchButton('#contBtn');
      await p.click('#pauseBtn');
      await p.pump(120);
      o = await h.check(`${game}-test-cont-plays`);
      h.expect(barOf(o) === 'play', `${game}: CONT after TEST puts back a game that plays on (${barOf(o)})`);
      await p.click('#pauseBtn');
      await p.click('#quitBtn');
      await p.click('#quitBtn');
      await h.untilBar('attract', 200);
      await p.click('#gameBtn');
    }
  },

  // ------------------------------------------------------------------ SETTINGS of each game: its blocks and headings
  async settingsBlocks(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('pacman', 'mspacman', 'pacplus', 'superpac', 'superpacm', 'pacnpal');
    // the game's own rows under its name; the Pac-Man board's shared switches under its three games' names; then
    // the rows every game has, the advanced ones and the app's. * marks what the game reads only at a reset.
    const board = 'PAC-MAN, MS. PAC-MAN, PAC-MAN PLUS: COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY *';
    const all = (mark) => `ALL GAMES: 2P ORIENTATION${mark},SAVE HIGH SCORE,HIGH SCORE,RESUME LEVEL`;
    const app = 'APP: SKIP STARTUP TEST,VOLUME,HAPTICS,PAD,SWIPE SENSITIVITY';
    const want = {
      pacman: `PAC-MAN: SPEEDUP / ${board} / ${all(' *')} / ADVANCED SETTINGS: GHOST NAMES *,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
      mspac: `MS. PAC-MAN: SPEEDUP / ${board} / ${all(' *')} / ADVANCED SETTINGS: RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
      pacplus: `PAC-MAN PLUS: SPEEDUP / ${board} / ${all(' *')} / ADVANCED SETTINGS: GHOST NAMES *,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
      superpac: `SUPER PAC-MAN: VERSION *,COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY * / ${all(' *')} / ADVANCED SETTINGS: DEMO SOUNDS *,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
      pacnpal: `PAC & PAL: COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY * / ${all('')} / ADVANCED SETTINGS: TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
    };
    // PAUSED, in every game: over everything, on a black strip of its row with one blank cell before and after the
    // word (8 cells of 8 px), so the game's own text and sprites never run into it
    const pausedOk = (d) => d.box[2] > 0 && d.box[2] <= 64 && d.box[3] <= 8 &&
      d.colours.length === 2 && d.colours.includes('0,0,0,255');
    for (const game of ['pacman', 'mspac', 'pacplus', 'superpac', 'pacnpal']) {
      await h.pickSkip(game);
      if (await h.dev()) {
        const d = await h.pausedDiff();
        h.expect(pausedOk(d), `${game}: PAUSED on its own black box (${JSON.stringify(d)})`);
      }
      await h.openSettings();
      const o = await h.check(`${game}-settings`, {
        blocks: await h.blocks(), misfits: await h.headingMisfits(), colours: await h.headingColours(),
      }, { shot: true });
      h.expect(o.extra.blocks === want[game], `${game}'s SETTINGS by block: ${o.extra.blocks}`);
      h.expect(o.extra.misfits.length === 0, `${game}: every heading fits the screen, no game name broken (${o.extra.misfits})`);
      h.expect(o.extra.colours.length > 0 && o.extra.colours.every((c) => !c.includes('not its')),
        `${game}: each game name in a heading has its picker colour (${o.extra.colours})`);
      h.expect(/\* Takes effect when the game restarts: after QUIT, or at once with RESTART TO APPLY, which shows here when you change one\./.test(o.dom.settings),
        `${game}: the * note under the rows`);
      h.expect(o.dom.settings.includes('After QUIT the game keeps its VERSION.') === /\bVERSION \*/.test(o.dom.settings),
        `${game}: the note names VERSION when its row shows, and only then`);
      h.expect((await h.restartShown()) === false, `${game}: nothing changed since the power-on, so no RESTART TO APPLY`);
      await h.settingsDone();
      await p.click('#gameBtn');
      await p.pump(5);
    }
    // Pac & Pal reads the cabinet switch every frame, so its 2P ORIENTATION has no *: the board has it at once, with
    // no reset
    await h.pickSkip('pacnpal');
    const dev = await h.dev();
    const resets = dev ? await h.mval('window.machine.board.resets') : null;
    await h.openSettings();
    await h.setSetting('2P ORIENTATION', 'FLIPPED');
    await h.settingsDone();
    await p.pump(2);
    const o = await h.check('pacnpal-flipped', {
      cocktail: dev ? await h.mval('window.machine.board.inputs.cocktail') : null,
      resets: dev ? await h.mval('window.machine.board.resets') : null,
    });
    if (dev) h.expect(o.extra.cocktail === true && o.extra.resets === resets && o.machine.booted,
      `Pac & Pal: FLIPPED reaches the board on the next frame, without a reset (cocktail ${o.extra.cocktail}, resets ${resets} -> ${o.extra.resets})`);
    await h.openSettings();
    await h.setSetting('2P ORIENTATION', 'NORMAL');
    // SAVE HIGH SCORE OFF: the saved high score is neither read nor written, so the row that resets it is not shown
    await h.setSetting('SAVE HIGH SCORE', 'OFF');
    const off = await h.check('savehigh-off', { blocks: await h.blocks() });
    h.expect(off.extra.blocks.includes('ALL GAMES: 2P ORIENTATION,SAVE HIGH SCORE,RESUME LEVEL /'),
      `with SAVE HIGH SCORE OFF there is no HIGH SCORE row: ${off.extra.blocks}`);
    await h.setSetting('SAVE HIGH SCORE', 'ON');
    const on = await h.check('savehigh-on', { blocks: await h.blocks() });
    h.expect(on.extra.blocks.includes(`${all('')} /`), `ON again: the HIGH SCORE row is back: ${on.extra.blocks}`);
    // turning it ON stores nothing while the board shows only the 30,000 a fresh boot shows, which nobody scored: the
    // row shows that, and RESET would change nothing
    const highNow = await h.settingValue('HIGH SCORE');
    h.expect(!(HIGH('pacnpal') in on.ls) && highNow === '30000',
      `the board's own 30,000 is not stored: the row shows it, with nothing to reset (${on.ls[HIGH('pacnpal')]}, ${highNow})`);

    // RESTART TO APPLY: shown under the * note while a changed * setting waits for a reset, never over a paused game.
    // QUIT takes the switches in too. A restart closes SETTINGS and powers the game on again to its title, hidden as
    // QUIT's is, out of test mode, with the switches as they stand
    await h.setSetting('LIVES', '5');
    await h.setSetting('TEST BUTTONS', 'ON');   // read live: it never waits
    let r = await h.check('restart-offered', { shown: await h.restartShown() }, { shot: true });
    h.expect(r.extra.shown === true, `LIVES changed: RESTART TO APPLY shows (${r.extra.shown})`);
    if (r.extra.shown === null) return;   // a build without it (a baseline): nothing more to walk here
    await h.settingsDone();
    await h.startGame(1, 200);   // without the restart: a game on the 3 lives the board took in at its power-on
    r = await h.check('restart-game-before');
    const lives3 = r.machine ? r.machine.lives : null;
    await p.click('#pauseBtn');
    await h.openSettings();
    r = await h.check('restart-paused', { shown: await h.restartShown() });
    h.expect(r.extra.shown === false, `over a paused game it is not offered, though LIVES still waits (${r.extra.shown})`);
    await h.settingsDone();
    await h.pauseQuitTwice();
    await h.untilBar('attract', 200);
    await h.openSettings();
    r = await h.check('restart-after-quit', { shown: await h.restartShown() });
    h.expect(r.extra.shown === false, `QUIT's power-on took LIVES in: nothing waits (${r.extra.shown})`);
    // from the title: back to 3 lives, and the restart
    await h.setSetting('LIVES', '3');
    if (dev) await p.eval('window.__e2eOldMachine = window.machine');
    await p.click('#dip .restart');
    await p.pump(1);
    r = await h.check('restart-title', { fresh: dev ? await p.eval('window.machine !== window.__e2eOldMachine') : null });
    h.expect(r.dom.settings === null && barOf(r) === 'boot', `RESTART TO APPLY closes SETTINGS and powers the game on, hidden (${barOf(r)})`);
    if (dev) h.expect(r.extra.fresh === true, 'a new board, as a pick makes');
    let n = await h.untilBar('attract', 200);
    await h.openSettings();
    r = await h.check('restart-title-done', { ticks: n, shown: await h.restartShown() });
    h.expect(n >= 0 && r.extra.shown === false, `the title ${n} ticks later, and nothing waits (${r.extra.shown})`);
    await h.settingsDone();
    // from test mode: the TEST switch goes off with the restart, and its session ends
    await h.touchButton('#testBtn');
    await p.pump(1000);
    await h.openSettings();
    await h.setSetting('LIVES', '5');
    r = await h.check('restart-test-offered', { shown: await h.restartShown() });
    h.expect(barOf(r) === 'test' && r.extra.shown === true, `in test mode a change offers it too (${barOf(r)}, ${r.extra.shown})`);
    await p.click('#dip .restart');
    await p.pump(1);
    r = await h.check('restart-from-test');
    h.expect(r.dom.settings === null && barOf(r) === 'boot' && r.dom.bar.testBtn.pressed === 'false',
      `out of test mode: the TEST switch off, the power-on bar (${barOf(r)}, TEST pressed ${r.dom.bar.testBtn.pressed})`);
    n = await h.untilBar('attract', 200);
    r = await h.check('restart-from-test-title', { ticks: n }, { shot: true });
    h.expect(n >= 0 && barOf(r) === 'attract' && shown(r, 'testBtn') && r.dom.bar.testBtn.pressed === 'false',
      `the title, TEST shown and off (${barOf(r)}, ${r.dom.bar.testBtn.pressed})`);
    // the game now plays with the 5 lives the restart took in
    await h.startGame(1, 200);
    r = await h.check('restart-game-after');
    if (dev) h.expect(lives3 !== null && r.machine.lives === lives3 + 2, `5 lives after the restart (${lives3} then ${r.machine.lives})`);

    // the Pac-Man board: a restart runs its program's start-up hidden in one go, straight to the title
    await h.pauseQuitTwice();
    await h.untilBar('attract', 200);
    await p.click('#gameBtn');
    await p.pump(5);
    await h.pickSkip('pacman');
    await h.openSettings();
    await h.setSetting('COINAGE', 'FREE PLAY');
    await p.click('#dip .restart');
    await p.pump(2);
    r = await h.check('restart-pacman', {}, { shot: true });
    h.expect(r.dom.settings === null && barOf(r) === 'attract' && !shown(r, 'coinBtn') && !r.dom.bar.p1Btn.disabled,
      `Pac-Man: back on the title at once, in FREE PLAY (${barOf(r)})`);
    if (dev) h.expect(r.machine.credits === -1, `Pac-Man: free play credits (${r.machine.credits})`);
  },

  // ------------------------------------------------------------------ BEST-5 high-score table and name-entry inputs
  async initials(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await h.importRoms('superpac', 'pacnpal');
    await p.eval('__e2e.connectPad()');
    await h.pickSkip('superpac');
    const dev = await h.dev();
    if (!dev) return;   // poking a qualifying score into RAM requires a dev build (window.machine)

    // ---- Super Pac-Man: 1 life via RESTART TO APPLY, qualifying score, all name-entry inputs, cold boot, RESET, CONT
    await h.openSettings();
    await h.setSetting('LIVES', '1');
    await p.click('#dip .restart');
    await h.untilBar('attract', 200);
    await h.startGame(1, 300);
    // save a pre-death game on pause, then unpause and poke a qualifying 1st-place score (50,000)
    await p.click('#pauseBtn');
    let o = await h.check('sp-saved');
    h.expect(!!o.ls[SAVE('superpac')], 'Super Pac-Man: pre-death game saved on pause');
    await p.click('#pauseBtn');
    await p.eval(`__e2e.poke(${0x1000}, 0x00, 'set'); __e2e.poke(${0x1001}, 0x50, 'set'); __e2e.poke(${0x1002}, 0x00, 'set')`);
    // hold a maze direction right into name entry so entry cleanup is exercised
    await p.key('ArrowRight');
    const tSpEntry = await p.pumpUntil('() => window.machine.inNameEntry', 4000);
    await p.pump(4);
    o = await h.check('sp-entry', {
      inNE: await h.mval('window.machine.inNameEntry'),
      ch0: await h.mval('window.machine.board.ram[0x1138 + 4]'),
    }, { shot: true });
    h.expect(tSpEntry > 0 && o.extra.inNE === true, `Super Pac-Man: entered name entry (${tSpEntry} ticks)`);
    h.expect(!o.ls[SAVE('superpac')], 'Super Pac-Man: pre-death RESUME LEVEL save dropped on entering name entry');
    h.expect(o.machine.dir === -1 && !o.machine.button && o.extra.ch0 === 0x41,
      `Super Pac-Man: stick centred, button released, slot 0 starts on A (dir ${o.machine.dir}, ch 0x${o.extra.ch0.toString(16)})`);

    // 1) One finger moving over 12 board frames advances exactly one letter.
    await h.swipeMaze(70, 0, 2);
    await p.pump(12);
    o = await h.check('sp-swipe');
    let ch0 = await h.mval('window.machine.board.ram[0x1138 + 4]');
    h.expect(o.machine.dir === -1 && ch0 === 0x42, `Super Pac-Man: swipe moves exactly 1 letter A -> B (dir ${o.machine.dir}, ch 0x${ch0.toString(16)})`);

    // 2) ArrowRight key moves exactly 1 letter (B -> C) and stops
    await p.key('ArrowRight');
    await p.pump(12);
    o = await h.check('sp-key');
    ch0 = await h.mval('window.machine.board.ram[0x1138 + 4]');
    h.expect(o.machine.dir === -1 && ch0 === 0x43, `Super Pac-Man: ArrowRight moves exactly 1 letter B -> C (dir ${o.machine.dir}, ch 0x${ch0.toString(16)})`);

    // 3) paused on name entry, resumed by a swipe: unpauses AND moves exactly 1 letter (C -> D), does not spin
    await p.click('#pauseBtn');
    o = await h.check('sp-entry-paused');
    h.expect(barOf(o) === 'paused', 'Super Pac-Man: paused on name entry');
    await h.swipeMaze(70, 0);
    await p.pump(12);
    o = await h.check('sp-entry-pause-swipe');
    ch0 = await h.mval('window.machine.board.ram[0x1138 + 4]');
    h.expect(barOf(o) === 'play' && o.machine.dir === -1 && ch0 === 0x44,
      `Super Pac-Man: swipe from pause resumes and moves exactly 1 letter C -> D (bar ${barOf(o)}, dir ${o.machine.dir}, ch 0x${ch0.toString(16)})`);

    // confirm slot 0 ('D') with SPEED button (slot 1 initializes from 0x20 space to 0x41 'A')
    await h.holdFire('sp-confirm-0', 4);
    await p.pump(4);
    const ch1Start = await h.mval('window.machine.board.ram[0x1138 + 5]');
    h.expect(ch1Start === 0x41, `Super Pac-Man: SPEED confirms slot 0 and opens slot 1 on A (0x${ch1Start.toString(16)})`);

    // 4) held on-screen D-pad repeats while held and stops immediately on release
    const [dx, dy] = await p.center('.dpad [data-dir="3"]');
    await p.touchStart(dx, dy);
    await p.pump(56);   // past 32-frame repeat delay + ~3 repeat steps
    const dpadHeld = await h.check('sp-dpad-held', { ch1: await h.mval('window.machine.board.ram[0x1138 + 5]') });
    await p.touchEnd();
    await p.pump(20);   // would step 2-3 more letters if not stopped on release
    const dpadRel = await h.check('sp-dpad-released', { ch1: await h.mval('window.machine.board.ram[0x1138 + 5]') });
    h.expect(dpadHeld.machine.dir === 3 && dpadHeld.extra.ch1 > 0x42,
      `Super Pac-Man: held D-pad repeats (dir ${dpadHeld.machine.dir}, ch 0x${dpadHeld.extra.ch1.toString(16)})`);
    h.expect(dpadRel.machine.dir === -1 && dpadRel.extra.ch1 === dpadHeld.extra.ch1,
      `Super Pac-Man: D-pad stops immediately on release (dir ${dpadRel.machine.dir}, ch 0x${dpadRel.extra.ch1.toString(16)})`);

    // confirm slot 1, then test gamepad hold & stop on slot 2, confirm slot 2
    await h.holdFire('sp-confirm-1', 4);
    await p.pump(4);
    await p.eval(`__e2e.setPad({ ${PAD.RIGHT}: true })`);
    await p.pump(56);
    const padHeld = await h.check('sp-pad-held', { ch2: await h.mval('window.machine.board.ram[0x1138 + 6]') });
    await p.eval(`__e2e.setPad({ ${PAD.RIGHT}: false })`);
    await p.pump(20);
    const padRel = await h.check('sp-pad-released', { ch2: await h.mval('window.machine.board.ram[0x1138 + 6]') });
    h.expect(padHeld.machine.dir === 3 && padHeld.extra.ch2 > 0x42 &&
      padRel.machine.dir === -1 && padRel.extra.ch2 === padHeld.extra.ch2,
    `Super Pac-Man: gamepad repeats while held and stops on release (0x${padHeld.extra.ch2.toString(16)} -> 0x${padRel.extra.ch2.toString(16)})`);

    const wantName = String.fromCharCode(0x44, dpadRel.extra.ch1, padRel.extra.ch2);
    await h.holdFire('sp-confirm-2', 4);
    const tDone = await p.pumpUntil('() => !window.machine.inNameEntry', 60);
    o = await h.check('sp-entry-done', { tDone, tbl: await h.mval('window.machine.highTable') });
    const storedSp = o.ls[TABLE('superpac')] ? JSON.parse(o.ls[TABLE('superpac')]) : null;
    h.expect(tDone >= 0 && storedSp?.[0]?.name === wantName && storedSp?.[0]?.score >= 50000,
      `Super Pac-Man: table saved immediately when name entry ends (${wantName}: ${JSON.stringify(storedSp?.[0])})`);

    // wait for attract, reload, and run a COLD boot WITH self-test (past frame 396 0xEB3B!)
    await h.untilBar('attract', 600);
    await p.reload();
    await h.pick('superpac');
    const tCold = await p.pumpUntil('() => window.machine && window.machine.settled', 600);
    await p.pump(5);
    o = await h.check('sp-cold-boot', { tbl: await h.mval('window.machine.highTable') }, { shot: true });
    h.expect(tCold > 0 && o.machine.high === storedSp[0].score && o.extra.tbl?.[0]?.name === wantName,
      `Super Pac-Man: cold boot past frame 396 restores both top score and table (${o.machine.high}, ${o.extra.tbl?.[0]?.name})`);

    // HIGH SCORE RESET: clears both high and table, restores factory table; also enabled for custom table at defaultHigh
    await h.openSettings();
    let hr = await h.highRow();
    h.expect(hr?.score === String(storedSp[0].score) && hr.value === 'RESET',
      `Super Pac-Man: HIGH SCORE row shows ${storedSp[0].score} beside RESET (${JSON.stringify(hr)})`);
    await h.clickSetting('HIGH SCORE');
    await h.clickSetting('HIGH SCORE');
    o = await h.check('sp-reset', { hr: await h.highRow(), custom: await h.mval('window.machine.hasCustomTable') });
    h.expect(!(HIGH('superpac') in o.ls) && !(TABLE('superpac') in o.ls) && !o.extra.custom &&
      o.extra.hr?.score === null && o.extra.hr?.value === '30000',
    `Super Pac-Man: HIGH SCORE RESET clears high + table and restores factory table (${JSON.stringify(o.extra.hr)}, custom ${o.extra.custom})`);
    await h.settingsDone();

    // custom table at defaultHigh (30,000, no scalar high key): RESET still enabled and span.score shows 30000
    const tie30 = [
      { score: 30000, stage: 2, name: 'T.T' },
      { score: 30000, stage: 0, name: 'A.A' },
      { score: 30000, stage: 0, name: 'B.B' },
      { score: 30000, stage: 0, name: 'C.C' },
      { score: 30000, stage: 0, name: 'D.D' },
    ];
    await p.eval(`localStorage.setItem('${TABLE('superpac')}', ${JSON.stringify(JSON.stringify(tie30))})`);
    await h.openSettings();
    hr = await h.highRow();
    h.expect(hr?.score === '30000' && hr.value === 'RESET',
      `Super Pac-Man: custom table at defaultHigh enables RESET with span.score 30000 (${JSON.stringify(hr)})`);
    await h.clickSetting('HIGH SCORE');
    await h.clickSetting('HIGH SCORE');
    o = await h.check('sp-reset-tie30', { hr: await h.highRow() });
    h.expect(!(TABLE('superpac') in o.ls) && o.extra.hr?.score === null && o.extra.hr?.value === '30000',
      `Super Pac-Man: RESET clears defaultHigh custom table (${JSON.stringify(o.extra.hr)})`);
    await h.settingsDone();

    // CONT reconciliation: ON injects latest stored table; OFF clears stale snapshot initials back to factory table
    await h.startGame(1, 300);
    await p.click('#pauseBtn');
    await h.quit('sp-cont-quit');
    const zz = [
      { score: 55500, stage: 4, name: 'Z.Z' },
      { score: 30000, stage: 0, name: 'A.A' },
      { score: 30000, stage: 0, name: 'B.B' },
      { score: 30000, stage: 0, name: 'C.C' },
      { score: 30000, stage: 0, name: 'D.D' },
    ];
    await p.eval(`localStorage.setItem('${TABLE('superpac')}', ${JSON.stringify(JSON.stringify(zz))})`);
    await p.reload();
    await h.pick('superpac');
    const booted = await p.pumpUntil('() => window.machine?.booted', 600);
    h.expect(booted > 0 && await p.eval("!window.machine.settled && document.querySelector('#contBtn').hidden"),
      'Super Pac-Man: CONT waits for the factory initials table');
    await p.pumpUntil('() => window.machine.settled', 10);
    h.expect(await p.eval("!document.querySelector('#contBtn').hidden"), 'Super Pac-Man: CONT appears once the table is ready');
    await h.touchButton('#contBtn');
    o = await h.check('sp-cont-on', { tbl: await h.mval('window.machine.highTable') });
    h.expect(o.extra.tbl?.[0]?.name === 'Z.Z' && o.extra.tbl?.[0]?.score === 55500,
      `Super Pac-Man: CONT with SAVE HIGH SCORE ON reconciles stored table (${JSON.stringify(o.extra.tbl?.[0])})`);
    // re-save while Z.Z is in RAM, QUIT, turn SAVE HIGH SCORE OFF, then CONT: stale Z.Z must be wiped to factory
    await p.click('#pauseBtn');
    await p.pump(4);
    await p.click('#pauseBtn');
    await h.quit('sp-cont-off-quit');
    await h.openSettings();
    await h.setSetting('SAVE HIGH SCORE', 'OFF');
    await h.settingsDone();
    await h.touchButton('#contBtn');
    o = await h.check('sp-cont-off', { custom: await h.mval('window.machine.hasCustomTable') });
    h.expect(o.extra.custom === false,
      `Super Pac-Man: CONT with SAVE HIGH SCORE OFF clears stale snapshot initials (custom ${o.extra.custom})`);
    await h.quit('sp-cont-done-quit');
    await h.openSettings();
    await h.setSetting('SAVE HIGH SCORE', 'ON');
    await h.settingsDone();
    await p.click('#gameBtn');

    // ---- Pac & Pal: held FIRE across death/GAME OVER does not lock 'A', swipe moves 1 letter, D-pad repeats & stops
    await h.pickSkip('pacnpal');
    await h.openSettings();
    await h.setSetting('LIVES', '1');
    await p.click('#dip .restart');
    await h.untilBar('attract', 200);
    await h.startGame(1, 320);
    await p.eval(`__e2e.poke(${0x116a}, 0x00, 'set'); __e2e.poke(${0x116b}, 0x50, 'set'); __e2e.poke(${0x116c}, 0x00, 'set')`);
    // hold FIRE continuously across last death and GAME OVER into name entry (tests 0xB15C frame-0 bug guard!)
    const [fx, fy] = await p.center('#fire');
    await p.touchStart(fx, fy);
    const tPpEntry = await p.pumpUntil('() => window.machine.inNameEntry', 5000);
    await p.pump(4);
    o = await h.check('pp-entry', {
      inNE: await h.mval('window.machine.inNameEntry'),
      slot: await h.mval('window.machine.board.ram[0x1085]'),
    }, { shot: true });
    await p.touchEnd();
    await p.pump(2);
    h.expect(tPpEntry > 0 && o.extra.inNE === true && o.extra.slot === 0,
      `Pac & Pal: held FIRE across GAME OVER does not auto-confirm A (ticks ${tPpEntry}, slot ${o.extra.slot})`);
    h.expect(!isOn(o) && !o.machine.button && o.machine.dir === -1,
      `Pac & Pal: FIRE released and stick centred on entering name entry (on ${isOn(o)}, btn ${o.machine.button}, dir ${o.machine.dir})`);

    // swipe right moves exactly 1 letter (A -> B), confirmed by FIRE
    await h.swipeMaze(70, 0);
    await p.pump(12);
    await h.holdFire('pp-confirm-0', 4);
    await p.pump(4);
    o = await h.check('pp-slot0', {
      slot: await h.mval('window.machine.board.ram[0x1085]'),
      name: await h.mval('window.machine.highTable?.[0]?.name'),
    });
    h.expect(o.extra.slot === 1 && o.extra.name === 'B  ',
      `Pac & Pal: swipe moves exactly 1 letter A -> B (slot ${o.extra.slot}, name ${JSON.stringify(o.extra.name)})`);

    // held D-pad repeats on slot 1 and stops on release (Pac & Pal repeats every ~12-13f)
    const [pdx, pdy] = await p.center('.dpad [data-dir="3"]');
    await p.touchStart(pdx, pdy);
    await p.pump(45);
    const ppHeldDir = await h.mval('window.machine.dir');
    await p.touchEnd();
    await p.pump(20);   // 20 frames idle would advance 1-2 more letters if not stopped
    const ppRelDir = await h.mval('window.machine.dir');
    await h.holdFire('pp-confirm-1', 4);
    await p.pump(4);
    await h.holdFire('pp-confirm-2', 4);
    const tPpDone = await p.pumpUntil('() => !window.machine.inNameEntry', 60);
    o = await h.check('pp-entry-done', { ppHeldDir, ppRelDir, tPpDone });
    const storedPp = o.ls[TABLE('pacnpal')] ? JSON.parse(o.ls[TABLE('pacnpal')]) : null;
    h.expect(ppHeldDir === 3 && ppRelDir === -1 && tPpDone >= 0 &&
      storedPp?.[0]?.name?.startsWith('B') && storedPp[0].name.charCodeAt(1) > 0x42 && storedPp[0].name[2] === 'A',
    `Pac & Pal: D-pad repeats and stops on release; table saved (${JSON.stringify(storedPp?.[0])})`);

    // reload and pickSkip: Pac & Pal table survives reload
    await h.untilBar('attract', 600);
    await p.reload();
    await h.pickSkip('pacnpal');
    o = await h.check('pp-reload', { tbl: await h.mval('window.machine.highTable') }, { shot: true });
    h.expect(o.extra.tbl?.[0]?.name === storedPp[0].name && o.extra.tbl?.[0]?.score === storedPp[0].score,
      `Pac & Pal: BEST-5 table persists across reload (${JSON.stringify(o.extra.tbl?.[0])})`);
  },

  // ------------------------------------------------------------------ BACKUP on SETTINGS: EXPORT and IMPORT
  // At 320 px wide. The browser has no saveBackup on the bridge, so EXPORT downloads; then a stand-in saveBackup
  // takes the shell's path. IMPORT asks for a second tap, opens the file chooser, and takes the file through the
  // input. A refused file changes nothing; an imported one restarts the game with the file's settings, and keeps the
  // higher of each score.
  async backup(p, ctx) {
    const h = mh(p, ctx);
    await p.load();
    await p.setViewport({ width: 320, height: 640, dpr: 2, mobile: true }, true);
    await h.importRoms('superpac');
    // a phone that has played: two top scores and Pac & Pal's table stored
    const TBL = [{ score: 98760, stage: 9, name: 'ABC' }, { score: 50000, stage: 4, name: 'D.E' },
      { score: 30000, stage: 0, name: '   ' }, { score: 30000, stage: 0, name: '   ' }, { score: 30000, stage: 0, name: '   ' }];
    await p.eval(`localStorage.setItem('pellet80.mspac.high', '123450');
      localStorage.setItem('pellet80.superpac.high', '250000');
      localStorage.setItem('pellet80.pacnpal.table', ${JSON.stringify(JSON.stringify(TBL))}); true`);
    await h.pickSkip('superpac');
    const dev = await h.dev();
    const HELP = 'A backup includes personal bests, high scores, initials and settings. ROMs and games in progress stay on this device.';
    const NOTHING = 'Nothing was changed.';
    const block = () => p.eval(`(() => {
      const s = document.querySelector('#dip > section.backup');
      if (!s) return null;
      const st = s.querySelector('.backup-status');
      return {
        prev: s.previousElementSibling?.className ?? null, next: s.nextElementSibling?.className ?? null,
        heading: s.querySelector('h2')?.textContent ?? null,
        buttons: [...s.querySelectorAll('button')].map((b) => ({
          text: b.textContent, disabled: b.disabled, cls: b.className, h: Math.round(b.getBoundingClientRect().height),
        })),
        status: st && !st.hidden ? st.textContent : null, err: !!st && st.classList.contains('err'),
        help: s.querySelector('.backup-help')?.textContent ?? null,
        fits: document.getElementById('dip').scrollWidth <= innerWidth &&
          [...s.querySelectorAll('*')].every((c) => c.getBoundingClientRect().right <= innerWidth + 0.5),
      };
    })()`);
    const stored = () => p.eval('JSON.stringify(Object.entries(localStorage).sort())');
    /** The file the chooser would give, set on IMPORT's input straight away (the walk intercepts the chooser). */
    const give = (text) => p.eval(`(() => {
      const input = document.getElementById('backupInput');
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(text)}], 'backup.json', { type: 'application/json' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      return true;
    })()`);
    const settled = (what) => p.waitFor(`document.getElementById('dip').hidden ||
      !document.querySelector('#dip .backup-status').hidden`, 5000, what);

    // the block: after RESTART TO APPLY, before the GitHub link; its heading not one of the rows' blocks
    await h.openSettings();
    let o = await h.check('backup-block', { block: await block(), blocks: await h.blocks() }, { shot: true });
    let b = o.extra.block;
    h.expect(b?.heading === 'BACKUP' && b.buttons.map((x) => x.text).join() === 'EXPORT,IMPORT' &&
      b.buttons.every((x) => !x.disabled && x.h >= 44), `BACKUP: EXPORT and IMPORT, 44 px high or more (${JSON.stringify(b?.buttons)})`);
    h.expect(b?.prev === 'restart' && b.next === 'github' && b.help === HELP && b.status === null,
      `before the GitHub link, with its help sentence and no status yet (${b?.prev}, ${b?.next})`);
    h.expect(b?.fits === true, 'it fits 320 px');
    h.expect(!/BACKUP/.test(o.extra.blocks), `the rows' blocks are as they were (${o.extra.blocks})`);

    // EXPORT in a plain browser: a download of the file
    await p.eval(`(() => {
      window.__e2eDownloads = [];
      const url = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => { window.__e2eBlob = blob; return url(blob); };
      HTMLAnchorElement.prototype.click = function () { window.__e2eDownloads.push(this.download); };
      return true;
    })()`);
    await p.click('#dip .backup-export');
    const file = await p.eval('window.__e2eBlob ? window.__e2eBlob.text() : null');
    const names = await p.eval('window.__e2eDownloads');
    const f = file ? JSON.parse(file) : null;
    o = await h.check('backup-export', {
      block: await block(), names: names.length,
      file: f && { app: f.app, format: f.format, highScores: f.highScores, tables: Object.keys(f.highTables), volume: f.settings.volume },
    });
    h.expect(o.extra.block.status === 'Backup downloaded.' && names.length === 1 &&
      /^pellet80-backup-\d{4}-\d{2}-\d{2}\.json$/.test(names[0]), `EXPORT downloads ${names[0]}, and says so`);
    h.expect(f?.app === 'Pellet80' && f.format === 1 && f.highScores.mspac === 123450 && f.highScores.superpac === 250000 &&
      f.highScores.pacman === 0 && o.extra.file.tables.join() === 'pacnpal' && f.settings.volume === 100,
      `the file holds the stored scores, the table and the settings (${JSON.stringify(o.extra.file)})`);

    // the shell's saveBackup, when the bridge has it: the picker's outcome comes back
    await p.eval(`window.AndroidApp.saveBackup = (text, name) => {
      window.__e2eSaved = { app: JSON.parse(text).app, name: /^pellet80-backup-\\d{4}-\\d{2}-\\d{2}\\.json$/.test(name) };
      return true;
    }; true`);
    await p.click('#dip .backup-export');
    const sent = await p.eval('window.__e2eSaved');
    const waiting = (await block()).status;
    await p.eval(`__pellet80BackupSaved('saved'); true`);
    const saved = (await block()).status;
    await p.eval(`__pellet80BackupSaved('failed'); true`);
    const failed = await block();
    await p.eval(`__pellet80BackupSaved('cancelled'); true`);
    const cancelled = (await block()).status;
    await p.eval(`window.AndroidApp.saveBackup = () => false; true`);
    await p.click('#dip .backup-export');
    const refused = (await block()).status;
    o = await h.check('backup-bridge', { sent, waiting, saved, failed: failed.status, cancelled, refused, downloads: await p.eval('window.__e2eDownloads.length') });
    h.expect(sent?.app === 'Pellet80' && sent.name === true && waiting === null && o.extra.downloads === 1,
      `with the bridge's saveBackup, the file goes to the shell, not a download (${JSON.stringify(sent)})`);
    h.expect(saved === 'Backup saved.' && failed.status === 'The backup could not be saved.' && failed.err &&
      cancelled === null && refused === 'The backup could not be saved.',
      `the shell's outcomes: ${saved} / ${failed.status} / ${cancelled} / ${refused}`);
    await p.eval('delete window.AndroidApp.saveBackup; true');

    // the phone changes: VOLUME 50, Ms. Pac-Man's score gone, Super Pac-Man's higher than the file's
    await h.setSetting('VOLUME', '50%');
    await p.eval(`localStorage.removeItem('pellet80.mspac.high'); localStorage.setItem('pellet80.superpac.high', '300000'); true`);

    // IMPORT: IMPORT? first, then the chooser
    await p.click('#dip .backup-import');
    o = await h.check('backup-import-armed', { block: await block() });
    h.expect(o.extra.block.buttons[1].text === 'IMPORT?' && /\bconfirm\b/.test(o.extra.block.buttons[1].cls) && o.choosers === 0,
      `the first tap asks IMPORT?, no chooser yet (${o.extra.block.buttons[1].text}, ${o.choosers})`);
    await p.click('#dip .backup-import');
    o = await h.check('backup-import-chooser', { block: await block() });
    h.expect(o.choosers === 1 && o.extra.block.buttons[1].text === 'IMPORT', `the second opens the chooser (${o.choosers})`);
    // the file as exported, plus a Super Pac-Man table, where the phone has none stored
    const SPTBL = [{ score: 280000, stage: 15, name: 'XYZ' }, { score: 200000, stage: 11, name: 'Q.R' },
      { score: 150000, stage: 8, name: 'ST ' }, { score: 100000, stage: 5, name: 'UVW' }, { score: 50000, stage: 2, name: 'A.A' }];
    await give(JSON.stringify({ ...f, highTables: { ...f.highTables, superpac: SPTBL } }));
    await settled('IMPORT');
    await p.pump(1);
    o = await h.check('backup-imported', {}, { shot: true });
    const st = o.ls['pellet80.settings'] ? JSON.parse(o.ls['pellet80.settings']) : null;
    h.expect(o.dom.settings === null && barOf(o) === 'boot' &&
      o.dom.toast === 'Backup imported. Scores that were higher on this phone were kept.',
      `imported: SETTINGS closes, the game powers on again, and the toast says so (${barOf(o)}, ${o.dom.toast})`);
    h.expect(o.ls['pellet80.mspac.high'] === '123450' && o.ls['pellet80.superpac.high'] === '300000' && st?.volume === 100,
      `the file's score is back, the phone's higher one stays, VOLUME is the file's (${o.ls['pellet80.mspac.high']}, ${o.ls['pellet80.superpac.high']}, ${st?.volume})`);
    let n = await h.untilBar('attract', 200);
    await p.pump(5);
    o = await h.check('backup-imported-title', {
      ticks: n, high: dev ? await h.mval('window.machine.high') : null,
      table: dev ? await h.mval('window.machine.highTable') : null,
    });
    h.expect(n >= 0 && o.dom.toast?.startsWith('Backup imported.'), `the title, the toast still up (${n}, ${o.dom.toast})`);
    const spStored = o.ls['pellet80.superpac.table'] ? JSON.parse(o.ls['pellet80.superpac.table']) : null;
    h.expect(JSON.stringify(spStored) === JSON.stringify(SPTBL), `the file's Super Pac-Man table is stored (${JSON.stringify(spStored?.[0])})`);
    if (dev) h.expect(o.extra.high === 300000, `the title shows the kept high score (${o.extra.high})`);
    if (dev) h.expect(JSON.stringify(o.extra.table) === JSON.stringify(SPTBL),
      `the board has the imported table (${JSON.stringify(o.extra.table?.[0])})`);
    await h.openSettings();
    h.expect((await h.settingValue('VOLUME')) === '100%', 'SETTINGS shows the file\'s VOLUME');

    // refused files: the reason under the buttons, SETTINGS stays, storage unchanged
    const refusals = [
      ['not-backup', 'hello', `This file is not a Pellet80 backup. ${NOTHING}`],
      ['bad-score', JSON.stringify({ ...f, highScores: { ...f.highScores, mspac: -10 } }), `A high score in this backup is damaged. ${NOTHING}`],
      ['newer', JSON.stringify({ ...f, format: 2 }), `This backup was made by a newer version of Pellet80. Update the app to import it. ${NOTHING}`],
    ];
    for (const [label, text, want] of refusals) {
      const before = await stored();
      await p.click('#dip .backup-import');
      await p.click('#dip .backup-import');
      await give(text);
      await settled(`IMPORT ${label}`);
      o = await h.check(`backup-refused-${label}`, { block: await block(), same: before === (await stored()) });
      h.expect(o.dom.settings !== null && o.extra.block.status === want && o.extra.block.err && o.extra.same && o.extra.block.fits,
        `${label}: "${o.extra.block.status}", nothing stored changed (${o.extra.same})`);
    }

    // over a paused game IMPORT is locked; EXPORT is not
    await h.settingsDone();
    await h.startGame(1, 200);
    await p.click('#pauseBtn');
    await h.openSettings();
    await p.click('#dip .backup-import');
    o = await h.check('backup-paused', { block: await block() }, { shot: true });
    b = o.extra.block;
    h.expect(b.buttons[0].disabled === false && b.buttons[1].disabled === true && b.buttons[1].text === 'IMPORT' && o.choosers === 0,
      `paused: EXPORT offered, IMPORT locked (${JSON.stringify(b.buttons.map((x) => [x.text, x.disabled]))})`);
    await h.settingsDone();
  },
};

// ------------------------------------------------------------------ the game's button in every viewport and PAD setting
export const NEW_LAYOUTS = ['phone', 'short', 'phoneLand', 'tablet'];
export async function newLayout(p, ctx, vpName, VIEWPORTS) {
  const h = mh(p, ctx);
  const v = VIEWPORTS[vpName];
  await p.load();
  await h.importRoms('superpac');
  await h.pickSkip('superpac');
  let gesture = null;
  /** Check the button's box and side at a checkpoint (`state`: the bar it was taken under) in viewport `vp`. */
  const boxes = async (label, state, vp = v) => {
    const o = await h.check(label, {}, { shot: true });
    const g = bridge(o, 'gesture').at(-1);
    if (g) gesture = g;
    const bad = boxProblems(o, vp);
    h.expect(bad.length === 0, `${label}: the button on screen, clear of the D-pad, bar and picture (${bad.join('; ') || o.dom.fire?.rect})`);
    if (o.dom.fire) {
      const [ok, rule] = sideOf(o, vp);
      h.expect(ok, `${label}: the button ${rule} (button ${o.dom.fire.rect}, D-pad ${o.dom.dpad?.rect}, picture ${o.dom.layout.canvas})`);
      const f = o.dom.fire.rect;
      if ((f[0] < 40 || vp.width - f[0] - f[2] < 40) && gesture) {
        h.expect(gesture[0] <= f[1] && gesture[1] >= f[1] + f[3], `${label}: an edge swipe over the button steers, not Back (band ${gesture})`);
      }
    }
    h.expect(barOf(o) === state, `${label}: ${state} bar (${barOf(o)})`);
    // every button of the bar shows: none is cut off where the bar ends (in landscape it slides, which nothing says)
    const cut = await p.eval(`(() => { const b = document.getElementById('bar'); return b.scrollHeight - b.clientHeight; })()`);
    h.expect(cut <= 0, `${label}: the bar's buttons all fit in it (${cut} px cut off)`);
    return o;
  };
  await boxes(`${vpName}-title`, 'attract');
  for (let k = 0; k < 4; k++) {
    await h.openSettings();
    const pad = await h.clickSetting('PAD');
    await h.settingsDone();
    await p.pump(5);
    const tag = `${vpName}-${pad}`;
    await boxes(`${tag}-title`, 'attract');
    await h.startGame(1, 200);
    let o = await boxes(`${tag}-play`, 'play');
    const [held, released] = await h.holdFire(`${tag}-fire`, 4);
    h.expect(isOn(held) && !isOn(released), `${tag}: the button lights where it is, and goes out`);
    if (held.machine) h.expect(held.machine.button && !released.machine.button, `${tag}: and holds the game's button`);
    if (pad !== 'HIDDEN') {
      // a thumb on the D-pad, the other on the button
      const [dx, dy] = await p.center('.dpad [data-dir="1"]');
      const [fx, fy] = await p.center('#fire');
      await p.touches('touchStart', [{ x: dx, y: dy, id: 1 }]);
      await p.touches('touchStart', [{ x: dx, y: dy, id: 1 }, { x: fx, y: fy, id: 2 }]);
      await p.pump(5);
      o = await h.check(`${tag}-two-thumbs`);
      h.expect(o.dom.dpad.on.join() === '1' && isOn(o), `${tag}: D-pad left and the button held together`);
      if (o.machine) h.expect(o.machine.dir === 1 && o.machine.button, `${tag}: the board steers left with the button held (${o.machine.dir}, ${o.machine.button})`);
      await p.touches('touchEnd', [{ x: dx, y: dy, id: 1 }]);
      await p.pump(3);
      o = await h.check(`${tag}-two-thumbs-dpad-up`);
      h.expect(o.dom.dpad.on.length === 0 && isOn(o), `${tag}: the D-pad let go, the button still held`);
      if (o.machine) h.expect(o.machine.button, `${tag}: button still held`);
      // the tap guard follows each finger: PAUSE taken while the other finger holds the button
      await p.click('#pauseBtn');
      o = await h.check(`${tag}-pause-holding`);
      h.expect(barOf(o) === 'paused' && isOn(o), `${tag}: PAUSE pauses while the button is held (${barOf(o)})`);
      await p.touches('touchEnd', [{ x: fx, y: fy, id: 2 }]);
      await p.pump(2);
      o = await h.check(`${tag}-pause-let-go`);
      h.expect(barOf(o) === 'paused' && !isOn(o), `${tag}: letting go of the button keeps the pause`);
    } else {
      // PAD HIDDEN: one thumb swipes on the maze while the other holds the button
      const [cx, cy] = await p.center('#screen');
      const [fx, fy] = await p.center('#fire');
      await p.touches('touchStart', [{ x: cx, y: cy, id: 1 }]);
      await p.touches('touchStart', [{ x: cx, y: cy, id: 1 }, { x: fx, y: fy, id: 2 }]);
      for (let s = 1; s <= 6; s++) await p.touches('touchMove', [{ x: cx - 12 * s, y: cy, id: 1 }, { x: fx, y: fy, id: 2 }]);
      await p.pump(4);
      o = await h.check(`${tag}-swipe-and-button`);
      h.expect(isOn(o), `${tag}: the button held while the other thumb swipes`);
      if (o.machine) h.expect(o.machine.dir === 1 && o.machine.button, `${tag}: swiping left steers with the button held (${o.machine.dir}, ${o.machine.button})`);
      await p.touches('touchEnd', [{ x: fx, y: fy, id: 2 }]);
      for (let s = 1; s <= 6; s++) await p.touches('touchMove', [{ x: cx - 72, y: cy - 12 * s, id: 1 }]);
      await p.pump(4);
      o = await h.check(`${tag}-swipe-on`);
      h.expect(!isOn(o), `${tag}: the button let go`);
      if (o.machine) h.expect(o.machine.dir === 0 && !o.machine.button, `${tag}: the swipe goes on steering, up now (${o.machine.dir}, ${o.machine.button})`);
      await p.touchEnd();
      await p.pump(2);
      // a swipe that starts on the button holds the button and does not steer
      await p.touchStart(fx, fy);
      for (let s = 1; s <= 6; s++) await p.touchMove(fx - 14 * s, fy);
      await p.pump(4);
      o = await h.check(`${tag}-swipe-from-button`);
      h.expect(isOn(o), `${tag}: a swipe that starts on the button holds it`);
      if (o.machine) h.expect(o.machine.button && o.machine.dir === 0, `${tag}: and does not steer (dir ${o.machine.dir})`);
      await p.touchEnd();
      await p.pump(2);
      await p.click('#pauseBtn');
    }
    await boxes(`${tag}-paused`, 'paused');
    await h.quit(`${tag}-quit`);
    await boxes(`${tag}-title-cont`, 'attract');
  }
  // a live turn to the other orientation and back
  const turned = { ...v, width: v.height, height: v.width };
  await p.setViewport(turned, true);
  await p.pump(5);
  await boxes(`${vpName}-rotated`, 'attract', turned);
  await p.setViewport(v, true);
  await p.pump(5);
  await boxes(`${vpName}-rotated-back`, 'attract');
}
