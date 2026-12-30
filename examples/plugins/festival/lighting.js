import {Hz,clamp} from './music.js';

const smooth=x=>clamp(x)**2*(3-2*clamp(x));
const round=x=>Math.round(x*10000)/10000;

// Contrast at several time scales separates a change of arrangement from a single
// drum hit. Use the local pulse only for window lengths, never to quantize a hit.
export function transitions(map){
 if(!map.lanes)return [];
 const {lanes,beats,duration}=map,n=lanes[0].length;
 const [low,mid,top,,level]=lanes.map(a=>{
  const sum=new Float64Array(n+1);
  for(let k=0;k<n;k++)sum[k+1]=sum[k]+a[k]/255;
  return (l,h)=>{
   l=Math.max(l,0);h=Math.min(h,n);
   return (sum[h]-sum[l])/Math.max(1,h-l);
  };
 });
 const changes=[];
 let j=0;
 for(let k=8;k<n-8;k++){
  const at=k/Hz;
  while(j+1<beats.length&&beats[j+1]<=at)j++;
  const period=beats[j+1]-beats[j]||60/map.bpm;
  const w=Math.max(8,Math.round(Hz*period));
  const delta=(a,l)=>a(k,k+l)-a(k-l,k);
  const change=a=>.56*delta(a,2*w)+.44*delta(a,4*w);
  const bass=change(low),air=change(top),body=change(mid),vol=change(level);
  const step=.61*bass+.39*vol;
  const treble=.7*air+.3*body;
  const edge=.55*delta(low,Math.round(.62*w))+.45*delta(level,Math.round(.62*w));
  // Favour positions at the start of the audible attack, including pickups
  // between grid beats. Don't mistake the kick's tail for a new downbeat.
  const sign=Math.sign(step);
  const impact=clamp((delta(low,4)*.7+delta(level,4)*.3)*sign*2);
  const sharp=lanes[3][k]/255;
  const strength=Math.abs(step)+.22*Math.abs(air)+.13*Math.abs(body)
    +.22*clamp(sign*edge)+.045*impact+.033*sharp;
  const texture=Math.abs(treble)+.19*Math.abs(air)+.16*Math.abs(delta(top,w))+.03*sharp;
  const swell=.63*delta(top,7*w)+.22*delta(mid,7*w)+.15*delta(level,7*w);
  const lift=.69*delta(low,6*w)+.31*delta(level,6*w);
  const climb=1.22*swell+.16*clamp(delta(top,2*w))+.03*sharp;
  const phrase=Math.min(.258,1.27*Math.abs(lift)+.14*Math.abs(air))+.022*sharp;
  if(Math.max(strength,texture,climb,phrase)<.21||at<1.2||at>duration-.85)continue;
  if(Math.abs(step)<.095&&Math.abs(treble)<.115&&swell<.14&&Math.abs(lift)<.15)continue;
  const kind=phrase>Math.max(strength,texture,climb)?'sweep':climb>Math.max(strength,texture)?'rise':texture>strength?'sweep':step<0?'break':'return';
  changes.push({at,period:round(period),kind,weight:round(Math.max(strength,texture,climb,phrase)),
   bass:round(bass),air:round(air),before:round(low(k-w,k)),after:round(low(k,k+w))});
 }
 changes.sort((a,b)=>b.weight-a.weight);
 return changes;
}

// Lock the edge to the sound itself. The spectrogram is centred, so a flux
// spike often lands one hop before the bass envelope rises.
function attack(map,at){
 const [low,,,flux,level]=map.lanes;
 const i=Math.round(Hz*at);
 let best=.22,time=at;
 for(let k=Math.max(3,i-4);k<=Math.min(low.length-4,i+2);k++){
  const jump=(.7*(low[k+2]-low[k-2])+.3*(level[k+2]-level[k-2]))/255;
  const v=jump+.26*Math.max(flux[k-1],flux[k])/255-.085*Math.abs(k-i);
  if(jump>.10&&v>best){time=k/Hz;best=v}
 }
 return time;
}

