// Mono 12 kHz PCM, 20 ms hop. A normalized spectral change envelope drives
// local pulse tracking. Retain absolute dynamics as well as relative accents.
export const Hz=50, rate=12000;
const N=1024, tau=2*Math.PI, hop=rate/Hz;
export const clamp=(x,lo=0,hi=1)=>Math.max(lo,Math.min(hi,x));
function fft(a,b){
 for(let i=1,j=0;i<N;i++){
  let h=N>>1;while(j&h){j^=h;h>>=1}j^=h;
  if(i<j){let t=a[i];a[i]=a[j];a[j]=t}
 }
 for(let h=1;h<N;h*=2){
  const c=Math.cos(Math.PI/h),s=-Math.sin(Math.PI/h);
  for(let p=0;p<N;p+=2*h){
   let x=1,y=0;
   for(let i=p;i<p+h;i++){
    const j=i+h,u=x*a[j]-y*b[j],v=x*b[j]+y*a[j];
    a[j]=a[i]-u;a[i]+=u;b[j]=b[i]-v;b[i]+=v;
    const q=x*c-y*s;y=x*s+y*c;x=q;
   }
  }
 }
}
const mean=(a,i=0,j=a.length)=>{
 i=Math.max(0,Math.floor(i));j=Math.min(a.length,Math.ceil(j));
 let sum=0;for(let k=i;k<j;k++)sum+=a[k];return sum/Math.max(1,j-i);
};
const percentile=(a,p)=>a.slice().sort((x,y)=>x-y)[Math.floor((a.length-1)*p)];
function pulse(flux){
 // Local normalized autocorrelation with subframe peak interpolation.
 const windows=[],n=flux.length;
 for(let k=0;k<n;k+=200){
  const l=Math.max(0,k-350),h=Math.min(n,k+350),m=mean(flux,l,h);
  const r=[];
  for(let lag=0;lag<=99;lag++){
   let s=0,x2=0,y2=0;
   for(let i=l+lag;i<h;i++){
    const x=flux[i]-m,y=flux[i-lag]-m;
    s+=x*y;x2+=x*x;y2+=y*y;
   }
   r.push(s/Math.sqrt(1e-9+x2*y2));
  }
  const prev=windows.at(-1);
  let best=-1,d=25;
  for(let i=16;i<=44;i++){
   const halfway=Math.max(r[Math.floor(i/2)],r[Math.ceil(i/2)]);
   // Equally strong alternating pulses need no half-time interpretation.
   const octavePenalty=i>=32&&halfway>.81&&halfway>r[i]-.055?.14:0;
   const score=r[i]-octavePenalty+.38*Math.max(r[i*2-1],r[i*2],r[i*2+1])+.10*Math.max(r[Math.floor(i/2)],r[Math.ceil(i/2)])-.18*Math.abs(Math.log(i/24))-(prev?.confidence>.21?.28*Math.abs(Math.log(prev.d/i)):0);
   if(score>best){best=score;d=i}
  }
  // Continuity can lock a new fast passage to half time. A real slow
  // backbeat has a weaker subdivision. Only override inertia when both
  // peaks are strong and the intervening hits are equally periodic.
  if(d>=32&&d%2===0&&r[d/2]>.8&&r[d/2]>=r[d]-.035)d/=2;
  const confidence=clamp(r[d]*1.6);
  d+=clamp(.5*(r[d-1]-r[d+1])/(r[d-1]+r[d+1]-2*r[d]||1),-.5,.5);
  if(confidence<.12)d=prev?.d||25;
  windows.push({d,confidence,r});
 }
 // In fast breakbeats, three consecutive subdivisions can win over two.
 // Prefer the shorter interval only when the song also contains independently
 // resolved fast windows and four of those beats form a strong repeated bar.
 let corrected=false;
 const fast=windows.filter(w=>w.confidence>.65&&w.d<19);
 if(fast.length>=Math.max(2,windows.length*.09)){
  const ref=percentile(fast.map(w=>w.d),.5);
  for(const w of windows){
   if(Math.abs(w.d/ref-1.5)>.055)continue;
   const i=Math.round(w.d*2/3),r=w.r;
   const bar=Math.round(w.d*8/3);
   if(r[i]<.36||Math.max(r[bar-1],r[bar],r[bar+1])<.44)continue;
   corrected=true;
   w.d=i+clamp(.5*(r[i-1]-r[i+1])/(r[i-1]+r[i+1]-2*r[i]||1),-.5,.5);
   w.confidence=clamp(r[i]*1.6);
  }
 }
 const best=windows.reduce((a,b)=>a.confidence>b.confidence?a:b);
 // March a beat grid with local phase correction towards actual transients.
 let grid=[],first=0,power=-1;
 for(let i=0;i<windows[0].d;i++){
  let sum=0;for(let j=i;j<Math.min(n,280);j+=windows[0].d)sum+=flux[Math.floor(j)];
  if(sum>power){power=sum;first=i}
 }
 for(let f=first;f<n;){
  const w=windows[Math.min(windows.length-1,Math.round(f/200))];
  let strongest=Math.floor(f),peak=-1;
  for(let j=Math.max(0,Math.round(f)-3);j<Math.min(n,Math.round(f)+4);j++){
   const weight=flux[j]*Math.exp(-.095*(j-f)**2);
   if(weight>peak){peak=weight;strongest=j}
  }
  f+=.55*w.confidence*(strongest-f);grid.push(+((f+.4)/Hz).toFixed(4));
  f+=w.d;
 }
 const bpm=corrected&&grid.length>16
  ?percentile(grid.slice(16).map((t,i)=>960/(t-grid[i])),.5)
  :3000/percentile(windows.map(w=>w.d),.5);
 return {beats:grid,bpm:Math.round(bpm),confidence:mean(windows.map(w=>w.confidence)),strongest:Math.round(3000/best.d)};
}
export function analyze(samples){
 if(!samples?.length)throw Error('Empty audio');
 const n=Math.ceil(samples.length/hop),win=Float32Array.from({length:N},(_,i)=>.5-.5*Math.cos(tau*i/N));
 const a=new Float32Array(N),b=new Float32Array(N),last=new Float32Array(N/2);
 const bass=[],mid=[],air=[],flux=[],energy=[],notes=[],pitch=new Float32Array(12);
 let seed=2166136261;
 for(let f=0;f<n;f++){
  const start=f*hop-N/2;
  for(let j=0;j<N;j++)a[j]=(samples[start+j]||0)*win[j];
  b.fill(0);fft(a,b);
  let lo=0,mi=0,hi=0,d=0,max=0,note=0;
  for(let j=2;j<N/2;j++){
   const v=a[j]*a[j]+b[j]*b[j],l=Math.log(1+v*12);
   d+=Math.max(0,l-last[j]);last[j]=l;
   if(j<=13)lo+=v;else if(j<=152)mi+=v;else hi+=v;
   if(j>13&&j<110&&v>max){max=v;note=j}
  }
  const pc=(Math.round(69+12*Math.log2((note||38)*rate/N/440))+120)%12;
  pitch[pc]+=Math.sqrt(max);notes.push(pc);
  bass.push(Math.sqrt(lo));mid.push(Math.sqrt(mi));air.push(Math.sqrt(hi));flux.push(d);energy.push(Math.sqrt(lo+mi+hi));
  seed=Math.imul(seed^Math.round(1000*energy[f]+d*10+pc),16777619)>>>0;
 }
 const dynamics=percentile(energy,.98),music=pulse(flux);
 const tone={low:mean(bass)/(mean(energy)||1),high:mean(air)/(mean(energy)||1),key:pitch.indexOf(Math.max(...pitch)),contrast:1-percentile(energy,.12)/(dynamics||1)};
 const wave=Array.from({length:1200},(_,i)=>Math.round(255*clamp(mean(energy,n*i/1200,n*(i+1)/1200)/(dynamics||1))**.67));
 for(const arr of [bass,mid,air,flux,energy]){
  const norm=Math.max(percentile(arr,.96),dynamics*.03,.006);
  for(let i=0;i<n;i++)arr[i]=clamp(arr[i]/norm);
 }
 const candidates=[];
 for(let i=Hz;i<n-20;i+=3){
  const diff=x=>mean(x,i,i+44)-mean(x,i-43,i);
  const rise=diff(bass)*.69+diff(energy)*.26+diff(air)*.05;
  const impact=mean(bass,i,i+110)*.23+mean(energy,i,i+100)*.15;
  if(rise>.15||flux[i]>.63)candidates.push({at:i/Hz,weight:rise+impact+.04*flux[i],rise});
 }
 candidates.sort((a,b)=>b.weight-a.weight);
 const events=[];
 for(const c of candidates){
  if(events.every(e=>Math.abs(e.at-c.at)>Math.min(13,n/Hz*.19)))events.push(c);
  if(events.length>=Math.max(2,Math.floor(n/Hz/19)))break;
 }
 const bytes=x=>x.map(v=>Math.round(v*255));
 return {seed,duration:samples.length/rate,events,...music,tone,wave,lanes:[bass,mid,air,flux,energy].map(bytes),notes};
}
// Stable across decoder rounding and filename changes. Keep PCM-derived IDs
// for direct solver calls. The constant preserves the original house show.
export function recordingId(bytes){
 let hash=2166136261;
 for(let i=0;i<bytes.length;i++)hash=Math.imul(hash^bytes[i],16777619);
 return (hash^3073196983)>>>0;
}

