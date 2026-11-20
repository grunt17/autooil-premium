import {adminAccess,loginAdmin,logoutAdmin,saveAdminCredential} from './admin-auth.mjs';
import assets from './assets.mjs';
import {categories, brands, products, shipping} from './catalog.mjs';

const defaultMenu = [
  {label:'Каталог',href:'#catalog'},
  {label:'Бренды',href:'#brands'},
  {label:'Доставка и оплата',href:'#delivery'},
  {label:'Документы',href:'/legal/seller'},
];
const photoName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;
const categoryCards = categories.map((category,index)=>({...category,card:index<6,art:index<6?index:null}));
const defaultStorefront = {menu:defaultMenu,categories:categoryCards};
const productMap = new Map(products.map(product => [product.id,product]));
const statuses = ['new','confirmed','fulfilled','cancelled'];
const orderIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (data, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const fail = (message,status=400) => json({error:message},status);
const bind = (db, query, ...args) => db.prepare(query).bind(...args);
const field = (value, max=200) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const complianceFields = {manufacturer:200, country:120, manufacturerAddress:300, importer:300, safeUse:1200, shelfLife:200, registryUrl:1000};
const registryHosts = new Set(['pub.fsa.gov.ru','tech.eaeunion.org','portal.eaeunion.org','rs.eaeunion.org']);

function registryLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol!=='https:' || url.username || url.password || !registryHosts.has(url.host)) return '';
    if (url.host==='pub.fsa.gov.ru' && !/^\/(?:rds\/declaration|rss\/certificate)\/view\/[^/]+/.test(url.pathname)) return '';
    return url.pathname==='/' && !url.search ? '' : url.href;
  } catch {
    return '';
  }
}

const validPhone = value => /^[+()\d -]+$/.test(value) && /^\d{10,15}$/.test(value.replace(/\D/g,''));
const seedProduct = (db,p) => bind(db,'INSERT OR IGNORE INTO products (id,price,stock) VALUES (?,?,?)',p.id,p.price,p.stock);

async function catalog(db,includeHidden=false) {
  const [inventoryResult,listingResult] = await Promise.all([
    db.prepare('SELECT id, price, stock FROM products').all(),
    db.prepare('SELECT * FROM listing_details ORDER BY id').all(),
  ]);
  const inventory = new Map(inventoryResult.results.map(row => [row.id,row]));
  const details = new Map(listingResult.results.map(row => [row.id,row]));
  const listings = products.map(p=>({...p,visible:1,...details.get(p.id),...inventory.get(p.id)}));
  for (const row of listingResult.results) {
    if (!productMap.has(row.id) && inventory.has(row.id)) {
      listings.push({...row,image:null,badge:'',...inventory.get(row.id)});
    }
  }
  return (includeHidden ? listings : listings.filter(item=>item.visible)).map(({compliance,photo_key,...item})=>({
    ...item,
    image:photo_key ? "/media/"+photo_key : item.image,
    customPhoto:Boolean(photo_key),
    compliance:compliance ? JSON.parse(compliance) : {},
  }));
}

async function getStorefront(db) {
  const row=await bind(db,'SELECT value FROM store_settings WHERE key=?','storefront').first();
  return row ? JSON.parse(row.value) : defaultStorefront;
}

