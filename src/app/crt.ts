// SCREEN EFFECT: CRT (src/settings.ts). A two-pass WebGL shader that draws the board's picture as an arcade monitor
// shows it: soft pixels along each line, scanlines down the game's columns (the cabinet's monitor lies on its side;
// LOOK.verticalScanlines) that close up over bright areas, a fine RGB phosphor mask, glow from a blurred copy of the
// frame, and a slightly curved screen with darker corners. No TV-signal effects: arcade monitors were fed clean RGB.
//
// The picture path in this mode: the machine draws its unscaled 224 x 288 frame (PAUSED and the black of a hidden
// run included) into a small 2D canvas of its own; that frame is uploaded as a texture; pass 1 blurs it at 224 x 288
// into a second texture (the glow); pass 2 draws the screen at the canvas's full size from both. The WebGL canvas lies
// over #screen in #stage, which keeps its place and size in the layout but is hidden while the shader's picture shows.
// It draws only when the 2D path would (session.dirty, src/app/frame.ts). OFF and SCANLINES never come here.
//
// Written for Pellet80 from scratch; no third-party shader code.

/** Every number of the look, to tune by eye on a phone. One fixed look, no player sliders. */
export const LOOK = {
  /** How much the screen bulges: the picture's edges bow outward by about this fraction at the corners. 0 is flat. */
  curvature: 0.045,
  /** How much darker the very corners are than the middle, 0 to 1. 0 is no darkening. */
  vignette: 0.3,
  /** Over how many device pixels the picture's curved edge fades to black (anti-aliasing of the edge). */
  edgeSoftness: 1.5,
  /** Pixels along a line: 1 blends smoothly into the next pixel, higher makes the step between pixels harder. */
  sharpness: 2.2,
  /** The scanline beam's thickness (Gaussian sigma, in game pixels across the line) for a dark colour: smaller gives
   *  darker gaps. */
  beamThin: 0.27,
  /** The beam's thickness for a full-brightness colour: about 0.42 or more closes the gap over bright areas. */
  beamWide: 0.38,
  /** How fast the beam widens with brightness: below 1 it widens already for mid colours, above 1 only for bright. */
  beamShape: 0.7,
  /** The beam is never thinner than this (Gaussian sigma, in device pixels). On a screen with few device pixels per
   *  line a thinner beam falls between them, and lines of the picture come out uneven; there the lines close up
   *  instead. No effect from about 5 device pixels per line up. */
  beamMinPx: 1.1,
  /** The most the two beams that reach a point may add up to. Beams as wide as beamWide never pass it (theirs is
   *  1.03 at most); beams widened by beamMinPx on a small screen overlap far more, and without this limit lit the
   *  picture brighter than OFF shows it, pale colours to white. */
  beamSumMax: 1.04,
  /** Phosphor mask: the brightness kept by the other two colours in each red, green or blue stripe. 1 is no mask. */
  maskDark: 0.86,
  /** The stripes of the mask are this many device pixels wide each (3 makes one red-green-blue triad per 9 px). */
  maskStripe: 1,
  /** How much of the blurred copy is added on top, as glow around bright things. 0 is none. */
  glow: 0.09,
  /** The glow's blur width (Gaussian sigma) in game pixels. */
  glowSigma: 1.3,
  /** Glow samples: this many on each side of a pixel, across and down (a square of 2n+1 by 2n+1 taps). */
  glowRadius: 3,
  /** Game pixels between two glow samples. */
  glowSpread: 1,
  /** Overall gain, to make up for the light lost in the scanline gaps and the mask. */
  brightness: 1.1,
  /** The gamma the picture is decoded with: a CRT's response, a little darker in the mid tones than a phone's. */
  inputGamma: 2.4,
  /** The gamma the result is encoded with for the phone's screen (sRGB is about 2.2). */
  outputGamma: 2.2,
  /** The cabinets' monitors are mounted on their side, so their beam ran down the game's columns. true: the scanlines
   *  follow the columns, as on the real cabinet (and the mask's stripes lie across); false: they follow the rows, the
   *  look of an upright TV. */
  verticalScanlines: true,
};

import { SCREEN_H, SCREEN_W, type Machine } from '../machine.ts';
import { ensureLoop } from './clock.ts';
import { canvas } from './dom.ts';
import { session, settings } from './state.ts';

/** A number as a GLSL float literal. */
const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v));

