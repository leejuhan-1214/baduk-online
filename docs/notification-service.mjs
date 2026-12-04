import { NOTIFY_URL } from './notification-config.mjs';

const deviceKey='sudam-go.notify-device.v1';
const contextKey=new URL('turn-verification',import.meta.url).href;
const empty=()=>{};
function base64(bytes){return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
function installation(){
  let device=localStorage.getItem(deviceKey);
  if(!device){device=base64(crypto.getRandomValues(new Uint8Array(32)));localStorage.setItem(deviceKey,device);}
  return device;
}
async function channelFor(match,seat){
  const bytes=new TextEncoder().encode('sudam-turn-v1/'+match+'/'+seat);
  return base64(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
}
async function request(path,data,device=false){
  const headers=data?{'Content-Type':'application/json'}:{};
  if(device)headers.Authorization='Bearer '+installation();
  const response=await fetch(NOTIFY_URL+path,{method:data?'POST':'GET',headers,
    body:data?JSON.stringify(data):undefined,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
    keepalive:Boolean(data),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error('착수 알림 서버에 연결하지 못했습니다. 다시 시도해 주세요.');
  return response.json();
}
export const getNotificationKey=()=>request('/api/key');

// Each device proves the move using its original game session on its own
// origin. Only the per-seat channel and installation-specific key go to the relay.
export function createTurnRouting(getSession){
  let room=null,subscription=null,activeBinding,work=Promise.resolve(),latestSignal='',inFlight='';
  function serial(fn){work=work.catch(empty).then(fn);return work;}
  async function setRoute(){
    if(!subscription)return;
    const current=room?.mode==='friend' && room.game?.phase==='playing'?room:null;
    const binding=current?current.matchId+'/'+current.you:'';
    if(activeBinding===binding)return;
    const local=await caches.open('sudam-turn-context-v1');
    if(!current){
      await local.delete(contextKey);
      await request('/api/device',{channel:null},true);
    }else{
      const channel=await channelFor(current.matchId,current.you),token=getSession();
      if(!token)throw new Error('온라인 대국 계정으로 다시 접속해 주세요.');
      await local.put(contextKey,new Response(JSON.stringify({matchId:current.matchId,seat:current.you,token,channel})));
      await request('/api/device',{channel,subscription},true);
    }
    activeBinding=binding;
  }
  async function signal(next){
    const key=next.matchId+'/'+next.game.moveNumber;
    if(latestSignal===key||inFlight===key)return;
    inFlight=key;
    try{
      const data={channel:await channelFor(next.matchId,3-next.you),move:next.game.moveNumber};
      for(let attempt=0;;attempt++){
        try{await request('/api/turn',data);latestSignal=key;break;}
        catch(e){
          if(attempt>=2||room?.matchId!==next.matchId||room.game?.moveNumber!==data.move)throw e;
          await new Promise(done=>setTimeout(done,500*(2**attempt)));
        }
      }
    }finally{if(inFlight===key)inFlight='';}
  }
  return {
    enable(sub){subscription=sub.toJSON();activeBinding=undefined;return serial(setRoute);},
    disable(){
      subscription=null;activeBinding=undefined;
      return serial(async()=>{
        const local=await caches.open('sudam-turn-context-v1');await local.delete(contextKey);
        await request('/api/device',{channel:null},true);
      });
    },
    observe(next){
      room=next;
      if(subscription)serial(setRoute).catch(empty);
      if(next?.mode==='friend' && next.game?.phase==='playing' && next.game.lastMove?.type==='play' &&
         next.game.lastMove.color===next.you)signal(next).catch(empty);
    }
  };
}
