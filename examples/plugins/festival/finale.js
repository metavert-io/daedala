import {clamp,Hz} from './music.js';

// A reveal includes its release. Short ones still need room for the eye
// to register a change before the final fade starts.
export const minimumSpan={Flame:4,Fountains:4.5,Fireworks:6.5,Unfold:6.5,
 Eclipse:6.6,Tide:7,Drones:7,Bloom:5,Rain:5};
const smooth=x=>clamp(x)**2*(3-2*clamp(x));

export function ending(map,soft=false){
 const {duration,bpm}=map;
 const level=map.lanes?.[4];
 const seconds=60/bpm;
 let end=duration,mode='Fade',fade=Math.min(3,end*.25);
 if(level?.length&&duration>4){
  // Ignore trailing digital silence and faint codec residue.
  const last=level.findLastIndex(x=>x>=6);
  if(last>=0){
   if(duration-(last+1)/Hz>.36)end=(last+1)/Hz;
   const mean=(offset,span)=>{
    const b=Math.min(level.length,Math.round((end-offset)*Hz)),a=Math.max(0,b-Math.round(span*Hz));
    let sum=0;
    for(let k=a;k<b;k++)sum+=level[k];
    return sum/Math.max(1,b-a);
   };
   const tail=mean(0,.24),body=mean(.32,Math.max(.55,seconds*2));
   const previous=mean(2.1,2.5);
   const abrupt=tail>60&&tail>body*.59&&mean(0,.10)>40;
   if(!soft&&map.confidence>.45&&end>12&&abrupt){
    mode='Blackout';fade=.085;
   }else if(tail<previous*.35&&previous>36){
    mode='Dissolve';
    fade=Math.min(end*.32,Math.max(2,seconds*8));
   }else fade=Math.min(end*.25,Math.max(.8,4*seconds));
  }
 }
 return {mode,end,fade,start:Math.max(0,end-fade)};
}

export function finishAt(finale,t,calm){
 const fade=calm?Math.min(finale.end*.45,Math.max(2.4,finale.fade)):finale.fade;
 return smooth((finale.end-t)/Math.max(.0001,fade));
}
