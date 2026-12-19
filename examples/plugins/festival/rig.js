const {sin,cos,PI}=Math;
export const tau=2*PI;
// Parametric scan over a projector field. Differentiate across u for the
// individual strokes, or connect neighbors to form a continuous fan.
export function laserScan(mode,u,phase,spread=1){
 const a=u*tau,b=phase;
 let x,y;
 switch(mode){
  case 0:x=2*u-1;y=.16*sin(3*a+b)+.24*cos(b);break;
  case 1:x=sin(3*a+b);y=.7*sin(2*a-b);break;
  case 2:x=cos(a+b);y=.62*sin(a+b);break;
  case 3:x=2*u-1;y=(u-.5)*.7*sin(b)+.17*cos(b);break;
  default:{const v=a*6/tau,i=Math.floor(v),f=v-i,l=i*tau/6+b;
    x=cos(l)*(1-f)+cos(l+tau/6)*f;y=sin(l)*(1-f)+sin(l+tau/6)*f}
 }
 return [x*spread,y*spread];
}
// Minimum-jerk finite moves, parameterized by the music clock. No accumulated
// Euler state, so a jump backwards lands on the same panel pose.
export function travel(t,delta=1,speed=2.1,accel=5){
 const duration=Math.max(1e-6,1.875*Math.abs(delta)/speed,Math.sqrt(5.774*Math.abs(delta)/accel));
 const u=Math.max(0,Math.min(1,t/duration));
 return delta*u*u*u*(10+u*(6*u-15));
}
export function rigPose(k,n,t,form,stroke=1){
 const q=k/(n-1),v=2*q-1;
 const wave=[sin(5*q+t),cos(7*q-t)*sin(.6*t),sin(2*t+3*v)*v,cos(t+12*q)][form%4];
 return {height:stroke*(.5+.5*wave),yaw:wave*.38,tilt:v*.14+.11*wave};
}
