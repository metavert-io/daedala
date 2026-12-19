// Both decoders hand us 48 kHz PCM. Explicitly filter above the new
// Nyquist limit so bright percussion cannot fold back into the music map.
const half=48,edge=.118;
const taps=Float64Array.from({length:2*half+1},(_,k)=>{
 const n=k-half,p=Math.PI*n/half;
 return (n?Math.sin(2*Math.PI*edge*n)/(Math.PI*n):2*edge)*(.42+.5*Math.cos(p)+.08*Math.cos(2*p));
});
const total=taps.reduce((a,b)=>a+b,0);
for(let i=0;i<taps.length;i++)taps[i]/=total;

export function mono48(buffer){
 if(buffer.sampleRate!==48000)throw Error('Expected 48 kHz audio');
 const mono=new Float32Array(buffer.length);
 // Use the front pair of multi-channel files, matching the command line.
 const a=buffer.getChannelData(0),b=buffer.numberOfChannels>1?buffer.getChannelData(1):a;
 for(let i=0;i<mono.length;i++)mono[i]=(a[i]+b[i])*.5;
 return mono;
}
export function to12k(input){
 const out=new Float32Array(Math.ceil(input.length/4));
 for(let i=0;i<out.length;i++){
  const k=4*i;
  let v=taps[half]*input[k];
  if(k>=half&&k+half<input.length){
   for(let j=1;j<=half;j++)v+=taps[half+j]*(input[k-j]+input[k+j]);
  }else{
   for(let j=1;j<=half;j++)v+=taps[half+j]*((input[k-j]??0)+(input[k+j]??0));
  }
  out[i]=v;
 }
 return out;
}
