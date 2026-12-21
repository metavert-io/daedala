import {Hz,clamp} from './music.js';

// Compare the distribution of pitch classes *in order*, a beat at a time.
// Normalize the profile so a quieter verse can return as a louder chorus.
const span=16;
function profiles({beats,notes,lanes}){
 const [low,mid,,,level]=lanes;
 return beats.slice(1).map((end,i)=>{
  const a=Math.round(beats[i]*Hz),b=Math.min(notes.length,Math.round(end*Hz));
  const v=new Float64Array(12);
  let energy=0,bass=0;
  for(let j=a;j<b;j++){
   v[notes[j]]+=mid[j];energy+=level[j];bass+=low[j];
  }
  const norm=Math.hypot(...v)||1;
  const peak=Math.max(...v),pc=v.indexOf(peak);
  for(let k=0;k<12;k++)v[k]/=norm;
  return {v,pc,strength:v[pc],level:energy/Math.max(1,b-a)/255,bass:bass/Math.max(1,b-a)/255};
 });
}
function similarity(p,a,b){
 let pitch=0,gap=0;
 for(let j=0;j<span;j++){
  const x=p[a+j],y=p[b+j];
  for(let k=0;k<12;k++)pitch+=x.v[k]*y.v[k];
  gap+=Math.abs(x.level-y.level)+Math.abs(x.bass-y.bass);
 }
 return (pitch-.08*gap)/span;
}
function distinct(p,i){
 const used=new Set();
 let count=0,changes=0;
 for(let k=i;k<i+span;k++){
  const x=p[k];
  if(x.strength<.61||x.level<.1)continue;
  used.add(x.pc);count++;
  if(k>i&&x.pc!==p[k-1].pc)changes++;
 }
 return used.size>=3&&changes>=4&&count>=12;
}
const round=v=>+v.toFixed(4);
export function findThemes(map){
 if(!map.notes||!map.lanes||map.confidence<.32||map.beats.length<3*span+1)return [];
 const p=profiles(map),{beats}=map;
 const result=[],last=p.length-span;
 // Bound the comparison work on long DJ mixes. Keep beat-level precision
 // at the return even when the source search uses a coarser stride.
 const step=Math.max(1,Math.ceil(last/600));
 const possible=p.map((_,i)=>i<=last&&distinct(p,i));
 for(let a=0;a<=Math.min(last-2*span,Math.floor(last*.62));a+=step){
  if(!possible[a])continue;
  let best=0,pick;
  for(let b=a+span*2;b<=last;b++){
   if(!possible[b]||beats[b]-beats[a]<Math.min(24,map.duration*.48))continue;
   const sim=similarity(p,a,b);
   if(sim<.76||sim<best-.04)continue;
   // Compare to a displaced copy. A held chord or a static texture can
   // match almost any alignment. Demand a contrasting passage in between.
   const baseline=(similarity(p,a,b-1)+similarity(p,a,b-3)+similarity(p,a,b-5))/3;
   if(sim-baseline<.135)continue;
   let changed=false;
   for(let j=a+span;j<=b-span;j+=span){
    if(sim-similarity(p,a,j)>.19){changed=true;break}
   }
   if(!changed)continue;
   let contrast=0;
   for(let j=a+span;j<=b-span;j+=Math.max(4,Math.ceil((b-a)/32))){
    const near=Math.max(...[0,1,2,3].map(d=>similarity(p,a,Math.min(last,j+d))));
    contrast=Math.max(contrast,sim-near);
   }
   if(contrast<.24)continue;
   const weight=sim+.08*contrast+.035*(b-a)/p.length;
   if(weight>best){
    best=weight;
    pick={source:beats[a],at:beats[b],length:round(beats[b+span]-beats[b]),
     sourceLength:round(beats[a+span]-beats[a]),similarity:round(sim),contrast:round(contrast),
     notes:p.slice(a,a+span).map(x=>x.pc),weight:round(weight)};
   }
  }
  if(pick)result.push(pick);
 }
 const matches=[];
 for(const m of result.sort((a,b)=>b.weight-a.weight)){
  if(matches.every(x=>Math.abs(x.at-m.at)>=m.length&&Math.abs(x.source-m.source)>=m.sourceLength))matches.push(m);
  if(matches.length===10)break;
 }
 return matches;
}

export function themeCue(themes,chapters,reveals,crowd,finish){
 const atChapter=t=>chapters.find(c=>t>=c.at&&t<c.end);
 const clear=(t,len)=>t>1.5&&t+len<finish-1&&
  chapters.slice(1).every(c=>c.at+c.period*12<t||c.at-c.lead>t+len)&&
  reveals.every(e=>e.at+e.length<t||e.at-3>t+len)&&
  (!crowd||crowd.at+crowd.length<t||crowd.at-1>t+len);
 const candidates=themes.filter(m=>clear(m.at,m.length)&&clear(m.source,m.sourceLength));
 const score=m=>m.weight+(atChapter(m.at)?.id!==atChapter(m.source)?.id ? .08 : 0);
 const best=candidates.sort((a,b)=>score(b)-score(a))[0];
 return best?{...best,id:atChapter(best.source).id,name:'Theme return'}:null;
}

const ease=x=>clamp(x)**2*(3-2*clamp(x));
export function themeAt(cue,t,calm){
 if(!cue)return null;
 const repeat=t>=cue.at,start=repeat?cue.at:cue.source,length=repeat?cue.length:cue.sourceLength;
 if(t<start||t>=start+length)return null;
 const phase=(t-start)/length;
 const gain=ease((t-start)/(calm?1.8:.85))*ease((start+length-t)/1.24);
 return {repeat,phase,gain:gain*(calm?.52:1),notes:cue.notes};
}
