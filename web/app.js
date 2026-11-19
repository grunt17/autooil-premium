const $ = id => document.getElementById(id);
const icon = name => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
const escape = value => String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const rub = new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:0});
const money = value => rub.format(value);
const date = value => new Date(value).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'});
const reference = id => '#' + String(id).slice(0,8).toUpperCase();
const statusNames = {new:'Новый',confirmed:'Подтверждён',fulfilled:'Выполнен',cancelled:'Отменён'};
let catalog = {products:[],categories:[],brands:[],shipping:{}};
let cart = {};
let loaded = false;
let showAll = false;
let toastTimer;
let adminKey = '';
let adminTab = 'orders';
let adminData;
const selectors = ['category-filter','brand-filter','viscosity-filter','sort'];

function readLocal(key,fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
function setLocal(key,value) {
  try { localStorage.setItem(key,JSON.stringify(value)); }
  catch {}
}
cart = readLocal('autooil-cart', {});
if (!cart || typeof cart !== 'object' || Array.isArray(cart)) cart = {};
const product = id => catalog.products.find(p=>p.id===Number(id));
const category = id => catalog.categories.find(c=>c.id===id);
const cartLines = () => Object.entries(cart).flatMap(([id,quantity])=>{
  const item = product(id);
  return item && Number.isInteger(quantity) && quantity>0 ? [{item,quantity}] : [];
});
const subtotal = () => cartLines().reduce((sum,{item,quantity})=>sum+item.price*quantity,0);

async function api(path,data,admin=false) {
  const headers = {'Accept':'application/json'};
  if (data) headers['Content-Type'] = 'application/json';
  if (admin && adminKey) headers.Authorization = 'Bearer '+adminKey;
  const response = await fetch('/api/'+path,{headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined});
  const result = await response.json().catch(()=>null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || 'Сервис временно недоступен. Повторите попытку.');
    error.status = response.status;
    throw error;
  }
  return result;
}

const opt = (value,label=value) => `<option value="${escape(value)}">${escape(label)}</option>`;
const picture = item => item.image ? `<img src="${escape(item.image)}" alt="" loading="lazy" width="120" height="145">` : icon('drop');
const displayName = item => `${escape(item.name)} · ${escape(item.viscosity)}`;
const addButton = (item,theme='dark') => `<button type="button" class="button ${theme}" data-add="${item.id}" ${item.stock?'':'disabled'}>${item.stock?'В корзину':'Нет в наличии'}</button>`;

function card(item) {
  return `<article class="product">${item.badge?`<span class="badge">${escape(item.badge)}</span>`:''}
    <button class="product-media" data-product="${item.id}" aria-label="О товаре ${escape(item.name)}">${picture(item)}</button>
    <button class="product-title" data-product="${item.id}">${displayName(item)}</button>
    <p class="product-meta">${escape(item.spec)} · ${item.volume} л</p>
    <p class="stock ${item.stock?'':'out'}">${item.stock?'Пример наличия':'Недоступно'}</p>
    <p class="price">${money(item.price)}</p>${addButton(item)}</article>`;
}

function group(title,subtitle,items,action='') {
  return `<section class="group"><div class="group-head"><div><h3>${title}</h3><p>${subtitle}</p></div>${action}</div><div class="products-grid">${items.map(card).join('')}</div></section>`;
}

function renderProducts() {
  if (!loaded) return;
  const [cat,brand,viscosity,sort] = selectors.map(id=>$(id).value);
  const query = $('query').value.trim().toLowerCase().replaceAll('ё','е');
  const active = Boolean(cat || brand || viscosity || sort || query || showAll);
  $('reset').hidden = !active;
  document.querySelectorAll('[data-brand]').forEach(btn=>{
    const selected = btn.dataset.brand===brand;
    btn.classList.toggle('selected',selected);
    btn.setAttribute('aria-pressed',String(selected));
  });
  if (!active) {
    const engine = catalog.products.filter(p=>p.category==='engine').slice(0,5);
    const gearbox = catalog.products.filter(p=>['atf','mtf','gear','cvt'].includes(p.category)).slice(0,5);
    $('products').innerHTML = group('Моторные масла','Для бензиновых и дизельных двигателей',engine,`<button class="plain" data-category="engine">Смотреть все ${icon('arrow')}</button>`) +
      group('Трансмиссионные масла','Для автоматических и механических коробок передач',gearbox,`<button class="plain" data-category="transmission">Смотреть все ${icon('arrow')}</button>`);
    return;
  }
  const terms = query.split(/\s+/).filter(Boolean);
  const items = catalog.products.filter(p=>{
    const haystack = `${p.name} ${p.brand} ${p.viscosity} ${p.spec} ${p.volume} л ${category(p.category)?.name}`.toLowerCase().replaceAll('ё','е');
    const matchingCategory = cat==='transmission' ? ['atf','mtf','gear','cvt'].includes(p.category) : !cat || cat===p.category;
    return matchingCategory && (!brand || brand===p.brand) && (!viscosity || viscosity===p.viscosity) && terms.every(term=>haystack.includes(term));
  });
  if (sort==='ascending') items.sort((a,b)=>a.price-b.price);
  if (sort==='descending') items.sort((a,b)=>b.price-a.price);
  if (sort==='name') items.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  $('products').innerHTML = items.length ? group('Товары',`Найдено ${items.length}`,items) :
    '<p class="empty">Товары не найдены. Измените поисковый запрос или фильтры.</p>';
}

