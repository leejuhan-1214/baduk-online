import {createTurnRouting,getNotificationKey} from './notification-service.mjs';

export function installTurnAlerts(button,label,net,notify) {
  const routing=createTurnRouting(()=>net.gameSessionForDevice());
  const preference='sudam-go.push.v1';
  const mode=()=>{try{return localStorage.getItem(preference);}catch{return null;}};
  function save(value){if(value)localStorage.setItem(preference,value);else localStorage.removeItem(preference);}
  const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const installed=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  const supported='Notification' in window && 'serviceWorker' in navigator;
  let busy=false,registration;
  function render(){
    const on=supported && Notification.permission==='granted' && mode();
    label.textContent=on?(on==='tab'?'열린 탭 알림 끄기':'착수 알림 끄기'):'착수 알림 켜기';
    button.setAttribute('aria-pressed',String(on));button.disabled=busy;
  }
  function worker(){
    if(!registration)registration=navigator.serviceWorker.register('./turn-worker.js',{scope:'./'})
      .then(()=>navigator.serviceWorker.ready).catch(e=>{registration=null;throw e;});
    return registration;
  }
  async function ensureDevice(reg) {
    if(!reg.pushManager)return 'tab';
    const {publicKey}=await getNotificationKey();
    const bytes=Uint8Array.from(atob(publicKey.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
    let sub=await reg.pushManager.getSubscription();
    if(sub?.options.applicationServerKey){
      const old=new Uint8Array(sub.options.applicationServerKey);
      if(old.length!==bytes.length||!old.every((v,i)=>v===bytes[i])){await sub.unsubscribe();sub=null;}
    }
    sub ||= await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
    await routing.enable(sub);
    return 'relay';
  }
  button.addEventListener('click',async()=>{
    if(busy)return;
    if(ios&&!installed){notify('iPhone은 공유 메뉴에서 홈 화면에 추가한 뒤, 그 아이콘으로 대국을 열고 알림을 켜 주세요.');return;}
    if(!supported){notify('이 브라우저에서는 푸시 알림을 지원하지 않습니다.');return;}
    busy=true;render();
    try{
      if(mode()&&Notification.permission==='granted'){
        const reg=await worker(),sub=await reg.pushManager?.getSubscription();
        if(mode()==='relay')await routing.disable();
        if(sub)await sub.unsubscribe();
        reg.active?.postMessage({type:'preference',enabled:false});
        save(false);notify('이 기기의 착수 알림을 껐습니다.');
      }else{
        const permission=await Notification.requestPermission();
        if(permission!=='granted')throw new Error(permission==='denied'?'휴대폰의 사이트 알림 설정에서 수담기원 알림을 허용해 주세요.':'알림 권한을 허용하면 착수 알림을 받을 수 있습니다.');
        await net.connect();
        const reg=await worker(),option=await ensureDevice(reg);
        reg.active?.postMessage({type:'preference',enabled:true});
        save(option);notify(option==='relay'?'대국을 닫아도 이 기기에서 친구의 착수 알림을 받습니다.':'대국 탭이 서버에 연결된 동안 착수 알림을 받습니다.');
      }
    }catch(e){notify(e?.message||'알림 설정을 저장하지 못했습니다. 다시 시도해 주세요.');}
    finally{busy=false;render();}
  });
  render();
  if(supported && mode() && Notification.permission==='granted' && net.hasAccount){
    net.connect().then(worker).then(ensureDevice).then(option=>{if(mode()){save(option);render();}}).catch(()=>{});
  }
  return function onRoom(previous,next,welcome){
    routing.observe(next);
    if(welcome || !mode() || !supported || Notification.permission!=='granted' ||
      !next?.game || next.mode!=='friend' || previous?.matchId!==next.matchId ||
      previous.game?.moveNumber>=next.game.moveNumber || next.game.lastMove?.type!=='play' ||
      next.game.lastMove.color===next.you)return;
    worker().then(reg=>reg.active?.postMessage({type:'turn',matchId:next.matchId,move:next.game.moveNumber})).catch(()=>{});
  };
}
