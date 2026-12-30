import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyze} from '../music.js';
import {arrange,sample} from '../director.js';
import {projectPanel} from '../screens.js';
import {laserScan,travel} from '../rig.js';

test('a synthetic 120 BPM click track can be replayed and sought without a renderer',()=>{
  const pcm=Float32Array.from({length:12000*16},(_,i)=>{
    const k=i%6000;
    return Math.exp(-k/290)*Math.sin(k*Math.PI/65);
  });
  const map=analyze(pcm);
  assert.ok(Math.abs(map.bpm-120)<3);
  const show=arrange(map,2);
  const before=sample(map,show,8.1);
  sample(map,show,14);
  assert.deepEqual(sample(map,arrange(map,2),8.1),before);
  assert.equal(show.cuts[0].t,0);
  assert.equal(show.cuts.at(-1).end,map.duration);
  for(const [i,cut] of show.cuts.entries()){
    assert.ok(cut.end>cut.t);
    if(i)assert.equal(show.cuts[i-1].end,cut.t);
  }
  assert.throws(()=>analyze([]),/Empty audio/);
});

test('projection doubles an offset halfway to the eye and circular scans close',()=>{
  assert.deepEqual(projectPanel([1,2,5],[0,0,10],0),[2,4,0]);
  const a=laserScan(2,0,1,4),b=laserScan(2,1,1,4);
  assert.ok(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-10);
  assert.equal(travel(-1,3),0);
  assert.equal(travel(20,-2),-2);
});