function validMenuHref(href) {
  if (/^#[a-z][a-z0-9-]*$/i.test(href)) return true;
  try {
    const target=new URL(href,'https://store.invalid');
    if (target.protocol!=='https:' || target.username || target.password) return false;
    return href.startsWith('https://') || (href.startsWith('/') && target.origin==='https://store.invalid');
  } catch { return false; }
}

async function saveStorefront(db,data) {
  if (!Array.isArray(data.menu) || !data.menu.length || data.menu.length>6 ||
      !Array.isArray(data.categories) || data.categories.length!==categoryCards.length) return fail('Проверьте пункты меню и категории.');
  const menu=data.menu.map(item=>({label:field(item?.label,36),href:field(item?.href,300)}));
  if (menu.some(item=>!item.label || !validMenuHref(item.href))) return fail('Для каждого пункта укажите подпись и ссылку на раздел сайта или HTTPS-адрес.');
  const ids=new Set();
  const updatedCategories=data.categories.map(item=>{
    const base=categoryCards.find(c=>c.id===item?.id);
    if (!base || ids.has(base.id)) return null;
    ids.add(base.id);
    return {...base,name:field(item.name,48),description:field(item.description,100),card:item.card};
  });
  if (updatedCategories.some(item=>!item?.name || typeof item.card!=='boolean')) return fail('Укажите названия и видимость категорий.');
  const value=JSON.stringify({menu,categories:updatedCategories});
  await bind(db,'INSERT INTO store_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value','storefront',value).run();
  return json({ok:true});
}

function decodePhoto(value) {
  if (typeof value!=='string' || value.length>400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try {
    const bytes=atob(value);
    if (bytes.length<20 || bytes.slice(0,4)!=='RIFF' || bytes.slice(8,12)!=='WEBP') return null;
    return Uint8Array.from(bytes,char=>char.charCodeAt(0));
  } catch { return null; }
}

async function saveListing(db,bucket,data) {
  const name = field(data.name,100);
  const brand = field(data.brand,45);
  const cat = field(data.category,30);
  const viscosity = field(data.viscosity,25);
  const spec = field(data.spec,125);
  const volume = data.volume;
  const price = data.price;
  const stock = data.stock;
  const compliance = Object.fromEntries(Object.entries(complianceFields).map(([key,length])=>[key,field(data[key],length)]));
  if (compliance.registryUrl) {
    compliance.registryUrl = registryLink(compliance.registryUrl);
    if (!compliance.registryUrl) return fail('Укажите HTTPS-ссылку на запись об этом товаре в реестре Росаккредитации или ЕАЭС.');
  }
  if (!name || !brand || !categories.some(c=>c.id===cat) || !viscosity || !spec ||
      typeof volume!=='number' || !Number.isFinite(volume) || volume<=0 || volume>1000 ||
      !Number.isInteger(price) || price<1 || price>10000000 ||
      !Number.isInteger(stock) || stock<0 || stock>99999 || typeof data.visible!=='boolean') {
    return fail('Проверьте характеристики товара, цену и остаток.');
  }
  const id = data.id || crypto.getRandomValues(new Uint32Array(1))[0]+1000;
  if (data.id && !productMap.has(id) && !(await bind(db,'SELECT id FROM listing_details WHERE id=?',id).first())) return fail('Товар не найден.',404);
  const detailSql = 'INSERT INTO listing_details (id,name,brand,category,viscosity,volume,spec,visible,compliance) VALUES (?,?,?,?,?,?,?,?,?)';
  const inventorySql = 'INSERT INTO products (id,price,stock) VALUES (?,?,?)';
  const statements=[
    bind(db, data.id ? detailSql+' ON CONFLICT(id) DO UPDATE SET name=excluded.name, brand=excluded.brand, category=excluded.category, viscosity=excluded.viscosity, volume=excluded.volume, spec=excluded.spec, visible=excluded.visible, compliance=excluded.compliance' : detailSql,
      id,name,brand,cat,viscosity,volume,spec,Number(data.visible),JSON.stringify(compliance)),
    bind(db,data.id ? inventorySql+' ON CONFLICT(id) DO UPDATE SET price=excluded.price, stock=excluded.stock' : inventorySql,id,price,stock),
  ];
  let photoKey;
  let oldPhoto;
  if (data.photo!==undefined) {
    const bytes=data.photo===null ? null : decodePhoto(data.photo);
    if (data.photo!==null && !bytes) return fail('Фото должно быть в формате WebP и весить до 290 КБ после сжатия.');
    oldPhoto=(await bind(db,'SELECT photo_key FROM listing_details WHERE id=?',id).first())?.photo_key;
    if (bytes) {
      photoKey=crypto.randomUUID()+'.webp';
      await bucket.put(photoKey,bytes,{httpMetadata:{contentType:'image/webp'}});
    }
    statements.push(bind(db,'UPDATE listing_details SET photo_key=? WHERE id=?',photoKey??null,id));
  }
  try { await db.batch(statements); }
  catch (error) {
    if (photoKey) await bucket.delete(photoKey).catch(()=>{});
    throw error;
  }
  if (oldPhoto) await bucket.delete(oldPhoto).catch(()=>{});
  return json({ok:true,id});
}

async function checkout(db, account, data) {
  if (!orderIdPattern.test(data.id || '')) return fail('Откройте корзину и повторите оформление.');
  const existing = () => bind(db,'SELECT id,total,status FROM orders WHERE id=? AND account=?',data.id,account).first();
  const previous = await existing();
  if (previous) return json(previous);

  const customer = field(data.customer,90);
  const phone = field(data.phone,30);
  const delivery = Object.hasOwn(shipping,data.delivery) ? data.delivery : null;
  const city = delivery==='pickup' ? 'Набережные Челны' : field(data.city,90);
  const address = delivery==='pickup' ? '' : field(data.address,220);
  if (customer.length < 2 || !validPhone(phone)) return fail('Проверьте имя и номер телефона.');
  if (!delivery || !city || (delivery==='courier' && !address)) return fail('Укажите способ получения и адрес доставки.');
  if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > 30) return fail('Добавьте товары в корзину.');
  const current = new Map((await catalog(db)).map(p => [p.id,p]));
  const seen = new Set();
  const items = [];
  const changes = [];
  for (const line of data.items) {
    const p = current.get(line?.id);
    const count = line?.quantity;
    if (!p || seen.has(p.id) || !Number.isInteger(count) || count < 1 || count > 99) return fail('Проверьте количество товаров.');
    if (count > p.stock || line.price !== p.price) return fail('Цена или остаток изменились. Проверьте корзину.',409);
    seen.add(p.id);
    items.push({id:p.id,name:p.name,viscosity:p.viscosity,volume:p.volume,price:p.price,quantity:count});
    changes.push(seedProduct(db,p));
    changes.push(bind(db,'UPDATE products SET stock=CASE WHEN price=? AND NOT EXISTS (SELECT 1 FROM listing_details WHERE id=products.id AND visible=0) THEN stock-? ELSE -1 END WHERE id=?',p.price,count,p.id));
  }
  const total = items.reduce((sum,item)=>sum+item.price*item.quantity,shipping[delivery].price);
  changes.push(bind(db,'INSERT INTO orders (id,account,created_at,customer,phone,city,address,delivery,payment,comment,items,total) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    data.id,account,new Date().toISOString(),customer,phone,city,address,delivery,'on_receipt',field(data.comment,1000),JSON.stringify(items),total));
  try {
    await db.batch(changes);
  } catch (error) {
    const order = await existing();
    if (order) return json(order);
    if (/constraint|CHECK/i.test(String(error))) return fail('Цена или остаток изменились. Проверьте корзину.',409);
    throw error;
  }
  return json({id:data.id,total,status:'new'},201);
}

async function updateOrder(db, id, status) {
  const order = await bind(db,'SELECT status,items FROM orders WHERE id=?',id).first();
  if (!order) return fail('Заказ не найден.',404);
  if (order.status===status) return json({ok:true});
  if (['cancelled','fulfilled'].includes(order.status)) return fail('Этот заказ уже закрыт.',409);
  const statements = [];
  if (status==='cancelled') {
    for (const item of JSON.parse(order.items)) {
      statements.push(bind(db,'UPDATE products SET stock=stock+? WHERE id=? AND EXISTS (SELECT 1 FROM orders WHERE id=? AND status=?)',item.quantity,item.id,id,order.status));
    }
  }
  statements.push(bind(db,'UPDATE orders SET status=? WHERE id=? AND status=?',status,id,order.status));
  const result = await db.batch(statements);
  if (!result.at(-1).meta.changes) return fail('Статус уже изменился. Обновите список.',409);
  return json({ok:true});
}

const orderRecipient = 'ronnikarl5@gmail.com';
const orderEmailEnabled = env => Boolean(env.ORDER_MAIL_API_KEY?.trim() && env.ORDER_MAIL_FROM?.trim());
const orderPrice = new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:0});

async function sendCartOrder(env,data) {
  if (!orderEmailEnabled(env)) return fail('Отправка с сайта недоступна. Передайте заказ в WhatsApp.',503);
  if (typeof data.id!=='string' || !orderIdPattern.test(data.id) || !Array.isArray(data.items) ||
      data.items.length<1 || data.items.length>30) return fail('Проверьте состав корзины.');
  const seen = new Set();
  for (const line of data.items) {
    if (!Number.isInteger(line?.id) || line.id<1 || seen.has(line.id) ||
        !Number.isInteger(line.quantity) || line.quantity<1 || line.quantity>99 ||
        !Number.isInteger(line.price) || line.price<1) return fail('Проверьте состав корзины.');
    seen.add(line.id);
  }

  const current = new Map((await catalog(env.DB)).map(item=>[item.id,item]));
  const order = data.items.map(({id,quantity,price})=>({item:current.get(id),quantity,price}));
  if (order.some(({item,quantity,price})=>!item || quantity>item.stock || price!==item.price)) {
    return fail('Цены или остатки изменились. Проверьте корзину и отправьте заказ снова.',409);
  }

  const window = Math.floor(Date.now()/300000);
  const budget = await bind(env.DB,`INSERT INTO order_mail_limit (id,window,hits) VALUES (1,?,1)
    ON CONFLICT(id) DO UPDATE SET
      hits=CASE WHEN order_mail_limit.window=excluded.window THEN order_mail_limit.hits+1 ELSE 1 END,
      window=excluded.window
    WHERE order_mail_limit.window<>excluded.window OR order_mail_limit.hits<30
    RETURNING hits`,window).first();
  if (!budget) return json({error:'Слишком много заказов. Повторите через несколько минут или напишите в магазин.'},429);

  const number = data.id.slice(0,8).toUpperCase();
  const total = order.reduce((sum,line)=>sum+line.price*line.quantity,0);
  const text = [
    'Заказ №'+number+' из корзины AutoOil Premium',
    '',
    ...order.map(({item,quantity,price})=>`• ${item.name} · ${item.viscosity} · ${item.volume} л — ${quantity} шт. × ${orderPrice.format(price)}`),
    '',
    'Сумма товаров: '+orderPrice.format(total),
    'Оплата и доставка согласуются с покупателем. Покупатель может назвать номер заказа при обращении.',
  ].join('\n');
  const delivery = await fetch('https://api.resend.com/emails',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Bearer '+env.ORDER_MAIL_API_KEY.trim(),'Content-Type':'application/json','Idempotency-Key':'autooil-order/'+data.id},
    body:JSON.stringify({from:env.ORDER_MAIL_FROM.trim(),to:[orderRecipient],subject:'AutoOil Premium — заказ №'+number,text}),
  });
  const result = await delivery.json().catch(()=>null);
  if (!delivery.ok || typeof result?.id!=='string') {
    console.warn('Order email rejected',delivery.status);
    return fail('Не удалось отправить заказ. Повторите попытку или свяжитесь с магазином.',502);
  }
  return json({number},201);
}

