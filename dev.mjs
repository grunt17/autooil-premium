import './build.mjs';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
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
  const result = await worker.fetch(new Request('http://localhost'+req.url,{method:req.method,headers,body,duplex:'half'}),{DB,LOCAL_DEMO:true,STORE_ADMIN_KEY:process.env.STORE_ADMIN_KEY || 'local-preview'});
  res.writeHead(result.status,Object.fromEntries(result.headers));
  res.end(Buffer.from(await result.arrayBuffer()));
}).listen(port,'0.0.0.0');
