// A bank descends in order, settles on the hit, then rises from front to back.
// Quintic interpolation has peak speed 15/8 and peak acceleration 10/sqrt(3)
// for a unit move. Reduce stroke when the available lead is too short.
export function rigChase({count=12,time=0,lead=4,stroke=3,speed=3,accel=6,delay=1,reverse=false}={}){
 if(!Number.isInteger(count)||count<1||count>1024||![time,lead,stroke,speed,accel,delay].every(Number.isFinite)||
    lead<=0||stroke<0||speed<=0||accel<=0||delay<0)throw RangeError('Invalid rig dimensions or timing');
 const stagger=count===1?0:Math.min(delay,lead*.65);
 const duration=lead-stagger;
 const reach=Math.min(stroke,speed*duration/1.875,accel*duration*duration*Math.sqrt(3)/10);
 const ease=x=>x<=0?0:x>=1?1:x*x*x*(10+x*(6*x-15));
 const offsets=Array.from({length:count},(_,i)=>{
  const q=count===1?0:i/(count-1),lag=stagger*(reverse?1-q:q);
  return reach*(ease((time+lead-lag)/duration)-ease((time-lag)/duration));
 });
 return {offsets,reach,duration,stagger};
}

// Two vec4 arrays, directly usable as WebGL uniforms. Rank by contribution
// to height variance. Do not renormalize: retained crests keep their phase
// and the L1 sum of discarded amplitudes bounds the vertical error in metres.
export function waveBank(ocean,limit=24){
 if(!Number.isInteger(limit)||limit<1||!Array.isArray(ocean?.waves)||!Number.isFinite(ocean.stats?.lambda))
  throw RangeError('Expected a Daedala ocean and a positive wave count');
 const sorted=ocean.waves.slice().sort((a,b)=>Math.abs(b.a)-Math.abs(a.a));
 const phase=[],motion=[];
 let error=0,total=0,retained=0;
 for(const [i,v] of sorted.entries()){
  const {a,kx,kz,w,phase:p,dir}=v,lean=ocean.stats.lambda*a;
  if(![a,kx,kz,w,p,dir?.[0],dir?.[1]].every(Number.isFinite))throw RangeError('Invalid ocean wave');
  total+=a*a;
  if(i>=limit){error+=Math.abs(a);continue}
  phase.push(kx,kz,w,p);
  motion.push(a,lean*dir[0],lean*dir[1],Math.hypot(kx,kz));
  retained+=a*a;
 }
 return {phase,motion,error,variance:total?retained/total:1};
}

export function waveDisplacement({phase,motion},x,z,time){
 let dx=0,dy=0,dz=0;
 for(let i=0;i<phase.length;i+=4){
  const theta=phase[i]*x+phase[i+1]*z-phase[i+2]*time+phase[i+3];
  const s=Math.sin(theta);
  dx-=motion[i+1]*s;dy+=motion[i]*Math.cos(theta);dz-=motion[i+2]*s;
 }
 return [dx,dy,dz];
}
