import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOcean} from 'daedala/solvers/ocean';
import {rigChase,waveBank,waveDisplacement,sightline} from '../spatial.js';

test('motor travel stays within speed and acceleration through a seek, hit and release',()=>{
 const opt={count:7,lead:2.7,stroke:12,accel:4,speed:2,delay:.65};
 const pose=time=>rigChase({...opt,time}).offsets,step=.002;
 const at=rigChase(opt);
 assert.ok(at.reach<opt.stroke);
 for(const x of at.offsets)assert.equal(x,at.reach);
 for(let t=-3;t<3;t+=step){
  const a=pose(t-step),b=pose(t),c=pose(t+step);
  b.forEach((x,i)=>{
   assert.ok(x>=-1e-9&&x<=at.reach+1e-9);
   assert.ok(Math.abs(c[i]-a[i])/(2*step)<=opt.speed+.0001);
   assert.ok(Math.abs(a[i]+c[i]-2*x)/(step*step)<=opt.accel+.0001);
  });
 }
 assert.deepEqual(pose(-1).reverse(),rigChase({...opt,time:-1,reverse:true}).offsets);
 assert.deepEqual(pose(3),Array(7).fill(0));
 assert.throws(()=>rigChase({lead:0}),RangeError);
});

test('wave bank preserves phase, reproduces full vector displacement and bounds reduced error',()=>{
 const ocean=createOcean({wind:9,seed:4,components:40,swellComponents:6,swell:{height:1,period:11}});
 const full=waveBank(ocean,46),compact=waveBank(ocean,18);
 assert.equal(full.error,0);
 assert.ok(compact.variance>.85&&compact.variance<=1);
 assert.equal(compact.phase.length,72);
 for(let t=0;t<10;t+=.137){
  const args=[9*Math.cos(t),-t,t],ref=ocean.displacement(...args);
  const exact=waveDisplacement(full,...args);
  for(let i=0;i<3;i++)assert.ok(Math.abs(exact[i]-ref[i])<1e-10);
  assert.ok(Math.abs(waveDisplacement(compact,...args)[1]-ref[1])<=compact.error+1e-10);
 }
 assert.throws(()=>waveBank(ocean,0),RangeError);
});

test('one sightline lift preserves every dolly sample and handles opposite slopes',()=>{
 const path={eyes:[0,2,10,0,3,11,0,1,12],target:[0,2,0],blockers:[0,5,1,3],clearance:0};
 const a=sightline(path);
 assert.equal(a.feasible,true);
 assert.equal(a.lift,4);
 assert.equal(a.sample,2);
 assert.deepEqual(a.positions,[[0,6,10],[0,7,11],[0,5,12]]);
 assert.equal(sightline({...path,eyes:[0,0,10],target:[0,6,0]}).lift,1);
 assert.equal(sightline({...path,eyes:[0,0,3]}).lift,0);
 assert.equal(sightline({...path,eyes:[0,0,0]}).lift,0);
 assert.equal(sightline({...path,eyes:[0,0,0],target:[0,4,0],blockers:[0,0,1,3]}).lift,3);
 assert.ok(Math.abs(sightline({...path,blockers:[1,5,1,3]}).lift-3.4)<1e-10);
 assert.equal(sightline({...path,blockers:[1.1,5,1,3]}).lift,0);
});
test('sightlines flag buried targets, infeasible travel and malformed obstacles',()=>{
 const path={eyes:[0,2,10],target:[0,2,0],blockers:[0,5,1,3],clearance:0,maxLift:.3};
 const a=sightline(path);
 assert.equal(a.feasible,false);
 assert.equal(a.required,2.5);
 assert.equal(a.lift,.3);
 assert.equal(a.obstacle,0);
 const b=sightline({...path,blockers:[0,0,1,3]});
 assert.equal(b.feasible,false);
 assert.equal(b.required,null);
 assert.throws(()=>sightline({...path,eyes:[1,2]}),RangeError);
 assert.throws(()=>sightline({...path,blockers:[0,2,0,3]}),RangeError);
});
