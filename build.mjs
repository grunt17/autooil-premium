import {legalPages, renderLegalPage} from './web/legal.mjs';
import {readFile, writeFile, readdir, mkdir, copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const assets = {};
function asset(type,bytes) {
  return [type,bytes.toString('base64'),'"'+createHash('sha256').update(bytes).digest('base64url')+'"'];
}
const mime = {html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',webp:'image/webp',mp4:'video/mp4',svg:'image/svg+xml'};
for (const path of ['index.html','style.css','app.js',...((await readdir('web/assets')).map(name=>'assets/'+name))]) {
  const bytes = await readFile('web/'+path);
  assets[path==='index.html'?'/':'/'+path] = asset(mime[path.split('.').at(-1)],bytes);
}
for (const [slug,page] of Object.entries(legalPages)) {
  assets['/legal/'+slug] = asset(mime.html,Buffer.from(renderLegalPage(page)));
}
await mkdir('dist/server',{recursive:true});
await writeFile('dist/server/assets.mjs','export default '+JSON.stringify(assets)+';\n');
await copyFile('server/catalog.mjs','dist/server/catalog.mjs');
await copyFile('server/index.js','dist/server/index.js');
for (const name of ['admin-auth.mjs','client-auth.mjs','mail.mjs']) {
  await copyFile('server/'+name,'dist/server/'+name);
}
await copyFile('web/legal.mjs','dist/server/legal.mjs');
