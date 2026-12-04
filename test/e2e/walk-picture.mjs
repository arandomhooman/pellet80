// The walk's sections for the picture settings: SCREEN EFFECT CRT (the WebGL shader, src/app/crt.ts) and SCALING
// WHOLE NUMBER (src/scaling.ts). run.mjs runs them on build B only, twice (HEAD_ONLY).
//
// - crt: the shader's canvas replaces the picture with no overlay or filter; it draws only when the picture is stale
//   (two passes a display frame in play, none while paused); a paused picture comes back the same after a turn of
//   the screen, a resize, and a lost WebGL context (WEBGL_lose_context); a game switch and the black of a hidden run
//   go through it; SCANLINES and OFF give #screen back; and with no WebGL, or a shader that can't build, the app
//   draws SCANLINES for the session without touching the stored setting or throwing.
// - scaling: WHOLE NUMBER in every viewport: the backing store 224k x 288k for the largest whole k inside FIT's box,
//   the picture inside that box, clear of the bar, the D-pad and the game's button, with CRT too, and after a turn.
//
// The shader's picture is read from page screenshots. Checkpoints hold only facts about it (lit, equal to an earlier
// one), never its pixels, so the two runs compare equal on any GPU. Exact whole-pixel scaling needs a real device
// scale factor, which CDP's emulated one is not: test/e2e/scaling.mjs measures it.
import { barOf, helpers } from './walk.mjs';
import { boxProblems } from './walk-mappy.mjs';
import { VIEWPORTS } from './lib.mjs';
import { readPng } from './png.mjs';
import { wholeScale } from '../../src/scaling.ts';

const W = 224, H = 288;

