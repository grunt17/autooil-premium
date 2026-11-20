import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {after, test} from 'node:test';
import worker from '../dist/server/index.js';

const origin = 'https://shop.test';
const sqlite = new DatabaseSync(':memory:');
for (const file of (await readdir('drizzle')).filter(name => name.endsWith('.sql')).sort()) {
  sqlite.exec(await readFile('drizzle/' + file, 'utf8'));
}
after(() => sqlite.close());

let reads = 0;
function prepare(sql, args = []) {
  const statement = sqlite.prepare(sql);
  return {
    bind: (...values) => prepare(sql, values),
    first: () => statement.get(...args),
    all: () => { reads++; return {results:statement.all(...args)}; },
    run: () => ({meta:statement.run(...args)}),
  };
}
const DB = {
  prepare,
  batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  },
};
const photos = new Map();
const env = {
  DB,
  BUCKET: {
    put: async (key, body) => photos.set(key, body),
    get: async key => photos.has(key) ? {body:photos.get(key)} : null,
    delete: async key => photos.delete(key),
  },
  STORE_OWNER_EMAIL:'owner@shop.test',
  STORE_ADMIN_KEY:'local-test-only-service-key',
};
const trustedOwner = {'oai-authenticated-user-email':env.STORE_OWNER_EMAIL,'oai-authenticated-user-id':'test-owner'};
const service = {Authorization:'Bearer ' + env.STORE_ADMIN_KEY};
const entries = new Map();
Object.defineProperty(globalThis,'caches',{configurable:true,value:{default:{
  async match(key) {
    const entry = entries.get(key.url);
    return entry?.expires > Date.now() ? entry.response.clone() : undefined;
  },
  async put(key, response) {
    const seconds = Number(/max-age=(\d+)/.exec(response.headers.get('Cache-Control'))?.[1]);
    entries.set(key.url,{expires:Date.now() + seconds*1000,response});
  },
  async delete(key) { return entries.delete(key.url); },
}}});

async function call(path, options = {}, runtime = env) {
  const pending = [];
  const response = await worker.fetch(new Request(origin + path, options),runtime,{
    waitUntil: promise => pending.push(promise),
  });
  await Promise.all(pending);
  return response;
}
function post(path, data, headers = {}, runtime = env) {
  return call(path,{
    method:'POST', headers:{Origin:origin,'Content-Type':'application/json',...headers}, body:JSON.stringify(data),
  },runtime);
}