const VERTEX = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

/** Pass 1, at the game's size: a Gaussian blur of the frame in linear light, stored as its square root (more
 *  precision in the dark parts of an 8-bit texture). */
function glowShader(): string {
  const r = Math.max(0, Math.round(LOOK.glowRadius));
  return `
precision highp float;
uniform sampler2D u_src;
varying vec2 v_uv;
const vec2 TEXEL = vec2(${f(1 / SCREEN_W)}, ${f(1 / SCREEN_H)});
void main() {
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int j = -${r}; j <= ${r}; j++) {
    for (int i = -${r}; i <= ${r}; i++) {
      vec2 o = vec2(float(i), float(j)) * ${f(LOOK.glowSpread)};
      float w = exp(-0.5 * dot(o, o) / ${f(LOOK.glowSigma * LOOK.glowSigma)});
      sum += pow(texture2D(u_src, v_uv + o * TEXEL).rgb, vec3(${f(LOOK.inputGamma)})) * w;
      total += w;
    }
  }
  gl_FragColor = vec4(sqrt(sum / total), 1.0);
}`;
}

/** Pass 2, at the canvas's size. "Beam space" has x along a scanline and y across the scanlines: the game's x and y,
 *  or swapped for scanlines down the columns. */
function screenShader(): string {
  const swz = LOOK.verticalScanlines ? 'yx' : 'xy';
  const half = 0.5 / Math.max(1, LOOK.sharpness);
  return `
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_glow;
uniform vec2 u_out;
varying vec2 v_uv;
const vec2 SIZE = vec2(${f(SCREEN_W)}, ${f(SCREEN_H)}).${swz};

vec3 texel(vec2 cell) {
  vec2 st = (cell + 0.5) / SIZE;
  return pow(texture2D(u_src, st.${swz}).rgb, vec3(${f(LOOK.inputGamma)}));
}

vec3 beam(float dist, vec3 c) {
  vec3 sigma = mix(vec3(${f(LOOK.beamThin)}), vec3(${f(LOOK.beamWide)}), pow(c, vec3(${f(LOOK.beamShape)})));
  sigma = max(sigma, vec3(${f(LOOK.beamMinPx)} * SIZE.y / u_out.${swz}.y));
  vec3 x = dist / sigma;
  return exp(-0.5 * x * x);
}

void main() {
  vec2 c = v_uv * 2.0 - 1.0;
  vec2 uv = c * (1.0 + ${f(LOOK.curvature)} * (c * c).yx) * 0.5 + 0.5;
  vec2 edge = min(uv, 1.0 - uv) * u_out;
  float inside = clamp(min(edge.x, edge.y) / ${f(LOOK.edgeSoftness)}, 0.0, 1.0);

  vec2 p = uv.${swz} * SIZE - 0.5;
  vec2 cell = floor(p);
  vec2 fr = p - cell;
  float along = smoothstep(${f(0.5 - half)}, ${f(0.5 + half)}, fr.x);
  vec3 line0 = mix(texel(cell), texel(cell + vec2(1.0, 0.0)), along);
  vec3 line1 = mix(texel(cell + vec2(0.0, 1.0)), texel(cell + vec2(1.0, 1.0)), along);
  vec3 w0 = beam(fr.y, line0), w1 = beam(1.0 - fr.y, line1);
  vec3 col = (line0 * w0 + line1 * w1) / max(vec3(1.0), (w0 + w1) / ${f(LOOK.beamSumMax)});

  float stripe = mod(floor(gl_FragCoord.${swz}.x / ${f(LOOK.maskStripe)}), 3.0);
  vec3 mask = vec3(${f(LOOK.maskDark)});
  if (stripe < 0.5) mask.r = 1.0; else if (stripe < 1.5) mask.g = 1.0; else mask.b = 1.0;
  col *= mask;

  vec3 g = texture2D(u_glow, uv).rgb;
  col += g * g * ${f(LOOK.glow)};

  float r2 = dot(c, c);
  col *= (1.0 - ${f(LOOK.vignette)} * r2 * r2 * 0.25) * ${f(LOOK.brightness)};
  gl_FragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(${f(1 / LOOK.outputGamma)})) * inside, 1.0);
}`;
}

