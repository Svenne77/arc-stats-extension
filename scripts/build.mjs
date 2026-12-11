import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

try {
  process.loadEnvFile();
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const emulator = process.argv.includes('--emulator');
const origin = emulator ? 'http://localhost:5000' :
  (process.env.ARC_API_ORIGIN ?? 'https://www.arcstatistics.xyz').replace(/\/$/, '');
if (!emulator && origin && !/^https:\/\/[a-z\d][a-z\d.-]*$/i.test(origin)) {
  throw new Error('ARC_API_ORIGIN must be an HTTPS origin without a path.');
}
const apiKey = emulator ? 'demo-arc-stats' : '';
const publicKey = process.env.ARC_EXTENSION_PUBLIC_KEY;
const authHosts = emulator ? ['http://localhost:9099/*'] : [];
const steamProfiles = ['https://steamcommunity.com/id/*', 'https://steamcommunity.com/profiles/*'];
const pageAssets = ['leetify-badge.png', 'discord.svg', 'arc-badge.png', 'arc-icon.png', 'teachers-latin.woff2', 'teachers-latin-ext.woff2'];
pageAssets.push(...Array.from({ length: 10 }, (_, index) => 'faceit-level-' + (index + 1) + '.png'));
const assets = [...pageAssets, 'teachers-OFL.txt'];
const { version } = JSON.parse(await readFile('package.json', 'utf8'));

const manifest = {
  manifest_version: 3,
  name: emulator ? 'Arc Stats (emulator)' : 'Arc Stats',
  version,
  icons: { 128: 'arc-icon.png' },
  description: 'Counter-Strike 2 statistics and community reputation on Steam profiles.',
  minimum_chrome_version: '116',
  ...(publicKey ? { key: publicKey } : {}),
  permissions: ['storage', 'identity'],
  host_permissions: origin ? [`${origin}/*`, ...authHosts] : [],
  background: { service_worker: 'background.js', type: 'module' },
  content_scripts: [{ matches: steamProfiles, js: ['content.js'], css: ['showcase.css', 'profile-tools.css'], run_at: 'document_idle' }],
  web_accessible_resources: [{ resources: pageAssets, matches: ['https://steamcommunity.com/*'] }],
};
const outdir = emulator ? 'dist/emulator' : 'dist/chrome';
const config = { origin, apiKey, emulator };
await mkdir(outdir, { recursive: true });
await Promise.all([
  writeFile(`${outdir}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n'),
  copyFile('src/showcase.css', `${outdir}/showcase.css`),
  copyFile('src/profile-tools.css', `${outdir}/profile-tools.css`),
  ...assets.map(name => copyFile(`src/assets/${name}`, `${outdir}/${name}`)),
  build({
    entryPoints: ['src/content.js', 'src/background.js'], bundle: true, outdir, target: 'chrome116',
    define: { ARC_CONFIG: JSON.stringify(config) }, format: 'esm', sourcemap: false,
  }),
]);
console.log(`Load unpacked from ${outdir}${origin ? '' : ' (Firebase origin has not been configured)'}.`);