test('protected routes, bounded JSON and storefront-only mode', async () => {
  const anonymous = await call('/api/admin/data');
  assert.equal(anonymous.status,401);
  assert.equal(anonymous.headers.get('Cache-Control'),'no-store');
  assert.match(anonymous.headers.get('X-Robots-Tag'),/noindex/);
  const admin = await call('/admin');
  assert.match(admin.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  assert.equal(admin.headers.get('Cache-Control'),'no-store');

  const login = '/api/admin/login';
  const missingOrigin = await call(login,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(missingOrigin.status,403);
  assert.equal((await post(login,{}, {Origin:'https://elsewhere.test'})).status,403);
  assert.equal((await post(login,{}, {Origin:'null'})).status,403);
  assert.equal((await post(login,{}, {'Content-Type':'text/plain'})).status,415);
  assert.equal((await post(login,{padding:'x'.repeat(5000)})).status,413);
  assert.equal((await call(login,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{'})).status,400);
  const referer = await call(login,{method:'POST',headers:{Referer:origin+'/admin','Content-Type':'application/json'},body:'{}'});
  assert.equal(referer.status,401);
  assert.equal((await call('/api/admin/data',{headers:{...service,'Sec-Fetch-Site':'same-origin'}})).status,401);
  assert.equal((await call('/api/admin/data',{headers:service})).status,200);
  assert.equal((await post('/api/requests',{})).status,403);
  assert.equal((await post('/api/orders',{})).status,403);
  assert.equal((await call('/',{method:'POST'})).status,405);
  assert.equal((await call('/not-found')).status,404);
  const asset = await call('/assets/hero.webp');
  assert.equal((await call('/assets/hero.webp',{headers:{'If-None-Match':'W/'+asset.headers.get('ETag')}})).status,304);
});

test('password sign-in, session revocation, and throttling', async () => {
  const credential = {username:'owner-test',password:'Only for the test 123!'};
  assert.equal((await post('/api/admin/credential',credential,trustedOwner)).status,200);
  const login = await post('/api/admin/login',credential);
  assert.equal(login.status,200);
  const cookie = login.headers.get('Set-Cookie');
  for (const flag of ['Secure','HttpOnly','SameSite=Strict']) assert.ok(cookie.includes(flag));
  const session = {Cookie:cookie.split(';')[0]};
  assert.equal((await call('/api/admin/data',{headers:session})).status,200);
  assert.equal((await post('/api/admin/credential',credential,session)).status,403);
  assert.equal((await post('/api/admin/logout',{},session)).status,200);
  assert.equal((await call('/api/admin/data',{headers:session})).status,401);
  const secondLogin = await post('/api/admin/login',credential);
  const secondSession = {Cookie:secondLogin.headers.get('Set-Cookie').split(';')[0]};
  assert.equal((await post('/api/admin/credential',{...credential,password:'Different test password 132!'},trustedOwner)).status,200);
  assert.equal((await call('/api/admin/data',{headers:secondSession})).status,401);
  for (let i=0;i<10;i++) {
    assert.equal((await post('/api/admin/login',{...credential,password:'Wrong password'})).status,401);
  }
  const blocked = await post('/api/admin/login',credential);
  assert.equal(blocked.status,429);
  assert.ok(blocked.headers.has('Retry-After'));
});

test('catalog cache, owner changes, price refresh and WebP media', async () => {
  const initial = await call('/api/catalog');
  assert.match(initial.headers.get('Server-Timing'),/miss/);
  const {products,menu,categories} = await initial.json();
  assert.equal(products.length,17);
  const before = reads;
  const cached = await call('/api/catalog?tracking=test',{headers:{Cookie:'unrelated=value'}});
  assert.match(cached.headers.get('Server-Timing'),/hit/);
  assert.equal(reads,before);
  assert.equal(cached.headers.get('Set-Cookie'),null);

  const [{id,name,brand,category,viscosity,volume,spec,price,stock}] = products;
  const image = await readFile('web/assets/product-2.webp');
  const update = await post('/api/admin/product',{
    id,name,brand,category,viscosity,volume,spec,price:price+10,stock,visible:true,photo:image.toString('base64'),
  },trustedOwner);
  assert.equal(update.status,200);
  const {products:updated} = await (await call('/api/catalog')).json();
  assert.equal(updated[0].price,price+10);
  const media = await call(updated[0].image);
  assert.equal(media.headers.get('Content-Type'),'image/webp');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()),image);

  sqlite.prepare('UPDATE products SET price=? WHERE id=?').run(price+20,id);
  assert.equal((await (await call('/api/catalog')).json()).products[0].price,price+10);
  const fresh = await call('/api/catalog?fresh=1');
  assert.equal(fresh.headers.get('Cache-Control'),'no-store');
  assert.equal((await fresh.json()).products[0].price,price+20);
  const changedMenu = menu.map((item,index) => index===0 ? {...item,label:'Новый каталог'} : item);
  assert.equal((await post('/api/admin/storefront',{menu:changedMenu,categories},trustedOwner)).status,200);
  assert.equal((await (await call('/api/catalog')).json()).menu[0].label,'Новый каталог');
});

test('catalog serves concurrent reads with and without a warm cache', async t => {
  const requests = 2000;
  const concurrency = 40;
  async function sample(path) {
    const started = performance.now();
    const latencies = [];
    let next = 0;
    await Promise.all(Array.from({length:concurrency},async () => {
      while (next++ < requests) {
        const requestStarted = performance.now();
        const response = await call(path);
        assert.equal(response.status,200);
        assert.ok((await response.json()).products.length);
        latencies.push(performance.now() - requestStarted);
      }
    }));
    assert.equal(latencies.length,requests);
    latencies.sort((a,b)=>a-b);
    return {
      requests,
      concurrency,
      durationMs:Math.round(performance.now() - started),
      p95Ms:Number(latencies[Math.ceil(requests*.95)-1].toFixed(1)),
    };
  }
  await (await call('/api/catalog')).arrayBuffer();
  const startReads = reads;
  t.diagnostic('Warm cache ' + JSON.stringify(await sample('/api/catalog')));
  assert.equal(reads,startReads);
  t.diagnostic('Cache bypass ' + JSON.stringify(await sample('/api/catalog?fresh=1')));
  assert.equal(reads-startReads,requests*2);
});

test('cart email uses server prices, fixed recipient and retry identifier', async t => {
  const runtime={...env,ORDER_MAIL_API_KEY:'test-key',ORDER_MAIL_FROM:'AutoOil <orders@shop.test>'};
  const {products,orderEmailEnabled}=await (await call('/api/catalog?fresh=1',{},runtime)).json();
  assert.equal(orderEmailEnabled,true);
  const [product]=products;
  const id='16bbe726-7c22-4731-ac03-7ba3e1f3c133';
  const path='/api/cart-order';
  const order={id,to:'redirect@shop.test',items:[{
    id:product.id,quantity:2,price:product.price,item:{name:'UNTRUSTED NAME'},
  }]};
  const sent=[];
  t.mock.method(globalThis,'fetch',async (url,config)=>{
    sent.push({url,headers:config.headers,body:JSON.parse(config.body)});
    return Response.json({id:'email-test'});
  });
  assert.equal((await post(path,order)).status,503);
  assert.equal((await post(path,order,{Origin:'https://elsewhere.test'},runtime)).status,403);
  assert.equal((await post(path,{...order,items:[{...order.items[0],price:1}]},{},runtime)).status,409);
  assert.equal(sent.length,0);
  for (let i=0;i<2;i++) {
    const response=await post(path,order,{},runtime);
    assert.equal(response.status,201);
    assert.deepEqual(await response.json(),{number:'16BBE726'});
  }
  assert.equal(sent[0].url,'https://api.resend.com/emails');
  assert.deepEqual(sent[0].body.to,['ronnikarl5@gmail.com']);
  assert.ok(sent[0].body.text.includes(product.name));
  assert.ok(sent[0].body.text.includes('2 шт.'));
  assert.ok(!sent[0].body.text.includes('UNTRUSTED NAME'));
  assert.equal(sent[0].headers['Idempotency-Key'],'autooil-order/'+id);
  assert.deepEqual(sent[0],sent[1]);

  t.mock.restoreAll();
  t.mock.method(globalThis,'fetch',async ()=>Response.json({error:'fake refusal'},{status:429}));
  assert.equal((await post(path,order,{},runtime)).status,502);
  sqlite.prepare('UPDATE order_mail_limit SET hits=30').run();
  assert.equal((await post(path,order,{},runtime)).status,429);
});