/** What the shader runs with, built again after a lost context comes back. */
interface Gpu {
  glow: WebGLProgram;
  screen: WebGLProgram;
  out: WebGLUniformLocation | null;
  src: WebGLTexture;
  glowTex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

/** The CRT can't be drawn this session (no WebGL, a shader that will not build, a draw that threw): SCANLINES is
 *  drawn instead. The stored setting stays CRT. */
let failed = false;
/** The context was lost (the GPU process went, the app was in the background) and has not come back yet: the 2D
 *  path draws, with the scanlines, until it does. */
let lost = false;
/** The shader's picture is on show (the WebGL canvas over #screen). */
let shown = false;
let glCanvas: HTMLCanvasElement | null = null;
let gl: WebGLRenderingContext | null = null;
let gpu: Gpu | null = null;
/** The machine's frame at its own size, the shader's input. */
let frame: CanvasRenderingContext2D | null = null;
/** The backing size the layout gave #screen: the WebGL canvas takes the same. */
let want = { w: 1, h: 1 };

/** The layout sized #screen's backing store: the WebGL canvas follows at its next draw. */
export function sizeCrt(w: number, h: number) {
  want = { w, h };
}

/** Bring the page in line with SCREEN EFFECT: the scanline overlay and filter (body.crt) for SCANLINES, and for CRT
 *  until the shader's picture is on show; the WebGL canvas (body.crtgl) once it is. Leaving CRT frees the WebGL
 *  canvas's picture and has #screen drawn again. Cheap; src/app/bar.ts calls it from syncUi(). */
export function applyPictureClasses() {
  if (settings.crt !== 'crt' && shown) {
    shown = false;
    if (glCanvas) {
      glCanvas.width = 1;
      glCanvas.height = 1;
    }
    session.dirty = true;
  }
  const body = document.body.classList;
  body.toggle('crt', settings.crt === 'scanlines' || (settings.crt === 'crt' && !shown));
  body.toggle('crtgl', settings.crt === 'crt' && shown);
}

/** The picture of `m` through the shader (`black`: a hidden run's black screen; `paused`: with PAUSED). False when
 *  the shader can't draw now (not CRT, WebGL failed this session, the context lost): the 2D path draws instead. */
export function presentCrt(m: Machine, black: boolean, paused: boolean): boolean {
  if (settings.crt !== 'crt' || failed || lost) return false;
  try {
    if (!gl && !start()) return giveUp('no WebGL context, or the shader did not build');
    if (!gl || !gpu) return false;
    if (gl.isContextLost()) return false;
    draw(gl, gpu, m, black, paused);
    if (!shown) {
      shown = true;
      applyPictureClasses();
    }
    return true;
  } catch (e) {
    return giveUp(String(e));
  }
}

/** The browser dropped what the page's canvases held (its graphics process ended) and has them back, blank: draw
 *  every picture again, the tiles and sprites the board keeps too. */
export function redrawLost() {
  session.machine?.forgetPicture?.();
  session.dirty = true;
  ensureLoop();
}

/** Fall back to SCANLINES for this session. */
function giveUp(why: string): false {
  failed = true;
  shown = false;
  gpu = null;
  try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* gone already */ }
  glCanvas?.remove();
  glCanvas = null;
  gl = null;
  applyPictureClasses();
  console.info(`Pellet80: SCREEN EFFECT CRT unavailable (${why}); drawing SCANLINES`);
  return false;
}

/** Make the WebGL canvas and its context, and build the shader. */
function start(): boolean {
  const c = document.createElement('canvas');
  c.id = 'crtgl';
  c.setAttribute('aria-hidden', 'true');
  c.width = want.w;
  c.height = want.h;
  const g = c.getContext('webgl', {
    alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
    preserveDrawingBuffer: false, failIfMajorPerformanceCaveat: true,
  });
  if (!g) return false;
  c.addEventListener('webglcontextlost', (e) => {
    if (c !== glCanvas) return;   // given up on (giveUp() loses the context itself)
    e.preventDefault();   // or it never comes back
    lost = true;
    shown = false;
    gpu = null;
    applyPictureClasses();
    session.dirty = true;
    ensureLoop();
  });
  c.addEventListener('webglcontextrestored', () => {
    if (c !== glCanvas) return;
    lost = false;
    gpu = build(g);
    if (!gpu && !g.isContextLost()) {
      giveUp('the shader did not build again after the context came back');
    }
    redrawLost();
  });
  canvas.after(c);
  glCanvas = c;
  gl = g;
  gpu = build(g);
  return !!gpu || g.isContextLost();
}

