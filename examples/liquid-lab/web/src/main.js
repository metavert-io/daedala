// Liquid Lab: Daedala's 3D liquid solved live in the page, five scenes, three ways of drawing it.
//   ?scene=dam|jet|float|notch|pier   ?view=surface|mesh|particles   ?mode=live|baked (dam, notch, pier)
//   ?dx= (the cell, m), ?jet= (m/s), ?swell= (m), ?period= (s): the run's settings (the sliders set them and restart)
//   ?shot (no text or controls), ?t=<s> (run to that time and hold it), ?cam=x,y,z,tx,ty,tz, ?notour
//   ?radius=, ?smooth= (the surface's), ?seam=1, ?draw=blend, ?ssr=0 (for checking)
import { createApp, loadJSON, buttons, slider, params } from './shell.js';

const q = new URLSearchParams(location.search);
const SCENES = {
  dam: { label: 'Dam break', title: 'A dam break', sub: 'A column of water released by a gate surges down the tank, round a block, up the far wall and back.', cam: { pos: [4.4, 2.35, 4.6], target: [1.55, 0.3, 0.7] } },
  jet: { label: 'Jets', title: 'Jets', sub: 'Two nozzles arc water across the tank into a shallow pool.', cam: { pos: [4.1, 2.1, 4.3], target: [1.5, 0.4, 0.75] } },
  float: { label: 'Floating', title: 'Floating crates', sub: 'Three slabs of wood dropped in: the water\'s own pressure floats each at its Archimedes draft.', cam: { pos: [3.9, 2.2, 4.1], target: [1.5, 0.45, 0.75] } },
  notch: { label: 'Notch at sea', title: 'A notch in a sea cliff', sub: 'The open sea\'s swell runs into a slot cut at the waterline, slaps its back and drains.', cam: { pos: [-6.2, 2.4, 5.4], target: [0.2, 0.1, 0] } },
  pier: { label: 'Pier in swell', title: 'A pier in the swell', sub: 'The swell wraps round a pier\'s seaward pile, runs up its face and sheds a wake.', cam: { pos: [-4.6, 1.7, -4.4], target: [0.3, 0.3, 0.6] } },
};
const name = SCENES[q.get('scene')] ? q.get('scene') : 'dam', S = SCENES[name], tank = ['dam', 'jet', 'float'].includes(name);
const view = ['surface', 'mesh', 'particles'].includes(q.get('view')) ? q.get('view') : 'surface';
const canBake = ['dam', 'notch', 'pier'].includes(name), mode = canBake && q.get('mode') === 'baked' ? 'baked' : 'live';

const solvers = tank
  ? 'Daedala\'s <b>liquid</b> solver (<code>daedala/solvers/liquid</code>: particles on a grid, APIC, a multigrid pressure solve, the volume kept), its whitewater (<code>liquid-whitewater</code>)' + (name === 'float' ? ' and Rapier bodies pushed by the water\'s own pressure (<code>liquid-rigid</code>)' : '')
  : 'Daedala\'s <b>liquid</b> solver set into the sea (<code>liquid-ocean</code>: its sides take the waves of <code>daedala/solvers/ocean</code> in and let them out, a relaxation zone holding the level), its whitewater (<code>liquid-whitewater</code>)';
const about = {
  what: `${S.sub} Daedala's liquid in 3D, solved in this page on the GPU, as its tests check it.`,
  model: tank
    ? 'The tank, gate, nozzles and crates from Daedala\'s modelling kit (<code>generate</code>); the block a <code>box</code> rounded by <code>bevel</code>, its signed-distance volume (<code>sdf</code>) the solver\'s obstacle. Tiles, concrete and glass are procedural.'
    : name === 'notch'
      ? 'A rock face from the modelling kit (<code>generate</code>: beds, ledges, noise), the slot cut by a <code>boolean</code>, boulders from the <code>stone</code> op; their <code>sdf</code> is the solver\'s obstacle.'
      : 'Piles, caps, stringers, planks and rail as timbers from the modelling kit (<code>generate</code>: lathe, beams); the seaward pile\'s <code>sdf</code> is the solver\'s obstacle.',
  simulation: `${solvers}. ${mode === 'baked' ? 'Now playing the bake\'s cache of the same run (<code>daedala/cache</code>).' : 'The same solvers the scenes\' checks run headless (the <code>liquid</code> op).'}`,
  page: 'Drawn as a surface made in screen space from the particles (<code>liquid-surface</code>: refraction, depth tint, foam), as a GPU mesh (<code>liquid-mesh</code>) or as the particles; reflections in screen space and temporal anti-aliasing.',
  tryit: 'Pick a scene and a view. Drag to orbit; double-click to start the tour again. The sliders change the run (those marked restart it).',
};