const postLimits = new Map([
  ['/api/admin/login',4096], ['/api/admin/logout',1024], ['/api/admin/credential',4096],
  ['/api/admin/product',440000], ['/api/admin/storefront',16384],
  ['/api/admin/order',4096], ['/api/admin/request',4096],
  ['/api/cart-order',8192], ['/api/orders',16384], ['/api/requests',8192],
]);
const catalogPath = '/api/catalog';
const catalogTtlSeconds = 20;
let catalogMemo;
let catalogRevision = 0;
const privateRoutes = {'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'};
const contentPolicy = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";

function sameOrigin(request) {
  const origin = new URL(request.url).origin;
  const supplied = request.headers.get('Origin');
  if (supplied !== null) return supplied === origin;
  try { return new URL(request.headers.get('Referer')).origin === origin; }
  catch { return false; }
}

async function readJson(request, limit) {
  const contentType = request.headers.get('Content-Type')?.split(';',1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') return {error:fail('Отправьте данные в формате JSON.',415)};
  if (Number(request.headers.get('Content-Length')) > limit) return {error:fail('Слишком большой запрос.',413)};
  if (!request.body) return {error:fail('Некорректный запрос.')};

  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(()=>{});
        return {error:fail('Слишком большой запрос.',413)};
      }
      text += decoder.decode(value,{stream:true});
    }
    const data = JSON.parse(text + decoder.decode());
    if (data && typeof data === 'object' && !Array.isArray(data)) return {data};
  } catch {
    await reader.cancel().catch(()=>{});
  } finally {
    reader.releaseLock();
  }
  return {error:fail('Некорректный запрос.')};
}