function compile(g: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const s = g.createShader(type);
  if (!s) return null;
  g.shaderSource(s, source);
  g.compileShader(s);
  return g.getShaderParameter(s, g.COMPILE_STATUS) ? s : null;
}

function program(g: WebGLRenderingContext, fragment: string): WebGLProgram | null {
  const vs = compile(g, g.VERTEX_SHADER, VERTEX), fs = compile(g, g.FRAGMENT_SHADER, fragment);
  const p = g.createProgram();
  if (!vs || !fs || !p) return null;
  g.attachShader(p, vs);
  g.attachShader(p, fs);
  g.bindAttribLocation(p, 0, 'a_pos');
  g.linkProgram(p);
  return g.getProgramParameter(p, g.LINK_STATUS) ? p : null;
}

function texture(g: WebGLRenderingContext): WebGLTexture | null {
  const t = g.createTexture();
  if (!t) return null;
  g.bindTexture(g.TEXTURE_2D, t);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  return t;
}

/** Programs, textures, the glow's framebuffer and the one triangle that covers the screen. Null if anything fails
 *  (also while the context is lost). */
function build(g: WebGLRenderingContext): Gpu | null {
  const hp = g.getShaderPrecisionFormat(g.FRAGMENT_SHADER, g.HIGH_FLOAT);
  if (!hp || hp.precision < 16) return null;   // the row maths needs highp
  const glow = program(g, glowShader()), screen = program(g, screenShader());
  const src = texture(g), glowTex = texture(g), fbo = g.createFramebuffer(), tri = g.createBuffer();
  if (!glow || !screen || !src || !glowTex || !fbo || !tri) return null;
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, SCREEN_W, SCREEN_H, 0, g.RGBA, g.UNSIGNED_BYTE, null);   // glowTex
  g.bindFramebuffer(g.FRAMEBUFFER, fbo);
  g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, glowTex, 0);
  const complete = g.checkFramebufferStatus(g.FRAMEBUFFER) === g.FRAMEBUFFER_COMPLETE;
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  if (!complete) return null;
  g.bindBuffer(g.ARRAY_BUFFER, tri);
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  g.enableVertexAttribArray(0);
  g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);   // the frame's top row at the top of the screen
  g.useProgram(glow);
  g.uniform1i(g.getUniformLocation(glow, 'u_src'), 0);
  g.useProgram(screen);
  g.uniform1i(g.getUniformLocation(screen, 'u_src'), 0);
  g.uniform1i(g.getUniformLocation(screen, 'u_glow'), 1);
  return { glow, screen, out: g.getUniformLocation(screen, 'u_out'), src, glowTex, fbo };
}

function draw(g: WebGLRenderingContext, p: Gpu, m: Machine, black: boolean, paused: boolean) {
  if (!frame) {
    const c = document.createElement('canvas');
    c.width = SCREEN_W;
    c.height = SCREEN_H;
    frame = c.getContext('2d', { alpha: false })!;
  }
  frame.setTransform(1, 0, 0, 1, 0, 0);
  frame.imageSmoothingEnabled = false;
  if (black) {
    frame.fillStyle = '#000';
    frame.fillRect(0, 0, SCREEN_W, SCREEN_H);
  } else {
    m.render(frame, paused);
  }
  const c = glCanvas!;
  if (c.width !== want.w || c.height !== want.h) {
    c.width = want.w;
    c.height = want.h;
  }
  g.activeTexture(g.TEXTURE0);
  g.bindTexture(g.TEXTURE_2D, p.src);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, frame.canvas);
  // pass 1: the glow, at the game's size
  g.bindFramebuffer(g.FRAMEBUFFER, p.fbo);
  g.viewport(0, 0, SCREEN_W, SCREEN_H);
  g.useProgram(p.glow);
  g.drawArrays(g.TRIANGLES, 0, 3);
  // pass 2: the screen, at the canvas's size
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  g.viewport(0, 0, c.width, c.height);
  g.useProgram(p.screen);
  g.uniform2f(p.out, c.width, c.height);
  g.activeTexture(g.TEXTURE1);
  g.bindTexture(g.TEXTURE_2D, p.glowTex);
  g.drawArrays(g.TRIANGLES, 0, 3);
}
