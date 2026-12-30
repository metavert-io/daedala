import {clamp} from './music.js';

// The hyphens are art direction marks. They group letters into beats for
// the Relay treatment and never appear on screen.
export const lexicon={
 Voltage:`VOLT-AGE IG-NITE RI-OT O-VER-DRIVE LIVE-WIRE FER-AL SPARKS RE-COIL TRANS-IT
 HIGH-ER BURN BREAK-OUT AM-PLI-FY ROAR TUR-BO RED-LINE RUST SCORCH TORQUE
 LEATH-ER STOMP REB-EL GRIT FLINT CLUTCH RA-ZOR STRIKE HEAT FORGE
 RAW WIRED THROT-TLE STEEL MET-AL AN-VIL CHROME DI-ES-EL HOWL
 CON-CRETE FLARE CATCH LOUD RUM-BLE THUN-DER STRUT KICK BACK-FIRE BLITZ`,
 Ascent:`AS-CEND IN-FI-NITE A-WA-KEN BE-YOND SKY-WARD RISE UN-FOLD WILD-FIRE
 GOLD-EN RA-DI-ANT BRIGHT FREE-DOM LIFT HAL-O CLIMB UN-BOUND UP-WARD
 DAW-NING ELSE-WHERE SUN-RISE BLOOM AL-IVE E-TER-NAL PROM-ISE GLIDE
 WINGS O-PEN SHINE SPIR-IT A-LIGHT BREAK-FREE DREAM RE-LEASE SUM-MIT
 LIGHT FEATH-ER LEAP FLY CAR-RY ON-WARD SOAR LEV-I-TATE A-PEX AIR-BORNE
 HIGH FLIGHT A-RISE WON-DER`,
 Shadow:`VOID FRAC-TURE DIS-TORT A-BYSS E-CLIPSE NOIR VEIL VAULT LOW-LIGHT
 NAV-Y PHAN-TOM BUR-IED RIFT ON-YX SIL-HOU-ETTE DUSK HUSH COLD STATIC
 AF-TER DARK-ER SHAD-OW IN-KY BE-LOW MID-NIGHT SE-CRET SMOKE SINK
 EX-IT TRACE GHOST FAD-ED SHADE BLIND UN-SEEN HIDE SHIV-ER DEEP
 CIPH-ER SUB-MERGE UN-DER CUT BLACK-OUT GRAIN FALL GLASS ASH MASK`,
 Drift:`BREATHE DRIFT DIS-TANT STAY SOFT-LY A-WAY STILL SLOW MO-TION PAUSE
 FLOW HAZE REM-NANT WIND ECH-O WA-TER FOG WHIS-PER QUI-ET TIDE
 MIST MOON-LIT FLOAT AL-MOST FAR-THER SLEEP FEEL MEM-O-RY LOST
 SOON FAINT AF-TER-GLOW RE-TURN WARMTH DIVE RAIN THREAD VEL-VET
 MORN-ING WAVE EASE WAIT FADE TIME O-CEAN SILK BLUE RE-VER-IE`,
 Friction:`RUP-TURE MU-TATE COL-LAPSE RE-LOAD PRES-SURE BREAK SHRED CIR-CUIT
 RE-WIND KIN-ET-IC SURGE DIS-RUPT GLITCH CRUSH PAN-IC VOR-TEX SCRAM-BLE
 IM-PACT RE-SET FRIC-TION WIPE DIS-TANCE RE-ACT COR-RODE SWARM SLICE
 RE-WIRE PAR-A-SITE DE-CAY DROP RUSH TRA-CER JOLT CRACK DRIVE
 SYN-APSE SPIN COM-PRESS SHAKE SHOCK TREM-OR HA-VOC FORCE SPEED
 RE-FLEX CHA-OS O-VER-LOAD TWIST SHORT-CUT`,
 Radiance:`PRISM LUM-EN COL-OR FOCUS CHRO-MA RE-FRACT DIA-MOND AM-BER
 FLASH GLIM-MER SPEC-TRUM MIR-ROR GLINT NE-ON SA-TIN FLUX IR-IS
 STROBE GLOW DAY-LIGHT ARC HUE SAT-U-RATE EM-BER CRYS-TAL LIME
 FILM TINT FIRE A-QUA LIGHT-NING VIV-ID POL-AR FLAME PEARL
 SHIM-MER LU-CID FROST CAN-DY VER-MIL-ION OP-TIC LENS GLARE MAG-MA
 OP-AL COP-PER SCAR-LET PALE`,
 Orbit:`OR-BIT SO-LAR STAR-LIGHT A-LIGN COM-ET AU-RO-RA GRAV-I-TY
 NOV-A A-STRAL AP-HEL-ION RO-TATE SKY I-ON STAR-DUST PAR-AL-LAX
 IN-FLOW ZE-NITH RINGS IN-TO DEEP-ER PUL-SAR VE-LOC-I-TY
 COS-MIC GA-LAX-Y IN-NER PLAN-ET OUT-ER SEV-EN NORTH TWIN
 NIGHT-FALL SPACE IN-SIDE A-ROUND E-QUA-TOR HOR-I-ZON MOON CRAT-ER
 LAUNCH PHASE FAR NEB-U-LA A-PO-GEE RA-DI-O A-STER-OID MAG-NET`,
 Together:`MOVE HEART-BEAT TO-GETH-ER JUMP CLOS-ER A-GAIN COME ON-CE
 ALL NOW HERE RAISE HANDS UN-ION HOLD RUN FEET SING ROLL
 LIST-EN CROWD ROOFTOP YES ONE MORE MAKE LOUD-ER LOVE SHOUT
 VOIC-ES UN-ITE REACH TURN PULSE IN-HALE EX-HALE RE-PEAT
 STEP ONE-NESS GET-A-WAY HIGH-LIGHT WATCH LINK STAND SWAY WILD UNITY`
};
for(const key of Object.keys(lexicon))lexicon[key]=lexicon[key].split(/\s+/);
export const treatments=['Monument','Relay','Afterimage','Stardust','Silhouette'];
const clean=s=>s.replaceAll('-','');
function random(seed){
 let h=seed>>>0;
 return n=>{
  h=(Math.imul(1664525,h)+1013904223)>>>0;
  return Math.floor(n*h/4294967296);
 };
}
function shuffle(items,pick){
 const a=items.slice();
 for(let i=a.length-1;i>0;i--){const j=pick(i+1);[a[j],a[i]]=[a[i],a[j]]}
 return a;
}
function character(map,soft){
 const {low,high,contrast}=map.tone;
 if(soft)return 'Drift';
 if(map.bpm>=155&&low>.45)return 'Friction';
 if(high>.33&&low>.44)return 'Voltage';
 if(high<.155)return contrast>.6?'Orbit':'Drift';
 if(low>.73)return 'Shadow';
 if(map.bpm>=120&&contrast>.52)return 'Ascent';
 return high>.23?'Radiance':'Together';
}
const styles={
 Voltage:[0,1,4,2],Ascent:[3,0,2,1],Friction:[1,2,0,4],Shadow:[4,2,3,0],
 Orbit:[3,4,0,2],Radiance:[2,0,1,3],Drift:[3,4,2],Together:[1,0,2,3]
};
const neighbours={
 Voltage:['Friction','Together','Shadow'],Ascent:['Radiance','Orbit','Together'],
 Friction:['Voltage','Shadow','Radiance'],Shadow:['Drift','Friction','Orbit'],
 Orbit:['Drift','Ascent','Radiance'],Radiance:['Orbit','Ascent','Voltage'],
 Drift:['Orbit','Shadow','Ascent'],Together:['Voltage','Radiance','Ascent']
};
const beatsUntil=(beats,t)=>{
 let l=0,r=beats.length;
 while(l<r){const m=(l+r)>>1;if(beats[m]<t)l=m+1;else r=m}
 return l;
};

