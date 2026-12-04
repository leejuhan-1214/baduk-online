const scope=self.registration.scope;
const icon=new URL('icon-192.png',scope).href;
const prefKey=new URL('turn-notification-preference',scope).href;
let queue=Promise.resolve();
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
async function verifiedTurn(hint){
  const store=await caches.open('sudam-turn-context-v1');
  const entry=await store.match(new URL('turn-verification',scope).href);
  if(!entry)return null;
  const saved=await entry.json();
  if(hint.channel!==saved.channel||!saved.token)return null;
  const host=new URL(scope).hostname;
  const gameOrigin=['localhost','127.0.0.1','[::1]'].includes(host)?new URL(scope).origin:'https://baduk-online-relay.corallily16.chatgpt.site';
  // The game token is used only with the original game server, on this device.
  for(let attempt=0;attempt<2;attempt++){
    try{
      const res=await fetch(gameOrigin+'/api/hello',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type:'hello',token:saved.token}),credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)});
      if(res.status>=500)throw new Error('temporary');
      if(!res.ok)return null;
      const {room}=await res.json(),g=room?.game;
      if(room?.mode!=='friend'||room.matchId!==saved.matchId||room.you!==saved.seat||
         g?.phase!=='playing'||g.turn!==saved.seat||g.lastMove?.type!=='play'||
         g.lastMove.color===saved.seat||g.moveNumber!==hint.move)return null;
      return {matchId:saved.matchId,move:g.moveNumber};
    }catch{if(!attempt)await new Promise(done=>setTimeout(done,450));}
  }
  return null;
}
function display(event,message){
  if(!message||!Number.isSafeInteger(message.move)||message.move<1)return;
  queue=queue.catch(()=>{}).then(async()=>{
    const store=await caches.open('baduk-turn-alerts-v1');
    if((await (await store.match(prefKey))?.text())==='off')return;
    const payload=message.channel?await verifiedTurn(message):message;
    if(!payload||!/^[-a-zA-Z0-9]{8,64}$/.test(payload.matchId))return;
    const key=new URL('turn-notification/'+payload.matchId,scope).href;
    const seen=await store.match(key);
    if(seen&&Number(await seen.text())>=payload.move)return;
    await self.registration.showNotification('수담기원 · 내 차례입니다',{
      body:'상대가 '+payload.move+'수째 돌을 놓았습니다. 눌러서 대국을 이어가세요.',
      icon,tag:'baduk-'+payload.matchId,renotify:true,lang:'ko'
    });
    await store.put(key,new Response(String(payload.move)));
    const entries=await store.keys();
    if(entries.length>41)await store.delete(entries.find(entry=>entry.url!==prefKey));
  });
  event.waitUntil(queue);
}
self.addEventListener('push',event=>display(event,event.data?.json()));
self.addEventListener('message',event=>{
  if(!event.source?.url?.startsWith(scope))return;
  if(event.data?.type==='turn')display(event,event.data);
  if(event.data?.type==='preference'){
    queue=queue.catch(()=>{}).then(async()=>{
      const store=await caches.open('baduk-turn-alerts-v1');
      await store.put(prefKey,new Response(event.data.enabled?'on':'off'));
      if(!event.data.enabled)for(const notification of await self.registration.getNotifications())notification.close();
    });
    event.waitUntil(queue);
  }
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    for(const page of await self.clients.matchAll({type:'window',includeUncontrolled:true})){
      const url=new URL(page.url);
      if(url.origin===new URL(scope).origin && (url.pathname===new URL(scope).pathname||url.pathname===new URL('index.html',scope).pathname)){
        return page.focus();
      }
    }
    return self.clients.openWindow(scope);
  })());
});