function renderFilters() {
  $('category-filter').insertAdjacentHTML('beforeend',opt('transmission','Трансмиссионные масла')+catalog.categories.map(c=>opt(c.id,c.name)).join(''));
  $('consult-category').insertAdjacentHTML('beforeend',catalog.categories.map(c=>opt(c.id,c.name)).join(''));
  $('brand-filter').insertAdjacentHTML('beforeend',catalog.brands.map(b=>opt(b)).join(''));
  $('viscosity-filter').insertAdjacentHTML('beforeend',[...new Set(catalog.products.map(p=>p.viscosity))].sort().map(v=>opt(v)).join(''));
  const categoryIcons = ['drop','gear','shift','gear','brake','temp'];
  $('categories').innerHTML = catalog.categories.slice(0,6).map((c,index)=>`<button class="category" data-category="${c.id}">
    <img src="/assets/category-${index}.webp" alt="" width="180" height="112"><span class="category-icon">${icon(categoryIcons[index])}</span>
    <span class="category-label"><strong>${escape(c.name)}</strong><small>${escape(c.description)}</small></span></button>`).join('');
  $('brand-grid').innerHTML = catalog.brands.map((b,index)=>`<button class="brand" data-brand="${escape(b)}" aria-label="${escape(b)}" aria-pressed="false">
    ${index<10?`<img src="/assets/brand-${index}.webp" alt="" loading="lazy">`:escape(b)}</button>`).join('');
}

async function loadCatalog() {
  catalog = await api('catalog');
  if (!loaded) renderFilters();
  loaded = true;
  const hidden = Object.keys(cart).filter(id=>!product(id));
  if (hidden.length) {
    hidden.forEach(id=>delete cart[id]);
    syncCart();
    notify('Недоступные позиции удалены из корзины');
  }
  renderProducts();
}