// A pad or arpeggio can change harmony with almost no change in level.
// Compare distributions of the dominant pitch over the two adjacent bars.
// Only spend these softer cues in spaces left by the dynamic transitions.
function harmonicChanges(map){
 const {beats,notes,lanes}=map;
 if(!notes)return [];
 function bar(a,b){
  const bins=new Float64Array(12);
  let mass=0;
  for(let i=Math.round(a*Hz);i<Math.round(b*Hz)&&i<notes.length;i++){
   const v=lanes[1][i]/255;
   bins[notes[i]]+=v;mass+=v;
  }
  return bins.map(x=>x/Math.max(mass,12));
 }
 const out=[];
 for(let i=4;i+4<beats.length;i++){
  const at=beats[i],a=bar(beats[i-4],at),b=bar(at,beats[i+4]);
  const distance=1-a.reduce((s,v,k)=>s+Math.sqrt(v*b[k]),0);
  if(distance>.48&&a.some(v=>v>.18)&&b.some(v=>v>.18))
   out.push({at,period:round(beats[i+1]-at),kind:'harmony',weight:round(.20+.16*distance)});
 }
 return out.sort((a,b)=>b.weight-a.weight);
}

export function lightScore(map,reveals=[],edition=0,soft=false){
 if(!map.lanes)return [];
 const candidates=transitions(map),chosen=[];
 const seed=map.seed+edition*17;
 // Reserve the major returns first. The rest can include a quick break and
 // answer, but repeated detections along the same edge get only one gesture.
 function take(c){
  if(chosen.some(e=>Math.abs(c.at-e.at)<(e.kind!==c.kind&&e.weight>.28&&c.weight>.28
   ?Math.max(1.55,3.7*c.period):Math.max(3.8,10*c.period))))return;
  chosen.push({...c,at:c.kind==='return'?attack(map,c.at):c.at});
 }
 for(const e of reveals){
  const edge=candidates.find(v=>v.kind==='return'&&Math.abs(v.at-e.at)<.55);
  if(edge)take({...edge,at:e.at,effect:e.effect});
 }
 for(const c of candidates){
  if(c.weight<(soft?.29:.235)||c.at>map.duration-1.4&&c.kind!=='break')continue;
  take(c);
 }
 for(const c of harmonicChanges(map)){
  if(c.at<4||c.at>map.duration-5||chosen.some(e=>Math.abs(c.at-e.at)<Math.max(6,16*c.period)))continue;
  take(c);
 }
 chosen.sort((a,b)=>a.at-b.at);
 // Use negative space sparingly. Only returns with real low-end contrast
 // qualify. A short gap is still effective when the treble keeps playing.
 const gaps=[],switches=[];
 const ranked=chosen.filter(c=>c.kind==='return'&&c.at>6&&c.bass>.23).sort((a,b)=>
  (b.weight-.33*b.before+(b.effect?.16:0))-(a.weight-.33*a.before+(a.effect?.16:0)));
 for(const c of ranked){
  if(!soft&&c.weight>.49&&c.before<.36&&gaps.length<Math.ceil(map.duration/85)&&gaps.every(t=>Math.abs(t-c.at)>32))gaps.push(c.at);
  if((c.effect||c.weight>.42)&&switches.every(t=>Math.abs(t-c.at)>13))switches.push(c.at);
 }
 let answer=seed%3,colour=seed%2;
 const moves=['Launch','Downbeat','Split'],used=[];
 let reprise=seed%2;
 return chosen.map((c,i)=>{
  const {at,period,kind,effect}=c;
  const strong=c.weight>.45||!!effect;
  let move=kind==='break'?'Fall':kind==='rise'?'Climb':kind==='sweep'||kind==='harmony'?'Sweep':
   moves[answer++%3];
  const dark=gaps.includes(at)?round(clamp(period*(c.before<.18?1.12:.68),.19,.54)):0;
  if(dark){
   if(used.length===moves.length)used.length=0;
   if(used.includes(move))move=moves.find(m=>!used.includes(m));
   used.push(move);
  }
  const shift=dark?1+reprise++%3:switches.includes(at)?1+colour++%2:0;
  const power=round(clamp(.45+(c.weight-.22)*1.36,.42,1));
  const prev=chosen[i-1]?.at??0,next=chosen[i+1]?.at??map.duration+5;
  const prep=kind==='break'?.35:strong?3.7:1.7;
  const lead=round(Math.min(period*prep,.40*(at-prev)));
  const tail=round(Math.min(period*(kind==='break'?6:strong?8:5),.59*(next-at)));
  return {...c,move,sign:(seed+i)%2?-1:1,lead,tail,power,dark,shift};
 });
}

