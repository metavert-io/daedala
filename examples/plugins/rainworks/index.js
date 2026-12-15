import {Geometry,definePlugin} from 'daedala';
import {perform,score,HZ,defaultWeights,layout} from './instrument.js';
import {modes,Shaft,Waterwheel,Tank} from './physics.js';
import {tune} from './tune.js';
const num=(v,min,max,doc)=>({type:'number',default:v,min,max,doc});
const seconds=num(12,0,120,'Duration in seconds.');
function op(name,summary,settings,run,example){
 return {name,version:1,category:'simulate',summary,settings,inputs:{min:0,max:0},writes:['P','detail.'+name],example,
  pitfalls:['All units are SI unless stated. Results are sampled on a fixed 120 Hz clock.'],
  cook(ctx,_,s){
   try{
    const g=Geometry.fromPositions(Float32Array.from(name==='carillon'?layout.flat():[0,0,0]));
    g.detail[name]=run(s,g);return g;
   }catch(e){ctx.fail('rainworks_settings',String(e.message),{hint:'Check units, limits, voice count and duration.'})}
  }};
}
const carillon=op('carillon','Coupled rain, moving scoops, wheel, gears and tuned bell contacts.',{
 seconds,rain:num(32,0,180,'Rainfall in mm per hour.'),storm:{type:'bool',default:false,doc:'Play a storm with a dry tail.'},
 weights:{type:'vec3',default:defaultWeights,doc:'Counterweights in kg, left to right.'},
 gates:{type:'vec3',default:[1,1,1],doc:'Relative inlet openings.'},
 wheelShare:num(.35,0,1,'Fraction directed to the wheel.'),
 record:{type:'bool',default:false,doc:'Keep events and pivot arm coordinates at 30 fps.'}
},(s,g)=>{
 const p=[],times=[];
 const state=perform(s.seconds,{...s,limit:10000},s.storm?score:null,sim=>{
  if(s.record&&sim.step%4===0){
   times.push(sim.t);sim.levers.forEach((h,i)=>{const [x,y,z]=layout[i];p.push(x+.16*Math.cos(h.axis.angle),y-.16*Math.sin(h.axis.angle),z)});
  }
 });
 if(times.length)g.frames={times:Float32Array.from(times),fps:30,attribs:new Map([['P',{size:3,data:Float32Array.from(p)}]])};
 return {...state.report(),...(s.record?{events:state.events.log}:{})};
},"g.carillon('instrument',{rain:32,seconds:20})");
const perSec=num(.15,0,20,'Input kg per second.');
const wheel=op('waterwheel','Tangential impulse wheel with opposing reflected load.',{seconds,flow:perSec,head:num(2.38,.01,100,'Jet head in metres.'),load:num(.033,0,10,'Pinion load in N m.')},s=>{
 const w=new Waterwheel(s);for(let k=0;k<Math.round(s.seconds*HZ);k++)w.step(s.flow/HZ,1/HZ);
 return {rad:w.shaft.angle,speed:w.shaft.speed,work:w.energy,pinion:w.train.angle(1)};
},"g.waterwheel('mill',{head:3})");
const mechanism=op('mechanism','One-axis spring, damper, shaft and hard stops.',{seconds,torque:num(.1,-100,100,'N m'),inertia:num(.2,.001,10,'kg m²'),spring:num(.2,0,10,'N m/rad'),drag:num(.3,0,10,'N m s/rad'),stop:num(1.57,.01,30,'Symmetric travel, radians.')},s=>{
 const a=new Shaft({...s,min:-s.stop,max:s.stop});for(let k=0;k<Math.round(s.seconds*HZ);k++)a.step(1/HZ,s.torque);
 return {angle:a.angle,speed:a.speed};
},"g.mechanism('pivot',{spring:0.3})");
const hydraulic=op('hydraulicNetwork','Vertical reservoirs connected in series with overflow bypass.',{
 seconds,flow:perSec,capacity:num(3,.001,100,'kg per stage'),opening:num(.00078,0,.01,'Outlet area, square metres.'),stages:{type:'int',min:1,max:32,default:2,doc:'Reservoir count.'}
},s=>{
 const tanks=Array.from({length:s.stages},()=>new Tank(s));let exit=0,overflow=0,input=0;
 for(let k=0;k<Math.round(s.seconds*HZ);k++){let f=s.flow/HZ;input+=f;for(const t of tanks){const r=t.step(f,1/HZ);overflow+=r.overflow;f=r.out}exit+=f}
 const stored=tanks.reduce((a,t)=>a+t.mass,0);return {stored,exit,overflow,input,residual:input-stored-exit-overflow};
},"g.hydraulicNetwork('cistern',{stages:3})");
const resonator=op('resonator','Bending modes of a bell, plate, bar or open pipe.',{kind:{type:'enum',values:['pipe','bar','bell','plate'],default:'bell',doc:'Boundary model.'},diameter:num(.45,.05,2,'m'),length:num(.5,.01,4,'m'),width:num(.24,.01,4,'m'),thickness:num(.017,.0001,.1,'m')},s=>({hz:modes(s)}),"g.resonator('pipe',{kind:'pipe',length:0.5})");
const fit=op('tuneCarillon','Search three counterweights for a requested ratio of strike counts from a dry start.',{rain:num(32,0,180,'mm/h'),ratio:{type:'vec3',default:[3,4,5],doc:'Positive whole beat counts.'}},s=>tune(s),"g.tuneCarillon('design',{ratio:[3,4,5]})");
export default definePlugin({name:'rainworks',version:'1.0.0',description:'Hydraulics, mechanics and procedural sound',requires:{daedala:'>=0.1.1'},ops:[carillon,wheel,hydraulic,resonator,mechanism,fit],
 solvers:{physics:'./physics.js',instrument:'./instrument.js',tune:'./tune.js'},checks:['./checks']});
