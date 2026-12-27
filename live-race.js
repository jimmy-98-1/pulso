export function initLiveRace({rpc,practice,launch,launchCount}){
  const get=id=>document.getElementById(id);
  const setup=get("liveSetup");
  const lobby=get("liveLobby");
  const status=get("liveStatus");
  const ready=get("liveReady");
  const joinForm=get("liveJoin");
  const joinPassword=get("liveInvite");
  const roomsList=get("liveRooms");
  let selected, directoryTimer, directorySnapshot;
  const leave=get("liveLeave");
  const pollMs=400;
  const seconds=new Intl.NumberFormat("es-ES",{maximumFractionDigits:2});
  let active=false, room, timer, busy=false, generation=0;
  let goAt, running=false, launched=false, progress=0, finalText;
  let roomEnded=false;
  let readyQueued=false;
  let snapshot;
  let leaving=false;
  let launchTimer;

  function reset(){
    generation++;
    clearTimeout(timer);
    clearTimeout(directoryTimer);
    clearTimeout(launchTimer);
    room=undefined;
    busy=running=launched=roomEnded=false;
    snapshot=finalText=undefined;
    progress=0;
    readyQueued=false;
    ready.disabled=false;
    leaving=false;
    selected=directorySnapshot=undefined;
    joinForm.reset();
    joinForm.hidden=true;
    roomsList.replaceChildren();
    get("liveRoomsEmpty").hidden=false;
    get("liveRoomsEmpty").textContent="Buscando salas…";
    if(launch.open) launch.close();
    setup.hidden=false;
    lobby.hidden=true;
    status.textContent="";
    if(active) void refreshDirectory();
  }

  function finishScreen(){
    clearTimeout(launchTimer);
    if(launch.open) launch.close();
    running=false;
    finalText=undefined;
    if(launched && practice.dialog.open) practice.closePractice();
  }

  function openTrack(){
    if(!active || !room || !running || launched || leaving) return;
    const remaining=goAt-performance.now();
    if(remaining>0){
      launchCount.textContent=Math.ceil(remaining/1000);
      launchCount.dataset.step="live";
      launchTimer=setTimeout(openTrack,Math.min(remaining,100));
      return;
    }
    if(launch.open) launch.close();
    launched=true;
    practice.startChallenge({passage:room.passage,ghosts:room.pilots.filter(p=>!p.you).map(p=>({
      display_name:p.name,id:p.id,progress:p.progress
    }))},{
      title:room.title,level:1,strictRace:true,live:true,
      playerName:room.pilots.find(p=>p.you).name,
      onProgress:value=>{progress=value;}
    },leave,text=>{
      finalText=text;
      practice.closePractice();
      if(!busy) void request("finish");
    });
  }

  function paint(data,beganAt){
    room=data;
    clearTimeout(directoryTimer);
    setup.hidden=true;
    lobby.hidden=false;
    get("liveTrack").textContent=data.title;
    const me=data.pilots.find(p=>p.you);
    const now=performance.now();
    const serverNow=Number(data.server_ms)+(now-beganAt)/2;
    const expired=Number(data.expires_ms)<=serverNow;
    roomEnded=expired || (data.starts_ms!==null && data.pilots.every(p=>p.duration_ms!==null || p.abandoned));
    ready.hidden=data.starts_ms!==null || roomEnded;
    ready.textContent=me.ready?"Ya no estoy listo":"¡Estoy listo!";
    ready.setAttribute("aria-pressed",String(me.ready));
    ready.disabled=readyQueued;
    leave.textContent=roomEnded?"Volver a salas":"Salir de la sala";
    const standings=JSON.stringify([expired,data.pilots]);
    if(standings!==snapshot){
      snapshot=standings;
      let place=0;
      let elapsed=null;
      get("livePilots").replaceChildren(...data.pilots.map((pilot,index)=>{
        const row=document.createElement("li");
        if(pilot.duration_ms!==elapsed) place=index+1;
        elapsed=pilot.duration_ms;
        const name=document.createElement("strong");
        name.textContent=(pilot.duration_ms===null?"":place+"º · ")+pilot.name+(pilot.you?" (tú)":"");
        const value=document.createElement("span");
        value.textContent=pilot.duration_ms!==null
          ?seconds.format(pilot.duration_ms/1000)+" s · "+pilot.errors+(pilot.errors===1?" error":" errores")
          :pilot.abandoned?"Abandonó":data.starts_ms===null
            ?(pilot.ready?"Listo":"En espera")
            :expired?"Sin terminar":Math.floor(100*pilot.progress/data.length)+" %";
        row.append(name,value);
        return row;
      }));
    }
    if(roomEnded || me.abandoned || me.duration_ms!==null){
      finishScreen();
      if(roomEnded) status.textContent=data.starts_ms===null?"La sala ha caducado.":"Carrera terminada.";
      else status.textContent=me.abandoned?"Has salido de la carrera.":"Tiempo guardado. Esperando a los demás.";
    }else if(data.starts_ms!==null && !running && !launched){
      running=true;
      goAt=now+Number(data.starts_ms)-serverNow;
      get("raceLaunchChallenge").textContent=data.title;
      launch.showModal();
      openTrack();
    }
    if(running && launched) practice.updateLiveRace(data.pilots);
  }

  async function request(action,args={}){
    if(!active || busy) return;
    clearTimeout(timer);
    busy=true;
    const version=generation;
    const beganAt=performance.now();
    const payload={p_action:action,...args};
    if(room) payload.p_code=room.code;
    if(action==="sync" && running && launched) payload.p_progress=progress;
    if(action==="finish") payload.p_keystrokes=finalText;
    try{
      const data=await rpc("pulso_live_room",payload);
      if(version!==generation) return;
      if(data.error) throw new Error(data.error);
      if(action==="leave"){reset();return;}
      if(action==="create") get("livePassword").value="";
      if(action==="join") joinForm.reset();
      if(action==="finish") finalText=undefined;
      status.textContent="";
      if(!leaving) paint(data,beganAt);
    }catch(error){
      if(version!==generation) return;
      if(action==="finish" && error.code==="22023"){
        finalText=undefined;
        finishScreen();
      }
      status.textContent=error.code==="PGRST202"
        ?"La Carrera en directo necesita la actualización de Supabase."
        :error.message||"Se perdió la conexión con la sala.";
    }finally{
      if(version===generation){
        busy=false;
        if(action==="ready") ready.disabled=false;
        if(readyQueued){
          readyQueued=false;
          if(room && !roomEnded && room.starts_ms===null && !leaving){
            void request("ready");
            return;
          }
        }
        if(room && !roomEnded){
          const delay=finalText && action!=="finish"?0:pollMs;
          timer=setTimeout(()=>request(finalText?"finish":"sync"),delay);
        }
      }
    }
  }

  async function refreshDirectory(){
    if(!active || room) return;
    const version=generation;
    const empty=get("liveRoomsEmpty");
    try{
      const rooms=await rpc("pulso_live_room",{p_action:"list"});
      if(version!==generation || room) return;
      empty.hidden=rooms.length>0;
      empty.textContent="No hay salas abiertas. Puedes crear una arriba.";
      const next=JSON.stringify(rooms);
      if(next===directorySnapshot) return;
      directorySnapshot=next;
      roomsList.replaceChildren(...rooms.map(entry=>{
        const row=document.createElement("li");
        const description=document.createElement("div");
        const title=document.createElement("strong");
        title.textContent=entry.title;
        const detail=document.createElement("span");
        detail.textContent=entry.host+" · "+entry.count+"/3 pilotos";
        const button=document.createElement("button");
        button.className="secondary";
        button.type="button";
        button.textContent="Unirse";
        button.setAttribute("aria-label","Unirse a la sala de "+entry.host+" · "+entry.title);
        button.addEventListener("click",()=>{
          selected=entry.code;
          get("liveJoinTitle").textContent="Sala de "+entry.host;
          joinForm.reset();
          joinForm.hidden=false;
          status.textContent="";
          joinPassword.focus();
        });
        description.append(title,detail);
        row.append(description,button);
        return row;
      }));
    }catch(error){
      if(version!==generation || room) return;
      empty.hidden=false;
      empty.textContent=error.code==="PGRST202"
        ?"Actualiza Supabase para crear salas con contraseña."
        :"No se pudieron cargar las salas. Volvemos a intentarlo en unos segundos.";
    }finally{
      if(version===generation && active && !room) directoryTimer=setTimeout(refreshDirectory,1500);
    }
  }

  get("liveCreate").addEventListener("submit",event=>{
    event.preventDefault();
    void request("create",{p_challenge_id:get("liveChallenge").value,p_password:get("livePassword").value});
  });
  joinForm.addEventListener("submit",event=>{
    event.preventDefault();
    if(selected) void request("join",{p_code:selected,p_password:joinPassword.value});
  });
  get("liveCancelJoin").addEventListener("click",()=>{
    selected=undefined;
    joinForm.reset();
    joinForm.hidden=true;
    status.textContent="";
  });
  ready.addEventListener("click",()=>{
    ready.disabled=true;
    if(busy) readyQueued=true;
    else void request("ready");
  });
  function exitRoom(){
    if(!active || !room) return;
    leaving=true;
    if(busy){
      clearTimeout(launchTimer);
      launchTimer=setTimeout(exitRoom,80);
    }else void request("leave").finally(()=>{leaving=false;});
  }
  leave.addEventListener("click",exitRoom);
  function cancelLaunch(){
    if(!running || launched) return false;
    clearTimeout(launchTimer);
    exitRoom();
    return true;
  }
  practice.dialog.addEventListener("close",()=>{
    if(active && running && launched && !finalText) exitRoom();
  });

  return {
    show(challenges){
      if(active) return;
      active=true;
      reset();
      const select=get("liveChallenge");
      select.replaceChildren(...challenges.map(challenge=>new Option(challenge.title,challenge.id)));
      get("liveCreate").querySelector("button").disabled=!challenges.length;
    },
    hide(){
      if(!active) return;
      active=false;
      const code=room?.code;
      reset();
      if(code) void rpc("pulso_live_room",{p_action:"leave",p_code:code}).catch(()=>{});
    },
    cancelLaunch
  };
}