function clearFilters() {
  selectors.forEach(id=>$(id).value='');
  $('query').value='';
  showAll = false;
}
function focusCatalog() {
  $('catalog').scrollIntoView({block:'start'});
}
function notify(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(()=>$('toast').hidden=true,2900);
}
function syncCart() {
  setLocal('autooil-cart',cart);
  const count = Object.values(cart).reduce((sum,v)=>sum+(Number.isInteger(v)?v:0),0);
  $('cart-count').textContent = count;
  $('basket').setAttribute('aria-label',`Корзина, товаров: ${count}`);
}
function quantity(id,change) {
  const item = product(id);
  if (!item) return false;
  const old = cart[id] || 0;
  const next = change===null ? 0 : Math.max(0,old+change);
  if (next>Math.min(item.stock,99) && next>=old) {
    notify('Достигнут доступный остаток');
    return false;
  }
  if (next) cart[id]=next;
  else delete cart[id];
  syncCart();
  return true;
}
function modal(title,body) {
  const dialog = $('dialog');
  $('dialog-title').textContent = title;
  $('dialog-body').innerHTML = body;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
const productInfo = [
  ['manufacturer','Изготовитель'],['country','Страна изготовления'],
  ['manufacturerAddress','Адрес изготовителя'],['importer','Импортёр'],
  ['safeUse','Применение, хранение и меры предосторожности'],
  ['shelfLife','Срок годности / хранения'],
];

function details(item) {
  const info = item.compliance || {};
  modal(item.name,`<div class="details"><div class="details-media">${picture(item)}</div><div>
    <dl>${[['Бренд',item.brand],['Категория',category(item.category)?.name],['Вязкость / тип',item.viscosity],['Объём',item.volume+' л'],['Спецификация',item.spec],['Остаток',item.stock+' шт.'],...productInfo.map(([key,label])=>[label,info[key] || 'Данные готовятся'])].map(([k,v])=>`<div><dt>${k}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl>
    ${info.registryUrl
      ? `<p class="checkout-note"><a href="${escape(info.registryUrl)}" target="_blank" rel="noopener noreferrer">Документ о соответствии в реестре</a></p>`
      : '<p class="checkout-note">Сведения об обязательном подтверждении соответствия будут указаны перед продажей.</p>'}
    <p class="checkout-note">Сверьте спецификацию с руководством автомобиля перед покупкой. Изображение иллюстративное.</p>
    <p class="price">${money(item.price)}</p>${addButton(item,'gold')} <button data-action="cart" class="button outline">В корзину магазина ${icon('arrow')}</button>
    </div></div>`);
}

function openCart(focus) {
  if (!loaded) { notify('Каталог загружается');return; }
  const items = cartLines();
  if (!items.length) {
    modal('Корзина','<div class="stack"><p>Добавьте нужное масло из каталога.</p><button class="button gold" data-action="catalog">Перейти в каталог</button></div>');
    return;
  }
  const changed = items.some(({item,quantity})=>quantity>item.stock);
  modal('Корзина',`${items.map(({item,quantity})=>`<div class="line-item">
    <div><strong>${displayName(item)}</strong><small>${item.volume} л · ${money(item.price)} за шт.</small>${quantity>item.stock?`<small class="stock out">Доступно ${item.stock} шт.</small>`:''}</div>
    <div class="quantity"><button data-minus="${item.id}" aria-label="Уменьшить количество">−</button><span>${quantity}</span><button data-plus="${item.id}" aria-label="Увеличить количество" ${quantity>=Math.min(item.stock,99)?'disabled':''}>+</button></div>
    <strong>${money(item.price*quantity)}</strong><button class="icon-button" data-remove="${item.id}" aria-label="Удалить ${escape(item.name)}">${icon('close')}</button></div>`).join('')}
    <div class="subtotal"><span>Товары</span><span>${money(subtotal())}</span></div>
    <button class="button gold" data-action="checkout" ${changed?'disabled':''}>Тестовое оформление ${icon('arrow')}</button>
    ${changed?'<p class="stock out">Скорректируйте количество по доступным остаткам.</p>':''}`);
  if (focus) document.querySelector(focus)?.focus();
}

function updateCheckout(form) {
  const shipping = catalog.shipping[form.elements.delivery.value];
  $('order-total').textContent = money(subtotal()+shipping.price);
}
function checkout() {
  const lines = cartLines();
  if (!lines.length || lines.some(({item,quantity})=>quantity>item.stock)) return openCart();
  modal('Тестовое оформление',`<form class="stack" id="checkout-form">
    <p class="checkout-note">Демонстрация без оплаты и передачи данных. <a href="/legal/privacy">Обработка персональных данных</a></p>
    <ul>${lines.map(({item,quantity})=>`<li>${displayName(item)} · ${item.volume} л × ${quantity} · ${money(item.price*quantity)}</li>`).join('')}</ul>
    <label>Способ получения<select name="delivery">${Object.entries(catalog.shipping).map(([id,s])=>opt(id,s.name+' · '+(s.price?money(s.price):'бесплатно'))).join('')}</select></label>
    <p class="checkout-note">Пример расчёта с оплатой при получении.</p>
    <div class="subtotal"><span>Итого с доставкой</span><span id="order-total"></span></div>
    <p class="checkout-note"><a href="/legal/offer" target="_blank" rel="noopener">Проект оферты</a> · <a href="/legal/returns" target="_blank" rel="noopener">Возврат и претензии</a></p>
    <button type="submit" class="button gold">Создать тестовый заказ</button>
    <button type="button" class="plain" data-action="cart">Вернуться в корзину</button></form>`);
  updateCheckout($('checkout-form'));
}

function formStatus(form,text,error=false) {
  const output = form.querySelector('.form-status');
  output.textContent = text;
  output.hidden = !text;
  output.classList.toggle('error',error);
}
function pending(form,value) {
  form.querySelector('button[type="submit"]').disabled=value;
}
function demoOrders() {
  const orders = readLocal('autooil-demo-orders',[]);
  return Array.isArray(orders) ? orders : [];
}
function submitCheckout(form) {
  const delivery = catalog.shipping[form.elements.delivery.value];
  const lines = cartLines();
  if (!delivery || !lines.length) return openCart();
  const items = lines.map(({item,quantity})=>({
    name:item.name,viscosity:item.viscosity,volume:item.volume,price:item.price,quantity,
  }));
  const id = crypto.randomUUID();
  const total = subtotal()+delivery.price;
  setLocal('autooil-demo-orders',[{id,created_at:new Date().toISOString(),total,items:JSON.stringify(items)},...demoOrders()].slice(0,20));
  cart={};
  syncCart();
  modal('Тестовый заказ',`<div class="stack"><p class="success">${icon('check')} Номер ${reference(id)}</p><p>Пример суммы к оплате — <strong>${money(total)}</strong>.</p><button class="button gold" data-action="account">Тестовые заказы</button></div>`);
}

function itemList(order) {
  return '<ul>'+JSON.parse(order.items).map(i=>`<li>${displayName(i)} · ${i.volume} л × ${i.quantity} · ${money(i.price*i.quantity)}</li>`).join('')+'</ul>';
}
function openAccount() {
  const orders = demoOrders();
  const records = orders.map(order=>`<article class="record"><h3>${escape(reference(order.id))}</h3><p>${date(order.created_at)} · ${money(order.total)}</p>${itemList(order)}</article>`).join('');
  modal('Тестовые заказы',records || '<p class="empty">Здесь появятся заказы, созданные в этом браузере.</p>');
}

function adminLogin() {
  $('admin').innerHTML=`<div class="section-head"><div><h2>Управление магазином</h2><p>Заказы, заявки, цены и остатки</p></div><a class="plain" href="/">В магазин ${icon('arrow')}</a></div>
    <form class="stack" id="admin-login"><label>Ключ доступа<input type="password" name="key" required autocomplete="current-password"></label><button type="submit" class="button gold">Войти</button><p class="form-status" role="status" hidden></p></form>`;
}
function showAdmin() {
  const {orders,requests,products} = adminData;
  const tabs = [['orders','Заказы'],['requests','Заявки'],['products','Цены и остатки'],['launch','Запуск продаж']];
  const launch = () => `<article class="record legal-copy">
    <h3>Перед открытием продаж</h3>
    <ol>
      <li>Сверить вид деятельности продавца с перечнем по постановлению № 725 и подать уведомление Роспотребнадзору до начала деятельности, если оно требуется.</li>
      <li>Добавить реквизиты продавца, фактические условия самовывоза и доставки, канал для претензий и адрес возврата.</li>
      <li>Для каждой позиции сверить изготовителя, импортёра, сведения с этикетки и ссылку на запись о подтверждении соответствия, если оно обязательно. Подготовить фотографии, которые продавец вправе использовать.</li>
      <li>Организовать приём заказов и заявок с использованием баз данных в России, уточнить политику по фактической схеме обработки и подать уведомление в Роскомнадзор, если применимо.</li>
      <li>Настроить выдачу кассовых чеков при расчёте, а для маркируемых позиций — приёмку по ЭДО, проверку кодов на кассе и передачу сведений о розничной продаже в «Честный знак».</li>
      <li>Проверить подтверждение с номером заказа и передачу покупателю информации о возврате при выдаче товара.</li>
    </ol>
  </article>`;
  const ordersList = () => orders.map(o=>`<article class="record"><h3>${reference(o.id)} · ${escape(statusNames[o.status])} · ${money(o.total)}</h3>
    <p>${date(o.created_at)} · ${escape(o.customer)} · <a href="tel:${escape(o.phone.replace(/[^+\d]/g,''))}">${escape(o.phone)}</a></p>
    <p>${o.delivery==='courier'?'Доставка':'Самовывоз'} · ${escape(o.city)} ${escape(o.address)}</p>
    ${o.comment?`<p>${escape(o.comment)}</p>`:''}${itemList(o)}
    <div class="actions">${['cancelled','fulfilled'].includes(o.status)?'':[['confirmed','Подтвердить'],['fulfilled','Выполнить'],['cancelled','Отменить']].filter(([key])=>key!==o.status).map(([key,label])=>`<button class="button outline" data-order="${o.id}" data-status="${key}">${label}</button>`).join('')}</div></article>`).join('');
  const requestList = () => requests.map(r=>`<article class="record"><h3>${reference(r.id)} · ${r.status==='new'?'Новая':'Обработана'}</h3>
    <p>${date(r.created_at)} · ${escape(r.customer)} · <a href="tel:${escape(r.phone.replace(/[^+\d]/g,''))}">${escape(r.phone)}</a></p><p>${escape(category(r.category)?.name || r.category)}</p><p>${escape(r.comment)}</p>
    <div class="actions"><button class="button outline" data-request="${r.id}" data-status="${r.status==='new'?'fulfilled':'new'}">${r.status==='new'?'Отметить обработанной':'Вернуть в новые'}</button></div></article>`).join('');
  const productsList = () => `<button class="button gold new-listing" data-edit-product="new">Добавить товар</button>`+
    products.map(p=>`<article class="inventory record"><strong>${displayName(p)} · ${p.volume} л</strong>
    <span>${money(p.price)}</span><span>${p.stock} шт.</span><span class="stock ${p.visible?'':'out'}">${p.visible?'На витрине':'Скрыт'}</span>
    <button class="button outline" data-edit-product="${p.id}">Редактировать</button></article>`).join('');
  const content = {orders:ordersList,requests:requestList,products:productsList,launch}[adminTab]();
  $('admin').innerHTML=`<div class="section-head"><h2>Управление магазином</h2><a class="plain" href="/">В магазин ${icon('arrow')}</a></div>
    <div class="tabs">${tabs.map(([name,label])=>`<button class="button outline ${adminTab===name?'current':''}" data-tab="${name}">${label}</button>`).join('')}<button class="button outline" data-action="refresh-admin">Обновить</button></div>
    ${content || '<p class="empty">Пока записей нет.</p>'}`;
}
function editListing(item) {
  const p = item || {name:'',brand:'',category:'engine',viscosity:'',volume:'',spec:'',price:'',stock:0,visible:1};
  const info = p.compliance || {};
  modal(item?'Редактирование товара':'Новый товар',`<form id="listing-form" class="stack" data-id="${p.id || ''}">
    <label>Название<input name="name" required maxlength="100" value="${escape(p.name)}"></label>
    <div class="form-grid"><label>Бренд<input name="brand" required maxlength="45" value="${escape(p.brand)}"></label>
    <label>Категория<select name="category">${catalog.categories.map(c=>opt(c.id,c.name)).join('')}</select></label></div>
    <div class="form-grid"><label>Вязкость / тип<input name="viscosity" required maxlength="25" value="${escape(p.viscosity)}"></label>
    <label>Объём, л<input name="volume" required type="number" step="any" min="0.01" max="1000" value="${p.volume}"></label></div>
    <label>Спецификация<input name="spec" required maxlength="125" value="${escape(p.spec)}"></label>
    <div class="form-grid"><label>Цена, ₽<input name="price" required type="number" min="1" max="10000000" value="${p.price}"></label>
    <label>Остаток, шт.<input name="stock" required type="number" min="0" max="99999" value="${p.stock}"></label></div>
    <fieldset class="stack product-info"><legend>Сведения для покупателя</legend>
      ${productInfo.map(([key,label])=>`<label>${label}<textarea name="${key}" rows="2">${escape(info[key])}</textarea></label>`).join('')}
      <label>Ссылка на запись о соответствии в реестре<input name="registryUrl" type="url" maxlength="1000" placeholder="https://pub.fsa.gov.ru/…" value="${escape(info.registryUrl)}"></label>
      <p class="checkout-note">Укажите ссылку на конкретную запись для товара, который подлежит обязательному подтверждению соответствия.</p>
    </fieldset>
    <label class="checkbox"><input type="checkbox" name="visible" ${p.visible?'checked':''}> Показывать на витрине</label>
    <button type="submit" class="button gold">Сохранить товар</button><p class="form-status" role="status" hidden></p>
  </form>`);
  $('listing-form').elements.category.value=p.category;
}
async function saveListing(form) {
  pending(form,true);
  const data=Object.fromEntries(new FormData(form));
  for (const key of ['volume','price','stock']) data[key]=form.elements[key].valueAsNumber;
  if (form.dataset.id) data.id=Number(form.dataset.id);
  data.visible=form.elements.visible.checked;
  try {
    await api('admin/product',data,true);
    await loadAdmin();
    $('dialog').close();
    notify('Товар сохранён');
  } catch(error) {formStatus(form,error.message,true);}
  finally {pending(form,false);}
}
async function loadAdmin() {
  adminData = await api('admin/data',null,true);
  showAdmin();
}
async function adminMutation(path,data,button,refresh=true) {
  button.disabled=true;
  try {
    await api('admin/'+path,data,true);
    if (refresh) await loadAdmin();
    notify('Изменения сохранены');
  } catch(error) { notify(error.message); }
  finally { button.disabled=false; }
}

document.addEventListener('click',event=>{
  const button = event.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if (d.category || d.brand) {
    clearFilters();
    if (d.category) $('category-filter').value=d.category;
    if (d.brand) $('brand-filter').value=d.brand;
    renderProducts(); focusCatalog();
  }
  if (d.product) details(product(d.product));
  if (d.add && quantity(Number(d.add),1)) notify('Добавлено в корзину');
  if (d.plus && quantity(Number(d.plus),1)) openCart(`[data-plus="${d.plus}"]:not(:disabled)`);
  if (d.minus && quantity(Number(d.minus),-1)) openCart(`[data-minus="${d.minus}"]`);
  if (d.remove && quantity(Number(d.remove),null)) openCart();
  if (d.action==='cart') openCart();
  if (d.action==='checkout') checkout();
  if (d.action==='account') openAccount();
  if (d.action==='catalog') { $('dialog').close(); focusCatalog(); }
  if (d.action==='refresh-admin') loadAdmin().catch(error=>notify(error.message));
  if (d.editProduct) {
    editListing(adminData.products.find(p=>p.id===Number(d.editProduct)));
  }
  if (d.tab) { adminTab=d.tab;showAdmin(); }
  if (d.order) adminMutation('order',{id:d.order,status:d.status},button);
  if (d.request) adminMutation('request',{id:d.request,status:d.status},button);
});

document.addEventListener('submit',async event=>{
  const form=event.target;
  if (form.id==='search') {event.preventDefault();renderProducts();focusCatalog();}
  if (form.id==='checkout-form') {event.preventDefault();submitCheckout(form);}
  if (form.id==='consult-form') {
    event.preventDefault();
    formStatus(form,'Поля заполнены. Для отправки сообщения откройте WhatsApp внизу страницы.');
  }
  if (form.id==='admin-login') {
    event.preventDefault();
    adminKey=form.elements.key.value.trim();
    pending(form,true);
    try {await loadAdmin();}
    catch(error) {adminKey='';formStatus(form,error.message,true);}
    finally {pending(form,false);}
  }
  if (form.id==='listing-form') {event.preventDefault();await saveListing(form);}
});
$('consult-form').addEventListener('input',event=>formStatus(event.currentTarget,''));
document.addEventListener('change',event=>{
  if (event.target.form?.id==='checkout-form' && event.target.name==='delivery') updateCheckout(event.target.form);
});
$('basket').addEventListener('click',()=>openCart());
$('account').addEventListener('click',openAccount);
$('dialog-close').addEventListener('click',()=>$('dialog').close());
$('dialog').addEventListener('click',event=>{if(event.target===$('dialog')) $('dialog').close();});
$('menu-button').addEventListener('click',()=>{
  const open=$('nav').classList.toggle('open');
  $('menu-button').setAttribute('aria-expanded',String(open));
});
$('nav').addEventListener('click',()=>{
  $('nav').classList.remove('open');
  $('menu-button').setAttribute('aria-expanded','false');
});
$('query').addEventListener('input',renderProducts);
selectors.forEach(id=>$(id).addEventListener('change',renderProducts));
$('all-products').addEventListener('click',()=>{clearFilters();showAll=true;renderProducts();});
$('reset').addEventListener('click',()=>{clearFilters();renderProducts();});
syncCart();
if (location.pathname.replace(/\/$/,'')==='/admin') {
  document.title='Управление магазином — AutoOil Premium';
  $('storefront').hidden=true;
  $('admin').hidden=false;
  $('top').hidden=true;
  $('admin').innerHTML='<p class="empty">Проверяем доступ…</p>';
  loadCatalog().catch(()=>{});
  loadAdmin().catch(error=>{
    if (error.status===401) adminLogin();
    else $('admin').innerHTML=`<p class="empty">${escape(error.message)} <a class="plain" href="/admin">Повторить</a></p>`;
  });
} else {
  loadCatalog().catch(error=>{
    $('products').innerHTML=`<p class="empty">${escape(error.message)} <button class="plain" id="retry">Повторить</button></p>`;
    $('retry').addEventListener('click',()=>location.reload());
  });
}
