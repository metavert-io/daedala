import {graph} from 'daedala';
export default graph('verification',g=>{
 const move=g.sightline('move',{eyes:[0,2,10,0,3,10],target:[0,2,0],blockers:[0,5,1,3],clearance:0});
 g.assert('clearance',move,{expect:['points == 2','within(detail.sightline.lift,2.5,0.00001)','within(bbox.size.y,1,0.00001)']});
 const chase=g.rigChase('chase',{count:12,lead:4,stroke:3});
 g.assert('landing',chase,{expect:['points == 12','within(detail.rigChase.offsets[0],3,0.00001)','within(detail.rigChase.offsets[11],3,0.00001)']});
 const bank=g.waveBank('ocean',{count:46});
 g.assert('spectrum',bank,{expect:['points == 46','detail.waveBank.variance == 1','detail.waveBank.error == 0']});
 const rig=g.kineticRig('winches',{count:17,stroke:4});
 g.assert('travel',rig,{expect:['points == 17','bbox.size.y <= 4']});
 const scan=g.laserScan('circle',{pattern:2,count:65,spread:3});
 g.assert('limit',scan,{expect:['points == 65','within(bbox.size.x,6,0.001)']});
 const pulse=g.musicMap('clicks',{samples:Array.from({length:48000},(_,i)=>i%6000<240?Math.sin(i*.19):0)});
 g.assert('tempo',pulse,{expect:'within(detail.musicMap.bpm,120,3)'});
 const plan=g.festivalShow('director',{map:{
  seed:124,tone:{low:.7,high:.16},duration:32,confidence:.9,bpm:120,beats:Array.from({length:64},(_,i)=>i*.5),events:[]
 },edition:2});
 g.assert('sections',plan,{expect:'points >= 2'});
 const bass=Array.from({length:700},(_,k)=>k<415?0:239);
 const bed=Array(700).fill(37);
 const lights=g.lightCues('blackout',{map:{
  seed:22,tone:{low:.8,high:.2},duration:14,confidence:1,bpm:120,
  beats:Array.from({length:28},(_,i)=>i*.5),events:[],lanes:[bass,bed,bed,bed,bass]
 }});
 g.assert('cue',lights,{expect:['points == 1','within(detail.lightCues.cues[0].at,8.3,0.04)']});
 const screen=g.screenCues('screen',{map:{
  seed:22,tone:{low:.8,high:.2},duration:14,confidence:1,bpm:120,
  beats:Array.from({length:28},(_,i)=>i*.5),events:[],lanes:[bass,bed,bed,bed,bass]
 }});
 g.assert('screen_budget',screen,{expect:'points == 1'});
 const line=[0,2,4,2,5,9,11,4];
 const tone=Array(80*25).fill(170);
 const example={
  seed:42,tone:{low:.6,high:.3},duration:40,bpm:120,confidence:.9,
  beats:Array.from({length:80},(_,i)=>i*.5),
  notes:tone.map((_,i)=>i<400||i>=1200&&i<1600?line[Math.floor(i/25)%8]:7),
  lanes:[tone,tone,tone,tone,tone],events:[]
 };
 const memory=g.phraseMatches('memory',{map:example});
 g.assert('theme',memory,{expect:['points >= 1','detail.phraseMatches.count >= 1']});
 const finish=g.showEnding('finish',{map:example});
 g.assert('ending',finish,{expect:['points == 1','within(detail.showEnding.end,40,0.01)']});
 const panel=g.panelProjection('project',{eye:[0,0,10],points:[-1,0,5,2,1,0],depth:0});
 g.assert('wall',panel,{expect:['points == 2','within(bbox.size.x,4,0.001)']});
});
