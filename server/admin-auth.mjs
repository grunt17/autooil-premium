const encoder = new TextEncoder();
const sessionSeconds = 8 * 60 * 60;
const cookieName = 'autooil_admin';
const bind = (db,sql,...values) => db.prepare(sql).bind(...values);
const hex = data => Array.from(new Uint8Array(data),byte=>byte.toString(16).padStart(2,'0')).join('');
const randomHex = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const hash = async value => hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
const response = (body,status=200,headers={}) => Response.json(body,{status,headers:{'Cache-Control':'no-store',...headers}});
const failure = (error,status=400,headers) => response({error},status,headers);

function equal(left,right) {
  if (left.length!==right.length) return false;
  let difference=0;
  for (let i=0;i<left.length;i++) difference|=left.charCodeAt(i)^right.charCodeAt(i);
  return difference===0;
}

function tokenFrom(request) {
  const cookie=request.headers.get('Cookie') || '';
  return /(?:^|;\s*)autooil_admin=([a-f0-9]{64})(?:;|$)/.exec(cookie)?.[1];
}

function cookie(token,age) {
  return `${cookieName}=${token}; Max-Age=${age}; Path=/api/admin; Secure; HttpOnly; SameSite=Strict`;
}

async function passwordHash(password,salt,serverKey) {
  const pepper=await crypto.subtle.importKey('raw',encoder.encode(serverKey),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const secret=await crypto.subtle.sign('HMAC',pepper,encoder.encode(password));
  const key=await crypto.subtle.importKey('raw',secret,'PBKDF2',false,['deriveBits']);
  // Workers cap each PBKDF2 operation at 100,000 iterations.
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt),iterations:100000},key,256);
  return hex(bits);
}

export async function adminAccess(request,env) {
  const owner=env.STORE_OWNER_EMAIL?.trim().toLowerCase();
  const visitor=request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  if (owner && owner===visitor && request.headers.get('oai-authenticated-user-id')) return 'owner';

  const token=tokenFrom(request);
  if (token && await bind(env.DB,`SELECT 1 FROM admin_session s JOIN admin_credential c
      ON c.id=1 AND s.credential_version=c.version WHERE s.token_hash=? AND s.expires_at>?`,await hash(token),Date.now()).first()) return 'password';

  if (request.headers.has('Origin') || request.headers.has('Referer') ||
      request.headers.has('Sec-Fetch-Site') || request.headers.has('Cookie')) return null;
  const bearer=request.headers.get('Authorization') || '';
  if (env.STORE_ADMIN_KEY && bearer.startsWith('Bearer ') && bearer.length<=512 &&
      equal(await hash(env.STORE_ADMIN_KEY),await hash(bearer.slice(7)))) return 'service';
  return null;
}

function chargeSlot(db,slot,window,maxHits) {
  return bind(db,`INSERT INTO admin_login_attempt (slot,window,hits) VALUES (?,?,1)
    ON CONFLICT(slot) DO UPDATE SET
      hits=CASE WHEN admin_login_attempt.window=excluded.window THEN admin_login_attempt.hits+1 ELSE 1 END,
      window=excluded.window
    WHERE admin_login_attempt.window<>excluded.window OR admin_login_attempt.hits<?
    RETURNING hits`,slot,window,maxHits).first();
}

async function chargeAttempt(request,db) {
  const ip=request.headers.get('CF-Connecting-IP') || 'unknown';
  const slot=parseInt((await hash(ip)).slice(0,3),16);
  const window=Math.floor(Date.now()/300000);
  return await chargeSlot(db,slot,window,10) && await chargeSlot(db,-1,window,120);
}

export async function loginAdmin(request,env,data) {
  if (!env.STORE_ADMIN_KEY) return failure('Вход по паролю недоступен.',503);
  const {username,password}=data;
  if (typeof username!=='string' || username.length>64 || typeof password!=='string' || password.length>128) {
    return failure('Неверный логин или пароль.',401);
  }
  const db=env.DB;
  if (!(await chargeAttempt(request,db))) return failure('Слишком много попыток. Попробуйте через несколько минут.',429,{'Retry-After':'300'});
  const credential=await db.prepare('SELECT * FROM admin_credential WHERE id=1').first();
  const expected=credential?.password_hash || '0'.repeat(64);
  const computed=await passwordHash(password,credential?.salt || '0'.repeat(32),env.STORE_ADMIN_KEY);
  if (!equal(expected,computed) || !credential || credential.username!==username.trim().toLowerCase()) {
    return failure('Неверный логин или пароль.',401);
  }

  const token=randomHex(32);
  const previous=tokenFrom(request);
  const now=Date.now();
  const statements=[
    bind(db,'DELETE FROM admin_session WHERE expires_at<=?',now),
    bind(db,`INSERT INTO admin_session (token_hash,credential_version,expires_at)
      SELECT ?,version,? FROM admin_credential WHERE id=1 AND version=?`,await hash(token),now+sessionSeconds*1000,credential.version),
  ];
  if (previous) statements.push(bind(db,'DELETE FROM admin_session WHERE token_hash=?',await hash(previous)));
  const result=await db.batch(statements);
  if (!result[1].meta.changes) return failure('Пароль изменился. Войдите заново.',401);
  return response({ok:true},200,{'Set-Cookie':cookie(token,sessionSeconds)});
}

export async function logoutAdmin(request,env) {
  const token=tokenFrom(request);
  if (token) await bind(env.DB,'DELETE FROM admin_session WHERE token_hash=?',await hash(token)).run();
  return response({ok:true},200,{'Set-Cookie':cookie('',0)});
}

export async function saveAdminCredential(env,data) {
  if (!env.STORE_ADMIN_KEY) return failure('Вход по паролю недоступен.',503);
  const username=typeof data.username==='string'?data.username.trim().toLowerCase():'';
  const password=data.password;
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) return failure('Введите логин от 3 до 32 символов. Используйте латинские буквы, цифры, точку, дефис или подчёркивание.');
  if (typeof password!=='string' || password.length<12 || password.length>128 || !password.trim()) return failure('Введите пароль от 12 до 128 символов.');
  const db=env.DB;
  const salt=randomHex(16);
  const passwordDigest=await passwordHash(password,salt,env.STORE_ADMIN_KEY);
  await db.batch([
    bind(db,`INSERT INTO admin_credential (id,username,salt,password_hash,version) VALUES (1,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET username=excluded.username,salt=excluded.salt,password_hash=excluded.password_hash,version=excluded.version`,
      username,salt,passwordDigest,randomHex(16)),
    db.prepare('DELETE FROM admin_session'),
    db.prepare('DELETE FROM admin_login_attempt'),
  ]);
  return response({ok:true});
}
