export type Mode = 'bell' | 'plate' | 'pipe' | 'bar';
export type Voice = {kind:Mode,diameter?:number,thickness?:number,length?:number,width?:number,E?:number,rho?:number,speed?:number,material?:string};
export type EventRecord = {id:number,t:number,source:string,type:string,data:Record<string,number>};
export type Port = {mode:'in'|'out',unit:'kg',hz:number};
export type Link = [from:string,to:string,delaySeconds?:number,weight?:number];
export const G:number, TAU:number;
export function range(x:number,min:number,max:number,id?:string):number;
export class Events {
 constructor(limit?:number);
 log:EventRecord[];
 emit(t:number,source:string,type:string,data?:Record<string,number>):number;
 on(fn:(e:EventRecord)=>void):()=>boolean;
}
export class Network {
 constructor(hz:number,ports:Record<string,Port>,links:Link[]);
 inFlight:number;
 links:Map<string,{to:string,delay:number,weight:number}[]>;
 send(from:string,kg:number):void;
 advance():Record<string,number>;
}
export class Tank {
 constructor(options?:{area?:number,capacity?:number,opening?:number,cd?:number});
 mass:number;
 step(inflow:number,dt:number):{out:number,overflow:number};
}
export class Shaft {
 constructor(options?:{inertia?:number,drag?:number,spring?:number,min?:number,max?:number,rest?:number,bounce?:number,ratchet?:boolean});
 angle:number;speed:number;I:number;
 step(dt:number,torque:number):number;
}
export class GearTrain {
 constructor(driver:Shaft,teeth:number[]);
 angle(i:number):number;
 drive(dt:number,torque:number,load?:number):void;
}
export class Waterwheel {
 constructor(options?:{radius?:number,head?:number,inertia?:number,load?:number,drag?:number});
 torque:number;energy:number;shaft:Shaft;train:GearTrain;load:number;
 step(mass:number,dt:number):void;
}
export class TipHammer {
 constructor(counter?:number);
 axis:Shaft;mass:number;counter:number;strikes:number;dump:boolean;last:number;
 step(m:number,dt:number,t:number,id:string,events:Events):number;
}
export function modes(spec?:Partial<Voice>):number[];
export function strike(spec:Voice,rate?:number):Float32Array;
