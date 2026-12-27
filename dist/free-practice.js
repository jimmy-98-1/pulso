import {shipStyle} from "./ship-style.js?v=slate-hangar";
import {flashKey,highlightKey} from "./keyboard.js";

const words=[
  "agua aire árbol amigo arena azul barco base beso boca bosque brazo brisa bruma bueno búho calle calma cama camino campo canción carta casa causa cielo clase clave cobre coche color comienzo comida compra costa cuento curso dato dedo día dibujo disco dulce eco edad espacio espuma estrella examen faro fecha flor fondo forma frase frente frío fuego futuro gato género gente gesto giro globo golpe grado grano grupo guía gusto hada hoja hora huella hielo idea isla jabón jardín jaula jefe juego jugo junio kilo kiwi lago lápiz lata leche lengua letra libre lima línea lista llave lluvia lobo lugar luna luz madre mapa mar marca marco marea mesa metal metro miedo miel mina mirar modo molino monte motor muelle museo música nave niño noche norte nube nunca ojo ola olivo onda orden otoño oveja padre página pala palma papel parque parte paso patio piedra piel pista playa pluma poder poema polvo prado premio puente pulso punto queso rama ratón rayo razón red reina reloj remo ritmo río roca rojo rosa rueda ruido rumbo ruta sabor sala sal salto sangre seda señal serie sierra silla sitio sobre sol sombra sonido sueño suelo sur tarde tarea taza tecla tela tema tiempo tinta tipo torre traje tren trueno túnel turno unión uña uva valle vapor vaso vela velo verde verso viaje viento villa vino vista vuelo vuelta yate yema yeso yoga zanja zapato zorro zona zurdo",
  "abedul abrazo acento acorde ágil águila albahaca aldea alegría alimento almacén amapola ancla anillo antena arco archivo artículo átomo aurora aventura balcón bambú bandera barrera batería belleza biblioteca bicicleta bolsillo botella brújula burbuja cabina cacao cadena calabaza cámara campus canoa capullo carácter caracol caramelo caverna cepillo chimenea ciencia cintura círculo cisne ciudad clavel colibrí columna cometa compás conejo consejo constelación corona cortina cráter cristal cuaderno cuarzo cubierta cueva delfín deporte destino diamante domingo dragón esfera escudo estación estuche fábrica farola figura frambuesa frontera galaxia gaviota girasol golondrina granizo hangar harina helicóptero horizonte iceberg infusión inventor jarabe jazmín jirafa jornada lámpara latido lechuza leyenda linterna luciérnaga madera maleta mandarina marfil mármol máscara memoria mensaje merienda meteorito micrófono mochila montaña mosaico murciélago nácar naranja neblina nido nogal océano orquesta oxígeno pájaro palacio pañuelo paraje paraguas pasillo paisaje péndulo pétalo piano pingüino planeta plegaria portátil primavera proteína púrpura quimera radar refugio relámpago retrato riqueza romero salvia satélite semáforo semilla serpiente silencioso sirena solsticio sonrisa tejado teléfono telescopio tormenta tortuga trébol universo válvula vehículo ventana verano vértice viajero violeta volcán",
].join(" ").split(" ");
const vocabulary=[...new Set(words)];

const upcomingSlots=14;
const graphSeconds=45;
const rhythmWindowMs=15000;
const drillDurationMs=30_000;

