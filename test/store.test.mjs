import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {after, test} from 'node:test';
import worker from '../dist/server/index.js';
import {processMail} from '../dist/server/mail.mjs';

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

test('customer isolation, inventory and durable notifications outside business hours', async t => {
  let now = Date.parse('2026-12-01T22:15:00Z');
  t.mock.method(Date,'now',()=>now);
  const delivered = new Map();
  let failed = false;
  const runtime = {...env,LOCAL_DEMO:true,STORE_ORIGIN:origin,CUSTOMER_SECRET:'test-customer-secret-for-synthetic-fixtures',
    STORE_CLIENT_RECEIPTS:'1',DEV_MAIL:async (message,key)=>{
      if (key.startsWith('order/') && !failed) { failed=true; throw new Error('test temporary failure'); }
      delivered.set(key,message);
      return 'provider-'+key;
    }};
  const password = 'Synthetic test password';
  const findToken = (email,kind) => {
    const message = [...delivered.values()].reverse().find(item=>item.to[0]===email && item.text.includes('#'+kind+'='));
    return new RegExp('#'+kind+'=([a-f0-9.]+)').exec(message.text)[1];
  };
  async function register(email) {
    assert.equal((await post('/api/account/register',{email,password},{},runtime)).status,202);
    assert.equal((await post('/api/account/login',{email,password},{},runtime)).status,403);
    await processMail(runtime);
    const token = findToken(email,'verify');
    assert.equal((await post('/api/account/verify',{token,password},{},runtime)).status,200);
    assert.equal((await post('/api/account/verify',{token,password},{},runtime)).status,400);
    const login = await post('/api/account/login',{email,password},{},runtime);
    assert.equal(login.status,200);
    const cookie = login.headers.get('Set-Cookie');
    assert.match(cookie,/Path=\/;.*Secure; HttpOnly; SameSite=Lax/);
    return {Cookie:cookie.split(';')[0]};
  }
  const buyer = await register('buyer@shop.test');
  const other = await register('other@shop.test');
  const catalog = await (await call('/api/catalog?fresh=1',{},runtime)).json();
  const product = catalog.products.find(p=>p.stock>=2);
  const order = {id:crypto.randomUUID(),customer:'Тестовый клиент',phone:'+79990000001',delivery:'pickup',
    items:[{id:product.id,quantity:1,price:product.price}]};
  assert.equal((await post('/api/orders',order,{...buyer,Origin:'https://other.test'},runtime)).status,403);
  assert.equal((await post('/api/orders',{...order,items:[{...order.items[0],price:1}]},buyer,runtime)).status,409);
  const [submitted,retried] = await Promise.all([post('/api/orders',order,buyer,runtime),post('/api/orders',order,buyer,runtime)]);
  assert.deepEqual([submitted.status,retried.status].sort(),[200,201]);
  assert.equal((await submitted.json()).total,product.price);
  const lookup = '/api/orders?id='+order.id;
  assert.equal((await call(lookup,{headers:buyer},runtime)).status,200);
  assert.equal((await call(lookup,{headers:other},runtime)).status,404);
  assert.deepEqual(await (await call('/api/orders',{headers:other},runtime)).json(),[]);
  assert.equal((await call('/api/admin/records?tab=orders',{headers:buyer},runtime)).status,401);
  assert.equal((await post('/api/admin/order',{id:order.id,status:'confirmed'},buyer,runtime)).status,401);
  const request = {id:crypto.randomUUID(),customer:order.customer,phone:order.phone,category:catalog.categories[0].id,vehicle:'Synthetic vehicle'};
  assert.equal((await post('/api/requests',request,buyer,runtime)).status,201);
  assert.equal((await post('/api/requests',request,buyer,runtime)).status,200);
  assert.equal((await call('/api/requests?id='+request.id,{headers:other},runtime)).status,404);
  const adminOrderPath = '/api/admin/records?tab=orders&id='+order.id;
  const adminOrder = async ()=> (await call(adminOrderPath,{headers:service},runtime)).json();
  assert.equal((await adminOrder()).mail_state,'pending');
  const adminRequest = await (await call('/api/admin/records?tab=requests&group=new&from=2026-12-02&to=2026-12-02',{headers:service},runtime)).json();
  assert.ok(adminRequest.records.some(row=>row.id===request.id && row.status==='new' && !row.viewed_at &&
    row.created_at==='2026-12-01T22:15:00.000Z'));
  await processMail(runtime);
  assert.equal((await adminOrder()).mail_state,'pending');
  assert.equal((await adminOrder()).mail_attempts,1);
  now += 60_001;
  await processMail(runtime);
  assert.equal((await adminOrder()).mail_state,'sent');
  assert.equal((await adminOrder()).mail_attempts,2);
  const mail = delivered.get('order/'+order.id);
  assert.deepEqual(mail.to,['ronnikarl5@gmail.com']);
  assert.ok(mail.text.includes(adminOrderPath.replace('&id=','&record=').replace('/api/admin/records','/admin')));
  assert.ok(!mail.text.includes(order.phone) && !mail.text.includes(order.customer));
  assert.ok(delivered.has('request/'+request.id) && delivered.has('receipt/'+order.id));
  assert.equal((await post('/api/admin/viewed',{tab:'orders',id:order.id},trustedOwner,runtime)).status,200);
  assert.ok((await adminOrder()).viewed_at);
  assert.equal((await post('/api/admin/order',{id:order.id,status:'processing'},trustedOwner,runtime)).status,200);
  assert.equal((await post('/api/admin/order',{id:order.id,status:'cancelled'},trustedOwner,runtime)).status,200);
  assert.deepEqual((await adminOrder()).history.map(event=>event.status),['new','processing','cancelled']);
  assert.equal(sqlite.prepare('SELECT stock FROM products WHERE id=?').get(product.id).stock,product.stock);
  assert.equal((await post('/api/account/recover',{email:'buyer@shop.test'},{},runtime)).status,200);
  await processMail(runtime);
  const token = findToken('buyer@shop.test','reset');
  assert.equal((await post('/api/account/reset',{token,password:'New synthetic password'},{},runtime)).status,200);
  assert.equal((await post('/api/account/reset',{token,password:'Another synthetic password'},{},runtime)).status,400);
  assert.equal((await call(lookup,{headers:buyer},runtime)).status,401);
  assert.equal((await post('/api/account/login',{email:'buyer@shop.test',password:'New synthetic password'},{},runtime)).status,200);
});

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

