import {publicPushKey,checkedSubscription,sendDevicePush} from './push.mjs';

const site='https://leejuhan-1214.github.io';
const tokenFormat=/^[A-Za-z0-9_-]{43}$/;
const retention=31*86400;

function problem(status,message){throw Object.assign(new Error(message),{status});}
async function readBody(request){
  if(!request.headers.get('content-type')?.startsWith('application/json'))problem(415,'JSON 요청이 필요합니다.');
  const reader=request.body?.getReader();if(!reader)problem(400,'요청이 비어 있습니다.');
  const chunks=[];let length=0;
  for(;;){
    const {value,done}=await reader.read();if(done)break;
    length+=value.length;if(length>4096){await reader.cancel();problem(413,'요청이 너무 큽니다.');}
    chunks.push(value);
  }
  try{return JSON.parse(await new Blob(chunks).text());}catch{problem(400,'요청 형식을 확인해 주세요.');}
}
async function deviceId(request){
  const token=request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if(!token)problem(401,'알림 기기를 인증해 주세요.');
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
async function register(db,device,data,now){
  if(data?.channel===null){
    await db.batch([db.prepare('DELETE FROM push_routes WHERE device=?').bind(device)]);
    return;
  }
  if(!tokenFormat.test(data?.channel))problem(400,'알림 채널을 확인해 주세요.');
  const body=JSON.stringify(await checkedSubscription(data.subscription));
  const result=await db.batch([
    db.prepare('DELETE FROM push_routes WHERE updated_at<?').bind(now-retention),
    db.prepare(`INSERT INTO push_routes(device,channel,body,updated_at,last_move) SELECT ?,?,?,?,0
      WHERE (SELECT count(*) FROM push_routes WHERE channel=? AND device<>?) < 8
      ON CONFLICT(device) DO UPDATE SET last_move=CASE WHEN channel=excluded.channel THEN last_move ELSE 0 END,
      channel=excluded.channel,body=excluded.body,updated_at=excluded.updated_at`).bind(device,data.channel,body,now,data.channel,device)
  ]);
  if(!result[1].meta.changes)problem(409,'이 대국의 알림 기기 수를 초과했습니다.');
}
async function deliver(db,channel,move,now){
  // Only an opaque per-seat channel reaches this service. The receiving device
  // checks the authoritative room with its own local game session before showing a notification.
  const routes=await db.prepare(`UPDATE push_routes SET last_move=?
    WHERE channel=? AND last_move<? AND updated_at>=? RETURNING device,body`).bind(move,channel,move,now-retention).all();
  await Promise.all(routes.results.map(async row=>{
    let status;
    const sub=JSON.parse(row.body);
    const provider=new URL(sub.endpoint).hostname;
    try{
      status=await sendDevicePush(db,sub,{channel,move},channel.slice(0,32));
    }catch(error){
      // Never include subscription URLs, device credentials or the encrypted payload.
      const detail=String(error.message).replace(/https?:\/\/\S+/g,'[url]').slice(0,150);
      console.error('Push delivery exception',provider,error.name,detail);
      status=503;
    }
    if(status===404||status===410){
      await db.batch([db.prepare('DELETE FROM push_routes WHERE device=? AND channel=? AND body=?').bind(row.device,channel,row.body)]);
    }else if(status<200||status>=300){
      console.error('Push provider delivery failed',provider,status);
      await db.batch([db.prepare('UPDATE push_routes SET last_move=0 WHERE device=? AND channel=? AND last_move=?').bind(row.device,channel,move)]);
      return false;
    }
    return true;
  })).then(outcomes=>{if(outcomes.includes(false))problem(503,'푸시 서비스에 다시 연결해 주세요.');});
}
export default {async fetch(request,env){
  const origin=request.headers.get('Origin');
  const headers={'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8','Vary':'Origin'};
  const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers});
  if(origin&&origin!==site&&!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))return json({error:'origin'},403);
  if(origin)headers['Access-Control-Allow-Origin']=origin;
  headers['Access-Control-Allow-Methods']='GET, POST, OPTIONS';headers['Access-Control-Allow-Headers']='Authorization, Content-Type';
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  const path=new URL(request.url).pathname,now=Math.floor(Date.now()/1000),db=env.DB;
  try{
    if(request.method==='GET'){
      if(path==='/health'||path==='/')return json({service:'sudam-turn-notify',ok:true});
      if(path==='/api/key')return json({publicKey:await publicPushKey(db)});
    }
    if(request.method==='POST'&&path==='/api/device'){
      const id=await deviceId(request);await register(db,id,await readBody(request),now);return json({ok:true});
    }
    if(request.method==='POST'&&path==='/api/turn'){
      const data=await readBody(request);
      if(!tokenFormat.test(data?.channel)||!Number.isSafeInteger(data.move)||data.move<1||data.move>1000000)problem(400,'착수 정보를 확인해 주세요.');
      await deliver(db,data.channel,data.move,now);return json({ok:true});
    }
    return json({error:'not_found'},404);
  }catch(e){return json({error:e.status?e.message:'알림 서버에 연결하지 못했습니다.'},e.status||500);}
}};
