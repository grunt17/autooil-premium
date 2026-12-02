import {enqueue, mailConfigured} from './mail.mjs';

const encoder = new TextEncoder();
const DAY = 86_400_000;
const HOUR = 3_600_000;
const cookieName = '__Host-autooil_customer';
const hex = data => Array.from(new Uint8Array(data), byte => byte.toString(16).padStart(2, '0')).join('');
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const sha = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const bind = (db, sql, ...args) => db.prepare(sql).bind(...args);
const reply = (data, status=200, headers={}) => Response.json(data, {status, headers:{'Cache-Control':'no-store', ...headers}});
const error = (message, status=400) => reply({error:message}, status);
const validPassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 128 && value.trim();
const accepted = 'Если адрес подходит для этой операции, на него будет отправлено письмо.';

export function commerceEnabled(env) {
  return env.LOCAL_DEMO === true || (env.RUSSIAN_BACKEND === true && env.STORE_COMMERCE_APPROVED === '1' &&
    typeof env.CUSTOMER_SECRET === 'string' && env.CUSTOMER_SECRET.length >= 32 && mailConfigured(env));
}

async function mac(secret, input) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(input)));
}

export const challengeProof = (env, id) => mac(env.CUSTOMER_SECRET, 'challenge/' + id);

function equal(left, right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let i=0; i<left.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const params = {name:'PBKDF2', hash:'SHA-256', iterations:600_000, salt:encoder.encode(salt)};
  return hex(await crypto.subtle.deriveBits(params, key, 256));
}

