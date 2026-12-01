import { copyFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const siteUrl = 'https://nst0v.github.io/demo-site/';
const { outDir } = await build({ env: { SITE_URL: siteUrl, STATIC_HOSTING: 'true' } });

for (const name of ['index.html', 'robots.txt', 'sitemap.xml']) {
  await copyFile(resolve(outDir, name), resolve(root, name));
}
await writeFile(resolve(root, '.nojekyll'), '');
console.log(`GitHub Pages: ${siteUrl}`);
