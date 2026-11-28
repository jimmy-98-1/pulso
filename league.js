import {projectUrl,publishableKey} from "./league-config.js";
import {shipStyle} from "./ship-style.js";

const aliasDomain="pulso.invalid";
const validAlias=/^[a-z0-9_-]{3,24}$/u;

export function initLeague(freePractice){
  const byId=id=>document.getElementById(id);
  const page=byId("league");
  const form=byId("leagueLogin");
  const board=byId("leagueBoard");
  const status=byId("leagueStatus");
  const result=byId("leagueResult");
  const retry=byId("retryLeague");
  const launch=byId("raceLaunch");
  const launchCount=byId("raceLaunchCount");
  let client;
  let playerName;
  let pending;
  let saving=false;
  let starting=false;
  let loading;
  const format=new Intl.NumberFormat("es-ES",{maximumFractionDigits:2});
  const number=value=>format.format(Number(value));

  async function rpc(name,args){
    const {data,error}=await client.rpc(name,args);
    if(error) throw error;
    return data;
  }

  async function renderBoard(){
    const [info,ranks]=await Promise.all([rpc("pulso_league"),rpc("pulso_leaderboard")]);
    playerName=info.player;
    byId("leaguePlayer").textContent=playerName;
    const challenges=byId("leagueChallenges");
    challenges.replaceChildren();
    for(const challenge of info.challenges){
      const item=document.createElement("article");
      item.className="league-challenge";
      const index=document.createElement("span");
      index.className="league-level";
      index.textContent=String(challenge.level??challenges.childElementCount+1).padStart(2,"0");
      const content=document.createElement("div");
      const title=document.createElement("h3");
      title.textContent=challenge.title;
      const detail=document.createElement("p");
      detail.textContent="Objetivo "+challenge.target_wpm+" PPM";
      content.append(title,detail);
      const action=document.createElement("div");
      action.className="league-challenge-action";
      const best=document.createElement("strong");
      const played=challenge.best_score!==null;
      best.textContent=played?"Mejor: "+number(challenge.best_score)+" / 100":"Sin completar";
      if(played) best.classList.add("league-complete");
      const start=document.createElement("button");
      start.type="button";
      start.className="primary";
      start.textContent=played?"Mejorar":"Jugar";
      start.setAttribute("aria-label",start.textContent+" "+challenge.title);
      start.addEventListener("click",()=>play(challenge,start));
      action.append(best,start);
      item.append(index,content,action);
      challenges.append(item);
    }
    if(!info.challenges.length) challenges.textContent="Todavía no hay retos abiertos.";
    const podium=byId("leaguePodium");
    const leaders=ranks.filter(rank=>rank.challenges_played===undefined || rank.challenges_played>0).slice(0,3);
    podium.replaceChildren(...leaders.map(rank=>{
      const card=document.createElement("li");
      card.dataset.place=rank.place;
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
      card.append(place,ship,name,points);
      return card;
    }));
    podium.hidden=!leaders.length;
    byId("leagueEmpty").hidden=Boolean(leaders.length);
    byId("leagueTable").hidden=!ranks.length;
    byId("leagueRanks").replaceChildren(...ranks.map(rank=>{
      const row=document.createElement("tr");
      row.classList.toggle("league-you",rank.is_you);
      for(const value of [rank.place+"º",rank.display_name+(rank.is_you?" (tú)":""),number(rank.points)]){
        const cell=document.createElement("td");
        cell.textContent=value;
        row.append(cell);
      }
      return row;
    }));
    form.hidden=true;
    board.hidden=false;
  }

  async function saveResult(){
    if(!pending || saving) return;
    saving=true;
    retry.hidden=true;
    byId("leaveLeague").disabled=true;
    status.textContent="Guardando intento…";
    try{
      const [saved]=await rpc("pulso_finish_attempt",pending);
      pending=null;
      const heading=document.createElement("strong");
      heading.textContent=number(saved.score)+" de 100 puntos";
      const metrics=document.createElement("p");
      metrics.textContent=[
        number(saved.duration_ms/1000)+" s",number(saved.wpm)+" PPM",
        number(saved.errors)+" errores",number(saved.accuracy)+" % de precisión"
      ].join(" · ");
      const points=document.createElement("p");
      points.textContent="Mejor nota: "+number(saved.best_score)+" · +"+number(saved.points_added)+" puntos en la clasificación";
      result.replaceChildren(heading,metrics,points);
      result.hidden=false;
      status.textContent="";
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
    catch{status.textContent="El resultado se guardó. Vuelve a abrir la liga para actualizar la clasificación.";}
  }

  async function play(challenge,button){
    if(starting) return;
    if(pending){status.textContent="Confirma el intento anterior antes de empezar otro.";return;}
    starting=true;
    button.disabled=true;
    byId("leaveLeague").disabled=true;
    try{
      byId("raceLaunchChallenge").textContent=challenge.title;
      launch.showModal();
      for(let count=3;count>0;count--){
        if(!launch.open) return;
        launchCount.textContent=count;
        launchCount.dataset.step=count;
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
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
      result.hidden=true;
      freePractice.startChallenge(attempt,{...challenge,playerName},button,keystrokes=>{
        pending={p_attempt_id:attempt.attempt_id,p_keystrokes:keystrokes};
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

  async function loadBoard(){
    if(!publishableKey){
      status.textContent="La conexión de la liga se está preparando.";
      return;
    }
    status.textContent="Conectando con la liga…";
    try{
      if(!client){
        const {createClient}=await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm");
        client=createClient(projectUrl,publishableKey);
      }
      const {data,error}=await client.auth.getSession();
      if(error) throw error;
      if(data.session) await renderBoard();
      else{board.hidden=true;form.hidden=false;}
      status.textContent=pending?"Tienes un intento pendiente de envío.":"";
      retry.hidden=!pending || saving;
    }catch(error){
      form.hidden=false;
      status.textContent=error.code==="42501"?error.message:"No se pudo conectar con la liga.";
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
      await renderBoard();
      status.textContent="";
    }catch(error){
      status.textContent=error.code==="42501"?error.message:"No se pudo entrar. Comprueba el alias y la contraseña.";
    }finally{submit.disabled=false;}
  });

  byId("leaveLeague").addEventListener("click",async()=>{
    const {error}=await client.auth.signOut({scope:"local"});
    if(error){status.textContent="No se pudo cerrar la sesión.";return;}
    pending=null;
    retry.hidden=true;
    result.hidden=true;
    board.hidden=true;
    form.hidden=false;
    status.textContent="";
  });
  byId("cancelLaunch").addEventListener("click",()=>launch.close());
  retry.addEventListener("click",saveResult);
  return {
    load(){
      loading??=loadBoard().finally(()=>{loading=undefined;});
      return loading;
    }
  };
}
