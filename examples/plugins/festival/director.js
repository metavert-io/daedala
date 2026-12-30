import {hookAt} from './hooks.js';
import {findThemes,themeCue} from './memory.js';
import {ending,finishAt,minimumSpan} from './finale.js';
import {screenScore,screensAt} from './screens.js';
import {crowdScore} from './encore.js';
import {lightScore,lightingAt} from './lighting.js';
import {Hz,clamp} from './music.js';
export function rng(seed){
 let h=seed|0;
 return ()=>{let x=h=h+0x6D2B79F5|0;x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296};
}
const looks=[
 // primary, counterpoint, finale, portal graphics, decorative wings, laser scans, spectaculars
 ['Parallax','46eaff','9551ff','ff7741',[0,3,5],[0,5,3],[0,2,3],['Tide','Unfold','Fireworks']],
 ['Solstice','ff782d','ff2766','fff18c',[2,4,1],[2,1,4],[3,4],['Flame','Eclipse','Fountains']],
 ['Abyss','35ffc6','196bff','afffde',[1,5,6],[6,1,0],[2,1],['Rain','Tide','Drones']],
 ['Orchid','ff5ccf','5526ff','58ffc7',[4,6,2],[6,4,3],[1,4,0],['Bloom','Unfold','Drones']],
 ['Obsidian','f4f7ff','fc2723','ff982b',[3,0,7],[7,3,0],[3,0],['Eclipse','Flame','Unfold']],
 ['Daybreak','62abff','ff996c','ffe7b9',[5,2,1],[1,5,6],[1,3],['Rain','Bloom','Fireworks']],
 ['Verdigris','baff46','00a7a8','ffb352',[6,0,4],[4,6,1],[4,2],['Tide','Bloom','Fountains']],
 ['Vesper','beb0ff','474bff','ff5a99',[7,1,3],[5,7,2],[2,4],['Drones','Rain','Eclipse']]
];
export const motifs=['Orbit','Silk','Corona','Vault','Iris','Strata','Coral','Crystal'];
const smooth=x=>clamp(x)**2*(3-2*clamp(x));
function shuffle(a,r){a=a.slice();for(let j=a.length-1;j>0;j--){const k=Math.floor((j+1)*r());[a[k],a[j]]=[a[j],a[k]]}return a}
export function arrange(map,edition=0){
 const {seed,tone,bpm,confidence,beats,duration}=map;
 const soft=confidence<.21||tone.low<.19;
 const pool=soft?[2,5,7,3]:tone.low>.58?[0,1,4,6]:tone.high>.26?[3,6,0,1]:[5,2,7,4];
 const options=pool.concat(looks.map((_,i)=>i).filter(i=>!pool.includes(i)));
 const id=options[((seed%4)+edition*3)%8],r=rng(seed+edition*7817);
 const [name,...spec]=looks[id],palette=spec.slice(0,3);
 const [faces,wings,patterns,bank]=spec.slice(3);
 const effects=shuffle(bank,r);
 // Rotate a guest effect into some arrangements. Its placement follows the
 // energy of this particular recording, without borrowing the whole palette.
 if(((seed>>>9)+edition)%3===0){
  const guests=(soft?['Bloom','Drones','Rain','Tide','Eclipse']:['Fireworks','Tide','Unfold','Bloom','Flame','Fountains']).filter(e=>!bank.includes(e));
  effects[(seed>>>17)%3]=guests[(seed>>>12)%guests.length];
 }
 const finale=ending(map,soft);
 const span=Math.min(15,Math.max(7,duration*.3),18*60/bpm+4);
 // Leave room for the onset adjustment in lightScore. Reserve enough
 // time for the selected effect even if a better earlier pickup appears.
 const room=at=>Math.min(span,finale.end-at-.06);
 const picks=[];
 const potential=map.events.map(x=>{
  // Prioritize contrasts approached through a sparsely voiced bar.
  const i=Math.round(x.at*Hz);
  const low=map.lanes[0].slice(Math.max(0,i-2*Hz),i);
  const quiet=low.filter(x=>x<30).length/Hz;
  // A broad rise score can peak after the musical attack. Look back
  // less than a beat for the first transient following a quiet bass lane.
  let at=x.at;
  if(confidence>.2){
   const candidate=beats.filter(t=>t>=at-.75*60/bpm&&t<=at+.035).at(-1);
   if(candidate!=null){
    const k=Math.floor(candidate*Hz);
    const punch=Math.max(...map.lanes[0].slice(k,k+5))-Math.min(...map.lanes[0].slice(Math.max(0,k-5),k));
    if(punch>32)at=candidate;
   }
  }
  return {...x,at,merit:x.weight+.29*quiet};
 }).sort((a,b)=>b.merit-a.merit);
 const budget=Math.min(3,1+Math.floor(duration/76));
 for(const e of potential){
  if(e.at<Math.min(7,duration*.18)||e.at>duration-.8||e.weight<.14||e.rise<.12)continue;
  if(picks.some(x=>Math.abs(x.at-e.at)<Math.min(29,duration*.26)))continue;
  picks.push(e);if(picks.length>=budget)break;
 }
 picks.sort((a,b)=>a.at-b.at);
 // Each reveal belongs to a single passage and each family sits out other sets.
 const reveals=[];
 for(const [i,e] of picks.entries()){
  // Never move an established hit just to spend the last slot. If the
  // ending cuts it off, keep the musical light cue alone.
  const effect=effects[i];
  if(room(e.at)>=minimumSpan[effect])
   reveals.push({...e,effect,length:Math.min(span,finale.end-e.at)});
 }
 const lighting=lightScore(map,reveals,edition,soft).filter(c=>
  c.at<finale.end-.12&&(c.at<finale.start||c.kind==='break'));
 for(const e of reveals){
  const cue=lighting.find(c=>c.effect===e.effect);
  if(cue){e.at=cue.at;e.length=Math.min(e.length,finale.end-e.at)}
 }
 const screens=screenScore(map,lighting,edition,soft);
 const crowd=crowdScore(map,lighting,screens,edition,soft);
 const themes=findThemes(map);
 screens.reprise=themeCue(themes,screens.chapters,reveals,crowd,finale.start);
 const sections=[],cuts=[];
 const symmetry=4+((seed>>>4)%7),phase=r()*6.283;
 const scan=shuffle(patterns,r).slice(0,2),motif=shuffle(faces,r);
 let t=0,i=0;
 while(t<duration){
  const bars=soft?8:[4,6,8][Math.floor(r()*3)];
  const atBeat=beats.findIndex(b=>b>=t-.01);
  let end=atBeat>=0?beats[atBeat+bars*4]||duration:duration;
  const next=map.events.filter(e=>e.at-t>5&&Math.abs(e.at-end)<2).sort((a,b)=>b.weight-a.weight)[0];
  if(next&&next.at<finale.end-3)end=next.at;
  const edge=lighting.find(c=>Math.abs(c.at-end)<1.45&&c.at-t>5);
  if(edge&&end<duration-1)end=edge.at;
  end=Math.min(duration,Math.max(t+3,end));
  if(end>finale.end-3)end=duration;
  const act=Math.floor(3*t/duration);
  const face=i%3===0?motif[0]:motif[1+((i+act)%2)];
  const wing=wings[(i+Math.floor(3*r()))%3];
  const laser=i%4===2||soft&&i%3!==1?-1:scan[(i+act)%2];
  const move=soft?i%3:Math.floor(4*r());
  const cue=['Chase','Fold','Ripple','Lift','Negative','Mirror','Halo','Sweep'][(i*5+(seed>>>7))%8];
  sections.push({t,end,face,wing,laser,move,cue,act});
  t=end;i++;
 }
 const startSide=r()<.5?-1:1;
 for(let j=0;j<sections.length;j++){
  const s=sections[j],length=s.end-s.t;
  // A quiet or unmeasured section may last half a minute. Give the
  // camera its own cadence while retaining the slower lighting sequence.
  const count=soft?Math.max(1,Math.round(length/7.5)):length>10&&r()>.21?2:1;
  const edges=[s.t];
  for(let k=1;k<count;k++){
   const middle=s.t+length*k/count;
   const beat=beats[index(beats,middle)],after=beats[index(beats,middle)+1];
   const splice=beat==null?middle:after!=null&&after-middle<middle-beat?after:beat;
   if(splice>edges.at(-1)+2.5&&splice<s.end-2.5)edges.push(splice);
  }
  edges.push(s.end);
  for(let k=0;k<edges.length-1;k++){
   const t=edges[k],end=edges[k+1];
   const wide=reveals.some(e=>e.at>=t-(e.effect==='Tide'?e.length:4.2)&&e.at<end+.65);
   let mode=wide||!t?0:[1,2,3,4,0,1,3,5][Math.floor(r()*8)];
   if(!wide&&cuts.at(-1)?.mode===mode)mode=(mode+1)%5;
   if(map.ambient&&t&&end<duration){
    // Open with a booth visit, then vary its position and leave some
    // phrases to the wider cameras.
    const visit=j===0?1:1+((seed>>>(j%24))%Math.max(1,count-1));
    if(k===visit&&count>=3&&j%3!==2)mode=5;
    else if(mode===5||mode===cuts.at(-1)?.mode)mode=cuts.at(-1)?.mode===3?1:3;
   }
   // Keep the fixtures in view through the preparation and first two beats.
   if(lighting.some(c=>c.power>.65&&c.at-c.lead<end&&c.at+c.period*2>t)){
    if(mode===5||mode===2||mode===4)mode=0;
   }
   if(screens.chapters.slice(1).some(c=>c.at-c.lead<end&&c.at+8>t))mode=0;
   if(crowd&&crowd.at<end&&crowd.at+crowd.length>t)mode=crowd.kind==='balls'?3:0;
   // Keep the word legible through a solo or the first beats of a wide
   // entrance. Retain the flyover and side shots between these moments.
   if(screens.typography?.cues.some(c=>c.at<end&&c.end>t&&
    (c.styleId===4||c.wide&&(mode===2||mode===4||mode===5))))mode=0;
   const memory=screens.reprise;
   if(memory&&[memory.source,memory.at].some(at=>at<end&&at+8>t))mode=0;
   if(end===duration)mode=0;
   if(mode===5&&end-t>5){
    cuts.push({t,end:t+4,mode,side:startSide});
    cuts.push({t:t+4,end,mode:4,side:-startSide});
   }else cuts.push({t,end,mode,side:cuts.length%2?-startSide:startSide});
  }
 }
 return {edition,id,seed,name,palette,symmetry,phase,soft,sections,cuts,reveals,lighting,screens,crowd,finale};
}
function index(a,t,key=x=>x){
 let l=0,h=a.length;
 while(l<h){const m=(l+h)>>1;if(key(a[m])<=t)l=m+1;else h=m}
 return Math.max(0,l-1);
}
export function sample(map,show,t,calm=false){
 const {sections,cuts,reveals}=show;
 const sec=index(sections,t,x=>x.t),s=sections[sec];
 let cut=cuts[index(cuts,t,x=>x.t)];
 // Preserve the full shot around a lyric accent, including its lead-in.
 if(cut.mode&&show.hooks?.some(b=>b.at<cut.end&&b.end>cut.t&&
  ([2,4,5].includes(cut.mode)||b.lines.some(c=>c.phrase&&c.at<cut.end&&c.end>cut.t))))
  cut={...cut,mode:0};
 const i=Math.min(Math.floor(t*Hz),map.notes.length-1),j=index(map.beats,t),at=map.beats[j]||0;
 const phase=(t-at)/((map.beats[j+1]??at+60/map.bpm)-at);
 const lights=lightingAt(map,show.lighting,t,calm);
 const beat=j+phase;
 const grid=Math.exp(-6*Math.max(0,phase))*map.confidence;
 const hit=calm?grid:Math.max(grid*.34,lights.kick,.61*lights.spark);
 const [bass,mid,air,tick,level]=map.lanes.map((x,l)=>{
  let v=0,count=0;const n=calm?22:[4,6,3,2,9][l];
  for(let k=0;k<n;k++){v+=x[Math.max(0,i-k)]||0;count++}return v/count/255;
 });
 const reveal=reveals.find(e=>t>=e.at-4&&t<e.at+e.length);
 const age=reveal?t-reveal.at:-10;
 let revealBeat=0;
 if(reveal){
  const k=index(map.beats,reveal.at),base=map.beats[k]||0;
  revealBeat=beat-k-(reveal.at-base)/((map.beats[k+1]??base+60/map.bpm)-base);
 }
 const build=age<0?smooth((age+4)/4):0;
 const opening=reveal?smooth(age*1.7)*smooth((reveal.length-age)*.28):0;
 const impact=age>=0?Math.exp(-age*1.6):0;
 const dim=(1-(calm?.24:.46)*build*build)*(1-.55*lights.dip);
 const progress=(t-s.t)/(s.end-s.t);
 const surprise=smooth((progress-.53)*6)*smooth((.98-progress)*8);
 const force=(calm?.22:1)*(.36*bass+.49*hit+.15*tick);
 const energy=clamp(.13+.72*level+.25*opening+.18*force);
 const finish=finishAt(show.finale,t,calm);
 const intro=smooth(t/Math.min(9,map.duration*.22));
 const quiet=clamp(.32+1.1*level)*(.33+.67*intro);
 const intensity=dim*(energy+.10+Math.max(impact*(calm?.1:.46),lights.punch*.49))*quiet;
 const screen=screensAt(map,show.screens,t,beat,calm);
 const hook=hookAt(show.hooks,t,calm);
 if(hook){
  // An interlude replaces the text layer completely. Ineligible lines
  // have neither a type cue nor a fallback title to leak onto the wall.
  Object.assign(screen,{hook,type:hook.type,id:hook.word?4:9+hook.symbol,
   name:hook.type?.cue.phrase?'Lyrics':hook.word?'Hook':'Light motif',echo:0,theme:null,wave:-1,burst:0,
   panorama:hook.type?.cue.wide||!hook.word?1:0,focus:.86,age:hook.age,
   progress:hook.phase,gain:screen.gain*hook.gain});
 }
 const celebration=!calm&&show.crowd&&t>=show.crowd.at&&t<show.crowd.at+show.crowd.length?show.crowd:null;
 return {screen,celebration,finish,t,show,s,sec,cut,lights,reveal,revealBeat,age,build,opening,impact,progress,surprise,bass,mid,air,tick,level,force,energy,intensity,beat,hit,note:map.notes[i]/11,calm};
}
