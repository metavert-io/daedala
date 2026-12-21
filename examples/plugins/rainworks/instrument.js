import {Runoff} from './cascade.js';
import {createCloth} from 'daedala/solvers/cloth';
import {Network,Tank,Waterwheel,TipHammer,Events,TAU,modes,range} from './physics.js';
export const HZ=120,DT=1/HZ;
export const stations=['alto','tenor','treble'];
export const defaultWeights=[.154,.206,.115];
export const pitches=[329.628,220,493.883];
export const layout=[[-1.57,1.32,1.15],[0,1.08,1.4],[1.57,1.32,1.15]];
export const radii=[.205,.257,.166];
export const specs=radii.map((r,i)=>{
 const d=2*r;return {diameter:d,kind:'bell',thickness:.01*pitches[i]/modes({diameter:d,thickness:.01})[0],material:'bronze'};
});
export const ports=Object.fromEntries([
 ...['canopy','valve','chute'].map(k=>[k,{mode:'out',unit:'kg',hz:HZ}]),
 ...['header','wheel','pond',...stations].map(k=>[k,{mode:'in',unit:'kg',hz:HZ}])
]);
export const connections=[['canopy','header',.26],['valve','wheel',.19,.35],...stations.map((id,i)=>['valve',id,[.39,.47,.39][i],.65/3]),['chute','pond',.31]];
function catchment(){
 // A tensioned square collector behind the cupola. Each strip pitches toward the gutter.
 const P=[],tris=[];
 for(let i=0;i<4;i++)for(let j=0;j<4;j++){
  const k=i*4+j;P.push(3*j-4.5,6.4-.45*i,3*i-4.5);
  if(i&&j)tris.push(k-5,k-1,k,k-5,k,k-4);
 }
 const opts={P,tris,pinned:new Uint8Array(16).fill(1),capacity:.038,flow:34,rain:0,tethers:false,drag:0};
 return {opts,cloth:createCloth(opts)};
}
export function createInstrument({rain=32,weights=defaultWeights,gates=[1,1,1],wheelShare=.35,voices=specs,load=.033,limit=2048}={}){
 const env=catchment(),events=new Events(limit);
 const net=new Network(HZ,ports,connections),header=new Tank(),wheel=new Waterwheel({load});
 const levers=weights.map(x=>new TipHammer(range(x,.035,.38,'counterweight')));
 const bands=voices.map(s=>({...s}));
 const state={runoff:new Runoff(HZ),t:0,step:0,rain:range(rain,0,180),wheelShare:range(wheelShare,0,1),gates:gates.map(g=>range(g,0,1,'gate')),
  bands,events,header,wheel,levers,net,cloth:env.cloth,pond:0,input:0,overflow:0,prevSpill:0,flow:0,jet:0,
  lastFlash:-20,lastCam:-10,camCount:0,feed:[0,0,0],freq:bands.map(s=>modes(s)[0])};
 if([levers,gates,voices].some(a=>a.length!==3))throw RangeError('Expected three voices');
 const voice=id=>stations.indexOf(id);
 events.on(e=>{
  const i=voice(e.source);
  if(e.type==='impact')events.emit(e.t,e.source,'strike',{cause:e.id,voice:i,hz:state.freq[i],velocity:Math.min(1,.24+Math.sqrt(e.data.energy)*2.8)});
 });
 function setVoice(i,s){
  const candidate={...bands[i],...s},freq=modes(candidate)[0];bands[i]=candidate;state.freq[i]=freq;
 }
 function step(){
  state.t=++state.step*DT;
  const time=state.t;
  if(state.step%2===1){
   const cloth=env.cloth;const prev=cloth.waterTotal();
   env.opts.rain=state.rain/3600;
   cloth.step(2*DT,1);
   const drip=cloth.spills.reduce((a,e)=>a+e.mass,0);
   state.input+=cloth.waterTotal()-prev+drip;
   net.send('canopy',drip);
   if(!state.prevSpill&&drip>0)events.emit(time,'canopy','spill',{kg:drip});
   state.prevSpill=drip;
  }
  const box=net.advance();
  const {out,overflow}=header.step(box.header||0,DT);
  const links=net.links.get('valve'),total=state.gates.reduce((s,g)=>s+g,0);
  links[0].weight=total===0?1:state.wheelShare;
  for(let i=0;i<3;i++)links[i+1].weight=total?(1-state.wheelShare)*state.gates[i]/total:0;
  net.send('valve',out);
  if(overflow>0&&state.overflow===0)events.emit(time,'header','overflow',{kg:overflow});
  state.bypass=overflow/DT;state.overflow+=overflow;state.flow=out/DT;
  state.pond+=(box.pond||0)+overflow;
  const jet=box.wheel||0;
  const gear=()=>Math.floor(-wheel.train.angle(1)/TAU);
  const before=gear();wheel.step(jet,DT);net.send('chute',jet);
  state.jet=jet/DT;state.runoff.record(state);
  if(gear()>before){
   state.camCount++;state.lastCam=time;
   const cam=events.emit(time,'cam','lift',{turn:state.camCount,rpm:wheel.shaft.speed*60/TAU});
   events.emit(time,'cam','strike',{cause:cam,voice:3,hz:modes(camSpec)[0],velocity:Math.min(.44,wheel.shaft.speed*.16)});
  }
  for(let i=0;i<3;i++){
   const id=stations[i],h=levers[i],feed=box[id]||0;
   state.feed[i]=feed/DT;
   const was=h.dump;
   const sent=h.step(feed,DT,time,id,events);
   if(!was&&h.dump)events.emit(time,id,'pour',{cause:h.hit,kg:sent+h.mass});
   net.send('chute',sent);
  }
  if(state.rain>=80&&time-state.lastFlash>8+Math.sin(time*.31)*2){
   state.lastFlash=time;events.emit(time,'sky','lightning',{distance:226});
  }
 }
 function report(){
  const held=env.cloth.waterTotal()+header.mass+levers.reduce((a,h)=>a+h.mass,0);
  return {time:state.t,incident:state.input,held,inFlight:net.inFlight,collected:state.pond,overflow:state.overflow,
   residual:state.input-state.pond-net.inFlight-held,rpm:wheel.shaft.speed*60/TAU,work:wheel.energy,
   notes:levers.map(h=>h.strikes),cam:state.camCount,hz:state.freq.slice()};
 }
 return Object.assign(state,{stepOnce:step,setVoice,report,advance(seconds){for(let i=0,n=Math.round(seconds*HZ);i<n;i++)step();return report()}});
}
export const camSpec={kind:'bar',length:.383,thickness:.011};
export function score(t){return t<5?14:t<14?36:t<22?102:t<26?27:0}
export function perform(seconds,options={},weather=null,observe=null){
 const sim=createInstrument(options);
 for(let i=0,n=Math.round(seconds*HZ);i<n;i++){
  if(weather)sim.rain=weather(i*DT);sim.stepOnce();if(observe)observe(sim);
 }
 return sim;
}
