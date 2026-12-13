// First scenes: four small Daedala scenes shown live in three.js WebGPU, each beside the code that made it and its checks.
// The scenes are cooked by bake.mjs into web/public/data/ (glTF files, impostor atlases, vertex animation textures); each
// view here is a module in ./scenes/ that loads its data the first time it is picked. The page shell is shell.js.
//
// URL options: ?scene=hello|city|impostor|vat (open one directly), ?shot (no text or controls), ?t=<s> (the clock frozen
// there), ?cam=x,y,z,tx,ty,tz, ?sun=<elevation>,<azimuth> (degrees), ?notour.
import { createApp, loadJSON, params, fail } from './shell.js';
import { createWorld } from './world.js';
import { createCodePanel } from './code.js';
import helloSrc from '../../scenes/hello.ts?raw';
import citySrc from '../../scenes/city-block.ts?raw';
import impostorSrc from '../../scenes/impostor.ts?raw';
import vatSrc from '../../scenes/vat.ts?raw';

const SCENES = [
  { key: 'hello', label: 'hello', file: 'scenes/hello.ts', src: helloSrc, page: 'web/src/scenes/hello.js', load: () => import('./scenes/hello.js') },
  { key: 'city', label: 'city block', file: 'scenes/city-block.ts', src: citySrc, page: 'web/src/scenes/city.js', load: () => import('./scenes/city.js') },
  { key: 'impostor', label: 'impostors', file: 'scenes/impostor.ts', src: impostorSrc, page: 'web/src/scenes/impostor.js', load: () => import('./scenes/impostor.js') },
  { key: 'vat', label: 'baked animation', file: 'scenes/vat.ts', src: vatSrc, page: 'web/src/scenes/vat.js', load: () => import('./scenes/vat.js') },
];
const ALIAS = { 'city-block': 'city', block: 'city', impostors: 'impostor', vats: 'vat', banner: 'vat' };
const want = params.get('scene'), first = SCENES.find(s => s.key === (ALIAS[want] ?? want)) ?? SCENES[0];

const app = await createApp({
  title: 'First scenes',
  subtitle: '',
  kicker: 'Daedala · first scenes',
  bloom: { strength: 0.18, radius: 0.5, threshold: 0.95 },
  about: { what: 'Starting…' },
  camera: { fov: 40, pos: [0, 3, 10], target: [0, 0, 0], near: 0.05, far: 3000 },
});
const { scene, camera, controls, clock, panel } = app;
const world = createWorld(app);
const code = createCodePanel();
const meta = await loadJSON('data/meta.json');
// what the first scene fetches, for the loading bar (the city block stands among the impostor scene's towers)
const LOADS = { city: ['city', 'impostor'] };
app.expect((LOADS[first.key] ?? [first.key]).reduce((n, k) => n + (meta.scenes[k]?.bytes ?? 0), 0) || meta.bytes);

// ---------------------------------------------------------------- chrome: the scene tabs, the about card, the title
const CSS = `
#hx-tabs{position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:31;display:flex;gap:4px;padding:4px;border-radius:99px;background:#05060a8c;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid #ffffff17}
#hx-tabs button{font:inherit;font-size:12px;letter-spacing:.03em;color:#e9ecf1;background:none;border:0;border-radius:99px;padding:6px 14px;cursor:pointer;opacity:.78;white-space:nowrap}
#hx-tabs button:hover{opacity:1;background:#ffffff14}#hx-tabs button.on{background:#e9ecf1;color:#05060a;opacity:1;font-weight:600}
#hx-tabs button.busy{animation:hx-pulse 1s ease-in-out infinite}@keyframes hx-pulse{50%{opacity:.4}}
#dx-hud .s code{font-size:12.5px;background:#ffffff14;padding:1px 5px;border-radius:4px}
#hx-box{display:flex;flex-direction:column;gap:8px;align-items:flex-end}#hx-box:empty{display:none}
@media (max-width:1180px){#hx-tabs{top:58px;left:18px;transform:none}#hx-code-btn{top:104px!important}#hx-code{top:104px!important}}
@media (max-width:760px){#hx-tabs{top:46px;left:12px;right:12px;overflow-x:auto}#hx-code-btn{top:88px!important}#hx-code{top:88px!important}#dx-card{top:130px!important}}
.dx-shot #hx-tabs{display:none!important}`;
document.head.appendChild(Object.assign(document.createElement('style'), { textContent: CSS }));
const tabs = document.createElement('nav'); tabs.id = 'hx-tabs'; tabs.className = 'dx';
for (const s of SCENES) { const b = document.createElement('button'); b.textContent = s.label; b.dataset.k = s.key; b.addEventListener('click', () => show(s)); tabs.appendChild(b); s.button = b; }
document.body.appendChild(tabs);
const box = document.createElement('div'); box.id = 'hx-box'; panel.appendChild(box);
const tour = app.orbit({ speed: 0.045, bob: 0.05 });

