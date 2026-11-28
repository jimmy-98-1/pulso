import {projectUrl,publishableKey} from "./league-config.js";

const aliasDomain="pulso.invalid";
const validAlias=/^[a-z0-9_-]{3,24}$/u;

export function initLeague(freePractice){
  const byId=id=>document.getElementById(id);
  const dialog=byId("league");
  const form=byId("leagueLogin");
  const board=byId("leagueBoard");
  const status=byId("leagueStatus");
  const result=byId("leagueResult");
  const retry=byId("retryLeague");
  let client;
  let pending;
  let saving=false;
  const format=new Intl.NumberFormat("es-ES",{maximumFractionDigits:2});
  const number=value=>format.format(Number(value));

  async function rpc(name,args){
    const {data,error}=await client.rpc(name,args);
    if(error) throw error;
    return data;
  }

  async function renderBoard(){
    const [info,ranks]=await Promise.all([rpc("pulso_league"),rpc("pulso_leaderboard")]);
    byId("leaguePlayer").textContent=info.player;
    const challenges=byId("leagueChallenges");
    challenges.replaceChildren();
    for(const challenge of info.challenges){
      const item=document.createElement("article");
      const title=document.createElement("strong");
      title.textContent=challenge.title;
      const detail=document.createElement("p");
      const best=challenge.best_score===null?"":" · Mejor nota "+number(challenge.best_score);
      detail.textContent=challenge.author+" · Objetivo "+challenge.target_wpm+" PPM"+best;
      const start=document.createElement("button");
      start.type="button";
      start.className="primary";
      start.textContent="Empezar";
      start.addEventListener("click",()=>play(challenge,start));
      item.append(title,detail,start);
      challenges.append(item);
    }
    if(!info.challenges.length) challenges.textContent="Todavía no hay retos abiertos.";
    byId("leagueRanks").replaceChildren(...ranks.map(rank=>{
      const row=document.createElement("li");
      row.value=rank.place;
      row.textContent=rank.display_name+(rank.is_you?" (tú)":"")+" · "+number(rank.points)+" pts";
      return row;
    }));
    if(!ranks.length){
      const empty=document.createElement("li");
      empty.textContent="La clasificación aparecerá al completar el primer reto.";
      byId("leagueRanks").append(empty);
    }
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
    if(pending){status.textContent="Confirma el intento anterior antes de empezar otro.";return;}
    button.disabled=true;
    status.textContent="Abriendo reto…";
    try{
      const [attempt]=await rpc("pulso_start_attempt",{p_challenge_id:challenge.id});
      if(!dialog.open || !freePractice.dialog.open) return;
      status.textContent="";
      result.hidden=true;
      dialog.close();
      freePractice.startChallenge(attempt,keystrokes=>{
        pending={p_attempt_id:attempt.attempt_id,p_keystrokes:keystrokes};
        dialog.showModal();
        void saveResult();
      });
    }catch(error){status.textContent=error.message||"No se pudo abrir el reto.";}
    finally{button.disabled=false;}
  }

  async function show(){
    dialog.showModal();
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
      const {data}=await client.auth.getSession();
      if(data.session) await renderBoard();
      else form.hidden=false;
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
  byId("openLeague").addEventListener("click",show);
  byId("closeLeague").addEventListener("click",()=>dialog.close());
  dialog.addEventListener("close",freePractice.resumeFree);
  retry.addEventListener("click",saveResult);
}
