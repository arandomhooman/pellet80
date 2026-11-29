// Copy built web assets (dist/) into android/app/src/main/assets/public/ (replaces Capacitor sync).
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'dist');
const assetsDir = path.join(root, 'android', 'app', 'src', 'main', 'assets');
const dst = path.join(assetsDir, 'public');

if (!existsSync(src)) {
  console.error('dist/ not found — run `npm run build` first.');
  process.exit(1);
}
for (const stale of ['capacitor.config.json', 'capacitor.plugins.json']) {
  rmSync(path.join(assetsDir, stale), { force: true });
}
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });

const licDst = path.join(assetsDir, 'licenses');
rmSync(licDst, { recursive: true, force: true });
mkdirSync(licDst, { recursive: true });
cpSync(path.join(root, 'LICENSE'), path.join(licDst, 'LICENSE'));
cpSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(licDst, 'THIRD_PARTY_NOTICES.md'));
cpSync(path.join(root, 'assets', 'fonts', 'OFL.txt'), path.join(licDst, 'OFL.txt'));
console.log('Synced dist/ and licenses -> android/app/src/main/assets/');