function ph(p, ctx) {
  const h = helpers(p, ctx);
  const x = {
    untilBar: (mode, max) => p.pumpUntil(`() => document.body.dataset.bar === '${mode}'`, max),
    async pickSkip(game) {
      await h.pick(game);
      await p.pump(30);
      await p.tap('#screen');
      return x.untilBar('attract', 200);
    },
    async startGame(playTicks = 200) {
      await h.touchButton('#coinBtn');
      await p.pump(20);
      await h.touchButton('#p1Btn');
      if ((await p.eval('document.body.dataset.bar')) === 'attract') await h.touchButton('#p1Btn');
      await p.pump(playTicks);
    },
    /** Set a SETTINGS row on the SETTINGS screen and close it. */
    async set(label, value) {
      await h.openSettings();
      await h.setSetting(label, value);
      await h.settingsDone();
    },
    /** How the picture is shown: body classes, the WebGL canvas, #screen's visibility and filter, the overlay. */
    picture: () => p.eval(`(() => {
      const s = document.getElementById('screen'), g = document.getElementById('crtgl'), o = document.getElementById('crt');
      const cs = getComputedStyle(s);
      return {
        crt: document.body.classList.contains('crt'), crtgl: document.body.classList.contains('crtgl'),
        gl: g ? { shown: getComputedStyle(g).display !== 'none', w: g.width, h: g.height } : null,
        screen: { w: s.width, h: s.height, visible: cs.visibility === 'visible', filter: cs.filter },
        overlay: getComputedStyle(o).display !== 'none',
        stored: JSON.parse(localStorage.getItem('pellet80.settings') || '{}').crt ?? null,
      };
    })()`),
    /** The device pixels of element `sel`'s box in a page screenshot, and how many of them are lit. */
    async region(sel) {
      const r = await p.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
        return [r.left, r.top, r.width, r.height, devicePixelRatio]; })()`);
      const { data } = await p.send('Page.captureScreenshot', { format: 'png' });
      const img = readPng(Buffer.from(data, 'base64'));
      const [l, t, w, hh, d] = r;
      const x0 = Math.round(l * d), y0 = Math.round(t * d), x1 = Math.round((l + w) * d), y1 = Math.round((t + hh) * d);
      const rw = x1 - x0, rh = y1 - y0, buf = Buffer.alloc(rw * rh * 4);
      for (let y = y0; y < y1; y++) Buffer.from(img.rgba.buffer, img.rgba.byteOffset + (y * img.width + x0) * 4, rw * 4).copy(buf, (y - y0) * rw * 4);
      let lit = 0;
      for (let i = 0; i < buf.length; i += 4) if (buf[i] > 48 || buf[i + 1] > 48 || buf[i + 2] > 48) lit++;
      return { w: rw, h: rh, buf, lit };
    },
  };
  return Object.assign(h, x);
}
const same = (a, b) => a.w === b.w && a.h === b.h && a.buf.equals(b.buf);

/** Count the shader's draw calls from here on (__e2e_draws). */
const COUNT_DRAWS = `(() => {
  window.__e2e_draws = 0;
  const d = WebGLRenderingContext.prototype.drawArrays;
  WebGLRenderingContext.prototype.drawArrays = function (...a) { window.__e2e_draws++; return d.apply(this, a); };
  return true;
})()`;

/** Pages where WebGL can't be had (getContext gives none) or where the shader can't build (no highp float). */
const NO_WEBGL = `(() => { const g = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (t, o) { return /webgl/i.test(t) ? null : g.call(this, t, o); }; })();`;
const NO_HIGHP = `(() => { const f = WebGLRenderingContext.prototype.getShaderPrecisionFormat;
  WebGLRenderingContext.prototype.getShaderPrecisionFormat = function (s, t) {
    return t === this.HIGH_FLOAT ? { rangeMin: 0, rangeMax: 0, precision: 0 } : f.call(this, s, t); }; })();`;

export const PICTURE_SECTIONS = {
  // ------------------------------------------------------------------ SCREEN EFFECT CRT
  async crt(p, ctx) {
    const h = ph(p, ctx);
    await p.load();
    await h.importRoms('pacman', 'superpac');
    await h.pickSkip('pacman');
    await p.pump(30);
    let pic = await h.picture();
    h.expect(!pic.crt && !pic.crtgl && !pic.gl && !pic.overlay && pic.screen.visible && pic.screen.filter === 'none',
      `OFF, the default: #screen as it was, no WebGL canvas (${JSON.stringify(pic)})`);
    await p.eval(COUNT_DRAWS);
    await h.set('SCREEN EFFECT', 'CRT');
    await p.pump(1);
    pic = await h.picture();
    let o = await h.check('crt-on', { pic }, { shot: true });
    h.expect(pic.crtgl && !pic.crt && pic.gl?.shown && !pic.screen.visible && !pic.overlay && pic.screen.filter === 'none',
      `CRT: the shader's canvas shows, #screen hidden, no scanline overlay or filter (${JSON.stringify(pic)})`);
    h.expect(pic.gl?.w === pic.screen.w && pic.gl?.h === pic.screen.h, `the WebGL canvas has #screen's backing size (${pic.gl?.w} x ${pic.gl?.h})`);
    h.expect(pic.stored === 'crt', `stored as crt (${pic.stored})`);
    let shot = await h.region('#stage');
    h.expect(shot.lit > 2000, `the shader's picture is on the screen (${shot.lit} lit device pixels)`);
    h.expect(o.logs.errors.length === 0 && o.exceptions.length === 0 && o.console.length === 0, 'no error');

    // draws only when the picture is stale: two passes a display frame in play, none while paused
    await h.startGame(150);
    let before = await p.eval('window.__e2e_draws');
    await p.pump(60);
    const playing = (await p.eval('window.__e2e_draws')) - before;
    await p.click('#pauseBtn');
    await p.pump(1);
    before = await p.eval('window.__e2e_draws');
    await p.pump(120);
    const paused = (await p.eval('window.__e2e_draws')) - before;
    o = await h.check('crt-draws', { playing, paused });
    h.expect(playing === 120 && paused === 0, `60 ticks of play take 120 draws (two passes each), 120 ticks paused none (${playing}, ${paused})`);
    h.expect(barOf(o) === 'paused', 'paused');

    // a paused picture after a turn of the screen and a resize: the same picture back
    const A = await h.region('#stage');
    h.expect(A.lit > 2000, `the paused picture shows (${A.lit} lit)`);

    // SETTINGS over the paused game (SET is on the paused bar): SCREEN EFFECT and SCALING change the paused picture at
    // once, and going back gives the very same picture; the game stays paused throughout
    await h.set('SCREEN EFFECT', 'OFF');
    await p.pump(1);
    pic = await h.picture();
    o = await h.check('crt-paused-off', { pic, black: await p.eval('__e2e.canvasBlack()') });
    h.expect(barOf(o) === 'paused' && !pic.crt && !pic.crtgl && pic.screen.visible && pic.gl.w === 1 && !o.extra.black,
      `paused, SCREEN EFFECT OFF: #screen shows the paused picture, the WebGL canvas emptied (${JSON.stringify(pic)})`);
    await h.set('SCREEN EFFECT', 'CRT');
    await p.pump(1);
    pic = await h.picture();
    o = await h.check('crt-paused-crt', { pic, same: same(A, await h.region('#stage')) });
    h.expect(barOf(o) === 'paused' && pic.crtgl && o.extra.same, `paused, CRT again: the same paused picture through the shader (${JSON.stringify(pic)})`);
    await h.set('SCALING', 'WHOLE NUMBER');
    await p.pump(1);
    const whole = await h.region('#stage');
    pic = await h.picture();
    o = await h.check('crt-paused-whole', { pic, lit: whole.lit });
    h.expect(barOf(o) === 'paused' && pic.crtgl && pic.gl.w === pic.screen.w && whole.lit > 1000,
      `paused, SCALING WHOLE NUMBER: the paused picture at its new size (${pic.gl.w} x ${pic.gl.h}, ${whole.lit} lit)`);
    await h.set('SCALING', 'FIT');
    await p.pump(1);
    o = await h.check('crt-paused-fit', { same: same(A, await h.region('#stage')) });
    h.expect(barOf(o) === 'paused' && o.extra.same, 'paused, SCALING FIT again: the same paused picture as before');
    h.expect(o.exceptions.length === 0 && o.logs.errors.length === 0 && o.console.length === 0, 'no error from SETTINGS over a paused game');
    const v = p.viewport;
    for (const [name, vp] of [['turn', { ...v, width: v.height, height: v.width }], ['resize', { ...v, width: v.width - 40, height: v.height - 120 }]]) {
      await p.setViewport(vp, true);
      await p.pump(1);
      const turned = await h.region('#stage');
      pic = await h.picture();
      h.expect(pic.crtgl && pic.gl.w === pic.screen.w && pic.gl.h === pic.screen.h && turned.lit > 1000,
        `${name}: the paused picture is drawn again at the new size (${pic.gl.w} x ${pic.gl.h}, ${turned.lit} lit)`);
      await p.setViewport(v, true);
      await p.pump(1);
      const back = await h.region('#stage');
      o = await h.check(`crt-${name}-back`, { same: same(A, back) });
      h.expect(o.extra.same, `${name} and back: the paused picture is the same as before`);
      h.expect(barOf(o) === 'paused', `${name}: still paused`);
    }

    // back from the background while paused: the picture is drawn once more with no input (the shader's canvas keeps
    // no drawing buffer, and a WebView may drop what it showed), and it is the same picture
    before = await p.eval('window.__e2e_draws');
    await p.eval('__e2e.setHidden(true)');
    await p.pump(30);
    const whileHidden = (await p.eval('window.__e2e_draws')) - before;
    await p.eval('__e2e.setHidden(false)');
    await p.pump(2);
    const againDraws = (await p.eval('window.__e2e_draws')) - before;
    const again = await h.region('#stage');
    o = await h.check('crt-visible-again', { whileHidden, draws: againDraws, same: same(A, again) });
    h.expect(whileHidden === 0 && againDraws === 2, `hidden: no draw; shown again: one (two passes) (${whileHidden}, ${againDraws})`);
    h.expect(o.extra.same && barOf(o) === 'paused', 'shown again: the same paused picture, still paused');

    // a lost WebGL context while paused: SCANLINES on #screen meanwhile; when it comes back, the shader again, with
    // no input
    await p.eval(`(() => {
      window.__e2e_gl = [];
      const c = document.getElementById('crtgl');
      c.addEventListener('webglcontextlost', () => window.__e2e_gl.push('lost'));
      c.addEventListener('webglcontextrestored', () => window.__e2e_gl.push('restored'));
      window.__e2e_lose = c.getContext('webgl').getExtension('WEBGL_lose_context');
      window.__e2e_lose.loseContext();
      return true;
    })()`);
    await p.waitFor(`window.__e2e_gl.includes('lost')`, 5000, 'webglcontextlost');
    await p.pump(1);
    pic = await h.picture();
    o = await h.check('crt-lost', { pic, black: await p.eval('__e2e.canvasBlack()') });
    h.expect(pic.crt && !pic.crtgl && pic.screen.visible && !o.extra.black,
      `context lost: SCANLINES drawn on #screen meanwhile (${JSON.stringify(pic)}, black ${o.extra.black})`);
    h.expect(pic.stored === 'crt' && barOf(o) === 'paused', 'the setting stays CRT, the game paused');
    await p.eval('window.__e2e_lose.restoreContext(), true');
    await p.waitFor(`window.__e2e_gl.includes('restored')`, 5000, 'webglcontextrestored');
    await p.pump(1);
    pic = await h.picture();
    const restored = await h.region('#stage');
    o = await h.check('crt-restored', { pic, same: same(A, restored) });
    h.expect(pic.crtgl && !pic.crt && !pic.screen.visible, `context back: the shader's picture again (${JSON.stringify(pic)})`);
    h.expect(o.extra.same, 'the same paused picture as before the loss, with no input');
    h.expect(o.exceptions.length === 0 && o.logs.errors.length === 0 && o.console.length === 0, 'no error through the loss');

    // RESUME plays on through the shader
    await p.click('#pauseBtn');
    before = await p.eval('window.__e2e_draws');
    await p.pump(30);
    o = await h.check('crt-resumed', { draws: (await p.eval('window.__e2e_draws')) - before });
    h.expect(barOf(o) === 'play' && o.extra.draws === 60, `RESUME: play goes on, drawn by the shader (${o.extra.draws} draws)`);

    // another game, through the shader: Super Pac-Man's skipped self-test is a black screen, then its title
    await h.pauseQuitTwice();
    await h.untilBar('attract', 200);
    await p.click('#gameBtn');
    await p.pump(5);
    await h.pick('superpac');
    await p.pump(30);
    await p.tap('#screen');
    await p.pump(2);
    const dark = await h.region('#stage');
    o = await h.check('crt-switch-hidden', { lit: dark.lit, bar: await p.eval('document.body.dataset.bar') });
    h.expect(o.extra.bar === 'boot' && dark.lit === 0, `Super Pac-Man's hidden run: black through the shader (${dark.lit} lit, ${o.extra.bar})`);
    const n = await h.untilBar('attract', 200);
    const title = await h.region('#stage');
    pic = await h.picture();
    o = await h.check('crt-switch-title', { n, lit: title.lit > 2000, pic });
    h.expect(n >= 0 && title.lit > 2000 && pic.crtgl, `Super Pac-Man's title through the shader (${title.lit} lit)`);

    // SCANLINES and OFF give #screen back
    await h.set('SCREEN EFFECT', 'OFF');
    await p.pump(1);
    pic = await h.picture();
    o = await h.check('crt-off', { pic, black: await p.eval('__e2e.canvasBlack()') });
    h.expect(!pic.crt && !pic.crtgl && pic.screen.visible && !pic.gl.shown && pic.gl.w === 1 && !o.extra.black,
      `OFF: #screen drawn again, the WebGL canvas hidden and emptied (${JSON.stringify(pic)})`);
    await h.set('SCREEN EFFECT', 'SCANLINES');
    await p.pump(1);
    pic = await h.picture();
    h.expect(pic.crt && !pic.crtgl && pic.overlay && pic.screen.visible && pic.screen.filter !== 'none' && !pic.gl.shown,
      `SCANLINES: the overlay and filter on #screen, as CRT SCANLINES ON was (${JSON.stringify(pic)})`);
    await h.set('SCREEN EFFECT', 'CRT');
    await p.pump(1);
    pic = await h.picture();
    o = await h.check('crt-again', { pic });
    h.expect(pic.crtgl && pic.gl.shown && pic.gl.w === pic.screen.w, `CRT again: the shader back at full size (${JSON.stringify(pic)})`);
    h.expect(o.exceptions.length === 0 && o.logs.errors.length === 0 && o.console.length === 0, 'no error');

    // no WebGL, or a shader that can't build: SCANLINES for the session, the setting kept, nothing thrown
    for (const [name, script] of [['no-webgl', NO_WEBGL], ['no-highp', NO_HIGHP]]) {
      const { identifier } = await p.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
      await p.reload();
      await h.pickSkip('pacman');
      await p.pump(2);
      pic = await h.picture();
      const f0 = await h.mval('window.machine.board.vbls');
      await h.startGame(60);
      const f1 = await h.mval('window.machine.board.vbls');
      o = await h.check(`fallback-${name}`, { pic, black: await p.eval('__e2e.canvasBlack()') });
      h.expect(pic.stored === 'crt' && pic.crt && !pic.crtgl && !pic.gl && pic.screen.visible && pic.overlay && !o.extra.black,
        `${name}: SCANLINES drawn, the setting still crt, no WebGL canvas (${JSON.stringify(pic)})`);
      if (f0 !== null) h.expect(f1 > f0 && barOf(o) === 'play', `${name}: the game runs on (${f0} -> ${f1} frames)`);
      h.expect(o.exceptions.length === 0 && o.logs.errors.length === 0 && o.console.length === 0,
        `${name}: nothing thrown or logged as an error (${[...o.exceptions, ...o.console]})`);
      await h.pauseQuitTwice();
      await h.openSettings();
      const shownValue = await h.settingValue('SCREEN EFFECT');
      h.expect(shownValue === 'CRT', `${name}: SETTINGS still shows CRT (${shownValue})`);
      await h.settingsDone();
      await p.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
  },

  // ------------------------------------------------------------------ SCALING WHOLE NUMBER in every viewport
  async scaling(p, ctx) {
    const h = ph(p, ctx);
    const VPS = VIEWPORTS;
    await p.load();
    await h.importRoms('pacman', 'superpac');
    const layoutOf = () => p.eval(`(() => {
      const rect = (s) => { const e = document.querySelector(s); if (!e || getComputedStyle(e).display === 'none') return null;
        const r = e.getBoundingClientRect(); return r.width > 0 ? [r.left, r.top, r.width, r.height] : null; };
      const c = document.getElementById('screen');
      return { dpr: devicePixelRatio, w: c.width, h: c.height, canvas: rect('#screen'), bar: rect('#bar'), pad: rect('#pad'),
        dpad: rect('.dpad'), fire: rect('#fire'), cls: document.body.className };
    })()`);
    const inside = (a, b) => a[0] >= b[0] - 0.5 && a[1] >= b[1] - 0.5 && a[0] + a[2] <= b[0] + b[2] + 0.5 && a[1] + a[3] <= b[1] + b[3] + 0.5;
    const meets = (a, b) => a && b && a[0] < b[0] + b[2] - 0.5 && b[0] < a[0] + a[2] - 0.5 && a[1] < b[1] + b[3] - 0.5 && b[1] < a[1] + a[3] - 0.5;
    for (const game of ['pacman', 'superpac']) {
      await h.pickSkip(game);
      for (const vpName of ['phone', 'short', 'phoneLand', 'tablet']) {
        const vp = VPS[vpName];
        if (p.viewport !== vp) await p.setViewport(vp, true);
        await p.pump(2);
        if ((await p.eval('document.body.dataset.bar')) !== 'attract') await h.untilBar('attract', 50);
        const fit = await layoutOf();
        await h.set('SCALING', 'WHOLE NUMBER');
        await p.pump(2);
        const whole = await layoutOf();
        const k = wholeScale(Math.floor(fit.canvas[2] + 1e-3), Math.floor(fit.canvas[3] + 1e-3), whole.dpr);
        const o = await h.check(`${game}-${vpName}-whole`, { fit, whole, k }, { shot: true });
        const tag = `${game} ${vpName}`;
        h.expect(whole.w === W * k && whole.h === H * k, `${tag}: backing ${whole.w} x ${whole.h} = 224k x 288k, k ${k}`);
        h.expect(Math.abs(whole.canvas[2] * whole.dpr - W * k) < 0.1 && Math.abs(whole.canvas[3] * whole.dpr - H * k) < 0.1,
          `${tag}: shown at about ${W * k} x ${H * k} device px (${(whole.canvas[2] * whole.dpr).toFixed(3)} x ${(whole.canvas[3] * whole.dpr).toFixed(3)})`);
        h.expect(inside(whole.canvas, fit.canvas), `${tag}: inside FIT's box (${whole.canvas.map(Math.round)} in ${fit.canvas.map(Math.round)})`);
        h.expect(fit.w >= whole.w && fit.h >= whole.h, `${tag}: never bigger than FIT`);
        const bad = [['bar', whole.bar], ['D-pad', whole.dpad], ['button', whole.fire]].filter(([, r]) => meets(whole.canvas, r)).map(([n]) => n);
        h.expect(!bad.length && !meets(whole.bar, whole.dpad) && !meets(whole.bar, whole.fire), `${tag}: the picture, bar, D-pad and button clear of each other (${bad})`);
        h.expect(!whole.pad || !fit.pad || whole.pad[3] >= fit.pad[3] - 0.5, `${tag}: the pad keeps its room (${whole.pad?.[3]} vs ${fit.pad?.[3]})`);
        h.expect(whole.bar[2] >= fit.bar[2] - 0.5 && whole.bar[3] >= fit.bar[3] - 0.5,
          `${tag}: the bar keeps its room (${whole.bar.map(Math.round)} vs ${fit.bar.map(Math.round)})`);
        if (o.dom.fire) {
          const fb = boxProblems(o, vp);
          h.expect(fb.length === 0, `${tag}: the game's button on screen and clear (${fb})`);
        }
        // with CRT too: the shader's canvas at the same backing size
        await h.set('SCREEN EFFECT', 'CRT');
        await p.pump(1);
        const pic = await h.picture();
        h.expect(pic.crtgl && pic.gl.w === W * k && pic.gl.h === H * k, `${tag}: CRT at ${pic.gl?.w} x ${pic.gl?.h} too`);
        await h.set('SCREEN EFFECT', 'OFF');
        await h.set('SCALING', 'FIT');
        await p.pump(2);
        const back = await layoutOf();
        await h.check(`${game}-${vpName}-fit-again`, { back });
        h.expect(back.w === fit.w && back.h === fit.h && JSON.stringify(back.canvas) === JSON.stringify(fit.canvas),
          `${tag}: FIT again is FIT as before (${back.w} x ${back.h})`);
      }
      // a live turn with WHOLE NUMBER on: laid out again for the new shape
      await p.setViewport(VPS.phone, true);
      await h.set('SCALING', 'WHOLE NUMBER');
      await p.setViewport(VPS.phoneLand, true);
      await p.pump(2);
      const turned = await layoutOf();
      const kT = turned.w / W;
      await h.check(`${game}-turned-whole`, { turned });
      h.expect(Number.isInteger(kT) && turned.h === H * kT && /\bland\b/.test(turned.cls), `${game}: turned, whole again at k ${kT}`);
      await p.setViewport(VPS.phone, true);
      await h.set('SCALING', 'FIT');
      await p.click('#gameBtn');
      await p.pump(5);
    }
  },
};
