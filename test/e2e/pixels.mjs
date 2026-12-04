// Measuring SCALING WHOLE NUMBER on a screenshot (device pixels): every game pixel must be an exact k x k block of
// one colour, on the k grid from the picture's corner, and (given the frame the canvas holds) that frame's colour.
//
// blockCheck(img, x0, y0, k, truth): img is readPng()'s result; (x0, y0) the picture's top left device pixel; truth
//   the 224 x 288 frame (RGBA) or null. Counts the blocks that are not one colour, and those not the frame's colour.
// runLengths(img, x0, y0, k, rows, cols): along the middle device line of each listed game row (and column), the runs
//   of one colour inside the picture: their lengths and where they start, both in device pixels from the corner.
//   With exact scaling every run starts on a multiple of k and is a multiple of k long.
// findGrid(img, box, kMax): for a screenshot whose picture position is not known (the emulator): every place along the
//   lines of `box` where the colour changes, and for each k up to kMax the offsets mod k they fall on. Exact scaling
//   at k puts every change on one offset per axis.
export const W = 224, H = 288;

const px = (img, x, y) => {
  const o = (y * img.width + x) * 4;
  return (img.rgba[o] << 16) | (img.rgba[o + 1] << 8) | img.rgba[o + 2];
};

export function blockCheck(img, x0, y0, k, truth = null) {
  let nonUniform = 0, mismatched = 0;
  const first = [];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const c = px(img, x0 + i * k, y0 + j * k);
      let uniform = true;
      for (let dy = 0; dy < k && uniform; dy++) {
        for (let dx = 0; dx < k; dx++) if (px(img, x0 + i * k + dx, y0 + j * k + dy) !== c) { uniform = false; break; }
      }
      if (!uniform) { nonUniform++; if (first.length < 5) first.push(`block ${i},${j} not one colour`); }
      if (truth) {
        const o = (j * W + i) * 4, t = (truth[o] << 16) | (truth[o + 1] << 8) | truth[o + 2];
        if (t !== c) { mismatched++; if (first.length < 5) first.push(`block ${i},${j} ${c.toString(16)} not ${t.toString(16)}`); }
      }
    }
  }
  return { blocks: W * H, nonUniform, mismatched, first };
}

export function runLengths(img, x0, y0, k, rows, cols) {
  const line = (n, at) => {
    const runs = [];
    let start = 0, c = at(0);
    for (let t = 1; t <= n; t++) {
      const v = t < n ? at(t) : -1;
      if (v !== c) { runs.push([start, t - start]); start = t; c = v; }
    }
    return runs;
  };
  const out = { k, rows: {}, cols: {}, offGrid: 0, runs: 0 };
  const tally = (runs) => {
    for (const [s, len] of runs) { out.runs++; if (s % k || len % k) out.offGrid++; }
    return runs;
  };
  for (const j of rows) out.rows[j] = tally(line(W * k, (t) => px(img, x0 + t, y0 + j * k + (k >> 1))));
  for (const i of cols) out.cols[i] = tally(line(H * k, (t) => px(img, x0 + i * k + (k >> 1), y0 + t)));
  return out;
}

export function findGrid(img, box, kMax = 8) {
  const [bx, by, bw, bh] = box;
  const xs = [], ys = [];
  for (let y = by; y < by + bh; y += 7) for (let x = bx + 1; x < bx + bw; x++) if (px(img, x, y) !== px(img, x - 1, y)) xs.push(x);
  for (let x = bx; x < bx + bw; x += 7) for (let y = by + 1; y < by + bh; y++) if (px(img, x, y) !== px(img, x, y - 1)) ys.push(y);
  const residues = (list, k) => {
    const m = new Map();
    for (const v of list) m.set(v % k, (m.get(v % k) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const byK = {};
  for (let k = 2; k <= kMax; k++) byK[k] = { x: residues(xs, k), y: residues(ys, k) };
  return { changesX: xs.length, changesY: ys.length, byK };
}
