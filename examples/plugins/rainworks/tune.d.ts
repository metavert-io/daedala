import type {Trio,Config} from './instrument.js';
export function tune(p?:Pick<Config,'rain'|'wheelShare'|'gates'> & {ratio?:Trio<number>,cycles?:number,seconds?:number}):
 {met:boolean,seconds:number,rain:number,targets:Trio<number>,weights:Trio<number>,actual:Trio<number>,residual:number};
