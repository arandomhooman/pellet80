// Build the two dist/ folders the walk compares: a baseline revision (checked out in a temporary git worktree) and
// the current checkout, each as the release build ("prod") and as a development build ("dev", which exposes
// window.machine and window.sound for the RAM / CPU / sound checks; vite needs NODE_ENV=development for that).
//
//   node test/e2e/build.mjs --base <rev> [--head <rev>] [--out <dir>]
//
// --head builds a revision (in its own temporary worktree) instead of the checkout, so that edits not yet committed
// stay out of the comparison. Writes <out>/base-prod, base-dev, head-prod, head-dev and prints <out>.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const base = opt('base'), head = opt('head');
if (!base) { console.error('usage: node test/e2e/build.mjs --base <rev> [--head <rev>] [--out <dir>]'); process.exit(2); }
const out = path.resolve(opt('out') || mkdtempSync(path.join(tmpdir(), 'pellet80-e2e-builds-')));

function vite(cwd, outDir, dev) {
  const env = { ...process.env };
  const extra = [];
  if (dev) { env.NODE_ENV = 'development'; extra.push('--mode', 'development'); } else delete env.NODE_ENV;
  execFileSync(process.execPath, [path.join(cwd, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', ...extra,
    '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], { cwd, env, stdio: 'inherit' });
}

/** Build `rev` as <out>/<name>-prod and <name>-dev, in a temporary git worktree. */
function buildRevision(rev, name) {
  const wt = mkdtempSync(path.join(tmpdir(), `pellet80-e2e-${name}-`));
  rmSync(wt, { recursive: true, force: true });
  execFileSync('git', ['worktree', 'add', '--detach', wt, rev], { cwd: repo, stdio: 'inherit' });
  const link = path.join(wt, 'node_modules');
  let linked = false;
  try {
    // the worktree uses this checkout's node_modules through a junction, removed on its own below. The worktree goes
    // only once the junction is gone, so nothing can delete through it.
    symlinkSync(path.join(repo, 'node_modules'), link, 'junction');
    linked = true;
    vite(wt, path.join(out, `${name}-prod`), false);
    vite(wt, path.join(out, `${name}-dev`), true);
  } finally {
    let safe = !linked;
    if (linked) {
      try {
        unlinkSync(link);
        safe = true;
      } catch (err) {
        console.error(`could not remove the junction ${link} (${err.message}); remove it, then: git worktree remove --force ${wt}`);
      }
    }
    if (safe) execFileSync('git', ['worktree', 'remove', '--force', wt], { cwd: repo, stdio: 'inherit' });
  }
}

buildRevision(base, 'base');
if (head) {
  buildRevision(head, 'head');
} else {
  vite(repo, path.join(out, 'head-prod'), false);
  vite(repo, path.join(out, 'head-dev'), true);
}
console.log(out);
