import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The build stamp shown on the SETTINGS screen: package version, git short hash ("nogit" outside a checkout, with
 *  "-dirty" for uncommitted changes) and the commit time in UTC (or SOURCE_DATE_EPOCH), so a build is reproducible. */
function buildInfo() {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const git = (args: string) =>
    execSync(`git ${args}`, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  const version = String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version);
  let hash = 'nogit';
  try {
    hash = git('rev-parse --short HEAD') || 'nogit';
    const dirty = git('status --porcelain');
    if (dirty && hash !== 'nogit') hash += '-dirty';
  } catch { /* not a git checkout */ }
  let epochSec: number | null = null;
  if (process.env.SOURCE_DATE_EPOCH && /^\d+$/.test(process.env.SOURCE_DATE_EPOCH)) {
    epochSec = Number(process.env.SOURCE_DATE_EPOCH);
  } else {
    try {
      const ct = git('show -s --format=%ct HEAD');
      if (/^\d+$/.test(ct)) epochSec = Number(ct);
    } catch { /* not a git checkout */ }
  }
  const d = epochSec !== null ? new Date(epochSec * 1000) : new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  const date = `${day} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  return { version, hash, date };
}

export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2022' },
  define: { __BUILD__: JSON.stringify(buildInfo()) },
});
