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
let adminTab = 'products';
let photoDraft;
let adminData;
const selectors = ['category-filter','brand-filter','viscosity-filter','sort'];
const quickViscosities = ['5W-30','5W-40','ATF','75W-90','CVT'];

function readLocal(key,fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
function setLocal(key,value) {
  try { localStorage.setItem(key,JSON.stringify(value)); }
  catch {}
}
function readCart() {
  const saved=readLocal('autooil-cart',{});
  if (!saved || typeof saved!=='object' || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter(([id,count])=>/^\d+$/.test(id) && Number.isInteger(count) && count>0 && count<=99));
}
cart=readCart();
const product = id => catalog.products.find(p=>p.id===Number(id));
const category = id => catalog.categories.find(c=>c.id===id);
const cartLines = () => Object.entries(cart).flatMap(([id,quantity])=>{
  const item = product(id);
  return item && Number.isInteger(quantity) && quantity>0 ? [{item,quantity}] : [];
});
const subtotal = () => cartLines().reduce((sum,{item,quantity})=>sum+item.price*quantity,0);

async function api(path,data,options) {
  const headers = {'Accept':'application/json'};
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/'+path,{...options,headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined});
  const result = await response.json().catch(()=>null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || 'Сервис временно недоступен. Повторите попытку.');
    error.status = response.status;
    throw error;
  }
  return result;
}

const opt = (value,label=value) => `<option value="${escape(value)}">${escape(label)}</option>`;
const picture = item => item.image
  ? `<img src="${escape(item.image)}" alt="" loading="lazy" decoding="async" width="120" height="145">`
  : `<span class="photo-placeholder">${icon('drop')}</span>`;
const displayName = item => `${escape(item.name)} · ${escape(item.viscosity)}`;
const addButton = (item,theme='dark') => `<button type="button" class="button ${theme}" data-add="${item.id}" ${item.stock?'':'disabled'}>${item.stock?'В корзину':'Нет в наличии'}</button>`;

