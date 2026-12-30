const hash=i=>{i=Math.imul(i^i>>>16,0x7feb352d);i=Math.imul(i^i>>>15,0x846ca68b);return ((i^i>>>16)>>>0)/4294967296};
export function crowdScore(map,lighting,screens,edition=0,soft=false){
 // Two slots in eleven. A slot is an opportunity, not a guaranteed cue.
 const roll=(map.seed+5*edition)%11;
 if(soft||roll<9||map.duration<75)return null;
 const balls=roll===9,span=balls?14:9;
 const {chapters}=screens;
 const choices=lighting.filter(c=>c.at>map.duration*.52&&c.kind==='return'&&c.weight>=.45&&
  !c.effect&&c.at+span<map.duration&&chapters.every(e=>Math.abs(e.at-c.at)>span)&&
  lighting.every(e=>!e.effect||e.at+e.period*18+4<c.at||e.at>c.at+span));
 const rank=c=>c.weight+.5*c.at/map.duration;
 const pick=choices.sort((a,b)=>rank(b)-rank(a))[0];
 if(!pick)return null;
 const {at,period}=pick;
 const cue={at,period,name:balls?'Inflatables':'Confetti',kind:balls?'balls':'confetti',length:span,seed:(map.seed+edition)>>>0};
 if(balls&&map.beats.filter(b=>b>=at&&b<at+span).length<14)return null;
 if(balls){
  cue.paths=Array.from({length:4},(_,index)=>ballPath(map,cue,index));
  if(cue.paths.some(p=>p.events.length<4))return null;
 }
 return cue;
}

// The crowd lifts and collects each ball locally. Short handoffs let the
// audience redirect it. Nobody has to throw across the entire venue.
function ballPath(map,cue,index){
 const r=i=>hash(cue.seed+index*887+i*61);
 const radius=1.38+r(0)*.49,dir=index%2===0?1:-1;
 const beats=map.beats.map(b=>b-cue.at).filter(t=>t>=.74&&t<cue.length-.76);
 const events=[];
 let x=-dir*(12+index*1.75+3*r(1)),z=18+index*8.3;
 let time=beats[index%3];
 for(let k=0;time!==undefined;k++){
  events.push({time,x,z,y:radius+2.08+.19*r(4*k+2)});
  const target=time+2.15+.47*r(4*k+3);
  const next=beats.filter(b=>b-time>=1.95&&b-time<=2.86)
   .sort((a,b)=>Math.abs(a-target)-Math.abs(b-target))[0];
  if(next===undefined)break;
  // A glancing tap sometimes turns the ball back toward the same group.
  const turn=k>0&&r(4*k+4)<.21;
  x+=dir*(turn?-.62:1)*(next-time)*(1.95+1.04*r(4*k+5));
  z=18+index*8.3+2.1*(r(4*k+6)-.5);
  time=next;
 }
 return {radius,dir,events};
}

// dv/dt = -g - drag*v. Buoyancy and the inertia of entrained air reduce
// the effective acceleration of this lightweight, air-filled sphere.
// Solve the initial speed from the next contact, keeping seeks reproducible.
export const gravity=4.25,drag=.91;
const ease=x=>Math.min(1,Math.max(0,x))**2*(3-2*Math.min(1,Math.max(0,x)));
export function ballAt(path,time){
 const {events,radius,dir}=path;
 const j=events.findIndex(p=>p.time>time);
 if(!events.length)return null;
 const first=events[0],last=events.at(-1);
 const spin=dir*.34*(time-first.time);
 if(j<=0){
  const contact=j===0?first:last;
  const depth=Math.abs(time-contact.time)/.74;
  if(depth>=1)return null;
  return {...contact,y:contact.y-(contact.y+radius)*ease(depth),radius,dir,spin,compression:.06*(1-depth)};
 }
 const a=events[j-1],b=events[j],dt=b.time-a.time,t=time-a.time;
 const q=-Math.expm1(-.19*t)/-Math.expm1(-.19*dt);
 const x=a.x+q*(b.x-a.x),z=a.z+q*(b.z-a.z);
 const v=gravity/drag;
 const y=a.y+(b.y-a.y+v*dt)*Math.expm1(-drag*t)/Math.expm1(-drag*dt)-v*t;
 const compression=.06*Math.exp(-10*Math.min(t,dt-t));
 return {x,y,z,radius,dir,compression,spin};
}