test('a storefront demo request stores only a sample and an administrator can process it', async () => {
  const {categories} = await (await call('/api/catalog?fresh=1')).json();
  const id = crypto.randomUUID();
  const payload = {id,category:categories[0].id,customer:'DO NOT STORE',phone:'1234567890',vehicle:'DO NOT STORE'};
  assert.equal((await post('/api/demo-request',payload,{Origin:'https://elsewhere.test'})).status,403);
  assert.equal((await post('/api/demo-request',payload,{}, {...env,RUSSIAN_BACKEND:true})).status,404);
  assert.equal((await post('/api/demo-request',payload)).status,201);
  assert.equal((await post('/api/demo-request',payload)).status,200);
  assert.equal((await call('/api/admin/records?tab=requests&demo=1')).status,401);
  assert.equal((await post('/api/admin/request',{id,status:'processing'})).status,401);
  const list = await (await call('/api/admin/records?tab=requests&demo=1',{headers:service})).json();
  assert.equal(list.records.length,1);
  const record = list.records[0];
  assert.equal(record.id,id);
  assert.equal(record.status,'new');
  assert.equal(record.phone,'');
  assert.ok(!JSON.stringify(record).includes('DO NOT STORE'));
  assert.equal((await post('/api/admin/viewed',{tab:'requests',id},trustedOwner)).status,200);
  assert.equal((await post('/api/admin/request',{id,status:'processing'},trustedOwner)).status,200);
  const detail = await (await call('/api/admin/records?tab=requests&id='+id,{headers:service})).json();
  assert.equal(detail.status,'processing');
  assert.ok(detail.viewed_at);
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

test('the legacy mail-only order route cannot bypass durable checkout', async t => {
  const runtime = {...env,ORDER_MAIL_API_KEY:'test-key',ORDER_MAIL_FROM:'AutoOil <orders@shop.test>'};
  const send = t.mock.method(globalThis,'fetch',async ()=>Response.json({id:'never'}));
  assert.equal((await post('/api/cart-order',{}, {}, runtime)).status,410);
  assert.equal(send.mock.calls.length,0);
});
