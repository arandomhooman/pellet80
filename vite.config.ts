import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function buildInfo() {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const version = String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version);
  let hash = 'nogit';
  try {
    hash = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'nogit';
    const dirty = execSync('git status --porcelain', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (dirty && hash !== 'nogit') hash += '-dirty';
  } catch { /* not a git checkout */ }
  let epochSec: number | null = null;
  if (process.env.SOURCE_DATE_EPOCH && /^\d+$/.test(process.env.SOURCE_DATE_EPOCH)) {
    epochSec = Number(process.env.SOURCE_DATE_EPOCH);
  } else {
    try {
      const ct = execSync('git show -s --format=%ct HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      if (/^\d+$/.test(ct)) epochSec = Number(ct);
    } catch { /* not a git checkout */ }
  }
  const d = epochSec !== null ? new Date(epochSec * 1000) : new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  return { version, hash, date };
}

export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2022' },
  define: { __BUILD__: JSON.stringify(buildInfo()) },
});
