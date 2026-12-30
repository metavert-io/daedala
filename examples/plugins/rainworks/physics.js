// SI throughout. Network quantities are masses per tick, never volumetric rates.
import {bellModes,bellStrike} from 'daedala/sound';
export const G=9.80665, TAU=2*Math.PI;
export function range(x,min,max,id='value'){
 if(!Number.isFinite(x)||x<min||x>max) throw RangeError(id+' must be between '+min+' and '+max);
 return x;
}
export class Events {
 constructor(limit=2048){this.limit=limit;this.log=[];this.n=0;this.listeners=new Set()}
 emit(t,source,type,data={}){
   const e={id:++this.n,t,source,type,data};
   if(this.log.length>=this.limit)this.log.splice(0,Math.max(1,this.limit>>2));
   this.log.push(e);for(const fn of this.listeners)fn(e);return e.id;
 }
 on(fn){this.listeners.add(fn);return ()=>this.listeners.delete(fn)}
}
// Each connection has a declared unit and a fixed, integral clock delay. Shares are
// normalized at dispatch. In-flight packets keep their destination across valve edits.
export class Network {
 constructor(hz,ports,links){
  this.hz=range(hz,1,4800,'frequency');this.links=new Map();this.tick=0;this.inFlight=0;
  let max=0;
  for(const [from,to,seconds=0,weight=1] of links){
   const a=ports[from],b=ports[to];
   if(!a||!b||a.unit!==b.unit||a.unit!=='kg'||a.mode!=='out'||b.mode!=='in'||a.hz!==hz||b.hz!==hz)
     throw TypeError('Incompatible mass ports or sample rates '+from+' -> '+to);
   const delay=Math.max(1,Math.round(range(seconds,0,60,'flight time')*hz));
   if(!this.links.has(from))this.links.set(from,[]);
   this.links.get(from).push({to,delay,weight:range(weight,0,1e6,'weight')});max=Math.max(delay,max);
  }
  this.q=Array.from({length:max+1},()=>({}));
 }
 send(from,kg){
  if(!kg && kg===0)return;
  range(kg,0,1e9,'packet mass');
  const links=this.links.get(from);if(!links)throw Error('Unknown port '+from);
  const total=links.reduce((s,l)=>s+range(l.weight,0,1e6,'weight'),0);
  if(total===0)throw Error('Closed outlets need an overflow');
  for(const l of links){
   const box=this.q[(this.tick+l.delay)%this.q.length];
   const part=kg*l.weight/total;
   box[l.to]=(box[l.to]||0)+part;
  }
  this.inFlight+=kg;
 }
 advance(){
  const k=++this.tick%this.q.length, inbox=this.q[k];this.q[k]={};
  for(const m of Object.values(inbox))this.inFlight-=m;
  return inbox;
 }
}
export class Tank{
 constructor({area=.016,capacity=3,opening=.00078,cd=.62}={}){
  this.area=range(area,1e-8,1e6);this.capacity=range(capacity,0,1e9);
  this.k=range(opening,0,1e4)*range(cd,0,1)*Math.sqrt(2*G*1000/area);
  this.mass=0;
 }
 step(inflow,dt){
  const full=this.mass+range(inflow,0,1e9);
  const m=Math.min(this.capacity,full);
  // Exact draining of a vertical-sided tank under its own head, clamped at empty.
  this.mass=Math.max(0,Math.sqrt(m)-this.k*range(dt,0,10)/2)**2;
  return {out:m-this.mass,overflow:full-m};
 }
}
export class Shaft{
 constructor({inertia=1,drag=0,spring=0,min=-Infinity,max=Infinity,rest=0,bounce=0,ratchet=false}={}){
  this.I=range(inertia,1e-9,1e8,'inertia');this.b=range(drag,0,1e6);this.k=range(spring,0,1e6);
  if(!(min<=rest&&rest<=max))throw RangeError('Rest outside stops');
  Object.assign(this,{min,max,rest,bounce:range(bounce,0,1),ratchet,angle:rest,speed:0});
 }
 step(dt,torque){
  // Implicit damping, semi-implicit angle. A stop returns incoming angular velocity.
  const v=(this.I*this.speed+dt*(torque-this.k*(this.angle-this.rest)))/(this.I+dt*this.b);
  this.speed=this.ratchet?Math.max(0,v):v;
  this.angle+=dt*this.speed;
  if(this.angle>this.max||this.angle<this.min){
    this.angle=Math.min(this.max,Math.max(this.min,this.angle));this.speed=this.ratchet?0:-v*this.bounce;return v;
  }
  return 0;
 }
}
export class GearTrain{
 constructor(driver,teeth){
  this.driver=driver;let n=1;
  this.ratios=teeth.map((z,k)=>{if(!Number.isInteger(z)||z<4)throw RangeError('Gear tooth count');return k?n*=-teeth[k-1]/z:1});
 }
 angle(i){return this.driver.angle*this.ratios[i]}
 drive(dt,torque,load=0){
  this.driver.step(dt,torque-Math.abs(this.ratios.at(-1))*load);
 }
}
export class Waterwheel{
 constructor({radius=1.08,head=2.38,inertia=1.9,load=.033,drag=.47}={}){
  this.r=range(radius,.01,20);this.jet=Math.sqrt(2*G*range(head,.01,100));
  this.shaft=new Shaft({inertia,drag,ratchet:true});
  this.train=new GearTrain(this.shaft,[48,16]);this.load=range(load,0,10);
  this.torque=0;this.energy=0;
 }
 step(mass,dt){
  // Tangential jet and flat vanes. Shaft power never exceeds the jet's input power.
  const s=this.shaft;
  this.torque=mass/dt*this.r*Math.max(0,this.jet-this.r*s.speed)*.82;
  this.train.drive(dt,this.torque,this.load*Math.min(1,s.speed*5));
  this.energy+=this.torque*s.speed*dt;
 }
}
export class TipHammer{
 constructor(counter=.115){
  this.axis=new Shaft({inertia:.0021,drag:.0043,min:0,max:.78});
  this.mass=0;this.counter=counter;this.dump=false;this.strikes=0;this.last=-10;this.sent=0;
 }
 step(m,dt,t,id,events){
  this.mass+=m;
  const a=this.axis;
  if(this.mass>this.counter&&!this.dump&&a.angle===0)this.trigger=events.emit(t,id,'tip',{kg:this.mass});
  const before=a.angle;
  // The counterweight sits on the opposite arm. Drain at the upper stop, then reset.
  const impact=a.step(dt,(this.mass-this.counter)*G*.16*Math.cos(a.angle));
  if(impact>0&&!this.dump){
    this.dump=true;this.last=t;this.strikes++;
    this.hit=events.emit(t,id,'impact',{cause:this.trigger,angularSpeed:impact,energy:.5*a.I*impact**2});
  }
  this.sent=this.dump?Math.min(this.mass,dt*2.9):0;
  this.mass-=this.sent;
  if(a.angle===0&&before>0){this.dump=false;events.emit(t,id,'reset',{cause:this.hit})}
  return this.sent;
 }
}
export function modes({kind='bell',diameter=.42,thickness=.016,length=.54,width=.24,E=110e9,rho=8800,speed=343,material='bronze'}={}){
 for(const p of [diameter,thickness,length,width,E,rho,speed])range(p,1e-6,1e13,'resonator dimension');
 if(kind==='bell')return bellModes({diameter,thickness,material}).map(m=>m.f);
 if(kind==='pipe')return [1,2,3,4,5].map(n=>n*speed/(2*length));
 if(kind==='bar')return [4.73004,7.8532,10.9956,14.1372].map(b=>b*b*thickness*Math.sqrt(E/(12*rho))/(TAU*length**2));
 if(kind==='plate')return [[1,1],[2,1],[1,2],[2,2],[3,1],[1,3]].map(([m,n])=>Math.PI/2*thickness*Math.sqrt(E/(12*rho*(1-.34**2)))*((m/length)**2+(n/width)**2)).sort((a,b)=>a-b);
 throw Error('Unknown resonator');
}
export function strike(spec,sampleRate=44100){
 if(spec.kind==='bell')return bellStrike({...spec,sampleRate,seconds:4.2,seed:13}).samples;
 const out=new Float32Array(3*sampleRate);
 for(const [j,f] of modes(spec).entries()){
  if(f>sampleRate*.47)continue;
  const w=TAU*f/sampleRate,d=(2.2+j*.82)/sampleRate;
  for(let i=0;i<out.length;i++)out[i]+=.54*Math.sin(w*i)*Math.exp(-i*d)/(1+j)**1.6*Math.min(i/30,1);
 }
 return out;
}