const meta = await loadJSON('data/meta.json');
const app = await createApp({
  title: 'Liquid Lab', kicker: `Daedala example · ${S.label}`, subtitle: S.sub, about, camera: { fov: 42, pos: S.cam.pos, target: S.cam.target, near: 0.05, far: 5000 },
  antialias: false, bloom: false, pixelRatio: 1.5, exposure: tank ? 0.62 : 0.55,
});
app.expect(meta.load?.[name]?.bytes ?? 0);
const { panel } = app;

// ---- the panel: scenes, views, live or baked, then the scene's own controls
const go = changes => { const u = new URL(location.href); for (const [k, v] of Object.entries(changes)) { if (v === null) u.searchParams.delete(k); else u.searchParams.set(k, v); } location.href = u.href; };
const mark = (bs, on) => bs.forEach((b, i) => b.classList.toggle('on', on(i)));
const keys = Object.keys(SCENES);
mark(buttons(panel, keys.map(k => [SCENES[k].label, () => go({ scene: k, mode: null, dx: null, swell: null, period: null, jet: null, t: null, cam: null })])), i => keys[i] === name);
const views = ['surface', 'mesh', 'particles'], viewBs = buttons(panel, views.map(v => [v, () => go({ view: v })]));
mark(viewBs, i => views[i] === view);
if (mode === 'baked') viewBs[1].style.display = 'none';   // (a cache has no grid to mesh)
if (canBake && meta.baked?.[name]) mark(buttons(panel, [['live', () => go({ mode: null })], ['baked', () => go({ mode: 'baked', view: view === 'mesh' ? 'surface' : view })]]), i => (i === 1) === (mode === 'baked'));
// a slider that restarts the run when let go
const restartSlider = (p, label, min, max, value, step, format, apply) => { const s = slider(p, label, min, max, value, () => {}, { step, format }); s.addEventListener('change', () => apply(parseFloat(s.value))); return s; };

const ctx = { scene: name, view, mode, meta, q, panel, restartWith: go, restartSlider };
const run = tank ? await (await import('./tank.js')).runTank(app, ctx) : await (await import('./sea.js')).runSea(app, ctx);
(await import('./look.js')).picture(app, { ssr: q.get('ssr') !== '0', maxDistance: tank ? 6 : 30, thickness: tank ? 0.05 : 0.2, strength: tank ? 0.6 : 0.5, bloomStrength: tank ? 0.1 : 0.14 });

// ---- the info line under the title, the tour, the loop
const sub = document.querySelector('#dx-hud .s'), info = document.createElement('div');
info.style.cssText = 'font-size:12px;opacity:.6;margin-top:6px;font-variant-numeric:tabular-nums';
sub?.after(info);
// the tour: a slow orbit round the tank or the pile; at the notch a swing to and fro in front of the cliff (a full turn would
// pass through the rock)
const tour = name === 'notch' ? swing(app, { amplitude: 0.6, speed: 0.12 }) : app.orbit({ speed: tank ? 0.05 : 0.035 });
void tour;
let infoT = 0;
Object.assign(app.state, { scene: name, view, mode });
app.start(() => {
  run.update();
  app.state.simT = +run.simT().toFixed(3);
  if (performance.now() - infoT > 1000) { infoT = performance.now(); info.textContent = run.info(); }
});
void params;

// a tour that swings the camera to and fro about the target (by `amplitude` radians either side, a cycle every 2 pi / speed
// seconds) until the viewer takes the camera; double-click or the button starts it again
function swing(app, { amplitude = 0.6, speed = 0.12 } = {}) {
  const { camera, controls, renderer, panel } = app, P = new URLSearchParams(location.search);
  const t = { on: !P.has('notour') && !P.has('cam'), a0: 0, r: 0, y0: 0, s: 0, last: performance.now() };
  const grab = () => { const o = camera.position.clone().sub(controls.target); Object.assign(t, { a0: Math.atan2(o.z, o.x), r: Math.hypot(o.x, o.z), y0: o.y, s: 0 }); };
  grab();
  const [btn] = buttons(panel, [['tour', () => (t.on ? stop() : resume())]]);
  const stop = () => { t.on = false; btn.classList.remove('on'); }, resume = () => { grab(); t.on = true; btn.classList.add('on'); };
  if (t.on) btn.classList.add('on');
  renderer.domElement.addEventListener('pointerdown', stop); renderer.domElement.addEventListener('wheel', stop, { passive: true });
  renderer.domElement.addEventListener('dblclick', resume);
  (function step() {
    const now = performance.now(), dt = Math.min((now - t.last) / 1000, 0.1); t.last = now;
    if (t.on) { t.s += dt * speed; const a = t.a0 + amplitude * Math.sin(t.s), c = controls.target; camera.position.set(c.x + Math.cos(a) * t.r, c.y + t.y0, c.z + Math.sin(a) * t.r); }
    requestAnimationFrame(step);
  })();
  return { stop, resume, get on() { return t.on; } };
}