export function typeScore(map,chapter,lighting,edition=0,soft=false,avoid=new Set()){
 if(!chapter)return null;
 const {beats,seed,bpm}=map;
 const pick=random(seed^Math.imul(edition+1,0x9e3779b9));
 const mood=character(map,soft),others=shuffle(neighbours[mood],pick);
 const family=edition%3===0?mood:others[0];
 const accent=family===mood?others[0]:mood;
 const subset=[styles[family][0],...shuffle(styles[family].slice(1),pick).slice(0,2)];
 const groups=[family,accent,...shuffle(Object.keys(lexicon).filter(g=>g!==family&&g!==accent),pick)];
 const decks=groups.map(g=>shuffle(lexicon[g],pick));
 const used=new Set(),cues=[];
 function draw(primary,split){
  const order=groups.map((_,i)=>i);
  if(!primary)[order[0],order[1]]=[1,0];
  for(const group of order){
   const word=decks[group].find(w=>!used.has(w)&&!avoid.has(clean(w))&&(!split||w.includes('-')));
   if(word)return word;
  }
  if(split)return draw(primary,false);
  return null;
 }
 let at=chapter.at,last=-1,solo=false,cycle=0;
 while(at<chapter.end){
  const index=cues.length;
  const nextChoices=subset.filter(k=>k!==last&&(k!==4||!solo));
  const style=!index?subset[0]:nextChoices[pick(nextChoices.length)]??0;
  let token=draw(index%3!==2,style===1);
  // Even a long mix exhausts a deck only after hundreds of distinct words.
  if(!token){
   const keep=cues.slice(-32).map(c=>c.parts.join('-'));
   used.clear();keep.forEach(k=>used.add(k));cycle++;
   token=draw(true,style===1);
   if(!token)throw Error("No available display words");
  }
  const period=60/bpm,anchor=beatsUntil(beats,at-.08);
  const count=soft?16:style===4?8:[8,12,16][pick(3)];
  let end=beats[anchor+count]??at+count*period;
  const edge=lighting.find(l=>l.kind==='return'&&l.at-at>2.35&&l.at<=end+.55&&l.power>.62);
  if(edge)end=edge.at;
  if(end<=at+.5)end=at+count*period;
  if(chapter.end-end<2.35)end=chapter.end;
  const parts=token.split('-');
  const styleId=style===1&&parts.length<2?0:style;
  // Relay boundaries follow actual beats, even across a tempo change.
  const taps=parts.map((_,i)=>!i?at:beats[anchor+i]??at+i*period);
  const wide=styleId===0||styleId===1||styleId===3&&pick(3)===0;
  cues.push({at,end,word:clean(token),parts,taps,wide,style:treatments[styleId],styleId,cycle});
  last=styleId;solo||=styleId===4;
  used.add(token);at=end;
 }
 return {family,accent,cues};
}

