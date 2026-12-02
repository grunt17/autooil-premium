import './build.mjs';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile,unlink} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
const {default:worker} = await import('./dist/server/index.js');
const {processMail} = await import('./dist/server/mail.mjs');
const production = process.argv.includes('--production');
const portFlag = process.argv.indexOf('--port');
const port = Number(portFlag < 0 ? process.env.PORT || 3000 : process.argv[portFlag + 1]);
const database = production ? process.env.STORE_DATABASE : process.env.STORE_DEV_DATABASE || '.dev.sqlite';
const mediaPath = production ? process.env.STORE_MEDIA : '.dev-media';
const origin = production ? process.env.STORE_ORIGIN : `http://localhost:${port}`;
if (production && (!database || !mediaPath || !process.env.STORE_ADMIN_KEY || new URL(origin).protocol!=='https:')) {
  throw new Error('Production requires a database path, media path, HTTPS origin, and the admin server key.');
}
const terms = production && process.env.STORE_TERMS_FILE ? JSON.parse(await readFile(process.env.STORE_TERMS_FILE,'utf8')) : null;
if (production && process.env.STORE_COMMERCE_APPROVED==='1') {
  const required = ['seller','registration','taxId','sellerAddress','supportEmail','orderTerms','paymentTerms','returnAddress',
    'claimsTerms','dataRetention','processors','privacyContact'];
  const methods = Object.entries(terms?.shipping || {});
  if (required.some(key=>typeof terms?.[key]!=='string' || !terms[key].trim()) || !methods.length ||
      [terms.supportEmail,terms.privacyContact].some(value=>!/^[^\s@:]+@[^\s@]+\.[^\s@]+$/.test(value)) ||
      methods.some(([key,method])=>!['pickup','courier'].includes(key) || !method || typeof method.name!=='string' ||
        !method.name.trim() || !Number.isSafeInteger(method.price) || method.price<0) ||
      !process.env.CUSTOMER_SECRET || process.env.CUSTOMER_SECRET.length<32) {
    throw new Error('Approved commerce requires verified seller, store terms, shipping and a customer secret.');
  }
}
const db = new DatabaseSync(database);
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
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
if (!db.prepare("SELECT name FROM sqlite_master WHERE name='customers'").get()) {
  const sql = await readFile('drizzle/0006_customer_orders.sql','utf8');
  db.exec('BEGIN IMMEDIATE');
  try { db.exec(sql); db.exec('COMMIT'); }
  catch (cause) { db.exec('ROLLBACK'); throw cause; }
}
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
const DB = {prepare:adapt,batch(statements){
  db.exec('BEGIN IMMEDIATE');
  try { const results=statements.map(stmt=>stmt.run());db.exec('COMMIT');return results; }
  catch(error) { db.exec('ROLLBACK');throw error; }
}};
const mailbox = new Map();
const env = production ? {...process.env,DB,BUCKET,RUSSIAN_BACKEND:true,STORE_TERMS:terms} : {
  DB,BUCKET,LOCAL_DEMO:true,STORE_ORIGIN:origin,STORE_CLIENT_RECEIPTS:'1',CUSTOMER_SECRET:'local-synthetic-preview-secret-only',
  STORE_ADMIN_KEY:process.env.STORE_ADMIN_KEY || 'local-preview',
  STORE_OWNER_EMAIL:'owner@shop.test',
  DEV_MAIL:async (payload,id)=>{
    mailbox.set(id,payload);
    if (mailbox.size>100) mailbox.delete(mailbox.keys().next().value);
    return 'synthetic-'+id;
  },
};
if (!production && !db.prepare('SELECT 1 FROM admin_credential WHERE id=1').get()) {
  const {saveAdminCredential} = await import('./dist/server/admin-auth.mjs');
  await saveAdminCredential(env,{username:'demo-admin',password:'Synthetic preview only 2026'});
}
if (production && process.env.STORE_COMMERCE_APPROVED==='1') {
  const {commerceEnabled} = await import('./dist/server/client-auth.mjs');
  if (!commerceEnabled(env)) throw new Error('Approved commerce requires a verified HTTPS mail configuration.');
  if (!db.prepare('SELECT 1 FROM admin_credential WHERE id=1').get()) {
    throw new Error('Import the existing administrator credential and use its current admin key before enabling commerce.');
  }
}
let processing = false;
async function tick() {
  if (processing) return;
  processing = true;
  try { await processMail(env); }
  catch (error) { console.error('Background mail queue failure',error.name); }
  finally { processing=false; }
}
if (!production || process.env.STORE_COMMERCE_APPROVED==='1') setInterval(tick,production ? 15_000 : 1000).unref();
createServer(async (req,res)=>{
  try {
    const url = new URL(req.url,origin);
    if (url.origin!==new URL(origin).origin) { res.writeHead(400).end(); return; }
    if (!production && url.pathname==='/__demo-mail' && req.method==='GET') {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
        .end(JSON.stringify([...mailbox.values()]));
      return;
    }
    const headers = new Headers(req.headers);
    for (const header of ['oai-authenticated-user-id','oai-authenticated-user-email','CF-Connecting-IP']) headers.delete(header);
    // The production process binds only to loopback. Its reverse proxy replaces this header with the connection address.
    const forwarded = headers.get('X-Store-Client-IP');
    headers.set('CF-Connecting-IP',production && /^[\da-f:.]{2,45}$/i.test(forwarded || '') ? forwarded : req.socket.remoteAddress || 'local');
    const body = ['GET','HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
    const result = await worker.fetch(new Request(url,{method:req.method,headers,body,duplex:'half'}),env);
    res.writeHead(result.status,Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(port,'127.0.0.1',()=>console.log(origin));