function catalogCacheKey(request) {
  return new Request(new URL(catalogPath,request.url));
}

function catalogResponse(body,status,seconds=0) {
  return new Response(body,{headers:{
    'Content-Type':'application/json',
    'Cache-Control':seconds ? 'public, max-age='+seconds : 'no-store',
    'Server-Timing':'catalog-cache;desc="'+status+'"',
  }});
}

async function publicCatalog(request,env,context) {
  const db = env.DB;
  const fresh = new URL(request.url).searchParams.get('fresh') === '1';
  const key = fresh ? null : catalogCacheKey(request);
  const started = Date.now();
  const revision = catalogRevision;
  if (key && catalogMemo?.url===key.url && catalogMemo.expiresAt>started) {
    const seconds = Math.max(1,Math.floor((catalogMemo.expiresAt-started)/1000));
    return catalogResponse(catalogMemo.body,'hit-memory',seconds);
  }

  const cache = key && globalThis.caches?.default;
  const cached = cache && await cache.match(key).catch(()=>null);
  if (cached) {
    const result = new Response(cached.body,cached);
    result.headers.set('Server-Timing','catalog-cache;desc="hit-edge"');
    return result;
  }

  const [items,storefront] = await Promise.all([catalog(db),getStorefront(db)]);
  const body = JSON.stringify({products:items,...storefront,brands:[...new Set([...brands,...items.map(p=>p.brand)])],shipping,orderEmailEnabled:orderEmailEnabled(env)});
  if (fresh) return catalogResponse(body,'bypass');
  if (revision!==catalogRevision) return catalogResponse(body,'miss');
  catalogMemo = {url:key.url,body,expiresAt:Date.now()+catalogTtlSeconds*1000};
  const response = catalogResponse(body,'miss',catalogTtlSeconds);
  if (cache && context) context.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
  return response;
}