// For local MP4 uploads, creation dates, tags and artwork are outside
// 'mdat'. Hash the data boxes in order. A malformed container falls back
// to the whole-file key and is still subject to the native decoder.
export function arrangementSeed(bytes){
 if(bytes.length<16)return recordingId(bytes);
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(view.getUint32(4)!==0x66747970)return recordingId(bytes);
 let h=2166136261,found=false;
 for(let offset=0;offset<bytes.length;){
  const left=bytes.length-offset;
  if(left<8)return recordingId(bytes);
  let n=view.getUint32(offset)||left,header=8;
  if(n===1){
   if(left<16)return recordingId(bytes);
   n=Number(view.getBigUint64(offset+8));header=16;
  }
  if(n<header||n>left)return recordingId(bytes);
  if(view.getUint32(offset+4)===0x6d646174&&n>header){
   found=true;
   for(let i=offset+header;i<offset+n;i++)h=Math.imul(h^bytes[i],16777619);
  }
  offset+=n;
 }
 if(!found)return recordingId(bytes);
 // Spread changes across the low bits used by the director. A fixed
 // edition offset preserves continuity with the previous preview.
 h^=3073196983;
 h=Math.imul(h^(h>>>16),0x85ebca6b);
 h=Math.imul(h^(h>>>13),0xc2b2ae35);
 return (h^(h>>>16)^2049058421)>>>0;
}
