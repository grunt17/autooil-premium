import assets from './assets.mjs';
import {categories, brands, products, shipping} from './catalog.mjs';

const productMap = new Map(products.map(product => [product.id,product]));
const statuses = ['new','confirmed','fulfilled','cancelled'];
const orderIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (data, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const fail = (message,status=400) => json({error:message},status);
const bind = (db, query, ...args) => db.prepare(query).bind(...args);
const field = (value, max=200) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const validPhone = value => /^[+()\d -]+$/.test(value) && /^\d{10,15}$/.test(value.replace(/\D/g,''));
const seedProduct = (db,p) => bind(db,'INSERT OR IGNORE INTO products (id,price,stock) VALUES (?,?,?)',p.id,p.price,p.stock);

async function catalog(db) {
  const {results} = await db.prepare('SELECT id, price, stock FROM products').all();
  const inventory = new Map(results.map(row => [row.id,row]));
  return products.map(p => ({...p,...inventory.get(p.id)}));
}

async function adminAuthorized(request, env) {
  const key = env.STORE_ADMIN_KEY;
  const supplied = request.headers.get('Authorization');
  if (!key || !supplied?.startsWith('Bearer ') || supplied.length > 512) return false;
  const encoder = new TextEncoder();
  const [a,b] = await Promise.all([key,supplied.slice(7)].map(v => crypto.subtle.digest('SHA-256',encoder.encode(v))));
  const aa = new Uint8Array(a);
  const bb = new Uint8Array(b);
  let difference = 0;
  for (let i=0;i<aa.length;i++) difference |= aa[i]^bb[i];
  return difference === 0;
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
  if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > products.length) return fail('Добавьте товары в корзину.');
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
    changes.push(bind(db,'UPDATE products SET stock=CASE WHEN price=? THEN stock-? ELSE -1 END WHERE id=?',p.price,count,p.id));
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

async function api(request, env, path) {
  const db = env.DB;
  const method = request.method;
  const account = request.headers.get('oai-authenticated-user-id');
  const data = method === 'POST' ? await request.json().catch(()=>null) : null;
  if (method==='POST' && (!data || typeof data!=='object' || Array.isArray(data))) return fail('Некорректный запрос.');
  if (method==='GET' && path==='/api/catalog') return json({products:await catalog(db),categories,brands,shipping});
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
    if (!(await adminAuthorized(request,env))) return fail('Проверьте ключ доступа.',401);
    if (method==='GET' && path==='/api/admin/data') {
      const [orders,requests,items] = await Promise.all([
        db.prepare('SELECT id,created_at,status,customer,phone,city,address,delivery,comment,items,total FROM orders ORDER BY created_at DESC LIMIT 100').all(),
        db.prepare('SELECT * FROM requests ORDER BY created_at DESC LIMIT 100').all(),
        catalog(db),
      ]);
      return json({orders:orders.results,requests:requests.results,products:items});
    }
    if (method==='POST' && path==='/api/admin/product') {
      if (!productMap.has(data.id) || !Number.isInteger(data.price) || data.price<1 || data.price>10000000 || !Number.isInteger(data.stock) || data.stock<0 || data.stock>99999) return fail('Проверьте цену и остаток.');
      await bind(db,'INSERT INTO products (id,price,stock) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET price=excluded.price, stock=excluded.stock',data.id,data.price,data.stock).run();
      return json({ok:true});
    }
    if (method==='POST' && path==='/api/admin/order' && orderIdPattern.test(data.id || '') && statuses.includes(data.status) && data.status!=='new') return updateOrder(db,data.id,data.status);
    if (method==='POST' && path==='/api/admin/request' && orderIdPattern.test(data.id || '') && ['new','fulfilled'].includes(data.status)) {
      const result = await bind(db,'UPDATE requests SET status=? WHERE id=?',data.status,data.id).run();
      return result.meta.changes ? json({ok:true}) : fail('Заявка не найдена.',404);
    }
  }
  return fail('Страница не найдена.',404);
}

export default {
  async fetch(request,env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/')) {
      try { return await api(request,env,path); }
      catch (error) {
        console.error('Store API failure',path,error.message);
        return fail('Сервис временно недоступен. Повторите попытку.',503);
      }
    }
    const asset = assets[path==='/admin' || path==='/admin/' ? '/' : path];
    if (!asset) return new Response('Страница не найдена',{status:404});
    const [type,content] = asset;
    const headers = {'Content-Type':type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
      'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
      'Cache-Control':type.startsWith('text/html')?'no-cache':'public, max-age=300'};
    return new Response(request.method==='HEAD'?null:Uint8Array.from(atob(content),c=>c.charCodeAt(0)),{headers});
  },
};