async function invalidateCatalog(request) {
  catalogRevision++;
  catalogMemo = undefined;
  await globalThis.caches?.default?.delete(catalogCacheKey(request)).catch(()=>{});
}

async function api(request, env, path, context) {
  const db = env.DB;
  const method = request.method;
  // The hosted preview has no verified Russian data region. Only the local QA
  // adapter supplies the typed flag for synthetic fixtures.
  if (env.LOCAL_DEMO!==true && method==='POST' && (path==='/api/orders' || path==='/api/requests')) {
    return fail('Приём заказов и заявок пока закрыт.',403);
  }
  const account = request.headers.get('oai-authenticated-user-id');
  const isAdmin=path.startsWith('/api/admin/');
  const isLogin=method==='POST' && path==='/api/admin/login';
  const isLogout=method==='POST' && path==='/api/admin/logout';
  const access=isAdmin && !isLogin && !isLogout ? await adminAccess(request,env) : null;
  if (method==='POST') {
    // The service key is only valid for explicit non-browser requests.
    if (!sameOrigin(request) && access!=='service') return fail('Откройте страницу на сайте магазина.',403);
  }
  if (isAdmin && !isLogin && !isLogout && !access) return fail('Войдите в админку.',401);
  const limit=postLimits.get(path);
  if (method==='POST' && !limit) return fail('Страница не найдена.',404);
  const parsed=method==='POST' ? await readJson(request,limit) : {};
  if (parsed.error) return parsed.error;
  const {data}=parsed;
  if (isLogin) return loginAdmin(request,env,data);
  if (isLogout) return logoutAdmin(request,env);
  if (method==='POST' && path==='/api/admin/credential') {
    return access==='owner' ? saveAdminCredential(env,data) : fail('Для смены пароля войдите через аккаунт владельца в ChatGPT.',403);
  }
  if (method==='GET' && path===catalogPath) return publicCatalog(request,env,context);
  if (method==='POST' && path==='/api/cart-order') return sendCartOrder(env,data);
  if (path==='/api/orders') {
    if (!account) return fail('Войдите в аккаунт, чтобы оформлять и просматривать заказы.',401);
    if (method==='POST') return checkout(db,account,data);
    if (method==='GET') {
      const {results} = await bind(db,'SELECT id,created_at,status,delivery,items,total FROM orders WHERE account=? ORDER BY created_at DESC LIMIT 100',account).all();
      return json(results);
    }
  }
  if (method==='POST' && path==='/api/requests') {
    const customer = field(data.customer,90);
    const phone = field(data.phone,30);
    const category = field(data.category,30);
    if (!orderIdPattern.test(data.id || '') || customer.length < 2 || !validPhone(phone) || !categories.some(c=>c.id===category)) return fail('Проверьте имя, телефон и категорию.');
    await bind(db,'INSERT OR IGNORE INTO requests (id,created_at,customer,phone,category,comment) VALUES (?,?,?,?,?,?)',data.id,new Date().toISOString(),customer,phone,category,field(data.comment,1000)).run();
    return json({id:data.id},201);
  }
  if (path.startsWith('/api/admin/')) {
    if (method==='GET' && path==='/api/admin/data') {
      const [orders,requests,items,storefront] = await Promise.all([
        db.prepare('SELECT id,created_at,status,customer,phone,city,address,delivery,comment,items,total FROM orders ORDER BY created_at DESC LIMIT 100').all(),
        db.prepare('SELECT * FROM requests ORDER BY created_at DESC LIMIT 100').all(),
        catalog(db,true),
        getStorefront(db),
      ]);
      const credential=access==='owner' ? await db.prepare('SELECT username FROM admin_credential WHERE id=1').first() : null;
      return json({orders:orders.results,requests:requests.results,products:items,storefront,access,adminUsername:credential?.username});
    }
    if (method==='POST' && path==='/api/admin/product') return saveListing(db,env.BUCKET,data);
    if (method==='POST' && path==='/api/admin/storefront') return saveStorefront(db,data);
    if (method==='POST' && path==='/api/admin/order' && orderIdPattern.test(data.id || '') && statuses.includes(data.status) && data.status!=='new') return updateOrder(db,data.id,data.status);
    if (method==='POST' && path==='/api/admin/request' && orderIdPattern.test(data.id || '') && ['new','fulfilled'].includes(data.status)) {
      const result = await bind(db,'UPDATE requests SET status=? WHERE id=?',data.status,data.id).run();
      return result.meta.changes ? json({ok:true}) : fail('Заявка не найдена.',404);
    }
  }
  return fail('Страница не найдена.',404);
}

