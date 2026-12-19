import {TipHammer,Events,range} from './physics.js';
import {createInstrument,DT,HZ,stations} from './instrument.js';
// Capture the actual input waveform once. Shafts do not feed back into the upstream
// head, so the bounded search can replay one channel at a time.
export function tune({rain=32,ratio=[3,4,5],cycles=5,seconds=36,gates=[1,1,1],wheelShare=.35}={}){
 range(seconds,8,120);range(cycles,1,30);
 if(!Number.isInteger(cycles))throw RangeError('Integer cycles required');
 if(ratio.length!==3||ratio.some(n=>!Number.isInteger(n)||n<1||n>16))throw RangeError('Three integer beat counts required (1..16)');
 const s=createInstrument({rain,gates,wheelShare});
 const flow=stations.map(()=>new Float64Array(Math.round(seconds*HZ)));
 for(let k=0;k<flow[0].length;k++){
  s.stepOnce();flow.forEach((f,j)=>f[k]=s.feed[j]*DT);
 }
 const targets=ratio.map(n=>n*cycles);
 const results=flow.map((wave,i)=>{
  let best={score:Infinity};
  function test(m){
   const h=new TipHammer(m),events=new Events(12);
   for(let k=0;k<wave.length;k++)h.step(wave[k],DT,(k+1)*DT,'probe',events);
   const err=h.strikes-targets[i],score=Math.abs(err)+Math.abs(h.mass/m-.5)*.015;
   if(score<best.score)best={m,count:h.strikes,score};
   return err;
  }
  let lo=.035,hi=.38;
  for(let j=0;j<=32;j++)test(lo+(hi-lo)*j/32);
  lo=Math.max(.035,best.m-.013);hi=Math.min(.38,best.m+.013);
  for(let j=0;j<12;j++){const m=(lo+hi)/2; if(test(m)>0)lo=m;else hi=m}
  return best;
 });
 const weights=results.map(r=>r.m);
 const run=createInstrument({rain,weights,gates,wheelShare}).advance(seconds);
 return {met:targets.every((n,i)=>run.notes[i]===n),seconds,rain,targets,weights,actual:run.notes,residual:run.residual};
}
