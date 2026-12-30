import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Tank,Network,Shaft,GearTrain,Waterwheel,modes,Events,strike,G} from '../physics.js';
import {createInstrument,perform,score,specs,ports,DT,HZ} from '../instrument.js';
import {tune} from '../tune.js';
const near=(x,y,d=1e-9)=>assert.ok(Math.abs(x-y)<d,[x,y].join(' vs '));
test('vertical tank has analytic head loss and bounded overflow',()=>{
 const a=new Tank();a.mass=3;
 const flow=a.step(2,.25);
 near(flow.overflow,2);near(a.mass,(Math.sqrt(3)-a.k*.125)**2);
 near(a.mass+flow.out,3);a.step(0,10);near(a.mass,0);
});
test('mass and dispatch weights survive a valve change during flight',()=>{
 const n=new Network(HZ,ports,[['valve','wheel',2*DT,1],['valve','pond',3*DT,2]]);
 n.send('valve',3);n.links.get('valve')[0].weight=0;
 assert.deepEqual(n.advance(),{});near(n.inFlight,3);
 near(n.advance().wheel,1);near(n.inFlight,2);near(n.advance().pond,2);near(n.inFlight,0);
});
test('invalid units, reversed links, missing destinations and mismatched clocks fail early',()=>{
 for(const problem of [{unit:'kg/s'},{mode:'out'},{hz:30},null]){
  const p={...ports,pond:problem?{...ports.pond,...problem}:null};
  assert.throws(()=>new Network(HZ,p,[['chute','pond',1]]),/Incompatible/);
 }
 assert.throws(()=>createInstrument({gates:[1,-1,1]}),/gate/);
});
test('constant torque and reflected output load match analytic angular momentum',()=>{
 const a=new Shaft({inertia:2}),g=new GearTrain(a,[48,16]);
 for(let i=0;i<HZ;i++)g.drive(DT,5,1);
 near(a.speed,1);near(g.angle(1),-3*a.angle);
});
test('damped joint settles to torque over stiffness and stop returns incoming speed',()=>{
 const arm=new Shaft({spring:2,inertia:.05,drag:.5});
 for(let k=0;k<600;k++)arm.step(DT,1);
 near(arm.angle,.5,1e-6);const b=new Shaft({max:.1,bounce:.5});
 near(b.step(.5,2),1);near(b.angle,.1);near(b.speed,-.5);
});
test('wheel work bounded by incident potential energy and coasts down without input',()=>{
 const wheel=new Waterwheel();
 for(let k=0;k<1200;k++)wheel.step(.25*DT,DT);
 assert.ok(wheel.energy>0&&wheel.energy<2.5*G*2.38);
 assert.ok(wheel.shaft.speed*wheel.r<wheel.jet);
 for(let k=0;k<7200;k++)wheel.step(0,DT);
 near(wheel.shaft.speed,0,1e-5);
});
test('pipe, bar, plate and calibrated bell scaling',()=>{
 near(modes({kind:'pipe',length:.5})[0],343);
 near(modes({kind:'bar',length:1})[0]*4,modes({kind:'bar',length:.5})[0]);
 const f=t=>modes({kind:'plate',thickness:t})[0];near(2*f(.01),f(.02));
 near(modes(specs[1])[0],220);assert.ok(strike(specs[0],24000).every(Number.isFinite));
});
test('dry silence and zero mass at rest',()=>{
 const s=perform(8,{rain:0});near(s.input,0);assert.equal(s.events.log.length,0);near(s.report().rpm,0);
});
test('every strike traces to a contact or cam, identically on replay',()=>{
 const a=perform(36,{},score),b=perform(36,{},score);assert.deepEqual(a.events.log,b.events.log);
 const log=a.events.log;
 for(const e of log.filter(e=>e.type==='strike')){
  const parent=log[e.data.cause-1];assert.equal(e.t,parent.t);
  if(e.data.voice===3)assert.equal(parent.type,'lift');
  else {assert.equal(parent.type,'impact');assert.equal(log[parent.data.cause-1].type,'tip')}
 }
 assert.deepEqual(a.report().notes,[17,14,20]);assert.equal(a.camCount,25);
 assert.ok(log.some(e=>e.t>26&&e.type==='strike'));
});
test('overflow, closed gates, heavy rain, dry tail and mass balance at every tick',()=>{
 const s=perform(42,{rain:135},t=>t<20?135:0,s=>{
  if(s.t>5&&s.t<10)s.gates.fill(0);else s.gates.fill(1);
  near(s.report().residual,0,1e-8);
 });
 assert.ok(s.overflow>0);near(s.flow,0);near(s.net.inFlight,0);
});
test('bounded event buffer keeps monotonically increasing identifiers',()=>{
 const e=new Events(8);for(let i=0;i<27;i++)e.emit(i,'a','tick');
 assert.ok(e.log.length<=8);assert.equal(e.log.at(-1).id,27);
});
test('inverse design validates against the full forward run and flags infeasibility',()=>{
 const a=tune();assert.equal(a.met,true);assert.deepEqual(a.actual,[15,20,25]);
 assert.deepEqual(perform(36,{weights:a.weights}).report().notes,a.actual);
 assert.equal(tune({rain:0}).met,false);
});
