import {initLiveRace} from "./live-race.js?v=carrera-en-directo";
import {projectUrl,publishableKey} from "./league-config.js";
import {shipStyle} from "./ship-style.js?v=slate-hangar";

const aliasDomain="pulso.invalid";
const validAlias=/^[a-z0-9_-]{3,24}$/u;
const refreshIntervalMs=10_000;

export function initLeague(freePractice){
  const byId=id=>document.getElementById(id);
  const page=byId("league");
  const form=byId("leagueLogin");
  const board=byId("leagueBoard");
  const status=byId("leagueStatus");
  const messageForm=byId("podiumMessageForm");
  const messageInput=byId("podiumMessage");
  const messageStatus=byId("podiumMessageStatus");
  const ranksToggle=byId("leagueToggleRanks");
  const ranksTable=byId("leagueTable");
  const fallbackEdit=byId("podiumEditFallback");
  const messageSubmit=messageForm.querySelector('button[type="submit"]');
  let messageToggle=fallbackEdit;
  let savedMessage="";
  const retry=byId("retryLeague");
  const launch=byId("raceLaunch");
  const launchCount=byId("raceLaunchCount");
  let client;
  let playerName;
  let pending;
  let saving=false;
  let starting=false;
  let loading;
  let refreshTimer;
  let refreshing=false;
  let signingOut=false;
  let boardVersion=0;
  let challengesSnapshot;
  let leagueInfo;
  let lastFinished;
  const recentResults=new Map();
  let standingsSnapshot;
  const format=new Intl.NumberFormat("es-ES",{maximumFractionDigits:2});
  const number=value=>format.format(Number(value));

  let liveMode=false;
  const live=initLiveRace({rpc,practice:freePractice,launch,launchCount});

  async function openBoard(){
    if(!liveMode){await renderBoard();return;}
    const info=await rpc("pulso_league");
    if(!liveMode || page.hidden) return;
    playerName=info.player;
    byId("leaguePlayer").textContent=playerName;
    live.show(info.challenges);
    form.hidden=true;
    board.hidden=false;
  }

  async function rpc(name,args){
    const {data,error}=await client.rpc(name,args);
    if(error) throw error;
    return data;
  }

  function challengeRecord(record){
    if(!record) return "Todavía sin récord";
    const pilots=record.pilots.map(pilot=>pilot.name+(pilot.is_you?" (tú)":""));
    return "Récord · "+pilots.join(" y ")+" · "+number(record.score)+" / 100";
  }

  const lastChallengeKey=()=> "pulso.league.lastChallenge."+playerName.toLowerCase();

  function showMessageEditor(open){
    messageForm.hidden=!open;
    messageToggle.setAttribute("aria-expanded",String(open));
    if(open){
      messageStatus.textContent="";
      messageInput.focus();
    }else{
      messageInput.value=savedMessage;
      messageToggle.focus({preventScroll:true});
    }
  }

  function showRanks(open){
    ranksTable.hidden=!open;
    ranksToggle.setAttribute("aria-expanded",String(open));
    ranksToggle.textContent=open?"Ocultar clasificación":"Ver clasificación";
  }

  async function renderBoard(){
    const version=++boardVersion;
    const [info,ranks]=await Promise.all([
      rpc("pulso_league"),
      rpc("pulso_podium").catch(error=>{
        if(error.code==="PGRST202") return rpc("pulso_leaderboard");
        throw error;
      })
    ]);
    if(version!==boardVersion) return;
    const canEditMessage=typeof info.podium_message==="string";
    messageForm.hidden ||= !canEditMessage;
    if(messageInput.value===savedMessage || messageForm.hidden) messageInput.value=info.podium_message??"";
    savedMessage=info.podium_message??"";
    playerName=info.player;
    byId("leaguePlayer").textContent=playerName;
    leagueInfo=info;
    const nextChallenges=JSON.stringify([playerName,info.strict_race,info.challenges]);
    if(nextChallenges!==challengesSnapshot){
      paintChallenges(info);
      challengesSnapshot=nextChallenges;
    }
    const nextStandings=JSON.stringify([canEditMessage,ranks]);
    if(nextStandings!==standingsSnapshot){
      paintStandings(ranks,canEditMessage);
      standingsSnapshot=nextStandings;
    }
    form.hidden=true;
    board.hidden=false;
  }

  function paintChallenges(info,freshChallengeId){
    const challenges=byId("leagueChallenges");
    const activeControl=challenges.contains(document.activeElement)?document.activeElement:null;
    const focusedChallenge=activeControl?.closest(".league-challenge")?.dataset.challenge;
    const openDetails=new Set([...challenges.querySelectorAll("details[open]")]
      .map(details=>details.closest(".league-challenge").dataset.challenge));
    challenges.replaceChildren();
    const lastChallenge=localStorage.getItem(lastChallengeKey());
    for(const challenge of info.challenges){
      const item=document.createElement("article");
      item.className="league-challenge";
      item.dataset.challenge=challenge.id;
      const isLast=lastChallenge===challenge.id;
      item.classList.toggle("league-last-challenge",isLast);
      const index=document.createElement("span");
      index.className="league-level";
      index.textContent=String(challenge.level??challenges.childElementCount+1).padStart(2,"0");
      const content=document.createElement("div");
      const title=document.createElement("h3");
      title.textContent=challenge.title;
      const detail=document.createElement("p");
      detail.textContent="Objetivo "+challenge.target_wpm+" PPM";
      const lastLabel=document.createElement("span");
      lastLabel.className="league-last-label";
      lastLabel.textContent="Último jugado";
      lastLabel.hidden=!isLast;
      content.className="league-challenge-info";
      content.append(title,lastLabel,detail);
      if(Object.hasOwn(challenge,"record")){
        const record=document.createElement("p");
        record.className=challenge.record?"league-record":"league-record-pending";
        record.textContent=challengeRecord(challenge.record);
        content.append(record);
      }
      const action=document.createElement("div");
      action.className="league-challenge-action";
      const best=document.createElement("strong");
      const justFinished=challenge.id===freshChallengeId;
      const latest=recentResult(challenge,justFinished);
      const bestScore=justFinished?latest?.bestScore??challenge.best_score:challenge.best_score;
      const played=bestScore!=null;
      best.textContent=played?"Mejor: "+number(bestScore)+" / 100":"Sin completar";
      if(played) best.classList.add("league-complete");
      const start=document.createElement("button");
      start.type="button";
      start.className="primary";
      start.textContent=latest && lastFinished===challenge.id?"Revancha":played?"Mejorar":"Jugar";
      start.setAttribute("aria-label",start.textContent+" "+challenge.title);
      start.addEventListener("click",()=>play({...challenge,best_score:bestScore},start,info.strict_race===true));
      action.append(best,start);
      item.append(index,content);
      const metrics=latest?paintResult(latest,openDetails.has(challenge.id)):null;
      if(metrics) item.append(metrics);
      item.append(action);
      challenges.append(item);
      if(challenge.id===focusedChallenge){
        const control=activeControl.matches("summary")?metrics?.querySelector("summary"):start;
        (control??start).focus({preventScroll:true});
      }
    }
    if(!info.challenges.length) challenges.textContent="Todavía no hay retos abiertos.";
  }

  function paintStandings(ranks,canEditMessage){
    const podium=byId("leaguePodium");
    const leaders=ranks.slice(0,3);
    const refocusMessage=document.activeElement===messageToggle;
    messageToggle=fallbackEdit;
    fallbackEdit.hidden=!canEditMessage || leaders.some(rank=>rank.is_you);
    podium.replaceChildren(...leaders.map((rank,index)=>{
      const card=document.createElement("li");
      card.dataset.place=rank.place;
      card.dataset.step=index+1;
      const place=document.createElement("span");
      place.className="league-medal";
      place.textContent=rank.place+"º";
      const name=document.createElement("strong");
      name.textContent=rank.display_name+(rank.is_you?" (tú)":"");
      const points=document.createElement("span");
      points.textContent=number(rank.points)+" pts";
      const ship=document.createElement("span");
      ship.className="podium-ship "+shipStyle(rank.display_name);
      ship.setAttribute("aria-hidden","true");
      const flight=document.createElement("div");
      flight.className="podium-flight";
      if(rank.message){
        const quote=document.createElement("p");
        quote.className="podium-message podium-bubble";
        const message=document.createElement("span");
        message.textContent=rank.message;
        if(rank.message.length>32) message.tabIndex=0;
        quote.append(message);
        flight.append(quote);
      }
      flight.append(ship);
      if(rank.is_you && canEditMessage){
        const edit=document.createElement("button");
        edit.type="button";
        edit.className="secondary podium-edit";
        edit.textContent="✎";
        edit.title="Editar mi mensaje";
        edit.setAttribute("aria-label","Editar mi mensaje");
        edit.setAttribute("aria-controls",messageForm.id);
        edit.addEventListener("click",()=>showMessageEditor(messageForm.hidden));
        flight.append(edit);
        messageToggle=edit;
      }
      const step=document.createElement("div");
      step.className="podium-step";
      step.append(place,name,points);
      card.append(flight,step);
      return card;
    }));
    podium.hidden=!leaders.length;
    byId("leagueEmpty").hidden=Boolean(leaders.length);
    messageToggle.setAttribute("aria-expanded",String(!messageForm.hidden));
    if(refocusMessage && !messageToggle.hidden) messageToggle.focus({preventScroll:true});
    ranksToggle.hidden=!ranks.length;
    if(!ranks.length) showRanks(false);
    byId("leagueRanks").replaceChildren(...ranks.map(rank=>{
      const row=document.createElement("tr");
      row.classList.toggle("league-you",rank.is_you);
      for(const [index,value] of [rank.place+"º",rank.display_name+(rank.is_you?" (tú)":""),number(rank.points)].entries()){
        const cell=document.createElement("td");
        cell.textContent=value;
        if(index===1 && rank.message && !leaders.includes(rank)){
          const quote=document.createElement("p");
          quote.className="podium-message";
          quote.textContent=rank.message;
          cell.append(quote);
        }
        row.append(cell);
      }
      return row;
    }));
  }

  function bestTimeKey(challenge){
    return "pulso.league.bestTime."+playerName.toLowerCase()+"."+challenge.id;
  }

  function savedTime(challenge){
    if(challenge.best_score==null) return null;
    try{return Number(localStorage.getItem(bestTimeKey(challenge)))||null;}
    catch{return null;}
  }

  function compareTimes(duration,marks,challenge){
    const notes=[];
    const own=marks.find(mark=>mark.is_you)?.duration_ms??savedTime(challenge);
    const rival=marks.filter(mark=>!mark.is_you && Number(mark.duration_ms)>0)
      .reduce((fastest,mark)=>!fastest || Number(mark.duration_ms)<Number(fastest.duration_ms)?mark:fastest,null);
    const seconds=delta=>number(Math.max(0.01,Math.abs(delta)/1000))+" s";
    if(!own) notes.push(challenge.best_score==null?"Tu primer tiempo en este reto.":"Ya tienes un tiempo de referencia para la próxima revancha.");
    else if(duration<own) notes.push("Has mejorado tu tiempo en "+seconds(duration-own)+".");
    else if(duration>own) notes.push("Te han faltado "+seconds(duration-own)+" para igualar tu mejor tiempo.");
    else notes.push("Has igualado tu mejor tiempo.");
    if(rival){
      const diff=duration-rival.duration_ms;
      if(diff>0) notes.push("Estás a "+seconds(diff)+" del mejor tiempo de "+rival.display_name+".");
      else if(diff<0) notes.push("Has batido el mejor tiempo de "+rival.display_name+" por "+seconds(diff)+".");
      else notes.push("Has igualado el mejor tiempo de "+rival.display_name+".");
    }
    try{localStorage.setItem(bestTimeKey(challenge),String(Math.min(own??Infinity,duration)));}
    catch{/* This comparison can also be read from the tournament. */}
    return notes;
  }

  function recentResultKey(challenge){
    return "pulso.league.recentResult."+playerName.toLowerCase()+"."+challenge.id;
  }

  function recentResult(challenge,justFinished){
    const key=recentResultKey(challenge);
    let summary=recentResults.get(key);
    if(!summary){
      try{summary=JSON.parse(localStorage.getItem(key)??"null");}
      catch{return null;}
    }
    if(!summary) return null;
    return justFinished || (challenge.best_score!=null && Number(challenge.best_score)>=summary.bestScore)
      ?summary:null;
  }

  function paintResult(result,isOpen){
    const summary=document.createElement("div");
    summary.className="league-challenge-result";
    const metrics=document.createElement("dl");
    metrics.className="league-challenge-metrics";
    metrics.setAttribute("aria-label","Último intento");
    for(const [label,value] of [
      ["Tiempo",number(result.duration/1000)+" s"],["PPM",number(result.wpm)],["Errores",number(result.errors)]
    ]){
      const metric=document.createElement("div");
      const term=document.createElement("dt");
      const reading=document.createElement("dd");
      term.textContent=label;
      reading.textContent=value;
      metric.append(term,reading);
      metrics.append(metric);
    }
    const details=document.createElement("details");
    details.open=isOpen;
    const label=document.createElement("summary");
    label.textContent="Detalles del intento";
    const score=document.createElement("p");
    score.textContent=number(result.score)+" / 100 · "+number(result.accuracy)+" % de precisión";
    const list=document.createElement("ul");
    for(const note of result.notes){
      const item=document.createElement("li");
      item.textContent=note;
      list.append(item);
    }
    details.append(label,score);
    if(result.notes.length) details.append(list);
    summary.append(metrics,details);
    return summary;
  }

  async function saveResult(){
    if(!pending || saving) return;
    saving=true;
    retry.hidden=true;
    byId("leaveLeague").disabled=true;
    status.textContent="Guardando intento…";
    try{
      const {p_splits_ms,rematch,...attempt}=pending;
      let response;
      if(p_splits_ms?.length===3){
        try{response=await rpc("pulso_finish_race",{...attempt,p_splits_ms});}
        catch(error){if(error.code!=="PGRST202") throw error;}
      }
      const [saved]=response??await rpc("pulso_finish_attempt",attempt);
      pending=null;
      const challenge=rematch.challenge;
      if(saved.best_score===null){
        status.textContent="Este intento pertenece a la clasificación anterior.";
      }else{
        const notes=compareTimes(Number(saved.duration_ms),rematch.marks,challenge);
        const gained=Number(saved.points_added);
        if(gained>0) notes.unshift("Nueva mejor marca. +"+number(gained)+" puntos en la clasificación.");
        const summary={
          duration:Number(saved.duration_ms),wpm:Number(saved.wpm),errors:Number(saved.errors),
          score:Number(saved.score),accuracy:Number(saved.accuracy),bestScore:Number(saved.best_score),notes
        };
        const key=recentResultKey(challenge);
        recentResults.set(key,summary);
        try{localStorage.setItem(key,JSON.stringify(summary));}
        catch{/* The result remains visible in this session. */}
        lastFinished=challenge.id;
        if(leagueInfo) paintChallenges(leagueInfo,challenge.id);
        const row=[...byId("leagueChallenges").children].find(item=>item.dataset.challenge===challenge.id);
        if(!page.hidden) row?.querySelector("button").focus();
        status.textContent="";
      }
    }catch(error){
      const final=error.code==="22023" || error.code==="42501";
      if(final) pending=null;
      retry.hidden=final;
      status.textContent=final?error.message:"No se pudo confirmar el envío. Puedes reintentarlo.";
      return;
    }finally{
      saving=false;
      byId("leaveLeague").disabled=false;
    }
    try{await renderBoard();}
    catch{status.textContent="El resultado se guardó. Vuelve a abrir el torneo para actualizar la clasificación.";}
  }

  async function play(challenge,button,strictRace){
    if(starting || signingOut) return;
    if(pending){status.textContent="Confirma el intento anterior antes de empezar otro.";return;}
    starting=true;
    button.disabled=true;
    byId("leaveLeague").disabled=true;
    try{
      byId("raceLaunchChallenge").textContent=challenge.title;
      launch.showModal();
      const benchmarks=rpc("pulso_race_benchmarks",{p_challenge_id:challenge.id}).catch(()=>null);
      for(let count=3;count>0;count--){
        if(!launch.open) return;
        launchCount.textContent=count;
        launchCount.dataset.step=count;
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      const marks=await benchmarks;
      if(!launch.open) return;
      launchCount.textContent="¡Salida!";
      launchCount.dataset.step="go";
      let attempts;
      try{
        attempts=await rpc("pulso_launch_race",{p_challenge_id:challenge.id,p_launch_id:crypto.randomUUID()});
      }catch(error){
        if(error.code!=="PGRST202") throw error;
        attempts=await rpc("pulso_start_attempt",{p_challenge_id:challenge.id});
      }
      if(!launch.open || page.hidden) return;
      const [attempt]=attempts;
      launch.close();
      status.textContent="";
      localStorage.setItem(lastChallengeKey(),challenge.id);
      for(const row of byId("leagueChallenges").children){
        const isLast=row.dataset.challenge===challenge.id;
        row.classList.toggle("league-last-challenge",isLast);
        row.querySelector(".league-last-label").hidden=!isLast;
      }
      freePractice.startChallenge(attempt,{...challenge,playerName,strictRace,recordLabel:challenge.record?challengeRecord(challenge.record):""},button,(keystrokes,splits)=>{
        pending={
          p_attempt_id:attempt.attempt_id,
          p_keystrokes:keystrokes,
          p_splits_ms:splits,
          rematch:{challenge,strictRace,marks:marks??attempt.ghosts??[]}
        };
        freePractice.closePractice();
        void saveResult();
      });
    }catch(error){status.textContent=error.message||"No se pudo abrir el reto.";}
    finally{
      if(launch.open) launch.close();
      starting=false;
      button.disabled=false;
      if(!freePractice.dialog.open && button.isConnected) button.focus({preventScroll:true});
      byId("leaveLeague").disabled=false;
    }
  }

  async function refreshBoard(){
    if(liveMode || page.hidden || document.hidden || board.hidden || loading || refreshing || signingOut ||
       starting || saving || messageSubmit.disabled || freePractice.dialog.open) return;
    refreshing=true;
    try{await renderBoard();}
    catch{/* Keep the last standings and retry on the next refresh. */}
    finally{refreshing=false;}
  }

  async function loadBoard(){
    if(!publishableKey){
      status.textContent="La conexión del torneo se está preparando.";
      return;
    }
    status.textContent="Conectando con el torneo…";
    try{
      if(!client){
        const {createClient}=await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm");
        client=createClient(projectUrl,publishableKey);
      }
      const {data,error}=await client.auth.getSession();
      if(error) throw error;
      if(data.session) await openBoard();
      else{board.hidden=true;form.hidden=false;}
      status.textContent=pending?"Tienes un intento pendiente de envío.":"";
      retry.hidden=!pending || saving;
    }catch(error){
      form.hidden=false;
      status.textContent=error.code==="42501"?error.message:"No se pudo conectar con el torneo.";
    }
  }

  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(!client) return;
    const submit=form.querySelector("button");
    const {alias,password}=Object.fromEntries(new FormData(form));
    const normalizedAlias=alias.trim().toLowerCase();
    if(!validAlias.test(normalizedAlias)){
      status.textContent="El alias debe tener entre 3 y 24 caracteres: letras sin tilde, números, guiones o guiones bajos.";
      form.elements.namedItem("alias").focus();
      return;
    }
    const email=normalizedAlias+"@"+aliasDomain;
    submit.disabled=true;
    status.textContent="Iniciando sesión…";
    try{
      const {error}=await client.auth.signInWithPassword({email,password});
      if(error) throw error;
      form.reset();
      await openBoard();
      status.textContent="";
    }catch(error){
      status.textContent=error.code==="42501"?error.message:"No se pudo entrar. Comprueba el alias y la contraseña.";
    }finally{submit.disabled=false;}
  });

  byId("leaveLeague").addEventListener("click",async()=>{
    if(messageSubmit.disabled || signingOut) return;
    if(liveMode) live.hide();
    signingOut=true;
    ++boardVersion;
    const {error}=await client.auth.signOut({scope:"local"});
    signingOut=false;
    if(error){status.textContent="No se pudo cerrar la sesión.";return;}
    pending=null;
    retry.hidden=true;
    messageInput.value=savedMessage="";
    messageStatus.textContent="";
    messageForm.hidden=true;
    showRanks(false);
    lastFinished=undefined;
    recentResults.clear();
    board.hidden=true;
    form.hidden=false;
    status.textContent="";
  });
  ranksToggle.addEventListener("click",()=>showRanks(ranksTable.hidden));
  fallbackEdit.addEventListener("click",()=>showMessageEditor(messageForm.hidden));
  byId("cancelPodiumMessage").addEventListener("click",()=>showMessageEditor(false));
  messageForm.addEventListener("submit",async event=>{
    event.preventDefault();
    if(messageSubmit.disabled) return;
    const entry=messageInput.value;
    messageSubmit.disabled=true;
    messageStatus.textContent="Guardando…";
    try{
      savedMessage=await rpc("pulso_set_podium_message",{p_message:entry});
      if(messageInput.value===entry) messageInput.value=savedMessage;
      try{await renderBoard();}
      catch{
        messageStatus.textContent="Mensaje guardado. Vuelve a abrir el torneo para verlo.";
        return;
      }
      if(!messageForm.hidden && messageInput.value===savedMessage) showMessageEditor(false);
      messageStatus.textContent=savedMessage?"Mensaje publicado.":"Mensaje retirado.";
    }catch(error){messageStatus.textContent=error.message||"No se pudo guardar el mensaje.";}
    finally{messageSubmit.disabled=false;}
  });

  byId("cancelLaunch").addEventListener("click",()=>{
    if(!live.cancelLaunch()) launch.close();
  });
  launch.addEventListener("cancel",event=>{
    if(live.cancelLaunch()) event.preventDefault();
  });
  retry.addEventListener("click",saveResult);
  document.addEventListener("visibilitychange",refreshBoard);
  window.addEventListener("focus",refreshBoard);
  window.addEventListener("online",refreshBoard);
  return {
    load(isLive){
      if(liveMode!==isLive){
        live.hide();
        board.hidden=true;
      }
      liveMode=isLive;
      page.dataset.mode=isLive?"live":"tournament";
      byId("leagueTitle").closest("header").hidden=isLive;
      page.setAttribute("aria-labelledby",isLive?"liveTitle":"leagueTitle");
      refreshTimer??=window.setInterval(refreshBoard,refreshIntervalMs);
      loading??=loadBoard().finally(()=>{loading=undefined;});
      return loading;
    },
    leave(){
      live.hide();
      window.clearInterval(refreshTimer);
      refreshTimer=undefined;
    }
  };
}
