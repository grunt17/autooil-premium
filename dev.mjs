import './build.mjs';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile,unlink} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
const {default:worker} = await import('./dist/server/index.js');
const db = new DatabaseSync(process.env.STORE_DEV_DATABASE || '.dev.sqlite');
for (const [table,migration] of [['orders','0000_store'],['listing_details','0001_listings']]) {
  if (!db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table)) db.exec(await readFile('drizzle/'+migration+'.sql','utf8'));
}
if (!db.prepare("SELECT 1 FROM pragma_table_info('listing_details') WHERE name='compliance'").get()) {
  db.exec(await readFile('drizzle/0002_product_compliance.sql','utf8'));
}
if (!db.prepare("SELECT name FROM sqlite_master WHERE name='store_settings'").get()) {
  db.exec(await readFile('drizzle/0003_store_editor.sql','utf8'));
}
if (!db.prepare("SELECT name FROM sqlite_master WHERE name='admin_credential'").get()) {
  db.exec(await readFile('drizzle/0004_admin_login.sql','utf8'));
}
if (!db.prepare("SELECT name FROM sqlite_master WHERE name='order_mail_limit'").get()) {
  db.exec(await readFile('drizzle/0005_order_mail_limit.sql','utf8'));
}
const mediaPath = '.dev-media';
await mkdir(mediaPath,{recursive:true});
const BUCKET = {
  put:(key,body)=>writeFile(mediaPath+'/'+key,body),
  async get(key) {
    try { return {body:await readFile(mediaPath+'/'+key)}; }
    catch (error) { if (error.code==='ENOENT') return null; throw error; }
  },
  delete:key=>unlink(mediaPath+'/'+key).catch(error=>{if(error.code!=='ENOENT') throw error;}),
};
const adapt = (sql, args=[]) => {
  const statement = db.prepare(sql);
  return {bind:(...values)=>adapt(sql,values), first:()=>statement.get(...args), all:()=>({results:statement.all(...args)}), run:()=>({meta:statement.run(...args)})};
};
const portFlag = process.argv.indexOf('--port');
const port = Number(portFlag < 0 ? process.env.PORT || 3000 : process.argv[portFlag + 1]);
const DB = {prepare:adapt,batch(statements){
  db.exec('BEGIN');
  try { const results=statements.map(stmt=>stmt.run());db.exec('COMMIT');return results; }
  catch(error) { db.exec('ROLLBACK');throw error; }
}};
createServer(async (req,res)=>{
  const headers = new Headers(req.headers);
  headers.set('oai-authenticated-user-id','local-demo-user');
  const body = ['GET','HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
  const result = await worker.fetch(new Request('http://'+(req.headers.host || 'localhost')+req.url,{method:req.method,headers,body,duplex:'half'}),{DB,BUCKET,LOCAL_DEMO:true,STORE_ADMIN_KEY:process.env.STORE_ADMIN_KEY || 'local-preview'});
  res.writeHead(result.status,Object.fromEntries(result.headers));
  res.end(Buffer.from(await result.arrayBuffer()));
}).listen(port,'0.0.0.0');
