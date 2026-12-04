const utf8 = new TextEncoder();
const curve = { name: 'ECDH', namedCurve: 'P-256' };
const signing = { name: 'ECDSA', namedCurve: 'P-256' };
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
};
function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
}
function decode(s) {
  return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
}
function invalid() {
  throw Object.assign(new Error('이 기기의 푸시 구독 정보를 확인해 주세요.'), {code:'invalid_subscription',status:400});
}
function endpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) invalid();
  let u;
  try { u = new URL(value); } catch { invalid(); }
  // Restrict outbound requests to browser-operated Web Push services.
  const host = u.hostname;
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash ||
      !(host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
        host === 'web.push.apple.com' || host.endsWith('.push.apple.com') ||
        host.endsWith('.notify.windows.com')) || u.pathname === '/') invalid();
  return u.href;
}

// Kept in server-only D1 rows, outside rooms, events and account snapshots.
// INSERT OR IGNORE makes first use safe across workers without rotating subscriptions.
async function identity(db) {
  const read = () => db.prepare("SELECT body FROM baduk_entities WHERE kind='push-identity' AND entity_id='v1' AND part=0").first();
  let row = await read();
  if (!row) {
    const pair = await crypto.subtle.generateKey(signing, true, ['sign','verify']);
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const publicKey = encode(await crypto.subtle.exportKey('raw', pair.publicKey));
    await db.batch([db.prepare("INSERT OR IGNORE INTO baduk_entities(kind,entity_id,part,body) VALUES('push-identity','v1',0,?)")
      .bind(JSON.stringify({privateJwk,publicKey}))]);
    row = await read();
  }
  return JSON.parse(row.body);
}
export async function publicPushKey(db) { return (await identity(db)).publicKey; }

export async function checkedSubscription(sub) {
  const url = endpoint(sub?.endpoint);
  if (!/^[A-Za-z0-9_-]{87}$/.test(sub.keys?.p256dh ?? '') ||
      !/^[A-Za-z0-9_-]{22}$/.test(sub.keys?.auth ?? '')) invalid();
  try { await crypto.subtle.importKey('raw',decode(sub.keys.p256dh),curve,false,[]); } catch { invalid(); }
  return {endpoint:url,keys:{p256dh:sub.keys.p256dh,auth:sub.keys.auth}};
}

export async function changeSubscription(db, id, message) {
  const sub = message?.subscription;
  const url = endpoint(sub?.endpoint);
  const digest = encode(await crypto.subtle.digest('SHA-256', utf8.encode(url)));
  const kind = 'push-device:' + id;
  if (message.enabled === false) {
    await db.batch([db.prepare('DELETE FROM baduk_entities WHERE kind=? AND entity_id=?').bind(kind,digest)]);
    return;
  }
  if (message.enabled !== true) invalid();
  const body = JSON.stringify(await checkedSubscription(sub));
  const [written] = await db.batch([db.prepare(`INSERT INTO baduk_entities(kind,entity_id,part,body)
    SELECT ?,?,0,? WHERE EXISTS(SELECT 1 FROM baduk_entities WHERE kind=? AND entity_id=?)
      OR (SELECT count(*) FROM baduk_entities WHERE kind=?)<8
    ON CONFLICT(kind,entity_id,part) DO UPDATE SET body=excluded.body`).bind(kind,digest,body,kind,digest,kind)]);
  if (!written.meta.changes) throw Object.assign(new Error('등록된 기기가 많습니다. 다른 기기에서 알림을 먼저 꺼 주세요.'),{code:'device_limit',status:409});
}
async function hkdf(raw, salt, info, length) {
  const k = await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},k,length*8));
}
async function encrypt(sub, payload) {
  const peer = decode(sub.keys.p256dh);
  const recipient = await crypto.subtle.importKey('raw',peer,curve,false,[]);
  const pair = await crypto.subtle.generateKey(curve,true,['deriveBits']);
  const sender = new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
  const secret = await crypto.subtle.deriveBits({name:'ECDH',public:recipient},pair.privateKey,256);
  const ikm = await hkdf(secret,decode(sub.keys.auth),concat(utf8.encode('WebPush: info\0'),peer,sender),32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw',await hkdf(ikm,salt,utf8.encode('Content-Encoding: aes128gcm\0'),16),'AES-GCM',false,['encrypt']);
  const iv = await hkdf(ikm,salt,utf8.encode('Content-Encoding: nonce\0'),12);
  const cipher = await crypto.subtle.encrypt({name:'AES-GCM',iv},key,concat(utf8.encode(JSON.stringify(payload)),new Uint8Array([2])));
  return concat(salt,new Uint8Array([0,0,16,0,65]),sender,new Uint8Array(cipher));
}
async function authorization(keys, url) {
  const header = encode(utf8.encode('{"typ":"JWT","alg":"ES256"}'));
  const claims = encode(utf8.encode(JSON.stringify({aud:new URL(url).origin,exp:Math.floor(Date.now()/1000)+3600,
    sub:'https://github.com/leejuhan-1214/baduk-online'})));
  const key = await crypto.subtle.importKey('jwk',keys.privateJwk,signing,false,['sign']);
  const signature = await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,utf8.encode(header+'.'+claims));
  return 'vapid t='+header+'.'+claims+'.'+encode(signature)+', k='+keys.publicKey;
}

export async function sendDevicePush(db, sub, payload, topic) {
  const keys = await identity(db);
  const headers = {Authorization:await authorization(keys,sub.endpoint), TTL:'1800', Urgency:'high',
    'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',Topic:topic};
  const body = await encrypt(sub,payload);
  for(let attempt=0;;attempt++){
    try {
      const res=await fetch(sub.endpoint,{method:'POST',headers,body,redirect:'manual',signal:AbortSignal.timeout(5000)});
      if(res.status<500 || attempt)return res.status;
    } catch(e) { if(attempt)throw e; }
  }
}

export async function notifyMove(db, command, result, actor) {
  if (command.op !== 'action' || command.action?.type !== 'play') return;
  const peer = result.updates.find(update => update.accountId !== actor);
  const room = peer?.message.room;
  if (room?.mode !== 'friend' || room.game?.lastMove?.type !== 'play' || room.game.turn !== room.you) return;
  const kind = 'push-device:'+peer.accountId;
  const devices = await db.prepare('SELECT entity_id,body FROM baduk_entities WHERE kind=?').bind(kind).all();
  if (!devices.results.length) return;
  const payload = {matchId:room.matchId,move:room.game.moveNumber};
  await Promise.all(devices.results.map(async device => {
    const sub = JSON.parse(device.body);
    try {
      const status=await sendDevicePush(db,sub,payload,room.matchId.replaceAll('-','').slice(0,32));
      if(status===404||status===410){
        await db.batch([db.prepare('DELETE FROM baduk_entities WHERE kind=? AND entity_id=? AND body=?').bind(kind,device.entity_id,device.body)]);
      }
    } catch { /* A delivery failure cannot interrupt the move. */ }
  }));
}
