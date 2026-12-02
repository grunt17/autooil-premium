import {challengeProof} from './client-auth.mjs';

const recipient = 'ronnikarl5@gmail.com';
const bind = (db, sql, ...args) => db.prepare(sql).bind(...args);
const moscow = new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Moscow'});
const maxAttempts = 6;

export function mailConfigured(env) {
  if (env.LOCAL_DEMO===true && typeof env.DEV_MAIL==='function') return true;
  try {
    const url = new URL(env.ORDER_MAIL_API_URL);
    const origin = new URL(env.STORE_ORIGIN);
    return url.protocol==='https:' && origin.protocol==='https:' && !url.username && !url.password &&
      Boolean(env.ORDER_MAIL_API_KEY?.trim() && env.ORDER_MAIL_FROM?.trim());
  } catch { return false; }
}

export const clientReceipts = env => env.STORE_CLIENT_RECEIPTS==='1' && mailConfigured(env);

export function enqueue(db,kind,record,now=Date.now()) {
  return bind(db,'INSERT INTO mail_outbox (id,kind,record_id,created_at,next_at) VALUES (?,?,?,?,?)',
    `${kind}/${record}`,kind,record,now,now);
}

async function message(env,job) {
  const {kind,record_id: id} = job;
  const brand = 'Автоил Премиум';
  const origin = new URL(env.STORE_ORIGIN).origin;
  if (kind==='verify' || kind==='reset') {
    const token = await bind(env.DB,`SELECT t.expires_at,t.consumed_at,c.email,c.verified_at FROM customer_tokens t
      JOIN customers c ON c.id=t.customer_id WHERE t.id=? AND t.kind=?`,id,kind).first();
    if (!token || token.consumed_at || token.expires_at<=Date.now() || (kind==='verify' && token.verified_at)) return null;
    const instruction = kind==='verify' ? 'Подтверждение электронной почты' : 'Восстановление пароля';
    const url = `${origin}/account#${kind}=${id}.${await challengeProof(env,id)}`;
    return {to:[token.email],subject:`${brand} · ${instruction}`,text:`${instruction}\n${url}\n\nЕсли вы не запрашивали письмо, проигнорируйте его.`};
  }
  const isRequest = kind==='request';
  const tab = isRequest ? 'requests' : 'orders';
  const number = id.toUpperCase();
  const label = isRequest ? 'Заявка на подбор масла' : 'Заказ';
  const subject = `${brand} · ${label} №${number}`;
  if (kind==='receipt') {
    if (!clientReceipts(env)) return null;
    const customer = await bind(env.DB,'SELECT c.email FROM orders o JOIN customers c ON c.id=o.account WHERE o.id=?',id).first();
    if (!customer) return null;
    return {to:[customer.email],subject,text:`Получили ваш заказ №${number}. Состав, сумма и статус доступны в личном кабинете.\n${origin}/account#order=${id}`};
  }
  return {to:[recipient],subject,text:`${label} №${number}\nВремя поступления: ${moscow.format(job.created_at)} (Москва)\n${origin}/admin?tab=${tab}&record=${id}`};
}

async function deliver(env,job,payload) {
  if (env.LOCAL_DEMO===true && env.DEV_MAIL) return env.DEV_MAIL(payload,job.id);
  const response = await fetch(env.ORDER_MAIL_API_URL,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Bearer '+env.ORDER_MAIL_API_KEY.trim(),'Content-Type':'application/json','Idempotency-Key':'autooil/'+job.id},
    body:JSON.stringify({from:env.ORDER_MAIL_FROM.trim(),...payload}),
  });
  if (!response.ok) {
    const failure = new Error('HTTP '+response.status);
    failure.permanent = response.status<500 && ![408,425,429].includes(response.status);
    throw failure;
  }
  const data = await response.json();
  if (typeof data?.id !== 'string' || !data.id || data.id.length>200) throw new Error('Invalid delivery response');
  return data.id;
}

export async function processMail(env,{now=Date.now(),limit=10}={}) {
  const db = env.DB;
  if (!mailConfigured(env)) {
    await db.prepare("UPDATE mail_outbox SET last_error='configuration' WHERE state='pending'").run();
    return;
  }
  const {results} = await bind(db,`SELECT id FROM mail_outbox WHERE state='pending' AND next_at<=? AND lease_until<=?
    ORDER BY next_at,created_at LIMIT ?`,now,now,limit).all();
  for (const {id} of results) {
    const lease = crypto.randomUUID();
    const job = await bind(db,`UPDATE mail_outbox SET lease_id=?,lease_until=? WHERE id=? AND state='pending' AND next_at<=? AND lease_until<=?
      RETURNING *`,lease,now+120_000,id,now,now).first();
    if (!job) continue;
    try {
      const payload = await message(env,job);
      if (!payload) {
        await bind(db,"UPDATE mail_outbox SET state='error',last_error='expired_or_disabled',lease_until=0,lease_id=NULL WHERE id=? AND lease_id=?",id,lease).run();
        continue;
      }
      const providerId = await deliver(env,job,payload);
      await bind(db,`UPDATE mail_outbox SET state='sent',attempts=attempts+1,provider_id=?,last_error=NULL,lease_until=0,lease_id=NULL
        WHERE id=? AND lease_id=?`,providerId,id,lease).run();
    } catch (cause) {
      const attempts = job.attempts+1;
      const terminal = cause.permanent || attempts>=maxAttempts;
      const diagnostic = /^HTTP [0-9]{3}$/.test(cause.message) ? cause.message : 'temporary';
      await bind(db,`UPDATE mail_outbox SET state=?,attempts=?,last_error=?,next_at=?,lease_until=0,lease_id=NULL WHERE id=? AND lease_id=?`,
        terminal?'error':'pending',attempts,diagnostic,now+60_000*2**(attempts-1),id,lease).run();
    }
  }
}
