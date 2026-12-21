import type {Network,Events,Tank,Waterwheel,TipHammer,Port,Link,Voice} from './physics.js';
export type Trio<T>=[T,T,T];
export type Config={rain?:number,weights?:Trio<number>,gates?:Trio<number>,wheelShare?:number,voices?:Trio<Voice>,load?:number,limit?:number};
export interface Report {
 time:number;incident:number;held:number;inFlight:number;collected:number;overflow:number;
 residual:number;rpm:number;work:number;notes:Trio<number>;cam:number;hz:Trio<number>;
}
export interface State {
 t:number;step:number;rain:number;wheelShare:number;header:Tank;wheel:Waterwheel;net:Network;
 events:Events;levers:Trio<TipHammer>;bands:Trio<Voice>;freq:Trio<number>;gates:Trio<number>;
 flow:number;jet:number;feed:Trio<number>;pond:number;input:number;overflow:number;
 setVoice(i:0|1|2,spec:Partial<Voice>):void;stepOnce():void;advance(seconds:number):Report;report():Report;
}
export const HZ:120,DT:number,stations:Trio<string>,layout:Trio<Trio<number>>,specs:Trio<Required<Pick<Voice,'diameter'|'thickness'|'kind'|'material'>>>,camSpec:Voice,ports:Record<string,Port>,connections:Link[],defaultWeights:Trio<number>,pitches:Trio<number>,radii:Trio<number>;
export function createInstrument(options?:Config):State;
export function score(t:number):number;
export function perform(seconds:number,options?:Config,weather?:((t:number)=>number)|null,observe?:(state:State)=>void):State;