// Separate the bass attack and the bright edge of the percussion. Peak-hold
// over a short exponential release is independent of frame rate and seeking.
function accents(map,t){
 const [bass,,high,flux]=map.lanes;
 const end=Math.min(bass.length-3,Math.floor(t*Hz));
 let kick=0,spark=0;
 for(let k=end;k>=Math.max(3,end-15);k--){
  const age=t-k/Hz;
  const lo=bass[k+2]-bass[k-3],hi=high[k+1]-high[k-2];
  const edge=flux[k]-Math.min(flux[k-1],flux[k-2]);
  kick=Math.max(kick,clamp((lo-24)/142)*Math.exp(-age*8.6));
  spark=Math.max(spark,clamp((.72*edge+.57*hi-50)/135)*Math.exp(-age*13));
 }
 return {kick,spark};
}

export function lightingAt(map,cues,t,calm=false){
 const {kick,spark}=accents(map,t);
 const state={kick:calm?0:kick,spark:calm?0:spark,move:'',sign:1,weight:0,
  visibility:1,shift:0,wash:0,punch:0,dip:0,phase:0,prepare:0};
 let l=0,r=cues.length;
 while(l<r){const m=(l+r)>>1;if(cues[m].at-cues[m].lead<=t)l=m+1;else r=m}
 const c=cues[l-1];
 if(!c||t>=c.at+c.tail)return state;
 const age=t-c.at,b=age/c.period;
 const pre=smooth(1+age/c.lead),post=smooth((1-age/c.tail)*2.25);
 const falling=c.kind==='break';
 const quiet=falling?smooth(b*1.85)*post:age<0?smooth(1+age/c.lead):0;
 const punch=age>=0&&c.kind==='return'?Math.exp(-b*1.18)*c.power:0;
 const wash=c.shift&&age>=0?post*(calm?smooth(b*.56)*.44:1):0;
 const shutter=age<0&&c.dark&&!calm?smooth((age+c.dark)/.052):0;
 return {...state,move:c.move,sign:c.sign,phase:b,prepare:pre,
  weight:pre*post*c.power*(calm?.12:1),visibility:1-shutter,
  punch:calm?0:punch,shift:c.shift,wash,dip:quiet*c.power*(calm?.16:1)};
}

// A cue describes a shared target field 50 metres from the banks. Heads
// enter in order from centre to wings. The stroking angle within each laser
// fan remains independent of the stagger between fixtures.
export function beamPose(light,side,row,stroke,x,y){
 const {move,weight:w,phase:b,sign}=light;
 if(!w)return [x,y];
 const delay=row*.32;
 const open=smooth((b-delay)*1.36),reply=smooth((b-1.76+delay)*.75);
 let dx=x,dy=y;
 switch(move){
  case 'Launch':
   dx=side*((row-.46)*24+stroke*(18-11*open)+reply*19);
   dy=3+row*2+open*(59+15*stroke-24*row)-reply*23;
   break;
  case 'Downbeat':{
   const fall=smooth((b-.4*delay)*1.95);
   dx=side*(-18+row*9+stroke*(6+29*fall)+21*reply);
   dy=(52+stroke*17)*(1-fall)+fall*(2.8+row*4+stroke*.95)+reply*(18+stroke*16);
   break;
  }
  case 'Split':
   dx=side*(-23-19*row+open*(55+row*12)+stroke*(6+16*open)-30*reply);
   dy=18+19*stroke*open+13*Math.sin(Math.PI*open)+12*reply;
   break;
  case 'Sweep':{
   const swing=smooth((b+1.12-delay)*.46);
   dx=sign*(2*swing-1)*52+stroke*13-side*(10+row*9);
   dy=7+Math.sin(swing*Math.PI)*(23+stroke*10)+row*6;
   break;
  }
  case 'Climb':
   dx=side*(stroke*13-5+10*row);
   dy=4+smooth((b+1.5-delay)*.36)*(42-16*row+stroke*10);
   break;
  case 'Fall':{
   const fall=smooth((b-delay)*1.25);
   dx=side*(-5-23*row+stroke*(20-15*fall));
   dy=2+(1-fall)*(25+16*stroke)+row*3;
   break;
  }
 }
 return [x+(dx-x)*w,y+(dy-y)*w];
}
