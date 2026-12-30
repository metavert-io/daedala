import {typeScore,typeAt} from './typography.js';
import {themeAt} from './memory.js';
import {clamp,Hz} from './music.js';

export const scenes=['Arpeggio','Cathedral','Supernova','Shutters','Signal','Quicksilver','Horizon','Orbital','Medusa'];
// Each row is a visual story. The recording chooses the original sequence.
// Further editions explore different families without changing the audio map.
const stories=[
 [0,1,2],[3,4,5],[6,7],[8,5,2],[5,3,1],[1,2,8],[4,3,0],[2,8,7],[7,1,5]
];
const smooth=x=>clamp(x)**2*(3-2*clamp(x));

export function screenScore(map,lighting,edition=0,soft=false){
 const {seed,tone,duration,bpm}=map;
 const start=soft?3:bpm>=155&&tone.low>.52?1:tone.high<.155&&duration>100?2:
  tone.high>.28?6:tone.low<.70&&tone.high>.18?0:[0,4,5,7,8][(seed>>>9)%5];
 const route=(start+edition*4)%stories.length,story=stories[route];
 const candidates=lighting.filter(c=>c.kind==='return'&&c.weight>=.46&&c.bass>.20&&
  c.at>Math.max(10,.2*duration)&&c.at<duration-Math.max(10,.13*duration));
 const cuts=[];
 const count=duration<36?0:duration<138||soft||story.length===2?1:2;
 // Give the opening time to develop. Rank real attacks near the desired
 // phrase, leaving an uninterrupted stretch on each side of a change.
 for(const fraction of count===2?[.30,.64]:count?[.48]:[]){
  const merit=c=>c.weight*.34+(c.effect?.09:0)-Math.abs(c.at/duration-fraction)*1.75;
  const match=candidates.filter(c=>cuts.every(p=>Math.abs(p.at-c.at)>Math.max(30,duration*.205)))
    .sort((a,b)=>merit(b)-merit(a))[0];
  if(match)cuts.push(match);
 }
 cuts.sort((a,b)=>a.at-b.at);
 const chapters=[{at:0,period:60/bpm},...cuts].map((c,i)=>{
  const id=story[i];
  return {at:c.at,id,name:scenes[id],period:c.period,attack:c.move||'Opening',
   end:cuts[i]?.at??duration,lead:i?Math.min(c.period*5,2.8):0};
 });
 const openings=lighting.filter(c=>c.kind==='return'&&c.weight>.30&&c.at>8&&c.at<duration-5&&
   chapters.every(x=>Math.abs(x.at-c.at)>10)).map(c=>({at:c.at,period:c.period}));
 const typography=typeScore(map,chapters.find(c=>c.id===4),lighting,edition,soft);
 return {route,chapters,reprise:null,openings,typography};
}

export function screensAt(map,score,t,beat,calm=false){
 const {chapters,reprise,openings}=score;
 const i=chapters.findLastIndex(c=>t>=c.at),c=chapters[Math.max(0,i)],next=chapters[i+1];
 const age=t-c.at,phase=age/c.period;
 const near=next?(next.at-t)/next.lead:2;

 const quiet=near<1?smooth((1-near)*2.2):0;
 const current=openings.find(e=>t>=e.at&&t<e.at+e.period*16);
 const wide=current?smooth((t-current.at)/current.period)*smooth((current.at+current.period*16-t)/(current.period*4)):0;
 const theme=themeAt(reprise,t,calm);
 const echo=theme?.repeat?theme.gain:0;
 const hero=i>0?smooth((24-phase)/7):0;
 const landscape=c.id===6||c.id===7;
 const typeTime=c.id===4?t:echo&&reprise.id===4?reprise.source+theme.phase*reprise.sourceLength:-1;
 const type=typeAt(score.typography,typeTime,calm);
 const panorama=c.id===4&&type?Math.max(type.cue.wide?1:0,theme?.gain||0):Math.max(landscape?1:0,hero,wide,theme?.gain||0);
 const focus=Math.max(type?(type.cue.styleId===4?1:type.cue.wide?.68:.42):0,quiet,hero,(theme?.gain||0)*.82,landscape?.63:0);
 const gain=calm?smooth(age/1.35)*smooth((c.end-t)/1.35):1;
 const speed=calm?.24:1;
 const pitch=[];
 // Latch one note per musical beat. A seek reconstructs the same eight
 // columns including syncopated pitch changes within the preceding bar.
 for(let k=0;k<8;k++){
  const j=Math.floor(beat)-k;
  const at=map.beats[j]??0;
  const value=map.notes?.[Math.min(Math.floor(at*Hz),map.notes.length-1)]??0;
  pitch.push(value/11);
 }
 return {id:c.id,name:c.name,index:Math.max(i,0),age,phase,progress:clamp(age/Math.max(.001,c.end-c.at)),
  panorama,focus,quiet,gain,speed,pitch,echo,theme,type,first:reprise?.id??chapters[0].id,
  wave:i>0&&!calm&&phase>=0&&phase<7?phase:-1,
  burst:calm?0:hero*smooth(phase*2),time:(.26*t+.23*beat)*speed};
}

// Points on different panels are reprojected onto a common virtual plane.
// The renderer evaluates the same ray-plane intersection per fragment.
export function projectPanel(point,eye,depth=0){
 const dz=eye[2]-point[2];
 const ratio=Math.abs(dz)<1e-6?1:(eye[2]-depth)/dz;
 return [eye[0]+(point[0]-eye[0])*ratio,eye[1]+(point[1]-eye[1])*ratio,depth];
}
