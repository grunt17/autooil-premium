import {legalPages, renderLegalPage} from './web/legal.mjs';
import {readFile, writeFile, readdir, mkdir, copyFile} from 'node:fs/promises';
const assets = {};
const mime = {html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',webp:'image/webp',svg:'image/svg+xml'};
for (const path of ['index.html','style.css','app.js',...((await readdir('web/assets')).map(name=>'assets/'+name))]) {
  const bytes = await readFile('web/'+path);
  assets[path==='index.html'?'/':'/'+path] = [mime[path.split('.').at(-1)],bytes.toString('base64')];
}
for (const [slug,page] of Object.entries(legalPages)) {
  assets['/legal/'+slug] = [mime.html,Buffer.from(renderLegalPage(page)).toString('base64')];
}
await mkdir('dist/server',{recursive:true});
await writeFile('dist/server/assets.mjs','export default '+JSON.stringify(assets)+';\n');
await copyFile('server/catalog.mjs','dist/server/catalog.mjs');
await copyFile('server/index.js','dist/server/index.js');
await copyFile('server/admin-auth.mjs','dist/server/admin-auth.mjs');
