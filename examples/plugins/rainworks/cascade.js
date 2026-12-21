// Ballistic visualization driven by a bounded history of actual paddle motion.
// No force feeds back into the hydraulic ledger. Sample at any display cadence.
const {sin,cos,sqrt,PI}=Math,gravity=9.80665,pitch=PI/12;
export const hubY=2.86,hubZ=-.2,level=.204,spoutX=1.05;
export function contact(angle){
 // Highest wetted vane crossing the vertical jet. Each plank is pitched
 // relative to the radial spoke exactly as in the display model.
 const theta=pitch*Math.floor((angle+.425)/pitch)-angle;
 const x=1.051*cos(theta),dy=(spoutX-x)*Math.tan(theta-.29);
 return {theta,y:hubY+1.051*sin(theta)+dy+.022};
}
export class Runoff {
 constructor(hz){
  this.hz=hz;this.size=hz*2;
  this.history=Array.from({length:this.size},()=>({angle:0,speed:0,jet:0,bypass:0}));
 }
 record(s){
  const a=this.history[s.step%this.size];
  a.angle=s.wheel.shaft.angle;a.speed=s.wheel.shaft.speed;a.jet=s.jet;a.bypass=s.bypass;
 }
 get(tick){return this.history[tick%this.size]}
}
export function flight(y,vy){
 return (vy+sqrt(vy*vy+2*gravity*(y-level)))/gravity;
}
// Resolve a packet in the rotating basis of a flat board. The impact spreads
// sideways, gravity acts along the face and rotation pushes liquid outwards.
// A board cannot pull on a packet. Release when normal support vanishes,
// or at the interpolated crossing of any of the four edges.
export function slide(runoff,tick,step,j){
 const rec=runoff.get(tick),id=Math.floor((rec.angle+.425)/pitch);
 const theta=id*pitch-rec.angle,dt=1/runoff.hz;
 let seed=Math.imul(13*tick+j+311,0x85ebca6b)>>>0;
 function r(){return (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296}
 const h=.022,side=r()<.56?1:-1;
 let z=.036+(r()-.5)*.068,vz=side*(.46+1.35*r());
 let u=Math.min(.101,Math.max(-.101,(spoutX-1.051*cos(theta)+h*sin(theta-.29))/cos(theta-.29)+(r()-.5)*.046));
 let v=.17+.65*r()-1.48*sin(theta-.29);
 for(let k=tick;k<=step;k++){
  const a=runoff.get(k),phi=id*pitch-a.angle,b=phi-.29,w=a.speed;
  const next=k<step?runoff.get(k+1):a,alpha=(next.speed-w)/dt;
  const R=1.051*cos(.29)+u,H=1.051*sin(.29)+h;
  const support=gravity*cos(b)-w*w*H-2*w*v-alpha*R;
  const acc=-gravity*sin(b)+w*w*R-alpha*H-1.25*v;
  const du=(v+acc*dt*.5)*dt,dz=vz*dt;
  const fraction=Math.min(support<=0?0:Infinity,du===0?Infinity:((du>0?.102:-.102)-u)/du,((dz>0?.16:-.16)-z)/dz);
  if(k===step && fraction>0)return {id,phi,u,z,attached:true};
  if(fraction<=1){
   const f=Math.max(0,fraction),q=phi-(next.angle-a.angle)*f,angle=q-.29;
   const along=u+du*f,speed=v+acc*dt*f,omega=w+alpha*f*dt;
   const x=1.051*cos(q)+along*cos(angle)-h*sin(angle),y=1.051*sin(q)+along*sin(angle)+h*cos(angle);
   return {id,phi:q,u:along,x,y:hubY+y,z:hubZ+z+dz*f,vx:omega*y+speed*cos(angle),vy:-omega*x+speed*sin(angle),vz,age:(step-k-f)*dt,attached:false};
  }
  u+=du;z+=dz;v+=acc*dt;
 }
}
function count(src,tick){
 return Math.floor(3.75*Math.min(1.25,sqrt(src.jet/.32))+((Math.imul(tick,2654435761)>>>0)/4294967296));
}
// Callback arguments are position in m, velocity in m/s, radius, and glint.
export function cascade(s,draw,hit){
 const {runoff,step}=s,hz=runoff.hz;
 let seed=1;
 function r(){return (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296}
 function toss(age,x,y,z,vx,vy,vz,radius,shine){
  const a=age-flight(y,vy);
  if(a<0){
   draw(x+vx*age,y+vy*age-.5*gravity*age*age,z+vz*age,vx,vy-gravity*age,vz,radius,shine);
  }else if(a<.27){
   x+=vx*(age-a);z+=vz*(age-a);
   if(x*x+z*z>8.23)return;
   if(a<.042)hit(x,z,radius,a);
   // A droplet kicks out a smaller crown and then leaves a fading foam speck.
   const v=.38+radius*94,az=shine*47,h=a*(v-.5*gravity*a);
   if(h>0)draw(x+a*cos(az)*.43,level+h,z+a*sin(az)*.43,.43*cos(az),v-gravity*a,.43*sin(az),radius*.72,1.15);
   else draw(x,level+.002,z,0,0,0,radius*(.27-a)*4,.75);
  }
 }
 for(let tick=Math.max(1,step-runoff.size+1);tick<=step;tick++){
  const src=runoff.get(tick);
  const elapsed=(step-tick)/hz;
  seed=Math.imul(tick+41,0x9e3779b1)>>>0;
  if(src.bypass>0&&elapsed<1.24){
   // Rain chains lead excess water to the perimeter without a solid pipe of water.
   for(const side of [-1,1])for(let j=0;j<9;j++){
    const az=r()*PI*2,rad=.01+r()*.055;
    toss(elapsed+r()/hz,side*2.77+rad*cos(az),4.235,-.61+rad*sin(az),.05*(r()-.5),-.71-r()*.3,.05*(r()-.5),.003+.009*r(),.45+.47*r());
   }
  }
  if(src.jet<.00005)continue;
  const q=Math.min(1.25,sqrt(src.jet/.32)),{theta,y}=contact(src.angle);
  // The initial crown expands sideways as each new blade intercepts the stream.
  const burst=Math.exp(-Math.max(0,.425-theta)*21);
  const scatter=Math.floor((7+24*burst)*q+r());
  for(let j=0;j<scatter;j++){
   const a=PI*2*r(),v=(.19+1.42*r())*(.66+.37*burst);
   toss(elapsed+r()/hz,spoutX+.026*cos(a),y,hubZ+.04+.087*sin(a),cos(a)*v+.08,.33+r()*(1.09+.83*burst)-.12*src.speed,sin(a)*v,(.002+.005*r())*q,.75+r()*.65);
  }
  for(let j=0;j<count(src,tick);j++){
   const p=slide(runoff,tick,step,j);
   if(p.attached)continue;
   const n=2+(Math.imul(11*tick+j,2654435761)>>>30);
   for(let k=0;k<n;k++){
    seed=Math.imul(127*tick+11*j+k,0x5bd1e995)>>>0;
    const rad=(.0025+.0079*r())*q,shine=.3+1.12*r();
    toss(p.age,p.x+(r()-.5)*.018,p.y,p.z+(r()-.5)*.024,p.vx+(r()-.5)*.21,p.vy-.14*r(),p.vz+(r()-.5)*.21,rad,shine);
   }
  }
 }
}

// Only liquid still in contact contributes to the surface. Splats are in
// board coordinates, so wet footprints move and shrink as the water drains.
export function paddleFilms({runoff,step}){
 const films=new Map(),hz=runoff.hz;
 for(let k=step;k>=Math.max(1,step-Math.ceil(.52*hz));k--){
  const rec=runoff.get(k);
  if(rec.jet<.00005)continue;
  const n=count(rec,k);
  for(let j=0;j<n;j++){
   const p=slide(runoff,k,step,j);
   if(!p.attached)continue;
   if(!films.has(p.id))films.set(p.id,{id:p.id,phi:p.phi,flow:0,splats:[]});
   const f=films.get(p.id),mass=rec.jet/(hz*n);
   f.flow+=mass;f.splats.push({u:p.u,z:p.z,mass});
  }
 }
 return [...films.values()];
}