function videoResponse(request,content,headers,etag) {
  const size=content.length*3/4-(content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0);
  headers['Accept-Ranges']='bytes';
  headers['Content-Length']=String(size);
  if (request.method==='HEAD') return new Response(null,{headers});
  const bytes=Uint8Array.from(atob(content),char=>char.charCodeAt(0));
  const conditional=request.headers.get('If-Range');
  const range=!conditional || conditional===etag ? /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '') : null;
  if (!range || (!range[1] && !range[2])) return new Response(bytes,{headers});
  const start=range[1] ? Number(range[1]) : Math.max(0,size-Number(range[2]));
  const end=range[1] && range[2] ? Math.min(size-1,Number(range[2])) : size-1;
  if (start>end || start>=size) {
    headers['Content-Range']='bytes */'+size;
    headers['Content-Length']='0';
    return new Response(null,{status:416,headers});
  }
  headers['Content-Range']=`bytes ${start}-${end}/${size}`;
  headers['Content-Length']=String(end-start+1);
  return new Response(bytes.subarray(start,end+1),{status:206,headers});
}

export default {
  async fetch(request,env,context) {
    const path = new URL(request.url).pathname;
    const isAdminApi = path.startsWith('/api/admin/');
    if (path.startsWith('/api/')) {
      let response;
      try {
        response = await api(request,env,path,context);
        if (response.ok && request.method==='POST' && (path==='/api/admin/product' || path==='/api/admin/storefront')) {
          await invalidateCatalog(request);
        }
      } catch (error) {
        console.error('Store API failure',path,error.name);
        response = fail('Сервис временно недоступен. Повторите попытку.',503);
      }
      response.headers.set('X-Content-Type-Options','nosniff');
      if (isAdminApi) response.headers.set('X-Robots-Tag',privateRoutes['X-Robots-Tag']);
      return response;
    }
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    if (path.startsWith('/media/')) {
      const key=path.slice('/media/'.length);
      if (!photoName.test(key)) return new Response(null,{status:404});
      try {
        const photo=await env.BUCKET.get(key);
        if (!photo) return new Response(null,{status:404});
        return new Response(request.method==='HEAD'?null:photo.body,{headers:{
          'Content-Type':'image/webp','Cache-Control':'public, max-age=300','X-Content-Type-Options':'nosniff',
        }});
      } catch (error) {
        console.error('Store media failure',error.name);
        return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});
      }
    }
    const isAdminPage = path==='/admin' || path==='/admin/';
    const asset = assets[isAdminPage ? '/' : path];
    if (!asset) return new Response('Страница не найдена',{status:404});
    const [type,content,etag] = asset;
    const headers = {'Content-Type':type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
      'Content-Security-Policy':isAdminPage ? contentPolicy+"; frame-ancestors 'none'" : contentPolicy,
      'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()',
      'Cache-Control':(type.startsWith('image/') || type==='video/mp4') ? 'public, max-age=3600' : 'no-cache',
      ...(isAdminPage ? {...privateRoutes,'X-Frame-Options':'DENY'} : {ETag:etag})};
    if (!isAdminPage && request.headers.get('If-None-Match')?.split(',').some(tag=>['*',etag].includes(tag.trim().replace(/^W\//,'')))) {
      return new Response(null,{status:304,headers});
    }
    if (type==='video/mp4') return videoResponse(request,content,headers,etag);
    return new Response(request.method==='HEAD'?null:Uint8Array.from(atob(content),c=>c.charCodeAt(0)),{headers});
  },
};