export function initFreePractice({onOpen,onClose}){
  const dialog=document.querySelector("#freePractice");
  const openButton=document.querySelector("#openFree");
  const exitButton=document.querySelector("#closeFree");
  const input=document.querySelector("#freeInput");
  const prompt=document.querySelector("#freePrompt");
  const track=document.querySelector("#freeTrack");
  const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
  const spokenWord=document.querySelector("#freeWord");
  const readyLabel=document.querySelector("#freeReady");
  const keyboard=document.querySelector(".keyboard-case");
  const keyboardHome=keyboard.parentElement;
  const afterKeyboard=keyboard.nextSibling;
  const keyboardSlot=document.querySelector("#freeKeyboard");
  const timeLabel=document.querySelector("#freeTime");
  const timeCaption=document.querySelector("#freeTimeLabel");
  const drillPanel=document.querySelector("#freeDrill");
  const drillSummary=document.querySelector("#freeDrillSummary");
  const drillButton=document.querySelector("#startFreeDrill");
  const rateLabel=document.querySelector("#freeRate");
  const countLabel=document.querySelector("#freeCompleted");
  const chartLine=document.querySelector("#freeChartLine");
  const chartArea=document.querySelector("#freeChartArea");
  const chartMax=document.querySelector("#freeChartMax");

  const title=dialog.querySelector("h1");
  const raceTrack=document.querySelector("#raceTrack");
  const racePercent=document.querySelector("#racePercent");
  const raceRecord=document.querySelector("#raceRecord");
  const raceLanes=document.querySelector("#raceLanes");
  const raceDescription=document.querySelector("#raceDescription");
  const dashboard=document.querySelector("#freeDashboard");
  const typingHint=document.querySelector(".free-word-hint");
  const spokenInstructions=document.querySelector("#freeInstructions");
  let editor=null;
  let pilots=[];
  const leagueButton=document.querySelector("#openLeague");
  let returnFocus=openButton;
  let challenge=null;
  let keystrokes="";
  let bag=[];
  let misses=new Map();
  let drillPools=[];
  let nextPool=0;
  let drillActive=false;
  let lastDrawn;
  let activeWord;
  let offset=0;
  let target=0;
  let frame=0;
  let lastFrame=0;
  let raceFrame=0;
  let previousRaceFrame=0;

  let position=0;
  let letters=[];
  let composing=false;
  let errorTimer;
  let timer;
  let started=null;
  let hits=[];
  let completed=0;
  let samples=[];
  let lastSample=0;

  function drawWord(){
    if(drillActive){
      const pool=drillPools[nextPool++%drillPools.length];
      const candidates=pool.length>1?pool.filter(word=>word!==lastDrawn):pool;
      lastDrawn=candidates[Math.floor(Math.random()*candidates.length)];
      return lastDrawn;
    }
    if(!bag.length){
      bag=vocabulary.filter(candidate=>candidate!==lastDrawn);
      for(let index=bag.length-1;index>0;index--){
        const swap=Math.floor(Math.random()*(index+1));
        [bag[index],bag[swap]]=[bag[swap],bag[index]];
      }
    }
    lastDrawn=bag.pop();
    return lastDrawn;
  }

  function wordSlot(word){
    const slot=document.createElement("span");
    const text=document.createElement("span");
    slot.className="free-word";
    text.className="free-word-text";
    text.append(...Array.from(word,character=>{
      const letter=document.createElement("span");
      letter.textContent=character;
      return letter;
    }));
    const space=document.createElement("span");
    space.className="free-space";
    slot.append(text,space);
    return slot;
  }

  function paintOffset(){
    track.style.transform=`translate3d(${-offset}px,0,0)`;
  }

  function glide(now){
    const elapsed=lastFrame?Math.min(now-lastFrame,48):1000/60;
    lastFrame=now;
    const remaining=target-offset;
    if(Math.abs(remaining)<.25){
      offset=target;
      frame=0;
      lastFrame=0;
    } else {
      offset+=remaining*(1-Math.exp(-elapsed/61));
      frame=requestAnimationFrame(glide);
    }
    paintOffset();
  }

  function keepCaretInView(){
    if(!dialog.open) return;
    const caret=editor?editor.cells[Math.min(editor.cursor,editor.cells.length-1)].element:letters[position]??activeWord.querySelector(".free-space");
    const localX=caret.getBoundingClientRect().left-track.getBoundingClientRect().left;
    target=Math.max(0,track.offsetLeft+localX-prompt.clientWidth*.5);
    if(reducedMotion.matches){
      cancelAnimationFrame(frame);
      frame=lastFrame=0;
      offset=target;
      paintOffset();
    } else if(!frame && Math.abs(target-offset)>=.25) {
      frame=requestAnimationFrame(glide);
    }
  }

  function paintActive(){
    position=0;
    prompt.classList.remove("awaiting-space");
    readyLabel.textContent="";
    activeWord.classList.add("free-active-word");
    letters=[...activeWord.querySelector(".free-word-text").children];
    spokenWord.textContent=activeWord.querySelector(".free-word-text").textContent;
    markNext();
  }

  function advanceWord(){
    activeWord.classList.remove("free-active-word");
    activeWord.querySelector(".free-space").classList.remove("current");
    activeWord=activeWord.nextElementSibling;
    if(!challenge) track.append(wordSlot(drawWord()));

    // Rebase the rail after removing words that have already left the viewport.
    const edge=prompt.getBoundingClientRect().left-prompt.clientWidth;
    const previousLeft=activeWord.getBoundingClientRect().left;
    const expired=[];
    for(let slot=track.firstElementChild;slot!==activeWord && slot.getBoundingClientRect().right<edge;slot=slot.nextElementSibling){
      expired.push(slot);
    }
    if(expired.length){
      for(const slot of expired) slot.remove();
      offset-=previousLeft-activeWord.getBoundingClientRect().left;
      paintOffset();
    }
    paintActive();
  }

  function resetTrack(){
    offset=target=0;
    paintOffset();
    const words=challenge?challenge.passage.split(" "):Array.from({length:upcomingSlots+1},drawWord);
    track.replaceChildren(...words.map(wordSlot));
    activeWord=track.firstElementChild;
    paintActive();
  }

  function markNext(){
    const letter=letters[position];
    letter.classList.add("current");
    highlightKey(letter.textContent);
    keepCaretInView();
  }

  function paintChart(){
    const maximum=Math.max(60,Math.ceil(Math.max(0,...samples.map(sample=>sample.rate))/60)*60);
    chartMax.textContent=maximum;
    const finalSecond=samples.at(-1)?.second??0;
    const firstSecond=Math.max(0,finalSecond-graphSeconds);
    const points=samples.map(({second,rate})=>[
      ((second-firstSecond)*450/graphSeconds).toFixed(2),
      (72-rate*66/maximum).toFixed(2)
    ]);
    const path=points.map(([x,y],index)=>(index?"L":"M")+x+","+y).join(" ");
    chartLine.setAttribute("d",path);
    chartArea.setAttribute("d",points.length>1?path+` L${points.at(-1)[0]},72 L${points[0][0]},72 Z`:"");
  }

  function setupRace(ghosts,playerName,live){
    const racers=[{display_name:"Tú",shipName:playerName},...ghosts.slice(0,2)];
    raceLanes.replaceChildren();
    pilots=Array.from({length:3},(_,index)=>{
      const pilot=racers[index];
      const lane=document.createElement("div");
      lane.className=index===0?"race-lane race-you":"race-lane";
      lane.classList.toggle("race-empty",!pilot);
      const label=document.createElement("span");
      label.className="race-pilot";
      label.textContent=pilot?.display_name??"Sin marca";
      label.title=label.textContent;
      const route=document.createElement("div");
      route.className="race-route";
      let carrier;
      if(pilot){
        carrier=document.createElement("span");
        carrier.className="race-position";
        const ship=document.createElement("i");
        ship.className="race-ship "+shipStyle(pilot.shipName??pilot.display_name);
        const trail=document.createElement("span");
        trail.className="race-trail";
        carrier.append(trail,ship);
        route.append(carrier);
      }
      lane.append(label,route);
      raceLanes.append(lane);
      const duration=pilot?.duration_ms;
      const splits=pilot?.splits_ms;
      const checkpoints=splits?.length===3 && splits.every((split,index)=>Number.isFinite(split)
        && split>=(splits[index-1]??0) && split<=duration)?[0,...splits,duration]:null;
      return {carrier,duration,checkpoints,id:pilot?.id,goal:0,displayed:0,progress:0,speed:0,lastAdvance:0,lastGoal:0};
    });
    raceDescription.textContent=live?"El avance de los demás pilotos se comparte en directo.":ghosts.length
      ?"Las naves rivales siguen el ritmo de sus mejores marcas."
      :"Cuando otra persona termine este reto, verás su nave aquí.";
  }

  function positionShip(pilot,progress){
    const rounded=Math.round(progress*1000)/1000;
    if(pilot.progress===rounded) return;
    pilot.progress=rounded;
    pilot.carrier.style.setProperty("--race-progress",rounded+"%");
  }

  function paintRace(now,immediate){
    const elapsed=Math.max(0,now-started);
    const delta=previousRaceFrame?Math.min(250,Math.max(1,now-previousRaceFrame)):16.7;
    previousRaceFrame=now;
    pilots[0].goal=100*challenge.typed/challenge.total;
    for(const [index,pilot] of pilots.entries()){
      if(!pilot.carrier) continue;
      const ghost=index>0 && !challenge.live;
      if(ghost && pilot.duration>0){
        pilot.goal=Math.min(100,100*elapsed/pilot.duration);
        if(pilot.checkpoints && elapsed<pilot.duration){
          const times=pilot.checkpoints;
          const next=times.findIndex(time=>time>elapsed);
          pilot.goal=25*(next-1+(elapsed-times[next-1])/(times[next]-times[next-1]));
        }
      }
      if(immediate || ghost || Math.abs(pilot.goal-pilot.displayed)<.015) pilot.displayed=pilot.goal;
      else pilot.displayed+=(pilot.goal-pilot.displayed)*-Math.expm1(-delta/72);
      positionShip(pilot,pilot.displayed);

      const advanced=Math.max(0,(pilot.goal-pilot.lastGoal)*challenge.total/100);
      if(advanced){
        const since=ghost?delta:Math.max(90,now-(pilot.lastAdvance||started));
        const rate=advanced*1000/since;
        pilot.speed+= (Math.min(15,rate)-pilot.speed)*(ghost?-Math.expm1(-delta/180):.62);
        pilot.lastAdvance=now;
      }
      const idle=Math.max(0,now-(pilot.lastAdvance||started)-320);
      const thrust=pilot.goal>=100?0:Math.min(1,pilot.speed/9)*Math.exp(-idle/210);
      pilot.lastGoal=pilot.goal;
      const power=Math.round(thrust*40);
      if(pilot.power!==power){
        pilot.power=power;
        pilot.carrier.style.setProperty("--engine-power",String(power/40));
        pilot.carrier.style.setProperty("--engine-color","hsl("+Math.round(31+185*power/40)+" 72% 70%)");
      }
    }
  }

  function updateLiveRace(competitors){
    if(!challenge?.live || !dialog.open) return;
    for(const pilot of pilots.slice(1)){
      const remote=competitors.find(entry=>entry.id===pilot.id);
      if(remote) pilot.goal=Math.min(100,100*remote.progress/challenge.total);
    }
  }

  function flyRace(now){
    raceFrame=0;
    if(!dialog.open || !challenge || reducedMotion.matches) return;
    paintRace(now,false);
    raceFrame=requestAnimationFrame(flyRace);
  }

  function refreshStats(now=performance.now()){
    const elapsed=started===null?0:Math.max(0,now-started);
    if(challenge){
      const progress=Math.round(100*challenge.typed/challenge.total)+" %";
      if(racePercent.value!==progress) racePercent.value=progress;
      if(reducedMotion.matches && started!==null) paintRace(now,true);
    }
    if(drillActive && elapsed>=drillDurationMs){
      drillSummary.textContent="¡Entrenamiento completado! "+completed+(completed===1?" palabra completa.":" palabras completas.");
      closePractice();
      return;
    }
    const seconds=drillActive?Math.ceil((drillDurationMs-elapsed)/1000):Math.floor(elapsed/1000);
    const elapsedSeconds=Math.floor(elapsed/1000);
    const hours=Math.floor(seconds/3600);
    const clock=[Math.floor(seconds/60)%60,seconds%60].map(value=>String(value).padStart(2,"0")).join(":");
    timeLabel.textContent=hours?hours+":"+clock:clock;

    hits=hits.filter(hit=>now-hit<rhythmWindowMs);
    const windowMs=Math.max(3000,Math.min(elapsed,rhythmWindowMs));
    const rate=Math.round(hits.length*60000/windowMs);
    rateLabel.textContent=rate;

    if(elapsedSeconds>lastSample){
      samples=samples.filter(sample=>elapsedSeconds-sample.second<=graphSeconds);
      samples.push({second:elapsedSeconds,rate});
      lastSample=elapsedSeconds;
      paintChart();
    }
  }

  function resetStats(){
    started=null;
    hits=[];
    completed=0;
    lastSample=0;
    samples=[{second:0,rate:0}];
    countLabel.textContent="0";
    paintChart();
    refreshStats();
  }

  function editPosition(){
    const {cells,cursor}=editor;
    const cell=cells[cursor];
    if(editor.highlighted){
      editor.highlighted.element.classList.remove("current");
      editor.highlighted.word.classList.remove("free-active-word");
    }
    editor.highlighted=cell??null;
    if(cell){
      cell.element.classList.add("current");
      cell.word.classList.add("free-active-word");
      const word=cell.word.querySelector(".free-word-text").textContent;
      if(word!==spokenWord.textContent) spokenWord.textContent=word;
    }
    typingHint.textContent=challenge.strict?"Acierta la letra marcada para avanzar.":"Retroceso para corregir las letras en rojo.";
    highlightKey(cell?.expected??"");
    keepCaretInView();
  }

  function editText(value){
    for(const character of value){
      const cell=editor.cells[editor.cursor];
      if(!cell || /[\u0000-\u001f\u007f]/u.test(character)) break;
      const correct=character===cell.expected;
      flashKey(character,correct);
      cell.element.classList.toggle("bad",!correct);
      cell.element.classList.toggle("done",correct);
      keystrokes+=character;
      if(correct || !challenge.strict) editor.cursor++;
    }
    challenge.typed=editor.cursor;
    challenge.onProgress?.(editor.cursor);
    const splits=challenge.splits;
    while(splits.length<3 && editor.cursor*4>=editor.cells.length*(splits.length+1)){
      splits.push(Math.max(0,Math.round(performance.now()-started)));
    }
    if(editor.cursor===editor.cells.length){
      input.disabled=true;
      clearInterval(timer);
      challenge.onFinish(keystrokes,splits);
      return;
    }
    editPosition();
    refreshStats();
  }

  function erase(){
    if(challenge.strict || !editor.cursor) return;
    const cell=editor.cells[--editor.cursor];
    cell.element.classList.remove("bad","done");
    keystrokes+="\b";
    challenge.typed=editor.cursor;
    editPosition();
    refreshStats();
  }

  function consume(){
    if(input.disabled) return;
    const value=input.value.normalize("NFC");
    input.value="";
    if(editor){editText(value);return;}
    for(const character of value){
      const atSpace=position===letters.length;
      if(!challenge && (atSpace?character!==" ":/\s/u.test(character))) continue;
      const now=performance.now();
      if(drillActive && started!==null && now-started>=drillDurationMs){
        refreshStats(now);
        return;
      }
      started??=now;
      const current=atSpace?activeWord.querySelector(".free-space"):letters[position];
      const expected=atSpace?" ":current.textContent;
      if(challenge) keystrokes+=character;
      const correct=character===expected;
      flashKey(character,correct);
      clearTimeout(errorTimer);
      current.classList.toggle("bad",!correct);
      if(!correct){
        if(!challenge && !drillActive && !atSpace) misses.set(expected,(misses.get(expected)??0)+1);
        errorTimer=setTimeout(()=>current.classList.remove("bad"),220);
        continue;
      }
      hits.push(now);
      if(challenge) challenge.typed++;
      current.classList.remove("current");
      current.classList.add("done");
      if(atSpace){
        countLabel.textContent=++completed;
        advanceWord();
        continue;
      }
      position++;
      if(challenge && position===letters.length && !activeWord.nextElementSibling){
        countLabel.textContent=++completed;
        input.disabled=true;

        clearInterval(timer);
        refreshStats();
        challenge.onFinish(keystrokes);
        return;
      }
      if(position===letters.length){
        prompt.classList.add("awaiting-space");
        readyLabel.textContent="Palabra completa. Pulsa Espacio.";
        activeWord.querySelector(".free-space").classList.add("current");
        highlightKey(" ");
        keepCaretInView();
      } else markNext();
    }
    refreshStats();
  }

  function resetFree(drill){
    drillActive=drill;
    lastDrawn=undefined;
    nextPool=0;
    bag=[];
    misses=new Map();
    challenge=null;
    editor=null;
    typingHint.innerHTML="<kbd>Espacio</kbd> para pasar a la siguiente";
    spokenInstructions.textContent="Escribe siguiendo el cursor y pulsa Espacio al final de cada palabra. Pulsa Esc o Volver para salir.";
    raceTrack.hidden=true;
    dashboard.hidden=false;
    input.disabled=false;
    title.textContent=drill?"Entrenamiento de teclas":"Vuelo libre";
    timeCaption.textContent=drill?"Tiempo restante":"Tiempo";
    resetStats();
    resetTrack();
    clearInterval(timer);
    timer=setInterval(refreshStats,250);
  }

  function openFree(drill){
    onOpen();
    returnFocus=drill?drillButton:openButton;
    keyboardSlot.append(keyboard);
    resetFree(drill);
    dialog.showModal();
    input.focus({preventScroll:true});
  }

  openButton.addEventListener("click",()=>openFree(false));
  drillButton.addEventListener("click",()=>openFree(true));

  function closePractice(){
    clearInterval(timer);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(raceFrame);
    frame=lastFrame=raceFrame=0;
    clearTimeout(errorTimer);
    composing=false;
    input.value="";
    keyboardHome.insertBefore(keyboard,afterKeyboard);
    dialog.close();
    onClose();
    if(!challenge && !drillActive){
      const drillKeys=[...misses].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([key])=>key);
      drillPools=drillKeys.map(key=>vocabulary.filter(word=>word.includes(key)));
      drillPanel.hidden=!drillKeys.length;
      if(drillKeys.length){
        const keys=new Intl.ListFormat("es").format(drillKeys.map(key=>key.toUpperCase()));
        drillSummary.textContent=drillKeys.length===1
          ?"La tecla "+keys+" fue la que más te costó en este vuelo."
          :"Las teclas "+keys+" fueron las que más te costaron en este vuelo.";
        returnFocus=drillButton;
      }
    }
    drillActive=false;
    returnFocus.focus({preventScroll:returnFocus!==drillButton});
  }

  exitButton.addEventListener("click",closePractice);
  dialog.addEventListener("cancel",event=>{
    event.preventDefault();
    closePractice();
  });

  new ResizeObserver(keepCaretInView).observe(prompt);
  reducedMotion.addEventListener("change",()=>{
    keepCaretInView();
    if(!dialog.open || !challenge) return;
    if(reducedMotion.matches){
      cancelAnimationFrame(raceFrame);
      raceFrame=0;
      paintRace(performance.now(),true);
    }else if(!raceFrame){
      previousRaceFrame=0;
      raceFrame=requestAnimationFrame(flyRace);
    }
  });
  prompt.addEventListener("click",()=>input.focus({preventScroll:true}));
  input.addEventListener("compositionstart",()=>{composing=true;});
  input.addEventListener("compositionend",()=>{composing=false;consume();});
  input.addEventListener("input",event=>{if(!composing && !event.isComposing) consume();});
  input.addEventListener("beforeinput",event=>{
    if(editor && event.inputType==="deleteContentBackward" && !event.isComposing){event.preventDefault();erase();return;}
    if(event.inputType==="insertFromPaste" || event.inputType==="insertFromDrop") event.preventDefault();
  });
  input.addEventListener("paste",event=>event.preventDefault());
  input.addEventListener("keydown",event=>{
    if(event.isComposing) return;
    if(editor && event.key==="Backspace"){event.preventDefault();erase();return;}
    if(event.key==="Enter"){event.preventDefault();return;}
    if(event.repeat) event.preventDefault();
  });
  function startChallenge(attempt,details,trigger,onFinish){
    drillActive=false;
    timeCaption.textContent="Tiempo";
    onOpen();
    returnFocus=trigger.isConnected?trigger:leagueButton;
    keyboardSlot.append(keyboard);
    challenge={passage:attempt.passage,total:Array.from(attempt.passage).length,typed:0,splits:[],strict:details.strictRace===true,live:details.live===true,onProgress:details.onProgress,onFinish};
    editor=null;
    previousRaceFrame=0;
    setupRace(attempt.ghosts??[],details.playerName,challenge.live);
    dashboard.hidden=true;
    raceTrack.hidden=false;
    raceRecord.textContent=details.recordLabel??"";
    raceRecord.hidden=!details.recordLabel;
    keystrokes="";
    title.textContent=details.title;
    typingHint.innerHTML="<kbd>Espacio</kbd> para pasar a la siguiente";
    input.disabled=false;
    resetStats();
    resetTrack();
    clearInterval(timer);
    dialog.showModal();
    if(Number.isInteger(details.level)){
      activeWord.classList.remove("free-active-word");
      letters[0]?.classList.remove("current");
      const cells=[...track.children].flatMap((word,index,words)=>{
        const elements=[...word.querySelector(".free-word-text").children];
        if(index<words.length-1) elements.push(word.querySelector(".free-space"));
        return elements.map(element=>({element,word,expected:element.textContent||" "}));
      });
      editor={cells,cursor:0,highlighted:null};
      spokenInstructions.textContent=challenge.strict
        ?"Acierta la tecla marcada para avanzar. El resultado se enviará al terminar."
        :"Escribe el texto. Usa Retroceso para corregir errores. El resultado se enviará al terminar.";
      editPosition();
    }
    // Visual playback starts on this device. Supabase measures the scored attempt.
    started=performance.now();
    if(!reducedMotion.matches) raceFrame=requestAnimationFrame(flyRace);
    timer=setInterval(refreshStats,250);
    input.focus({preventScroll:true});
  }

  return {dialog,startChallenge,closePractice,updateLiveRace};
}