function cookie(value, seconds) {
  return `${cookieName}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
}

async function sessionHash(request) {
  const value = /(?:^|;\s*)__Host-autooil_customer=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '')?.[1];
  return value ? sha(value) : null;
}

export async function customerSession(request, env) {
  const tokenHash = await sessionHash(request);
  if (!tokenHash) return null;
  return bind(env.DB, `SELECT c.id,c.email,c.created_at FROM customer_sessions s
    JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=? AND s.expires_at>? AND c.verified_at IS NOT NULL`,
    tokenHash, Date.now()).first();
}

async function charge(env, request, scope, email) {
  const window = Math.floor(Date.now()/900_000);
  const address = request.headers.get('CF-Connecting-IP') || 'local';
  const buckets = [['ip', address, 20], ['global', 'all', 300]];
  if (email) buckets.push(['email', email, scope === 'login' ? 8 : 3]);
  for (const [type,value,limit] of buckets) {
    const bucket = await mac(env.CUSTOMER_SECRET, `rate/${type}/${value}`);
    const slot = await bind(env.DB, `INSERT INTO customer_rate (scope,bucket,window,hits) VALUES (?,?,?,1)
      ON CONFLICT(scope,bucket) DO UPDATE SET hits=CASE WHEN window=excluded.window THEN hits+1 ELSE 1 END,window=excluded.window
      WHERE window<>excluded.window OR hits<? RETURNING hits`,scope,bucket,window,limit).first();
    if (!slot) return false;
  }
  return true;
}

async function challenge(env, customer, kind, statements=[]) {
  const now = Date.now();
  const id = random(24);
  statements.push(bind(env.DB, 'INSERT INTO customer_tokens (id,customer_id,kind,expires_at) VALUES (?,?,?,?)',
    id,customer.id,kind,now+(kind==='verify' ? DAY : HOUR)));
  statements.push(enqueue(env.DB,kind,id,now));
  await env.DB.batch(statements);
}

async function consume(env, kind, data) {
  const invalid = () => error('Ссылка недействительна или срок её действия истёк.');
  if (typeof data.token !== 'string' || !/^[a-f0-9]{48}\.[a-f0-9]{64}$/.test(data.token)) return invalid();
  const [id, proof] = data.token.split('.');
  if (!equal(await challengeProof(env,id),proof)) return invalid();
  if (!validPassword(data.password)) return error('Пароль должен содержать от 12 до 128 символов.');
  const db = env.DB;
  const token = await bind(db,`SELECT t.customer_id,c.salt,c.password_hash FROM customer_tokens t JOIN customers c ON c.id=t.customer_id
    WHERE t.id=? AND t.kind=? AND t.consumed_at IS NULL AND t.expires_at>?`,
    id,kind,Date.now()).first();
  if (!token) return invalid();
  if (kind==='verify' && !equal(await passwordHash(data.password,token.salt),token.password_hash)) {
    return error('Введите пароль, который вы указали при регистрации.');
  }
  const salt = kind==='reset' ? random(16) : null;
  const digest = salt ? await passwordHash(data.password,salt) : null;
  const now = Date.now();
  const claim = random(16);
  const guard = 'EXISTS (SELECT 1 FROM customer_tokens WHERE id=? AND consumption_id=?)';
  const statements = [bind(db,`UPDATE customer_tokens SET consumed_at=?,consumption_id=?
    WHERE id=? AND consumed_at IS NULL AND expires_at>? AND EXISTS (SELECT 1 FROM customers WHERE id=customer_id
      AND password_hash=? ${kind==='verify' ? 'AND verified_at IS NULL' : ''})`,now,claim,id,now,token.password_hash)];
  if (kind==='verify') {
    statements.push(bind(db,`UPDATE customers SET verified_at=? WHERE id=? AND ${guard}`,now,token.customer_id,id,claim));
  } else {
    statements.push(bind(db,`UPDATE customers SET salt=?,password_hash=?,verified_at=COALESCE(verified_at,?) WHERE id=? AND ${guard}`,salt,digest,now,token.customer_id,id,claim));
    statements.push(bind(db,`DELETE FROM customer_sessions WHERE customer_id=? AND ${guard}`,token.customer_id,id,claim));
  }
  statements.push(bind(db,`UPDATE customer_tokens SET consumed_at=? WHERE customer_id=? AND kind=? AND consumed_at IS NULL AND ${guard}`,
    now,token.customer_id,kind,id,claim));
  const results = await db.batch(statements);
  return results[0].meta.changes ? reply({ok:true}) : invalid();
}

export async function customerAuth(request,env,action,data) {
  if (request.method==='GET' && action==='session') {
    return reply({customer:commerceEnabled(env) ? await customerSession(request,env) : null,enabled:commerceEnabled(env)});
  }
  if (!commerceEnabled(env)) return error('Регистрация и вход пока недоступны.',403);
  if (request.method!=='POST') return error('Страница не найдена.',404);
  const db = env.DB;
  if (action==='logout') {
    const tokenHash = await sessionHash(request);
    if (tokenHash) await bind(db,'DELETE FROM customer_sessions WHERE token_hash=?',tokenHash).run();
    return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
  }
  if (['verify','reset'].includes(action)) {
    if (!await charge(env,request,action)) return error('Слишком много попыток. Попробуйте через 15 минут.',429);
    return consume(env,action,data);
  }
  const email = typeof data.email==='string' ? data.email.trim().toLowerCase() : '';
  if (!['register','login','recover','resend'].includes(action)) return error('Страница не найдена.',404);
  if (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error('Проверьте адрес электронной почты.');
  if (!await charge(env,request,action,email)) return error('Слишком много попыток. Попробуйте через 15 минут.',429);
  const customer = await bind(db,'SELECT * FROM customers WHERE email=?',email).first();
  if (action==='recover' || action==='resend') {
    if (customer && (action==='recover' || !customer.verified_at)) await challenge(env,customer,action==='recover'?'reset':'verify');
    return reply({message:accepted});
  }
  if (!validPassword(data.password)) return error('Пароль должен содержать от 12 до 128 символов.');
  if (action==='register') {
    if (!customer) {
      const id = crypto.randomUUID();
      const salt = random(16);
      const digest = await passwordHash(data.password,salt);
      // The token insert requires the new id to exist. A concurrent duplicate rolls back this batch.
      try {
        await challenge(env,{id},'verify',[
          bind(db,'INSERT INTO customers (id,email,salt,password_hash,created_at) VALUES (?,?,?,?,?)',id,email,salt,digest,Date.now()),
        ]);
      } catch (cause) {
        if (!await bind(db,'SELECT id FROM customers WHERE email=?',email).first()) throw cause;
      }
    }
    return reply({message:accepted},202);
  }
  const digest = await passwordHash(data.password,customer?.salt || '0'.repeat(32));
  if (!equal(digest,customer?.password_hash || '0'.repeat(64)) || !customer) return error('Неверный email или пароль.',401);
  if (!customer.verified_at) return error('Подтвердите email. При необходимости запросите новое письмо.',403);
  const value = random(32);
  const previous = await sessionHash(request);
  const statements = [bind(db,`INSERT INTO customer_sessions (token_hash,customer_id,expires_at)
    SELECT ?,id,? FROM customers WHERE id=? AND password_hash=?`,await sha(value),Date.now()+7*DAY,customer.id,digest)];
  if (previous) statements.push(bind(db,'DELETE FROM customer_sessions WHERE token_hash=?',previous));
  const result = await db.batch(statements);
  if (!result[0].meta.changes) return error('Пароль изменился. Войдите заново.',401);
  return reply({ok:true},200,{'Set-Cookie':cookie(value,7*86400)});
}
