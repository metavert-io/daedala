// Small pictures of nodes' outputs for the graph: one offscreen three.js renderer (loaded only when thumbnails are on),
// a light pack of each node's cache file (/api/geometry?light=1), one at a time, kept for the session. A cache key names
// its content, so a thumbnail is made once per key.
import { parsePack } from '../../lib/pack';
import type * as T3 from 'three';
import { apiFetch } from '../../lib/api';

const made = new Map<string, string>();   // key -> data URL ('' when there is nothing to draw)
let busy = false;
const queue: { key: string; dir: string; scene: string; done: (url: string) => void }[] = [];
let renderer: { draw: (buf: ArrayBuffer) => string } | null = null;

async function getRenderer() {
  if (renderer) return renderer;
  const THREE = await import('three');
  const canvas = document.createElement('canvas'); canvas.width = 152; canvas.height = 112;
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: false });
  r.setClearColor(new THREE.Color('#111614'));
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(40, 152 / 112, 0.01, 1e6);
  scene.add(new THREE.HemisphereLight(0xe3e2da, 0x1f2725, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(1, 2, 1.4); scene.add(sun);
  renderer = {
    draw(buf) {
      const { header, positions, colors, tris, lines } = parsePack(buf);
      if (!header.points) return '';
      const b = header.bounds, c = new THREE.Vector3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2), rad = Math.max(1e-3, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2);
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const objs: T3.Object3D[] = [], mats: T3.Material[] = [];
      if (tris?.length) { geo.setIndex(new THREE.BufferAttribute(tris, 1)); geo.computeVertexNormals(); const m = new THREE.MeshStandardMaterial({ color: colors ? 0xffffff : 0xb7c4bd, vertexColors: !!colors, roughness: 0.85, side: THREE.DoubleSide }); mats.push(m); objs.push(new THREE.Mesh(geo, m)); }
      else if (lines?.length) { geo.setIndex(new THREE.BufferAttribute(lines, 1)); const m = new THREE.LineBasicMaterial({ color: 0x9fc7b8 }); mats.push(m); objs.push(new THREE.LineSegments(geo, m)); }
      else { const m = new THREE.PointsMaterial({ size: rad / 40, color: 0x9fc7b8 }); mats.push(m); objs.push(new THREE.Points(geo, m)); }
      for (const o of objs) scene.add(o);
      cam.position.set(c.x + rad * 1.5, c.y + rad * 1.15, c.z + rad * 1.8); cam.near = rad / 100; cam.far = rad * 100; cam.updateProjectionMatrix(); cam.lookAt(c);
      r.render(scene, cam);
      const url = canvas.toDataURL('image/png');
      for (const o of objs) scene.remove(o);
      geo.dispose(); for (const m of mats) m.dispose();
      return url;
    },
  };
  return renderer;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const j = queue.shift()!;
      if (made.has(j.key)) { j.done(made.get(j.key)!); continue; }
      try {
        const res = await apiFetch(`/api/geometry?dir=${encodeURIComponent(j.dir)}&scene=${encodeURIComponent(j.scene)}&key=${j.key}&light=1`);
        const url = res.ok ? (await getRenderer()).draw(await res.arrayBuffer()) : '';
        made.set(j.key, url); j.done(url);
      } catch { made.set(j.key, ''); j.done(''); }
      await new Promise(r => setTimeout(r, 0));   // let the page breathe between thumbnails
    }
  } finally { busy = false; }
}

export function thumbnail(dir: string, scene: string, key: string): Promise<string> {
  if (made.has(key)) return Promise.resolve(made.get(key)!);
  return new Promise(done => { queue.push({ key, dir, scene, done }); pump(); });
}
export const knownThumb = (key: string) => made.get(key);
export const clearThumbQueue = () => { queue.length = 0; };