export function typeAt(plan,t,calm=false){
 if(!plan)return null;
 const list=plan.cues;
 let l=0,r=list.length;
 while(l<r){const mid=(l+r)>>1;if(list[mid].at<=t)l=mid+1;else r=mid}
 const cue=list[l-1];
 if(!cue||t>=cue.end)return null;
 const age=t-cue.at,left=cue.end-t;
 const part=cue.taps.findLastIndex(v=>v<=t);
 const amount=clamp((t-cue.taps[part])/.125);
 // Ease the mechanical wings between cues over both sides of the cut.
 const blend=dt=>{const x=clamp(.5+dt/(calm?1.75:.96));return x*x*(3-2*x)};
 let wall=Number(cue.wide);
 if(l>=2)wall+=(Number(list[l-2].wide)-Number(cue.wide))*(1-blend(age));
 if(l<list.length)wall+=(Number(list[l].wide)-Number(cue.wide))*(1-blend(left));
 const span=calm?.68:cue.styleId===3?.72:.30;
 return {cue,part,amount,age,left,wall,phase:age/(cue.end-cue.at),
  enter:clamp(age/span),exit:clamp(left/span),calm};
}

// Reserve actual words, never audio or filenames. Revisiting an edition
// restores its original score. Keep the cache bounded for long sessions.
export function typeSession(){
 const history=new Map(),recent=[];
 return (map,show)=>{
  const plan=show.screens.typography;
  if(!plan)return show;
  const key=map.seed+'-'+show.edition;
  let chosen=history.get(key);
  if(!chosen){
   const avoid=new Set(recent.flatMap(list=>list.cues.slice(-80).map(c=>c.word)));
   chosen=plan.cues.some(c=>avoid.has(c.word))?
    typeScore(map,show.screens.chapters.find(c=>c.id===4),show.lighting,show.edition,show.soft,avoid):plan;
   history.set(key,chosen);
   if(history.size>32)history.delete(history.keys().next().value);
  }
  if(recent[0]!==chosen){recent.unshift(chosen);recent.length=Math.min(2,recent.length)}
  return chosen===plan?show:{...show,screens:{...show.screens,typography:chosen}};
 };
}
