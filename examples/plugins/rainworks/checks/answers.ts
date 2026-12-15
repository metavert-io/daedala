import { graph } from 'daedala';
export default graph('answers',g=>{
 const tank=g.hydraulicNetwork('cistern',{flow:.5,seconds:10,stages:4});
 g.assert('water',tank,{expect:['within(detail.hydraulicNetwork.residual,0,1e-9)','within(detail.hydraulicNetwork.input,5,1e-8)']});
 const w=g.waterwheel('rotor',{flow:.1});
 g.assert('teeth',w,{expect:['detail.waterwheel.speed > 0','within(detail.waterwheel.pinion, -3 * detail.waterwheel.rad,1e-6)']});
 const p=g.resonator('flute',{kind:'pipe',length:.5});
 g.assert('open_pipe',p,{expect:'within(detail.resonator.hz[0],343,1e-6)'});
 const h=g.mechanism('joint',{seconds:20});
 g.assert('balance',h,{expect:'within(detail.mechanism.angle,0.5,1e-4)'});
 const r=g.tuneCarillon('find_beats',{});
 g.assert('beats',r,{expect:['detail.tuneCarillon.actual[0] == 15','detail.tuneCarillon.actual[1] == 20','detail.tuneCarillon.actual[2] == 25']});
});