function setAbout(a) {
  const card = document.getElementById('dx-card'); if (!card) return;
  const rows = [['Model', a.model], ['Simulation', a.simulation], ['Page', a.page], ['Try', a.tryit]].filter(r => r[1]);
  card.querySelector('.in').innerHTML = `${a.what ? `<p>${a.what}</p>` : ''}<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}
function setHud(title, sub) {
  const hud = document.getElementById('dx-hud'); if (!hud) return;
  hud.querySelector('.t').textContent = title; hud.querySelector('.s').innerHTML = sub;
}

// ---------------------------------------------------------------- the scenes
let current = null;
const ctx = { app, world, meta };
// a scene's module, created once (its data loads then): { group, view, look, title, subtitle, about, controls, update, hide }
function ready(s) {
  if (!meta.scenes[s.key]) { fail(`This example's data has no "${s.key}" scene: bake it again with <code>daedala bake</code> in the example's folder.`); return Promise.reject(new Error('no data for ' + s.key)); }
  if (!s.made) {
    s.button.classList.add('busy');
    s.made = s.load().then(m => m.create(ctx)).finally(() => s.button.classList.remove('busy'));
  }
  return s.made;
}
async function show(s, { first = false } = {}) {
  if (current?.s === s) return;
  const x = await ready(s);
  if (current) { current.group.visible = false; current.hide?.(); }
  current = x; x.s = s; x.group.visible = true;
  for (const t of SCENES) t.button.classList.toggle('on', t === s);
  // camera and limits
  const v = x.view;
  camera.fov = v.fov ?? 40; camera.near = v.near ?? 0.05; camera.far = v.far ?? 3000; camera.updateProjectionMatrix();
  controls.minDistance = v.min ?? 0.5; controls.maxDistance = v.max ?? 500; controls.maxPolarAngle = Math.PI * (v.polar ?? 0.495);
  if (!(first && params.get('cam'))) { camera.position.set(...v.pos); controls.target.set(...v.target); controls.update(); }
  world.setLook(x.look);
  if (first && params.get('sun')) { const [el, az] = params.get('sun').split(',').map(Number); world.setSun(el, Number.isFinite(az) ? az : undefined); }
  // words: the title, the about card, the code panel
  setHud(x.title, x.subtitle); setAbout(x.about);
  const how = `Made by <code>${s.file}</code>, baked by <code>bake.mjs</code>, drawn by <code>${s.page}</code>. Run its checks: <code>daedala test ${s.file}</code>.`;
  code.show({ file: s.file, src: s.src, checks: meta.scenes[s.key]?.checks ?? [], how });
  // controls
  box.replaceChildren(); x.controls?.(box);
  if (tour.on) tour.resume();
  if (!first) { const u = new URL(location.href); u.searchParams.set('scene', s.key); history.replaceState(null, '', u); }
}
await show(first, { first: true });
if (!params.shot) setTimeout(() => { for (const s of SCENES) ready(s).catch(() => {}); }, 4000);   // the others, quietly, once this one is up

app.start(c => { world.update(camera); current?.update?.(c); });
