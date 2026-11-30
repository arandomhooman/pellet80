// Copy the built web app (dist/) and the license texts into the Android project's assets, which the WebView shell
// serves from. Both target folders are generated: they are wiped first and are not checked in.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const assetsDir = path.join(root, 'android', 'app', 'src', 'main', 'assets');

// What dist/ is built from. A dist/ older than any of these would put old web code into the app. The Android build
// (android/app/build.gradle, checkWebApp) checks the same list against the copy this script makes.
const WEB_INPUTS = [
  'src', 'index.html', 'vite.config.ts', 'tsconfig.json', 'package.json', 'package-lock.json', 'assets/fonts',
];

/** The most recently changed file or folder among WEB_INPUTS, as [path relative to the repo, mtime in ms]. A folder
 *  counts too: deleting or renaming a file changes its folder's time. */
function newestInput() {
  let best = ['', 0];
  const visit = (p) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (st.mtimeMs > best[1]) best = [path.relative(root, p), st.mtimeMs];
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) visit(path.join(p, name));
    }
  };
  for (const input of WEB_INPUTS) visit(path.join(root, input));
  return best;
}

const builtIndex = path.join(dist, 'index.html');
if (!existsSync(builtIndex)) {
  console.error('dist/ not found — run `npm run build` first.');
  process.exit(1);
}
const [changed, changedAt] = newestInput();
if (changedAt > statSync(builtIndex).mtimeMs) {
  console.error(`dist/ is older than ${changed} — run \`npm run build\` first.`);
  process.exit(1);
}

const emptyDir = (dir) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
};

const publicDir = path.join(assetsDir, 'public');
emptyDir(publicDir);
cpSync(dist, publicDir, { recursive: true });

const licensesDir = path.join(assetsDir, 'licenses');
emptyDir(licensesDir);
cpSync(path.join(root, 'LICENSE'), path.join(licensesDir, 'LICENSE'));
cpSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(licensesDir, 'THIRD_PARTY_NOTICES.md'));
cpSync(path.join(root, 'assets', 'fonts', 'OFL.txt'), path.join(licensesDir, 'OFL.txt'));
console.log('Synced dist/ and licenses -> android/app/src/main/assets/');