function card(item) {
  return `<article class="product">
    <button class="product-media" data-product="${item.id}" aria-label="О товаре ${escape(item.name)}">${picture(item)}</button>
    <div class="product-copy">
      <button class="product-title" data-product="${item.id}">${escape(item.name)}</button>
      <p class="product-meta"><strong>${escape(item.viscosity)} · ${item.volume} л</strong><span>${escape(item.spec)}</span></p>
    </div>
    <div class="product-purchase">
      <p class="price">${money(item.price)}</p>${addButton(item)}
    </div>
  </article>`;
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
  $('quick-filters').querySelectorAll('[data-viscosity]').forEach(button=>{
    button.setAttribute('aria-pressed',String(button.dataset.viscosity===viscosity));
  });
  document.querySelectorAll('[data-brand]').forEach(btn=>{
    const selected = btn.dataset.brand===brand;
    btn.classList.toggle('selected',selected);
    btn.setAttribute('aria-pressed',String(selected));
  });
  if (!active) {
    const engine = catalog.products.filter(p=>p.category==='engine').slice(0,5);
    const gearbox = catalog.products.filter(p=>['atf','mtf','gear','cvt'].includes(p.category)).slice(0,5);
    $('products').innerHTML = group(escape(category('engine').name),escape(category('engine').description),engine,`<button class="plain" data-category="engine">Смотреть все ${icon('arrow')}</button>`) +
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
  const viscosities = new Set(catalog.products.map(p=>p.viscosity));
  $('viscosity-filter').insertAdjacentHTML('beforeend',[...viscosities].sort().map(v=>opt(v)).join(''));
  const quick = quickViscosities.filter(value=>viscosities.has(value));
  $('quick-filters').innerHTML = quick.map(value=>`<button class="filter-chip" type="button" data-viscosity="${value}" aria-pressed="false">${value}</button>`).join('');
  $('quick-filters').hidden = !quick.length;
  const categoryIcons = {engine:'drop',atf:'gear',mtf:'shift',gear:'gear',brake:'brake',coolant:'temp',cvt:'gear'};
  $('categories').innerHTML = catalog.categories.filter(c=>c.card).map(c=>`<button class="category" data-category="${c.id}">
    ${c.art==null?`<span class="category-placeholder">${icon(categoryIcons[c.id])}</span>`:`<img src="/assets/category-${c.art}.webp?v=2" alt="" width="480" height="320">`}<span class="category-icon">${icon(categoryIcons[c.id])}</span>
    <span class="category-label"><strong>${escape(c.name)}</strong><small>${escape(c.description)}</small></span><span class="category-arrow">${icon('arrow')}</span></button>`).join('');
  $('brand-grid').innerHTML = catalog.brands.map((b,index)=>`<button class="brand" data-brand="${escape(b)}" aria-label="${escape(b)}" aria-pressed="false">
    ${index<10?`<img src="/assets/brand-${index}.webp" alt="" loading="lazy">`:escape(b)}</button>`).join('');
}

async function loadCatalog(fresh=false) {
  catalog = fresh ? await api('catalog?fresh=1',undefined,{cache:'no-store'}) : await api('catalog');
  if (catalog.menu) $('nav').innerHTML=catalog.menu.map(item=>`<a href="${escape(item.href)}">${escape(item.label)}</a>`).join('');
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
function syncCart(save=true) {
  if (save) setLocal('autooil-cart',cart);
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
function modal(title,body,view='') {
  const dialog = $('dialog');
  const scroll=dialog.open && view==='cart' && dialog.dataset.view===view ? dialog.scrollTop : 0;
  dialog.dataset.view=view;
  $('dialog-title').textContent = title;
  $('dialog-body').innerHTML = body;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = scroll;
}
const productInfo = [
  ['manufacturer','Изготовитель'],['country','Страна изготовления'],
  ['manufacturerAddress','Адрес изготовителя'],['importer','Импортёр'],
  ['safeUse','Применение, хранение и меры предосторожности'],
  ['shelfLife','Срок годности / хранения'],
];

function details(item) {
  const info = item.compliance || {};
  const illustration = item.image && !item.customPhoto ? ' Изображение иллюстративное.' : '';
  const specifications = [['Бренд',item.brand],['Категория',category(item.category)?.name],['Вязкость / тип',item.viscosity],['Объём',item.volume+' л'],['Спецификация',item.spec],...productInfo.map(([key,label])=>[label,info[key]])];
  modal(item.name,`<div class="details">
    <div class="details-media">${picture(item)}</div>
    <div>
      <div class="details-purchase">
        <p class="price">${money(item.price)}</p>
        <p class="checkout-note">${item.stock?'Наличие и получение подтвердит магазин.':'Нет в наличии'}</p>
        <div class="details-actions">${addButton(item,'gold')} <button data-action="cart" class="button outline">Открыть корзину</button></div>
      </div>
      <dl>${specifications.filter(([,value])=>value).map(([k,v])=>`<div><dt>${k}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl>
      ${info.registryUrl
        ? `<p class="checkout-note"><a href="${escape(info.registryUrl)}" target="_blank" rel="noopener noreferrer">Документ о соответствии в реестре</a></p>`
        : '<p class="checkout-note">Документ о соответствии можно запросить у магазина.</p>'}
      <p class="checkout-note">Сверьте спецификацию с руководством автомобиля перед покупкой.${illustration}</p>
    </div>
  </div>`,'product');
}

function cartOrderText(items) {
  return ['Здравствуйте! Хочу заказать в AutoOil Premium:',
    ...items.map(({item,quantity})=>`• ${item.name}, ${item.viscosity}, ${item.volume} л — ${quantity} шт. · ${money(item.price*quantity)}`),
    '',`Товары: ${money(subtotal())}`,'Подскажите наличие и условия получения.'].join('\n');
}

function openCart(focus,notice='',ready=false) {
  if (!loaded) { notify('Каталог загружается');return; }
  const items=cartLines();
  if (!items.length) {
    modal('Корзина',`<div class="stack"><p>${escape(notice || 'Добавьте нужное масло из каталога.')}</p><button class="button gold" data-action="catalog">Перейти в каталог</button></div>`,'cart');
    if (focus) $('dialog-body').querySelector('button').focus();
    return;
  }
  const unavailable=items.some(({item,quantity})=>quantity>item.stock);
  const emailEnabled=catalog.orderEmailEnabled===true;
  const action=unavailable
    ? '<button class="button gold" data-action="fix-cart">Скорректировать количество</button>'
    : ready
      ? `<a class="button gold" id="cart-send" href="${escape(whatsappUrl(cartOrderText(items)))}" target="_blank" rel="noopener noreferrer">Отправить через WhatsApp ${icon('arrow')}</a>`
      : emailEnabled
        ? `<button type="button" class="button gold" data-action="send-order">Отправить заказ ${icon('arrow')}</button>`
        : `<button type="button" class="button gold" data-action="check-cart">Продолжить в WhatsApp ${icon('arrow')}</button>`;
  const message=unavailable ? 'Проверьте количество с учётом остатков.'
    : ready ? 'Проверьте сообщение и отправьте его в WhatsApp.'
    : emailEnabled ? 'Список товаров поступит на почту магазина. Для согласования доставки и оплаты свяжитесь с магазином и назовите номер заказа.'
    : 'Отправка с сайта недоступна. Вы можете передать заказ магазину через WhatsApp.';
  modal('Корзина',`<div class="cart-items">${items.map(({item,quantity})=>`<div class="line-item">
    <div class="cart-product"><span class="cart-photo">${picture(item)}</span><div><strong>${displayName(item)}</strong><small>${item.volume} л · ${money(item.price)} за шт.</small>
    ${quantity>item.stock?`<small class="stock out">${item.stock?'Доступно '+item.stock+' шт.':'Нет в наличии'}</small>`:''}</div></div>
    <div class="quantity"><button data-minus="${item.id}" aria-label="Уменьшить количество">−</button><span>${quantity}</span><button data-plus="${item.id}" aria-label="Увеличить количество" ${quantity>=Math.min(item.stock,99)?'disabled':''}>+</button></div>
    <strong>${money(item.price*quantity)}</strong><button class="icon-button" data-remove="${item.id}" aria-label="Удалить ${escape(item.name)}">${icon('close')}</button>
    </div>`).join('')}</div>
    <div class="subtotal"><span>Сумма товаров</span><span>${money(subtotal())}</span></div>
    <p class="checkout-note" id="cart-status" role="status">${escape(notice || message)}</p>
    <div class="cart-actions">${action}
      ${ready?'<button class="button outline" data-action="copy-cart">Скопировать заказ</button>':''}
      ${emailEnabled && !ready && !unavailable?'<button class="plain" data-action="check-cart">Отправить в WhatsApp</button>':''}
      <button class="plain" data-action="catalog">Продолжить покупки</button>
    </div>`,'cart');
  if (focus) ($('dialog-body').querySelector(focus) || $('dialog-body').querySelector('.cart-actions .button')).focus({preventScroll:true});
}

async function prepareCart(button) {
  const previous=cartLines().map(({item,quantity})=>[item.id,item.price,quantity]);
  button.disabled=true;
  $('cart-status').textContent='Проверяем цены и остатки…';
  try {
    await loadCatalog(true);
    if (!button.isConnected || !$('dialog').open) return;
    const items=cartLines();
    const current=items.map(({item,quantity})=>[item.id,item.price,quantity]);
    if (JSON.stringify(previous)!==JSON.stringify(current)) {
      openCart('[data-action="check-cart"]','Цены или состав корзины обновились. Проверьте сумму.');
    } else if (items.some(({item,quantity})=>quantity>item.stock)) {
      openCart('[data-action="fix-cart"]','Остатки изменились. Скорректируйте количество.');
    } else openCart('#cart-send','',true);
  } catch {
    if (button.isConnected) $('cart-status').textContent='Не удалось проверить цены и остатки. Попробуйте ещё раз.';
  } finally {button.disabled=false;}
}

function newOrderAttempt(items) {
  const key = 'autooil-email-order';
  const signature=JSON.stringify(items);
  const attempt={signature,id:crypto.randomUUID(),time:Date.now()};
  try {
    const previous=JSON.parse(sessionStorage.getItem(key));
    if (previous?.signature===signature && attempt.time-previous.time<12*60*60*1000) return previous.id;
    sessionStorage.setItem(key,JSON.stringify(attempt));
  } catch {}
  return attempt.id;
}

let sendingOrder=false;
async function sendOrder(button) {
  if (sendingOrder) return;
  const items=cartLines().map(({item,quantity})=>({id:item.id,price:item.price,quantity}));
  if (!items.length) return;
  sendingOrder=true;
  button.disabled=true;
  $('cart-status').textContent='Проверяем цены и отправляем заказ…';
  try {
    const {number}=await api('cart-order',{id:newOrderAttempt(items),items});
    if (!/^[0-9A-F]{8}$/.test(number)) throw new Error('Не удалось подтвердить отправку заказа.');
    for (const {id,quantity} of items) {
      const left=(cart[id] || 0)-quantity;
      if (left>0) cart[id]=left;
      else delete cart[id];
    }
    syncCart();
    try { sessionStorage.removeItem('autooil-email-order'); } catch {}
    if ($('dialog').open && $('dialog').dataset.view==='cart') {
      modal('Заказ отправлен',`<div class="stack"><p>Номер заказа <strong>№${escape(number)}</strong>. Назовите его при обращении, чтобы согласовать доставку и оплату.</p><a class="button gold" href="#store-contacts" data-close-dialog>Связаться с магазином</a></div>`,'order-sent');
    } else notify('Заказ №'+number+' отправлен');
  } catch (error) {
    if (error.status===409) {
      try {
        await loadCatalog(true);
        if (button.isConnected && $('dialog').open) openCart('[data-action="send-order"]',error.message);
      } catch {}
    }
    if (button.isConnected) $('cart-status').textContent=error.message;
  } finally {
    button.disabled=false;
    sendingOrder=false;
  }
}

function whatsappUrl(message) {
  const url = new URL($('whatsapp-contact').href);
  url.searchParams.set('text',message);
  return url.href;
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
function itemList(order) {
  return '<ul>'+JSON.parse(order.items).map(i=>`<li>${displayName(i)} · ${i.volume} л × ${i.quantity} · ${money(i.price*i.quantity)}</li>`).join('')+'</ul>';
}
function adminLogin() {
  $('admin').innerHTML=`<div class="section-head"><div><h2>Вход в админку</h2><p>AutoOil Premium</p></div><a class="plain" href="/">В магазин ${icon('arrow')}</a></div>
    <div class="record admin-signin">
      <form class="stack" id="admin-login" method="post" action="/api/admin/login">
        <label>Логин<input name="username" required maxlength="64" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
        <label>Пароль<input type="password" name="password" required maxlength="128" autocomplete="current-password"></label>
        <button type="submit" class="button gold">Войти</button>
        <p class="form-status" role="status" hidden></p>
      </form>
      <p class="checkout-note">Чтобы задать или восстановить пароль, войдите через аккаунт владельца.</p>
      <a class="button outline" href="/signin-with-chatgpt?return_to=%2Fadmin" target="_top">Войти через ChatGPT</a>
    </div>`;
}

function credentialEditor() {
  return `<form id="admin-credential" method="post" action="/api/admin/credential" class="stack record admin-signin">
    <h3>Логин и пароль</h3>
    <label>Логин<input name="username" required minlength="3" maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false" value="${escape(adminData.adminUsername || '')}"></label>
    <label>Новый пароль<input name="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password"></label>
    <p class="checkout-note">Пароль должен содержать от 12 символов. При смене пароля предыдущие сеансы входа по паролю завершатся.</p>
    <button type="submit" class="button gold">Сохранить логин и пароль</button>
    <p class="form-status" role="status" hidden></p>
  </form>`;
}
function showAdmin() {
  const {orders,requests,products,access} = adminData;
  const tabs = [['orders','Заказы'],['requests','Заявки'],['products','Товары и цены'],['menu','Меню и категории'],['launch','Запуск продаж']];
  if (access==='owner') tabs.push(['security','Вход и пароль']);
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
  const content = {orders:ordersList,requests:requestList,products:productsList,menu:storefrontEditor,security:credentialEditor,launch}[adminTab]();
  $('admin').innerHTML=`<div class="section-head"><h2>Управление магазином</h2><div class="admin-actions">${access==='password'?'<button class="button outline" data-action="admin-logout">Выйти</button>':''}<a class="plain" href="/">В магазин ${icon('arrow')}</a></div></div>
    <div class="tabs">${tabs.map(([name,label])=>`<button class="button outline ${adminTab===name?'current':''}" data-tab="${name}">${label}</button>`).join('')}<button class="button outline" data-action="refresh-admin">Обновить</button></div>
    ${content || '<p class="empty">Пока записей нет.</p>'}`;
}
function menuRow(item,index) {
  return `<div class="editor-row" data-menu-row>
    <label>Подпись<input name="menu-label" maxlength="36" required value="${escape(item.label)}"></label>
    <label>Ссылка<input name="menu-href" maxlength="300" placeholder="#catalog или https://…" required value="${escape(item.href)}"></label>
    <label>Порядок<input name="menu-position" type="number" min="1" max="6" value="${index+1}" required></label>
    <button type="button" class="button outline" data-menu-remove>Удалить</button>
  </div>`;
}
function storefrontEditor() {
  const {menu,categories}=adminData.storefront;
  return `<form id="storefront-form" class="stack store-editor">
    <h3>Меню в шапке</h3>
    <p>Добавляйте и удаляйте пункты. Меньшее число в поле «Порядок» выводит пункт раньше.</p>
    <div id="menu-rows" class="stack">${menu.map(menuRow).join('')}</div>
    <button type="button" class="button outline" data-menu-add>Добавить пункт</button>
    <h3>Категории каталога</h3>
    <p>Отметьте категории для блока «Популярные категории». В фильтре каталога доступны все.</p>
    ${categories.map((item,index)=>`<div class="editor-row" data-category-row="${item.id}">
      <label>Название<input name="category-name" required maxlength="48" value="${escape(item.name)}"></label>
      <label>Описание<input name="category-description" maxlength="100" value="${escape(item.description)}"></label>
      <label>Порядок<input name="category-position" type="number" min="1" max="${categories.length}" value="${index+1}" required></label>
      <label class="checkbox"><input name="category-card" type="checkbox" ${item.card?'checked':''}> На главной</label>
    </div>`).join('')}
    <button type="submit" class="button gold">Сохранить меню и категории</button>
    <p class="form-status" role="status" hidden></p>
  </form>`;
}
async function saveStorefront(form) {
  pending(form,true);
  const value=(row,name)=>row.querySelector('[name="'+name+'"]').value.trim();
  const ordered=(selector,position)=>[...form.querySelectorAll(selector)].sort((a,b)=>Number(value(a,position))-Number(value(b,position)));
  const menu=ordered('[data-menu-row]','menu-position').map(row=>({label:value(row,'menu-label'),href:value(row,'menu-href')}));
  const categories=ordered('[data-category-row]','category-position').map(row=>({
    id:row.dataset.categoryRow,name:value(row,'category-name'),description:value(row,'category-description'),
    card:row.querySelector('[name="category-card"]').checked,
  }));
  try {
    await api('admin/storefront',{menu,categories});
    await loadAdmin();
    notify('Меню и категории сохранены');
  } catch(error) {formStatus(form,error.message,true);}
  finally {pending(form,false);}
}
async function preparePhoto(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>15000000) {
    throw new Error('Выберите фото JPEG, PNG или WebP размером до 15 МБ.');
  }
  const image=await createImageBitmap(file).catch(()=>{throw new Error('Не удалось открыть изображение.');});
  try {
    const scale=Math.min(1,800/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    const url=canvas.toDataURL('image/webp',.8);
    if (!url.startsWith('data:image/webp,') && !url.startsWith('data:image/webp;base64,')) throw new Error('Браузер не поддерживает сохранение WebP.');
    if (url.length>400000) throw new Error('После сжатия фото слишком большое. Выберите изображение попроще.');
    return url;
  } finally {image.close();}
}
function editListing(item) {
  photoDraft=undefined;
  const p = item || {name:'',brand:'',category:'engine',viscosity:'',volume:'',spec:'',price:'',stock:0,visible:1};
  const info = p.compliance || {};
  modal(item?'Редактирование товара':'Новый товар',`<form id="listing-form" class="stack" data-id="${p.id || ''}">
    <fieldset class="stack product-info"><legend>Фото товара</legend>
      <img id="listing-preview" class="listing-preview" src="${escape(p.image || '')}" alt="Фото товара" ${p.image?'':'hidden'}>
      <label>Загрузить фото<input name="photo-file" type="file" accept="image/jpeg,image/png,image/webp"></label>
      ${p.customPhoto?'<label class="checkbox"><input type="checkbox" name="remove-photo"> Удалить загруженное фото</label>':''}
      <p class="checkout-note">JPEG, PNG или WebP до 15 МБ. Фото уменьшится при загрузке.</p>
    </fieldset>
    <label>Название<input name="name" required maxlength="100" value="${escape(p.name)}"></label>
    <div class="form-grid"><label>Бренд<input name="brand" required maxlength="45" value="${escape(p.brand)}"></label>
    <label>Категория<select name="category">${adminData.storefront.categories.map(c=>opt(c.id,c.name)).join('')}</select></label></div>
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
  delete data['photo-file'];
  delete data['remove-photo'];
  if (photoDraft) data.photo=photoDraft.split(',')[1];
  else if (form.elements['remove-photo']?.checked) data.photo=null;
  for (const key of ['volume','price','stock']) data[key]=form.elements[key].valueAsNumber;
  if (form.dataset.id) data.id=Number(form.dataset.id);
  data.visible=form.elements.visible.checked;
  try {
    await api('admin/product',data);
    await loadAdmin();
    $('dialog').close();
    notify('Товар сохранён');
  } catch(error) {formStatus(form,error.message,true);}
  finally {pending(form,false);}
}
async function loadAdmin() {
  adminData = await api('admin/data');
  showAdmin();
}
async function adminMutation(path,data,button,refresh=true) {
  button.disabled=true;
  try {
    await api('admin/'+path,data);
    if (refresh) await loadAdmin();
    notify('Изменения сохранены');
  } catch(error) { notify(error.message); }
  finally { button.disabled=false; }
}

document.addEventListener('click',event=>{
  if (event.target.closest('[data-close-dialog]')) $('dialog').close();
  const button = event.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if (d.category || d.brand) {
    if (d.category) $('category-filter').value=d.category;
    if (d.brand) {
      const filter = $('brand-filter');
      filter.value = filter.value===d.brand ? '' : d.brand;
    }
    renderProducts(); focusCatalog();
  }
  if (d.viscosity) {
    const filter = $('viscosity-filter');
    filter.value = filter.value===d.viscosity ? '' : d.viscosity;
    renderProducts();
  }
  if (d.product) details(product(d.product));
  if (d.add && quantity(Number(d.add),1)) notify('Добавлено в корзину');
  if (d.plus && quantity(Number(d.plus),1)) openCart(`[data-plus="${d.plus}"]:not(:disabled)`);
  if (d.minus && quantity(Number(d.minus),-1)) openCart(`[data-minus="${d.minus}"]`);
  if (d.remove && quantity(Number(d.remove),null)) openCart('.cart-actions .button');
  if (d.action==='cart') openCart();
  if (d.action==='check-cart') void prepareCart(button);
  if (d.action==='send-order') void sendOrder(button);
  if (d.action==='fix-cart') {
    for (const {item,quantity:count} of cartLines()) {
      if (count<=item.stock) continue;
      if (item.stock) cart[item.id]=item.stock;
      else delete cart[item.id];
    }
    syncCart();
    openCart('.cart-actions .button','Количество обновлено с учётом остатков.');
  }
  if (d.action==='copy-cart') {
    navigator.clipboard.writeText(cartOrderText(cartLines())).then(
      ()=>notify('Заказ скопирован'),
      ()=>notify('Не удалось скопировать. Откройте заказ в WhatsApp.'),
    );
  }
  if (d.action==='catalog') { $('dialog').close(); focusCatalog(); }
  if (d.action==='refresh-admin') loadAdmin().catch(error=>notify(error.message));
  if (d.action==='admin-logout') {
    button.disabled=true;
    api('admin/logout',{}).then(()=>{
      adminData=null;
      adminTab='products';
      adminLogin();
    }).catch(error=>notify(error.message)).finally(()=>{button.disabled=false;});
  }
  if (d.editProduct) {
    editListing(adminData.products.find(p=>p.id===Number(d.editProduct)));
  }
  if (d.tab) { adminTab=d.tab;showAdmin(); }
  if ('menuAdd' in d) {
    const rows=$('menu-rows');
    const count=rows.children.length;
    if (count>=6) {notify('В шапке можно разместить до шести пунктов.');return;}
    rows.insertAdjacentHTML('beforeend',menuRow({label:'',href:''},count));
    rows.lastElementChild.querySelector('input').focus();
  }
  if ('menuRemove' in d) {
    if ($('menu-rows').children.length<=1) {notify('Оставьте хотя бы один пункт меню.');return;}
    button.closest('[data-menu-row]').remove();
  }
  if (d.order) adminMutation('order',{id:d.order,status:d.status},button);
  if (d.request) adminMutation('request',{id:d.request,status:d.status},button);
});

document.addEventListener('submit',async event=>{
  const form=event.target;
  if (form.id==='search') {event.preventDefault();renderProducts();focusCatalog();}
  if (form.id==='consult-form') {
    event.preventDefault();
    const vehicle = form.elements.vehicle.value.trim();
    if (!vehicle) {
      formStatus(form,'Укажите марку и модель автомобиля.',true);
      return;
    }
    const categoryName = form.elements.category.selectedOptions[0].textContent;
    const year = form.elements.year.value.trim();
    const engine = form.elements.engine.value.trim();
    const message = ['Здравствуйте! Нужна помощь с подбором масла.',
      'Автомобиль: '+vehicle, year && 'Год выпуска: '+year, engine && 'Двигатель: '+engine,
      'Что подобрать: '+categoryName].filter(Boolean).join('\n');
    location.assign(whatsappUrl(message));
  }
  if (form.id==='admin-login' || form.id==='admin-credential') {
    event.preventDefault();
    pending(form,true);
    const isLogin=form.id==='admin-login';
    try {
      await api(isLogin?'admin/login':'admin/credential',Object.fromEntries(new FormData(form)));
      await loadAdmin();
      if (!isLogin) notify('Логин и пароль сохранены.');
    } catch(error) {formStatus(form,error.message,true);}
    finally {pending(form,false);}
  }
  if (form.id==='storefront-form') {event.preventDefault();await saveStorefront(form);}
  if (form.id==='listing-form') {event.preventDefault();await saveListing(form);}
});
document.addEventListener('change',async event=>{
  const input=event.target;
  if (input.name!=='photo-file' || input.form?.id!=='listing-form') return;
  const form=input.form;
  const preview=$('listing-preview');
  const file=input.files[0];
  if (!file) return;
  photoDraft=undefined;
  pending(form,true);
  formStatus(form,'Подготавливаем фото…');
  try {
    const url=await preparePhoto(file);
    if (!form.isConnected || input.files[0]!==file) return;
    photoDraft=url;
    preview.src=url;
    preview.hidden=false;
    if (form.elements['remove-photo']) form.elements['remove-photo'].checked=false;
    formStatus(form,'Фото готово к сохранению.');
  } catch(error) {
    if (form.isConnected && input.files[0]===file) {
      input.value='';
      formStatus(form,error.message,true);
      pending(form,false);
    }
  } finally {
    if (form.isConnected && input.files[0]===file) pending(form,false);
  }
});
$('consult-form').addEventListener('input',event=>formStatus(event.currentTarget,''));
window.addEventListener('storage',event=>{
  if (event.key!=='autooil-cart' && event.key!==null) return;
  cart=readCart();
  syncCart(false);
  if ($('dialog').open && $('dialog').dataset.view==='cart') openCart('', 'Корзина обновлена в другой вкладке.');
});
$('basket').addEventListener('click',()=>openCart());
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
async function playHeroIntro() {
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  if (reducedMotion.matches) return;
  const canvas=$('hero-light');
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  const image=new Image();
  image.src='/assets/hero.webp';
  try { await image.decode(); } catch { return; }

  // Coordinates follow the original artwork, so the light stays on the same
  // part of the banner when the background is cropped on a narrow screen.
  const artworkWidth=900;
  const artworkHeight=300;
  const duration=2400;
  const start=performance.now();
  function glow(x,y,r,color,intensity) {
    const gradient=ctx.createRadialGradient(x,y,0,x,y,r);
    gradient.addColorStop(0,`rgba(${color},${intensity})`);
    gradient.addColorStop(1,`rgba(${color},0)`);
    ctx.fillStyle=gradient;
    ctx.fillRect(x-r,y-r,r*2,r*2);
  }
  function drawFrame(now) {
    const progress=(now-start)/duration;
    if (progress>=1 || reducedMotion.matches || document.hidden) {
      canvas.hidden=true;
      return;
    }
    const {width,height}=canvas.parentElement.getBoundingClientRect();
    if (!width || !height) return;
    const ratio=Math.min(devicePixelRatio || 1,1.5);
    const pixelsWide=Math.round(width*ratio);
    const pixelsHigh=Math.round(height*ratio);
    if (canvas.width!==pixelsWide || canvas.height!==pixelsHigh) {
      canvas.width=pixelsWide;
      canvas.height=pixelsHigh;
    }
    const mobile=matchMedia('(max-width: 850px)').matches;
    const scale=Math.max(width/artworkWidth,height/artworkHeight);
    const left=(width-artworkWidth*scale)*(mobile ? .85 : .5);
    const top=(height-artworkHeight*scale)*(mobile ? .5 : .54);
    ctx.setTransform(ratio*scale,0,0,ratio*scale,left*ratio,top*ratio);
    ctx.drawImage(image,0,0,artworkWidth,artworkHeight);
    ctx.globalCompositeOperation='screen';

    const pass=Math.min(1,progress*1.9);
    glow(360+pass*244,111-pass*11,50,'255,223,169',.48*Math.sin(pass*Math.PI));

    const flow=Math.max(0,(progress-.12)/.88);
    const y=98+flow*170;
    const x=762-83*flow+34*flow*flow;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(789,89);
    ctx.bezierCurveTo(783,111,750,126,740,158);
    ctx.bezierCurveTo(727,194,724,222,722,266);
    ctx.lineTo(699,267);
    ctx.bezierCurveTo(702,235,703,188,709,150);
    ctx.bezierCurveTo(717,120,751,100,789,89);
    ctx.clip();
    glow(x,y,36,'255,187,64',.84*Math.sin(flow*Math.PI));
    ctx.restore();
    glow(707,263,22,'255,187,64',.26*Math.pow(flow,3)*Math.sin(flow*Math.PI));

    ctx.globalCompositeOperation='source-over';
    ctx.setTransform(ratio,0,0,ratio,0,0);
    const shade=ctx.createLinearGradient(0,0,width,0);
    shade.addColorStop(0,'#0a0e14f9');
    shade.addColorStop(.27,'#0a0e14bb');
    shade.addColorStop(.62,'#0a0e1420');
    shade.addColorStop(1,'#0a0e1400');
    ctx.fillStyle=shade;
    ctx.fillRect(0,0,width,height);
    canvas.hidden=false;
    requestAnimationFrame(drawFrame);
  }
  requestAnimationFrame(drawFrame);
}

syncCart(false);
if (location.pathname.replace(/\/$/,'')==='/admin') {
  document.title='Управление магазином — AutoOil Premium';
  $('storefront').hidden=true;
  $('admin').hidden=false;
  $('top').hidden=true;
  $('admin').innerHTML='<p class="empty">Проверяем доступ…</p>';
  loadAdmin().catch(error=>{
    if (error.status===401) adminLogin();
    else $('admin').innerHTML=`<p class="empty">${escape(error.message)} <a class="plain" href="/admin">Повторить</a></p>`;
  });
} else {
  playHeroIntro();
  loadCatalog().catch(error=>{
    $('products').innerHTML=`<p class="empty">${escape(error.message)} <button class="plain" id="retry">Повторить</button></p>`;
    $('retry').addEventListener('click',()=>location.reload());
  });
}
